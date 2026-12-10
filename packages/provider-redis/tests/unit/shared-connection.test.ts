/**
 * The commands the console does not send on the session's shared client (src/shared-connection.ts): the legacy
 * provider suite's refusals and their controls, run through the session as they ran through `query()`, and each set's
 * sentence read directly. The NUL forms are here because the server matches a command word only up to a NUL, and the
 * label is JSON so the NUL shows in the test name (#1107).
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { QueryError } from "../../src/kinds";
import { executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { sharedConnectionRefusal } from "../../src/shared-connection";
import { testCall } from "../helpers/call";
import { redisInput } from "../helpers/connection";
import { FakeRedisServer } from "../helpers/fake-ioredis";

let server: FakeRedisServer;
let session: RedisSession;

beforeEach(async () => {
  server = new FakeRedisServer();
  session = await openRedisSession(
    server.driver,
    buildRedisConnectionOptions(redisInput({ database: "2" })),
    false,
    testCall(),
  );
  server.calls.length = 0;
});

describe("query()", () => {
  // Every command runs on the ONE client every later request shares, so a command that would leave it in another
  // database, as another user, no longer answering, or blocked is refused before it reaches the server.
  test.each(
    [
      "SELECT 0",
      '{"command":"select","args":["0"]}',
      "SELECT\u0000 0",
      '{"command":"SELECT\\u0000","args":["0"]}',
      "RESET",
      "AUTH default x",
      "HELLO 3",
      "READWRITE",
      '{"command":"readwrite"}',
      "QUIT",
      "SUBSCRIBE news",
      "PSUBSCRIBE news:*",
      "SSUBSCRIBE news",
      "MONITOR",
      "CLIENT REPLY OFF",
      "client reply skip",
      "CLIENT REPLY\u0000 OFF",
      "BLPOP queue 0",
      "BRPOP queue 5",
      "BRPOPLPUSH queue done 0",
      "BLMOVE queue done LEFT RIGHT 0",
      "BLMPOP 0 1 queue LEFT",
      "BZPOPMIN ranks 0",
      "BZPOPMAX ranks 0",
      "BZMPOP 0 1 ranks MIN",
      "WAIT 1 0",
      "WAITAOF 0 1 0",
      "XREAD BLOCK 0 STREAMS events $",
      "XREAD COUNT 10 block 100 STREAMS events $",
      "XREADGROUP GROUP readers r1 BLOCK 0 STREAMS events >",
    ].map((statement) => [JSON.stringify(statement), statement]),
  )("%s is refused before it reaches the shared client (#1107)", async (_label, statement) => {
    const error = await executeRedis(session, statement, testCall()).catch((failure: Error) => failure);
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toMatch(/shared connection/);
    expect(server.calls).toEqual([]);

    await executeRedis(session, "GET mykey", testCall());
    expect(server.clients.at(-1)?.database).toBe(2);
  });

  // The controls for the refusal above: the same words where they leave the shared client as it was. A stream KEY or
  // a GROUP named BLOCK is not the BLOCK option, an XREAD without STREAMS is the server's to refuse, and UNSUBSCRIBE
  // outside subscriber mode answers 0 and changes nothing (measured).
  test.each([
    "XREAD COUNT 1 STREAMS events 0",
    "XREAD COUNT 1",
    "XREAD STREAMS BLOCK 0",
    "XREADGROUP GROUP BLOCK r1 STREAMS events >",
    "CLIENT INFO",
    "LPOP queue",
    "UNSUBSCRIBE",
  ])("%s still runs (#1107)", async (statement) => {
    await executeRedis(session, statement, testCall());
    const [command, ...args] = statement.split(" ");
    expect(server.calls).toEqual([{ command, args }]);
  });
});

describe("each refusal's words", () => {
  test("a command that would change the connection names itself, and SELECT says where the database is picked", () => {
    expect(sharedConnectionRefusal("select\u0000", ["0"])).toBe(
      "SELECT is not run here: it would change the shared connection for every later request. Pick the database in the Keys panel, or change the connection's Database field.",
    );
    for (const command of ["RESET", "AUTH", "HELLO", "READWRITE"]) {
      expect(sharedConnectionRefusal(command, [])).toBe(
        `${command} is not run here: it would change the shared connection for every later request.`,
      );
    }
  });

  test("a command after which the connection stops answering names itself, CLIENT REPLY by its subcommand", () => {
    for (const command of ["QUIT", "SUBSCRIBE", "PSUBSCRIBE", "SSUBSCRIBE", "MONITOR"]) {
      expect(sharedConnectionRefusal(command, [])).toBe(
        `${command} is not run here: the shared connection would stop answering later requests.`,
      );
    }
    expect(sharedConnectionRefusal("CLIENT", ["reply\u0000", "OFF"])).toBe(
      "CLIENT REPLY is not run here: the shared connection would stop answering later requests.",
    );
    expect(sharedConnectionRefusal("CLIENT", ["INFO"])).toBeNull();
    expect(sharedConnectionRefusal("CLIENT", [])).toBeNull();
  });

  test("a command that holds the connection names itself, a stream read by its BLOCK option", () => {
    for (const command of ["BLPOP", "BRPOP", "BRPOPLPUSH", "BLMOVE", "BLMPOP", "BZPOPMIN", "BZPOPMAX", "BZMPOP"]) {
      expect(sharedConnectionRefusal(command, [])).toBe(
        `${command} is not run here: every other request on the shared connection would wait until it returns.`,
      );
    }
    for (const command of ["WAIT", "WAITAOF"]) expect(sharedConnectionRefusal(command, [])).not.toBeNull();
    expect(sharedConnectionRefusal("XREAD", ["BLOCK\u0000", "0", "STREAMS", "s", "$"])).toBe(
      "XREAD BLOCK is not run here: every other request on the shared connection would wait until it returns.",
    );
    expect(sharedConnectionRefusal("XREADGROUP", ["GROUP", "g", "c", "BLOCK", "0", "STREAMS", "s", ">"])).toBe(
      "XREADGROUP BLOCK is not run here: every other request on the shared connection would wait until it returns.",
    );
  });
});
