import { describe, test, expect } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { SqlWritingFacts } from "@libredb/provider-sdk/manifest";
import type { SqlWritingEntry } from "@/lib/db/engine-catalog/projection";
import { composeSqlWriting } from "@/lib/db/sql-writing";
import {
  buildResultExport,
  buildSqlExport,
  deriveTableName,
  FALLBACK_TABLE_NAME,
  type ResultExportFile,
  type ResultExportFormat,
  type ResultExportSource,
  resultExportFileName,
  SQL_EXPORT_REFUSED_SENTENCE,
  SqlExportRefusedError,
} from "@/lib/export/result-export";
import { resolveColumns } from "@/lib/export/csv";
import { sqlExportWrittenOnServer } from "@/lib/export/sql-export-chunks";
import { UnwritableValue } from "@/lib/export/typed-literals";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import {
  committedPackageEngineDeclaration,
  servingCommittedPackagesWithFunctions,
} from "../../../helpers/committed-package-catalog";
import { plantedEngineId } from "../../../helpers/generator-engine";
import { plantedClientCatalog, publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";
import { sqlWritingFacts, withSqlWritingFacts } from "../../../helpers/package-catalog";

/** The bundled engine a case exports from, by its id, or undefined for no connection. */
type Dialect = string | undefined;

/**
 * The browser's copy of the published catalog: the bundled engines and the provider packages Studio ships, so a case
 * exports from a package engine (MySQL's) as the page does, through its catalog entry.
 */
const PUBLISHED = publishedClientCatalog();

/** The served engine of `dialect` in the browser's copy of the published catalog, or undefined for no connection. */
const engineOf = (dialect: Dialect): ClientEngine | undefined => {
  if (dialect === undefined) return undefined;
  const engine = PUBLISHED.engines.find((candidate) => candidate.id === dialect);
  if (engine === undefined) throw new Error(`the published catalog serves no ${JSON.stringify(dialect)}`);
  return engine;
};

/** The served records of the package engines whose package writes their typed cells, each with its function table. */
const WRITTEN_ON_SERVER = await servingCommittedPackagesWithFunctions(
  "provider-postgres",
  "provider-duckdb",
  "provider-cassandra",
  "provider-snowflake",
);

/**
 * The file a shell exports of `source` as `format`: `buildResultExport`'s, written in the browser, but for a SQL form of
 * an engine whose package writes its typed cells (`sqlExportWrittenOnServer`), the text Studio's server writes of the
 * whole result in one write (`writeEngineSql` over the engine's served record), as the shell asks for it.
 */
function exportFile(format: ResultExportFormat, source: ResultExportSource): ResultExportFile {
  if (!sqlExportWrittenOnServer(format, source)) return buildResultExport(format, source);
  const record = source.engine === undefined ? undefined : WRITTEN_ON_SERVER.engines.get(source.engine.id);
  if (record === undefined) throw new Error(`no served record writes the SQL of ${source.engine?.id}`);
  const answer = writeEngineSql(record, {
    form: "export",
    format: format as "sql-insert" | "sql-ddl",
    fields: [...resolveColumns(source.rows, source.fields)],
    rows: [...source.rows],
    firstRow: 0,
    tabName: source.tabName,
    ...(source.query === undefined ? {} : { query: source.query }),
    ...(source.columnTypes === undefined ? {} : { columnTypes: source.columnTypes as Record<string, string> }),
  });
  if (!("text" in answer)) throw new Error("Studio's server answered an export with no text.");
  return { content: answer.text, mimeType: "text/sql", extension: "sql" };
}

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

describe("deriveTableName", () => {
  test("keeps a tab name that is already a bare identifier", () => {
    expect(deriveTableName("users")).toBe("users");
  });

  test("strips the generated tab prefix the studio writes", () => {
    expect(deriveTableName("Query: orders")).toBe("orders");
    expect(deriveTableName("Query 1")).toBe(FALLBACK_TABLE_NAME);
  });

  test("keeps a schema-qualified name", () => {
    expect(deriveTableName("public.users")).toBe("public.users");
  });

  test("refuses a name that would carry statement text into the file", () => {
    expect(deriveTableName("users; DROP TABLE secrets")).toBe(FALLBACK_TABLE_NAME);
    expect(deriveTableName('users" ("')).toBe(FALLBACK_TABLE_NAME);
  });

  test("refuses a name with a space rather than emitting broken SQL", () => {
    expect(deriveTableName("my table")).toBe(FALLBACK_TABLE_NAME);
  });

  test("falls back when the tab name is empty once the prefix is gone", () => {
    expect(deriveTableName("Query:  ")).toBe(FALLBACK_TABLE_NAME);
    expect(deriveTableName("")).toBe(FALLBACK_TABLE_NAME);
  });
});

describe("buildResultExport — csv", () => {
  test.each([";", "\t"] as const)("passes the chosen CSV delimiter to the shared writer (%s)", (csvDelimiter) => {
    const file = exportFile("csv", source({ csvDelimiter }));
    expect(file.content).toBe(`id${csvDelimiter}name\n1${csvDelimiter}Ada`);
    expect(file.extension).toBe("csv");
    expect(file.mimeType).toBe("text/csv;charset=utf-8");
  });
  test("writes an escaped CSV under the declared columns", () => {
    const file = exportFile("csv", source({ rows: [{ id: 1, name: 'A,"B"' }] }));

    expect(file.content).toBe('id,name\n1,"A,""B"""');
    expect(file.mimeType).toBe("text/csv;charset=utf-8");
    expect(file.extension).toBe("csv");
  });
});

describe("buildResultExport — json", () => {
  test("writes the rows as indented JSON", () => {
    const file = exportFile("json", source());

    expect(JSON.parse(file.content)).toEqual([{ id: 1, name: "Ada" }]);
    expect(file.mimeType).toBe("application/json");
    expect(file.extension).toBe("json");
  });

  // The CSV, the SQL forms and the grid all read a binary cell as `\x` hex; the JSON
  // wrote `{"type":"Buffer","data":[...]}`, so one result exported three ways
  // disagreed with itself (#1381). Measured 2026-10-03 on PostgreSQL 18.6 (`bytea`)
  // and on SQL Server (`varbinary`), whose cells both reach the browser in that form.
  test("writes a bytea or varbinary cell as the same text the CSV writes for it", () => {
    for (const dialect of ["postgres", "mysql", "db2"] as const) {
      const rows = [{ id: 1, payload: { type: "Buffer", data: [0xde, 0xad, 0xbe, 0xef, 0x00, 0xff] } }];
      const json = exportFile("json", source({ rows, fields: ["id", "payload"], dialect }));
      const csv = exportFile("csv", source({ rows, fields: ["id", "payload"], dialect }));

      expect(JSON.parse(json.content)).toEqual([{ id: 1, payload: "\\xdeadbeef00ff" }]);
      expect(csv.content).toBe("id,payload\n1,\\xdeadbeef00ff");
    }
  });

  test("writes a live Uint8Array the same way", () => {
    const rows = [{ payload: Uint8Array.from([0x00, 0xff]) }];

    expect(JSON.parse(exportFile("json", source({ rows, fields: ["payload"] })).content)).toEqual([
      { payload: "\\x00ff" },
    ]);
  });

  test("leaves a document that merely looks Buffer-shaped as JSON", () => {
    const rows = [{ doc: { type: "Buffer", data: [1, "two"] } }];

    expect(JSON.parse(exportFile("json", source({ rows, fields: ["doc"] })).content)).toEqual(rows);
  });
});

describe("buildResultExport — sql-insert", () => {
  test("quotes every column name, so an aliased column cannot break the statement", () => {
    const file = exportFile("sql-insert", source({ rows: [{ "total count": 3 }], fields: ["total count"] }));

    expect(file.content).toBe('INSERT INTO users ("total count") VALUES (3);');
    expect(file.mimeType).toBe("text/sql");
    expect(file.extension).toBe("sql");
  });

  test("spells identifiers the way the dialect does", () => {
    const file = exportFile("sql-insert", source({ dialect: "mysql" }));

    expect(file.content).toBe("INSERT INTO users (`id`, `name`) VALUES (1, 'Ada');");
  });

  test("quotes a value through the dialect's own literal grammar", () => {
    const file = exportFile("sql-insert", source({ rows: [{ id: 1, name: "O'Hara\\" }] }));

    expect(file.content).toContain("'O''Hara\\'");
  });

  test("writes an absent value as NULL", () => {
    const file = exportFile("sql-insert", source({ rows: [{ id: null, name: undefined }] }));

    expect(file.content).toBe('INSERT INTO users ("id", "name") VALUES (NULL, NULL);');
  });

  test("writes a column the row does not carry as NULL instead of shifting the rest", () => {
    const file = exportFile("sql-insert", source({ rows: [{ name: "Ada" }] }));

    expect(file.content).toBe('INSERT INTO users ("id", "name") VALUES (NULL, \'Ada\');');
  });

  test("writes numbers, bigints and booleans unquoted", () => {
    const file = exportFile(
      "sql-insert",
      source({ rows: [{ a: 1.5, b: BigInt("9007199254740993"), c: true }], fields: ["a", "b", "c"] }),
    );

    expect(file.content).toContain("VALUES (1.5, 9007199254740993, true);");
  });

  // NaN is not a SQL number literal, and NULL is a different value. The quoted word is
  // what PostgreSQL reads back into a float column, and it is the same text the cell
  // carries when it arrived over HTTP, where the server already wrote it as a word.
  test("writes a non-finite number as its quoted word, not as NULL", () => {
    const file = exportFile(
      "sql-insert",
      source({ rows: [{ a: NaN, b: Infinity, c: -Infinity }], fields: ["a", "b", "c"] }),
    );

    expect(file.content).toContain("VALUES ('NaN', 'Infinity', '-Infinity');");
  });

  // Each spelling was replayed into its engine: SQLite stores a quoted 'Infinity' as
  // TEXT and has no NaN. Oracle's own constants left with its move into its provider package.
  test.each([
    ["duckdb", "VALUES ('NaN', 'Infinity', '-Infinity');"],
    ["mysql", "VALUES (NULL, NULL, NULL);"],
    [undefined, "VALUES (NULL, NULL, NULL);"],
  ] as const)("writes a non-finite number the way %s reads it back", (dialect, expected) => {
    const file = exportFile(
      "sql-insert",
      source({ rows: [{ a: NaN, b: Infinity, c: -Infinity }], fields: ["a", "b", "c"], dialect }),
    );

    expect(file.content).toContain(expected);
  });

  test("writes a non-finite number as JSON and CSV words too", () => {
    const rows = [{ a: NaN, b: Infinity, c: -Infinity }];
    const fields = ["a", "b", "c"];

    expect(JSON.parse(exportFile("json", source({ rows, fields })).content)).toEqual([
      { a: "NaN", b: "Infinity", c: "-Infinity" },
    ]);
    // A number is never text, so `-Infinity` passes the formula guard as the number it is.
    expect(exportFile("csv", source({ rows, fields })).content).toBe("a,b,c\nNaN,Infinity,-Infinity");
  });

  test("writes a -Infinity that crossed JSON as text plain in a numeric column, guarded in a text one", () => {
    const rows = [{ f: "-Infinity", n: "-Infinity", d: "-Infinity", t: "-Infinity", u: "-Infinity" }];
    const fields = ["f", "n", "d", "t", "u"];
    const columnTypes = { f: "FLOAT", n: "numeric", d: "NUMBER(38, 2)", t: "text" };

    for (const csvDelimiter of [",", ";", "\t"] as const) {
      const file = exportFile("csv", source({ rows, fields, columnTypes, csvDelimiter }));
      expect(file.content.split("\n")[1]).toBe(
        ["-Infinity", "-Infinity", "-Infinity", `"'-Infinity"`, `"'-Infinity"`].join(csvDelimiter),
      );
    }
    // Only the word itself: a formula in a numeric column is still neutralised.
    const formula = exportFile(
      "csv",
      source({ rows: [{ f: "-1+1" }], fields: ["f"], columnTypes: { f: "double precision" } }),
    );
    expect(formula.content).toBe(`f\n"'-1+1"`);
  });

  test("writes a date as an ISO literal rather than as a locale string", () => {
    const file = exportFile(
      "sql-insert",
      source({ rows: [{ at: new Date("2026-08-17T06:31:49.000Z") }], fields: ["at"] }),
    );

    expect(file.content).toContain("VALUES ('2026-08-17T06:31:49.000Z');");
  });

  test("skips a row holding an invalid date with the #1386 comment instead of throwing or writing NULL", () => {
    const file = exportFile(
      "sql-insert",
      source({
        rows: [
          { id: 1, at: new Date("2026-08-17T06:31:49.000Z") },
          { id: 2, at: new Date("invalid") },
          { id: 3, at: new Date("2026-08-18T00:00:00.000Z") },
        ],
        fields: ["id", "at"],
        dialect: "mysql",
      }),
    );

    expect(file.content).toBe(
      [
        "INSERT INTO users (`id`, `at`) VALUES (1, '2026-08-17T06:31:49.000Z');",
        '-- Row 2 skipped: column "at" holds an invalid date, which mysql has no literal for.',
        "INSERT INTO users (`id`, `at`) VALUES (3, '2026-08-18T00:00:00.000Z');",
      ].join("\n"),
    );
  });

  test("preserves an own __proto__ key in a JSON value across SQL INSERT, JSON and CSV exports", () => {
    const meta = JSON.parse('{"__proto__":{"a":1},"ok":true}') as Record<string, unknown>;
    const rows = [{ meta }];
    const fields = ["meta"];

    expect(exportFile("sql-insert", source({ rows, fields, dialect: "mysql" })).content).toBe(
      'INSERT INTO users (`meta`) VALUES (\'{"__proto__":{"a":1},"ok":true}\');',
    );
    expect(exportFile("json", source({ rows, fields })).content).toBe(
      '[\n  {\n    "meta": {\n      "__proto__": {\n        "a": 1\n      },\n      "ok": true\n    }\n  }\n]',
    );
    expect(exportFile("csv", source({ rows, fields })).content).toBe('meta\n"{""__proto__"":{""a"":1},""ok"":true}"');
  });

  test("preserves an own column named __proto__ in the JSON export", () => {
    const row = JSON.parse('{"__proto__":"value","id":1}') as Record<string, unknown>;
    const file = exportFile("json", source({ rows: [row], fields: ["__proto__", "id"] }));

    expect(file.content).toBe('[\n  {\n    "__proto__": "value",\n    "id": 1\n  }\n]');
  });

  test("writes a structured value as JSON rather than as [object Object]", () => {
    const file = exportFile("sql-insert", source({ rows: [{ meta: { a: 1 } }], fields: ["meta"] }));

    expect(file.content).toContain(`VALUES ('{"a":1}');`);
  });

  test("writes one statement per row", () => {
    const file = exportFile(
      "sql-insert",
      source({
        rows: [
          { id: 1, name: "Ada" },
          { id: 2, name: "Ben" },
        ],
      }),
    );

    expect(file.content.split("\n")).toHaveLength(2);
  });

  // A 0-byte file is not wrong, it is unexplained: the user asked for an export and
  // got something they cannot tell apart from a failed one. A comment is valid SQL
  // everywhere and says which of the two happened.
  test("says so in a SQL comment when there are no rows to write", () => {
    const file = exportFile("sql-insert", source({ rows: [] }));

    expect(file.content).toBe("-- No rows to export.");
  });

  test("says so when the result declares no columns at all", () => {
    const file = exportFile("sql-insert", source({ rows: [{}], fields: [] }));

    expect(file.content).toBe("-- No columns to export.");
  });

  test("writes each row as INSERT ... SELECT for an engine that states the select insert form", () => {
    // Snowflake's package states `export.insertForm: "select"` and names a typed literal of its own, so the export is
    // written on Studio's server, each row with a SELECT list in place of a VALUES list.
    const file = exportFile(
      "sql-insert",
      source({ dialect: "snowflake", rows: [{ id: 1, name: "Ada" }], columnTypes: { id: "number", name: "varchar" } }),
    );
    expect(file.content).toBe(`INSERT INTO users ("id", "name") SELECT 1, 'Ada';`);
  });
});

describe("buildResultExport — sql-ddl", () => {
  test("types each column from the first row that actually carries a value", () => {
    const file = exportFile(
      "sql-ddl",
      source({
        rows: [
          { id: null, score: null, ok: null, at: null },
          { id: 4, score: 1.5, ok: true, at: new Date("2026-08-17T00:00:00.000Z") },
        ],
        fields: ["id", "score", "ok", "at"],
      }),
    );

    expect(file.content).toBe(
      'CREATE TABLE users (\n  "id" BIGINT,\n  "score" DOUBLE PRECISION,\n  "ok" BOOLEAN,\n  "at" TIMESTAMP\n);',
    );
  });

  test("falls back to TEXT for a column that is null in every row", () => {
    const file = exportFile("sql-ddl", source({ rows: [{ note: null }], fields: ["note"] }));

    expect(file.content).toContain('"note" TEXT');
  });

  test("types a bigint as an integer column", () => {
    const file = exportFile("sql-ddl", source({ rows: [{ n: BigInt(10) }], fields: ["n"] }));

    expect(file.content).toContain('"n" BIGINT');
  });

  test("quotes column names for the dialect", () => {
    const file = exportFile("sql-ddl", source({ dialect: "mysql" }));

    expect(file.content).toContain("`id` BIGINT");
    expect(file.content).toContain("`name` TEXT");
  });

  test("uses the fallback table name when the tab name cannot be one", () => {
    const file = exportFile("sql-ddl", source({ tabName: "Query 3" }));

    expect(file.content).toContain(`CREATE TABLE ${FALLBACK_TABLE_NAME} (`);
  });
});

describe("buildResultExport — columns", () => {
  test("falls back to the rows' own keys when the result declared no fields", () => {
    const file = exportFile("csv", source({ fields: [], rows: [{ a: 1 }, { b: 2 }] }));

    expect(file.content).toBe("a,b\n1,\n,2");
  });
});

describe("buildResultExport — a DDL type the engine can actually parse", () => {
  // The statement is meant to be run against the engine it was read from, and half
  // of these dialects reject the generic set: Oracle has no TEXT and no BOOLEAN
  // before 23c, SQL Server has no BOOLEAN at all, and a bare NUMERIC on MySQL is
  // DECIMAL(10,0) — which silently truncates every decimal it was chosen for.
  const row = { t: "x", i: 4, n: 1.5, b: true, at: new Date("2026-08-17T00:00:00.000Z") };
  const fields = ["t", "i", "n", "b", "at"];

  test("spells text the way Db2 takes it back, and keeps the standard spellings it accepts (#786)", () => {
    // Measured on Db2 12.1.0.0: TEXT is SQL0204N "TEXT" is an undefined name, while BIGINT,
    // DOUBLE PRECISION, BOOLEAN and TIMESTAMP are whole Db2 types.
    const file = exportFile("sql-ddl", source({ rows: [row], fields, dialect: "db2" }));

    expect(file.content).toContain('"t" CLOB');
    expect(file.content).not.toContain("TEXT");
    expect(file.content).toContain('"i" BIGINT');
    expect(file.content).toContain('"n" DOUBLE PRECISION');
    expect(file.content).toContain('"b" BOOLEAN');
    expect(file.content).toContain('"at" TIMESTAMP');
  });

  test("spells the two MySQL disagrees about the way MySQL does", () => {
    const file = exportFile("sql-ddl", source({ rows: [row], fields, dialect: "mysql" }));

    expect(file.content).toContain("`n` DOUBLE");
    expect(file.content).toContain("`at` DATETIME");
  });

  test("keeps the standard spelling for the dialects that accept it", () => {
    const file = exportFile("sql-ddl", source({ rows: [row], fields, dialect: "postgres" }));

    expect(file.content).toContain('"t" TEXT');
    expect(file.content).toContain('"i" BIGINT');
    expect(file.content).toContain('"n" DOUBLE PRECISION');
    expect(file.content).toContain('"b" BOOLEAN');
  });

  test("uses the standard spelling when no dialect is connected", () => {
    const file = exportFile("sql-ddl", source({ rows: [row], fields, dialect: undefined }));

    expect(file.content).toContain('"i" BIGINT');
  });
});

describe("buildResultExport — the type the engine itself declared", () => {
  // `QueryResult.columnTypes` is the type the wire format declared for THIS result,
  // which is the only source for a computed column, and it is spelled the way the
  // engine spells it. Inferring from a sample value is the fallback, not the rule.
  test("prefers the declared type over one inferred from a value", () => {
    const file = exportFile(
      "sql-ddl",
      source({ rows: [{ n: 1 }], fields: ["n"], columnTypes: { n: "Nullable(Int64)" } }),
    );

    expect(file.content).toContain('"n" Nullable(Int64)');
  });

  test("infers the type for a column the declaration does not cover", () => {
    const file = exportFile(
      "sql-ddl",
      source({ rows: [{ a: 1, b: "x" }], fields: ["a", "b"], columnTypes: { a: "DECIMAL(10, 2)" } }),
    );

    expect(file.content).toContain('"a" DECIMAL(10, 2)');
    expect(file.content).toContain('"b" TEXT');
  });

  test("does not read a declared type off the prototype chain", () => {
    const file = exportFile("sql-ddl", source({ rows: [{ constructor: "x" }], fields: ["constructor"] }));

    expect(file.content).toContain('"constructor" TEXT');
  });

  // The file is run somewhere else, unattended (#290): a declared type is engine
  // output, so it is data until it has been checked. Anything that could carry
  // statement text is refused and the inferred type stands in.
  test("refuses a declared type that could carry statement text", () => {
    const file = exportFile(
      "sql-ddl",
      source({ rows: [{ a: "x" }], fields: ["a"], columnTypes: { a: "TEXT); DROP TABLE secrets; --" } }),
    );

    expect(file.content).toBe('CREATE TABLE users (\n  "a" TEXT\n);');
  });

  test("refuses a declared type holding a quote it does not close", () => {
    const file = exportFile("sql-ddl", source({ rows: [{ a: 1 }], fields: ["a"], columnTypes: { a: 'ENUM("a)' } }));

    expect(file.content).toContain('"a" BIGINT');
  });

  test("refuses an empty declared type", () => {
    const file = exportFile("sql-ddl", source({ rows: [{ a: 1 }], fields: ["a"], columnTypes: { a: "" } }));

    expect(file.content).toContain('"a" BIGINT');
  });

  // #1386: these three were written as TEXT, which lost the type the INSERT beside them
  // needs (an `integer[]` literal does not replay into TEXT as an array).
  test("keeps an array type, a quoted type argument and a negative enum value", () => {
    const ddl = (type: string) =>
      exportFile("sql-ddl", source({ rows: [{ a: null }], fields: ["a"], columnTypes: { a: type } })).content;

    expect(ddl("integer[]")).toContain('"a" integer[]');
    expect(ddl("timestamp with time zone[]")).toContain('"a" timestamp with time zone[]');
    expect(ddl("integer[][]")).toContain('"a" integer[][]');
    expect(ddl("DateTime64(3, 'Europe/Istanbul')")).toContain(`"a" DateTime64(3, 'Europe/Istanbul')`);
    expect(ddl("Enum8('a' = 1, 'b' = -2)")).toContain(`"a" Enum8('a' = 1, 'b' = -2)`);
  });

  test("still refuses a quoted argument that could close early or a comment", () => {
    const ddl = (type: string) =>
      exportFile("sql-ddl", source({ rows: [{ a: 1 }], fields: ["a"], columnTypes: { a: type } })).content;

    for (const type of [
      "Enum8('a\\', 1)",
      "Enum8('a'' = 1)",
      "DateTime64(3, 'UTC\n')",
      "Int32 -- comment",
      "Int32 - 1",
      "integer[x]",
      "integer]",
      'STRUCT("a\\" INTEGER)',
      'STRUCT("a) b" INTEGER',
      "map<text, int>)",
      "map<text, int",
      "list>int<",
      // Closes the column list and opens a new one: the character class alone admits it.
      "int) SELECT load_file('/etc/passwd') AS b, (c int",
      "Int32)",
      "Nullable(Int32",
    ]) {
      expect(ddl(type)).toContain('"a" BIGINT');
    }
  });
});

describe("buildResultExport — a column name that is also a prototype member", () => {
  // `row[column]` walks the prototype chain, so a header naming a field this row has
  // no own entry for resolved to an inherited member — and the native `Object`
  // function reached the file as a quoted literal.
  test("writes NULL for a prototype-named column the row does not carry", () => {
    const file = exportFile(
      "sql-insert",
      source({ rows: [{ constructor: "own" }, { id: 2 }], fields: ["constructor"] }),
    );

    expect(file.content).toBe(
      'INSERT INTO users ("constructor") VALUES (\'own\');\nINSERT INTO users ("constructor") VALUES (NULL);',
    );
  });

  test("leaves a prototype-named column out of the CSV cell it does not own", () => {
    const file = exportFile("csv", source({ rows: [{ id: 1 }], fields: ["id", "toString"] }));

    expect(file.content).toBe("id,toString\n1,");
  });
});

describe("buildResultExport — a value JSON cannot serialize", () => {
  test("writes a bigint inside a structured value rather than throwing", () => {
    const file = exportFile("sql-insert", source({ rows: [{ meta: { n: BigInt(10) } }], fields: ["meta"] }));

    expect(file.content).toContain(`VALUES ('{"n":"10"}')`);
  });

  test("writes a self-referencing value rather than throwing", () => {
    const doc: Record<string, unknown> = { name: "root" };
    doc.self = doc;
    const file = exportFile("json", source({ rows: [{ doc }], fields: ["doc"] }));

    expect(file.content).toContain("[Circular]");
  });
});

describe("deriveTableName — the generated prefix needs a separator", () => {
  // The prefix the studio writes is `Query 1`, `Query: users`. Stripping a bare
  // `Query` turned a tab renamed after a real table into a different table: an
  // export from a tab named `QueryLog` wrote `INSERT INTO Log`.
  test("keeps a name that merely starts with the word", () => {
    expect(deriveTableName("QueryLog")).toBe("QueryLog");
    expect(deriveTableName("QueryStats")).toBe("QueryStats");
  });

  test("still strips the prefix when a separator follows it", () => {
    expect(deriveTableName("Query users")).toBe("users");
    expect(deriveTableName("Query:orders")).toBe("orders");
  });

  test("falls back for the bare generated name", () => {
    expect(deriveTableName("Query")).toBe(FALLBACK_TABLE_NAME);
  });
});

describe("buildResultExport — a binary value in a statement", () => {
  // The grid, the row detail sheet and the CSV all show `\x…` hex
  // (`src/lib/export/binary.ts`), and the SQL forms wrote the `Buffer` JSON shape
  // instead. Replayed against Postgres 18.4, that INSERT stored 46 bytes of the text
  // `{"type":"Buffer","data":[1,2,222,173,190,239]}` in a `bytea` column instead of
  // the six bytes the column held. Same on MySQL 26.7.0: `LENGTH(payload)` 46.
  const wire = { type: "Buffer", data: [0x01, 0x02, 0xde, 0xad, 0xbe, 0xef] };
  const binaryRow = (payload: unknown) => ({ rows: [{ payload }], fields: ["payload"] });

  test("writes a Postgres bytea literal rather than the Buffer JSON shape", () => {
    const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect: "postgres" }));

    expect(file.content).toBe(`INSERT INTO users ("payload") VALUES ('\\x0102deadbeef'::bytea);`);
  });

  test("writes the standard X'…' form for the dialects whose engines take it", () => {
    for (const dialect of ["mysql"] as const) {
      const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect }));

      expect(file.content).toContain("VALUES (X'0102deadbeef');");
    }
  });

  test("writes the standard X'...' form for the dialects that write no SQL of their own", () => {
    // No statement is ever built for these to read: the embedded store declares `queryLanguage: "json"`, so the export
    // can claim only the portable form, as `values.ts` does for its literals.
    for (const dialect of ["libredb"] as const) {
      const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect }));

      expect(file.content).toContain("VALUES (X'0102deadbeef');");
    }
  });

  // No engine Studio bundles writes the 0x… form since Apache Cassandra's move into its provider package, so a planted
  // package engine states it.
  test("writes the 0x… form for the dialects that reject X'…'", () => {
    const { engine } = plantedSqlEngine({
      edit: (planted) => {
        withSqlWritingFacts(planted).export.binaryLiteral = "binaryZeroX";
      },
    });
    const file = exportFile("sql-insert", source({ ...binaryRow(wire), engine }));

    expect(file.content).toContain("VALUES (0x0102deadbeef);");
  });

  // The trap this row exists for: DuckDB is Postgres-shaped everywhere else in this
  // file, and the standard `X'…'` form PARSES here - it is just not a binary literal.
  // Measured on v1.5.5, `SELECT typeof(X'0102')` answers `VARCHAR` and `SELECT X'0102'`
  // answers the five characters `x0102`, so the standard spelling would write TEXT into
  // a BLOB column and the file would replay wrong rather than fail.
  test("writes DuckDB's unhex, because its X'…' is a string and not six bytes", () => {
    const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect: "duckdb" }));

    expect(file.content).toContain("VALUES (unhex('0102deadbeef'));");
    expect(file.content).not.toContain("X'");
  });

  // Db2's `X'…'` is a CHARACTER string (FOR BIT DATA), not a binary one. Measured on Db2 LUW
  // 12.1.0.0 (#786): `X'0102deadbeef'` into a `BLOB` or a `VARBINARY` column is SQL0408N, a value
  // not compatible with the target, while `BX'0102deadbeef'` goes into `BLOB`, `VARBINARY` and
  // `VARCHAR FOR BIT DATA` alike and reads back as `HEX(...)` = `0102DEADBEEF`.
  test("writes Db2's BX'…', because its X'…' is a character string", () => {
    const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect: "db2" }));

    expect(file.content).toContain("VALUES (BX'0102deadbeef');");
  });

  test("uses the standard form when no dialect is connected", () => {
    const file = exportFile("sql-insert", source({ ...binaryRow(wire), dialect: undefined }));

    expect(file.content).toContain("VALUES (X'0102deadbeef');");
  });

  // A zero-length value is where the spellings stop agreeing: `X''` and `0x` are both
  // accepted empties (measured), and `0x` alone is a
  // syntax error on MySQL — which is why MySQL is in the `X'…'` group and not the `0x…` one.
  test("writes an empty value in each dialect's own accepted empty form", () => {
    const empty = { type: "Buffer", data: [] };

    expect(exportFile("sql-insert", source({ ...binaryRow(empty), dialect: "postgres" })).content).toContain(
      `VALUES ('\\x'::bytea);`,
    );
    expect(exportFile("sql-insert", source({ ...binaryRow(empty), dialect: "mysql" })).content).toContain(
      "VALUES (X'');",
    );
    // `BX''` inserts a zero-length value into all three Db2 byte types, measured (#786).
    expect(exportFile("sql-insert", source({ ...binaryRow(empty), dialect: "db2" })).content).toContain(
      "VALUES (BX'');",
    );
    // `unhex('')` really inserts the zero-length blob on DuckDB: measured, the row
    // reads back with `octet_length(payload)` 0 rather than NULL.
    expect(exportFile("sql-insert", source({ ...binaryRow(empty), dialect: "duckdb" })).content).toContain(
      "VALUES (unhex(''));",
    );
  });

  test("writes a NULL binary cell as NULL, not as an empty literal", () => {
    const file = exportFile("sql-insert", source({ ...binaryRow(null), dialect: "postgres" }));

    expect(file.content).toBe('INSERT INTO users ("payload") VALUES (NULL);');
  });

  // The embeddable shell hands the live object the host passed in, so the bytes reach
  // this module as a `Uint8Array` rather than as the JSON a `Buffer` serialized to.
  test("writes the same literal for a live Uint8Array as for the wire shape", () => {
    const file = exportFile(
      "sql-insert",
      source({ ...binaryRow(Uint8Array.from([1, 2, 222, 173, 190, 239])), dialect: "postgres" }),
    );

    expect(file.content).toContain(`VALUES ('\\x0102deadbeef'::bytea);`);
  });

  // A user's own document may carry a `type` field. Turning it into bytes would lose
  // it as surely as the defect this closes, so it stays JSON.
  test("leaves a document that merely looks Buffer-shaped as JSON", () => {
    const file = exportFile(
      "sql-insert",
      source({ ...binaryRow({ type: "Buffer", data: [1, "two"] }), dialect: "postgres" }),
    );

    expect(file.content).toContain(`VALUES ('{"type":"Buffer","data":[1,"two"]}');`);
  });
});

describe("buildResultExport — a binary column in the DDL", () => {
  // The inferred kind fell through to `text`, so a `bytea` column was recreated as
  // `TEXT` and the INSERT this same export writes could not be replayed into it.
  const binaryRow = { rows: [{ payload: { type: "Buffer", data: [1, 2] } }], fields: ["payload"] };

  test("types a binary column as the dialect's own binary type", () => {
    const spellings: [Dialect, string][] = [
      ["postgres", '"payload" BYTEA'],
      ["mysql", "`payload` BLOB"],
      [undefined, '"payload" BLOB'],
    ];

    for (const [dialect, expected] of spellings) {
      expect(exportFile("sql-ddl", source({ ...binaryRow, dialect })).content).toContain(expected);
    }
  });

  test("still prefers the type the engine declared for the column", () => {
    const file = exportFile(
      "sql-ddl",
      source({ ...binaryRow, dialect: "postgres", columnTypes: { payload: "bytea" } }),
    );

    expect(file.content).toContain('"payload" bytea');
  });
});

describe("buildResultExport — a declared type that cannot stand alone", () => {
  // The four biggest providers declare a BARE BASE NAME (`varchar`, `decimal`,
  // `VARCHAR2`, `nvarchar`, `varbinary`), because a length or a precision cannot be
  // recovered from the wire. Measured by replaying the generated CREATE TABLE into the
  // engine it was read from: MySQL answers `ERROR 1064 … near ','` on the bare
  // `varchar`, Oracle `ORA-00906: missing left parenthesis` on the bare `VARCHAR2`,
  // and SQL Server PARSES it and then reports length 1 for `nvarchar`, `varchar` and
  // `varbinary` and precision 18 scale 0 for `decimal` — a silent narrowing, which is
  // worse than a refusal.
  const ddl = (columnTypes: Record<string, string>, dialect: Dialect) =>
    exportFile("sql-ddl", source({ rows: [{ c: null }], fields: ["c"], dialect, columnTypes })).content;

  test("spells MySQL's bare character and byte types as its unbounded ones", () => {
    expect(ddl({ c: "varchar" }, "mysql")).toContain("`c` TEXT");
    expect(ddl({ c: "char" }, "mysql")).toContain("`c` TEXT");
    expect(ddl({ c: "varbinary" }, "mysql")).toContain("`c` BLOB");
    expect(ddl({ c: "binary" }, "mysql")).toContain("`c` BLOB");
    // Not a refusal but a truncation: measured, `CREATE TABLE t (c decimal)` on MySQL
    // 26.7.0 is `decimal(10,0)`, so every decimal the column was declared for is
    // rounded to an integer on the way back in.
    expect(ddl({ c: "decimal" }, "mysql")).toContain("`c` DOUBLE");
  });

  test("keeps the MySQL types that already stand for their whole family", () => {
    for (const bare of ["text", "longtext", "blob", "tinyblob", "year"]) {
      expect(ddl({ c: bare }, "mysql")).toBe(`CREATE TABLE users (\n  \`c\` ${bare}\n);`);
    }
  });

  // #1386: a bare `datetime`, `timestamp` and `time` are fractional precision 0 on MySQL,
  // which rounds the `.999` the INSERT beside it carries up to the next second, and a bare
  // `bit` is `bit(1)`, which refuses the wider value `mysql2` hands back as bytes.
  test("widens the MySQL names whose bare form rounds or refuses the exported value", () => {
    expect(ddl({ c: "datetime" }, "mysql")).toContain("`c` datetime(6)");
    expect(ddl({ c: "timestamp" }, "mysql")).toContain("`c` timestamp(6)");
    expect(ddl({ c: "time" }, "mysql")).toContain("`c` time(6)");
    expect(ddl({ c: "bit" }, "mysql")).toContain("`c` bit(64)");
  });

  test("writes Postgres's bare bit as bit varying, which takes the bit string at its own length", () => {
    expect(ddl({ c: "bit" }, "postgres")).toContain('"c" bit varying');
    expect(ddl({ c: "bit[]" }, "postgres")).toContain('"c" bit varying[]');
    expect(ddl({ c: "bit[][]" }, "postgres")).toContain('"c" bit varying[][]');
  });

  test("keeps a bare bit on the dialects with no measured re-spelling", () => {
    expect(ddl({ c: "bit" }, "duckdb")).toContain('"c" bit');
    expect(ddl({ c: "datetime" }, undefined)).toContain('"c" TIMESTAMP');
  });

  // Postgres is the one dialect of the four whose own bare spellings are unbounded
  // already (`character varying`, `numeric`), which is why it needed nothing.
  test("keeps Postgres's own bare spellings, which are already unbounded", () => {
    for (const bare of ["character varying", "numeric", "text", "bytea", "timestamp without time zone"]) {
      expect(ddl({ c: bare }, "postgres")).toContain(`"c" ${bare}`);
    }
  });

  // `character` and `nchar` are the exception: measured, both are `character(1)` on
  // 18.4, so an eight-character value has nowhere to be replayed into.
  test("completes the two Postgres spellings that do narrow", () => {
    expect(ddl({ c: "character" }, "postgres")).toContain('"c" TEXT');
    expect(ddl({ c: "nchar" }, "postgres")).toContain('"c" TEXT');
  });

  test("leaves a declared type that already carries its parameters untouched", () => {
    expect(ddl({ c: "DECIMAL(10, 2)" }, "mysql")).toContain("`c` DECIMAL(10, 2)");
    expect(ddl({ c: "varchar(40)" }, "mysql")).toContain("`c` varchar(40)");
    expect(ddl({ c: "VARCHAR2(4000)" }, "postgres")).toContain('"c" VARCHAR2(4000)');
  });

  test("matches the name whatever its case and spacing", () => {
    expect(ddl({ c: "VarChar" }, "mysql")).toContain("`c` TEXT");
    expect(ddl({ c: "timestamp  without   time zone" }, "mysql")).toContain("`c` DATETIME");
  });

  // Both shells pass the ACTIVE connection's type beside the tab's own result
  // (`Studio.tsx`, `StudioWorkspace.tsx`), so switching connections and then
  // exporting hands this module one engine's declarations under another's dialect.
  test("re-spells a declared type the target dialect cannot parse at all", () => {
    const oracleResult = { rows: [{ s: null, d: null, n: null }], fields: ["s", "d", "n"] };
    const file = exportFile(
      "sql-ddl",
      source({ ...oracleResult, dialect: "postgres", columnTypes: { s: "VARCHAR2", d: "BINARY_DOUBLE", n: "NUMBER" } }),
    );

    expect(file.content).toBe('CREATE TABLE users (\n  "s" TEXT,\n  "d" DOUBLE PRECISION,\n  "n" DOUBLE PRECISION\n);');
  });

  // The regression: a Postgres result exported as another engine's DDL. Every one of
  // these three was measured to refuse or to narrow before this.
  test("writes legal DDL for a Postgres result in each target dialect", () => {
    const pg = {
      rows: [{ amount: "4.99", at: null, title: null }],
      fields: ["amount", "at", "title"],
      columnTypes: { amount: "numeric", at: "timestamp without time zone", title: "character varying" },
    };

    expect(exportFile("sql-ddl", source({ ...pg, dialect: "postgres" })).content).toBe(
      'CREATE TABLE users (\n  "amount" numeric,\n  "at" timestamp without time zone,\n  "title" character varying\n);',
    );
    expect(exportFile("sql-ddl", source({ ...pg, dialect: "mysql" })).content).toBe(
      "CREATE TABLE users (\n  `amount` DOUBLE,\n  `at` DATETIME,\n  `title` TEXT\n);",
    );
  });

  // A planted engine stating that it stands behind `varchar` keeps it; a planted engine stating no bare name, and no
  // target dialect at all, have no engine standing behind any spelling, so the portable one is written instead.
  test("keeps a bare type only where the target engine stands behind it", () => {
    const standing = plantedSqlEngine({
      edit: (engine) => {
        withSqlWritingFacts(engine).export.standsAlone = ["varchar"];
      },
    }).engine;
    const plantedDdl = (engine: ClientEngine | undefined) =>
      exportFile("sql-ddl", {
        rows: [{ c: null }],
        fields: ["c"],
        tabName: "t",
        engine,
        columnTypes: { c: "varchar" },
      }).content;
    expect(plantedDdl(standing)).toContain('"c" varchar');
    expect(plantedDdl(plantedSqlEngine().engine)).toContain('"c" TEXT');
    expect(ddl({ c: "varchar" }, undefined)).toContain('"c" TEXT');
  });

  // The completion tables are looked up with `Object.hasOwn`: a column declared
  // `constructor` would otherwise read `Object.prototype.constructor` — a function —
  // as its family and write `undefined` into the statement.
  test("does not read a family off the prototype chain", () => {
    expect(ddl({ c: "constructor" }, "mysql")).toContain("`c` constructor");
    expect(ddl({ c: "toString" }, "postgres")).toContain('"c" toString');
  });
});

// A bare name reaching a dialect that never declared it: both shells pass
// the ACTIVE connection's type beside the tab's own result, so querying Oracle and
// switching to a ClickHouse connection before exporting wrote `VARCHAR2` and
// `BINARY_DOUBLE` into a file that replays nowhere, and with no connection at all it
// wrote them too (measured 2026-08-24, one Oracle result under each target). The
// rows below are the remaining dialects an engine could be measured on, one `CREATE
// TABLE probe (c <name>)` per candidate name read back out of that engine's own
// catalog — the same method the first four rows used.
describe("buildResultExport — the bare names the remaining reachable dialects stand behind", () => {
  const ddl = (columnTypes: Record<string, string>, dialect: Dialect) =>
    exportFile("sql-ddl", source({ rows: [{ c: null }], fields: ["c"], dialect, columnTypes })).content;

  // Measured on DuckDB v1.5.5, read back out of `duckdb_columns().data_type`. The
  // seven character spellings all resolve to an unbounded `VARCHAR`, the four byte ones
  // to `BLOB` and the four moment ones to `TIMESTAMP` - so a declared type survives a
  // DuckDB target as it was spelled.
  test("keeps the names DuckDB stores unnarrowed", () => {
    for (const bare of ["varchar", "nvarchar", "char", "text", "bytea", "varbinary", "datetime", "timestamp"]) {
      expect(ddl({ c: bare }, "duckdb")).toContain(`"c" ${bare}`);
    }
  });

  test("re-spells what DuckDB does not have, and the two names it would silently narrow", () => {
    // `Catalog Error: Type with name … does not exist!` for each of these.
    expect(ddl({ c: "VARCHAR2" }, "duckdb")).toContain('"c" TEXT');
    expect(ddl({ c: "longtext" }, "duckdb")).toContain('"c" TEXT');
    expect(ddl({ c: "CLOB" }, "duckdb")).toContain('"c" TEXT');
    expect(ddl({ c: "NUMBER" }, "duckdb")).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "BINARY_DOUBLE" }, "duckdb")).toContain('"c" DOUBLE PRECISION');
    // The narrowing pair, and the reason they are absent from the row above rather
    // than kept: DuckDB ACCEPTS both and stores `DECIMAL(18,3)`, which rounds away
    // every value past the third decimal the column existed for.
    expect(ddl({ c: "numeric" }, "duckdb")).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "decimal" }, "duckdb")).toContain('"c" DOUBLE PRECISION');
  });

  // Apache Cassandra and Trino, whose type tables the value-shaped guess reached too, moved into their provider packages.

  // No target dialect means the file is not addressed to any engine, so an Oracle-only
  // spelling is definitionally wrong in it: the portable standard names are written
  // instead, which is what the value-shaped path already produced there.
  test("writes portable standard SQL when there is no target dialect", () => {
    expect(ddl({ c: "VARCHAR2" }, undefined)).toContain('"c" TEXT');
    expect(ddl({ c: "BINARY_DOUBLE" }, undefined)).toContain('"c" DOUBLE PRECISION');
    expect(ddl({ c: "CLOB" }, undefined)).toContain('"c" TEXT');
    expect(ddl({ c: "RAW" }, undefined)).toContain('"c" BLOB');
    expect(ddl({ c: "datetime" }, undefined)).toContain('"c" TIMESTAMP');
    expect(ddl({ c: "year" }, undefined)).toContain('"c" BIGINT');
  });

  // The one dialect no row could be measured for: the embedded store declares `queryLanguage: "json"`, so no SQL
  // statement is ever built for it to read.
  // A file for one of those is a file meant to run somewhere else, so it gets the same
  // portable spelling as no dialect at all rather than a guessed row.
  test("writes portable standard SQL for the dialects that parse no CREATE TABLE", () => {
    // The identifier quoting differs per dialect and is not what this is about, so the
    // assertion is on the type name alone.
    for (const dialect of ["libredb"] as const) {
      expect(ddl({ c: "VARCHAR2" }, dialect)).toContain(" TEXT\n");
      expect(ddl({ c: "BINARY_DOUBLE" }, dialect)).toContain(" DOUBLE PRECISION\n");
    }
  });
});

describe("buildResultExport - a CREATE TABLE key only where the engine states one", () => {
  // No engine Studio bundles states a key the result cannot supply since Apache Cassandra's move into its provider
  // package, so the export writes none.
  test("does not add a PRIMARY KEY line for an engine that states no key", () => {
    const file = exportFile("sql-ddl", source({ dialect: "postgres" }));

    expect(file.content).not.toContain("PRIMARY KEY");
    expect(file.content).not.toContain("-- CQL requires");
  });
});

// Oracle's date and timestamp literals (D23: TO_DATE, TO_TIMESTAMP and FROM_TZ) are its provider package's own typed
// literal, which Studio's server calls (libredb-studio-plugins/providers/oracle/tests/unit/typed-literals.test.ts holds each form); no
// engine Studio bundles states column writers.

describe("buildResultExport: a cell whose literal depends on its declared type (#1386)", () => {
  // Each row below is the shape the value has after the trip through JSON that every
  // result takes to the browser, and the declared type is what the provider reports in
  // `columnTypes`. The literal is the one replayed into the engine's own copy of the table
  // on 2026-10-04.
  const insert = (dialect: Dialect, row: Record<string, unknown>, columnTypes: Record<string, string>) =>
    exportFile("sql-insert", source({ rows: [row], fields: Object.keys(row), dialect, columnTypes })).content;

  // PostgreSQL's typed literals (arrays, intervals, geometric types) are its provider package's own writer, which
  // Studio's server calls (libredb-studio-plugins/providers/postgres/tests/unit/typed-literals.test.ts holds each form).

  test("leaves an array in a jsonb column as the JSON document it is", () => {
    expect(insert("postgres", { a: [1, 2] }, { a: "jsonb" })).toContain(`VALUES ('[1,2]');`);
    expect(insert("postgres", { a: [1, 2] }, {})).toContain(`VALUES ('[1,2]');`);
  });

  // The MySQL date writer is left out until the provider reads the server's own date text
  // (#1388), since it would have to guess the connection's timezone.
  test("leaves a MySQL date to the generic writer", () => {
    expect(insert("mysql", { a: "2024-12-31T23:59:59.999Z" }, { a: "datetime" })).toContain(
      "VALUES ('2024-12-31T23:59:59.999Z');",
    );
  });

  test("still writes true and false where the dialect reads them", () => {
    expect(insert("postgres", { a: true }, { a: "boolean" })).toContain("VALUES (true);");
  });

  test("leaves a dialect with no typed form to the generic writer", () => {
    expect(insert("mysql", { a: [1, 2] }, { a: "integer[]" })).toContain(`VALUES ('[1,2]');`);
  });
});

describe("buildResultExport: DuckDB literals (#1386)", () => {
  // Each value is the shape the provider hands over after the trip through JSON, and each
  // literal replayed into the engine's own copy of the table on 2026-10-04.
  const insert = (dialect: Dialect, row: Record<string, unknown>, columnTypes: Record<string, string>) =>
    exportFile("sql-insert", source({ rows: [row], fields: Object.keys(row), dialect, columnTypes })).content;

  // An INTERVAL cell is written `INTERVAL '... months ... days ... microseconds'` by DuckDB's provider package's own
  // typed literal, which Studio's server asks before the composite forms
  // (libredb-studio-plugins/providers/duckdb/tests/unit/typed-literals.test.ts).
  test("writes a DuckDB MAP, STRUCT and list as DuckDB literals", () => {
    expect(
      insert(
        "duckdb",
        {
          a: [
            { key: "k", value: 1 },
            { key: "it's", value: 2 },
          ],
        },
        { a: "MAP(VARCHAR, INTEGER)" },
      ),
    ).toContain("VALUES (MAP {'k': 1, 'it''s': 2});");
    expect(insert("duckdb", { a: [] }, { a: "MAP(VARCHAR, INTEGER)" })).toContain("VALUES (MAP {});");
    expect(insert("duckdb", { a: { b: ["p"], a: "7" } }, { a: 'STRUCT("a" BIGINT, "b" VARCHAR[])' })).toContain(
      "VALUES ({'a': 7, 'b': ['p']});",
    );
    expect(insert("duckdb", { a: [[1, null], []] }, { a: "INTEGER[][]" })).toContain("VALUES ([[1, NULL], []]);");
    expect(insert("duckdb", { a: [1, 2, 3] }, { a: "INTEGER[3]" })).toContain("VALUES ([1, 2, 3]);");
  });

  test("leaves a quoted DuckDB scalar, which DuckDB reads back, to the generic writer", () => {
    expect(insert("duckdb", { a: "170141183460469231731687303715884105727" }, { a: "HUGEINT" })).toContain(
      "VALUES ('170141183460469231731687303715884105727');",
    );
  });

  test("keeps a DuckDB STRUCT, fixed array and nested list type in the DDL", () => {
    const ddl = exportFile(
      "sql-ddl",
      source({
        rows: [{ a: null, b: null, c: null }],
        fields: ["a", "b", "c"],
        dialect: "duckdb",
        columnTypes: { a: 'STRUCT("a" INTEGER, "b" VARCHAR[])', b: "INTEGER[3]", c: "MAP(INTEGER, VARCHAR[])" },
      }),
    ).content;

    expect(ddl).toContain('"a" STRUCT("a" INTEGER, "b" VARCHAR[])');
    expect(ddl).toContain('"b" INTEGER[3]');
    expect(ddl).toContain('"c" MAP(INTEGER, VARCHAR[])');
  });
});

describe("buildResultExport: a row with a cell the dialect has no literal for (#1386)", () => {
  // No legacy writer refuses a cell of its own since Apache Cassandra's move into its provider package, so a cell that
  // raises the refusal itself, read here by the DuckDB writer, stands for one (backlog PP393).
  const refusing = (what: string): number[] => {
    const cell = [7];
    Object.defineProperty(cell, 0, {
      get() {
        throw new UnwritableValue(what);
      },
    });
    return cell;
  };

  test("skips that row with a comment naming the column, and writes the others", () => {
    const content = exportFile(
      "sql-insert",
      source({
        rows: [{ t: [7] }, { t: refusing("a list that is not a list") }, { t: [8] }],
        fields: ["t"],
        dialect: "duckdb",
        columnTypes: { t: "INTEGER[]" },
      }),
    ).content;

    expect(content).toBe(
      [
        `INSERT INTO users ("t") VALUES ([7]);`,
        `-- Row 2 skipped: column "t" holds a list that is not a list, which duckdb has no literal for.`,
        `INSERT INTO users ("t") VALUES ([8]);`,
      ].join("\n"),
    );
  });

  test("cannot let a column name end the comment", () => {
    const content = exportFile(
      "sql-insert",
      source({
        rows: [{ "a\nDROP TABLE x; --\u2028": refusing("a value") }],
        fields: ["a\nDROP TABLE x; --\u2028"],
        dialect: "duckdb",
        columnTypes: { "a\nDROP TABLE x; --\u2028": "INTEGER[]" },
      }),
    ).content;

    expect(content.split("\n")).toHaveLength(1);
    expect(content).toBe(
      '-- Row 1 skipped: column "a\\nDROP TABLE x; --?" holds a value, which duckdb has no literal for.',
    );
  });

  // The comment cleans what a refusal names on its own, whatever writer raised it. No bundled writer names engine text
  // today, so a cell that raises the refusal itself, read here by the DuckDB writer, stands for the next writer that does.
  test("cannot let what any writer's refusal names end the comment", () => {
    const cell = [7];
    Object.defineProperty(cell, 0, {
      get() {
        throw new UnwritableValue("an element\nSELECT 2 AS injected; -- ");
      },
    });
    const content = exportFile(
      "sql-insert",
      source({ rows: [{ a: cell }], fields: ["a"], dialect: "duckdb", columnTypes: { a: "INTEGER[]" } }),
    ).content;

    expect(content.split("\n")).toHaveLength(1);
    expect(content).toBe(
      '-- Row 1 skipped: column "a" holds an element?SELECT 2 AS injected; --?, which duckdb has no literal for.',
    );
  });

  // A writer that names a declared type names the server's own text, kept verbatim in `columnTypes`, so a hostile or
  // impersonated endpoint chooses it; a cell that raises the refusal itself, read by the DuckDB writer, plants that text.
  const plantedType = (end: string) => {
    const cell = [7];
    Object.defineProperty(cell, 0, {
      get() {
        throw new UnwritableValue(`a value of type Mystery${end}SELECT 2 AS injected;${end}--`);
      },
    });
    return exportFile(
      "sql-insert",
      source({ rows: [{ c: cell }], fields: ["c"], dialect: "duckdb", columnTypes: { c: "INTEGER[]" } }),
    ).content;
  };

  test("cannot let a declared type end the comment", () => {
    const content = plantedType("\n");

    expect(content.split("\n")).toHaveLength(1);
    expect(content).toBe(
      '-- Row 1 skipped: column "c" holds a value of type Mystery?SELECT 2 AS injected;?--, which duckdb has no literal for.',
    );
  });

  // One engine's lexer ends a `--` comment at a form feed too (`--[^\n\f]*`), and other replaying clients at the rest.
  test.each<[string, string]>([
    ["a carriage return", "\r"],
    ["a carriage return and a line feed", "\r\n"],
    ["a form feed", "\f"],
    ["a vertical tab", "\v"],
    ["a NUL", "\0"],
    ["a next-line character", "\u0085"],
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
  ])("cannot let a declared type end the comment at %s", (_, end) => {
    expect(plantedType(end)).toMatch(
      /^-- Row 1 skipped: column "c" holds a value of type Mystery\?+SELECT [\x20-\x7e]*$/,
    );
  });
});

describe("buildResultExport: the table the producing query read (#1386)", () => {
  test("names the one table a SELECT reads, ahead of the tab's title", () => {
    const content = exportFile(
      "sql-insert",
      source({ tabName: "Query 1", query: "SELECT * FROM public.orders WHERE id > 1" }),
    ).content;

    expect(content).toContain("INSERT INTO public.orders (");
  });

  test("falls back to the tab's title for a join, a quoted name or no query", () => {
    const name = (query: string | undefined) =>
      exportFile("sql-insert", source({ tabName: "users", query })).content.split(" (")[0];

    expect(name("SELECT * FROM a JOIN b ON a.id = b.id")).toBe("INSERT INTO users");
    expect(name('SELECT * FROM "Order Items"')).toBe("INSERT INTO users");
    expect(name(undefined)).toBe("INSERT INTO users");
  });
});

describe("resultExportFileName", () => {
  test("names a file the user's own query produced after the result", () => {
    expect(resultExportFileName("csv")).toBe("query_result_export.csv");
  });

  // B34: a file carrying an agent run's rows must not be indistinguishable from one
  // the user ran, so the run it came from is in the name.
  test("names a run's own file after the run", () => {
    expect(resultExportFileName("json", "arun_7f3c")).toBe("agent_run_arun_7f3c_export.json");
  });

  test("keeps a run id out of the path and off the extension", () => {
    expect(resultExportFileName("csv", "../../etc/passwd")).toBe("agent_run_etc-passwd_export.csv");
    expect(resultExportFileName("csv", "run.2026/08")).toBe("agent_run_run-2026-08_export.csv");
  });

  test("still says the file came from a run when the id contributes nothing nameable", () => {
    // The attribution is the point; a run id made entirely of characters a file name
    // cannot carry leaves the attribution and drops the id.
    expect(resultExportFileName("csv", "///")).toBe("agent_run_export.csv");
  });

  test("caps how much of a run id reaches the name", () => {
    const name = resultExportFileName("csv", "r".repeat(200));
    expect(name).toBe(`agent_run_${"r".repeat(64)}_export.csv`);
  });
});

describe("buildResultExport — markdown and html", () => {
  test("writes a Markdown table with the shared mime type and extension", () => {
    const file = exportFile("markdown", source());
    expect(file.content).toBe("| id | name |\n| --- | --- |\n| 1 | Ada |");
    expect(file.mimeType).toBe("text/markdown;charset=utf-8");
    expect(file.extension).toBe("md");
  });

  test("writes an HTML table with the shared mime type and extension", () => {
    const file = exportFile("html", source());
    expect(file.content).toContain("<tr><th>id</th><th>name</th></tr>");
    expect(file.content).toContain("<tr><td>1</td><td>Ada</td></tr>");
    expect(file.mimeType).toBe("text/html;charset=utf-8");
    expect(file.extension).toBe("html");
  });

  test("ignores the dialect for the two text formats, which name no engine", () => {
    const markdown = exportFile("markdown", source({ dialect: "db2" }));
    const html = exportFile("html", source({ dialect: "mysql" }));
    expect(markdown.content).toBe("| id | name |\n| --- | --- |\n| 1 | Ada |");
    expect(html.content).toContain("<tr><td>1</td><td>Ada</td></tr>");
  });

  test("returns text content, never a binary blob", () => {
    expect(typeof exportFile("markdown", source()).content).toBe("string");
    expect(typeof exportFile("html", source()).content).toBe("string");
  });
});

describe("buildResultExport: an engine's SQL writing from its catalog entry (#2677)", () => {
  /** A planted package engine of the browser's catalog, its id generated at run time, stating no SQL writing if `none`. */
  const plantedEngine = (none = false): ClientEngine => {
    const id = plantedEngineId();
    const edits = none
      ? {
          [id]: (engine: object) => {
            delete (engine as Record<string, unknown>).sqlWriting;
            delete (engine as Record<string, unknown>).migrationDdl;
          },
        }
      : {};
    const engine = plantedClientCatalog([id], [], edits).client.engines.find((candidate) => candidate.id === id);
    if (engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
    return engine;
  };
  const row = { rows: [{ id: 1, name: "it's" }], fields: ["id", "name"] };
  const content = (format: ResultExportFormat, over: Partial<ResultExportSource> & { dialect?: Dialect }) =>
    exportFile(format, source({ ...row, ...over })).content;

  test("a provider package engine's results export writes every format from its entry's SQL writing", () => {
    const engine = plantedEngine();
    for (const format of ["markdown", "html", "json", "csv"] as const) {
      expect([format, content(format, { engine })]).toEqual([format, content(format, { dialect: "postgres" })]);
    }
    expect(content("sql-insert", { engine })).toBe(`INSERT INTO users ("id", "name") VALUES (1, 'it''s');`);
    expect(content("sql-ddl", { engine })).toBe(`CREATE TABLE users (\n  "id" BIGINT,\n  "name" TEXT\n);`);
    const cells = { rows: [{ b: Uint8Array.from([0xde, 0xad]), f: Number.NaN }], fields: ["b", "f"], engine };
    expect(exportFile("sql-insert", source(cells)).content).toBe(
      `INSERT INTO users ("b", "f") VALUES (X'dead', NULL);`,
    );
  });

  /** A planted package engine whose export writes NaN and the infinities as literals marked at run time. */
  const nonFiniteEngine = () => {
    const id = plantedEngineId();
    const mark = randomUUID().replaceAll("-", "").slice(0, 12);
    const literals = { NaN: `nan_${mark}`, Infinity: `inf_${mark}`, "-Infinity": `ninf_${mark}` };
    const edit = (engine: object) => {
      withSqlWritingFacts(engine).export.nonFinite = literals;
    };
    const engine = plantedClientCatalog([id], [], { [id]: edit }).client.engines.find(
      (candidate) => candidate.id === id,
    );
    if (engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
    return { engine, literals };
  };

  // Over HTTP the server sends the words as strings, which are floats only where the
  // column was declared one; a text column may hold the word itself.
  test("writes a non-finite word as a float only in a column declared as a float", () => {
    const { engine, literals } = nonFiniteEngine();
    const file = exportFile(
      "sql-insert",
      source({
        rows: [{ f: "Infinity", d: "-Infinity", r: "NaN", t: "Infinity" }],
        fields: ["f", "d", "r", "t"],
        engine,
        columnTypes: { f: "REAL", d: " double precision ", r: "FLOAT", t: "TEXT" },
      }),
    );

    expect(file.content).toContain(
      `VALUES (${literals.Infinity}, ${literals["-Infinity"]}, ${literals.NaN}, 'Infinity');`,
    );
  });

  test("leaves a word in a column whose declared type is not a string as text", () => {
    const { engine } = nonFiniteEngine();
    const file = exportFile(
      "sql-insert",
      source({
        rows: [{ f: "NaN" }],
        fields: ["f"],
        engine,
        columnTypes: { f: 7 } as unknown as Record<string, string>,
      }),
    );

    expect(file.content).toContain("VALUES ('NaN');");
  });

  test("a package engine's SQL export names its table from its statement where its entry serves its grammar, and from the tab where it serves none", () => {
    const reviewed = plantedSqlEngine().engine;
    const unreviewed = plantedSqlEngine({ reviewed: false }).engine;
    expect([reviewed.sqlText === null, unreviewed.sqlText]).toEqual([false, null]);
    const query = "SELECT id FROM orders";
    const table = (over: Partial<ResultExportSource> & { dialect?: Dialect }) =>
      exportFile("sql-insert", source({ ...row, query, ...over })).content.split(" (")[0];
    expect(table({ tabName: "audit", dialect: "postgres" })).toBe("INSERT INTO orders");
    expect(table({ tabName: "audit", engine: reviewed })).toBe("INSERT INTO orders");
    expect(table({ tabName: "audit", engine: unreviewed })).toBe("INSERT INTO audit");
    expect(table({ tabName: "Query 1", engine: unreviewed })).toBe(`INSERT INTO ${FALLBACK_TABLE_NAME}`);
    expect(table({ tabName: "audit", dialect: undefined })).toBe("INSERT INTO orders");
  });

  test("an engine whose entry states no SQL writing writes every format but SQL, and refuses the SQL forms by name", () => {
    const engine = plantedEngine(true);
    expect(engine.client.sqlWriting).toBeNull();
    for (const format of ["markdown", "html", "json", "csv"] as const) {
      expect([format, content(format, { engine })]).toEqual([format, content(format, { dialect: "postgres" })]);
    }
    // No column is numeric for an engine stating no type vocabulary, so the formula guard holds on every cell.
    const infinity = { rows: [{ f: "-Infinity" }], fields: ["f"], columnTypes: { f: "FLOAT" } };
    expect(content("csv", { ...infinity, engine })).toBe(`f\n"'-Infinity"`);
    expect(content("csv", { ...infinity, dialect: "postgres" })).toBe("f\n-Infinity");
    const marker = randomUUID();
    for (const format of ["sql-insert", "sql-ddl"] as const) {
      for (const over of [{ rows: [{ id: 1, name: marker }] }, { rows: [], fields: [] }]) {
        let raised: unknown;
        try {
          exportFile(format, source({ ...row, ...over, engine }));
        } catch (error) {
          raised = error;
        }
        expect(raised).toBeInstanceOf(SqlExportRefusedError);
        expect([format, (raised as Error).message, (raised as Error).name]).toEqual([
          format,
          SQL_EXPORT_REFUSED_SENTENCE,
          "SqlExportRefusedError",
        ]);
      }
    }
  });
});

describe("a CREATE TABLE export's key", () => {
  test("Apache Cassandra's CREATE TABLE export keys its first column as a placeholder, under the note saying so", () => {
    // The golden's ddl lines at a3e79b594 (tests/unit/db/sql-writing/golden/cassandra.txt): CQL refuses a CREATE TABLE
    // with no PRIMARY KEY, so the legacy writer keyed the first column and said why above the statement.
    const file = exportFile(
      "sql-ddl",
      source({ dialect: "cassandra", rows: [{ id: 1, name: "Ada" }], columnTypes: { id: "int", name: "text" } }),
    );
    expect(file.content).toBe(
      "-- CQL requires exactly one PRIMARY KEY per table, and a result set carries no key of\n" +
        "-- its own. This export chose the first column as a placeholder: confirm it is unique\n" +
        "-- per row before running this statement.\n" +
        'CREATE TABLE users (\n  "id" int,\n  "name" text,\n  PRIMARY KEY ("id")\n);',
    );
  });
});

describe("buildSqlExport: an export fact an engine states, and its none", () => {
  /** The SQL writing facts `directory`'s package declares for `id`, in the form its manifest states them. */
  const declared = (directory: string, id: string) =>
    committedPackageEngineDeclaration(directory, id).sqlWriting as unknown as SqlWritingFacts;
  /** The text `format` exports of `rows` under `columnTypes`, written by the row composed from `entry`. */
  const exported = (
    format: "sql-insert" | "sql-ddl",
    entry: SqlWritingEntry,
    rows: readonly Record<string, unknown>[],
    columnTypes: Record<string, string>,
    own: Parameters<typeof composeSqlWriting>[2] = {},
  ) =>
    buildSqlExport(
      format,
      { rows, fields: Object.keys(columnTypes), tabName: "t", engine: undefined, columnTypes },
      composeSqlWriting("probe", entry, own),
    ).content;

  test("a declared type the engine states stands alone is declared as it is, and one where it states none is re-spelled from its family", () => {
    // Both readings of `export.standsAlone` on MySQL's writing: stated, a bare text and year name declare themselves;
    // at its none, an empty list, Studio re-spells each from its family, which the engine accepts as another type.
    const mysql = declared("provider-mysql", "mysql");
    const rows = [{ t: "x", y: 2026 }];
    const columnTypes = { t: "mediumtext", y: "year" };
    expect(exported("sql-ddl", mysql, rows, columnTypes)).toBe("CREATE TABLE t (\n  `t` mediumtext,\n  `y` year\n);");
    expect(exported("sql-ddl", { ...mysql, export: { ...mysql.export, standsAlone: [] } }, rows, columnTypes)).toBe(
      "CREATE TABLE t (\n  `t` TEXT,\n  `y` BIGINT\n);",
    );
  });

  test("a bare type name the engine states a spelling for is declared in that spelling, and one where it states none is declared bare", () => {
    // Both readings of `export.bareSpelling` on MySQL's writing: stated, a bare `datetime` and `bit` are declared at the
    // width the driver hands back; at its none, an empty list, `datetime` is re-spelled from its family and `bit` kept,
    // each a bare name the engine narrows below the value its driver hands back.
    const mysql = declared("provider-mysql", "mysql");
    const rows = [{ d: "2026-12-07 10:00:00.123456", b: 1 }];
    const columnTypes = { d: "datetime", b: "bit" };
    expect(exported("sql-ddl", mysql, rows, columnTypes)).toBe(
      "CREATE TABLE t (\n  `d` datetime(6),\n  `b` bit(64)\n);",
    );
    expect(exported("sql-ddl", { ...mysql, export: { ...mysql.export, bareSpelling: [] } }, rows, columnTypes)).toBe(
      "CREATE TABLE t (\n  `d` DATETIME,\n  `b` bit\n);",
    );
  });

  test("a cell the engine's typed literal writes is written by it, and one where it states none is written by the generic writer", () => {
    // Both readings of `export.typedLiteral` on the record LibreDB stated before it took Studio's standard SQL writing
    // by name (the SQL writing facts fixture), the function the package names handed as Studio's server hands it:
    // named, the cell of its declared type is written as the engine reads that type; at its none, null, the generic
    // writer quotes it as text.
    const libredb = sqlWritingFacts();
    const marker = randomUUID();
    const rows = [{ tag: marker }];
    const columnTypes = { tag: "TAG" };
    const acmeTyped = (value: unknown, type: string | undefined) => (type === "TAG" ? `TAG '${String(value)}'` : null);
    expect(
      exported(
        "sql-insert",
        { ...libredb, export: { ...libredb.export, typedLiteral: "acmeTyped" } },
        rows,
        columnTypes,
        { typedLiteral: acmeTyped } as Parameters<typeof composeSqlWriting>[2],
      ),
    ).toBe(`INSERT INTO t ("tag") VALUES (TAG '${marker}');`);
    expect(exported("sql-insert", libredb, rows, columnTypes)).toBe(`INSERT INTO t ("tag") VALUES ('${marker}');`);
  });
});
