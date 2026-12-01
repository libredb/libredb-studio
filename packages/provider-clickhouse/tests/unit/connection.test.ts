/**
 * The endpoint an open resolves its connection into (src/connection.ts): the host and port dialled, whether the
 * request is HTTPS, the credential sent and the database every statement runs in.
 *
 * Ported by title from Studio's tests/integration/db/clickhouse-provider.test.ts at the parent of the move
 * (4ea90e7c0), which asserted the URL and the Basic credential the legacy `fetch` was handed, and the endpoint defaults
 * from Studio's tests/unit/db/clickhouse/http-transport.test.ts, which asserted the origin the legacy transport built.
 * The package's request takes the resolved endpoint instead, so the same facts are asserted on it here. Every host is a
 * reserved example name and every credential is made up at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ClickHouseConfigError } from "../../src/errors";
import {
  DEFAULT_PORT,
  DEFAULT_TLS_PORT,
  HOST_REQUIRED,
  pinnedDatabase,
  resolveConnection,
  TUNNELLED_URL_REFUSAL,
} from "../../src/connection";

const DB_HOST = "ch.example.test";

/** The refusal `run` throws, or a failed expectation when it throws none. */
function refusal(run: () => unknown): ClickHouseConfigError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ClickHouseConfigError);
    return error as ClickHouseConfigError;
  }
  throw new Error("expected a refusal");
}

describe("ClickHouse validation", () => {
  test("requires a host or a connection string", () => {
    expect(refusal(() => resolveConnection({ connection: { port: 8123 } })).message).toBe(HOST_REQUIRED);
  });

  test("does not require a database, because the server always has `default`", () => {
    const resolved = resolveConnection({ connection: { host: DB_HOST } });

    // No database is sent: the server answers in the user's own default database.
    expect(resolved).toEqual({ host: DB_HOST, port: DEFAULT_PORT, secure: false });
    // A statement the package writes itself names `default`, which every server has.
    expect(pinnedDatabase(resolved)).toBe("default");
  });

  test("sends the pinned database as a request parameter", () => {
    const resolved = resolveConnection({ connection: { host: DB_HOST, database: "demo" } });

    expect(resolved.database).toBe("demo");
    expect(pinnedDatabase(resolved)).toBe("demo");
  });

  test("lifts a hand-typed connection string into host, credentials and database", () => {
    const password = randomUUID();

    expect(
      resolveConnection({ connection: { connectionString: `http://reader:${password}@${DB_HOST}:9123/analytics` } }),
    ).toEqual({ host: DB_HOST, port: 9123, secure: false, user: "reader", password, database: "analytics" });
  });

  test("decodes percent-encoded credentials out of a clickhouse:// string", () => {
    const password = ["p@ss", randomUUID()].join("/");
    const resolved = resolveConnection({
      connection: { connectionString: `clickhouse://reader:${encodeURIComponent(password)}@${DB_HOST}:8123/demo` },
    });

    expect(resolved.user).toBe("reader");
    expect(resolved.password).toBe(password);
  });

  test("an https connection string switches scheme and takes the TLS default port", () => {
    expect(resolveConnection({ connection: { connectionString: `https://${DB_HOST}/default` } })).toEqual({
      host: DB_HOST,
      port: DEFAULT_TLS_PORT,
      secure: true,
      database: "default",
    });
  });

  test("an explicit http connection string overrides a leftover TLS setting", () => {
    expect(
      resolveConnection({ connection: { connectionString: `http://${DB_HOST}:8123/demo` }, tls: { mode: "require" } }),
    ).toMatchObject({ host: DB_HOST, port: 8123, secure: false });
  });

  test("a clickhouse:// connection string defers to the configured TLS setting", () => {
    expect(
      resolveConnection({ connection: { connectionString: `clickhouse://${DB_HOST}/demo` }, tls: { mode: "require" } }),
    ).toMatchObject({ host: DB_HOST, port: DEFAULT_TLS_PORT, secure: true });
    expect(resolveConnection({ connection: { connectionString: `clickhouse://${DB_HOST}/demo` } })).toMatchObject({
      port: DEFAULT_PORT,
      secure: false,
    });
  });

  test("keeps the configured fields when the connection string is unparsable", () => {
    const password = randomUUID();

    expect(
      resolveConnection({
        connection: {
          host: DB_HOST,
          port: 8123,
          user: "libredb",
          password,
          database: "demo",
          connectionString: "not a url",
        },
      }),
    ).toEqual({ host: DB_HOST, port: 8123, secure: false, user: "libredb", password, database: "demo" });
  });

  test("a URL component it leaves empty falls back to the connection's field", () => {
    const password = randomUUID();

    expect(
      resolveConnection({
        connection: {
          host: DB_HOST,
          user: "libredb",
          password,
          database: "demo",
          connectionString: `http://${DB_HOST}:8123`,
        },
      }),
    ).toEqual({ host: DB_HOST, port: 8123, secure: false, user: "libredb", password, database: "demo" });
  });

  test("a field of the wrong type is refused by name before anything is sent", () => {
    expect(refusal(() => resolveConnection({ connection: { host: DB_HOST, port: "8123" } })).message).toBe(
      "The ClickHouse connection's port is not a number",
    );
    expect(refusal(() => resolveConnection({ connection: { host: DB_HOST, user: 7 } })).message).toBe(
      "The ClickHouse connection's user is not text",
    );
  });

  test("a malformed percent escape in a typed URL is refused by the component's name, never its text", () => {
    // `%` followed by no two hex digits: the URL parser keeps it as written, and percent-decoding it fails.
    const marker = randomUUID();
    for (const [component, connectionString] of [
      ["user", `http://${marker}%ZZ@${DB_HOST}:8123/demo`],
      ["password", `http://reader:${marker}%E0%A4%A@${DB_HOST}:8123/demo`],
      ["database", `http://${DB_HOST}:8123/${marker}%`],
    ] as const) {
      const error = refusal(() => resolveConnection({ connection: { connectionString } }));

      expect(error.message).toBe(
        `The ClickHouse connection string's ${component} holds a malformed percent escape, so nothing was sent`,
      );
      expect(error.message).not.toContain(marker);
    }
  });
});

describe("ClickHouse endpoint defaults", () => {
  // The transport dials exactly what resolution answers, so the defaults the legacy transport applied are resolution's.
  test("defaults to the documented HTTP port on localhost", () => {
    // A URL typed with no host and no port is the one way a connection reaches the server's own defaults.
    expect(resolveConnection({ connection: { connectionString: "clickhouse://" } })).toEqual({
      host: "localhost",
      port: 8123,
      secure: false,
    });
  });

  test("uses the TLS port and scheme when the connection asks for SSL", () => {
    expect(resolveConnection({ connection: { host: DB_HOST }, tls: { mode: "require" } })).toEqual({
      host: DB_HOST,
      port: 8443,
      secure: true,
    });
  });

  test("keeps plain HTTP when SSL is explicitly disabled", () => {
    expect(resolveConnection({ connection: { host: DB_HOST }, tls: { mode: "disable" } })).toEqual({
      host: DB_HOST,
      port: 8123,
      secure: false,
    });
  });

  test("an explicit port wins over the scheme's default", () => {
    expect(resolveConnection({ connection: { host: DB_HOST, port: 9000 }, tls: { mode: "verify-full" } })).toEqual({
      host: DB_HOST,
      port: 9000,
      secure: true,
    });
  });
});

describe("a connection string beside an SSH tunnel", () => {
  test("through an SSH tunnel a URL's authority is not dialled: the host and port fields are the local end", () => {
    const password = randomUUID();

    expect(
      resolveConnection({
        connection: {
          host: "127.0.0.1",
          port: 40123,
          connectionString: `https://reader:${password}@${DB_HOST}:8443/demo`,
        },
        tunnelFarEnd: { host: DB_HOST, port: 8443 },
      }),
    ).toEqual({ host: "127.0.0.1", port: 40123, secure: true, user: "reader", password, database: "demo" });
  });

  test("through an SSH tunnel a URL naming another host than the tunnel's far end is refused by name", () => {
    expect(
      refusal(() =>
        resolveConnection({
          connection: { host: "127.0.0.1", port: 40123, connectionString: "http://other.example.test:8123/demo" },
          tunnelFarEnd: { host: DB_HOST, port: 8123 },
        }),
      ).message,
    ).toBe(TUNNELLED_URL_REFUSAL);
  });

  test("a far end is compared as a host: in either case, and an IPv6 literal bracketed or not", () => {
    expect(
      resolveConnection({
        connection: { host: "127.0.0.1", port: 40123, connectionString: "clickhouse://CH.Example.TEST/demo" },
        tunnelFarEnd: { host: DB_HOST, port: 8123 },
      }).host,
    ).toBe("127.0.0.1");
    expect(
      resolveConnection({
        connection: { host: "127.0.0.1", port: 40123, connectionString: "http://[2001:db8::1]:8123/demo" },
        tunnelFarEnd: { host: "2001:db8:0::1", port: 8123 },
      }).host,
    ).toBe("127.0.0.1");
  });
});
