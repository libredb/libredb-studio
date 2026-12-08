/**
 * The session reads what the legacy provider's base classes gave it from the open's context (src/connection.ts,
 * src/session.ts): the endpoint from the connection's fields, the pool from the open's settings, and the TLS options
 * of the legacy provider's mode table from the open's TLS mode and the SSH tunnel's far end.
 *
 * Ported from the legacy provider's pool and TLS configuration (`buildPoolConfig`, `buildSSLConfig`,
 * `buildReadOnlyPoolConfig` and the SQL base's `shouldEnableSSL` in src/lib/db/providers/sql at a3e79b594), asserted
 * here on the configuration `mysqlPoolConfig` builds from an `OpenContext`. Every host is a reserved example name.
 *
 * MySQL and MariaDB readings Studio's statement readers and editor were shaped by, moved here from their comments. On
 * 2026-10-27 MySQL ran `VALUES ROW(...)` and `TABLE` and MariaDB 11.8 a bare `VALUES` list but no `TABLE`, which the
 * manifest's read query forms follow. The server reads block comments flat, so in `/* a /* b *\/ ; DROP TABLE s1.users;
 * -- *\/ SELECT 1` the first `*\/` closes the comment and the text drops the table; `#` opens a comment; a `'a\'` literal
 * is still open; and a `--` comment does not end at a bare carriage return. On MySQL 8.4.11 `SELECT count(*) FROM
 * products /*! , orders *\/` is a two-table read, and on MariaDB 13.0.2 the same statement written `/*M!` is one there
 * and an ordinary comment on MySQL, a form `mariadb-dump` emits itself. MySQL 8.4 accepts `offset` as a bare table
 * alias, `LIMIT 0, 50` is a page of one table, `STRAIGHT_JOIN` joins, and on 8.4 a select-list subquery supplies
 * another table's value under a name of this table's. MySQL commits around DDL: on 2026-10-04 a sandbox run's `CREATE
 * TABLE` on MySQL 26.7.0 left the table behind, which the manifest's `editor.implicitCommit` now states. A transaction
 * this session opens has no timeout of its own. A server holding `app` beside `app_test` is why a schema's objects are
 * matched on the whole name (#789), and this session writes a relation's target bare. MariaDB ships
 * `performance_schema` off with its tables still present, so a metric read answers one row of NULLs rather than
 * failing, which is why a NULL reading is absent and never zero.
 *
 * Further readings Studio's row limiter and object edit were shaped by: a locking clause may repeat in a chain, `FOR
 * SHARE OF t1 FOR UPDATE OF t2` (#1981); a bound written where the grammar does not take it answers `Unknown column
 * 'limit'` or `... to use near 'LIMIT 501' at line 1`; and a statement splitter cuts a routine body into five
 * fragments.
 *
 * Readings the SDK's keyword and word readers were shaped by: on a `latin1` connection MySQL reads byte 0xA0 as a space
 * and RUNS the statement behind it, verified on MySQL 26.7 through mysql2, where a leading U+00A0 before `SELECT 2`
 * returns a row under `charset=latin1` and is refused under the `utf8mb4` this package negotiates by default, and a
 * connection string can select that charset; U+2028, U+3000 and a BOM were refused on every charset tried. A `$` is
 * legal inside an identifier.
 *
 * A reading Studio's update target reader was shaped by, moved here from its comments: on MariaDB 11.8.9, which
 * connects through this package's `mysql` type-id, every character of JavaScript's `\s` beyond ASCII (U+00A0,
 * U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF) is an identifier character rather
 * than white space, so `WHERE qty <> 5--` followed by U+00A0 and `zz UNION SELECT ... FROM zord` reads both tables,
 * which is why the manifest's `updateTarget.dashCommentNeedsSeparator` is true.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  MYSQL_DEFAULT_POOL,
  MYSQL_DEFAULT_PORT,
  mysqlPoolConfig,
  mysqlReadOnlyPoolConfig,
  readEndpoint,
  sslOptions,
} from "../../src/connection";
import { DatabaseConfigError } from "../../src/errors";
import { MYSQL_OBJECT_MODEL, MysqlSession } from "../../src/session";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "db.example.test";

/** The pool configuration `mysqlPoolConfig` builds for `ctx` over its own connection. */
function configOf(ctx: OpenContext) {
  return mysqlPoolConfig({
    ctx,
    endpoint: readEndpoint(ctx.connection),
    lookupOf: (host) => recordingEgress().lookup(host),
  });
}

/** The refusal `run` throws, or a failed expectation when it throws none. */
function refusal(run: () => unknown): DatabaseConfigError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    return error as DatabaseConfigError;
  }
  throw new Error("expected a refusal");
}

describe("the endpoint", () => {
  test("a session requires a host, in the legacy provider's words", () => {
    expect(refusal(() => new MysqlSession(openContext({ database: "app" }))).message).toBe(
      "Host is required for MySQL",
    );
  });

  test("a session requires a database, in the legacy provider's words", () => {
    expect(refusal(() => new MysqlSession(openContext({ host: DB_HOST }))).message).toBe(
      "Database name is required for MySQL",
    );
  });

  test("a connection string stands in for the host and the database", () => {
    expect(() => new MysqlSession(openContext({ connectionString: `mysql://${DB_HOST}/app` }))).not.toThrow();
  });

  test("a field of the wrong type is refused by name", () => {
    expect(refusal(() => readEndpoint({ host: DB_HOST, database: "app", port: "3306" })).message).toBe(
      "The MySQL connection's port is not a number",
    );
    expect(refusal(() => readEndpoint({ host: 7, database: "app" })).message).toBe(
      "The MySQL connection's host is not text",
    );
  });

  test("the port defaults to 3306", () => {
    expect(MYSQL_DEFAULT_PORT).toBe(3306);
    expect(configOf(openContext({ host: DB_HOST, database: "app" }))).toMatchObject({ host: DB_HOST, port: 3306 });
  });

  test("the credential and the database reach the driver as the connection names them", () => {
    const password = randomUUID();
    const config = configOf(openContext({ host: DB_HOST, port: 3307, user: "studio", password, database: "app" }));

    expect(config).toMatchObject({ host: DB_HOST, port: 3307, user: "studio", password, database: "app" });
    expect(config.uri).toBeUndefined();
  });

  test("a connection string reaches the driver whole, its host and port read as mysql2 reads them", () => {
    const connectionString = "mysql://studio@[2001:db8::1]:3310/app?charset=utf8mb4";
    const config = configOf(openContext({ connectionString }));

    expect(config).toMatchObject({ uri: connectionString, host: "2001:db8::1", port: 3310 });
    expect(configOf(openContext({ connectionString: "mysql:///app" }))).toMatchObject({
      host: "localhost",
      port: 3306,
    });
  });
});

describe("the pool", () => {
  test("big numbers and date strings come first, for the structured form and the connection string alike", () => {
    for (const ctx of [
      openContext({ host: DB_HOST, database: "app" }),
      openContext({ connectionString: `mysql://${DB_HOST}/app` }),
    ]) {
      const keys = Object.keys(configOf(ctx));
      expect(keys.slice(0, 2)).toEqual(["supportBigNumbers", "dateStrings"]);
      expect(configOf(ctx)).toMatchObject({ supportBigNumbers: true, dateStrings: true });
    }
  });

  test("the connection limit is the open's pool maximum, with keep-alive and a queue that never refuses", () => {
    const config = configOf(
      openContext(
        { host: DB_HOST, database: "app" },
        { pool: { min: 1, max: 4, idleTimeout: 5_000, acquireTimeout: 7_000 } },
      ),
    );

    expect(config).toMatchObject({
      connectionLimit: 4,
      waitForConnections: true,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
    });
  });

  test("an open that states no pool takes Studio's pool defaults", () => {
    expect(MYSQL_DEFAULT_POOL).toEqual({ min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 });
    expect(configOf(openContext({ host: DB_HOST, database: "app" })).connectionLimit).toBe(10);
  });

  test("the time zone is UTC unless a connection string names its own", () => {
    expect(configOf(openContext({ host: DB_HOST, database: "app" })).timezone).toBe("Z");
    expect(configOf(openContext({ connectionString: `mysql://${DB_HOST}/app` })).timezone).toBe("Z");
    const named = configOf(openContext({ connectionString: `mysql://${DB_HOST}/app?timezone=%2B03%3A00` }));
    expect(Object.keys(named)).not.toContain("timezone");
  });

  test("every pool dials through a stream, so mysql2 never dials a host or a socket path itself", () => {
    expect(typeof configOf(openContext({ host: DB_HOST, database: "app" })).stream).toBe("function");
    expect(typeof configOf(openContext({ connectionString: `mysql://${DB_HOST}/app` })).stream).toBe("function");
  });

  test("the read-only pool runs one statement per call on two connections", () => {
    const config = mysqlReadOnlyPoolConfig(configOf(openContext({ host: DB_HOST, database: "app" })));

    expect(config).toMatchObject({ multipleStatements: false, flags: ["-MULTI_STATEMENTS"], connectionLimit: 2 });
  });

  test("the read-only pool strips a connection string's multipleStatements and flags parameters", () => {
    const config = mysqlReadOnlyPoolConfig(
      configOf(
        openContext({
          connectionString: `mysql://${DB_HOST}/app?multipleStatements=true&flags=MULTI_STATEMENTS&charset=utf8mb4`,
        }),
      ),
    );

    expect(config.uri).toBe(`mysql://${DB_HOST}/app?charset=utf8mb4`);
    expect(config).toMatchObject({ multipleStatements: false, flags: ["-MULTI_STATEMENTS"], connectionLimit: 2 });
  });
});

describe("the TLS mode table", () => {
  /** The TLS options of a structured connection to `host`, under `tls` and through `tunnelFarEnd` where given. */
  function sslOf(host: string, overrides: Partial<Omit<OpenContext, "connection">> = {}) {
    const ctx = openContext({ host, database: "app" }, overrides);
    return sslOptions(ctx, readEndpoint(ctx.connection));
  }

  test("disable opens no TLS", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "disable" } })).toBeUndefined();
  });

  test("require encrypts and checks nothing", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "require" } })).toEqual({ rejectUnauthorized: false });
  });

  test("verify-ca checks the chain against the pasted CA and not the name", () => {
    const caCert = randomUUID();
    expect(sslOf(DB_HOST, { tls: { mode: "verify-ca", caCert } })).toEqual({ rejectUnauthorized: true, ca: caCert });
  });

  test("verify-system and verify-full check the server's name as well", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "verify-system" } })).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    expect(sslOf(DB_HOST, { tls: { mode: "verify-full" } })).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
  });

  test("the client certificate and key reach the driver", () => {
    const clientCert = randomUUID();
    const clientKey = randomUUID();
    expect(sslOf(DB_HOST, { tls: { mode: "verify-ca", clientCert, clientKey } })).toEqual({
      rejectUnauthorized: true,
      cert: clientCert,
      key: clientKey,
    });
  });

  test("no mode stated encrypts without a check on a cloud host only, read from the tunnel's far end", () => {
    expect(sslOf(DB_HOST)).toBeUndefined();
    expect(sslOf("studio.cloud.example.test")).toEqual({ rejectUnauthorized: false });
    expect(sslOf("forward.example.test", { tunnelFarEnd: { host: "app.aws.example.test", port: 3306 } })).toEqual({
      rejectUnauthorized: false,
    });
  });

  test("a connection string carries its own TLS, so none is set beside it", () => {
    const ctx = openContext(
      { connectionString: "mysql://studio.cloud.example.test/app" },
      { tls: { mode: "require" } },
    );
    expect(configOf(ctx).ssl).toBeUndefined();
  });

  test("a mode that checks no name hands the driver the local forward through a tunnel", () => {
    const config = configOf(
      openContext(
        { host: "forward.example.test", port: 40_001, database: "app" },
        { tunnelFarEnd: { host: DB_HOST, port: 3306 }, tls: { mode: "verify-ca" } },
      ),
    );

    expect(config).toMatchObject({ host: "forward.example.test", port: 40_001 });
  });

  test("an IPv6 far end is read without its brackets, and refused as an address under a name check", () => {
    const ctx = openContext(
      { host: "forward.example.test", port: 40_001, database: "app" },
      { tunnelFarEnd: { host: "[2001:db8::1]", port: 3306 }, tls: { mode: "verify-full" } },
    );

    expect(refusal(() => configOf(ctx)).message).toContain("for the IP address 2001:db8::1. ");
  });

  test("a far end that names no host is refused by name under a mode that checks it", () => {
    const ctx = openContext(
      { host: "forward.example.test", database: "app" },
      { tunnelFarEnd: { host: "", port: 3306 }, tls: { mode: "verify-full" } },
    );

    expect(refusal(() => configOf(ctx)).message).toBe(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  });
});

describe("the session", () => {
  test("a call before connect is refused in the legacy base provider's words", async () => {
    const session = new MysqlSession(openContext({ host: DB_HOST, database: "app" }));

    await expect(session.listContainers()).rejects.toThrow("Provider is not connected. Call connect() first.");
  });

  test("the object model is the legacy provider's one level and six kinds", () => {
    expect(MYSQL_OBJECT_MODEL.containerLevels).toEqual([{ id: "schema", label: "Database", labelPlural: "Databases" }]);
    expect(MYSQL_OBJECT_MODEL.containerPathShapes).toBe("exact");
    expect(MYSQL_OBJECT_MODEL.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "procedure",
      "function",
      "trigger",
      "event",
    ]);
  });
});
