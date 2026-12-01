/**
 * The endpoint an open resolves its connection into (src/connection.ts): the host and port dialled, whether the
 * request is HTTPS, the credential sent and the database every statement runs in.
 *
 * Ported by title from Studio's tests/integration/db/clickhouse-provider.test.ts at the parent of the move
 * (4ea90e7c0), which asserted the URL and the Basic credential the legacy `fetch` was handed. The package's request
 * takes the resolved endpoint instead, so the same facts are asserted on it here. Every host is a reserved example
 * name and every credential is made up at run time.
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
