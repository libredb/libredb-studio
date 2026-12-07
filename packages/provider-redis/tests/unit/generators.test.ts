/**
 * What a tree click and Generate Command write for a Redis key grouping or key, through the dialect's request
 * functions the manifest names (`editor.dialect.requestFunctions`), handed what Studio hands them
 * (`dialectRequestArguments`).
 *
 * The first three describes are Studio's legacy tests/unit/db/redis/query-generators.test.ts at ee6a8a52f, its titles,
 * inputs and assertions kept, the calls of Studio's `generateTableQuery` and `generateSelectQuery` made to the package's
 * functions, which take no engine and no capabilities. The text Redis's generator writes holds an em dash, written as
 * the escape \u2014 in each string literal so the pinned product text stays exact; the key browser's scope is handed
 * as Studio hands it (`namesKey`). The describe "generator output through the console's reader" holds the legacy provider suite's titles that
 * ran the generated text through the provider (tests/integration/db/redis-provider.test.ts at ee6a8a52f), run here
 * through the session's command on the suite's fake client.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  checkFunctionAnswer,
  type DialectRequestColumn,
  type DialectRequestScope,
  dialectRequestArguments,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { redisSelectQuery, redisTableQuery } from "../../src/generators";
import record from "../../src/index";
import { executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { testCall } from "../helpers/call";
import { redisInput } from "../helpers/connection";
import { FakeRedisServer } from "../helpers/fake-ioredis";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** A column as the tree's columns state it; the request functions read its name and type alone. */
type Column = DialectRequestColumn & { readonly nullable: boolean; readonly isPrimary: boolean };

/** A request function's text; Redis's two answer one for every path they read, never null. */
function written(slot: string, path: readonly string[], text: string | null): string {
  if (text === null) throw new Error(`${slot} answered null for ${JSON.stringify(path)}`);
  return text;
}

/** The click Studio runs for `path`, handed what Studio hands a request function, a tree click's scope unless named. */
function table(path: readonly string[], columns: readonly Column[] = [], scope?: DialectRequestScope): string {
  return written("redisTableQuery", path, redisTableQuery(...dialectRequestArguments(path, columns, scope)));
}

/** Generate Command for `path`, handed what Studio hands a request function. */
function select(path: readonly string[], columns: readonly Column[] = []): string {
  return written("redisSelectQuery", path, redisSelectQuery(...dialectRequestArguments(path, columns)));
}

/** The shared file's columns of an ordinary table, which name no `type` column. */
const sampleColumns: Column[] = [
  { name: "id", type: "integer", nullable: false, isPrimary: true },
  { name: "name", type: "varchar(255)", nullable: false, isPrimary: false },
];

/** The three columns the tree's key groupings state. */
function typeCols(sample: string): Column[] {
  return [
    { name: "key", type: "string", nullable: false, isPrimary: true },
    { name: "value", type: sample.split(", ").join("/"), nullable: true, isPrimary: false },
    { name: "type", type: sample, nullable: false, isPrimary: false },
  ];
}

describe("redisTableQuery: the click", () => {
  test("prefix group scans with SCAN 0 MATCH ... COUNT 50", () => {
    expect(table(["user:*"], typeCols("string"))).toBe("SCAN 0 MATCH user:* COUNT 50");
  });

  test("prefix group SCANs regardless of the sampled type", () => {
    expect(table(["session:*"], typeCols("hash"))).toBe("SCAN 0 MATCH session:* COUNT 50");
  });

  test("bare key, string sample -> GET", () => {
    expect(table(["counter"], typeCols("string"))).toBe("GET counter");
  });

  test("bare key, hash sample -> HGETALL", () => {
    expect(table(["counter"], typeCols("hash"))).toBe("HGETALL counter");
  });

  test("bare key, list sample -> LRANGE k 0 -1", () => {
    expect(table(["counter"], typeCols("list"))).toBe("LRANGE counter 0 -1");
  });

  test("bare key, set sample -> SMEMBERS", () => {
    expect(table(["counter"], typeCols("set"))).toBe("SMEMBERS counter");
  });

  test("bare key, zset sample -> ZRANGE k 0 -1 WITHSCORES", () => {
    expect(table(["counter"], typeCols("zset"))).toBe("ZRANGE counter 0 -1 WITHSCORES");
  });

  test("a key the key browser names reads that key, even where its name ends in :*", () => {
    // `cache:*` is a legal key name, and the tree draws a group of the same name: only the caller knows which one it
    // activated, so the key browser says so on the scope.
    expect(table(["cache:*"], typeCols("string"), { namesKey: true, readOnly: false })).toBe("GET cache:*");
    expect(table(["cache:*"], [], { namesKey: true, readOnly: false })).toBe("TYPE cache:*");
    expect(table(["cache:*"], typeCols("string"))).toBe("SCAN 0 MATCH cache:* COUNT 50");
  });

  test('bare key, mixed sample ("string, hash") -> TYPE', () => {
    expect(table(["counter"], typeCols("string, hash"))).toBe("TYPE counter");
  });

  test("bare key, stream sample -> XRANGE k - + COUNT 100", () => {
    expect(table(["counter"], typeCols("stream"))).toBe("XRANGE counter - + COUNT 100");
  });

  test("bare key, ReJSON-RL sample -> JSON.GET", () => {
    expect(table(["counter"], typeCols("ReJSON-RL"))).toBe("JSON.GET counter");
  });

  test('bare key, no longer-unrecognised sample ("none") -> TYPE', () => {
    // `TYPE` answers `none` for a key that vanished mid-walk, which is not a value
    // type and keeps the unknown-bucket reader.
    expect(table(["counter"], typeCols("none"))).toBe("TYPE counter");
  });

  test('bare key, empty sample ("") -> TYPE', () => {
    expect(table(["counter"], typeCols(""))).toBe("TYPE counter");
  });

  test("bare key with no columns argument -> TYPE", () => {
    expect(table(["counter"])).toBe("TYPE counter");
  });

  test('bare key with columns that have no "type" column -> TYPE', () => {
    expect(table(["counter"], sampleColumns)).toBe("TYPE counter");
  });

  test("glob metacharacters in the prefix are escaped in MATCH", () => {
    // The escape introduces a backslash, which the plain tokenizer cannot be
    // trusted to carry, so the line switches to the lossless JSON form (#427).
    expect(table(["a[b:*"], typeCols("string"))).toBe(
      '{"command":"SCAN","args":["0","MATCH","a\\\\[b:*","COUNT","50"]}',
    );
  });

  test("a key containing a double quote falls back to the JSON form (#427)", () => {
    // Plain `GET "say"hi""` tokenizes to the key `sayhi`: a different key.
    expect(table(['say"hi"'], typeCols("string"))).toBe('{"command":"GET","args":["say\\"hi\\""]}');
  });

  test("a key containing a single quote falls back to the JSON form (#427)", () => {
    expect(table(["it's"], typeCols("hash"))).toBe('{"command":"HGETALL","args":["it\'s"]}');
  });

  test("a quoted prefix group falls back to the JSON form (#427)", () => {
    expect(table(['a"b:*'], typeCols("string"))).toBe('{"command":"SCAN","args":["0","MATCH","a\\"b:*","COUNT","50"]}');
  });

  test("an argument containing whitespace is quoted", () => {
    expect(table(["my key"], typeCols(""))).toBe('TYPE "my key"');
  });

  test("returns exactly one line", () => {
    expect(table(["user:*"], typeCols("string"))).not.toContain("\n");
    expect(table(["counter"], typeCols("string"))).not.toContain("\n");
  });

  test("Redis no longer emits MongoDB JSON (#427 regression)", () => {
    const result = table(["user:*"], typeCols("string"));
    expect(() => JSON.parse(result)).toThrow();
  });
});

describe("redisSelectQuery: Generate Command", () => {
  // The runnable command lines (drop the use-case comments and blank lines).
  const commandLines = (out: string) =>
    out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));

  test("output carries explanatory # comments", () => {
    const out = select(["user:*"], typeCols("string"));
    expect(out.split("\n").some((l) => l.trim().startsWith("#"))).toBe(true);
  });

  test("prefix group (string) emits the exact cheatsheet", () => {
    expect(select(["user:*"], typeCols("string"))).toBe(
      [
        '# Redis commands for "user:*" \u2014 select a line and Run Selected.',
        "",
        "# List keys under this prefix \u2014 ONE scan iteration, not the whole set.",
        "# 0 is the start cursor; the reply's cursor column holds the next one. Re-run",
        "# with that value in place of 0 until it comes back 0 (a page may be empty).",
        "SCAN 0 MATCH user:* COUNT 50",
        "",
        "# Check the key's type",
        "TYPE user:1",
        "",
        "# Read the value",
        "GET user:1",
        "",
        "# Create or update it \u2014 this overwrites an existing value",
        "SET user:1 example",
        "",
        "# Time to live in seconds (-1 no expiry, -2 no such key)",
        "TTL user:1",
        "",
        "# Delete the key (DEL takes a literal key name, never a pattern)",
        "DEL user:1",
      ].join("\n"),
    );
  });

  test("hash prefix group emits the exact cheatsheet", () => {
    expect(select(["session:*"], typeCols("hash"))).toBe(
      [
        '# Redis commands for "session:*" \u2014 select a line and Run Selected.',
        "",
        "# List keys under this prefix \u2014 ONE scan iteration, not the whole set.",
        "# 0 is the start cursor; the reply's cursor column holds the next one. Re-run",
        "# with that value in place of 0 until it comes back 0 (a page may be empty).",
        "SCAN 0 MATCH session:* COUNT 50",
        "",
        "# Check the key's type",
        "TYPE session:1",
        "",
        "# Read every field of the hash",
        "HGETALL session:1",
        "",
        "# Create or update one field \u2014 this overwrites an existing field",
        "HSET session:1 field example",
        "",
        "# Time to live in seconds (-1 no expiry, -2 no such key)",
        "TTL session:1",
        "",
        "# Delete the key (DEL takes a literal key name, never a pattern)",
        "DEL session:1",
      ].join("\n"),
    );
  });

  test("bare key (string) emits the exact cheatsheet", () => {
    expect(select(["counter"], typeCols("string"))).toBe(
      [
        '# Redis commands for "counter" \u2014 select a line and Run Selected.',
        "",
        "# Check the key's type",
        "TYPE counter",
        "",
        "# Read the value",
        "GET counter",
        "",
        "# Create or update it \u2014 this overwrites an existing value",
        "SET counter example",
        "",
        "# Time to live in seconds (-1 no expiry, -2 no such key)",
        "TTL counter",
        "",
        "# Delete the key (DEL takes a literal key name, never a pattern)",
        "DEL counter",
      ].join("\n"),
    );
  });

  test("list prefix group emits LRANGE/RPUSH", () => {
    expect(commandLines(select(["queue:*"], typeCols("list")))).toEqual([
      "SCAN 0 MATCH queue:* COUNT 50",
      "TYPE queue:1",
      "LRANGE queue:1 0 -1",
      "RPUSH queue:1 example",
      "TTL queue:1",
      "DEL queue:1",
    ]);
  });

  test("set prefix group emits SMEMBERS/SADD", () => {
    expect(commandLines(select(["tags:*"], typeCols("set")))).toEqual([
      "SCAN 0 MATCH tags:* COUNT 50",
      "TYPE tags:1",
      "SMEMBERS tags:1",
      "SADD tags:1 example",
      "TTL tags:1",
      "DEL tags:1",
    ]);
  });

  test("zset prefix group emits ZRANGE ... WITHSCORES / ZADD", () => {
    expect(commandLines(select(["score:*"], typeCols("zset")))).toEqual([
      "SCAN 0 MATCH score:* COUNT 50",
      "TYPE score:1",
      "ZRANGE score:1 0 -1 WITHSCORES",
      "ZADD score:1 1 example",
      "TTL score:1",
      "DEL score:1",
    ]);
  });

  test("stream prefix group emits XRANGE / XADD", () => {
    expect(commandLines(select(["events:*"], typeCols("stream")))).toEqual([
      "SCAN 0 MATCH events:* COUNT 50",
      "TYPE events:1",
      "XRANGE events:1 - + COUNT 100",
      "XADD events:1 * field example",
      "TTL events:1",
      "DEL events:1",
    ]);
  });

  test("ReJSON-RL prefix group emits JSON.GET / JSON.SET", () => {
    const lines = commandLines(select(["doc:*"], typeCols("ReJSON-RL")));
    expect(lines.slice(0, 4)).toEqual([
      "SCAN 0 MATCH doc:* COUNT 50",
      "TYPE doc:1",
      "JSON.GET doc:1",
      // The JSON value carries a quote, so that line alone falls back to the
      // lossless command form (#427) rather than the plain tokenizer mangling it.
      '{"command":"JSON.SET","args":["doc:1","$","{\\"example\\":true}"]}',
    ]);
    expect(lines.slice(4)).toEqual(["TTL doc:1", "DEL doc:1"]);
  });

  test("mixed-type prefix group omits the read and write blocks", () => {
    expect(commandLines(select(["misc:*"], typeCols("string, hash")))).toEqual([
      "SCAN 0 MATCH misc:* COUNT 50",
      "TYPE misc:1",
      "TTL misc:1",
      "DEL misc:1",
    ]);
  });

  test("bare key emits no SCAN line", () => {
    const out = select(["counter"], typeCols("string"));
    expect(out).not.toContain("SCAN");
  });

  test("bare key with an unknown type omits the read and write blocks", () => {
    expect(commandLines(select(["counter"], typeCols("")))).toEqual(["TYPE counter", "TTL counter", "DEL counter"]);
  });

  test("every command line is a single runnable command", () => {
    for (const sample of ["string", "hash", "list", "set", "zset"]) {
      for (const name of ["user:*", "counter"]) {
        for (const line of commandLines(select([name], typeCols(sample)))) {
          expect(line).not.toContain("\n");
          expect(line).not.toContain("<");
          expect(line.split(" ")[0]).toBe(line.split(" ")[0].toUpperCase());
        }
      }
    }
  });

  test("no command line but SCAN takes the group name as a key argument", () => {
    const lines = commandLines(select(["user:*"], typeCols("string")));
    for (const line of lines) {
      if (line.includes(":*")) expect(line.startsWith("SCAN ")).toBe(true);
    }
    expect(lines.filter((l) => l.includes("*"))).toEqual(["SCAN 0 MATCH user:* COUNT 50"]);
  });

  test("Redis no longer emits MongoDB JSON (#427 regression)", () => {
    const out = select(["user:*"], typeCols("string"));
    expect(out).not.toContain('"collection"');
  });

  test("only the lines that need it fall back to the JSON form (#427)", () => {
    // Mixed forms in one cheatsheet are fine: the provider decides per run, and
    // every line is run on its own. Here the key needs JSON; nothing else does.
    const lines = commandLines(select(['say"hi"'], typeCols("string")));
    expect(lines).toEqual([
      '{"command":"TYPE","args":["say\\"hi\\""]}',
      '{"command":"GET","args":["say\\"hi\\""]}',
      '{"command":"SET","args":["say\\"hi\\"","example"]}',
      '{"command":"TTL","args":["say\\"hi\\""]}',
      '{"command":"DEL","args":["say\\"hi\\""]}',
    ]);
  });

  test("a node name containing a newline stays inside the header comment (#427)", () => {
    // Redis keys are arbitrary byte strings. Raw interpolation put `DEL user:1
    // x"`, then the rest of the header, on line 2, which the provider then
    // ran as the buffer's first command.
    const out = select(["a\nDEL user:1 x"], typeCols("string"));
    expect(out.split("\n")[0]).toBe('# Redis commands for "a\\nDEL user:1 x" \u2014 select a line and Run Selected.');
    for (const line of commandLines(out)) expect(line).not.toContain("Run Selected");
  });

  test("a node name containing CR LF and a quote stays inside the header comment (#427)", () => {
    const out = select(['a\r\nDEL "user:1" x'], typeCols("hash"));
    expect(out.split("\n")[0]).toBe(
      '# Redis commands for "a\\r\\nDEL \\"user:1\\" x" \u2014 select a line and Run Selected.',
    );
    expect(commandLines(out)).toEqual([
      '{"command":"TYPE","args":["a\\r\\nDEL \\"user:1\\" x"]}',
      '{"command":"HGETALL","args":["a\\r\\nDEL \\"user:1\\" x"]}',
      '{"command":"HSET","args":["a\\r\\nDEL \\"user:1\\" x","field","example"]}',
      '{"command":"TTL","args":["a\\r\\nDEL \\"user:1\\" x"]}',
      '{"command":"DEL","args":["a\\r\\nDEL \\"user:1\\" x"]}',
    ]);
  });

  test("an ordinary node name still renders unescaped in the header (#427)", () => {
    expect(select(["user:*"], typeCols("string")).split("\n")[0]).toBe(
      '# Redis commands for "user:*" \u2014 select a line and Run Selected.',
    );
  });

  test("the SCAN comment says one iteration is not the whole set (#427)", () => {
    const out = select(["user:*"], typeCols("string"));
    expect(out).toContain("ONE scan iteration");
    expect(out).toContain("the reply's cursor column holds the next one");
  });
});

describe("the dialects that address one key or collection, not a qualified name", () => {
  test("Redis takes the bare key, never the database segment with it", () => {
    // A Redis key's path is [database index, key] (`redis.ts` listObjects), and a key
    // argument is a literal byte string: `GET 0.counter` reads a key nobody wrote.
    const typeCols: Column[] = [{ name: "type", type: "string", nullable: false, isPrimary: false }];
    expect(table(["0", "counter"], typeCols)).toBe("GET counter");
    expect(table(["0", "user:*"], typeCols)).toBe("SCAN 0 MATCH user:* COUNT 50");
  });
});

describe("generator output through the console's reader", () => {
  let server: FakeRedisServer;
  let session: RedisSession;

  beforeEach(async () => {
    server = new FakeRedisServer();
    session = await openRedisSession(server.driver, buildRedisConnectionOptions(redisInput()), false, testCall());
    server.calls.length = 0;
  });

  /** What the driver was called with for the whole text, as Run with nothing selected sends it. */
  async function runWholeBuffer(buffer: string): Promise<Array<{ command: string; args: string[] }>> {
    server.calls.length = 0;
    await executeRedis(session, buffer, testCall());
    return [...server.calls];
  }

  /**
   * Every runnable line of a generated text, each run on its own, and what the driver was called with. Comments and
   * blank lines are dropped as Run Selected leaves them out, so this exercises the per-line paths, and the whole-text
   * titles below the reading of the whole text.
   */
  async function runGeneratedLines(buffer: string): Promise<Array<{ command: string; args: string[] }>> {
    const lines = buffer
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    const calls: Array<{ command: string; args: string[] }> = [];
    for (const line of lines) {
      // oxlint-disable-next-line no-await-in-loop -- each line runs alone, in the order the text holds them.
      calls.push(...(await runWholeBuffer(line)));
    }
    return calls;
  }

  test("every command line the cheatsheet generates is accepted (#427)", async () => {
    for (const sample of ["string", "hash", "list", "set", "zset", "stream", "ReJSON-RL"]) {
      // oxlint-disable-next-line no-await-in-loop -- each sample's lines run alone, in turn.
      const calls = await runGeneratedLines(select(["user:*"], typeCols(sample)));
      expect(calls.length).toBeGreaterThan(0);
    }
  });

  test("a key containing a double quote reaches the driver unmangled (#427)", async () => {
    const calls = await runGeneratedLines(select(['say"hi"'], typeCols("string")));
    for (const call of calls) expect(call.args[0]).toBe('say"hi"');
    expect(calls.map((call) => call.command)).toContain("DEL");
  });

  test("a key containing a single quote reaches the driver unmangled (#427)", async () => {
    const calls = await runGeneratedLines(select(["it's"], typeCols("hash")));
    for (const call of calls) expect(call.args[0]).toBe("it's");
  });

  test("a quoted prefix group SCANs the pattern it meant to (#427)", async () => {
    expect(await runGeneratedLines(table(['a"b:*'], typeCols("string")))).toEqual([
      { command: "SCAN", args: ["0", "MATCH", 'a"b:*', "COUNT", "50"] },
    ]);
  });

  test("a key containing whitespace still round-trips in plain form (#427)", async () => {
    expect(await runGeneratedLines(table(["my key"], typeCols("string")))).toEqual([
      { command: "GET", args: ["my key"] },
    ]);
  });

  test("an ordinary key still round-trips in plain form (#427)", async () => {
    expect(await runGeneratedLines(table(["user:1"], typeCols("zset")))).toEqual([
      { command: "ZRANGE", args: ["user:1", "0", "-1", "WITHSCORES"] },
    ]);
  });

  test("a glob-escaped prefix reaches the driver with its backslash intact (#427)", async () => {
    expect(await runGeneratedLines(table(["a[b:*"], typeCols("string")))).toEqual([
      { command: "SCAN", args: ["0", "MATCH", "a\\[b:*", "COUNT", "50"] },
    ]);
  });

  test("a blank line ends what a run reads: the cheatsheet runs only its first command", async () => {
    expect(await runWholeBuffer(select(["user:*"], typeCols("string")))).toEqual([
      { command: "SCAN", args: ["0", "MATCH", "user:*", "COUNT", "50"] },
    ]);
  });

  test("a node name containing a newline cannot inject a command (#427)", async () => {
    const name = "a\nDEL user:1 x";
    expect(await runWholeBuffer(select([name], typeCols("string")))).toEqual([{ command: "TYPE", args: [name] }]);
  });

  test("a node name containing CRLF cannot inject a command (#427)", async () => {
    const name = "a\r\nDEL user:1 x";
    expect(await runWholeBuffer(select([name], typeCols("string")))).toEqual([{ command: "TYPE", args: [name] }]);
  });

  test("a node name containing a newline and a quote cannot inject a command (#427)", async () => {
    const name = 'a\nDEL "user:1" x';
    expect(await runWholeBuffer(select([name], typeCols("hash")))).toEqual([{ command: "TYPE", args: [name] }]);
  });

  test("a newline-bearing prefix group still SCANs its own pattern (#427)", async () => {
    expect(await runWholeBuffer(select(["a\nDEL user:1 x:*"], typeCols("string")))).toEqual([
      { command: "SCAN", args: ["0", "MATCH", "a\nDEL user:1 x:*", "COUNT", "50"] },
    ]);
  });

  // The whole generated text, what a user gets by pressing Run with nothing selected: only its first command runs.
  test.each([
    ["a plain prefix group", "user:*", "string", { command: "SCAN", args: ["0", "MATCH", "user:*", "COUNT", "50"] }],
    ["a bare key", "user:1", "zset", { command: "TYPE", args: ["user:1"] }],
    // The quote forces every command line into the JSON form, whose `\"` is not the plain reading's quote.
    ["a name containing a double quote", 'say"hi', "string", { command: "TYPE", args: ['say"hi'] }],
    ["a name containing a newline", "a\nDEL user:1 x", "string", { command: "TYPE", args: ["a\nDEL user:1 x"] }],
  ] as const)(
    "the whole cheatsheet buffer for %s runs exactly its first block (#427)",
    async (_name, node, sample, expected) => {
      expect(await runWholeBuffer(select([node], typeCols(sample)))).toEqual([
        { ...expected, args: [...expected.args] },
      ]);
    },
  );

  test("a key holding a control, format or separator character is written in the JSON form, its character escaped, and runs that key", async () => {
    // Each character is written as an escape here. The legacy row wrote such a key in the plain form with the
    // character as it is, which the SDK refuses in a request.
    for (const key of [
      "a\tb",
      "a\rb",
      "a\u0000b",
      "a\u007fb",
      "a\u0085b",
      "a\u200bb",
      "a\u202eb",
      "a\u2028b",
      "a\u2029b",
      // Astral format characters, each two UTF-16 code units: a language tag and a tag-sequence flag.
      "a\u{e0001}b",
      "a\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}b",
    ]) {
      const click = table([key], typeCols("string"));
      expect([key, /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(click)]).toEqual([key, false]);
      // The flag's base character is a symbol, kept as it is; its tag characters are the escaped ones.
      expect(click).toMatch(/^\{"command":"GET","args":\["a(\u{1f3f4})?\\/u);
      // oxlint-disable-next-line no-await-in-loop -- each key's click runs alone, in turn.
      expect(await runWholeBuffer(click)).toEqual([{ command: "GET", args: [key] }]);
      // oxlint-disable-next-line no-await-in-loop -- each key's cheatsheet runs alone, in turn.
      const sheet = await runGeneratedLines(select([key], typeCols("string")));
      expect(sheet.length).toBeGreaterThan(0);
      expect(sheet.map((call) => [call.command, call.args[0]])).toEqual(sheet.map((call) => [call.command, key]));
      const text = select([`${key}:*`], typeCols("string"));
      expect([key, /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text.replaceAll("\n", ""))]).toEqual([key, false]);
      // oxlint-disable-next-line no-await-in-loop -- each key's text runs alone, in turn.
      expect(await runWholeBuffer(text)).toEqual([
        { command: "SCAN", args: ["0", "MATCH", `${key}:*`, "COUNT", "50"] },
      ]);
    }
  });
});

describe("the dialect's request functions", () => {
  test("the manifest names the click and Generate Command, which the function table exports", () => {
    expect(engine?.editor.dialect?.requestFunctions).toEqual({ table: "redisTableQuery", select: "redisSelectQuery" });
    expect(engine?.editor.dialect?.generators).toBeUndefined();
    expect(engine?.editor.dialect?.offersCodeGeneration).toBe(true);
    expect(record.functions?.redis?.redisTableQuery).toBe(redisTableQuery);
    expect(record.functions?.redis?.redisSelectQuery).toBe(redisSelectQuery);
  });

  test("every answer passes the SDK's request check, for keys and groupings of every sampled type and every hard name", () => {
    const names = [
      "user:*",
      "counter",
      'say"hi"',
      "it's",
      "my key",
      "a[b:*",
      "a\nDEL user:1 x",
      "a\r\nb",
      "a\tb",
      "a\u202eb:*",
      "a\u{e0001}b",
      "a\u{1f3f4}\u{e0067}\u{e007f}b:*",
    ];
    const samples = ["string", "hash", "list", "set", "zset", "stream", "ReJSON-RL", "string, hash", ""];
    for (const name of names) {
      for (const sample of samples) {
        const args = dialectRequestArguments(["0", name], typeCols(sample));
        for (const [slot, write] of [
          ["table", redisTableQuery],
          ["select", redisSelectQuery],
        ] as const) {
          const answer = checkFunctionAnswer(`/editor/dialect/requestFunctions/${slot}`, write(...args), args);
          expect([slot, name, sample, answer.kind]).toEqual([slot, name, sample, "read"]);
        }
      }
    }
  });

  test("a path with no segments is refused rather than rendered", () => {
    expect(() => table([])).toThrow("Cannot generate a query: the object address has no segments.");
    expect(() => select([])).toThrow("Cannot generate a query: the object address has no segments.");
  });
});
