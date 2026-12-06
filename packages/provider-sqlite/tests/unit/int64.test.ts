/**
 * SQLite's 64-bit integer boundary, as the package's own copy states it (src/int64.ts), held to the table of inputs
 * Studio's suite held its shared module to (tests/unit/db/sqlite-int64.test.ts at the parent of the move), ported by
 * title: the rule itself, and the same table through the driver's own bind surface.
 *
 * The third part of Studio's suite, the source guard that keeps the rule stated once under Studio's provider tree, is
 * Studio's own and is not ported: the package's copy is the second consumer libSQL's move decided to allow (decision D4).
 */
import { describe, expect, test } from "bun:test";
import { normalizeSQLiteBigInt, toSQLiteBindValue } from "../../src/driver";
import { fitsJavaScriptNumber, isSQLiteInt64Digits } from "../../src/int64";

// ============================================================================
// The shapes, once
//
// Every row is measured against the shared module AND against the SQLite driver below,
// so the table is written here and nowhere else in this file.
// ============================================================================

/** A value the read can print as digits, so the bind must send it back as an integer. */
const CONVERTED: [label: string, digits: string][] = [
  ["2^53 exactly, the first value the read prints as digits", "9007199254740992"],
  ["the classic past-2^53 key", "9007199254740993"],
  ["its negative", "-9007199254740993"],
  ["2^53 negated", "-9007199254740992"],
  ["a wide but ordinary 19-digit key", "1234567890123456789"],
  ["INT64's maximum", "9223372036854775807"],
  ["INT64's minimum", "-9223372036854775808"],
];

/**
 * A value that must stay TEXT. Each is either a shape the read cannot print, or one
 * it prints as a NUMBER rather than digits - in both cases the string reaching the
 * bind is the caller's own text and converting it would break a textual key.
 */
const STAYS_TEXT: [label: string, value: string][] = [
  ["inside the safe range, where the read prints a number", "9007199254740991"],
  ["the safe range's negative edge", "-9007199254740991"],
  ["a small integer's digits", "7"],
  ["zero", "0"],
  ["a single leading zero", "007"],
  ["many leading zeros", "0009007199254740993"],
  ["a leading plus", "+9007199254740993"],
  ["a signed value with leading zeros", "-0009007199254740993"],
  ["leading whitespace", " 9007199254740993"],
  ["trailing whitespace", "9007199254740993 "],
  ["the empty string", ""],
  ["a lone minus", "-"],
  ["a trailing .0", "9007199254740993.0"],
  ["exponent form", "9e15"],
  ["exponent form spelled out in full", "9.007199254740993e15"],
  ["hexadecimal", "0x1fffffffffffff1"],
  ["digits with a tail", "9007199254740993x"],
  ["one past INT64's maximum", "9223372036854775808"],
  ["one past INT64's minimum", "-9223372036854775809"],
  ["twenty digits", "12345678901234567890"],
  ["far wider than 64 bits", "99999999999999999999"],
];

// ============================================================================
// 1. The rule itself
// ============================================================================

describe("isSQLiteInt64Digits()", () => {
  test.each(CONVERTED)("%s (%s) is a shape the read printed", (_label, digits) => {
    expect(isSQLiteInt64Digits(digits)).toBe(true);
  });

  test.each(STAYS_TEXT)("%s (%j) is not", (_label, value) => {
    expect(isSQLiteInt64Digits(value)).toBe(false);
  });

  // The predicate's whole claim is that it is the read's exact inverse, so the two are
  // composed here rather than sampled: whatever the read prints as DIGITS it accepts,
  // and whatever the read prints as a NUMBER it must refuse.
  test("accepts exactly what the read prints as digits, and nothing it prints as a number", () => {
    for (const [, digits] of CONVERTED) {
      const printed = normalizeSQLiteBigInt(BigInt(digits));
      expect(typeof printed).toBe("string");
      expect(isSQLiteInt64Digits(String(printed))).toBe(true);
    }
    for (const digits of ["0", "1", "-1", "9007199254740991", "-9007199254740991"]) {
      expect(typeof normalizeSQLiteBigInt(BigInt(digits))).toBe("number");
      expect(isSQLiteInt64Digits(digits)).toBe(false);
    }
  });

  // The 19-digit pattern admits values INT64 cannot hold (9999999999999999999 is
  // nineteen digits and past the maximum), so the bound check is not redundant.
  test("refuses a 19-digit value the pattern admits but a row cannot hold", () => {
    expect(isSQLiteInt64Digits("9999999999999999999")).toBe(false);
    expect(isSQLiteInt64Digits("-9999999999999999999")).toBe(false);
    expect(isSQLiteInt64Digits("9223372036854775807")).toBe(true);
  });
});

describe("fitsJavaScriptNumber()", () => {
  // Written as BigInt("...") rather than as a literal because tsconfig targets ES2017,
  // where a `123n` literal is a compile error.
  test.each([
    ["zero", "0", true],
    ["one", "1", true],
    ["the safe maximum", "9007199254740991", true],
    ["the safe minimum", "-9007199254740991", true],
    ["one past the safe maximum", "9007199254740992", false],
    ["one past the safe minimum", "-9007199254740992", false],
    ["INT64's maximum", "9223372036854775807", false],
    ["INT64's minimum", "-9223372036854775808", false],
  ] as [string, string, boolean][])("%s", (_label, digits, expected) => {
    expect(fitsJavaScriptNumber(BigInt(digits))).toBe(expected);
  });

  // The boundary is the one thing a copy gets wrong by one, so it is walked rather than
  // sampled, and checked against the runtime's own answer instead of a restated bound.
  // Note what a round trip would NOT catch: 2^53 survives `BigInt(Number(x))` exactly,
  // and is still unsafe, because 2^53 + 1 collapses onto it.
  test("admits a value exactly when the runtime calls it a safe integer", () => {
    const one = BigInt(1);
    const last = BigInt("9007199254740996");
    for (let value = BigInt("9007199254740988"); value <= last; value += one) {
      for (const signed of [value, -value]) {
        expect(fitsJavaScriptNumber(signed)).toBe(Number.isSafeInteger(Number(signed)));
      }
    }
  });
});

// ============================================================================
// 2. One table, through the SQLite driver's own surface
//
// The SQLite driver's surface is `toSQLiteBindValue`, which answers a real `bigint`
// because that is what node:sqlite binds.
// ============================================================================

describe("the SQLite driver accepts back exactly what it hands out", () => {
  test.each(CONVERTED)("%s (%s) binds as an integer on the SQLite driver", (_label, digits) => {
    expect(toSQLiteBindValue(digits)).toBe(BigInt(digits));
  });

  test.each(STAYS_TEXT)("%s (%j) stays text on the SQLite driver", (_label, value) => {
    expect(toSQLiteBindValue(value)).toBe(value);
  });
});
