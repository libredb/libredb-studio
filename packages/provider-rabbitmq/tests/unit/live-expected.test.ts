/**
 * What the package's live checks expect of a broker and of Studio where the seed alone does not say it
 * (tests/live/rabbitmq-expected.ts): the size a broker delivers a seeded message back at, and the cut an MCP read past
 * its max_rows is answered with. The checks run by hand and in CI against a built Studio and a live broker, so the
 * rules that decide a check's verdict are held here.
 */
import { describe, expect, test } from "bun:test";
import { deliveredBodyBytes, maxRowsCutFault } from "../live/rabbitmq-expected";
import { RABBITMQ_SEED_TABLE, type SeedMessage } from "../live/rabbitmq-seed";

const seeded = (stream: string): readonly SeedMessage[] =>
  RABBITMQ_SEED_TABLE.find((queue) => queue.vhost === "/" && queue.name === stream)?.messages ?? [];

describe("the size a seeded message is delivered at", () => {
  test("a 0-9-1 message is delivered at its published body's size, text, hex and pattern alike", () => {
    const orders = seeded("st-orders");
    const first = orders[0];
    expect(first?.via).toBe("amqp091");
    if (first?.via !== "amqp091" || first.body.kind !== "text") throw new Error("st-orders 0 is no 0-9-1 text body");
    expect(deliveredBodyBytes(first)).toBe(new TextEncoder().encode(first.body.text).length);
    const hex: SeedMessage = {
      via: "amqp091",
      exchange: "",
      routingKey: "q",
      body: { kind: "hex", hex: "00ff10" },
      note: "three bytes",
    };
    expect(deliveredBodyBytes(hex)).toBe(3);
    const pattern: SeedMessage = {
      via: "amqp091",
      exchange: "",
      routingKey: "q",
      body: { kind: "pattern", label: "big", size: 1_048_576 },
      note: "a pattern body",
    };
    expect(deliveredBodyBytes(pattern)).toBe(1_048_576);
  });

  test("a 0-9-1 message published with type amqp-1.0 has no expected size, since the broker re-encodes its body", () => {
    // st-spoof's first message: 20 bytes published (a ulong descriptor and a str32), which RabbitMQ 4.3.6 delivers as
    // the 10 bytes of the same value in its smallest encoding (tests/fixtures/4.3.6/amqp/read-st-spoof.json).
    const spoof = seeded("st-spoof")[0];
    expect(spoof?.via === "amqp091" && spoof.properties?.type).toBe("amqp-1.0");
    if (spoof === undefined) throw new Error("st-spoof has no first message");
    expect(deliveredBodyBytes(spoof)).toBeNull();
  });

  test("an AMQP 1.0 message has no expected 0-9-1 size", () => {
    const amqp10 = seeded("st-spoof")[1];
    expect(amqp10?.via).toBe("amqp10");
    if (amqp10 === undefined) throw new Error("st-spoof has no second message");
    expect(deliveredBodyBytes(amqp10)).toBeNull();
  });
});

describe("an MCP read past max_rows", () => {
  const rows = (count: number) => Array.from({ length: count }, (_, offset) => ({ offset, body_bytes: 25 }));

  test("an answer cut at max_rows, saying so, is what the check expects", () => {
    expect(
      maxRowsCutFault(
        { isError: false, structuredContent: { rows: rows(10), truncated: true, truncated_by: "max_rows" } },
        10,
      ),
    ).toBeNull();
  });

  test("a refusal, an uncut answer or a cut of another size each fail the check, naming what was answered", () => {
    expect(maxRowsCutFault({ isError: true, content: [{ type: "text", text: "refused" }] }, 10)).toBe(
      "the read was refused: refused",
    );
    expect(
      maxRowsCutFault(
        { isError: false, structuredContent: { rows: rows(10), truncated: false, truncated_by: null } },
        10,
      ),
    ).toBe("10 rows, truncated false, truncated_by null");
    expect(
      maxRowsCutFault(
        { isError: false, structuredContent: { rows: rows(9), truncated: true, truncated_by: "max_rows" } },
        10,
      ),
    ).toBe('9 rows, truncated true, truncated_by "max_rows"');
  });
});
