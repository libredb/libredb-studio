/**
 * What a caller facade of the provider host core runs its calls on: a session target (`SessionTarget`), the session,
 * the environment and, for a provider package's session, the socket egress service every call of it is given, its
 * statement timeout and the run marks of the cache entry it lives in.
 *
 * Every builder of a legacy provider's session target lives here, the object tree's (`providerTreeTarget`), the object
 * source's (`providerSourceTarget`), the monitoring and health reads' (`providerMonitoringTarget`), the maintenance
 * calls' (`providerMaintenanceTarget`) and the console's, of the cancel, the editor's statements, the transaction calls
 * and the editor's script (`providerConsoleTarget`), so this is the one module of the caller facades that builds a
 * bridged session (`bridgedConsole`, `bridgedMaintenance`, `bridgedScriptUnit`, `bridgedTransactionScriptUnit` and
 * `bridgedComposedStatements` in src/lib/provider-host/legacy-bridge.ts). The data profile's sample and a statement
 * Studio composed are built here as read forms of a legacy provider too (`providerSampleRead` and `providerComposedRead`):
 * a legacy provider's console target states the data profile's reads with them (`ConsoleTarget.composedRead`,
 * `ConsoleTarget.sampleRead`), and the statistics read's facade reads the composed one alone (`composedStatementOn` in
 * src/lib/api/composed-statement.ts). It also holds every builder of a target
 * from an entry (`TargetEntry`), a cache entry of the provider factory, the published library's cached session-backed
 * provider's among them, or the session of its own the library's other session-backed provider holds, by the entry's form, so no facade and no route forks on who serves an engine. This module value-imports no provider
 * factory module (src/lib/db/factory.ts), so the VS Code backend, which is handed the factory's functions and imports
 * none of them, builds its targets here too; the builders that open through the factory live in
 * src/lib/api/editor-provider.ts and call these.
 * A provider package's entry's maintenance opening is built here too (`packageMaintenanceOpening`); a legacy
 * provider's reads the factory's declarations. So is the read-only execute's target (`ReadOnlyStatementTarget`): a
 * legacy provider's (`providerReadOnlyTarget`) or a provider package's read-only statement session's
 * (`entryReadOnlyTarget`), whose page is read into a result here (`readOnlyPageResult`), and the agent reading
 * target of the same session (`entryAgentReadingTarget`), a provider package's only.
 *
 * A target's marks count a call on its cache entry while the call runs, so the factory's idle sweep keeps the entry: a
 * provider package's session is marked from `started` until the call answered, or until the call a stop answered has
 * settled, a statement and a unit of a script inside a transaction among its calls; a legacy provider's target marks
 * nothing, since its provider reports its own runs in flight (`hasRunsInFlight`), as it did before targets.
 *
 * A console target also states how a statement, a unit of a script inside a transaction, a unit of the editor's
 * script and the data profile's reads run on its session (`StatementForm`, `ScriptUnitForm`, `EditorScriptUnitForm`,
 * `TargetReadForm`), and the capabilities its session is read under: through the legacy bridge for a legacy provider,
 * on the session itself for a provider package's, a statement Studio composed sent there as composed, so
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
  envReader,
  PAGE_MAX_BYTES,
  type PageBound,
  type PumpLimits,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import {
  type EditorQueryAnswer,
  type EditorQueryRun,
  editorPageBody,
  packagePageBody,
  packageWarningsByGrant,
  pageBound,
  statementTimeout,
} from "@/lib/api/editor-query";
import { packageRows } from "@/lib/api/package-rows";
import { packageColumnChannels } from "@/lib/api/package-result-columns";
import type { CachedSession } from "@/lib/db/factory";
import { StudioByteBudgetRefusal } from "@/lib/db/errors";
import {
  type HostPaging,
  hostScriptUnitText,
  hostTransactionUnitText,
  prepareHostPage,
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
import {
  type DatabaseProvider,
  isTransactionProvider,
  type MaintenanceDeclaration,
  type ObjectReadOptions,
  type ProviderCapabilities,
  type QueryPrepareOptions,
} from "@/lib/db/types";
import type { AgentSession } from "@/lib/provider-host/core/curated-reading";
import type { ConsoleSession, PageRecord, StoppedRecord } from "@/lib/provider-host/core/console";
import type { MaintenanceSession } from "@/lib/provider-host/core/maintenance";
import type { HealthSession, MonitoringSession } from "@/lib/provider-host/core/monitoring";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { HostDefectError } from "@/lib/provider-host/access";
import {
  bridgedComposedStatements,
  bridgedConsole,
  bridgedMaintenance,
  bridgedScriptUnit,
  bridgedTransactionScriptUnit,
  type TransactionScriptUnitOpen,
} from "@/lib/provider-host/legacy-bridge";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import type { ExecutionUnit } from "@/lib/sql/statement-splitter";
import type { DatabaseType, QueryResult, QueryWarning } from "@/lib/types";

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
  | { readonly kind: "answered" | "refused" | "page" }
  | Pick<StoppedRecord, "kind" | "settled">
  | undefined;

/** A session a caller facade runs its calls on, and what each call of it is given. */
export interface SessionTarget<Session> {
  readonly session: Session;
  /** The environment every call's context carries: none for a legacy provider, the declared one for a package's. */
  readonly env: EnvReader;
  /**
   * The socket egress service every call's context carries, by reference: a provider package's session's, the one its
   * open was handed; absent for a legacy provider, which dials by the decision of its own build.
   */
  readonly socketEgress?: SocketEgress;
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

/** A session target of the object tree's reads (src/lib/api/object-tree.ts). */
export interface TreeTarget extends SessionTarget<ObjectsSession> {
  /**
   * The legacy type of a connection that reaches every database on its server, whose provider declares catalog
   * sessions, which a walk over every container must not read (`assertNotWholeServer` in src/lib/db/catalog-scope.ts);
   * null for every other connection, a provider package's among them, whose record offers no catalog session. Read
   * when asked, so only a walk over every container reads a provider's capabilities for it.
   */
  wholeServer(): DatabaseType | null;
  /**
   * The agent run's read allowance, the ledger an agent run's grounding walk spends on a provider package's session:
   * each tree call on the target carries the host's service over it (`packageReadAllowance` in
   * src/lib/provider-host/package-read-allowance.ts, by `markedTreeCall` in ./object-tree.ts). Absent on every other
   * target, an editor's or an MCP call's tree among them, and on a legacy provider's, whose bridge carries the ledger
   * itself (`providerTreeTarget`).
   */
  readonly readAllowance?: RunReadAllowance;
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
   * The session's maintenance, read when a call is made: a legacy provider's is its declaration narrowed by what the
   * connected provider accepts (`bridgedMaintenance`), which the SDK refuses as `CallRefusalError` for a narrowing its
   * declaration cannot have, so a run answers that refusal as not sent, after the route admitted it; a provider
   * package's is the maintenance its open narrowed, which its open already checked.
   */
  maintenance(): EngineMaintenance;
  /**
   * The engine principal the session acts as, read when asked: a user name, never any part of a secret, which the
   * maintenance audit names (docs/providers/CONTRACT.md, clause C-67); undefined where the session names none.
   */
  engineUser(): string | undefined;
}

/** What a maintenance request opened: the maintenance its server accepts, and the target its call is made on. */
export interface MaintenanceOpening {
  /** The maintenance the opened session's server accepts, read when asked: the route's accepted and placement checks. */
  accepted(): AcceptedMaintenance;
  /**
   * The target the request's call is made on, built when asked, after those checks passed: a legacy provider's reads
   * its declarations first, so a refused request reads none.
   */
  target(): Promise<MaintenanceTarget>;
}

/**
 * What a statement's run form reads of the request: the statement, its page options, whether Studio composed it, core's
 * scrub of its connection, and the route a provider package's warnings are logged under.
 */
export type StatementRun = Pick<EditorQueryRun, "statement" | "options" | "composed" | "plan" | "scrub" | "route">;

/**
 * How one statement runs on a console target: the session its execute is sent to, the statement it is sent, the page it
 * asks for, the pump's limits, whether the run's cancel was sent, and the answer body of the page a record holds, which
 * releases the record.
 */
export interface StatementForm {
  readonly session: ConsoleSession;
  /** The statement the execute is sent: the run's own, or the one Studio wrote its page into (`hostPagedStatement`). */
  readonly statement: string;
  readonly page: PageBound;
  readonly pumpLimits: (answer: ExecuteAnswer) => PumpLimits;
  readonly cancelSent: () => boolean;
  readonly body: (record: PageRecord) => EditorQueryAnswer;
}

/**
 * How one unit of a script inside a transaction runs on a console target: its session, the statement and the page its
 * execute is sent, the pump's limits, and the unit's result read from the page its execute answered; the caller releases
 * the record.
 */
export interface ScriptUnitForm {
  readonly session: ConsoleSession;
  /**
   * The text the execute is sent: the unit's own, or, on an engine whose record states `paging`, the last unit with the
   * bound Studio wrote into its last read (`hostScriptUnitText`, `hostTransactionUnitText`).
   */
  readonly statement: string;
  /** The page the execute asks for: every row for a unit but the last, and for every unit Studio wrote a bound into. */
  readonly page: PageBound;
  readonly pumpLimits: (answer: ExecuteAnswer) => PumpLimits;
  /** @throws {StudioByteBudgetRefusal} For a provider package's page the host cut by bytes. */
  readonly answered: (record: PageRecord) => QueryResult;
}

/**
 * What one unit of a script of POST /api/db/multi-query runs with: the unit, the request's page options for the last
 * unit only, core's scrub of its connection and the route a provider package's warnings are logged under.
 */
export type EditorScriptUnitRun = TransactionScriptUnitOpen & Pick<StatementRun, "scrub" | "route">;

/** How one unit of the editor's script runs on a console target: its unit form, and whether its cancel was sent. */
export interface EditorScriptUnitForm extends ScriptUnitForm {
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
   * @throws {Error} When execute has not answered, a host defect, on a legacy provider's bridged session.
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
  statement(run: StatementRun): StatementForm;
  /** How the unit `open` names, of a script inside a transaction, runs on the target, built when asked, once per unit. */
  transactionScriptUnit(open: TransactionScriptUnitOpen): ScriptUnitForm;
  /**
   * How the unit `run` names, of a script of POST /api/db/multi-query, runs on the target, built when asked, once per
   * unit.
   */
  scriptUnit(run: EditorScriptUnitRun): EditorScriptUnitForm;
  /**
   * The plan the target's session supports, read when asked: whether it explains a statement, and in which format. A
   * legacy provider's is its capabilities'; a provider package's is the format its session's open stated, or its engine's
   * record's where it stated none.
   */
  explainSupport(): Pick<ProviderCapabilities, "supportsExplain" | "explainFormat">;
  /**
   * The capabilities the target's session is read under, read when asked: the data profile's gate, its statements and
   * its names read them. A legacy provider's are its own; a provider package's are composed from its engine's record
   * (`recordCapabilities` in src/lib/db/client-capabilities.ts), the answer provider-meta gives for it before any open.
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
 * How one read whose whole result its caller reads runs on a legacy provider's bridged session: its session, the
 * pump's limits, and the legacy result its execute answered, by reference.
 */
export interface ReadForm {
  readonly session: ConsoleSession;
  readonly pumpLimits: (answer: ExecuteAnswer) => PumpLimits;
  /** @throws {Error} When execute has not answered, a host defect. */
  readonly answered: () => QueryResult;
}

/**
 * The data profile's sample read of `provider` (`ConsoleTarget.sampleRead` of `providerConsoleTarget`): one bridged
 * console session of it, built when this is called with a page of `rows`, so the provider's prepare writes its own
 * bound, one row past the page; its legacy result answered by reference.
 */
function providerSampleRead(provider: DatabaseProvider, rows: number): ReadForm {
  const bridged = bridgedConsole(provider, { limit: rows });
  return { session: bridged.session, pumpLimits: bridged.pumpLimits, answered: () => bridged.answered().result };
}

/**
 * A read of `provider` of a statement Studio composed (`composedStatementOn` in src/lib/api/composed-statement.ts, and
 * `ConsoleTarget.composedRead` of `providerConsoleTarget`): one composed statement session of it
 * (`bridgedComposedStatements`), built when this is called, whose execute sends the provider's plain `query` the
 * statement alone.
 */
export function providerComposedRead(provider: DatabaseProvider): ReadForm {
  return bridgedComposedStatements(provider);
}

/** A legacy provider reads no declared environment, so its calls get a reader of none. */
const NO_ENVIRONMENT = envReader([], () => undefined);

/** The marks of a target that counts nothing: a legacy provider's. */
const NO_MARKS = Object.freeze({ started: () => undefined, ended: () => undefined });

/**
 * The marks of a call on `entry`: `running` counts the call from its start until it ended, or, when a stop ended it,
 * until the call it stopped waiting for has settled, so the idle sweep never closes a session under a call in flight;
 * `lastUsed` is the time the call ended.
 */
function entryMarks(entry: TargetEntry): Pick<SessionTarget<unknown>, "started" | "ended"> {
  return {
    started: () => {
      entry.running += 1;
    },
    ended: (record) => {
      entry.lastUsed = Date.now();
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
 * The target of `provider`: one bridged session of it, built when this is called, which reads the provider's
 * capabilities once for its object model, before any host core is read; no environment, no marks, and, when asked,
 * the provider's statement timeout. `objectReads` is handed to the bridge as it is.
 */
function providerTarget(provider: DatabaseProvider, objectReads: ObjectReadOptions): SessionTarget<ObjectsSession> {
  return { session: bridgedConsole(provider, {}, objectReads).session, ...providerFields(provider) };
}

/**
 * The tree target of `provider`: its target (`providerTarget`) and, when asked, the provider's type as `wholeServer`
 * where its capabilities declare catalog sessions.
 * `objectReads` is handed to the bridge as it is: the agent's billed-read allowance, where the walk has one.
 */
export function providerTreeTarget(provider: DatabaseProvider, objectReads: ObjectReadOptions = {}): TreeTarget {
  return {
    ...providerTarget(provider, objectReads),
    wholeServer: () => (provider.getCapabilities().catalogSessions === true ? provider.type : null),
  };
}

/**
 * What every target of `provider` holds beside its session: no environment, the provider's statement timeout read when
 * asked, and no marks.
 */
function providerFields(provider: DatabaseProvider): Omit<SessionTarget<unknown>, "session"> {
  return { env: NO_ENVIRONMENT, timeout: () => statementTimeout(provider), ...NO_MARKS };
}

/**
 * The monitoring target of `provider`: one bridged session of it, built when this is called, whose panels are its
 * engine's and whose health is the provider's; no environment, no marks, and, when asked, the provider's statement
 * timeout and its capabilities as the maintenance it accepts.
 */
export function providerMonitoringTarget(provider: DatabaseProvider): MonitoringTarget {
  return {
    session: bridgedConsole(provider, {}).session,
    accepted: () => provider.getCapabilities(),
    ...providerFields(provider),
  };
}

/**
 * The maintenance target of `provider`: one bridged session of it, built when this is called, as
 * `providerMonitoringTarget` builds it, its maintenance read when a call reads it, `declared`, the provider's
 * maintenance before it connected, narrowed by what the connected provider accepts at that call (`bridgedMaintenance`),
 * and its engine user the provider's, read when asked.
 */
export function providerMaintenanceTarget(
  provider: DatabaseProvider,
  declared: MaintenanceDeclaration,
): MaintenanceTarget {
  return {
    session: bridgedConsole(provider, {}).session,
    maintenance: () => bridgedMaintenance(provider, declared),
    engineUser: () => provider.engineUser?.(),
    ...providerFields(provider),
  };
}

/**
 * The console target of `provider`: one bridged session of it, built when this is called, whose `console.cancel` is
 * offered exactly where the provider can cancel and `console.transaction` exactly where it holds a transaction session;
 * no environment, no marks, and, when asked, the provider's statement timeout and its capabilities as the plan it
 * supports.
 *
 * Each statement runs on a bridged session of its own, built with the run's page options (`bridgedConsole`): it asks
 * the page as the request bounds it, the bridge adding the probe row in its prepare, with the bridge's pump limits and
 * cancel, and its body is built from the legacy result (`editorPageBody`). Each unit of a script inside a transaction
 * runs on the bridge's transaction script unit session (`bridgedTransactionScriptUnit`, clause C-50) where the provider
 * holds a transaction session, and otherwise on its bridged console session, whose calls do not offer
 * `console.transaction`, so the host core refuses the unit's request before the call, not-sent, as it refuses that
 * request for every session that does not offer it. Each unit of the editor's script runs on the bridge's script unit
 * session (`bridgedScriptUnit`, clause C-50), the last one's last read bounded under the provider's own type, which is
 * its connection's, with the request's page options. The data profile's composed read runs on a composed statement
 * session of its own (`providerComposedRead`), every row as its page, the provider's plain `query` sent the statement
 * alone, and its sample on a bridged console session of its own asked its page (`providerSampleRead`), the provider's
 * prepare writing its bound one row past it; each answers the provider's result by reference. Its capabilities are the
 * provider's own, read when asked.
 */
export function providerConsoleTarget(provider: DatabaseProvider): ConsoleTarget {
  return {
    session: bridgedConsole(provider, {}).session,
    ...providerFields(provider),
    statement: (run) => {
      const bridged = bridgedConsole(provider, run.options);
      return {
        session: bridged.session,
        statement: run.statement,
        page: pageBound(run.options),
        pumpLimits: bridged.pumpLimits,
        cancelSent: () => bridged.run.cancelSent,
        body: (record) => editorPageBody(record, bridged.answered, run.scrub),
      };
    },
    transactionScriptUnit: (open) => {
      const sent = { statement: open.unit.sql, page: unitPage(open) };
      if (isTransactionProvider(provider)) return { ...bridgedTransactionScriptUnit(provider, open), ...sent };
      const bridged = bridgedConsole(provider, {});
      return {
        session: bridged.session,
        ...sent,
        pumpLimits: bridged.pumpLimits,
        answered: () => bridged.answered().result,
      };
    },
    scriptUnit: (run) => ({
      ...bridgedScriptUnit(
        provider,
        run.lastUnitOptions === undefined
          ? { unit: run.unit }
          : { unit: run.unit, tailBound: { dialect: provider.type, options: run.lastUnitOptions } },
      ),
      statement: run.unit.sql,
      page: unitPage(run),
    }),
    explainSupport: () => provider.getCapabilities(),
    capabilities: () => provider.getCapabilities(),
    composedRead: (run) => {
      const form = providerComposedRead(provider);
      return {
        session: form.session,
        statement: run.statement,
        page: { unlimited: true },
        pumpLimits: form.pumpLimits,
        answered: () => form.answered(),
      };
    },
    sampleRead: (run, rows) => {
      const form = providerSampleRead(provider, rows);
      return {
        session: form.session,
        statement: run.statement,
        page: pageBound({ limit: rows }),
        pumpLimits: form.pumpLimits,
        answered: () => form.answered(),
      };
    },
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
function packageStatement(entry: TargetEntry, session: ConsoleSession, run: StatementRun): StatementForm {
  if (run.composed === true || run.plan === true) return composedStatement(entry, session, run);
  const { paging } = entry.engine;
  return paging === null ? sessionPagedStatement(entry, session, run) : hostPagedStatement(entry, session, run, paging);
}

/**
 * A statement Studio composed on a provider package's session (docs/providers/CONTRACT.md, clause C-85), the query
 * route's plan statement first: sent exactly as composed, as an every-row call, `{ unlimited: true }`, so the package
 * applies no page, with the pump taking every row within the page's 32 MiB. The body is `packagePageBody`'s: every row
 * the host pumped, no next page, and the limit and offset the request named; a page the host cut by bytes is answered
 * short, limited. A composed statement runs the same at every offset, so a non-zero offset is refused before anything
 * is sent.
 *
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset (`unwrittenOffsetRefusal`).
 */
function composedStatement(entry: TargetEntry, session: ConsoleSession, run: StatementRun): StatementForm {
  const limit = run.options.limit ?? DEFAULT_QUERY_LIMIT;
  const offset = run.options.offset ?? 0;
  if (offset > 0) throw unwrittenOffsetRefusal(offset);
  let columns: readonly Column[] = [];
  return {
    session,
    statement: run.statement,
    page: { unlimited: true },
    pumpLimits: (answer) => {
      columns = answer.results[0]?.columns ?? [];
      return { maxRows: Number.MAX_SAFE_INTEGER, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };
    },
    cancelSent: () => false,
    body: (record) => {
      const page = { limit, offset, holds: Number.MAX_SAFE_INTEGER, nextPage: false };
      return packagePageBody(record, columns, page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/**
 * The page a statement on a provider package's session that writes its own page asks for, and its pump's limits: one
 * row past the page (#1440), whether or not the package applies the page, so a next page is known to exist; the host
 * pumps the first result within that row count and the page's 32 MiB, and the first result's columns are kept from the
 * answer the pump reads, since the page record of a request without `readOnly` carries none. The statement is sent as
 * the caller wrote it. The body is `packagePageBody`'s (src/lib/api/editor-query.ts): the page's rows as records keyed
 * by their column names, each cell in a legacy provider's row form (`packageRows` in ./package-rows), a non-finite
 * number written as its word, the columns' declared types and vector shapes, a next page offered only where the session honours `offset` and answered that it applied
 * the page, and the warnings by how the entry's engine record grants the package its own words.
 */
function sessionPagedStatement(entry: TargetEntry, session: ConsoleSession, run: StatementRun): StatementForm {
  const limit = run.options.limit ?? DEFAULT_QUERY_LIMIT;
  const offset = run.options.offset ?? 0;
  let columns: readonly Column[] = [];
  return {
    session,
    statement: run.statement,
    page: { limit: limit + 1, offset },
    pumpLimits: (answer) => {
      columns = answer.results[0]?.columns ?? [];
      return { maxRows: limit + 1, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };
    },
    cancelSent: () => false,
    body: (record) => {
      // A next page only for a page the session applied: one it did not apply runs the same at every offset.
      const nextPage = session.calls.console.execute.honours.includes("offset") && record.pageApplied;
      const page = { limit, offset, holds: limit, nextPage };
      return packagePageBody(record, columns, page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/**
 * The statement Studio writes on a provider package's session whose record states `paging` (docs/providers/CONTRACT.md,
 * clauses S-25 and C-85): the host's page writer (`prepareHostPage`) prepares the run's statement under the record's
 * grammar, and the statement it bounded is sent one row past the page (`probePastPage`, #1440), a statement it did not
 * bound as written. Either is sent as an every-row call, `{ unlimited: true }`, and never with an offset, so the package
 * applies no page; the pump takes one row past the page for a bound Studio wrote, and every row within the page's 32 MiB
 * otherwise, as the legacy bridge reads a statement its provider's prepare left alone. The body is `packagePageBody`'s:
 * the page's rows, cut back to the page for a bound Studio wrote and every row otherwise, a next page offered only for a
 * bound Studio wrote, and the page's limit and offset as the writer read them.
 *
 * @throws {StudioOffsetRefusal} Not-sent, for a non-zero offset on a statement the writer did not bound, which would run
 *   the same at every offset (`unwrittenOffsetRefusal`), before anything is sent.
 * @throws {QueryError} A limit or offset that is no row bound, as the limiter refuses it, for a SELECT.
 */
function hostPagedStatement(
  entry: TargetEntry,
  session: ConsoleSession,
  run: StatementRun,
  paging: HostPaging,
): StatementForm {
  const writer = {
    prepareQuery: (statement: string, options: QueryPrepareOptions) => prepareHostPage(paging, statement, options),
  };
  const prepared = writer.prepareQuery(run.statement, run.options);
  if (!prepared.wasLimited && prepared.offset > 0) throw unwrittenOffsetRefusal(prepared.offset);
  const sent = probePastPage(writer, run.statement, run.options, prepared);
  const holds = prepared.wasLimited ? prepared.limit : Number.MAX_SAFE_INTEGER;
  let columns: readonly Column[] = [];
  return {
    session,
    statement: sent.query,
    page: { unlimited: true },
    pumpLimits: (answer) => {
      columns = answer.results[0]?.columns ?? [];
      const maxRows = prepared.wasLimited ? prepared.limit + 1 : Number.MAX_SAFE_INTEGER;
      return { maxRows, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };
    },
    cancelSent: () => false,
    body: (record) => {
      const page = { limit: prepared.limit, offset: prepared.offset, holds, nextPage: prepared.wasLimited };
      return packagePageBody(record, columns, page, entry.engine.grants.ownWords, run.scrub, run.route);
    },
  };
}

/**
 * The page a unit of a script asks for as the caller sends it: the request's page for the last unit, the one opened
 * with `lastUnitOptions`, and every row for any other.
 */
function unitPage(open: TransactionScriptUnitOpen): PageBound {
  return open.lastUnitOptions === undefined ? { unlimited: true } : pageBound(open.lastUnitOptions);
}

/** Studio's sentence for a unit of a script inside a transaction whose page the host cut by bytes. */
const UNIT_OVER_PAGE_SENTENCE = `The unit's result is more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, and a script's answer has no field to say where a page ends, so Studio answers none of its rows.`;

/** Studio's sentence for a read of the data profile whose page the host cut by bytes. */
const PROFILE_OVER_PAGE_SENTENCE = `The data profile's read answered more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers no figure from it.`;

/** Studio's sentence for a read-only statement whose page the host cut by bytes. */
const READ_ONLY_OVER_PAGE_SENTENCE = `The statement's result is more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers none of its rows.`;

/**
 * The result of the page `record` holds on a provider package's session, under `columns`, the first result's columns
 * the package answered: the page's rows as records keyed by their column names, each cell in a legacy provider's row
 * form (`packageRows` in ./package-rows), a non-finite number left a number for each reader to write as a legacy
 * result's, its fields, the declared types and vector shapes of the columns that state them (`packageColumnChannels`
 * in ./package-result-columns), the package's own row count where the page
 * holds every row and the package stated one, and the rows answered otherwise, and the package's execution time. A page
 * the host cut by bytes is `StudioByteBudgetRefusal` in `overPage`, outcome unknown, since the statement ran, naming
 * none of its rows: never a shorter result. The caller releases the record.
 *
 * @throws {StudioByteBudgetRefusal} For a page the host cut by bytes.
 */
function packagePageResult(record: PageRecord, columns: readonly Column[], overPage: string): QueryResult {
  if (record.page.end === "byte-limit") throw new StudioByteBudgetRefusal(overPage);
  const fields = columns.map((column) => column.name);
  const rows = packageRows(fields, record.page.rows, { sparseRows: record.sparseRows === true });
  return {
    rows,
    fields,
    ...packageColumnChannels(columns),
    rowCount: record.page.end === "done" && record.rowCount !== undefined ? record.rowCount : rows.length,
    executionTime: record.executionTimeMs,
  };
}

/**
 * The result of a read-only statement's page on a provider package's read-only statement session (`packagePageResult`),
 * read by the read-only execute's session arm (src/lib/api/read-only-execute.ts); it carries no warnings, which the
 * facade answers by the engine's record. A page the host held to a metadata-only operation (`metadataColumns`, clause
 * M-62) is answered under that operation's column names, with no column type and no vector column, never under
 * `columns`, the package's own.
 *
 * @throws {StudioByteBudgetRefusal} For a page the host cut by bytes, in Studio's sentence for a read-only statement.
 */
export function readOnlyPageResult(record: PageRecord, columns: readonly Column[]): QueryResult {
  const held = record.metadataColumns?.map((name) => ({ name }));
  return packagePageResult(record, held ?? columns, READ_ONLY_OVER_PAGE_SENTENCE);
}

/**
 * `form`, a statement's form on a provider package's session, as a read of the data profile (`TargetReadForm`): its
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

/**
 * A unit of a script on a provider package's session, inside a transaction or of POST /api/db/multi-query: the session
 * itself, whose unit's rows exist only in its page. On an engine whose record states no paging, the unit's text is sent
 * as written, and the pump takes every row of a unit but the last, and the request's page for the last
 * (`lastUnitOptions`), no row past it, since a script's answer carries no pagination. On an engine whose record states
 * `paging`, `bounded` writes the last unit's text, its last read bounded by Studio as the legacy bridge bounds it
 * (`hostScriptUnitText` for the editor's script, `hostTransactionUnitText` inside a transaction), every unit is sent as
 * every row and never probed, and the pump takes every row within the page's 32 MiB, as the legacy bridge answers a
 * script's unit. Its result is the page's result (`packagePageResult`), and its warnings as `warnings` answers them,
 * present only where it answers at least one. A unit inside a transaction is handed no `warnings`, since the
 * transaction route's answer reads none. A page the host cut by bytes is `StudioByteBudgetRefusal` in the unit's own
 * sentence, outcome unknown, since the statement ran, naming none of its rows: never a shorter result.
 */
function packageScriptUnit(
  entry: TargetEntry,
  session: ConsoleSession,
  open: TransactionScriptUnitOpen,
  bounded: (paging: HostPaging, unit: ExecutionUnit, options: QueryPrepareOptions) => string,
  warnings?: (record: PageRecord) => QueryWarning[],
): ScriptUnitForm {
  const { paging } = entry.engine;
  const { unit, lastUnitOptions } = open;
  const hostPaged = paging !== null;
  const page: PageBound = hostPaged ? { unlimited: true } : unitPage(open);
  const statement = hostPaged && lastUnitOptions !== undefined ? bounded(paging, unit, lastUnitOptions) : unit.sql;
  const maxRows = "unlimited" in page ? Number.MAX_SAFE_INTEGER : page.limit;
  let columns: readonly Column[] = [];
  return {
    session,
    statement,
    page,
    pumpLimits: (answer) => {
      columns = answer.results[0]?.columns ?? [];
      return { maxRows, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES };
    },
    answered: (record) => {
      const result = packagePageResult(record, columns, UNIT_OVER_PAGE_SENTENCE);
      const answered = warnings?.(record) ?? [];
      return { ...result, ...(answered.length > 0 && { warnings: answered }) };
    },
  };
}

/**
 * The console target of `entry`, an entry (`TargetEntry`) for `connection`, by its form: a legacy
 * provider's through `providerConsoleTarget`; a provider package's session with its declared environment and the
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
  if (opened.form === "provider") return providerConsoleTarget(opened.provider);
  const { session } = opened;
  return {
    session,
    env: opened.env,
    socketEgress: opened.socketEgress,
    timeout: () => connectionStatementTimeout(connection),
    ...entryMarks(entry),
    statement: (run) => packageStatement(entry, session, run),
    transactionScriptUnit: (open) => packageScriptUnit(entry, session, open, hostTransactionUnitText),
    scriptUnit: (run) => ({
      ...packageScriptUnit(entry, session, run, hostScriptUnitText, (record) =>
        packageWarningsByGrant(record.warnings, entry.engine.grants.ownWords, run.scrub, run.route),
      ),
      cancelSent: () => false,
    }),
    explainSupport: () => sessionExplainSupport(entry.engine, session),
    capabilities: () =>
      recordCapabilities(entry.engine, declaredSessionModel(entry.engine), servedPackage(entry.engine).session),
    composedRead: (run) => packageReadForm(composedStatement(entry, session, { ...run, options: {}, composed: true })),
    sampleRead: (run, rows) => packageReadForm(packageStatement(entry, session, { ...run, options: { limit: rows } })),
  };
}

/**
 * What the read-only execute (src/lib/api/read-only-execute.ts) runs a statement on, by form:
 * - `"provider"`: a legacy provider acquired under an execution profile that sends statements, over which the facade
 *   opens the legacy bridge's read-only statement session (`providerReadOnlyTarget`);
 * - `"session"`: a provider package's read-only statement session, opened through its package by the provider factory
 *   (`getOrCreateReadOnlyStatementSession` in src/lib/db/factory.ts) for an engine whose record offers
 *   `readOnlyStatements`, with its declared environment and the marks of each call on its cache entry, its engine's
 *   record and core's scrub of its connection, by which the facade answers its failures and its warnings
 *   (`entryReadOnlyTarget`).
 */
export type ReadOnlyStatementTarget =
  | { readonly form: "provider"; readonly provider: DatabaseProvider }
  | ({
      readonly form: "session";
      readonly engine: EngineRecord;
      readonly scrub: ProviderTextScrub;
    } & SessionTarget<ConsoleSession>);

/** The read-only statement target of `provider`, a legacy provider acquired under a profile that sends statements. */
export function providerReadOnlyTarget(provider: DatabaseProvider): ReadOnlyStatementTarget {
  return { form: "provider", provider };
}

/**
 * The read-only statement target of `entry`, a provider package's read-only statement session opened for `connection`
 * by the provider factory (`getOrCreateReadOnlyStatementSession`) or by the published library's session-backed
 * provider built as one (src/lib/provider-host/session-backed-provider.ts): the session with its declared environment,
 * the connection's own statement timeout or Studio's default, the marks of each call on the entry, the entry's engine
 * record, and `scrub`, core's scrub of the connection.
 *
 * @throws {Error} A host defect, for an entry that holds a legacy provider: only an opener of a provider package's
 *   read-only statement session answers an entry this reads.
 */
export function entryReadOnlyTarget(
  entry: TargetEntry,
  connection: EngineConnection,
  scrub: ProviderTextScrub,
): ReadOnlyStatementTarget {
  const opened = readOnlyStatementOpening(entry, "read-only statement target");
  return {
    form: "session",
    engine: entry.engine,
    scrub,
    ...packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection),
  };
}

/**
 * What `entry`, a provider package's read-only statement session's cache entry, holds open: the package's session, its
 * declared environment and its open's socket egress service, read by `target`, the builder's own words for what it
 * builds, so the read-only execute's target and the agent reading target of one entry read it alike.
 *
 * @throws {Error} A host defect naming `target`, for an entry that holds a legacy provider: only an opener of a
 *   provider package's read-only statement session answers an entry these builders read.
 */
function readOnlyStatementOpening(
  entry: TargetEntry,
  target: string,
): Extract<TargetEntry["opened"], { readonly form: "session" }> {
  const { opened } = entry;
  if (opened.form === "provider") {
    throw new Error(
      `A legacy provider's cache entry reached the ${target} of a provider package's session: a host defect.`,
    );
  }
  return opened;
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
 *
 * @throws {Error} A host defect, for an entry that holds a legacy provider (`readOnlyStatementOpening`): a legacy
 *   engine has no agent reading call, and only an opener of a provider package's read-only statement session answers
 *   an entry this reads.
 */
export function entryAgentReadingTarget(
  entry: TargetEntry,
  connection: EngineConnection,
  scrub: ProviderTextScrub,
): AgentReadingTarget {
  const opened = readOnlyStatementOpening(entry, "agent reading target");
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
 * (`runComposedSessionStatement` in src/lib/api/composed-statement.ts, docs/providers/CONTRACT.md, clauses M-69 and
 * C-66): the console target of its read-only metadata session, the session opened under the read-only policy that does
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
 * The source target of `provider` (src/lib/api/object-source.ts): its target (`providerTarget`), whose session offers
 * `objects.source` exactly where the provider defines `readObjectSource`.
 */
export function providerSourceTarget(provider: DatabaseProvider): SessionTarget<ObjectsSession> {
  return providerTarget(provider, {});
}

/**
 * The tree target of `entry`, an entry (`TargetEntry`) for `connection`, by its form: a legacy
 * provider's through `providerTreeTarget`; a provider package's session with its declared environment, the
 * connection's own statement timeout or Studio's default, no whole server, and the marks of each read on the entry.
 */
export function entryTreeTarget(entry: TargetEntry, connection: EngineConnection): TreeTarget {
  const { opened } = entry;
  if (opened.form === "provider") return providerTreeTarget(opened.provider);
  return {
    ...packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection),
    wholeServer: () => null,
  };
}

/**
 * The source target of `entry`, an entry (`TargetEntry`) for `connection`, by its form: a legacy
 * provider's through `providerSourceTarget`, whose session offers `objects.source` exactly where the provider defines
 * `readObjectSource`; a provider package's session with its declared environment, the connection's own statement
 * timeout or Studio's default, and the marks of each read on the entry.
 */
export function entrySourceTarget(entry: TargetEntry, connection: EngineConnection): SessionTarget<ObjectsSession> {
  const { opened } = entry;
  if (opened.form === "provider") return providerSourceTarget(opened.provider);
  return packageTarget(entry, opened.session, opened.env, opened.socketEgress, connection);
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
): SessionTarget<Session> {
  return {
    session,
    env,
    socketEgress,
    timeout: () => connectionStatementTimeout(connection),
    ...entryMarks(entry),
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
  | "object edit apply";

/** The noun of an edit call of each action, the one `recordingRaised` records what it raised by. */
const EDIT_READS: Readonly<Record<EditAction, ObjectRead>> = Object.freeze({
  plan: "object edit plan",
  current: "object edit current read",
  apply: "object edit apply",
});

/**
 * `target` with each function its session holds, the tree read where the session offers `objects.tree`, the source read
 * where it offers `objects.source`, the key scan where it offers `objects.keyScan` and the edit where it offers
 * `objects.edit`, recording in `raised` each value
 * it threw or rejected with by the read of the member that raised it, passed on as the same value, so a caller answers
 * by the record only what the session's own calls raised, and the object routes as the read that raised it. The session
 * handed on holds exactly the members `target`'s session holds, so a function is present exactly where the session
 * offers its call, as `ObjectsSession` states, and `withholdsInventory` exactly where the session states it, so
 * `treeCall` holds the tree answers read through it to the inventory the engine withholds (clause C-62).
 */
export function recordingRaised<Target extends SessionTarget<ObjectsSession>>(
  target: Target,
  raised: Map<unknown, ObjectRead>,
): Target {
  const { session } = target;
  const { tree, source, keyScan, edit } = session;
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
    },
  };
}

/**
 * The monitoring target of `entry`, an entry (`TargetEntry`) for `connection`, by its form: a legacy
 * provider's through `providerMonitoringTarget`; a provider package's session with its declared environment, the
 * connection's own statement timeout or Studio's default, the marks of each read on the entry, and the session's
 * narrowed maintenance as the maintenance it accepts (`studioMaintenance` in src/lib/db/engine-facets/maintenance.ts).
 */
export function entryMonitoringTarget(entry: TargetEntry, connection: EngineConnection): MonitoringTarget {
  const { opened } = entry;
  if (opened.form === "provider") return providerMonitoringTarget(opened.provider);
  const { session } = opened;
  return {
    ...packageTarget(entry, session, opened.env, opened.socketEgress, connection),
    accepted: () => studioMaintenance(session),
  };
}

/**
 * Whether `error`, a failure of a tree or source read on a target `recordingRaised` read, is the session's own: a value
 * one of the session's functions raised, or a host defect, whose refusals name whose defect it is (`REFUSAL_AUTHOR` in
 * ./package-errors), such as a tree answer the host core refused. Any other failure is Studio's own.
 */
export function raisedByTreeRead(raised: ReadonlyMap<unknown, ObjectRead>, error: unknown): boolean {
  return raised.has(error) || error instanceof HostDefectError;
}

/**
 * The maintenance opening of `entry`, an entry (`TargetEntry`) for `connection` holding `opened`, a
 * provider package's session: the maintenance it accepts is the session's narrowed maintenance (`studioMaintenance` in
 * src/lib/db/engine-facets/maintenance.ts), and its target is the session with its declared environment, the connection's own statement timeout or Studio's default,
 * the marks of each call on the entry, the session's narrowed maintenance, and the engine user its open answered. A
 * legacy provider's opening reads the factory's declarations, so it is built where the factory is imported
 * (`editorMaintenanceOpening` in src/lib/api/editor-provider.ts).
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
