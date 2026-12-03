/**
 * The package's ioredis client: the options a connection is handed, and the driver it is made by.
 *
 * Only this module and wire.ts import ioredis, and only wire.ts value-imports it, so the driver loads with the driver
 * chunk on the first open and never with the package's entry (the build's checks, build-steps.mjs). The driver is a
 * parameter (`RedisDriver`), the ioredis constructor wire.ts hands, so a test hands a stand-in instead of replacing a
 * module.
 */
import type Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import type { RedisConnectionOptions } from "./connection-options";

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
    host: options.host,
    port: options.port,
    ...(options.username === undefined ? {} : { username: options.username }),
    ...(options.password === undefined ? {} : { password: options.password }),
    connectTimeout: options.connectTimeoutMs,
    lazyConnect: true,
    readOnly: true,
    stringNumbers: true,
    autoResendUnfulfilledCommands: false,
    ...(options.readOnlyProfile ? { enableReadyCheck: false } : {}),
    ...(options.tls === undefined ? {} : { tls: options.tls }),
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
