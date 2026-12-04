/**
 * The monitoring reads (src/monitoring.ts): the legacy provider suite's `getHealth()`, `runMaintenance()`,
 * `getOverview()`, `getPerformanceMetrics()`, `getSlowQueries()`, `getActiveSessions()`, `getStorageStats()` and
 * panel-limit titles, and the overview's titles of "integer replies past 2^53", over the stand-in driver
 * (tests/helpers/fake-ioredis.ts) in place of `mock.module("ioredis")`. Every panel answer is read back through the
 * SDK's own check (`checkPanelAnswer`), the health and maintenance answers through theirs.
 *
 * Where a legacy title asserted what Studio's host now owns (a dashboard's default limit, a panel read with no limit,
 * the Tables and Indexes panels the manifest does not offer, the dashboard's composition), the package half is held
 * here and the host half is a stage 3 row (implement.md, round D).
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  CallRefusalError,
  checkHealthAnswer,
  checkMaintenanceRunAnswer,
  checkPanelAnswer,
  type HealthInfo,
  type MaintenanceRunAnswer,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
} from "@libredb/provider-sdk/calls";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { CancelledError, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { readRedisHealth, readRedisPanel, runRedisMaintenance } from "../../src/monitoring";
import { redisKeyScanPage } from "../../src/objects";
import { closeRedisSession, openRedisSession, type RedisSession } from "../../src/session";
import { testCall } from "../helpers/call";
import { redisInput } from "../helpers/connection";
import { FakeRedisServer, LEGACY_INFO } from "../helpers/fake-ioredis";

let server: FakeRedisServer;
let session: RedisSession;

beforeEach(async () => {
  server = new FakeRedisServer();
  session = await openRedisSession(server.driver, buildRedisConnectionOptions(redisInput()), false, testCall());
  server.calls.length = 0;
});

/** One panel's answer, held to the SDK's check of its request. */
async function panel(request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  const check = checkPanelAnswer(request, await readRedisPanel(session, request, testCall()));
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

async function overview() {
  const answer = await panel({ panel: "overview" });
  if (!("overview" in answer)) throw new Error("the overview panel answered another panel");
  return answer.overview;
}

async function performance() {
  const answer = await panel({ panel: "performance" });
  if (!("performance" in answer)) throw new Error("the performance panel answered another panel");
  return answer.performance;
}

async function slowQueries(limit = 10) {
  const answer = await panel({ panel: "slowQueries", limit });
  if (!("slowQueries" in answer)) throw new Error("the slow queries panel answered another panel");
  return answer.slowQueries;
}

async function activeSessions(limit = 50) {
  const answer = await panel({ panel: "activeSessions", limit });
  if (!("activeSessions" in answer)) throw new Error("the sessions panel answered another panel");
  return answer.activeSessions;
}

async function storage() {
  const answer = await panel({ panel: "storage" });
  if (!("storage" in answer)) throw new Error("the storage panel answered another panel");
  return answer.storage;
}

async function health(): Promise<HealthInfo> {
  const check = checkHealthAnswer(await readRedisHealth(session, testCall()));
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

async function analyze(): Promise<MaintenanceRunAnswer> {
  const check = checkMaintenanceRunAnswer(await runRedisMaintenance(session, { operation: "analyze" }, testCall()));
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  return check.answer;
}

/** Why `read` failed; a resolved read is a fault of the test. */
async function failure(read: () => Promise<unknown>): Promise<Error> {
  return read().then(
    () => new Error("the read resolved"),
    (error: Error) => error,
  );
}

describe("getHealth()", () => {
  test("returns activeConnections, databaseSize, cacheHitRatio", async () => {
    const answer = await health();
    expect(answer.activeConnections).toBe(12);
    expect(answer.databaseSize).toBe("1.95MB");
    // hitRatio: 900/(900+100)*100 = 90.0
    expect(answer.cacheHitRatio).toBe("90.0");
  });

  // An ACL user without `+info` connects and browses keys, and every INFO-derived surface is refused. The health read
  // does not answer zeros for a read that never happened: it raises the server's own sentence.
  test("a refused INFO raises the server's own NOPERM sentence", async () => {
    server.infoRefusal = "NOPERM User probe has no permissions to run the 'info' command";
    const error = await failure(() => readRedisHealth(session, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(
      "Failed to get Redis health: NOPERM User probe has no permissions to run the 'info' command",
    );
  });
});

describe("runMaintenance()", () => {
  test("analyze on a server that refuses INFO answers a failed result carrying the server's sentence", async () => {
    server.infoRefusal = "NOPERM User probe has no permissions to run the 'info' command";
    const result = await analyze();
    expect(result.success).toBe(false);
    expect(result.message).toBe(server.infoRefusal);
  });

  test("analyze returns one row per key:value metric", async () => {
    const result = await analyze();
    const metrics = LEGACY_INFO.split("\n").filter((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith("#") && trimmed.indexOf(":") > 0;
    });

    expect(result.success).toBe(true);
    expect(result.rows).toHaveLength(metrics.length);
    expect(result.fields).toEqual(["section", "key", "value"]);
    expect(result.message).toBe(`Server info retrieved (${metrics.length} metrics)`);
    expect(result.rows).toContainEqual({ section: "Server", key: "redis_version", value: "7.2.4" });
    expect(result.rows).toContainEqual({ section: "Stats", key: "keyspace_misses", value: "100" });
    expect(result.rows?.some((row) => String(row.key).startsWith("#"))).toBe(false);
  });

  test("unsupported maintenance type throws", async () => {
    const error = await failure(() => runRedisMaintenance(session, { operation: "vacuum" }, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Unsupported maintenance type for Redis: vacuum");
    expect(server.calls).toEqual([]);
  });

  test("the run's time is read on the call's clock", async () => {
    let now = 1_000;
    server.beforeInfo = () => {
      now += 37;
    };
    const result = await runRedisMaintenance(
      session,
      { operation: "analyze" },
      testCall({ deadline: 11_000, now: () => now }),
    );
    expect(result.executionTime).toBe(37);
  });
});

describe("getOverview()", () => {
  test("returns version, uptime, connections, size", async () => {
    const answer = await overview();
    expect(typeof answer.version).toBe("string");
    expect(answer.version).toContain("7.2.4");
    expect(typeof answer.uptime).toBe("string");
    expect(typeof answer.activeConnections).toBe("number");
    expect(answer.activeConnections).toBe(12);
    expect(answer.maxConnections).toBe(10000);
    expect(typeof answer.databaseSize).toBe("string");
    expect(typeof answer.databaseSizeBytes).toBe("number");
    expect(typeof answer.tableCount).toBe("number");
  });

  test("labels a self-naming vendor version ahead of the plain compatibility level", async () => {
    const cases: Array<{ field: string; value: string; expected: string }> = [
      { field: "valkey_version", value: "9.1.1", expected: "Valkey 9.1.1 (Redis 7.2.4)" },
      { field: "dragonfly_version", value: "df-v1.40.1", expected: "Dragonfly df-v1.40.1 (Redis 7.2.4)" },
      { field: "garnet_version", value: "2.1.5", expected: "Garnet 2.1.5 (Redis 7.2.4)" },
    ];
    // One server per case, each answering its own INFO.
    const versions = await Promise.all(
      cases.map(async ({ field, value }) => {
        const own = new FakeRedisServer();
        own.replies.INFO = `${LEGACY_INFO}${field}:${value}\n`;
        const on = await openRedisSession(own.driver, buildRedisConnectionOptions(redisInput()), false, testCall());
        const answer = await readRedisPanel(on, { panel: "overview" }, testCall());
        return "overview" in answer ? answer.overview.version : "another panel";
      }),
    );
    expect(versions).toEqual(cases.map((entry) => entry.expected));
  });

  // A reset while INFO waits is not sent again (`redisDriverOptions`), so the driver fails it; the overview names that
  // failure as the editor does.
  test("an INFO the driver failed raises the editor's QueryError", async () => {
    server.infoRefusal = "Connection is closed.";
    const error = await failure(() => readRedisPanel(session, { panel: "overview" }, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("reads the connection limit under Dragonfly's underscored max_clients", async () => {
    server.replies.INFO = LEGACY_INFO.replace("maxclients:10000", "max_clients:64000");
    expect((await overview()).maxConnections).toBe(64000);
  });

  test("the uptime is INFO's seconds as the panels write a duration", async () => {
    expect((await overview()).uptime).toBe("24.00h");
    server.replies.INFO = LEGACY_INFO.replace("uptime_in_seconds:86400", "uptime_in_seconds:42");
    expect((await overview()).uptime).toBe("42.00s");
  });
});

describe("getPerformanceMetrics()", () => {
  test("returns cache hit ratio and ops per sec", async () => {
    const metrics = await performance();
    expect(typeof metrics.cacheHitRatio).toBe("number");
    // hitRatio: 900/(900+100)*100 = 90.0
    expect(metrics.cacheHitRatio).toBe(90);
    expect(metrics.queriesPerSecond).toBe(42);
  });

  test("an INFO the driver failed raises the editor's QueryError", async () => {
    server.infoRefusal = "Connection is closed.";
    const error = await failure(() => readRedisPanel(session, { panel: "performance" }, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("a server that has served no read reports a hit ratio of 100", async () => {
    server.replies.INFO = LEGACY_INFO.replace("keyspace_hits:900", "keyspace_hits:0").replace(
      "keyspace_misses:100",
      "keyspace_misses:0",
    );
    expect((await performance()).cacheHitRatio).toBe(100);
  });
});

describe("getSlowQueries()", () => {
  test("returns slow query data", async () => {
    expect(await slowQueries()).toBeArray();
  });

  test("a SLOWLOG the server refuses answers no slow queries rather than failing the panel", async () => {
    server.slowlogRefusal = "NOPERM this user has no permissions to run the 'slowlog' command";
    expect(await slowQueries()).toEqual([]);
  });

  test("maps SLOWLOG entries to SlowQueryStats", async () => {
    const slow = await slowQueries();
    expect(slow.length).toBe(2);

    // Array args are joined into a command string; duration is microseconds -> ms
    expect(slow[0].queryId).toBe("1");
    expect(slow[0].query).toBe("GET user:1");
    expect(slow[0].calls).toBe(1);
    expect(slow[0].totalTime).toBe(1.5);
    expect(slow[0].avgTime).toBe(1.5);
    expect(slow[0].rows).toBe(0);

    // Non-array args payload falls back to String()
    expect(slow[1].queryId).toBe("2");
    expect(slow[1].query).toBe("HGETALL user:2");
    expect(slow[1].totalTime).toBe(2.5);
  });

  // Legacy "asks SLOWLOG for the caller's limit of entries, and for 10 without one": a panel request always carries a
  // limit the host resolves, so the "10 without one" half is the host's (stage 3 row).
  test("asks SLOWLOG for the caller's limit of entries", async () => {
    expect((await slowQueries(1)).map((entry) => entry.queryId)).toEqual(["1"]);
    await slowQueries(10);
    expect(server.calls.filter((call) => call.command === "SLOWLOG")).toEqual([
      { command: "SLOWLOG", args: ["GET", "1"] },
      { command: "SLOWLOG", args: ["GET", "10"] },
    ]);
  });
});

describe("getActiveSessions()", () => {
  test("a CLIENT LIST the server refuses answers no sessions rather than failing the panel", async () => {
    server.clientList = null;
    expect(await activeSessions()).toEqual([]);
  });

  test("returns client list as sessions", async () => {
    const sessions = await activeSessions();
    expect(sessions).toBeArray();
    expect(sessions.length).toBe(2);
    expect(sessions[0].user).toBeDefined();
  });

  test("reads the user column from CLIENT LIST's user field, not its name field", async () => {
    const sessions = await activeSessions();
    expect(sessions[0].user).toBe("studio");
    expect(sessions[1].user).toBe("default");
    expect(sessions[0].activity).toBe("idle");
    expect(sessions[1].activity).toBe("idle");
  });

  test("a blocked client is waiting, and a line with no flags is the ordinary idle client", async () => {
    server.clientList =
      "id=3 addr=127.0.0.1:6379 db=0 flags=bx cmd=blpop idle=0 user=app\nid=4 addr=127.0.0.1:6379 db=0 cmd=ping idle=1";
    const sessions = await activeSessions();
    expect(sessions.map((row) => [row.state, row.activity])).toEqual([
      ["bx", "waiting"],
      ["N", "idle"],
    ]);
  });

  // Legacy "..., and every client without one": a panel request always carries a limit the host resolves, so the
  // package's half is a limit above the count, and the absent limit is the host's (stage 3 row).
  test("answers the first clients of CLIENT LIST up to the caller's limit, and every client under a larger one", async () => {
    expect((await activeSessions(1)).map((row) => row.pid)).toEqual(["1"]);
    expect((await activeSessions(50)).map((row) => row.pid)).toEqual(["1", "2"]);
  });
});

describe("the sessions and slow queries panels read at their limit", () => {
  beforeEach(() => {
    // 60 connected clients: more than the dashboard's default session limit of 50, which the host resolves.
    server.clientList = Array.from(
      { length: 60 },
      (_, at) => `id=${at + 1} addr=127.0.0.1:${7000 + at} name= db=0 flags=N cmd=get idle=1 user=default`,
    ).join("\n");
  });

  // Legacy "a server with more clients than the dashboard's default session limit answers that many": the default of
  // 50 is the host's (stage 3 row); the package answers the limit the request carries.
  test("a server with more clients than the session limit answers that many", async () => {
    expect(await activeSessions(50)).toHaveLength(50);
    expect(await slowQueries(10)).toHaveLength(2);
  });

  test("an agent's sessions reading with a limit below the connected clients answers the limit", async () => {
    expect((await activeSessions(3)).map((row) => row.pid)).toEqual(["1", "2", "3"]);
  });

  test("an agent's slow queries reading with a limit below the logged entries answers the limit", async () => {
    expect((await slowQueries(1)).map((entry) => entry.queryId)).toEqual(["1"]);
  });
});

describe("getStorageStats()", () => {
  test("a configured maxmemory gives the memory row its share, and none without one", async () => {
    server.replies.INFO = LEGACY_INFO.replace("maxmemory:0", "maxmemory:4096000");
    const [memory] = await storage();
    expect(memory.name).toBe("Memory");
    expect(memory.usagePercent).toBe(50);

    server.replies.INFO = LEGACY_INFO;
    const [unbounded] = await storage();
    expect(unbounded.usagePercent).toBeUndefined();
    expect(server.calls.filter((call) => call.command === "INFO")).toEqual([
      { command: "INFO", args: ["memory"] },
      { command: "INFO", args: ["memory"] },
    ]);
  });

  test("an INFO the driver failed raises the editor's QueryError", async () => {
    server.infoRefusal = "Connection is closed.";
    const error = await failure(() => readRedisPanel(session, { panel: "storage" }, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("returns memory usage info", async () => {
    const stats = await storage();
    expect(stats).toBeArray();
    expect(stats.length).toBeGreaterThan(0);
    expect(typeof stats[0].name).toBe("string");
    expect(typeof stats[0].sizeBytes).toBe("number");
  });
});

// The legacy `getTableStats()` and `getIndexStats()` answered empty lists; the manifest offers neither panel, so Studio
// never asks, and a caller that skipped its check is refused as the SDK refuses it.
test("the tables and indexes panels, which the manifest does not offer, are refused as the SDK refuses them", async () => {
  const errors = await Promise.all(
    ([{ panel: "tables" }, { panel: "indexes" }] as const).map((request) =>
      failure(() => readRedisPanel(session, request, testCall())),
    ),
  );
  for (const error of errors) {
    expect(error).toBeInstanceOf(CallRefusalError);
    expect((error as CallRefusalError).refusals).toEqual([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  }
  expect(server.calls).toEqual([]);
});

describe("integer replies past 2^53", () => {
  test("still reads a small integer reply as an ordinary count", async () => {
    // The counts the package reads for itself arrive as digit strings under `stringNumbers`, and still reach the
    // overview and the key walk's page as numbers.
    expect((await overview()).tableCount).toBe(42);
    expect((await redisKeyScanPage(session, { cursor: "0", count: 100 }, testCall())).total).toBe(42);
  });

  test("reads a count a client hands over as a JS number the same way", async () => {
    server.dbsizeReply = 42;
    expect((await overview()).tableCount).toBe(42);
  });

  test.each<[string, unknown]>([
    ["a fraction", 1.5],
    ["text that is not a count", "OK"],
  ])("refuses an overview whose DBSIZE answered %s, rather than showing 0 keys", async (_label, reply) => {
    server.dbsizeReply = reply;
    const error = await failure(() => readRedisPanel(session, { panel: "overview" }, testCall()));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis answered no key count for the overview");
  });
});

describe("every monitoring wait is the call's", () => {
  /** Each read, by the command whose wait the call stops in. */
  const reads: Array<[string, string, (call: ReturnType<typeof testCall>) => Promise<unknown>]> = [
    ["health", "INFO", (call) => readRedisHealth(session, call)],
    ["the overview", "INFO", (call) => readRedisPanel(session, { panel: "overview" }, call)],
    ["the performance panel", "INFO", (call) => readRedisPanel(session, { panel: "performance" }, call)],
    ["the slow queries panel", "SLOWLOG", (call) => readRedisPanel(session, { panel: "slowQueries", limit: 10 }, call)],
    ["the sessions panel", "CLIENT", (call) => readRedisPanel(session, { panel: "activeSessions", limit: 50 }, call)],
    ["the storage panel", "INFO", (call) => readRedisPanel(session, { panel: "storage" }, call)],
    ["the server info", "INFO", (call) => runRedisMaintenance(session, { operation: "analyze" }, call)],
  ];

  // The slow queries and sessions panels answer an empty list for a refusal, the health read words its failure and the
  // server info answers a failed run: none of them may turn the call's own stop into that answer.
  test.each(reads)(
    "%s stopped by its caller raises the call's stop, never an answer",
    async (_label, command, read) => {
      const call = testCall();
      server.beforeInfo = command === "INFO" ? () => call.controller.abort() : null;
      server.beforeCommand = command === "INFO" ? null : () => call.controller.abort();
      const error = await failure(() => read(call));
      expect(error).toBeInstanceOf(CancelledError);
      expect(error.message).toBe(
        "The caller stopped the call before Redis answered; the command was sent and may still run on the server.",
      );
    },
  );

  test.each(reads)("%s on a closed session is refused before anything is sent", async (_label, _command, read) => {
    await closeRedisSession(session);
    server.calls.length = 0;
    const error = await failure(() => read(testCall()));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe("The Redis session is closed, so nothing was sent.");
    expect(server.calls).toEqual([]);
  });
});
