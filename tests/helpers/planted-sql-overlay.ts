/**
 * A planted provider package SQL engine that states an agent overlay, for the tests of a package engine's agent
 * dialect: its manifest is the SDK's minimal manifest with its agent segment requesting the SQL language and stating a
 * dialect, eight function names, an estimating prefix no bundled engine states, a statistics probe and a limit note,
 * and, where a case states one, a catalog capture built by a ninth function beside an object model stating its words'
 * kinds, a catalog row mapper, and a plan reading whose summary is the function `planSummarise`; its package exports a
 * function table of those names, each a recorder around the case's own function or the plant's default; its console
 * execute honours `readOnly` unless a case names other fields; and, where the language is granted, a register row
 * grants it, agent execution, the grammar its manifest declares and, where its execute honours `readOnly`, no read
 * roots, so its read-only statement session opens.
 *
 * Built in memory (tests/helpers/package-catalog.ts): no file is written and no package is imported. The engine's id,
 * its package's name and digest, and the marker its probe and limit note carry are generated at run time; no engine id
 * of Studio's is written here.
 */
import { randomUUID } from "node:crypto";
import { parseGrantRegister, type RegisterRow } from "@/lib/grant-register";
import {
  type AgentCaptureBuilder,
  type AgentCatalogComposer,
  type AgentCatalogRead,
  type AgentColumnValuesBuilder,
  type AgentColumnValuesComposer,
  type AgentDeclaredSchemaFold,
  type AgentDigitRunShapeTest,
  type AgentEmailShapeTest,
  type AgentStatisticsBuilder,
  type AgentTableEstimate,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import {
  type CallContext,
  type Column,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  type HealthInfo,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type PlanSummaryFunction,
  rowsSource,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentEngineSessions, AgentToolContext } from "@/lib/agent/tools";
import {
  entryAgentReadingTarget,
  entryComposedStatementsTarget,
  entryMonitoringTarget,
  entryReadOnlyTarget,
  entryTreeTarget,
} from "@/lib/api/session-target";
import type { CachedSession } from "@/lib/db/factory";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection, EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ObjectKindSpec, ProviderCapabilities } from "@/lib/db/types";
import type { ConsoleSession } from "@/lib/provider-host/core/console";
import type { HealthSession, MonitoringSession } from "@/lib/provider-host/core/monitoring";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { plantedEngineId } from "./generator-engine";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  generatedDigest,
  kindWordsModel,
  packageRow,
} from "./package-catalog";
import { type PlantedCaptureDeclaration, plantedSqlAgent } from "./planted-sql-agent";

/** The functions the planted overlay names, by the names its manifest states. */
export interface PlantedOverlayFunctions {
  readonly catalogColumns: AgentCatalogComposer;
  readonly catalogRelations: AgentCatalogComposer;
  readonly catalogIndexes: AgentCatalogComposer;
  readonly catalogStatistics: AgentCatalogComposer;
  readonly declaredSchema: AgentDeclaredSchemaFold;
  readonly emailShapeTest: AgentEmailShapeTest;
  readonly digitRunShapeTest: AgentDigitRunShapeTest;
  readonly statisticsBuild: AgentStatisticsBuilder;
}

/** A composer of the plant: one read of a planted catalog table, narrowed by the selector's table. */
function plantedComposer(table: string): AgentCatalogComposer {
  return (selector, quoteLiteral) =>
    `SELECT name, detail FROM ${table} WHERE kind = 'object'${equalsClause("name", selector.table, "table", quoteLiteral)}`;
}

/** The plant's default functions, each one statement or answer of the form its slot takes. */
const PLANTED_OVERLAY_DEFAULTS: PlantedOverlayFunctions = Object.freeze({
  catalogColumns: plantedComposer("acme_columns"),
  catalogRelations: plantedComposer("acme_relations"),
  catalogIndexes: plantedComposer("acme_indexes"),
  catalogStatistics: plantedComposer("acme_statistics"),
  declaredSchema: (schema: string) => schema.toLowerCase(),
  emailShapeTest: (quoted: string, likePattern: string) => `${quoted} LIKE '${likePattern}'`,
  digitRunShapeTest: (quoted: string, runLength: number) => `${quoted} LIKE '%${"_".repeat(runLength)}%'`,
  statisticsBuild: (rows: readonly Record<string, unknown>[]) =>
    new Map<string, AgentTableEstimate>(
      rows.map((row) => [String(row.table_name), { estimatedRows: Number(row.estimated_rows), columns: [] }]),
    ),
});

/**
 * The name of a function of the planted table: one of the eight, the capture builder where a capture is stated, the
 * row mapper where one is, the retry's match and rewrite where a retry is, the plan summary where a plan reading is, or
 * the composer and builder of the column values where they are.
 */
export type PlantedFunctionName =
  | keyof PlantedOverlayFunctions
  | "captureBuild"
  | "mapRows"
  | "retryMatches"
  | "retryRewrite"
  | "planSummarise"
  | "columnValuesCompose"
  | "columnValuesBuild";

/** A planted plan reading: the summary the table exports as `planSummarise`, and whether the dialect states it costed. */
export interface PlantedPlanReading {
  readonly summarise: PlanSummaryFunction;
  readonly costed?: true;
}

/** A planted catalog capture: its declaration and the builder the table exports as `captureBuild`. */
export interface PlantedCapture extends PlantedCaptureDeclaration {
  readonly build: AgentCaptureBuilder;
}

/** How a planted overlay differs from the plant's defaults. */
export interface PlantedSqlOverlayOptions {
  /**
   * The catalog capture the dialect states, its builder exported as `captureBuild` and the words' kinds stated by the
   * engine's object model (`kindWordsModel`); none by default, so the plant states eight names and no capture.
   */
  readonly capture?: PlantedCapture;
  /**
   * The catalog row mapper the catalog read states, exported as `mapRows`; none by default, so the catalog read leaves
   * it out.
   */
  readonly mapRows?: NonNullable<AgentCatalogRead["mapRows"]>;
  /**
   * The catalog read's retry, its match exported as `retryMatches` and its rewrite as `retryRewrite`; none by default,
   * so the catalog read leaves it out.
   */
  readonly retry?: NonNullable<AgentCatalogRead["retry"]>;
  /**
   * The plan reading the dialect states (`planReading`), its summary exported as `planSummarise` and `costed` stated
   * only where the case states it; none by default, so the dialect leaves it out.
   */
  readonly planReading?: PlantedPlanReading;
  /** The reading of column values the dialect states, beside a capture; none by default, so the dialect leaves it out. */
  readonly columnValues?: { readonly compose: AgentColumnValuesComposer; readonly build: AgentColumnValuesBuilder };
  /** Functions replacing the defaults, by name. */
  readonly functions?: Partial<PlantedOverlayFunctions>;
  /** The statistics probe the manifest declares; a single read of a planted table by default. */
  readonly probe?: string | null;
  /**
   * The engine's own words the register row grants (`ownWords`): `code-only`, the restrictive value, by default, so a
   * database error's message is Studio's withheld sentence.
   */
  readonly ownWords?: "code-only" | "scrubbed";
  /** Whether the register row grants the SQL language; true by default. No row at all where false. */
  readonly grantsLanguage?: boolean;
  /** A further edit of the engine declaration, made after the plant's own. */
  readonly edit?: (engine: EditableEngine) => void;
  /** The request fields its console execute honours; `readOnly` by default, so its read-only statement session opens. */
  readonly honours?: readonly string[];
}

/** One planted overlay: its engine's id and record, the catalog serving it, and every call of its functions. */
export interface PlantedSqlOverlay {
  readonly id: string;
  readonly catalog: ServerCatalog;
  readonly record: EngineRecord;
  /** The marker the probe and the limit note carry, generated at run time. */
  readonly marker: string;
  readonly probe: string | null;
  readonly limitNote: string;
  /** Every call of a function of the table, by its name, with the arguments it was handed, in order. */
  readonly calls: { readonly name: PlantedFunctionName; readonly args: readonly unknown[] }[];
}

/** The planted SQL overlay engine `options` describe, beside Studio's own engines. */
export function plantedSqlOverlay(options: PlantedSqlOverlayOptions = {}): PlantedSqlOverlay {
  const id = plantedEngineId();
  const marker = `m${randomUUID().replaceAll("-", "")}`;
  const probe =
    options.probe === undefined ? `SELECT name FROM acme_statistics_present WHERE tag = '${marker}'` : options.probe;
  const limitNote = `This engine keeps no per-column estimate (${marker}).`;
  const honours = options.honours ?? ["readOnly"];
  const manifest = admittedManifest(
    id,
    (engine) => {
      engine.agent = plantedSqlAgent(probe, limitNote, options.capture ?? null);
      if (options.capture !== undefined) {
        (engine as Record<string, unknown>).objects = kindWordsModel(options.capture.kindWords);
      }
      if (options.mapRows !== undefined) {
        const dialect = (engine.agent as { overlay: { dialect: { catalogRead: Record<string, unknown> } } }).overlay
          .dialect;
        dialect.catalogRead.mapRows = "mapRows";
      }
      if (options.retry !== undefined) {
        const dialect = (engine.agent as { overlay: { dialect: { catalogRead: Record<string, unknown> } } }).overlay
          .dialect;
        dialect.catalogRead.retry = { matches: "retryMatches", rewrite: "retryRewrite" };
      }
      if (options.planReading !== undefined) {
        const dialect = (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect;
        dialect.planReading = {
          summarise: "planSummarise",
          ...(options.planReading.costed === undefined ? {} : { costed: options.planReading.costed }),
        };
      }
      if (options.columnValues !== undefined) {
        const dialect = (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect;
        dialect.columnValues = { compose: "columnValuesCompose", build: "columnValuesBuild" };
      }
      options.edit?.(engine);
    },
    honours,
  );
  const calls: { name: PlantedFunctionName; args: readonly unknown[] }[] = [];
  const chosen: Partial<Record<PlantedFunctionName, unknown>> = {
    ...PLANTED_OVERLAY_DEFAULTS,
    ...options.functions,
    ...(options.capture !== undefined && { captureBuild: options.capture.build }),
    ...(options.mapRows !== undefined && { mapRows: options.mapRows }),
    ...(options.retry !== undefined && {
      retryMatches: options.retry.matches,
      retryRewrite: options.retry.rewrite,
    }),
    ...(options.planReading !== undefined && { planSummarise: options.planReading.summarise }),
    ...(options.columnValues !== undefined && {
      columnValuesCompose: options.columnValues.compose,
      columnValuesBuild: options.columnValues.build,
    }),
  };
  const table = Object.fromEntries(
    (Object.keys(chosen) as PlantedFunctionName[]).map((name) => [
      name,
      (...args: unknown[]) => {
        calls.push({ name, args });
        return (chosen[name] as (...handed: unknown[]) => unknown)(...args);
      },
    ]),
  );
  const pkg = admittedFor(`acme-sql-overlay-${randomUUID()}`, manifest, {
    digest: generatedDigest(),
    functions: { [id]: table },
  });
  const rows: RegisterRow[] = [];
  if (options.grantsLanguage !== false) {
    const sqlText = manifest.engines[0]?.sqlText;
    if (sqlText === null || sqlText === undefined) throw new Error("the planted overlay must state SQL text");
    rows.push(
      packageRow(pkg, id, {
        statementLanguage: "sql",
        agentExecution: true,
        grammarSha256: grammarSha256(sqlText.grammar),
        ...(honours.includes("readOnly") && { readRootsRequired: false }),
        ...(options.ownWords !== undefined && { ownWords: options.ownWords }),
      }),
    );
  }
  const catalog = composeServerCatalog([pkg], [], parseGrantRegister(rows, []));
  const record = catalog.engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return { id, catalog, record, marker, probe, limitNote, calls };
}

/** The capabilities a run on the planted engine reads. */
const PLANTED_CAPABILITIES: ProviderCapabilities = Object.freeze({
  queryLanguage: "sql",
  supportsExplain: true,
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: false,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: false,
  defaultPort: 0,
  schemaRefreshPattern: "manual",
});

/** The columns of the plant's probe answer and of its statistics read's. */
const PROBE_COLUMNS: readonly Column[] = Object.freeze([{ name: "name", type: "text" }]);
const ESTIMATE_COLUMNS: readonly Column[] = Object.freeze([
  { name: "table_name", type: "text" },
  { name: "estimated_rows", type: "int8" },
]);

/** The clock a planted run's deadline and context read. */
const plantedRunClock = (): number => 1_000;

/** How a planted run differs from the plant's defaults. */
export interface PlantedRunOptions {
  /** The record the run reads; the planted overlay's own by default. */
  readonly record?: EngineRecord;
  /** The run's mode; planning by default. */
  readonly mode?: AgentToolContext["mode"];
  /** The run's persisted statement language; absent, as a SQL run's is, by default. */
  readonly statementLanguage?: AgentToolContext["statementLanguage"];
  /** How many rows the statistics read answers, `orders` first; one by default. */
  readonly estimates?: number;
  /** What the session's execute answers instead of the plant's answers. */
  readonly answer?: (request: ExecuteRequest) => Promise<ExecuteAnswer>;
  /** The object kinds the run's capabilities declare; none by default. */
  readonly objectKinds?: readonly ObjectKindSpec[];
}

/** A run on a planted overlay engine, its session a fake, and what reached that session. */
export interface PlantedRun {
  readonly context: AgentToolContext;
  /** Each request the session's execute was sent, in order. */
  readonly requests: ExecuteRequest[];
  /** How many times each session of the run's engine was asked for. */
  readonly opened: Record<keyof AgentEngineSessions, number>;
}

/** The plant's answer to `request`: one row for its probe, `estimates` rows for any other statement. */
export function plantedAnswer(planted: PlantedSqlOverlay, request: ExecuteRequest, estimates: number): ExecuteAnswer {
  const probed = request.statement === planted.probe;
  const rows = probed
    ? [["acme_statistics_present"]]
    : Array.from({ length: estimates }, (_, index) => [index === 0 ? "orders" : `t${index}`, BigInt(42 + index)]);
  return {
    results: [rowsSource(probed ? PROBE_COLUMNS : ESTIMATE_COLUMNS, rows)],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  };
}

/**
 * A tool context of a run on `planted`'s engine, whose read-only metadata session and read-only statement session are
 * two fake sessions' cache entries over one execute, which records each request and answers the plant's probe with one
 * row and any other statement with the statistics read's rows, unless `options.answer` answers. The metadata tree and the monitoring
 * target are refused as a test defect; every session asked for is counted.
 */
export function plantedOverlayRun(planted: PlantedSqlOverlay, options: PlantedRunOptions = {}): PlantedRun {
  const estimates = options.estimates ?? 1;
  return packageEngineRun(options.record ?? planted.record, {
    ...options,
    answer: (request) =>
      options.answer === undefined
        ? Promise.resolve(plantedAnswer(planted, request, estimates))
        : options.answer(request),
  });
}

/** How a run on a package engine is answered: its execute's answer, and its tree's where the run reads one. */
export interface PackageEngineRunOptions extends Omit<PlantedRunOptions, "record" | "estimates" | "answer"> {
  /** What the sessions' one execute answers each request, handed the call's context the host core built for it. */
  readonly answer: (request: ExecuteRequest, ctx: CallContext) => Promise<ExecuteAnswer>;
  /**
   * What the sessions' one tree function answers each request, as a package's `objects.tree` would; absent, the run's
   * metadata tree is refused as a test defect and the sessions offer no tree.
   */
  readonly tree?: (request: TreeRequest, ctx: CallContext) => Promise<TreeAnswer>;
  /**
   * What the metadata session's monitoring functions answer, as a package's `monitoring.panel` and its health would,
   * each panel offered as the record's package declares it; absent, the run's monitoring target is refused as a test
   * defect and the sessions answer no panel.
   */
  readonly monitoring?: {
    readonly panel: (request: MonitoringPanelRequest, ctx: CallContext) => Promise<MonitoringPanelAnswer>;
    readonly health: (ctx: CallContext) => Promise<HealthInfo>;
    /** The panels the session offers in place of the declaration's, for a session whose open narrowed them. */
    readonly panels?: MonitoringSession["panels"];
  };
  /** The run's connection, of the record's id; a connection named Acme with the id `conn-1` by default. */
  readonly connection?: Omit<EngineConnection, "type">;
}

/**
 * A tool context of a run on the package engine of `record`, a connection of its id, whose read-only metadata session
 * and read-only statement session are two fake sessions' cache entries over one execute, which records each request
 * and answers it with `options.answer`. Where `options.tree` is given, both sessions answer the host core's tree calls
 * with it, read through the object model the record's package states, and the metadata tree target opens on the
 * metadata session's entry as the drive's does; otherwise the metadata tree is refused as a test defect. Where
 * `options.monitoring` is given, the metadata session answers the host core's panel and health calls with it, under the
 * panels the record's package declares, and the monitoring target opens on that entry; otherwise it is refused as a
 * test defect. Every session asked for is counted. `plantedOverlayRun` is this run on a planted
 * engine; a test of a committed package's engine hands that engine's served record. Its sessions are
 * {@link packageEngineSessions}.
 *
 * @throws {Error} For a record no package serves.
 */
export function packageEngineRun(record: EngineRecord, options: PackageEngineRunOptions): PlantedRun {
  const { sessions, requests, opened, connection } = packageEngineSessions(record, options);
  return {
    requests,
    opened,
    context: {
      runId: "run-1",
      modelId: "unmeasured-model-for-tests",
      mode: options.mode ?? "planning",
      workflowType: "investigation",
      ...(options.statementLanguage === undefined ? {} : { statementLanguage: options.statementLanguage }),
      actor: { sessionId: "session-1", role: "user" },
      connection,
      capabilities:
        options.objectKinds === undefined
          ? PLANTED_CAPABILITIES
          : Object.freeze({ ...PLANTED_CAPABILITIES, objectKinds: options.objectKinds }),
      labels: TABLE_LABELS,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(connection.id),
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
      deadline: new AgentRunDeadline(
        AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2,
        plantedRunClock,
      ),
      repairs: new AgentRepairLedger(),
      sessions,
      clock: plantedRunClock,
    },
  };
}

/** The sessions of a run on a package engine, the connection they are opened on, and what reached them. */
export interface PackageEngineSessions {
  readonly sessions: AgentEngineSessions;
  readonly connection: EngineConnection;
  /** Each request the sessions' execute was sent, in order. */
  readonly requests: ExecuteRequest[];
  /** How many times each session was asked for. */
  readonly opened: Record<keyof AgentEngineSessions, number>;
}

/**
 * The sessions member of a run on the package engine of `record` (`AgentToolContext.sessions`), on a connection of its
 * id: its read-only metadata session and read-only statement session are two fake sessions' cache entries over one
 * execute, which records each request and answers it with `options.answer`, with the tree and monitoring halves
 * `packageEngineRun` states. A harness that builds its own run around a package engine's sessions, as the agent eval
 * harness does, reads them here.
 *
 * @throws {Error} For a record no package serves.
 */
export function packageEngineSessions(
  record: EngineRecord,
  options: Pick<PackageEngineRunOptions, "answer" | "tree" | "monitoring" | "connection">,
): PackageEngineSessions {
  const requests: ExecuteRequest[] = [];
  const served = record.source.package;
  if (served === null || served === undefined) throw new Error("the run's engine is a package's");
  // The package's calls as its declared session composes them, the calls the host core checks each request against.
  const { calls } = served.session;
  const execute = async (request: ExecuteRequest, ctx: CallContext): Promise<ExecuteAnswer> => {
    requests.push(request);
    return options.answer(request, ctx);
  };
  const tree = options.tree;
  // The tree half of a session, only where the run reads a tree: the object model the host core holds each tree
  // request and answer to is the package's own, as an opened session of it states.
  const objects: Omit<ObjectsSession, "calls"> =
    tree === undefined
      ? {}
      : {
          ...(served.session.objectModel === undefined ? {} : { objectModel: served.session.objectModel }),
          tree,
        };
  const monitoring = options.monitoring;
  // The monitoring half of the metadata session, only where the run reads a panel or the health: the panels the host
  // core holds each panel request to are the package's own declaration's.
  const monitored: Partial<Omit<MonitoringSession, "calls"> & HealthSession> =
    monitoring === undefined
      ? {}
      : { panels: monitoring.panels ?? served.session.panels, panel: monitoring.panel, health: monitoring.health };
  // The read-only metadata session, opened under the policy that does not send the model's statements, and the
  // read-only statement session, opened under the one that does: two entries over one execute.
  const entryOf = (readOnlyStatements: boolean): CachedSession =>
    ({
      opened: {
        session: { calls, readOnlyStatements, execute, ...objects, ...monitored } satisfies ConsoleSession &
          Omit<ObjectsSession, "calls"> &
          Partial<Omit<MonitoringSession, "calls">>,
        env: envReader([], () => undefined),
      },
      engine: record,
      running: 0,
      lastUsed: 0,
    }) as unknown as CachedSession;
  const metadata = entryOf(false);
  const statements = entryOf(true);
  const connection = {
    id: "conn-1",
    name: "Acme",
    createdAt: new Date(0),
    ...options.connection,
    type: record.id,
  } as EngineConnection;
  const scrub = providerTextScrub(connection as unknown as DatabaseConnection, "any");
  const opened = { metadataTree: 0, monitoring: 0, readOnlyStatements: 0, composedStatements: 0 };
  const refused = (name: "metadataTree" | "monitoring") => () => {
    opened[name] += 1;
    return Promise.reject(new Error(`a planted run opens no ${name} session: a test defect`));
  };
  return {
    requests,
    opened,
    connection,
    sessions: {
      metadataTree:
        tree === undefined
          ? refused("metadataTree")
          : async () => {
              opened.metadataTree += 1;
              return entryTreeTarget(metadata, connection);
            },
      monitoring:
        monitoring === undefined
          ? refused("monitoring")
          : async () => {
              opened.monitoring += 1;
              return entryMonitoringTarget(metadata, connection);
            },
      readOnlyStatements: async () => {
        opened.readOnlyStatements += 1;
        return {
          statements: entryReadOnlyTarget(statements, connection, scrub),
          tree: entryTreeTarget(statements, connection),
          agent: entryAgentReadingTarget(statements, connection, scrub),
        };
      },
      composedStatements: async () => {
        opened.composedStatements += 1;
        return entryComposedStatementsTarget(metadata, connection, scrub);
      },
    },
  };
}
