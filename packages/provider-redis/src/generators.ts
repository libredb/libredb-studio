/**
 * What a tree click and Generate Command write for a Redis key grouping or key: the dialect's request functions the
 * manifest names (`editor.dialect.requestFunctions`), which Studio calls on its server with the object's path and its
 * columns as `{ name, type }` records. Ported from Studio's legacy Redis generator row
 * (src/lib/db/providers/keyvalue/redis-generators.ts at ee6a8a52f) and the shared pieces it read
 * (src/lib/db/query-generators/shared.ts: `objectSegment`, `commentName`, `prefixGroup`, `escapeGlob`), its texts kept.
 *
 * Every text is a command the console's reader (`readRedisCommandText`) runs as written, or a `#` comment. A text holds
 * no control character but a line feed, no format character and no line or paragraph separator, which the SDK refuses
 * in a request: an argument holding one is written in the lossless JSON form with that character as a `\u` escape,
 * which the console's JSON reading turns back into the same key, and a comment names the object with the same escapes.
 * The legacy row wrote such a key in the plain form with the character as it is.
 *
 * The click on a `prefix:*` grouping scans it, since a grouping is not addressable; a key the key browser names
 * (`scope.namesKey`) is a key whatever its name ends in, so `cache:*` reads that key and scans nothing.
 */
import type { DialectRequestColumn, DialectRequestFunction } from "@libredb/provider-sdk/calls";

/**
 * Redis key types this generator can produce a read/write command for. `TYPE` also replies `none`, which falls into
 * the unknown bucket and emits `TYPE <key>` rather than guessing a reader. `stream` and the `ReJSON-RL` reply a
 * RedisJSON key gives have their own readers.
 */
type RedisKeyType = "string" | "hash" | "list" | "set" | "zset" | "stream" | "rejson-rl";

/**
 * The read and write command each key type gets, with the use-case comment that introduces it in the generated
 * cheatsheet. A lookup table rather than a `switch` so every arm is one attributable line.
 */
const REDIS_COMMANDS: Readonly<
  Record<
    RedisKeyType,
    {
      readonly readComment: string;
      readonly read: (key: string) => string[];
      readonly writeComment: string;
      readonly write: (key: string) => string[];
    }
  >
> = Object.freeze({
  string: {
    readComment: "# Read the value",
    read: (key) => ["GET", key],
    writeComment: "# Create or update it \u2014 this overwrites an existing value",
    write: (key) => ["SET", key, "example"],
  },
  hash: {
    readComment: "# Read every field of the hash",
    read: (key) => ["HGETALL", key],
    writeComment: "# Create or update one field \u2014 this overwrites an existing field",
    write: (key) => ["HSET", key, "field", "example"],
  },
  list: {
    readComment: "# Read the whole list",
    read: (key) => ["LRANGE", key, "0", "-1"],
    writeComment: "# Append an element to the list",
    write: (key) => ["RPUSH", key, "example"],
  },
  set: {
    readComment: "# Read every member",
    read: (key) => ["SMEMBERS", key],
    writeComment: "# Add a member to the set",
    write: (key) => ["SADD", key, "example"],
  },
  zset: {
    readComment: "# Read every member with its score",
    read: (key) => ["ZRANGE", key, "0", "-1", "WITHSCORES"],
    writeComment: "# Add a member with a score",
    write: (key) => ["ZADD", key, "1", "example"],
  },
  stream: {
    readComment: "# Read the first entries of the stream",
    read: (key) => ["XRANGE", key, "-", "+", "COUNT", "100"],
    writeComment: "# Append an entry to the stream",
    write: (key) => ["XADD", key, "*", "field", "example"],
  },
  "rejson-rl": {
    readComment: "# Read the JSON document",
    read: (key) => ["JSON.GET", key],
    writeComment: "# Create or update the JSON document",
    write: (key) => ["JSON.SET", key, "$", '{"example":true}'],
  },
});

/** A character no request may hold as itself: a control character, a format character, a line or paragraph separator. */
const UNWRITABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/**
 * Every character of `json` no request may hold as itself, written as `\u` escapes, which JSON reads back as it. An
 * astral character (a tag character, for one) is two UTF-16 code units, so each unit gets its own escape: JSON reads
 * the escaped surrogate pair back as the one character, where an escape of the first unit alone names another key.
 */
function escapeUnwritable(json: string): string {
  return json.replace(new RegExp(UNWRITABLE.source, "gu"), (ch) => {
    let escaped = "";
    for (let i = 0; i < ch.length; i++) escaped += `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`;
    return escaped;
  });
}

/**
 * The object's own segment, which is the LAST one: at container depth 1 a key's path is `[database, key]`, and a key
 * argument is a literal byte string, so `GET 0.counter` would read a key nobody wrote. An empty path is refused rather
 * than rendered: it is a caller that lost the address.
 */
function objectSegment(path: readonly string[]): string {
  const segment = path[path.length - 1];
  if (segment === undefined) throw new Error("Cannot generate a query: the object address has no segments.");
  return segment;
}

/**
 * A node name for a `#` comment line. A Redis key is an arbitrary byte string, so a name holding a line break used to
 * end the header comment and turn its own remainder into the first runnable line of the cheatsheet. JSON quoting
 * escapes CR, LF and the quote character in one lossless step, and renders an ordinary name as the `"name"` the
 * header writes; the characters JSON leaves as they are and no request may hold are escaped too.
 */
function commentName(name: string): string {
  return escapeUnwritable(JSON.stringify(name));
}

/**
 * A key grouping's name resolved to its command shape: a `prefix:*` grouping, whose keys live under `prefix:`, or a
 * bare key. The `*` is stripped so the base is the literal prefix used in commands (`users:*` to `users:`).
 */
function prefixGroup(name: string): { readonly isPrefixGroup: boolean; readonly base: string } {
  if (name.endsWith(":*")) return { isPrefixGroup: true, base: name.slice(0, -1) };
  return { isPrefixGroup: false, base: name };
}

/**
 * Redis glob metacharacters escaped. Applied ONLY to the prefix half of a MATCH pattern, never to a key argument: a
 * real key `a[b:1` groups to `a[b:*`, and an unescaped `[` opens a glob class that matches the wrong set.
 */
function escapeGlob(value: string): string {
  return value.replace(/[\\*?[\]^]/g, String.raw`\$&`);
}

/**
 * Whether an argument survives the console's plain reading: it splits on unquoted whitespace and has no escape, so a
 * quote, a backslash or a line break would change the key, and a character no request may hold as itself needs the
 * JSON form's escape.
 */
function redisPlainSafe(value: string): boolean {
  return !/["'\\\n]/.test(value) && !UNWRITABLE.test(value);
}

/**
 * One Redis command in the form the console runs it in: the plain form (`SET key value`, an argument holding whitespace
 * quoted) where every argument survives it, else this line, and only this line, in the lossless JSON form the console
 * also reads, `{"command":"DEL","args":["say\"hi\""]}`. The two forms mix freely inside one cheatsheet: the console
 * decides per run, and every line runs on its own through Run Selected.
 */
function renderRedisCommand(parts: readonly string[]): string {
  if (parts.every(redisPlainSafe)) {
    return parts.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
  }
  return escapeUnwritable(JSON.stringify({ command: parts[0], args: parts.slice(1) }));
}

/**
 * The single Redis key type a grouping's sample resolves to, or null for the unknown bucket. The source is the `type`
 * column's own type, which the tree's columns write as the distinct `TYPE` replies it sampled joined by `, `, so
 * `"string"` resolves, and `""` (every TYPE call failed) or `"string, hash"` (a mixed grouping) deliberately do not.
 */
function redisKeyType(columns: readonly DialectRequestColumn[]): RedisKeyType | null {
  const sample = columns.find((column) => column.name === "type")?.type;
  const parts = (sample || "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== "");
  // Redis TYPE replies are lowercase already; normalising keeps a hand-written type from reading as unknown.
  if (parts.length !== 1) return null;
  const [type] = parts;
  return Object.hasOwn(REDIS_COMMANDS, type) ? (type as RedisKeyType) : null;
}

/** The SCAN command listing a prefix grouping's keys: the only place a glob is written. */
function redisScan(base: string): string {
  return renderRedisCommand(["SCAN", "0", "MATCH", `${escapeGlob(base)}*`, "COUNT", "50"]);
}

/**
 * A use-case comment over each command, every command line runnable on its own through Run Selected. The console skips
 * `#` lines and stops at the first blank line, so running the whole text runs its first command. A grouping's name
 * never appears as a key argument: a Redis key argument is a literal byte string, so `DEL user:*` would delete nothing,
 * or the wrong thing, rather than the grouping.
 */
function redisCheatsheet(tableName: string, columns: readonly DialectRequestColumn[]): string {
  const { isPrefixGroup, base } = prefixGroup(tableName);
  const key = isPrefixGroup ? `${base}1` : base;
  const keyType = redisKeyType(columns);
  const lines = [`# Redis commands for ${commentName(tableName)} \u2014 select a line and Run Selected.`, ""];
  if (isPrefixGroup) {
    // SCAN is a cursor step, not a listing: one call returns one page and the next cursor, and on a large keyspace the
    // first page can be EMPTY with a non-zero cursor. A one-line command cannot loop, so the comment says how to
    // continue rather than pretend the first reply is the whole answer.
    lines.push(
      "# List keys under this prefix \u2014 ONE scan iteration, not the whole set.",
      "# 0 is the start cursor; the reply's cursor column holds the next one. Re-run",
      "# with that value in place of 0 until it comes back 0 (a page may be empty).",
      redisScan(base),
      "",
    );
  }
  lines.push("# Check the key's type", renderRedisCommand(["TYPE", key]), "");
  if (keyType !== null) {
    const commands = REDIS_COMMANDS[keyType];
    lines.push(
      commands.readComment,
      renderRedisCommand(commands.read(key)),
      "",
      commands.writeComment,
      renderRedisCommand(commands.write(key)),
      "",
    );
  }
  lines.push(
    "# Time to live in seconds (-1 no expiry, -2 no such key)",
    renderRedisCommand(["TTL", key]),
    "",
    "# Delete the key (DEL takes a literal key name, never a pattern)",
    renderRedisCommand(["DEL", key]),
  );
  return lines.join("\n");
}

/**
 * A tree click (run): a `prefix:*` grouping SCANs its prefix, since a grouping is not addressable; a bare key, or a key
 * the key browser names whatever its name ends in, gets the reader its sampled type calls for, or `TYPE` where the
 * type is unknown.
 */
export const redisTableQuery: DialectRequestFunction = (path, columns, scope) => {
  const name = objectSegment(path);
  const { isPrefixGroup, base } = prefixGroup(name);
  if (isPrefixGroup && !scope.namesKey) return redisScan(base);
  const keyType = redisKeyType(columns);
  return renderRedisCommand(keyType === null ? ["TYPE", name] : REDIS_COMMANDS[keyType].read(name));
};

/** Generate Command (written, not run): the commented cheatsheet of the grouping or key. */
export const redisSelectQuery: DialectRequestFunction = (path, columns) =>
  redisCheatsheet(objectSegment(path), columns);
