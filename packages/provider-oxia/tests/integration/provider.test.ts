/**
 * What the record itself owns, served as Studio's host reaches it, over the shared fake through the wire's client
 * seam: the open sequence, the brief snapshot cache and its invalidation, the deadline re-read of SB1-9.4, the order
 * verdict's lifetime (SB1-7.2), the re-parse with the connection's context, the run registry (SB2-5.3), the engine
 * limiter (SB1-9.1), and the delegation of every surface.
 *
 * Every context is written on the helper's clock, which the record reads, so a deadline a sentence names is the whole
 * seconds the test set. A test that ages the brief cache runs the record on that clock moved past the cache's life.
 * No test waits on a timer to see a call reach the fake: the fake's call hook says when it has.
 */
import { describe, expect, test } from "bun:test";
import type { OxiaCallOptions, OxiaClient, OxiaSnapshot } from "../../src/client";
import { OXIA_INTERNAL_KEY_SENTENCE, writeCommandSentence } from "../../src/cli/commands";
import {
  OXIA_HEALTH_DEADLINE_MS,
  OXIA_LIMITER_OPTIONS,
  OXIA_RECEIVE_CAP_BYTES,
  OXIA_RUN_BYTE_BUDGET,
  OXIA_SNAPSHOT_TTL_MS,
  OXIA_SURFACE_DEADLINE_MS,
} from "../../src/constants";
import {
  deadlineSeconds,
  OXIA_HEALTH_NO_SHARD_MAP,
  OxiaError,
  silentAssignmentsSentence,
  toProviderError,
} from "../../src/error-table";
import { ConnectionError, DatabaseConfigError, QueryCancelledError, QueryError, TimeoutError } from "../../src/errors";
import { DuplicateRunError } from "../../src/limiter";
import { oxiaProviderImpl } from "../../src/provider";
import { OXIA_RECORD_FIELDS } from "../../src/results";
import { shardFor } from "../../src/routing";
import * as realWire from "../../src/wire";
import { oxiaInput } from "../helpers/connection";
import { createFakeOxiaClient, type FakeOxiaClient, type FakeOxiaRecord } from "../helpers/fake-client";
import {
  CLOCK,
  DEFAULT_QUERY_TIMEOUT_MS,
  fakeWire,
  type Opening,
  openContext,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const call = (): OxiaCallOptions => ({ signal: new AbortController().signal, deadline: Date.now() + 10_000 });

/** The options a default test connection resolves to. */
const RESOLVED = realWire.buildOxiaConnectionOptions(oxiaInput());

/** The sentence `error` words to; `timeoutMs` is D, the deadline the failed call ran under. */
function sentence(error: unknown, operation: string, timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS): string {
  return toProviderError(error, { operation, connection: realWire.oxiaErrorConnection(RESOLVED, timeoutMs) }).message;
}

function fakeOf(records: readonly FakeOxiaRecord[] = [], shards?: number): FakeOxiaClient {
  return createFakeOxiaClient({ order: "hierarchical", records, ...(shards === undefined ? {} : { shards }) });
}

/** How far ahead of the helper's clock the record's clock runs, so a test can age the brief cache. */
interface Skew {
  ms: number;
}

/**
 * A connection over `clients`, handed out one per open, with every open's options kept; the record reads the helper's
 * clock moved by `skew`.
 */
function providerOver(clients: OxiaClient | readonly OxiaClient[], opening: Opening = {}) {
  const wire = fakeWire(clients);
  const skew: Skew = { ms: 0 };
  const record = served({ loadWire: wire.loadWire, now: () => CLOCK.now() + skew.ms });
  return { provider: servedProvider(opening, record), asked: wire.opened, skew };
}

/** The fake behind a client that keeps every call's options, with `beforeSnapshot` run as each map read begins. */
function spied(fake: FakeOxiaClient, beforeSnapshot: () => void = () => {}) {
  const options: OxiaCallOptions[] = [];
  const client: OxiaClient = {
    getSnapshot: (options_) => {
      options.push(options_);
      beforeSnapshot();
      return fake.getSnapshot(options_);
    },
    read: (shard, gets, options_) => {
      options.push(options_);
      return fake.read(shard, gets, options_);
    },
    list: (shard, range, options_) => {
      options.push(options_);
      return fake.list(shard, range, options_);
    },
    rangeScan: (shard, range, options_) => {
      options.push(options_);
      return fake.rangeScan(shard, range, options_);
    },
    health: (options_) => {
      options.push(options_);
      return fake.health(options_);
    },
    close: () => fake.close(),
  };
  return { client, options };
}

const snapshotReads = (fake: FakeOxiaClient): number =>
  fake.calls.filter((entry) => entry.rpc === "GetShardAssignments").length;

const reads = (fake: FakeOxiaClient): number => fake.calls.filter((entry) => entry.rpc === "Read").length;

/** Order probes: rounds of the probe's CEILING get on "/", one Read per shard each. */
const probeRounds = (fake: FakeOxiaClient, shards = 3): number =>
  fake.calls.filter(
    (entry) => entry.rpc === "Read" && entry.gets?.some((get) => get.key === "/" && get.comparison === "CEILING"),
  ).length / shards;

/**
 * A fake whose Reads wait at a gate the test opens; `reached(n)` resolves once `n` Reads have reached the gate, the
 * fake's own signal that they are in flight.
 */
function gated(records: readonly FakeOxiaRecord[]) {
  const fake = fakeOf(records);
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let arrived = 0;
  const waiters: { readonly count: number; readonly resolve: () => void }[] = [];
  fake.onCall(async (entry) => {
    if (entry.rpc !== "Read") return;
    arrived += 1;
    for (const waiter of waiters.filter((candidate) => candidate.count <= arrived)) waiter.resolve();
    await gate;
  });
  const reached = (count: number): Promise<void> =>
    arrived >= count ? Promise.resolve() : new Promise((resolve) => waiters.push({ count, resolve }));
  return { fake, open: () => open(), reached };
}

describe("connect (SB1-5.1)", () => {
  test("the entry's import loads no driver, and the first open loads the wire once", async () => {
    let loads = 0;
    const wire = fakeWire([fakeOf(), fakeOf()]);
    const impl = oxiaProviderImpl({
      now: CLOCK.now,
      loadWire: async () => {
        loads += 1;
        return wire.loadWire();
      },
    });
    // The implementation is what the entry builds: nothing of the wire is loaded until a session opens.
    expect(loads).toBe(0);
    await impl.open(openContext());
    expect(loads).toBe(1);
    await impl.open(openContext());
    expect(loads).toBe(1);
    expect(wire.opened).toHaveLength(2);
  });

  test("one snapshot read through the factory's client, and no order probe", async () => {
    const fake = fakeOf([{ key: "/a" }]);
    const { provider, asked } = providerOver(fake);
    await provider.connect();

    expect(provider.isConnected()).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.namespace).toBe("default");
    expect(fake.calls.map((entry) => entry.rpc)).toEqual(["GetShardAssignments"]);
  });

  test("a field the connection rules refuse is refused before any client is built", async () => {
    // A token holding a space, which a bearer token cannot carry.
    const { provider, asked } = providerOver(fakeOf(), { connection: { password: `${crypto.randomUUID()} x` } });
    expect(await rejection(provider.connect())).toBeInstanceOf(DatabaseConfigError);
    expect(asked).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  test("a connect that fails closes the client and words the failure as a connection test", async () => {
    const fake = fakeOf();
    const failure = new OxiaError("namespace-not-found", { rpc: "GetShardAssignments" });
    fake.failNext({ rpc: "GetShardAssignments" }, failure);
    const { provider } = providerOver(fake);

    const error = await rejection(provider.connect());
    expect((error as Error).message).toBe(sentence(failure, "connection test", OXIA_SURFACE_DEADLINE_MS));
    expect(fake.closed).toBe(true);
    expect(provider.isConnected()).toBe(false);
  });

  test("connecting again closes the first client, and a disconnect closes the last", async () => {
    const first = fakeOf();
    const second = fakeOf();
    const { provider } = providerOver([first, second]);
    await provider.connect();
    await provider.connect();
    expect([first.closed, second.closed]).toEqual([true, false]);
    await provider.disconnect();
    expect(second.closed).toBe(true);
    expect(() => provider.countObjects([])).toThrow("Provider is not connected");
    // A second disconnect has nothing to close.
    await provider.disconnect();
  });
});

describe("the brief snapshot cache (SB1-5.3)", () => {
  test("calls within 5 s share the connect's snapshot; the first after it reads a new one", async () => {
    const fake = fakeOf([{ key: "/a" }]);
    const { provider, skew } = providerOver(fake);
    await provider.connect();
    await provider.countObjects([]);
    await provider.listObjects([], "shard");
    expect(snapshotReads(fake)).toBe(1);

    skew.ms = OXIA_SNAPSHOT_TTL_MS + 1;
    await provider.countObjects([]);
    expect(snapshotReads(fake)).toBe(2);
  });

  test.each(["not-leader", "leader-changing", "shard-not-found"] as const)(
    "a %s failure drops the cache, so the next call reads the map afresh",
    async (category) => {
      const fake = fakeOf([{ key: "/a", value: utf8("1") }]);
      const { provider } = providerOver(fake);
      await provider.connect();
      const snapshot = await fake.getSnapshot(call());
      const shard = shardFor(snapshot, "/a");
      const failure = new OxiaError(category, { shardId: shard.id, leader: shard.leader.address, rpc: "Read" });
      fake.failNext({ rpc: "Read" }, failure);
      const before = snapshotReads(fake);

      const error = await rejection(provider.query("get /a"));
      expect((error as Error).message).toBe(sentence(failure, "get"));
      await provider.query("get /a");
      expect(snapshotReads(fake)).toBe(before + 1);
    },
  );
});

describe("a deadline on a shard call (SB1-9.4)", () => {
  /** A connection whose get on /a meets a deadline, with the map the re-read answers set by `moved`. */
  async function deadlineOnGet(moved: (snapshot: OxiaSnapshot) => OxiaSnapshot | undefined) {
    const fake = fakeOf([{ key: "/a", value: utf8("1") }]);
    const { provider } = providerOver(fake);
    await provider.connect();
    const snapshot = await fake.getSnapshot(call());
    const shard = shardFor(snapshot, "/a");
    const deadline = new OxiaError("deadline-exceeded", {
      shardId: shard.id,
      leader: shard.leader.address,
      rpc: "Read",
    });
    const next = moved(snapshot);
    if (next !== undefined) fake.setSnapshot(next);
    fake.failNext({ rpc: "Read" }, deadline);
    const before = snapshotReads(fake);
    const error = await rejection(provider.query("get /a"));
    return { error: error as Error, deadline, shard, rereads: snapshotReads(fake) - before };
  }

  test("the map unchanged: the deadline's own sentence, after one re-read and no retry", async () => {
    const { error, deadline, rereads } = await deadlineOnGet(() => undefined);
    expect(error.message).toBe(sentence(deadline, "get"));
    expect(rereads).toBe(1);
  });

  test("the shard gone from the map: the shard-not-found sentence", async () => {
    const { error, shard } = await deadlineOnGet((snapshot) => ({
      ...snapshot,
      shards: snapshot.shards.filter((candidate) => candidate.id !== shardFor(snapshot, "/a").id),
    }));
    expect(error.message).toBe(sentence(new OxiaError("shard-not-found", { shardId: shard.id, rpc: "Read" }), "get"));
  });

  test("the shard's leader moved: the leader-changing sentence", async () => {
    const { error, shard } = await deadlineOnGet((snapshot) => ({
      ...snapshot,
      shards: snapshot.shards.map((candidate) =>
        candidate.id === shardFor(snapshot, "/a").id
          ? { ...candidate, leader: { host: "other", port: 6648, address: "other:6648", bootstrap: false } }
          : candidate,
      ),
    }));
    expect(error.message).toBe(sentence(new OxiaError("leader-changing", { shardId: shard.id, rpc: "Read" }), "get"));
  });

  test("a re-read that fails too leaves the deadline as what happened", async () => {
    const fake = fakeOf([{ key: "/a", value: utf8("1") }]);
    const { provider } = providerOver(fake);
    await provider.connect();
    const shard = shardFor(await fake.getSnapshot(call()), "/a");
    const deadline = new OxiaError("deadline-exceeded", {
      shardId: shard.id,
      leader: shard.leader.address,
      rpc: "Read",
    });
    fake.failNext({ rpc: "Read" }, deadline);
    fake.failNext({ rpc: "GetShardAssignments" }, new OxiaError("unknown", { rpc: "GetShardAssignments" }));
    const error = await rejection(provider.query("get /a"));
    expect((error as Error).message).toBe(sentence(deadline, "get"));
  });

  test("the re-read runs under the run's signal: a cancel during it leaves the deadline, even when the shard is gone", async () => {
    const fake = fakeOf([{ key: "/a", value: utf8("1") }]);
    let cancelOnMapRead = false;
    const { client } = spied(fake, () => {
      // Runs only once the connection below exists: the connect read leaves it unarmed.
      if (cancelOnMapRead) void provider.cancelQuery("r");
    });
    const { provider } = providerOver(client);
    await provider.connect();
    const snapshot = await fake.getSnapshot(call());
    const shard = shardFor(snapshot, "/a");
    const deadline = new OxiaError("deadline-exceeded", {
      shardId: shard.id,
      leader: shard.leader.address,
      rpc: "Read",
    });
    fake.setSnapshot({ ...snapshot, shards: snapshot.shards.filter((candidate) => candidate.id !== shard.id) });
    fake.failNext({ rpc: "Read" }, deadline);
    cancelOnMapRead = true;

    const error = await rejection(provider.query("get /a", "r"));
    // A re-read under the session's signal alone would see the shard gone and say shard-not-found.
    expect((error as Error).message).toBe(sentence(deadline, "get"));
  });
});

describe("each call's deadline and the session's lifetime (SB1-5.1, ruling R4)", () => {
  const within = (deadline: number, before: number, after: number, ms: number): boolean =>
    deadline >= before + ms && deadline <= after + ms;

  test.each([
    ["the default query timeout, capped at the surface deadline", undefined, OXIA_SURFACE_DEADLINE_MS],
    ["a query timeout below the surface deadline", 2_000, 2_000],
  ] as const)("connect and a Keys panel page carry %s", async (_name, queryTimeout, expectedMs) => {
    const fake = fakeOf([{ key: "/a/1" }]);
    const { client, options } = spied(fake);
    const { provider } = providerOver(client, queryTimeout === undefined ? {} : { queryTimeout });
    const before = Date.now();
    await provider.connect();
    await provider.scanKeysPage({ cursor: "0", count: 500 });
    const after = Date.now();
    expect(options.length).toBeGreaterThan(1);
    // The connect read carries the deadline itself; a walk may shorten a call's (folder discovery), never lengthen it.
    expect(within(options[0]?.deadline as number, before, after, expectedMs)).toBe(true);
    for (const option of options) expect(option.deadline).toBeLessThanOrEqual(after + expectedMs);
    const latest = Math.max(...options.slice(1).map((option) => option.deadline));
    expect(within(latest, before, after, expectedMs)).toBe(true);
  });

  // The legacy connect took min(10 s, the query timeout) in exact milliseconds; the time left stays whole seconds.
  test.each([
    { handed: 2_500, left: 60_000, named: 2_500 },
    { handed: 400, left: 60_000, named: 400 },
    { handed: 60_000, left: 60_000, named: OXIA_SURFACE_DEADLINE_MS },
    { handed: 5_000, left: 3_400, named: 3_000 },
  ])(
    "the open's snapshot read carries the statement timeout it is handed, under the surface deadline and the time left: $handed ms handed, $left ms left",
    async ({ handed, left, named }) => {
      const fake = fakeOf();
      const { client, options } = spied(fake);
      const record = served({ loadWire: fakeWire(client).loadWire });
      const context = { ...openContext({ queryTimeout: left }), statementTimeoutMs: handed };
      const at = CLOCK.now();
      await record.open(context);
      // Sent, never refused as no time left: a sub-second statement timeout bounds the read, as legacy's did.
      expect(options[0]?.deadline).toBe(at + named);

      const failing = fakeOf();
      const failure = new OxiaError("deadline-exceeded", { rpc: "GetShardAssignments" });
      failing.failNext({ rpc: "GetShardAssignments" }, failure);
      const refused = served({ loadWire: fakeWire(failing).loadWire });
      const error = await rejection(
        refused.open({ ...openContext({ queryTimeout: left }), statementTimeoutMs: handed }),
      );
      expect((error as Error).message).toBe(sentence(failure, "connection test", named));
    },
  );

  test("a surface read's deadline sentence names the surface deadline, not the query timeout", async () => {
    const fake = fakeOf();
    const { provider, skew } = providerOver(fake);
    await provider.connect();
    skew.ms = OXIA_SNAPSHOT_TTL_MS + 1;
    const failure = new OxiaError("deadline-exceeded", { rpc: "GetShardAssignments" });
    fake.failNext({ rpc: "GetShardAssignments" }, failure);
    const error = await rejection(provider.countObjects([]));
    expect((error as Error).message).toBe(sentence(failure, "object read", OXIA_SURFACE_DEADLINE_MS));
    expect((error as Error).message).not.toBe(sentence(failure, "object read"));
  });

  test("health's deadline is capped by a query timeout below it", async () => {
    const fake = fakeOf();
    const { client, options } = spied(fake);
    const { provider } = providerOver(client, { queryTimeout: 2_000 });
    await provider.connect();
    const before = Date.now();
    await provider.getHealth();
    const after = Date.now();
    const healthCalls = options.slice(1);
    expect(healthCalls).toHaveLength(2);
    for (const option of healthCalls) expect(within(option.deadline, before, after, 2_000)).toBe(true);

    const failure = new OxiaError("deadline-exceeded", { rpc: "Health/Check" });
    fake.failNext({ rpc: "Health/Check" }, failure);
    const error = await rejection(provider.getHealth());
    expect((error as Error).message).toBe(sentence(failure, "health check", 2_000));
  });

  test("a disconnect aborts the signal of a call still in flight", async () => {
    const { fake, open, reached } = gated([{ key: "/a", value: utf8("1") }]);
    const { client, options } = spied(fake);
    const { provider } = providerOver(client);
    await provider.connect();
    const running = rejection(provider.query("get /a"));
    await reached(1);
    const readCall = options.at(-1) as OxiaCallOptions;
    expect(readCall.signal.aborted).toBe(false);

    await provider.disconnect();
    expect(readCall.signal.aborted).toBe(true);
    open();
    expect(await running).toBeInstanceOf(Error);
  });
});

describe("the order verdict's lifetime (SB1-7.2)", () => {
  test("a decided verdict is probed once for the provider's life, and again after a reconnect", async () => {
    const fake = fakeOf([{ key: "/a/b", value: utf8("1") }]);
    // A reconnect builds a new client: the first was closed at disconnect, and a closed client refuses every call.
    const reconnected = fakeOf([{ key: "/a/b", value: utf8("1") }]);
    const { provider } = providerOver([fake, reconnected]);
    await provider.connect();
    await provider.query("get -t floor /z");
    await provider.query("get -t floor /y");
    expect(probeRounds(fake)).toBe(1);

    await provider.disconnect();
    await provider.connect();
    await provider.query("get -t floor /z");
    expect([probeRounds(fake), probeRounds(reconnected)]).toEqual([1, 1]);
  });

  test("an empty verdict is probed again on every walk, until a key decides it", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    await provider.query("list");
    await provider.query("list");
    expect(probeRounds(fake)).toBe(2);

    fake.put({ key: "/a/b", value: utf8("1") });
    await provider.query("list");
    await provider.query("list");
    expect(probeRounds(fake)).toBe(3);
  });
});

describe("query (SB2-5.2, SB2-5.3)", () => {
  test("the server re-parses with the connection's context: -a and -n naming another connection are refused", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    const endpoint = realWire.oxiaEndpointText(RESOLVED);

    expect(((await rejection(provider.query("-a elsewhere:1 get /a"))) as Error).message).toBe(
      `-a names an address other than this connection's ${endpoint}: Host and Port on the connection decide where Studio connects.`,
    );
    expect(((await rejection(provider.query("-n other get /a"))) as Error).message).toBe(
      "-n names a namespace other than this connection's default: Namespace is set on the connection, and empty means default.",
    );
    expect(fake.calls.map((entry) => entry.rpc)).toEqual(["GetShardAssignments"]);
  });

  test("a matching -a runs, with its notice", async () => {
    const { provider } = providerOver(fakeOf([{ key: "/a", value: utf8("1") }]));
    await provider.connect();
    const result = await provider.query(`-a ${realWire.oxiaEndpointText(RESOLVED)} get /a`);
    expect(result.warnings?.map((warning) => warning.message)).toContain(
      "-a names this connection's own endpoint, so it changes nothing: Host and Port on the connection decide where Studio connects.",
    );
  });

  test("a parser refusal is a QueryError with the parser's sentence", async () => {
    const { provider } = providerOver(fakeOf());
    await provider.connect();
    const refusal = await rejection(provider.query("put k v"));
    expect(refusal).toBeInstanceOf(QueryError);
    expect((refusal as Error).message).toBe(writeCommandSentence("put", false));
  });

  test("a read answers the grid's result", async () => {
    const { provider } = providerOver(fakeOf([{ key: "/a", value: utf8('{"x":1}') }]));
    await provider.connect();
    const result = await provider.query("get /a");
    expect(result.fields).toEqual([...OXIA_RECORD_FIELDS]);
    expect(result.rows[0]).toMatchObject({ key: "/a", value: '{"x":1}', value_encoding: "json" });
    expect(result.executionTime).toBeGreaterThanOrEqual(0);
  });
});

describe("the run registry and the limiter (SB2-5.3, SB1-9.1)", () => {
  test("a repeated queryId is refused while it runs; a cancel reaches a run waiting for a permit; an unknown id answers false", async () => {
    const { fake, open, reached } = gated([{ key: "/a", value: utf8("1") }]);
    const { provider } = providerOver(fake);
    await provider.connect();
    // Four runs hold the session's four permits.
    const holding = ["q1", "q2", "q3", "q4"].map((id) => provider.query("get /a", id));
    await reached(4);
    const waiting = rejection(provider.query("get /a", "x"));
    const readsBefore = reads(fake);

    expect(await rejection(provider.query("get /a", "q1"))).toBeInstanceOf(DuplicateRunError);
    expect(await provider.cancelQuery("x")).toBe(true);
    expect(await waiting).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("nobody")).toBe(false);
    // The cancelled run sent nothing.
    expect(reads(fake)).toBe(readsBefore);

    open();
    await Promise.all(holding);
    // Its id names no run once it ended.
    expect(await provider.cancelQuery("q1")).toBe(false);
  });

  test("a run that waits past its query timeout fails with the deadline sentence, and sends nothing", async () => {
    const { fake, open, reached } = gated([{ key: "/a", value: utf8("1") }]);
    // One whole second: D is whole seconds, so this is the shortest deadline a run is given.
    const { provider } = providerOver(fake, { queryTimeout: 1_000 });
    await provider.connect();
    const holding = ["h1", "h2", "h3", "h4"].map((id) => provider.query("get /a", id).catch(() => undefined));
    await reached(4);
    const readsBefore = reads(fake);
    const rereadsBefore = snapshotReads(fake);

    const error = await rejection(provider.query("get /a", "late"));
    // The permit wait's TimeoutError is the deadline, on no shard: worded, never the raw DOMException.
    expect(error).not.toBeInstanceOf(DOMException);
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe(sentence(new OxiaError("deadline-exceeded"), "get", 1_000));
    // No shard, so no re-read of the map.
    expect(snapshotReads(fake)).toBe(rereadsBefore);
    expect(reads(fake)).toBe(readsBefore);
    open();
    await Promise.all(holding);
  });

  test("a cancel of a run waiting for a permit answers the cancelled sentence, not the deadline", async () => {
    const { fake, open, reached } = gated([{ key: "/a", value: utf8("1") }]);
    const { provider } = providerOver(fake, { queryTimeout: 10_000 });
    await provider.connect();
    const holding = ["c1", "c2", "c3", "c4"].map((id) => provider.query("get /a", id).catch(() => undefined));
    await reached(4);
    const readsBefore = reads(fake);
    const waiting = rejection(provider.query("get /a", "stop"));

    expect(await provider.cancelQuery("stop")).toBe(true);
    const error = await waiting;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect((error as Error).message).toBe("The query was cancelled.");
    expect(reads(fake)).toBe(readsBefore);
    open();
    await Promise.all(holding);
  });

  test("a close ends a run waiting for a permit as a cancel before anything was sent, never the deadline", async () => {
    const { fake, open, reached } = gated([{ key: "/a", value: utf8("1") }]);
    const { provider } = providerOver(fake);
    await provider.connect();
    const holding = ["w1", "w2", "w3", "w4"].map((id) => provider.query("get /a", id).catch(() => undefined));
    await reached(4);
    const readsBefore = reads(fake);
    const waiting = rejection(provider.query("get /a"));

    await provider.disconnect();
    const error = await waiting;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect((error as Error).message).toBe("The get was cancelled before Studio sent it.");
    expect(reads(fake)).toBe(readsBefore);
    open();
    await Promise.all(holding);
  });

  test("a Read held past the query timeout meets its deadline: one re-read, then the deadline sentence", async () => {
    const fake = fakeOf([{ key: "/a", value: utf8("1") }]);
    // Held past the one-second deadline, with no failNext: the fake's own deadline answers (T15 rule 10).
    fake.onCall(async (entry) => {
      if (entry.rpc === "Read") await new Promise((resolve) => setTimeout(resolve, 1_400));
    });
    const { provider } = providerOver(fake, { queryTimeout: 1_000 });
    await provider.connect();
    const shard = shardFor(await fake.getSnapshot(call()), "/a");
    const before = snapshotReads(fake);

    const error = await rejection(provider.query("get /a", "held"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe(
      sentence(
        new OxiaError("deadline-exceeded", { shardId: shard.id, leader: shard.leader.address, rpc: "Read" }),
        "get",
        1_000,
      ),
    );
    expect((error as Error).message).not.toContain("cancelled");
    // SB1-9.4's one re-read ran (the getSnapshot above is the test's own read).
    expect(snapshotReads(fake) - before).toBe(1);
  });

  // Five walks over 1,024 shards: seconds under a full parallel coverage run, so it carries its own timeout.
  test("on a 1,024-shard map a provider has at most 4 calls in flight, and five providers at most 16", async () => {
    let inFlight = 0;
    let peak = 0;
    /** The fake, with every Read counted while it is in flight across every session. */
    const counted = (fake: FakeOxiaClient): OxiaClient => ({
      getSnapshot: (options) => fake.getSnapshot(options),
      read: async (shard, gets, options) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          // Held for a turn of the event loop, so the calls of every session are in flight together.
          await new Promise((resolve) => setTimeout(resolve, 0));
          return await fake.read(shard, gets, options);
        } finally {
          inFlight -= 1;
        }
      },
      list: (shard, range, options) => fake.list(shard, range, options),
      rangeScan: (shard, range, options) => fake.rangeScan(shard, range, options),
      health: (options) => fake.health(options),
      close: () => fake.close(),
    });
    const fakes = Array.from({ length: 5 }, () => fakeOf([{ key: "/a/b", value: utf8("1") }], 1_024));
    // One implementation, as Studio's host builds one per process: its sessions share one limiter table.
    const record = served({ loadWire: fakeWire(fakes.map(counted)).loadWire });
    const providers = fakes.map(() => servedProvider({}, record));
    for (const provider of providers) {
      // oxlint-disable-next-line no-await-in-loop -- one open at a time, so each takes the next client.
      await provider.connect();
    }

    await Promise.all(providers.map((provider) => provider.query("get -t floor /z")));

    for (const fake of fakes) expect(fake.peakInFlight).toBeLessThanOrEqual(4);
    expect(peak).toBeLessThanOrEqual(16);
    expect(peak).toBeGreaterThan(4);
  }, 30_000);
});

describe("the surfaces, delegated", () => {
  test("no container level: listContainers is empty, and a container is refused", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    expect(await provider.listContainers()).toEqual([]);
    // The manifest states no container level, so Studio's host refuses a container before the record is called.
    for (const call_ of [
      provider.countObjects(["x"]),
      provider.listObjects(["x"], "shard"),
      provider.describeObjects(["x"], "shard"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal read in turn.
      expect(((await rejection(call_)) as Error).message).toContain('"/container"');
    }
    expect(fake.calls.map((entry) => entry.rpc)).toEqual(["GetShardAssignments"]);
  });

  test("count, list, describe and Source answer through objects.ts", async () => {
    const { provider } = providerOver(fakeOf([{ key: "/a", value: utf8("x") }]));
    await provider.connect();
    expect(await provider.countObjects([])).toEqual({ shard: { count: 3 } });
    const rows = await provider.listObjects([], "shard");
    expect(rows).toHaveLength(3);
    const path = rows[0]?.path as readonly string[];
    expect(await provider.describeObject(path, "shard")).toEqual({
      path,
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    expect(await provider.describeObjects([], "shard")).toEqual({ details: [] });
    expect((await provider.readObjectSource(path, "shard")).kind).toBe("shard");
    expect((await provider.readObjectSource(["/a"], "key")).parts).toHaveLength(2);
  });

  test("a Keys panel page answers through key-scan.ts; a refused option sends nothing", async () => {
    const fake = fakeOf([{ key: "/a/1" }, { key: "/b/1" }]);
    const { provider } = providerOver(fake);
    await provider.connect();
    const calls = fake.calls.length;
    // A count outside 1 to the declared largest is Studio's refusal before the record (checkKeyScanRequest); a prefix
    // under __oxia/ is the record's.
    const count = (await rejection(provider.scanKeysPage({ cursor: "0", count: 0 }))) as Error;
    expect(count.message).toContain('"/count"');
    const internal = (await rejection(provider.scanKeysPage({ cursor: "0", count: 5, pattern: "__oxia/x" }))) as Error;
    expect(internal.message).toBe(OXIA_INTERNAL_KEY_SENTENCE);
    expect(fake.calls).toHaveLength(calls);
    const page = await provider.scanKeysPage({ cursor: "0", count: 500 });
    expect(new Set(page.keys)).toEqual(new Set(["/a/1", "/b/1"]));
    expect(page.total).toBe(0);
  });

  test("health reads the map afresh, past the brief cache, and asks Check", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    expect(await provider.getHealth()).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
    expect(fake.calls.map((entry) => entry.rpc)).toEqual([
      "GetShardAssignments",
      "GetShardAssignments",
      "Health/Check",
    ]);
  });

  test("the overview panel reads the shard map and answers N/A and 0, as 1.3 did", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    // The open's map is in the brief cache, so the overview reads it from there, as 1.3's surface did.
    expect(await provider.getOverview()).toEqual({
      version: "N/A",
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: "N/A",
      tableCount: 0,
      indexCount: 0,
    });
  });

  test("an overview whose shard map read fails is worded as an object read, not answered quietly", async () => {
    const fake = fakeOf();
    const { provider, skew } = providerOver(fake);
    await provider.connect();
    skew.ms = OXIA_SNAPSHOT_TTL_MS + 1;
    const failure = new OxiaError("unauthenticated", { rpc: "GetShardAssignments" });
    fake.failNext({ rpc: "GetShardAssignments" }, failure);
    const error = await rejection(provider.getOverview());
    expect((error as Error).message).toBe(sentence(failure, "object read"));
  });

  test("a panel the manifest does not offer is refused as the SDK refuses it", async () => {
    const impl = oxiaProviderImpl();
    const error = await rejection(impl.monitoring?.panel?.({} as never, { panel: "tables" }, {} as never));
    expect((error as Error).name).toBe("CallRefusalError");
  });

  test("a session whose shard map goes silent and whose Check is SERVING: SB1-9.5's composed sentence", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    fake.failNext({ rpc: "GetShardAssignments" }, new OxiaError("silent-assignments", { rpc: "GetShardAssignments" }));

    const error = await rejection(provider.getHealth());
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(
      `${OXIA_HEALTH_NO_SHARD_MAP}: ${silentAssignmentsSentence(deadlineSeconds(OXIA_HEALTH_DEADLINE_MS))}`,
    );
    // Check was asked.
    expect(fake.calls.map((entry) => entry.rpc)).toEqual([
      "GetShardAssignments",
      "GetShardAssignments",
      "Health/Check",
    ]);
  });

  test("a health failure is worded as a health check", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    const failure = new OxiaError("unauthenticated", { rpc: "Health/Check" });
    fake.failNext({ rpc: "Health/Check" }, failure);
    const error = await rejection(provider.getHealth());
    expect((error as Error).message).toBe(sentence(failure, "health check", OXIA_HEALTH_DEADLINE_MS));
  });

  test("a health deadline names the health deadline, not the query timeout (ruling R4)", async () => {
    const fake = fakeOf();
    const { provider } = providerOver(fake);
    await provider.connect();
    const failure = new OxiaError("deadline-exceeded", { rpc: "Health/Check" });
    fake.failNext({ rpc: "Health/Check" }, failure);
    const error = await rejection(provider.getHealth());
    expect((error as Error).message).toBe(sentence(failure, "health check", OXIA_HEALTH_DEADLINE_MS));
    expect((error as Error).message).not.toBe(sentence(failure, "health check"));
  });

  test("an object read's failure is worded as an object read", async () => {
    const fake = fakeOf();
    const { provider, skew } = providerOver(fake);
    await provider.connect();
    skew.ms = OXIA_SNAPSHOT_TTL_MS + 1;
    const failure = new OxiaError("unknown", { rpc: "GetShardAssignments" });
    fake.failNext({ rpc: "GetShardAssignments" }, failure);
    const error = await rejection(provider.countObjects([]));
    expect((error as Error).message).toBe(sentence(failure, "object read", OXIA_SURFACE_DEADLINE_MS));
  });
});

/** A byte size as the sentences write it. */
const mib = (bytes: number): string => `${bytes / (1024 * 1024)} MiB`;

describe("the memory the run permits may hold", () => {
  test("every permit's run budget and receive cap add up to 384 MiB", () => {
    const permits = OXIA_LIMITER_OPTIONS.perEngine;
    const perPermit = OXIA_RUN_BYTE_BUDGET + OXIA_RECEIVE_CAP_BYTES;
    expect(mib(permits * perPermit)).toBe("384 MiB");
  });
});
