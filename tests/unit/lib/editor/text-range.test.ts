import { describe, expect, test } from "bun:test";
import { offsetsOf, rangeBetween, wholeRange } from "@/lib/editor/text-range";

const at = (startLine: number, startColumn: number, endLine: number, endColumn: number) => ({
  startLine,
  startColumn,
  endLine,
  endColumn,
});

describe("places in a text as the editor counts them", () => {
  test.each([
    ["", at(1, 1, 1, 1)],
    ["SELECT 1", at(1, 1, 1, 9)],
    ["a\nbc", at(1, 1, 2, 3)],
    ["a\r\nbc", at(1, 1, 2, 3)],
    ["a\rbc\n", at(1, 1, 3, 1)],
  ])("the whole of %j", (text, range) => {
    expect(wholeRange(text)).toEqual(range);
    expect(offsetsOf(text, range)).toEqual({ start: 0, end: text.length });
  });

  test.each(["\n", "\r\n", "\r"])("a part of a line and a part over lines, with %j between them", (eol) => {
    const text = ["SELECT a,", "  b", "FROM t"].join(eol);
    for (const [part, range] of [
      ["a,", at(1, 8, 1, 10)],
      [`a,${eol}  b`, at(1, 8, 2, 4)],
      [`  b${eol}`, at(2, 1, 3, 1)],
    ] as const) {
      const start = text.indexOf(part);
      expect(rangeBetween(text, start, start + part.length)).toEqual(range);
      expect(offsetsOf(text, range)).toEqual({ start, end: start + part.length });
    }
  });

  test("a place the text does not have is none", () => {
    expect(offsetsOf("ab\ncd", at(1, 1, 3, 1))).toBeNull();
    expect(offsetsOf("ab\ncd", at(1, 4, 2, 1))).toBeNull();
  });
});
