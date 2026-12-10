/**
 * The declared column types collector of the sql entry: a result's declared types keyed by column name, absent rather
 * than empty when no column declared one. The readers of each driver's answer are their engines' own and are tested
 * with them.
 */

import { describe, expect, test } from "bun:test";
import { declaredColumnTypes } from "@libredb/provider-sdk/sql";

describe("declaredColumnTypes", () => {
  test("omits the key entirely when no column declared a type", () => {
    expect(declaredColumnTypes([["a", undefined]])).toEqual({});
  });

  test("keeps only the columns that declared one", () => {
    expect(
      declaredColumnTypes([
        ["a", "bigint"],
        ["b", undefined],
      ]),
    ).toEqual({ columnTypes: { a: "bigint" } });
  });

  test("an empty column list declares nothing", () => {
    expect(declaredColumnTypes([])).toEqual({});
  });

  test("the last declaration wins for a duplicated column name", () => {
    // `SELECT 1 AS c, 'x' AS c` really declares two columns called `c`, and the row
    // object the driver builds keeps the LAST one's value - so the last one's type is
    // the one that describes what the grid shows.
    expect(
      declaredColumnTypes([
        ["c", "integer"],
        ["c", "text"],
      ]),
    ).toEqual({ columnTypes: { c: "text" } });
  });

  test("a column named __proto__ becomes an own property, not the prototype", () => {
    const built = declaredColumnTypes([["__proto__", "text"]]);
    expect(Object.hasOwn(built.columnTypes!, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(built.columnTypes!)).toBe(Object.prototype);
  });
});
