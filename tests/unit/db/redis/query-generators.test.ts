/**
 * Redis's query generators: Redis's describes moved out of the shared test tests/unit/lib/query-generators.test.ts, with
 * their describe paths, titles, inputs, assertions and comments kept (`makeCaps` and `sampleColumns` copied), and Redis's case of the
 * describe "the dialects that address one key or collection, not a qualified name". The text Redis's generator writes
 * and the describe names hold an em dash, written as the escape \u2014 in each string literal so the printed titles and
 * the pinned product text stay exact; two comments holding one were reworded. The rules over every dialect stay in
 * that file on its other dialects. Redis's switch removes tests/unit/db/redis/ whole and names each title here in its
 * case table.
 */
import { describe, expect, test } from "bun:test";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";
import { generatorEngine } from "../../../helpers/generator-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "CREATE|ALTER|DROP|TRUNCATE",
    ...overrides,
  };
}

/** The shared file's columns of an ordinary table, which name no `type` column. */
const sampleColumns: ColumnSchema[] = [
  { name: "id", type: "integer", nullable: false, isPrimary: true },
  { name: "name", type: "varchar(255)", nullable: false, isPrimary: false },
];

// ============================================================================
// Redis dialect (#427)
// ============================================================================

const redisCaps = makeCaps({ queryLanguage: "json", defaultPort: 6379, queryDialect: "redis" });

/** The three columns `redis.ts` `getSchema()` builds for every key-prefix row. */
function typeCols(sample: string): ColumnSchema[] {
  return [
    { name: "key", type: "string", nullable: false, isPrimary: true },
    { name: "value", type: sample.split(", ").join("/"), nullable: true, isPrimary: false },
    { name: "type", type: sample, nullable: false, isPrimary: false },
  ];
}

describe("generateTableQuery \u2014 Redis dialect", () => {
  test("prefix group scans with SCAN 0 MATCH ... COUNT 50", () => {
    expect(generateTableQuery(["user:*"], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      "SCAN 0 MATCH user:* COUNT 50",
    );
  });

  test("prefix group SCANs regardless of the sampled type", () => {
    expect(generateTableQuery(["session:*"], generatorEngine("redis"), redisCaps, typeCols("hash"))).toBe(
      "SCAN 0 MATCH session:* COUNT 50",
    );
  });

  test("bare key, string sample -> GET", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      "GET counter",
    );
  });

  test("bare key, hash sample -> HGETALL", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("hash"))).toBe(
      "HGETALL counter",
    );
  });

  test("bare key, list sample -> LRANGE k 0 -1", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("list"))).toBe(
      "LRANGE counter 0 -1",
    );
  });

  test("bare key, set sample -> SMEMBERS", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("set"))).toBe(
      "SMEMBERS counter",
    );
  });

  test("bare key, zset sample -> ZRANGE k 0 -1 WITHSCORES", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("zset"))).toBe(
      "ZRANGE counter 0 -1 WITHSCORES",
    );
  });

  test('bare key, mixed sample ("string, hash") -> TYPE', () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("string, hash"))).toBe(
      "TYPE counter",
    );
  });

  test("bare key, stream sample -> XRANGE k - + COUNT 100", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("stream"))).toBe(
      "XRANGE counter - + COUNT 100",
    );
  });

  test("bare key, ReJSON-RL sample -> JSON.GET", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("ReJSON-RL"))).toBe(
      "JSON.GET counter",
    );
  });

  test('bare key, no longer-unrecognised sample ("none") -> TYPE', () => {
    // `TYPE` answers `none` for a key that vanished mid-walk, which is not a value
    // type and keeps the unknown-bucket reader.
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("none"))).toBe("TYPE counter");
  });

  test('bare key, empty sample ("") -> TYPE', () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols(""))).toBe("TYPE counter");
  });

  test("bare key with no columns argument -> TYPE", () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps)).toBe("TYPE counter");
  });

  test('bare key with columns that have no "type" column -> TYPE', () => {
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, sampleColumns)).toBe("TYPE counter");
  });

  test("a key the key browser names reads that key, even where its name ends in :*", () => {
    // `cache:*` is a legal key name, and the tree draws a group of the same name: only the caller
    // knows which one it activated, so the key browser says so on the scope.
    expect(
      generateTableQuery(["cache:*"], generatorEngine("redis"), redisCaps, typeCols("string"), { namesKey: true }),
    ).toBe("GET cache:*");
    expect(generateTableQuery(["cache:*"], generatorEngine("redis"), redisCaps, [], { namesKey: true })).toBe(
      "TYPE cache:*",
    );
    expect(generateTableQuery(["cache:*"], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      "SCAN 0 MATCH cache:* COUNT 50",
    );
  });

  test("glob metacharacters in the prefix are escaped in MATCH", () => {
    // The escape introduces a backslash, which the plain tokenizer cannot be
    // trusted to carry, so the line switches to the lossless JSON form (#427).
    expect(generateTableQuery(["a[b:*"], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      '{"command":"SCAN","args":["0","MATCH","a\\\\[b:*","COUNT","50"]}',
    );
  });

  test("a key containing a double quote falls back to the JSON form (#427)", () => {
    // Plain `GET "say"hi""` tokenizes to the key `sayhi`: a different key.
    expect(generateTableQuery(['say"hi"'], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      '{"command":"GET","args":["say\\"hi\\""]}',
    );
  });

  test("a key containing a single quote falls back to the JSON form (#427)", () => {
    expect(generateTableQuery(["it's"], generatorEngine("redis"), redisCaps, typeCols("hash"))).toBe(
      '{"command":"HGETALL","args":["it\'s"]}',
    );
  });

  test("a quoted prefix group falls back to the JSON form (#427)", () => {
    expect(generateTableQuery(['a"b:*'], generatorEngine("redis"), redisCaps, typeCols("string"))).toBe(
      '{"command":"SCAN","args":["0","MATCH","a\\"b:*","COUNT","50"]}',
    );
  });

  test("an argument containing whitespace is quoted", () => {
    expect(generateTableQuery(["my key"], generatorEngine("redis"), redisCaps, typeCols(""))).toBe('TYPE "my key"');
  });

  test("returns exactly one line", () => {
    expect(generateTableQuery(["user:*"], generatorEngine("redis"), redisCaps, typeCols("string"))).not.toContain("\n");
    expect(generateTableQuery(["counter"], generatorEngine("redis"), redisCaps, typeCols("string"))).not.toContain(
      "\n",
    );
  });

  test("Redis no longer emits MongoDB JSON (#427 regression)", () => {
    const result = generateTableQuery(["user:*"], generatorEngine("redis"), redisCaps, typeCols("string"));
    expect(() => JSON.parse(result)).toThrow();
  });
});

describe("generateSelectQuery \u2014 Redis dialect", () => {
  // The runnable command lines (drop the use-case comments and blank lines).
  const commandLines = (out: string) =>
    out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));

  test("output carries explanatory # comments", () => {
    const out = generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps);
    expect(out.split("\n").some((l) => l.trim().startsWith("#"))).toBe(true);
  });

  test("prefix group (string) emits the exact cheatsheet", () => {
    expect(generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps)).toBe(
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
    expect(generateSelectQuery(["session:*"], typeCols("hash"), generatorEngine("redis"), redisCaps)).toBe(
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
    expect(generateSelectQuery(["counter"], typeCols("string"), generatorEngine("redis"), redisCaps)).toBe(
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
    expect(
      commandLines(generateSelectQuery(["queue:*"], typeCols("list"), generatorEngine("redis"), redisCaps)),
    ).toEqual([
      "SCAN 0 MATCH queue:* COUNT 50",
      "TYPE queue:1",
      "LRANGE queue:1 0 -1",
      "RPUSH queue:1 example",
      "TTL queue:1",
      "DEL queue:1",
    ]);
  });

  test("set prefix group emits SMEMBERS/SADD", () => {
    expect(commandLines(generateSelectQuery(["tags:*"], typeCols("set"), generatorEngine("redis"), redisCaps))).toEqual(
      [
        "SCAN 0 MATCH tags:* COUNT 50",
        "TYPE tags:1",
        "SMEMBERS tags:1",
        "SADD tags:1 example",
        "TTL tags:1",
        "DEL tags:1",
      ],
    );
  });

  test("zset prefix group emits ZRANGE ... WITHSCORES / ZADD", () => {
    expect(
      commandLines(generateSelectQuery(["score:*"], typeCols("zset"), generatorEngine("redis"), redisCaps)),
    ).toEqual([
      "SCAN 0 MATCH score:* COUNT 50",
      "TYPE score:1",
      "ZRANGE score:1 0 -1 WITHSCORES",
      "ZADD score:1 1 example",
      "TTL score:1",
      "DEL score:1",
    ]);
  });

  test("stream prefix group emits XRANGE / XADD", () => {
    expect(
      commandLines(generateSelectQuery(["events:*"], typeCols("stream"), generatorEngine("redis"), redisCaps)),
    ).toEqual([
      "SCAN 0 MATCH events:* COUNT 50",
      "TYPE events:1",
      "XRANGE events:1 - + COUNT 100",
      "XADD events:1 * field example",
      "TTL events:1",
      "DEL events:1",
    ]);
  });

  test("ReJSON-RL prefix group emits JSON.GET / JSON.SET", () => {
    const lines = commandLines(
      generateSelectQuery(["doc:*"], typeCols("ReJSON-RL"), generatorEngine("redis"), redisCaps),
    );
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
    expect(
      commandLines(generateSelectQuery(["misc:*"], typeCols("string, hash"), generatorEngine("redis"), redisCaps)),
    ).toEqual(["SCAN 0 MATCH misc:* COUNT 50", "TYPE misc:1", "TTL misc:1", "DEL misc:1"]);
  });

  test("bare key emits no SCAN line", () => {
    const out = generateSelectQuery(["counter"], typeCols("string"), generatorEngine("redis"), redisCaps);
    expect(out).not.toContain("SCAN");
  });

  test("bare key with an unknown type omits the read and write blocks", () => {
    expect(commandLines(generateSelectQuery(["counter"], typeCols(""), generatorEngine("redis"), redisCaps))).toEqual([
      "TYPE counter",
      "TTL counter",
      "DEL counter",
    ]);
  });

  test("every command line is a single runnable command", () => {
    for (const sample of ["string", "hash", "list", "set", "zset"]) {
      for (const name of ["user:*", "counter"]) {
        for (const line of commandLines(
          generateSelectQuery([name], typeCols(sample), generatorEngine("redis"), redisCaps),
        )) {
          expect(line).not.toContain("\n");
          expect(line).not.toContain("<");
          expect(line.split(" ")[0]).toBe(line.split(" ")[0].toUpperCase());
        }
      }
    }
  });

  test("no command line but SCAN takes the group name as a key argument", () => {
    const lines = commandLines(
      generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps),
    );
    for (const line of lines) {
      if (line.includes(":*")) expect(line.startsWith("SCAN ")).toBe(true);
    }
    expect(lines.filter((l) => l.includes("*"))).toEqual(["SCAN 0 MATCH user:* COUNT 50"]);
  });

  test("Redis no longer emits MongoDB JSON (#427 regression)", () => {
    const out = generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps);
    expect(out).not.toContain('"collection"');
  });

  test("only the lines that need it fall back to the JSON form (#427)", () => {
    // Mixed forms in one cheatsheet are fine: the provider decides per run, and
    // every line is run on its own. Here the key needs JSON; nothing else does.
    const lines = commandLines(
      generateSelectQuery(['say"hi"'], typeCols("string"), generatorEngine("redis"), redisCaps),
    );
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
    const out = generateSelectQuery(["a\nDEL user:1 x"], typeCols("string"), generatorEngine("redis"), redisCaps);
    expect(out.split("\n")[0]).toBe('# Redis commands for "a\\nDEL user:1 x" \u2014 select a line and Run Selected.');
    for (const line of commandLines(out)) expect(line).not.toContain("Run Selected");
  });

  test("a node name containing CR LF and a quote stays inside the header comment (#427)", () => {
    const out = generateSelectQuery(['a\r\nDEL "user:1" x'], typeCols("hash"), generatorEngine("redis"), redisCaps);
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
    expect(
      generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps).split("\n")[0],
    ).toBe('# Redis commands for "user:*" \u2014 select a line and Run Selected.');
  });

  test("the SCAN comment says one iteration is not the whole set (#427)", () => {
    const out = generateSelectQuery(["user:*"], typeCols("string"), generatorEngine("redis"), redisCaps);
    expect(out).toContain("ONE scan iteration");
    expect(out).toContain("the reply's cursor column holds the next one");
  });
});

describe("the dialects that address one key or collection, not a qualified name", () => {
  test("Redis takes the bare key, never the database segment with it", () => {
    // A Redis key's path is [database index, key] (`redis.ts` listObjects), and a key
    // argument is a literal byte string: `GET 0.counter` reads a key nobody wrote.
    const caps = makeCaps({ queryLanguage: "json", defaultPort: 6379, queryDialect: "redis" });
    const typeCols: ColumnSchema[] = [{ name: "type", type: "string", nullable: false, isPrimary: false }];
    expect(generateTableQuery(["0", "counter"], generatorEngine("redis"), caps, typeCols)).toBe("GET counter");
    expect(generateTableQuery(["0", "user:*"], generatorEngine("redis"), caps, typeCols)).toBe(
      "SCAN 0 MATCH user:* COUNT 50",
    );
  });
});
