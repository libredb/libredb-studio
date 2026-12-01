/**
 * ClickHouse's result export: ClickHouse's cases moved out of the shared tests
 * tests/unit/lib/export/result-export.test.ts (its non-finite case of the sql-insert describe, its unhex case, its two
 * cases of the bare names the remaining reachable dialects stand behind, with their measurement comments, and its three
 * cases of the declared type describe, the last one the title whose MySQL line stays there under a title naming no
 * engine) and tests/unit/db/sql-writing/shared.test.ts (its `binaryUnhex` row, as a one-row loop, so the printed title
 * is the same), each with its title, describe path, inputs and assertions kept, and the helpers they read copied. A
 * describe path holding a dash is written with its escape, so it prints as it did there. The rules over every engine
 * stay in those files, the ones ClickHouse stood in for on planted SQL package engines (a bare type it stands behind,
 * the `binaryUnhex` row) and in tests/unit/lib/export/declared-composite-literals.test.ts (the composite forms).
 * ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { binaryUnhex } from "@/lib/db/sql-writing/export-shared";
import { buildResultExport, type ResultExportSource } from "@/lib/export/result-export";
import type { DatabaseType } from "@/lib/types";
import { generatorEngine } from "../../../helpers/generator-engine";

/** The bundled engine a case exports from, by its id, or undefined for no connection. */
type Dialect = DatabaseType | undefined;

/** The served engine of `dialect` in the browser's copy of the bundled catalog, or undefined for no connection. */
const engineOf = (dialect: Dialect): ClientEngine | undefined =>
  dialect === undefined ? undefined : generatorEngine(dialect);

/**
 * An export source: Ada's row of `users` on postgres's served engine, with `over` on top. A case names a bundled engine
 * by its id as `dialect`, and the source hands the export that engine as the page's catalog serves it (`engineOf`);
 * `dialect: undefined` is no connection.
 */
const source = (over: Partial<ResultExportSource> & { dialect?: Dialect } = {}): ResultExportSource => {
  const { dialect, ...rest } = over;
  return {
    rows: [{ id: 1, name: "Ada" }],
    fields: ["id", "name"],
    tabName: "users",
    engine: engineOf("dialect" in over ? dialect : "postgres"),
    ...rest,
  };
};

describe("buildResultExport \u2014 sql-insert", () => {
  test("writes a ClickHouse Float's NaN and infinities as its bare words, and plain in CSV (SF-045)", () => {
    const rows = [
      { id: 1, f: "Infinity", n: "-Infinity", g: "NaN" },
      { id: 2, f: "-Infinity", n: null, g: 1.5 },
    ];
    const fields = ["id", "f", "n", "g"];
    const columnTypes = { id: "Int32", f: "Float64", n: "Nullable(Float64)", g: "LowCardinality(Float32)" };
    const insert = buildResultExport(
      "sql-insert",
      source({ rows, fields, columnTypes, dialect: "clickhouse", tabName: "t" }),
    );
    expect(insert.content).toBe(
      [
        `INSERT INTO t ("id", "f", "n", "g") VALUES (1, inf, -inf, nan);`,
        `INSERT INTO t ("id", "f", "n", "g") VALUES (2, -inf, NULL, 1.5);`,
      ].join("\n"),
    );
    // With no declared type, a number the host built itself still gets ClickHouse's spelling.
    const undeclared = buildResultExport(
      "sql-insert",
      source({ rows: [{ f: Number.NEGATIVE_INFINITY }], fields: ["f"], dialect: "clickhouse", tabName: "t" }),
    );
    expect(undeclared.content).toBe(`INSERT INTO t ("f") VALUES (-inf);`);
    const csv = buildResultExport("csv", source({ rows, fields, columnTypes, dialect: "clickhouse" }));
    expect(csv.content).toBe("id,f,n,g\n1,Infinity,-Infinity,NaN\n2,-Infinity,,1.5");
  });
});

describe("buildResultExport \u2014 a binary value in a statement", () => {
  // The grid, the row detail sheet and the CSV all show `\x…` hex
  // (`src/lib/export/binary.ts`), and the SQL forms wrote the `Buffer` JSON shape
  // instead. Replayed against Postgres 18.4, that INSERT stored 46 bytes of the text
  // `{"type":"Buffer","data":[1,2,222,173,190,239]}` in a `bytea` column instead of
  // the six bytes the column held. Same on MySQL 26.7.0: `LENGTH(payload)` 46.
  const wire = { type: "Buffer", data: [0x01, 0x02, 0xde, 0xad, 0xbe, 0xef] };
  const binaryRow = (payload: unknown) => ({ rows: [{ payload }], fields: ["payload"] });

  test("writes ClickHouse's unhex", () => {
    const file = buildResultExport("sql-insert", source({ ...binaryRow(wire), dialect: "clickhouse" }));

    expect(file.content).toContain("VALUES (unhex('0102deadbeef'));");
  });
});

// A bare name reaching a dialect that never declared it: both shells pass the ACTIVE connection's type beside the tab's
// own result, so an export under a ClickHouse connection reads ClickHouse's row (the shared file's describe comment has
// the history).
describe("buildResultExport \u2014 the bare names the remaining reachable dialects stand behind", () => {
  const ddl = (columnTypes: Record<string, string>, dialect: Dialect) =>
    buildResultExport("sql-ddl", source({ rows: [{ c: null }], fields: ["c"], dialect, columnTypes })).content;

  // Measured on ClickHouse 26.7.1, read back out of `system.columns`: every character
  // and byte alias it knows resolves to `String`, which is unbounded, and its alias
  // set is wider than the defect report assumed, `VARCHAR2` and `CLOB` included, so those two
  // columns of an Oracle result were never the defect there. `BINARY_DOUBLE` was.
  test("keeps ClickHouse's own character and byte aliases", () => {
    for (const bare of ["varchar", "VARCHAR2", "clob", "longtext", "blob", "bytea", "varbinary", "timestamp", "year"]) {
      expect(ddl({ c: bare }, "clickhouse")).toContain(`"c" ${bare}`);
    }
  });

  test("re-spells what ClickHouse does not know or would narrow", () => {
    // `Unknown data type family: nvarchar2` / `: number` / `: binary_double`, each
    // suggesting a name ClickHouse does have (`['NVARCHAR','VARCHAR2']`).
    expect(ddl({ c: "NVARCHAR2" }, "clickhouse")).toContain('"c" TEXT');
    expect(ddl({ c: "uniqueidentifier" }, "clickhouse")).toContain('"c" TEXT');
    expect(ddl({ c: "BINARY_DOUBLE" }, "clickhouse")).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "NUMBER" }, "clickhouse")).toContain('"c" DOUBLE PRECISION');
    // Narrowings rather than refusals: `decimal` is stored as `Decimal(10, 0)`, which
    // rounds every decimal the column existed for, and MySQL's `set`, a character
    // type, is stored as `UInt64`, because ClickHouse's `SET` is something else
    // entirely.
    expect(ddl({ c: "decimal" }, "clickhouse")).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "numeric" }, "clickhouse")).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "set" }, "clickhouse")).toContain('"c" TEXT');
  });
});

describe("buildResultExport: a cell whose literal depends on its declared type (#1386)", () => {
  // Each row below is the shape the value has after the trip through JSON that every
  // result takes to the browser, and the declared type is what the provider reports in
  // `columnTypes`. The literal is the one replayed into the engine's own copy of the table
  // on 2026-10-04.
  const insert = (dialect: Dialect, row: Record<string, unknown>, columnTypes: Record<string, string>) =>
    buildResultExport("sql-insert", source({ rows: [row], fields: Object.keys(row), dialect, columnTypes })).content;

  test("writes a ClickHouse Array, Map and Tuple as ClickHouse literals", () => {
    expect(insert("clickhouse", { a: [1, 2, 3] }, { a: "Array(Int32)" })).toContain("VALUES ([1, 2, 3]);");
    expect(insert("clickhouse", { a: { k: 1, "it's": 2 } }, { a: "Map(String, Int32)" })).toContain(
      "VALUES (map('k', 1, 'it''s', 2));",
    );
    expect(insert("clickhouse", { a: {} }, { a: "Map(String, Int32)" })).toContain("VALUES (map());");
    expect(insert("clickhouse", { a: [1, "x"] }, { a: "Tuple(Int32, String)" })).toContain("VALUES (tuple(1, 'x'));");
    expect(insert("clickhouse", { a: { b: ["p"], a: 7 } }, { a: "Tuple(a Int32, b Array(String))" })).toContain(
      "VALUES (tuple(7, ['p']));",
    );
    expect(insert("clickhouse", { a: [[1, null], []] }, { a: "Array(Array(Nullable(Int32)))" })).toContain(
      "VALUES ([[1, NULL], []]);",
    );
  });

  test("writes a quoted 64-bit integer inside a ClickHouse container bare", () => {
    expect(insert("clickhouse", { a: ["18446744073709551615"] }, { a: "Array(UInt64)" })).toContain(
      "VALUES ([18446744073709551615]);",
    );
    expect(insert("clickhouse", { a: { "1": "2.5" } }, { a: "Map(UInt8, Decimal(9, 2))" })).toContain(
      "VALUES (map(1, 2.5));",
    );
  });

  test("leaves a dialect with no typed form, and a scalar ClickHouse column, to the generic writer", () => {
    expect(insert("mysql", { a: [1, 2] }, { a: "integer[]" })).toContain(`VALUES ('[1,2]');`);
    expect(insert("clickhouse", { a: "18446744073709551615" }, { a: "UInt64" })).toContain(
      "VALUES ('18446744073709551615');",
    );
  });
});

/** The bytes `binaryUnhex` writes, and no bytes. */
const BYTES = new Uint8Array([0x01, 0x02, 0xde, 0xad, 0xbe, 0xef]);
const NO_BYTES = new Uint8Array([]);

/** The literal today's INSERT export writes for a one-cell binary row on `dialect`. */
function exportedBinary(dialect: DatabaseType, bytes: Uint8Array): string | undefined {
  const { content } = buildResultExport("sql-insert", {
    rows: [{ b: bytes }],
    fields: ["b"],
    tabName: "t",
    engine: generatorEngine(dialect),
  });
  return /VALUES \((.*)\);$/.exec(content)?.[1];
}

describe("SQL export shared building blocks", () => {
  for (const [engine, write, full, empty] of [
    ["clickhouse", binaryUnhex, "unhex('0102deadbeef')", "unhex('')"],
  ] as const) {
    test(`${write.name} writes what ${engine} writes today`, () => {
      expect(write(BYTES)).toBe(full);
      expect(write(NO_BYTES)).toBe(empty);
      expect(write(BYTES)).toBe(exportedBinary(engine, BYTES) as string);
      expect(write(NO_BYTES)).toBe(exportedBinary(engine, NO_BYTES) as string);
    });
  }
});
