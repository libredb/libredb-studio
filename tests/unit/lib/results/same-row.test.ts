import { describe, expect, test } from "bun:test";
import { keepJsonTexts } from "@/lib/results/json-texts";
import { sameRow } from "@/lib/results/same-row";

/** One document cell as a tab holds it: parsed, with the engine's text kept beside it. */
const documentRow = (text: string) =>
  keepJsonTexts({
    rows: [{ id: 1, doc: { n: 0.1 } }],
    fields: ["id", "doc"],
    rowCount: 1,
    executionTime: 1,
    jsonTexts: [{ row: 0, column: 1, text }],
  }).rows[0];

describe("sameRow", () => {
  test("holds for the same row read again, documents, nulls and big integers included", () => {
    const read = () => ({ id: 1, doc: { tags: ["a"] }, note: null, big: BigInt("9007199254740993"), at: [BigInt(2)] });
    expect(sameRow(read(), read())).toBe(true);
  });

  test("tells a row that names another column, or one more, from the row it is compared with", () => {
    expect(sameRow({ id: 1 }, { id: 1, note: "x" })).toBe(false);
    expect(sameRow({ id: 1, note: "x" }, { id: 1 })).toBe(false);
    expect(sameRow({ id: 1, a: undefined }, { id: 1, b: undefined })).toBe(false);
  });

  test("tells a value from its text, and an absent one from an empty one", () => {
    expect(sameRow({ id: 1 }, { id: "1" })).toBe(false);
    expect(sameRow({ id: null }, { id: "" })).toBe(false);
    expect(sameRow({ id: null }, { id: {} })).toBe(false);
  });

  test("compares a document by the engine's text, whose digits the parse rounded", () => {
    expect(sameRow(documentRow('{"n":0.10000000000000000001}'), documentRow('{"n":0.10000000000000000001}'))).toBe(
      true,
    );
    expect(sameRow(documentRow('{"n":0.10000000000000000001}'), documentRow('{"n":0.10000000000000000002}'))).toBe(
      false,
    );
  });
});
