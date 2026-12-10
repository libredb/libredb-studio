/**
 * The Oxia record's agent path, served as Studio's host reaches it: the read-only execute only on the agent read-only
 * profile's session, each read's calls pinned whole, the shard map read afresh for every command, a key count refused
 * past the row budget rather than cut, every failure worded by its category, and the object surface of a session
 * opened for either agent profile, which names no key and reads no value. An editor session keeps every read it had.
 */
import { describe, expect, test } from "bun:test";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import type { EngineGrant } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { OXIA_AGENT_COUNT_SENTENCES, OXIA_AGENT_FAILURE_SENTENCES } from "../../src/agent-metadata-read";
import { OXIA_AGENT_SENTENCES } from "../../src/cli/agent-statement";
import { OxiaError } from "../../src/error-table";
import { type OxiaFailure, QueryError, RefusedBeforeSendError } from "../../src/errors";
import { TIME_BUDGET_PREFIX } from "../../src/read-only-budget";
import type { OxiaClient } from "../../src/client";
import { shardFor } from "../../src/routing";
import {
  createFakeOxiaClient,
  type FakeOxiaCall,
  type FakeOxiaClient,
  type FakeOxiaRecord,
} from "../helpers/fake-client";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  CLOCK,
  EDITOR,
  fakeWire,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

/** The contract kind a refusal carries, which Studio reads. */
const errorKind = (error: unknown): unknown => (error as OxiaFailure | undefined)?.kind;

const BUDGET = { maxResultRows: 5, maxResultBytes: 64 * 1024, statementTimeoutMs: 10_000 };
const READ_ONLY: OpenPolicy = AGENT_STATEMENTS;
const OPERATIONS: OpenPolicy = AGENT_METADATA;
const encode = (text: string) => new TextEncoder().encode(text);

const SURFACE_REFUSED =
  "An Oxia handle opened for agent mode answers only the agent's metadata reads, and lists no key or value: key names count as stored values.";

const SECRET_KEY = "/admin/policies/tenant-secret-marker";
const SECRET_VALUE = "value-secret-marker";

/** Four keys under /admin/, three under /ledgers/, one ephemeral, one under a partition key. */
const RECORDS: readonly FakeOxiaRecord[] = [
  { key: SECRET_KEY, value: encode(SECRET_VALUE) },
  { key: "/admin/policies/b", value: encode("b") },
  { key: "/admin/policies/c", value: encode("c") },
  { key: "/admin/clusters/x", value: encode("x") },
  { key: "/ledgers/1" },
  { key: "/ledgers/2" },
  { key: "/ledgers/3" },
  { key: "/sessions/live", value: encode("e"), sessionId: "41", clientIdentity: "identity-secret-marker" },
  { key: "/pk/1", value: encode("pk"), partitionKey: "tenant-a" },
];

function build(policy: OpenPolicy = READ_ONLY, records: readonly FakeOxiaRecord[] = RECORDS) {
  const fake = createFakeOxiaClient({ order: "hierarchical", records });
  const provider = servedProvider({ policy }, served({ loadWire: fakeWire(fake).loadWire }));
  return { provider, fake };
}

async function connected(policy: OpenPolicy = READ_ONLY, records?: readonly FakeOxiaRecord[]) {
  const built = build(policy, records);
  await built.provider.connect();
  return built;
}

/** The calls made after `from`, as the pinned requests. */
function callsAfter(fake: FakeOxiaClient, from: number) {
  return fake.calls.slice(from).map((call) => {
    const pinned: { rpc: string; shard?: string; gets?: FakeOxiaCall["gets"]; range?: FakeOxiaCall["range"] } = {
      rpc: call.rpc,
    };
    if (call.shard !== undefined) pinned.shard = call.shard;
    if (call.gets !== undefined) pinned.gets = call.gets;
    if (call.range !== undefined) pinned.range = call.range;
    return pinned;
  });
}

describe("queryReadOnly's profile", () => {
  test("an editor handle, and an operations handle, are refused before anything is sent", async () => {
    for (const policy of [EDITOR, OPERATIONS]) {
      // oxlint-disable-next-line no-await-in-loop -- each handle is opened and asked on its own.
      const { provider, fake } = await connected(policy);
      const before = fake.calls.length;
      // Studio's host refuses a read-only execute on a session that is not the agent's (`checkReadOnlyRequest`).
      // oxlint-disable-next-line no-await-in-loop -- each handle is opened and asked on its own.
      expect(await rejection(provider.queryReadOnly("shards", BUDGET))).toBeInstanceOf(Error);
      expect(fake.calls.length).toBe(before);
    }
  });

  test("a disconnected provider is refused, and no estimate is composed", async () => {
    const { provider } = build();
    expect(() => provider.queryReadOnly("shards", BUDGET)).toThrow("Provider is not connected");
    await provider.connect();
    const estimate = await rejection(provider.queryReadOnly("shards", BUDGET, "estimate-plan"));
    expect(estimate).toBeInstanceOf(RefusedBeforeSendError);
    expect((estimate as Error).message).toBe("Oxia composes no estimating plan for the agent");
  });

  test("a command outside the table is refused in the agent's words before anything is sent", async () => {
    const { provider, fake } = await connected();
    const before = fake.calls.length;
    const outside = await rejection(provider.queryReadOnly("range-scan --prefix /admin/", BUDGET));
    expect(outside).toBeInstanceOf(RefusedBeforeSendError);
    expect((outside as Error).message).toBe(OXIA_AGENT_SENTENCES.metadataOnly);
    expect(((await rejection(provider.queryReadOnly("get -p tenant-a /pk/1", BUDGET))) as Error).message).toContain(
      OXIA_AGENT_SENTENCES.flags,
    );
    expect(fake.calls.length).toBe(before);
  });
});

describe("the reads", () => {
  test("shards reads the shard map afresh, every time, and answers its counts", async () => {
    const { provider, fake } = await connected();
    const from = fake.calls.length;
    const first = await provider.queryReadOnly("shards", BUDGET);
    await provider.queryReadOnly("shards", BUDGET);
    expect(first.rows).toEqual([{ namespace: "default", shards: 3, leaders: 1 }]);
    expect(callsAfter(fake, from)).toEqual([{ rpc: "GetShardAssignments" }, { rpc: "GetShardAssignments" }]);
  });

  test("get sends one EQUAL get with its value on the key's own shard, no index or partition key", async () => {
    const { provider, fake } = await connected();
    const from = fake.calls.length;
    const result = await provider.queryReadOnly(`get ${SECRET_KEY}`, BUDGET);
    const calls = callsAfter(fake, from);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ rpc: "GetShardAssignments" });
    expect(calls[1]).toMatchObject({
      rpc: "Read",
      gets: [{ key: SECRET_KEY, includeValue: true, comparison: "EQUAL" }],
    });
    expect(result.rows[0]).toMatchObject({ exists: true, value_bytes: SECRET_VALUE.length, ephemeral: false });
    const text = JSON.stringify(result);
    expect(text).not.toContain("tenant-secret-marker");
    expect(text).not.toContain(SECRET_VALUE);
  });

  test("an ephemeral key is flagged, never its session id or client identity", async () => {
    const { provider } = await connected();
    const result = await provider.queryReadOnly("get /sessions/live", BUDGET);
    expect(result.rows[0]).toMatchObject({ exists: true, ephemeral: true });
    expect(JSON.stringify(result)).not.toMatch(/identity-secret-marker|"41"/);
  });

  test("a key stored under a partition key is found by asking every shard, with no value, then reading it", async () => {
    const { provider, fake } = await connected();
    const from = fake.calls.length;
    const result = await provider.queryReadOnly("get /pk/1", BUDGET);
    expect(result.rows[0]).toMatchObject({ exists: true, value_bytes: 2 });
    for (const call of callsAfter(fake, from).filter((call) => call.rpc === "Read")) {
      for (const get of call.gets ?? []) {
        expect(get).toEqual({ key: "/pk/1", includeValue: get.includeValue, comparison: "EQUAL" });
      }
    }
  });

  test("a missing key answers that it does not exist", async () => {
    const { provider } = await connected();
    const result = await provider.queryReadOnly("get /admin/none", BUDGET);
    expect(result.rows[0]?.exists).toBe(false);
  });

  test("a key two shards hold under different partition keys is refused without its name", async () => {
    const shards = createFakeOxiaClient({ order: "hierarchical", records: [] });
    const snapshot = await shards.getSnapshot({ signal: new AbortController().signal, deadline: Date.now() + 1_000 });
    const home = shardFor(snapshot, "/twice").id;
    // Two partition keys whose shards differ from each other and from the key's own.
    const partitions = new Map<string, string>();
    for (let index = 0; partitions.size < 2; index += 1) {
      const id = shardFor(snapshot, "/twice", `p-${index}`).id;
      if (id !== home && !partitions.has(id)) partitions.set(id, `p-${index}`);
    }
    const { provider } = await connected(
      READ_ONLY,
      [...partitions.values()].map((partitionKey) => ({ key: "/twice", partitionKey })),
    );
    const error = await rejection(provider.queryReadOnly("get /twice", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(OXIA_AGENT_COUNT_SENTENCES.manyHolders(2));
    expect((error as Error).message).not.toContain("/twice");
  });

  test("list counts every key of the namespace, listing the whole range on every shard, and answers no key", async () => {
    const { provider, fake } = await connected();
    const from = fake.calls.length;
    const result = await provider.queryReadOnly("list", { ...BUDGET, maxResultRows: 9 });
    expect(result.rows).toEqual([{ keys: 9 }]);
    expect(JSON.stringify(result)).not.toContain("tenant-secret-marker");
    const calls = callsAfter(fake, from);
    expect(calls[0]).toEqual({ rpc: "GetShardAssignments" });
    // The key-order probe reads no value; the count lists the whole range of every shard and nothing narrower.
    expect(calls.every((call) => ["GetShardAssignments", "List", "Read"].includes(call.rpc))).toBe(true);
    for (const call of calls) for (const get of call.gets ?? []) expect(get.includeValue).toBe(false);
    const whole = calls.filter(
      (call) => call.rpc === "List" && call.range?.startInclusive === "" && call.range.endExclusive === "",
    );
    expect(new Set(whole.map((call) => call.shard)).size).toBe(3);
    for (const call of whole) expect(call.range?.secondaryIndexName).toBeUndefined();
  });

  test.each([
    "list --prefix /admin/policies/",
    "list -s /ledgers/ -e /ledgers//",
    "list /a /z",
    "list a",
    "list --key-min=a",
    "oxia client list --prefix x",
  ])("%s, a count the request bounds, is refused before anything is sent", async (text) => {
    const { provider, fake } = await connected();
    const before = fake.calls.length;
    const refused = await rejection(provider.queryReadOnly(text, BUDGET));
    expect(refused).toBeInstanceOf(RefusedBeforeSendError);
    expect((refused as Error).message).toBe(OXIA_AGENT_SENTENCES.rangeCount);
    expect(fake.calls.length).toBe(before);
  });

  test("a count of exactly the row budget is answered; one past it is refused, never cut", async () => {
    const { provider } = await connected();
    expect((await provider.queryReadOnly("list", { ...BUDGET, maxResultRows: 9 })).rows).toEqual([{ keys: 9 }]);
    const pastEight = await rejection(provider.queryReadOnly("list", { ...BUDGET, maxResultRows: 8 }));
    expect((pastEight as Error).message).toBe(OXIA_AGENT_COUNT_SENTENCES.overRows(8));
    expect(errorKind(pastEight)).toBe("row-budget-refusal");
    const pastFive = await rejection(provider.queryReadOnly("list", BUDGET));
    expect((pastFive as Error).message).toBe(OXIA_AGENT_COUNT_SENTENCES.overRows(5));
    expect(errorKind(pastFive)).toBe("row-budget-refusal");
  });

  test("a count Studio could not read to the namespace's end is refused", async () => {
    const long = "k".repeat(60_000);
    const records = Array.from({ length: 150 }, (_, index) => ({ key: `/long/${index}-${long}` }));
    const { provider } = await connected(READ_ONLY, records);
    const unread = await rejection(provider.queryReadOnly("list", { ...BUDGET, maxResultRows: 500 }));
    expect((unread as Error).message).toBe(OXIA_AGENT_COUNT_SENTENCES.overBytes);
    // Studio's own read cap of the count, not the read's byte budget: no budget refusal class.
    expect(errorKind(unread)).toBe("query");
  });
});

describe("the failures", () => {
  test("an Oxia failure is worded by its category; the server's words never reach the agent", async () => {
    const { provider, fake } = await connected();
    fake.failNext({ rpc: "Read" }, new OxiaError("namespace-not-found", { rpc: "Read" }));
    expect(((await rejection(provider.queryReadOnly(`get ${SECRET_KEY}`, BUDGET))) as Error).message).toBe(
      OXIA_AGENT_FAILURE_SENTENCES.refused("namespace-not-found"),
    );
    fake.failNext({ rpc: "GetShardAssignments" }, new OxiaError("unauthenticated", { rpc: "GetShardAssignments" }));
    expect(((await rejection(provider.queryReadOnly("shards", BUDGET))) as Error).message).toBe(
      OXIA_AGENT_FAILURE_SENTENCES.refused("unauthenticated"),
    );
  });

  test("the read's deadline is read at one instant of the clock, so no call of it outlasts the call", async () => {
    const fake = createFakeOxiaClient({ order: "hierarchical", records: RECORDS });
    const deadlines: number[] = [];
    const client: OxiaClient = {
      ...fake,
      getSnapshot: (options) => {
        deadlines.push(options.deadline);
        return fake.getSnapshot(options);
      },
    };
    // From the read on, every reading of the record's clock is half a second after the one before.
    let ticking = false;
    let tick = 0;
    const now = () => CLOCK.now() + (ticking ? 500 * tick++ : 0);
    const provider = servedProvider({ policy: READ_ONLY }, served({ loadWire: fakeWire(client).loadWire, now }));
    await provider.connect();
    ticking = true;
    await provider.queryReadOnly("shards", BUDGET);
    // The context's deadline is BUDGET's 10 s from the clock's mark, which the first reading answers.
    expect(deadlines.at(-1)).toBe(CLOCK.now() + BUDGET.statementTimeoutMs);
  });

  test("a deadline is the time budget's refusal", async () => {
    const { provider, fake } = await connected();
    fake.failNext({ rpc: "GetShardAssignments" }, new OxiaError("deadline-exceeded"));
    const refused = await rejection(provider.queryReadOnly("shards", BUDGET));
    expect((refused as Error).message).toBe(`${TIME_BUDGET_PREFIX}: no answer within 10000ms`);
    expect(errorKind(refused)).toBe("time-budget-refusal");
  });

  test("a defect passes on as it is", async () => {
    const { provider, fake } = await connected();
    fake.failNext({ rpc: "GetShardAssignments" }, new TypeError("a defect"));
    expect(((await rejection(provider.queryReadOnly("shards", BUDGET))) as Error).message).toContain("a defect");
  });
});

describe("a handle opened for an agent-mode profile", () => {
  test.each([
    ["read-only", READ_ONLY],
    ["operations", OPERATIONS],
  ] as const)(
    "%s: the editor's command path, the Keys panel and a key's listing and source are refused",
    async (_n, policy) => {
      const { provider, fake } = await connected(policy);
      const before = fake.calls.length;
      // The read-only profile's session takes no plain execute, which Studio's host refuses before the record
      // (`checkReadOnlyRequest`); the operations profile's session sends one to the record, which refuses it.
      const command = (await rejection(provider.query(`get ${SECRET_KEY}`))) as Error;
      if (policy === OPERATIONS) expect(command.message).toBe(SURFACE_REFUSED);
      else expect(command.message).toContain('"/readOnly"');
      for (const refused of [
        provider.scanKeysPage({ cursor: "0", count: 10 }),
        provider.listObjects([], "key"),
        provider.readObjectSource([SECRET_KEY], "key"),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal read in turn.
        expect(((await rejection(refused)) as Error).message).toBe(SURFACE_REFUSED);
      }
      expect(fake.calls.length).toBe(before);
    },
  );

  test.each([
    ["read-only", READ_ONLY],
    ["operations", OPERATIONS],
  ] as const)(
    "%s: the shard listing, the counts, a shard's Source and health name no key or value",
    async (_n, policy) => {
      const { provider } = await connected(policy);
      const answers = [
        await provider.countObjects([]),
        await provider.listObjects([], "shard"),
        await provider.readObjectSource(["0"], "shard"),
        await provider.getHealth(),
      ];
      const text = JSON.stringify(answers);
      for (const secret of ["tenant-secret-marker", SECRET_VALUE, "identity-secret-marker", "/ledgers/", "/pk/1"]) {
        expect({ secret, leaked: text.includes(secret) }).toEqual({ secret, leaked: false });
      }
    },
  );
});

describe("an editor handle", () => {
  test("keeps the command path, the Keys panel and a key's source", async () => {
    const { provider } = await connected(EDITOR);
    expect((await provider.query(`get ${SECRET_KEY}`)).rowCount).toBe(1);
    expect((await provider.scanKeysPage({ cursor: "0", count: 10 })).keys.length).toBeGreaterThan(0);
    const source = await provider.readObjectSource([SECRET_KEY], "key");
    expect(JSON.stringify(source)).toContain(SECRET_VALUE);
  });
});

describe("the machine access records", () => {
  test("Oxia is run by the agent and is not exposed over MCP", () => {
    const grants = composeEngineGrant(manifest.engines[0]?.grants as EngineGrant).grants;
    expect(grants?.exposable).toBe(false);
    expect(grants?.statementRead).toBe(false);
    expect(grants?.agentExecution).toBe(true);
  });
});
