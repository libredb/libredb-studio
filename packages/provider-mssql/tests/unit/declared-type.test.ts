/**
 * A SQL Server column's declaration, length, precision and scale included, built from the `sys.columns` facts the
 * object detail reads (../../src/declared-type).
 *
 * `sys.types.name` is the bare word, and DDL written from it alone is not the column it came from: the server reads
 * `varchar` as `varchar(1)`, `nvarchar` as `nvarchar(1)` and `decimal` as `decimal(18,0)`, so a migration that
 * re-creates `name varchar(50)` from the bare word cuts every value to one character.
 */
import { describe, expect, test } from "bun:test";
import { mssqlDeclaredType } from "../../src/declared-type";

/** The facts of one column: its declared type's name, and `sys.columns`' length in bytes, precision and scale. */
const facts = (data_type: string, max_length: number | null, precision: number | null, scale: number | null) => ({
  data_type,
  max_length,
  precision,
  scale,
});

describe("mssqlDeclaredType", () => {
  test("a character or binary type carries its length, in characters where a character takes two bytes", () => {
    expect(mssqlDeclaredType(facts("varchar", 50, 0, 0))).toBe("varchar(50)");
    expect(mssqlDeclaredType(facts("char", 3, 0, 0))).toBe("char(3)");
    expect(mssqlDeclaredType(facts("nvarchar", 80, 0, 0))).toBe("nvarchar(40)");
    expect(mssqlDeclaredType(facts("nchar", 20, 0, 0))).toBe("nchar(10)");
    expect(mssqlDeclaredType(facts("varbinary", 16, 0, 0))).toBe("varbinary(16)");
    expect(mssqlDeclaredType(facts("binary", 8, 0, 0))).toBe("binary(8)");
  });

  test("a length of -1 is max", () => {
    expect(mssqlDeclaredType(facts("varchar", -1, 0, 0))).toBe("varchar(max)");
    expect(mssqlDeclaredType(facts("nvarchar", -1, 0, 0))).toBe("nvarchar(max)");
    expect(mssqlDeclaredType(facts("varbinary", -1, 0, 0))).toBe("varbinary(max)");
  });

  test("an exact numeric carries its precision and scale", () => {
    expect(mssqlDeclaredType(facts("decimal", 9, 12, 2))).toBe("decimal(12,2)");
    expect(mssqlDeclaredType(facts("numeric", 9, 18, 0))).toBe("numeric(18,0)");
  });

  test("a time type with fractional seconds carries its scale", () => {
    expect(mssqlDeclaredType(facts("datetime2", 7, 23, 3))).toBe("datetime2(3)");
    expect(mssqlDeclaredType(facts("datetimeoffset", 10, 34, 7))).toBe("datetimeoffset(7)");
    expect(mssqlDeclaredType(facts("time", 3, 8, 0))).toBe("time(0)");
  });

  test("any other type declares no modifier and is its own name, an alias type among them", () => {
    for (const [type, length, precision, scale] of [
      ["int", 4, 10, 0],
      ["bigint", 8, 19, 0],
      ["bit", 1, 1, 0],
      ["float", 8, 53, 0],
      ["money", 8, 19, 4],
      ["date", 3, 10, 0],
      ["datetime", 8, 23, 3],
      ["uniqueidentifier", 16, 0, 0],
      ["xml", -1, 0, 0],
      ["text", 16, 0, 0],
      ["sysname", 256, 0, 0],
      ["Phone", 50, 0, 0],
      ["geography", -1, 0, 0],
    ] as const) {
      expect([type, mssqlDeclaredType(facts(type, length, precision, scale))]).toEqual([type, type]);
    }
  });

  test("a row that carries no length is a read that selected none, and says nothing", () => {
    expect(mssqlDeclaredType(facts("varchar", null, null, null))).toBeUndefined();
    expect(mssqlDeclaredType({ data_type: "varchar" })).toBeUndefined();
  });

  test("a numeric or a time type whose precision or scale the row left NULL says nothing rather than a default", () => {
    expect(mssqlDeclaredType(facts("decimal", 9, null, null))).toBeUndefined();
    expect(mssqlDeclaredType(facts("decimal", 9, 12, null))).toBeUndefined();
    expect(mssqlDeclaredType(facts("datetime2", 7, 23, null))).toBeUndefined();
  });
});
