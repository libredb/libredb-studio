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
import { EDITOR, fakeCall, openContext, realCall, refusalOf, rejection } from "../helpers/served";

const record = redisProviderImpl();
let peer: RespPeer | undefined;
let handle: RedisHandle | undefined;

afterEach(async () => {
  if (handle !== undefined) await record.close(handle, fakeCall());
  handle = undefined;
  await peer?.close();
  peer = undefined;
});

async function openOn(handler: RespHandler): Promise<RedisHandle> {
  peer = await RespPeer.start(handler);
  const opened = await record.open(openContext({ host: "127.0.0.1", port: peer.port }, EDITOR, realCall()));
  return opened.handle;
}

describe("the record over the real driver", () => {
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
});
