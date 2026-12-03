/**
 * What an open's context becomes before any socket opens (src/connection-options.ts), and the ioredis options a
 * session's connection is handed from it (src/client.ts, `redisDriverOptions`): the host, the port, the ACL user, the
 * numbered database, the SSL / TLS panel and, through an SSH tunnel, the far end's name the certificate is checked
 * against, each refused by name before anything is dialled when it cannot be used.
 *
 * The describes "the ACL user handed to ioredis" and "the TLS options handed to ioredis" are the legacy provider
 * suite's (tests/integration/db/redis-provider.test.ts in Studio's tree at ee6a8a52f), their titles kept: legacy read
 * the options its stood-in ioredis constructor was handed at connect, and these read what `redisDriverOptions` hands
 * the driver, the same object. Every password, key and certificate text is made at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { redisDriverOptions } from "../../src/client";
import { buildRedisConnectionOptions } from "../../src/connection-options";
import { DatabaseConfigError, TimeoutError } from "../../src/kinds";
import { type RedisOverrides, redisInput, TEN_SECONDS } from "../helpers/connection";

/** The ioredis options of the session's connection an open with `overrides` would hand the driver. */
function handed(overrides: RedisOverrides = {}): Record<string, unknown> {
  const options = buildRedisConnectionOptions(redisInput(overrides));
  return redisDriverOptions(options, options.database) as Record<string, unknown>;
}

/** The error building the options of `overrides` threw. */
function refusal(overrides: RedisOverrides): Error {
  try {
    buildRedisConnectionOptions(redisInput(overrides));
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the options to be refused");
}

describe("the ACL user handed to ioredis", () => {
  // Measured 2026-08-26 against `redis:latest` with `probe` defined as `on >(a password) ~* +@all -info`: without
  // `username` in the options, `ACL WHOAMI` answers `default` and INFO succeeds - the app authenticated as a principal
  // the user never chose. With it, WHOAMI answers `probe`.
  test("the connection's user travels as ioredis's username", () => {
    const password = randomUUID();
    expect(handed({ user: "probe", password })).toMatchObject({ username: "probe", password });
  });

  // A `requirepass`-only server has no ACL users to name, and ioredis authenticates as `default` only when `username`
  // is absent. So an empty field must stay empty.
  test("no username is sent when the connection names no user", () => {
    expect(handed({ user: undefined, password: randomUUID() }).username).toBeUndefined();
  });

  test("an empty user string is sent as no username at all", () => {
    expect(handed({ user: "", password: randomUUID() }).username).toBeUndefined();
  });
});

describe("the TLS options handed to ioredis", () => {
  test("carries no tls option when the connection names no SSL config", () => {
    expect("tls" in handed()).toBe(false);
  });

  test("carries no tls option in mode disable", () => {
    expect("tls" in handed({ ssl: { mode: "disable" } })).toBe(false);
  });

  test("mode require encrypts without checking the chain", () => {
    expect(handed({ ssl: { mode: "require" } }).tls).toEqual({ rejectUnauthorized: false });
  });

  // D26: verification without a pasted CA, for a managed endpoint whose certificate a public root already signs.
  test("mode verify-system verifies against the runtime trust store, with no ca option", () => {
    expect(handed({ ssl: { mode: "verify-system" } }).tls).toEqual({ rejectUnauthorized: true });
  });

  test("mode verify-ca and verify-full check the chain", () => {
    expect(handed({ ssl: { mode: "verify-ca" } })).toMatchObject({ tls: { rejectUnauthorized: true } });
    expect(handed({ ssl: { mode: "verify-full" } })).toMatchObject({ tls: { rejectUnauthorized: true } });
  });

  test("an explicit rejectUnauthorized wins over the mode", () => {
    expect(handed({ ssl: { mode: "verify-full", rejectUnauthorized: false } }).tls).toEqual({
      rejectUnauthorized: false,
    });
  });

  test("the CA and client certificate bundle reaches the driver under Node's own names", () => {
    const ca = `-----BEGIN CERTIFICATE-----${randomUUID()}-----END CERTIFICATE-----`;
    const clientCert = `-----BEGIN CERTIFICATE-----${randomUUID()}-----END CERTIFICATE-----`;
    // Not a PEM header: the assertion is about which option name carries the value, not what it looks like.
    const clientKey = randomUUID();
    expect(handed({ ssl: { mode: "verify-full", caCert: ca, clientCert, clientKey } }).tls).toEqual({
      rejectUnauthorized: true,
      ca,
      cert: clientCert,
      key: clientKey,
    });
  });
});

describe("the open's context, read before any socket", () => {
  test("a connection without a host is refused before any socket", () => {
    for (const host of [undefined, ""]) {
      const error = refusal({ host });
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe("Redis host is required");
    }
  });

  test("the port is 6379 where the connection names none, and the one it names otherwise", () => {
    expect(handed({ port: undefined })).toMatchObject({ host: "localhost", port: 6379 });
    expect(handed({ host: "cache.internal", port: 6380 })).toMatchObject({ host: "cache.internal", port: 6380 });
  });

  test("the database is a number or the open is refused before any socket", () => {
    expect(buildRedisConnectionOptions(redisInput({ database: undefined })).database).toBe(0);
    expect(buildRedisConnectionOptions(redisInput({ database: "" })).database).toBe(0);
    expect(buildRedisConnectionOptions(redisInput({ database: "3" })).database).toBe(3);
    expect(handed({ database: "3" }).db).toBe(3);
    // The form's Database field is free text, and `parseInt("testdb")` is NaN, which ioredis read as no database at
    // all and connected to database 0 without a word.
    for (const database of ["testdb", "-1", "1.5", " 2", "0x1"]) {
      const error = refusal({ database });
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe(`A Redis database is a number, received ${JSON.stringify(database)}`);
    }
  });

  test("a field of the wrong type is refused by its name, and its value is never repeated", () => {
    const password = randomUUID();
    const cases: readonly [RedisOverrides, string][] = [
      [{ host: 6379 }, "The connection's host must be a string; nothing was sent."],
      [{ port: "six" }, "Invalid port"],
      [{ user: ["probe"] }, "The connection's user must be a string; nothing was sent."],
      [{ password: 42 }, "The connection's password must be a string; nothing was sent."],
      [{ database: 3 }, "The connection's database must be a string; nothing was sent."],
    ];
    for (const [overrides, message] of cases) {
      const error = refusal({ ...overrides, ...(overrides.password === undefined ? { password } : {}) });
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message.startsWith(message)).toBe(true);
      expect(error.message).not.toContain(password);
    }
  });

  test("through an SSH tunnel the TLS options check the far end's name, and directly nothing is added", () => {
    const tunnelled = buildRedisConnectionOptions(
      redisInput({
        host: "127.0.0.1",
        port: 41_001,
        ssl: { mode: "verify-full" },
        tunnelFarEnd: farEnd("db.far.test"),
      }),
    );
    // The local forward is dialled, and the far end's name is the one the certificate is checked against.
    expect(tunnelled).toMatchObject({ host: "127.0.0.1", port: 41_001 });
    expect(tunnelled.tls?.servername).toBe("db.far.test");
    expect(typeof tunnelled.tls?.checkServerIdentity).toBe("function");
    // An IPv6 far end is checked without its brackets, and an IP literal is sent no server name.
    const byAddress = buildRedisConnectionOptions(
      redisInput({ host: "127.0.0.1", ssl: { mode: "verify-full" }, tunnelFarEnd: farEnd("[fd00::7]") }),
    );
    expect(byAddress.tls?.servername).toBeUndefined();
    expect(typeof byAddress.tls?.checkServerIdentity).toBe("function");
    // A tunnel with TLS off adds nothing, and a direct connection keeps the runtime's own check of the host it dials.
    expect(buildRedisConnectionOptions(redisInput({ tunnelFarEnd: farEnd("db.far.test") })).tls).toBeUndefined();
    const direct = buildRedisConnectionOptions(redisInput({ ssl: { mode: "verify-full" } }));
    expect(direct.tls).toEqual({ rejectUnauthorized: true });
  });

  test("a tunnel whose far end names no host is refused, never read as the local forward", () => {
    for (const host of ["", "[]"]) {
      const error = refusal({ host: "127.0.0.1", ssl: { mode: "verify-full" }, tunnelFarEnd: farEnd(host) });
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(error.message).toBe(
        "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
      );
    }
  });

  test("the connect waits the call's time left, and a call with no time left is refused before any socket", () => {
    expect(handed().connectTimeout).toBe(TEN_SECONDS);
    expect(handed({ deadline: 1_234 }).connectTimeout).toBe(1_234);
    for (const deadline of [0, -5]) {
      const error = refusal({ deadline });
      expect(error).toBeInstanceOf(TimeoutError);
      expect(error.message).toBe("The call reached its deadline before Redis was dialled, so nothing was sent.");
    }
  });
});

/** A tunnel's far end at Redis's port. */
function farEnd(host: string): { host: string; port: number } {
  return { host, port: 6379 };
}
