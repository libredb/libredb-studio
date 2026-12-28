/**
 * The statements of a script's answer (src/lib/api/script-answer.ts): between them they hold at most what one page of a
 * result may, the rows of the earliest giving way to the ones of the newest.
 */
import { describe, expect, test } from "bun:test";
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { scriptStatements, type StatementResult } from "@/lib/api/script-answer";
import type { JsonCellText } from "@/lib/types";

/** What a page may hold, less `bytes`. */
const pageLess = (bytes: number): number => PAGE_MAX_BYTES - bytes;

/** The answered statement `index`, of two rows. */
const statement = (index: number) => ({
  index,
  sql: `SELECT ${index}`,
  startLine: index + 1,
  status: "success" as const,
  rows: [{ n: index }, { n: index }],
  fields: ["n"],
  rowCount: 9,
  pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
  executionTime: 1,
});

/** `statement(index)` once its rows gave way, after the warnings `own` of its own. */
const gaveWay = (index: number, own: readonly { message: string }[] = []) => ({
  ...statement(index),
  rows: [],
  pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 0, wasLimited: true },
  warnings: [
    ...own,
    {
      message:
        "This statement ran, but the rows of the statements after it fill what the answer of a script may hold, so its own are not in it. Run it alone to see them.",
    },
  ],
});

/** The entries of a script that answered `sizes`, the rows and the texts of each. */
function entriesOf(sizes: readonly (readonly [rowBytes: number, textBytes: number])[]): readonly StatementResult[] {
  const statements = scriptStatements();
  for (const [index, [rowBytes, textBytes]] of sizes.entries()) {
    statements.answered(statement(index), { rowBytes, textBytes });
  }
  return statements.entries;
}

describe("the statements of a script's answer", () => {
  test("each keeps its rows as long as together they fit in one page", () => {
    expect(
      entriesOf([
        [10, 0],
        [pageLess(30), 0],
        [15, 5],
      ]),
    ).toEqual([statement(0), statement(1), statement(2)]);
  });

  test("the rows of the earliest give way until the ones of the newest and its texts fit, and it says so", () => {
    expect(
      entriesOf([
        [10, 0],
        [pageLess(30), 0],
        [15, 6],
      ]),
    ).toEqual([gaveWay(0), statement(1), statement(2)]);
    // Rows of 41 bytes past the page: the first gives 10 and the second the rest.
    expect(
      entriesOf([
        [10, 0],
        [40, 0],
        [30, 0],
        [pageLess(39), 0],
      ]),
    ).toEqual([gaveWay(0), gaveWay(1), statement(2), statement(3)]);
  });

  test("the newest keeps its rows whatever they take, and one that holds none has none to give", () => {
    const statements = scriptStatements();
    const write = { ...statement(0), rows: [] };
    statements.answered(write, { rowBytes: 0, textBytes: 0 });
    statements.answered({ ...statement(1), warnings: [{ message: "its own" }] }, { rowBytes: 10, textBytes: 0 });
    statements.answered(statement(2), { rowBytes: PAGE_MAX_BYTES, textBytes: 0 });
    expect(statements.entries).toEqual([write, gaveWay(1, [{ message: "its own" }]), statement(2)]);

    // A statement whose rows gave way has none left for the next one.
    statements.answered(statement(3), { rowBytes: 1, textBytes: 0 });
    expect(statements.entries).toEqual([write, gaveWay(1, [{ message: "its own" }]), gaveWay(2), statement(3)]);
  });

  test("a failed statement holds no rows and takes none", () => {
    const statements = scriptStatements();
    const failed = {
      index: 1,
      sql: "SELECT 1",
      startLine: 2,
      status: "error" as const,
      executionTime: 1,
      error: "no such table",
    };
    statements.answered(statement(0), { rowBytes: PAGE_MAX_BYTES, textBytes: 0 });
    statements.failed(failed);
    expect(statements.entries).toEqual([statement(0), failed]);
  });

  test("no entry holds the texts of its rows' documents, which the answer states in its main result", () => {
    const jsonTexts: JsonCellText[] = [{ row: 0, column: 0, text: "[0.33333333333333333333]" }];
    const statements = scriptStatements();
    const answered = { ...statement(0), jsonTexts };
    statements.answered(answered, { rowBytes: 10, textBytes: 24 });
    expect(statements.entries).toEqual([statement(0)]);
    expect(answered.jsonTexts).toBe(jsonTexts);
  });
});
