/**
 * What a result export writes for a SQLite target: SQLite's cases moved out of the shared test
 * tests/unit/lib/export/result-export.test.ts, each with its title, describe path, inputs and assertions kept, the
 * engine read from the bundled catalog by SQLite's type as that file reads it. The export's rules over every engine
 * stay in that file. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { buildResultExport, type ResultExportSource } from "@/lib/export/result-export";
import type { DatabaseType } from "@/lib/types";
import { generatorEngine } from "../../../helpers/generator-engine";

/** An export source: Ada's row of `users` on `dialect`'s served engine, with `over` on top. */
const source = (over: Partial<ResultExportSource> & { dialect: DatabaseType }): ResultExportSource => {
  const { dialect, ...rest } = over;
  return {
    rows: [{ id: 1, name: "Ada" }],
    fields: ["id", "name"],
    tabName: "users",
    engine: generatorEngine(dialect),
    ...rest,
  };
};

describe("buildResultExport: sql-insert", () => {
  // Each spelling was replayed into its engine: SQLite stores a quoted 'Infinity' as
  // TEXT and has no NaN.
  test.each([["sqlite", "VALUES (NULL, 9e999, -9e999);"]] as const)(
    "writes a non-finite number the way %s reads it back",
    (dialect, expected) => {
      const file = buildResultExport(
        "sql-insert",
        source({ rows: [{ a: NaN, b: Infinity, c: -Infinity }], fields: ["a", "b", "c"], dialect }),
      );

      expect(file.content).toContain(expected);
    },
  );

  // Over HTTP the server sends the words as strings, which are floats only where the
  // column was declared one; a text column may hold the word itself.
  test("writes a non-finite word as a float only in a column declared as a float", () => {
    const file = buildResultExport(
      "sql-insert",
      source({
        rows: [{ f: "Infinity", d: "-Infinity", r: "NaN", t: "Infinity" }],
        fields: ["f", "d", "r", "t"],
        dialect: "sqlite",
        columnTypes: { f: "REAL", d: " double precision ", r: "FLOAT", t: "TEXT" },
      }),
    );

    expect(file.content).toContain("VALUES (9e999, -9e999, NULL, 'Infinity');");
  });

  test("leaves a word in a column whose declared type is not a string as text", () => {
    const file = buildResultExport(
      "sql-insert",
      source({
        rows: [{ f: "NaN" }],
        fields: ["f"],
        dialect: "sqlite",
        columnTypes: { f: 7 } as unknown as Record<string, string>,
      }),
    );

    expect(file.content).toContain("VALUES ('NaN');");
  });
});

describe("buildResultExport: the bare names the remaining reachable dialects stand behind", () => {
  const ddl = (columnTypes: Record<string, string>, dialect: DatabaseType) =>
    buildResultExport("sql-ddl", source({ rows: [{ c: null }], fields: ["c"], dialect, columnTypes })).content;

  // Measured through `bun:sqlite`: every candidate name parses except `set` (`near
  // "set": syntax error`) and every one is stored verbatim in `pragma_table_info`, so
  // a declared type survives a SQLite target as it was spelled.
  test("keeps the names SQLite stores verbatim", () => {
    for (const bare of ["varchar", "VARCHAR2", "CLOB", "longtext", "bytea", "NUMBER", "datetime2", "RAW"]) {
      expect(ddl({ c: bare }, "sqlite")).toContain(`"c" ${bare}`);
    }
  });

  // The three that do narrow, and they narrow silently - which is the SQL Server
  // lesson. `enum`, `uniqueidentifier` and `rowid` match none of SQLite's affinity
  // keywords, so the column gets NUMERIC affinity: measured, `INSERT INTO p (c)
  // VALUES ('007')` into each of the three reads back as the INTEGER 7, where the
  // same insert into a `varchar2` column reads back as the TEXT `007`.
  test("re-spells the three SQLite names that convert a text value to a number", () => {
    expect(ddl({ c: "enum" }, "sqlite")).toContain('"c" TEXT');
    expect(ddl({ c: "uniqueidentifier" }, "sqlite")).toContain('"c" TEXT');
    expect(ddl({ c: "rowid" }, "sqlite")).toContain('"c" TEXT');
    // `set` is not in SQLite's grammar as a type name at all.
    expect(ddl({ c: "set" }, "sqlite")).toContain('"c" TEXT');
  });
});
