/**
 * libSQL's provider, end to end through the record Studio's host serves: the real provider, the real Hrana transport
 * and the SDK's request against a fake libSQL server on a loopback listener (tests/helpers/hrana-server.ts).
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/libsql-provider.test.ts at the parent of the move),
 * whose every payload was captured on 2026-08-27 from BOTH deployments this one engine reaches: a self-hosted
 * `ghcr.io/tursodatabase/libsql-server` (sqld 0.24.33, SQLite 3.47.0) and a Turso Cloud database. The legacy suite
 * replaced `globalThis.fetch`; the package dials through the SDK's request, which never reads `fetch`, so the fake is a
 * real HTTP server instead, and every case below reaches it over a socket.
 *
 * Five measured behaviours drive what is asserted:
 *
 * 1. A FAILED STATEMENT IS AN HTTP 200 with the failure inside `results[]`, so the status is never the test.
 * 2. THE TWO DEPLOYMENTS WORD THE SAME REFUSAL DIFFERENTLY - "unsupported statement: VACUUM" against "SQL not allowed
 *    statement: VACUUM" - under one code, so nothing may key on the wording.
 * 3. `GET /version` IS A SQLD ROUTE TURSO CLOUD DOES NOT HAVE, and a deployment that publishes no version is not a
 *    broken one.
 * 4. AN AUTH FAILURE USES A DIFFERENT ENVELOPE (`{"error": "<string>"}`) and answers 401 with no token, 400 with a
 *    malformed one.
 * 5. `dbstat` ANSWERS ON BOTH, so per-table bytes here are measured.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { TUNNELLED_URL_REFUSAL } from "../../src/connection";
import { libsqlProviderImpl } from "../../src/provider";
import {
  type Cell,
  failure,
  type HranaServer,
  http,
  int,
  result,
  startHranaServer,
  text,
} from "../helpers/hrana-server";
import { callContext, type Opening, opened, openContext, query, refusalOf, rejection, served } from "../helpers/served";

/**
 * The fixture both deployments answered for, verbatim in shape: two tables, one user index, one foreign key, `dbstat`
 * populated.
 */
function answerFor(sql: string): Cell {
  if (/FROM sqlite_master\s+WHERE type = 'table'\s+AND name NOT LIKE/.test(sql) && /COUNT/.test(sql)) {
    return result([["table_count", null]], [[int(2)]]);
  }
  if (/FROM sqlite_master\s+WHERE type = 'table'/.test(sql)) {
    return result([["name", "TEXT"]], [[text("probe_customers")], [text("probe_orders")]]);
  }
  if (/type = 'index' AND name NOT LIKE/.test(sql)) return result([["index_count", null]], [[int(1)]]);
  if (/SELECT name, tbl_name FROM sqlite_master WHERE type = 'index'/.test(sql)) {
    return result(
      [
        ["name", "TEXT"],
        ["tbl_name", "TEXT"],
      ],
      [[text("idx_country"), text("probe_customers")]],
    );
  }
  if (/FROM dbstat/.test(sql)) {
    return result(
      [
        ["name", "TEXT"],
        ["bytes", null],
      ],
      [
        [text("probe_customers"), int(8192)],
        [text("idx_country"), int(4096)],
        [text("probe_orders"), int(270336)],
      ],
    );
  }
  if (/COUNT\(\*\) AS row_count FROM "probe_customers"/.test(sql)) return result([["row_count", null]], [[int(3)]]);
  if (/COUNT\(\*\) AS row_count FROM "probe_orders"/.test(sql)) return result([["row_count", null]], [[int(2000)]]);
  if (/pragma_index_list\('probe_customers'\)/.test(sql)) {
    return result(
      [
        ["seq", null],
        ["name", null],
        ["unique", null],
        ["origin", null],
      ],
      [
        [int(0), text("idx_country"), int(1), text("c")],
        [int(1), text("sqlite_autoindex_probe_customers_1"), int(1), text("pk")],
      ],
    );
  }
  if (/pragma_index_info\('idx_country'\)/.test(sql)) {
    return result(
      [
        ["seqno", null],
        ["cid", null],
        ["name", null],
      ],
      [[int(0), int(1), text("country")]],
    );
  }
  if (/pragma_page_count/.test(sql)) return result([["size_bytes", null]], [[int(282624)]]);
  if (/sqlite_version\(\)/.test(sql)) return result([["version", null]], [[text("3.47.0")]]);
  if (/PRAGMA integrity_check/.test(sql)) return result([["integrity_check", null]], [[text("ok")]]);
  if (/PRAGMA journal_mode/.test(sql)) return result([["journal_mode", null]], [[text("wal")]]);
  if (/^SELECT 1$/.test(sql)) return result([["1", null]], [[int(1)]]);

  return result([], []);
}

let server: HranaServer;

beforeAll(async () => {
  server = await startHranaServer(answerFor);
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.answer = answerFor;
  server.version = { status: 200, body: "sqld 0.24.33 (f8fb14f3 2026-08-11)" };
  server.received.length = 0;
});

/** A served session on the fake server, opened with `opening`. */
function connected(opening: Opening = {}) {
  return opened(server.port, opening);
}

/** Every statement the provider sent since the last reset, in order. */
function sentStatements(): string[] {
  return server.statements().map((statement) => statement.sql);
}

describe("LibSQLProvider configuration", () => {
  test("refuses a connection with neither a host nor a URL", async () => {
    const provider = served();
    const refused = await rejection(provider.open({ ...openContext(server.port), connection: { port: server.port } }));
    expect(refusalOf(refused)).toEqual({
      kind: "config",
      message: 'A host is required for libSQL (or a libsql:// URL in "connectionString")',
    });
  });

  test("refuses a libsql:// URL naming another host than the SSH tunnel's far end, before anything is sent", async () => {
    const provider = served();
    const refused = await rejection(
      provider.open(
        openContext(server.port, {
          connection: { connectionString: `libsql://other.example.test:${server.port}?authToken=${randomUUID()}` },
          tls: { mode: "disable" },
          tunnelFarEnd: { host: "db.example.test", port: 8080 },
        }),
      ),
    );

    expect(refusalOf(refused)).toEqual({ kind: "config", message: TUNNELLED_URL_REFUSAL });
    expect(server.received).toEqual([]);
  });

  test("a libsql:// URL connects with its token as bearer and no user", async () => {
    const token = randomUUID();
    const { provider, handle } = await connected({
      connection: {
        host: undefined,
        port: undefined,
        user: "ignored",
        connectionString: `libsql://127.0.0.1:${server.port}?authToken=${token}`,
      },
      // A URL implies TLS; this case states `disable` so the loopback server is reached over plain HTTP.
      tls: { mode: "disable" },
    });

    expect(server.received.map((one) => [one.path, one.authorization])).toEqual([["/v2/pipeline", `Bearer ${token}`]]);
    await provider.close(handle, callContext());
  });

  test("connects with the cheapest statement there is, not a health route", async () => {
    await connected();

    expect(sentStatements()).toEqual(["SELECT 1"]);
  });

  test("reports a missing token as an authentication failure, not a connection one", async () => {
    // 401, and the envelope is `{"error": "<string>"}` rather than the statement
    // shape - captured from Turso Cloud with no Authorization header.
    server.answer = () =>
      http(401, JSON.stringify({ error: "Unauthorized: `unauthorized access attempt on database: empty JWT token`" }));

    expect(refusalOf(await rejection(connected())).kind).toBe("authentication");
  });

  test("reports a malformed token as an authentication failure even though the status is 400", async () => {
    server.answer = () => http(400, JSON.stringify({ error: "JWT error: InvalidToken" }));

    // A UUID is not a JWT, so the server reads it as malformed.
    expect(refusalOf(await rejection(connected({ connection: { password: randomUUID() } }))).kind).toBe(
      "authentication",
    );
  });

  test("the open's probe waits the statement timeout it is handed, never past the deadline", async () => {
    server.hang = (sql) => sql === "SELECT 1";
    try {
      const context = { ...openContext(server.port), statementTimeoutMs: 50 };
      const refused = refusalOf(await rejection(served().open(context)));
      expect(refused.kind).toBe("connection");
      expect(refused.message).toBe(
        "Failed to connect to libSQL: libSQL request failed: The request did not finish within its time limit",
      );
      expect(context.signal.aborted).toBe(false);

      // A statement timeout longer than the time left: the open's deadline still ends the probe.
      const bounded = {
        ...openContext(server.port),
        deadline: Date.now() + 50,
        signal: AbortSignal.timeout(50),
        statementTimeoutMs: 3_600_000,
      };
      const ended = refusalOf(await rejection(served().open(bounded)));
      expect(ended.kind).toBe("connection");
    } finally {
      server.hang = () => false;
    }
  });

  test("reports an unreachable server as a connection failure naming host and port", async () => {
    const closed = await startHranaServer(answerFor);
    const port = closed.port;
    await closed.close();

    const refused = refusalOf(await rejection(opened(port)));
    expect(refused.kind).toBe("connection");
    expect(refused.message).toBe(
      `Failed to connect to libSQL: libSQL request failed: connection refused at 127.0.0.1:${port}`,
    );
  });
});

/**
 * Which credential a connection sends, through the real provider: the open builds the transport from the resolved
 * connection, so this is where a `user` either reaches the header or is lost on the way.
 *
 * sqld's legacy HTTP Basic auth (`SQLD_HTTP_AUTH="basic:<base64(user:password)>"`) pairs a user with a password, so a
 * connection that names a user sends the pair as Basic. A `libsql://` URL authenticates with the token it carries, so
 * a `user` beside it is ignored and the URL path keeps sending a bearer token.
 */
describe("LibSQLProvider credentials", () => {
  function authorizations(): (string | null)[] {
    return server.received.map((one) => one.authorization);
  }

  test("sends a user and password as HTTP Basic on the connect probe and on every query after it", async () => {
    const user = "libsql";
    const password = randomUUID();
    const { provider, handle } = await connected({ connection: { user, password } });
    await query(provider, handle, "SELECT 1");

    const basic = `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
    expect(authorizations()).toEqual([basic, basic]);
  });

  test("keeps the bearer token when the connection names no user", async () => {
    const token = randomUUID();
    await connected({ connection: { password: token } });

    expect(authorizations()).toEqual([`Bearer ${token}`]);
  });

  test("keeps a libsql:// URL's token as the bearer credential when the connection also names a user", async () => {
    const token = randomUUID();
    await connected({
      connection: {
        host: undefined,
        port: undefined,
        user: "ignored",
        connectionString: `libsql://127.0.0.1:${server.port}?authToken=${token}`,
      },
      tls: { mode: "disable" },
    });

    expect(authorizations()).toEqual([`Bearer ${token}`]);
  });

  test("keeps a libsql:// URL's own password as the bearer credential, its user name ignored", async () => {
    const secret = randomUUID();
    await connected({
      connection: {
        host: undefined,
        port: undefined,
        user: "also-ignored",
        connectionString: `libsql://url-user:${encodeURIComponent(`${secret}@`)}@127.0.0.1:${server.port}`,
      },
      tls: { mode: "disable" },
    });

    expect(authorizations()).toEqual([`Bearer ${secret}@`]);
  });

  test("drops the user of a connection whose connection string does not parse, so it sends no Basic header", async () => {
    // The string is ignored and the host and port fields are used (backlog D232), but the user is dropped
    // as on every connection-string path, so the password still goes out as a bearer token.
    const token = randomUUID();
    await connected({ connection: { user: "dropped", password: token, connectionString: "not a url" } });

    expect(authorizations()).toEqual([`Bearer ${token}`]);
  });

  test("reports a Basic credential the server refused as an authentication failure", async () => {
    // The body sqld's source builds for a refused Basic credential, AuthError::BasicRejected inside
    // Error::AuthError, answered 401 (`libsql-server/src/error.rs` and `src/auth/errors.rs` at
    // libsql-server-v0.24.32). Read from the source rather than captured live; the provider keys on the status.
    server.answer = () =>
      http(401, JSON.stringify({ error: "Unauthorized: `The `Basic` HTTP authentication credentials were rejected`" }));

    expect(refusalOf(await rejection(connected({ connection: { user: "libsql", password: randomUUID() } }))).kind).toBe(
      "authentication",
    );
  });
});

describe("LibSQLProvider query", () => {
  test("returns rows, declared fields and the types the engine declared", async () => {
    const { provider, handle } = await connected();

    const answer = await query(provider, handle, "SELECT name, type FROM sqlite_master WHERE type = 'table'");

    expect(answer.rows).toEqual([{ name: "probe_customers" }, { name: "probe_orders" }]);
    expect(answer.columns).toEqual([{ name: "name", type: "TEXT" }]);
    expect(answer.pageApplied).toBe(false);
  });

  test("a repeated or empty column name keeps its own value and type", async () => {
    // The shape sqld answers for `SELECT o.id, c.id, 1 AS "" ...`: two columns declared `id`
    // and one declared with an empty name. Keyed by name, the second id replaced the first.
    const { provider, handle } = await connected();
    server.answer = () =>
      result(
        [
          ["id", "INTEGER"],
          ["id", "INTEGER"],
          ["", null],
        ],
        [[int(100), int(1), int(7)]],
      );

    const answer = await query(
      provider,
      handle,
      'SELECT o.id, c.id, 1 AS "" FROM probe_orders o JOIN probe_customers c',
    );

    expect(answer.columns).toEqual([
      { name: "id", type: "INTEGER" },
      { name: "id (2)", type: "INTEGER" },
      { name: "(No column name)" },
    ]);
    expect(answer.rows).toEqual([{ id: 100, "id (2)": 1, "(No column name)": 7 }]);
  });

  test("omits columnTypes entirely when the engine declared none", async () => {
    const { provider, handle } = await connected();

    const answer = await query(provider, handle, "SELECT sqlite_version() AS version");

    expect(answer.rows).toEqual([{ version: "3.47.0" }]);
    expect(answer.columns).toEqual([{ name: "version" }]);
  });

  test("counts a write by what the engine says it changed", async () => {
    const { provider, handle } = await connected();
    server.answer = () => result([], [], { affected_row_count: 3, last_insert_rowid: "12" });

    const answer = await query(provider, handle, "DELETE FROM probe_orders WHERE id < 4");

    expect(answer.rowCount).toBe(3);
    expect(answer.rows).toEqual([]);
  });

  test("binds positional parameters as the protocol requires", async () => {
    const { provider, handle } = await connected();

    await query(provider, handle, "SELECT * FROM probe_customers WHERE country = ?", ["tr"]);

    const sent = JSON.parse(server.received[1]?.body ?? "{}") as { requests: { stmt?: { args?: unknown[] } }[] };
    expect(sent.requests[0]?.stmt?.args).toEqual([{ type: "text", value: "tr" }]);
  });

  test("hands a past-2^53 key back as its exact digits and binds those digits back as the integer", async () => {
    // The whole inline-grid round trip through the real provider: read the key out
    // of a row, then send that very value back in the WHERE clause. Measured against
    // sqld 0.24.33 on 2026-09-18: bound as TEXT this matched 0 rows on a column with
    // no affinity (BLOB or undeclared), so the editor reported nothing changed;
    // bound as an integer it matches the one row, on every column declaration.
    const { provider, handle } = await connected();
    server.answer = () => result([["id", null]], [[int("9007199254740993")]]);

    const read = await query(provider, handle, 'SELECT id FROM "probe_orders"');
    const key = read.rows[0]?.id;
    expect(key).toBe("9007199254740993");

    server.answer = () => result([], [], { affected_row_count: 1 });
    await query(provider, handle, 'UPDATE "probe_orders" SET note = ? WHERE id = ?', ["duzenlendi", key]);

    const sent = JSON.parse(server.received.at(-1)?.body ?? "{}") as { requests: { stmt?: { args?: unknown[] } }[] };
    expect(sent.requests[0]?.stmt?.args).toEqual([
      { type: "text", value: "duzenlendi" },
      { type: "integer", value: "9007199254740993" },
    ]);
  });

  test("hands a BLOB to the wire as bytes", async () => {
    // Measured against sqld 0.24.33 on 2026-10-04: `x'DEADBEEF00FF'` answers
    // `{"type":"blob","base64":"3q2+7wD/"}` and `x''` answers base64 "". The cell crosses the host as the value
    // codec's bytes, which Studio's routes answer in the form its grid and exports read (the SQL export writing it
    // back as X'..' is Studio's own case, on a planted engine).
    const { provider, handle } = await connected();
    server.answer = () =>
      result(
        [
          ["bin", "BLOB"],
          ["empty", "BLOB"],
        ],
        [
          [
            { type: "blob", base64: "3q2+7wD/" },
            { type: "blob", base64: "" },
          ],
        ],
      );

    const read = await query(provider, handle, "SELECT bin, empty FROM t_types");

    expect(read.rows).toEqual([
      { bin: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]), empty: new Uint8Array([]) },
    ]);
  });

  test("still binds an ordinary key that happens to be all digits as text", async () => {
    const { provider, handle } = await connected();

    await query(provider, handle, 'UPDATE "probe_customers" SET country = ? WHERE code = ?', ["tr", "007"]);

    const sent = JSON.parse(server.received.at(-1)?.body ?? "{}") as { requests: { stmt?: { args?: unknown[] } }[] };
    expect(sent.requests[0]?.stmt?.args).toEqual([
      { type: "text", value: "tr" },
      { type: "text", value: "007" },
    ]);
  });

  test("surfaces SQLite's own wording for a statement the engine rejected", async () => {
    const { provider, handle } = await connected();
    server.answer = () => failure("SQLite error: no such table: nope", "SQLITE_UNKNOWN");

    expect(refusalOf(await rejection(query(provider, handle, "SELECT * FROM nope")))).toEqual({
      kind: "query",
      message: "SQLite error: no such table: nope",
    });
  });

  test("surfaces a refusal the same way whichever deployment worded it", async () => {
    // sqld says "unsupported statement"; Turso Cloud says "SQL not allowed
    // statement". Both are SQL_PARSE_ERROR and both must reach the user verbatim.
    for (const message of [
      "SQL string could not be parsed: unsupported statement: VACUUM",
      "SQL not allowed statement: VACUUM",
    ]) {
      server.answer = answerFor;
      // oxlint-disable-next-line no-await-in-loop -- one deployment's wording at a time, each on its own session.
      const { provider, handle } = await connected();
      server.answer = () => failure(message, "SQL_PARSE_ERROR");

      // oxlint-disable-next-line no-await-in-loop -- the refusal of this deployment's wording, before the next.
      expect(refusalOf(await rejection(query(provider, handle, "VACUUM")))).toEqual({ kind: "query", message });
    }
  });
});

describe("LibSQLProvider monitoring", () => {
  test("names the server version and the SQLite it embeds", async () => {
    const { provider, handle } = await connected();

    const answer = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());

    expect(answer).toMatchObject({
      overview: {
        version: "sqld 0.24.33 (f8fb14f3 2026-08-11) (SQLite 3.47.0)",
        databaseSize: "276 KB",
        tableCount: 2,
        indexCount: 1,
        maxConnections: 0,
      },
    });
  });

  test("shows the SQLite version alone on Turso Cloud, where /version does not exist", async () => {
    server.version = { status: 404, body: JSON.stringify({ error: 'route not found: ["version"]' }) };
    const { provider, handle } = await connected();

    expect(await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: { version: "SQLite 3.47.0" },
    });
  });

  test("the version probe answers no version on a redirect, which it never follows", async () => {
    server.version = { status: 302, body: "", headers: { location: "http://elsewhere.example.test/version" } };
    const { provider, handle } = await connected();

    expect(await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: { version: "SQLite 3.47.0" },
    });
    expect(server.received.filter((one) => one.path === "/version")).toHaveLength(1);
  });

  test("reports the integrity check and journal mode, and no invented cache ratio", async () => {
    const { provider, handle } = await connected();

    const health = await provider.health(handle, callContext());

    expect(health.databaseSize).toBe("276 KB");
    expect(health.cacheHitRatio).toBe("N/A");
    expect(health.slowQueries.map((entry) => entry.query)).toEqual(["Integrity: OK", "Journal Mode: wal"]);
    expect(health.activeSessions).toEqual([]);
  });

  test("splits measured pages between tables and their indexes", async () => {
    const { provider, handle } = await connected();

    const answer = (await provider.monitoring?.panel?.(handle, { panel: "tables" }, callContext())) as {
      tables: unknown[];
    };

    expect(answer.tables[0]).toMatchObject({
      tableName: "probe_customers",
      tableSizeBytes: 8192,
      indexSizeBytes: 4096,
    });
    expect(answer.tables[1]).toMatchObject({ tableName: "probe_orders", rowCount: 2000, totalSizeBytes: 270336 });
  });

  test("reports the user index with its columns and measured bytes", async () => {
    const { provider, handle } = await connected();

    expect(await provider.monitoring?.panel?.(handle, { panel: "indexes" }, callContext())).toEqual({
      indexes: [
        {
          schemaName: "main",
          tableName: "probe_customers",
          indexName: "idx_country",
          columns: ["country"],
          isUnique: true,
          isPrimary: false,
          indexSize: "4 KB",
          indexSizeBytes: 4096,
          scans: 0,
        },
      ],
    });
  });

  test("reports the one database as storage, from its own page counters", async () => {
    const { provider, handle } = await connected();

    expect(await provider.monitoring?.panel?.(handle, { panel: "storage" }, callContext())).toEqual({
      storage: [{ name: "main", size: "276 KB", sizeBytes: 282624 }],
    });
  });

  test("a token that expires mid-session fails every monitoring read and the integrity check as authentication", async () => {
    const { provider, handle } = await connected();
    server.answer = () => http(401, JSON.stringify({ error: "JWT error: ExpiredSignature" }));

    const reads: [string, () => Promise<unknown>][] = [
      ["health", () => provider.health(handle, callContext())],
      [
        "overview",
        () => provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext()) as Promise<unknown>,
      ],
      ["tables", () => provider.monitoring?.panel?.(handle, { panel: "tables" }, callContext()) as Promise<unknown>],
      ["indexes", () => provider.monitoring?.panel?.(handle, { panel: "indexes" }, callContext()) as Promise<unknown>],
      ["storage", () => provider.monitoring?.panel?.(handle, { panel: "storage" }, callContext()) as Promise<unknown>],
      ["check", () => provider.maintenance?.run?.(handle, { operation: "check" }, callContext()) as Promise<unknown>],
    ];
    for (const [name, read] of reads) {
      // oxlint-disable-next-line no-await-in-loop -- each read's refusal is checked before the next is sent.
      const refused = refusalOf(await rejection(read()));
      expect([name, refused.kind]).toEqual([name, "authentication"]);
      expect(refused.message).toContain("ExpiredSignature");
    }
  });
});

describe("LibSQLProvider runMaintenance", () => {
  test("runs a bare REINDEX, and a targeted one against the named table", async () => {
    const { provider, handle } = await connected();
    server.received.length = 0;

    expect(await provider.maintenance?.run?.(handle, { operation: "reindex" }, callContext())).toMatchObject({
      success: true,
    });
    expect(
      await provider.maintenance?.run?.(handle, { operation: "reindex", target: "probe_customers" }, callContext()),
    ).toMatchObject({ success: true });
    // A container is ignored - the connection resolves names against its one attached database, exactly as Studio's
    // SQLite provider does.
    expect(
      await provider.maintenance?.run?.(
        handle,
        { operation: "reindex", target: "probe_customers", container: "main" },
        callContext(),
      ),
    ).toMatchObject({ success: true });

    expect(sentStatements()).toEqual(["REINDEX", 'REINDEX "probe_customers"', 'REINDEX "probe_customers"']);
  });

  test("reads the integrity check's ANSWER rather than its status", async () => {
    const { provider, handle } = await connected();

    expect(await provider.maintenance?.run?.(handle, { operation: "check" }, callContext())).toMatchObject({
      success: true,
      message: "ok",
    });
  });

  test("reports a corrupt database as a failed check, even though the statement succeeded", async () => {
    server.answer = (sql) =>
      /integrity_check/.test(sql)
        ? result([["integrity_check", null]], [[text("*** in database main ***")]])
        : answerFor(sql);
    const { provider, handle } = await connected();

    expect(await provider.maintenance?.run?.(handle, { operation: "check" }, callContext())).toMatchObject({
      success: false,
      message: "*** in database main ***",
    });
  });

  test("refuses VACUUM here rather than relaying the server's refusal", async () => {
    // The host refuses an operation the manifest does not list before it calls the package, so the package's own
    // refusal is reached on the implementation itself.
    const impl = libsqlProviderImpl();
    const { handle } = await impl.open(openContext(server.port));
    server.received.length = 0;

    const refused = refusalOf(await rejection(impl.maintenance?.run?.(handle, { operation: "vacuum" }, callContext())));

    expect(refused.message).toMatch(/do not accept VACUUM/);
    // Nothing was sent: the refusal is ours, so the user is not told about a
    // statement they never asked for.
    expect(sentStatements()).toEqual([]);
    await impl.close(handle, callContext());
  });

  test("refuses ANALYZE and OPTIMIZE for the same measured reason", async () => {
    const impl = libsqlProviderImpl();
    const { handle } = await impl.open(openContext(server.port));

    expect(
      refusalOf(await rejection(impl.maintenance?.run?.(handle, { operation: "analyze" }, callContext()))).message,
    ).toMatch(/do not accept ANALYZE/);
    expect(
      refusalOf(await rejection(impl.maintenance?.run?.(handle, { operation: "optimize" }, callContext()))).message,
    ).toMatch(/do not accept OPTIMIZE/);
    await impl.close(handle, callContext());
  });
});
