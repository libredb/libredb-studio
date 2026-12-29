/**
 * Document rows a package answers as sparse rows (`sparseRowsSource` of @libredb/provider-sdk/calls), and the same
 * rows in each form a legacy document provider holds them, for the tests that hold every reader of a package's sparse
 * result to a legacy engine's answer.
 *
 * The result has 14 columns, `c0` to `c13`. Row `i` always holds `c0`, holds `c1` to `c7` by the bits of `i`, so each
 * of up to 128 rows lacks a different subset of them, holds `c13` as a stored null on every tenth row, and lacks every
 * other member. Each value is its row and column's text, so no value is a fixture of its own.
 */
import type { Column } from "@libredb/provider-sdk/calls";

export const SPARSE_COLUMNS: readonly Column[] = Object.freeze(
  Array.from({ length: 14 }, (_, index) => Object.freeze({ name: `c${index}` })),
);

/** Row `row`'s cell of column `column`: its text, a stored null, or `undefined` where the row lacks the member. */
function cellOf(row: number, column: number): string | null | undefined {
  if (column === 0) return `v${row}x0`;
  if (column <= 7) return ((row >> (column - 1)) & 1) === 1 ? `v${row}x${column}` : undefined;
  if (column === 13 && row % 10 === 0) return null;
  return undefined;
}

/** `count` sparse rows, at most 128, in each form. */
export function sparseDocumentRows(count: number): {
  /** As the package answers them: positional under `SPARSE_COLUMNS`, `undefined` in each absent place. */
  readonly positional: unknown[][];
  /** The same rows with `null` in each absent place: what a package answers when it cannot state sparse rows. */
  readonly nulled: unknown[][];
  /** As a legacy document engine holds them where it leaves a member out: a member the row lacks has no key. */
  readonly keysAbsent: Record<string, unknown>[];
  /** As a legacy engine holds them where it keeps the key: a member the row lacks has its key, valued `undefined`. */
  readonly keysUndefined: Record<string, unknown>[];
} {
  if (count > 128) throw new RangeError("At most 128 rows each lack a different subset of seven columns.");
  const positional = Array.from({ length: count }, (_, row) =>
    SPARSE_COLUMNS.map((_column, index) => cellOf(row, index)),
  );
  return {
    positional,
    nulled: positional.map((row) => row.map((cell) => (cell === undefined ? null : cell))),
    keysAbsent: positional.map((row) =>
      Object.fromEntries(
        row.flatMap((cell, index) => (cell === undefined ? [] : [[(SPARSE_COLUMNS[index] as Column).name, cell]])),
      ),
    ),
    keysUndefined: positional.map((row) =>
      Object.fromEntries(row.map((cell, index) => [(SPARSE_COLUMNS[index] as Column).name, cell])),
    ),
  };
}
