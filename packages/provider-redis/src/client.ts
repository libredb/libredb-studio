/**
 * The package's ioredis client: the options a connection is handed, the driver it is made by, the open of one
 * connection, and the wording of what the driver or the server failed.
 *
 * Only wire.ts value-imports ioredis; this module, objects.ts and agent-read.ts import its types alone, and the record
 * reaches each of them through wire.ts, so the driver loads with the driver chunk on the first open and never with the
 * package's entry (the build's checks, build-steps.mjs). The driver is a
 * parameter (`RedisDriver`), the ioredis constructor wire.ts hands, so a test hands a stand-in instead of replacing a
 * module.
 *
 * NO DRIVER ERROR LEAVES THIS MODULE. A `ReplyError` ioredis raises carries the command it answered on its `command`
 * field, and the answer to `AUTH` carries the password the connection signed in with. Every failure here is a package
 * failure built from a fixed sentence and the driver's message alone (`connectFailure`, `redisError`), never the error
 * object, its cause or its fields.
 */
import type Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import type { RedisAddress, RedisConnectionOptions } from "./connection-options";
import { AuthenticationError, ConnectionError, QueryError } from "./kinds";
import { REDIS_COMMAND_TIMED_OUT } from "./metadata-read";
import { type CallTime, callTimeMs, deadlineError, stoppedError, within } from "./time";

/** Makes a client from its options, connecting nothing until its own `connect()` (`lazyConnect`). */
export type RedisDriver = (options: RedisOptions) => Redis;

/**
 * The ioredis options of a connection in numbered database `db`.
 *
 * Every connection takes the same settings:
 * - `lazyConnect`: nothing is dialled until the client's own connect, so the caller attaches its `error` listener
 *   first and a refusal of the options never left a socket open.
 * - `readOnly`: ioredis's cluster READONLY mode (#2031), not the connection's read-only field (#1089). A Cluster-mode
 *   replica answers every command with a MOVED redirect unless told this; a non-cluster server refuses the command
 *   itself and a primary ignores it. It only changes whether a replica serves a read locally instead of redirecting.
 * - `stringNumbers`: an integer reply as its digits rather than a JS number. Measured on redis 8.10.2 through ioredis
 *   5.11.1: `INCR` on 9223372036854775806 was shown as `(integer) 9223372036854778000` without this, a counter rounded
 *   with no error.
 * - `autoResendUnfulfilledCommands` off: a command written to a connection that then closes may already have run on the
 *   server, so it is not sent again on the next connection, where an `INCR` the user ran once would run twice. With
 *   the option off, the patched driver fails it with "Connection is closed."; a command sent while the client
 *   reconnects still waits for the next connection and goes out once.
 * - No ready check under the agent read-only profile: its INFO is @dangerous, refused a +@read user, and ioredis then
 *   warns of the refusal on every connection, which is one per agent command. The proof's HELLO is the check.
 *
 * A connection that reconnects, the session's and an object read's (no `commandTimeoutMs`), is handed `db` as well,
 * because ioredis resets the database it records to that option as each connection opens, and records that database
 * with a command it queues while it reconnects. Without it, a command queued after the next connection opened and
 * before it was ready was recorded as database 0 and sent there, ahead of the `SELECT` that put the connection back.
 *
 * A connection that serves one agent command and is closed after it (`commandTimeoutMs`, the time left) takes that as
 * every command's timeout, and no second connection. ioredis otherwise reconnects about 50 ms after a timed-out
 * sign-in closes the first one, signs in again and replays its queued commands there, so a server that stops answering
 * held one read for twice the time left, after a cancel too. With no retry and no offline queue, the read ends on its
 * one connection when its time runs out. It selects its database once itself, so it is handed no `db`.
 */
export function redisDriverOptions(
  options: RedisConnectionOptions,
  db: number,
  commandTimeoutMs?: number,
): RedisOptions {
  return {
    connectTimeout: options.connectTimeoutMs,
    ...addressOptions(options),
    ...(options.username === undefined ? {} : { username: options.username }),
    ...(options.password === undefined ? {} : { password: options.password }),
    lazyConnect: true,
    readOnly: true,
    stringNumbers: true,
    autoResendUnfulfilledCommands: false,
    ...(options.readOnlyProfile ? { enableReadyCheck: false } : {}),
    ...(commandTimeoutMs === undefined
      ? { db }
      : {
          commandTimeout: commandTimeoutMs,
          retryStrategy: () => null,
          maxRetriesPerRequest: 0,
          enableOfflineQueue: false,
        }),
  };
}

/**
 * Where ioredis dials, and its TLS: a standalone connection's host and port with the panel's `tls`; a Sentinel
 * connection's (#2314) master group, asked of the listed sentinels on every connect, ioredis's SentinelConnector
 * (5.11.1), selected by `sentinels` alone:
 * - `role` `master`, ioredis's own default, stated so no later default reads a replica.
 * - `sentinelUsername` and `sentinelPassword` only where the connection sets them: the sentinels' own ACL login. The
 *   master's `username` and `password` are never sent to a sentinel, and nothing is where the connection sets none.
 * - `updateSentinels` off: ioredis otherwise adds every sentinel a sentinel reports to its list, so the sentinels'
 *   password would reach a host the connection never named.
 * - `sentinelRetryStrategy` answering null: one pass over the list per connect, so every sentinel down fails the
 *   connect with ioredis's "All sentinels are unreachable and retry is disabled." and the last error it saw, never a
 *   retry for ever; the session's own reconnect and the call's deadline bound the rest.
 * - The one SSL / TLS panel covers both hops: `sentinelTLS` for the sentinels, and `tls` with
 *   `enableTLSForSentinelMode` for the master, which ioredis dials in plaintext without it whatever `tls` says. The
 *   master's certificate is checked against the address the sentinels report.
 * - The connect's wait is split into equal shares, one for each listed sentinel's dial, one for each sentinel's answer
 *   and one for the master's dial: `connectTimeout`, which ioredis gives each sentinel's dial and the master's alike,
 *   and `sentinelCommandTimeout` are one share each (at least 1 ms, since ioredis reads 0 as none). ioredis otherwise
 *   gave one sentinel that drops packets, or takes the connection and never answers, the whole wait, so the open
 *   never reached the next sentinel; with the shares a whole pass over the list ends within the wait.
 */
function addressOptions(options: RedisConnectionOptions): RedisOptions {
  const { address, tls } = options;
  if (address.kind === "standalone") {
    return { host: address.host, port: address.port, ...(tls === undefined ? {} : { tls }) };
  }
  const shareMs = Math.max(1, Math.floor(options.connectTimeoutMs / (2 * address.nodes.length + 1)));
  return {
    sentinels: address.nodes.map(({ host, port }) => ({ host, port })),
    connectTimeout: shareMs,
    sentinelCommandTimeout: shareMs,
    name: address.masterName,
    role: "master",
    ...(address.sentinelUser === undefined ? {} : { sentinelUsername: address.sentinelUser }),
    ...(address.sentinelPassword === undefined ? {} : { sentinelPassword: address.sentinelPassword }),
    updateSentinels: false,
    sentinelRetryStrategy: () => null,
    ...(tls === undefined ? {} : { tls, sentinelTLS: tls, enableTLSForSentinelMode: true }),
  };
}

/**
 * Whether a driver rejection is an error reply the server sent, rather than the driver's own failure (a closed or
 * unwritable connection, a reply it could not read). `redis-errors` sets `name` on its prototype and ioredis re-exports
 * the class; the name is read, so the test's stand-in driver needs no copy of the class.
 */
export function isServerErrorReply(error: unknown): error is Error {
  return error instanceof Error && error.name === "ReplyError";
}

/**
 * A server refusal's reason as an agent-mode handle words it. Redis words a missing command `NOPERM User <user> has no
 * permissions to run the '<command>' command`, which names the ACL user, so a `NOPERM` reaches an agent or an MCP
 * client as the command it names and the code, never the user; any other error line keeps the server's words.
 */
export function agentRefusalReason(error: Error): string {
  if (!error.message.startsWith("NOPERM")) return error.message;
  const command = /'([^']+)' command/.exec(error.message)?.[1];
  return command === undefined
    ? "the connection's ACL user may not access a key or channel it needs (NOPERM)."
    : `the connection's ACL user does not hold the '${command}' command it needs (NOPERM).`;
}

/**
 * How a server's reply to a refused credential begins.
 *
 * Measured 2026-10-04 through ioredis 5.11.1. On redis 8.10.2 and valkey 9.1.2 a wrong password, or an ACL user that
 * does not exist, is answered "WRONGPASS invalid username-password pair or user is disabled.", and no password against
 * `requirepass` is "NOAUTH Authentication required." Redis 5.0.14 has no ACL and answers a wrong `requirepass`
 * password "ERR invalid password", whose first word is the generic ERR, so the prefix is matched rather than the
 * code. A password sent to a server that requires none is not refused at all: ioredis warns and the connect succeeds.
 */
const REDIS_AUTH_REPLIES: readonly string[] = Object.freeze(["WRONGPASS ", "NOAUTH ", "ERR invalid password"]);

/**
 * A failed connect, as the package failure that names its reason (#1356).
 *
 * `cause` is the first `error` event ioredis emitted while connecting, or the `connect()` rejection when it emitted
 * none. The event is the one that says WHY: measured on ioredis 5.11.1, a wrong password, a refused port, an unknown
 * host and a certificate the chain check refuses all reject `connect()` with the same "Connection is closed.", and the
 * reason ("WRONGPASS ...", "connect ECONNREFUSED 127.0.0.1:6379", "getaddrinfo ENOTFOUND host", "self-signed
 * certificate in certificate chain") travels only on the event. Only its message is carried (the module's docblock).
 * None of the measured messages contains a credential; the host and port in a network one are the ones the user typed.
 */
export function connectFailure(cause: unknown, address?: RedisAddress): AuthenticationError | ConnectionError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const message =
    address?.kind === "sentinel"
      ? `Failed to connect to the Redis master ${JSON.stringify(address.masterName)} through its sentinels: ${reason}`
      : `Failed to connect to Redis: ${reason}`;
  if (isServerErrorReply(cause) && REDIS_AUTH_REPLIES.some((prefix) => reason.startsWith(prefix))) {
    return new AuthenticationError(message);
  }
  return new ConnectionError(message);
}

/** One open connection, and why it was closed when the server refused a reconnect's `SELECT` of its database. */
export interface RedisClientHold {
  readonly client: Redis;
  /** The sentence every command on the client fails with once the refusal closed it; undefined until then. */
  refusedDatabase: string | undefined;
  /** The master group a Sentinel connection's client asks its sentinels for (#2314); absent for a standalone one. */
  readonly sentinelMaster?: string;
}

/** How ioredis 5.11.1 begins the failure of a Sentinel connect that found no master to dial. */
const NO_MASTER_FOUND = "All sentinels are unreachable";

/**
 * How ioredis 5.11.1 ends the `sentinelError` event of a sentinel that answered but named no master for the group: a
 * plain error built from this sentence, the sentinel's nil reply printed as `null`, and never the reply itself.
 */
const NO_MASTER_NAMED = "successfully, but got an invalid reply: null";

/**
 * A command the driver or the server failed on `hold`'s client, worded as the editor words its own: `"Redis error: "`
 * and the message. A reset while the command waited is one such failure, since ioredis does not send it again
 * (`redisDriverOptions`). On a client closed because a reconnect's `SELECT` of its database was refused, every command
 * fails with "Connection is closed.", so the refusal is the error instead. On a Sentinel connection's client, a
 * reconnect that found no master fails a command with ioredis's "All sentinels are unreachable ...", also while the
 * sentinels answer and the master they name is down (measured live, redis 8.10.2), so the error names the master group
 * and keeps the driver's words as its last error rather than saying every sentinel is down.
 */
export function redisError(hold: RedisClientHold, cause: unknown): QueryError {
  const reason = cause instanceof Error ? cause.message : String(cause);
  if (hold.refusedDatabase !== undefined) return new QueryError(hold.refusedDatabase);
  if (hold.sentinelMaster !== undefined && reason.startsWith(NO_MASTER_FOUND)) {
    return new QueryError(
      `Redis error: the connection to the Redis master ${JSON.stringify(hold.sentinelMaster)} was lost and its sentinels named no reachable master. Last error: ${reason}`,
    );
  }
  return new QueryError(`Redis error: ${reason}`);
}

/** What one open is for: the database it is in, how a refusal naming the ACL user is worded, and its one command. */
export interface RedisOpen {
  /** The numbered database the connection is put in. */
  readonly db: number;
  /** An agent-mode handle's: a server refusal is worded by `agentRefusalReason`, never naming the ACL user. */
  readonly agentProfile: boolean;
  /** The agent's one-command connection, closed after its command (`redisDriverOptions`'s `commandTimeoutMs`). */
  readonly oneCommand: boolean;
}

/** The driver's `command` field on an error event: the command the reply answered, read by its name only. */
function answeredCommand(error: Error): unknown {
  return (error as Error & { readonly command?: { readonly name?: unknown } }).command?.name;
}

/**
 * Opens one connection in `open.db` within `call`, or throws the package failure that says why it could not.
 *
 * THE WAITS ARE THIS CALL'S. The connect waits what `call` has left, read when the connection is made, or the open's
 * connect wait (`call.connectWaitMs`) where it is shorter, never the `connectTimeoutMs` an earlier call's open read into
 * `options`: the session's connection opened again in a later call and each agent command's own connection take their
 * own call's time. A call with no time left, or already stopped,
 * dials nothing. The connect and the `SELECT` end when the call's signal aborts, and the client is closed then.
 *
 * Every connection carries an `error` listener before it dials. While connecting, the first event is kept: it is the
 * reason a connect failed (`connectFailure`). After the connect, an event is not thrown and not logged; a command in
 * flight fails with it through the driver. The one event acted on is a `SELECT` the server refused on a reconnect:
 * ioredis sends the `db` option's `SELECT` itself on each connection, a refusal of it is only an event, and the
 * connection would go on in database 0, so the client is closed at once and every command on it then fails with the
 * refusal (`redisError`), for good when the server's ACL or database count changed in between, or for a while (a busy
 * script, a full client table). The session opens its connection again in its next call.
 *
 * A database other than 0 is selected once the connect resolves, and a refusal of it is the server's words; a `SELECT`
 * the driver failed without a reply (one it could not read, a closed connection) is a connect that failed.
 *
 * A Sentinel connection's sentinels are heard while connecting too: ioredis reports a sentinel that answered without a
 * master for the group only as a `sentinelError` event and then fails the connect as if every sentinel were
 * unreachable, so when every listed sentinel answered that way the failure says no listed sentinel names a master for
 * the group, which is a Master name no sentinel monitors.
 *
 * ioredis reports a one-command connection ready once its client-info commands settle, even when its sign-in timed out
 * and closed it in the same turn, so a one-command connection that failed while connecting is refused here, before
 * anything is sent on it: a timed-out sign-in as the call's deadline, anything else as the connect's failure.
 */
export async function openRedisClient(
  driver: RedisDriver,
  options: RedisConnectionOptions,
  open: RedisOpen,
  call: CallTime,
): Promise<RedisClientHold> {
  const leftMs = callTimeMs(call.deadline, call.now);
  if (call.signal.aborted || leftMs === 0) throw stoppedError(call, "connect");
  const waitMs = call.connectWaitMs === undefined ? leftMs : Math.min(call.connectWaitMs, leftMs);
  const client = driver(
    redisDriverOptions({ ...options, connectTimeoutMs: waitMs }, open.db, open.oneCommand ? waitMs : undefined),
  );
  const hold: RedisClientHold = {
    client,
    refusedDatabase: undefined,
    ...(options.address.kind === "sentinel" ? { sentinelMaster: options.address.masterName } : {}),
  };
  const word = (error: Error): string => (open.agentProfile ? agentRefusalReason(error) : error.message);
  let connecting = true;
  let firstError: Error | undefined;
  client.on("error", (error: Error) => {
    if (connecting) {
      firstError ??= error;
      return;
    }
    if (isServerErrorReply(error) && answeredCommand(error) === "select") {
      hold.refusedDatabase = `Redis refused database ${open.db} after a reconnect: ${word(error)}`;
      client.disconnect();
    }
  });
  let unnamed = 0;
  if (options.address.kind === "sentinel") {
    client.on("sentinelError", (error: Error) => {
      if (connecting && error.message.endsWith(NO_MASTER_NAMED)) unnamed += 1;
    });
  }
  const failed = (cause: unknown): AuthenticationError | ConnectionError => {
    const { address } = options;
    if (address.kind === "sentinel" && unnamed === address.nodes.length) {
      const group = JSON.stringify(address.masterName);
      return new ConnectionError(
        `Failed to connect to the Redis master ${group} through its sentinels: no listed sentinel names a master for the group ${group}.`,
      );
    }
    return connectFailure(cause, address);
  };
  const close = (): void => client.disconnect();
  try {
    await within(
      call,
      "connect",
      () =>
        client
          .connect()
          .catch((error: unknown) => {
            throw failed(firstError ?? error);
          })
          .finally(() => {
            connecting = false;
          }),
      close,
    );
    if (open.oneCommand && firstError !== undefined) {
      throw firstError.message === REDIS_COMMAND_TIMED_OUT ? deadlineError("connect") : failed(firstError);
    }
    if (open.db !== 0) {
      await within(
        call,
        "connect",
        () =>
          client.select(open.db).catch((error: unknown) => {
            if (!isServerErrorReply(error)) throw connectFailure(error, options.address);
            throw new QueryError(`Redis refused database ${open.db}: ${word(error)}`);
          }),
        close,
      );
    }
    return hold;
  } catch (error) {
    close();
    throw error;
  }
}
