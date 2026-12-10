/**
 * The ioredis options a connection is handed (src/client.ts, `redisDriverOptions`), beside the connection's own
 * fields that connection-options.test.ts holds: the driver's settings every connection takes, the database a session's
 * connection reconnects into, and the one-command connection that never opens a second. Then the open of a connection
 * (`openRedisClient`, through the session's open where the legacy provider's `connect()` was the subject), with the
 * legacy provider suite's "connect / disconnect" titles over the stand-in driver (tests/helpers/fake-ioredis.ts), and
 * the waits each call bounds by its own time.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "bun:test";
import { connectFailure, openRedisClient, redisDriverOptions, redisError } from "../../src/client";
import { buildRedisConnectionOptions, type RedisConnectionOptions } from "../../src/connection-options";
import {
  AuthenticationError,
  ConnectionError,
  QueryError,
  CancelledError,
  TimeoutError,
  toThrown,
} from "../../src/kinds";
import { closeRedisSession, executeRedis, openRedisSession, type RedisSession } from "../../src/session";
import { redisProviderImpl } from "../../src/provider";
import { answerRows } from "../helpers/answer-rows";
import { EDITOR, fakeCall, openContext } from "../helpers/served";
import { testCall } from "../helpers/call";
import { carries } from "../helpers/carried-text";
import { redisInput, type RedisOverrides } from "../helpers/connection";
import { FakeRedisServer, replyError } from "../helpers/fake-ioredis";

describe("the options every connection is handed", () => {
  test("the session's connection opens on its first command, reconnects into its database and resends nothing", () => {
    const options = buildRedisConnectionOptions(redisInput({ database: "4" }));
    expect(redisDriverOptions(options, 4)).toEqual({
      host: "localhost",
      port: 6379,
      connectTimeout: 10_000,
      // Nothing is dialled until the client's own connect, so a refusal of the options never left a socket open.
      lazyConnect: true,
      // ioredis's cluster READONLY mode, not the connection's read-only field: a replica serves a read itself.
      readOnly: true,
      // An integer reply as its digits: INCR on 9223372036854775806 was rounded as a JS number without it.
      stringNumbers: true,
      // A command written to a connection that then closed may have run, so it is not sent again on the next one.
      autoResendUnfulfilledCommands: false,
      db: 4,
    });
  });

  test("a one-command connection takes the time left as every command's timeout, and never a second connection", () => {
    const options = buildRedisConnectionOptions(redisInput({ database: "4" }));
    const handed = redisDriverOptions(options, 4, 2_500) as Record<string, unknown>;
    expect(handed).toMatchObject({ commandTimeout: 2_500, maxRetriesPerRequest: 0, enableOfflineQueue: false });
    expect((handed.retryStrategy as () => unknown)()).toBeNull();
    // It selects its database itself, once, so it is handed no `db` to reconnect into.
    expect("db" in handed).toBe(false);
  });

  test("the agent read-only profile's connection sends no ready check, and no other connection omits it", () => {
    const profile = buildRedisConnectionOptions(redisInput({ readOnlyProfile: true }));
    expect(redisDriverOptions(profile, 0).enableReadyCheck).toBe(false);
    const editor = buildRedisConnectionOptions(redisInput());
    expect("enableReadyCheck" in redisDriverOptions(editor, 0)).toBe(false);
  });

  test("the password travels only when the connection sets one", () => {
    expect("password" in redisDriverOptions(buildRedisConnectionOptions(redisInput()), 0)).toBe(false);
    expect("password" in redisDriverOptions(buildRedisConnectionOptions(redisInput({ password: "" })), 0)).toBe(false);
  });
});

/** A Sentinel connection's options with `overrides`: the master group `mymaster` asked of two sentinels. */
function sentinelOptions(overrides: RedisOverrides = {}): RedisConnectionOptions {
  return buildRedisConnectionOptions(
    redisInput({
      host: undefined,
      port: undefined,
      topology: "sentinel",
      masterName: "mymaster",
      sentinelNodes: "sentinel-0:26379,[fd00::7]:26380",
      ...overrides,
    }),
  );
}

describe("the options a Sentinel connection is handed (#2314)", () => {
  test("the driver asks the listed sentinels for the master, never adds a sentinel they report, and dials no host of its own", () => {
    const handed = redisDriverOptions(sentinelOptions(), 0) as Record<string, unknown>;
    expect(handed).toMatchObject({
      sentinels: [
        { host: "sentinel-0", port: 26379 },
        { host: "fd00::7", port: 26380 },
      ],
      name: "mymaster",
      role: "master",
      // ioredis's default adds every sentinel a sentinel reports, so the sentinels' password would reach a host the
      // connection never listed.
      updateSentinels: false,
      db: 0,
      lazyConnect: true,
    });
    expect("host" in handed).toBe(false);
    expect("port" in handed).toBe(false);
    // One pass over the list: every sentinel down is the connect's failure, never a retry for ever.
    expect((handed.sentinelRetryStrategy as (attempt: number) => unknown)(1)).toBeNull();
  });

  test("each listed sentinel's dial and answer and the master's dial share the connect's wait, so a dead sentinel never holds the next", () => {
    // Two sentinels and the master: five shares of the 10 s wait, one for each sentinel's dial, one for each
    // sentinel's answer and one for the master's dial, so a whole pass over the list ends within the wait.
    const handed = redisDriverOptions({ ...sentinelOptions(), connectTimeoutMs: 10_000 }, 0) as Record<string, unknown>;
    expect(handed).toMatchObject({ connectTimeout: 2000, sentinelCommandTimeout: 2000 });
    const sixteen = Array.from({ length: 16 }, (_, index) => `sentinel-${index}:26379`).join(",");
    const crowded = redisDriverOptions(
      { ...sentinelOptions({ sentinelNodes: sixteen }), connectTimeoutMs: 1000 },
      0,
    ) as Record<string, unknown>;
    expect(crowded).toMatchObject({ connectTimeout: 30, sentinelCommandTimeout: 30 });
    // A wait shorter than the shares still gives every dial a millisecond, never a zero ioredis reads as no timeout.
    const tight = redisDriverOptions({ ...sentinelOptions(), connectTimeoutMs: 3 }, 0) as Record<string, unknown>;
    expect(tight).toMatchObject({ connectTimeout: 1, sentinelCommandTimeout: 1 });
  });

  test("a standalone connection's dial keeps the whole wait and sets no sentinel timeout", () => {
    const handed = redisDriverOptions({ ...buildRedisConnectionOptions(redisInput()), connectTimeoutMs: 10_000 }, 0);
    expect(handed.connectTimeout).toBe(10_000);
    expect("sentinelCommandTimeout" in handed).toBe(false);
  });

  test("the sentinels' credentials are their own: none is sent where none is set, and the master's never", () => {
    const password = randomUUID();
    const sentinelPassword = randomUUID();
    const user = "app";
    const sentinelUser = "watcher";
    const own = redisDriverOptions(sentinelOptions({ user, password, sentinelUser, sentinelPassword }), 0) as Record<
      string,
      unknown
    >;
    expect(own).toMatchObject({ username: user, password, sentinelUsername: sentinelUser, sentinelPassword });
    const none = redisDriverOptions(sentinelOptions({ user, password }), 0) as Record<string, unknown>;
    expect("sentinelUsername" in none).toBe(false);
    expect("sentinelPassword" in none).toBe(false);
    expect(none.password).toBe(password);
  });

  test("the one TLS panel covers both hops, the sentinels and the master, and with TLS off neither", () => {
    const handed = redisDriverOptions(sentinelOptions({ ssl: { mode: "verify-full" } }), 0) as Record<string, unknown>;
    expect(handed).toMatchObject({
      tls: { rejectUnauthorized: true },
      sentinelTLS: { rejectUnauthorized: true },
      // ioredis dials the master in plaintext without it, whatever `tls` says.
      enableTLSForSentinelMode: true,
    });
    for (const off of [sentinelOptions(), sentinelOptions({ ssl: { mode: "disable" } })]) {
      const plain = redisDriverOptions(off, 0) as Record<string, unknown>;
      for (const option of ["tls", "sentinelTLS", "enableTLSForSentinelMode"]) expect(option in plain).toBe(false);
    }
  });

  test("a one-command Sentinel connection keeps its one connection and its one pass over the sentinels", () => {
    const handed = redisDriverOptions(sentinelOptions(), 0, 2_500) as Record<string, unknown>;
    expect(handed).toMatchObject({ commandTimeout: 2_500, maxRetriesPerRequest: 0, enableOfflineQueue: false });
    expect((handed.retryStrategy as () => unknown)()).toBeNull();
    expect((handed.sentinelRetryStrategy as (attempt: number) => unknown)(1)).toBeNull();
  });

  test("a failed Sentinel connect names the master group asked for, and carries only the driver's message", () => {
    const error = connectFailure(
      new Error(
        "All sentinels are unreachable and retry is disabled. Last error: connect ECONNREFUSED 127.0.0.1:26379",
      ),
      sentinelOptions().address,
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(
      'Failed to connect to the Redis master "mymaster" through its sentinels: All sentinels are unreachable and retry is disabled. Last error: connect ECONNREFUSED 127.0.0.1:26379',
    );
    expect(connectFailure(new Error("connect ECONNREFUSED"), optionsOf().address).message).toBe(
      "Failed to connect to Redis: connect ECONNREFUSED",
    );
  });
});

let server: FakeRedisServer;

beforeEach(() => {
  server = new FakeRedisServer();
});

/** The options of an open with `overrides`, as the record reads them from the open's context. */
function optionsOf(overrides: RedisOverrides = {}): RedisConnectionOptions {
  return buildRedisConnectionOptions(redisInput(overrides));
}

/** A session opened on the fake server with `overrides`, within a call of ten seconds. */
function openSession(overrides: RedisOverrides = {}): Promise<RedisSession> {
  return openRedisSession(server.driver, optionsOf(overrides), false, testCall());
}

/** Why opening a session with `overrides` failed; a resolved open is a fault of the test. */
async function refusedOpen(overrides: RedisOverrides = {}): Promise<Error> {
  return openSession(overrides).then(
    () => new Error("the open resolved"),
    (error: Error) => error,
  );
}

describe("connect / disconnect", () => {
  test("connect succeeds and marks provider as connected", async () => {
    const session = await openSession();
    expect(session.hold.client.status).toBe("ready");
    expect(session.closed).toBe(false);
  });

  test("disconnect succeeds and marks provider as disconnected", async () => {
    const session = await openSession();
    await closeRedisSession(session);
    expect(session.closed).toBe(true);
    expect(server.clients).toEqual([{ database: 0, disconnected: true }]);
  });

  test("sends READONLY after connecting, so a cluster replica serves reads instead of redirecting them (#2031)", async () => {
    await openSession();
    expect(server.calls).toEqual(expect.arrayContaining([{ command: "READONLY", args: [] }]));
  });

  test("a non-cluster server's refusal of READONLY does not fail the connect (#2031)", async () => {
    server.readonlyRefusal = "ERR This instance has cluster support disabled";
    const session = await openSession();
    expect(session.hold.client.status).toBe("ready");
  });

  // `readOnly` is ioredis's OWN option (#2031): unlike a one-shot call after the connect, the driver resends
  // `READONLY` on every `ready` event, so a reconnect after a dropped socket or an actual cluster failover keeps the
  // connection read-only instead of silently reverting.
  test("asks ioredis for the readOnly option, so READONLY survives a reconnect (#2031)", async () => {
    await openSession();
    expect(server.options.at(-1)).toMatchObject({ readOnly: true });
  });

  // A command written to a connection that then closed may already have run on the server: ioredis's default sends it
  // again on the next connection, so an INCR the user ran once could run twice. With the option off, the patched
  // driver fails it with "Connection is closed." instead.
  test("asks ioredis not to send a command in flight again on the next connection", async () => {
    const session = await openSession();
    await openRedisClient(server.driver, session.options, { db: 1, agentProfile: false, oneCommand: true }, testCall());
    expect(server.options).toHaveLength(2);
    for (const options of server.options) expect(options).toMatchObject({ autoResendUnfulfilledCommands: false });
  });

  // ioredis records with a command queued while it reconnects the database the client is in, and resets that to its
  // `db` option on every connection, so a connection that reconnects is given its database there: a command queued
  // after the next connection opens and before it is ready then runs in that database, never in database 0.
  test("gives each connection that reconnects its database as ioredis's db option", async () => {
    const session = await openSession({ database: "2" });
    await openRedisClient(
      server.driver,
      session.options,
      { db: 3, agentProfile: false, oneCommand: false },
      testCall(),
    );
    expect(server.options.map((options) => options.db)).toEqual([2, 3]);
  });

  /*
   * A DATABASE THE SERVER DOES NOT HAVE IS REFUSED, NOT READ AS 0 (#1095).
   *
   * Measured 2026-09-24 on redis 8.10.0 through ioredis 5.11.1 with the database handed over as the `db` option:
   * `connect()` resolved, "ERR DB index is out of range" arrived only as an unhandled `error` event, and every later
   * command ran in database 0.
   */
  test("a session database the server does not have fails the connect in the server's words", async () => {
    const error = await refusedOpen({ database: "99" });
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Redis refused database 99: ERR DB index is out of range");
    // Nothing was left open in database 0 to be read from by accident.
    expect(server.clients.every((client) => client.disconnected)).toBe(true);
  });

  // ioredis rejects a command whose reply its parser could not read with the parser's own RangeError, suffixed
  // ". Please report this." On the SELECT of the open that is a failed connect, named as one, never the driver's
  // untyped error.
  test("a SELECT whose reply the driver could not read fails the connect as a ConnectionError naming it", async () => {
    server.selectFailure = new RangeError("Invalid array length. Please report this.");
    const error = await refusedOpen({ database: "1" });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe("Failed to connect to Redis: Invalid array length. Please report this.");
    expect(server.clients.every((client) => client.disconnected)).toBe(true);
  });

  test("a session database the server has is the one the connection is in", async () => {
    await openSession({ database: "2" });
    expect(server.clients.map((client) => client.database)).toEqual([2]);
  });

  /*
   * THE REASON A CONNECT FAILED IS THE DRIVER'S FIRST `error` EVENT (#1356).
   *
   * ioredis rejects `connect()` with "Connection is closed." whatever went wrong and emits the reason as an `error`
   * event; with no listener that reason reached only the server log, as "[ioredis] Unhandled error event". Each event
   * below is one measured on 2026-10-04 through ioredis 5.11.1 against redis 8.10.2 and valkey 9.1.2.
   */
  describe("a refused connect names its reason", () => {
    const refusal = (events: Error[], overrides: RedisOverrides = {}): Promise<Error> => {
      server.connectFailure = events;
      return refusedOpen(overrides);
    };

    const networkError = (message: string, code: string): Error => Object.assign(new Error(message), { code });

    /**
     * A refused `AUTH` reply as ioredis 5.11.1 emits it: `DataHandler` sets `command` to the command the reply
     * answered, so the password the connection signed in with rides on the error object.
     */
    const authReply = (message: string, password: string): Error =>
      Object.assign(replyError(message), { command: { name: "auth", args: [password] } });

    test("a wrong password is an AuthenticationError in the server's words, and not retryable", async () => {
      const password = randomUUID();
      const error = await refusal(
        [authReply("WRONGPASS invalid username-password pair or user is disabled.", password)],
        { password },
      );
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as AuthenticationError).kind).toBe("authentication");
      expect(error.message).toBe(
        "Failed to connect to Redis: WRONGPASS invalid username-password pair or user is disabled.",
      );
      // The driver's error, and with it the AUTH command, is carried nowhere: not by the package's failure, and not by
      // the provider error the record throws.
      expect(error.cause).toBeUndefined();
      expect(carries(error, password)).toBe(false);
      expect(carries(toThrown(error), password)).toBe(false);
    });

    // Measured on redis 5.0.14 with `--requirepass`: no ACL, and the refusal's first word is ERR.
    test("a wrong password on a server without ACLs (Redis 5) is an AuthenticationError too", async () => {
      const password = randomUUID();
      const error = await refusal([authReply("ERR invalid password", password)], { password });
      expect(error).toBeInstanceOf(AuthenticationError);
      expect(error.message).toBe("Failed to connect to Redis: ERR invalid password");
      expect(carries(toThrown(error), password)).toBe(false);
    });

    // Measured: a connect that never answers emits "connect ETIMEDOUT" with code ETIMEDOUT.
    test("a connect timeout is a ConnectionError, retryable", async () => {
      const error = await refusal([networkError("connect ETIMEDOUT", "ETIMEDOUT")]);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: connect ETIMEDOUT");
    });

    test("no password against a server that requires one is an AuthenticationError", async () => {
      const error = await refusal([replyError("NOAUTH Authentication required.")]);
      expect(error).toBeInstanceOf(AuthenticationError);
      expect(error.message).toBe("Failed to connect to Redis: NOAUTH Authentication required.");
    });

    test("a refused port is a ConnectionError naming the address", async () => {
      const error = await refusal([networkError("connect ECONNREFUSED 127.0.0.1:40009", "ECONNREFUSED")]);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: connect ECONNREFUSED 127.0.0.1:40009");
    });

    test("an unknown host is a ConnectionError naming the host", async () => {
      const error = await refusal([networkError("getaddrinfo ENOTFOUND nonexistent.invalid", "ENOTFOUND")]);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: getaddrinfo ENOTFOUND nonexistent.invalid");
    });

    test("a certificate the chain check refuses is a ConnectionError with the TLS reason", async () => {
      const error = await refusal(
        [networkError("self-signed certificate in certificate chain", "SELF_SIGNED_CERT_IN_CHAIN")],
        { ssl: { mode: "verify-full" } },
      );
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: self-signed certificate in certificate chain");
    });

    test("a server error reply that is not about credentials stays a ConnectionError", async () => {
      const error = await refusal([replyError("LOADING Redis is loading the dataset in memory")]);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: LOADING Redis is loading the dataset in memory");
    });

    test("the FIRST event is the reason, not a later one", async () => {
      const error = await refusal([
        replyError("WRONGPASS invalid username-password pair or user is disabled."),
        networkError("connect ECONNREFUSED 127.0.0.1:6379", "ECONNREFUSED"),
      ]);
      expect(error).toBeInstanceOf(AuthenticationError);
    });

    // Measured: a plaintext client on a TLS-only port has its socket closed with no event at all.
    test("with no event the driver's own sentence is all there is", async () => {
      const error = await refusal([]);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error.message).toBe("Failed to connect to Redis: Connection is closed.");
    });

    test("every connection carries an error listener, so no event is left unhandled", async () => {
      await openSession();
      expect(server.errorListeners).toHaveLength(1);
      expect(server.errorListeners[0]).toHaveLength(1);
    });

    // The legacy provider logged such an event as a warning; the package writes no log line (answer change A3), so a
    // command in flight fails with the event through the driver, and nothing of the event leaves otherwise.
    test("an event after the connect is not thrown, closes nothing and carries nothing outward", async () => {
      const password = randomUUID();
      const session = await openSession({ password });
      const late = Object.assign(replyError("NOAUTH Authentication required."), {
        command: { name: "auth", args: [password] },
      });
      expect(() => server.errorListeners[0][0](late)).not.toThrow();
      expect(server.clients).toEqual([{ database: 0, disconnected: false }]);
      const answer = await executeRedis(session, "GET k", testCall());
      expect(carries(answer, password)).toBe(false);
      expect((await answerRows(answer)).rows).toEqual([{ result: "hello-world" }]);
    });
  });
});

describe("an open handed a statement timeout", () => {
  const record = () => redisProviderImpl({ driver: server.driver, now: () => 0 });
  const connection = { host: "localhost", port: 6379 };

  test("an open handed a statement timeout dials with it as its connect timeout, never past the deadline, and a sign-in slower than it still opens", async () => {
    const statementTimeoutMs = 1_000 + Math.floor(Math.random() * 30_000);
    const handed = await record().open({ ...openContext(connection, EDITOR, fakeCall(70_000)), statementTimeoutMs });
    expect(server.options[0].connectTimeout).toBe(statementTimeoutMs);
    await record().close(handed.handle, fakeCall());

    // Longer than the time left: the time left.
    const longer = await record().open({
      ...openContext(connection, EDITOR, fakeCall(70_000)),
      statementTimeoutMs: 90_000,
    });
    expect(server.options[1].connectTimeout).toBe(70_000);
    await record().close(longer.handle, fakeCall());

    // Handed none: the time left, as before.
    const plain = await record().open(openContext(connection, EDITOR, fakeCall(70_000)));
    expect(server.options[2].connectTimeout).toBe(70_000);
    await record().close(plain.handle, fakeCall());

    // The bound is ioredis's dial and TLS bound only, as legacy's was: a sign-in that answers after it still opens.
    server.connectGate = new Promise((resolve) => setTimeout(resolve, 20));
    const slow = await record().open({ ...openContext(connection, EDITOR, fakeCall(70_000)), statementTimeoutMs: 1 });
    expect(slow.handle.session.closed).toBe(false);
    await record().close(slow.handle, fakeCall());
  });
});

describe("the waits are each call's own", () => {
  test("a connection a later call opens again waits that call's time left, never the open's", async () => {
    const session = await openRedisSession(server.driver, optionsOf({ database: "1" }), false, testCall());
    expect(server.options[0].connectTimeout).toBe(10_000);
    // The server refuses the reconnect's SELECT, so the package closes the client; the next call opens it again.
    server.errorListeners[0][0](
      Object.assign(replyError("ERR DB index is out of range"), { command: { name: "select", args: ["1"] } }),
    );
    const later = testCall({ deadline: 9_000, now: () => 7_000 });
    await executeRedis(session, "GET k", later);
    expect(server.options).toHaveLength(2);
    expect(server.options[1].connectTimeout).toBe(2_000);
  });

  test("a one-command connection waits its own call's time left, for its connect and its command", async () => {
    const options = optionsOf();
    expect(options.connectTimeoutMs).toBe(10_000);
    const call = testCall({ deadline: 2_000, now: () => 500 });
    await openRedisClient(server.driver, options, { db: 0, agentProfile: false, oneCommand: true }, call);
    expect(server.options[0]).toMatchObject({ connectTimeout: 1_500, commandTimeout: 1_500 });
  });

  test("a call with no time left, or already stopped, dials nothing", async () => {
    const options = optionsOf();
    const open = { db: 0, agentProfile: false, oneCommand: false } as const;
    const late = testCall({ deadline: 5_000, now: () => 5_000 });
    const timedOut = await openRedisClient(server.driver, options, open, late).catch((error: Error) => error);
    expect(timedOut).toBeInstanceOf(TimeoutError);
    expect((timedOut as Error).message).toBe(
      "The call reached its deadline before Redis was connected, so nothing was sent.",
    );
    const stopped = testCall();
    stopped.controller.abort();
    const cancelled = await openRedisClient(server.driver, options, open, stopped).catch((error: Error) => error);
    expect(cancelled).toBeInstanceOf(CancelledError);
    expect(server.options).toEqual([]);
  });

  test("a connect the call stops ends there, closing its client", async () => {
    let release = (): void => undefined;
    server.connectGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = testCall();
    const opening = openRedisClient(
      server.driver,
      optionsOf(),
      { db: 0, agentProfile: false, oneCommand: false },
      call,
    ).catch((error: Error) => error);
    call.controller.abort(new DOMException("The call reached its deadline.", "TimeoutError"));
    const error = await opening;
    release();
    expect(error).toBeInstanceOf(TimeoutError);
    expect(server.clients).toEqual([{ database: 0, disconnected: true }]);
  });

  // ioredis reports a one-command connection ready once its client-info commands settle, even when its sign-in timed
  // out and closed it in the same turn.
  test("a one-command connection whose sign-in failed is refused before anything is sent on it", async () => {
    const open = { db: 0, agentProfile: false, oneCommand: true } as const;
    server.connectEvents = [new Error("Command timed out")];
    const timedOut = await openRedisClient(server.driver, optionsOf(), open, testCall()).catch((error: Error) => error);
    expect(timedOut).toBeInstanceOf(TimeoutError);
    server.connectEvents = [replyError("NOAUTH Authentication required.")];
    const refused = await openRedisClient(server.driver, optionsOf(), open, testCall()).catch((error: Error) => error);
    expect(refused).toBeInstanceOf(AuthenticationError);
    expect(server.clients.every((client) => client.disconnected)).toBe(true);
    expect(server.calls.filter((call) => call.command !== "READONLY")).toEqual([]);
  });
});

describe("a Sentinel session's lost master (#2314)", () => {
  // Measured live on redis 8.10.2 (one master, one replica, three Sentinels): with the master stopped and the
  // Sentinels up, the session's call failed with ioredis's bare "All sentinels are unreachable and retry is disabled."
  test("a reconnect that found no master is worded by the master group, the driver's reason kept as its last error", async () => {
    const session = await openRedisSession(server.driver, sentinelOptions(), false, testCall());
    const lost = redisError(session.hold, new Error("All sentinels are unreachable and retry is disabled."));
    expect(lost).toBeInstanceOf(QueryError);
    expect(lost.message).toBe(
      'Redis error: the connection to the Redis master "mymaster" was lost and its sentinels named no reachable master. Last error: All sentinels are unreachable and retry is disabled.',
    );
    // Any other failure on the same session keeps the editor's own wording.
    expect(redisError(session.hold, new Error("Connection is closed.")).message).toBe(
      "Redis error: Connection is closed.",
    );
  });

  test("a standalone session's failure keeps its words, whatever the driver says", async () => {
    const session = await openSession();
    expect(redisError(session.hold, new Error("All sentinels are unreachable and retry is disabled.")).message).toBe(
      "Redis error: All sentinels are unreachable and retry is disabled.",
    );
  });
});
