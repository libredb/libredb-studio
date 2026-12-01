/**
 * The console's statements through the record Studio's host serves, on both handles a statement runs on: a file's
 * child process and the in-process driver of `:memory:`. Ported by title from Studio's legacy suite
 * (tests/integration/db/sqlite-provider.test.ts at the parent of the move): the query cases, the end of a scope, the
 * row-returning statements, the change counts, the result column names and both 64-bit describes. Studio's suite ran a
 * case over its two drivers (bun:sqlite and node:sqlite); the package runs node:sqlite alone, on both handles, so a case
 * runs over the handles instead. A legacy assertion on `columnTypes` reads each column's declared type here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Column, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { AGENT_STATEMENTS, answered, callContext, type Opening, opened, query } from "../helpers/served";
import { MISSING_IN_PROCESS_WAL_READ_ONLY, titleUnless } from "../helpers/special-files";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-statements-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fresh file path under the suite's directory. */
function fileAt(name: string): string {
  return join(dir, `${name}-${crypto.randomUUID()}.db`);
}

type Session = { provider: ProviderImpl<ServedHandle>; handle: ServedHandle };

/** Opens `file`, runs `body`, and closes the session whatever `body` does. */
async function withSession<T>(file: string, body: (session: Session) => Promise<T>, opening?: Opening): Promise<T> {
  const { provider, handle } = await opened(file, opening);
  try {
    return await body({ provider, handle });
  } finally {
    await provider.close(handle, callContext());
  }
}

/** The console's run of `statement` on `session`. */
function run({ provider, handle }: Session, statement: string, params?: readonly unknown[]) {
  return query(provider, handle, statement, params);
}

/** A read-only execute of `statement` on an agent session. */
async function readOnly({ provider, handle }: Session, statement: string) {
  return answered(
    await provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 1000, maxBytes: 1_000_000 } } },
      callContext(),
    ),
  );
}

/** The declared type of each column that has one, as Studio's `columnTypes` map read it. */
function declaredTypes(columns: readonly Column[]): Record<string, string> {
  return Object.fromEntries(
    columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type]])),
  );
}

/** Both handles a statement runs on. */
const HANDLES = [
  ["a file's child process", () => fileAt("child")],
  ["the in-process driver of :memory:", () => ":memory:"],
] as const;

describe.each(HANDLES)("query() on %s", (_label, pathOf) => {
  test("SELECT returns correct row data", async () => {
    await withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price REAL)");
      await run(session, "INSERT INTO items VALUES (1, 'Widget', 9.99)");
      expect((await run(session, "SELECT * FROM items WHERE id = 1")).rows).toEqual([
        { id: 1, name: "Widget", price: 9.99 },
      ]);
    });
  });

  test("INSERT returns rowCount as changes", async () => {
    await withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE test (id INTEGER PRIMARY KEY, val TEXT)");
      expect((await run(session, "INSERT INTO test VALUES (1, 'a')")).rowCount).toBe(1);
    });
  });

  // The row-or-write route is SQLite's own result column count, which no comment can hide.
  test("a comment-led SELECT returns its rows instead of an empty write result", async () => {
    await withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
      await run(session, "INSERT INTO notes VALUES (1, 'first'), (2, 'second')");
      const result = await run(session, "-- annotated\nSELECT * FROM notes ORDER BY id");
      expect(result.fields).toEqual(["id", "body"]);
      expect(result.rowCount).toBe(2);
      expect(result.rows[0]?.body).toBe("first");
    });
  });

  test("an infinite REAL reads back as Infinity on an on-disk database, as it does in memory", async () => {
    await withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE t (id INTEGER PRIMARY KEY, r REAL, big INTEGER, b BLOB)");
      await run(
        session,
        "INSERT INTO t VALUES (1, 1e999, 9223372036854775807, x'00ff'), (2, -1e999, 1, x''), (3, 2.5, -9007199254740993, NULL)",
      );
      const rows = (await run(session, "SELECT r, big, b FROM t ORDER BY id")).rows;
      const bytesOf = (cell: unknown) => (cell instanceof Uint8Array ? [...cell] : cell);
      expect(rows.map((row) => ({ r: row.r, big: row.big, b: bytesOf(row.b) }))).toEqual([
        { r: Number.POSITIVE_INFINITY, big: "9223372036854775807", b: [0x00, 0xff] },
        { r: Number.NEGATIVE_INFINITY, big: 1, b: [] },
        { r: 2.5, big: "-9007199254740993", b: null },
      ]);
    });
  });
});

describe.each(HANDLES)("endScope on %s", (_label, pathOf) => {
  test("leaves a committed transaction alone", async () => {
    await withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE t (id INTEGER)");
      await run(session, "BEGIN");
      await run(session, "INSERT INTO t VALUES (1)");
      await run(session, "COMMIT");
      expect(await session.provider.console.endScope?.(session.handle, { scope: "s" }, callContext())).toEqual({
        openTransaction: "none",
      });
      expect((await run(session, "SELECT count(*) AS n FROM t")).rows).toEqual([{ n: 1 }]);
    });
  });
});

describe.each(HANDLES)("row-returning statements on %s", (_label, pathOf) => {
  /** A session holding `dept` with three rows, so a statement reporting the last change count is told apart. */
  async function withDept<T>(body: (session: Session) => Promise<T>): Promise<T> {
    return withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE dept (id INTEGER PRIMARY KEY, name TEXT)");
      await run(session, "INSERT INTO dept VALUES (1, 'Ops'), (2, 'Eng'), (3, 'Sales')");
      return body(session);
    });
  }

  test("a CTE returns its rows", async () => {
    await withDept(async (session) => {
      const result = await run(session, "WITH x AS (SELECT 1 AS a UNION ALL SELECT 2) SELECT a FROM x");
      expect(result.rows).toEqual([{ a: 1 }, { a: 2 }]);
      expect(result.fields).toEqual(["a"]);
      expect(result.rowCount).toBe(2);
    });
  });

  test("a recursive CTE returns its rows", async () => {
    await withDept(async (session) => {
      const result = await run(
        session,
        "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 4) SELECT n FROM c",
      );
      expect(result.rows).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
    });
  });

  test("a bare VALUES list returns its rows", async () => {
    await withDept(async (session) => {
      const result = await run(session, "VALUES (1, 'a'), (2, 'b')");
      expect(result.rows).toEqual([
        { column1: 1, column2: "a" },
        { column1: 2, column2: "b" },
      ]);
      expect(result.rowCount).toBe(2);
    });
  });

  test("INSERT ... RETURNING writes the row and returns it", async () => {
    await withDept(async (session) => {
      const result = await run(session, "INSERT INTO dept VALUES (7, 'R&D') RETURNING id, name");
      expect(result.rows).toEqual([{ id: 7, name: "R&D" }]);
      expect(result.fields).toEqual(["id", "name"]);
      expect(result.rowCount).toBe(1);
      expect((await run(session, "SELECT name FROM dept WHERE id = 7")).rows).toEqual([{ name: "R&D" }]);
    });
  });

  test("UPDATE ... RETURNING and DELETE ... RETURNING return the rows they touched", async () => {
    await withDept(async (session) => {
      const updated = await run(session, "UPDATE dept SET name = upper(name) WHERE id <= 2 RETURNING id, name");
      expect(updated.rows).toEqual([
        { id: 1, name: "OPS" },
        { id: 2, name: "ENG" },
      ]);
      expect(updated.rowCount).toBe(2);
      expect((await run(session, "DELETE FROM dept WHERE id = 3 RETURNING *")).rows).toEqual([
        { id: 3, name: "Sales" },
      ]);
      expect((await run(session, "SELECT COUNT(*) AS n FROM dept")).rows).toEqual([{ n: 2 }]);
    });
  });

  test("a RETURNING statement that matches nothing answers no rows and a zero count", async () => {
    await withDept(async (session) => {
      const result = await run(session, "DELETE FROM dept WHERE id = 99 RETURNING id");
      expect(result.rows).toEqual([]);
      expect(result.rowCount).toBe(0);
    });
  });

  test("a parameterized RETURNING statement binds its parameters", async () => {
    await withDept(async (session) => {
      expect((await run(session, "INSERT INTO dept VALUES (?, ?) RETURNING name", [8, "Legal"])).rows).toEqual([
        { name: "Legal" },
      ]);
    });
  });

  test("a plain INSERT, UPDATE and DELETE still report the rows they changed", async () => {
    await withDept(async (session) => {
      expect((await run(session, "INSERT INTO dept VALUES (4, 'HR'), (5, 'IT')")).rowCount).toBe(2);
      const update = await run(session, "UPDATE dept SET name = 'x' WHERE id IN (1, 2, 4)");
      expect(update.rows).toEqual([]);
      expect(update.rowCount).toBe(3);
      expect((await run(session, "DELETE FROM dept WHERE id = 5")).rowCount).toBe(1);
    });
  });

  test("a value-setting PRAGMA answers no rows, and reading it back answers the value", async () => {
    await withDept(async (session) => {
      expect((await run(session, "PRAGMA user_version = 3")).rows).toEqual([]);
      expect((await run(session, "PRAGMA user_version")).rows).toEqual([{ user_version: 3 }]);
    });
  });

  test("a CTE-led DELETE without RETURNING is still a write", async () => {
    await withDept(async (session) => {
      const result = await run(session, "WITH d AS (SELECT 2 AS id) DELETE FROM dept WHERE id IN (SELECT id FROM d)");
      expect(result.rows).toEqual([]);
      expect(result.rowCount).toBe(1);
    });
  });

  // `run().changes` is `sqlite3_changes()`, which only an INSERT, UPDATE or DELETE resets.
  test("a parameterized write reports its own count, and a ROLLBACK after it none", async () => {
    await withDept(async (session) => {
      expect((await run(session, "BEGIN")).rowCount).toBe(0);
      expect((await run(session, "INSERT INTO dept VALUES (?, ?), (?, ?)", [4, "HR", 5, "IT"])).rowCount).toBe(2);
      expect((await run(session, "ROLLBACK")).rowCount).toBe(0);
      expect((await run(session, "CREATE TABLE audit (id INTEGER)")).rowCount).toBe(0);
    });
  });

  // Passes without the guard too, since a write always resets `changes`: it pins that the guard swallows no count.
  test("a write that matches nothing reports zero, and the next write its own count", async () => {
    await withDept(async (session) => {
      expect((await run(session, "UPDATE dept SET name = 'x' WHERE id = 99")).rowCount).toBe(0);
      expect((await run(session, "UPDATE dept SET name = 'y' WHERE id >= 2")).rowCount).toBe(2);
    });
  });
});

describe.each(HANDLES)("result column names on %s", (_label, pathOf) => {
  async function withOrders<T>(body: (session: Session) => Promise<T>): Promise<T> {
    return withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, item TEXT)");
      await run(session, "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)");
      await run(session, "INSERT INTO orders VALUES (100, 1, 'book')");
      await run(session, "INSERT INTO customers VALUES (1, 'Ann')");
      return body(session);
    });
  }

  test("a join that projects id from both tables keeps the order's id", async () => {
    await withOrders(async (session) => {
      const result = await run(session, "SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id");
      expect(result.fields).toEqual(["id", "customer_id", "item", "id (2)", "name"]);
      expect(result.rows).toEqual([{ id: 100, customer_id: 1, item: "book", "id (2)": 1, name: "Ann" }]);
      expect(declaredTypes(result.columns)).toEqual({
        id: "INTEGER",
        customer_id: "INTEGER",
        item: "TEXT",
        "id (2)": "INTEGER",
        name: "TEXT",
      });
    });
  });

  test("an empty result still names its columns", async () => {
    await withOrders(async (session) => {
      const result = await run(session, "SELECT id, id FROM orders WHERE id = -1");
      expect(result.rows).toEqual([]);
      expect(result.fields).toEqual(["id", "id (2)"]);
    });
  });
});

describe("result column names on the read-only profile", () => {
  const placements = [
    ["a file's child process", {}, null],
    [
      titleUnless("the in-process driver (LIBREDB_SQLITE_WORKER=0)", MISSING_IN_PROCESS_WAL_READ_ONLY),
      { LIBREDB_SQLITE_WORKER: "0" },
      MISSING_IN_PROCESS_WAL_READ_ONLY,
    ],
  ] as const;
  for (const [label, env, missing] of placements)
    test.skipIf(missing !== null)(
      `the read-only profile keys a repeated column the same way, on ${label}`,
      async () => {
        const file = fileAt("names");
        await withSession(file, async (session) => {
          await run(session, "CREATE TABLE t (id INTEGER)");
        });
        await withSession(
          file,
          async (session) => {
            const result = await readOnly(session, 'SELECT 1 AS a, 2 AS a, 3 AS ""');
            expect(result.fields).toEqual(["a", "a (2)", "(No column name)"]);
            expect(result.rows).toEqual([{ a: 1, "a (2)": 2, "(No column name)": 3 }]);
          },
          { policy: AGENT_STATEMENTS, env },
        );
      },
    );
});

// SQLite's INTEGER is signed 64-bit, so an id past 2^53 has no exact JavaScript number. The driver reads 64-bit integers
// as BigInt and the seam converts them back: exactly representable, a number; otherwise its decimal digits.
const TWO_53 = "9007199254740992";
const TWO_53_PLUS_1 = "9007199254740993";

describe.each(HANDLES)("64-bit integers past 2^53 on %s", (_label, pathOf) => {
  async function withBigIds<T>(body: (session: Session) => Promise<T>): Promise<T> {
    return withSession(pathOf(), async (session) => {
      await run(session, "CREATE TABLE big (id INTEGER PRIMARY KEY, label TEXT)");
      await run(session, `INSERT INTO big (id, label) VALUES (${TWO_53}, 'neighbour')`);
      await run(session, `INSERT INTO big (id, label) VALUES (${TWO_53_PLUS_1}, 'target')`);
      return body(session);
    });
  }

  test("reads both ids back with every digit, and keeps them apart", async () => {
    await withBigIds(async (session) => {
      const rows = (await run(session, "SELECT id, label FROM big ORDER BY id")).rows;
      expect(rows.map((row) => String(row.id))).toEqual([TWO_53, TWO_53_PLUS_1]);
      expect(rows[0]?.id).not.toEqual(rows[1]?.id);
    });
  });

  // The damage the defect did: the id read back was the neighbour's, so the editor's UPDATE wrote to the wrong row.
  test("an UPDATE keyed on the id that was read lands on that row, not the one next to it", async () => {
    await withBigIds(async (session) => {
      const read = (await run(session, "SELECT id, label FROM big ORDER BY id")).rows;
      const target = read.find((row) => row.label === "target");
      await run(session, "UPDATE big SET label = 'edited' WHERE id = ?", [target?.id]);
      const after = (await run(session, "SELECT id, label FROM big ORDER BY id")).rows;
      expect(after.map((row) => [String(row.id), row.label])).toEqual([
        [TWO_53, "neighbour"],
        [TWO_53_PLUS_1, "edited"],
      ]);
    });
  });

  test("hands back no BigInt anywhere, so rows survive JSON.stringify", async () => {
    await withBigIds(async (session) => {
      const rows = (await run(session, "SELECT id, label FROM big ORDER BY id")).rows;
      for (const row of rows) for (const value of Object.values(row)) expect(typeof value).not.toBe("bigint");
      expect(JSON.parse(JSON.stringify(rows))[1].id).toBe(TWO_53_PLUS_1);
    });
  });

  // The driver flag is all-or-nothing, so ordinary integers have to come back as ordinary numbers.
  test("leaves ordinary integers as numbers", async () => {
    await withBigIds(async (session) => {
      expect((await run(session, "SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
      expect((await run(session, "SELECT COUNT(*) AS count FROM big")).rows).toEqual([{ count: 2 }]);
      expect((await run(session, "SELECT -7 AS negative, 1.5 AS fraction, 'x' AS word, NULL AS nil")).rows).toEqual([
        { negative: -7, fraction: 1.5, word: "x", nil: null },
      ]);
      expect((await run(session, "SELECT 9007199254740991 AS max, -9007199254740991 AS min")).rows).toEqual([
        { max: 9007199254740991, min: -9007199254740991 },
      ]);
      expect((await run(session, "SELECT -9007199254740993 AS below")).rows).toEqual([{ below: "-9007199254740993" }]);
    });
  });

  test("leaves PRAGMA columns unchanged", async () => {
    await withBigIds(async (session) => {
      expect((await run(session, "PRAGMA foreign_keys")).rows).toEqual([{ foreign_keys: 1 }]);
      const tableInfo = (await run(session, 'PRAGMA table_info("big")')).rows;
      expect(tableInfo.map((column) => column.cid)).toEqual([0, 1]);
      expect(tableInfo[0]?.pk).toBe(1);
    });
  });

  // Every other way a row leaves the provider: a bound read, an open transaction, the object tree and the panels.
  test("covers the parameterized, transaction, schema and stats paths alike", async () => {
    await withBigIds(async (session) => {
      expect((await run(session, "SELECT label FROM big WHERE id = ?", [TWO_53_PLUS_1])).rows).toEqual([
        { label: "target" },
      ]);
      await run(session, "BEGIN");
      const inTx = (await run(session, "SELECT id FROM big ORDER BY id DESC LIMIT 1")).rows;
      expect(String(inTx[0]?.id)).toBe(TWO_53_PLUS_1);
      await session.provider.console.endScope?.(session.handle, { scope: "s" }, callContext());
      const described = (await session.provider.objects?.tree?.(
        session.handle,
        { action: "describe", path: ["big"], kind: "table" },
        callContext(),
      )) as unknown as { detail: { columns: { name: string; isPrimary: boolean }[] } };
      expect(described.detail.columns.map((column) => column.name)).toEqual(["id", "label"]);
      expect(described.detail.columns[0]?.isPrimary).toBe(true);
      const tables = (await session.provider.monitoring?.panel?.(
        session.handle,
        { panel: "tables" },
        callContext(),
      )) as unknown as { tables: { tableName: string; rowCount: number }[] };
      expect(tables.tables.find((table) => table.tableName === "big")?.rowCount).toBe(2);
      const overview = (await session.provider.monitoring?.panel?.(
        session.handle,
        { panel: "overview" },
        callContext(),
      )) as unknown as { overview: { tableCount: number } };
      expect(overview.overview.tableCount).toBe(1);
    });
  });
});

describe("64-bit integers on the agent read-only path", () => {
  test("reads the same digits back on the agent read-only path", async () => {
    const file = fileAt("big");
    await withSession(file, async (session) => {
      await run(session, "CREATE TABLE big (id INTEGER PRIMARY KEY, label TEXT)");
      await run(session, `INSERT INTO big (id, label) VALUES (${TWO_53_PLUS_1}, 'target')`);
    });
    await withSession(
      file,
      async (session) => {
        const rows = (await readOnly(session, "SELECT id, label FROM big")).rows;
        expect(String(rows[0]?.id)).toBe(TWO_53_PLUS_1);
        expect(() => JSON.stringify(rows)).not.toThrow();
      },
      { policy: AGENT_STATEMENTS },
    );
  });
});

describe.each(HANDLES)("64-bit integers past 2^53, independently verified, on %s", (_label, pathOf) => {
  const SMALL_TABLE = [
    "CREATE TABLE small (id INTEGER PRIMARY KEY, g TEXT, v INTEGER, r REAL)",
    "INSERT INTO small (g, v, r) VALUES ('a', 1, 1.5), ('a', 2, 2.5), ('b', 3, 3.5)",
  ];

  async function withSetup<T>(setup: readonly string[], body: (session: Session) => Promise<T>): Promise<T> {
    return withSession(pathOf(), async (session) => {
      for (const statement of setup) await run(session, statement);
      return body(session);
    });
  }

  /** Every narrow shape the all-or-nothing driver flag passes through, each still a number (or the text it was). */
  test.each([
    ["SELECT 1", "SELECT 1 AS x", "number", 1],
    ["COUNT(*)", "SELECT COUNT(*) AS x FROM small", "number", 3],
    ["SUM() over small values", "SELECT SUM(v) AS x FROM small", "number", 6],
    ["AVG()", "SELECT AVG(v) AS x FROM small", "number", 2],
    ["INTEGER PRIMARY KEY", "SELECT id AS x FROM small ORDER BY id LIMIT 1", "number", 1],
    ["rowid", "SELECT rowid AS x FROM small ORDER BY rowid LIMIT 1", "number", 1],
    ["length()", "SELECT length('abcd') AS x", "number", 4],
    ["a REAL column", "SELECT r AS x FROM small ORDER BY id LIMIT 1", "number", 1.5],
    ["CAST to INTEGER", "SELECT CAST('42' AS INTEGER) AS x", "number", 42],
    ["GROUP BY count", "SELECT COUNT(*) AS x FROM small GROUP BY g ORDER BY g LIMIT 1", "number", 2],
    ["julianday()", "SELECT julianday('2020-01-01') AS x", "number", 2458849.5],
    ["strftime('%s')", "SELECT strftime('%s', '2020-01-01') AS x", "string", "1577836800"],
    ["typeof()", "SELECT typeof(9007199254740993) AS x", "string", "integer"],
  ] as const)("%s keeps its shape", async (_shape, sql, expectedType, expectedValue) => {
    await withSetup(SMALL_TABLE, async (session) => {
      const value = (await run(session, sql)).rows[0]?.x;
      expect(typeof value).toBe(expectedType);
      expect(value).toEqual(expectedValue);
    });
  });

  test("last_insert_rowid() is a number for a small rowid and digits for a 64-bit one", async () => {
    await withSetup(["CREATE TABLE t (id INTEGER PRIMARY KEY, label TEXT)"], async (session) => {
      await run(session, "INSERT INTO t (id, label) VALUES (7, 'small')");
      expect((await run(session, "SELECT last_insert_rowid() AS x")).rows).toEqual([{ x: 7 }]);
      await run(session, "INSERT INTO t (id, label) VALUES (9007199254740993, 'wide')");
      expect((await run(session, "SELECT last_insert_rowid() AS x")).rows).toEqual([{ x: "9007199254740993" }]);
    });
  });

  test("an aggregate over 64-bit values answers every digit", async () => {
    await withSetup(
      [
        "CREATE TABLE big (id INTEGER PRIMARY KEY, doc TEXT)",
        "INSERT INTO big VALUES (9007199254740992, '{\"k\":9007199254740993}')",
        "INSERT INTO big VALUES (9007199254740993, '{\"k\":7}')",
      ],
      async (session) => {
        expect((await run(session, "SELECT SUM(id) AS x FROM big")).rows).toEqual([{ x: "18014398509481985" }]);
        expect((await run(session, "SELECT MAX(id) AS x FROM big")).rows).toEqual([{ x: "9007199254740993" }]);
        expect((await run(session, "SELECT MIN(id) AS x FROM big")).rows).toEqual([{ x: "9007199254740992" }]);
        expect((await run(session, "SELECT json_extract(doc, '$.k') AS x FROM big ORDER BY id LIMIT 1")).rows).toEqual([
          { x: "9007199254740993" },
        ]);
        expect(
          (await run(session, "SELECT json_extract(doc, '$.k') AS x FROM big ORDER BY id DESC LIMIT 1")).rows,
        ).toEqual([{ x: 7 }]);
        expect((await run(session, "SELECT 9223372036854775807 AS hi, -9223372036854775807 - 1 AS lo")).rows).toEqual([
          { hi: "9223372036854775807", lo: "-9223372036854775808" },
        ]);
      },
    );
  });

  // A column declared BLOB or nothing has no affinity, so it compared the digits the read printed to an integer as
  // they stand and the row could not be found again; the bind now reads those digits back as the integer.
  test.each([
    ["no declared type (NONE affinity)", "CREATE TABLE k (id, label TEXT)"],
    ["a BLOB-affinity column", "CREATE TABLE k (id BLOB, label TEXT)"],
  ] as const)("a 64-bit id read from %s finds its own row again when sent back", async (_shape, ddl) => {
    await withSetup(
      [
        ddl,
        "INSERT INTO k VALUES (9007199254740992, 'neighbour')",
        "INSERT INTO k VALUES (9007199254740993, 'target')",
      ],
      async (session) => {
        const rows = (await run(session, "SELECT id, label FROM k ORDER BY id")).rows;
        expect(rows.map((row) => row.id)).toEqual(["9007199254740992", "9007199254740993"]);
        const target = rows.find((row) => row.label === "target");
        expect((await run(session, "UPDATE k SET label = 'edited' WHERE id = ?", [target?.id])).rowCount).toBe(1);
        expect((await run(session, "SELECT id, label FROM k ORDER BY id")).rows).toEqual([
          { id: "9007199254740992", label: "neighbour" },
          { id: "9007199254740993", label: "edited" },
        ]);
      },
    );
  });

  // Asserted through `typeof(?)`, the one thing SQLite answers differently for the two storage classes.
  test.each([
    ["past 2^53, the shape the read prints", "9007199254740993", "integer"],
    ["past 2^53 and negative", "-9007199254740993", "integer"],
    ["INT64's own maximum", "9223372036854775807", "integer"],
    ["INT64's own minimum", "-9223372036854775808", "integer"],
    ["one past INT64, which no row can hold", "9223372036854775808", "text"],
    ["far wider than 64 bits", "99999999999999999999999", "text"],
    ["inside the safe range, where the read prints a number", "9007199254740991", "text"],
    ["a small integer's digits", "7", "text"],
    ["leading zeros", "0009007199254740993", "text"],
    ["a single leading zero", "007", "text"],
    ["a leading plus", "+9007199254740993", "text"],
    ["a leading minus with a zero", "-0009007199254740993", "text"],
    ["surrounding space", " 9007199254740993 ", "text"],
    ["a decimal point", "9007199254740993.0", "text"],
    ["exponent notation", "9.007199254740993e15", "text"],
    ["the empty string", "", "text"],
    ["digits with a tail", "9007199254740993x", "text"],
  ] as const)("binds %s as %s", async (_shape, value, expected) => {
    await withSetup([], async (session) => {
      expect((await run(session, "SELECT typeof(?) AS kind", [value])).rows).toEqual([{ kind: expected }]);
    });
  });

  test("a genuinely textual all-digit key still stores and matches as text", async () => {
    await withSetup(
      [
        "CREATE TABLE t (id TEXT PRIMARY KEY, label TEXT)",
        "INSERT INTO t VALUES ('9007199254740993', 'wide')",
        "INSERT INTO t VALUES ('0009007199254740993', 'padded')",
        "INSERT INTO t VALUES ('007', 'bond')",
      ],
      async (session) => {
        expect((await run(session, "SELECT id, typeof(id) AS kind FROM t ORDER BY label")).rows).toEqual([
          { id: "007", kind: "text" },
          { id: "0009007199254740993", kind: "text" },
          { id: "9007199254740993", kind: "text" },
        ]);
        for (const [id, label] of [
          ["9007199254740993", "wide"],
          ["0009007199254740993", "padded"],
          ["007", "bond"],
        ] as const) {
          expect((await run(session, "SELECT label FROM t WHERE id = ?", [id])).rows).toEqual([{ label }]);
          expect((await run(session, "UPDATE t SET label = ? WHERE id = ?", [`${label}-edited`, id])).rowCount).toBe(1);
        }
        await run(session, "INSERT INTO t VALUES (?, 'written')", ["9007199254740994"]);
        expect((await run(session, "SELECT typeof(id) AS kind FROM t WHERE label = 'written'")).rows).toEqual([
          { kind: "text" },
        ]);
      },
    );
  });

  test("a converted bind never comes back as a BigInt", async () => {
    await withSetup(
      ["CREATE TABLE k (id, label TEXT)", "INSERT INTO k VALUES (9007199254740993, 'target')"],
      async (session) => {
        const answers: unknown[] = [
          (await run(session, "SELECT ? AS echo", ["9007199254740993"])).rows,
          (await run(session, "SELECT id, label FROM k WHERE id = ?", ["9007199254740993"])).rows,
          await run(session, "UPDATE k SET label = ? WHERE id = ?", ["9007199254740994", "9007199254740993"]),
          (await run(session, "SELECT id, label, typeof(label) AS kind FROM k")).rows,
        ];
        const found: string[] = [];
        const walk = (value: unknown, path: string): void => {
          if (typeof value === "bigint") return void found.push(`${path} = ${value}`);
          if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return;
          for (const [key, child] of Object.entries(value as Record<string, unknown>)) walk(child, `${path}.${key}`);
        };
        answers.forEach((answer, index) => walk(answer, `answer[${index}]`));
        expect(found).toEqual([]);
        expect(answers[0]).toEqual([{ echo: "9007199254740993" }]);
        expect(answers[3]).toEqual([{ id: "9007199254740993", label: "9007199254740994", kind: "text" }]);
      },
    );
  });

  // The residual, written down: the read prints the integer and the text '9007199254740993' as one identical string, so
  // the bind picks the integer those digits exist for, and a quoted literal stored as text on a no-affinity column is
  // the one case it cannot serve. A value written through a bind is stored as an integer, so the round trip stays closed.
  test("a no-affinity column holding these digits as TEXT is the case the seam cannot serve", async () => {
    await withSetup(
      ["CREATE TABLE k (id, label TEXT)", "INSERT INTO k VALUES ('9007199254740993', 'quoted-literal')"],
      async (session) => {
        expect((await run(session, "SELECT typeof(id) AS kind FROM k")).rows).toEqual([{ kind: "text" }]);
        expect((await run(session, "UPDATE k SET label = 'edited' WHERE id = ?", ["9007199254740993"])).rowCount).toBe(
          0,
        );
        expect(
          (await run(session, "SELECT label FROM k WHERE CAST(id AS TEXT) = ?", ["9007199254740993"])).rows,
        ).toEqual([{ label: "quoted-literal" }]);
        await run(session, "INSERT INTO k VALUES (?, 'through-a-bind')", ["9007199254740994"]);
        expect((await run(session, "SELECT typeof(id) AS kind FROM k WHERE label = 'through-a-bind'")).rows).toEqual([
          { kind: "integer" },
        ]);
        expect((await run(session, "UPDATE k SET label = 'edited' WHERE id = ?", ["9007199254740994"])).rowCount).toBe(
          1,
        );
      },
    );
  });

  test.each([["INTEGER"], ["NUMERIC"]] as const)(
    "a 64-bit id round-trips on a %s-affinity column",
    async (declared) => {
      await withSetup(
        [
          `CREATE TABLE k (id ${declared}, label TEXT)`,
          "INSERT INTO k VALUES (9007199254740992, 'neighbour')",
          "INSERT INTO k VALUES (9007199254740993, 'target')",
        ],
        async (session) => {
          const rows = (await run(session, "SELECT id, label FROM k ORDER BY id")).rows;
          const target = rows.find((row) => row.label === "target");
          expect((await run(session, "UPDATE k SET label = 'edited' WHERE id = ?", [target?.id])).rowCount).toBe(1);
          expect((await run(session, "SELECT id, label FROM k ORDER BY id")).rows).toEqual([
            { id: "9007199254740992", label: "neighbour" },
            { id: "9007199254740993", label: "edited" },
          ]);
        },
      );
    },
  );

  // Lossy in SQLite itself, before any driver sees it: the engine stores an INTEGER in a REAL column as a double.
  test("a REAL-affinity column collapses two 64-bit ids in the file, before the driver", async () => {
    await withSetup(
      [
        "CREATE TABLE k (id REAL, label TEXT)",
        "INSERT INTO k VALUES (9007199254740992, 'neighbour')",
        "INSERT INTO k VALUES (9007199254740993, 'target')",
      ],
      async (session) => {
        const rows = (await run(session, "SELECT id, typeof(id) AS kind FROM k ORDER BY rowid")).rows;
        expect(rows.map((row) => row.kind)).toEqual(["real", "real"]);
        expect(rows[0]?.id).toEqual(rows[1]?.id);
        expect((await run(session, "UPDATE k SET label = 'edited' WHERE id = ?", [rows[1]?.id])).rowCount).toBe(2);
      },
    );
  });
});

describe("no public read path leaks a BigInt", () => {
  /**
   * Every call of the served record that hands back a row or a scalar, over a file holding INT64's own maximum, swept for
   * a BigInt at any depth: one reaching any of these is an answer the host cannot serialize at all.
   */
  test("no public read path leaks a BigInt when the database holds a 64-bit value", async () => {
    await withSession(fileAt("sweep"), async (session) => {
      const { provider, handle } = session;
      await run(session, "CREATE TABLE big (id INTEGER PRIMARY KEY, n INTEGER DEFAULT 9223372036854775807)");
      await run(session, "INSERT INTO big (id, n) VALUES (9007199254740993, 9223372036854775807)");
      await run(session, "CREATE INDEX idx_big_n ON big(n)");
      await run(session, "CREATE VIEW v_big AS SELECT id, n FROM big");
      const tree = (request: Parameters<NonNullable<NonNullable<typeof provider.objects>["tree"]>>[1]) =>
        provider.objects?.tree?.(handle, request, callContext());
      const panel = (name: "overview" | "tables" | "indexes" | "storage") =>
        provider.monitoring?.panel?.(handle, { panel: name }, callContext());
      const answers: unknown[] = [
        (await run(session, "SELECT * FROM big")).rows,
        (await run(session, 'PRAGMA table_info("big")')).rows,
        (await run(session, 'PRAGMA index_list("big")')).rows,
        (await run(session, "PRAGMA page_count")).rows,
        (await run(session, "EXPLAIN QUERY PLAN SELECT * FROM big WHERE n = 1")).rows,
        await tree({ action: "containers" }),
        await tree({ action: "count", container: [] }),
        await tree({ action: "list", container: [], kind: "table" }),
        await tree({ action: "list", container: [], kind: "index" }),
        await tree({ action: "describe", path: ["big"], kind: "table" }),
        await tree({ action: "describeMany", container: [], kind: "table" }),
        await provider.objects?.source?.(handle, { path: ["v_big"], kind: "view" }, callContext()),
        await provider.health(handle, callContext()),
        await panel("overview"),
        await panel("tables"),
        await panel("indexes"),
        await panel("storage"),
        await provider.maintenance?.run?.(handle, { operation: "analyze" }, callContext()),
      ];
      const bigints: string[] = [];
      const seen = new Set<unknown>();
      const walk = (value: unknown, path: string): void => {
        if (typeof value === "bigint") return void bigints.push(`${path} = ${value}`);
        if (value === null || typeof value !== "object" || ArrayBuffer.isView(value) || seen.has(value)) return;
        seen.add(value);
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) walk(child, `${path}.${key}`);
      };
      answers.forEach((answer, index) => walk(answer, `answer[${index}]`));
      expect(bigints).toEqual([]);
      expect(() => JSON.stringify(answers)).not.toThrow();
      // The 64-bit column DEFAULT still reaches the object tree with every digit.
      const described = (await tree({ action: "describe", path: ["big"], kind: "table" })) as unknown as {
        detail: { columns: { name: string; defaultValue?: string }[] };
      };
      expect(described.detail.columns.find((column) => column.name === "n")?.defaultValue).toBe("9223372036854775807");
    });
  });
});
