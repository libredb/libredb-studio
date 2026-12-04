/**
 * The record under the agent read-only profile, over a driver that answers what Redis 8.10.2 answered each principal
 * (tests/helpers/agent-driver.ts over the package's tests/fixtures/8.10.2/agent-boundary/): the read-only execute is
 * refused on an editor or an operations session, a connection with no ACL user of its own is refused before any
 * socket, every command is read against the closed table before anything is sent, and each one runs on a connection
 * of its own, proved read-only right before it. Ported from Studio's legacy tests/unit/db/redis/agent-provider.test.ts
 * at ee6a8a52f, its titles kept; each assertion through a Studio class reads the package's failure of that name as
 * the record throws it (its kind, and the package class as its cause).
 *
 * The legacy title "an estimate is refused, and so is a budget the shared check refuses" keeps its estimate half here:
 * a budget outside the contract's bounds is refused by Studio's host before the call (the SDK's request check), a
 * stage 3 host row.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import type { ExecuteAnswer, ExecuteRequest, OpenPolicy } from "@libredb/provider-sdk/calls";
import { REDIS_AGENT_SENTENCES } from "../../src/agent-statement";
import { ConnectionError, ExecutionProfileError, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { REDIS_AGENT_FAILURE_SENTENCES } from "../../src/metadata-read";
import { type RedisHandle, redisProviderImpl } from "../../src/provider";
import { REDIS_PROOF_SENTENCES } from "../../src/read-only-proof";
import { AgentServer, agentReplyError } from "../helpers/agent-driver";
import { answerRows } from "../helpers/answer-rows";
import { type CapturedStep, principalCapture, probeLabel, readRedisCapture } from "../helpers/redis-agent";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  EDITOR,
  fakeCall,
  openContext,
  refusalOf,
  rejection,
} from "../helpers/served";

const VERSION = "8.10.2";
const BUDGET = { maxRows: 200, maxBytes: 65_536 } as const;
/** The call's time left on the record's clock, fixed at 0: what legacy's budget named as its statement timeout. */
const TIME_LEFT = 4_000;

let server: AgentServer;
const record = () => redisProviderImpl({ driver: server.driver, now: () => 0 });

beforeEach(() => {
  server = new AgentServer();
});

function connection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    host: "127.0.0.1",
    port: 6379,
    user: "agent_reader_info",
    password: randomUUID(),
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete fields[name];
    else fields[name] = value;
  }
  return fields;
}

async function openUnder(policy: OpenPolicy, overrides: Record<string, unknown> = {}): Promise<RedisHandle> {
  return (await record().open(openContext(connection(overrides), policy))).handle;
}

/** One read-only execute of `statement` on `handle`, within `TIME_LEFT`. */
function readOnly(handle: RedisHandle, statement: string, mode?: "estimate-plan"): Promise<ExecuteAnswer> {
  const request: ExecuteRequest = {
    statement,
    page: { unlimited: true },
    readOnly: { budget: BUDGET, ...(mode === undefined ? {} : { mode }) },
  };
  return record().console.execute(handle, request, fakeCall(TIME_LEFT));
}

/** The package failure the record threw `error` for. */
function causeOf(error: Error): unknown {
  return error.cause;
}

describe("the profile", () => {
  test("queryReadOnly refuses an editor handle and an operations handle before anything is sent", async () => {
    for (const policy of [EDITOR, AGENT_METADATA]) {
      server.opened.length = 0;
      // oxlint-disable-next-line no-await-in-loop -- each policy's clients are read alone, so they open in turn.
      const handle = await openUnder(policy);
      // oxlint-disable-next-line no-await-in-loop -- the refusal is read on the session this policy opened.
      const error = await rejection(readOnly(handle, "TYPE agent:hash"));
      expect(refusalOf(error)).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: "Read-only execution requires a provider opened under the agent read-only profile",
      });
      expect(causeOf(error)).toBeInstanceOf(RefusedBeforeSendError);
      expect(server.opened).toHaveLength(1);
      // Unproved: the editor's open sends no probe, and keeps ioredis's ready check.
      expect(server.opened[0].pipelines).toEqual([]);
      expect(server.opened[0].options.enableReadyCheck).toBeUndefined();
    }
  });

  test("a connection that names no ACL user, or default, is refused before any socket", async () => {
    for (const [user, sentence] of [
      [undefined, REDIS_PROOF_SENTENCES.noUser],
      ["", REDIS_PROOF_SENTENCES.noUser],
      ["default", REDIS_PROOF_SENTENCES.defaultUser],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read against a server no open has reached.
      const error = await rejection(openUnder(AGENT_STATEMENTS, { user }));
      expect(causeOf(error)).toBeInstanceOf(ExecutionProfileError);
      expect(refusalOf(error).kind).toBe("execution-profile");
      expect(error.message).toBe(sentence);
      expect(server.opened).toEqual([]);
    }
  });

  test("the open proves the user in one round trip on the connection it keeps", async () => {
    await openUnder(AGENT_STATEMENTS);
    expect(server.opened).toHaveLength(1);
    expect(server.opened[0].options.username).toBe("agent_reader_info");
    // No ready check: its INFO is refused a +@read user, and ioredis would warn of that on every connection.
    expect(server.opened[0].options.enableReadyCheck).toBe(false);
    expect(server.opened[0].pipelines).toHaveLength(1);
    expect(server.opened[0].pipelines[0][0]).toEqual(["HELLO", "2"]);
    expect(server.opened[0].pipelines[0].slice(1).map(probeLabel)).toEqual(
      principalCapture(VERSION, "reader").probes.map((step) => probeLabel(step.argv)),
    );
    expect(server.opened[0].calls).toEqual([]);
    expect(server.opened[0].disconnected).toBe(false);
  });

  test.each([
    ["default-nopass", "DEL"],
    ["full", "DEL"],
    ["read-set", "SET"],
  ])("a %s user is refused at the open, and its connection closed", async (who, label) => {
    server.principal = who;
    const error = await rejection(openUnder(AGENT_STATEMENTS, { user: `agent_${who.replace(/-/g, "_")}` }));
    expect(error.message).toBe(REDIS_PROOF_SENTENCES.admitted(label));
    expect(refusalOf(error)).toMatchObject({ kind: "execution-profile", reasonCode: "PROFILE_PRIVILEGES_TOO_BROAD" });
    expect(server.opened[0].disconnected).toBe(true);
  });

  test("a SELECT or a proof whose reply the driver could not read fails the open as a ConnectionError naming it", async () => {
    server.selectError = new RangeError("Invalid array length. Please report this.");
    const select = await rejection(openUnder(AGENT_STATEMENTS, { database: "3" }));
    expect(causeOf(select)).toBeInstanceOf(ConnectionError);
    expect(select.message).toBe("Failed to connect to Redis: Invalid array length. Please report this.");
    expect(server.opened[0].pipelines).toEqual([]);
    expect(server.opened[0].disconnected).toBe(true);

    server.selectError = undefined;
    server.opened.length = 0;
    server.proofFailure = new RangeError("Maximum call stack size exceeded. Please report this.");
    const proof = await rejection(openUnder(AGENT_STATEMENTS));
    expect(causeOf(proof)).toBeInstanceOf(ConnectionError);
    expect(proof.message).toBe("Failed to connect to Redis: Maximum call stack size exceeded. Please report this.");
    expect(server.opened[0].disconnected).toBe(true);
  });

  test("a user that may write inside its own key pattern is refused at the open", async () => {
    server.principal = "scoped-writer";
    const error = await rejection(openUnder(AGENT_STATEMENTS, { user: "agent_scoped_writer" }));
    expect(error.message).toBe(REDIS_PROOF_SENTENCES.patternScoped("DEL"));
    expect(server.opened[0].disconnected).toBe(true);
  });
});

describe("one agent command", () => {
  async function opened(overrides: Record<string, unknown> = {}): Promise<RedisHandle> {
    const handle = await openUnder(AGENT_STATEMENTS, overrides);
    server.opened.length = 0;
    return handle;
  }

  test("runs on a connection of its own in the session database, proved right before it, then closed", async () => {
    const handle = await opened({ database: "3" });
    const result = await answerRows(await readOnly(handle, "TYPE agent:hash"));
    expect(result.fields).toEqual(["type"]);
    expect(result.rows).toEqual([{ type: "hash" }]);
    expect(result.rowCount).toBe(1);
    expect(server.opened).toHaveLength(1);
    expect(server.opened[0].options.commandTimeout).toBe(TIME_LEFT);
    expect(server.opened[0].options.enableReadyCheck).toBe(false);
    // It never reconnects, so the SELECT is the package's own and ioredis is given no `db` option to select itself.
    expect(server.opened[0].options.db).toBeUndefined();
    expect(server.opened[0].selected).toBe(3);
    expect(server.opened[0].pipelines).toHaveLength(1);
    expect(server.opened[0].pipelines[0][0]).toEqual(["HELLO", "2"]);
    expect(server.opened[0].calls).toEqual([["TYPE", "agent:hash"]]);
    expect(server.opened[0].disconnected).toBe(true);

    await readOnly(handle, "memory usage agent:hash samples 5");
    expect(server.opened).toHaveLength(2);
    expect(server.opened[1].calls).toEqual([["MEMORY", "USAGE", "agent:hash", "SAMPLES", "5"]]);
    expect(server.opened[1].pipelines).toHaveLength(1);
  });

  test("the command's connection is never reopened: no retry, no request retries and no offline queue", async () => {
    const handle = await opened();
    await readOnly(handle, "DBSIZE");
    const options = server.opened[0].options;
    expect(options.commandTimeout).toBe(TIME_LEFT);
    expect((options.retryStrategy as (times: number) => unknown)(1)).toBeNull();
    expect(options.maxRetriesPerRequest).toBe(0);
    expect(options.enableOfflineQueue).toBe(false);
  });

  // The package words a SELECT the driver failed without a reply as a failed connect ("Failed to connect to Redis:
  // ..."), where legacy passed the driver's error object on: no driver error leaves the package (P5).
  test("a connection that failed while connecting, or a SELECT nobody answered, is raised as the client's own failure", async () => {
    const handle = await opened({ database: "3" });
    server.connectingError = new Error("Command timed out");
    const timedOut = await rejection(readOnly(handle, "DBSIZE"));
    expect(timedOut.message).toBe(`Read-only execution exceeded the time budget: no answer within ${TIME_LEFT}ms`);
    expect(refusalOf(timedOut).kind).toBe("time-budget-refusal");
    expect(server.opened[0].pipelines).toEqual([]);
    expect(server.opened[0].disconnected).toBe(true);
    server.connectingError = new Error("read ECONNRESET");
    const reset = await rejection(readOnly(handle, "DBSIZE"));
    expect(reset.message).toBe("Failed to connect to Redis: read ECONNRESET");
    server.connectingError = undefined;
    server.selectError = new Error("Connection is closed.");
    const select = await rejection(readOnly(handle, "DBSIZE"));
    expect(causeOf(select)).toBeInstanceOf(ConnectionError);
    expect(select.message).toBe("Failed to connect to Redis: Connection is closed.");
    expect(server.opened.every((client) => client.calls.length === 0 && client.disconnected)).toBe(true);
  });

  test("every command outside the table is refused before any connection opens", async () => {
    const handle = await opened();
    const texts = ["GET agent:string", "KEYS *", "SCAN 0", "INFO keyspace", "DEL agent:hash", "TYPE a\nDEL a"];
    const errors = await Promise.all(texts.map((text) => rejection(readOnly(handle, text))));
    errors.forEach((error, index) => expect(refusalOf(error).kind, texts[index]).toBe("refused-before-send"));
    expect((await rejection(readOnly(handle, "GET agent:string"))).message).toBe(REDIS_AGENT_SENTENCES.metadataOnly);
    expect(server.opened).toEqual([]);
  });

  test("an estimate is refused before any connection opens", async () => {
    const handle = await opened();
    const error = await rejection(readOnly(handle, "DBSIZE", "estimate-plan"));
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: "Redis composes no estimating plan for the agent",
    });
    expect(server.opened).toEqual([]);
  });

  test("a write granted mid-run is refused at the next command, which is never sent", async () => {
    server.principal = "midrun";
    server.probeOverride = readRedisCapture<{ probesBeforeGrant: CapturedStep[] }>(VERSION, "midrun").probesBeforeGrant;
    const handle = await openUnder(AGENT_STATEMENTS, { user: "agent_midrun" });
    server.principal = "reader-info";
    expect((await answerRows(await readOnly(handle, "DBSIZE"))).rows).toEqual([{ keys: 8 }]);
    server.probeOverride = readRedisCapture<{ probesAfterGrant: CapturedStep[] }>(VERSION, "midrun").probesAfterGrant;
    server.opened.length = 0;
    const error = await rejection(readOnly(handle, "DBSIZE"));
    expect(causeOf(error)).toBeInstanceOf(ExecutionProfileError);
    expect(error.message).toBe(REDIS_PROOF_SENTENCES.admitted("DEL"));
    expect(server.opened[0].calls).toEqual([]);
    expect(server.opened[0].disconnected).toBe(true);
  });

  test("a server refusal is worded without the server's words, so the key it repeats never reaches the agent", async () => {
    const handle = await opened();
    const wrongType = await rejection(readOnly(handle, "STRLEN agent:hash"));
    expect(causeOf(wrongType)).toBeInstanceOf(QueryError);
    expect(wrongType.message).toBe(REDIS_AGENT_FAILURE_SENTENCES.wrongType);
    server.readOverride = {
      error: agentReplyError("ERR unknown command 'X', with args beginning with: 'agent:secret-key'"),
    };
    const echo = await rejection(readOnly(handle, "TYPE agent:secret-key"));
    expect(echo.message).toBe(REDIS_AGENT_FAILURE_SENTENCES.refused("ERR"));
    expect(echo.message).not.toContain("agent:secret-key");
  });

  // A failure that is not the server's is the editor's "Redis error: ..." with the driver's message alone, where legacy
  // passed the driver's error object on: no driver error leaves the package (P5).
  test("a reply that fits no column is withheld, and a failure that is not the server's passes as it is", async () => {
    const handle = await opened();
    server.readOverride = { reply: ["agent-field", "not-a-real-field-value"] };
    const withheld = await rejection(readOnly(handle, "TYPE agent:hash"));
    expect(causeOf(withheld)).toBeInstanceOf(QueryError);
    expect(withheld.message).not.toContain("not-a-real-field-value");
    server.readOverride = { error: new Error("Connection is closed.") };
    const dropped = await rejection(readOnly(handle, "TYPE agent:hash"));
    expect(dropped.message).toBe("Redis error: Connection is closed.");
    expect(causeOf(dropped)).toBeInstanceOf(QueryError);
    server.readOverride = { error: new Error("Command timed out") };
    const timedOut = await rejection(readOnly(handle, "DBSIZE"));
    expect(timedOut.message).toBe(`Read-only execution exceeded the time budget: no answer within ${TIME_LEFT}ms`);
    expect(refusalOf(timedOut).kind).toBe("time-budget-refusal");
  });

  test("a call with no time left dials nothing, and the agent reads its deadline as the time budget", async () => {
    const handle = await opened();
    // A call with no time left: the one-command connection is not dialled, and the agent reads the deadline as its
    // time budget, as legacy read the driver's own timeout (C6).
    const request: ExecuteRequest = { statement: "DBSIZE", page: { unlimited: true }, readOnly: { budget: BUDGET } };
    const error = await rejection(record().console.execute(handle, request, fakeCall(0)));
    expect(refusalOf(error).kind).toBe("time-budget-refusal");
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 0ms");
    expect(server.opened).toEqual([]);
  });

  test("a command its caller stops is cancelled, never read as the time budget", async () => {
    const handle = await opened();
    const call = fakeCall(TIME_LEFT);
    call.controller.abort();
    const request: ExecuteRequest = { statement: "DBSIZE", page: { unlimited: true }, readOnly: { budget: BUDGET } };
    const error = await rejection(record().console.execute(handle, request, call));
    expect(refusalOf(error).kind).toBe("cancelled");
    expect(server.opened).toEqual([]);
  });
});

describe("the object surface under the profile", () => {
  async function profiled(): Promise<RedisHandle> {
    const handle = await openUnder(AGENT_STATEMENTS, { database: "2" });
    server.opened.length = 0;
    return handle;
  }

  test("the grounding walk reads the session database alone, counts nothing and lists no key or library name", async () => {
    const handle = await profiled();
    const tree = record().objects?.tree;
    if (tree === undefined) throw new Error("the record serves no tree");
    expect(await tree(handle, { action: "containers" }, fakeCall())).toEqual({
      containers: [{ path: ["2"], name: "2", level: 0, isSessionDefault: true }],
    });
    expect(await tree(handle, { action: "containers", parent: ["2"] }, fakeCall())).toEqual({ containers: [] });
    const { counts } = (await tree(handle, { action: "count", container: ["2"] }, fakeCall())) as {
      counts: Record<string, unknown>;
    };
    expect(Object.keys(counts).sort()).toEqual(["function", "keyspace"]);
    for (const count of Object.values(counts)) {
      expect(count).toEqual({
        unavailable:
          "Agent mode on Redis reads metadata only, and key names count as stored values, so no key, key grouping or library name is listed to it.",
      });
    }
    expect(await tree(handle, { action: "list", container: ["2"], kind: "keyspace" }, fakeCall())).toEqual({
      objects: [],
    });
    expect(await tree(handle, { action: "list", container: ["2"], kind: "function" }, fakeCall())).toEqual({
      objects: [],
    });
    expect(await tree(handle, { action: "describeMany", container: ["2"], kind: "keyspace" }, fakeCall())).toEqual({
      details: [],
    });
    expect(server.opened).toEqual([]);
  });

  // Characterizes the behaviour as it stands: these answers send nothing, and a closed session refuses them as legacy's
  // `ensureConnected` did, the way it refuses every read that sends something.
  test("a closed session refuses the profile's answers that send nothing, before anything is sent", async () => {
    const handle = await profiled();
    await record().close(handle, fakeCall());
    const tree = record().objects?.tree;
    if (tree === undefined) throw new Error("the record serves no tree");
    for (const request of [
      { action: "containers" },
      { action: "count", container: ["2"] },
      { action: "list", container: ["2"], kind: "keyspace" },
      { action: "describeMany", container: ["2"], kind: "keyspace" },
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read in turn, on the one closed session.
      const error = await rejection(tree(handle, request, fakeCall()));
      expect(refusalOf(error)).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: "The Redis session is closed, so nothing was sent.",
      });
    }
    expect(server.opened).toEqual([]);
  });

  test("the editor's surfaces refuse: the key walk, a grouping's detail and a raw command", async () => {
    const handle = await profiled();
    const surface =
      "A Redis handle opened under the agent read-only profile answers only the agent's metadata reads, through queryReadOnly.";
    const walk = await rejection(record().objects?.keyScan?.(handle, { cursor: "0", count: 10 }, fakeCall()));
    expect(walk.message).toBe(surface);
    expect(refusalOf(walk).kind).toBe("query");
    const detail = await rejection(
      record().objects?.tree?.(handle, { action: "describe", path: ["2", "user:*"], kind: "keyspace" }, fakeCall()),
    );
    expect(detail.message).toBe(surface);
    expect(refusalOf(detail).kind).toBe("query");
    const raw = await rejection(
      record().console.execute(handle, { statement: "DEL agent:hash", page: { unlimited: true } }, fakeCall()),
    );
    expect(refusalOf(raw)).toEqual({ kind: "refused-before-send", outcome: "not-sent", message: surface });
    expect(server.opened).toEqual([]);
  });
});

describe("the monitoring reads under the profile", () => {
  test("a slow-log entry carries the command name, the argument count and the timing, never an argument", async () => {
    const handle = await openUnder(AGENT_STATEMENTS);
    server.readOverride = {
      reply: [["3", "1700000000", "1500", ["GET", "token-MARKER-f1f9cab0"], "10.0.0.1:5000", "app"]],
    };
    const panel = await record().monitoring?.panel?.(handle, { panel: "slowQueries", limit: 10 }, fakeCall());
    expect(panel).toEqual({
      slowQueries: [{ queryId: "3", query: "GET (1 argument)", calls: 1, totalTime: 1.5, avgTime: 1.5, rows: 0 }],
    });
    expect(server.opened[0].calls).toEqual([["SLOWLOG", "GET", "10"]]);
  });
});

describe("the agent read-only path on an editor handle", () => {
  test("queryReadOnly refuses a handle not opened under the agent read-only profile, before any command", async () => {
    const handle = await openUnder(EDITOR, { user: undefined, password: undefined, database: "0" });
    const error = await rejection(readOnly(handle, "DBSIZE"));
    expect(error.message).toBe("Read-only execution requires a provider opened under the agent read-only profile");
    expect(server.opened[0].calls).toEqual([]);
    expect(server.opened).toHaveLength(1);
  });
});
