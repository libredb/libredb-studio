/**
 * rediscli's confirmation reader, for the function table's slot `/statementLanguageData/confirmation/function`, which
 * the package's table exports under the name the statement language data states there (functions.ts): Studio calls it
 * on its server with the statement alone, for a text of up to the SDK's `CONFIRMATION_TEXT_MAX_BYTES` (the language
 * bounds no text, as the legacy row did not), and its answer does not decide alone: Studio's SQL keyword reading stays
 * in front of it, so `MGET update set` still asks.
 *
 * It serves Redis's legacy row of Studio's confirmation vocabulary (src/lib/languages/rediscli/destructive.ts at
 * ee6a8a52f, its operations, its reader and its refusal, ported verbatim) as a package's reader, by the rule Studio's
 * tests serve a legacy row with (`fromLegacyRow`): the row's refusal first, `unreadable` where its reader answers none,
 * else the names it answers that the language declares, in its order, once each. Redis's row asks for no typed text.
 *
 * Where the refusal of a second command quotes a word that holds a character no confirmation sentence may show, the
 * reader answers the same refusal with the word named by its line and column instead (`placed` of
 * `readRedisCommandText`), so the text stays refused rather than failing the SDK's answer check and asking. Those
 * characters are the SDK's own two sentence rules in `checkFunctionAnswer` (packages/provider-sdk/src/calls/functions.ts,
 * `SENTENCE_CONTROL_CHARACTER` and `REQUEST_FORMAT_CHARACTER`, which it does not export): a control character, a format
 * character, or a line or paragraph separator. The legacy sentence shows a C0 control as a JSON escape, which the check
 * reads, but a person reads the escape as text the word does not hold, so a C0 control is named by its place too.
 */
import type { ConfirmationReading } from "@libredb/provider-sdk/calls";
import { readRedisCommandText } from "./command-text";

/**
 * Redis commands whose effect is to remove a key or member, replace an existing
 * value or part of one, schedule a key's deletion, overwrite a destination key, move
 * a hash slot away from the node that holds its keys, or change who may reach the
 * server.
 *
 * The bar for a name being here is that the NAME decides it: every spelling of the
 * command does the destructive thing, so reading the first token (and, for a
 * container, the second) is enough. `SETBIT` is in for the reason `SETRANGE` is - it
 * overwrites part of a string that is already there - and `XGROUP DELCONSUMER` for
 * the reason `XGROUP DESTROY` is: it drops a consumer together with its pending
 * entries. `CLUSTER SETSLOT` has no reading form at all (`CLUSTER SLOTS` and
 * `CLUSTER SHARDS` are the reads); every form of it reassigns a slot, which is what
 * puts it beside `CLUSTER RESET` and `CLUSTER FORGET`.
 *
 * Every name here is a command the console runs: the console refuses some commands
 * before they reach the server (the shared connection rules the legacy provider held as
 * `sharedConnectionRefusal`), and a confirmation followed by that refusal would be
 * the double take this gate exists to avoid. The blocking list and sorted-set pops
 * (`BLPOP`, `BZPOPMIN` and the rest of the `B` forms) are refused that way, so only their
 * non-blocking forms (`LPOP`, `RPOP`, `LMPOP`, `LMOVE`, `RPOPLPUSH`, `ZPOPMIN`,
 * `ZPOPMAX`, `ZMPOP`) are here. The console calls
 * `client.call(command, ...args)` with no allow-list of any kind, so the vocabulary
 * is bounded by what Redis accepts rather than by what this package implements.
 * Container commands are spelled with their subcommand (`CONFIG SET`), which the
 * reader below looks up as a second name, because the container itself is not
 * destructive - prompting on `CONFIG GET`, an everyday read, is the false alarm this
 * gate cannot afford.
 *
 * Not covered, said plainly rather than left to be discovered:
 * - `INCR`/`INCRBY`/`DECR`/`APPEND` and their hash and float variants. They change a
 *   value by adding to it rather than replacing or removing it, and they are the
 *   commands a counter dashboard runs constantly.
 * - The `STORE` option of `SORT`, `GEORADIUS`, `GEORADIUSBYMEMBER` and the
 *   `SET`/`INCRBY` sub-operations of `BITFIELD`. Each sits at an argument position
 *   this two-name reading does not reach, and the command without the option is a
 *   plain read.
 * - `GETEX`, for exactly that reason. `GETEX key` is byte-for-byte a `GET`; it
 *   touches the key only when `EX`, `PX`, `EXAT`, `PXAT` or `PERSIST` follows the
 *   key name, and the second token this reader inspects is the key, never the
 *   option. It was in the set on its first writing, which would have prompted on
 *   every plain read spelled that way.
 * - What a Lua script or a function does. `EVAL`, `EVALSHA` and `FCALL` are IN the
 *   set instead, because the body is an argument and nothing here reads it; the
 *   declared read-only spellings (`EVAL_RO`, `EVALSHA_RO`, `FCALL_RO`) are out.
 */
const REDIS_DESTRUCTIVE_COMMANDS: readonly string[] = Object.freeze([
  // Keys
  "DEL",
  "UNLINK",
  "FLUSHALL",
  "FLUSHDB",
  "RENAME",
  "RENAMENX",
  "MOVE",
  "COPY",
  "SWAPDB",
  "MIGRATE",
  "RESTORE",
  // Expiry - a key with a TTL is a key that will be gone
  "EXPIRE",
  "PEXPIRE",
  "EXPIREAT",
  "PEXPIREAT",
  // Strings
  "SET",
  "SETEX",
  "PSETEX",
  "MSET",
  "GETSET",
  "GETDEL",
  "SETRANGE",
  "SETBIT",
  "BITOP",
  // Hashes
  "HSET",
  "HMSET",
  "HDEL",
  // Lists
  "LPOP",
  "RPOP",
  "LMPOP",
  "LSET",
  "LREM",
  "LTRIM",
  "LMOVE",
  "RPOPLPUSH",
  // Sets
  "SPOP",
  "SREM",
  "SMOVE",
  "SINTERSTORE",
  "SUNIONSTORE",
  "SDIFFSTORE",
  // Sorted sets
  "ZREM",
  "ZREMRANGEBYSCORE",
  "ZREMRANGEBYRANK",
  "ZREMRANGEBYLEX",
  "ZPOPMIN",
  "ZPOPMAX",
  "ZMPOP",
  "ZUNIONSTORE",
  "ZINTERSTORE",
  "ZDIFFSTORE",
  "ZRANGESTORE",
  // Streams
  "XDEL",
  "XTRIM",
  "XGROUP DESTROY",
  "XGROUP DELCONSUMER",
  // Scripts and functions
  "EVAL",
  "EVALSHA",
  "FCALL",
  "SCRIPT FLUSH",
  "FUNCTION FLUSH",
  "FUNCTION DELETE",
  "FUNCTION RESTORE",
  // Server, replication and access
  "SHUTDOWN",
  "CONFIG SET",
  "ACL SETUSER",
  "ACL DELUSER",
  "ACL LOAD",
  "CLIENT KILL",
  "REPLICAOF",
  "SLAVEOF",
  "FAILOVER",
  "CLUSTER RESET",
  "CLUSTER FORGET",
  "CLUSTER SETSLOT",
]);

/** Whether a parsed JSON value is an object, the only shape a JSON command has (Studio's `isJsonObject`). */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One token as the plain tokenizer would produce it: quote characters are structure
 * to that parser, not part of the argument, and both parsers uppercase the command
 * before calling it - so `del`, `DEL` and `"DEL"` are the same command.
 */
function redisToken(raw: string): string {
  return raw.replaceAll('"', "").replaceAll("'", "").toUpperCase();
}

/** The command name plus, when there is a second token, the container spelling. */
function redisNames(command: string, next: string | undefined): string[] {
  const name = redisToken(command);
  return next === undefined ? [name] : [name, `${name} ${redisToken(next)}`];
}

/**
 * What a Redis buffer would run.
 *
 * Both of the console's two command forms are read here, because both execute: the
 * JSON form `{"command": "DEL", "args": ["k"]}` - which is also what the
 * MongoDB-shaped generator emits - and the plain form `DEL k`. A body that starts
 * with `{` takes the JSON path in the console too, so a broken JSON body never
 * falls back to the plain reading; it is unreadable, and unreadable asks.
 *
 * The text is read by `readRedisCommandText()`, the reading the console runs, so the command
 * this names is the one that runs: each line is a command, `#` lines are dropped,
 * and the first blank line ends the read, which keeps the schema explorer's
 * cheatsheet of blank-line-separated alternatives from prompting about commands
 * nobody asked for. A text holding a second command names nothing: the reader's
 * refusal stops it in the editor before anything is sent, and the console refuses it
 * too, so a prompt would ask about a command that cannot run. The legacy row's reader,
 * ported verbatim.
 */
export function readRedisOperations(query: string): string[] | undefined {
  const read = readRedisCommandText(query);
  if (read.kind === "empty" || read.kind === "refused") return [];

  if (read.kind === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.body);
    } catch {
      return undefined;
    }
    if (!isJsonObject(parsed)) return undefined;
    const command = parsed.command;
    if (typeof command !== "string") return undefined;
    const args = parsed.args;
    const first = Array.isArray(args) ? args[0] : undefined;
    return redisNames(command, typeof first === "string" ? first : undefined);
  }

  return redisNames(read.words[0], read.words[1]);
}

/** The confirmation part of rediscli's statement language data, the legacy row's. */
export const REDIS_CONFIRMATION = Object.freeze({
  operations: REDIS_DESTRUCTIVE_COMMANDS,
  decidesAlone: false,
  safetyAnalysis: true,
  maxTextBytes: null,
});

/** A character the SDK refuses in a confirmation sentence: C0 and C1 controls, DEL, format characters, U+2028, U+2029. */
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/** The confirmation gate's reading of one Redis text: its refusal, `unreadable`, or the declared operations it runs. */
export function redisConfirmation(text: string): ConfirmationReading {
  const read = readRedisCommandText(text);
  if (read.kind === "refused") {
    const shown = read.quoted !== null && UNSHOWABLE.test(read.quoted);
    return { kind: "refusal", sentence: shown ? read.placed : read.refusal };
  }
  const named = readRedisOperations(text);
  if (named === undefined) return { kind: "unreadable" };
  return {
    kind: "operations",
    operations: [...new Set(named.filter((name) => REDIS_DESTRUCTIVE_COMMANDS.includes(name)))],
  };
}
