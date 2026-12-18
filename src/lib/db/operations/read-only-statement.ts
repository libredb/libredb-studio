/**
 * The one row and byte hold of the reads Studio holds to a read budget.
 *
 * Every statement the agent, the editor's hand-over replay and MCP's statement tools send reaches a provider's
 * `queryReadOnly` through the host core's read-only execute (`runReadOnlyPage` in src/lib/api/read-only-execute.ts),
 * and no other module reads it, which `tests/unit/db/operations/read-only-statement-callers.test.ts` holds. That
 * execute, the agent reading facade of a provider package's curated reading (`runAgentReading` in
 * src/lib/api/agent-reading.ts, its bytes alone, in the reading's own refusal) and the agent's statistics read
 * (`readStatisticsForGrounding`) all hold their rows with `holdReadOnlyRows`, so the measure, the order and the
 * sentences are one.
 *
 * - **Rows.** An answer with more rows than the read's `maxRows` is refused in the row sentence every provider raises
 *   (`rowBudgetSentence`). A read whose rows are not data rows is held to the byte budget only (`maxRows: null`), as
 *   the host core's read-only execute holds an estimating plan (`mode: "estimate-plan"`), whose rows are the
 *   optimizer's operators. A reading documented with a row ceiling of its own is held to that ceiling instead.
 * - **Bytes.** The UTF-8 JSON bytes of each served row are summed (`measureRowBytes`, a bigint cell counting as its
 *   decimal text), stopping at the row that carries the sum past `maxResultBytes`, which is refused in the byte
 *   sentence (`byteBudgetSentence`); a row after that one is never serialised. The per-row sum is never more than the
 *   whole array's JSON, which adds brackets and commas, so no answer a provider admitted by measuring the rows it
 *   serves is refused here.
 *
 * The refusals are the sentences the providers raise (`read-only-budget.ts`), raised as core's own budget classes, so
 * every reader, which decides a refusal by its class, reads this module's as a budget refusal whatever its words. A
 * reading that already refuses past its rows or bytes in sentences of its own hands them in, and core raises those.
 */

import { StudioByteBudgetRefusal, StudioRowBudgetRefusal } from "@/lib/db/errors";
import { byteBudgetSentence, measureRowBytes, rowBudgetSentence } from "@/lib/db/read-only-budget";

/** What `holdReadOnlyRows` holds served rows to, and the refusals it raises past each bound. */
export interface ReadOnlyRowsHold {
  /** The connection's type, named in a shared refusal; none for a provider package's engine, which has no published type. */
  readonly type: string | undefined;
  /** The statement, or a reading's label, named in a shared refusal. */
  readonly statement: string;
  /**
   * The most rows the read may serve: the budget's `maxResultRows`, or a ceiling of the read's own where it has one, or
   * `null` for an answer held to the byte budget only (an estimating plan, whose rows are not data rows).
   */
  readonly maxRows: number | null;
  readonly maxBytes: number;
  /** The refusal past `maxRows`, where the read raises one of its own; otherwise the row sentence. */
  readonly refuseRows?: (rows: number, allowed: number) => Error;
  /** The refusal past `maxBytes`, where the read raises one of its own; otherwise the byte sentence. */
  readonly refuseBytes?: (bytes: number, allowed: number) => Error;
}

/**
 * Holds `rows`, the rows a read serves, to `hold`: more rows than `maxRows` are refused in the row sentence, and the
 * UTF-8 JSON bytes of each row are summed (`measureRowBytes`), stopping at the row that carries the sum past
 * `maxBytes`, which is refused in the byte sentence; a row after that one is never serialised. The one hold of the
 * agent's, the hand-over's and MCP's read-only execute (`runReadOnlyPage` in src/lib/api/read-only-execute.ts), of a
 * provider package's curated reading (`runAgentReading`) and of the agent's statistics read, so the measure, the order
 * and the sentences are one.
 *
 * @throws {StudioRowBudgetRefusal} Past the rows, unless `refuseRows` raises its own.
 * @throws {StudioByteBudgetRefusal} Past the bytes, unless `refuseBytes` raises its own.
 */
export function holdReadOnlyRows(rows: readonly Record<string, unknown>[], hold: ReadOnlyRowsHold): void {
  const { type, statement, maxRows, maxBytes } = hold;
  if (maxRows !== null && rows.length > maxRows) {
    throw (hold.refuseRows ?? sharedRowRefusal(type, statement))(rows.length, maxRows);
  }
  let bytes = 0;
  for (const row of rows) {
    bytes += measureRowBytes(row);
    if (bytes > maxBytes) {
      throw (hold.refuseBytes ?? sharedByteRefusal(type, statement))(bytes, maxBytes);
    }
  }
}

function sharedRowRefusal(type: string | undefined, statement: string): (rows: number, allowed: number) => Error {
  return (rows, allowed) => new StudioRowBudgetRefusal(rowBudgetSentence(rows, allowed), type, statement);
}

function sharedByteRefusal(type: string | undefined, statement: string): (bytes: number, allowed: number) => Error {
  return (bytes, allowed) => new StudioByteBudgetRefusal(byteBudgetSentence(bytes, allowed), type, statement);
}
