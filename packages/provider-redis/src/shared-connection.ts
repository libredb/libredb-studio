/**
 * The commands the console does not send on the session's client, because they would change the connection every
 * later command of the session runs on, whoever sends it (#1107). Ported from Studio's legacy provider
 * (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f, `sharedConnectionRefusal`) with its sets and sentences.
 *
 * The session's client is the one connection of a stored connection's session, which every user of that connection
 * shares, so a command that moves it to another database, signs it in as another user, stops it answering or holds it
 * until data arrives would reach every later request. Each is refused by its command word before anything is sent,
 * never by its reply: a `SELECT` inside a `MULTI` answers QUEUED and moves the connection at `EXEC` all the same.
 */

/**
 * Commands that change the CONNECTION rather than the data, refused by the console (#1107).
 *
 * The session runs every command on one client, so connection state a command sets is state every
 * later request inherits, whoever sends it. MEASURED 2026-09-25 on redis 8.10.2 through ioredis
 * 5.11.1, on a connection configured for database 2 as ACL user `ro` (`+@read`):
 * - `SELECT 0` answered OK and every later `GET` read database 0; `MULTI` / `SELECT 0` /
 *   `EXEC` did the same, which is why the refusal is by command and not by reply.
 * - `RESET` answered RESET and left the connection in database 0 AND authenticated as
 *   `default`: the read-only user could `SET` afterwards.
 * - `AUTH default <anything>` answered OK against a stock `default nopass` and did the same.
 * - `HELLO 3` switched the reply protocol and ioredis raised "Protocol error, got \"%\"".
 * `SWAPDB`, `MOVE` and a script's `redis.call('SELECT', n)` were measured too and leave the
 * connection where it was, so they are not listed.
 * `READWRITE` cleared the cluster `READONLY` mode (#2031): every later replica read answered `MOVED`
 * until a reconnect (measured 2026-10-30 on a redis 8.2.11 cluster replica, ioredis 5.11.1).
 */
const SESSION_STATE_COMMANDS: ReadonlySet<string> = new Set(["SELECT", "RESET", "AUTH", "HELLO", "READWRITE"]);

/**
 * Commands after which the shared client stops answering later requests, refused by the console
 * for the reason above (#1107). `CLIENT REPLY` belongs here too and is matched by its subcommand
 * in `sharedConnectionRefusal`. MEASURED 2026-09-28 on redis 8.10.2 through ioredis 5.11.1:
 * - `SUBSCRIBE`, `PSUBSCRIBE` and `SSUBSCRIBE` never answered, ioredis threw an uncaught
 *   TypeError, and every later command failed "Connection in subscriber mode". Through Studio's
 *   query route, one `SUBSCRIBE` from a `user` session failed the connection for every user,
 *   admin included, until the idle sweep closed it.
 * - `QUIT` answered OK and closed the socket for good: every later command failed "Connection is
 *   closed.", while the connection was still held as open and kept being served.
 * - `MONITOR` turned the connection into a feed of every command the server runs, which ioredis
 *   read as replies to later commands.
 * - `CLIENT REPLY OFF` and `CLIENT REPLY SKIP` stopped the server replying, so every later
 *   command waited for an answer that never came.
 * `UNSUBSCRIBE`, `PUNSUBSCRIBE` and `SUNSUBSCRIBE` outside subscriber mode answered 0 and changed
 * nothing, so they run.
 */
const UNANSWERING_COMMANDS: ReadonlySet<string> = new Set(["QUIT", "SUBSCRIBE", "PSUBSCRIBE", "SSUBSCRIBE", "MONITOR"]);

/**
 * Commands that hold the connection until data or their timeout arrives, refused by the console
 * (#1107). The shared client answers in order, so every other request on the connection waits
 * behind one. MEASURED 2026-09-28 on redis 8.10.2 through ioredis 5.11.1: with a timeout of 0,
 * each of these, and `XREAD` / `XREADGROUP` with `BLOCK 0`, never returned and neither did any
 * later command; a `GET` sent while `BLPOP queue 3` waited answered after 3 seconds. So the
 * refusal does not depend on the timeout. `XREAD` and `XREADGROUP` block only with their BLOCK
 * option, which `streamReadBlocks` looks for.
 */
const BLOCKING_COMMANDS: ReadonlySet<string> = new Set([
  "BLPOP",
  "BRPOP",
  "BRPOPLPUSH",
  "BLMOVE",
  "BLMPOP",
  "BZPOPMIN",
  "BZPOPMAX",
  "BZMPOP",
  "WAIT",
  "WAITAOF",
]);

/**
 * A command word as the server may match it: upper-cased, and cut at the first NUL.
 *
 * MEASURED 2026-09-28 on redis 8.10.2: the server reuses the previous command's lookup when the
 * next name matches it as a C string, so the match stops at a NUL. On a raw socket `SELECT\0 0`
 * answered OK right after `SELECT 2` and "unknown command" right after `PING`. A connection sends
 * `SELECT <db>` on connect (`openRedisClient`), so a check on the whole word let the first command
 * on a fresh connection, `SELECT\0 0`, move it to database 0 through Studio's query route.
 */
function commandWord(text: string): string {
  return text.split("\u0000", 1)[0].toUpperCase();
}

/**
 * Whether an `XREAD` or `XREADGROUP` carries its BLOCK option. The options come before `STREAMS`,
 * after which every word is a key or an id, and `GROUP` takes a group and a consumer name, so a
 * key or a group named "BLOCK" is not the option.
 */
function streamReadBlocks(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const word = commandWord(args[i]);
    if (word === "STREAMS") return false;
    if (word === "BLOCK") return true;
    if (word === "GROUP") i += 2;
  }
  return false;
}

/** Why the console does not send this command on the shared client, or `null` when it does (#1107). */
export function sharedConnectionRefusal(command: string, args: readonly string[]): string | null {
  const name = commandWord(command);
  if (SESSION_STATE_COMMANDS.has(name)) {
    const instead =
      name === "SELECT" ? " Pick the database in the Keys panel, or change the connection's Database field." : "";
    return `${name} is not run here: it would change the shared connection for every later request.${instead}`;
  }
  const replySubcommand = name === "CLIENT" && args.length > 0 && commandWord(args[0]) === "REPLY";
  if (UNANSWERING_COMMANDS.has(name) || replySubcommand) {
    return `${replySubcommand ? "CLIENT REPLY" : name} is not run here: the shared connection would stop answering later requests.`;
  }
  const streamBlocks = (name === "XREAD" || name === "XREADGROUP") && streamReadBlocks(args);
  if (BLOCKING_COMMANDS.has(name) || streamBlocks) {
    return `${streamBlocks ? `${name} BLOCK` : name} is not run here: every other request on the shared connection would wait until it returns.`;
  }
  return null;
}
