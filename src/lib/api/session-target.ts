/**
 * What a caller facade of the provider host core runs its calls on: a session target (`SessionTarget`), the session,
 * the environment and, for a provider package's session, the socket egress service every call of it is given, its
 * statement timeout and the run marks of the cache entry it lives in.
 *
 * It holds every builder of a target from an entry (`TargetEntry`), a cache entry of the provider factory, the
 * published library's cached session-backed provider's among them, or the session of its own the library's other
 * session-backed provider holds, so no facade and no route forks on who serves an engine. This module value-imports no
 * provider factory module (src/lib/db/factory.ts), so the VS Code backend, which is handed the factory's functions and
 * imports none of them, builds its targets here too; the builders that open through the factory live in
 * src/lib/api/editor-provider.ts and call these.
 * A provider package's entry's maintenance opening is built here too (`packageMaintenanceOpening`), and so is the
 * read-only execute's target (`ReadOnlyStatementTarget`), a provider package's read-only statement session's
 * (`entryReadOnlyTarget`), whose page is read into a result here (`readOnlyPageResult`), and the agent reading target
 * of the same session (`entryAgentReadingTarget`).
 *
 * A target's marks count a call on its cache entry while the call runs, so the factory's idle sweep keeps the entry: a
 * provider package's session is marked from `started` until the call answered, or until the call a stop answered has
 * settled, a statement and a unit of a script inside a transaction among its calls.
 *
 * A console target also states how a statement, a unit of a script inside a transaction, a unit of the editor's
 * script and the data profile's reads run on its session (`StatementForm`, `ScriptUnitForm`, `EditorScriptUnitForm`,
 * `TargetReadForm`), and the capabilities its session is read under, on the session itself, a statement Studio
 * composed sent there as composed, so
 * `runEditorQuery`, the transaction calls, the script inside a transaction, the editor's script (`openEditorScript` in
 * src/lib/api/editor-script.ts) and the data profile's reads (`openProfileReads` in src/lib/api/profile-reads.ts) run
 * on a target and none of them forks on who serves the engine.
 *
 * A caller that answers a provider package's failure by its record (`packageFailureAnswer` in ./package-errors), the
 * object routes and MCP's `inspect_schema`, answers so only what the package's own tree or source read raised: it
 * reads its target through `recordingRaised`, which names each raised value by the read of the member that raised it,
 * and asks of each failure whether the session raised it (`raisedByTreeRead` for MCP, `raisedCall` in ./object-route
 * for the object routes, which answer it as the read that raised it), so a failure Studio raised after the open is
 * answered as Studio's own, never as the package's.
 */
import {
  BATCH_MAX_BYTES,
  type CallContext,
  type Column,
  type EditAction,
  type EditRequest,
  type EngineMaintenance,
  type EnvReader,
  type ExecuteAnswer,
  PAGE_MAX_BYTES,
  type PageBound,
  type PumpLimits,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import type { ComposedObjectModel, ServerLevel } from "@libredb/provider-sdk/manifest";
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import {
  type EditorQueryAnswer,
  type EditorQueryRun,
  packagePage,
  type PackagePage,
  type PackagePageAnswer,
  packagePageBody,
  packageWarningsByGrant,
  pageBound,
} from "@/lib/api/editor-query";
import { packageRows } from "@/lib/api/package-rows";
import { packageColumnChannels } from "@/lib/api/package-result-columns";
import {
  pageColumns,
  type PageReading,
  type ReadPage,
  type RowForm,
  VALUE_ROWS,
  type ValueRows,
} from "@/lib/api/page-rows";
import type { CachedSession } from "@/lib/db/factory";
import { StudioByteBudgetRefusal, StudioObjectModelRefusal } from "@/lib/db/errors";
import { catalogSessionConnection, connectionObjectModel } from "@/lib/db/catalog-scope";
import {
  type HostPaging,
  pagedScriptStatement,
  pagedTransactionStatement,
  prepareHostPage,
  requestedRows,
  unwrittenOffsetRefusal,
} from "@/lib/db/host-paging";
import { type StudioMaintenance, studioMaintenance } from "@/lib/db/engine-facets/maintenance";
import { recordCapabilities, sessionExplainSupport } from "@/lib/db/client-capabilities";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { probePastPage } from "@/lib/api/page-probe";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { declaredSessionModel, type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import type { RunReadAllowance } from "@/lib/db/read-allowance";
import { connectionStatementTimeout } from "@/lib/db/statement-timeout";
import type { PreparedQuery, ProviderCapabilities, QueryPrepareOptions } from "@/lib/db/types";
import type { AgentSession } from "@/lib/provider-host/core/curated-reading";
import type { ConsoleSession, PageLimits, PageRecord, StoppedRecord } from "@/lib/provider-host/core/console";
import type { MaintenanceSession } from "@/lib/provider-host/core/maintenance";
import type { HealthSession, MonitoringSession } from "@/lib/provider-host/core/monitoring";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { HostDefectError } from "@/lib/provider-host/access";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import type { ExecutionUnit, SplitStatement } from "@/lib/sql/statement-splitter";
import type { QueryResult, QueryWarning } from "@/lib/types";

/**
 * What a builder of a target from an entry reads of it: what its open answered, its engine's record and its run marks.
 * An entry of the provider factory's caches (`CachedSession` in src/lib/db/factory.ts) is one, the session the published
 * library's cached session-backed provider reads among them; so is the session of its own the library's other
 * session-backed provider holds (src/lib/provider-host/session-backed-provider.ts), which is in no cache, so it has no
 * key, frame, connection id or owner to state.
 */
export type TargetEntry = Pick<CachedSession, "opened" | "engine" | "lastUsed" | "running">;

/**
 * How a call on a target ended, as its marks read it: an execute's page among the answers; undefined for a call that
 * threw, which has settled.
 */
export type CallEnd =
  { readonly kind: "answered" | "refused" | "page" } | Pick<StoppedRecord, "kind" | "settled"> | undefined;

/** A session a caller facade runs its calls on, and what each call of it is given. */
export interface SessionTarget<Session> {
  readonly session: Session;
  /** The environment every call's context carries: the package's declared one. */
  readonly env: EnvReader;
  /** The socket egress service every call's context carries, by reference: the one the session's open was handed. */
  readonly socketEgress: SocketEgress;
  /**
   * The statement timeout a call's deadline is taken from, the connection's own or Studio's default, read when a call
   * takes its deadline from it; a facade whose caller holds a deadline of its own reads none.
   */
  timeout(): number;
  /** Marks a call as running on the target's cache entry, before the call. */
  started(): void;
  /** Ends the mark `started` set, once the call ended as `record` and, for a stopped call, once it has settled. */
  ended(record: CallEnd): void;
}

/**
 * How a server-level connection's requests reach the session of the catalog each names (`servesCatalogSessions` in
 * src/lib/db/catalog-scope.ts): the connection's object model, the declared one with the engine's server level above it
 * (`connectionObjectModel`), and the target of one catalog's session, opened, or answered from the cache, when a request
 * names that catalog first in its address. A facade that reads a target holding one (`objectTree` in ./object-tree,
 * `objectSource` in ./object-source, `packageEdit` in ./object-edit-session) answers the top-level listing on the
 * target's own session, the server session, and runs every other call on the session of the catalog its address names
 * first, the address without it, and puts the catalog back in front of every path the answer holds.
 */
export interface CatalogRoute<Target> {
  /** The object model the connection answers, the engine's server level above the declared levels. */
  readonly model: ComposedObjectModel;
  /** The target of `catalog`'s session; it rejects for a catalog the server does not list, before any open in it. */
  open(catalog: string): Promise<Target>;
}

/** A session target of the object tree's reads (src/lib/api/object-tree.ts). */
export interface TreeTarget extends SessionTarget<ObjectsSession> {
  /**
   * The engine id of a connection that reaches every database on its server, a server-level connection, which a walk
   * over every container must not read (`assertNotWholeServer` in src/lib/db/catalog-scope.ts); null for every other
   * connection.
   */
  wholeServer(): string | null;
  /**
   * Where the target is a server-level connection's server session, how each request naming a catalog reaches that
   * catalog's session (`CatalogRoute`); absent on every other target, the agent's and MCP's trees among them.
   */
  readonly catalogs?: CatalogRoute<TreeTarget>;
  /**
   * The agent run's read allowance, the ledger an agent run's grounding walk spends on a provider package's session:
   * each tree call on the target carries the host's service over it (`packageReadAllowance` in
   * src/lib/provider-host/package-read-allowance.ts, by `markedTreeCall` in ./object-tree.ts). Absent on every other
   * target, an editor's or an MCP call's tree among them.
   */
  readonly readAllowance?: RunReadAllowance;
}

/**
 * A session target of the object source read, the object edit and the content read (src/lib/api/object-source.ts,
 * src/lib/api/object-edit-session.ts, src/lib/api/object-content.ts): where it is a server-level connection's server session, how each request
 * reaches the session of the catalog its path names first (`CatalogRoute`), absent on every other target.
 */
export interface SourceTarget extends SessionTarget<ObjectsSession> {
  readonly catalogs?: CatalogRoute<SessionTarget<ObjectsSession>>;
}

/** The maintenance a session's server accepts, in the form Studio's maintenance checks and its clients read. */
export type AcceptedMaintenance = StudioMaintenance;

/** A session target of the monitoring and health reads (src/lib/api/provider-monitoring.ts). */
export interface MonitoringTarget extends SessionTarget<MonitoringSession & HealthSession> {
  /**
   * The maintenance the session's server accepts, read when asked: the monitoring route answers it beside the
   * dashboard's panels, since the connection metadata route never connects and answers only the declaration.
   */
  accepted(): AcceptedMaintenance;
}

/** A session target of the maintenance calls (src/lib/api/provider-maintenance.ts). */
export interface MaintenanceTarget extends SessionTarget<Omit<MaintenanceSession, "maintenance">> {
  /**
   * The session's maintenance, read when a call is made: the maintenance its open narrowed, which its open already
   * checked.
   */
  maintenance(): EngineMaintenance;
  /**
   * The engine principal the session acts as, read when asked: a user name, never any part of a secret, which the
   * maintenance audit names; undefined where the session names none.
   */
  engineUser(): string | undefined;
}

/** What a maintenance request opened: the maintenance its server accepts, and the target its call is made on. */
export interface MaintenanceOpening {
  /** The maintenance the opened session's server accepts, read when asked: the route's accepted and placement checks. */
  accepted(): AcceptedMaintenance;
  /** The target the request's call is made on, built when asked, after those checks passed. */
  target(): Promise<MaintenanceTarget>;
}

/**
 * What a statement's run form reads of the request: the statement, its page options, the form its answer holds its rows
 * in, whether Studio composed it, core's scrub of its connection, and the route a provider package's warnings are logged
 * under.
 */
export type StatementRun<Rows = ValueRows> = Pick<
  EditorQueryRun<Rows>,
  "statement" | "options" | "rows" | "composed" | "plan" | "scrub" | "route"
>;

/**
 * How one statement runs on a console target: the session its execute is sent to, the statement it is sent, the page it
 * asks for, the pump's limits, whether the run's cancel was sent, and the answer body of the page a record holds, which
 * releases the record.
 */
export interface StatementForm<Rows = ValueRows> {
  readonly session: ConsoleSession;
  /** The statement the execute is sent: the run's own, or the one Studio wrote its page into (`hostPagedStatement`). */
  readonly statement: string;
  readonly page: PageBound;
  readonly pumpLimits: (answer: ExecuteAnswer) => PageLimits;
  readonly cancelSent: () => boolean;
  readonly body: (record: PageRecord) => EditorQueryAnswer<Rows>;
}

/**
 * How one unit of a script runs on a console target: its session, the statement and the page its execute is sent, the
 * pump's limits, and the unit's answer read from the page its execute answered; the caller releases the record.
 */
export interface ScriptUnitForm<Rows = ValueRows> {
  readonly session: ConsoleSession;
  /**
   * The text the execute is sent: the unit's own, or, on an engine whose record states `paging`, the last unit with the
   * page Studio wrote into one of its statements (`pagedScriptStatement`, `pagedTransactionStatement`).
   */
  readonly statement: string;
  readonly page: PageBound;
  readonly pumpLimits: (answer: ExecuteAnswer) => PageLimits;
  readonly answered: (record: PageRecord) => PackagePageAnswer<Rows>;
}

/**
 * What a script reads of one of its units: `page`, the request's page of the last one, whose rows are the script's
 * result; or, of a unit before it, its first `rows` rows. A unit before the last is sent as written and runs to its
 * end, since what comes after it goes on from what it did: a bound written into it would bound that too, the rows
 * `SELECT ... INTO` stores or the calls of a function that writes.
 */
export type ScriptUnitRead = { readonly page: QueryPrepareOptions } | { readonly rows: number };

/**
 * What one unit of a script inside a transaction is opened with: the unit, what the script reads of it, and the form its
 * answer holds its rows in.
 */
export interface TransactionScriptUnitOpen<Rows = ValueRows> {
  readonly unit: ExecutionUnit;
  readonly read: ScriptUnitRead;
  readonly rows: RowForm<Rows>;
}

/**
 * What one unit of a script of POST /api/db/multi-query runs with: the unit, what the script reads of it, the form its
 * answer holds its rows in, core's scrub of its connection and the route a provider package's warnings are logged under.
 */
export type EditorScriptUnitRun<Rows = ValueRows> = TransactionScriptUnitOpen<Rows> &
  Pick<StatementRun, "scrub" | "route">;

/** How one unit of the editor's script runs on a console target: its unit form, and whether its cancel was sent. */
export interface EditorScriptUnitForm<Rows = ValueRows> extends ScriptUnitForm<Rows> {
  readonly cancelSent: () => boolean;
}

/** What a read of the data profile reads of the request: the statement, core's scrub of its connection and its route. */
export type TargetReadRun = Pick<StatementRun, "statement" | "scrub" | "route">;

/**
 * How one read whose whole result its caller reads runs on a console target, the data profile's reads
 * (`openProfileReads` in src/lib/api/profile-reads.ts): the session its execute is sent to, the statement and the page
 * it is sent, the pump's limits, and the result read from the page its execute answered; the caller releases the
 * record. No warning is answered: the profile's answer has no field for them.
 */
export interface TargetReadForm {
  readonly session: ConsoleSession;
  /** The statement the execute is sent: the run's own, or the one Studio wrote its page into (`hostPagedStatement`). */
  readonly statement: string;
  readonly page: PageBound;
  readonly pumpLimits: (answer: ExecuteAnswer) => PumpLimits;
  /**
   * @throws {StudioByteBudgetRefusal} For a provider package's page the host cut by bytes.
   */
  readonly answered: (record: PageRecord) => QueryResult;
}

/**
 * A session target of the console's calls: the cancel (`cancelEditorRun` in src/lib/api/editor-query.ts), the editor's
 * statement (`runEditorQuery`), the transaction calls and the script inside a transaction
 * (src/lib/api/editor-transaction.ts, `openTransactionScript` in src/lib/api/editor-script.ts), the editor's script
 * (`openEditorScript`) with the end of its scope (`endEditorScope`), and the data profile's reads (`openProfileReads`
 * in src/lib/api/profile-reads.ts).
 */
export interface ConsoleTarget extends SessionTarget<ConsoleSession> {
  /** How the statement `run` names runs on the target, built when asked, once per statement. */
  statement<Rows>(run: StatementRun<Rows>): StatementForm<Rows>;
  /** How the unit `open` names, of a script inside a transaction, runs on the target, built when asked, once per unit. */
  transactionScriptUnit<Rows>(open: TransactionScriptUnitOpen<Rows>): ScriptUnitForm<Rows>;
  /**
   * How the unit `run` names, of a script of POST /api/db/multi-query, runs on the target, built when asked, once per
   * unit.
   */
  scriptUnit<Rows>(run: EditorScriptUnitRun<Rows>): EditorScriptUnitForm<Rows>;
  /**
   * The plan the target's session supports, read when asked: whether it explains a statement, and in which format: the
   * format its session's open stated, or its engine's record's where it stated none.
   */
  explainSupport(): Pick<ProviderCapabilities, "supportsExplain" | "explainFormat">;
  /**
   * The capabilities the target's session is read under, read when asked: the data profile's gate, its statements and
   * its names read them, composed from its engine's record (`recordCapabilities` in src/lib/db/client-capabilities.ts),
   * the answer provider-meta gives for it before any open.
   */
  capabilities(): ProviderCapabilities;
  /**
   * How a read of `run`'s statement, one Studio composed, runs on the target, built when asked, once per read: sent
   * exactly as composed, every row as its page, its whole result read by its caller.
   */
  composedRead(run: TargetReadRun): TargetReadForm;
  /**
   * How a read of at most `rows` rows of `run`'s statement runs on the target, built when asked, once per read: the
   * statement asked a page of `rows`, one row past it read where the bound is written, so its caller keeps at most
   * `rows`.
   */
  sampleRead(run: TargetReadRun, rows: number): TargetReadForm;
}

/**
 * The marks of a call on `entry`: `running` counts the call from its start until it ended, or, when a stop ended it,
 * until the call it stopped waiting for has settled, so the idle sweep never closes a session under a call in flight;
 * `lastUsed` is the time the call ended, unless `use` is false: a read that only looks at a session already open
 * (`entryLookMonitoringTarget`) leaves its idle clock alone.
 */
function entryMarks(entry: TargetEntry, use = true): Pick<SessionTarget<unknown>, "started" | "ended"> {
  return {
    started: () => {
      entry.running += 1;
    },
    ended: (record) => {
      if (use) entry.lastUsed = Date.now();
      if (record?.kind === "stopped") {
        void record.settled.then(() => {
          entry.running -= 1;
        });
      } else {
        entry.running -= 1;
      }
    },
  };
}

/**
 * The first result of one execute as its answer reads it, in the form `form`: the limits of its page, read by the host
 * core from what the execute answered, before any row; then, once the core answered a record of that page, its columns,
 * which a record of a request without `readOnly` does not carry, and its rows.
 */
function firstResult<Rows>(form: RowForm<Rows>): {
  /** The limits of a page of `answer` that takes at most `maxRows` rows, of which the answer holds `holds` at most. */
  limits(answer: ExecuteAnswer, maxRows: number, holds: number): PageLimits;
  read(record: PageRecord): ReadPage<Rows>;
} {
  let columns: readonly Column[] = [];
  // Set by `limits`, without which the core answers no page.
  let reading!: PageReading<Rows>;
  return {
    limits(answer, maxRows, holds) {
      const [first] = answer.results;
      columns = first?.columns ?? [];
      reading = form.reading(first, holds);
      const { into } = reading;
      const limits = { maxRows, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };
      return into === undefined ? limits : { ...limits, into };
    },
    read: (record) => ({ columns: pageColumns(columns, record), rows: reading.rows(record) }),
  };
}

/**
 * How a statement runs on a provider package's session: a statement Studio composed (`StatementRun.composed`), and one
 * sent for its plan (`StatementRun.plan`), as written (`composedStatement`), before the record's paging is read; otherwise by its engine's record: on an engine
 * whose record states that Studio writes its pages (`EngineRecord.paging`), the statement Studio writes
 * (`hostPagedStatement`); on any other, the session is sent the caller's page and applies it or not
 * (`sessionPagedStatement`).
 *
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset on a statement Studio did not write a page into, a
 *   statement Studio composed among them.
 */
function packageStatement<Rows>(
  entry: TargetEntry,
  session: ConsoleSession,
  run: StatementRun<Rows>,
): StatementForm<Rows> {
  if (run.composed === true || run.plan === true) return composedStatement(entry, session, run);
  const { paging } = entry.engine;
  return paging === null ? sessionPagedStatement(entry, session, run) : hostPagedStatement(entry, session, run, paging);
}

/**
 * A statement Studio composed on a provider package's session, the query
 * route's plan statement first: sent exactly as composed, as an every-row call, `{ unlimited: true }`, so the package
 * applies no page, with the pump taking every row within the page's 32 MiB. The body is `packagePageBody`'s: every row
 * the host pumped, no next page, and the limit and offset the request named; a page the host cut by bytes is answered
 * short, limited. A composed statement runs the same at every offset, so a non-zero offset is refused before anything
 * is sent.
 *
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset (`unwrittenOffsetRefusal`).
 */
function composedStatement<Rows>(
  entry: TargetEntry,
  session: ConsoleSession,
  run: StatementRun<Rows>,
): StatementForm<Rows> {
  const limit = run.options.limit ?? DEFAULT_QUERY_LIMIT;
  const offset = run.options.offset ?? 0;
  if (offset > 0) throw unwrittenOffsetRefusal(offset);
  const result = firstResult(run.rows);
  return {
    session,
    statement: run.statement,
    page: { unlimited: true },
    pumpLimits: (answer) => result.limits(answer, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    cancelSent: () => false,
    body: (record) => {
      const page = { limit, offset, holds: Number.MAX_SAFE_INTEGER, nextPage: false };
      return packagePageBody(record, result.read(record), page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/**
 * The most rows the pump takes of `answer`, an answer to a request that named a page of `rows`: `rows` where the session
 * applied the page, and every row within the page's 32 MiB where it applied none. Such a session runs the statement the
 * same at every offset, so a row the host cut off could never be asked for again.
 */
function rowsOfPage(answer: Pick<ExecuteAnswer, "pageApplied">, rows: number): number {
  return answer.pageApplied ? rows : Number.MAX_SAFE_INTEGER;
}

/**
 * The page a statement on a provider package's session that writes its own page asks for, and its pump's limits: one
 * row past the page (#1440) for a page the package applied, so a next page is known to exist, and every row for one it
 * did not (`rowsOfPage`), whose answer then holds them all; the host
 * pumps the first result within that row count and the page's 32 MiB (`firstResult`). The statement is sent as
 * the caller wrote it. The body is `packagePageBody`'s (src/lib/api/editor-query.ts): the page's rows in the form the
 * run named, the columns' declared types and vector shapes, a next page offered only where the session honours `offset` and answered that it applied
 * the page, and the warnings by how the entry's engine record grants the package its own words.
 */
function sessionPagedStatement<Rows>(
  entry: TargetEntry,
  session: ConsoleSession,
  run: StatementRun<Rows>,
): StatementForm<Rows> {
  const limit = run.options.limit ?? DEFAULT_QUERY_LIMIT;
  const offset = run.options.offset ?? 0;
  const result = firstResult(run.rows);
  return {
    session,
    statement: run.statement,
    page: { limit: limit + 1, offset },
    pumpLimits: (answer) => result.limits(answer, rowsOfPage(answer, limit + 1), rowsOfPage(answer, limit)),
    cancelSent: () => false,
    body: (record) => {
      // A next page only for a page the session applied: one it did not apply runs the same at every offset.
      const nextPage = session.calls.console.execute.honours.includes("offset") && record.pageApplied;
      const page = { limit, offset, holds: rowsOfPage(record, limit), nextPage };
      return packagePageBody(record, result.read(record), page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/**
 * `statement` with the page `options` as the host's page writer prepares it (`prepareHostPage`), its text as it is sent:
 * one row past the page where the writer bounded it (`probePastPage`, #1440), as written where it did not.
 *
 * @throws {QueryError} A limit or offset that is no row bound, as the limiter refuses it, for a SELECT.
 */
function probedHostPage(paging: HostPaging, statement: string, options: QueryPrepareOptions): PreparedQuery {
  const writer = {
    prepareQuery: (text: string, page: QueryPrepareOptions) => prepareHostPage(paging, text, page),
  };
  const prepared = writer.prepareQuery(statement, options);
  return { ...prepared, query: probePastPage(writer, statement, options, prepared).query };
}

/**
 * The statement Studio writes on a provider package's session whose record states `paging`:
 * the host's page writer prepares the run's statement under the record's
 * grammar, and the statement it bounded is sent one row past the page, a statement it did not
 * bound as written (`probedHostPage`). Either is sent as an every-row call, `{ unlimited: true }`, and never with an offset, so the package
 * applies no page; the pump takes one row past the page for a bound Studio wrote, and every row within the page's 32 MiB
 * otherwise. The body is `packagePageBody`'s:
 * the page's rows, cut back to the page for a bound Studio wrote and every row otherwise, a next page offered only for a
 * bound Studio wrote, and the page's limit and offset as the writer read them.
 *
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset on a statement the writer did not bound, which would run
 *   the same at every offset (`unwrittenOffsetRefusal`), before anything is sent.
 * @throws {QueryError} A limit or offset that is no row bound, as the limiter refuses it, for a SELECT.
 */
function hostPagedStatement<Rows>(
  entry: TargetEntry,
  session: ConsoleSession,
  run: StatementRun<Rows>,
  paging: HostPaging,
): StatementForm<Rows> {
  const prepared = probedHostPage(paging, run.statement, run.options);
  if (!prepared.wasLimited && prepared.offset > 0) throw unwrittenOffsetRefusal(prepared.offset);
  const holds = prepared.wasLimited ? prepared.limit : Number.MAX_SAFE_INTEGER;
  const maxRows = prepared.wasLimited ? prepared.limit + 1 : Number.MAX_SAFE_INTEGER;
  const result = firstResult(run.rows);
  return {
    session,
    statement: prepared.query,
    page: { unlimited: true },
    pumpLimits: (answer) => result.limits(answer, maxRows, holds),
    cancelSent: () => false,
    body: (record) => {
      const page = { limit: prepared.limit, offset: prepared.offset, holds, nextPage: prepared.wasLimited };
      return packagePageBody(record, result.read(record), page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/** Studio's sentence for a read of the data profile whose page the host cut by bytes. */
const PROFILE_OVER_PAGE_SENTENCE = `The data profile's read answered more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers no figure from it.`;

/** Studio's sentence for a read-only statement whose page the host cut by bytes. */
const READ_ONLY_OVER_PAGE_SENTENCE = `The statement's result is more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers none of its rows.`;

/**
 * The result of the page of values `record` holds on a provider package's session, under `columns`, the first result's columns
 * the package answered, and those the page's rows brought (`pageColumns` in ./page-rows): the page's rows as records
 * keyed by their column names, each cell in Studio's row
 * form (`packageRows` in ./package-rows), a non-finite number left a number for each reader to write, its fields, the
 * declared types and vector shapes of the columns that state them (`packageColumnChannels`
 * in ./package-result-columns), the package's own row count where the page
 * holds every row and the package stated one, and the rows answered otherwise, and the package's execution time. A page
 * the host cut by bytes is `StudioByteBudgetRefusal` in `overPage`, outcome unknown, since the statement ran, naming
 * none of its rows: never a shorter result. The caller releases the record.
 *
 * @throws {StudioByteBudgetRefusal} For a page the host cut by bytes.
 */
function packagePageResult(record: PageRecord, columns: readonly Column[], overPage: string): QueryResult {
  if (record.page.end === "byte-limit") throw new StudioByteBudgetRefusal(overPage);
  const read = pageColumns(columns, record);
  const fields = read.map((column) => column.name);
  const rows = packageRows(fields, record.page.rows, { sparseRows: record.sparseRows === true });
  return {
    rows,
    fields,
    ...packageColumnChannels(read),
    rowCount: record.page.end === "done" && record.rowCount !== undefined ? record.rowCount : rows.length,
    executionTime: record.executionTimeMs,
    // The engine's own figures for the statement, each described by its provider, present only where it reported some.
    ...(record.stats === undefined ? {} : { stats: record.stats }),
  };
}

/**
 * The result of a read-only statement's page on a provider package's read-only statement session (`packagePageResult`),
 * read by the read-only execute's session arm (src/lib/api/read-only-execute.ts); it carries no warnings, which the
 * facade answers by the engine's record. A page the host held to a metadata-only operation (`metadataColumns`)
 * is answered under that operation's column names, with no column type and no vector column, never under
 * `columns`, the package's own.
 *
 * @throws {StudioByteBudgetRefusal} For a page the host cut by bytes, in Studio's sentence for a read-only statement.
 */
export function readOnlyPageResult(record: PageRecord, columns: readonly Column[]): QueryResult {
  const held = record.metadataColumns?.map((name) => ({ name }));
  return packagePageResult(record, held ?? columns, READ_ONLY_OVER_PAGE_SENTENCE);
}

/**
 * `form`, the form of a statement whose rows its record keeps as values (`VALUE_ROWS`), as a read of the data profile (`TargetReadForm`): its
 * session, statement, page and pump limits, the first result's columns kept from the answer the pump reads, and its
 * result the page's (`packagePageResult`), a page the host cut by bytes refused in the profile's sentence, never a
 * shorter result, since a shorter aggregate would be a wrong figure.
 */
function packageReadForm(form: StatementForm): TargetReadForm {
  let columns: readonly Column[] = [];
  return {
    session: form.session,
    statement: form.statement,
    page: form.page,
    pumpLimits: (answer) => {
      columns = answer.results[0]?.columns ?? [];
      return form.pumpLimits(answer);
    },
    answered: (record) => packagePageResult(record, columns, PROFILE_OVER_PAGE_SENTENCE),
  };
}

/** Which statement of a script's last unit the request's page is written into; null for a unit sent as written. */
type PagedStatement = (unit: ExecutionUnit, grammar: SqlGrammar) => SplitStatement | null;

/** A unit of a script as its execute is sent it, and the page its answer is. */
interface SentUnit {
  readonly statement: string;
  readonly page: PageBound;
  /**
   * The page the answer is, by whether the session applied the page the execute asked for and by how many results the
   * unit answered, which is known once it ended; the widest it may be without that count.
   */
  answers(pageApplied: boolean, resultCount?: number): PackagePage;
}

/**
 * What a unit of a script is sent as, and the page its answer is. A unit before the last is sent as written, asks for
 * every row and answers its first ones. The last
 * is sent the request's page as a statement of its own is: on an engine whose record states no paging the session is
 * asked for it, one row past it, and on one whose record does Studio writes it into the statement `pagedStatement` names
 * (`probedHostPage`). Where the session applied no page, and where Studio wrote none, the answer is every row from the
 * first, whatever offset the request named, since the statement runs the same at every one.
 *
 * A unit of several statements answers the first result among theirs. The page Studio wrote into the last of them is so
 * the answer's only where that result is the only one; and since the others run for what they do, the unit is read to
 * its end, as one before the last is, wherever its answer is every row.
 *
 * @throws {QueryError} A limit or offset that is no row bound, for a statement that is a SELECT.
 */
function sentUnit(
  { unit, read }: Pick<TransactionScriptUnitOpen, "unit" | "read">,
  paging: HostPaging | null,
  pagedStatement: PagedStatement,
): SentUnit {
  const severalStatements = unit.statements.length > 1;
  const asWritten = { statement: unit.sql, page: { unlimited: true } } as const;
  if ("rows" in read) {
    const first = {
      limit: read.rows,
      offset: 0,
      holds: read.rows,
      nextPage: false,
      ranWhole: true,
      severalStatements,
    };
    return { ...asWritten, answers: () => first };
  }
  const every = {
    limit: requestedRows(read.page),
    offset: 0,
    holds: Number.MAX_SAFE_INTEGER,
    nextPage: false,
    ranWhole: severalStatements,
    severalStatements,
  };
  if (paging === null) {
    const asked = pageBound(read.page);
    if ("unlimited" in asked) return { ...asWritten, answers: () => every };
    const { limit, offset } = asked;
    const applied = { limit, offset, holds: limit, nextPage: false, severalStatements };
    return {
      statement: unit.sql,
      page: { limit: limit + 1, offset },
      answers: (pageApplied) => (pageApplied ? applied : every),
    };
  }
  const paged = pagedStatement(unit, paging.grammar);
  if (paged === null) return { ...asWritten, answers: () => every };
  const { query, limit, offset, wasLimited } = probedHostPage(paging, paged.sql, read.page);
  const written = { limit, offset, holds: limit, nextPage: false, severalStatements };
  return {
    statement: unit.sql.slice(0, paged.start - unit.start) + query + unit.sql.slice(paged.end - unit.start),
    page: { unlimited: true },
    answers: (_, resultCount) => (wasLimited && (!severalStatements || resultCount === 1) ? written : every),
  };
}

/**
 * A unit of a script on a provider package's session, inside a transaction or of POST /api/db/multi-query: the session
 * itself, whose unit's rows exist only in its page. The unit is sent as `sentUnit` states, and the pump takes one row
 * past the page its answer is, the proof that there is more, within the page's 32 MiB; a unit before the last is read
 * to its end behind that page (`wholeRead` of the host core's `PageLimits`). Its answer is the page's (`packagePage` in
 * ./editor-query), with no next page, since a script is not run again for one: the rows the page holds in the form the
 * script named, the texts of their documents, whether there are more, and `warnings`, the package's as the caller answers
 * them, before Studio's own. A unit inside a transaction is handed no `warnings`, since the transaction route answers none
 * of the package's.
 */
function packageScriptUnit<Rows>(
  entry: TargetEntry,
  session: ConsoleSession,
  open: TransactionScriptUnitOpen<Rows>,
  pagedStatement: PagedStatement,
  warnings: (record: PageRecord) => QueryWarning[] = () => [],
): ScriptUnitForm<Rows> {
  const { statement, page, answers } = sentUnit(open, entry.engine.paging, pagedStatement);
  const result = firstResult(open.rows);
  return {
    session,
    statement,
    page,
    pumpLimits: (answer) => {
      const { holds, ranWhole = false, severalStatements = false } = answers(answer.pageApplied);
      return {
        ...result.limits(answer, Math.min(holds + 1, Number.MAX_SAFE_INTEGER), holds),
        wholeRead: ranWhole,
        countsRows: severalStatements,
      };
    },
    answered: (record) =>
      packagePage(record, result.read(record), answers(record.pageApplied, record.resultCount), warnings(record)),
  };
}

/**
 * The console target of `entry`, an entry (`TargetEntry`) for `connection`: a provider package's session with its declared environment and the
 * socket egress service of its open, the connection's own statement timeout or Studio's default, the marks of each
 * call on the entry, its statements, the
 * units of a script inside a transaction and the units of the editor's script on the session itself
 * (`packageStatement`, `packageScriptUnit`), the editor's units' warnings by how the entry's engine record grants the
 * package its own words (`packageWarningsByGrant`), the plan the session supports (`sessionExplainSupport` in
 * src/lib/db/client-capabilities.ts): the format its open stated, or its engine's record's where it stated none, the
 * one provider-meta answers, and the capabilities its
 * record composes (`recordCapabilities`), provider-meta's answer before any open, calling nothing on the session. The data profile's
 * composed read is the composed statement form (`composedStatement`), sent exactly as composed and never paged, and its
 * sample the statement form of an unmarked run asked a page of its rows (`packageStatement`): the bound Studio wrote
 * where the record states paging, the session's page otherwise, one row past the page either way; each answers the
 * page's result (`packageReadForm`).
 */
export function entryConsoleTarget(entry: TargetEntry, connection: EngineConnection): ConsoleTarget {
  const { opened } = entry;
  const { session } = opened;
  return {
    session,
    env: opened.env,
    socketEgress: opened.socketEgress,
    timeout: () => connectionStatementTimeout(connection),
    ...entryMarks(entry),
    statement: (run) => packageStatement(entry, session, run),
    transactionScriptUnit: (open) => packageScriptUnit(entry, session, open, pagedTransactionStatement),
    scriptUnit: (run) => ({
      ...packageScriptUnit(entry, session, run, pagedScriptStatement, (record) =>
        packageWarningsByGrant(record.warnings, entry.engine.grants.ownWords, run.scrub, run.route),
      ),
      cancelSent: () => false,
    }),
    explainSupport: () => sessionExplainSupport(entry.engine, session),
    capabilities: () =>
      recordCapabilities(entry.engine, declaredSessionModel(entry.engine), servedPackage(entry.engine).session),
    composedRead: (run) =>
      packageReadForm(composedStatement(entry, session, { ...run, rows: VALUE_ROWS, options: {}, composed: true })),
    sampleRead: (run, rows) => {
      const read = { ...run, rows: VALUE_ROWS, options: { limit: rows } };
      const form = packageReadForm(packageStatement(entry, session, read));
      // A sample reads its own page and no more, whether or not the session applied it.
      return {
        ...form,
        pumpLimits: (answer) => {
          const limits = form.pumpLimits(answer);
          return { ...limits, maxRows: Math.min(limits.maxRows, rows + 1) };
        },
      };
    },
  };
}

/**
 * What the read-only execute (src/lib/api/read-only-execute.ts) runs a statement on: a provider package's read-only
 * statement session, opened through its package by the provider factory (`getOrCreateReadOnlyStatementSession` in
 * src/lib/db/factory.ts) for an engine whose record offers `readOnlyStatements`, with its declared environment and the
 * marks of each call on its cache entry, its engine's record and core's scrub of its connection, by which the facade
 * answers its failures and its warnings (`entryReadOnlyTarget`).
 */
export type ReadOnlyStatementTarget = {
  readonly engine: EngineRecord;
  readonly scrub: ProviderTextScrub;
} & SessionTarget<ConsoleSession>;

/**
 * The read-only statement target of `entry`, a provider package's read-only statement session opened for `connection`
 * by the provider factory (`getOrCreateReadOnlyStatementSession`) or by the published library's session-backed
 * provider built as one (src/lib/provider-host/session-backed-provider.ts): the session with its declared environment,
 * the connection's own statement timeout or Studio's default, the marks of each call on the entry, the entry's engine
 * record, and `scrub`, core's scrub of the connection.
 */
export function entryReadOnlyTarget(
  entry: TargetEntry,
  connection: EngineConnection,
  scrub: ProviderTextScrub,
): ReadOnlyStatementTarget {
  const { opened } = entry;
  return {
    engine: entry.engine,
    scrub,
    ...packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection),
  };
}

/**
 * What the agent reading facade (`runAgentReading` in src/lib/api/agent-reading.ts) reads a provider package's curated
 * reading on: the read-only statement session of a package engine, the one the read-only execute's session target
 * holds (`entryReadOnlyTarget`), as the host core's agent reading call takes it, with its declared environment, its
 * open's socket egress service, the connection's statement timeout and the marks of each call on its cache entry, its
 * engine's record and core's scrub of its connection, by which the facade answers its failures.
 */
export interface AgentReadingTarget extends SessionTarget<AgentSession> {
  readonly engine: EngineRecord;
  readonly scrub: ProviderTextScrub;
}

/**
 * The agent reading target of `entry`, a provider package's read-only statement session opened for `connection` by the
 * provider factory (`getOrCreateReadOnlyStatementSession`): the session with its declared environment, the connection's
 * own statement timeout or Studio's default, the marks of each call on the entry, the entry's engine record, and
 * `scrub`, core's scrub of the connection. Its one caller is `readOnlyStatementSession` in
 * src/lib/api/editor-provider.ts, beside the read-only execute's target of the same entry.
 */
export function entryAgentReadingTarget(
  entry: TargetEntry,
  connection: EngineConnection,
  scrub: ProviderTextScrub,
): AgentReadingTarget {
  const { opened } = entry;
  return {
    engine: entry.engine,
    scrub,
    ...packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection),
  };
}

/** The brand only `entryComposedStatementsTarget` gives a target; no value of it exists at run time. */
declare const COMPOSED_STATEMENTS_BRAND: unique symbol;

/**
 * The target a statement Studio composed for the agent is sent to on a provider package's engine
 * (`runComposedSessionStatement` in src/lib/api/composed-statement.ts):
 * the console target of its read-only metadata session, the session opened under the read-only policy that does
 * not send the model's statements, with its engine's record and core's scrub of its connection. Branded, and built only
 * by `entryComposedStatementsTarget` over that session's entry, so an editor's console target is not one.
 */
export interface ComposedStatementsTarget {
  readonly [COMPOSED_STATEMENTS_BRAND]: true;
  readonly console: ConsoleTarget;
  readonly engine: EngineRecord;
  readonly scrub: ProviderTextScrub;
}

/**
 * The composed statements target of `entry`, a provider package's read-only metadata session opened for `connection` by
 * the provider factory (`getOrCreateReadOnlyMetadataSession`): its console target (`entryConsoleTarget`), the entry's
 * engine record, and `scrub`, core's scrub of the connection. Its one caller is `readOnlyMetadataSession` in
 * src/lib/api/editor-provider.ts, whose entry is always a provider package's (a census holds the caller).
 */
export function entryComposedStatementsTarget(
  entry: TargetEntry,
  connection: EngineConnection,
  scrub: ProviderTextScrub,
): ComposedStatementsTarget {
  const target: Omit<ComposedStatementsTarget, typeof COMPOSED_STATEMENTS_BRAND> = {
    console: entryConsoleTarget(entry, connection),
    engine: entry.engine,
    scrub,
  };
  return target as ComposedStatementsTarget;
}

/**
 * `call`, one host core call on `target`'s session, counted on the target's entry from its start until it ended
 * (`started`, `ended`), `undefined` for a call that threw; its record, or its error as the same object.
 */
export async function markedCall<Record extends CallEnd>(
  target: Pick<SessionTarget<unknown>, "started" | "ended">,
  call: () => Promise<Record>,
): Promise<Record> {
  target.started();
  let record: Record | undefined;
  try {
    record = await call();
    return record;
  } finally {
    target.ended(record);
  }
}

/**
 * The tree target of `entry`, an entry (`TargetEntry`) for `connection`: a provider package's session with its declared environment, the
 * connection's own statement timeout or Studio's default, no whole server, and the marks of each read on the entry.
 */
export function entryTreeTarget(entry: TargetEntry, connection: EngineConnection): TreeTarget {
  const { opened } = entry;
  return {
    ...packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection),
    wholeServer: () => null,
  };
}

/**
 * The source target of `entry`, an entry (`TargetEntry`) for `connection`: a provider package's session with its declared environment, the connection's own statement
 * timeout or Studio's default, and the marks of each read on the entry.
 */
export function entrySourceTarget(entry: TargetEntry, connection: EngineConnection): SessionTarget<ObjectsSession> {
  const { opened } = entry;
  return packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection);
}

/**
 * The opens a server-level connection's targets read through: the entry of its server session, and the entry of one
 * catalog's session (`getOrCreateCatalogSession` in src/lib/db/factory.ts), which admits the catalog first. The
 * builders that open through the factory hand them (src/lib/api/editor-provider.ts), and so does the VS Code backend,
 * which is handed the factory's functions.
 */
export interface ServerEntries {
  /** The server level the connection serves catalog sessions at (`catalogServerLevel` in src/lib/db/catalog-scope.ts). */
  readonly level: ServerLevel;
  readonly server: TargetEntry;
  openCatalog(catalog: string): Promise<TargetEntry>;
}

/**
 * The route of `connection`, a server-level connection of `engine`, to its catalogs' sessions, each built by `build`
 * from the entry `entries` opens for it and the connection naming that catalog at the entries' server level
 * (`catalogSessionConnection`).
 *
 * @throws {Error} A host defect, when the engine's declared session states no object model (`connectionObjectModel`).
 */
function catalogRoute<Target>(
  entries: ServerEntries,
  connection: EngineConnection,
  engine: EngineRecord,
  build: (entry: TargetEntry, connection: EngineConnection) => Target,
): CatalogRoute<Target> {
  const model = connectionObjectModel(engine, connection);
  if (model === null) throw new Error("A server-level connection's engine states no object model: a host defect.");
  return {
    model,
    open: async (catalog) =>
      build(await entries.openCatalog(catalog), catalogSessionConnection(entries.level, connection, catalog)),
  };
}

/**
 * The tree target of `connection`, a server-level connection of `engine` (`servesCatalogSessions` in
 * src/lib/db/catalog-scope.ts): its server session's (`entryTreeTarget` of `entries.server`), which answers the
 * top-level listing of the server's databases, naming the engine as a whole server (`wholeServer`), with the route of
 * every other read to the session of the catalog its address names first (`TreeTarget.catalogs`).
 */
export function serverTreeTarget(
  entries: ServerEntries,
  connection: EngineConnection,
  engine: EngineRecord,
): TreeTarget {
  return {
    ...entryTreeTarget(entries.server, connection),
    wholeServer: () => engine.id,
    catalogs: catalogRoute(entries, connection, engine, entryTreeTarget),
  };
}

/**
 * The source target of `connection`, a server-level connection of `engine`: its server session's
 * (`entrySourceTarget` of `entries.server`), whose model and offer a route reads, with the route of every source read
 * and edit call to the session of the catalog its path names first (`SourceTarget.catalogs`).
 */
export function serverSourceTarget(
  entries: ServerEntries,
  connection: EngineConnection,
  engine: EngineRecord,
): SourceTarget {
  return {
    ...entrySourceTarget(entries.server, connection),
    catalogs: catalogRoute(entries, connection, engine, entrySourceTarget),
  };
}

/**
 * The catalog `address` names first and the address within that catalog, for a request routed to a server-level
 * connection's catalog (`CatalogRoute`).
 *
 * @throws {StudioObjectModelRefusal} Not-sent, when the address names no catalog.
 */
export function catalogAddress(address: readonly string[]): {
  readonly catalog: string;
  readonly within: readonly string[];
} {
  const [catalog, ...within] = address;
  if (catalog === undefined) {
    throw new StudioObjectModelRefusal(
      "This connection reaches every database on its server, so a request below its databases names the database first.",
    );
  }
  return { catalog, within };
}

/**
 * The target of a provider package's `session` held by `entry`, the one the tree, source, monitoring and maintenance
 * targets of an entry build on (`entryTreeTarget`, `entrySourceTarget`, `entryMonitoringTarget`,
 * `packageMaintenanceOpening`): its declared environment `env` and the socket egress service of its open
 * `socketEgress`, the connection's own statement timeout or Studio's default, and the marks of each call on the entry.
 */
function packageTarget<Session>(
  entry: TargetEntry,
  session: Session,
  env: EnvReader,
  socketEgress: SocketEgress,
  connection: EngineConnection,
  use = true,
): SessionTarget<Session> {
  return {
    session,
    env,
    socketEgress,
    timeout: () => connectionStatementTimeout(connection),
    ...entryMarks(entry, use),
  };
}

/**
 * A call of an object facet a raised value is named by: the call of the session's member that raised it, an edit's by
 * its request's action.
 */
export type ObjectRead =
  | "tree read"
  | "source read"
  | "key scan"
  | "object edit plan"
  | "object edit current read"
  | "object edit apply"
  | "content read"
  | "upload";

/**
 * What `recordingRaised` records a raised value by: the read of the session's member that raised it, or the open of a
 * server-level connection's catalog session a routed read opened (`CatalogRoute.open`).
 */
export type RaisedBy = ObjectRead | "open";

/** The noun of an edit call of each action, the one `recordingRaised` records what it raised by. */
const EDIT_READS: Readonly<Record<EditAction, ObjectRead>> = Object.freeze({
  plan: "object edit plan",
  current: "object edit current read",
  apply: "object edit apply",
});

/**
 * `target` with each function its session holds, the tree read where the session offers `objects.tree`, the source read
 * where it offers `objects.source`, the key scan where it offers `objects.keyScan`, the edit where it offers
 * `objects.edit`, the content read where it offers `objects.content` and the upload where it offers `objects.upload`,
 * recording in `raised` each value
 * it threw or rejected with by the read of the member that raised it, passed on as the same value, so a caller answers
 * by the record only what the session's own calls raised, and the object routes as the read that raised it. The session
 * handed on holds exactly the members `target`'s session holds, so a function is present exactly where the session
 * offers its call, as `ObjectsSession` states, and `withholdsInventory` exactly where the session states it, so
 * `treeCall` holds the tree answers read through it to the inventory the engine withholds. Where `target`
 * routes catalogs, each catalog's target is read the same way, and a catalog session's failed open is recorded as the
 * open.
 */
export function recordingRaised<
  Target extends SessionTarget<ObjectsSession> & { readonly catalogs?: CatalogRoute<SessionTarget<ObjectsSession>> },
>(target: Target, raised: Map<unknown, RaisedBy>): Target {
  const { session, catalogs } = target;
  const { tree, source, keyScan, edit, content, upload } = session;
  const recorded =
    <Request, Answer>(call: (request: Request, ctx: CallContext) => Promise<Answer>, read: ObjectRead) =>
    async (request: Request, ctx: CallContext): Promise<Answer> => {
      try {
        return await call.call(session, request, ctx);
      } catch (error) {
        raised.set(error, read);
        throw error;
      }
    };
  return {
    ...target,
    ...(catalogs === undefined ? {} : { catalogs: recordingCatalogs(catalogs, raised) }),
    session: {
      calls: session.calls,
      ...(session.objectModel === undefined ? {} : { objectModel: session.objectModel }),
      ...(session.withholdsInventory === undefined ? {} : { withholdsInventory: session.withholdsInventory }),
      ...(tree === undefined ? {} : { tree: recorded(tree, "tree read") }),
      ...(source === undefined ? {} : { source: recorded(source, "source read") }),
      ...(keyScan === undefined ? {} : { keyScan: recorded(keyScan, "key scan") }),
      ...(edit === undefined
        ? {}
        : {
            edit: (request: EditRequest, ctx: CallContext) => recorded(edit, EDIT_READS[request.action])(request, ctx),
          }),
      ...(content === undefined ? {} : { content: recorded(content, "content read") }),
      ...(upload === undefined ? {} : { upload: recorded(upload, "upload") }),
    },
  };
}

/**
 * `catalogs` with each catalog's target read through `recordingRaised`, and each failure of a catalog session's open
 * recorded in `raised` as the open's.
 */
function recordingCatalogs<Target extends SessionTarget<ObjectsSession>>(
  catalogs: CatalogRoute<Target>,
  raised: Map<unknown, RaisedBy>,
): CatalogRoute<Target> {
  return {
    model: catalogs.model,
    open: async (catalog) => {
      let target: Target;
      try {
        target = await catalogs.open(catalog);
      } catch (error) {
        raised.set(error, "open");
        throw error;
      }
      return recordingRaised(target, raised);
    },
  };
}

/**
 * The monitoring target of `entry`, an entry (`TargetEntry`) for `connection`: a provider package's session with its declared environment, the
 * connection's own statement timeout or Studio's default, the marks of each read on the entry, and the session's
 * narrowed maintenance as the maintenance it accepts (`studioMaintenance` in src/lib/db/engine-facets/maintenance.ts).
 */
export function entryMonitoringTarget(entry: TargetEntry, connection: EngineConnection): MonitoringTarget {
  return monitoringTargetOf(entry, connection, true);
}

/**
 * `entryMonitoringTarget`'s target for a reader that only looks at a session already open, fleet health's auto-refresh:
 * its reads count as running, so the idle sweep never closes the session under one, and leave the session's idle clock
 * alone, so looking never keeps it open (#3534).
 */
export function entryLookMonitoringTarget(entry: TargetEntry, connection: EngineConnection): MonitoringTarget {
  return monitoringTargetOf(entry, connection, false);
}

function monitoringTargetOf(entry: TargetEntry, connection: EngineConnection, use: boolean): MonitoringTarget {
  const { opened } = entry;
  const { session } = opened;
  return {
    ...packageTarget(entry, session, opened.env, opened.socketEgress, connection, use),
    accepted: () => studioMaintenance(session),
  };
}

/**
 * Whether `error`, a failure of a tree or source read on a target `recordingRaised` read, is the session's own: a value
 * one of the session's functions raised, or a host defect, whose refusals name whose defect it is (`REFUSAL_AUTHOR` in
 * ./package-errors), such as a tree answer the host core refused. Any other failure is Studio's own.
 */
export function raisedByTreeRead(raised: ReadonlyMap<unknown, RaisedBy>, error: unknown): boolean {
  return raised.has(error) || error instanceof HostDefectError;
}

/**
 * The maintenance opening of `entry`, an entry (`TargetEntry`) for `connection` holding `opened`, a
 * provider package's session: the maintenance it accepts is the session's narrowed maintenance (`studioMaintenance` in
 * src/lib/db/engine-facets/maintenance.ts), and its target is the session with its declared environment, the connection's own statement timeout or Studio's default,
 * the marks of each call on the entry, the session's narrowed maintenance, and the engine user its open answered.
 */
export function packageMaintenanceOpening(
  entry: TargetEntry,
  opened: OpenedPackageSession,
  connection: EngineConnection,
): MaintenanceOpening {
  const { session } = opened;
  return {
    accepted: () => studioMaintenance(session),
    target: async () => ({
      ...packageTarget(entry, session, opened.env, opened.socketEgress, connection),
      maintenance: () => session.maintenance,
      engineUser: () => opened.engineUser,
    }),
  };
}
