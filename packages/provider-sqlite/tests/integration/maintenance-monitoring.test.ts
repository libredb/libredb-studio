/**
 * Maintenance, health, the monitoring panels and the life of a file through the record Studio's host serves: the
 * maintenance runs, the panels SQLite offers and those it does not, the size readings of a file in WAL mode, the open's
 * bounded wait for another connection's lock, a close that releases the file, and a child that cannot be started again.
 * Ported by title from Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the parent of the move).
 *
 * A legacy case that asked `getPerformanceMetrics()`, `getSlowQueries()` or `getActiveSessions()` read a panel Studio's
 * legacy monitoring already listed as not offered; the package declares the same three not offered, and the host refuses
 * them before the call (the case table names each).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  HealthInfo,
  IndexStats,
  MonitoringPanelAnswer,
  ProviderImpl,
  TableStats,
} from "@libredb/provider-sdk/calls";
import { checkPanelAnswer } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { SQLITE_OPEN_BUSY_TIMEOUT_MS } from "../../src/handle";
import { SQLiteWorkerClient } from "../../src/worker";
import { callContext, type Opening, opened, openedWithSession, query, refusalOf, rejection } from "../helpers/served";
import { CHILD_TEST_TIMEOUT_MS, MISSING_POSIX_SPECIAL_FILES } from "../helpers/special-files";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-maintenance-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fresh file path under the suite's directory. */
function fileAt(name: string): string {
  return join(dir, `${name}-${crypto.randomUUID()}.db`);
}

type Provider = ProviderImpl<ServedHandle>;

/** Opens `file`, runs `body`, and closes the session whatever `body` does. */
async function withSession<T>(
  file: string,
  body: (provider: Provider, handle: ServedHandle) => Promise<T>,
  opening?: Opening,
): Promise<T> {
  const { provider, handle } = await opened(file, opening);
  try {
    return await body(provider, handle);
  } finally {
    await provider.close(handle, callContext());
  }
}

async function panelOf(provider: Provider, handle: ServedHandle, panel: "overview" | "tables" | "indexes" | "storage") {
  const answer = await provider.monitoring?.panel?.(handle, { panel }, callContext());
  if (answer === undefined) throw new Error("monitoring.panel is not served");
  return answer as MonitoringPanelAnswer & {
    overview: { databaseSize: string; databaseSizeBytes?: number; tableCount: number };
    tables: TableStats[];
    indexes: IndexStats[];
    storage: { name: string; location: string; size: string; sizeBytes: number; walSizeBytes?: number }[];
  };
}

async function healthOf(provider: Provider, handle: ServedHandle): Promise<HealthInfo> {
  return provider.health(handle, callContext());
}

/** Whether this build's SQLite carries `dbstat`, a compile-time option, asked rather than assumed. */
async function hasDbstat(provider: Provider, handle: ServedHandle): Promise<boolean> {
  return query(provider, handle, "SELECT 1 FROM dbstat LIMIT 1").then(
    () => true,
    () => false,
  );
}

/** The paths this process holds open under `prefix`, read from /proc/self/fd where Linux publishes them. */
function heldUnder(prefix: string): string[] {
  return readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = readlinkSync(join("/proc/self/fd", fd));
      return target.startsWith(prefix) ? [target] : [];
    } catch {
      // The descriptor closed between the listing and the read: this process's own bookkeeping.
      return [];
    }
  });
}

describe("maintenance.run", () => {
  test("unsupported type throws QueryError", async () => {
    await withSession(":memory:", async (provider, handle) => {
      const error = await rejection(provider.maintenance?.run?.(handle, { operation: "kill" }, callContext()));
      // The host refuses an operation the manifest does not list before the call reaches the package.
      expect(refusalOf(error).message).toContain("an operation the session's maintenance does not list");
    });
  });

  test("analyze with a target table succeeds", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE mt (id INTEGER PRIMARY KEY, v TEXT)");
      expect(
        await provider.maintenance?.run?.(handle, { operation: "analyze", target: "mt" }, callContext()),
      ).toMatchObject({ success: true, message: "ANALYZE completed successfully" });
    });
  });

  test("reindex with a target index succeeds", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE mt (id INTEGER PRIMARY KEY, v TEXT)");
      await query(provider, handle, "CREATE INDEX idx_mt_v ON mt(v)");
      expect(
        await provider.maintenance?.run?.(handle, { operation: "reindex", target: "idx_mt_v" }, callContext()),
      ).toMatchObject({ success: true, message: "REINDEX completed successfully" });
    });
  });

  // SQLite resolves a bare name against the database it was opened on, always `main`, so the container is ignored.
  test("a container changes nothing here, because the file has no second namespace", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE mt (id INTEGER PRIMARY KEY, v TEXT)");
      expect(
        await provider.maintenance?.run?.(
          handle,
          { operation: "analyze", target: "mt", container: "main" },
          callContext(),
        ),
      ).toMatchObject({ success: true, message: "ANALYZE completed successfully" });
    });
  });

  test("reindex does not execute a statement smuggled through the target identifier", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE mt (id INTEGER PRIMARY KEY, v TEXT)");
      await query(provider, handle, "CREATE INDEX idx_mt_v ON mt(v)");
      await query(provider, handle, "CREATE TABLE victim (id INTEGER PRIMARY KEY)");
      const error = await rejection(
        provider.maintenance?.run?.(
          handle,
          { operation: "reindex", target: 'idx_mt_v"; DROP TABLE victim; --' },
          callContext(),
        ),
      );
      expect(refusalOf(error).kind).toBe("query");
      expect(
        (await query(provider, handle, "SELECT name FROM sqlite_master WHERE type='table' AND name='victim'")).rows,
      ).toHaveLength(1);
    });
  });
});

describe("health and the monitoring panels", () => {
  test("returns single session with process pid", async () => {
    await withSession(":memory:", async (provider, handle) => {
      const { activeSessions } = await healthOf(provider, handle);
      expect(activeSessions).toHaveLength(1);
      expect(activeSessions[0]).toMatchObject({ pid: process.pid, user: "sqlite", state: "active" });
    });
  });

  test("returns the sections SQLite offers and lists the three it does not", async () => {
    expect(manifest.engines[0]?.facets.monitoring).toEqual({
      overview: "offered",
      performance: "not-offered",
      slowQueries: "not-offered",
      activeSessions: "not-offered",
      tables: "offered",
      indexes: "offered",
      storage: "offered",
    });
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE md_test (id INTEGER PRIMARY KEY)");
      expect((await panelOf(provider, handle, "overview")).overview.tableCount).toBe(1);
      expect((await panelOf(provider, handle, "tables")).tables.map((entry) => entry.tableName)).toEqual(["md_test"]);
      expect((await panelOf(provider, handle, "indexes")).indexes).toEqual([]);
      expect((await panelOf(provider, handle, "storage")).storage.map((entry) => entry.name)).toEqual([
        "Main Database",
      ]);
      for (const request of [
        { panel: "performance" },
        { panel: "slowQueries", limit: 10 },
        { panel: "activeSessions", limit: 10 },
      ] as const) {
        const error = await rejection(provider.monitoring?.panel?.(handle, request, callContext()));
        expect(refusalOf(error).message).toContain("a monitoring panel the session's engine does not offer");
      }
    });
  });

  test("returns table stats for created tables", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
      await query(provider, handle, "INSERT INTO users VALUES (1, 'Alice'), (2, 'Bob')");
      const users = (await panelOf(provider, handle, "tables")).tables.find((entry) => entry.tableName === "users");
      expect(users?.rowCount).toBe(2);
    });
  });

  // The size used to be `rowCount * 100`; the real answer is `dbstat`, which a build carries or does not.
  test("reports dbstat's measured bytes where it exists, and omits the size where it does not", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE wide (id INTEGER PRIMARY KEY, payload TEXT)");
      await query(provider, handle, "INSERT INTO wide VALUES (1, 'x')");
      const wide = (await panelOf(provider, handle, "tables")).tables.find((entry) => entry.tableName === "wide");
      if (wide === undefined) throw new Error("the tables panel lists no wide");
      expect(wide.rowCount).toBe(1);
      expect(wide.tableSizeBytes).not.toBe(100);
      if (await hasDbstat(provider, handle)) {
        expect(wide.tableSizeBytes).toBeGreaterThan(0);
        expect(wide.totalSizeBytes).toBe((wide.tableSizeBytes ?? 0) + (wide.indexSizeBytes ?? 0));
        return;
      }
      expect(wide.tableSizeBytes).toBeUndefined();
      expect(wide.totalSize).toBe("N/A");
      expect(wide.totalSizeBytes).toBe(0);
    });
  });

  test("returns index info for created indexes", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, code TEXT)");
      await query(provider, handle, "CREATE INDEX idx_name ON items(name)");
      await query(provider, handle, "CREATE UNIQUE INDEX idx_code ON items(code)");
      const indexes = (await panelOf(provider, handle, "indexes")).indexes;
      expect(indexes.map((entry) => [entry.indexName, entry.isUnique])).toEqual([
        ["idx_code", true],
        ["idx_name", false],
      ]);
      // SQLite publishes no per-index size: the size says N/A and no byte count claims an empty index.
      for (const entry of indexes) {
        expect(entry.indexSize).toBe("N/A");
        expect("indexSizeBytes" in entry).toBe(false);
      }
    });
  });

  /**
   * `PRAGMA index_info` publishes a NULL name for a key that is an expression (and for one that keys the rowid). The
   * contract holds an index's columns to text, so such a key is answered as the stored `CREATE INDEX` writes it, the
   * index keeping one entry per key as SQLite counts them.
   */
  test("an index on an expression answers its key as written, a contract-valid answer", async () => {
    await withSession(":memory:", async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL)");
      await query(provider, handle, "CREATE INDEX idx_orders_customer ON orders(customer_id)");
      await query(provider, handle, "CREATE INDEX idx_orders_doubled ON orders(total * 2)");
      await query(provider, handle, "CREATE INDEX idx_orders_mixed ON orders(customer_id, lower(total) DESC)");
      const answer = await panelOf(provider, handle, "indexes");
      expect(checkPanelAnswer({ panel: "indexes" }, answer).kind).toBe("read");
      expect(answer.indexes.map((entry) => [entry.indexName, entry.columns])).toEqual([
        ["idx_orders_customer", ["customer_id"]],
        ["idx_orders_doubled", ["total * 2"]],
        ["idx_orders_mixed", ["customer_id", "lower(total) DESC"]],
      ]);
    });
  });

  test("returns storage info", async () => {
    await withSession(":memory:", async (provider, handle) => {
      const [main] = (await panelOf(provider, handle, "storage")).storage;
      expect(main).toMatchObject({ name: "Main Database", location: ":memory:" });
      expect(typeof main?.size).toBe("string");
    });
  });
});

describe("a file-backed database", () => {
  test("getHealth reports the on-disk file size and passes the integrity check", async () => {
    const file = fileAt("health");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE h (id INTEGER PRIMARY KEY)");
      const health = await healthOf(provider, handle);
      expect(health.databaseSize).not.toBe("N/A");
      expect(health.slowQueries[0]?.query).toBe("Integrity: OK");
      expect(health.activeSessions[0]?.database).toBe(file.slice(dir.length + 1));
    });
  });

  test("getOverview reads the database size from the file", async () => {
    await withSession(fileAt("overview"), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE o (id INTEGER PRIMARY KEY)");
      const { overview } = await panelOf(provider, handle, "overview");
      expect(overview.databaseSizeBytes).toBeGreaterThan(0);
      expect(overview.tableCount).toBe(1);
    });
  });

  // In WAL mode a write lands in the -wal and reaches the main file only at a checkpoint, so the size is SQLite's own
  // page count: the main file alone undercounts, and main plus -wal overcounts after a checkpoint (#1449).
  test("getOverview counts data still in the WAL, so no table or index outgrows the database (#1449)", async () => {
    const file = fileAt("wal-size");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "PRAGMA wal_autocheckpoint = 0");
      await query(provider, handle, "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, email TEXT)");
      await query(provider, handle, "CREATE INDEX idx_customers_email ON customers (email)");
      await query(
        provider,
        handle,
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
         INSERT INTO customers (name, email) SELECT 'user' || i, 'user' || i || '@example.com' FROM n`,
      );
      const pageBytes = async () =>
        (
          await query(
            provider,
            handle,
            "SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()",
          )
        ).rows[0]?.bytes as number;
      const walBytes = statSync(`${file}-wal`).size;
      expect(walBytes).toBeGreaterThan(0);
      const pages = await pageBytes();
      expect(statSync(file).size).toBeLessThan(pages);

      const { overview } = await panelOf(provider, handle, "overview");
      expect(overview.databaseSizeBytes).toBe(pages);
      expect((await healthOf(provider, handle)).databaseSize).toBe(overview.databaseSize);
      if (await hasDbstat(provider, handle)) {
        const customers = (await panelOf(provider, handle, "tables")).tables.find(
          (entry) => entry.tableName === "customers",
        );
        expect((customers?.tableSizeBytes ?? 0) + (customers?.indexSizeBytes ?? 0)).toBeLessThanOrEqual(pages);
      }
      expect(
        (await panelOf(provider, handle, "storage")).storage.find((entry) => entry.name === "WAL")?.sizeBytes,
      ).toBe(walBytes);

      await query(provider, handle, "PRAGMA wal_checkpoint(PASSIVE)");
      const checkpointed = await pageBytes();
      expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
      expect(statSync(file).size + statSync(`${file}-wal`).size).toBeGreaterThan(checkpointed);
      expect((await panelOf(provider, handle, "overview")).overview.databaseSizeBytes).toBe(checkpointed);
    });
  });

  test("a main file the size read cannot stat says N/A, not 0 B", async () => {
    const file = fileAt("unstatable");
    await withSession(file, async (provider, handle) => {
      const realStat = fs.statSync;
      const stat = spyOn(fs, "statSync").mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
        if (String(target) === file) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        return realStat(target, options);
      }) as typeof fs.statSync);
      try {
        const main = (await panelOf(provider, handle, "storage")).storage.find(
          (entry) => entry.name === "Main Database",
        );
        expect(main).toEqual({
          name: "Main Database",
          location: file.slice(dir.length + 1),
          size: "N/A",
          sizeBytes: 0,
        });
      } finally {
        stat.mockRestore();
      }
    });
  });

  test("a worker build without dbstat lists table stats with the sizes absent", async () => {
    await withSession(fileAt("no-dbstat"), async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE wide (id INTEGER PRIMARY KEY, payload TEXT)");
      await query(provider, handle, "INSERT INTO wide VALUES (1, 'x')");
      const realAll = SQLiteWorkerClient.prototype.all;
      const all = spyOn(SQLiteWorkerClient.prototype, "all").mockImplementation(async function (
        this: SQLiteWorkerClient,
        sql: string,
        params?: readonly unknown[],
      ) {
        if (sql.includes("FROM dbstat")) throw new Error("no such table: dbstat");
        return realAll.call(this, sql, params);
      });
      try {
        const [wide] = (await panelOf(provider, handle, "tables")).tables;
        expect(wide).toMatchObject({ tableName: "wide", rowCount: 1, totalSize: "N/A" });
        expect(wide?.tableSizeBytes).toBeUndefined();
      } finally {
        all.mockRestore();
      }
    });
  });

  // The legacy provider answered "Provider is not connected"; the package's read meets the stopped child and is answered
  // as a database failure naming it (an answer change the move's ledger records).
  test("a close that lands while the stats are being read fails the read, naming the stopped worker", async () => {
    const { provider, handle } = await opened(fileAt("close-mid-read"));
    await query(provider, handle, "CREATE TABLE a (id INTEGER PRIMARY KEY)");
    const realAll = SQLiteWorkerClient.prototype.all;
    const all = spyOn(SQLiteWorkerClient.prototype, "all").mockImplementation(async function (
      this: SQLiteWorkerClient,
      sql: string,
      params?: readonly unknown[],
    ) {
      const rows = await realAll.call(this, sql, params);
      // The table list has answered; the person closes the connection before the counts.
      if (sql.includes("sqlite_master") && sql.includes("ORDER BY name")) await provider.close(handle, callContext());
      return rows;
    });
    try {
      const error = await rejection(provider.monitoring?.panel?.(handle, { panel: "tables" }, callContext()));
      expect(refusalOf(error)).toEqual({ kind: "database", message: "SQLite worker is not running" });
    } finally {
      all.mockRestore();
    }
  });

  // close() kills or closes the child, which releases the file synchronously, rather than leaving its release to a
  // collector. POSIX renames an open file, so the rename is Windows' answer; /proc/self/fd is Linux's.
  test("disconnect releases the file rather than scheduling it", async () => {
    const file = fileAt("release");
    await withSession(file, async (provider, handle) => {
      await query(provider, handle, "CREATE TABLE r (id INTEGER PRIMARY KEY, v TEXT)");
      await query(provider, handle, "INSERT INTO r VALUES (1, 'held')");
      expect(existsSync(`${file}-wal`)).toBe(true);
    });
    renameSync(file, `${file}.moved`);
    renameSync(`${file}.moved`, file);
    if (existsSync("/proc/self/fd")) expect(heldUnder(file)).toEqual([]);
    await withSession(file, async (provider, handle) => {
      expect((await query(provider, handle, "SELECT v FROM r")).rows).toEqual([{ v: "held" }]);
    });
  });

  test("a worker restart that cannot spawn rejects the statement, and a later statement starts a worker again", async () => {
    const { provider, handle, session } = await openedWithSession(fileAt("restart-spawn"));
    try {
      session.worker?.terminate();
      const realSpawn = childProcess.spawn;
      const spawn = spyOn(childProcess, "spawn").mockImplementation(((
        _command: string,
        args: readonly string[],
        options: childProcess.SpawnOptions,
      ) => realSpawn("libredb-missing-sqlite-worker", args, options)) as unknown as typeof childProcess.spawn);
      let error: unknown;
      try {
        error = await rejection(query(provider, handle, "SELECT 1 AS one"));
      } finally {
        spawn.mockRestore();
      }
      expect(refusalOf(error).kind).toBe("database");
      expect(refusalOf(error).message).toMatch(/SQLite worker failed: .*libredb-missing-sqlite-worker/);
      expect((await query(provider, handle, "SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await provider.close(handle, callContext());
    }
  });
});

describe("the open's busy bound", () => {
  /** A file under a rollback journal, so the open's switch to WAL needs every other reader gone. */
  function rollbackJournalFile(): string {
    const file = fileAt("journal");
    const setup = new DatabaseSync(file);
    setup.exec("PRAGMA journal_mode = DELETE");
    setup.exec("CREATE TABLE j (id INTEGER PRIMARY KEY)");
    setup.close();
    return file;
  }

  /** A file already in WAL mode with no -wal or -shm beside it, as the seed publishes the sample. */
  function walFile(): string {
    const file = fileAt("wal");
    const setup = new DatabaseSync(file);
    setup.exec("PRAGMA journal_mode = WAL");
    setup.exec("CREATE TABLE j (id INTEGER PRIMARY KEY)");
    setup.close();
    return file;
  }

  /**
   * Another connection in its own `node` process that holds `file` for `holdMs` once it says "held", then lets go: a
   * read transaction, or the file's exclusive lock as a WAL recovery or a last close's checkpoint holds it. Its own
   * process, because the in-process open waits on this thread and a holder here could not let go while it does.
   */
  async function holderInChild(file: string, hold: "reader" | "exclusive", holdMs: number) {
    const child = childProcess.spawn(
      "node",
      [
        "-e",
        [
          'const { DatabaseSync } = require("node:sqlite");',
          hold === "reader"
            ? `const db = new DatabaseSync(${JSON.stringify(file)}, { readOnly: true });\ndb.exec("BEGIN");`
            : `const db = new DatabaseSync(${JSON.stringify(file)});\ndb.exec("PRAGMA locking_mode = EXCLUSIVE");\ndb.exec("BEGIN EXCLUSIVE");`,
          'db.prepare("SELECT COUNT(*) AS n FROM j").get();',
          'process.stdout.write("held\\n");',
          `setTimeout(() => { db.exec("COMMIT"); db.close(); }, ${holdMs});`,
        ].join("\n"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const exited = once(child, "exit");
    const [line] = (await once(child.stdout, "data")) as [Buffer];
    // A child's stdout ends its line with LF on every platform here: the program writes "\n" itself.
    expect(line.toString()).toBe("held\n");
    return { exited };
  }

  test.each(["1", "0"])(
    "with LIBREDB_SQLITE_WORKER=%s an open waits for a reader of a rollback-journal file that lets go within the bound",
    async (worker) => {
      const file = rollbackJournalFile();
      const reader = await holderInChild(file, "reader", 300);
      await withSession(
        file,
        async () => {
          await reader.exited;
          // The file header's read and write versions, 2 and 2: the open switched it to WAL.
          expect([...readFileSync(file).subarray(18, 20)]).toEqual([2, 2]);
        },
        { env: { LIBREDB_SQLITE_WORKER: worker } },
      );
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  test.each(["1", "0"])(
    "with LIBREDB_SQLITE_WORKER=%s an open of a WAL-mode file waits for another connection's exclusive lock that lets go within the bound",
    async (worker) => {
      const file = walFile();
      const holder = await holderInChild(file, "exclusive", 300);
      await withSession(
        file,
        async (provider, handle) => {
          await holder.exited;
          expect((await query(provider, handle, "SELECT COUNT(*) AS n FROM j")).rows).toEqual([{ n: 0 }]);
        },
        { env: { LIBREDB_SQLITE_WORKER: worker } },
      );
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  test(
    "an open beside a reader held past the bound fails with database is locked once the bound is spent",
    async () => {
      const file = rollbackJournalFile();
      const reader = new DatabaseSync(file, { readOnly: true });
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) FROM j").get();
      const started = performance.now();
      let error: unknown;
      try {
        error = await rejection(opened(file));
      } finally {
        reader.exec("COMMIT");
        reader.close();
      }
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: "Failed to open SQLite database: database is locked",
      });
      expect(performance.now() - started).toBeGreaterThanOrEqual(SQLITE_OPEN_BUSY_TIMEOUT_MS / 2);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  test.each(["1", "0"])(
    "with LIBREDB_SQLITE_WORKER=%s the bound covers the open only, and a statement after it does not wait",
    async (worker) => {
      await withSession(
        fileAt("bound"),
        async (provider, handle) => {
          expect((await query(provider, handle, "PRAGMA busy_timeout")).rows).toEqual([{ timeout: 0 }]);
        },
        { env: { LIBREDB_SQLITE_WORKER: worker } },
      );
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});

describe("a path the open cannot use", () => {
  // Linux only: /proc is procfs there, which refuses a new folder; the walk creates one level at a time, so the error
  // names the first missing level rather than the deepest one.
  test.skipIf(!existsSync("/proc/self"))(
    "a folder under /proc fails at once with the open error, naming ENOENT and the folder",
    async () => {
      const folder = `/proc/libredb-${process.pid}-${Date.now()}`;
      const error = await rejection(opened(join(folder, "x", "app.db")));
      expect(refusalOf(error).kind).toBe("connection");
      expect(refusalOf(error).message).toStartWith("Failed to open SQLite database: ENOENT");
      expect(refusalOf(error).message).toContain(`mkdir '${folder}'`);
    },
  );

  // POSIX only: a character device such as /dev/null exists there; SQLite used to report a connection to it.
  test.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)(
    "a character device is refused instead of reported connected",
    async () => {
      const error = await rejection(opened("/dev/null"));
      expect(refusalOf(error)).toEqual({
        kind: "connection",
        message: "Failed to open SQLite database: /dev/null is a character device, not a regular file",
      });
    },
  );
});
