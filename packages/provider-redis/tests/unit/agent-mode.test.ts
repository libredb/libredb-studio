/**
 * An agent-mode session: one the operations profile opens (read-only, sent no statement, never proved), which plan
 * mode and the operations workflow ground on. Its reads name no stored value: a slow-log entry carries the command
 * name and its argument count, a key with no delimiter is counted under one grouping and never named, and a server
 * refusal is worded without the ACL user it names; an editor session keeps the full reads. The legacy provider suite's
 * describe "an agent-mode handle reads metadata only" (Studio's tests/integration/db/redis-provider.test.ts at
 * ee6a8a52f), its titles kept, through the record over the stand-in driver (tests/helpers/fake-ioredis.ts).
 */
import { beforeEach, describe, expect, test } from "bun:test";
import type { OpenPolicy, SlowQueryStats, TreeRequest } from "@libredb/provider-sdk/calls";
import { type RedisHandle, redisProviderImpl } from "../../src/provider";
import { FakeRedisServer, replyError } from "../helpers/fake-ioredis";
import { AGENT_METADATA, EDITOR, fakeCall, openContext, refusalOf, rejection } from "../helpers/served";

/** The marker the browser pass seeded into key names and values, standing in for a stored token. */
const MARKER = "MARKER-f1f9cab0";

let server: FakeRedisServer;
const record = () => redisProviderImpl({ driver: server.driver, now: () => 0 });

async function openUnder(policy: OpenPolicy, database?: string): Promise<RedisHandle> {
  const connection = { host: "localhost", port: 6379, ...(database === undefined ? {} : { database }) };
  return (await record().open(openContext(connection, policy))).handle;
}

let agent: RedisHandle;
let editor: RedisHandle;

beforeEach(async () => {
  server = new FakeRedisServer();
  agent = await openUnder(AGENT_METADATA);
  editor = await openUnder(EDITOR);
});

/** What Redis 8.10.2 refuses a `~* +@read` user each command with, naming the user. */
const refusedTo = (command: string) => `NOPERM User agent_reader has no permissions to run the '${command}' command`;

async function tree(handle: RedisHandle, request: TreeRequest): Promise<Record<string, unknown>> {
  const read = record().objects?.tree;
  if (read === undefined) throw new Error("the record serves no tree");
  return (await read(handle, request, fakeCall())) as unknown as Record<string, unknown>;
}

async function slowQueries(handle: RedisHandle): Promise<SlowQueryStats[]> {
  const answer = await record().monitoring?.panel?.(handle, { panel: "slowQueries", limit: 10 }, fakeCall());
  return [...((answer as { slowQueries: readonly SlowQueryStats[] } | undefined)?.slowQueries ?? [])];
}

describe("an agent-mode handle reads metadata only", () => {
  // The editor handle's refusal shapes are pinned under listContainers (#2163); this pins the agent-mode handle to the same list.
  test("a user refused CONFIG GET lists the session database alone on an agent-mode handle", async () => {
    server.configFailure = replyError(refusedTo("config|get"));
    const session = await openUnder(AGENT_METADATA, "2");
    expect(await tree(session, { action: "containers" })).toEqual({
      containers: [{ path: ["2"], name: "2", level: 0, isSessionDefault: true }],
    });
  });

  test("a refusal of the object surface on an agent-mode handle names the command and never the user", async () => {
    server.scanReplyRefusal = refusedTo("scan");
    const refused = await rejection(tree(agent, { action: "list", container: ["0"], kind: "keyspace" }));
    expect(refusalOf(refused)).toEqual({
      kind: "query",
      message: "Redis refused the read: the connection's ACL user does not hold the 'scan' command it needs (NOPERM).",
    });
    const editorRefused = await rejection(tree(editor, { action: "list", container: ["0"], kind: "keyspace" }));
    expect(editorRefused.message).toContain(refusedTo("scan"));
  });

  test("a SELECT refused on an agent-mode handle names the command and never the user", async () => {
    server.selectRefusal = refusedTo("select");
    expect((await rejection(openUnder(AGENT_METADATA, "1"))).message).toBe(
      "Redis refused database 1: the connection's ACL user does not hold the 'select' command it needs (NOPERM).",
    );
    server.selectRefusal = "NOPERM No permissions to access a key";
    expect((await rejection(openUnder(AGENT_METADATA, "1"))).message).toBe(
      "Redis refused database 1: the connection's ACL user may not access a key or channel it needs (NOPERM).",
    );
    server.selectRefusal = "ERR DB index is out of range";
    expect((await rejection(openUnder(AGENT_METADATA, "1"))).message).toBe(
      "Redis refused database 1: ERR DB index is out of range",
    );
  });

  test("a slow-log entry carries the command name, the argument count and the timing, never an argument", async () => {
    server.slowlog = [
      [7, 1700000000, 1500, ["HSET", `user:${MARKER}:profile`, `name-${MARKER}`, "Alice"], "10.0.0.1:5000", MARKER],
      [8, 1700000001, 2500, ["GET", `token-${MARKER}`], "10.0.0.1:5001", ""],
      [9, 1700000002, 500, ["PING"], "10.0.0.1:5002", ""],
    ];
    const slow = await slowQueries(agent);
    expect(slow).toEqual([
      { queryId: "7", query: "HSET (3 arguments)", calls: 1, totalTime: 1.5, avgTime: 1.5, rows: 0 },
      { queryId: "8", query: "GET (1 argument)", calls: 1, totalTime: 2.5, avgTime: 2.5, rows: 0 },
      { queryId: "9", query: "PING (0 arguments)", calls: 1, totalTime: 0.5, avgTime: 0.5, rows: 0 },
    ]);
    expect(JSON.stringify(slow)).not.toContain(MARKER);
  });

  test("a slow-log entry Redis cut at 32 words counts the arguments its marker names", async () => {
    // Redis keeps 31 words of a longer argv and makes the 32nd "... (N more arguments)": 1 + 30 + N words were sent.
    const kept = Array.from({ length: 30 }, (_, index) => `${MARKER}-${index}`);
    server.slowlog = [[1, 1700000000, 1000, ["MSET", ...kept, "... (12 more arguments)"], "", ""]];
    const [entry] = await slowQueries(agent);
    expect(entry.query).toBe("MSET (42 arguments)");
  });

  test("a short entry whose last argument reads like the cut marker is counted as it stands", async () => {
    server.slowlog = [[1, 1700000000, 1000, ["SET", MARKER, "... (12 more arguments)"], "", ""]];
    const [entry] = await slowQueries(agent);
    expect(entry.query).toBe("SET (2 arguments)");
  });

  test("a slow-log entry whose words are not a list is withheld whole", async () => {
    server.slowlog = [[2, 1700000001, 2500, `HGETALL user:${MARKER}`, "", ""]];
    const slow = await slowQueries(agent);
    expect(slow.map((entry) => entry.query)).toEqual(["(the entry's command words were not a list, so none is shown)"]);
    expect(JSON.stringify(slow)).not.toContain(MARKER);
  });

  test("an editor handle keeps the full slow log", async () => {
    server.slowlog = [[8, 1700000001, 2500, ["GET", `token-${MARKER}`], "", ""]];
    expect((await slowQueries(editor)).map((entry) => entry.query)).toEqual([`GET token-${MARKER}`]);
  });

  test("a key with no delimiter is counted under one grouping, never named, and a grouping names its leading segment only", async () => {
    server.scanPages = [
      `user:${MARKER}:profile`,
      `user:${MARKER}:cart`,
      `token-${MARKER}`,
      `0.token-${MARKER}`,
      `:${MARKER}`,
    ];
    const { objects } = (await tree(agent, { action: "list", container: ["0"], kind: "keyspace" })) as {
      objects: { name: string; rowCount: number }[];
    };
    expect(objects.map((object) => [object.name, object.rowCount])).toEqual([
      ["(keys with no delimiter)", 3],
      ["user:*", 2],
    ]);
    expect(await tree(agent, { action: "count", container: ["0"] })).toMatchObject({
      counts: { keyspace: { count: 2 } },
    });
    const { details } = (await tree(agent, { action: "describeMany", container: ["0"], kind: "keyspace" })) as {
      details: { path: string[] }[];
    };
    expect(details.map((detail) => detail.path)).toEqual([
      ["0", "(keys with no delimiter)"],
      ["0", "user:*"],
    ]);
    const { detail } = (await tree(agent, {
      action: "describe",
      path: ["0", "(keys with no delimiter)"],
      kind: "keyspace",
    })) as { detail: { path: string[] } };
    expect(detail.path).toEqual(["0", "(keys with no delimiter)"]);
    expect(JSON.stringify({ objects, details, detail })).not.toContain(MARKER);
  });

  test("a key with no delimiter is not found by its own name on an agent-mode handle", async () => {
    server.scanPages = [`token-${MARKER}`];
    const error = await rejection(
      tree(agent, { action: "describe", path: ["0", `token-${MARKER}`], kind: "keyspace" }),
    );
    expect(refusalOf(error).kind).toBe("query");
  });

  test("an editor handle still names a key with no delimiter as its own grouping", async () => {
    server.scanPages = [`token-${MARKER}`, "user:1"];
    const { objects } = (await tree(editor, { action: "list", container: ["0"], kind: "keyspace" })) as {
      objects: { name: string }[];
    };
    expect(objects.map((object) => object.name)).toEqual([`token-${MARKER}`, "user:*"]);
  });

  test("a session row carries no client-supplied connection name", async () => {
    server.clientList = `id=1 addr=127.0.0.1:6379 name=${MARKER} lib-name=${MARKER} db=0 flags=N cmd=get idle=5 user=studio`;
    const answer = await record().monitoring?.panel?.(agent, { panel: "activeSessions", limit: 50 }, fakeCall());
    const sessions = (answer as { activeSessions: readonly { query: string }[] } | undefined)?.activeSessions ?? [];
    expect(sessions.map((session) => session.query)).toEqual(["get"]);
    expect(JSON.stringify(sessions)).not.toContain(MARKER);
  });
});
