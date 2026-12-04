/**
 * The console's session over the real ioredis from the workspace install (src/wire.ts's driver) and an in-process RESP
 * peer on loopback (tests/helpers/resp-peer.ts): what the stand-in driver cannot show, because the real driver builds
 * the error objects and matches the replies.
 *
 * - A `ReplyError` ioredis raises for the sign-in carries the `AUTH` command with the password on its `command` field;
 *   the package's failure, and the provider error the record throws, carry only its message.
 * - A command the call stops waiting on is still answered on the connection, in its order, and that answer is dropped:
 *   the next command gets its own reply.
 *
 * Every wait is on a signal the peer gives (the command reached it) or on a promise the test settles, never a timer.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { AuthenticationError, CancelledError, QueryError, toThrown } from "../../src/kinds";
import { closeRedisSession, executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { ioredisDriver } from "../../src/wire";
import { answerRows } from "../helpers/answer-rows";
import { testCall } from "../helpers/call";
import { carries } from "../helpers/carried-text";
import { redisInput, type RedisOverrides } from "../helpers/connection";
import { type RespHandler, RespPeer } from "../helpers/resp-peer";

let peer: RespPeer | undefined;
let session: RedisSession | undefined;

afterEach(async () => {
  if (session !== undefined) await closeRedisSession(session);
  session = undefined;
  await peer?.close();
  peer = undefined;
});

async function openOn(handler: RespHandler, overrides: RedisOverrides = {}): Promise<RedisSession> {
  peer = await RespPeer.start(handler);
  const options = buildRedisConnectionOptions(redisInput({ host: "127.0.0.1", port: peer.port, ...overrides }));
  return openRedisSession(ioredisDriver, options, false, testCall());
}

describe("the session over the real driver", () => {
  test("no thrown error or answer carries the connection's password", async () => {
    const password = randomUUID();
    const refused = await openOn(
      (words) =>
        words[0]?.toUpperCase() === "AUTH"
          ? { error: "WRONGPASS invalid username-password pair or user is disabled." }
          : undefined,
      { user: "reader", password },
    ).catch((error: Error) => error);
    expect(refused).toBeInstanceOf(AuthenticationError);
    expect((refused as Error).message).toBe(
      "Failed to connect to Redis: WRONGPASS invalid username-password pair or user is disabled.",
    );
    // The peer read the password (ioredis writes the command name in lower case), so the test reached the driver's
    // error that carries it.
    expect(peer?.sent("AUTH")).toEqual([["auth", "reader", password]]);
    expect(carries(refused, password)).toBe(false);
    expect(carries(toThrown(refused), password)).toBe(false);
    await peer?.close();

    // Signed in, a command the server refuses and a command it answers carry nothing of the password either.
    session = await openOn(
      (words) => {
        const command = words[0]?.toUpperCase();
        if (command === "GET") return { error: "ERR wrong number of arguments" };
        return command === "PING" ? { status: "PONG" } : undefined;
      },
      { user: "reader", password },
    );
    const failed = await executeRedis(session, "GET k", testCall()).catch((error: Error) => error);
    expect(failed).toBeInstanceOf(QueryError);
    expect((failed as Error).message).toBe("Redis error: ERR wrong number of arguments");
    expect(carries(failed, password)).toBe(false);
    expect(carries(toThrown(failed), password)).toBe(false);
    // The answer's rows are held in its result source, out of reach of a walk of the answer, so they are read first.
    const answer = await answerRows(await executeRedis(session, "PING", testCall()));
    expect(answer.rows).toEqual([{ result: "PONG" }]);
    expect(carries(answer, password)).toBe(false);
  });

  test("a command the call stops waiting on is dropped, and the next command gets its own reply", async () => {
    let arrived = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    let release = (): void => undefined;
    const held = new Promise<string>((resolve) => {
      release = () => resolve("the held reply");
    });
    session = await openOn((words) => {
      const command = words[0]?.toUpperCase();
      if (command === "GET" && words[1] === "slow") {
        arrived();
        return held;
      }
      if (command === "GET") return `value of ${words[1]}`;
      return undefined;
    });
    const call = testCall();
    const running = executeRedis(session, "GET slow", call).catch((error: Error) => error);
    await reached;
    call.controller.abort();
    expect(await running).toBeInstanceOf(CancelledError);

    const next = executeRedis(session, "GET fast", testCall());
    release();
    expect((await answerRows(await next)).rows).toEqual([{ result: "value of fast" }]);
  });
});
