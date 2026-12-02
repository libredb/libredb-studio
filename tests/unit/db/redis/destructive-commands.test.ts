/**
 * Redis's rows of the confirmation gate's named operations: Redis's cases moved out of the shared test
 * tests/unit/db/destructive-commands.test.ts, under its describe path "a code row's named operations (rowNamesAsked)",
 * every table whole so each printed title is the one it had, with its inputs, assertions and comments kept, and the
 * file-local `rowAsks` copied. The rule over every engine, that a row's reader decides what the gate asks about, stays
 * in that file on its other rows and on the stand-in row. Redis's switch removes tests/unit/db/redis/ whole and names
 * each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import { redisRefusal } from "@/lib/languages/rediscli/command-text";
import type { DatabaseType } from "@/lib/types";
import { statementRefusal, typeStatementLanguageRow } from "../../../helpers/browser-gate-by-type";

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

describe("a code row's named operations (rowNamesAsked)", () => {
  test.each<[string]>([
    ["FLUSHALL"],
    ["FLUSHDB"],
    ["DEL session:1"],
    ["UNLINK session:1"],
    ["RENAME a b"],
    ["SET k v"],
    ["GETDEL k"],
    ["HDEL h f"],
    ["LPOP list"],
    ["LTRIM list 0 0"],
    ["SREM s member"],
    ["ZREM z member"],
    ["XTRIM stream MAXLEN 0"],
    ["XGROUP DELCONSUMER stream g c"],
    ["SETBIT k 7 1"],
    ["CLUSTER SETSLOT 42 NODE abc"],
    ["EXPIRE k 1"],
    ["SINTERSTORE dest a b"],
    ["SHUTDOWN NOSAVE"],
  ])("asks before the Redis command %s", (query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string]>([
    ["BLPOP queue 0"],
    ["BRPOP queue 0"],
    ["BLMPOP 2 2 queue LEFT COUNT 1"],
    ["BLMOVE src dst LEFT RIGHT 0"],
    ["BRPOPLPUSH src dst 0"],
    ["BZPOPMIN z 0"],
    ["BZPOPMAX z 0"],
    ["BZMPOP 2 1 z MIN COUNT 1"],
  ])("does not ask before the Redis command %s, which the provider refuses before it reaches the server", (query) => {
    // Since #1121 `RedisProvider.query()` refuses the blocking commands through
    // `sharedConnectionRefusal`, so a confirmation followed by a refusal is the
    // double take this gate exists to avoid. The dialog is for commands that run.
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string]>([
    ["LPOP queue"],
    ["RPOP queue"],
    ["LMPOP 1 queue LEFT COUNT 1"],
    ["LMOVE src dst LEFT RIGHT"],
    ["RPOPLPUSH src dst"],
    ["ZPOPMIN z"],
    ["ZPOPMAX z"],
    ["ZMPOP 1 z MIN COUNT 1"],
  ])("still asks before %s, the non-blocking form of a refused command", (query) => {
    // The provider runs these, and each one removes what it returns.
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string]>([
    ["GET k"],
    ["HGETALL user:1"],
    ["SCAN 0 MATCH session:* COUNT 50"],
    ["INFO"],
    ["TTL k"],
    ["EXISTS k"],
    ["SETNX k v"],
    ["LRANGE list 0 -1"],
    ["GETBIT k 7"],
    ["GETRANGE k 0 -1"],
    ["CLUSTER SLOTS"],
    ["XINFO STREAM stream"],
  ])("does not ask before the Redis command %s", (query) => {
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string, string]>([
    ["the STORE option of SORT", "SORT mylist STORE dest"],
    ["a BITFIELD SET sub-operation", "BITFIELD k SET u8 0 255"],
    ["GETEX with an expiry option", "GETEX k EX 60"],
  ])("does not ask for %s, an argument position this reading does not inspect", (_label, query) => {
    // A named gap, not an oversight: the option sits past the two tokens this reader
    // looks at, and the same command without it is a plain read. Pinned here so that
    // closing it is a deliberate change rather than a silent one.
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test("does not ask for a plain GETEX, which is byte-for-byte a GET", () => {
    expect(rowAsks("GETEX k", "redis")).toBe(false);
  });

  test("reads the command name the way the provider does: case-folded", () => {
    // Both parsers uppercase the command before `client.call`, so a lowercase
    // `del` reaches the server as DEL.
    expect(rowAsks("del session:1", "redis")).toBe(true);
    expect(rowAsks("FlushAll", "redis")).toBe(true);
  });

  test("reads a quoted first token the way the plain tokenizer does", () => {
    expect(rowAsks('"DEL" session:1', "redis")).toBe(true);
  });

  test.each<[string, string]>([
    ["a container command whose subcommand writes", "CONFIG SET maxmemory 0"],
    ["a lowercase subcommand", "acl deluser reader"],
    ["a script flush", "SCRIPT FLUSH"],
  ])("asks for %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string, string]>([
    ["the same container reading", "CONFIG GET maxmemory"],
    ["an ACL read", "ACL LIST"],
    ["a script load", 'SCRIPT LOAD "return 1"'],
  ])("does not ask for %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string, string, boolean]>([
    ["the JSON command form", '{"command":"DEL","args":["session:1"]}', true],
    ["the JSON read form", '{"command":"GET","args":["session:1"]}', false],
    ["a pretty-printed JSON command", '{\n  "command": "FLUSHALL"\n}', true],
    ["a JSON container command", '{"command":"CONFIG","args":["SET","maxmemory","0"]}', true],
    ["a JSON container reading", '{"command":"CONFIG","args":["GET","maxmemory"]}', false],
    ["a JSON command with a non-string first arg", '{"command":"DEL","args":[7]}', true],
  ])("answers %s with %p", (_label, query, expected) => {
    expect(rowAsks(query, "redis")).toBe(expected);
  });

  test.each<[string, string]>([
    ["a document that never closes", '{"command":"GET","args":["k"]'],
    ["a command that is not a string", '{"command":7}'],
    ["no command key at all", '{"args":["k"]}'],
  ])("asks when a JSON Redis payload cannot be read: %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string, string, boolean]>([
    ["a comment above the command", "# nightly\nFLUSHALL", true],
    ["a comment above a read", "# nightly\nGET k", false],
    ["an indented comment", "   # note\nDEL k", true],
    ["leading blank lines", "\n\nDEL k", true],
    ["a quoted argument spanning lines, named on the first", 'SET note "a\nb"', true],
    ["a script spanning lines", 'EVAL "local a = 1\nreturn a" 0', true],
    [
      "a library load spanning lines",
      "FUNCTION LOAD \"#!lua name=lib\nredis.register_function('f', function() return 1 end)\"",
      false,
    ],
    ["a second block after a blank line", "GET k\n\nFLUSHALL", false],
    ["a quoted empty first argument", 'DEL "" k', true],
    ["only comments", "# nothing to run", false],
    ["nothing at all", "", false],
  ])("reduces the buffer the way the provider does - %s", (_label, query, expected) => {
    expect(rowAsks(query, "redis")).toBe(expected);
  });

  // Each line is its own command (docs/providers/redis.md 3.4a), and the editor refuses a second one before
  // anything is sent, so a prompt here would ask about a text that cannot run. The refusal is the provider's
  // own reading, by reference, which keeps what asks, what is refused and what runs one parse.
  test.each<[string, string]>([
    ["a write on the second line", "GET k\nFLUSHALL"],
    ["a write on the first line", "DEL k\nGET k"],
    ["a command once wrapped across lines", "HSET k a 1\nb 2"],
    ["a second command after a comment line", "DEL a\n# then\nDEL b"],
  ])("names nothing for %s, which the editor refuses", (_label, query) => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.read(query)).toEqual([]);
    expect(rowAsks(query, "redis")).toBe(false);
    expect(statementRefusal(query, "redis")).toBe(redisRefusal(query));
    expect(statementRefusal(query, "redis")).toContain("holds a second command");
  });

  test("names nothing for a quote that never closes, which the editor refuses", () => {
    const query = "DEL it's\nFLUSHALL";
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.read(query)).toEqual([]);
    expect(rowAsks(query, "redis")).toBe(false);
    expect(statementRefusal(query, "redis")).toContain("Line 1 opens a quoted argument with ' that never closes");
  });

  test("refuses with the provider's own reading, by reference, and declares no byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.refuse).toBe(redisRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.maxTextBytes).toBeUndefined();
    expect(statementRefusal("RPUSH mq x\n\nRPUSH mq y", "redis")).toBeUndefined();
  });
});
