/**
 * A statement read to its end, part of the provider host core.
 *
 * A page takes a result's first rows and closes its source, and what a package then does with the rows left is its own:
 * one reads them to nobody, another ends its cursor where it stands. That difference must not reach a statement that is
 * run for what it does, as every statement of a script before the last is: a procedure that writes while its rows are
 * read would stop half way on the second package. `withWholeRead` wraps a result source so that its `close` first pulls
 * every row the page left and drops it, and only then closes the source.
 *
 * The rest is pulled through the source it wraps, so what `withTurns` holds for the page holds for it: a turn of the
 * event loop before and after each pull, and no pull once the call ended. A pull of it asks for at most `REST_ROWS` rows and a
 * batch's bytes, and sizes a row as the pump does, so a source that reads its rows as it is asked for them holds no
 * more of the rest than of a page. Its batches are read for their end and for how many rows they hold, and one that is
 * none, or that is empty and not the last, is refused as the SDK's `pumpRows` refuses it. A rest that fails is the
 * statement's failure. After a pull of the page that failed or answered no batch nothing is read.
 *
 * A source that states `runsWhole` needs none of this, its own close waits for the statement's end, so the run that
 * reads a result whole wraps only the others (`runExecute` in ./console.ts).
 *
 * Core imports only the SDK's public subpaths other than `testing`, Node built-ins and its own files, and keeps no
 * module state (tests/unit/lib/provider-host/core-boundary.test.ts).
 */
import {
  BATCH_MAX_BYTES,
  type BatchLimit,
  type CallRefusal,
  CallRefusalError,
  encodedRowBytes,
  type ResultSource,
  type RowBatch,
  type SourceEnd,
} from "@libredb/provider-sdk/calls";

/** The most rows one pull of the rest asks for. */
const REST_ROWS = 500;

/** What every pull of the rest of `source` asks for; a member a sparse row lacks is sized as null, as the pump sizes it. */
function restOf({ sparseRows }: ResultSource): BatchLimit {
  return Object.freeze({
    maxRows: REST_ROWS,
    maxBytes: BATCH_MAX_BYTES,
    measure: (row: readonly unknown[]) => encodedRowBytes(sparseRows === true ? row.map((cell) => cell ?? null) : row),
  });
}

/** Studio's refusal, by `rule`, of what a pull of the rest answered. */
const refusal = (rule: CallRefusal["rule"]) => new CallRefusalError([{ rule, pointer: "" }]);

/**
 * The batch `answer` is, of a pull of the rest.
 *
 * @throws {CallRefusalError} For an answer that is no batch, and for an empty batch that is not the last.
 */
function batchOf(answer: Partial<RowBatch> | null | undefined): RowBatch {
  if (typeof answer?.done !== "boolean" || !Array.isArray(answer.rows)) throw refusal("batch-malformed");
  if (answer.rows.length === 0 && !answer.done) throw refusal("batch-empty-not-done");
  return answer as RowBatch;
}

/**
 * `source`, read to its end before it is closed: `close` pulls the rows the pulls before it left, drops them, and
 * answers what the source says as it closes. `read` is handed how many rows each pull brought, the page's too, so their
 * sum is what the result holds: a page cut by its bytes was handed a row it does not hold. `columns`, `rowCount` and
 * `sparseRows` are the source's own.
 *
 * Its `close` throws what a pull of the rest threw, by reference, after the source was closed; when that close fails
 * too, an `AggregateError` holds both, the rest's first, with the close's as its cause, as the SDK's `pumpRows` tells a
 * page's failure and its close's.
 */
export function withWholeRead(source: ResultSource, read: (rows: number) => void): ResultSource {
  const rest = restOf(source);
  let left = false;
  return Object.freeze({
    columns: source.columns,
    ...(source.rowCount === undefined ? {} : { rowCount: source.rowCount }),
    ...(source.sparseRows === true ? { sparseRows: true as const } : {}),
    async next(limit: BatchLimit): Promise<RowBatch> {
      left = false;
      const batch = (await source.next(limit)) as Partial<RowBatch> | null | undefined;
      left = batch?.done === false;
      if (Array.isArray(batch?.rows)) read(batch.rows.length);
      return batch as RowBatch;
    },
    async close(): Promise<SourceEnd | void> {
      let failure: { readonly error: unknown } | undefined;
      try {
        while (left) {
          // oxlint-disable-next-line no-await-in-loop -- one batch at a time, so the rest holds one batch in memory.
          const { rows, done } = batchOf(await source.next(rest));
          read(rows.length);
          left = !done;
        }
      } catch (error) {
        failure = { error };
      }
      let end: SourceEnd | void;
      try {
        end = await source.close();
      } catch (closeError) {
        if (failure === undefined) throw closeError;
        throw new AggregateError(
          [failure.error, closeError],
          "Reading a statement to its end failed, and closing its result source failed too.",
          { cause: closeError },
        );
      }
      if (failure !== undefined) throw failure.error;
      return end;
    },
  });
}
