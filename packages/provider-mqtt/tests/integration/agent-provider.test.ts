/**
 * The MQTT agent path end to end through the package's record: an agent-mode open is a handshake that subscribes to
 * nothing and withdraws the source, the key scan and the overview panel; the closed table is refused before the
 * network; each read writes its full packets and answers the metadata-only projection with its window and its
 * completeness sentence; the budgets' edges; failures by kind; and the surfaces left to the package answering their
 * reasons.
 *
 * Every call goes through `serve` of `@libredb/provider-sdk/testing`, so each request and answer crosses as the
 * contract's frames and each answer is read by the SDK's checks, the refinement's withdrawals included. A scripted
 * broker sits behind the transport seam, so no socket is opened. A failure is the SDK's `providerError` value of its
 * kind, read under `PROVIDER_ERROR_KEY` as Studio's core reads it. The one spy is on `Date.now`, restored after its
 * test, so the time a read-only execute has left is the deadline less one fixed moment.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  type CallContext,
  CallRefusalError,
  defineProvider,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type OpenContext,
  type OpenPolicy,
  type ProviderImpl,
  type ReadBudget,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type ServedHandle, serve } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { MQTT_AGENT_MIN_STATEMENT_MS, MQTT_COMPLETENESS } from "../../src/agent-read";
import { MQTT_AGENT_SENTENCES } from "../../src/agent-statement";
import { MQTT_AGENT_WITHHELD } from "../../src/agent-surface";
import { mqttProviderImpl } from "../../src/provider";
import { type FakeBrokerScript, fakeBroker, subscribeFilters } from "../helpers/fake-broker";

const BUDGET: ReadBudget = { maxRows: 100, maxBytes: 100_000 };

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};
const READ_ONLY: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };
const OPERATIONS: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: false };

/** A fabricated credential, generated at run time, so no answer can carry a real one. */
const SECRET = `pw-${crypto.randomUUID()}`;

/**
 * Topics whose names stand for the people and devices behind them; none may reach an agent answer. The payloads are
 * letters no answer's figures or sentences can spell.
 */
const PEOPLE = [
  { topic: "homes/ayse-yilmaz/door", payload: "OPEN-SECRET-PAYLOAD" },
  { topic: "people/alice/heart-rate", payload: "Qx" },
  { topic: "factory/press-7/temp", payload: "Qz.j", retain: false },
] as const;

afterEach(() => {
  // Only the time budget's test spies on Date.now; restoring here keeps a failing assertion from leaking the spy.
  (Date.now as unknown as { mockRestore?: () => void }).mockRestore?.();
});

function callContext(deadline = Date.now() + 60_000): CallContext {
  return { deadline, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function openContext(policy: OpenPolicy): OpenContext {
  return {
    ...callContext(),
    engine: "mqtt",
    connectionId: "mqtt-agent",
    // The connection's own discovery filter, which no agent read uses.
    connection: { host: "127.0.0.1", port: 1883, database: "sensors/#", user: "agent-reader", password: SECRET },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

/** A session opened under `policy` over a scripted broker. */
async function opened(policy: OpenPolicy, script: FakeBrokerScript = { messages: PEOPLE, end: "disconnect" }) {
  const broker = fakeBroker(script);
  const provider: ProviderImpl<ServedHandle> = serve(defineProvider(manifest, mqttProviderImpl(broker.factory)));
  const answer = await provider.open(openContext(policy));
  return { provider, handle: answer.handle, broker };
}

/** A read-only execute of `statement` under `budget`, with the host's page of the budget's rows plus one. */
function readOnly(
  provider: ProviderImpl<ServedHandle>,
  handle: ServedHandle,
  statement: string,
  budget: ReadBudget = BUDGET,
  ctx: CallContext = callContext(),
  mode?: "estimate-plan",
) {
  return provider.console.execute(
    handle,
    {
      statement,
      page: { limit: budget.maxRows + 1, offset: 0 },
      readOnly: { budget, ...(mode === undefined ? {} : { mode }) },
    },
    ctx,
  );
}

/** Every row of an execute answer's one result, keyed by column. */
async function rowsOf(answer: ExecuteAnswer): Promise<Record<string, unknown>[]> {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const names = result?.columns.map((column) => column.name) ?? [];
  const batch = await result?.next({ maxRows: 1000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
  expect(batch?.done).toBe(true);
  return (batch?.rows ?? []).map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]])));
}

/** What a call rejected with. */
async function rejection(promise: Promise<unknown> | undefined): Promise<unknown> {
  if (promise === undefined) throw new Error("the call is not served");
  return promise.then(
    (answer) => {
      throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The provider error record a thrown value carries, read as Studio's core reads it: the own property alone. */
function recordOf(error: unknown): unknown {
  expect(error).toBeInstanceOf(Error);
  return Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value;
}

/** The rules of a refusal the SDK's host-side checks raised before the provider was called. */
function hostRules(error: unknown): string[] {
  expect(error).toBeInstanceOf(CallRefusalError);
  return (error as CallRefusalError).refusals.map((refusal) => refusal.rule);
}

const types = (packets: readonly Buffer[]) => packets.map((bytes) => (bytes[0] as number) >> 4);

const expectNoWithheld = (text: string) => {
  for (const { topic, payload } of PEOPLE) {
    expect(text).not.toContain(topic);
    expect(text).not.toContain(payload);
  }
  for (const word of ["ayse", "alice", "press-7", "agent-reader", SECRET, "sensors"]) {
    expect(text).not.toContain(word);
  }
};

describe("an agent-mode open", () => {
  test("an agent-mode open subscribes to nothing and withdraws source, key scan and the overview panel", async () => {
    for (const policy of [READ_ONLY, OPERATIONS]) {
      const { provider, handle, broker } = await opened(policy);
      // CONNECT and DISCONNECT only: a handshake that proves the broker answers and accepts the credentials.
      expect(broker.connections.map(types)).toEqual([[1, 14]]);
      const withdrawn = [
        provider.objects?.source?.(handle, { path: ["plant/a"], kind: "topic" }, callContext()),
        provider.objects?.keyScan?.(handle, { cursor: "0", count: 10 }, callContext()),
        provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext()),
      ];
      for (const call of withdrawn) expect(hostRules(await rejection(call))).toEqual(["facet-not-offered"]);
      // Nothing more reached the broker.
      expect(broker.connections).toHaveLength(1);
    }
  });

  test("a refused handshake fails the open", async () => {
    const broker = fakeBroker({ connackCode: 0x86 });
    const provider = serve(defineProvider(manifest, mqttProviderImpl(broker.factory)));
    const error = await rejection(provider.open(openContext(READ_ONLY)));
    expect((error as Error).message).toContain("the username or password is wrong");
    expect(recordOf(error)).toEqual({ kind: "query" });
  });

  test("health and a statement sent without the read-only execute answer their reasons, and nothing is sent", async () => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const health = await rejection(provider.health(handle, callContext()));
    expect((health as Error).message).toBe(MQTT_AGENT_WITHHELD.health);
    expect(recordOf(health)).toEqual({ kind: "query" });
    const { handle: operations, provider: operationsProvider } = await opened(OPERATIONS);
    const statement = await rejection(
      operationsProvider.console.execute(
        operations,
        { statement: '{"read": "window"}', page: { limit: 10, offset: 0 } },
        callContext(),
      ),
    );
    expect((statement as Error).message).toBe(MQTT_AGENT_WITHHELD.query);
    expect(recordOf(statement)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(broker.connections).toHaveLength(1);
  });
});

describe("the closed table, refused before the network", () => {
  test.each([
    ['{"read": "publish", "topic": "a"}', MQTT_AGENT_SENTENCES.notARead],
    ['{"read": "window", "will": {"topic": "a"}}', MQTT_AGENT_SENTENCES.keys],
    ['{"read": "topic", "topic": "plant/+/temp"}', MQTT_AGENT_SENTENCES.wildcard],
    ['{"read": "topic", "topic": "$share/g/plant/a"}', MQTT_AGENT_SENTENCES.dollar],
    ["SUBSCRIBE #", MQTT_AGENT_SENTENCES.notObject],
  ])("%s", async (statement, message) => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const error = await rejection(readOnly(provider, handle, statement));
    expect((error as Error).message).toBe(message);
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    // Only the open's handshake ever reached the broker.
    expect(broker.connections).toHaveLength(1);
  });

  test("an estimate is refused before anything is sent", async () => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const error = await rejection(
      readOnly(provider, handle, '{"read": "window"}', BUDGET, callContext(), "estimate-plan"),
    );
    expect((error as Error).message).toBe("MQTT composes no estimating plan for the agent");
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(broker.connections).toHaveLength(1);
  });

  test("a time left that cannot hold a whole window is refused, at one millisecond under the least and not at it", async () => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const now = Date.now();
    spyOn(Date, "now").mockReturnValue(now);
    const error = await rejection(
      readOnly(provider, handle, '{"read": "window"}', BUDGET, callContext(now + MQTT_AGENT_MIN_STATEMENT_MS - 1)),
    );
    expect((error as Error).message).toBe(
      "Read-only execution exceeded the time budget: an MQTT agent read listens for a 3,000 ms window and needs at least 4,000 ms with the dial, and this read was given 3,999 ms. A window is never shortened, so nothing was sent.",
    );
    // Refused before anything was sent, so it keeps that kind rather than the time budget's.
    expect(recordOf(error)).toEqual({ kind: "refused-before-send", outcome: "not-sent" });
    expect(broker.connections).toHaveLength(1);
    const admitted = await readOnly(
      provider,
      handle,
      '{"read": "window"}',
      BUDGET,
      callContext(now + MQTT_AGENT_MIN_STATEMENT_MS),
    );
    expect(await rowsOf(admitted)).toHaveLength(1);
    expect(broker.connections).toHaveLength(2);
  });
});

describe("the reads", () => {
  test("the window read writes CONNECT, one SUBSCRIBE to # and DISCONNECT, and answers totals with no topic name", async () => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const answer = await readOnly(provider, handle, '{"read": "window"}');
    const written = broker.connections[1] as Buffer[];
    expect(types(written)).toEqual([1, 8, 14]);
    expect(subscribeFilters(written[1] as Buffer)).toEqual(["#"]);
    const [row] = await rowsOf(answer);
    expect(row).toMatchObject({
      stop_reason: "server-disconnect",
      scope: "incomplete",
      broker_reason_code: null,
      topics_seen: 3,
      messages: 3,
      retained_messages: 2,
      payload_bytes: 19 + 2 + 4,
      messages_lost: 0,
    });
    expect(answer.warnings?.map((warning) => warning.message)).toEqual([
      expect.stringContaining(
        "Studio listened to every topic (the filter #, which never matches a topic under a $ root) for ",
      ),
      MQTT_COMPLETENESS,
    ]);
    expectNoWithheld(JSON.stringify({ row, warnings: answer.warnings }));
  });

  test("the topic read subscribes to the exact topic and answers its metadata, never its payload or its name", async () => {
    const { provider, handle, broker } = await opened(READ_ONLY);
    const answer = await readOnly(provider, handle, '{"read": "topic", "topic": "people/alice/heart-rate"}');
    const written = broker.connections[1] as Buffer[];
    expect(types(written)).toEqual([1, 8, 14]);
    expect(subscribeFilters(written[1] as Buffer)).toEqual(["people/alice/heart-rate"]);
    const [row] = await rowsOf(answer);
    expect(row).toMatchObject({ seen: true, messages: 1, retained: true, delivered_qos: 0, payload_bytes: 2 });
    expectNoWithheld(JSON.stringify(row));
  });

  test("an answer past the byte budget is refused, never truncated", async () => {
    const { provider, handle } = await opened(READ_ONLY);
    const error = await rejection(readOnly(provider, handle, '{"read": "window"}', { maxRows: 100, maxBytes: 10 }));
    expect((error as Error).message).toMatch(/^Read-only execution exceeded the byte budget: \d+ bytes > 10 allowed$/);
    expect(recordOf(error)).toEqual({ kind: "byte-budget-refusal" });
  });

  test("a transport failure is worded by its kind and names no address", async () => {
    // The open's handshake reaches the broker, and the read's connection fails as it opens.
    const handshake = fakeBroker({ end: "disconnect" });
    const failing = fakeBroker({ transportError: "connect ECONNREFUSED 10.20.30.40:1883" });
    let dials = 0;
    const provider = serve(
      defineProvider(
        manifest,
        mqttProviderImpl((options) => {
          dials += 1;
          return (dials === 1 ? handshake : failing).factory(options);
        }),
      ),
    );
    const { handle } = await provider.open(openContext(READ_ONLY));
    const error = await rejection(readOnly(provider, handle, '{"read": "window"}'));
    expect((error as Error).message).toBe(
      "The broker could not be reached for the read. The transport's and the broker's own words are not passed on to agent mode, since they can name an address.",
    );
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect(dials).toBe(2);
  });
});
