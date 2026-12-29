import "../setup";
import { describe, test, expect } from "bun:test";
import {
  parseCSV,
  parseJSON,
  inferSqlType,
  escapeSQL,
  generateImportSQL,
  IMPORT_NO_TARGET,
  importNameRefusal,
  importRefusal,
  offersNewTableImport,
  type ImportTarget,
  type ParsedData,
} from "@/components/DataImportModal";
import type { ProviderCapabilities } from "@/lib/db/types";
import { sqlWritingOf } from "@/lib/db/sql-writing";
import { NO_CONNECTION_SQL_WRITING } from "@/lib/db/sql-writing/no-connection";
import { TEST_CREATE_TABLE_SPEC } from "../helpers/mock-provider";
import { generatorEngine } from "../helpers/generator-engine";
import { plantedSqlEngine, withBacktickSqlWriting } from "../helpers/planted-sql-engine";

/**
 * A planted SQL package engine whose names are backticked and whose literals escape a backslash, and the quoting its
 * record declares, which a package engine's names are quoted by.
 */
const PLANTED_BACKTICK = plantedSqlEngine({ edit: withBacktickSqlWriting });
const BACKTICK = PLANTED_BACKTICK.engine;
const BACKTICK_QUOTING = PLANTED_BACKTICK.capabilities.identifierQuoting;
import { publishedClientCatalog, publishedEngine, publishedServerCatalog } from "../helpers/planted-client-catalog";
import { splitStatements } from "@/lib/sql/statement-splitter";
import { nameReadsBack, quoteIdentifier, quoteMappedName } from "@/lib/query-generators";

/** PostgreSQL's engine as the browser's catalog serves it from its provider package (#3177). */
const POSTGRES = (() => {
  const engine = publishedClientCatalog().engines.find(({ id }) => id === "postgres");
  if (engine === undefined) throw new Error("the published catalog serves no PostgreSQL");
  return engine;
})();

/** The engine of a case: PostgreSQL's served one, or the bundled engine the case names. */
const engineOf = (type: "postgres" | "mysql") => (type === "postgres" ? POSTGRES : generatorEngine(type));

// ---------------------------------------------------------------------------
// parseCSV
// ---------------------------------------------------------------------------

describe("parseCSV", () => {
  test.each([";", "\t"] as const)(
    "parses the chosen delimiter with quoted separators and decimal commas (%s)",
    (delimiter) => {
      const text = `name${delimiter}amount\r\n"Snow${delimiter}""quote"""${delimiter}1,5\r\n`;
      expect(parseCSV(text, true, delimiter)).toEqual({
        headers: ["name", "amount"],
        rows: [[`Snow${delimiter}"quote"`, "1,5"]],
        totalRows: 1,
      });
      expect(parseCSV(`Alice${delimiter}30`, false, delimiter)).toEqual({
        headers: ["column_1", "column_2"],
        rows: [["Alice", "30"]],
        totalRows: 1,
      });
    },
  );
  test("parses simple CSV", () => {
    const result = parseCSV("name,age\nAlice,30\nBob,25");
    expect(result.headers).toEqual(["name", "age"]);
    expect(result.rows).toEqual([
      ["Alice", "30"],
      ["Bob", "25"],
    ]);
    expect(result.totalRows).toBe(2);
  });

  test("returns empty for empty input", () => {
    const result = parseCSV("");
    expect(result.headers).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(0);
  });

  test("preserves every row and generates column names for headerless CSV", () => {
    expect(parseCSV("Alice,30\r\n\r\nBob,25\r\n", false)).toEqual({
      headers: ["column_1", "column_2"],
      rows: [
        ["Alice", "30"],
        ["Bob", "25"],
      ],
      totalRows: 2,
    });
  });

  test("preserves a single headerless row with quoted and empty fields", () => {
    expect(parseCSV('"Alice, Smith","She said ""hi""",,Alice', false)).toEqual({
      headers: ["column_1", "column_2", "column_3", "column_4"],
      rows: [["Alice, Smith", 'She said "hi"', "", "Alice"]],
      totalRows: 1,
    });
  });

  test("returns empty data for a blank headerless CSV", () => {
    expect(parseCSV(" \r\n\r\n", false)).toEqual({ headers: [], rows: [], totalRows: 0 });
  });

  test("returns empty for whitespace-only input", () => {
    const result = parseCSV("  \n  \n  ");
    expect(result.headers).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(0);
  });

  test("handles headers-only CSV", () => {
    const result = parseCSV("name,age,email");
    expect(result.headers).toEqual(["name", "age", "email"]);
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(0);
  });

  test("handles quoted fields", () => {
    const result = parseCSV('name,bio\nAlice,"Hello, World"\nBob,"Line1"');
    expect(result.headers).toEqual(["name", "bio"]);
    expect(result.rows[0]).toEqual(["Alice", "Hello, World"]);
    expect(result.rows[1]).toEqual(["Bob", "Line1"]);
  });

  test("handles escaped quotes (double-quote)", () => {
    const result = parseCSV('name,quote\nAlice,"She said ""hello"""\nBob,simple');
    expect(result.rows[0][1]).toBe('She said "hello"');
    expect(result.rows[1][1]).toBe("simple");
  });

  test("handles CRLF line endings", () => {
    const result = parseCSV("a,b\r\n1,2\r\n3,4");
    expect(result.headers).toEqual(["a", "b"]);
    expect(result.rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  test("trims values", () => {
    const result = parseCSV("name , age \n Alice , 30 ");
    expect(result.headers).toEqual(["name", "age"]);
    expect(result.rows[0]).toEqual(["Alice", "30"]);
  });

  test("skips blank lines", () => {
    const result = parseCSV("a,b\n1,2\n\n3,4\n");
    expect(result.rows.length).toBe(2);
    expect(result.totalRows).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// parseJSON
// ---------------------------------------------------------------------------

describe("parseJSON", () => {
  test("parses array of objects", () => {
    const result = parseJSON('[{"name":"Alice","age":30},{"name":"Bob","age":25}]');
    expect(result.headers).toEqual(["name", "age"]);
    expect(result.rows).toEqual([
      ["Alice", "30"],
      ["Bob", "25"],
    ]);
    expect(result.totalRows).toBe(2);
  });

  test("parses single object (wraps in array)", () => {
    const result = parseJSON('{"name":"Alice","age":30}');
    expect(result.headers).toEqual(["name", "age"]);
    expect(result.rows).toEqual([["Alice", "30"]]);
    expect(result.totalRows).toBe(1);
  });

  test("returns empty for empty array", () => {
    const result = parseJSON("[]");
    expect(result.headers).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(0);
  });

  test("handles null/undefined values as empty string", () => {
    const result = parseJSON('[{"a":null,"b":"hello"},{"a":"world","b":null}]');
    expect(result.rows[0]).toEqual(["", "hello"]);
    expect(result.rows[1]).toEqual(["world", ""]);
  });

  test("handles nested objects by serializing to JSON", () => {
    const result = parseJSON('[{"name":"Alice","meta":{"role":"admin"}}]');
    expect(result.rows[0][0]).toBe("Alice");
    expect(result.rows[0][1]).toBe('{"role":"admin"}');
  });

  test("handles arrays as values by serializing", () => {
    const result = parseJSON('[{"tags":["a","b"]}]');
    expect(result.rows[0][0]).toBe('["a","b"]');
  });

  test("unions headers from all objects", () => {
    const result = parseJSON('[{"a":1},{"b":2},{"a":3,"c":4}]');
    expect(result.headers).toContain("a");
    expect(result.headers).toContain("b");
    expect(result.headers).toContain("c");
    // Missing fields become empty string
    expect(result.rows[0]).toEqual(["1", "", ""]);
    expect(result.rows[1]).toEqual(["", "2", ""]);
  });

  test("handles boolean values", () => {
    const result = parseJSON('[{"active":true,"deleted":false}]');
    expect(result.rows[0]).toEqual(["true", "false"]);
  });

  test("throws on invalid JSON", () => {
    expect(() => parseJSON("not json")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// inferSqlType
// ---------------------------------------------------------------------------

describe("inferSqlType", () => {
  test("returns INTEGER for all integer values", () => {
    expect(inferSqlType(["1", "2", "100", "-5"])).toBe("INTEGER");
  });

  test("returns NUMERIC for decimal values", () => {
    expect(inferSqlType(["1.5", "2.3", "-0.1"])).toBe("NUMERIC");
  });

  test("returns NUMERIC for mixed integer and decimal", () => {
    expect(inferSqlType(["1", "2.5", "3"])).toBe("NUMERIC");
  });

  test("returns BOOLEAN for boolean-like values", () => {
    expect(inferSqlType(["true", "false", "TRUE", "FALSE"])).toBe("BOOLEAN");
    expect(inferSqlType(["0", "1"])).toBe("INTEGER"); // 0,1 are integers first
  });

  test("returns TEXT for string values", () => {
    expect(inferSqlType(["hello", "world"])).toBe("TEXT");
  });

  test("returns TEXT for mixed types", () => {
    expect(inferSqlType(["1", "hello", "3"])).toBe("TEXT");
  });

  test("returns TEXT for all empty values", () => {
    expect(inferSqlType(["", "", ""])).toBe("TEXT");
  });

  test("returns TEXT for empty array", () => {
    expect(inferSqlType([])).toBe("TEXT");
  });

  test("ignores empty strings when inferring type", () => {
    expect(inferSqlType(["1", "", "2", ""])).toBe("INTEGER");
  });
});

// ---------------------------------------------------------------------------
// escapeSQL
// ---------------------------------------------------------------------------

describe("escapeSQL", () => {
  test("quotes under no writing it was not handed: the writing is a required argument", () => {
    // @ts-expect-error the writing has no default, so no caller quotes a cell under a writing it did not choose
    expect(() => escapeSQL("hello")).toThrow();
  });

  test("wraps string in single quotes", () => {
    expect(escapeSQL("hello", NO_CONNECTION_SQL_WRITING)).toBe("'hello'");
  });

  test("escapes single quotes", () => {
    expect(escapeSQL("it's", NO_CONNECTION_SQL_WRITING)).toBe("'it''s'");
  });

  test("escapes multiple single quotes", () => {
    expect(escapeSQL("it's a 'test'", NO_CONNECTION_SQL_WRITING)).toBe("'it''s a ''test'''");
  });

  test("doubles a backslash for a dialect that reads it as an escape", () => {
    const backtick = sqlWritingOf(BACKTICK);
    if (backtick === null) throw new Error("the planted engine serves no SQL writing");
    expect(escapeSQL("a\\b", backtick)).toBe("'a\\\\b'");
    expect(escapeSQL("a\\b", NO_CONNECTION_SQL_WRITING)).toBe("'a\\b'");
  });

  test("returns NULL for empty string", () => {
    expect(escapeSQL("", NO_CONNECTION_SQL_WRITING)).toBe("NULL");
  });

  test('returns NULL for "null"', () => {
    expect(escapeSQL("null", NO_CONNECTION_SQL_WRITING)).toBe("NULL");
  });

  test('returns NULL for "NULL"', () => {
    expect(escapeSQL("NULL", NO_CONNECTION_SQL_WRITING)).toBe("NULL");
  });
});

// ---------------------------------------------------------------------------
// generateImportSQL
// ---------------------------------------------------------------------------

describe("generateImportSQL", () => {
  /** An existing object at a one-segment address, which is what these cases are about. */
  const existing = (name: string): ImportTarget => ({ kind: "existing", path: [name] });

  const sampleData: ParsedData = {
    headers: ["name", "age", "active"],
    rows: [
      ["Alice", "30", "true"],
      ["Bob", "25", "false"],
    ],
    totalRows: 2,
  };

  // The generated statements are handed straight to `onImport`, which executes
  // them, so a cell of an imported file is a value that becomes SQL. On a
  // backslash-escaping dialect a cell ending in `\` would escape the closing quote
  // and the rest of the row would be read as statement text (#290).
  // The target is an ADDRESS and the statement qualifies it per segment for the connected
  // dialect, which is what keeps an import off the namesake in another container (#789).
  test("qualifies and quotes the target for the connected dialect", () => {
    const backtick = {
      queryLanguage: "sql",
      defaultPort: 3306,
      identifierQuoting: BACKTICK_QUOTING,
      createTable: TEST_CREATE_TABLE_SPEC,
    } as unknown as ProviderCapabilities;
    const target: ImportTarget = { kind: "existing", path: ["shop", "dbo", "order details"] };
    const sql = generateImportSQL(sampleData, target, { name: "name" }, BACKTICK, backtick);
    expect(sql).toContain("INSERT INTO shop.dbo.`order details`");
  });

  test("with no declaration yet the target is still the dotted address, never the label", () => {
    const target: ImportTarget = { kind: "existing", path: ["shop", "dbo", "customers"] };
    const sql = generateImportSQL(sampleData, target, { name: "name" });
    expect(sql).toContain("INSERT INTO shop.dbo.customers");
  });

  test("refuses every target on an engine that declares nothing an import could write into (#786)", () => {
    // Shaped as Db2's declarations were when #786 found it, on PostgreSQL's dialect since Db2's and DuckDB's moves into
    // their packages.
    const noWritableKind = {
      queryLanguage: "sql",
      objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
    } as unknown as ProviderCapabilities;
    expect(() =>
      generateImportSQL(
        sampleData,
        { kind: "existing", path: ["APP", "ORDERS"] },
        {},
        generatorEngine("postgres"),
        noWritableKind,
      ),
    ).toThrow(IMPORT_NO_TARGET);
    expect(() =>
      generateImportSQL(sampleData, { kind: "new", name: "T" }, {}, generatorEngine("postgres"), noWritableKind),
    ).toThrow(IMPORT_NO_TARGET);
    expect(importRefusal(noWritableKind)).toBe(IMPORT_NO_TARGET);
    expect(importRefusal(undefined)).toBeNull();
  });

  // D4: "This connection takes no imported data" read, on Databend, as the engine refusing data, while an INSERT typed
  // in the editor ran there. What has no target is Studio's import, and the sentence says that.
  test("the refusal names Studio's import as what has no target, never the engine as taking no data", () => {
    expect(IMPORT_NO_TARGET.startsWith("Studio's import has no target on this connection:")).toBe(true);
    expect(IMPORT_NO_TARGET).toContain("no existing table here to write into");
    expect(IMPORT_NO_TARGET).toContain("cannot create one");
    expect(IMPORT_NO_TARGET).not.toContain("takes no imported data");
  });

  test("refuses a new table where the engine declares no create-table, and keeps existing targets (#786)", () => {
    const writableNoCreate = {
      queryLanguage: "sql",
      objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
    } as unknown as ProviderCapabilities;
    expect(() =>
      generateImportSQL(sampleData, { kind: "new", name: "T" }, {}, generatorEngine("postgres"), writableNoCreate),
    ).toThrow("declares no create-table");
    expect(
      generateImportSQL(
        sampleData,
        { kind: "existing", path: ["T"] },
        { name: "name" },
        generatorEngine("postgres"),
        writableNoCreate,
      ),
    ).toContain("INSERT INTO");
    expect(importRefusal(writableNoCreate)).toBeNull();
    expect(offersNewTableImport(writableNoCreate)).toBe(false);
    expect(offersNewTableImport(undefined)).toBe(true);
  });

  /**
   * A header is whatever the file says, and a lowercase reserved word passes the bare-name test,
   * so `CREATE TABLE imp_csv (..., when TEXT)` was a syntax error on PostgreSQL 18.6 (#1396).
   * Both statements quote every name of the table they create, the same way.
   */
  describe("a new table's names are quoted in both statements (#1396)", () => {
    const reserved: ParsedData = {
      headers: ["when", "Order Date", "user"],
      rows: [["2026-10-03", "2026-10-04", "ana"]],
      totalRows: 1,
    };
    const mapping = { when: "when", "Order Date": "Order Date", user: "user" };
    const cases: Array<[string, ProviderCapabilities, string, string, "postgres" | "backtick"]> = [
      [
        "PostgreSQL",
        {
          queryLanguage: "sql",
          defaultPort: 5432,
          createTable: TEST_CREATE_TABLE_SPEC,
        } as unknown as ProviderCapabilities,
        'CREATE TABLE "imp_csv" (\n  "when" TEXT,\n  "Order Date" TEXT,\n  "user" TEXT\n);',
        'INSERT INTO "imp_csv" ("when", "Order Date", "user")',
        "postgres",
      ],
      [
        "a backtick engine",
        {
          queryLanguage: "sql",
          defaultPort: 3306,
          identifierQuoting: BACKTICK_QUOTING,
          createTable: TEST_CREATE_TABLE_SPEC,
        } as unknown as ProviderCapabilities,
        "CREATE TABLE `imp_csv` (\n  `when` TEXT,\n  `Order Date` TEXT,\n  `user` TEXT\n);",
        "INSERT INTO `imp_csv` (`when`, `Order Date`, `user`)",
        "backtick",
      ],
    ];
    for (const [engine, capabilities, create, insert, type] of cases) {
      test(engine, () => {
        const sql = generateImportSQL(
          reserved,
          { kind: "new", name: "imp_csv" },
          mapping,
          type === "backtick" ? BACKTICK : generatorEngine(type),
          capabilities,
        );
        expect(sql).toContain(create);
        expect(sql).toContain(insert);
      });
    }

    test("quotes by the dialect it is handed, never the port its declaration names", () => {
      const declaring = (defaultPort: number) =>
        ({ queryLanguage: "sql", defaultPort, createTable: TEST_CREATE_TABLE_SPEC }) as unknown as ProviderCapabilities;
      const target = { kind: "new", name: "imp_csv" } as const;
      expect(
        generateImportSQL(reserved, target, mapping, BACKTICK, {
          ...declaring(5432),
          identifierQuoting: BACKTICK_QUOTING,
        }),
      ).toContain("CREATE TABLE `imp_csv`");
      expect(generateImportSQL(reserved, target, mapping, generatorEngine("postgres"), declaring(3306))).toContain(
        'CREATE TABLE "imp_csv"',
      );
    });

    test("a dotted name is a table in a container", () => {
      const pg = {
        queryLanguage: "sql",
        defaultPort: 5432,
        createTable: TEST_CREATE_TABLE_SPEC,
      } as unknown as ProviderCapabilities;
      const sql = generateImportSQL(reserved, { kind: "new", name: "sales.imp" }, mapping, undefined, pg);
      expect(sql).toContain('CREATE TABLE "sales"."imp"');
    });

    test("an existing table's columns keep the mapping's spelling", () => {
      const pg = {
        queryLanguage: "sql",
        defaultPort: 5432,
        createTable: TEST_CREATE_TABLE_SPEC,
      } as unknown as ProviderCapabilities;
      const sql = generateImportSQL(sampleData, existing("users"), { name: "Name" }, undefined, pg);
      expect(sql).toContain("INSERT INTO users (Name, age, active)");
    });
  });

  test("with no declaration yet a new table name that needs quoting writes no statement", () => {
    expect(() => generateImportSQL(sampleData, { kind: "new", name: "my table" }, { name: "name" })).toThrow(
      'Studio cannot write the new table name "my table"',
    );
  });

  test("escapes an imported cell for the dialect it will run on", () => {
    const withBackslash: ParsedData = {
      headers: ["path"],
      rows: [["C:\\Users\\'; DROP TABLE users; --"]],
      totalRows: 1,
    };

    const sql = generateImportSQL(withBackslash, existing("files"), {}, BACKTICK);

    expect(sql).toContain("('C:\\\\Users\\\\''; DROP TABLE users; --')");
  });

  // The column type is inferred from the first 100 rows only, and every value it
  // typed as numeric used to be written into the statement verbatim. Row 101 is
  // outside that sample, so it could carry anything — and these statements are
  // executed by `onImport` (PR #304 review).
  test("quotes a value that does not match the type inferred from the sample", () => {
    const rows = Array.from({ length: 100 }, (_, i) => [String(i)]);
    rows.push(["0); DELETE FROM users; -- "]);
    const beyondTheSample: ParsedData = { headers: ["amount"], rows, totalRows: 101 };

    const sql = generateImportSQL(beyondTheSample, existing("orders"), {});

    expect(sql).toContain("('0); DELETE FROM users; -- ')");
    expect(sql).not.toContain("(0); DELETE FROM users; -- )");
  });

  test("quotes a value the sample typed as boolean but that is not one", () => {
    // Not an injection — the old code answered FALSE for anything unrecognized,
    // which silently wrote the wrong value rather than letting the engine object.
    const rows = Array.from({ length: 100 }, () => ["true"]);
    rows.push(["maybe"]);
    const beyondTheSample: ParsedData = { headers: ["active"], rows, totalRows: 101 };

    const sql = generateImportSQL(beyondTheSample, existing("flags"), {});

    expect(sql).toContain("('maybe')");
  });

  test("still writes a matching numeric value unquoted", () => {
    const numeric: ParsedData = {
      headers: ["amount", "ratio", "active"],
      rows: [["42", "1.5", "true"]],
      totalRows: 1,
    };

    expect(generateImportSQL(numeric, existing("orders"), {})).toContain("(42, 1.5, TRUE)");
  });

  test("emits the standard form when no dialect is known", () => {
    const withBackslash: ParsedData = {
      headers: ["path"],
      rows: [["C:\\Users"]],
      totalRows: 1,
    };

    expect(generateImportSQL(withBackslash, existing("files"), {})).toContain("('C:\\Users')");
  });

  test("returns empty for null parsedData", () => {
    expect(generateImportSQL(null, existing("users"), {})).toBe("");
  });

  test("returns empty when nothing is selected", () => {
    expect(generateImportSQL(sampleData, null, {})).toBe("");
  });

  test("generates INSERT into existing table", () => {
    const sql = generateImportSQL(sampleData, existing("users"), { name: "name", age: "age", active: "active" });
    expect(sql).toContain("INSERT INTO users");
    expect(sql).toContain("name, age, active");
    expect(sql).not.toContain("CREATE TABLE");
  });

  test("generates CREATE TABLE + INSERT for new table", () => {
    const sql = generateImportSQL(
      sampleData,
      { kind: "new", name: "my_table" },
      { name: "name", age: "age", active: "active" },
    );
    expect(sql).toContain("CREATE TABLE my_table");
    expect(sql).toContain("INSERT INTO my_table");
  });

  test('uses "imported_data" as default new table name', () => {
    const sql = generateImportSQL(
      sampleData,
      { kind: "new", name: "" },
      { name: "name", age: "age", active: "active" },
    );
    expect(sql).toContain("CREATE TABLE imported_data");
    expect(sql).toContain("INSERT INTO imported_data");
  });

  test("infers column types in CREATE TABLE", () => {
    const sql = generateImportSQL(
      sampleData,
      { kind: "new", name: "test" },
      { name: "name", age: "age", active: "active" },
    );
    // name is TEXT, age is INTEGER, active is BOOLEAN
    expect(sql).toContain("name TEXT");
    expect(sql).toContain("age INTEGER");
    expect(sql).toContain("active BOOLEAN");
  });

  test("uses column mapping for names", () => {
    const sql = generateImportSQL(sampleData, existing("users"), {
      name: "full_name",
      age: "user_age",
      active: "is_active",
    });
    expect(sql).toContain("full_name, user_age, is_active");
  });

  test("uses column mapping in CREATE TABLE", () => {
    const sql = generateImportSQL(
      sampleData,
      { kind: "new", name: "test" },
      {
        name: "full_name",
        age: "user_age",
        active: "is_active",
      },
    );
    expect(sql).toContain("full_name TEXT");
    expect(sql).toContain("user_age INTEGER");
  });

  test("formats boolean values as TRUE/FALSE", () => {
    const sql = generateImportSQL(sampleData, existing("users"), { name: "name", age: "age", active: "active" });
    expect(sql).toContain("TRUE");
    expect(sql).toContain("FALSE");
  });

  test("outputs numeric values unquoted", () => {
    const sql = generateImportSQL(sampleData, existing("users"), { name: "name", age: "age", active: "active" });
    // age values should be unquoted: 30, 25
    expect(sql).toMatch(/\b30\b/);
    expect(sql).toMatch(/\b25\b/);
  });

  test("escapes text values in INSERT", () => {
    const data: ParsedData = {
      headers: ["name"],
      rows: [["O'Brien"]],
      totalRows: 1,
    };
    const sql = generateImportSQL(data, existing("users"), { name: "name" });
    expect(sql).toContain("'O''Brien'");
  });

  test("handles NULL values", () => {
    const data: ParsedData = {
      headers: ["name", "bio"],
      rows: [
        ["Alice", ""],
        ["Bob", "NULL"],
      ],
      totalRows: 2,
    };
    const sql = generateImportSQL(data, existing("users"), { name: "name", bio: "bio" });
    expect(sql).toContain("NULL");
  });

  test("batches rows in groups of 100", () => {
    const rows = Array.from({ length: 250 }, (_, i) => [String(i)]);
    const data: ParsedData = { headers: ["id"], rows, totalRows: 250 };
    const sql = generateImportSQL(data, existing("items"), { id: "id" });

    // Should have 3 INSERT statements (100 + 100 + 50)
    const insertCount = (sql.match(/INSERT INTO/g) || []).length;
    expect(insertCount).toBe(3);
  });

  // CQL's INSERT takes one row: on Cassandra 5.0.9 a two-row VALUES list answered "line 3:17
  // mismatched input ',' expecting EOF" and inserted nothing (#1410). The declaration is the capability alone, so the
  // case restates it on PostgreSQL's generator since Cassandra moved into its provider package.
  test("writes one INSERT per row where the engine declares no multi-row insert", () => {
    const singleRow = {
      queryLanguage: "sql",
      defaultPort: 5432,
      supportsMultiRowInsert: false,
      objectKinds: [{ id: "table", label: "Table", labelPlural: "Tables", acceptsRowWrites: true }],
    } as unknown as ProviderCapabilities;
    const data: ParsedData = {
      headers: ["id", "v"],
      rows: [
        ["10", "on"],
        ["11", "on bir, x"],
      ],
      totalRows: 2,
    };
    const target: ImportTarget = { kind: "existing", path: ["shop", "e2e_t"] };
    expect(generateImportSQL(data, target, {}, generatorEngine("postgres"), singleRow)).toBe(
      "INSERT INTO shop.e2e_t (id, v)\nVALUES\n  (10, 'on');\n\n" +
        "INSERT INTO shop.e2e_t (id, v)\nVALUES\n  (11, 'on bir, x');",
    );
  });

  test("an explicit multi-row declaration keeps the batches of 100", () => {
    const rows = Array.from({ length: 150 }, (_, i) => [String(i)]);
    const data: ParsedData = { headers: ["id"], rows, totalRows: 150 };
    const caps = {
      queryLanguage: "sql",
      defaultPort: 5432,
      createTable: TEST_CREATE_TABLE_SPEC,
      supportsMultiRowInsert: true,
    } as unknown as ProviderCapabilities;
    const sql = generateImportSQL(data, existing("items"), { id: "id" }, POSTGRES, caps);
    expect((sql.match(/INSERT INTO/g) || []).length).toBe(2);
  });

  test("falls back to header name when mapping is empty", () => {
    const sql = generateImportSQL(sampleData, existing("users"), {});
    expect(sql).toContain("name, age, active");
  });

  /**
   * A mapped name of an existing table comes from the file's header row or from what the user typed, and it is spelled
   * as one identifier: bare where it has the portable bare shape, so the engine folds it as it did, and quoted always
   * otherwise, so no mapping text can end the column list or start another statement.
   */
  describe("a mapped name of an existing table is spelled as one identifier", () => {
    const STATEMENT_HEADER = "id) VALUES (4242); INSERT INTO other_table VALUES ('x'); INSERT INTO imp_target (id";
    const postgres = publishedEngine("postgres").capabilities;
    const target: ImportTarget = { kind: "existing", path: ["public", "imp_target"] };
    const identity = (data: ParsedData) => Object.fromEntries(data.headers.map((header) => [header, header]));

    test("a header holding statement text is one quoted column, and each batch is one statement", () => {
      const rows = Array.from({ length: 150 }, (_, i) => [String(i)]);
      const data = parseCSV(`"${STATEMENT_HEADER}"\n${rows.join("\n")}\n`);
      expect(data.headers).toEqual([STATEMENT_HEADER]);
      const sql = generateImportSQL(data, target, identity(data), POSTGRES, postgres);
      const quoted = `"${STATEMENT_HEADER.replaceAll('"', '""')}"`;
      expect(sql.match(/^INSERT INTO /gm)).toHaveLength(2);
      expect(sql.startsWith(`INSERT INTO public.imp_target (${quoted})\nVALUES\n  (0),`)).toBe(true);
      const statements = splitStatements(sql);
      expect(statements).toHaveLength(2);
      for (const statement of statements)
        expect(statement.sql.startsWith(`INSERT INTO public.imp_target (${quoted})`)).toBe(true);
    });

    test("a JSON key holding statement text is one quoted column", () => {
      const data = parseJSON(JSON.stringify([{ [STATEMENT_HEADER]: 1 }]));
      const sql = generateImportSQL(data, target, identity(data), POSTGRES, postgres);
      expect(splitStatements(sql)).toHaveLength(1);
      expect(sql).toContain(`INSERT INTO public.imp_target ("${STATEMENT_HEADER}")`);
    });

    test("a typed mapping holding statement text is one quoted column", () => {
      const data: ParsedData = { headers: ["id"], rows: [["1"]], totalRows: 1 };
      const sql = generateImportSQL(data, target, { id: STATEMENT_HEADER }, POSTGRES, postgres);
      expect(splitStatements(sql)).toHaveLength(1);
      expect(sql).toContain(`("${STATEMENT_HEADER}")`);
    });

    test("a name with the portable bare shape stays bare, so it folds as it did, in lower and mixed case", () => {
      const data: ParsedData = { headers: ["name", "Name", "order_id"], rows: [["a", "b", "1"]], totalRows: 1 };
      const sql = generateImportSQL(data, target, identity(data), POSTGRES, postgres);
      expect(sql).toContain("INSERT INTO public.imp_target (name, Name, order_id)");
    });

    test("a bare name stays bare on an upper-folding engine", () => {
      const oracle = publishedEngine("oracle").capabilities;
      const data: ParsedData = { headers: ["name", "Name", "NAME"], rows: [["a", "b", "c"]], totalRows: 1 };
      const sql = generateImportSQL(
        data,
        { kind: "existing", path: ["APP", "IMP_TARGET"] },
        identity(data),
        generatorEngine("oracle"),
        oracle,
      );
      expect(sql).toContain('INSERT INTO "APP"."IMP_TARGET" (name, Name, NAME)');
    });

    test("a name typed in the connection's own quoting keeps addressing that column", () => {
      const data: ParsedData = { headers: ["a", "b"], rows: [["1", "2"]], totalRows: 1 };
      expect(generateImportSQL(data, target, { a: '"Name"', b: '"Order ""x"" Date"' }, POSTGRES, postgres)).toContain(
        'INSERT INTO public.imp_target ("Name", "Order ""x"" Date")',
      );
      const mysql = publishedEngine("mysql").capabilities;
      expect(
        generateImportSQL(
          data,
          existing("imp_target"),
          { a: "`Order Date`", b: '"Name"' },
          generatorEngine("mysql"),
          mysql,
        ),
      ).toContain('INSERT INTO imp_target (`Order Date`, `"Name"`)');
    });

    test("a name with a character outside the bare shape is quoted, # and $ included", () => {
      const data: ParsedData = { headers: ["a#b", "c$", "Order Date"], rows: [["1", "2", "3"]], totalRows: 1 };
      const mysql = publishedEngine("mysql").capabilities;
      expect(
        generateImportSQL(data, existing("imp_target"), identity(data), generatorEngine("mysql"), mysql),
      ).toContain("INSERT INTO imp_target (`a#b`, `c$`, `Order Date`)");
      const oracle = publishedEngine("oracle").capabilities;
      expect(
        generateImportSQL(
          data,
          existing("IMP_TARGET"),
          { "a#b": "A#B", c$: "C$", "Order Date": "x" },
          generatorEngine("oracle"),
          oracle,
        ),
      ).toContain('("A#B", "C$", x)');
    });

    test("with no declaration yet a name that needs quoting is refused, naming its source column", () => {
      const data: ParsedData = { headers: ["id", "full name"], rows: [["1", "a"]], totalRows: 1 };
      const refusal = importNameRefusal(data, target, identity(data), POSTGRES, undefined);
      expect(refusal).toBe(
        'Studio cannot write the column mapped from "full name": "full name" needs quoting, and Studio holds no grammar for this connection to quote it with.',
      );
      expect(() => generateImportSQL(data, target, identity(data), POSTGRES, undefined)).toThrow(refusal as string);
      expect(importNameRefusal(data, { kind: "new", name: "imp_new" }, identity(data), POSTGRES, undefined)).toBe(
        refusal,
      );
      expect(importNameRefusal(data, target, { "full name": "full_name" }, POSTGRES, undefined)).toBeNull();
      expect(importNameRefusal(data, target, identity(data), POSTGRES, postgres)).toBeNull();
      expect(importNameRefusal(null, target, identity(data), POSTGRES, undefined)).toBeNull();
      expect(importNameRefusal(data, null, identity(data), POSTGRES, undefined)).toBeNull();
    });

    test("with no declaration yet a new table name that needs quoting is refused", () => {
      const data: ParsedData = { headers: ["id"], rows: [["1"]], totalRows: 1 };
      expect(importNameRefusal(data, { kind: "new", name: "my table" }, {}, POSTGRES, undefined)).toBe(
        'Studio cannot write the new table name "my table": it needs quoting, and Studio holds no grammar for this connection to quote it with.',
      );
      expect(importNameRefusal(data, { kind: "new", name: "sales.imp" }, {}, POSTGRES, undefined)).toBeNull();
      expect(importNameRefusal(data, { kind: "new", name: "" }, {}, POSTGRES, undefined)).toBeNull();
    });
  });

  /**
   * A quoted name is written as the exact inverse of how the engine's own grammar reads a quoted name back: where that
   * grammar reads a backslash inside the quote as an escape, the backslash is written escaped too.
   */
  describe("a quoted name is spelled for the engine's own grammar", () => {
    const couchbase = publishedEngine("couchbase").capabilities;
    const NO_GRAMMAR = "needs quoting, and Studio holds no grammar for this connection to quote it with.";
    const UNREAD = "has no spelling this connection's grammar reads back as one name.";
    const target: ImportTarget = { kind: "existing", path: ["b", "s", "c"] };

    test("a backslash is escaped where the grammar reads one inside the quote as an escape", () => {
      const data: ParsedData = { headers: ["a", "b"], rows: [["1", "2"]], totalRows: 1 };
      const mapping = { a: "\\", b: "x) VALUES (1); DELETE FROM b WHERE true; --" };
      const sql = generateImportSQL(data, target, mapping, generatorEngine("couchbase"), couchbase);
      expect(sql).toContain("(`\\\\`, `x) VALUES (1); DELETE FROM b WHERE true; --`)");
      expect(quoteMappedName("x\\`); y", generatorEngine("couchbase"), couchbase)).toBe("`x\\\\``); y`");
      expect(quoteMappedName("`a\\`b`", generatorEngine("couchbase"), couchbase)).toBe("`a``b`");
    });

    test("a backslash is written as it is where the grammar reads it as an ordinary character", () => {
      const mysql = publishedEngine("mysql").capabilities;
      expect(quoteMappedName("a\\", generatorEngine("mysql"), mysql)).toBe("`a\\`");
      expect(nameReadsBack("`a\\`", generatorEngine("mysql"))).toBe(true);
    });

    test("where the browser holds no grammar for the engine, a name that needs quoting is refused", () => {
      // The browser serves an engine's SQL text only where a register row reviewed its grammar, while the server still
      // reads the statement with the engine's declared grammar, so no spelling is known to read back the same.
      const engine = { ...generatorEngine("couchbase"), sqlText: null };
      const caps = { ...couchbase, createTable: TEST_CREATE_TABLE_SPEC };
      const data: ParsedData = { headers: ["a", "b"], rows: [["1", "2"]], totalRows: 1 };
      const mapping = { a: "a\\", b: ", x) VALUES (1, 2); DELETE FROM t; --" };
      const column = `Studio cannot write the column mapped from "a": "a\\" ${NO_GRAMMAR}`;
      expect(importNameRefusal(data, target, mapping, engine, caps)).toBe(column);
      expect(() => generateImportSQL(data, target, mapping, engine, caps)).toThrow(column);
      expect(importNameRefusal(data, { kind: "new", name: "imp_new" }, mapping, engine, caps)).toBe(column);
      expect(importNameRefusal(data, { kind: "new", name: "imp new" }, {}, engine, caps)).toBe(
        `Studio cannot write the new table name "imp new": it ${NO_GRAMMAR}`,
      );
      expect(importNameRefusal(data, target, { a: "a_1", b: "b" }, engine, caps)).toBeNull();
      expect(importNameRefusal(data, { kind: "new", name: "s.imp_new" }, {}, engine, caps)).toBeNull();
      expect(nameReadsBack("`a`", engine)).toBe(false);
      expect(nameReadsBack("a_1", engine)).toBe(true);
    });

    test("a name holding the quote character is refused where the grammar escapes with a backslash inside it", () => {
      // There a doubled quote and a backslash-escaped quote are both spellings, and the servers that share such a
      // grammar do not agree on which one escapes the quote itself.
      const data: ParsedData = { headers: ["a"], rows: [["1"]], totalRows: 1 };
      const caps = { ...couchbase, createTable: TEST_CREATE_TABLE_SPEC };
      const refusal = importNameRefusal(data, target, { a: "a`b" }, generatorEngine("couchbase"), caps);
      expect(refusal).toBe(`Studio cannot write the column mapped from "a": "a\`b" ${UNREAD}`);
      expect(importNameRefusal(data, target, { a: "`a``b`" }, generatorEngine("couchbase"), caps)).toBe(
        `Studio cannot write the column mapped from "a": "\`a\`\`b\`" ${UNREAD}`,
      );
      expect(importNameRefusal(data, { kind: "new", name: "imp`new" }, {}, generatorEngine("couchbase"), caps)).toBe(
        `Studio cannot write the new table name "imp\`new": it ${UNREAD}`,
      );
      expect(importNameRefusal(data, target, { a: 'a"b' }, generatorEngine("couchbase"), caps)).toBeNull();
      // A grammar that reads a backslash as an ordinary character takes the doubled quote.
      const mysql = publishedEngine("mysql").capabilities;
      expect(importNameRefusal(data, existing("t"), { a: "a`b" }, generatorEngine("mysql"), mysql)).toBeNull();
    });

    test("a server record's declared SQL text is read as the browser's is", () => {
      const record = publishedServerCatalog().engines.get("couchbase");
      if (record === undefined) throw new Error("the published catalog serves no couchbase record");
      expect(quoteIdentifier("a\\", record, couchbase, { always: true })).toBe("`a\\\\`");
      expect(nameReadsBack("`a\\`", record)).toBe(false);
    });

    test("a grammar that states a backslash escapes inside the double quote has it escaped there", () => {
      const pg = generatorEngine("postgres");
      if (pg.sqlText === null) throw new Error("the published catalog serves PostgreSQL no SQL text");
      const declared = pg.sqlText.declared;
      const planted = {
        ...pg,
        sqlText: {
          ...pg.sqlText,
          declared: { ...declared, grammar: { ...declared.grammar, doubleQuoteBackslashEscapes: true } },
        },
      };
      const postgres = publishedEngine("postgres").capabilities;
      expect(quoteIdentifier("a\\", planted, postgres, { always: true })).toBe('"a\\\\"');
      expect(quoteIdentifier("a\\", pg, postgres, { always: true })).toBe('"a\\"');
    });

    test("where the grammar cannot read a name back the import is refused, naming its source column", () => {
      const postgres = publishedEngine("postgres").capabilities;
      const data: ParsedData = { headers: ["id", "path"], rows: [["1", "a"]], totalRows: 1 };
      const unread = "has no spelling this connection's grammar reads back as one name.";
      expect(nameReadsBack('"a\\"', POSTGRES)).toBe(false);
      expect(nameReadsBack("id", POSTGRES)).toBe(true);
      const refusal = importNameRefusal(data, existing("imp_target"), { path: "a\\" }, POSTGRES, postgres);
      expect(refusal).toBe(`Studio cannot write the column mapped from "path": "a\\" ${unread}`);
      expect(() => generateImportSQL(data, existing("imp_target"), { path: "a\\" }, POSTGRES, postgres)).toThrow(
        refusal as string,
      );
      const created = { ...postgres, createTable: TEST_CREATE_TABLE_SPEC };
      expect(importNameRefusal(data, { kind: "new", name: "imp\\" }, {}, POSTGRES, created)).toBe(
        `Studio cannot write the new table name "imp\\": it ${unread}`,
      );
      expect(importNameRefusal(data, { kind: "new", name: "imp_new" }, { path: "a\\b" }, POSTGRES, created)).toBeNull();
    });
  });
});
