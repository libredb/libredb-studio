/**
 * The declared types of an Oracle result: the Oracle case of Studio's column type tests
 * (tests/unit/lib/db/column-types.test.ts at 06446c4c0), moved with the copy of the wrapper.
 */
import { describe, expect, test } from "bun:test";
import { oracleColumnTypes } from "../../src/column-types";

describe("oracleColumnTypes", () => {
  test("dbTypeName is Oracle's own spelling, taken as it comes", () => {
    expect(oracleColumnTypes([{ name: "ID", dbTypeName: "NUMBER" }, { name: "X" }])).toEqual({
      columnTypes: { ID: "NUMBER" },
    });
    expect(oracleColumnTypes(undefined)).toEqual({});
  });

  test("a dbTypeName that is no string declares nothing, and no column declaring one leaves columnTypes absent", () => {
    expect(oracleColumnTypes([{ name: "N", dbTypeName: 2010 }])).toEqual({});
  });
});
