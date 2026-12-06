/**
 * A result row read positionally and keyed by the result's unique column names, so a
 * repeated or unnamed column keeps its own value.
 */
import { describe, expect, test } from "bun:test";
import { keyRowsByPosition } from "@libredb/provider-sdk/rows";

/** No case here has a row to refuse. */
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

    expect(Object.hasOwn(row, "__proto__")).toBe(true);
    expect((row as { polluted?: boolean }).polluted).toBeUndefined();
  });
});
