/**
 * The statements of a script's answer (src/lib/api/script-answer.ts): between them they hold at most what one page of a
 * result may, the rows of the earliest giving way to the ones of the newest and let go of; and while the script runs its
 * next statement, any of the ones before it gives way where another answer needs its memory.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { PAGE_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { HeldRows } from "@/lib/api/held-rows";
import { type AnsweredStatement, scriptStatements, type StatementResult } from "@/lib/api/script-answer";
import type { JsonCellText } from "@/lib/types";

/** What a page may hold, less `bytes`. */
const pageLess = (bytes: number): number => PAGE_MAX_BYTES - bytes;

/**
 * The statements whose rows were let go of, the ones whose rows are held alone from then on, and what lets go of the
 * ones their script can do without.
 */
let dropped: number[] = [];
let alone: number[] = [];
let spares = new Map<number, () => void>();
beforeEach(() => {
  dropped = [];
  alone = [];
  spares = new Map();
});

/** The answered statement `index`, whose rows take `bytes`. */
const statement = (index: number, bytes: number) => ({
  index,
  sql: `SELECT ${index}`,
  startLine: index + 1,
  status: "success" as const,
  rows: new HeldRows(
    {
      length: 2,
      bytes,
      drop: () => dropped.push(index),
      alone: () => alone.push(index),
      spare: (giveWay) => (giveWay === undefined ? spares.delete(index) : spares.set(index, giveWay)),
    },
    [],
    [],
  ),
  fields: ["n"],
  rowCount: 9,
  pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 2, wasLimited: false },
  executionTime: 1,
});

/** What an entry is of a statement that keeps its rows. */
const kept = (index: number, bytes: number) => ({
  ...statement(index, bytes),
  rows: expect.objectContaining({ length: 2, bytes }),
});

const SCRIPT_IS_FULL =
  "This statement ran, but the rows of the statements after it fill what the answer of a script may hold, so its own are not in it. Run it alone to see them.";
const NEEDED_ELSEWHERE =
  "This statement ran, but before the script ended the server needed the memory its rows took, so they are not in the answer. Run it alone to see them.";

/** What the entry of the statement `index` is once its rows gave way, for `message`, after the warnings `own` of its own. */
const gaveWay = (index: number, message = SCRIPT_IS_FULL, own: readonly { message: string }[] = []) => ({
  ...statement(index, 0),
  rows: [],
  pagination: { limit: 500, offset: 0, hasMore: false, totalReturned: 0, wasLimited: true },
  warnings: [...own, { message }],
});

/** The entries of a script whose statements answered `sizes`, what the rows and the texts of each take. */
function entriesOf(sizes: readonly (readonly [rowBytes: number, textBytes: number])[]): readonly StatementResult[] {
  const statements = scriptStatements();
  for (const [index, [rowBytes, textBytes]] of sizes.entries()) {
    statements.answered(statement(index, rowBytes), textBytes);
  }
  return statements.end().entries;
}

describe("the statements of a script's answer", () => {
  test("each keeps its rows as long as together they fit in one page", () => {
    expect(
      entriesOf([
        [10, 0],
        [pageLess(30), 0],
        [15, 5],
      ]),
    ).toEqual([kept(0, 10), kept(1, pageLess(30)), kept(2, 15)]);
    expect(dropped).toEqual([]);
  });

  test("the rows of the earliest give way until the ones of the newest and its texts fit, and it says so", () => {
    expect(
      entriesOf([
        [10, 0],
        [pageLess(30), 0],
        [15, 6],
      ]),
    ).toEqual([gaveWay(0), kept(1, pageLess(30)), kept(2, 15)]);
    // Rows of 41 bytes past the page: the first gives 10 and the second the rest.
    expect(
      entriesOf([
        [10, 0],
        [40, 0],
        [30, 0],
        [pageLess(39), 0],
      ]),
    ).toEqual([gaveWay(0), gaveWay(1), kept(2, 30), kept(3, pageLess(39))]);
    // The rows of the first script's earliest, then of this one's two.
    expect(dropped).toEqual([0, 0, 1]);
  });

  test("the newest keeps its rows whatever they take, and one that holds none has none to give", () => {
    const statements = scriptStatements();
    statements.answered(statement(0, 0), 0);
    statements.answered({ ...statement(1, 10), warnings: [{ message: "its own" }] }, 0);
    statements.answered(statement(2, PAGE_MAX_BYTES), 0);
    expect(dropped).toEqual([1]);

    // A statement whose rows gave way has none left for the next one.
    statements.answered(statement(3, 1), 0);
    const ownFirst = gaveWay(1, SCRIPT_IS_FULL, [{ message: "its own" }]);
    expect(statements.end().entries).toEqual([kept(0, 0), ownFirst, gaveWay(2), kept(3, 1)]);
    expect(dropped).toEqual([1, 2]);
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
    statements.answered(statement(0, PAGE_MAX_BYTES), 0);
    statements.failed(failed);
    const { entries, shown } = statements.end();
    expect(entries).toEqual([kept(0, PAGE_MAX_BYTES), failed]);
    // What the script answers as its own is the last statement that did not fail.
    expect(shown).toEqual(kept(0, PAGE_MAX_BYTES));
    expect(scriptStatements().end()).toEqual({ entries: [], shown: undefined });
  });

  test("the texts of the rows' documents are in the script's own result alone, which is the statement that answered last", () => {
    const jsonTexts: JsonCellText[] = [{ row: 0, column: 0, text: "[0.33333333333333333333]" }];
    const statements = scriptStatements();
    statements.answered({ ...statement(0, 10), jsonTexts }, 24);
    statements.answered({ ...statement(1, 10), jsonTexts }, 24);
    const { entries, shown } = statements.end();
    expect(entries).toEqual([kept(0, 10), kept(1, 10)]);
    expect(shown).toEqual({ ...kept(1, 10), jsonTexts });
    expect(shown?.rows).toBe(entries[1]?.rows);
  });

  test("the texts of a statement before the last are let go of once the next one answered, and its rows counted alone", () => {
    const jsonTexts: JsonCellText[] = [{ row: 0, column: 0, text: "[0.33333333333333333333]" }];
    const statements = scriptStatements();
    statements.answered({ ...statement(0, 10), jsonTexts }, 24);
    statements.next();
    expect(alone).toEqual([]);
    statements.answered(statement(1, 10), 0);
    statements.answered({ ...statement(2, 10), jsonTexts }, 24);
    // Its rows give way to the next statement's, so nothing of it is left to count.
    statements.answered(statement(3, PAGE_MAX_BYTES), 0);
    expect([alone, dropped]).toEqual([[0], [0, 1, 2]]);
  });

  test("while the script runs its next statement the rows of any before it give way where they are asked to, and it says so", () => {
    const jsonTexts: JsonCellText[] = [{ row: 0, column: 0, text: "[0.33333333333333333333]" }];
    const statements = scriptStatements();
    const answers: AnsweredStatement[] = [statement(0, 10), statement(1, 10), { ...statement(2, 10), jsonTexts }];
    statements.next();
    for (const answered of answers) {
      statements.answered(answered, 0);
      statements.next();
    }
    expect([...spares.keys()]).toEqual([0, 1, 2]);

    spares.get(1)?.();
    spares.get(2)?.();
    expect(dropped).toEqual([1, 2]);

    // The room they gave back is the script's again: the first keeps its rows beside a page less those.
    statements.answered(statement(3, pageLess(10)), 0);
    statements.next();
    spares.get(3)?.();
    const { entries, shown } = statements.end();
    expect(entries).toEqual([
      kept(0, 10),
      gaveWay(1, NEEDED_ELSEWHERE),
      gaveWay(2, NEEDED_ELSEWHERE),
      gaveWay(3, NEEDED_ELSEWHERE),
    ]);
    expect(shown).toEqual(gaveWay(3, NEEDED_ELSEWHERE));
  });

  test("the rows of the statement that answered last give way to nobody until the next one runs", () => {
    const statements = scriptStatements();
    statements.next();
    statements.answered(statement(0, 10), 0);
    statements.next();
    statements.answered(statement(1, 10), 0);
    expect([...spares.keys()]).toEqual([0]);

    // Nor does anything once no statement is left to run.
    const { entries, shown } = statements.end();
    expect(spares.size).toBe(0);
    expect(entries).toEqual([kept(0, 10), kept(1, 10)]);
    expect(shown).toEqual(kept(1, 10));
  });

  test("the script's own result goes without its texts where its rows gave way", () => {
    const jsonTexts: JsonCellText[] = [{ row: 0, column: 0, text: "[0.33333333333333333333]" }];
    const statements = scriptStatements();
    statements.answered({ ...statement(0, 10), jsonTexts }, 24);
    statements.next();
    spares.get(0)?.();

    // The statement after it failed, so it is the script's own.
    expect(statements.end().shown).toEqual(gaveWay(0, NEEDED_ELSEWHERE));
  });
});
