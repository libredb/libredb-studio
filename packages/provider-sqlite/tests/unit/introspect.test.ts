/**
 * SQLite's readings when one of their statements answers something a real engine does not, or fails: the overview's
 * and the health answer's size read, the health answer's integrity and journal reads, the storage panel's size read and
 * the tables panel's `dbstat` read. Ported by title from Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts
 * at the parent of the move), which reached these cases by swapping the provider's database handle for one that
 * intercepts a named statement. Here the readings are called on a handle over a real in-memory database that does the
 * same: everything not matched still reaches the engine, so each case keeps a live control beside the intercepted read.
 */
import { describe, expect, test } from "bun:test";
import { loadSQLiteDriver } from "../../src/driver";
import { DirectSQLiteHandle, type SQLiteHandle } from "../../src/handle";
import { readHealth, readOverview, readStorageStats, readTableStats } from "../../src/introspect";

/** What an intercepted read does instead of reaching the engine: answer these rows, or throw this. */
type Intercept = { readonly rows: readonly unknown[] } | { readonly fails: unknown };

/** A handle over a fresh in-memory database, with each statement containing a key of `intercepts` intercepted. */
async function interceptingHandle(
  intercepts: Readonly<Record<string, Intercept>>,
  setup: readonly string[] = [],
): Promise<SQLiteHandle> {
  const real = new DirectSQLiteHandle(new (await loadSQLiteDriver())(":memory:"));
  for (const statement of setup) await real.exec(statement);
  const interceptOf = (sql: string): Intercept | undefined =>
    Object.entries(intercepts).find(([match]) => sql.includes(match))?.[1];
  const answer = (intercept: Intercept): readonly unknown[] => {
    if ("fails" in intercept) throw intercept.fails;
    return intercept.rows;
  };
  return {
    exec: (sql) => real.exec(sql),
    all: async (sql, params) => {
      const intercept = interceptOf(sql);
      return intercept === undefined ? real.all(sql, params) : [...answer(intercept)];
    },
    get: async (sql, params) => {
      const intercept = interceptOf(sql);
      return intercept === undefined ? real.get(sql, params) : (answer(intercept)[0] ?? null);
    },
    queryRows: (sql, params) => real.queryRows(sql, params),
    inTransaction: () => real.inTransaction(),
    close: () => real.close(),
  };
}

describe("a :memory: size read that answers no measurement", () => {
  test("no row at all leaves databaseSizeBytes absent, not 0", async () => {
    const overview = await readOverview(await interceptingHandle({ page_count: { rows: [] } }));
    expect("databaseSizeBytes" in overview).toBe(false);
    expect(overview.databaseSize).toBe("N/A");
  });

  test("a row whose size is undefined leaves databaseSizeBytes absent, not 0", async () => {
    const overview = await readOverview(await interceptingHandle({ page_count: { rows: [{ size: undefined }] } }));
    expect("databaseSizeBytes" in overview).toBe(false);
    expect(overview.databaseSize).toBe("N/A");
  });

  test("a row whose size really is 0 is kept as a measurement", async () => {
    const overview = await readOverview(await interceptingHandle({ page_count: { rows: [{ size: 0 }] } }));
    expect(overview.databaseSizeBytes).toBe(0);
    expect(overview.databaseSize).not.toBe("N/A");
  });

  test("a size read that fails leaves databaseSizeBytes absent, not 0", async () => {
    const handle = await interceptingHandle({ page_count: { fails: new Error("disk I/O error") } }, [
      "CREATE TABLE v (id INTEGER PRIMARY KEY)",
    ]);
    const overview = await readOverview(handle);
    expect("databaseSizeBytes" in overview).toBe(false);
    expect(overview.databaseSize).toBe("N/A");
    // The control: the failure stays contained to the one reading it belongs to.
    expect(overview.tableCount).toBe(1);
  });

  test("getHealth reads N/A, not Unknown, when the size read fails", async () => {
    const handle = await interceptingHandle({ page_count: { fails: new Error("disk I/O error") } });
    expect((await readHealth({ handle, dbPath: ":memory:" }, process.pid)).databaseSize).toBe("N/A");
  });
});

describe("getHealth() when its reads fail", () => {
  test("a refused integrity check reads FAILED and a refused journal mode reads unknown", async () => {
    const handle = await interceptingHandle({
      integrity_check: { fails: new Error("disk I/O error") },
      journal_mode: { fails: new Error("disk I/O error") },
    });
    const health = await readHealth({ handle, dbPath: ":memory:" }, process.pid);
    expect(health.slowQueries.map((entry) => entry.query)).toEqual(["Integrity: FAILED", "Journal Mode: unknown"]);
  });
});

describe("getStorageStats() when the size read fails", () => {
  test("an in-memory database whose size read is refused says N/A, not 0 B", async () => {
    const handle = await interceptingHandle({ page_count: { fails: new Error("disk I/O error") } });
    const [main] = await readStorageStats({ handle, dbPath: ":memory:" });
    expect(main).toEqual({ name: "Main Database", location: ":memory:", size: "N/A", sizeBytes: 0 });
  });
});

describe("the tables panel's dbstat read", () => {
  /**
   * The rows node:sqlite 3.51.2 returned for a seeded database (200 rows of 4 KB text in `big` with an index on it, 200
   * short rows in `small`), measured on 2026-08-24 for Studio's suite: big 804 KB + 908 KB, small 4 KB + 8 KB.
   */
  test("aggregates dbstat page bytes per table, indexes onto their table", async () => {
    const handle = await interceptingHandle(
      {
        "FROM dbstat": {
          rows: [
            { name: "big", bytes: 823296 },
            { name: "idx_big", bytes: 929792 },
            { name: "small", bytes: 4096 },
            { name: "sqlite_autoindex_small_1", bytes: 8192 },
          ],
        },
        "WHERE type = 'index'\n": {
          rows: [
            { name: "idx_big", tbl_name: "big" },
            { name: "sqlite_autoindex_small_1", tbl_name: "small" },
          ],
        },
      },
      ["CREATE TABLE big (id INTEGER PRIMARY KEY, v TEXT)", "CREATE TABLE small (id INTEGER PRIMARY KEY, v TEXT)"],
    );
    const stats = await readTableStats(handle);
    expect(stats.map((entry) => [entry.tableName, entry.tableSizeBytes, entry.indexSizeBytes])).toEqual([
      ["big", 823296, 929792],
      // An implicit sqlite_autoindex_* occupies real pages and is not a table of its own, so it counts as its table's
      // index bytes and never as a row of the list.
      ["small", 4096, 8192],
    ]);
  });

  test("answers uniformly for every table in the list, never some sized and some not", async () => {
    const handle = await interceptingHandle({}, ["CREATE TABLE a (id INTEGER)", "CREATE TABLE b (id INTEGER)"]);
    const stats = await readTableStats(handle);
    expect(stats.map((entry) => entry.tableName)).toEqual(["a", "b"]);
    const sized = stats.filter((entry) => entry.tableSizeBytes !== undefined).length;
    expect(sized === 0 || sized === stats.length).toBe(true);
    // And the arm is the one this build is on, so a reading that dropped every size on a dbstat build is still caught.
    const hasDbstat = await handle.all("SELECT 1 FROM dbstat LIMIT 1").then(
      () => true,
      () => false,
    );
    expect(sized === stats.length).toBe(hasDbstat);
  });
});
