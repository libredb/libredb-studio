import { describe, expect, test } from "bun:test";
import { isNonFiniteWord, nonFiniteWord } from "@/lib/non-finite";

describe("nonFiniteWord", () => {
  test("names the three numbers JSON has no form for", () => {
    expect(nonFiniteWord(Number.NaN)).toBe("NaN");
    expect(nonFiniteWord(Number.POSITIVE_INFINITY)).toBe("Infinity");
    expect(nonFiniteWord(Number.NEGATIVE_INFINITY)).toBe("-Infinity");
  });

  test("answers nothing for a finite number, zero and the extremes included", () => {
    for (const finite of [0, -0, 1.5, -2, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE]) {
      expect(nonFiniteWord(finite)).toBeUndefined();
    }
  });
});

describe("isNonFiniteWord", () => {
  test("is true for exactly the three words, spelled as they are written", () => {
    expect(["NaN", "Infinity", "-Infinity"].every(isNonFiniteWord)).toBe(true);
    for (const other of ["nan", "infinity", "-infinity", "+Infinity", "Inf", "", Number.NaN, null]) {
      expect(isNonFiniteWord(other)).toBe(false);
    }
  });
});
