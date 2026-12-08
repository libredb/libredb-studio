/**
 * One Firebird session: a pool of attachments to one database, every attachment dialled at the address the call's
 * egress service checked (./connection), and the statements run on them.
 *
 * THE STATEMENT. A statement runs in a transaction of its own on an attachment the pool lends, and is never rewritten:
 * the session prepares it, binds its parameters positionally, and executes it. A statement whose prepare describes a
 * cursor (a SELECT, a SELECT taken for update, an EXECUTE BLOCK that suspends) answers its rows through a result source
 * that fetches them as the host's pump asks (`cursorSource`); any other statement answers the rows of its singleton
 * output (EXECUTE PROCEDURE) or none, and its transaction is committed at once.
 *
 * THE PAGE. The page is applied to the cursor, not to the statement: the source skips `page.offset` rows, fetching
 * them in batches it discards, then answers at most `page.limit` rows, asking the driver for no more rows than the
 * pull it answers asks for. A page of every row (`unlimited`) reads the cursor to its end. The page is applied exactly
 * where the statement opened a cursor, which the answer's `pageApplied` says.
 *
 * THE END. The source drops the statement, commits the transaction and hands the attachment back on its close, which
 * the host calls once on every path; a statement that fails rolls its transaction back before its error is raised.
 * Every driver failure is read into this package's failure by its `gdscode` where the driver raised it (./errors).
 */
import {
  type BatchLimit,
  type Column,
  type OpenContext,
  type PageBound,
  type ResultSource,
  type RowBatch,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import { driverOptions } from "./connection";
import {
  type FirebirdAttachment,
  type FirebirdPool,
  type FirebirdStatement,
  type FirebirdTransaction,
  openPool,
  STATEMENT_TYPES,
} from "./driver";
import { FirebirdError, isEgressRefusal, mapDriverError } from "./errors";
import { cellsOf, columnsOf } from "./values";

/** The most attachments one session's pool holds where the open states no pool. */
const DEFAULT_POOL_MAX = 4;

/** The most rows one fetch of skipped rows asks the driver for. */
export const SKIP_BATCH_ROWS = 500;

/** The statement that reads the server's version, from the one-row system table every database holds. */
export const VERSION_STATEMENT = "SELECT rdb$get_context('SYSTEM', 'ENGINE_VERSION') FROM rdb$database";

/** `work`, with a failure of the driver read into this package's failure and an egress refusal passed on unchanged. */
async function driverCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isEgressRefusal(error)) throw error;
    throw mapDriverError(error);
  }
}

/**
 * `failure`, raised after `step`, which ends what the failed work opened, failed too: a `FirebirdError` keeps its kind
 * and code and says what else failed, and any other value is raised with the step's failure beside it in an
 * `AggregateError`.
 */
function withEndFailure(failure: unknown, endFailure: unknown, step: string): unknown {
  const ended = endFailure instanceof Error ? endFailure.message : String(endFailure);
  if (failure instanceof FirebirdError) {
    return new FirebirdError(`${failure.message} Then ${step} failed too: ${ended}`, failure.kind, failure.engineCode);
  }
  return new AggregateError([failure, endFailure], `A Firebird call failed, and then ${step} failed too.`);
}

/** Runs `end` after `failure`, then raises `failure`, with `end`'s own failure beside it where it failed too. */
async function raiseAfter(failure: unknown, step: string, end: () => Promise<void>): Promise<never> {
  try {
    await end();
  } catch (endFailure) {
    throw withEndFailure(failure, endFailure, step);
  }
  throw failure;
}

/** A statement's answer: its result source, and whether the source applies the page it was asked for. */
export interface StatementAnswer {
  readonly source: ResultSource;
  readonly pageApplied: boolean;
}

/** Whether a prepared statement opens a cursor its rows are fetched from. */
function opensCursor(statement: FirebirdStatement): boolean {
  return (
    statement.output.length > 0 &&
    (statement.type === STATEMENT_TYPES.select || statement.type === STATEMENT_TYPES.selectForUpdate)
  );
}

/** What a run holds until its source closes: the attachment, its transaction and the statement. */
interface Run {
  readonly attachment: FirebirdAttachment;
  readonly transaction: FirebirdTransaction;
  readonly statement: FirebirdStatement;
}

/**
 * Ends `run`: the statement dropped, the transaction committed where `commit` is true and rolled back otherwise, and
 * the attachment handed back, each step attempted whatever the one before it did. The first failure is raised after
 * every step ran.
 */
async function endRun(run: Omit<Run, "statement"> & { readonly statement?: FirebirdStatement }, commit: boolean) {
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<void>) => {
    try {
      await driverCall(step);
    } catch (error) {
      failures.push(error);
    }
  };
  if (run.statement !== undefined) {
    const statement = run.statement;
    await attempt(() => statement.drop());
  }
  await attempt(() => (commit ? run.transaction.commit() : run.transaction.rollback()));
  await attempt(() => run.attachment.release());
  if (failures.length > 0) {
    throw failures
      .slice(1)
      .reduce((raised, later) => withEndFailure(raised, later, "a later step of its end"), failures[0]);
  }
}

/**
 * The source over `run`'s open cursor: it skips `page.offset` rows on its first pull, then answers each pull with the
 * rows it fetched for it, at most the pull's rows and the page's remaining rows, held to the pull's bytes by the
 * pull's own measure, a row left over kept for the next pull. Its close ends the run, committing it.
 */
function cursorSource(run: Run, columns: readonly Column[], page: PageBound): ResultSource {
  const limit = "unlimited" in page ? Number.POSITIVE_INFINITY : page.limit;
  let toSkip = "unlimited" in page ? 0 : page.offset;
  let answered = 0;
  let done = false;
  let closed = false;
  const held: unknown[][] = [];

  async function skip(): Promise<void> {
    while (toSkip > 0 && !done) {
      const count = Math.min(toSkip, SKIP_BATCH_ROWS);
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time: each fetch continues the one cursor.
      const batch = await driverCall(() => run.statement.fetch(count));
      toSkip -= batch.rows.length;
      done = batch.done;
      if (batch.rows.length > count) throw new Error("The driver answered more rows than the fetch asked for.");
    }
    toSkip = 0;
  }

  async function next(pull: BatchLimit): Promise<RowBatch> {
    if (closed) throw new Error("The result source was pulled after its close.");
    await skip();
    const wanted = Math.min(pull.maxRows, limit - answered);
    if (held.length < wanted && !done) {
      const batch = await driverCall(() => run.statement.fetch(wanted - held.length));
      for (const row of batch.rows) held.push(cellsOf(row, columns));
      done = batch.done;
    }
    const rows: unknown[][] = [];
    let bytes = 0;
    while (rows.length < wanted && held.length > 0) {
      const size = pull.measure(held[0] as unknown[]);
      if (rows.length > 0 && bytes + size > pull.maxBytes) break;
      rows.push(held.shift() as unknown[]);
      bytes += size;
    }
    answered += rows.length;
    return { rows, done: held.length === 0 && (done || answered >= limit) };
  }

  return {
    columns,
    next,
    async close() {
      if (closed) return;
      closed = true;
      await endRun(run, true);
    },
  };
}

/** One session over a pool of attachments to the database the open's connection names. */
export class FirebirdSession {
  private constructor(private readonly attachments: FirebirdPool) {}

  /**
   * Opens a session: the connection read into the driver's options, the server's address checked by the call's egress
   * service, and the pool built over them, its first attachment proving the server reachable and the credentials
   * accepted. Answers the session and the server's version.
   *
   * @throws {ConfigError} For a connection the options refuse or an open handed no egress service.
   * @throws The egress service's refusal, as the very object.
   * @throws {FirebirdError} For the server's refusal of the attach, by its code.
   */
  static async open(ctx: OpenContext): Promise<{ readonly session: FirebirdSession; readonly serverVersion: string }> {
    const options = await driverCall(() => driverOptions(ctx));
    const pool = openPool(options, ctx.pool?.max ?? DEFAULT_POOL_MAX);
    const session = new FirebirdSession(pool);
    try {
      const serverVersion = await session.serverVersion();
      return { session, serverVersion };
    } catch (error) {
      return raiseAfter(error, "closing the pool", () => driverCall(() => pool.destroy()));
    }
  }

  /** The server's version, read on an attachment of the pool, which also proves the server reachable. */
  async serverVersion(): Promise<string> {
    const answer = await this.run(VERSION_STATEMENT, [], { unlimited: true });
    try {
      const rows: unknown[][] = [];
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one pull at a time: the source holds one cursor.
        const batch = await answer.source.next({ maxRows: 1, maxBytes: 4096, measure: () => 1 });
        rows.push(...(batch.rows as unknown[][]));
        if (batch.done) break;
      }
      const version = rows[0]?.[0];
      if (typeof version !== "string") throw new Error("Firebird answered no engine version for its system context.");
      return version;
    } finally {
      await answer.source.close();
    }
  }

  /**
   * Runs `statement` with `params` in a transaction of its own and answers its result under `page`.
   *
   * @throws {FirebirdError} For the server's refusal of the prepare or the execute, by its code, after the transaction
   *   was rolled back and the attachment handed back.
   */
  async run(statement: string, params: readonly unknown[], page: PageBound): Promise<StatementAnswer> {
    const attachment = await driverCall(() => this.attachments.acquire());
    let transaction: FirebirdTransaction;
    try {
      transaction = await driverCall(() => attachment.startTransaction({ readOnly: false }));
    } catch (error) {
      return raiseAfter(error, "handing the attachment back", () => driverCall(() => attachment.release()));
    }
    let prepared: FirebirdStatement | undefined;
    try {
      prepared = await driverCall(() => transaction.prepare(statement));
      const statementRun: Run = { attachment, transaction, statement: prepared };
      const columns = columnsOf(prepared.output);
      const rows = await driverCall(() => (prepared as FirebirdStatement).execute(params));
      if (opensCursor(prepared)) return { source: cursorSource(statementRun, columns, page), pageApplied: true };
      await endRun(statementRun, true);
      return {
        source: rowsSource(
          columns,
          rows.map((row) => cellsOf(row, columns)),
        ),
        pageApplied: false,
      };
    } catch (error) {
      return raiseAfter(error, "rolling its transaction back", () =>
        endRun({ attachment, transaction, statement: prepared }, false),
      );
    }
  }

  /** Closes every attachment of the pool. */
  async close(): Promise<void> {
    await driverCall(() => this.attachments.destroy());
  }
}
