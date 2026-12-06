/**
 * A console answer read back as the legacy provider's result, so a ported title asserts what it asserted there: the
 * answer is first held to the SDK's own check (`checkExecuteAnswer`), its one result is read to the end with the SDK's
 * row measure, and each positional row becomes an object keyed by the result's column names, in column order, each
 * its own key (a stream field may be named `__proto__`).
 */
import { checkExecuteAnswer, encodedRowBytes, type ExecuteAnswer } from "@libredb/provider-sdk/calls";

export interface LegacyRows {
  readonly rows: Record<string, unknown>[];
  readonly fields: string[];
  readonly rowCount: number | undefined;
}

/** The positional rows and the column names of `answer`'s one result, after the SDK's check of the answer. */
export async function answerCells(
  answer: ExecuteAnswer,
): Promise<{ readonly fields: string[]; readonly cells: unknown[][]; readonly rowCount: number | undefined }> {
  const check = checkExecuteAnswer(answer);
  if (check.kind !== "read") throw new Error(`the SDK refused the answer: ${JSON.stringify(check.refusals)}`);
  if (answer.results.length !== 1) throw new Error(`expected one result, got ${answer.results.length}`);
  const [source] = answer.results;
  const cells: unknown[][] = [];
  const drain = async (): Promise<void> => {
    const batch = await source.next({ maxRows: 10_000, maxBytes: 64 * 1024 * 1024, measure: encodedRowBytes });
    cells.push(...batch.rows.map((row) => [...row]));
    if (!batch.done) await drain();
  };
  await drain();
  await source.close();
  return { fields: source.columns.map((column) => column.name), cells, rowCount: source.rowCount };
}

/** `answer` as the legacy provider's `{ rows, fields, rowCount }`. */
export async function answerRows(answer: ExecuteAnswer): Promise<LegacyRows> {
  const { fields, cells, rowCount } = await answerCells(answer);
  // `Object.fromEntries` defines each key as the row's own, so a column named `__proto__` is a cell, not a prototype.
  const rows = cells.map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
  return { rows, fields, rowCount };
}
