/**
 * Firebird's catalog reads (src/catalog.ts): the statements the object surface sends to the `RDB$` tables, and how a
 * row of them reads as the contract's column.
 *
 * Every statement leaves a system object out by its `RDB$SYSTEM_FLAG`, and a routine of a package by its
 * `RDB$PACKAGE_NAME`, since a package is not a kind the manifest states. A relation's detail is four statements over
 * one target set, named by one bind, every relation of the kind, or the first `limit + 1` of them by name. A column's
 * type is Firebird's own spelling of the `RDB$FIELDS` row it is declared over, and its default is read from the stored
 * `DEFAULT` clause.
 */
import { describe, expect, test } from "bun:test";
import {
  catalogTypeName,
  columnOf,
  COUNTS_STATEMENT,
  detailStatements,
  listingStatement,
  sourceStatement,
} from "../../src/catalog";
import { QueryError } from "../../src/errors";

/** A `RDB$FIELDS` row of `type`, with `fields` beside it. */
function field(type: number, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { FIELD_TYPE: type, FIELD_SUB_TYPE: 0, FIELD_PRECISION: 0, FIELD_SCALE: 0, CHARACTER_COUNT: null, ...fields };
}

describe("a column's type", () => {
  test("an integer type is its own name, and a NUMERIC or DECIMAL over it states its precision and scale", () => {
    expect(catalogTypeName(field(7))).toBe("SMALLINT");
    expect(catalogTypeName(field(8))).toBe("INTEGER");
    expect(catalogTypeName(field(16))).toBe("BIGINT");
    expect(catalogTypeName(field(26))).toBe("INT128");
    expect(catalogTypeName(field(8, { FIELD_SUB_TYPE: 1, FIELD_PRECISION: 9, FIELD_SCALE: -2 }))).toBe("NUMERIC(9, 2)");
    expect(catalogTypeName(field(16, { FIELD_SUB_TYPE: 2, FIELD_PRECISION: 18, FIELD_SCALE: -4 }))).toBe(
      "DECIMAL(18, 4)",
    );
  });

  test("a scaled integer of a dialect 1 database, with no sub-type, is a NUMERIC", () => {
    expect(catalogTypeName(field(8, { FIELD_PRECISION: 0, FIELD_SCALE: -2 }))).toBe("NUMERIC(9, 2)");
  });

  test("a text type states its length in characters", () => {
    expect(catalogTypeName(field(14, { CHARACTER_COUNT: 3 }))).toBe("CHAR(3)");
    expect(catalogTypeName(field(37, { CHARACTER_COUNT: 120 }))).toBe("VARCHAR(120)");
  });

  test("the time, float, boolean and DECFLOAT types are Firebird's names", () => {
    const names = [10, 27, 12, 13, 35, 28, 29, 23, 24, 25].map((type) => catalogTypeName(field(type)));
    expect(names).toEqual([
      "FLOAT",
      "DOUBLE PRECISION",
      "DATE",
      "TIME",
      "TIMESTAMP",
      "TIME WITH TIME ZONE",
      "TIMESTAMP WITH TIME ZONE",
      "BOOLEAN",
      "DECFLOAT(16)",
      "DECFLOAT(34)",
    ]);
  });

  test("a BLOB is its sub-type: text, binary, or the number of any other", () => {
    expect(catalogTypeName(field(261, { FIELD_SUB_TYPE: 1 }))).toBe("BLOB SUB_TYPE TEXT");
    expect(catalogTypeName(field(261))).toBe("BLOB");
    expect(catalogTypeName(field(261, { FIELD_SUB_TYPE: 6 }))).toBe("BLOB SUB_TYPE 6");
  });

  test("a type code the provider does not know is refused, naming the code", () => {
    expect(() => catalogTypeName(field(9))).toThrow(
      new QueryError("Firebird's catalog declares a column of type code 9, which this provider does not read."),
    );
  });
});

describe("a column", () => {
  const row = {
    COLUMN_NAME: "NAME                                                           ",
    ...field(37, { CHARACTER_COUNT: 40 }),
    NOT_NULL: 1,
    IS_PRIMARY: 0,
    DEFAULT_SOURCE: "DEFAULT 'it''s'",
  };

  test("reads its name without the catalog's padding, its nullability, its key and its default", () => {
    expect(columnOf(row)).toEqual({
      name: "NAME",
      type: "VARCHAR(40)",
      nullable: false,
      isPrimary: false,
      defaultValue: "it's",
      defaultExpression: "'it''s'",
    });
  });

  test("a default that is no literal keeps its expression as its value, and a column with none states none", () => {
    expect(columnOf({ ...row, DEFAULT_SOURCE: "default CURRENT_TIMESTAMP" })).toMatchObject({
      defaultValue: "CURRENT_TIMESTAMP",
      defaultExpression: "CURRENT_TIMESTAMP",
    });
    const plain = columnOf({ ...row, NOT_NULL: 0, IS_PRIMARY: 1, DEFAULT_SOURCE: null });
    expect(plain).toEqual({ name: "NAME", type: "VARCHAR(40)", nullable: true, isPrimary: true });
  });

  test("a default source that does not open with DEFAULT is refused rather than guessed at", () => {
    expect(() => columnOf({ ...row, DEFAULT_SOURCE: "0" })).toThrow(QueryError);
  });
});

describe("the statements", () => {
  const userOnly = /COALESCE\(\w+\.RDB\$SYSTEM_FLAG, 0\) = 0/;

  test("the count and every listing leave the system objects out, and a routine of a package", () => {
    expect(COUNTS_STATEMENT.match(new RegExp(userOnly, "g"))).toHaveLength(6);
    for (const kind of ["table", "view", "procedure", "function", "trigger", "sequence"]) {
      expect([kind, userOnly.test(listingStatement(kind))]).toEqual([kind, true]);
    }
    for (const kind of ["procedure", "function"]) {
      expect(listingStatement(kind)).toContain("RDB$PACKAGE_NAME IS NULL");
    }
    expect(COUNTS_STATEMENT.match(/RDB\$PACKAGE_NAME IS NULL/g)).toHaveLength(2);
  });

  test("a kind with no listing is refused by name", () => {
    expect(() => listingStatement("index")).toThrow(new QueryError('Firebird has no listing of the kind "index".'));
  });

  test("a relation's detail is four statements over one target set: one by name, all, or the first ones by name", () => {
    const one = detailStatements("table", "one");
    const all = detailStatements("view", "all");
    const bounded = detailStatements("table", "bounded");
    for (const statements of [one, all, bounded]) {
      for (const statement of [statements.target, statements.columns, statements.indexes, statements.foreignKeys]) {
        expect(statement.startsWith("WITH TARGET AS (")).toBe(true);
        expect(userOnly.test(statement)).toBe(true);
      }
    }
    expect(one.target).toContain("r.RDB$RELATION_NAME = ?");
    expect(one.target).not.toContain("ROWS ?");
    expect(all.target).not.toContain("?");
    expect(all.target).toContain("r.RDB$VIEW_BLR IS NOT NULL");
    expect(bounded.target).toContain("ORDER BY r.RDB$RELATION_NAME ROWS ?");
    expect(bounded.target).toContain("r.RDB$VIEW_BLR IS NULL");
  });

  test("no column of a relation's detail is named CHARACTER_LENGTH, a word Firebird reserves", () => {
    // Firebird 5.0.4 refused the alias: "Token unknown - line 1, column 408, CHARACTER_LENGTH" (SQL error code -104).
    for (const scope of ["one", "all", "bounded"] as const) {
      const statements = detailStatements("table", scope);
      for (const statement of [statements.target, statements.columns, statements.indexes, statements.foreignKeys]) {
        const aliases = [...statement.matchAll(/\bAS (\w+)/g)].map((match) => match[1]);
        expect(aliases).not.toContain("CHARACTER_LENGTH");
      }
    }
  });

  test("a stored default is read as text in the statement, so no BLOB is read per column", () => {
    expect(detailStatements("table", "all").columns).toContain(
      "CAST(COALESCE(rf.RDB$DEFAULT_SOURCE, f.RDB$DEFAULT_SOURCE) AS VARCHAR(8191) CHARACTER SET UTF8) AS DEFAULT_SOURCE",
    );
  });

  test("a definition is read by its kind's table, its length beside it, and a kind with no source is refused", () => {
    expect(sourceStatement("view")).toContain("FROM RDB$RELATIONS r");
    expect(sourceStatement("procedure")).toContain("FROM RDB$PROCEDURES p");
    expect(sourceStatement("function")).toContain("FROM RDB$FUNCTIONS f");
    expect(sourceStatement("trigger")).toContain("FROM RDB$TRIGGERS t");
    for (const kind of ["view", "procedure", "function", "trigger"]) {
      expect(sourceStatement(kind)).toMatch(/CHAR_LENGTH\(\w+\.RDB\$\w+_SOURCE\) AS TEXT_LENGTH/);
      expect(sourceStatement(kind)).toMatch(/SUBSTRING\(\w+\.RDB\$\w+_SOURCE FROM 1 FOR 1000000\) AS TEXT/);
    }
    expect(() => sourceStatement("table")).toThrow(
      new QueryError('Firebird has no stored source of the kind "table".'),
    );
  });
});
