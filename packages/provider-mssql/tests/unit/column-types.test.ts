/**
 * The declared types of a SQL Server result: the SQL Server case of Studio's column type tests
 * (tests/unit/lib/db/column-types.test.ts at 99045ca7a), moved with the copy of the wrapper.
 */
import { describe, expect, test } from "bun:test";
import { mssqlColumnTypes } from "../../src/column-types";

describe("mssqlColumnTypes", () => {
  test("the declaration is read off a type object and off a type factory alike", () => {
    const factory = Object.assign(() => ({}), { declaration: "nvarchar" });
    expect(mssqlColumnTypes({ id: { type: { declaration: "bigint" } }, name: { type: factory }, x: {} })).toEqual({
      columnTypes: { id: "bigint", name: "nvarchar" },
    });
    expect(mssqlColumnTypes(undefined)).toEqual({});
  });

  test("a declaration that is no string declares nothing, and no column declaring one leaves columnTypes absent", () => {
    expect(mssqlColumnTypes({ n: { type: { declaration: 7 } } })).toEqual({});
  });
});
