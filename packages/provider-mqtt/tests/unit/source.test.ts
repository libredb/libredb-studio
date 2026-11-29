/**
 * A topic's Source tab: the document `mqttSourceDocument` builds from one read of that topic, and the source call that
 * answers it through `serve` of `@libredb/provider-sdk/testing`, so the answer crosses as the contract's frames and is
 * read by the SDK's source checks, the ones Studio's core runs on a source answer (docs/providers/CONTRACT.md, clause
 * C-115).
 *
 * The transport seam answers a script of the broker's packets, hand-encoded, and opens no socket.
 */
import { describe, expect, test } from "bun:test";
import { type CallContext, defineProvider, envReader, type OpenContext } from "@libredb/provider-sdk/calls";
import { serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { mqttSourceDocument } from "../../src/objects";
import { mqttProviderImpl } from "../../src/provider";
import type { MqttTopicRow, MqttTransport, MqttTransportFactory } from "../../src/session";

const CONNACK = Buffer.from([0x20, 0x03, 0x00, 0x00, 0x00]);
const SUBACK = Buffer.from([0x90, 0x04, 0x00, 0x01, 0x00, 0x00]);

/** One PUBLISH at QoS 0, hand-encoded, retained unless `retained` is false. */
function publish(topic: string, payload: string, retained = true): Buffer {
  const name = Buffer.from(topic, "utf8");
  const body = Buffer.concat([
    Buffer.from([(name.length >> 8) & 0xff, name.length & 0xff]),
    name,
    Buffer.from([0x00]),
    Buffer.from(payload, "utf8"),
  ]);
  return Buffer.concat([Buffer.from([retained ? 0x31 : 0x30, body.length]), body]);
}

/** A transport that answers every dial with `chunks`, then closes. */
function answering(chunks: readonly Buffer[]): MqttTransportFactory {
  return () => {
    const handlers = new Map<string, ((value: never) => void)[]>();
    const emit = (event: string, value?: unknown): void => {
      for (const handler of handlers.get(event) ?? []) (handler as (v: unknown) => void)(value);
    };
    const transport: MqttTransport = {
      write(): void {},
      on(event: string, handler: (value: never) => void): void {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      once(event: string, handler: () => void): void {
        if (event !== "ready") return;
        queueMicrotask(() => {
          handler();
          for (const chunk of chunks) emit("data", chunk);
          emit("close");
        });
      },
      destroy(): void {},
    };
    return { transport, readyEvent: "ready" };
  };
}

function callContext(): CallContext {
  return { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function openContext(): OpenContext {
  return {
    ...callContext(),
    engine: "mqtt",
    connectionId: "mqtt-test",
    connection: { host: "127.0.0.1", port: 1883, database: "#" },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: {
      readOnly: false,
      sendsStatements: true,
      allowExternalFileAccess: false,
      refuseWrites: false,
      managed: false,
      literalSeedFile: false,
    },
  };
}

/** The source document the served provider answers for `topic`, over a broker that answers `chunks` on every dial. */
async function servedSource(topic: string, chunks: readonly Buffer[]) {
  const provider = serve(defineProvider(manifest, mqttProviderImpl(answering(chunks))));
  const { handle } = await provider.open(openContext());
  const source = provider.objects?.source;
  if (source === undefined) throw new Error("the served provider offers no source call");
  return source(handle, { path: [topic], kind: "topic" }, callContext());
}

describe("a topic's Source tab", () => {
  /**
   * The Source tab opens a second read scoped to that one topic, which is the only read that keeps a payload.
   * The tree itself holds names only: a payload held per row is what makes a reader slow enough for a broker
   * to start dropping on its behalf.
   */
  test("the Source tab carries the payload and the facts, each in its own part", async () => {
    const document = await servedSource("plant/line1/state", [
      CONNACK,
      SUBACK,
      publish("plant/line1/state", '{"v":1}'),
    ]);
    expect(document.path).toEqual(["plant/line1/state"]);
    expect(document.parts).toHaveLength(2);
    const payload = document.parts[0] as unknown as Record<string, unknown>;
    expect(payload.label).toBe("Payload");
    expect(payload.language).toBe("json");
    expect(payload.text).toBe('{"v":1}');
    // `partial`, because this is the last message the broker sent and not the topic's history.
    expect(payload.form).toBe("partial");
    expect(payload.origin).toBe("stored");
    const metadata = document.parts[1] as unknown as Record<string, unknown>;
    expect(metadata.label).toBe("Metadata");
    // Real JSON, because the Source tab's caption says a rendered part is JSON and the body must be what
    // the caption claims: an earlier version was three plain-text lines under that sentence.
    expect(metadata.language).toBe("json");
    const facts = JSON.parse(String(metadata.text)) as Record<string, unknown>;
    expect(facts.retained).toBe(true);
    expect(facts.payloadBytes).toBe(7);
  });

  /**
   * A topic the broker did not send is not a topic that is absent, and the sentence has to say that: MQTT
   * delivers a retained message at subscribe time and a live one when it is published, and neither is a
   * listing a client can ask for.
   */
  test("a topic the read did not see gets the broker's own reason, not an empty payload", () => {
    const document = mqttSourceDocument(["ghost/topic"], "topic", undefined);
    const part = document.parts[0] as unknown as Record<string, unknown>;
    expect(part.label).toBe("Payload");
    expect(String(part.unavailable)).toMatch(/not a topic that is absent/);
    expect(part.text).toBeUndefined();
  });

  test("a message with no lifetime says the broker named none, rather than showing a zero", () => {
    const row: MqttTopicRow = { retained: true, payloadBytes: 3 };
    const facts = JSON.parse(
      String((mqttSourceDocument(["a"], "topic", row).parts[1] as unknown as Record<string, unknown>).text),
    ) as Record<string, unknown>;
    // Null, not zero: the broker named no lifetime, which is not the same as naming none left.
    expect(facts.lifetimeSeconds).toBeNull();
    expect(String(facts.lifetimeNote)).toMatch(/carried no Message Expiry Interval/);
  });

  test("a lifetime is reported as the server's answer, with the reason nothing is computed from it", () => {
    const row: MqttTopicRow = { retained: false, payloadBytes: 3, lifetimeSeconds: 1000 };
    const facts = JSON.parse(
      String((mqttSourceDocument(["a"], "topic", row).parts[1] as unknown as Record<string, unknown>).text),
    ) as Record<string, unknown>;
    expect(facts.lifetimeSeconds).toBe(1000);
    expect(String(facts.lifetimeNote)).toMatch(/The server's own answer/);
    expect(String(facts.lifetimeNote)).toMatch(/nothing is computed from it/);
  });

  /**
   * A broker delivers a live publish of 0 bytes as a message (a retained one of 0 bytes clears the retained message
   * instead), and a payload may be only whitespace. Neither is a text to show: the source facet never answers an empty
   * part (docs/providers/CONTRACT.md, clause C-115), so the payload part is the engine's statement of what it read.
   */
  test("an empty or blank payload is answered as the engine's statement, never an empty part, and its document passes the served source call's checks", async () => {
    const topic = "plant/line1/empty";
    const cases: [string, string][] = [
      ["", `The last message on "${topic}" carried an empty payload (0 bytes).`],
      [" \n\t", `The last message on "${topic}" carried only blank characters (3 bytes).`],
    ];
    for (const [payload, sentence] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so each answer is its own payload's.
      const document = await servedSource(topic, [CONNACK, SUBACK, publish(topic, payload, false)]);
      expect(document.parts[0]).toEqual({ id: "payload", label: "Payload", unavailable: sentence, statement: true });
      expect(document.parts[1]).toMatchObject({ id: "metadata", label: "Metadata", language: "json" });
    }
    // The document builder answers a row of 0 bytes, and one whose payload the read did not keep, the same way.
    const empty: MqttTopicRow = { retained: true, payloadBytes: 0 };
    const unkept: MqttTopicRow = { retained: false, payloadBytes: 3 };
    expect(mqttSourceDocument(["a"], "topic", empty).parts[0]).toEqual({
      id: "payload",
      label: "Payload",
      unavailable: 'The last message on "a" carried an empty payload (0 bytes).',
      statement: true,
    });
    expect(mqttSourceDocument(["a"], "topic", unkept).parts[0]).toEqual({
      id: "payload",
      label: "Payload",
      unavailable: 'The last message on "a" carried a payload this read did not keep (3 bytes).',
      statement: true,
    });
  });
});
