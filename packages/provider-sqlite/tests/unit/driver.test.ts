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
  type NodeDatabaseSyncConstructor,
  type NodeDatabaseSyncLike,
  normalizeSQLiteBigInt,
  type SQLiteConstructor,
  type SQLiteDeclaredColumn,
  toSQLiteBindValue,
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
    if (sql === "SELECT bigints") return bigIntStatement();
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

/**
 * What node:sqlite hands back once `readBigInts` is on: every integer is a BigInt, the huge id and the `1` alike.
 *
 * Written `BigInt("...")` rather than as `123n` literals, as Studio's suite wrote it. `null` is node:sqlite's word for a
 * column SQLite declared nothing for, here `nothing`.
 */
function bigIntStatement(): ReturnType<NodeDatabaseSyncLike["prepare"]> {
  const row = () => ({ small: BigInt("1"), huge: BigInt("9007199254740993"), text: "x", nothing: null });
  const cells = () => [BigInt("1"), BigInt("9007199254740993"), "x", null];
  let arrays = false;
  return {
    all: () => [arrays ? cells() : row()],
    setReturnArrays: (enabled: boolean) => {
      arrays = enabled;
    },
    get: () => row(),
    run: () => ({ changes: BigInt("2") }),
    columns: () => [
      { name: "small", type: "INTEGER" },
      { name: "huge", type: "INTEGER" },
      { name: "text", type: "TEXT" },
      { name: "nothing", type: null },
    ],
  };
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

/**
 * Ported by title from Studio's suite; a legacy title that ran over both adapters (`the %s adapter ...`) runs over the
 * one adapter the package has, so its title is kept.
 */
describe("the adapter converts every 64-bit integer at the seam", () => {
  const NODE = [["node", () => createNodeSQLiteDriver(StubDatabaseSync)]] as const;

  test.each(NODE)("the %s adapter converts every BigInt a statement returns", (_name, makeDriver) => {
    const stmt = new (makeDriver())("/tmp/bigint.db").prepare("SELECT bigints");
    expect(stmt.all()).toEqual([{ small: 1, huge: "9007199254740993", text: "x", nothing: null }]);
    expect(stmt.get()).toEqual({ small: 1, huge: "9007199254740993", text: "x", nothing: null });
    expect(stmt.run()).toEqual({ changes: 2 });
  });

  test.each(NODE)("the %s adapter reads array rows with every BigInt converted", (_name, makeDriver) => {
    const stmt = new (makeDriver())("/tmp/bigint.db").prepare("SELECT bigints");
    expect(stmt.values()).toEqual([[1, "9007199254740993", "x", null]]);
    // node:sqlite's array mode is switched back off after the read, so a later all() still answers objects.
    expect(stmt.all()).toEqual([{ small: 1, huge: "9007199254740993", text: "x", nothing: null }]);
  });

  test.each(NODE)("the %s adapter lets no BigInt reach JSON.stringify", (_name, makeDriver) => {
    const stmt = new (makeDriver())("/tmp/bigint.db").prepare("SELECT bigints");
    for (const row of stmt.all() as Record<string, unknown>[]) {
      for (const value of Object.values(row)) expect(typeof value).not.toBe("bigint");
    }
    expect(() => JSON.stringify(stmt.all())).not.toThrow();
  });

  test.each(NODE)("the %s adapter answers undefined, not null, for an undeclared column", (_name, makeDriver) => {
    const pairs = new (makeDriver())(":memory:").prepare("SELECT bigints").declaredColumns();
    expect(pairs[3]?.[1]).toBeUndefined();
    expect(Object.is(pairs[3]?.[1], null)).toBe(false);
  });

  test.each(NODE)("the %s adapter answers true for a statement with result columns", (_name, makeDriver) => {
    expect(new (makeDriver())(":memory:").prepare("SELECT bigints").returnsRows()).toBe(true);
  });

  test("the node adapter answers false when node:sqlite's columns() is empty", () => {
    class NoColumns extends StubDatabaseSync {
      override prepare(sql: string): ReturnType<NodeDatabaseSyncLike["prepare"]> {
        return { ...super.prepare(sql), columns: () => [] };
      }
    }
    expect(new (createNodeSQLiteDriver(NoColumns))(":memory:").prepare("INSERT").returnsRows()).toBe(false);
  });
});

/**
 * The same reading, against the real node:sqlite module (Bun's own under this suite). Before the fix node:sqlite threw
 * ERR_OUT_OF_RANGE on the first of these rows.
 */
async function assertReadsSixtyFourBitIds(): Promise<void> {
  const db = new (await loadSQLiteDriver())(":memory:");
  try {
    db.exec("CREATE TABLE big (id INTEGER PRIMARY KEY, label TEXT)");
    db.exec("INSERT INTO big VALUES (9007199254740992, 'neighbour'), (9007199254740993, 'target')");
    expect(db.prepare("SELECT id, label FROM big ORDER BY id").all()).toEqual([
      { id: "9007199254740992", label: "neighbour" },
      { id: "9007199254740993", label: "target" },
    ]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM big").get()).toEqual({ count: 2 });
    expect(db.prepare("SELECT 1 AS one").get()).toEqual({ one: 1 });
  } finally {
    db.close();
  }
}

/** A column with NO affinity compares its operands as they stand, so the digits the read printed matched nothing. */
async function assertEditsSixtyFourBitIdOnANoAffinityColumn(): Promise<void> {
  const db = new (await loadSQLiteDriver())(":memory:");
  try {
    db.exec("CREATE TABLE k (id, label TEXT)");
    db.exec("INSERT INTO k VALUES (9007199254740992, 'neighbour'), (9007199254740993, 'target')");
    const target = db.prepare("SELECT id FROM k WHERE label = 'target'").get() as { id: unknown };
    expect(target.id).toBe("9007199254740993");
    expect(db.prepare("SELECT label FROM k WHERE id = ?").get(target.id)).toEqual({ label: "target" });
    expect(db.prepare("SELECT label FROM k WHERE id = ?").all(target.id)).toEqual([{ label: "target" }]);
    expect(db.prepare("UPDATE k SET label = 'edited' WHERE id = ?").run(target.id)).toEqual({ changes: 1 });
    expect(db.prepare("SELECT id, label FROM k ORDER BY id").all()).toEqual([
      { id: "9007199254740992", label: "neighbour" },
      { id: "9007199254740993", label: "edited" },
    ]);
  } finally {
    db.close();
  }
}

describe("the real node:sqlite driver and 64-bit ids", () => {
  test("the real node:sqlite driver edits a 64-bit id on a column with no affinity", async () => {
    await assertEditsSixtyFourBitIdOnANoAffinityColumn();
  });

  test("the real node:sqlite driver reads a 64-bit id back whole", async () => {
    await assertReadsSixtyFourBitIds();
  });
});

describe("normalizeSQLiteBigInt() boundary, independently", () => {
  const EDGES: [string, number | string][] = [
    ["9007199254740990", 9007199254740990],
    ["9007199254740991", 9007199254740991],
    ["9007199254740992", "9007199254740992"],
    ["9007199254740993", "9007199254740993"],
    ["-9007199254740991", -9007199254740991],
    ["-9007199254740992", "-9007199254740992"],
    ["-9007199254740993", "-9007199254740993"],
    ["9223372036854775807", "9223372036854775807"],
    ["-9223372036854775808", "-9223372036854775808"],
  ];

  test.each(EDGES)("%s converts to the expected shape", (digits, expected) => {
    expect(normalizeSQLiteBigInt(BigInt(digits))).toEqual(expected);
  });

  test("never stringifies a value the safe range holds", () => {
    for (const value of [0, 1, -1, 2, 1000, 2 ** 31, -(2 ** 31), 9007199254740990, 9007199254740991]) {
      const converted = normalizeSQLiteBigInt(BigInt(String(value)));
      expect(typeof converted).toBe("number");
      expect(converted).toBe(value);
    }
  });

  test("never loses a digit, whichever shape it picks", () => {
    for (const digits of [
      "0",
      "1",
      "-1",
      "9007199254740991",
      "9007199254740992",
      "9007199254740993",
      "9007199254740994",
      "-9007199254740993",
      "1234567890123456789",
      "9223372036854775807",
      "-9223372036854775808",
    ]) {
      const converted = normalizeSQLiteBigInt(BigInt(digits));
      expect(BigInt(converted)).toBe(BigInt(digits));
      expect(typeof converted === "number" || typeof converted === "string").toBe(true);
    }
  });
});

describe("toSQLiteBindValue()", () => {
  const LEFT_ALONE = [
    "9007199254740991",
    "-9007199254740991",
    "7",
    "0",
    "007",
    "0009007199254740993",
    "+9007199254740993",
  ];

  test("converts nothing the read could not have printed", () => {
    for (const value of [...LEFT_ALONE, " 9007199254740993", "", "-", "9007199254740993.0", "9223372036854775808"]) {
      expect(typeof toSQLiteBindValue(value)).toBe("string");
    }
  });

  test("round-trips every shape normalizeSQLiteBigInt prints as digits", () => {
    for (const digits of [
      "9007199254740992",
      "9007199254740993",
      "-9007199254740992",
      "-9007199254740993",
      "9223372036854775807",
      "-9223372036854775808",
    ]) {
      const printed = normalizeSQLiteBigInt(BigInt(digits));
      expect(typeof printed).toBe("string");
      expect(toSQLiteBindValue(printed)).toBe(BigInt(digits));
    }
    for (const digits of ["0", "1", "-1", "9007199254740991", "-9007199254740991"]) {
      expect(typeof normalizeSQLiteBigInt(BigInt(digits))).toBe("number");
      expect(toSQLiteBindValue(digits)).toBe(digits);
    }
  });

  test("passes every non-string parameter through by identity", () => {
    const blob = new Uint8Array([1, 2, 3]);
    const date = new Date(0);
    const named = { $id: "9007199254740993" };
    for (const value of [7, -7, 1.5, true, false, null, undefined, blob, date, named, BigInt("1")]) {
      expect(toSQLiteBindValue(value)).toBe(value);
    }
  });
});

/** The adapter over a node:sqlite stand-in whose every read answers with `record`. */
function driverReturning(record: unknown): SQLiteConstructor {
  class RecordDatabase implements NodeDatabaseSyncLike {
    readonly isTransaction = false;
    exec(): void {}
    prepare(): ReturnType<NodeDatabaseSyncLike["prepare"]> {
      return {
        all: () => [record],
        setReturnArrays: () => {},
        get: () => record,
        run: () => ({ changes: 1 }),
        columns: () => [],
      };
    }
    close(): void {}
  }
  return createNodeSQLiteDriver(RecordDatabase as NodeDatabaseSyncConstructor);
}

describe("the record seam's guards", () => {
  test("a bare 64-bit integer is converted at the seam, not handed on as a BigInt", () => {
    const huge = new (driverReturning(BigInt("9007199254740993")))(":memory:").prepare("SELECT id FROM t");
    expect(huge.get()).toBe("9007199254740993");
    const small = new (driverReturning(BigInt("1")))(":memory:").prepare("SELECT 1");
    expect(small.get()).toBe(1);
    expect(() => JSON.stringify(huge.get())).not.toThrow();
  });

  test("a typed array is handed back untouched, not walked cell by cell", () => {
    const blob = new Uint8Array([0, 1, 254, 255]);
    expect(new (driverReturning(blob))(":memory:").prepare("SELECT data FROM t").get()).toBe(blob);
    // A typed array whose cells ARE 64-bit integers: walking it would write a number into a BigInt64Array cell, which
    // throws, so this is the guard doing the work rather than the loop finding no BigInt.
    const cells = new BigInt64Array([BigInt(1), BigInt("9007199254740993")]);
    const cellStmt = new (driverReturning(cells))(":memory:").prepare("SELECT ids FROM t");
    expect(cellStmt.get()).toBe(cells);
    expect(Array.from(cells).map(String)).toEqual(["1", "9007199254740993"]);
    expect(cellStmt.all()).toEqual([cells]);
  });
});

describe("a BLOB cell leaves the seam as a Buffer", () => {
  /** A row whose BLOB is a VIEW into a larger buffer, so an offset mistake shows. */
  function blobRow(): Record<string, unknown> {
    const backing = new Uint8Array([7, 0xde, 0xad, 0xbe, 0xef, 0x00, 0xff, 7]);
    return { id: 1, bin: backing.subarray(1, 7), empty: new Uint8Array(0) };
  }

  test("get() hands back a Buffer over exactly the cell's bytes", () => {
    const row = new (driverReturning(blobRow()))(":memory:").prepare("SELECT bin FROM t").get() as Record<
      string,
      unknown
    >;
    expect(Buffer.isBuffer(row.bin)).toBe(true);
    expect(JSON.parse(JSON.stringify(row))).toEqual({
      id: 1,
      bin: { type: "Buffer", data: [0xde, 0xad, 0xbe, 0xef, 0x00, 0xff] },
      empty: { type: "Buffer", data: [] },
    });
  });

  test("all() converts every row's BLOB cells the same way", () => {
    const [row] = new (driverReturning(blobRow()))(":memory:").prepare("SELECT bin FROM t").all() as Record<
      string,
      unknown
    >[];
    expect(Buffer.isBuffer(row?.bin)).toBe(true);
    expect(Array.from(row?.bin as Uint8Array)).toEqual([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]);
  });
});

/** The pairs the real driver declares for one statement, after its rows were read. */
async function declarationsOf(sql: string): Promise<SQLiteDeclaredColumn[]> {
  const db = new (await loadSQLiteDriver())(":memory:");
  try {
    db.exec("CREATE TABLE d (id INTEGER PRIMARY KEY, price REAL, label TEXT, flag BOOLEAN, bare)");
    db.exec("INSERT INTO d VALUES (1, 1.5, 'first', 1, 'anything')");
    db.exec("CREATE VIEW dv AS SELECT id, price FROM d");
    const stmt = db.prepare(sql);
    stmt.all();
    return [...stmt.declaredColumns()];
  } finally {
    db.close();
  }
}

describe("the real driver's declared types (#273)", () => {
  const SHAPES: [string, string, SQLiteDeclaredColumn[]][] = [
    [
      "a plain column",
      "SELECT id, price, label, flag, bare FROM d",
      [
        ["id", "INTEGER"],
        ["price", "REAL"],
        ["label", "TEXT"],
        ["flag", "BOOLEAN"],
        ["bare", undefined],
      ],
    ],
    [
      "an alias",
      "SELECT id AS ident, price AS ratio FROM d",
      [
        ["ident", "INTEGER"],
        ["ratio", "REAL"],
      ],
    ],
    [
      "a view column",
      "SELECT id, price FROM dv",
      [
        ["id", "INTEGER"],
        ["price", "REAL"],
      ],
    ],
    [
      "an expression",
      "SELECT id + 1 AS e, price * 2 AS e2 FROM d",
      [
        ["e", undefined],
        ["e2", undefined],
      ],
    ],
    [
      "a literal",
      "SELECT 1 AS one, 'x' AS ex",
      [
        ["one", undefined],
        ["ex", undefined],
      ],
    ],
    [
      "an aggregate",
      "SELECT COUNT(*) AS c, SUM(id) AS s FROM d",
      [
        ["c", undefined],
        ["s", undefined],
      ],
    ],
    ["a function call", "SELECT upper(label) AS u FROM d", [["u", undefined]]],
    ["a PRAGMA column", "PRAGMA journal_mode", [["journal_mode", undefined]]],
    [
      "a statement that matched no rows",
      "SELECT id, price FROM d WHERE id = -1",
      [
        ["id", "INTEGER"],
        ["price", "REAL"],
      ],
    ],
  ];

  test.each(SHAPES)("node:sqlite declares %s", async (_shape, sql, expected) => {
    expect(await declarationsOf(sql)).toEqual(expected);
  });

  test("a write declares nothing on either driver", async () => {
    const db = new (await loadSQLiteDriver())(":memory:");
    try {
      db.exec("CREATE TABLE w (id INTEGER)");
      const stmt = db.prepare("INSERT INTO w VALUES (?)");
      stmt.run(1);
      expect([...stmt.declaredColumns()]).toEqual([]);
    } finally {
      db.close();
    }
  });

  test("node:sqlite answers before the rows as readily as after them", async () => {
    const db = new (await loadSQLiteDriver())(":memory:");
    try {
      db.exec("CREATE TABLE d (id INTEGER PRIMARY KEY, price REAL)");
      const stmt = db.prepare("SELECT id, price FROM d");
      const before = [...stmt.declaredColumns()];
      stmt.all();
      expect(before).toEqual([
        ["id", "INTEGER"],
        ["price", "REAL"],
      ]);
      expect([...stmt.declaredColumns()]).toEqual(before);
    } finally {
      db.close();
    }
  });
});

describe("the real driver's answer to returnsRows()", () => {
  /** Every shape a keyword router got wrong, beside the ones it got right, and the writes that must stay on `run()`. */
  const SHAPES: [string, boolean][] = [
    ["SELECT id FROM r", true],
    ["WITH x AS (SELECT 1 AS a UNION ALL SELECT 2) SELECT a FROM x", true],
    ["WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 3) SELECT n FROM c", true],
    ["VALUES (1, 'a'), (2, 'b')", true],
    ["INSERT INTO r (id) VALUES (9) RETURNING id", true],
    ["UPDATE r SET id = id RETURNING id", true],
    ["DELETE FROM r WHERE id = 9 RETURNING *", true],
    ["PRAGMA journal_mode", true],
    ["EXPLAIN SELECT 1", true],
    ["INSERT INTO r (id) VALUES (10)", false],
    ["UPDATE r SET id = id", false],
    ["DELETE FROM r WHERE id = 10", false],
    ["WITH d AS (SELECT 10 AS id) DELETE FROM r WHERE id IN (SELECT id FROM d)", false],
    ["CREATE TABLE s (id INTEGER)", false],
    ["PRAGMA user_version = 3", false],
    ["BEGIN", false],
  ];

  test.each(SHAPES)("node:sqlite: %s -> %p", async (sql, expected) => {
    const db = new (await loadSQLiteDriver())(":memory:");
    try {
      db.exec("CREATE TABLE r (id INTEGER PRIMARY KEY)");
      expect(db.prepare(sql).returnsRows()).toBe(expected);
    } finally {
      db.close();
    }
  });
});
