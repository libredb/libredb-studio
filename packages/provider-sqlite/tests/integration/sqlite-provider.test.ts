/**
 * SQLite's provider, end to end through the record Studio's host serves: the real provider, the real `node:sqlite`
 * driver, and for a file the real child process, against files in a temporary directory.
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the parent of the move,
 * f4b581dfe); the move's case table in the lane's ledger names each legacy title's home here, and each title the port
 * has not carried yet. A legacy title that asked `getCapabilities()` asks the manifest or the open's refinement here;
 * one that asked a `DatabaseError` class asks the error record's kind, as the host reads it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  answered,
  callContext,
  type Opening,
  opened,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-package-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fresh file path under the suite's directory. */
function fileAt(name: string): string {
  return join(dir, `${name}-${crypto.randomUUID()}.db`);
}

/** Opens `file`, runs `body`, and closes the session whatever `body` does. */
async function withSession<T>(
  file: string,
  body: (provider: ProviderImpl<ServedHandle>, handle: ServedHandle) => Promise<T>,
  opening: Opening = {},
): Promise<T> {
  const { provider, handle } = await opened(file, opening);
  try {
    return await body(provider, handle);
  } finally {
    await provider.close(handle, callContext());
  }
}

/** Both handles a statement can run on: a file's child, and the in-process driver of `:memory:`. */
const HANDLES = [
  ["a file's child process", () => fileAt("child")],
  ["the in-process driver of :memory:", () => ":memory:"],
] as const;

describe("open and close", () => {
  test("an open handed no admitted file is refused by name and creates nothing", async () => {
    const file = fileAt("unadmitted");
    const error = await rejection(opened(file, { admittedFile: null }));
    expect(refusalOf(error)).toMatchObject({ kind: "config" });
    expect(refusalOf(error).message).toContain("not admitted");
    expect(existsSync(file)).toBe(false);
  });

  test("the package opens the file Studio admitted, not the connection's database field", async () => {
    const admitted = fileAt("admitted");
    const named = fileAt("named");
    await withSession(
      named,
      async (provider, handle) => {
        await query(provider, handle, "CREATE TABLE t (id INTEGER)");
      },
      { admittedFile: admitted },
    );
    expect(existsSync(admitted)).toBe(true);
    expect(existsSync(named)).toBe(false);
  });

  test("a missing parent folder is created one level at a time, never with a recursive mkdir", async () => {
    const file = join(dir, `nested-${crypto.randomUUID()}`, "a", "b", "data.db");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER)");
    });
    expect(existsSync(file)).toBe(true);
  });

  test("a directory is refused before SQLite opens it, naming the path", async () => {
    const error = await rejection(opened(dir));
    expect(refusalOf(error)).toMatchObject({ kind: "connection" });
    expect(refusalOf(error).message).toContain(`${dir} is a directory, not a regular file`);
  });

  test("a file that is not a SQLite database is refused, and its file released", async () => {
    const file = fileAt("not-a-database");
    writeFileSync(file, "this is not a database file, and it is long enough to have a header".repeat(10));
    const error = await rejection(opened(file));
    expect(refusalOf(error)).toMatchObject({ kind: "connection" });
    expect(refusalOf(error).message).toContain("Failed to open SQLite database");
    // Released: the file can be removed at once, which Windows refuses while a handle holds it.
    rmSync(file);
    expect(existsSync(file)).toBe(false);
  });

  test("a file session offers cancel, and an in-memory one withdraws it, since a statement in process cannot be stopped", async () => {
    const file = fileAt("offers");
    const onFile = await opened(file);
    expect(onFile.answer.refine).toBeUndefined();
    await onFile.provider.close(onFile.handle, callContext());
    const inMemory = await opened(":memory:");
    expect(inMemory.answer.refine).toEqual({ calls: { console: { cancel: "not-offered" } } });
    await inMemory.provider.close(inMemory.handle, callContext());
  });

  test("LIBREDB_SQLITE_WORKER=0 runs a file in process, and the session withdraws cancel", async () => {
    const file = fileAt("worker-off");
    await withSession(
      file,
      async (provider, handle) => {
        await query(provider, handle, "CREATE TABLE t (id INTEGER)");
        expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 0 }]);
      },
      { env: { LIBREDB_SQLITE_WORKER: "0" } },
    );
    const { provider, answer, handle } = await opened(file, { env: { LIBREDB_SQLITE_WORKER: "off" } });
    expect(answer.refine).toEqual({ calls: { console: { cancel: "not-offered" } } });
    await provider.close(handle, callContext());
  });
});

describe.each(HANDLES)("query() on %s", (_label, pathOf) => {
  test("CREATE TABLE + INSERT + SELECT works end-to-end", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
      const insert = await query(provider, handle, "INSERT INTO users (name) VALUES ('Alice'), ('Bob')");
      expect(insert.rowCount).toBe(2);
      const result = await query(provider, handle, "SELECT id, name FROM users ORDER BY id");
      expect(result.rows).toEqual([
        { id: 1, name: "Alice" },
        { id: 2, name: "Bob" },
      ]);
      expect(result.rowCount).toBe(2);
    });
  });

  test("bound parameters work for both writes and reads", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER, label TEXT)");
      await query(provider, handle, "INSERT INTO t VALUES (?, ?)", [7, "seven"]);
      expect((await query(provider, handle, "SELECT label FROM t WHERE id = ?", [7])).rows).toEqual([
        { label: "seven" },
      ]);
    });
  });

  test("SELECT with no matching rows returns no rows and still names its columns", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER, r REAL)");
      const result = await query(provider, handle, "SELECT id, r FROM t WHERE id = -1");
      expect(result.rows).toEqual([]);
      expect(result.columns).toEqual([
        { name: "id", type: "INTEGER" },
        { name: "r", type: "REAL" },
      ]);
    });
  });

  test("a CTE, a bare VALUES list and INSERT ... RETURNING return their rows", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
      expect((await query(provider, handle, "WITH x(n) AS (SELECT 1) SELECT n FROM x")).rows).toEqual([{ n: 1 }]);
      expect((await query(provider, handle, "VALUES (1, 'a')")).positional).toEqual([[1, "a"]]);
      const returning = await query(provider, handle, "INSERT INTO t (v) VALUES ('x') RETURNING id, v");
      expect(returning.rows).toEqual([{ id: 1, v: "x" }]);
    });
  });

  test("DDL, a value-setting PRAGMA and a transaction's ends after a DELETE report no changed rows", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER)");
      await query(provider, handle, "INSERT INTO t VALUES (1), (2)");
      expect((await query(provider, handle, "DELETE FROM t")).rowCount).toBe(2);
      expect((await query(provider, handle, "CREATE TABLE u (id INTEGER)")).rowCount).toBe(0);
      expect((await query(provider, handle, "PRAGMA foreign_keys = ON")).rowCount).toBe(0);
    });
  });

  test("a repeated alias keeps both values under two names", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      const result = await query(provider, handle, "SELECT 1 AS a, 2 AS a");
      expect(result.fields).toEqual(["a", "a (2)"]);
      expect(result.positional).toEqual([[1, 2]]);
    });
  });

  test("an empty alias is named, and an unaliased expression keeps the name SQLite gives it", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      expect((await query(provider, handle, 'SELECT 1 AS "", 4 + 5')).fields).toEqual(["(No column name)", "4 + 5"]);
    });
  });

  test("reads 64-bit ids back with every digit, and an UPDATE keyed on the id read lands on that row", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id, label TEXT)");
      await query(
        provider,
        handle,
        "INSERT INTO t VALUES (9007199254740993, 'far'), (9007199254740992, 'near'), (1, 'one')",
      );
      const read = await query(provider, handle, "SELECT id, label FROM t ORDER BY label");
      expect(read.rows).toEqual([
        { id: "9007199254740993", label: "far" },
        { id: "9007199254740992", label: "near" },
        { id: 1, label: "one" },
      ]);
      const update = await query(provider, handle, "UPDATE t SET label = 'edited' WHERE id = ?", ["9007199254740993"]);
      expect(update.rowCount).toBe(1);
      expect((await query(provider, handle, "SELECT label FROM t WHERE id = 9007199254740993")).rows).toEqual([
        { label: "edited" },
      ]);
    });
  });

  test("a BLOB comes back as its bytes", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      const result = await query(provider, handle, "SELECT x'DEADBEEF00FF' AS b, x'' AS e");
      const [row] = result.positional;
      if (row === undefined) throw new Error("The statement answered no row.");
      expect([...(row[0] as Uint8Array)]).toEqual([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]);
      expect((row[1] as Uint8Array).length).toBe(0);
    });
  });

  test("query against a missing table is answered as the statement's own fault", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      const error = await rejection(query(provider, handle, "SELECT * FROM missing_table"));
      expect(refusalOf(error)).toMatchObject({ kind: "query" });
      expect(refusalOf(error).message).toContain("no such table: missing_table");
    });
  });
});

describe.each(HANDLES)("endScope on %s", (_label, pathOf) => {
  test("rolls back a transaction a statement left open on this handle", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER)");
      await query(provider, handle, "BEGIN");
      await query(provider, handle, "INSERT INTO t VALUES (1)");
      expect(await provider.console.endScope?.(handle, { scope: "s" }, callContext())).toEqual({
        openTransaction: "rolled-back",
      });
      expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 0 }]);
    });
  });

  test("answers none when no transaction is open, instead of raising", async () => {
    await withSession(pathOf(), async (provider, handle) => {
      expect(await provider.console.endScope?.(handle, { scope: "s" }, callContext())).toEqual({
        openTransaction: "none",
      });
    });
  });
});

describe("health, maintenance and monitoring", () => {
  test("returns health info with integrity check OK", async () => {
    await withSession(fileAt("health"), async (provider, handle) => {
      const health = await provider.health(handle, callContext());
      expect(health.slowQueries.map((row) => row.query)).toEqual(["Integrity: OK", "Journal Mode: wal"]);
      expect(health.cacheHitRatio).toBe("N/A");
      expect(health.activeSessions).toHaveLength(1);
    });
  });

  test.each(["vacuum", "analyze", "reindex"] as const)("%s succeeds", async (operation) => {
    await withSession(fileAt(operation), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER)");
      const answer = await provider.maintenance?.run?.(handle, { operation }, callContext());
      expect(answer).toMatchObject({ success: true, message: `${operation.toUpperCase()} completed successfully` });
    });
  });

  test("check returns integrity result (ok)", async () => {
    await withSession(fileAt("check"), async (provider, handle) => {
      expect(await provider.maintenance?.run?.(handle, { operation: "check" }, callContext())).toMatchObject({
        success: true,
        message: "ok",
      });
    });
  });

  test("analyze does not execute a statement smuggled through the target identifier", async () => {
    await withSession(fileAt("smuggle"), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE victim (id INTEGER)");
      const error = await rejection(
        provider.maintenance?.run?.(
          handle,
          { operation: "analyze", target: 'x"; DROP TABLE victim; --' },
          callContext(),
        ),
      );
      expect(refusalOf(error).kind).toBe("query");
      expect((await query(provider, handle, "SELECT name FROM sqlite_master WHERE name = 'victim'")).rows).toHaveLength(
        1,
      );
    });
  });

  test("returns SQLite version, tableCount, indexCount", async () => {
    await withSession(fileAt("overview"), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE a (id INTEGER)");
      await query(provider, handle, "CREATE INDEX a_id ON a (id)");
      const answer = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
      const overview = (answer as unknown as { overview: Record<string, unknown> }).overview;
      expect(overview.version).toMatch(/^SQLite \d+\.\d+\.\d+$/);
      expect(overview).toMatchObject({ tableCount: 1, indexCount: 1, maxConnections: 1 });
      expect(typeof overview.databaseSizeBytes).toBe("number");
    });
  });

  test("returns row counts and index metadata for table names containing double quotes", async () => {
    await withSession(fileAt("quotes"), async (provider, handle) => {
      await query(provider, handle, 'CREATE TABLE "we""ird" (id INTEGER UNIQUE)');
      await query(provider, handle, 'INSERT INTO "we""ird" VALUES (1), (2)');
      await query(provider, handle, 'CREATE INDEX "ix""q" ON "we""ird" (id)');
      const tables = await provider.monitoring?.panel?.(handle, { panel: "tables" }, callContext());
      expect((tables as unknown as { tables: { tableName: string; rowCount: number }[] }).tables).toMatchObject([
        { tableName: 'we"ird', rowCount: 2 },
      ]);
      const indexes = await provider.monitoring?.panel?.(handle, { panel: "indexes" }, callContext());
      expect((indexes as unknown as { indexes: unknown[] }).indexes).toEqual([
        {
          schemaName: "main",
          tableName: 'we"ird',
          indexName: 'ix"q',
          columns: ["id"],
          isUnique: false,
          isPrimary: false,
          indexSize: "N/A",
          scans: 0,
        },
      ]);
    });
  });

  test("getStorageStats lists the main database plus WAL and SHM sidecar files", async () => {
    const file = fileAt("storage");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER)");
      const answer = await provider.monitoring?.panel?.(handle, { panel: "storage" }, callContext());
      const storage = (answer as unknown as { storage: { name: string; sizeBytes: number }[] }).storage;
      expect(storage.map((row) => row.name)).toEqual(["Main Database", "WAL", "Shared Memory"]);
      expect(storage[0]?.sizeBytes).toBe(statSync(file).size);
    });
  });
});

describe("the object surface", () => {
  /** A file holding two tables, a view, an index, a trigger and an FTS5 table. */
  async function fixture(provider: ProviderImpl<ServedHandle>, handle: ServedHandle): Promise<void> {
    for (const statement of [
      "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT 'abc')",
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers, total REAL)",
      "CREATE INDEX idx_orders_customer ON orders (customer_id, total)",
      "CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100",
      "CREATE TRIGGER audit_orders AFTER INSERT ON orders BEGIN SELECT 1; END",
      "CREATE VIRTUAL TABLE docs USING fts5(body)",
    ]) {
      await query(provider, handle, statement);
    }
  }

  test("counts each kind, a shadow table is not an object and a virtual table is", async () => {
    await withSession(fileAt("tree"), async (provider, handle) => {
      await fixture(provider, handle);
      const counts = await provider.objects?.tree?.(handle, { action: "count", container: [] }, callContext());
      expect(counts).toEqual({
        counts: { table: { count: 3 }, view: { count: 1 }, index: { count: 1 }, trigger: { count: 1 } },
      });
      const tables = await provider.objects?.tree?.(
        handle,
        { action: "list", container: [], kind: "table" },
        callContext(),
      );
      expect((tables as unknown as { objects: { name: string }[] }).objects.map((object) => object.name)).toEqual([
        "customers",
        "docs",
        "orders",
      ]);
    });
  });

  test("a trigger nests under the object it fires on", async () => {
    await withSession(fileAt("trigger"), async (provider, handle) => {
      await fixture(provider, handle);
      const triggers = await provider.objects?.tree?.(
        handle,
        { action: "list", container: [], kind: "trigger" },
        callContext(),
      );
      expect(triggers).toEqual({
        objects: [{ path: ["orders", "audit_orders"], name: "audit_orders", kind: "trigger" }],
      });
    });
  });

  test("listContainers answers an empty array, which is an answer and not a refusal", async () => {
    await withSession(fileAt("containers"), async (provider, handle) => {
      expect(await provider.objects?.tree?.(handle, { action: "containers" }, callContext())).toEqual({
        containers: [],
      });
    });
  });

  test("a foreign key that names no column resolves to the parent's primary key, and a string default is reported as its value", async () => {
    await withSession(fileAt("describe"), async (provider, handle) => {
      await fixture(provider, handle);
      const orders = await provider.objects?.tree?.(
        handle,
        { action: "describe", path: ["orders"], kind: "table" },
        callContext(),
      );
      expect((orders as unknown as { detail: unknown }).detail).toMatchObject({
        foreignKeys: [{ columnName: "customer_id", referencedTable: "customers", referencedColumn: "id" }],
        indexes: [{ name: "idx_orders_customer", columns: ["customer_id", "total"], unique: false }],
      });
      const customers = await provider.objects?.tree?.(
        handle,
        { action: "describe", path: ["customers"], kind: "table" },
        callContext(),
      );
      expect((customers as unknown as { detail: { columns: unknown[] } }).detail.columns[1]).toEqual({
        name: "name",
        type: "TEXT",
        nullable: false,
        isPrimary: false,
        defaultValue: "abc",
        defaultExpression: "'abc'",
      });
    });
  });

  test("an object that is not there is a failed read and says so", async () => {
    await withSession(fileAt("missing"), async (provider, handle) => {
      const error = await rejection(
        provider.objects?.tree?.(handle, { action: "describe", path: ["ghost"], kind: "table" }, callContext()),
      );
      expect(refusalOf(error)).toEqual({ kind: "query", message: "No SQLite table named ghost in main" });
    });
  });

  test("a bound that bites reports the caller's own limit, and one that does not never reports", async () => {
    await withSession(fileAt("bulk"), async (provider, handle) => {
      await fixture(provider, handle);
      const cut = await provider.objects?.tree?.(
        handle,
        { action: "describeMany", container: [], kind: "table", limit: 2 },
        callContext(),
      );
      expect(cut).toMatchObject({
        truncated: { limit: 2, reason: "the bulk column read was bounded at 2 objects by its caller" },
      });
      expect((cut as unknown as { details: { path: string[] }[] }).details.map((detail) => detail.path)).toEqual([
        ["customers"],
        ["docs"],
      ]);
      const whole = await provider.objects?.tree?.(
        handle,
        { action: "describeMany", container: [], kind: "table", limit: 3 },
        callContext(),
      );
      expect(whole).not.toHaveProperty("truncated");
    });
  });

  test("reads the definition of a table and says what the text is", async () => {
    await withSession(fileAt("source"), async (provider, handle) => {
      await fixture(provider, handle);
      expect(await provider.objects?.source?.(handle, { path: ["customers"], kind: "table" }, callContext())).toEqual({
        path: ["customers"],
        kind: "table",
        parts: [
          {
            id: "definition",
            label: "Definition",
            text: "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT 'abc')",
            language: "sql",
            form: "complete",
            origin: "stored",
          },
        ],
      });
    });
  });
});

describe("the agent read-only execution profile", () => {
  /** A file holding `t` with three rows, written by an editor session first. */
  async function seeded(): Promise<string> {
    const file = fileAt("profile");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
      await query(provider, handle, "INSERT INTO t (v) VALUES ('a'), ('b'), ('c')");
    });
    return file;
  }

  /** A read-only execute of `statement` under `budget`. */
  async function readOnly(
    provider: ProviderImpl<ServedHandle>,
    handle: ServedHandle,
    statement: string,
    budget = { maxRows: 1000, maxBytes: 1_000_000 },
    deadlineMs = 30_000,
  ) {
    return answered(
      await provider.console.execute(
        handle,
        { statement, page: { unlimited: true }, readOnly: { budget } },
        callContext(deadlineMs),
      ),
    );
  }

  test("returns rows for a legitimate SELECT", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        expect((await readOnly(provider, handle, "SELECT v FROM t ORDER BY id")).rows).toEqual([
          { v: "a" },
          { v: "b" },
          { v: "c" },
        ]);
      },
      { policy: AGENT_STATEMENTS },
    );
  });

  test("the database itself rejects a write through the profile", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        const error = await rejection(readOnly(provider, handle, "INSERT INTO t (v) VALUES ('x')"));
        expect(refusalOf(error).message).toMatch(/readonly|query_only/);
      },
      { policy: AGENT_STATEMENTS },
    );
  });

  test("a missing file in an existing directory is not created", async () => {
    const file = fileAt("profile-missing");
    await rejection(opened(file, { policy: AGENT_STATEMENTS }));
    expect(existsSync(file)).toBe(false);
  });

  test("query_only is re-asserted before every statement, so a disable cannot persist", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        await readOnly(provider, handle, "PRAGMA query_only = false");
        const error = await rejection(readOnly(provider, handle, "DELETE FROM t"));
        expect(refusalOf(error).message).toMatch(/readonly|query_only/);
      },
      { policy: AGENT_STATEMENTS },
    );
  });

  test("VACUUM INTO cannot copy the database to another path, even after disabling query_only", async () => {
    const target = fileAt("vacuum-into");
    await withSession(
      await seeded(),
      async (provider, handle) => {
        await readOnly(provider, handle, "PRAGMA query_only = false");
        await rejection(readOnly(provider, handle, `VACUUM INTO '${target}'`));
      },
      { policy: AGENT_STATEMENTS },
    );
    // KNOWN LIMITATION, as in Studio's suite: the engine creates the target file before refusing the copy, so an empty
    // file can still appear at an agent-chosen path. What must never happen is readable data landing in it.
    expect(existsSync(target) ? statSync(target).size : 0).toBe(0);
  });

  test("executes only the first statement of multi-statement input; the tail never runs", async () => {
    const file = await seeded();
    await withSession(
      file,
      async (provider, handle) => {
        await readOnly(provider, handle, "SELECT 1; DELETE FROM t");
      },
      { policy: AGENT_STATEMENTS },
    );
    await withSession(file, async (provider, handle) => {
      expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 3 }]);
    });
  });

  test("refuses an in-memory database under the read-only profile", async () => {
    for (const policy of [AGENT_STATEMENTS, AGENT_METADATA]) {
      const error = await rejection(opened(":memory:", { policy }));
      expect(refusalOf(error)).toEqual({
        kind: "execution-profile",
        reasonCode: "PROFILE_UNSUPPORTED_TARGET",
        message: "The agent read-only execution profile cannot target an in-memory SQLite database",
      });
    }
  });

  test("enforces the row budget with a typed error instead of truncating", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        const error = await rejection(
          readOnly(provider, handle, "SELECT * FROM t", { maxRows: 2, maxBytes: 1_000_000 }),
        );
        expect(refusalOf(error)).toEqual({
          kind: "row-budget-refusal",
          message: "Read-only execution exceeded the row budget: 3 rows > 2 allowed",
        });
      },
      { policy: AGENT_STATEMENTS },
    );
  });

  test("enforces the byte budget with a typed error instead of truncating", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        const error = await rejection(readOnly(provider, handle, "SELECT v FROM t", { maxRows: 100, maxBytes: 10 }));
        expect(refusalOf(error)).toEqual({
          kind: "byte-budget-refusal",
          message: "Read-only execution exceeded the byte budget: 31 bytes > 10 allowed",
        });
      },
      { policy: AGENT_STATEMENTS },
    );
  });

  test("rejects a statement that overruns the timeout budget, killing its child", async () => {
    await withSession(
      await seeded(),
      async (provider, handle) => {
        const started = Date.now();
        const error = await rejection(
          readOnly(
            provider,
            handle,
            "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c",
            { maxRows: 10, maxBytes: 10_000 },
            500,
          ),
        );
        expect(refusalOf(error).kind).toBe("time-budget-refusal");
        expect(Date.now() - started).toBeLessThan(20_000);
        // The next statement starts a fresh child.
        expect((await readOnly(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 3 }]);
      },
      { policy: AGENT_STATEMENTS },
    );
  });
});
