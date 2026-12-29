/**
 * One object's planted engine answers and the profile they must produce, shared by `POST /api/db/profile`'s case
 * (tests/api/db/profile-package-engine.test.ts) and the providers entry's `readObjectProfile` case
 * (tests/unit/lib/db/library-admission.test.ts), so both read the same answers and are held to the same `ProfileData`.
 * The two run in processes of their own: the route's file installs the host core as `"test"` and the library's as
 * `"library"`, and one process holds one core.
 *
 * The object is `PARITY_PATH`, profiled over `PARITY_COLUMNS`: a whole-number key with no null, and a text column with
 * one null. `parityExecute` is a package's `console.execute` answering each statement the profile composes for it by
 * the statement's form and the column it names, and rejecting any other statement by name.
 */
import type { ProfileData } from "@/lib/export/data-profile";

/** The profiled object's address: a container and a name Studio's default rule writes unquoted. */
export const PARITY_PATH: readonly string[] = Object.freeze(["s1", "items"]);

/** The columns the profile is asked for, in order. */
export const PARITY_COLUMNS: readonly string[] = Object.freeze(["id", "label"]);

/** A result source answering `rows` under `columns`, in batches no larger than the pump asks for. */
function source(rows: unknown[][], columns: readonly { name: string }[]) {
  let at = 0;
  return {
    columns,
    next: (limit: { maxRows: number }) => {
      const batch = rows.slice(at, at + limit.maxRows);
      at += batch.length;
      return Promise.resolve({ rows: batch, done: at >= rows.length });
    },
    close: () => Promise.resolve(),
  };
}

/** An execute answer of `rows` under the columns `names`. */
export function answerOf(names: readonly string[], rows: unknown[][]) {
  return Promise.resolve({
    results: [
      source(
        rows,
        names.map((name) => ({ name })),
      ),
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  });
}

/** Each column's measures as the engine answers them: total, non-null, distinct, min and max. */
const MEASURES: Readonly<Record<string, readonly unknown[]>> = Object.freeze({
  '"id"': [BigInt(3), BigInt(3), BigInt(3), 1, 3],
  '"label"': [BigInt(3), BigInt(2), BigInt(2), "a", "b"],
});

/** A package's `console.execute` answering the profile of `PARITY_PATH` over `PARITY_COLUMNS`. */
export function parityExecute(_handle: unknown, request: unknown): Promise<unknown> {
  const { statement } = request as { statement: string };
  if (statement === "SELECT COUNT(*) AS total FROM s1.items") return answerOf(["total"], [[BigInt(3)]]);
  for (const [column, measures] of Object.entries(MEASURES)) {
    if (
      statement ===
      `SELECT COUNT(*) AS total_count, COUNT(${column}) AS non_null_count, COUNT(DISTINCT ${column}) AS distinct_count, MIN(${column}) AS min_value, MAX(${column}) AS max_value FROM s1.items`
    ) {
      return answerOf(["total_count", "non_null_count", "distinct_count", "min_value", "max_value"], [[...measures]]);
    }
  }
  if (statement === 'SELECT "id", "label" FROM s1.items') {
    return answerOf(
      ["id", "label"],
      [
        [1, "a"],
        [2, null],
        [3, "b"],
      ],
    );
  }
  return Promise.reject(new Error(`the parity fixture answers no statement ${statement}`));
}

/** The profile `parityExecute`'s answers produce. */
export const PARITY_PROFILE: ProfileData = Object.freeze({
  tableName: "items",
  totalRows: 3,
  columns: [
    {
      name: "id",
      totalRows: 3,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 3,
      minValue: "1",
      maxValue: "3",
      sampleValues: ["1", "2", "3"],
    },
    {
      name: "label",
      totalRows: 3,
      nullCount: 1,
      nullPercent: 33,
      distinctCount: 2,
      minValue: "a",
      maxValue: "b",
      sampleValues: ["a", "NULL", "b"],
    },
  ],
});
