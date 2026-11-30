/**
 * The in-process driver, node:sqlite on every runtime, through its adapter: the seam every row and every parameter
 * crosses. Ported by title from Studio's tests/unit/db/sqlite-driver.test.ts at the parent of the move (f4b581dfe); the
 * titles about bun:sqlite and the runtime-selected driver have no home here, since the package runs node:sqlite alone
 * (the move's case table names each). The stand-in answers what the adapter reads, so its semantics are pinned without
 * a database, and the real module, Bun's own node:sqlite under this suite, is driven beside it.
 *
 * `buildTableStats`, the table panel's row, is held here too: Studio's suite held it beside the provider.
 */
import { describe, expect, test } from "bun:test";
import {
  createNodeSQLiteDriver,
  loadSQLiteDriver,
  type NodeDatabaseSyncLike,
  normalizeSQLiteBigInt,
} from "../../src/driver";
import { buildTableStats } from "../../src/introspect";

/** In-memory stand-in for node:sqlite's DatabaseSync. */
class StubDatabaseSync implements NodeDatabaseSyncLike {
  static lastInstance: StubDatabaseSync | undefined;
  readonly path: string;
  readonly options: { readOnly?: boolean; readBigInts?: boolean } | undefined;
  readonly calls: string[] = [];
  isTransaction = false;

  constructor(path: string, options?: { readOnly?: boolean; readBigInts?: boolean }) {
    this.path = path;
    this.options = options;
    StubDatabaseSync.lastInstance = this;
  }

  exec(sql: string): void {
    this.calls.push(`exec:${sql}`);
  }

  prepare(sql: string): ReturnType<NodeDatabaseSyncLike["prepare"]> {
    this.calls.push(`prepare:${sql}`);
    return {
      all: (...params: unknown[]) => [{ sql, params }],
      get: (...params: unknown[]) => (params[0] === "miss" ? undefined : { sql, first: params[0] }),
      run: (...params: unknown[]) => ({ changes: params[0] === "bigint" ? BigInt(3) : 1 }),
      setReturnArrays: () => {},
      columns: () => [
        { name: "sql", type: "TEXT" },
        { name: "params", type: null },
      ],
    };
  }

  close(): void {
    this.calls.push("close");
  }
}

/** The stand-in's last instance, which a test that built one reads. */
function lastStub(): StubDatabaseSync {
  const stub = StubDatabaseSync.lastInstance;
  if (stub === undefined) throw new Error("No stand-in was built.");
  return stub;
}

describe("createNodeSQLiteDriver() adapter semantics", () => {
  test("bridges exec/prepare/close", () => {
    const Driver = createNodeSQLiteDriver(StubDatabaseSync);
    const db = new Driver("/tmp/adapter.db");
    const stub = lastStub();
    expect(stub.path).toBe("/tmp/adapter.db");
    db.exec("CREATE TABLE t (id)");
    expect(stub.calls).toContain("exec:CREATE TABLE t (id)");
    expect(db.prepare("SELECT * FROM t WHERE id = ?").all(7)).toEqual([
      { sql: "SELECT * FROM t WHERE id = ?", params: [7] },
    ]);
    db.close();
    expect(stub.calls).toContain("close");
  });

  test("sends the digits of a 64-bit integer back as that integer, and leaves other strings alone", () => {
    const Driver = createNodeSQLiteDriver(StubDatabaseSync);
    const stmt = new Driver("/tmp/adapter.db").prepare("SELECT * FROM t WHERE id = ?");
    expect(stmt.all("9007199254740993", "007", 7, null)).toEqual([
      { sql: "SELECT * FROM t WHERE id = ?", params: [BigInt("9007199254740993"), "007", 7, null] },
    ]);
    // The stub echoes its parameter into a top-level cell, where the outbound conversion prints it straight back.
    expect(stmt.get("9007199254740993")).toEqual({ sql: "SELECT * FROM t WHERE id = ?", first: "9007199254740993" });
  });

  test("get() maps node:sqlite's undefined miss to null", () => {
    const stmt = new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/adapter.db").prepare("SELECT 1");
    expect(stmt.get("hit")).toEqual({ sql: "SELECT 1", first: "hit" });
    expect(stmt.get("miss")).toBeNull();
  });

  test("run() normalizes bigint change counts to number", () => {
    const stmt = new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/adapter.db").prepare("DELETE FROM t");
    expect(stmt.run("bigint")).toEqual({ changes: 3 });
    expect(stmt.run("number")).toEqual({ changes: 1 });
  });

  test("maps the read-only open flag onto node:sqlite's readOnly option", () => {
    new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/agent.db", { readonly: true });
    expect(lastStub().options).toEqual({ readOnly: true, readBigInts: true });
  });

  test("opens read-write when no read-only flag is given (the shared editor path)", () => {
    new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/editor.db");
    expect(lastStub().options).toEqual({ readOnly: false, readBigInts: true });
  });

  test("republishes node:sqlite's isTransaction as inTransaction", () => {
    const db = new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/tx.db");
    expect(db.inTransaction).toBe(false);
    lastStub().isTransaction = true;
    expect(db.inTransaction).toBe(true);
  });

  test("the node adapter reads columns(), and answers no rows where columns() is empty", () => {
    const stmt = new (createNodeSQLiteDriver(StubDatabaseSync))("/tmp/cols.db").prepare("SELECT x");
    expect(stmt.declaredColumns()).toEqual([
      ["sql", "TEXT"],
      ["params", undefined],
    ]);
    expect(stmt.returnsRows()).toBe(true);
  });
});

describe("the real node:sqlite driver", () => {
  test("loadSQLiteDriver() builds the adapter over the real node:sqlite import", async () => {
    const Driver = await loadSQLiteDriver();
    const db = new Driver(":memory:");
    db.exec("CREATE TABLE t (a INTEGER)");
    db.prepare("INSERT INTO t VALUES (?)").run(7);
    expect(db.prepare("SELECT a FROM t").all()).toEqual([{ a: 7 }]);
    expect(db.prepare("SELECT a FROM t WHERE a = ?").get(999)).toBeNull();
    expect(db.prepare("DELETE FROM t").run()).toEqual({ changes: 1 });
    expect(db.prepare("PRAGMA foreign_keys = ON").returnsRows()).toBe(false);
    db.close();
  });

  test("the real node:sqlite driver reads a 64-bit id back whole, and edits it on a column with no affinity", async () => {
    const db = new (await loadSQLiteDriver())(":memory:");
    db.exec("CREATE TABLE t (id, label TEXT)");
    db.exec("INSERT INTO t VALUES (9007199254740993, 'far'), (9007199254740992, 'near')");
    expect(db.prepare("SELECT id FROM t ORDER BY label").values()).toEqual([
      ["9007199254740993"],
      ["9007199254740992"],
    ]);
    expect(db.prepare("UPDATE t SET label = 'x' WHERE id = ?").run("9007199254740993")).toEqual({ changes: 1 });
    db.close();
  });

  test("a BLOB cell leaves the seam as a Buffer over exactly the cell's bytes", async () => {
    const db = new (await loadSQLiteDriver())(":memory:");
    const row = db.prepare("SELECT x'DEADBEEF00FF' AS b").get() as { b: Buffer };
    expect(Buffer.isBuffer(row.b)).toBe(true);
    expect([...row.b]).toEqual([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]);
    db.close();
  });
});

describe("64-bit integers", () => {
  test("normalizeSQLiteBigInt() keeps numbers where that is lossless and digits where it is not", () => {
    expect(normalizeSQLiteBigInt(BigInt("0"))).toBe(0);
    expect(normalizeSQLiteBigInt(BigInt("-1"))).toBe(-1);
    expect(normalizeSQLiteBigInt(BigInt("9007199254740991"))).toBe(9007199254740991);
    expect(normalizeSQLiteBigInt(BigInt("-9007199254740991"))).toBe(-9007199254740991);
    expect(normalizeSQLiteBigInt(BigInt("9007199254740992"))).toBe("9007199254740992");
    expect(normalizeSQLiteBigInt(BigInt("-9007199254740993"))).toBe("-9007199254740993");
    expect(normalizeSQLiteBigInt(BigInt("9223372036854775807"))).toBe("9223372036854775807");
  });
});

describe("the table panel's row", () => {
  test("buildTableStats states the measured bytes when it has them", () => {
    expect(buildTableStats("big", 200, { tableSizeBytes: 823296, indexSizeBytes: 929792 })).toEqual({
      schemaName: "main",
      tableName: "big",
      rowCount: 200,
      tableSize: "804 KB",
      tableSizeBytes: 823296,
      indexSize: "908 KB",
      indexSizeBytes: 929792,
      totalSize: "1.67 MB",
      totalSizeBytes: 1753088,
    });
  });

  test("buildTableStats omits every byte field when it has none", () => {
    const stats = buildTableStats("wide", 1, null);
    expect(stats).toEqual({ schemaName: "main", tableName: "wide", rowCount: 1, totalSize: "N/A", totalSizeBytes: 0 });
    expect(Object.hasOwn(stats, "tableSizeBytes")).toBe(false);
    expect(Object.hasOwn(stats, "tableSize")).toBe(false);
  });
});
