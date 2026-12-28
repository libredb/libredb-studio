import { describe, expect, test } from "bun:test";
import { type ShownValue, textCellOrder } from "@/components/results-grid/text-sort";

/** What the grid shows, for the values of these tests: text and numbers as they are, anything else as JSON. */
const shownAsIs = (value: unknown): ShownValue =>
  typeof value === "string" || typeof value === "number" ? value : JSON.stringify(value);

/** The cells as the grid lists them, which turns the answer of a comparison round for a descending sort. */
function sorted(
  cells: unknown[],
  direction: "ascending" | "descending" = "ascending",
  shown: (value: unknown) => ShownValue = shownAsIs,
): unknown[] {
  const order = textCellOrder(
    cells.map((cell) => ({ cell })),
    "cell",
    shown,
  );
  const descending = direction === "descending";
  return cells
    .map((cell) => ({ cell, key: order.key(cell) }))
    .sort((a, b) => (descending ? -1 : 1) * order.compare(a.key, b.key, descending))
    .map(({ cell }) => cell);
}

describe("the order of a column by what its cells show", () => {
  test("does not depend on case, and reads a number inside a text by its value", () => {
    expect(sorted(["item10", "Zeynep", "ahmet", "item2", "Ali"])).toEqual([
      "ahmet",
      "Ali",
      "item2",
      "item10",
      "Zeynep",
    ]);
  });

  test("puts a letter outside ASCII beside its plain letter, not after z", () => {
    expect(sorted(["zebra", "çınar", "Cem", "İzmir", "elma", "étage"])).toEqual([
      "Cem",
      "çınar",
      "elma",
      "étage",
      "İzmir",
      "zebra",
    ]);
  });

  test("keeps equal numbers of different spelling together", () => {
    expect(sorted(["7", "007", "7", "8", "007"])).toEqual(["007", "007", "7", "7", "8"]);
  });

  test("keeps NULL after every text in both directions", () => {
    const cells = ["d", null, "a", undefined, "c", null, "b", ""];
    expect(sorted(cells)).toEqual(["", "a", "b", "c", "d", null, undefined, null]);
    expect(sorted(cells, "descending")).toEqual(["d", "c", "b", "a", "", null, undefined, null]);
  });

  test("orders the numbers of a column by value, before its texts", () => {
    const cells = ["9", 10, -5, null, 1.5, "abc", -10, 1.25];
    expect(sorted(cells)).toEqual([-10, -5, 1.25, 1.5, 10, "9", "abc", null]);
    expect(sorted(cells, "descending")).toEqual(["abc", "9", 10, 1.5, 1.25, -5, -10, null]);
    expect(sorted(["-9", 3, "-10", 1])).toEqual([1, 3, "-10", "-9"]);
  });

  test("orders any other value by the text shown for it", () => {
    expect(sorted([{ n: 10 }, { n: 2 }, null, { n: 1 }])).toEqual([{ n: 1 }, { n: 2 }, { n: 10 }, null]);
    expect(sorted([true, null, false, true])).toEqual([false, true, true, null]);
  });

  test("orders by the masks alone where masks are shown", () => {
    const masks: Record<string, string> = { alice: "c***", bob: "a***", charlie: "b***" };
    expect(sorted(["alice", "bob", null, "charlie"], "ascending", (value) => masks[String(value)])).toEqual([
      "bob",
      "charlie",
      "alice",
      null,
    ]);
  });
});

/** A person reads 1.25 as less than 1.5, however many places a number is written with, and 1.10.0 as later than 1.9.0. */
describe("a number with a point inside a text", () => {
  test.each([
    ["sizes", ["1.25 GB", "1.5 GB", "2 GB", "10 GB"]],
    ["percentages, some without a fraction", ["5%", "5.25%", "5.5%", "10%"]],
    ["fractions of many places", ["0.3 s", "0.30000000000000001 s", "0.30000000000000004 s", "0.31 s"]],
    ["ranges", ["[1.25,5)", "[1.5,5)", "[10,20)"]],
    ["points on a map", ["POINT(1.25 2)", "POINT(1.5 2)", "POINT(10 2)"]],
    ["clock times", ["10:00:00", "10:00:00.12345", "10:00:00.25", "10:00:00.5", "10:00:01"]],
    ["clock times with a zone", ["10:00:00+02", "10:00:00.25+02", "10:00:00.5+02", "10:00:01+02"]],
    ["clock times in UTC", ["10:00:00Z", "10:00:00.250Z", "10:00:00.5Z", "10:00:01Z"]],
    ["versions", ["v1.2.0", "v1.9.0", "v1.10.0", "v2.0.0"]],
    ["addresses", ["9.9.9.9", "10.0.0.2", "10.0.0.10", "192.168.1.1"]],
  ])("puts %s in order", (_kind, inOrder) => {
    expect(sorted(inOrder.toReversed())).toEqual(inOrder);
    expect(sorted(inOrder, "descending")).toEqual(inOrder.toReversed());
  });

  test("is a fraction after a single point, in a version too", () => {
    expect(sorted(["v16.4", "v16.10", "v17.0"])).toEqual(["v16.10", "v16.4", "v17.0"]);
  });

  test("counts in the text shown for a document", () => {
    const inOrder = [{ price: 1 }, { price: 1.25 }, { price: 1.5 }, { price: 10 }];
    expect(sorted(inOrder.toReversed())).toEqual(inOrder);
  });

  /** Looked for from every digit of the run, the point it does not have cost seconds on this text. */
  test("is looked for once in a long run of digits", () => {
    const cells = ["9".repeat(100_000), "n/a"];
    const start = performance.now();
    expect(sorted(cells)).toEqual(cells);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

/** A file is often imported into columns of text. */
describe("a column of texts that are all numbers", () => {
  test.each([
    ["coordinates", ["-73.98", "-73.97", "-9.5", "2.35", "41.00527", "41.0082", "41.01", "41.1"]],
    ["numbers with a decimal comma", ["-3,5", "1,25", "1,5", "9,9", "12,5", "100"]],
    ["numbers past the exact ones of a double", ["9007199254740992", "9007199254740993", "100000000000000000"]],
    ["numbers of one length", ["-9007199254740993", "-9007199254740992"]],
    ["numbers with an exponent", ["1e-05", "0.5", "2.5", "1e3"]],
  ])("sorts %s by value", (_kind, inOrder) => {
    expect(sorted(inOrder.toReversed())).toEqual(inOrder);
    expect(sorted(inOrder, "descending")).toEqual(inOrder.toReversed());
  });

  test("keeps its empty texts together, before the numbers, so that the largest number leads a descending sort", () => {
    const cells = ["", "2", null, "-10", "", "-9"];
    expect(sorted(cells)).toEqual(["", "", "-10", "-9", "2", null]);
    expect(sorted(cells, "descending")).toEqual(["2", "-9", "-10", "", "", null]);
  });
});

/** Many identifiers begin with the time they were made at, so their order by character is the order of their making. */
describe("a column of identifiers", () => {
  test.each([
    ["UUIDs", ["019f2a10-0000-7000-8000-000000000001", "0190ffff-0000-7000-8000-000000000001"]],
    ["UUIDs in braces", ["{019f2a10-0000-7000-8000-000000000001}", "{0190ffff-0000-7000-8000-000000000001}"]],
    ["object ids", ["694f1f77bcf86cd799439011", "694ff000bcf86cd799439011", "694100ffbcf86cd799439011"]],
    ["ULIDs", ["01KDJ5X0000000000000000000", "01KDJ50X000000000000000000", "01KDJ4ZZ000000000000000000"]],
    ["KSUIDs", ["37aQ0000000000000000000000z", "37Zf0000000000000000000000z", "379X0000000000000000000000z"]],
    ["keys with a prefix", ["user_01KDJ5X0000000000000", "user_01KDJ50X000000000000", "user_01KDJ4ZZ000000000000"]],
    ["hardware addresses", ["00:1b:21:1f:00:01", "00:1b:21:0a:00:01", "00:1b:21:10:00:01", "00:1b:21:09:00:01"]],
    ["IPv6 addresses", ["2001:0db8:0000:0000:0000:0000:0000:001f", "2001:0db8:0000:0000:0000:0000:0000:0010"]],
    ["binary values", ["\\x1f000000", "\\x0a010203", "\\x10000000"]],
    ["keys of sixteen characters", ["key_19F0A0000001", "key_190FF0000001"]],
    ["commit hashes", ["019f2a1", "0190fff", "1e10000", "2b00000"]],
    ["hashes of six digits", ["19f2a1", "190fff"]],
    ["colors", ["#1f0000", "#0a0102", "#100000"]],
    ["short values in hexadecimal", ["0x1F", "0x0A", "0x10"]],
  ])("sorts %s by character, whatever else is missing or empty", (_kind, identifiers) => {
    const byCharacter = identifiers.toSorted();
    expect(sorted([null, ...identifiers, ""])).toEqual(["", ...byCharacter, null]);
    expect(sorted([null, "", ...identifiers], "descending")).toEqual([...byCharacter.toReversed(), "", null]);
  });

  test("is told from names with numbers in them by its length, which is one and not a short one", () => {
    expect(sorted(["warehouse-10-north", "warehouse-9-north"])).toEqual(["warehouse-9-north", "warehouse-10-north"]);
    expect(sorted(["ward-10-east", "ward-9-north"])).toEqual(["ward-9-north", "ward-10-east"]);
    expect(sorted(["ab10c", "ab9c1"])).toEqual(["ab9c1", "ab10c"]);
  });
});
