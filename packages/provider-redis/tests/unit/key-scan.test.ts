/**
 * The key browser's walk (`objects.keyScan`, `redisKeyScanPage` in src/objects.ts): the legacy provider suite's
 * "scanKeysPage()" titles, over the stand-in driver (tests/helpers/fake-ioredis.ts) in place of `mock.module("ioredis")`,
 * and what the SDK's key scan check asks of a Redis page beyond them. Every page is read back through the SDK's own
 * check (`checkKeyScanAnswer`) under the shape the manifest states.
 *
 * THE CURSOR IS THE CONTRACT, so these assertions are about the wire and not only about the answers: a walk that
 * ignored the cursor it was handed and restarted from zero would answer a plausible first page, which is why the
 * `SCAN` arguments are read below and the cursor is asserted where it is sent.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  checkKeyScanAnswer,
  checkKeyScanRequest,
  type KeyScanAnswer,
  type KeyScanRequest,
  PAGE_MAX_BYTES,
} from "@libredb/provider-sdk/calls";
import type { KeyScanShape } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { ConnectionError, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { redisKeyScanPage } from "../../src/objects";
import { closeRedisSession, openRedisSession, type RedisSession } from "../../src/session";
import { testCall } from "../helpers/call";
import { redisInput } from "../helpers/connection";
import { CLUSTER_INFO, FakeRedisServer, PLAIN_CLUSTER_INFO } from "../helpers/fake-ioredis";

const shape = manifest.engines[0].objects.keyScan as unknown as KeyScanShape;

/** The legacy suite's walk: five keys over three pages of two. */
const KEYS_FOR_THE_WALK = ["app:env", "app:region", "app:cache:ttl", "app:config:limits", "user:1001:name"];

let server: FakeRedisServer;
let session: RedisSession;
/** How many clients the server had made before the test's own reads: the session's. */
let before: number;

beforeEach(async () => {
  server = new FakeRedisServer();
  server.scanPages = [...KEYS_FOR_THE_WALK];
  session = await openRedisSession(server.driver, buildRedisConnectionOptions(redisInput()), false, testCall());
  before = server.clients.length;
  server.calls.length = 0;
});

/** One page, its request first held to the SDK's request check and its answer to the answer check. */
async function scanKeysPage(request: KeyScanRequest, on: RedisSession = session): Promise<KeyScanAnswer> {
  const refused = checkKeyScanRequest(shape, request);
  if (refused.length > 0) throw new Error(`the SDK refused the request: ${JSON.stringify(refused)}`);
  const answer = await redisKeyScanPage(on, request, testCall());
  const check = checkKeyScanAnswer(request, shape, answer);
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

/** The page's failure, or a failed test when it answered. */
async function rejection(request: KeyScanRequest, on: RedisSession = session): Promise<Error> {
  return redisKeyScanPage(on, request, testCall()).then(
    () => new Error("redisKeyScanPage() resolved"),
    (failure: Error) => failure,
  );
}

/** The database each connection the test's reads opened is in, and whether it was closed. */
const opened = () => server.clients.slice(before);

/** The cursor and the arguments after it of every `SCAN` the walk sent, as the fake recorded them. */
const scanArguments = () => server.scans;

describe("scanKeysPage()", () => {
  test("walks in bounded pages and answers the cursor for the next one", async () => {
    const first = await scanKeysPage({ cursor: "0", count: 2 });
    expect(first.keys).toEqual(["app:env", "app:region"]);
    expect(first.cursor).toBe("2");

    const second = await scanKeysPage({ cursor: first.cursor, count: 2 });
    expect(second.keys).toEqual(["app:cache:ttl", "app:config:limits"]);
    expect(second.cursor).toBe("4");

    // The spent cursor is the only signal a caller gets that a walk is over: `SCAN` publishes no total, and `total`
    // is the database's count rather than the walk's.
    const third = await scanKeysPage({ cursor: second.cursor, count: 2 });
    expect(third.keys).toEqual(["user:1001:name"]);
    expect(third.cursor).toBe("0");
  });

  test("forwards the pattern as MATCH, and omits MATCH when the caller names none", async () => {
    const filtered = await scanKeysPage({ cursor: "0", pattern: "app:*", count: 2 });
    expect(filtered.keys).toEqual(["app:env", "app:region"]);
    expect(scanArguments().at(-1)).toEqual({ cursor: "0", args: ["MATCH", "app:*", "COUNT", 2] });

    await scanKeysPage({ cursor: "0", count: 2 });
    // Absent, not an empty string: `MATCH ""` is a pattern no key satisfies, so forwarding a missing pattern as one
    // would turn "every key" into "no key".
    expect(scanArguments().at(-1)).toEqual({ cursor: "0", args: ["COUNT", 2] });
  });

  test("answers the database's own key count, not the length of the page", async () => {
    const page = await scanKeysPage({ cursor: "0", count: 2 });
    // The page holds two keys and the fake's `DBSIZE` answers 42: a total taken from the page would read 2.
    expect(page.keys).toHaveLength(2);
    expect(page.total).toBe(42);
  });

  test("walks the database the caller names rather than the one the session is in", async () => {
    await scanKeysPage({ cursor: "0", count: 10, database: 3 });
    expect(opened().at(-1)?.database).toBe(3);

    await scanKeysPage({ cursor: "0", count: 10 });
    // No `database` names the session's own, the connection's database (the input names none, so 0).
    expect(opened().at(-1)?.database).toBe(0);
  });

  test("a database the server does not have is refused rather than walked as database 0", async () => {
    server.scanCalls = 0;
    const error = await rejection({ cursor: "0", count: 10, database: 99 });
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis refused database 99: ERR DB index is out of range");
    // The walk's own connection is closed, and no key of database 0 was read through it.
    expect(opened()).toEqual([{ database: 0, disconnected: true }]);
    expect(server.scanCalls).toBe(0);
  });

  test("passes a refusal through with the server's own sentence", async () => {
    server.scanRefusal = "NOPERM this user has no permissions to run the 'scan' command";
    expect((await rejection({ cursor: "0", count: 10 })).message).toMatch(/NOPERM/);
  });

  // ioredis rejects a command whose reply its parser could not read with the parser's own RangeError. The walk opens
  // a connection of its own, so a SELECT that fails that way is a failed connect, named as the open names it, and a
  // read that fails without a reply is the editor's "Redis error: ...", never the driver's untyped error.
  test("a SELECT whose reply the driver could not read fails the read as a ConnectionError naming it", async () => {
    server.selectFailure = new RangeError("Invalid array length. Please report this.");
    const error = await rejection({ cursor: "0", count: 10, database: 1 });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe("Failed to connect to Redis: Invalid array length. Please report this.");
    expect(opened()).toEqual([{ database: 0, disconnected: true }]);
  });

  test("a read the driver failed without a reply fails as a QueryError naming the driver's message", async () => {
    server.scanRefusal = "Connection is closed.";
    const error = await rejection({ cursor: "0", count: 10 });
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
    expect(opened()).toEqual([{ database: 0, disconnected: true }]);
  });

  test("answers each key's type, so a row can be read without a second request", async () => {
    server.scanPages = ["session:abc", "app:env"];
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    // It travels with the page: a panel that asked for types afterwards would draw rows and change them under the
    // pointer. The replies come from the same per-key table the grouping reads use.
    expect(answered.types).toEqual({ "session:abc": "hash", "app:env": "string" });
  });

  test("omits the keys whose type the connection could not read", async () => {
    server.typePipeline = "error";
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    // An absent entry is what a panel draws nothing for; a guessed type would be a claim nothing made.
    expect(answered.keys.length).toBeGreaterThan(0);
    expect(answered.types).toEqual({});
  });

  test("answers no types when the pipeline itself answered nothing", async () => {
    server.typePipeline = "null";
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    // A null `exec()` is a pipeline that never reported: nothing truthful to record, and nothing to throw.
    expect(answered.keys.length).toBeGreaterThan(0);
    expect(answered.types).toEqual({});
  });

  test("asks the server for no types at all when the page holds no keys", async () => {
    server.scanPages = [];
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    // The count and the deployment's shape are read on this page all the same: they describe the database.
    expect(answered.keys).toEqual([]);
    expect(answered.types).toEqual({});
    expect(server.pipelineBatches).toEqual([["DBSIZE", "INFO"]]);
  });

  test("reads the deployment's shape in the round trip the count already pays", async () => {
    await scanKeysPage({ cursor: "0", count: 2 });
    // One batch for both reads; the `TYPE` batch is separate on purpose, since a page holding no keys sends none.
    expect(server.pipelineBatches[0]).toEqual(["DBSIZE", "INFO"]);
    expect(server.pipelineBatches[1]).toEqual(["TYPE", "TYPE"]);
  });

  test("says the page is one node's when the server says it is a cluster", async () => {
    server.clusterInfo = CLUSTER_INFO;
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect(answered.clustered).toBe(true);
    expect(answered.total).toBe(42);
  });

  test("says the page is not a cluster when the server says cluster_enabled is 0", async () => {
    server.clusterInfo = PLAIN_CLUSTER_INFO;
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect(answered.clustered).toBe(false);
  });

  test("leaves the deployment's shape absent when the section does not name it", async () => {
    server.clusterInfo = "# Cluster\ncluster_state:ok\n";
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect("clustered" in answered).toBe(false);
  });

  test("leaves the deployment's shape absent when the reply is not text", async () => {
    // A refused `INFO cluster` reaches the pipeline as a reply that is not text: no evidence either way.
    server.clusterInfo = null;
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect("clustered" in answered).toBe(false);
    // `DBSIZE` is a different command under a different ACL grant, so the page keeps its total.
    expect(answered.total).toBe(42);
  });

  test("leaves the deployment's shape absent when the field says neither word", async () => {
    server.clusterInfo = "# Cluster\ncluster_enabled:maybe\n";
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect("clustered" in answered).toBe(false);
  });

  test("refuses a page whose count the pipeline could not answer", async () => {
    server.pagePipeline = "error";
    // An answer with no count is not a page, and a stand-in number would be one nobody measured.
    expect((await rejection({ cursor: "0", count: 2 })).message).toMatch(/pipeline command failed/);
  });

  test("refuses a page whose count pipeline answered nothing", async () => {
    server.pagePipeline = "null";
    expect((await rejection({ cursor: "0", count: 2 })).message).toMatch(/no key count/);
  });
});

describe("what the SDK's key scan check asks of a Redis page", () => {
  test("a key repeated inside one page is answered once, with its type", async () => {
    // `SCAN` may return a key twice; the SDK refuses a page that names one twice, and the second adds nothing.
    server.scanPages = ["session:abc", "app:env", "session:abc"];
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    expect(answered.keys).toEqual(["session:abc", "app:env"]);
    expect(answered.types).toEqual({ "session:abc": "hash", "app:env": "string" });
    expect(server.pipelineBatches[1]).toEqual(["TYPE", "TYPE"]);
    expect("skipped" in answered).toBe(false);
  });

  test("a key with an empty name is counted under skipped, never answered", async () => {
    // Redis holds a key named by the empty string; the key browser shows no key without a name.
    server.scanPages = ["", "app:env"];
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    expect(answered.keys).toEqual(["app:env"]);
    expect(answered.types).toEqual({ "app:env": "string" });
    expect(answered.skipped).toEqual({
      count: 1,
      reason: 'its name is empty, and the key browser shows no key without a name; the console reads it as "".',
    });
  });

  test("a page may hold more keys than its count, since Redis's COUNT is a hint", async () => {
    // `SCAN ... COUNT n` aims at n and may answer more; the shape states the hint, so the SDK holds the page to its
    // own bound on a list instead of to the count.
    expect(shape.count).toBe("hint");
    server.scanPages = null;
    server.scanOverflows = true;
    const answered = await scanKeysPage({ cursor: "0", count: 2 });
    expect(answered.keys.length).toBeGreaterThan(2);
  });

  test("a page whose key names come past the SDK's page bound is refused in the package's words, before any TYPE", async () => {
    // Redis keys may be up to 512 MB, so a page of long keys can pass what one page may carry. The SDK refuses such an
    // answer as the package's defect; the package refuses the page itself, naming the bound and what to change, and
    // sends no TYPE for keys it will not answer. Measured at stage 4: 1,000 keys of 40,000 bytes on Redis 8.10.2.
    const half = PAGE_MAX_BYTES / 2;
    server.scanPages = [`a:${"k".repeat(half)}`, `b:${"k".repeat(half)}`];
    const request = { cursor: "0", count: 10 };
    const error = await rejection(request);
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(
      "The keys of this page come to more than 32 MiB, the most one page of the walk carries: walk with a smaller count or a narrower pattern.",
    );
    expect(server.pipelineBatches).toEqual([["DBSIZE", "INFO"]]);
    // What the SDK would have answered for the whole page: a refusal, so the bound is the SDK's own.
    const whole = { keys: server.scanPages, cursor: "0", types: {}, total: 2 };
    expect(checkKeyScanAnswer(request, shape, whole).kind).not.toBe("read");
  });

  test("a page at the bound with its types is answered, and one whose types tip it past is refused", async () => {
    // The SDK counts each key, and each key again with the type it is answered with: "string" is six bytes, so one
    // key of (bound - 6) / 2 bytes fills the page exactly.
    const fills = (PAGE_MAX_BYTES - 6) / 2;
    server.scanPages = ["k".repeat(fills)];
    const answered = await scanKeysPage({ cursor: "0", count: 10 });
    expect(answered.keys).toHaveLength(1);
    expect(Object.values(answered.types)).toEqual(["string"]);

    server.scanPages = ["k".repeat(fills + 1)];
    server.pipelineBatches.length = 0;
    const error = await rejection({ cursor: "0", count: 10 });
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(
      "The keys of this page come to more than 32 MiB, the most one page of the walk carries: walk with a smaller count or a narrower pattern.",
    );
    expect(server.pipelineBatches).toEqual([["DBSIZE", "INFO"], ["TYPE"]]);
  });

  test("a session of the agent read-only profile walks no key, and opens nothing", async () => {
    const profiled = await openRedisSession(
      server.driver,
      buildRedisConnectionOptions(redisInput({ readOnlyProfile: true, user: "agent" })),
      true,
      testCall(),
    );
    const clients = server.clients.length;
    const error = await rejection({ cursor: "0", count: 10 }, profiled);
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(
      "A Redis handle opened under the agent read-only profile answers only the agent's metadata reads, through queryReadOnly.",
    );
    expect(server.clients.length).toBe(clients);
  });

  test("a closed session walks no key, and opens nothing", async () => {
    await closeRedisSession(session);
    const clients = server.clients.length;
    const error = await rejection({ cursor: "0", count: 10 });
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe("The Redis session is closed, so nothing was sent.");
    expect(server.clients.length).toBe(clients);
  });
});
