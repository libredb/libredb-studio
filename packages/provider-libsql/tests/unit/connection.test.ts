/**
 * The endpoint an open resolves its connection into (src/connection.ts): the host and port dialled, whether the
 * request is HTTPS, and the credential sent.
 *
 * Two cases are ported by title from Studio's legacy suites (tests/integration/db/libsql-provider.test.ts and
 * tests/unit/db/libsql/hrana-transport.test.ts at the parent of the move), which asserted the request URL the legacy
 * `fetch` was handed: `https://<host>/v2/pipeline`, the scheme's own port left out. The package's request takes the
 * resolved endpoint instead, so the same facts are asserted on it here; tests/unit/tls-modes.test.ts holds the HTTPS
 * request they lead to against a real TLS listener.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConnectionFieldValues } from "@libredb/provider-sdk/calls";
import { DEFAULT_TLS_PORT, resolveConnection, TUNNELLED_URL_REFUSAL } from "../../src/connection";
import { LibSQLConfigError } from "../../src/errors";

const DB_HOST = "db.example.test";

describe("resolveConnection", () => {
  test("resolves a libsql:// URL into host, port and token", () => {
    const token = randomUUID();

    // No TLS mode stated: a URL implies TLS, on the HTTPS port the URL leaves out.
    expect(resolveConnection({ connection: { connectionString: `libsql://${DB_HOST}?authToken=${token}` } })).toEqual({
      host: DB_HOST,
      port: DEFAULT_TLS_PORT,
      secure: true,
      password: token,
    });
  });

  test("uses https and the TLS default port when the connection carries ssl", () => {
    expect(resolveConnection({ connection: { host: DB_HOST }, tls: { mode: "require" } })).toEqual({
      host: DB_HOST,
      port: DEFAULT_TLS_PORT,
      secure: true,
    });
  });

  test("through an SSH tunnel a URL's authority is not dialled: the host and port fields are the local end", () => {
    const token = randomUUID();

    expect(
      resolveConnection({
        connection: {
          host: "127.0.0.1",
          port: 40123,
          connectionString: `libsql://${DB_HOST}:8443?authToken=${token}`,
        },
        tls: { mode: "verify-full" },
        tunnelFarEnd: { host: DB_HOST, port: 8443 },
      }),
    ).toEqual({ host: "127.0.0.1", port: 40123, secure: true, password: token });
  });

  test("through an SSH tunnel a URL naming another host than the tunnel's far end is refused by name", () => {
    const token = randomUUID();
    let error: unknown;
    try {
      resolveConnection({
        connection: {
          host: "127.0.0.1",
          port: 40123,
          connectionString: `libsql://other.example.test:8443?authToken=${token}`,
        },
        tls: { mode: "verify-full" },
        tunnelFarEnd: { host: DB_HOST, port: 8443 },
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(LibSQLConfigError);
    expect((error as LibSQLConfigError).message).toBe(TUNNELLED_URL_REFUSAL);
    expect((error as LibSQLConfigError).message).not.toContain(token);
  });

  // The URL's host and the far end are compared as hosts, not as texts: case, brackets and an IPv6 literal's spelling
  // do not make them differ.
  test.each<[string, string]>([
    ["DB.Example.Test", DB_HOST],
    ["[::1]", "::1"],
    ["[0:0:0:0:0:0:0:1]", "[::1]"],
  ])("through an SSH tunnel a URL naming %s is the far end %s", (urlHost, farEnd) => {
    expect(
      resolveConnection({
        connection: { host: "127.0.0.1", port: 40123, connectionString: `libsql://${urlHost}:8443` },
        tunnelFarEnd: { host: farEnd, port: 8443 },
      }),
    ).toEqual({ host: "127.0.0.1", port: 40123, secure: true });
  });

  // A field of the wrong type is refused by name, never coerced: a numeric host or a text port never reaches the
  // transport. The refusal is a config error naming the field and carrying no value of it.
  test.each<[string, ConnectionFieldValues, string]>([
    ["host", { host: 8080 }, "The libSQL connection's host is not text"],
    ["user", { user: 1 }, "The libSQL connection's user is not text"],
    ["password", { password: true }, "The libSQL connection's password is not text"],
    ["connectionString", { connectionString: true }, "The libSQL connection's connectionString is not text"],
    ["port", { port: "8080" }, "The libSQL connection's port is not a number"],
  ])("refuses a %s of the wrong type by name, never coerced", (_name, connection, sentence) => {
    let error: unknown;
    try {
      resolveConnection({ connection });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(LibSQLConfigError);
    expect((error as LibSQLConfigError).kind).toBe("config");
    expect((error as LibSQLConfigError).message).toBe(sentence);
  });
});
