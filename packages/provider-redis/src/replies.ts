/**
 * One reply as the console's grid shows it: the decoding of an integer reply past 2^53, the commands whose list is
 * really pairs, stream entries, cursor pages and INFO's sections. Ported from Studio's legacy provider
 * (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f, `formatResult` and the readers beside it) with its shapes and
 * sentences; the record turns the result into the contract's result source.
 *
 * Pure: nothing here reads a connection. A reply this reader cannot describe raises a plain `Error` with the shape it
 * found, which the console words as the editor's "Redis error: ..." (`redisError` in client.ts).
 */
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";

/** One console command's answer: its rows keyed by `fields`, and the count the grid shows. */
export interface RedisCommandResult {
  readonly rows: readonly Record<string, unknown>[];
  readonly fields: readonly string[];
  readonly rowCount: number;
}

/**
 *
 * A bulk or status string is decoded from its UTF-8 bytes, which is what `call` does. An integer
 * reply, which `stringNumbers` hands over as its digits, becomes a number when it is exact as one
 * and a bigint when it is not, so `INCR` on a 64-bit counter shows the server's own digits.
 * Reading through `callBuffer` rather than `call` is what keeps the two kinds apart: under
 * `stringNumbers`, `call` decodes both to the same text, and `(integer)` is the distinction
 * redis-cli draws between them.
 */
export function decodeReply(reply: unknown): unknown {
  if (Buffer.isBuffer(reply)) return reply.toString();
  if (typeof reply === "string") {
    const value = Number(reply);
    return Number.isSafeInteger(value) ? value : BigInt(reply);
  }
  if (Array.isArray(reply)) return reply.map(decodeReply);
  return reply;
}

/** `JSON.stringify` for a nested reply: a bigint is written as its digits, which it cannot do itself. */
function stringifyReply(reply: unknown): string {
  return JSON.stringify(reply, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
}

/** The sorted-set range commands whose reply gains a score per member under `WITHSCORES`. */
const ZSET_RANGE_COMMANDS: ReadonlySet<string> = new Set(["ZRANGE", "ZREVRANGE", "ZRANGEBYSCORE", "ZREVRANGEBYSCORE"]);

/**
 * True when the caller passed `option`, read case-insensitively from the command's
 * own arguments. `WITHSCORES`, `NOVALUES` and `NOSCORES` all change the shape of a
 * reply, so each one is read from the args rather than inferred from the command
 * name, which cannot tell `ZSCAN board 0` from `ZSCAN board 0 NOSCORES`.
 */
function hasReplyOption(args: readonly string[], option: string): boolean {
  return args.some((arg) => arg.toUpperCase() === option);
}

/**
 * The two column names a flat `[name, value, ...]` reply is read into, or `null`
 * when the command's list is not a list of pairs (#1454).
 *
 * `HGETALL` has always been read this way and keeps its columns. `CONFIG GET`
 * answers `[parameter, value, ...]`. A sorted-set range answers `[member, score,
 * ...]` only when the caller asked for `WITHSCORES`: without it the reply is a
 * plain member list, which belongs on the generic `index`/`value` shape, so the
 * option is checked rather than the command alone.
 */
function flatPairColumns(command: string, args: readonly string[]): readonly [string, string] | null {
  if (command === "HGETALL") return ["field", "value"];
  if (command === "CONFIG") return args[0]?.toUpperCase() === "GET" ? ["parameter", "value"] : null;
  if (ZSET_RANGE_COMMANDS.has(command)) {
    return hasReplyOption(args, "WITHSCORES") ? ["member", "score"] : null;
  }
  return null;
}

/** One row per pair of a flat `[name, value, ...]` reply. */
function flatPairRows(result: readonly unknown[], columns: readonly [string, string]): RedisCommandResult {
  const [first, second] = columns;
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < result.length; index += 2) {
    rows.push({ [first]: String(result[index]), [second]: String(result[index + 1]) });
  }
  return { rows, fields: [first, second], rowCount: rows.length };
}

/** The entry-id column of a stream reply, and the header a stream field of that name gets instead. */
const STREAM_ID_COLUMN = "id";
const STREAM_ID_FIELD_COLUMN = `${STREAM_ID_COLUMN} (field)`;

/**
 * `XRANGE`/`XREVRANGE`: one `[id, [field, value, ...]]` entry per row, and the
 * header is `id` plus every field name the page used, in first-seen order.
 *
 * Redis does not require the entries of a stream to share fields, so the header
 * is the union of the page's fields and an entry missing one gets an empty cell
 * rather than the column being dropped for the entries that do have it.
 *
 * A row is built on a null-prototype object because a stream field name is
 * arbitrary and attacker-influenced. On a plain object `__proto__` would set the
 * prototype instead of a cell, so its value would vanish, and `constructor` would
 * read the inherited function where the entry has no such field. The entry id has
 * its own column, so a stream field also called `id` is shown beside it under
 * `id (field)` rather than overwriting the value that addresses the row.
 *
 * The header is `id`, then each distinct field name in first-seen order, a field
 * named `id` written `id (field)`, and that list made unique by `uniqueFieldNames`:
 * Redis accepts an empty field name (measured on 8.10.2, `XADD s * "" v`), which is
 * shown under `(No column name)`, and a field literally named like a header made
 * here is numbered rather than sharing a column. Each field name maps to its one
 * header for every entry of the page.
 *
 * A malformed entry raises. Redis always answers `[id, [field, value, ...]]` with
 * an even field list, so an entry that is not that shape is a reply this reader
 * cannot describe, and inventing a row for it would report fields the server never
 * sent.
 */
function streamEntryRows(result: readonly unknown[]): RedisCommandResult {
  const entries: (readonly [string, readonly unknown[]])[] = [];
  const streamFields = new Set<string>();
  for (const entry of result) {
    if (!Array.isArray(entry) || !Array.isArray(entry[1]) || entry[0] === undefined || entry[0] === null) {
      throw new Error(`Malformed stream entry: expected [id, [field, value, ...]], received ${stringifyReply(entry)}`);
    }
    const values = entry[1] as readonly unknown[];
    if (values.length % 2 !== 0) {
      throw new Error(
        `Malformed stream entry ${String(entry[0])}: its field list has an odd length (${values.length})`,
      );
    }
    for (let index = 0; index < values.length; index += 2) streamFields.add(String(values[index]));
    entries.push([String(entry[0]), values]);
  }
  const fields = uniqueFieldNames([
    STREAM_ID_COLUMN,
    ...[...streamFields].map((field) => (field === STREAM_ID_COLUMN ? STREAM_ID_FIELD_COLUMN : field)),
  ]);
  const headerOf = new Map([...streamFields].map((field, index) => [field, fields[index + 1]]));
  const rows: Record<string, unknown>[] = [];
  for (const [id, values] of entries) {
    const row: Record<string, unknown> = Object.create(null);
    for (let index = 0; index < values.length; index += 2) {
      row[headerOf.get(String(values[index])) as string] = String(values[index + 1]);
    }
    row[STREAM_ID_COLUMN] = id;
    rows.push(row);
  }
  for (const row of rows) {
    for (const field of fields) {
      if (!(field in row)) row[field] = "";
    }
  }
  return { rows, fields, rowCount: rows.length };
}

/**
 * The columns of a cursor reply, or `null` when the command's reply is not a
 * cursor page. `SCAN` and `SSCAN` list one element per row; `HSCAN` and `ZSCAN`
 * list pairs, unless the caller asked for `NOVALUES` or `NOSCORES`, which drop
 * the second half and leave one element per row (#1454).
 */
function scanReplyColumns(command: string, args: readonly string[]): readonly string[] | null {
  switch (command) {
    case "SCAN":
      return ["cursor", "key"];
    case "SSCAN":
      return ["cursor", "member"];
    case "HSCAN":
      return hasReplyOption(args, "NOVALUES") ? ["cursor", "field"] : ["cursor", "field", "value"];
    case "ZSCAN":
      return hasReplyOption(args, "NOSCORES") ? ["cursor", "member"] : ["cursor", "member", "score"];
    default:
      return null;
  }
}

/**
 * `SCAN` and its siblings answer `[cursor, elements]`, and the cursor is not a
 * data row: every row carries it in its own column, so the next call can be
 * written from any of them.
 *
 * A page with no elements still answers one row. A non-zero cursor with no keys
 * is a real reply, and the cursor column exists to be read - a zero-row reply
 * would hide the one value the reader needs to continue the walk.
 *
 * An element list that does not fill its columns raises rather than leaving a
 * blank cell: `HSCAN` and `ZSCAN` answer pairs, so an odd list is a reply this
 * reader cannot describe.
 */
function scanRows(command: string, result: readonly unknown[], columns: readonly string[]): RedisCommandResult {
  const [cursorColumn, ...elementColumns] = columns;
  const cursor = String(result[0]);
  const list = Array.isArray(result[1]) ? (result[1] as unknown[]) : [];
  if (list.length % elementColumns.length !== 0) {
    throw new Error(`Malformed ${command} reply: ${list.length} elements do not fill ${elementColumns.length} columns`);
  }
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < list.length; index += elementColumns.length) {
    const row: Record<string, unknown> = { [cursorColumn]: cursor };
    elementColumns.forEach((column, offset) => {
      row[column] = String(list[index + offset]);
    });
    rows.push(row);
  }
  if (rows.length === 0) {
    const row: Record<string, unknown> = { [cursorColumn]: cursor };
    elementColumns.forEach((column, offset) => {
      row[column] = offset === 0 ? "(empty list)" : "";
    });
    rows.push(row);
  }
  return { rows, fields: [...columns], rowCount: list.length === 0 ? 0 : rows.length };
}

/**
 * The grid's shape of one command's decoded reply (`decodeReply`): nil, an empty list, a pair list, stream entries, a
 * cursor page, a plain list, an integer, INFO's sections, or one cell.
 */
export function formatResult(command: string, args: readonly string[], result: unknown): RedisCommandResult {
  // Handle null/nil
  if (result === null || result === undefined) {
    return { rows: [{ result: "(nil)" }], fields: ["result"], rowCount: 0 };
  }

  // Handle arrays (KEYS, SMEMBERS, LRANGE, etc.)
  if (Array.isArray(result)) {
    if (result.length === 0) {
      return { rows: [{ result: "(empty list)" }], fields: ["result"], rowCount: 0 };
    }

    // The commands whose flat list is really pairs, read by the command that
    // asked for them rather than guessed from the values (#1454). `HGETALL` is
    // the pre-existing case here; its columns are unchanged.
    const pairColumns = flatPairColumns(command, args);
    if (pairColumns && result.length % 2 === 0) {
      return flatPairRows(result, pairColumns);
    }

    // `XRANGE`/`XREVRANGE` answer one `[id, [field, value, ...]]` entry per row.
    if (command === "XRANGE" || command === "XREVRANGE") {
      return streamEntryRows(result);
    }

    // `SCAN` and its siblings answer `[cursor, elements]`. The generic mapping
    // below would make the cursor a row of its own and the elements one JSON
    // string, which is not the shape the reply has (#1454).
    const scanColumns = scanReplyColumns(command, args);
    if (scanColumns) {
      return scanRows(command, result, scanColumns);
    }

    // Regular array result
    const rows = result.map((item, index) => ({
      index: index + 1,
      value: typeof item === "object" ? stringifyReply(item) : String(item),
    }));
    return { rows, fields: ["index", "value"], rowCount: rows.length };
  }

  // Handle integers
  if (typeof result === "number" || typeof result === "bigint") {
    return { rows: [{ result: `(integer) ${result}` }], fields: ["result"], rowCount: 1 };
  }

  // A string is all that is left: `decodeReply` turns every bulk or status reply into one, and a
  // RESP2 reply is otherwise an integer, an array or nil, all handled above. Anything else would be
  // shown as its JSON in the same one-cell shape.
  if (typeof result === "string" && command === "INFO") return parseInfoResult(result);
  return {
    rows: [{ result: typeof result === "string" ? result : stringifyReply(result) }],
    fields: ["result"],
    rowCount: 1,
  };
}

/** INFO as one row per `key:value` line, under the `# Section` it follows: a typed `INFO`, and the server info run. */
export function parseInfoResult(info: string): RedisCommandResult {
  const rows: Record<string, unknown>[] = [];
  let currentSection = "";

  for (const line of info.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) {
      currentSection = trimmed.replace("# ", "");
      continue;
    }
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx > 0) {
      rows.push({
        section: currentSection,
        key: trimmed.substring(0, colonIdx),
        value: trimmed.substring(colonIdx + 1),
      });
    }
  }

  return { rows, fields: ["section", "key", "value"], rowCount: rows.length };
}
