import { describe, expect, test } from "bun:test";
import { appendResultPage, onlyAppendsTo, type ShownResult } from "@/lib/results/append-page";
import type { QueryResult } from "@/lib/types";

const vectors = { emb: { kind: "dense", dtype: "float32", dimension: 3 } } as const;
const shownOf = (more: Partial<ShownResult> = {}): ShownResult => ({
  rows: [{ n: 1 }, { n: 2 }],
  fields: ["n"],
  ...more,
});
const pageOf = (more: Partial<QueryResult> = {}): QueryResult => ({
  rows: [{ n: 3 }],
  fields: ["n"],
  rowCount: 1,
  executionTime: 7,
  pagination: { limit: 2, offset: 2, hasMore: false, totalReturned: 1, wasLimited: false },
  ...more,
});

describe("appendResultPage", () => {
  test("rows are concatenated after the rows on screen and rowCount is the merged count", () => {
    expect(appendResultPage(shownOf(), pageOf())).toEqual({
      rows: [{ n: 1 }, { n: 2 }, { n: 3 }],
      fields: ["n"],
      rowCount: 3,
      executionTime: 7,
      pagination: { limit: 2, offset: 2, hasMore: false, totalReturned: 1, wasLimited: false },
    });
  });
  test("an empty page that names no fields keeps the fields the rows are rendered under", () => {
    const merged = appendResultPage(shownOf(), pageOf({ rows: [], fields: [], rowCount: 0 }));
    expect(merged.fields).toEqual(["n"]);
    expect(merged.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(merged.rowCount).toBe(2);
  });
  test("a page that names fields is believed", () => {
    expect(appendResultPage(shownOf(), pageOf({ fields: ["n", "m"] })).fields).toEqual(["n", "m"]);
  });
  test("a page that names other fields adds them after the rows' own, which stay", () => {
    const merged = appendResultPage(shownOf({ fields: ["type", "email"] }), pageOf({ fields: ["type", "total"] }));
    expect(merged.fields).toEqual(["type", "email", "total"]);
  });
  test("a field only the rows on screen have keeps its declared type and vector, and the page's own are believed", () => {
    const merged = appendResultPage(
      shownOf({ fields: ["n", "emb"], columnTypes: { n: "int4", emb: "vector" }, vectorColumns: vectors }),
      pageOf({
        fields: ["n", "v"],
        columnTypes: { n: "int8", v: "vector" },
        vectorColumns: { v: { kind: "dense", dtype: "float32", dimension: 2 } },
      }),
    );
    expect(merged.columnTypes).toEqual({ n: "int8", emb: "vector", v: "vector" });
    expect(merged.vectorColumns).toEqual({ ...vectors, v: { kind: "dense", dtype: "float32", dimension: 2 } });
  });
  test("a page that declares no vectorColumns keeps the rows' declaration", () => {
    expect(appendResultPage(shownOf({ vectorColumns: vectors }), pageOf()).vectorColumns).toEqual(vectors);
  });
  test("a page that declares its own vectorColumns is believed", () => {
    const own = { v: { kind: "dense", dtype: "float32", dimension: 2 } } as const;
    expect(appendResultPage(shownOf({ vectorColumns: vectors }), pageOf({ vectorColumns: own })).vectorColumns).toEqual(
      own,
    );
  });
  test("with no declaration on either side the key is absent, not undefined", () => {
    expect(Object.hasOwn(appendResultPage(shownOf(), pageOf()), "vectorColumns")).toBe(false);
  });
  test("every other key comes from the newest page, and nothing else is carried", () => {
    const shown = {
      ...shownOf(),
      rowCount: 2,
      executionTime: 3,
      warnings: [{ message: "old" }],
      columnTypes: { n: "int4" },
    };
    const page = { ...pageOf({ executionTime: 9 }), inTransaction: true } as QueryResult;
    const merged = appendResultPage(shown, page);
    expect(merged.executionTime).toBe(9);
    expect(merged.pagination).toEqual({ limit: 2, offset: 2, hasMore: false, totalReturned: 1, wasLimited: false });
    expect(Object.hasOwn(merged, "warnings")).toBe(false);
    expect(Object.hasOwn(merged, "columnTypes")).toBe(false);
    expect((merged as QueryResult & { inTransaction?: boolean }).inTransaction).toBe(true);
  });
  test("neither input is changed", () => {
    const shown = shownOf();
    const page = pageOf();
    const merged = appendResultPage(shown, page);
    expect(shown.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(page.rows).toEqual([{ n: 3 }]);
    expect(merged.rows).not.toBe(shown.rows);
  });
});

describe("onlyAppendsTo", () => {
  const shown = shownOf({ fields: ["n", "m"] });

  test("holds for a page appended to the rows, for an empty one and for the same result", () => {
    expect(onlyAppendsTo(shown, appendResultPage(shown, pageOf({ fields: ["n", "k"] })))).toBe(true);
    expect(onlyAppendsTo(shown, appendResultPage(shown, pageOf({ rows: [], fields: [] })))).toBe(true);
    expect(onlyAppendsTo(shown, shown)).toBe(true);
  });
  test("does not hold for the same statement run again, whose equal rows are other rows", () => {
    expect(onlyAppendsTo(shown, { ...shown, rows: [{ n: 1 }, { n: 2 }, { n: 3 }] })).toBe(false);
  });
  test("does not hold where a row on screen is gone or a page stands before it", () => {
    expect(onlyAppendsTo(shown, { ...shown, rows: shown.rows.slice(0, 1) })).toBe(false);
    expect(onlyAppendsTo(shown, { ...shown, rows: [{ n: 0 }, ...shown.rows] })).toBe(false);
  });
  test("does not hold where a field of the rows on screen is no longer named", () => {
    expect(onlyAppendsTo(shown, { fields: ["n"], rows: [...shown.rows, { n: 3 }] })).toBe(false);
  });
});
