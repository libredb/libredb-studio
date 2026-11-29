/**
 * What the package's doc (docs/kafka.md) states for an operator: the further hosts a broker's metadata chooses, the SSH
 * tunnel refusal, and the client work a broker drives (decompression, SCRAM iterations, re-authentication), each an
 * accepted limitation; and the measurements table, whose every number is the package's own, read from its source or
 * its behaviour here, so a row that disagrees with the code fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { envReader } from "@libredb/provider-sdk/calls";
import manifest from "../../libredb-provider.json" with { type: "json" };
import type { KafkaReadClient } from "../../src/client";
import { kafkaConnectionOptions } from "../../src/connection-options";
import { KAFKA_TOPIC_LIST_CAP } from "../../src/objects";
import { kafkaProviderImpl } from "../../src/provider";
import { KAFKA_CELL_LIMIT, KAFKA_RESULT_BYTE_BUDGET } from "../../src/read";

const DOC = readFileSync(path.join(import.meta.dir, "..", "..", "docs", "kafka.md"), "utf8");

/**
 * The paragraph of the doc that holds `sentence`: the run of non-blank lines around it, since the doc writes one
 * sentence per line and a blank line between paragraphs. Undefined where no paragraph holds it.
 */
function paragraphHolding(sentence: string): string | undefined {
  return DOC.split(/\n\s*\n/).find((paragraph) => paragraph.includes(sentence));
}

/** Whether `sentence` stands in a paragraph the doc opens as an accepted limitation. */
function acceptedLimitation(sentence: string): string | undefined {
  const paragraph = paragraphHolding(sentence);
  return paragraph?.startsWith("**Accepted limitation") ? paragraph : undefined;
}

/** The measurements table's rows, in the doc's "Measurements" section, each constant's name to the value it states. */
function measurements(): Map<string, string> {
  const start = DOC.indexOf("\n## Measurements\n");
  if (start < 0) throw new Error("the doc has no Measurements section");
  const rest = DOC.slice(start + 1);
  const end = rest.indexOf("\n## ");
  const section = end < 0 ? rest : rest.slice(0, end);
  const rows = section.split("\n").filter((line) => /^\| `[A-Za-z_]+` \| `[^`]+` \|/.test(line));
  return new Map(
    rows.map((line) => {
      const [, name, value] = /^\| `([A-Za-z_]+)` \| `([^`]+)` \|/.exec(line) as RegExpExecArray;
      return [name as string, value as string];
    }),
  );
}

describe("the doc's accepted limitations", () => {
  test("paragraphHolding finds the paragraph of a sentence alone, and no paragraph for a sentence the doc lacks", () => {
    const heading = paragraphHolding("# Apache Kafka provider package");
    expect(heading).toBe("# Apache Kafka provider package");
    expect(paragraphHolding(`a sentence no doc holds ${crypto.randomUUID()}`)).toBeUndefined();
  });

  test("the broker's metadata chooses the further hosts, with the connection's credentials", () => {
    const paragraph = acceptedLimitation(
      "A Kafka broker's metadata chooses the further hosts Studio connects to, with the connection's SASL credentials",
    );
    expect(paragraph).toBeDefined();
    expect(paragraph).toContain(
      "Use TLS with verify-full so credentials reach only hosts whose certificate the configured CA vouches for.",
    );
  });

  test("a Kafka connection refuses an SSH tunnel, for the same reason", () => {
    expect(acceptedLimitation("A Kafka connection refuses an SSH tunnel")).toBeDefined();
  });

  test("the client's decompression before any bound is stated as accepted", () => {
    const paragraph = acceptedLimitation("decompresses every batch of a fetch response whole");
    expect(paragraph).toBeDefined();
    expect(paragraph).toContain("about 1,029 to 1 for gzip and 32,692 to 1 for zstd");
  });

  test("the SCRAM work a broker chooses is stated as accepted", () => {
    expect(
      acceptedLimitation(
        "The Kafka client's SCRAM exchange runs PBKDF2 over the password as many times as the broker's first SCRAM answer asks, checking only the lower bound, while Apache Kafka 4.3.1 stores no credential above 16,384 iterations",
      ),
    ).toBeDefined();
  });

  test("the re-authentication a broker's session lifetime drives is stated as accepted", () => {
    expect(
      acceptedLimitation(
        "A broker that answers a SASL authentication with a session lifetime (KIP-368) has the Kafka client authenticate again at 80% of it, for as long as the connection is open and with no floor",
      ),
    ).toBeDefined();
  });
});

describe("the doc's measurements", () => {
  test("the measurements table states the package's constants", async () => {
    // The two constants provider.ts and connection-options.ts keep to themselves are read from their behaviour: the
    // editor's read bound from the refusal of a limit past it, which the parse makes before any client call, and the
    // default port from the options a connection with no port is read to.
    const unreached = new Proxy({} as KafkaReadClient, {
      get: () => {
        throw new Error("the refusal reached the client");
      },
    });
    const refusal = await kafkaProviderImpl(async () => unreached)
      .console.execute(
        { client: unreached, agentMode: false },
        { statement: '{"topic":"orders","limit":1000000}', page: { limit: 501, offset: 0 } },
        { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) },
      )
      .then(
        () => undefined,
        (error: unknown) => (error as Error).message,
      );
    const readLimit = /from 1 to (\d+)$/.exec(refusal ?? "")?.[1];
    if (readLimit === undefined) throw new Error(`the refusal names no read limit: ${refusal}`);
    const defaultPort = kafkaConnectionOptions({ connection: { host: "h" } }, 1000).broker.port;
    expect(manifest.engines[0].connection.defaults.port).toBe(defaultPort);
    expect(Object.fromEntries(measurements())).toEqual({
      KAFKA_READ_ROW_LIMIT: readLimit,
      KAFKA_RESULT_BYTE_BUDGET: String(KAFKA_RESULT_BYTE_BUDGET),
      KAFKA_CELL_LIMIT: String(KAFKA_CELL_LIMIT),
      KAFKA_TOPIC_LIST_CAP: String(KAFKA_TOPIC_LIST_CAP),
      KAFKA_DEFAULT_PORT: String(defaultPort),
    });
  });
});
