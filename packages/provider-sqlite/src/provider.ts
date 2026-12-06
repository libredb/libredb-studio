/**
 * SQLite's provider implementation: a database file on the Studio server, or an in-memory database, opened through
 * `node:sqlite` (./driver.ts).
 *
 * COMPOSITION AND DELEGATION ONLY. The child process lives in ./worker.ts, the in-process handle in ./handle.ts, the
 * tree in ./objects.ts, the panels in ./introspect.ts and ./monitoring.ts, maintenance in ./maintenance.ts, the file
 * checks in ./files.ts and the error kinds in ./errors.ts. What stays here is the session's lifecycle, which handle each
 * call runs on, and the agent read-only boundary.
 *
 * WHICH FILE. The package opens the file Studio admitted (`ctx.admittedFile`, an absolute path or `:memory:`) and
 * nothing else: Studio read it from the connection string with a leading `file:` removed, otherwise from `database`,
 * resolved it against its working directory, and refused there a reserved path, a NUL byte and a path its check cannot
 * read. An open handed no admitted file is refused by name. Whether the caller may open a file at all, the file access
 * posture, is Studio's check before the open, read from the manifest's grants (`readsFileAccessPosture`,
 * `deniedFileAccessRefusal`), so the package reads nothing of `policy.allowExternalFileAccess`.
 *
 * WHERE A STATEMENT RUNS. A file's statements run in a child process (./worker.ts), so a long one does not block the
 * host and a cancel or a deadline can stop it by killing the child. `:memory:` stays in process, since a child cannot
 * share an in-memory database, and so does a file when `LIBREDB_SQLITE_WORKER` turns the worker off (`0`, `false`,
 * `no` or `off`), the escape for a runtime where the child cannot run. In process a statement holds the host's thread
 * while it runs and cannot be stopped, so such a session's open states in its refinement that its statements run on the
 * host's thread (`runsStatements`, which the editor reads to disable Cancel rather than offer it) and withdraws
 * `console.cancel`.
 *
 * THE AGENT READ-ONLY PROFILE. A session opened with `policy.readOnly` opens the file under SQLite's own read-only open
 * (writes refused by the engine, a missing file never created) AND sets `PRAGMA query_only`, read back at open and
 * before every read-only statement. The two cover different things: the read-only open governs the target file, and
 * `query_only` refuses a write to ANY file, `VACUUM INTO '<path>'` included, which a read-only handle otherwise runs.
 * It is re-asserted per statement because a statement can turn it off, and `prepare()` compiles exactly one statement,
 * so the disable and the write never ride in one call. An in-memory target is refused with
 * `PROFILE_UNSUPPORTED_TARGET`: a read-only open of an anonymous database can only yield an empty one.
 *
 * THE PAGE. The manifest states host paging (`sqlText.paging`), so Studio writes the bound into a SELECT before it is
 * sent and the package sends every statement exactly as it receives it (`pageApplied` false).
 */
import type {
  CallContext,
  CancelAnswer,
  CancelRequest,
  Column,
  EndScopeAnswer,
  ExecuteAnswer,
  ExecuteRequest,
  HealthInfo,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  MonitoringPanelAnswer,
  MonitoringPanelRequest,
  ObjectSourceDocument,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  ReadOnlyExecute,
  SourceRequest,
  TreeAnswer,
  TreeRequest,
} from "@libredb/provider-sdk/calls";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";
import { declaredColumnTypes } from "@libredb/provider-sdk/sql";
import * as path from "node:path";
import { loadSQLiteDriver, type SQLiteDatabase, type SQLiteDeclaredColumn } from "./driver";
import {
  driverFailure,
  SQLiteBudgetRefusal,
  SQLiteConfigError,
  SQLiteConnectionError,
  SQLiteError,
  SQLiteProfileError,
  SQLiteQueryError,
  toThrown,
} from "./errors";
import {
  assertRegularFilesOrMissing,
  createMissingDirectories,
  isUnwritableExistingFile,
  readRegularFileStart,
} from "./files";
import { DirectSQLiteHandle, SQLITE_OPEN_BUSY_TIMEOUT_MS, type SQLiteHandle, type SQLiteRawRead } from "./handle";
import { readHealth } from "./introspect";
import { runMaintenance } from "./maintenance";
import { readPanel } from "./monitoring";
import {
  countSQLiteObjects,
  describeSQLiteObject,
  describeSQLiteObjects,
  listSQLiteObjects,
  readSQLiteObjectSource,
} from "./objects";
import { SQLiteWorkerClient, type SQLiteWorkerOpen, workerEnvironment, workerTimeoutMs } from "./worker";

/** The files SQLite keeps beside a database file: its rollback journal and its WAL pair. */
const SQLITE_SIDECAR_SUFFIXES = ["-journal", "-wal", "-shm"] as const;

/** The refusal of an open handed no admitted file. */
const SQLITE_NO_ADMITTED_FILE =
  "This connection's file was not admitted by Studio: a SQLite session opens only the file the host admitted for it";

/** The refusal of the agent read-only profile on an in-memory database. */
const SQLITE_PROFILE_IN_MEMORY = "The agent read-only execution profile cannot target an in-memory SQLite database";

/** The opening of each read budget's refusal, Studio's shared sentences copied, since a package imports nothing of Studio. */
const ROW_BUDGET_PREFIX = "Read-only execution exceeded the row budget";
const BYTE_BUDGET_PREFIX = "Read-only execution exceeded the byte budget";
const TIME_BUDGET_PREFIX = "Read-only execution exceeded the time budget";

const QUERY_ONLY_PRAGMA_SQL = "PRAGMA query_only = true";
const QUERY_ONLY_READBACK_SQL = "PRAGMA query_only";

/** The values of `LIBREDB_SQLITE_WORKER` that turn the worker off, compared without regard to case. */
const WORKER_OFF_VALUES: ReadonlySet<string> = new Set(["0", "false", "no", "off"]);

/** Whether `error` is SQLite's refusal of a write on a handle opened read-only. */
function isReadOnlyWriteError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("attempt to write a readonly database");
}

/**
 * True when the file's header says WAL journal mode: bytes 18 and 19 are 2 in WAL mode and 1 under a rollback journal.
 * Read only to explain a refusal already raised; a file this process cannot read answers false, and the read never
 * waits (`readRegularFileStart`).
 */
function isWalModeFile(dbPath: string): boolean {
  const header = readRegularFileStart(dbPath, 20);
  return header !== null && header.length === 20 && header[18] === 2 && header[19] === 2;
}

/** Refuses a `query_only` readback that is not enabled. */
function assertQueryOnlyEnabled(readback: readonly unknown[]): void {
  const value = (readback[0] as { query_only?: unknown } | undefined)?.query_only;
  if (value !== 1) {
    throw new SQLiteConnectionError(
      `SQLite read-only profile could not enable query_only (read back ${JSON.stringify(value ?? null)})`,
    );
  }
}

/** One open session: the file, the handle its statements run on, and the state a cancel and a restart read. */
export class SQLiteSession {
  /** The in-process database, for `:memory:` and for a file with the worker off; null otherwise. */
  db: SQLiteDatabase | null = null;
  /** The child for a file; null for an in-process session. */
  worker: SQLiteWorkerClient | null = null;
  /** The one in-flight restart, so concurrent statements after a kill share one child. */
  startingWorker: Promise<SQLiteWorkerClient> | null = null;
  /** The caller's run ids of statements in flight, so a cancel tells "running" from "already done". */
  readonly runningRunIds = new Set<string>();
  /**
   * The run ids a cancel reached after their statement began and before it was handed to the child, while the session
   * was still resolving its handle: the statement is refused as cancelled there instead of being sent.
   */
  readonly cancelledBeforeSend = new Set<string>();

  constructor(
    readonly dbPath: string,
    /** Opened under the agent read-only profile. */
    readonly readOnlyProfile: boolean,
    /** The file's path when the editor opened it read-only because this process cannot write it; else null. */
    readonly unwritableFilePath: string | null,
    /** What a restarted child is started with; null for an in-process session. */
    readonly workerStart: { open: SQLiteWorkerOpen; env: Record<string, string>; timeoutMs: number | undefined } | null,
  ) {}

  /** The handle to run statements on, restarting a child a cancel or a deadline killed. */
  async handle(): Promise<SQLiteHandle> {
    if (this.db !== null) return new DirectSQLiteHandle(this.db);
    const worker = this.worker;
    const start = this.workerStart;
    if (worker === null || start === null) throw new SQLiteConnectionError("The SQLite session is closed");
    if (worker.isAlive()) return worker;
    // The restarted child opens the path again, and it may have been replaced since the open checked it: a FIFO there
    // held the read-only open, and this statement with it, for good.
    try {
      assertRegularFilesOrMissing(start.open.dbPath, SQLITE_SIDECAR_SUFFIXES);
    } catch (error) {
      throw new SQLiteConnectionError(`Failed to open SQLite database: ${(error as Error).message}`);
    }
    // Single-flight: two statements racing to restart after a kill share one child.
    this.startingWorker ??= SQLiteWorkerClient.start(start);
    try {
      this.worker = await this.startingWorker;
    } finally {
      this.startingWorker = null;
    }
    return this.worker;
  }

  /** Set `query_only` and refuse to continue unless it reads back enabled. */
  async enforceQueryOnly(): Promise<void> {
    const handle = await this.handle();
    await handle.exec(QUERY_ONLY_PRAGMA_SQL);
    assertQueryOnlyEnabled(await handle.all(QUERY_ONLY_READBACK_SQL));
  }

  /**
   * Release the file. A child with a statement in flight is killed at once instead of queueing a close behind it; an
   * idle child closes gracefully, which releases the file synchronously; the in-process handle closes at once.
   */
  async close(): Promise<void> {
    try {
      if (this.db !== null) this.db.close();
      const worker = this.worker;
      if (worker !== null) {
        if (worker.hasWork()) worker.terminate();
        else await worker.close();
      }
    } finally {
      this.db = null;
      this.worker = null;
    }
  }
}

/** Whether the worker runs a file's statements: on, unless `LIBREDB_SQLITE_WORKER` names an off value. */
function workerEnabled(ctx: CallContext): boolean {
  const value = ctx.env.get("LIBREDB_SQLITE_WORKER");
  return value === undefined || !WORKER_OFF_VALUES.has(value.toLowerCase());
}

/** Opens the in-process database and runs the open's PRAGMAs, closing it when one fails. */
async function openInProcess(dbPath: string, pragmas: (db: SQLiteDatabase) => void, readonly = false) {
  const SQLiteDB = await loadSQLiteDriver();
  const db = new SQLiteDB(dbPath, { readonly });
  try {
    pragmas(db);
  } catch (error) {
    // The handle is opened before the pragmas run, so a failure here would otherwise leave the user's file held: the
    // ordinary case is a file that is not a SQLite database at all, where the open succeeds and the first PRAGMA raises
    // "file is not a database". POSIX hides an unreleased handle; Windows does not.
    db.close();
    throw error;
  }
  return db;
}

/** The editor's PRAGMAs on a writable handle: the open's bounded busy wait, foreign keys, WAL and NORMAL sync. */
function editorPragmas(db: SQLiteDatabase): void {
  db.exec(`PRAGMA busy_timeout = ${SQLITE_OPEN_BUSY_TIMEOUT_MS}`);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 0");
}

/**
 * What an open decided before it failed, for the failure's description: the file it opened read-only because this
 * process cannot write it, once the file checks passed and that decision was made; null before then and otherwise.
 */
interface OpenAttempt {
  unwritableFilePath: string | null;
}

/** The session an open builds, before its handle is opened. */
async function openSession(ctx: OpenContext, attempt: OpenAttempt): Promise<SQLiteSession> {
  const dbPath = ctx.admittedFile;
  if (dbPath === undefined) throw new SQLiteConfigError(SQLITE_NO_ADMITTED_FILE);
  const memory = dbPath === ":memory:";
  const readOnlyProfile = ctx.policy.readOnly;
  if (readOnlyProfile && memory) throw new SQLiteProfileError(SQLITE_PROFILE_IN_MEMORY, "PROFILE_UNSUPPORTED_TARGET");

  // Before any open: a read-only open of a FIFO waits for a writer that never comes, and SQLite reported a connection
  // to a character device. Its sidecars too: SQLite opens a `-journal` beside the database to see whether it is hot.
  if (!memory) assertRegularFilesOrMissing(dbPath, SQLITE_SIDECAR_SUFFIXES);

  if (memory) {
    // A child cannot share the in-memory database, so it stays in process.
    const session = new SQLiteSession(dbPath, false, null, null);
    session.db = await openInProcess(dbPath, (db) => {
      db.exec("PRAGMA foreign_keys = ON");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
    });
    return session;
  }

  // The agent's read-only open creates nothing; the editor's opens an existing file it cannot write read-only, with no
  // WAL pair, since `PRAGMA journal_mode = WAL` is a write. Every other editor open creates the file's folder, one level
  // at a time.
  const unwritable = !readOnlyProfile && isUnwritableExistingFile(dbPath);
  if (unwritable) attempt.unwritableFilePath = dbPath;
  if (!readOnlyProfile && !unwritable) createMissingDirectories(path.dirname(dbPath));
  const open: SQLiteWorkerOpen = { dbPath, readonly: readOnlyProfile || unwritable, queryOnly: readOnlyProfile };

  if (!workerEnabled(ctx)) {
    const session = new SQLiteSession(dbPath, readOnlyProfile, unwritable ? dbPath : null, null);
    session.db = await openInProcess(
      dbPath,
      (db) => {
        if (!open.readonly) return editorPragmas(db);
        if (readOnlyProfile) return;
        db.exec(`PRAGMA busy_timeout = ${SQLITE_OPEN_BUSY_TIMEOUT_MS}`);
        db.exec("PRAGMA foreign_keys = ON");
        // A file in WAL mode fails here rather than at the open: SQLite opens its files lazily.
        db.prepare("PRAGMA journal_mode").get();
        db.exec("PRAGMA busy_timeout = 0");
      },
      open.readonly,
    );
    return session;
  }

  const workerStart = { open, env: workerEnvironment(ctx.env), timeoutMs: workerTimeoutMs(ctx.env) };
  const session = new SQLiteSession(dbPath, readOnlyProfile, unwritable ? dbPath : null, workerStart);
  session.worker = await SQLiteWorkerClient.start(workerStart);
  return session;
}

/**
 * A failure of the open as the error it is: the package's configuration and profile refusals as themselves, and every
 * other failure a connection error in the legacy provider's words, with the WAL hint where the open decided to open the
 * file read-only because this process cannot write it and the file is in WAL journal mode: SQLite reads one only with a
 * `-shm` file beside it, and has nowhere to make one. The hint reads the decision the open recorded rather than asking
 * the filesystem again, so a failure of the file checks themselves (a FIFO at the path, a write check that failed for
 * another reason) is described as it came and never re-raised from here.
 */
function describeOpenFailure(error: unknown, attempt: OpenAttempt): unknown {
  if (error instanceof SQLiteConfigError || error instanceof SQLiteProfileError) return error;
  if (!(error instanceof Error)) return error;
  const dbPath = attempt.unwritableFilePath;
  const walHint =
    dbPath !== null && isWalModeFile(dbPath)
      ? `${dbPath} is open read-only because this process cannot write the file or its directory, and a file in WAL journal mode cannot be read without a -shm file beside it; switch it to a rollback journal (PRAGMA journal_mode = DELETE) where it is writable, or make its directory writable: `
      : "";
  return new SQLiteConnectionError(`Failed to open SQLite database: ${walHint}${error.message}`);
}

async function open(ctx: OpenContext): Promise<OpenAnswer<SQLiteSession>> {
  const attempt: OpenAttempt = { unwritableFilePath: null };
  let session: SQLiteSession;
  try {
    session = await openSession(ctx, attempt);
  } catch (error) {
    throw toThrown(describeOpenFailure(error, attempt));
  }
  try {
    if (session.readOnlyProfile) await session.enforceQueryOnly();
  } catch (error) {
    // Released now: a refused profile that left the file held open would be a lock on a database nobody is using.
    await session.close();
    throw toThrown(error instanceof SQLiteError ? error : describeOpenFailure(error, attempt));
  }
  // A statement that runs in process holds the host's thread while it runs and cannot be stopped, so such a session
  // says so and offers no cancel.
  return session.worker === null
    ? { handle: session, refine: { calls: { console: { cancel: "not-offered" } }, runsStatements: "on-host-thread" } }
    : { handle: session };
}

/**
 * The columns of a result: each unique name, with the type SQLite declared for it where it declared one. The declared
 * types are collected by the SDK's `declaredColumnTypes`, the collector the legacy providers name their result columns'
 * types with, each type paired with its column by position, so a repeated name keeps its own type.
 */
function columnsOf(declared: readonly SQLiteDeclaredColumn[]): Column[] {
  const names = uniqueFieldNames(declared.map(([name]) => name));
  const { columnTypes = {} } = declaredColumnTypes(names.map((name, index) => [name, declared[index]?.[1]] as const));
  // Own members only: a column may be named after a member of Object.prototype.
  return names.map((name) => (Object.hasOwn(columnTypes, name) ? { name, type: columnTypes[name] } : { name }));
}

/** The milliseconds left until the call's deadline, at least one. */
function remainingMs(ctx: CallContext): number {
  return Math.max(1, ctx.deadline - Date.now());
}

/** The bound a file statement runs under: the call's deadline, or the worker's watchdog where that is sooner. */
function statementTimeoutMs(session: SQLiteSession, ctx: CallContext): number {
  const watchdog = session.workerStart?.timeoutMs;
  const remaining = remainingMs(ctx);
  return watchdog === undefined ? remaining : Math.min(watchdog, remaining);
}

/** A statement's failure on a session the editor opened read-only, named as that, or as the driver's failure. */
function statementFailure(session: SQLiteSession, error: unknown): unknown {
  if (session.unwritableFilePath !== null && isReadOnlyWriteError(error)) {
    return new SQLiteQueryError(
      `SQLite database ${session.unwritableFilePath} is open read-only because this process cannot write the file or its directory: ${(error as Error).message}`,
    );
  }
  return driverFailure(error);
}

/** The answer of a statement: its rows under its columns, or the rows it changed. */
function executeAnswer(read: SQLiteRawRead, executionTimeMs: number): ExecuteAnswer {
  const rowCount = read.returnsRows && read.values.length > 0 ? read.values.length : read.changes;
  return {
    results: [rowsSource(read.returnsRows ? columnsOf(read.columns) : [], read.values, rowCount)],
    warnings: [],
    executionTimeMs,
    pageApplied: false,
  };
}

/** The bytes the rows take as the caller receives them, keyed under their column names: Studio's shared measure. */
function measureResultBytes(names: readonly string[], values: readonly (readonly unknown[])[]): number {
  const rows = values.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index]])));
  return Buffer.byteLength(
    JSON.stringify(rows, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
}

/**
 * Run one read with a PREEMPTIVE deadline: the child is killed when `ms`, the time left of the call, has passed, and the
 * read refused with the time budget's sentence, which states `budgetMs`, the budget the call was handed. The handle is
 * captured BEFORE the timer starts, so a deadline that fires first can never restart the statement it just refused on a
 * fresh child.
 */
async function withDeadline(
  session: SQLiteSession,
  handle: SQLiteHandle,
  statement: string,
  ms: number,
  budgetMs: number,
) {
  return await new Promise<SQLiteRawRead>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.worker?.terminate();
      reject(new SQLiteBudgetRefusal(`${TIME_BUDGET_PREFIX}: ${budgetMs}ms allowed`, "time-budget-refusal"));
    }, ms);
    handle.queryRows(statement, []).then(
      (read) => {
        clearTimeout(timer);
        resolve(read);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The agent read-only profile's statement path: `query_only` re-asserted, the statement compiled with `prepare()` so
 * only its first statement can run, the call's deadline preemptive on a file, and the budgets refusing rather than
 * cutting. In process there is no interrupt, so the deadline is checked after the statement: its result is refused
 * rather than returned as if it had been within budget.
 *
 * The time budget is the call's deadline, and its refusal states it as the legacy provider stated its statement
 * timeout: the milliseconds the call was handed, measured when the call began, not what a restart of the child or the
 * re-assert left of them. The in-process refusal states the milliseconds since the call began beside it. A failure to
 * restart the child or to re-assert `query_only` is answered as the plain execute path answers it (`driverFailure`).
 */
async function executeReadOnly(
  session: SQLiteSession,
  statement: string,
  readOnly: ReadOnlyExecute,
  ctx: CallContext,
): Promise<ExecuteAnswer> {
  // Studio's host refuses a read-only request on a session not opened read-only before it reaches the package; this
  // refusal holds the same line here, before `query_only` is set on an editor's handle.
  if (!session.readOnlyProfile) {
    throw new SQLiteQueryError("Read-only execution requires a session opened under the agent read-only profile");
  }
  if (readOnly.mode !== undefined && readOnly.mode !== "execute") {
    throw new SQLiteQueryError(
      "SQLite composes its estimating plan as a statement, so the estimate-plan session mode is refused",
    );
  }
  const budgetMs = remainingMs(ctx);
  const began = performance.now();
  let read: SQLiteRawRead;
  let started: number;
  try {
    await session.enforceQueryOnly();
    started = performance.now();
    const handle = await session.handle();
    read = await withDeadline(session, handle, statement, remainingMs(ctx), budgetMs);
  } catch (error) {
    throw driverFailure(error);
  }
  const executionTimeMs = Math.round(performance.now() - started);
  const columns = read.returnsRows ? columnsOf(read.columns) : [];
  if (read.values.length > readOnly.budget.maxRows) {
    throw new SQLiteBudgetRefusal(
      `${ROW_BUDGET_PREFIX}: ${read.values.length} rows > ${readOnly.budget.maxRows} allowed`,
      "row-budget-refusal",
    );
  }
  const bytes = measureResultBytes(
    columns.map((column) => column.name),
    read.values,
  );
  if (bytes > readOnly.budget.maxBytes) {
    throw new SQLiteBudgetRefusal(
      `${BYTE_BUDGET_PREFIX}: ${bytes} bytes > ${readOnly.budget.maxBytes} allowed`,
      "byte-budget-refusal",
    );
  }
  const elapsedMs = Math.round(performance.now() - began);
  if (elapsedMs > budgetMs) {
    throw new SQLiteBudgetRefusal(
      `${TIME_BUDGET_PREFIX}: ${elapsedMs}ms > ${budgetMs}ms allowed`,
      "time-budget-refusal",
    );
  }
  return {
    results: [rowsSource(columns, read.values, read.values.length)],
    warnings: [],
    executionTimeMs,
    pageApplied: false,
  };
}

async function execute(session: SQLiteSession, request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> {
  try {
    if (request.readOnly !== undefined) return await executeReadOnly(session, request.statement, request.readOnly, ctx);
    const runId = request.runId;
    if (runId !== undefined) session.runningRunIds.add(runId);
    try {
      const started = performance.now();
      let read: SQLiteRawRead;
      try {
        const handle = await session.handle();
        if (runId !== undefined && session.cancelledBeforeSend.delete(runId)) {
          throw new SQLiteError("Query was cancelled", "cancelled");
        }
        read = await handle.queryRows(request.statement, request.params ?? [], statementTimeoutMs(session, ctx), runId);
      } catch (error) {
        throw statementFailure(session, error);
      }
      return executeAnswer(read, Math.round(performance.now() - started));
    } finally {
      if (runId !== undefined) {
        session.runningRunIds.delete(runId);
        session.cancelledBeforeSend.delete(runId);
      }
    }
  } catch (error) {
    throw toThrown(error);
  }
}

/**
 * Stop a running statement by killing the child that runs it, drop it from the queue when another statement runs ahead
 * of it, or, when it has not reached the child yet, have it refused before it is sent. Cancelled only when a statement
 * under that run id was in flight.
 */
async function cancel(session: SQLiteSession, request: CancelRequest): Promise<CancelAnswer> {
  if (!session.runningRunIds.has(request.runId)) return { cancelled: false };
  session.runningRunIds.delete(request.runId);
  const worker = session.worker;
  if (worker !== null && worker.isRunning(request.runId)) worker.terminate("cancelled");
  else if (worker === null || !worker.cancelQueued(request.runId)) session.cancelledBeforeSend.add(request.runId);
  return { cancelled: true };
}

/**
 * End a transaction a statement left open on the session's handle, rolled back and never committed. SQLite states it
 * itself (`isTransaction`), so the question needs no statement text, and `ROLLBACK` with no transaction active throws,
 * so it is asked first. The scope is not read: the session holds one handle for its whole life.
 */
async function endScope(session: SQLiteSession): Promise<EndScopeAnswer> {
  try {
    const handle = await session.handle();
    if (!(await handle.inTransaction())) return { openTransaction: "none" };
    await handle.exec("ROLLBACK");
    return { openTransaction: "rolled-back" };
  } catch (error) {
    throw toThrown(driverFailure(error));
  }
}

async function tree(session: SQLiteSession, request: TreeRequest): Promise<TreeAnswer> {
  try {
    const handle = await session.handle();
    switch (request.action) {
      // Zero container levels: a connection opens one database file and every object in it is addressed by a bare name.
      case "containers":
        return { containers: [] };
      case "count":
        return { counts: await countSQLiteObjects(handle) };
      case "list":
        return { objects: await listSQLiteObjects(handle, request.container, request.kind) };
      case "describe":
        return { detail: await describeSQLiteObject(handle, request.path, request.kind) };
      case "describeMany":
        return await describeSQLiteObjects(handle, request.container, request.kind, request.limit);
    }
  } catch (error) {
    throw toThrown(driverFailure(error));
  }
}

async function source(session: SQLiteSession, request: SourceRequest): Promise<ObjectSourceDocument> {
  try {
    return await readSQLiteObjectSource(await session.handle(), request.path, request.kind);
  } catch (error) {
    throw toThrown(driverFailure(error));
  }
}

async function maintenanceRun(session: SQLiteSession, request: MaintenanceRunRequest): Promise<MaintenanceRunAnswer> {
  try {
    return await runMaintenance(await session.handle(), request);
  } catch (error) {
    throw toThrown(statementFailure(session, error));
  }
}

async function panel(session: SQLiteSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  try {
    return await readPanel({ handle: await session.handle(), dbPath: session.dbPath }, request);
  } catch (error) {
    throw toThrown(driverFailure(error));
  }
}

async function health(session: SQLiteSession): Promise<HealthInfo> {
  try {
    return await readHealth({ handle: await session.handle(), dbPath: session.dbPath }, process.pid);
  } catch (error) {
    throw toThrown(driverFailure(error));
  }
}

async function close(session: SQLiteSession): Promise<void> {
  await session.close();
}

/** The implementation the package's record serves. */
export function sqliteProviderImpl(): ProviderImpl<SQLiteSession> {
  return {
    open,
    close,
    health,
    console: { execute, cancel, endScope },
    objects: { tree, source },
    maintenance: { run: maintenanceRun },
    monitoring: { panel },
  };
}
