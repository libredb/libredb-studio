/**
 * The declared types of a MySQL result: the MySQL cases of Studio's column type tests
 * (tests/unit/lib/db/column-types.test.ts at a3e79b594), moved with the copy of the table and its wrapper. Every
 * expectation was measured against a live engine; the probe table and the verbatim driver metadata are in the module's
 * own comments.
 */
import { describe, expect, test } from "bun:test";
import { mysqlColumnType, mysqlColumnTypes } from "../../src/column-types";

describe("mysqlColumnType", () => {
  test("names the numeric and temporal codes", () => {
    expect(mysqlColumnType({ columnType: 8 })).toBe("bigint");
    expect(mysqlColumnType({ columnType: 246, decimals: 2 })).toBe("decimal");
    expect(mysqlColumnType({ columnType: 5 })).toBe("double");
    expect(mysqlColumnType({ columnType: 4 })).toBe("float");
    expect(mysqlColumnType({ columnType: 1, columnLength: 1 })).toBe("tinyint");
    expect(mysqlColumnType({ columnType: 2 })).toBe("smallint");
    expect(mysqlColumnType({ columnType: 9 })).toBe("mediumint");
    expect(mysqlColumnType({ columnType: 3 })).toBe("int");
    expect(mysqlColumnType({ columnType: 0 })).toBe("decimal");
    expect(mysqlColumnType({ columnType: 16, flags: 32 })).toBe("bit");
    expect(mysqlColumnType({ columnType: 7 })).toBe("timestamp");
    expect(mysqlColumnType({ columnType: 12 })).toBe("datetime");
    expect(mysqlColumnType({ columnType: 10 })).toBe("date");
    expect(mysqlColumnType({ columnType: 11 })).toBe("time");
    expect(mysqlColumnType({ columnType: 13, flags: 96 })).toBe("year");
    expect(mysqlColumnType({ columnType: 14 })).toBe("date");
    expect(mysqlColumnType({ columnType: 245 })).toBe("json");
    expect(mysqlColumnType({ columnType: 255 })).toBe("geometry");
    expect(mysqlColumnType({ columnType: 242 })).toBe("vector");
    expect(mysqlColumnType({ columnType: 6 })).toBe("null");
  });

  test("the binary charset is what separates a string from a byte string", () => {
    expect(mysqlColumnType({ columnType: 253, characterSet: 224 })).toBe("varchar");
    expect(mysqlColumnType({ columnType: 253, characterSet: 63, flags: 128 })).toBe("varbinary");
    expect(mysqlColumnType({ columnType: 254, characterSet: 224 })).toBe("char");
    expect(mysqlColumnType({ columnType: 254, characterSet: 63, flags: 128 })).toBe("binary");
  });

  test("the ENUM and SET flags outrank the string code that carries them", () => {
    expect(mysqlColumnType({ columnType: 254, characterSet: 224, flags: 256 })).toBe("enum");
    expect(mysqlColumnType({ columnType: 254, characterSet: 224, flags: 2048 })).toBe("set");
  });

  test("the blob tier comes from the column length, which is the only thing that carries it", () => {
    // Measured on MySQL 26.7.0: TINYTEXT..LONGTEXT and TINYBLOB..LONGBLOB all arrive
    // as code 252. utf8mb4 multiplies the byte ceiling by 4.
    expect(mysqlColumnType({ columnType: 252, characterSet: 224, columnLength: 1020, flags: 16 })).toBe("tinytext");
    expect(mysqlColumnType({ columnType: 252, characterSet: 224, columnLength: 262140, flags: 16 })).toBe("text");
    expect(mysqlColumnType({ columnType: 252, characterSet: 224, columnLength: 67108860, flags: 16 })).toBe(
      "mediumtext",
    );
    expect(mysqlColumnType({ columnType: 252, characterSet: 224, columnLength: 4294967295, flags: 16 })).toBe(
      "longtext",
    );
    expect(mysqlColumnType({ columnType: 252, characterSet: 63, columnLength: 255, flags: 144 })).toBe("tinyblob");
    expect(mysqlColumnType({ columnType: 252, characterSet: 63, columnLength: 65535, flags: 144 })).toBe("blob");
    expect(mysqlColumnType({ columnType: 252, characterSet: 63, columnLength: 16777215, flags: 144 })).toBe(
      "mediumblob",
    );
    expect(mysqlColumnType({ columnType: 252, characterSet: 63, columnLength: 4294967295, flags: 144 })).toBe(
      "longblob",
    );
  });

  test("a blob code with no length at all still names the family", () => {
    expect(mysqlColumnType({ columnType: 252, characterSet: 63 })).toBe("blob");
  });

  test("the legacy per-tier blob codes are honoured when a server sends them", () => {
    expect(mysqlColumnType({ columnType: 249, characterSet: 63 })).toBe("tinyblob");
    expect(mysqlColumnType({ columnType: 250, characterSet: 224 })).toBe("mediumtext");
    expect(mysqlColumnType({ columnType: 251, characterSet: 63 })).toBe("longblob");
  });

  test("MariaDB's extended type name wins, because it is the only spelling of it", () => {
    expect(mysqlColumnType({ columnType: 254, characterSet: 63, extendedTypeName: "uuid" })).toBe("uuid");
  });

  test("falls back to `type` when the packet carries no `columnType`", () => {
    expect(mysqlColumnType({ type: 8 })).toBe("bigint");
  });

  test("is absent for a code it cannot name", () => {
    expect(mysqlColumnType({ columnType: 200 })).toBeUndefined();
    expect(mysqlColumnType({})).toBeUndefined();
  });

  test("the string-array flags form declares nothing rather than misreading a number", () => {
    // mysql2's typings allow `flags: string[]`; measured, the driver hands a number.
    expect(mysqlColumnType({ columnType: 254, characterSet: 224, flags: [] })).toBe("char");
  });
});

describe("mysqlColumnTypes", () => {
  test("mysql: reads the packets", () => {
    expect(mysqlColumnTypes([{ name: "id", columnType: 8 }])).toEqual({ columnTypes: { id: "bigint" } });
    expect(mysqlColumnTypes(undefined)).toEqual({});
  });
});
