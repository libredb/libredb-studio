/**
 * One Firebird session: a pool of attachments to one database, every attachment dialled at the address the call's
 * egress service checked (./connection), the statements run on them, and the one transaction `console.transaction`
 * holds.
 *
 * THE STATEMENT. A statement is never rewritten: the session prepares it, refuses it where the prepare describes what
 * the driver cannot carry or what would end its transaction (./guards), binds its parameters positionally, and executes
 * it. A statement sent outside the held transaction runs in a transaction of its own on an attachment the pool lends;
 * one sent with `transaction` runs in the held transaction, on its attachment. A statement whose prepare describes a
 * cursor (a SELECT, a SELECT taken for update) answers its rows through a source that fetches them as the host's pump
 * asks; a procedure's singleton output (EXECUTE PROCEDURE) through a source over the rows the execute answered; any
 * other statement answers no row and ends at once.
 *
 * THE PAGE. The page is applied to the cursor, not to the statement: the source skips `page.offset` rows, fetching
 * them in batches it discards, then answers at most `page.limit` rows, asking the driver for no more rows than the
 * pull it answers asks for. A page of every row (`unlimited`) reads the cursor to its end. The page is applied exactly
 * where the statement opened a cursor, which the answer's `pageApplied` says. Each row's BLOB cells are read in the
 * statement's transaction as the row is fetched, held to the pull's byte limit (./driver), and every value is read
 * exact (./values).
 *
 * THE END. A run ends once, on every path: its statement dropped, and where the run owns its transaction, that
 * transaction committed after a source's close or a statement that answered no row, rolled back after a failure, and
 * its attachment handed back. A run in the held transaction ends by dropping its statement only, so a failed
 * statement leaves the transaction open, as Firebird leaves it. A source that fails ends its run before its failure
 * is raised. Every driver failure is read into this package's failure by its `gdscode` (./errors).
 *
 * THE STOP. A run stops on `cancel` by its run id or when its call's signal aborts, a deadline that passed or a
 * caller gone (`RunControl`): a driver call of the run that is running is cancelled on the run's attachment, which the
 * server fails with its code for a cancel, and the run then raises kind `cancelled`, or `timeout` for the deadline,
 * at its running call or at its next one. The driver cancels whatever runs on the attachment, so the session cancels
 * only while one of the run's own calls runs. A call whose signal had aborted, or whose deadline had passed, before
 * the statement was sent is refused before anything is dialled.
 *
 * THE TRANSACTION. `begin` lends an attachment and starts a transaction on it, held until `commit` or `rollback`
 * ends it and hands the attachment back; the server answered the start with the transaction's handle, so the begin
 * answers the state as reported. A call with no open transaction is refused with Studio's sentence, and a begin while
 * one is open is refused. `close` rolls an open transaction back before it closes the pool.
 *
 * THE CLOSE'S BOUND. `close` waits for the pool's end at most until its call's signal aborts, then raises kind
 * `timeout` for the deadline, or `cancelled` for a caller gone, saying the end was not answered. node-firebird's pool
 * destroy detaches each idle attachment and waits for each answer, and the detach of an attachment whose socket the
 * server closes, as it does with one an administrator or the server ended, never calls back (lib/wire/connection.js:
 * `detach` marks the connection detaching, and the socket's close handler then returns without failing the queued
 * detach). The driver's public surface says nothing of an attachment the server ended, so the close cannot tell such
 * an end from one still to come, and the call's own bound is what ends its wait.
 *
 * THE READ-ONLY POLICY. A session opened under the read-only policy (`policy.readOnly`) starts the transaction of
 * every run of its own read-only, the open's version read included. One opened for the agent's read-only statements (`readOnly`
 * and `sendsStatements`) runs each read-only execute (`runReadOnly`) on an attachment of its own, outside the pool, in
 * a transaction started read-only, never committed: rolled back when the run ends, and the attachment ended, so
 * nothing the statement left on it outlives the run (./agent-read).
 */
import {
  type BatchLimit,
  type Column,
  type OpenContext,
  type PageBound,
  type PoolStats,
  type ReadOnlyExecute,
  type ResultSource,
  type RowBatch,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import { asTimeBudget, budgetedSource, NO_ESTIMATED_PLAN, READ_ONLY_EXECUTE_NEEDS_PROFILE } from "./agent-read";
import { driverOptions } from "./connection";
import {
  attachOnce,
  type FetchedBatch,
  type FirebirdAttachment,
  type FirebirdColumn,
  type FirebirdOptions,
  type FirebirdPool,
  type FirebirdStatement,
  type FirebirdTransaction,
  openPool,
  STATEMENT_TYPES,
} from "./driver";
import {
  FirebirdError,
  isEgressRefusal,
  mapDriverError,
  NO_ACTIVE_TRANSACTION,
  QueryError,
  TRANSACTION_ALREADY_OPEN,
} from "./errors";
import { refuseDecfloatColumns, refuseTransactionControl, refuseZonedParameters } from "./guards";
import { cellsOf, columnsOf } from "./values";

/** The most attachments one session's pool holds where the open states no pool. */
const DEFAULT_POOL_MAX = 4;

/** The most rows one fetch of skipped rows asks the driver for. */
const SKIP_BATCH_ROWS = 500;

/** The most rows one pull of `records` takes. */
const RECORD_PULL_ROWS = 1000;

/** The most bytes a BLOB of the version read holds: it reads none. */
const VERSION_BYTE_LIMIT = 4096;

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

/** Runs each of `steps`, each whatever the one before it did, then raises the first failure with the later ones. */
async function everyStep(steps: readonly (() => Promise<void>)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- in order: each step ends what the one before it left.
      await driverCall(step);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw failures
      .slice(1)
      .reduce((raised, later) => withEndFailure(raised, later, "a later step of its end"), failures[0]);
  }
}

/** A statement's answer: its result source, and whether the source applies the page it was asked for. */
export interface StatementAnswer {
  readonly source: ResultSource;
  readonly pageApplied: boolean;
}

/** What a run is sent with beside its statement: its run id, its call's signal and deadline, and its transaction. */
interface RunCall {
  readonly runId?: string;
  readonly signal?: AbortSignal;
  readonly deadline?: number;
  /** The statement runs in the transaction `begin` holds. */
  readonly transaction?: boolean;
}

/** Why a run stopped: a cancel by its run id or a caller gone, or the call's deadline. */
type StopReason = "cancelled" | "timeout";

/** The reason a call's signal aborted with: a `TimeoutError` is the deadline, any other a caller gone. */
function stopReasonOf(signal: AbortSignal): StopReason {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError" ? "timeout" : "cancelled";
}

/**
 * The stop of one run: whether one of its driver calls is running, the cancel of it on the run's attachment, and the
 * failure a stopped run raises. It listens to the call's signal from the run's start until the run ends.
 */
class RunControl {
  private running = 0;
  private stopped: StopReason | undefined;
  private cancelFailure: unknown;
  private readonly onAbort: () => void;

  constructor(
    private readonly attachment: FirebirdAttachment,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.onAbort = () => {
      if (this.signal === undefined) return;
      this.stop(stopReasonOf(this.signal)).catch((failure: unknown) => {
        // Kept, and raised beside the run's stop error: the statement may run on, so the stop still ends the run.
        this.cancelFailure = failure;
      });
    };
    signal?.addEventListener("abort", this.onAbort, { once: true });
    if (signal?.aborted) this.onAbort();
  }

  /**
   * Stops the run for `reason`, the first stop winning: the driver call that is running is cancelled on the run's
   * attachment, and the run's next call raises the stop.
   *
   * @throws {FirebirdError} For a cancel the driver failed, by its code.
   */
  async stop(reason: StopReason): Promise<void> {
    if (this.stopped !== undefined) return;
    this.stopped = reason;
    if (this.running > 0) await driverCall(() => this.attachment.cancel());
  }

  /** Stops listening to the call's signal. */
  finish(): void {
    this.signal?.removeEventListener("abort", this.onAbort);
  }

  /**
   * `work`, a driver call of the run, its failure read by its code; once the run stopped, before, during or after the
   * call, the stop's failure instead.
   */
  async step<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopped !== undefined) throw this.stopFailure(undefined);
    this.running += 1;
    let value: T;
    try {
      value = await driverCall(work);
    } catch (error) {
      if (this.stopped !== undefined) throw this.stopFailure(error);
      throw error;
    } finally {
      this.running -= 1;
    }
    if (this.stopped !== undefined) throw this.stopFailure(undefined);
    return value;
  }

  /** The failure a stopped run raises, from the driver's failure of its cancelled call where there was one. */
  private stopFailure(cause: unknown): unknown {
    const words = cause instanceof Error ? cause.message : undefined;
    const code = cause instanceof FirebirdError ? cause.engineCode : undefined;
    let failure: FirebirdError;
    if (this.stopped === "timeout") {
      failure = new FirebirdError(
        words === undefined
          ? "The call's deadline passed while Firebird ran the statement, so the statement was stopped."
          : `Firebird cancelled the statement when the call's deadline passed: ${words}`,
        "timeout",
        code,
      );
    } else if (cause instanceof FirebirdError && cause.kind === "cancelled") {
      failure = cause;
    } else {
      failure = new FirebirdError(
        words === undefined ? "The statement was cancelled." : `The statement was cancelled: ${words}`,
        "cancelled",
        code,
      );
    }
    return this.cancelFailure === undefined
      ? failure
      : withEndFailure(failure, this.cancelFailure, "cancelling it on the server");
  }
}

/**
 * Where a run's statement runs: an attachment and a transaction, whether the run owns them, so its end commits or
 * rolls the transaction back and hands the attachment back, or leaves both to the held transaction's own calls, and
 * whether its end may commit, false for the agent's read-only run, which is always rolled back.
 */
interface RunScope {
  readonly attachment: FirebirdAttachment;
  readonly transaction: FirebirdTransaction;
  readonly owned: boolean;
  readonly commits: boolean;
}

/** What a run holds until it ends. */
interface Run {
  readonly scope: RunScope;
  readonly statement?: FirebirdStatement;
  readonly control: RunControl;
  /** Forgets the run's id, once it ends. */
  readonly forget: () => void;
}

/**
 * Ends `run`: it stops listening and is forgotten, its statement is dropped, and where it owns its transaction, the
 * transaction is committed where `commit` is true and the scope commits, rolled back otherwise, and the attachment
 * handed back, each step attempted whatever the one before it did. The first failure is raised after every step ran.
 */
async function endRun(run: Run, commit: boolean): Promise<void> {
  run.control.finish();
  run.forget();
  const { scope, statement } = run;
  const commits = commit && scope.commits;
  await everyStep([
    ...(statement === undefined ? [] : [() => statement.drop()]),
    ...(scope.owned
      ? [() => (commits ? scope.transaction.commit() : scope.transaction.rollback()), () => scope.attachment.release()]
      : []),
  ]);
}

/** Whether a prepared statement opens a cursor its rows are fetched from. */
function opensCursor(statement: FirebirdStatement): boolean {
  return (
    statement.output.length > 0 &&
    (statement.type === STATEMENT_TYPES.select || statement.type === STATEMENT_TYPES.selectForUpdate)
  );
}

/** The rows a source reads: the cursor's fetch, or the rows a procedure's execute answered, as one batch. */
type RowSupply = (count: number) => Promise<FetchedBatch>;

/** The supply over `rows`, already answered: at most `count` of them on each call, done at the last. */
function heldSupply(rows: readonly (readonly unknown[])[]): RowSupply {
  let position = 0;
  return async (count) => {
    const batch = rows.slice(position, position + count);
    position += batch.length;
    return { rows: batch, done: position >= rows.length };
  };
}

/**
 * The source over `run`'s rows from `supply`: it skips `page.offset` rows on its first pull, then answers each pull
 * with the rows it fetched for it, their BLOBs read under the pull's byte limit and their values exact, at most the
 * pull's rows and the page's remaining rows, held to the pull's bytes by the pull's own measure, a row left over kept
 * for the next pull. A failed pull ends the run, rolled back where the run owns its transaction, before its failure is
 * raised; its close ends the run, committing it.
 */
function runSource(
  run: Run,
  supply: RowSupply,
  output: readonly FirebirdColumn[],
  columns: readonly Column[],
  page: PageBound,
): ResultSource {
  const statement = run.statement as FirebirdStatement;
  const limit = "unlimited" in page ? Number.POSITIVE_INFINITY : page.limit;
  let toSkip = "unlimited" in page ? 0 : page.offset;
  let answered = 0;
  let done = false;
  let ended = false;
  const held: unknown[][] = [];

  async function skip(): Promise<void> {
    while (toSkip > 0 && !done) {
      const count = Math.min(toSkip, SKIP_BATCH_ROWS);
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time: each fetch continues the one cursor.
      const batch = await run.control.step(() => supply(count));
      toSkip -= batch.rows.length;
      done = batch.done;
      if (batch.rows.length > count) throw new Error("The driver answered more rows than the fetch asked for.");
    }
    toSkip = 0;
  }

  async function pulled(pull: BatchLimit): Promise<RowBatch> {
    await skip();
    const wanted = Math.min(pull.maxRows, limit - answered);
    if (held.length < wanted && !done) {
      const batch = await run.control.step(() => supply(wanted - held.length));
      for (const row of batch.rows) {
        // oxlint-disable-next-line no-await-in-loop -- one row at a time: each BLOB read is a call on the one attachment.
        const cells = await run.control.step(() => statement.readCells(row, pull.maxBytes));
        held.push(cellsOf(cells, output));
      }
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
    async next(pull) {
      if (ended) throw new Error("The result source was pulled after its run ended.");
      try {
        return await pulled(pull);
      } catch (error) {
        ended = true;
        return raiseAfter(error, "ending its run", () => endRun(run, false));
      }
    },
    async close() {
      if (ended) return;
      ended = true;
      await endRun(run, true);
    },
  };
}

/** The transaction `begin` holds: the attachment it was started on, and the transaction. */
interface HeldTransaction {
  readonly attachment: FirebirdAttachment;
  readonly transaction: FirebirdTransaction;
}

/** One session over a pool of attachments to the database the open's connection names. */
export class FirebirdSession {
  private held: HeldTransaction | undefined;
  /** True while `begin` starts a transaction, so a second begin is refused before it lends another attachment. */
  private opening = false;
  /** The stop of each run sent with a run id, by that id, until the run ends. */
  private readonly runs = new Map<string, RunControl>();

  /**
   * `poolMax` is the most attachments the pool holds, as the session asked for it; `options` the driver's options an
   * attachment of its own is made with; `readOnly` the open policy's, and `readOnlyStatements` whether the session was
   * opened for the agent's read-only statements.
   */
  private constructor(
    private readonly attachments: FirebirdPool,
    private readonly poolMax: number,
    private readonly options: FirebirdOptions,
    private readonly readOnly: boolean,
    readonly readOnlyStatements: boolean,
  ) {}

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
    const max = ctx.pool?.max ?? DEFAULT_POOL_MAX;
    const pool = openPool(options, max);
    const { readOnly, sendsStatements } = ctx.policy;
    const session = new FirebirdSession(pool, max, options, readOnly, readOnly && sendsStatements);
    try {
      const serverVersion = await session.serverVersion();
      return { session, serverVersion };
    } catch (error) {
      return raiseAfter(error, "closing the pool", () => driverCall(() => pool.destroy()));
    }
  }

  /** The server's version, read on an attachment of the pool, which also proves the server reachable. */
  async serverVersion(): Promise<string> {
    const [row] = await this.records(VERSION_STATEMENT, [], {}, VERSION_BYTE_LIMIT);
    const version = row === undefined ? undefined : Object.values(row)[0];
    if (typeof version !== "string") throw new Error("Firebird answered no engine version for its system context.");
    return version;
  }

  /**
   * Every row `statement` answers with `params` under `call`, read in a transaction of its own as `run` reads one, each
   * keyed by its column's name and each BLOB in it read within `byteLimit` bytes. It is how the package reads its own
   * statements, whose columns it names, never a statement a user sent.
   *
   * @throws {QueryError} For a result two of whose columns share a name, after its run ended.
   * @throws {FirebirdError} As `run` raises one.
   */
  async records(
    statement: string,
    params: readonly unknown[],
    call: RunCall,
    byteLimit: number,
  ): Promise<Record<string, unknown>[]> {
    const { source } = await this.run(statement, params, { unlimited: true }, { ...call, transaction: false });
    const names = source.columns.map((column) => column.name);
    const records: Record<string, unknown>[] = [];
    try {
      if (new Set(names).size !== names.length) {
        throw new QueryError(`Two columns of this result share a name: ${names.join(", ")}.`);
      }
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one pull at a time: the source holds one cursor.
        const batch = await source.next({ maxRows: RECORD_PULL_ROWS, maxBytes: byteLimit, measure: () => 0 });
        for (const row of batch.rows) records.push(Object.fromEntries(names.map((name, index) => [name, row[index]])));
        if (batch.done) break;
      }
    } finally {
      await source.close();
    }
    return records;
  }

  /** The pool's counts, as its public counters answer them, and the most attachments it holds. */
  poolStats(): PoolStats {
    return { ...this.attachments.counts(), max: this.poolMax };
  }

  /** Whether the session holds a transaction `begin` started. */
  inTransaction(): boolean {
    return this.held !== undefined;
  }

  /**
   * Starts the transaction the session holds, on an attachment of its own.
   *
   * @throws {QueryError} While the session already holds one.
   * @throws {FirebirdError} For the server's refusal of the start, by its code, after the attachment was handed back.
   */
  async begin(): Promise<void> {
    if (this.held !== undefined || this.opening) throw new QueryError(TRANSACTION_ALREADY_OPEN);
    this.opening = true;
    try {
      const attachment = await driverCall(() => this.attachments.acquire());
      let transaction: FirebirdTransaction;
      try {
        transaction = await driverCall(() => attachment.startTransaction({ readOnly: false }));
      } catch (error) {
        return await raiseAfter(error, "handing the attachment back", () => driverCall(() => attachment.release()));
      }
      this.held = { attachment, transaction };
    } finally {
      this.opening = false;
    }
  }

  /**
   * Commits the held transaction and hands its attachment back. The transaction is forgotten first, so a statement
   * sent meanwhile is refused rather than run in a transaction that is ending.
   *
   * @throws {QueryError} With no transaction held: Studio's sentence.
   * @throws {FirebirdError} For the server's refusal, by its code, after the attachment was handed back.
   */
  async commit(): Promise<void> {
    const held = this.release();
    await everyStep([() => held.transaction.commit(), () => held.attachment.release()]);
  }

  /**
   * Rolls the held transaction back and hands its attachment back, forgetting it first as `commit` does.
   *
   * @throws {QueryError} With no transaction held: Studio's sentence.
   * @throws {FirebirdError} For the server's refusal, by its code, after the attachment was handed back.
   */
  async rollback(): Promise<void> {
    const held = this.release();
    await everyStep([() => held.transaction.rollback(), () => held.attachment.release()]);
  }

  /**
   * The held transaction, forgotten.
   *
   * @throws {QueryError} With none held: Studio's sentence.
   */
  private release(): HeldTransaction {
    const held = this.heldTransaction();
    this.held = undefined;
    return held;
  }

  /**
   * The held transaction.
   *
   * @throws {QueryError} With none held: Studio's sentence.
   */
  private heldTransaction(): HeldTransaction {
    if (this.held === undefined) throw new QueryError(NO_ACTIVE_TRANSACTION);
    return this.held;
  }

  /**
   * Stops the run sent under `runId`, where one runs: answers whether there was one.
   *
   * @throws {FirebirdError} For a cancel the driver failed, by its code.
   */
  async cancel(runId: string): Promise<boolean> {
    const control = this.runs.get(runId);
    if (control === undefined) return false;
    await control.stop("cancelled");
    return true;
  }

  /**
   * Runs `statement` with `params` under `call`, in a transaction of its own or in the held one, and answers its
   * result under `page`.
   *
   * @throws {FirebirdError} Of kind `timeout` or `cancelled` for a call whose deadline had passed or whose signal had
   *   aborted before the statement was sent, before anything is dialled.
   * @throws {QueryError} For a statement sent with `transaction` while no transaction is held, and for a statement
   *   ./guards refuses, after the prepare and before the execute.
   * @throws {FirebirdError} For the server's refusal of the prepare or the execute, by its code, or for the run's stop,
   *   after the run ended.
   */
  async run(statement: string, params: readonly unknown[], page: PageBound, call: RunCall): Promise<StatementAnswer> {
    refuseStoppedCall(call);
    const scope =
      call.transaction === true
        ? { ...this.heldTransaction(), owned: false, commits: true }
        : await this.ownScope(() => this.attachments.acquire(), this.readOnly, true);
    return this.runIn(scope, statement, params, page, call);
  }

  /**
   * Runs the agent's read-only `statement` under `call` on an attachment of its own, in a transaction started
   * read-only and rolled back when the run ends, the attachment ended with it, and answers its result under `page`,
   * held to the request's budget (./agent-read).
   *
   * @throws {QueryError} On a session not opened for the agent's read-only statements, and for the `estimate-plan`
   *   mode, before anything is sent.
   * @throws {FirebirdError} Of kind `time-budget-refusal` for a call whose deadline passed, before the statement was
   *   sent or while it ran; of kind `cancelled` for a caller gone; and as `run` raises one otherwise.
   */
  async runReadOnly(
    statement: string,
    page: PageBound,
    readOnly: ReadOnlyExecute,
    call: RunCall,
  ): Promise<StatementAnswer> {
    if (!this.readOnlyStatements) throw new QueryError(READ_ONLY_EXECUTE_NEEDS_PROFILE);
    if (readOnly.mode === "estimate-plan") throw new QueryError(NO_ESTIMATED_PLAN);
    try {
      refuseStoppedCall(call);
      const scope = await this.ownScope(() => attachOnce(this.options), true, false);
      const { source, pageApplied } = await this.runIn(scope, statement, [], page, { ...call, transaction: false });
      return { source: budgetedSource(source, readOnly.budget), pageApplied };
    } catch (error) {
      throw asTimeBudget(error);
    }
  }

  /** Runs `statement` with `params` under `call` in `scope`, as `run` describes. */
  private async runIn(
    scope: RunScope,
    statement: string,
    params: readonly unknown[],
    page: PageBound,
    call: RunCall,
  ): Promise<StatementAnswer> {
    const control = new RunControl(scope.attachment, call.signal);
    const runId = call.runId;
    if (runId !== undefined) this.runs.set(runId, control);
    const forget = () => {
      if (runId !== undefined && this.runs.get(runId) === control) this.runs.delete(runId);
    };
    let prepared: FirebirdStatement | undefined;
    let answered: { readonly run: Run; readonly columns: readonly Column[] };
    try {
      prepared = await control.step(() => scope.transaction.prepare(statement));
      refuseTransactionControl(prepared.type);
      refuseDecfloatColumns(prepared.output);
      refuseZonedParameters(prepared.input, params);
      const run: Run = { scope, statement: prepared, control, forget };
      const columns = columnsOf(prepared.output);
      const cursor = prepared;
      const rows = await control.step(() => cursor.execute(params));
      if (opensCursor(cursor)) {
        const supply: RowSupply = (count) => cursor.fetch(count);
        return { source: runSource(run, supply, cursor.output, columns, page), pageApplied: true };
      }
      if (cursor.output.length > 0) {
        const source = runSource(run, heldSupply(rows), cursor.output, columns, { unlimited: true });
        return { source, pageApplied: false };
      }
      answered = { run, columns };
    } catch (error) {
      return raiseAfter(error, "ending its run", () => endRun({ scope, statement: prepared, control, forget }, false));
    }
    // A statement that answers no row ends at once, outside the catch above, so its end runs once.
    await endRun(answered.run, true);
    return { source: rowsSource(answered.columns, []), pageApplied: false };
  }

  /**
   * An attachment `attach` answers, the pool's or one of its own, with a transaction of its own started on it, read-only
   * where `readOnly` is true, whose end commits where `commits` is true.
   *
   * @throws {FirebirdError} For the server's refusal, by its code, after the attachment was handed back.
   */
  private async ownScope(
    attach: () => Promise<FirebirdAttachment>,
    readOnly: boolean,
    commits: boolean,
  ): Promise<RunScope> {
    const attachment = await driverCall(attach);
    try {
      const transaction = await driverCall(() => attachment.startTransaction({ readOnly }));
      return { attachment, transaction, owned: true, commits };
    } catch (error) {
      return raiseAfter(error, "handing the attachment back", () => driverCall(() => attachment.release()));
    }
  }

  /**
   * Rolls a held transaction back, hands its attachment back, then closes every attachment of the pool, waiting for
   * that end at most until `call`'s signal aborts.
   *
   * @throws {FirebirdError} Of kind `timeout` for the call's deadline, or `cancelled` for a caller gone, where the end
   *   was not answered before the signal aborted; and the first failure of the end's steps by its code otherwise.
   */
  async close(call: RunCall): Promise<void> {
    const held = this.held;
    this.held = undefined;
    const ending = everyStep([
      ...(held === undefined ? [] : [() => held.transaction.rollback(), () => held.attachment.release()]),
      () => this.attachments.destroy(),
    ]);
    await endedWithin(ending, call.signal);
  }
}

/**
 * `ending`, the end of a session's attachments, waited on until `signal` aborts.
 *
 * @throws {FirebirdError} Of kind `timeout` for the deadline, or `cancelled` for a caller gone, where `signal` aborted
 *   first; and `ending`'s own failure where it failed first.
 */
async function endedWithin(ending: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return ending;
  let onAbort: () => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      const reason = stopReasonOf(signal);
      const why =
        reason === "timeout" ? "before the call's deadline passed" : "before the call was cancelled by its caller";
      reject(
        new FirebirdError(
          `Firebird did not answer the end of this session's attachments ${why}. node-firebird waits without end for the answer to the detach of an attachment whose socket the server closed, such as one an administrator or the server ended.`,
          reason,
        ),
      );
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  // The close raises the stop and no later outcome of the same end, which would otherwise be an unhandled rejection.
  ending.catch(() => undefined);
  try {
    await Promise.race([ending, stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Refuses a call whose signal had aborted, or whose deadline had passed, before its statement was sent.
 *
 * @throws {FirebirdError} Of kind `timeout` for the deadline, and `cancelled` for a caller gone.
 */
function refuseStoppedCall(call: RunCall): void {
  const passed = call.deadline !== undefined && Date.now() >= call.deadline;
  const reason = call.signal?.aborted ? stopReasonOf(call.signal) : passed ? "timeout" : undefined;
  if (reason === "timeout") {
    throw new FirebirdError("The call's deadline passed before Firebird was sent the statement.", "timeout");
  }
  if (reason === "cancelled") {
    throw new FirebirdError("The call was cancelled before Firebird was sent the statement.", "cancelled");
  }
}
