/**
 * A result row read positionally and keyed by the result's unique column names, so a repeated or unnamed column keeps
 * its own value, and a row of another width is refused with the caller's own error.
 */
import { describe, expect, test } from "bun:test";
import { keyRowsByPosition } from "@libredb/provider-sdk/rows";

/** A refusal for the cases whose rows all fit: called, it fails the test with the sentence it was given. */
const unreached = (message: string): Error => {
  throw new Error(`no row was expected to be refused: ${message}`);
};

describe("keyRowsByPosition", () => {
  test("each value lands under the name at its own position", () => {
    expect(
      keyRowsByPosition(
        ["a", "a (2)"],
        [
          [1, 2],
          [3, 4],
        ],
        unreached,
      ),
    ).toEqual([
      { a: 1, "a (2)": 2 },
      { a: 3, "a (2)": 4 },
    ]);
    expect(keyRowsByPosition(["a"], [], unreached)).toEqual([]);
  });

  test("a column named __proto__ is an own key, not the row's prototype", () => {
    const [row] = keyRowsByPosition(["__proto__"], [[{ polluted: true }]], unreached);

    expect(Object.hasOwn(row as object, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect((row as { polluted?: boolean }).polluted).toBeUndefined();
  });

  test("a row whose value count differs from the column count is refused with the error the caller builds from the sentence, never padded or cut", () => {
    for (const misfit of [[3], [3, 4, 5]]) {
      const sentences: string[] = [];
      const refusal = new Error("the caller's own error");
      let thrown: unknown;
      try {
        keyRowsByPosition(["a", "b"], [[1, 2], misfit], (message) => {
          sentences.push(message);
          return refusal;
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(refusal);
      expect(sentences).toEqual([`Row 2 carries ${misfit.length} values for 2 result columns`]);
    }
  });
});
