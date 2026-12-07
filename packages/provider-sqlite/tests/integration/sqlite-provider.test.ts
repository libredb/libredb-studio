/**
 * SQLite's provider, end to end through the record Studio's host serves: the real provider, the real `node:sqlite`
 * driver, and for a file the real child process, against files in a temporary directory.
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the parent of the move,
 * f4b581dfe), with the other files of tests/integration; the move's case table in the lane's ledger names each
 * legacy title's home, or the reason it has none. A legacy title that asked `getCapabilities()` asks the manifest or the open's refinement here;
 * one that asked a `DatabaseError` class asks the error record's kind, as the host reads it.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  checkRefinement,
  type ProviderImpl,
  type Refinement,
  runsStatementsOnHostThread,
  sessionCalls,
} from "@libredb/provider-sdk/calls";
import { composeCalls, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { sqliteProviderImpl } from "../../src/provider";
import { SQLiteWorkerClient } from "../../src/worker";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  answered,
  callContext,
  type Opening,
  openContext,
  opened,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";
import {
  CHILD_TEST_TIMEOUT_MS,
  MISSING_POSIX_SPECIAL_FILES,
  MISSING_UNWRITABLE_FILE,
  MISSING_IN_PROCESS_WAL_READ_ONLY,
  makeFifo,
  runInChild,
  SERVED_MODULE,
  titleUnless,
} from "../helpers/special-files";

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

/**
 * What an open answers beside a session whose statements run in process (`:memory:`, or a file with the worker
 * off): they run on the host's thread, and nothing can stop one, so the session withdraws cancel.
 */
const IN_PROCESS_REFINEMENT: Refinement = {
  calls: { console: { cancel: "not-offered" } },
  runsStatements: "on-host-thread",
};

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
    expect(inMemory.answer.refine).toEqual(IN_PROCESS_REFINEMENT);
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
    expect(answer.refine).toEqual(IN_PROCESS_REFINEMENT);
    await provider.close(handle, callContext());
  });

  test("an admitted :memory: keeps the in-process capabilities, and one admitted to a file keeps the worker answers", async () => {
    // The legacy provider's blocksServerWhileRunning and supportsQueryCancel, read as the host reads them: the open's
    // refinement states where the session's statements run and narrows the manifest's calls.
    const declared = composeCalls((manifest as unknown as ProviderManifest).calls);
    const controls = (refine: Refinement | undefined) => [
      runsStatementsOnHostThread(refine),
      sessionCalls(declared, refine).console?.cancel,
    ];
    const inMemory = await opened(":memory:");
    expect(controls(inMemory.answer.refine)).toEqual([true, "not-offered"]);
    await inMemory.provider.close(inMemory.handle, callContext());
    const file = fileAt("controls");
    const onFile = await opened(file);
    expect(controls(onFile.answer.refine)).toEqual([false, "offered"]);
    await onFile.provider.close(onFile.handle, callContext());
    const workerOff = await opened(file, { env: { LIBREDB_SQLITE_WORKER: "0" } });
    expect(controls(workerOff.answer.refine)).toEqual([true, "not-offered"]);
    await workerOff.provider.close(workerOff.handle, callContext());
  });

  test("returns correct SQLite capabilities", async () => {
    // The legacy answer for :memory:, each member where the package states it: the manifest's declaration and calls,
    // and the open's refinement for the two the session answers.
    const [engine] = manifest.engines;
    expect(engine?.connection.opensLocalFile).toBe(true);
    expect(engine?.editor.explainFormat).toBe("sqlite-queryplan");
    expect(engine?.sqlWriting.forms).toMatchObject({ inlineRowEdit: "offered", testData: "offered" });
    expect(engine?.sqlText.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine?.objects.declaresForeignKeys).toBe(true);
    expect(engine?.facets.maintenance).toEqual(["vacuum", "analyze", "reindex", "check"]);
    // No transaction call: the package holds no session for one, so Studio offers no transaction controls.
    expect(manifest.calls.console.transaction).toBe("not-offered");
    // A statement on :memory: runs on the host's thread, so the editor disables Cancel rather than offering it.
    const { provider, answer, handle } = await opened(":memory:");
    try {
      expect(checkRefinement(composeCalls((manifest as unknown as ProviderManifest).calls), answer.refine)).toEqual([]);
      expect(runsStatementsOnHostThread(answer.refine)).toBe(true);
      expect(
        sessionCalls(composeCalls((manifest as unknown as ProviderManifest).calls), answer.refine).console?.cancel,
      ).toBe("not-offered");
    } finally {
      await provider.close(handle, callContext());
    }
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

/** A file holding `t` with three rows, written by an editor session first. */
async function seededProfileFile(): Promise<string> {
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

/**
 * The two handles the profile opens: a file's child, and the in-process driver a host that turned the worker off runs
 * it on. Each opens the file under SQLite's read-only open and sets `query_only`, so every case below runs on both,
 * except where the in-process driver cannot read the WAL-mode file an editor session leaves (the third member).
 */
const PROFILE_PLACEMENTS = [
  ["a file's child process", {}, null],
  [
    titleUnless("the in-process driver (LIBREDB_SQLITE_WORKER=0)", MISSING_IN_PROCESS_WAL_READ_ONLY),
    { LIBREDB_SQLITE_WORKER: "0" },
    MISSING_IN_PROCESS_WAL_READ_ONLY,
  ],
] as const;

describe.each(PROFILE_PLACEMENTS)("the agent read-only execution profile on %s", (_label, env, missing) => {
  const placementTest = test.skipIf(missing !== null);
  const profile: Opening = { policy: AGENT_STATEMENTS, env };

  placementTest("returns rows for a legitimate SELECT", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        expect((await readOnly(provider, handle, "SELECT v FROM t ORDER BY id")).rows).toEqual([
          { v: "a" },
          { v: "b" },
          { v: "c" },
        ]);
      },
      profile,
    );
  });

  placementTest("PRAGMA query_only reads back enabled after open", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        expect((await readOnly(provider, handle, "PRAGMA query_only")).rows).toEqual([{ query_only: 1 }]);
      },
      profile,
    );
  });

  placementTest("the database itself rejects a write through the profile", async () => {
    const file = await seededProfileFile();
    await withSession(
      file,
      async (provider, handle) => {
        const error = await rejection(readOnly(provider, handle, "INSERT INTO t (v) VALUES ('x')"));
        expect(refusalOf(error).message).toMatch(/readonly|query_only/);
      },
      profile,
    );
    await withSession(file, async (provider, handle) => {
      expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 3 }]);
    });
  });

  placementTest("the database itself rejects a schema change through the profile", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        for (const statement of ["CREATE TABLE injected (id INTEGER)", "DROP TABLE t"]) {
          const error = await rejection(readOnly(provider, handle, statement));
          expect(refusalOf(error).message).toMatch(/readonly|query_only/);
        }
        expect((await readOnly(provider, handle, "SELECT name FROM sqlite_master WHERE type = 'table'")).rows).toEqual([
          { name: "t" },
        ]);
      },
      profile,
    );
  });

  // The read-only open is what creates nothing: `query_only` is set only after the open, which would already have
  // created the file under a read-write open.
  placementTest("a missing file in an existing directory is not created", async () => {
    const file = fileAt("profile-missing");
    await rejection(opened(file, profile));
    expect(existsSync(file)).toBe(false);
  });

  placementTest("query_only is re-asserted before every statement, so a disable cannot persist", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        await readOnly(provider, handle, "PRAGMA query_only = false");
        // The next statement finds it enabled again: only the re-assert sets it back.
        expect((await readOnly(provider, handle, "PRAGMA query_only")).rows).toEqual([{ query_only: 1 }]);
      },
      profile,
    );
  });

  placementTest("VACUUM INTO cannot copy the database to another path, even after disabling query_only", async () => {
    const target = fileAt("vacuum-into");
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        await readOnly(provider, handle, "PRAGMA query_only = false");
        await rejection(readOnly(provider, handle, `VACUUM INTO '${target}'`));
      },
      profile,
    );
    // KNOWN LIMITATION, as in Studio's suite: the engine creates the target file before refusing the copy, so an empty
    // file can still appear at an agent-chosen path. What must never happen is readable data landing in it.
    expect(existsSync(target) ? statSync(target).size : 0).toBe(0);
  });

  placementTest("executes only the first statement of multi-statement input; the tail never runs", async () => {
    const file = await seededProfileFile();
    await withSession(
      file,
      async (provider, handle) => {
        await readOnly(provider, handle, "SELECT 1; DELETE FROM t");
      },
      profile,
    );
    await withSession(file, async (provider, handle) => {
      expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM t")).rows).toEqual([{ n: 3 }]);
    });
  });

  placementTest("enforces the row budget with a typed error instead of truncating", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        const error = await rejection(
          readOnly(provider, handle, "SELECT * FROM t", { maxRows: 2, maxBytes: 1_000_000 }),
        );
        expect(refusalOf(error)).toEqual({
          kind: "row-budget-refusal",
          message: "Read-only execution exceeded the row budget: 3 rows > 2 allowed",
        });
      },
      profile,
    );
  });

  placementTest("enforces the byte budget with a typed error instead of truncating", async () => {
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        const error = await rejection(readOnly(provider, handle, "SELECT v FROM t", { maxRows: 100, maxBytes: 10 }));
        expect(refusalOf(error)).toEqual({
          kind: "byte-budget-refusal",
          message: "Read-only execution exceeded the byte budget: 31 bytes > 10 allowed",
        });
      },
      profile,
    );
  });
});

const SYNCHRONOUS_PAST_BUDGET = titleUnless(
  "under the synchronous driver a statement past the time budget has its result refused after it ends",
  MISSING_IN_PROCESS_WAL_READ_ONLY,
);

describe("the agent read-only execution profile's boundary", () => {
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

  test("rejects a statement that overruns the timeout budget, killing its child", async () => {
    await withSession(
      await seededProfileFile(),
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

  test.skipIf(MISSING_IN_PROCESS_WAL_READ_ONLY !== null)(SYNCHRONOUS_PAST_BUDGET, async () => {
    // With the worker turned off nothing can interrupt the statement, so the deadline is checked once it has run. Two
    // million recursive steps take far longer than the 20 ms the call is given, on any machine.
    await withSession(
      await seededProfileFile(),
      async (provider, handle) => {
        const error = await rejection(
          readOnly(
            provider,
            handle,
            "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000) SELECT COUNT(*) AS n FROM c",
            { maxRows: 10, maxBytes: 10_000 },
            20,
          ),
        );
        expect(refusalOf(error)).toMatchObject({ kind: "time-budget-refusal" });
        expect(refusalOf(error).message).toMatch(
          /^Read-only execution exceeded the time budget: \d+ms > \d+ms allowed$/,
        );
      },
      { policy: AGENT_STATEMENTS, env: { LIBREDB_SQLITE_WORKER: "0" } },
    );
  });

  // Studio's host refuses a read-only request on a session that was not opened read-only before it reaches the package
  // (the SDK's serve does the same), so this case calls the implementation itself: the package refuses it too, before
  // it sets query_only on an editor's handle, rather than trusting the host's check alone.
  test("refuses queryReadOnly on a provider that was not opened read-only (fail closed)", async () => {
    const file = await seededProfileFile();
    const impl = sqliteProviderImpl();
    const { handle: session } = await impl.open(openContext(file));
    try {
      for (const statement of ["SELECT 1 AS one", "INSERT INTO t (v) VALUES ('x')"]) {
        const error = await rejection(
          impl.console.execute(
            session,
            { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } },
            callContext(),
          ),
        );
        expect(refusalOf(error)).toEqual({
          kind: "query",
          message: "Read-only execution requires a session opened under the agent read-only profile",
        });
      }
      // Nothing ran: the row count is the seed's, and the editor's handle still writes, so query_only was never set.
      const write = await impl.console.execute(
        session,
        { statement: "INSERT INTO t (v) VALUES ('editor')", page: { unlimited: true } },
        callContext(),
      );
      expect((await answered(write)).rowCount).toBe(1);
    } finally {
      await impl.close(session, callContext());
    }
  });

  /** A spy on the child's `all` that answers `readback` for the query_only readback and runs every other read. */
  function spyReadback(readback: unknown[]) {
    const realAll = SQLiteWorkerClient.prototype.all;
    return spyOn(SQLiteWorkerClient.prototype, "all").mockImplementation(async function (
      this: SQLiteWorkerClient,
      sql: string,
      params?: readonly unknown[],
    ) {
      if (sql === "PRAGMA query_only") return readback;
      return realAll.call(this, sql, params);
    });
  }

  test("a worker whose query_only does not read back enabled is refused, and its file released", async () => {
    const file = await seededProfileFile();
    const all = spyReadback([{ query_only: 0 }]);
    const close = spyOn(SQLiteWorkerClient.prototype, "close");
    try {
      const error = await rejection(opened(file, { policy: AGENT_STATEMENTS }));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: "SQLite read-only profile could not enable query_only (read back 0)",
      });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      all.mockRestore();
      close.mockRestore();
    }
  });

  test("an in-process driver that refuses query_only is refused too, and its file released", async () => {
    const file = await seededProfileFile();
    const realExec = DatabaseSync.prototype.exec;
    const exec = spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === "PRAGMA query_only = true") throw new Error("query_only refused");
      return realExec.call(this, sql);
    });
    const close = spyOn(DatabaseSync.prototype, "close");
    try {
      const error = await rejection(opened(file, { policy: AGENT_STATEMENTS, env: { LIBREDB_SQLITE_WORKER: "0" } }));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: "Failed to open SQLite database: query_only refused",
      });
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      exec.mockRestore();
      close.mockRestore();
    }
  });

  // A driver that accepts `PRAGMA query_only = true` and ignores it: the readback is what refuses the session.
  test.each([
    ["a readback of 0", [{ query_only: 0 }], "0"],
    ["no readback row", [], "null"],
  ] as const)(
    "refuses a handle whose query_only pragma does not read back enabled: %s",
    async (_label, readback, shown) => {
      const file = await seededProfileFile();
      const all = spyReadback([...readback]);
      try {
        const error = await rejection(opened(file, { policy: AGENT_STATEMENTS }));
        expect(refusalOf(error)).toEqual({
          kind: "connection",
          message: `SQLite read-only profile could not enable query_only (read back ${shown})`,
        });
      } finally {
        all.mockRestore();
      }
    },
  );
});

// A database path that exists and is not a regular file. A FIFO opened for reading waits for a writer that never comes:
// the agent's read-only open, and the editor's read-only open of a file it cannot write, never returned (measured on bun
// 1.4.2). Each case opens in a child under a hard limit, so a regression fails here instead of hanging. Windows has no
// FIFO, so these run on Linux and macOS.
describe.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a FIFO", () => {
  /** A fresh directory of its own, so a case can list everything the open left in it. */
  function specialDir(): string {
    return mkdtempSync(join(dir, "special-"));
  }

  /** Open `file` under `policy` in a child, and report the refusal's kind and message, or that it opened. */
  function openInChild(file: string, policy: "editor" | "agent") {
    return runInChild(
      [
        `const served = await import(${JSON.stringify(SERVED_MODULE)});`,
        `const opening = ${policy === "agent" ? "{ policy: served.AGENT_STATEMENTS }" : "{}"};`,
        "try {",
        `  const { provider, handle } = await served.opened(${JSON.stringify(file)}, opening);`,
        "  await provider.close(handle, served.callContext());",
        "  report({ opened: true });",
        "} catch (error) {",
        "  report({ opened: false, ...served.refusalOf(error) });",
        "}",
      ].join("\n"),
    );
  }

  /** A database file under a rollback journal, holding one row, written through node:sqlite directly. */
  function seedRollbackFile(file: string): void {
    const seed = new DatabaseSync(file);
    seed.exec("PRAGMA journal_mode = DELETE; CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1);");
    seed.close();
  }

  test.each([
    ["the editor", "644", "editor"],
    ["the editor, on a FIFO it cannot write and would open read-only", "444", "editor"],
    ["the agent read-only profile", "644", "agent"],
  ] as const)(
    "%s refuses it at once, naming the path, and leaves no file beside it",
    async (_who, mode, policy) => {
      const special = specialDir();
      const fifo = join(special, "nobody-writes.db");
      makeFifo(fifo, mode);
      expect(await openInChild(fifo, policy)).toEqual({
        report: {
          opened: false,
          kind: "connection",
          message: `Failed to open SQLite database: ${fifo} is a named pipe (FIFO), not a regular file`,
        },
        failure: null,
      });
      expect(readdirSync(special)).toEqual(["nobody-writes.db"]);
      expect(statSync(fifo).isFIFO()).toBe(true);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  // SQLite opens a `-journal` beside the database read-only to see whether it is hot, and that open of a FIFO never
  // returned, in the worker and in process alike. A FIFO `-wal` or `-shm` let the open through, and the first write then
  // failed with "disk I/O error" (measured on bun 1.4.2).
  test.each([
    ["the editor", "-journal", "editor"],
    ["the editor", "-wal", "editor"],
    ["the editor", "-shm", "editor"],
    ["the agent read-only profile", "-journal", "agent"],
  ] as const)(
    "%s refuses a FIFO at the database's %s at once, naming it",
    async (_who, suffix, policy) => {
      const special = specialDir();
      const dbPath = join(special, "beside-a-fifo.db");
      seedRollbackFile(dbPath);
      makeFifo(`${dbPath}${suffix}`);
      expect(await openInChild(dbPath, policy)).toEqual({
        report: {
          opened: false,
          kind: "connection",
          message: `Failed to open SQLite database: ${dbPath}${suffix} is a named pipe (FIFO), not a regular file`,
        },
        failure: null,
      });
      expect(readdirSync(special).sort()).toEqual(["beside-a-fifo.db", `beside-a-fifo.db${suffix}`]);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  // A child a cancel or a deadline killed is started again on the same path, which may have been replaced since the
  // open checked it. On a FIFO the agent's restarted read-only open never returned, and the statement waiting on it
  // never answered; the editor's answered "disk I/O error" (measured on bun 1.4.2).
  test.each([
    ["the editor", "editor"],
    ["the agent read-only profile", "agent"],
  ] as const)(
    "%s checks the path again when it restarts a killed worker, refusing a FIFO renamed onto it",
    async (_who, policy) => {
      const special = specialDir();
      const dbPath = join(special, "replaced.db");
      seedRollbackFile(dbPath);
      const fifo = join(special, "stand-in");
      makeFifo(fifo);
      const statement =
        policy === "agent"
          ? `{ statement: "SELECT 1 AS one", page: { unlimited: true }, readOnly: { budget: { maxRows: 10, maxBytes: 10000 } } }`
          : `{ statement: "SELECT 1 AS one", page: { unlimited: true } }`;
      const outcome = await runInChild(
        [
          'const fs = await import("node:fs");',
          `const served = await import(${JSON.stringify(SERVED_MODULE)});`,
          `const opening = ${policy === "agent" ? "{ policy: served.AGENT_STATEMENTS }" : "{}"};`,
          `const { provider, handle, session } = await served.openedWithSession(${JSON.stringify(dbPath)}, opening);`,
          `fs.renameSync(${JSON.stringify(fifo)}, ${JSON.stringify(dbPath)});`,
          "session.worker.terminate();",
          "try {",
          `  await provider.console.execute(handle, ${statement}, served.callContext());`,
          "  report({ answered: true });",
          "} catch (error) {",
          "  report({ answered: false, ...served.refusalOf(error) });",
          "}",
        ].join("\n"),
      );
      expect(outcome).toEqual({
        report: {
          answered: false,
          kind: "connection",
          message: `Failed to open SQLite database: ${dbPath} is a named pipe (FIFO), not a regular file`,
        },
        failure: null,
      });
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});

// A database file this process cannot write: a read-only Docker mount, or a file owned by another user. The editor used
// to open every file read-write with `PRAGMA journal_mode = WAL`, so such a file could not be opened at all: health,
// inventory and counts all answered "attempt to write a readonly database", while the agent's read-only handle read it
// fine (reproduced 2026-09-26 in Docker as uid 1001 with the file mounted `:ro`).

/**
 * A database of three orders in `dir`, then made unwritable: 0444 on the file and 0555 on the directory. Written with
 * node:sqlite directly rather than through the provider, because the provider leaves a file in WAL mode, and that is its
 * own fixture. A WAL fixture is the file alone, with no `-wal` or `-shm` beside it, unless `keepWal` leaves an empty
 * `-wal`, as a checkpointed `PERSIST_WAL` handle does.
 */
function writeUnwritableFixture(fixtureDir: string, journalMode: "delete" | "wal", keepWal = false): string {
  mkdirSync(fixtureDir, { recursive: true });
  const file = join(fixtureDir, "shop.db");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = ${journalMode}`);
  db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT NOT NULL, total REAL)");
  db.exec("INSERT INTO orders VALUES (1, 'ada', 10.5), (2, 'bob', 20), (3, 'cy', 30.25)");
  if (journalMode === "wal") db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
  if (keepWal) writeFileSync(`${file}-wal`, "");
  chmodSync(file, 0o444);
  chmodSync(fixtureDir, 0o555);
  return file;
}

/** The reason a refused WAL-mode file is given, before SQLite's own words. */
const WAL_REFUSAL = (file: string) =>
  `Failed to open SQLite database: ${file} is open read-only because this process cannot write the file or its directory, and a file in WAL journal mode cannot be read without a -shm file beside it; switch it to a rollback journal (PRAGMA journal_mode = DELETE) where it is writable, or make its directory writable: `;

const READ_ONLY_INSERT_MESSAGE = (file: string) =>
  `SQLite database ${file} is open read-only because this process cannot write the file or its directory: attempt to write a readonly database`;

describe("on a database file this process cannot write", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(dir, "unwritable-"));
  });

  afterAll(() => {
    // The fixtures took the write bit off their directories, and the removal needs it back.
    for (const entry of readdirSync(root)) chmodSync(join(root, entry), 0o755);
  });

  // The mode bits are the fixture, so these cannot run where they mean nothing: root passes every permission check,
  // and Windows enforces no directory mode.
  describe.skipIf(MISSING_UNWRITABLE_FILE !== null)("with file mode 0444 in a directory with mode 0555", () => {
    test("connects read-only, answers health, lists objects and runs a SELECT", async () => {
      const fixtureDir = join(root, "readonly");
      const file = writeUnwritableFixture(fixtureDir, "delete");
      await withSession(file, async (provider, handle) => {
        const health = await provider.health(handle, callContext());
        expect(health.slowQueries.find((row) => row.query.startsWith("Integrity"))?.query).toBe("Integrity: OK");
        // Still the file's own rollback journal: nothing tried to switch it to WAL.
        expect((await query(provider, handle, "PRAGMA journal_mode")).rows).toEqual([{ journal_mode: "delete" }]);
        expect(
          await provider.objects?.tree?.(handle, { action: "list", container: [], kind: "table" }, callContext()),
        ).toEqual({ objects: [{ path: ["orders"], name: "orders", kind: "table" }] });
        expect((await query(provider, handle, "SELECT customer, total FROM orders ORDER BY id")).rows).toEqual([
          { customer: "ada", total: 10.5 },
          { customer: "bob", total: 20 },
          { customer: "cy", total: 30.25 },
        ]);
      });
      // A read-only open leaves no sidecar behind, and could not create one anyway.
      expect(readdirSync(fixtureDir)).toEqual(["shop.db"]);
    });

    test("the in-process driver opens it read-only too, and lists no WAL or shared-memory file", async () => {
      const file = writeUnwritableFixture(join(root, "readonly-in-process"), "delete");
      await withSession(
        file,
        async (provider, handle) => {
          expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM orders")).rows).toEqual([{ n: 3 }]);
          const answer = await provider.monitoring?.panel?.(handle, { panel: "storage" }, callContext());
          const storage = (answer as unknown as { storage: { name: string }[] }).storage;
          expect(storage.map((row) => row.name)).toEqual(["Main Database"]);
        },
        { env: { LIBREDB_SQLITE_WORKER: "0" } },
      );
    });

    test.each([
      ["a file's child process", {}],
      ["the in-process driver", { LIBREDB_SQLITE_WORKER: "0" }],
    ] as const)("an INSERT fails with SQLite's read-only error, named as such, on %s", async (_label, env) => {
      const file = writeUnwritableFixture(join(root, `insert-${crypto.randomUUID()}`), "delete");
      await withSession(
        file,
        async (provider, handle) => {
          const error = await rejection(query(provider, handle, "INSERT INTO orders VALUES (4, 'dee', 1)"));
          expect(refusalOf(error)).toEqual({ kind: "query", message: READ_ONLY_INSERT_MESSAGE(file) });
          expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM orders")).rows).toEqual([{ n: 3 }]);
        },
        { env },
      );
    });

    // SQLite reads a WAL-mode file only with a `-shm` file beside it, and a directory it cannot write gives it nowhere to
    // make one, so even a read-only handle is refused (measured on node:sqlite, 2026-09-26). The provider cannot change
    // that, but it says why instead of passing on SQLite's bare refusal.
    test("a WAL-mode file is refused with the reason and the way out", async () => {
      const file = writeUnwritableFixture(join(root, "wal"), "wal");
      const error = await rejection(opened(file));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: `${WAL_REFUSAL(file)}attempt to write a readonly database`,
      });
    });

    test("a WAL-mode file with its -wal left and no -shm is refused with the same reason", async () => {
      const fixtureDir = join(root, "wal-left");
      const file = writeUnwritableFixture(fixtureDir, "wal", true);
      expect(readdirSync(fixtureDir).sort()).toEqual(["shop.db", "shop.db-wal"]);
      const error = await rejection(opened(file));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: `${WAL_REFUSAL(file)}unable to open database file`,
      });
    });

    // The control: a refusal that has nothing to do with WAL keeps SQLite's words alone.
    test("a file this process cannot read is refused without the WAL reason", async () => {
      const fixtureDir = join(root, "unreadable");
      const file = writeUnwritableFixture(fixtureDir, "delete");
      chmodSync(fixtureDir, 0o755);
      chmodSync(file, 0o000);
      chmodSync(fixtureDir, 0o555);
      const error = await rejection(opened(file));
      expect(refusalOf(error)).toMatchObject({ kind: "connection" });
      expect(refusalOf(error).message).toMatch(/^Failed to open SQLite database: unable to open database file$/);
    });
  });

  // The control: the write check must not turn an ordinary file read-only.
  test("a writable file still opens read-write in WAL mode", async () => {
    const fixtureDir = join(root, "writable");
    mkdirSync(fixtureDir);
    await withSession(join(fixtureDir, "shop.db"), async (provider, handle) => {
      expect((await query(provider, handle, "PRAGMA journal_mode")).rows).toEqual([{ journal_mode: "wal" }]);
      await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY)");
      expect((await query(provider, handle, "INSERT INTO t VALUES (1)")).rowCount).toBe(1);
    });
  });

  // The write check only turns "you may not write this" into a read-only open. Any other answer from the filesystem is
  // a real failure and surfaces as one.
  test("a write check that fails for another reason is raised, not read as read-only", async () => {
    const fixtureDir = join(root, "eio");
    mkdirSync(fixtureDir);
    const file = join(fixtureDir, "shop.db");
    writeFileSync(file, "");
    const access = spyOn(fs, "accessSync").mockImplementation(() => {
      throw Object.assign(new Error("EIO: i/o error, access"), { code: "EIO" });
    });
    try {
      const error = await rejection(opened(file));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: "Failed to open SQLite database: EIO: i/o error, access",
      });
    } finally {
      access.mockRestore();
    }
  });
});

/**
 * Declared column types (#273): each result column carries the type SQLite declared for it (`Column.type`), which
 * Studio's host answers as the result's `columnTypes`, absent where no column declared one. Ported by title from the
 * legacy suite's "declared column types (#273)", "declared column types on the read-only profile (#273 + #328)" and
 * "what the row editor reads off a SQLite result (#273)", on both handles a statement runs on, where the legacy suite
 * ran the bun driver alone.
 */
const DECLARATION_FIXTURE = [
  "CREATE TABLE decl (id INTEGER PRIMARY KEY, price REAL, label TEXT, payload BLOB, flag BOOLEAN, bare)",
  "INSERT INTO decl VALUES (1, 1.5, 'first', x'0011', 1, 'anything')",
  "CREATE VIEW decl_view AS SELECT id, price, label FROM decl",
];

/** The declared types of a result as Studio's host answers them: by column name, absent when none was declared. */
function declaredTypes(columns: readonly { readonly name: string; readonly type?: string }[]) {
  const typed = columns.filter((column) => column.type !== undefined);
  return typed.length > 0 ? Object.fromEntries(typed.map((column) => [column.name, column.type])) : undefined;
}

describe.each(HANDLES)("declared column types (#273), on %s", (_handle, target) => {
  /**
   * What SQLite declares for each shape a result column can have. SQLite declares a type for a column that came out of
   * a table and for nothing else, so a computed column, a literal, an aggregate, a function call, every PRAGMA column
   * and a column created with no type at all carry none.
   */
  test.each([
    ["a plain column", "SELECT id, price, label FROM decl", { id: "INTEGER", price: "REAL", label: "TEXT" }],
    ["an alias", "SELECT id AS ident, price AS ratio FROM decl", { ident: "INTEGER", ratio: "REAL" }],
    ["a view column", "SELECT id, label FROM decl_view", { id: "INTEGER", label: "TEXT" }],
    ["an expression", "SELECT id + 1 AS e, price * 2 AS e2 FROM decl", undefined],
    ["a literal", "SELECT 1 AS one, 'x' AS ex", undefined],
    ["an aggregate", "SELECT COUNT(*) AS c, SUM(id) AS s FROM decl", undefined],
    ["a function call", "SELECT upper(label) AS u, sqlite_version() AS v FROM decl", undefined],
    ["a PRAGMA column", "PRAGMA table_info(decl)", undefined],
    ["an undeclared column", "SELECT bare FROM decl", undefined],
  ])("%s", async (_shape, sql, expected) => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, sql);
      expect(declaredTypes(result.columns)).toEqual(expected);
      for (const column of result.columns) expect(result.fields).toContain(column.name);
    });
  });

  test("a result mixing a table column with a computed one declares only the table column", async () => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, "SELECT id, COUNT(*) AS n FROM decl GROUP BY id");
      expect(result.fields).toEqual(["id", "n"]);
      expect(declaredTypes(result.columns)).toEqual({ id: "INTEGER" });
    });
  });

  test("a result that matched no rows is still described", async () => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, "SELECT id, price FROM decl WHERE id = -1");
      expect(result.rows).toEqual([]);
      expect(result.fields).toEqual(["id", "price"]);
      expect(declaredTypes(result.columns)).toEqual({ id: "INTEGER", price: "REAL" });
    });
  });

  test("a write declares nothing, because it has no result columns", async () => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, "UPDATE decl SET label = 'first' WHERE id = 1");
      expect(result.rowCount).toBe(1);
      expect(result.columns).toEqual([]);
    });
  });

  test("two result columns of one name each keep their own value and type", async () => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, "SELECT label AS c, 1 AS c, id AS c FROM decl");
      // Each is named apart and keyed by position, so the undeclared literal declares none and the third column is not
      // shown the first's type.
      expect(result.fields).toEqual(["c", "c (2)", "c (3)"]);
      expect(result.rows).toEqual([{ c: "first", "c (2)": 1, "c (3)": 1 }]);
      expect(declaredTypes(result.columns)).toEqual({ c: "TEXT", "c (3)": "INTEGER" });
    });
  });

  test("the types are the ones the schema declares, not the storage classes of the values", async () => {
    await withSession(target(), async (provider, handle) => {
      for (const statement of DECLARATION_FIXTURE) await query(provider, handle, statement);
      const result = await query(provider, handle, "SELECT id, price, label, payload, flag, bare FROM decl");
      expect(declaredTypes(result.columns)).toEqual({
        id: "INTEGER",
        price: "REAL",
        label: "TEXT",
        payload: "BLOB",
        flag: "BOOLEAN",
      });
      // `bare` was created with no type, so it is the one column of the six with none.
      expect(result.columns.find((column) => column.name === "bare")).toEqual({ name: "bare" });
    });
  });

  test("a 64-bit id that left the provider as digits is still declared INTEGER", async () => {
    await withSession(target(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE big_decl (id INTEGER PRIMARY KEY, label TEXT)");
      await query(provider, handle, "INSERT INTO big_decl VALUES (9007199254740993, 'target')");
      const result = await query(provider, handle, "SELECT id, label FROM big_decl");
      expect(result.rows).toEqual([{ id: "9007199254740993", label: "target" }]);
      expect(declaredTypes(result.columns)).toEqual({ id: "INTEGER", label: "TEXT" });
    });
  });

  test("a 64-bit float key arrives declared, so the editor's float64 rule can see it", async () => {
    await withSession(target(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE dbl (id DOUBLE, note TEXT)");
      await query(provider, handle, "INSERT INTO dbl VALUES (1.5, 'first')");
      const result = await query(provider, handle, "SELECT id, note FROM dbl");
      expect(result.rows).toEqual([{ id: 1.5, note: "first" }]);
      expect(declaredTypes(result.columns)).toEqual({ id: "DOUBLE", note: "TEXT" });
    });
  });

  test("a text key that merely LOOKS like an instant arrives declared TEXT", async () => {
    await withSession(target(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE txt (id TEXT, note TEXT)");
      await query(provider, handle, "INSERT INTO txt VALUES ('2026-01-01T10:00:00.123Z', 'first')");
      const result = await query(provider, handle, "SELECT id, note FROM txt");
      expect(result.rows).toEqual([{ id: "2026-01-01T10:00:00.123Z", note: "first" }]);
      expect(declaredTypes(result.columns)).toEqual({ id: "TEXT", note: "TEXT" });
    });
  });

  test("a REAL key is declared REAL, and the engine really does answer for it", async () => {
    await withSession(target(), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE rl (id REAL, note TEXT)");
      await query(provider, handle, "INSERT INTO rl VALUES (1.5, 'first'), (2.5, 'second')");
      const result = await query(provider, handle, "SELECT id, note FROM rl");
      expect(declaredTypes(result.columns)).toEqual({ id: "REAL", note: "TEXT" });
      expect((await query(provider, handle, "SELECT note FROM rl WHERE id = ?", [1.5])).rows).toEqual([
        { note: "first" },
      ]);
    });
  });
});

describe("declared column types on the read-only profile (#273 + #328)", () => {
  for (const [placement, env, missing] of PROFILE_PLACEMENTS)
    test.skipIf(missing !== null)(
      `the agent's read-only path carries them exactly as the ordinary path does, on ${placement}`,
      async () => {
        const file = fileAt("profile-decl");
        await withSession(file, async (provider, handle) => {
          await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, price REAL, v TEXT)");
          await query(provider, handle, "INSERT INTO t VALUES (1, 1.5, 'seeded')");
        });
        await withSession(
          file,
          async (provider, handle) => {
            const result = await readOnly(provider, handle, "SELECT id, price, v FROM t");
            expect(result.rows).toEqual([{ id: 1, price: 1.5, v: "seeded" }]);
            expect(declaredTypes(result.columns)).toEqual({ id: "INTEGER", price: "REAL", v: "TEXT" });
            const computed = await readOnly(provider, handle, "SELECT COUNT(*) AS n FROM t");
            expect(declaredTypes(computed.columns)).toBeUndefined();
          },
          { policy: AGENT_STATEMENTS, env },
        );
      },
    );
});
