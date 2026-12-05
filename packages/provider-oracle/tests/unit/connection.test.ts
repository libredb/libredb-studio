/**
 * The connection an open is handed, as node-oracledb takes it (src/connection.ts): the connect string from the
 * connection's fields, the TLS attributes from the open's TLS mode and PEM material, the pool attributes from the open's
 * settings, and the two refusals made before any socket opens, read from the SSH tunnel's far end
 * (`OpenContext.tunnelFarEnd`).
 *
 * Ported from the legacy suite's configuration cases (tests/integration/db/oracle-provider.test.ts "the TLS attributes
 * handed to createPool" and "validation", and tests/unit/db/oracle/tunnel-tls-identity.test.ts at 06446c4c0, which read
 * the attributes the legacy provider handed `createPool` and the refusals its connect raised), asserted here on what
 * the package's functions build from an `OpenContext`. Every host is a reserved example name, and no socket is opened.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import {
  assertDialable,
  connectString,
  ORACLE_DEFAULT_POOL,
  ORACLE_DEFAULT_PORT,
  ORACLE_DEFAULT_SERVICE_NAME,
  poolAttributes,
  readEndpoint,
  sessionAttributes,
  tlsAttributes,
} from "../../src/connection";
import { DatabaseConfigError } from "../../src/errors";
import { openContext } from "../helpers/open-context";

const DB_HOST = "db.example.test";
const FAR_END_HOST = "db.far.example.test";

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

/** The connect string the open's context and its own connection build. */
function connectStringOf(ctx: OpenContext): string {
  return connectString(ctx, readEndpoint(ctx.connection));
}

/** The version of node-oracledb installed, which the tunnel refusal names. */
function installedOracledbVersion(): string {
  const manifest = JSON.parse(readFileSync(require.resolve("oracledb/package.json"), "utf8")) as { version: string };
  return manifest.version;
}

const TUNNEL_REFUSAL = (mode: string, farEnd: string): string =>
  `TLS mode "${mode}" checks the server's name, and through an SSH tunnel node-oracledb ${installedOracledbVersion()} ` +
  `can only check the tunnel's local address rather than ${farEnd}. Use verify-ca with the server's CA certificate ` +
  "through a tunnel, or connect without the tunnel.";

const CONNECTION_STRING_BESIDE_TUNNEL =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

describe("the endpoint", () => {
  test("a connection that names neither a host nor a connection string is refused in the legacy provider's words", () => {
    expect(refusal(() => readEndpoint({ port: 1521, serviceName: "FREEPDB1" })).message).toBe(
      "Host is required for Oracle",
    );
    expect(refusal(() => readEndpoint({ host: "", connectionString: "" })).message).toBe("Host is required for Oracle");
  });

  test("a connection string stands in for the host", () => {
    expect(readEndpoint({ connectionString: "dbhost:1521/ORCLPDB1" })).toEqual({
      connectionString: "dbhost:1521/ORCLPDB1",
    });
  });

  test("a field of the wrong type is refused by name", () => {
    expect(refusal(() => readEndpoint({ host: DB_HOST, port: "1521" })).message).toBe(
      "The Oracle connection's port is not a number",
    );
    expect(refusal(() => readEndpoint({ host: 7 })).message).toBe("The Oracle connection's host is not text");
    expect(refusal(() => readEndpoint({ host: DB_HOST, serviceName: true })).message).toBe(
      "The Oracle connection's serviceName is not text",
    );
  });
});

describe("the connect string", () => {
  test("is host, port and service name, the port 1521 where the connection names none", () => {
    expect(ORACLE_DEFAULT_PORT).toBe(1521);
    expect(connectStringOf(openContext({ host: DB_HOST, port: 1522, serviceName: "FREEPDB1" }))).toBe(
      `${DB_HOST}:1522/FREEPDB1`,
    );
    expect(connectStringOf(openContext({ host: DB_HOST, serviceName: "FREEPDB1" }))).toBe(`${DB_HOST}:1521/FREEPDB1`);
  });

  test("the service name falls back to the database, then to ORCL", () => {
    expect(ORACLE_DEFAULT_SERVICE_NAME).toBe("ORCL");
    expect(connectStringOf(openContext({ host: DB_HOST, database: "APPDB" }))).toBe(`${DB_HOST}:1521/APPDB`);
    expect(connectStringOf(openContext({ host: DB_HOST, serviceName: "", database: "" }))).toBe(`${DB_HOST}:1521/ORCL`);
  });

  const modes: Array<[string, OpenContext["tls"], string]> = [
    ["no TLS mode", undefined, ""],
    ["disable", { mode: "disable" }, ""],
    ["require", { mode: "require" }, "tcps://"],
    ["verify-ca", { mode: "verify-ca" }, "tcps://"],
    ["verify-full", { mode: "verify-full" }, "tcps://"],
    ["verify-system", { mode: "verify-system" }, "tcps://"],
  ];

  for (const [name, tls, scheme] of modes) {
    test(`${name} ${scheme === "" ? "stays on plain TCP" : "switches the protocol to TCPS"}`, () => {
      const ctx = openContext({ host: DB_HOST, serviceName: "ORCL" }, tls === undefined ? {} : { tls });

      expect(connectStringOf(ctx)).toBe(`${scheme}${DB_HOST}:1521/ORCL`);
    });
  }

  test("a pasted connect string is handed on as it is, keeping its own protocol whatever the TLS mode", () => {
    // Rewriting the string the user typed would drop what only they know (a full TNS
    // descriptor, a wallet_location, an SDU), so the protocol in it is the answer.
    expect(
      connectStringOf(
        openContext(
          { host: DB_HOST, connectionString: "prod.example.net:2484/PDB1" },
          { tls: { mode: "verify-full" } },
        ),
      ),
    ).toBe("prod.example.net:2484/PDB1");
    expect(connectStringOf(openContext({ connectionString: "tcps://prod.example.net:2484/PDB1" }))).toBe(
      "tcps://prod.example.net:2484/PDB1",
    );
  });
});

describe("the TLS attributes", () => {
  test("no TLS mode and mode disable hand the driver no TLS attribute", () => {
    expect(tlsAttributes(undefined)).toEqual({});
    expect(
      tlsAttributes({ mode: "disable", caCert: "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----" }),
    ).toEqual({});
  });

  test("require and verify-ca check the chain without the server name; verify-full and verify-system ask for both", () => {
    // Thin mode always calls tls.connect with rejectUnauthorized: true, so the chain
    // is checked in every TCPS mode and the DN/hostname match is the only knob.
    expect(tlsAttributes({ mode: "require" })).toEqual({ sslServerDNMatch: false });
    expect(tlsAttributes({ mode: "verify-ca" })).toEqual({ sslServerDNMatch: false });
    expect(tlsAttributes({ mode: "verify-full" })).toEqual({ sslServerDNMatch: true });
    // D26: with no walletContent, tls.connect falls back to Node's bundled roots, which is
    // what "verify against the system trust store" means.
    expect(tlsAttributes({ mode: "verify-system" })).toEqual({ sslServerDNMatch: true });
  });

  test("the CA, the client certificate and the client key reach the driver as one walletContent PEM", () => {
    const clientKey = `client-key-${randomUUID()}`;
    expect(
      tlsAttributes({
        mode: "verify-full",
        caCert: "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----",
        clientCert: "-----BEGIN CERTIFICATE-----client-----END CERTIFICATE-----",
        clientKey,
      }),
    ).toEqual({
      sslServerDNMatch: true,
      walletContent:
        "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----\n" +
        "-----BEGIN CERTIFICATE-----client-----END CERTIFICATE-----\n" +
        clientKey,
    });
  });

  test("a pasted connect string still gets the wallet and the server name match", () => {
    const ctx = openContext(
      { connectionString: "tcps://prod.example.net:2484/PDB1" },
      { tls: { mode: "verify-full", caCert: "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----" } },
    );

    expect(sessionAttributes(ctx, readEndpoint(ctx.connection))).toMatchObject({
      connectString: "tcps://prod.example.net:2484/PDB1",
      walletContent: "-----BEGIN CERTIFICATE-----ca-----END CERTIFICATE-----",
      sslServerDNMatch: true,
    });
  });
});

describe("the refusals made before any socket opens", () => {
  for (const mode of ["verify-full", "verify-system"] as const) {
    test(`through an SSH tunnel, ${mode} is refused naming the far end and the installed node-oracledb`, () => {
      const ctx = openContext(
        { host: "127.0.0.1", port: 40_001, serviceName: "FREEPDB1" },
        { tunnelFarEnd: { host: FAR_END_HOST, port: 1521 }, tls: { mode } },
      );

      expect(refusal(() => assertDialable(ctx, readEndpoint(ctx.connection))).message).toBe(
        TUNNEL_REFUSAL(mode, FAR_END_HOST),
      );
    });
  }

  test("through an SSH tunnel whose far end is an IPv6 address, the refusal names it without brackets", () => {
    const ctx = openContext(
      { host: "127.0.0.1", port: 40_002 },
      { tunnelFarEnd: { host: "[2001:db8::5]", port: 1521 }, tls: { mode: "verify-full" } },
    );

    expect(refusal(() => assertDialable(ctx, readEndpoint(ctx.connection))).message).toBe(
      TUNNEL_REFUSAL("verify-full", "2001:db8::5"),
    );
  });

  test("a far end that names no host is refused by name", () => {
    const ctx = openContext(
      { host: "127.0.0.1" },
      { tunnelFarEnd: { host: "", port: 1521 }, tls: { mode: "verify-full" } },
    );

    expect(refusal(() => assertDialable(ctx, readEndpoint(ctx.connection))).message).toBe(
      "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
    );
  });

  for (const mode of ["verify-ca", "require"] as const) {
    test(`through an SSH tunnel, ${mode} checks no name and is dialled`, () => {
      const ctx = openContext(
        { host: "127.0.0.1", port: 40_003 },
        { tunnelFarEnd: { host: FAR_END_HOST, port: 1521 }, tls: { mode } },
      );

      expect(() => assertDialable(ctx, readEndpoint(ctx.connection))).not.toThrow();
    });
  }

  test("verify-full without a tunnel is dialled", () => {
    const ctx = openContext({ host: DB_HOST }, { tls: { mode: "verify-full" } });

    expect(() => assertDialable(ctx, readEndpoint(ctx.connection))).not.toThrow();
  });

  test("a connection string beside an SSH tunnel is refused in the legacy provider's words", () => {
    const ctx = openContext(
      { host: "127.0.0.1", port: 40_004, connectionString: "prod.example.net:1521/PDB1" },
      { tunnelFarEnd: { host: FAR_END_HOST, port: 1521 } },
    );

    expect(refusal(() => assertDialable(ctx, readEndpoint(ctx.connection))).message).toBe(
      CONNECTION_STRING_BESIDE_TUNNEL,
    );
  });

  test("a connection string without a tunnel is dialled", () => {
    const ctx = openContext({ connectionString: "prod.example.net:1521/PDB1" });

    expect(() => assertDialable(ctx, readEndpoint(ctx.connection))).not.toThrow();
  });

  test("the server name refusal is raised before the connection string refusal, as the legacy connect raised them", () => {
    const ctx = openContext(
      { host: "127.0.0.1", connectionString: "prod.example.net:1521/PDB1" },
      { tunnelFarEnd: { host: FAR_END_HOST, port: 1521 }, tls: { mode: "verify-system" } },
    );

    expect(refusal(() => assertDialable(ctx, readEndpoint(ctx.connection))).message).toBe(
      TUNNEL_REFUSAL("verify-system", FAR_END_HOST),
    );
  });
});

describe("the pool attributes", () => {
  test("are the session's attributes and the open's pool settings, the idle timeout in whole seconds", () => {
    const password = randomUUID();
    const ctx = openContext(
      { host: DB_HOST, user: "reader", password, serviceName: "FREEPDB1" },
      { pool: { min: 1, max: 4, idleTimeout: 5_500, acquireTimeout: 7_000 } },
    );

    expect(poolAttributes(ctx, readEndpoint(ctx.connection))).toEqual({
      user: "reader",
      password,
      connectString: `${DB_HOST}:1521/FREEPDB1`,
      poolMin: 1,
      poolMax: 4,
      poolTimeout: 5,
    });
  });

  test("an open that states no pool takes Studio's pool defaults", () => {
    const ctx = openContext({ host: DB_HOST });

    expect(ORACLE_DEFAULT_POOL).toEqual({ min: 2, max: 10, idleTimeout: 30_000, acquireTimeout: 60_000 });
    expect(poolAttributes(ctx, readEndpoint(ctx.connection))).toMatchObject({
      poolMin: 2,
      poolMax: 10,
      poolTimeout: 30,
    });
  });
});
