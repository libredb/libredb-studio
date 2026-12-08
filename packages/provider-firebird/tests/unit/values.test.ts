/**
 * How a result of the driver reads as the contract's columns and cells (src/values.ts): each column named by its alias
 * and typed by Firebird's own spelling of the type the server described, rows read positionally.
 */
import { describe, expect, test } from "bun:test";
import { SQL_TYPES } from "node-firebird";
import type { FirebirdColumn } from "../../src/driver";
import { QueryError } from "../../src/errors";
import { cellsOf, columnsOf, columnTypeName, SQL_TYPE_CODES } from "../../src/values";

function column(type: number, fields: Partial<FirebirdColumn> = {}): FirebirdColumn {
  return { type, subType: 0, scale: 0, length: 0, nullable: true, alias: "C", ...fields };
}

const C = SQL_TYPE_CODES;

describe("the columns", () => {
  test("each code the package reads is the driver's own, and the one it does not is the dialect 1 QUAD", () => {
    for (const [name, code] of Object.entries(SQL_TYPE_CODES)) expect(SQL_TYPES[name]).toBe(code);
    expect(Object.keys(SQL_TYPES).filter((name) => !(name in SQL_TYPE_CODES))).toEqual(["SQL_QUAD"]);
  });

  test("an integer type is itself, or the exact numeric its sub-type or scale makes it", () => {
    expect(columnTypeName(column(C.SQL_SHORT))).toBe("SMALLINT");
    expect(columnTypeName(column(C.SQL_LONG))).toBe("INTEGER");
    expect(columnTypeName(column(C.SQL_INT64))).toBe("BIGINT");
    expect(columnTypeName(column(C.SQL_INT128))).toBe("INT128");
    expect(columnTypeName(column(C.SQL_INT64, { subType: 1, scale: -2 }))).toBe("NUMERIC");
    expect(columnTypeName(column(C.SQL_LONG, { subType: 2, scale: -2 }))).toBe("DECIMAL");
    // An expression's exact numeric is described with a scale and no sub-type.
    expect(columnTypeName(column(C.SQL_INT64, { scale: -4 }))).toBe("NUMERIC");
  });

  test("every other type is Firebird's own spelling, a BLOB of sub-type 1 a text BLOB", () => {
    for (const [code, name] of [
      [C.SQL_TEXT, "CHAR"],
      [C.SQL_VARYING, "VARCHAR"],
      [C.SQL_FLOAT, "FLOAT"],
      [C.SQL_DOUBLE, "DOUBLE PRECISION"],
      [C.SQL_TIMESTAMP, "TIMESTAMP"],
      [C.SQL_TYPE_DATE, "DATE"],
      [C.SQL_TYPE_TIME, "TIME"],
      [C.SQL_BOOLEAN, "BOOLEAN"],
      [C.SQL_DEC16, "DECFLOAT(16)"],
      [C.SQL_DEC34, "DECFLOAT(34)"],
      [C.SQL_TIMESTAMP_TZ, "TIMESTAMP WITH TIME ZONE"],
      [C.SQL_TIMESTAMP_TZ_EX, "TIMESTAMP WITH TIME ZONE"],
      [C.SQL_TIME_TZ, "TIME WITH TIME ZONE"],
      [C.SQL_TIME_TZ_EX, "TIME WITH TIME ZONE"],
      [C.SQL_NULL, "NULL"],
    ] as const) {
      expect(columnTypeName(column(code))).toBe(name);
    }
    expect(columnTypeName(column(C.SQL_BLOB, { subType: 1 }))).toBe("BLOB SUB_TYPE TEXT");
    expect(columnTypeName(column(C.SQL_BLOB))).toBe("BLOB");
  });

  test("a type code the package does not read, and a column with no name, are refused naming them", () => {
    expect(() => columnTypeName(column(550))).toThrow(
      new QueryError("Firebird described a column of type code 550, which this provider does not read."),
    );
    expect(() => columnsOf([column(C.SQL_LONG), column(C.SQL_LONG, { alias: "" })])).toThrow(
      "Firebird described column 2 of this result with no name.",
    );
  });

  test("two columns of one name each keep their own column and cell", () => {
    const columns = columnsOf([column(C.SQL_LONG, { alias: "ID" }), column(C.SQL_VARYING, { alias: "ID" })]);
    expect(columns).toEqual([
      { name: "ID", type: "INTEGER" },
      { name: "ID", type: "VARCHAR" },
    ]);
    expect(cellsOf([1, "one"], columns)).toEqual([1, "one"]);
  });

  test("a BLOB cell, which the driver answers as a reader, is refused naming its column", () => {
    const columns = columnsOf([column(C.SQL_BLOB, { alias: "DATA" })]);
    expect(() => cellsOf([() => undefined], columns)).toThrow("The column DATA holds a BLOB");
  });
});
