/**
 * Redis's record end to end over the real ioredis from the workspace install (the record's own wire, no driver handed
 * in) and an in-process RESP peer on loopback (tests/helpers/resp-peer.ts): the open, a console command, a server
 * refusal leaving as the package's kind, and the close, each through the calls Studio makes. The behaviours behind each
 * call are held by the unit suites over the stand-in driver; this file holds that the served record reaches the real
 * driver for them.
 *
 * Every wait is on a reply the peer gives, never a timer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type RedisHandle, redisProviderImpl } from "../../src/provider";
import { answerRows } from "../helpers/answer-rows";
import { type RespHandler, RespPeer } from "../helpers/resp-peer";
import { AGENT_METADATA, EDITOR, fakeCall, openContext, realCall, refusalOf, rejection } from "../helpers/served";

const record = redisProviderImpl();
let peer: RespPeer | undefined;
let handle: RedisHandle | undefined;

afterEach(async () => {
  if (handle !== undefined) await record.close(handle, fakeCall());
  handle = undefined;
  await peer?.close();
  peer = undefined;
});

async function openOn(handler: RespHandler, policy = EDITOR): Promise<RedisHandle> {
  peer = await RespPeer.start(handler);
  const opened = await record.open(openContext({ host: "127.0.0.1", port: peer.port }, policy, realCall()));
  return opened.handle;
}

describe("the record over the real driver", () => {
  test("a Sentinel connection's open asks the listed sentinel for the master, and the console runs there (#2314)", async () => {
    peer = await RespPeer.start((words) => (words[0]?.toUpperCase() === "PING" ? { status: "PONG" } : undefined));
    const masterPort = peer.port;
    const watcher = await RespPeer.start((words) =>
      words[0]?.toUpperCase() === "SENTINEL" && words[1] === "get-master-addr-by-name" && words[2] === "mymaster"
        ? ["127.0.0.1", String(masterPort)]
        : undefined,
    );
    try {
      const connection = {
        topology: "sentinel",
        masterName: "mymaster",
        sentinelNodes: `127.0.0.1:${watcher.port}`,
      };
      handle = (await record.open(openContext(connection, EDITOR, realCall()))).handle;
      const answer = await record.console.execute(handle, { statement: "PING", page: { unlimited: true } }, realCall());
      expect((await answerRows(answer)).rows).toEqual([{ result: "PONG" }]);
      expect(watcher.sent("SENTINEL")).toContainEqual(["sentinel", "get-master-addr-by-name", "mymaster"]);
    } finally {
      await watcher.close();
    }
  });

  test("a console command runs on the session the open made, and its reply is the answer's rows", async () => {
    handle = await openOn((words) => (words[0]?.toUpperCase() === "PING" ? { status: "PONG" } : undefined));
    const answer = await record.console.execute(handle, { statement: "PING", page: { unlimited: true } }, realCall());
    expect((await answerRows(answer)).rows).toEqual([{ result: "PONG" }]);
    expect(peer?.sent("PING")).toEqual([["PING"]]);
  });

  test("a command the server refuses leaves the record as the package's query kind, in the server's words", async () => {
    handle = await openOn((words) =>
      words[0]?.toUpperCase() === "GET" ? { error: "ERR wrong number of arguments" } : undefined,
    );
    const error = await rejection(
      record.console.execute(handle, { statement: "GET k", page: { unlimited: true } }, realCall()),
    );
    expect(refusalOf(error)).toMatchObject({ kind: "query", message: "Redis error: ERR wrong number of arguments" });
  });

  test("a refused FUNCTION LIST costs the function libraries alone: the count and the key patterns answer, and the library listing is refused as the query kind", async () => {
    // Plan mode's metadata session: agent-mode and sent no statement, so its tree reads the server. The server refuses
    // FUNCTION LIST as Redis words a missing command, naming the ACL user.
    handle = await openOn((words) => {
      const command = words[0]?.toUpperCase();
      if (command === "SCAN") return ["0", ["user:1", "user:2"]];
      if (command === "TYPE") return { status: "string" };
      if (command === "FUNCTION") {
        return { error: "NOPERM User plan_reader has no permissions to run the 'function|list' command" };
      }
      return undefined;
    }, AGENT_METADATA);
    const tree = record.objects?.tree;
    if (tree === undefined) throw new Error("the record serves no tree");

    expect(await tree(handle, { action: "count", container: ["0"] }, realCall())).toEqual({
      counts: {
        keyspace: { count: 1 },
        function: { unavailable: "NOPERM User plan_reader has no permissions to run the 'function|list' command" },
      },
    });
    expect(await tree(handle, { action: "list", container: ["0"], kind: "keyspace" }, realCall())).toEqual({
      objects: [{ path: ["0", "user:*"], name: "user:*", kind: "keyspace", rowCount: 2 }],
    });
    const refusal = refusalOf(
      await rejection(tree(handle, { action: "list", container: ["0"], kind: "function" }, realCall())),
    );
    expect(refusal).toEqual({
      kind: "query",
      message:
        "Redis refused the read: the connection's ACL user does not hold the 'function|list' command it needs (NOPERM).",
    });
    expect(refusal.message).not.toContain("plan_reader");
  });
});
