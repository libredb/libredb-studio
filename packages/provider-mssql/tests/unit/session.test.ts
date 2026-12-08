/**
 * The session reads what the legacy provider's base class gave it from the open's context (src/connection.ts,
 * src/session.ts): the endpoint from the connection's fields, the pool and the timeouts from the open's settings, and
 * the TLS options of the legacy provider's mode table from the open's TLS mode and the SSH tunnel's far end.
 *
 * Ported from the legacy suite's configuration cases (tests/integration/db/mssql-provider.test.ts at 99045ca7a, which
 * read the `mssql.config` the legacy `buildConfig` handed the driver), asserted here on the configuration
 * `mssqlConfig` builds from an `OpenContext`. Every host is a reserved example name.
 *
 * A transaction this session opens ends at its commit, its rollback or the session's release, and has no timeout of its
 * own, so Studio's transaction ownership releases a session whose owner left it open.
 *
 * SQL Server readings the SDK's grammar type and span reader were shaped by, moved here from their comments. On SQL
 * Server 2025 a `DECLARE @x` sent apart from the `SELECT @x` after it answers `Must declare the scalar variable "@x"`,
 * which is why the manifest's script unit is the batch; a `MERGE` without its terminating `;` answers Msg 10713, "A
 * MERGE statement must be terminated by a semi-colon (;)", there and through sqlcmd (SF-046), which is why the
 * manifest's `terminatedStatements` keeps that `;`; `GO` is the batch separator of sqlcmd and SSMS, and `GO 5`,
 * sqlcmd's repeat count, reaches the server, which refuses it. A doubled `]` is how a bracketed name holds a `]`. SQL
 * Server 2022 runs what follows a U+00A0 or a U+2028 standing after a lone carriage return in a line comment, so only
 * ASCII white space counts as nothing there. A `CREATE` or `ALTER` of a procedure, function, trigger or view must be
 * the first statement in its batch (Msg 111), and the server reads everything after it to the end of the batch as the
 * module's body. A variable and a `#temp` table live from one statement to the next within a batch and not across a
 * `GO`, which sqlcmd and SSMS agree with for the variable and D92 records for the temp table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  MSSQL_DEFAULT_POOL,
  MSSQL_DEFAULT_PORT,
  MSSQL_DEFAULT_REQUEST_TIMEOUT_MS,
  mssqlConfig,
  readEndpoint,
  tlsOptions,
} from "../../src/connection";
import { DatabaseConfigError } from "../../src/errors";
import { MSSQL_OBJECT_MODEL, MssqlSession } from "../../src/session";
import { MSSQL_TEST_GRAMMAR } from "../helpers/grammar";
import { openContext, recordingEgress } from "../helpers/open-context";

const DB_HOST = "sql.example.test";
const AZURE_HOST = "studio.database.windows.net";

/** The configuration `mssqlConfig` builds for `ctx` over its own connection. */
function configOf(ctx: OpenContext) {
  const endpoint = readEndpoint(ctx.connection);
  return mssqlConfig({
    ctx,
    endpoint,
    port: endpoint.port,
    lookupOf: (host) => recordingEgress().lookup(host),
    onErrorMessage: () => {},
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
    expect(refusal(() => new MssqlSession(openContext({ database: "app" }), MSSQL_TEST_GRAMMAR)).message).toBe(
      "Host is required for SQL Server",
    );
  });

  test("a session requires a database, in the legacy provider's words", () => {
    expect(refusal(() => new MssqlSession(openContext({ host: DB_HOST }), MSSQL_TEST_GRAMMAR)).message).toBe(
      "Database name is required for SQL Server",
    );
  });

  test("a field of the wrong type is refused by name", () => {
    expect(refusal(() => readEndpoint({ host: DB_HOST, database: "app", port: "1433" })).message).toBe(
      "The SQL Server connection's port is not a number",
    );
    expect(refusal(() => readEndpoint({ host: 7, database: "app" })).message).toBe(
      "The SQL Server connection's host is not text",
    );
  });

  test("the port defaults to 1433 and an empty instance name names none", () => {
    expect(MSSQL_DEFAULT_PORT).toBe(1433);
    expect(readEndpoint({ host: DB_HOST, database: "app", instanceName: "" })).toEqual({
      host: DB_HOST,
      port: 1433,
      database: "app",
    });
  });

  test("the credential and the database reach the driver as the connection names them", () => {
    const password = randomUUID();
    const config = configOf(openContext({ host: DB_HOST, port: 1444, user: "studio", password, database: "app" }));

    expect(config).toMatchObject({ server: DB_HOST, port: 1444, user: "studio", password, database: "app" });
  });
});

describe("the pool and the timeouts", () => {
  test("the pool is the open's settings, the connect timeout its acquire timeout", () => {
    const config = configOf(
      openContext(
        { host: DB_HOST, database: "app" },
        { pool: { min: 1, max: 4, idleTimeout: 5_000, acquireTimeout: 7_000 } },
      ),
    );

    expect(config.pool).toEqual({ min: 1, max: 4, idleTimeoutMillis: 5_000 });
    expect(config.options.connectTimeout).toBe(7_000);
  });

  test("an open that states no pool takes Studio's pool defaults", () => {
    const config = configOf(openContext({ host: DB_HOST, database: "app" }));

    expect(MSSQL_DEFAULT_POOL).toEqual({ min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 });
    expect(config.pool).toEqual({ min: 2, max: 10, idleTimeoutMillis: 30_000 });
    expect(config.options.connectTimeout).toBe(60_000);
  });

  test("every request is bounded by the open's statement timeout, Studio's default where it states none", () => {
    expect(
      configOf(openContext({ host: DB_HOST, database: "app" }, { statementTimeoutMs: 1_234 })).options,
    ).toMatchObject({ requestTimeout: 1_234 });
    expect(MSSQL_DEFAULT_REQUEST_TIMEOUT_MS).toBe(60_000);
    expect(configOf(openContext({ host: DB_HOST, database: "app" })).options.requestTimeout).toBe(60_000);
  });

  test("the driver dials through the connector, never with an instance name", () => {
    const options = configOf(openContext({ host: DB_HOST, database: "app" })).options;

    expect(typeof options.connector).toBe("function");
    expect(Object.keys(options)).not.toContain("instanceName");
  });
});

describe("the TLS mode table, dialled directly", () => {
  const cases: Array<[string, OpenContext["tls"], string, { encrypt: boolean; trustServerCertificate: boolean }]> = [
    ["no mode stated", undefined, DB_HOST, { encrypt: true, trustServerCertificate: true }],
    ["no mode stated on Azure", undefined, AZURE_HOST, { encrypt: true, trustServerCertificate: false }],
    ["disable", { mode: "disable" }, DB_HOST, { encrypt: false, trustServerCertificate: true }],
    ["disable on Azure", { mode: "disable" }, AZURE_HOST, { encrypt: false, trustServerCertificate: false }],
    ["require", { mode: "require" }, DB_HOST, { encrypt: true, trustServerCertificate: true }],
    ["require on Azure", { mode: "require" }, AZURE_HOST, { encrypt: true, trustServerCertificate: true }],
    ["verify-ca", { mode: "verify-ca" }, DB_HOST, { encrypt: true, trustServerCertificate: false }],
    ["verify-full", { mode: "verify-full" }, DB_HOST, { encrypt: true, trustServerCertificate: false }],
    ["verify-system", { mode: "verify-system" }, DB_HOST, { encrypt: true, trustServerCertificate: false }],
  ];

  for (const [name, tls, host, expected] of cases) {
    test(`${name} answers encrypt ${expected.encrypt} and trustServerCertificate ${expected.trustServerCertificate}`, () => {
      const ctx = openContext({ host, database: "app" }, tls === undefined ? {} : { tls });

      // Directly, tedious checks the server it dials and an Azure redirect's target, so no serverName is set.
      expect(tlsOptions(ctx, host)).toEqual(expected);
      expect(configOf(ctx).options).toMatchObject(expected);
      expect(Object.keys(configOf(ctx).options)).not.toContain("serverName");
    });
  }
});

describe("the TLS mode table, through an SSH tunnel", () => {
  test("the certificate is checked against the tunnel's far end, never the local forward", () => {
    const ctx = openContext(
      { host: "127.0.0.1", port: 40_001, database: "app" },
      { tunnelFarEnd: { host: DB_HOST, port: 1433 }, tls: { mode: "verify-full" } },
    );

    expect(configOf(ctx).options).toMatchObject({
      encrypt: true,
      trustServerCertificate: false,
      serverName: DB_HOST,
    });
    expect(configOf(ctx).server).toBe("127.0.0.1");
  });

  test("Azure is read from the far end, so its certificate is verified when no mode is stated", () => {
    const ctx = openContext(
      { host: "127.0.0.1", port: 40_002, database: "app" },
      { tunnelFarEnd: { host: AZURE_HOST, port: 1433 } },
    );

    expect(tlsOptions(ctx, "127.0.0.1")).toEqual({
      encrypt: true,
      trustServerCertificate: false,
      serverName: AZURE_HOST,
    });
  });

  test("an IPv6 far end is named without its brackets", () => {
    const ctx = openContext(
      { host: "127.0.0.1", database: "app" },
      { tunnelFarEnd: { host: "[2001:db8::1]", port: 1433 } },
    );

    expect(tlsOptions(ctx, "127.0.0.1").serverName).toBe("2001:db8::1");
  });

  test("a far end that names no host is refused by name", () => {
    const ctx = openContext({ host: "127.0.0.1", database: "app" }, { tunnelFarEnd: { host: "", port: 1433 } });

    expect(refusal(() => tlsOptions(ctx, "127.0.0.1")).message).toBe(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  });
});

describe("the session", () => {
  test("a call before connect is refused in the legacy base provider's words", async () => {
    const session = new MssqlSession(openContext({ host: DB_HOST, database: "app" }), MSSQL_TEST_GRAMMAR);

    await expect(session.listContainers()).rejects.toThrow("Provider is not connected. Call connect() first.");
  });

  test("reads a statement under the grammar it is handed when it bounds it", () => {
    const session = new MssqlSession(openContext({ host: DB_HOST, database: "app" }), MSSQL_TEST_GRAMMAR);

    // T-SQL nests block comments, so the DISTINCT inside the comment is not the statement's (#300).
    expect(session.prepareQuery("SELECT /* a /* b */ DISTINCT */ name FROM t", { limit: 50 })).toEqual({
      query: "SELECT TOP 50 /* a /* b */ DISTINCT */ name FROM t",
      wasLimited: true,
      limit: 50,
      offset: 0,
    });
  });

  test("the object model is the legacy provider's two levels and seven kinds", () => {
    expect(MSSQL_OBJECT_MODEL.containerLevels.map((level) => level.id)).toEqual(["catalog", "schema"]);
    expect(MSSQL_OBJECT_MODEL.containerPathShapes).toBe("prefixes");
    expect(MSSQL_OBJECT_MODEL.objectKinds.map((kind) => kind.id)).toEqual([
      "table",
      "view",
      "procedure",
      "function",
      "trigger",
      "synonym",
      "sequence",
    ]);
  });
});
