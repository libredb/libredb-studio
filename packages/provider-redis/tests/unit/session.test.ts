/**
 * The console's session (src/session.ts): the legacy provider suite's `query()`, `endOpenQueryTransaction()`,
 * "additional query scenarios", "integer replies past 2^53" and "a reconnect's SELECT of the database refused by the
 * server" titles, over the stand-in driver (tests/helpers/fake-ioredis.ts) in place of `mock.module("ioredis")`, each
 * answer read back through the SDK's check (tests/helpers/answer-rows.ts). The titles that read the generators, the
 * overview or the key walk are their own rounds' (implement.md, round C); the refusals of what would change the shared
 * connection are shared-connection.test.ts's.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { CancelledError, QueryError, RefusedBeforeSendError, TimeoutError, toThrown } from "../../src/kinds";
import { closeRedisSession, endRedisScope, executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { answerCells, answerRows, type LegacyRows } from "../helpers/answer-rows";
import { testCall } from "../helpers/call";
import { carries } from "../helpers/carried-text";
import { redisInput, type RedisOverrides } from "../helpers/connection";
import { FakeRedisServer, replyError } from "../helpers/fake-ioredis";

let server: FakeRedisServer;
let session: RedisSession;

async function open(overrides: RedisOverrides = {}, agentProfile = false): Promise<RedisSession> {
  return openRedisSession(server.driver, buildRedisConnectionOptions(redisInput(overrides)), agentProfile, testCall());
}

/** `statement` run on the session within a call of ten seconds, read back as the legacy provider's result. */
async function query(statement: string, on: RedisSession = session): Promise<LegacyRows> {
  return answerRows(await executeRedis(on, statement, testCall()));
}

/** Why running `statement` failed; a resolved run is a fault of the test. */
async function failure(statement: string, on: RedisSession = session): Promise<Error> {
  return executeRedis(on, statement, testCall()).then(
    () => new Error("the run resolved"),
    (error: Error) => error,
  );
}

beforeEach(async () => {
  server = new FakeRedisServer();
  session = await open();
  server.calls.length = 0;
});

describe("query()", () => {
  test("JSON format command works", async () => {
    const result = await query(JSON.stringify({ command: "GET", args: ["mykey"] }));
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows[0].result).toBe("hello-world");
  });

  test("plain text command works", async () => {
    const result = await query("GET mykey");
    expect(result.rows[0].result).toBe("hello-world");
  });

  test("empty command throws QueryError", async () => {
    expect(await failure("   ")).toBeInstanceOf(QueryError);
  });

  test("HGETALL returns field/value pairs", async () => {
    const result = await query(JSON.stringify({ command: "HGETALL", args: ["user:1"] }));
    expect(result.fields).toContain("field");
    expect(result.fields).toContain("value");
    expect(result.rows[0].field).toBe("field1");
    expect(result.rows[0].value).toBe("value1");
  });

  // --- Replies that carry structure, not a flat list (#1454) ---

  test("ZRANGE ... WITHSCORES pairs each member with its score", async () => {
    const result = await query("ZRANGE board 0 -1 WITHSCORES");
    expect(result.fields).toEqual(["member", "score"]);
    expect(result.rows).toEqual([
      { member: "alice", score: "2500" },
      { member: "bob", score: "1200" },
    ]);
  });

  test("the other sorted-set ranges read WITHSCORES the same way", async () => {
    // The family is one set of command names, so a reader keyed to a single verb would leave these on index/value
    // while ZRANGE was fixed.
    expect((await query("ZREVRANGE board 0 -1 WITHSCORES")).rows).toEqual([{ member: "bob", score: "1200" }]);
    expect((await query("ZRANGEBYSCORE board -inf +inf WITHSCORES")).rows).toEqual([
      { member: "alice", score: "2500" },
    ]);
  });

  test("a sorted-set range without WITHSCORES keeps index/value", async () => {
    // The stand-in answers the WITHSCORES shape for every ZRANGE, so the option in the args is what decides.
    const result = await query("ZRANGE board 0 -1");
    expect(result.fields).toEqual(["index", "value"]);
    expect(result.rows[0]).toEqual({ index: 1, value: "alice" });
  });

  test("XRANGE gives each entry its id beside its fields", async () => {
    const result = await query("XRANGE events:stream - +");
    // The fields are the union of the page's, in first-seen order: the second entry has no `user` and gets an empty
    // cell rather than dropping the column.
    expect(result.fields).toEqual(["id", "type", "user"]);
    expect(result.rows).toEqual([
      { id: "1700000000000-0", type: "signup", user: "alice" },
      { id: "1700000000001-0", type: "login", user: "" },
    ]);
  });

  test("XREVRANGE is read the same way as XRANGE", async () => {
    const result = await query("XREVRANGE events:stream + -");
    expect(result.fields).toEqual(["id", "type"]);
    expect(result.rows).toEqual([{ id: "1700000000001-0", type: "login" }]);
  });

  test("a stream field named id is shown beside the entry id, not over it", async () => {
    server.replies.XRANGE = [["1700000000002-0", ["id", "42"]]];
    const result = await query("XRANGE events:stream - +");
    expect(result.fields).toEqual(["id", "id (field)"]);
    expect(result.rows).toEqual([{ id: "1700000000002-0", "id (field)": "42" }]);
  });

  test("a stream field named __proto__ keeps its value", async () => {
    // A plain row object would read `__proto__` as the prototype setter, so the field's value would vanish. The answer
    // is positional, so the cells are read under the columns as they stand.
    server.replies.XRANGE = [
      ["1700000000003-0", ["__proto__", "boom", "constructor", "ctor"]],
      ["1700000000004-0", ["type", "signup"]],
    ];
    const { fields, cells } = await answerCells(await executeRedis(session, "XRANGE events:stream - +", testCall()));
    expect(fields).toEqual(["id", "__proto__", "constructor", "type"]);
    expect(cells).toEqual([
      ["1700000000003-0", "boom", "ctor", ""],
      // A cell the second entry does not carry is empty, not the inherited `Object` constructor a plain row object
      // would hand back for it.
      ["1700000000004-0", "", "", "signup"],
    ]);
  });

  // Measured on redis 8.10.2: `XADD s * "" v1 a v2` is accepted and XRANGE answers the empty field name, which no
  // column can take. The names are the package's answer; the host core passes them through.
  test("a stream field with an empty name is shown under (No column name) through the host core", async () => {
    server.replies.XRANGE = [["1-0", ["", "v1", "a", "v2"]]];
    const result = await query("XRANGE events:stream - +");
    expect(result.fields).toEqual(["id", "(No column name)", "a"]);
    expect(result.rows).toEqual([{ id: "1-0", "(No column name)": "v1", a: "v2" }]);
  });

  test("a stream field named like a generated header keeps its own column", async () => {
    server.replies.XRANGE = [
      ["1-0", ["", "empty", "(No column name)", "literal"]],
      ["2-0", ["(No column name)", "second"]],
    ];
    const unnamed = await query("XRANGE events:stream - +");
    expect(unnamed.fields).toEqual(["id", "(No column name) (2)", "(No column name)"]);
    expect(unnamed.rows).toEqual([
      { id: "1-0", "(No column name) (2)": "empty", "(No column name)": "literal" },
      { id: "2-0", "(No column name) (2)": "", "(No column name)": "second" },
    ]);

    server.replies.XRANGE = [["3-0", ["id", "field", "id (field)", "literal"]]];
    const named = await query("XRANGE events:stream - +");
    expect(named.fields).toEqual(["id", "id (field)", "id (field) (2)"]);
    expect(named.rows).toEqual([{ id: "3-0", "id (field)": "field", "id (field) (2)": "literal" }]);
  });

  test("a malformed stream entry raises instead of inventing a row", async () => {
    server.replies.XRANGE = [["1700000000000-0", ["type"]]];
    expect((await failure("XRANGE events:stream - +")).message).toMatch(
      /Redis error: Malformed stream entry .* odd length/,
    );
    server.replies.XRANGE = ["1700000000000-0"];
    expect((await failure("XRANGE events:stream - +")).message).toMatch(
      /Redis error: Malformed stream entry: expected/,
    );
  });

  test("SCAN keeps the cursor in its own column, one row per key", async () => {
    const result = await query("SCAN 0 MATCH user:* COUNT 50");
    expect(result.fields).toEqual(["cursor", "key"]);
    expect(result.rows).toEqual([
      { cursor: "0", key: "user:1" },
      { cursor: "0", key: "user:2" },
    ]);
  });

  test("SSCAN puts the cursor beside one member per row", async () => {
    const result = await query("SSCAN tags 0");
    expect(result.fields).toEqual(["cursor", "member"]);
    expect(result.rows).toEqual([
      { cursor: "0", member: "one" },
      { cursor: "0", member: "two" },
    ]);
  });

  test("HSCAN puts the cursor beside each field/value pair", async () => {
    const result = await query("HSCAN user:1 0");
    expect(result.fields).toEqual(["cursor", "field", "value"]);
    expect(result.rows).toEqual([
      { cursor: "0", field: "field1", value: "value1" },
      { cursor: "0", field: "field2", value: "value2" },
    ]);
  });

  test("ZSCAN puts the cursor beside each member/score pair", async () => {
    const result = await query("ZSCAN board 0");
    expect(result.fields).toEqual(["cursor", "member", "score"]);
    expect(result.rows).toEqual([
      { cursor: "0", member: "alice", score: "2500" },
      { cursor: "0", member: "bob", score: "1200" },
    ]);
  });

  test("HSCAN ... NOVALUES gives one field per row", async () => {
    // The option drops the value half of every pair, so pairing the plain list again would label each field with the
    // next one.
    server.replies.HSCAN = ["0", ["field1", "field2"]];
    const result = await query("HSCAN user:1 0 NOVALUES");
    expect(result.fields).toEqual(["cursor", "field"]);
    expect(result.rows).toEqual([
      { cursor: "0", field: "field1" },
      { cursor: "0", field: "field2" },
    ]);
  });

  test("ZSCAN ... NOSCORES gives one member per row", async () => {
    server.replies.ZSCAN = ["0", ["alice", "bob"]];
    const result = await query("ZSCAN board 0 NOSCORES");
    expect(result.fields).toEqual(["cursor", "member"]);
    expect(result.rows).toEqual([
      { cursor: "0", member: "alice" },
      { cursor: "0", member: "bob" },
    ]);
  });

  test("a cursor reply whose elements do not fill its columns raises", async () => {
    server.replies.HSCAN = ["0", ["field1", "value1", "field2"]];
    expect((await failure("HSCAN user:1 0")).message).toMatch(
      /Redis error: Malformed HSCAN reply: 3 elements do not fill 2 columns/,
    );
  });

  test("an empty SCAN page still shows the cursor to continue from", async () => {
    // A non-zero cursor with no keys is a real page, and the continuation is only readable if the cursor survives.
    server.replies.SSCAN = ["7", []];
    const result = await query("SSCAN tags 0");
    expect(result.fields).toEqual(["cursor", "member"]);
    expect(result.rows).toEqual([{ cursor: "7", member: "(empty list)" }]);
    expect(result.rowCount).toBe(0);
  });

  test("CONFIG GET returns parameter/value pairs", async () => {
    const result = await query("CONFIG GET databases");
    expect(result.fields).toEqual(["parameter", "value"]);
    expect(result.rows).toEqual([{ parameter: "databases", value: "16" }]);
  });

  test("an array command with no shape of its own keeps index/value", async () => {
    const result = await query("KEYS user:*");
    expect(result.fields).toEqual(["index", "value"]);
    expect(result.rows[0]).toEqual({ index: 1, value: "user:1" });
  });

  test("INFO returns section/key/value rows", async () => {
    const result = await query(JSON.stringify({ command: "INFO", args: [] }));
    expect(result.fields).toEqual(["section", "key", "value"]);
    const versionRow = result.rows.find((row) => row.key === "redis_version");
    expect(versionRow).toEqual({ section: "Server", key: "redis_version", value: "7.2.4" });
  });

  test("null result returns (nil)", async () => {
    // RANDOMKEY has no reply in the stand-in's table, so it answers nil.
    const result = await query(JSON.stringify({ command: "RANDOMKEY", args: [] }));
    expect(result.rows[0].result).toBe("(nil)");
    expect(result.rowCount).toBe(0);
  });

  // --- Error handling (acceptance: "clear errors for invalid commands") ---

  test("malformed JSON command throws QueryError", async () => {
    // Starts with '{' so the JSON branch is taken, but the body is invalid JSON.
    const error = await failure("{ command: GET }");
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Invalid JSON command format");
  });

  test('JSON command without "command" field throws QueryError', async () => {
    const error = await failure(JSON.stringify({ args: ["mykey"] }));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toMatch(/Command is required/);
  });

  test("Redis-side command error is surfaced as QueryError", async () => {
    const error = await failure("BOGUS arg1");
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: ERR unknown command 'BOGUS'");
  });

  test("a failure the driver or the server gave carries its message only, never the driver's error", async () => {
    // A ReplyError carries the command it answered on its `command` field, which for AUTH holds the password.
    const password = randomUUID();
    server.pingFailure = Object.assign(replyError("ERR something failed"), {
      command: { name: "auth", args: [password] },
    });
    const error = await failure("PING");
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: ERR something failed");
    expect(error.cause).toBeUndefined();
    expect(carries(error, password)).toBe(false);
    expect(carries(toThrown(error), password)).toBe(false);
  });

  // --- Commented cheatsheets from the schema explorer (#427) ---

  test("a leading # comment line is skipped; the command runs", async () => {
    expect((await query("# Read the value\nGET mykey")).rows[0].result).toBe("hello-world");
  });

  test("blank lines are skipped", async () => {
    expect((await query("\n\n   \nGET mykey")).rows[0].result).toBe("hello-world");
  });

  test('a "#" inside an argument is not a comment', async () => {
    expect((await query("SET k #tag")).rows[0].result).toBe("OK");
  });

  test("input that is only comments and blank lines is rejected", async () => {
    expect((await failure("# just a note\n\n# and another")).message).toMatch(/only comments|no command/i);
  });

  // --- A quoted empty argument is an argument (redis-cli reads it so) ---

  test.each<[string, string, string[]]>([
    ['SET k ""', "SET", ["k", ""]],
    ["SET k ''", "SET", ["k", ""]],
    ['LPUSH l "" x', "LPUSH", ["l", "", "x"]],
    ['HSET h f ""', "HSET", ["h", "f", ""]],
    ['SET k ""x', "SET", ["k", "x"]],
    ['""', "", []],
  ])("%s sends every quoted empty argument", async (text, command, args) => {
    // Measured on Redis 8.10.2 before this: `SET k ""` answered "wrong number of arguments" and `LPUSH l "" x` pushed
    // only `x`, because a token was kept only when it held a character.
    await query(text);
    expect(server.calls).toEqual([{ command, args }]);
  });

  test("a pretty-printed multi-line JSON command still parses", async () => {
    expect((await query(JSON.stringify({ command: "GET", args: ["mykey"] }, null, 2))).rows[0].result).toBe(
      "hello-world",
    );
  });

  test("a JSON command preceded by comment lines still parses", async () => {
    expect((await query('# a note\n\n{"command":"GET","args":["mykey"]}')).rows[0].result).toBe("hello-world");
  });

  test("a trailing # comment after a JSON body is dropped, not an error", async () => {
    expect((await query('{"command":"GET","args":["mykey"]}\n# trailing note')).rows[0].result).toBe("hello-world");
  });

  test("trailing text on the JSON body's own line is still an Invalid JSON command format", async () => {
    expect((await failure('{"command":"GET","args":["mykey"]} trailing note')).message).toMatch(
      /Invalid JSON command format/,
    );
  });

  test("a line after a balanced JSON body is a second command, and nothing is sent", async () => {
    expect((await failure('{"command":"GET","args":["mykey"]}\ntrailing note')).message).toContain(
      'Line 2 holds a second command, which begins with "trailing"',
    );
    expect(server.calls).toEqual([]);
  });

  test("a pretty-printed JSON command is read until its braces balance, not past them", async () => {
    const json = JSON.stringify({ command: "SET", args: ["k", "a } ] { [", 'say "hi" \\'] }, null, 2);
    await query(json);
    expect(server.calls).toEqual([{ command: "SET", args: ["k", "a } ] { [", 'say "hi" \\'] }]);

    expect((await failure(`${json}\nDEL k`)).message).toMatch(/Line 9 holds a second command/);
  });

  test("a comment line inside a pretty-printed JSON command is dropped", async () => {
    await query('{\n  "command": "GET",\n  # the key\n  "args": ["mykey"]\n}');
    expect(server.calls).toEqual([{ command: "GET", args: ["mykey"] }]);
  });

  test("a blank line ends an unfinished JSON command, which then fails to parse", async () => {
    expect((await failure('{\n  "command": "GET",\n\n  "args": ["mykey"]\n}')).message).toMatch(
      /Invalid JSON command format/,
    );
  });

  test("a JSON command that never closes runs to the end of the text and fails to parse", async () => {
    expect((await failure('{\n  "command": "GET",\n  "args": ["mykey"]')).message).toMatch(
      /Invalid JSON command format/,
    );
  });

  // --- Each line is its own command ---
  //
  // Until this rule a newline outside quotes was ordinary whitespace, so the first blank-line-delimited block ran as
  // ONE command. Measured on Redis 8.10.2 and Valkey 9.1.2: `RPUSH mq x` / `RPUSH mq y` answered `(integer) 4` and the
  // list held `x, RPUSH, mq, y`. A second command is now refused and nothing reaches the driver.

  test.each<[string, string, string]>([
    [
      "two pushes on consecutive lines",
      "RPUSH mq x\nRPUSH mq y",
      'Line 2 holds a second command, which begins with "RPUSH"',
    ],
    ["two set adds", "SADD s2 a\nSADD s2 b", 'Line 2 holds a second command, which begins with "SADD"'],
    ["a command once wrapped across lines", "HSET user:1 name alice\nemail a@b.c", 'which begins with "email"'],
    ["a second command after a comment line", "DEL a\n# then\nDEL b", "Line 3 holds a second command"],
    [
      "a second command after leading chrome",
      "# note\n\nGET a\n  GET b",
      'Line 4 holds a second command, which begins with "GET"',
    ],
    ["a key whose brace would hold a JSON line open", "SET a{b 1\nSET c 2", "Line 2 holds a second command"],
    ["a second command after a closed multi-line value", 'SET note "a\nb"\nGET note', "Line 3 holds a second command"],
  ])("%s is refused, naming the line, and nothing is sent", async (_label, text, sentence) => {
    const error = await failure(text);
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toContain(sentence);
    expect(server.calls).toEqual([]);
  });

  test("the refusal says how to run the line and when a command continues", async () => {
    expect((await failure("RPUSH mq x\nRPUSH mq y")).message).toContain(
      "Select the line to run it, and the editor sends the selection. A command continues onto the next line " +
        "only inside a quoted argument or an unfinished JSON command.",
    );
  });

  test("the refusal quotes at most forty characters of the second command's first word", async () => {
    const word = "x".repeat(60);
    expect((await failure(`GET a\n${word} b`)).message).toContain(`begins with "${"x".repeat(40)}..."`);
  });

  test("a command after a blank line is an alternative and does not run", async () => {
    await query("RPUSH mq x\n\nRPUSH mq y");
    expect(server.calls).toEqual([{ command: "RPUSH", args: ["mq", "x"] }]);
  });

  test("trailing comment lines after the command are dropped", async () => {
    await query("GET mykey\n# a note\n   # another");
    expect(server.calls).toEqual([{ command: "GET", args: ["mykey"] }]);
  });

  // --- Multi-line scripts continue inside their quoted argument ---

  test("an EVAL script spanning lines runs as one command", async () => {
    await query('EVAL "local a = 1\nlocal b = 2\n\n-- a comment\nreturn a + b" 0');
    expect(server.calls).toEqual([
      { command: "EVAL", args: ["local a = 1\nlocal b = 2\n\n-- a comment\nreturn a + b", "0"] },
    ]);
  });

  test("a FUNCTION LOAD library spanning lines runs as one command", async () => {
    const library = [
      "#!lua name=mylib",
      "redis.register_function('hi', function(keys, args)",
      "  # not a comment here",
      "  return 'hi'",
      "end)",
    ].join("\n");
    await query(`FUNCTION LOAD REPLACE "${library}"`);
    expect(server.calls).toEqual([{ command: "FUNCTION", args: ["LOAD", "REPLACE", library] }]);
  });

  // A quote still open at the end of the text would take every later line as data: measured, `SET greeting it's` /
  // `GET greeting` stored "its\nGET greeting". It is refused instead, naming the line the quote opened on.
  test.each<[string, string, string]>([
    ["an apostrophe in an unquoted word", "SET greeting it's\nGET greeting", "Line 1 opens a quoted argument with '"],
    [
      "a backslash-escaped quote, which has no escape here",
      'SET k "a\\"b"\nGET k',
      'Line 1 opens a quoted argument with "',
    ],
    [
      "a quote that swallows a blank-line alternative",
      'SET k "abc\nDEL x\n\nGET k',
      'Line 1 opens a quoted argument with "',
    ],
    ["a quote opened after leading chrome", '# note\n\nSET k "abc', 'Line 3 opens a quoted argument with "'],
    ["a quote reopened on a continuation line", 'SET k "a\nb" "c\nd', 'Line 2 opens a quoted argument with "'],
  ])("%s is refused, and nothing is sent", async (_label, text, sentence) => {
    const error = await failure(text);
    expect(error.message).toContain(sentence);
    expect(error.message).toContain("that never closes");
    expect(server.calls).toEqual([]);
  });

  // --- A quoted argument spanning lines keeps its newline (#427 regression) ---

  test("a quoted value spanning two lines keeps the newline", async () => {
    await query('SET note "line1\nline2"');
    expect(server.calls).toEqual([{ command: "SET", args: ["note", "line1\nline2"] }]);
  });

  test("a quoted value whose continuation starts with # is data, not a comment", async () => {
    await query('SET note "line1\n#tag"');
    expect(server.calls).toEqual([{ command: "SET", args: ["note", "line1\n#tag"] }]);
  });

  test("a blank line inside a quoted value does not end the command", async () => {
    await query('SET note "line1\n\nline3"');
    expect(server.calls).toEqual([{ command: "SET", args: ["note", "line1\n\nline3"] }]);
  });

  test("indentation inside a quoted value is preserved", async () => {
    await query('SET note "line1\n  line2"');
    expect(server.calls).toEqual([{ command: "SET", args: ["note", "line1\n  line2"] }]);
  });

  test("query on a disconnected provider throws", async () => {
    await closeRedisSession(session);
    const error = await failure("PING");
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe("The Redis session is closed, so nothing was sent.");
    expect(server.calls).toEqual([]);
  });
});

describe("a command waits no longer than its call", () => {
  /** Holds the next GET at the server until the test releases it, and says when it arrived. */
  function holdGet(): { readonly reached: Promise<void>; readonly release: () => void } {
    let arrived = (): void => undefined;
    let release = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.beforeCommand = async (command) => {
      if (command !== "GET") return;
      server.beforeCommand = null;
      arrived();
      await gate;
    };
    return { reached, release };
  }

  test("a command the caller stops answers cancelled, and the session answers the next command", async () => {
    const held = holdGet();
    const call = testCall();
    const running = executeRedis(session, "GET slow", call).then(
      () => new Error("the run resolved"),
      (error: Error) => error,
    );
    await held.reached;
    call.controller.abort();
    const error = await running;
    expect(error).toBeInstanceOf(CancelledError);
    expect(error.message).toBe(
      "The caller stopped the call before Redis answered; the command was sent and may still run on the server.",
    );
    held.release();
    expect((await query("PING")).rows).toEqual([{ result: "PONG" }]);
  });

  test("a command whose call reaches its deadline answers the timeout", async () => {
    const held = holdGet();
    const call = testCall();
    const running = executeRedis(session, "GET slow", call).then(
      () => new Error("the run resolved"),
      (error: Error) => error,
    );
    await held.reached;
    call.controller.abort(new DOMException("The call reached its deadline.", "TimeoutError"));
    const error = await running;
    held.release();
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(
      "The call reached its deadline before Redis answered; the command was sent and may still run on the server.",
    );
  });

  test("a call already stopped sends nothing", async () => {
    const call = testCall();
    call.controller.abort();
    expect(await executeRedis(session, "GET k", call).catch((error: Error) => error)).toBeInstanceOf(CancelledError);
    expect(server.calls).toEqual([]);
  });
});

describe("endOpenQueryTransaction()", () => {
  /** An ordinary read-only ACL's refusal, in the server's own words. */
  const noPermDiscard = () => replyError("NOPERM User ro has no permissions to run the 'discard' command");

  const endScope = () => endRedisScope(session, testCall());
  const endFailure = () =>
    endScope().then(
      () => new Error("the scope's end resolved"),
      (error: Error) => error,
    );

  test("discards a MULTI a statement left open on this connection", async () => {
    await query("MULTI");
    server.calls.length = 0;

    expect(await endScope()).toEqual({ openTransaction: "rolled-back" });
    // The ask and the act are two commands and in this order: the reading is what says a DISCARD is warranted.
    expect(server.calls.map((call) => call.command)).toEqual(["PING", "DISCARD"]);
  });

  test("answers none when no MULTI is open, and sends no DISCARD at all", async () => {
    expect(await endScope()).toEqual({ openTransaction: "none" });
    expect(server.calls.map((call) => call.command)).toEqual(["PING"]);
    expect((await query("PING")).rows[0]).toEqual({ result: "PONG" });
  });

  test("answers none once the MULTI has already been discarded", async () => {
    await query("MULTI");
    await query("DISCARD");
    expect(await endScope()).toEqual({ openTransaction: "none" });
  });

  test("answers none on a connection whose ACL refuses DISCARD, because it never sends one", async () => {
    // MEASURED on redis 7.4.11: `+@read +ping +info` answers PONG to `PING` and NOPERM to `DISCARD`.
    server.discardFailure = noPermDiscard();
    expect(await endScope()).toEqual({ openTransaction: "none" });
    expect(server.calls.map((call) => call.command)).toEqual(["PING"]);
  });

  test("raises when the ACL refuses the DISCARD of a MULTI that IS open", async () => {
    // MEASURED with `+@read +ping +multi +set`: the `MULTI` opens, `PING` answers QUEUED, `DISCARD` is refused.
    await query("MULTI");
    server.discardFailure = noPermDiscard();
    const error = await endFailure();
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toContain("NOPERM");
  });

  test("answers rolled-back when the MULTI went away between the ask and the act", async () => {
    // Another caller's DISCARD or EXEC can land in between; only the server's own "there was nothing queued" reads
    // that way, and only after the ask saw one.
    await query("MULTI");
    server.discardFailure = replyError("ERR DISCARD without MULTI");
    expect(await endScope()).toEqual({ openTransaction: "rolled-back" });
  });

  test("refuses to answer before connect()", async () => {
    await closeRedisSession(session);
    expect(await endFailure()).toBeInstanceOf(RefusedBeforeSendError);
  });

  test("raises a DISCARD failure that is not the server's own refusal", async () => {
    await query("MULTI");
    server.discardFailure = new Error("Connection is closed.");
    expect((await endFailure()).message).toContain("Connection is closed.");
  });

  // A reset while PING or DISCARD waits is not sent again, so the driver fails it; ending the scope answers that
  // failure as the editor does.
  test("a PING the driver failed raises the editor's QueryError", async () => {
    server.pingFailure = new Error("Connection is closed.");
    const error = await endFailure();
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("a DISCARD the driver failed raises the editor's QueryError", async () => {
    await query("MULTI");
    server.discardFailure = new Error("Connection is closed.");
    const error = await endFailure();
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis error: Connection is closed.");
  });

  test("raises when the reading itself is refused", async () => {
    server.pingFailure = replyError("NOPERM User locked has no permissions to run the 'ping' command");
    expect((await endFailure()).message).toContain("NOPERM");
  });

  test("raises when PING answers neither its own reply nor QUEUED", async () => {
    // The reading is the SUBSTITUTION of "QUEUED" for the command's own reply, so a third answer is a reading this
    // code does not have, not a clean connection.
    server.replies.PING = "SOMETHING ELSE";
    const error = await endFailure();
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Cannot read Redis transaction state: PING answered SOMETHING ELSE");
  });
});

describe("additional query scenarios", () => {
  test("KEYS command returns key list", async () => {
    const result = await query(JSON.stringify({ command: "KEYS", args: ["*"] }));
    expect(result.rows.map((row) => row.value)).toEqual(["user:1", "user:2", "session:abc"]);
  });

  test("SET command returns OK", async () => {
    expect((await query(JSON.stringify({ command: "SET", args: ["mykey", "myvalue"] }))).rows[0].result).toBe("OK");
  });

  test("DEL command returns integer count", async () => {
    expect((await query(JSON.stringify({ command: "DEL", args: ["mykey"] }))).rows[0].result).toBe("(integer) 1");
  });

  test("PING returns PONG", async () => {
    expect((await query(JSON.stringify({ command: "PING", args: [] }))).rows[0].result).toBe("PONG");
  });

  test("DBSIZE returns integer key count", async () => {
    expect((await query(JSON.stringify({ command: "DBSIZE", args: [] }))).rows[0].result).toBe("(integer) 42");
  });
});

describe("integer replies past 2^53", () => {
  // Measured on redis 8.10.2 through ioredis 5.11.1 on 2026-10-04: by default the driver parses an integer reply into a
  // JS number, so `INCR` on 9223372036854775806 showed `(integer) 9223372036854778000`. Under `stringNumbers` it hands
  // over the digits.
  test("asks ioredis for integer replies as digit strings", () => {
    expect(server.options.at(-1)).toMatchObject({ stringNumbers: true });
  });

  test("shows INCR's 64-bit result exactly", async () => {
    server.replies.INCR = BigInt("9223372036854775807");
    expect((await query("INCR big:int")).rows).toEqual([{ result: "(integer) 9223372036854775807" }]);
  });

  test("shows 2^53 + 1 and a negative 64-bit integer exactly", async () => {
    server.replies.INCRBY = BigInt("9007199254740993");
    expect((await query("INCRBY big2 0")).rows).toEqual([{ result: "(integer) 9007199254740993" }]);
    server.replies.DECRBY = -BigInt("9223372036854775808");
    expect((await query("DECRBY big3 1")).rows).toEqual([{ result: "(integer) -9223372036854775808" }]);
  });

  test("keeps an integer exact inside an array reply and a nested one", async () => {
    // `EVAL "return {1, 9007199254740993, {2, 9223372036854775807}}" 0` answers this shape. A nested value is shown as
    // JSON, where the safe integer stays a number and the unsafe ones are their digits.
    server.replies.EVAL = [1, BigInt("9007199254740993"), [2, BigInt("9223372036854775807"), "x"]];
    expect((await query('EVAL "return 1" 0')).rows).toEqual([
      { index: 1, value: "1" },
      { index: 2, value: "9007199254740993" },
      { index: 3, value: '[2,"9223372036854775807","x"]' },
    ]);
  });
});

/*
 * ioredis sends the SELECT of the `db` option itself on every connection, and a refusal of it is only an `error`
 * event: the connection goes on in database 0. After the connect, the server can refuse it on a reconnect, for good
 * when its ACL or its database count changed in between, or for a while (a busy script, a full client table, a refused
 * sign-in), so the package closes that client: the command waiting on it fails with the refusal instead of running in
 * database 0, and the session's next call opens the connection again.
 */
describe("a reconnect's SELECT of the database refused by the server", () => {
  /** The error event ioredis emits for its own SELECT the server refused, carrying the command it answered. */
  const refusedSelect = (message: string, database: number): Error =>
    Object.assign(replyError(message), { command: { name: "select", args: [String(database)] } });

  /** Emits `event` on the session's first client while its next command waits at the server. */
  function onNextCommand(event: Error): void {
    server.beforeCommand = () => {
      server.beforeCommand = null;
      server.errorListeners[0][0](event);
    };
  }

  test("closes the session's connection, the command waiting fails with the refusal, and the next call opens it again", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" });
    onNextCommand(refusedSelect("ERR DB index is out of range", 1));
    const error = await failure("GET k");
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis refused database 1 after a reconnect: ERR DB index is out of range");
    expect(server.clients).toEqual([{ database: 1, disconnected: true }]);

    // The next call opens the database again before it sends anything.
    expect((await query("GET k")).rows).toEqual([{ result: "hello-world" }]);
    expect(server.clients).toEqual([
      { database: 1, disconnected: true },
      { database: 1, disconnected: false },
    ]);
  });

  test("a transient reply to the reconnect's SELECT closes the connection the same way", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" });
    onNextCommand(refusedSelect("BUSY Redis is busy running a script.", 1));
    const error = await failure("GET k");
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis refused database 1 after a reconnect: BUSY Redis is busy running a script.");
    expect(server.clients).toEqual([{ database: 1, disconnected: true }]);
  });

  test("on an agent-mode handle, names the command refused and never the ACL user", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" }, true);
    onNextCommand(refusedSelect("NOPERM User agent_reader has no permissions to run the 'select' command", 1));
    const error = await failure("GET k");
    expect(error.message).toBe(
      "Redis refused database 1 after a reconnect: the connection's ACL user does not hold the 'select' command it needs (NOPERM).",
    );
    expect(error.message).not.toContain("agent_reader");
  });

  // The legacy provider logged each of these as a warning; the package writes no log line (answer change A3).
  test("a reset, or a refusal of any other command, leaves the connection serving", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" });
    server.errorListeners[0][0](Object.assign(new Error("Connection is closed."), { command: { name: "select" } }));
    server.errorListeners[0][0](
      Object.assign(replyError("NOAUTH Authentication required."), { command: { name: "auth", args: [] } }),
    );
    expect(server.clients).toEqual([{ database: 1, disconnected: false }]);
    expect((await query("GET k")).rows).toEqual([{ result: "hello-world" }]);
  });

  // Two calls find the closed connection at once and share one open of it, which runs within the first call. The
  // first call's stop is that call's own: the second, still live, opens the connection again within its own time.
  test.each([
    ["the caller stops", undefined, CancelledError],
    ["the deadline passes", new DOMException("The call reached its deadline.", "TimeoutError"), TimeoutError],
  ] as const)(
    "when %s on the call that opens the connection again, a call sharing that open is still answered",
    async (_, reason, kind) => {
      server = new FakeRedisServer();
      session = await open({ database: "1" });
      server.errorListeners[0][0](refusedSelect("ERR DB index is out of range", 1));
      let release = (): void => undefined;
      server.connectGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = testCall({ deadline: 3_000 });
      const second = testCall();
      const firstRun = executeRedis(session, "GET k", first).then(
        () => new Error("the run resolved"),
        (error: Error) => error,
      );
      const secondRun = executeRedis(session, "GET k", second);
      first.controller.abort(reason);
      expect(await firstRun).toBeInstanceOf(kind);
      release();
      expect((await answerRows(await secondRun)).rows).toEqual([{ result: "hello-world" }]);
      expect(server.options.map((options) => options.connectTimeout)).toEqual([10_000, 3_000, 10_000]);
      expect(server.clients.map((client) => client.disconnected)).toEqual([true, true, false]);
    },
  );

  test("a call sharing an open of the connection that the server refused gets that refusal", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" });
    server.errorListeners[0][0](refusedSelect("ERR DB index is out of range", 1));
    server.databases = 1;
    const runs = [failure("GET k"), failure("GET k")];
    for (const error of await Promise.all(runs)) {
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe("Redis refused database 1: ERR DB index is out of range");
    }
    expect(server.clients).toHaveLength(2);
  });

  test("a session closed while its connection opens again holds nothing and refuses the call", async () => {
    server = new FakeRedisServer();
    session = await open({ database: "1" });
    server.errorListeners[0][0](refusedSelect("ERR DB index is out of range", 1));
    let release = (): void => undefined;
    server.connectGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = failure("GET k");
    await closeRedisSession(session);
    release();
    expect(await running).toBeInstanceOf(RefusedBeforeSendError);
    expect(server.clients.every((client) => client.disconnected)).toBe(true);
  });
});
