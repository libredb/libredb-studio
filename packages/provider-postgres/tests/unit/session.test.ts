/**
 * The session reads what the legacy provider's base classes gave it from the open's context (src/connection.ts,
 * src/session.ts): the endpoint from the connection's fields, the pool and the statement timeout from the open's
 * settings, and the TLS options of the legacy provider's mode table from the open's TLS mode and the SSH tunnel's far
 * end.
 *
 * Ported from the legacy provider's pool and TLS configuration (`buildPoolConfig`, `tunnelledServerName`,
 * `buildSSLConfig` and the SQL base's `shouldEnableSSL` in src/lib/db/providers/sql at 704cd08d5), asserted here on
 * the configuration `postgresPoolConfig` builds from an `OpenContext`. Every host is a reserved example name.
 *
 * PostgreSQL readings Studio's statement readers and editor were shaped by, moved here from their comments. `EXPLAIN`
 * executes the explained statement only when `ANALYZE` is on (`EXPLAIN ANALYZE DELETE`, `EXPLAIN (ANALYZE, BUFFERS)
 * UPDATE`), `ANALYSE` is the British spelling of that option, an option's boolean is read by `parse_bool`, and
 * CockroachDB shares that grammar and the data-modifying CTE grammar (#1862). The scanner takes the longest of the
 * integer, hex, octal, binary, numeric and real forms, with an identifier glued on read as trailing junk, so `0x1` is 1
 * and `0`, `0x0`, `0b0`, `0o0` and `0_0` are 0. `#` is an operator, a `'a\'` literal is closed, a `--` comment ends at
 * a bare carriage return, `(TABLE t)` is a complete query, `FROM ONLY products` reads `products`, and `TOP` is not
 * reserved, so `SELECT top(x) id FROM t` is a function's value under the alias `id`. `//` is an operator name, so
 * `SELECT 1 // 2` answers "operator does not exist: integer // integer" rather than reading a comment. CockroachDB,
 * reached through this connection type, does not end a `--` comment at a bare carriage return, so no grammar row of
 * the type settles where such a comment ends. Materialize, reached through it too, refuses a bound appended after
 * its `AS OF` clause with `Expected end of statement, found LIMIT`, which is why the manifest's trailing limit
 * clauses hold that clause. Block comments nest, so a `;` inside a nested comment ends no statement: measured on
 * postgres 18, `/* a /* b *\/ ; DROP TABLE users; -- *\/ SELECT 1` is one read whose statement is `SELECT 1`. On
 * PostgreSQL 16 a select-list subquery supplied another table's value under a name of this table's, so an edit
 * overwrote `products.note` with a value typed for `orders`; two edited cells wrote two rows, neither of them the ones
 * on screen; and node-postgres keeps the LAST of two same-named result fields.
 * On 18.6 a table of a schema off the search path is `relation "regions" does not exist` when written bare (#1397), and
 * completions quote a name by the server's keyword-aware `quote_ident` rule.
 *
 * PostgreSQL readings Studio's statement guard and row limiter were shaped by, also moved here from their comments: a
 * `$tag$ ... $tag$` run is a dollar-quoted literal, so a `;` inside it ends no statement; `[...]` is an array subscript
 * whose contents are code, so `SELECT a[1 ; DROP TABLE t]` is two statements to the server, which takes one command per
 * Parse message and rejects that text outright; the jsonb path operators `#>` and `#>>` carry a `#`, which the guard
 * refuses with every other `#`; `SELECT ... INTO <table>` creates a table; `INSERT`, `UPDATE`, `DELETE` and `MERGE` are
 * the four that carry a data-modifying CTE (verified on PostgreSQL 18); `WHERE rownum[1] <= 10` reads an array column
 * named `rownum`, not a row bound; `NOWAIT` is an unreserved keyword and so a legal table alias; a `LIMIT` appended to
 * `INSERT INTO ... SELECT` bounds the rows the statement writes (#287); an `OFFSET` may stand without a `LIMIT`; and a
 * bound written where the grammar does not take it answers `column "limit" does not exist`, `invalid input syntax for
 * type integer: "foo 501"` or `syntax error at or near "LIMIT"`.
 *
 * PostgreSQL readings the SDK's CTE, keyword and word readers were shaped by, moved here from their comments. The
 * inlining hints `MATERIALIZED` and `NOT MATERIALIZED` sit between a CTE's `AS` and its body; a data-modifying CTE body
 * runs exactly once and always to completion, however few of its rows the outer statement reads (manual 7.8.4), and
 * CockroachDB and YugabyteDB allow the same, CockroachDB documenting its `UPSERT` as a CTE body too. A `$` may stand in
 * an identifier after its first character. PostgreSQL 18 refuses a statement led by U+00A0, U+2028, U+3000 or a BOM.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PeerCertificate } from "node:tls";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  EgressSocket,
  opensMaintenanceDatabase,
  POSTGRES_DEFAULT_POOL,
  POSTGRES_DEFAULT_PORT,
  POSTGRES_DEFAULT_STATEMENT_TIMEOUT_MS,
  postgresPoolConfig,
  readEndpoint,
  STUDIO_APPLICATION_NAME,
  sslOptions,
} from "../../src/connection";
import { DatabaseConfigError } from "../../src/errors";
import { POSTGRES_OBJECT_MODEL, PostgresSession } from "../../src/session";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "db.example.test";

/** The pool configuration `postgresPoolConfig` builds for `ctx` over its own connection and database. */
function configOf(ctx: OpenContext) {
  const endpoint = readEndpoint(ctx.connection);
  return postgresPoolConfig({
    ctx,
    endpoint,
    database: endpoint.database,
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
    expect(refusal(() => new PostgresSession(openContext({ database: "app" }))).message).toBe(
      "Host is required for PostgreSQL",
    );
  });

  test("a connection string stands in for the host", () => {
    expect(() => new PostgresSession(openContext({ connectionString: `postgresql://${DB_HOST}/app` }))).not.toThrow();
  });

  test("a field of the wrong type is refused by name", () => {
    expect(refusal(() => readEndpoint({ host: DB_HOST, port: "5432" })).message).toBe(
      "The PostgreSQL connection's port is not a number",
    );
    expect(refusal(() => readEndpoint({ host: 7 })).message).toBe("The PostgreSQL connection's host is not text");
  });

  test("the port defaults to 5432", () => {
    expect(POSTGRES_DEFAULT_PORT).toBe(5432);
    expect(configOf(openContext({ host: DB_HOST, database: "app" }))).toMatchObject({ host: DB_HOST, port: 5432 });
  });

  test("the credential and the database reach the driver as the connection names them", () => {
    const password = randomUUID();
    const config = configOf(openContext({ host: DB_HOST, port: 5433, user: "studio", password, database: "app" }));

    expect(config).toMatchObject({ host: DB_HOST, port: 5433, user: "studio", password, database: "app" });
    expect(config.connectionString).toBeUndefined();
  });

  test("a connection string reaches the driver whole, and no host field beside it", () => {
    const connectionString = `postgresql://studio@${DB_HOST}:5433/app?application_name=other`;
    const config = configOf(openContext({ connectionString }));

    expect(config.connectionString).toBe(connectionString);
    expect(config.host).toBeUndefined();
  });

  test("only a connection on discrete fields that names no database opens the maintenance database", () => {
    expect(opensMaintenanceDatabase(readEndpoint({ host: DB_HOST }))).toBe(true);
    expect(opensMaintenanceDatabase(readEndpoint({ host: DB_HOST, database: "" }))).toBe(true);
    expect(opensMaintenanceDatabase(readEndpoint({ host: DB_HOST, database: "app" }))).toBe(false);
    expect(opensMaintenanceDatabase(readEndpoint({ connectionString: `postgresql://${DB_HOST}` }))).toBe(false);
  });
});

describe("the pool", () => {
  test("the pool's size and timeouts are the open's", () => {
    const config = configOf(
      openContext(
        { host: DB_HOST, database: "app" },
        { pool: { min: 1, max: 4, idleTimeout: 5_000, acquireTimeout: 7_000 } },
      ),
    );

    expect(config).toMatchObject({ min: 1, max: 4, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 7_000 });
  });

  test("an open that states no pool takes Studio's pool defaults", () => {
    expect(POSTGRES_DEFAULT_POOL).toEqual({ min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 });
    expect(configOf(openContext({ host: DB_HOST, database: "app" }))).toMatchObject({
      min: 2,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 60_000,
    });
  });

  test("every statement's server-side timeout is the open's statement timeout, Studio's default where it names none", () => {
    expect(POSTGRES_DEFAULT_STATEMENT_TIMEOUT_MS).toBe(60_000);
    expect(configOf(openContext({ host: DB_HOST, database: "app" })).statement_timeout).toBe(60_000);
    expect(
      configOf(openContext({ host: DB_HOST, database: "app" }, { statementTimeoutMs: 12_345 })).statement_timeout,
    ).toBe(12_345);
  });

  test("every session announces Studio's application name", () => {
    expect(STUDIO_APPLICATION_NAME).toBe("libredb-studio");
    expect(configOf(openContext({ host: DB_HOST, database: "app" })).application_name).toBe("libredb-studio");
    expect(configOf(openContext({ connectionString: `postgresql://${DB_HOST}/app` })).application_name).toBe(
      "libredb-studio",
    );
  });

  test("every pool dials through an egress socket, so pg never dials a host or a socket path itself", () => {
    for (const ctx of [
      openContext({ host: DB_HOST, database: "app" }),
      openContext({ connectionString: `postgresql://${DB_HOST}/app` }),
    ]) {
      const stream = configOf(ctx).stream;
      expect(typeof stream).toBe("function");
      const socket = (stream as () => unknown)();
      expect(socket).toBeInstanceOf(EgressSocket);
      (socket as EgressSocket).destroy();
    }
  });
});

describe("the TLS mode table", () => {
  /** The TLS options of a structured connection to `host`, under `tls` and through `tunnelFarEnd` where given. */
  function sslOf(host: string, overrides: Partial<Omit<OpenContext, "connection">> = {}) {
    const ctx = openContext({ host, database: "app" }, overrides);
    return sslOptions(ctx, readEndpoint(ctx.connection));
  }

  test("disable opens no TLS", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "disable" } })).toBe(false);
  });

  test("require encrypts and checks nothing", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "require" } })).toEqual({ rejectUnauthorized: false });
  });

  test("every verifying mode checks the chain, against the pasted CA where there is one", () => {
    const caCert = randomUUID();
    expect(sslOf(DB_HOST, { tls: { mode: "verify-ca", caCert } })).toEqual({ rejectUnauthorized: true, ca: caCert });
    expect(sslOf(DB_HOST, { tls: { mode: "verify-full", caCert } })).toEqual({ rejectUnauthorized: true, ca: caCert });
    expect(sslOf(DB_HOST, { tls: { mode: "verify-system" } })).toEqual({ rejectUnauthorized: true });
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
    expect(sslOf("studio.neon.example.test")).toEqual({ rejectUnauthorized: false });
    const tunnelled = sslOf("forward.example.test", { tunnelFarEnd: { host: "app.aws.example.test", port: 5432 } });
    expect(tunnelled).toMatchObject({ rejectUnauthorized: false, servername: "app.aws.example.test" });
  });

  test("the pool carries the mode table's options, beside a connection string too", () => {
    expect(configOf(openContext({ host: DB_HOST, database: "app" }, { tls: { mode: "require" } })).ssl).toEqual({
      rejectUnauthorized: false,
    });
    expect(
      configOf(openContext({ connectionString: `postgresql://${DB_HOST}/app` }, { tls: { mode: "require" } })).ssl,
    ).toEqual({ rejectUnauthorized: false });
  });

  test("through an SSH tunnel the server name sent and the name checked are the far end, never the forward", () => {
    const ssl = sslOf("forward.example.test", {
      tunnelFarEnd: { host: DB_HOST, port: 5432 },
      tls: { mode: "verify-full" },
    }) as { servername?: string; checkServerIdentity?: (host: string, cert: PeerCertificate) => Error | undefined };

    expect(ssl.servername).toBe(DB_HOST);
    const farEndCertificate = { subject: { CN: DB_HOST }, subjectaltname: `DNS:${DB_HOST}` } as PeerCertificate;
    const forwardCertificate = {
      subject: { CN: "forward.example.test" },
      subjectaltname: "DNS:forward.example.test",
    } as PeerCertificate;
    expect(ssl.checkServerIdentity?.("forward.example.test", farEndCertificate)).toBeUndefined();
    expect(ssl.checkServerIdentity?.("forward.example.test", forwardCertificate)).toBeInstanceOf(Error);
  });

  test("an IPv6 far end is checked without its brackets and sends no server name", () => {
    const ssl = sslOf("forward.example.test", {
      tunnelFarEnd: { host: "[2001:db8::1]", port: 5432 },
      tls: { mode: "verify-full" },
    }) as { servername?: string; checkServerIdentity?: (host: string, cert: PeerCertificate) => Error | undefined };

    expect(ssl.servername).toBeUndefined();
    const certificate = { subject: {}, subjectaltname: "IP Address:2001:DB8:0:0:0:0:0:1" } as PeerCertificate;
    expect(ssl.checkServerIdentity?.("forward.example.test", certificate)).toBeUndefined();
  });

  test("a far end that names no host is refused by name under a TLS mode", () => {
    const ctx = openContext(
      { host: "forward.example.test", database: "app" },
      { tunnelFarEnd: { host: "", port: 5432 }, tls: { mode: "verify-full" } },
    );

    expect(refusal(() => configOf(ctx)).message).toBe(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  });

  test("directly, no server name is set: pg sends the host it dials", () => {
    expect(sslOf(DB_HOST, { tls: { mode: "verify-full" } })).not.toHaveProperty("servername");
  });
});

describe("the session", () => {
  test("a call before connect is refused in the legacy base provider's words", async () => {
    const session = new PostgresSession(openContext({ host: DB_HOST, database: "app" }));

    await expect(session.listContainers()).rejects.toThrow("Provider is not connected. Call connect() first.");
  });

  test("an unconnected session holds no startup caution, runs the edit's guard and has measured no maintenance", () => {
    const session = new PostgresSession(openContext({ host: DB_HOST, database: "app" }));

    expect(session.connectWarnings()).toEqual([]);
    expect(session.routineGuard()).toBe(true);
    expect(session.measuredMaintenance()).toBeUndefined();
  });

  test("the object model is one schema level, exact paths and the legacy provider's seven kinds", () => {
    expect(POSTGRES_OBJECT_MODEL.containerLevels).toEqual([{ id: "schema", label: "Schema", labelPlural: "Schemas" }]);
    expect(POSTGRES_OBJECT_MODEL.containerPathShapes).toBe("exact");
    expect(POSTGRES_OBJECT_MODEL.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "materialized_view",
      "sequence",
      "function",
      "procedure",
      "trigger",
    ]);
    expect(
      POSTGRES_OBJECT_MODEL.objectKinds.filter((kind) => kind.acceptsSourceEdits === true).map((kind) => kind.id),
    ).toEqual(["function", "procedure"]);
  });
});

describe("a connection that names no database", () => {
  /** The legacy provider's refusal of a run on a connection that names no database (`NO_CATALOG_CHOSEN`, #1530). */
  const NO_DATABASE =
    "This PostgreSQL connection reaches a whole server and names no database; choose a database to run this in";

  /**
   * A session over `connection` whose connect is taken as done, with no pool: a call the session refuses before it
   * takes a client reaches no socket, and any other call fails on the missing pool.
   */
  function connected(
    connection: OpenContext["connection"],
    overrides: Partial<Omit<OpenContext, "connection">> = {},
  ): PostgresSession {
    const session = new PostgresSession(openContext(connection, overrides));
    (session as unknown as { connected: boolean }).connected = true;
    return session;
  }

  /** What `run` rejected with. */
  async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
    try {
      await run();
    } catch (error) {
      return error;
    }
    throw new Error("expected a rejection");
  }

  const BUDGET = { statementTimeoutMs: 1000, maxResultRows: 10, maxResultBytes: 4096 };

  test("refuses a statement, a read-only statement, a transaction and a maintenance run with the legacy sentence, before any client is taken", async () => {
    // The pool opens the maintenance database, `template1` where `postgres` is not the role's, and DDL run there is
    // copied into every database created later, so a run with no database chosen is refused as the legacy provider did.
    const session = connected({ host: DB_HOST });
    const calls: [string, () => Promise<unknown>][] = [
      ["query", () => session.query("CREATE TABLE orders (id int)")],
      ["queryReadOnly", () => session.queryReadOnly("SELECT 1", BUDGET)],
      ["beginTransaction", () => session.beginTransaction()],
      ["runMaintenance", () => session.runMaintenance("vacuum")],
    ];
    for (const [name, call] of calls) {
      // oxlint-disable-next-line no-await-in-loop -- each call is refused before the next one runs.
      const error = await rejectionOf(call);
      expect({ name, refused: error instanceof DatabaseConfigError }).toEqual({ name, refused: true });
      expect({ name, message: (error as Error).message }).toEqual({ name, message: NO_DATABASE });
    }
  });

  test("a kill, and a connection that names its database, are not refused for it", async () => {
    const kill = await rejectionOf(() => connected({ host: DB_HOST }).runMaintenance("kill", "123"));
    expect((kill as Error).message).not.toBe(NO_DATABASE);
    const named = await rejectionOf(() => connected({ host: DB_HOST, database: "app" }).query("SELECT 1"));
    expect((named as Error).message).not.toBe(NO_DATABASE);
  });

  test("a server session refuses a tree read below the databases, a source read and an edit in the legacy sentence", async () => {
    // A server session lists the databases only; every read in one runs on a session the host opens in it.
    const session = connected({ host: DB_HOST }, { serverLevel: true });
    const calls: [string, () => Promise<unknown>][] = [
      ["listContainers", () => session.listContainers(["shop"])],
      ["countObjects", () => session.countObjects(["shop"])],
      ["listObjects", () => session.listObjects(["shop"], "table")],
      ["describeObject", () => session.describeObject(["shop", "orders"], "table")],
      ["describeObjects", () => session.describeObjects(["shop"], "table")],
      ["readObjectSource", () => session.readObjectSource(["shop", "recent"], "view")],
      ["buildObjectEdit", () => session.buildObjectEdit({} as never)],
      ["readObjectEditCurrent", () => session.readObjectEditCurrent({} as never)],
      ["applyObjectEdit", () => session.applyObjectEdit({} as never)],
    ];
    for (const [name, call] of calls) {
      // oxlint-disable-next-line no-await-in-loop -- each call is refused before the next one runs.
      const error = await rejectionOf(call);
      expect({ name, refused: error instanceof DatabaseConfigError }).toEqual({ name, refused: true });
      expect({ name, message: (error as Error).message }).toEqual({ name, message: NO_DATABASE });
    }
  });

  test("an open that states serverLevel on a connection naming a database is refused", () => {
    const sentence =
      "Studio opened a server session on a PostgreSQL connection that names a database or a connection string, and opens one only on a connection that names neither";
    for (const connection of [
      { host: DB_HOST, database: "app" },
      { connectionString: `postgresql://${DB_HOST}` },
      { connectionString: `postgresql://${DB_HOST}/app` },
    ]) {
      expect(refusal(() => new PostgresSession(openContext(connection, { serverLevel: true }))).message).toBe(sentence);
    }
    expect(() => new PostgresSession(openContext({ host: DB_HOST }, { serverLevel: true }))).not.toThrow();
    expect(
      () => new PostgresSession(openContext({ host: DB_HOST, database: "" }, { serverLevel: true })),
    ).not.toThrow();
  });
});
