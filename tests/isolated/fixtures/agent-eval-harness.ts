/**
 * The eval harness (#330 T1): what drives one scripted investigation to a ledger,
 * and reads that ledger back.
 *
 * The measuring instrument this milestone needed, and the reason it is first in
 * #330's order. Nine live runs on 2026-08-12 (#341) ended with every gate green and
 * not one report between them; what was missing was not a test but a REQUIREMENT,
 * and a requirement about model behaviour can only be enforced by something that
 * exercises model behaviour.
 *
 * Two rules shape it, both learned rather than chosen:
 *
 *  - **A scenario asserts against a LEDGER, not against prose.** The existing suite
 *    had one test touching this and it asserted the model's text was returned to
 *    the CALLER — a correct test of the wrong thing, because a user reads the
 *    ledger. `EvalDrive` therefore exposes the folded events, the statements that
 *    reached the database, and the goal verdict; the driver's return value is one
 *    field among them rather than the subject.
 *  - **A "restart" is a genuinely second set of in-memory objects** over the same
 *    data directory. `EvalRun.drive` builds a new store, service, budget tracker,
 *    artifact store, deadline and repair ledger every time, so a resumed run can
 *    only know what the previous one wrote down. Nothing is carried across by
 *    reference.
 *
 * The database is scripted rather than real: these scenarios measure the MODEL's
 * strategy, and a real engine would make the same scenario answer differently on
 * two machines. PostgreSQL is served from its provider package (#3177), so a run on
 * it reads the package's record and runs the package's own agent functions (its
 * catalog composers, capture and statistics builders), over sessions stood in for by
 * fake session entries whose one execute answers the scripted engine
 * (tests/helpers/planted-sql-overlay.ts `packageEngineSessions`): the package's own
 * open would dial a database. `tests/isolated/agent-investigation-e2e.test.ts` is where the
 * whole investigation is driven through a real provider under the read-only profile
 * and through a provider package's sessions, and it stays that way.
 *
 * Nothing here registers a `mock.module`. Files importing this must not share a
 * process with a suite that stubs `@/lib/llm/types`, `@/lib/agent/model-adapter` or
 * `@/lib/agent/provider-registry`.
 */

import type { AgentAttachment } from "@/lib/agent/attachments";
import type { AgentColumnValuesRequest } from "@/lib/agent/column-values-request";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { type AgentGoalVerdict, type AgentGoalVerifierId, verifyRunGoal } from "@/lib/agent/goal-verifier";
import { type AgentToolResources, runInvestigation } from "@/lib/agent/investigation";
import type { AgentModel } from "@/lib/agent/model-adapter";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore, ledgerStreamName } from "@/lib/agent/run-store";
import { deriveThreadContext } from "@/lib/agent/thread-context";
import type {
  AgentPermission,
  AgentChosenContainers,
  AgentRunActor,
  AgentRunEvent,
  AgentRunMode,
  AgentRunRecord,
  AgentRunStopReason,
  AgentRunWorkflowType,
  AgentRunTerminalStatus,
} from "@/lib/agent/types";
import { QueryError } from "@/lib/db/errors";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import { TABLE_LABELS } from "../../fixtures/provider-labels";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { type ScriptedTurn, modelOver, scriptedModel } from "./agent-scripted-model";
import { REFUSED_RUN_SESSIONS } from "../../helpers/agent-engine-sessions";
import { BUNDLED_CLIENT_PACKS } from "../../helpers/bundled-agent-registry";
import type { AgentEngineCapabilities, AgentEngineLabels } from "@/lib/agent/engine-view";
import type { AgentEngineSessions } from "@/lib/agent/tools";
import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import {
  type EngineConnection,
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  serverEngine,
} from "@/lib/db/server-catalog";
import { type PanelReads, readPanel } from "@/lib/db/engine-facets/monitoring";
import type { HealthInfo, TreeAnswer, TreeRequest } from "@libredb/provider-sdk/calls";
import { servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";
import { packageEngineSessions } from "../../helpers/planted-sql-overlay";
import {
  admittedEvalPackageEngine,
  asExecuteAnswer,
  EVAL_PACKAGE_CAPTURE_KINDS,
  EVAL_PACKAGE_CATALOG,
  EVAL_PACKAGE_CONNECTION,
  EVAL_PACKAGE_STATISTICS_PROBE,
  installEvalPackageHooks,
} from "./agent-eval-package";
import { ledgerFolder, localWorldAt, releaseLedgerFolder } from "../../helpers/local-world";

// ─── the two reference engines ──────────────────────────────────────────────

/**
 * The engines an eval opens a run on: PostgreSQL, served from its committed provider package, a planted engine a
 * provider package serves (`./agent-eval-package`), and a legacy engine whose grants hold no agent execution.
 */
export type EvalEngine = "postgres" | "package" | "libredb";

export interface EvalEnginePreset {
  readonly connection: EngineConnection;
  /**
   * A legacy preset states its provider's `ProviderCapabilities`, which a run reads as they are; the package preset
   * states the capabilities its admitted declaration answers (`agentEngineDeclarations`).
   */
  readonly capabilities: ProviderCapabilities | AgentEngineCapabilities;
  /**
   * What this engine calls its inventory rows. Absent means the base provider's
   * "Table", which is what the legacy presets here declare; an eval that needs another
   * vocabulary supplies one through `engine`. The package preset states the words its
   * admitted declaration states.
   */
  readonly labels?: AgentEngineLabels;
  /**
   * Catalog statements one drive sends before the model's first turn, in order.
   *
   * The count is a real per-engine difference rather than a fixture detail:
   * PostgreSQL reads three inventories (columns, relations, indexes) while the
   * package engine reads the kinds its catalog capture states, columns then indexes,
   * one catalog table each (`EVAL_PACKAGE_CAPTURE_KINDS`).
   */
  readonly catalogReads: readonly string[];
  /**
   * Fragments that identify a statement as one of the SERVER'S own grounding reads,
   * in any order and in any number.
   *
   * A planning drive also reaches the database since the grounding design of
   * 2026-08-15, so `[]` is no longer what a plan run sends. It is a marker SET rather
   * than an ordered prefix like `catalogReads`, because how many grounding statements
   * a plan run sends depends on which of three paths grounded it — its own ledger, the
   * inventory this process already held, or a fresh capture — and a prefix assertion
   * would be pinning which path ran rather than what the MODEL asked for. Whether a
   * plan run was grounded at all is asserted on its ledger and its transcript, where
   * it is visible directly.
   */
  readonly groundingReads: readonly string[];
  /** What the scripted engine answers a catalog read with, so a snapshot can be built. */
  readonly catalogAnswer: (sql: string) => QueryResult | null;
  /**
   * Whether the stub provider carries `queryReadOnly` at all.
   *
   * The engine property that decides which workflows may run: the providers of the engines whose grants hold agent
   * execution implement it, and `acquireExecutionProfileProvider` refuses the
   * `agent-read-only` profile without it. A preset that does not serve it therefore
   * cannot answer a statement AT ALL — which is what makes "this run sent none" a
   * property the fixture enforces rather than one the assertions merely observe.
   */
  readonly servesReadOnlyStatements: boolean;
  /**
   * The admitted record of the engine a provider package serves, which marks a package preset.
   *
   * A run on it reads the package's sessions and acquires no provider; absent on a legacy preset, whose run acquires
   * the stub provider and opens no session.
   */
  readonly packageEngine?: EngineRecord;
  /**
   * How a package preset's sessions are opened: `"opened"`, by Studio's own read-only session openers over the planted
   * package's hooks (`installEvalPackageHooks`); `"stood-in"`, by fake session entries over the package's calls whose
   * execute answers the scripted engine and whose monitoring answers the curated readings
   * (`packageEngineSessions`), for a committed package whose own open would dial a database.
   */
  readonly packageSessions?: "opened" | "stood-in";
}

const POSTGRES_CAPABILITIES: ProviderCapabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  explainFormat: "postgres-json",
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: true,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: true,
  defaultPort: 5432,
  schemaRefreshPattern: "manual",
};

function result(rows: readonly Record<string, unknown>[], fields: readonly string[]): QueryResult {
  return { rows: [...rows], fields: [...fields], rowCount: rows.length, executionTime: 4 };
}

/** The eight-department fixture #341's turn-exhaustion defect was reproduced on. */
export const DEPARTMENTS = [
  "engineering",
  "sales",
  "support",
  "finance",
  "legal",
  "people",
  "marketing",
  "research",
] as const;

const PG_COLUMN_ROWS = DEPARTMENTS.map((table) => ({
  table_schema: "public",
  table_name: table,
  columns: [
    { name: "id", type: "integer", nullable: "NO" },
    { name: "name", type: "text", nullable: "YES" },
  ],
}));

/**
 * The package engine's columns read: one row per column of each department, under its
 * relation kind's word. The types are stated uppercase, as an engine that keeps its
 * declared spelling answers them, so an eval can tell a type the inventory carried from
 * one a model wrote.
 */
const PACKAGE_COLUMN_ROWS = DEPARTMENTS.flatMap((table) => [
  { table_name: table, column_name: "id", column_type: "INTEGER", word: "table" },
  { table_name: table, column_name: "name", column_type: "TEXT", word: "table" },
]);

/**
 * What PostgreSQL's statistics read returns here — and it returns a row for every
 * table, analysed or not, because the composed read LEFT JOINs `pg_stats` onto
 * `pg_class`.
 *
 * Only `engineering` has been analysed. The other seven arrive with `reltuples` of
 * -1, which is PostgreSQL 14+ for "never counted" and NOT for "empty", and with no
 * `pg_stats` row at all. That asymmetry is the fixture's whole point: absence is the
 * normal case, and a plan run that reads silence as zero is the defect the grounding
 * design is emphatic about.
 */
// Annotated rather than inferred: the two branches disagree in the type of every
// statistics column — which is the fixture's point — so inference narrows the whole
// list to the analysed branch's shape and the unanalysed rows stop assigning.
const PG_STATISTICS_ROWS: readonly Record<string, unknown>[] = DEPARTMENTS.flatMap<Record<string, unknown>>((table) =>
  table === "engineering"
    ? [
        {
          table_schema: "public",
          table_name: table,
          estimated_rows: 41,
          column_name: "name",
          n_distinct: -0.5,
          null_frac: 0.25,
        },
      ]
    : [
        {
          table_schema: "public",
          table_name: table,
          estimated_rows: -1,
          column_name: null,
          n_distinct: null,
          null_frac: null,
        },
      ],
);

/**
 * The package engine's statistics read, the same way: a row for every table, and an
 * estimate only where the table was analysed. `engineering` carries 41 rows and every
 * other table a NULL estimate, which the package's builder keeps as `null` rather than
 * dropping, so an unanalysed table is listed as having none.
 */
const PACKAGE_STATISTICS_ROWS: readonly Record<string, unknown>[] = DEPARTMENTS.map((table) => ({
  table_name: table,
  estimated_rows: table === "engineering" ? 41 : null,
}));

/** The package engine's catalog reads, one table per kind its capture states, in capture order. */
const PACKAGE_CATALOG_READS: readonly string[] = EVAL_PACKAGE_CAPTURE_KINDS.map((kind) => EVAL_PACKAGE_CATALOG[kind]);

/**
 * The preset of the engine a provider package serves, built from the engine this
 * process admitted (`admitEvalPackageEngine`), its capabilities and labels the ones its
 * declaration states.
 *
 * @throws {Error} Naming `admitEvalPackageEngine`, when the process has not admitted it.
 */
function packagePreset(): EvalEnginePreset {
  const admitted = admittedEvalPackageEngine();
  return {
    connection: EVAL_PACKAGE_CONNECTION,
    capabilities: admitted.capabilities,
    labels: admitted.labels,
    catalogReads: PACKAGE_CATALOG_READS,
    // The statistics table covers BOTH statistics statements, the availability probe
    // and the read itself, because the probe names it too.
    groundingReads: [...PACKAGE_CATALOG_READS, EVAL_PACKAGE_CATALOG.statistics],
    catalogAnswer: (sql) => {
      if (sql.includes(EVAL_PACKAGE_CATALOG.columns)) {
        return result(PACKAGE_COLUMN_ROWS, ["table_name", "column_name", "column_type", "word"]);
      }
      if (sql.includes(EVAL_PACKAGE_CATALOG.indexes)) return result([], ["table_name", "index_name", "column_name"]);
      // The probe first, since it names the statistics table as well. This preset is a
      // database whose statistics HAVE been collected.
      if (sql.includes(EVAL_PACKAGE_STATISTICS_PROBE)) {
        return result([{ name: EVAL_PACKAGE_CATALOG.statistics }], ["name"]);
      }
      if (sql.includes(EVAL_PACKAGE_CATALOG.statistics)) {
        return result(PACKAGE_STATISTICS_ROWS, ["table_name", "estimated_rows"]);
      }
      return null;
    },
    servesReadOnlyStatements: true,
    packageEngine: admitted.engine,
    packageSessions: "opened",
  };
}

/**
 * PostgreSQL's preset, on the record of its committed provider package that the installed catalog serves.
 *
 * @throws {Error} Naming `serveEvalPostgres`, when no catalog serving PostgreSQL is installed.
 */
function postgresPreset(): EvalEnginePreset {
  const served = serverEngine("postgres");
  if (served.kind !== "served") {
    throw new Error(
      "PostgreSQL is not served: call serveEvalPostgres() (or admitEvalPackageEngine()) before opening its run",
    );
  }
  return { ...EVAL_ENGINES.postgres, packageEngine: served.engine, packageSessions: "stood-in" };
}

/**
 * LibreDB's preset, on the record of its committed provider package that the installed catalog serves, its sessions
 * stood in for as PostgreSQL's are: the engine moved into its provider package with #3182, so a run on it reads the
 * package's sessions, whose tree reads the drive's provider double refuses.
 *
 * @throws {Error} Naming `admitEvalPackageEngine`, when no catalog serving LibreDB is installed.
 */
function libredbPreset(): EvalEnginePreset {
  const served = serverEngine("libredb");
  if (served.kind !== "served") {
    throw new Error("LibreDB is not served: call admitEvalPackageEngine() before opening its run");
  }
  return { ...EVAL_ENGINES.libredb, packageEngine: served.engine, packageSessions: "stood-in" };
}

/**
 * Installs the catalog serving PostgreSQL's committed provider package with its function table, so a run on the
 * `"postgres"` preset reads its record and runs its agent functions. A file that also runs on the planted package
 * engine calls `admitEvalPackageEngine` instead, whose catalog serves both; `forgetEvalPostgres` forgets it.
 */
export async function serveEvalPostgres(): Promise<void> {
  installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres"));
}

/** Forgets the catalog `serveEvalPostgres` installed. */
export function forgetEvalPostgres(): void {
  forgetServerCatalog();
}

/** The preset an eval's run on `engine` opens with; a package preset only once this process serves its engine. */
function evalEnginePreset(engine: EvalEngine): EvalEnginePreset {
  if (engine === "package") return packagePreset();
  return engine === "postgres" ? postgresPreset() : libredbPreset();
}

/** The presets' stated facts: PostgreSQL's, read beside its served record by `postgresPreset`, and DuckDB's. */
const EVAL_ENGINES: Readonly<Record<Exclude<EvalEngine, "package">, EvalEnginePreset>> = Object.freeze({
  postgres: {
    connection: { id: "conn_eval", name: "Company (PostgreSQL)", type: "postgres", createdAt: new Date(0) },
    capabilities: POSTGRES_CAPABILITIES,
    catalogReads: ["information_schema.columns", "pg_constraint", "pg_index"],
    groundingReads: ["information_schema.columns", "pg_constraint", "pg_index", "pg_stats"],
    catalogAnswer: (sql) => {
      if (sql.includes("information_schema.columns")) {
        return result(PG_COLUMN_ROWS, ["table_schema", "table_name", "columns"]);
      }
      if (sql.includes("pg_constraint")) return result([], ["table_name"]);
      // Before `pg_index`: the statistics read joins `pg_class` to `pg_stats` and
      // mentions neither, but a future composition that did would otherwise be
      // answered with the index inventory and silently produce no statistics.
      if (sql.includes("pg_stats")) {
        return result(PG_STATISTICS_ROWS, [
          "table_schema",
          "table_name",
          "estimated_rows",
          "column_name",
          "n_distinct",
          "null_frac",
        ]);
      }
      if (sql.includes("pg_index")) return result([], ["tablename"]);
      return null;
    },
    servesReadOnlyStatements: true,
  },
  /**
   * A THIRD engine, and the only one here that is not a reference engine.
   *
   * It exists to make the operations workflow's whole claim observable: that
   * workflow is offered on engines with no read-only statement path, and until this
   * preset the harness could not express one.
   *
   * It carries NO `queryReadOnly`, so it stands for an engine whose grants hold no agent execution, under LibreDB's
   * name and on its provider package's record since #3182 (`libredbPreset`): the real LibreDB package answers a
   * read-only execute. It can answer neither a
   * catalog read nor a statement: a run that sent one dies visibly here instead of
   * being quietly answered by PostgreSQL's default fixture row. That is the difference
   * between a fixture that observes the workflow's central property and one that
   * enforces it.
   */
  libredb: {
    connection: { id: "conn_eval", name: "Company (LibreDB)", type: "libredb", createdAt: new Date(0) },
    // The kind is DECLARED so the grounding walk reaches the provider and is refused by
    // it, which is the state this preset exists to express. A preset declaring no kind
    // would be refused one step earlier, by this server rather than by the database, and
    // the run would be told something true about the declaration instead of the engine.
    capabilities: {
      ...POSTGRES_CAPABILITIES,
      defaultPort: null,
      objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
    },
    catalogReads: [],
    // None, and that is the honest limit rather than an omission: grounding is served
    // for the dialects that supply a `catalogCapture`, so a run here — plan or agent —
    // reads no catalog and no statistics at all.
    groundingReads: [],
    catalogAnswer: () => null,
    servesReadOnlyStatements: false,
  },
} satisfies Record<Exclude<EvalEngine, "package">, EvalEnginePreset>);

/**
 * What the scripted engine reports about ITSELF, for the curated readings.
 *
 * Every provider declares these six on the `DatabaseProvider` interface, which is
 * exactly why the operations workflow can be offered everywhere — so the stub
 * carries them on every engine, not only on the ones that answer statements.
 */
export interface EvalCuratedReadings {
  readonly getActiveSessions: (options?: { limit?: number }) => Promise<unknown[]>;
  readonly getSlowQueries: (options?: { limit?: number }) => Promise<unknown[]>;
  readonly getTableStats: (options?: { schema?: string }) => Promise<unknown[]>;
  readonly getIndexStats: (options?: { schema?: string }) => Promise<unknown[]>;
  readonly getStorageStats: () => Promise<unknown[]>;
  readonly getHealth: () => Promise<unknown>;
}

const DEFAULT_CURATED: EvalCuratedReadings = {
  getActiveSessions: async () => [
    {
      pid: 71,
      user: "app",
      database: "company",
      state: "active",
      query: "UPDATE orders SET total = 1 WHERE id = 9",
      duration: "00:04:10",
      durationMs: 250_000,
      blocked: true,
      waitEvent: "lock",
    },
  ],
  getSlowQueries: async () => [
    { queryId: "q7", query: "SELECT * FROM orders", calls: 900, totalTime: 90_000, avgTime: 100, rows: 900 },
  ],
  getTableStats: async () => [
    {
      schemaName: "company",
      tableName: "orders",
      rowCount: 1_000_000,
      tableSize: "900 MB",
      tableSizeBytes: 900_000_000,
      totalSize: "1 GB",
      totalSizeBytes: 1_000_000_000,
    },
  ],
  getIndexStats: async () => [
    {
      schemaName: "company",
      tableName: "orders",
      indexName: "orders_unused_idx",
      columns: ["note"],
      isUnique: false,
      isPrimary: false,
      indexSize: "40 MB",
      indexSizeBytes: 40_000_000,
      scans: 0,
    },
  ],
  getStorageStats: async () => [{ name: "data", size: "1 GB", sizeBytes: 1_000_000_000, usagePercent: 91 }],
  getHealth: async () => ({
    activeConnections: 12,
    databaseSize: "1 GB",
    cacheHitRatio: "88.0",
    slowQueries: [],
    activeSessions: [],
  }),
};

// ─── one drive's observation ────────────────────────────────────────────────

export interface EvalDrive {
  readonly status: AgentRunTerminalStatus;
  readonly stopReason: AgentRunStopReason;
  /** Model turns THIS drive took. A resumed run counts its own. */
  readonly turns: number;
  /** The model's closing prose. */
  readonly text: string;
  /** The ledger's event kinds, in order — what a reader of the timeline sees. */
  readonly kinds: readonly string[];
  readonly events: readonly AgentRunEvent[];
  /** Every statement that reached the database in this drive, in order. */
  readonly statements: readonly string[];
  /** Statements the MODEL asked for, with the drive's own catalog reads removed. */
  readonly modelStatements: readonly string[];
  /** What the model was sent, per turn. */
  readonly transcripts: readonly string[];
  /** Whether this run met the goal its mode was opened for. */
  readonly verdict: AgentGoalVerdict;
}

export interface EvalRunOptions {
  /** What the person limited the question to. The preset's engine then has the one level these are of, a schema. */
  readonly chosen?: AgentChosenContainers;
  /** What the person attached to the question. */
  readonly attachments?: readonly AgentAttachment[];
  /** What the question says about the columns whose values may not go to the model. */
  readonly columnValues?: AgentColumnValuesRequest;
  readonly engine?: EvalEngine;
  readonly mode?: AgentRunMode;
  /** The permission the question was asked with, beside the mode and the workflow it opens. */
  readonly permission?: AgentPermission;
  /** What the run is FOR. Defaults to an investigation, as the store does. */
  readonly workflowType?: AgentRunWorkflowType;
  /**
   * The goal rule on the run's header, which the route writes on every agent run (#3889). Left out, the header names
   * none, as every ledger written before that does, and the run ends as it did then.
   */
  readonly verifier?: AgentGoalVerifierId;
  readonly objective?: string;
  /** The run this one is the next question of: its ledger is read from the same folder, by a process of its own. */
  readonly continues?: EvalRun;
  readonly actor?: AgentRunActor;
  /** What the scripted engine answers a MODEL statement with. Catalog reads are served by the preset. */
  readonly answer?: (sql: string) => Promise<QueryResult>;
  /**
   * Replaces the preset's catalog answers, so a fixture can put HOSTILE identifiers
   * into the inventory a run captures. Returning `null` for a statement falls back
   * to the preset, which is how a fixture makes one inventory hostile and leaves the
   * rest ordinary.
   */
  readonly catalogAnswer?: (sql: string) => QueryResult | null;
  /**
   * Fails the provider acquisition — a reach that dies BEFORE the statement is
   * sent, so it propagates rather than settling. Called once per acquisition and
   * may return nothing, which is how a fixture lets the drive's context capture
   * succeed and takes the pool away afterwards. This is the only way to leave a
   * step invoked with no outcome, which is the process-death window itself.
   */
  readonly acquireFails?: () => Error | undefined;
  /**
   * Overrides individual curated readings, so a fixture can make ONE of them
   * unavailable on an engine that serves the rest — the case the operations
   * verifier's second arm exists for.
   */
  readonly curated?: Partial<Record<keyof EvalCuratedReadings, unknown>>;
  /** A recorded ledger, as raw lines, that the run continues instead of being opened here: the first line is its header. */
  readonly ledger?: string;
  /** Fields the run's connection carries beyond the preset's, such as a password a provider's text may echo. */
  readonly connectionFields?: Partial<DatabaseConnection>;
}

export interface EvalDriveOptions {
  readonly maxTurns?: number;
  readonly turnTimeoutMs?: number;
  /** Milliseconds the run's clock has jumped by the time the deadline is next read. */
  readonly spentMs?: number;
}

const DEFAULT_ACTOR: AgentRunActor = { sessionId: "sess_eval", role: "admin" };

/**
 * A run whose ledger outlives the processes that drive it.
 *
 * `drive` may be called more than once: each call is a fresh process's view of the
 * same durable directory, which is what makes a crash-and-resume scenario
 * expressible rather than simulated.
 */
export interface EvalRun {
  readonly runId: string;
  readonly dataDir: string;
  readonly engine: EvalEnginePreset;
  drive(script: readonly ScriptedTurn[], options?: EvalDriveOptions): Promise<EvalDrive>;
  /**
   * The same drive against a model this caller built — a REAL one, for the
   * scheduled real-model job. The scenario is otherwise identical, which is the
   * point: a scripted case and its live counterpart differ in the model and in
   * nothing else, so a disagreement between them is about the model.
   */
  driveModel(model: AgentModel, options?: EvalDriveOptions): Promise<EvalDrive>;
  /** Records a stop request against the durable ledger, as the HTTP surface would. */
  requestCancellation(): Promise<void>;
  events(): Promise<readonly AgentRunEvent[]>;
  /** The whole folded record, so a follow-up can be derived from it the way the route does. */
  record(): Promise<AgentRunRecord>;
  /**
   * Closes the run's worlds and removes its data directory, throwing if a file there is still open. A run that continues
   * another leaves the folder to the first.
   */
  dispose(): Promise<void>;
}

/** Writes a recorded ledger into a fresh folder, line by line as its writer did, and names its run. */
async function replayLedger(dataDir: string, ledger: string): Promise<{ readonly runId: string }> {
  const lines = ledger.split("\n").filter((line) => line.trim().length > 0);
  const { runId } = JSON.parse(lines[0] ?? "{}") as { runId: string };
  const world = localWorldAt(dataDir);
  for (const line of lines) await world.streams.write(runId, ledgerStreamName(runId), `${line}\n`);
  return { runId };
}

export async function openEvalRun(options: EvalRunOptions = {}): Promise<EvalRun> {
  const preset = evalEnginePreset(options.engine ?? "postgres");
  const engine: EvalEnginePreset =
    options.chosen === undefined
      ? preset
      : {
          ...preset,
          capabilities: {
            ...preset.capabilities,
            containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
          },
        };
  const mode = options.mode ?? "agent";
  const actor = options.actor ?? DEFAULT_ACTOR;
  const objective = options.objective ?? "Which department has the most employees?";
  const dataDir = options.continues?.dataDir ?? ledgerFolder("agent-eval-");
  const thread = options.continues === undefined ? undefined : deriveThreadContext(await options.continues.record());

  const answer =
    options.answer ?? (async () => result([{ department: "engineering", headcount: 41 }], ["department", "headcount"]));
  const statements: string[] = [];

  const boot = () => {
    const store = new AgentRunStore({ world: localWorldAt(dataDir) });
    const tracker = new ExecutionBudgetTracker();
    const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 64 });
    return { store, service: new AgentRunService({ store, resources: { tracker, artifacts } }), tracker, artifacts };
  };

  const opened = boot();
  const openRun = async (): Promise<{ readonly runId: string }> => {
    if (options.ledger !== undefined) return await replayLedger(dataDir, options.ledger);
    return await opened.service.start({
      mode,
      ...(options.permission === undefined ? {} : { permission: options.permission }),
      ...(options.workflowType === undefined ? {} : { workflowType: options.workflowType }),
      ...(options.verifier === undefined ? {} : { verifier: options.verifier }),
      ...(thread === undefined ? {} : { thread }),
      ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      ...(options.chosen === undefined ? {} : { chosen: options.chosen }),
      ...(options.columnValues === undefined ? {} : { columnValues: options.columnValues }),
      actor,
      connectionId: engine.connection.id,
      objective,
    });
  };
  const record = await openRun();

  /** One drive, whatever model is driving it. */
  const driveWith = async (
    model: AgentModel,
    transcripts: () => readonly string[],
    driveOptions: EvalDriveOptions,
  ): Promise<EvalDrive> => {
    const before = statements.length;
    const { store, service, tracker, artifacts } = boot();
    const queryReadOnly = async (sql: string): Promise<QueryResult> => {
      statements.push(sql);
      return options.catalogAnswer?.(sql) ?? engine.catalogAnswer(sql) ?? (await answer(sql));
    };
    // A package engine's run reaches the database through the package's own functions, whose hooks this drive sets
    // over its seams: its statements through the same scripted answers, its one reading through the curated storage.
    const packageEngine = engine.packageEngine;
    const curated = { ...DEFAULT_CURATED, ...options.curated } as EvalCuratedReadings;
    if (packageEngine !== undefined && engine.packageSessions === "opened") {
      const storage = (options.curated?.getStorageStats ?? DEFAULT_CURATED.getStorageStats) as () => Promise<unknown[]>;
      await installEvalPackageHooks({ execute: queryReadOnly, storage });
    }
    // The curated readings sit on EVERY preset, because every provider declares them;
    // `queryReadOnly` sits only on the presets whose real engine implements it. A
    // preset without it can answer nothing but a curated reading, so an operations
    // eval that sent a statement fails on the fixture rather than on an assertion
    // somebody might later delete as redundant.
    // The provider carries its engine's type, as a real one does: the curated readings reach it through the host core
    // on its bridged session, whose monitoring panels are that engine's row.
    const provider = {
      type: engine.connection.type,
      // The provider answers the object model the run's context states, which its session states and every read is
      // held to.
      getCapabilities: () => engine.capabilities,
      ...(engine.servesReadOnlyStatements ? { queryReadOnly } : {}),
      // The object surface is REQUIRED on `DatabaseProvider`, so a preset without it is a
      // provider shape that cannot exist and an eval driven against it would prove nothing
      // about a run. What a provider that cannot describe this database really does is
      // REJECT, so that is what this one does: the grounding read on a dialect with no
      // catalog plan (#414) then fails the way it fails in production, and the ungrounded
      // plan path these evals exercise is reached through a real state.
      listContainers: async (): Promise<never> => {
        throw new QueryError("this database refused to describe its own schema");
      },
      countObjects: async (): Promise<never> => {
        throw new QueryError("this database refused to describe its own schema");
      },
      listObjects: async (): Promise<never> => {
        throw new QueryError("this database refused to describe its own schema");
      },
      describeObject: async (): Promise<never> => {
        throw new QueryError("this database refused to describe its own schema");
      },
      describeObjects: async (): Promise<never> => {
        throw new QueryError("this database refused to describe its own schema");
      },
      ...DEFAULT_CURATED,
      ...options.curated,
    } as unknown as DatabaseProvider;

    // The deadline's clock reads its start, and every later reading is that start
    // plus `spentMs`. At the default of zero it never advances, so the deadline is
    // never the reason anything fails — except where that is the point.
    const startedAtMs = 10_000;
    let started = false;
    const clock = (): number => {
      if (!started) {
        started = true;
        return startedAtMs;
      }
      return startedAtMs + (driveOptions.spentMs ?? 0);
    };

    /*
      The workflow this run was OPENED as, read back off the ledger — which is what
      `driveAgentRun` does (`src/lib/agent/runtime.ts`) and the reason this is a read
      rather than a closure over `record`: a drive is a fresh process's view of a
      durable run, so the budget it enforces has to come from the same place that
      process would find it.

      It was `AGENT_WORKFLOW_BUDGETS.investigation` for every drive, whatever the run
      was for (#373 review), so a `data-analysis` eval ran against 450 s where
      production gives it 900 s. Nothing failed; the scenarios were simply measured
      against a bound no run of that workflow has.
    */
    const persisted = await service.status(record.runId);
    if (persisted === null) throw new Error(`run ${record.runId} vanished between opening and driving it`);
    const budget = AGENT_WORKFLOW_BUDGETS[persisted.record.workflowType];

    const resources: AgentToolResources = {
      connection: connectionOf(engine, options),
      capabilities: engine.capabilities,
      labels: engine.labels ?? TABLE_LABELS,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(engine.connection.id),
      tracker,
      artifacts,
      deadline: new AgentRunDeadline(budget.runDeadlineMs, clock),
      repairs: new AgentRepairLedger(),
      sessions:
        packageEngine === undefined
          ? REFUSED_RUN_SESSIONS
          : engine.packageSessions === "stood-in"
            ? stoodInSessions(
                packageEngine,
                connectionOf(engine, options),
                queryReadOnly,
                curated,
                options,
                (request) => providerTree(provider, request),
              )
            : packageSessions(actor, connectionOf(engine, options), packageEngine),
    };

    const outcome = await runInvestigation(record.runId, {
      service,
      model,
      resources,
      ...(driveOptions.maxTurns === undefined ? {} : { maxTurns: driveOptions.maxTurns }),
      ...(driveOptions.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: driveOptions.turnTimeoutMs }),
    });

    if (outcome.stopReason === null) {
      // A drive without a stop reason is not an eval outcome: the harness never asks to pause, so
      // it can only mean the run was paused or ended from outside the script.
      throw new Error(`run ${record.runId} was ${outcome.status} from outside its loop mid-eval`);
    }

    const view = await store.read(record.runId);
    if (!view) throw new Error(`run ${record.runId} has no ledger`);
    const sent = statements.slice(before);
    return {
      status: outcome.status,
      stopReason: outcome.stopReason,
      turns: outcome.turns,
      text: outcome.text,
      kinds: view.record.events.map((event) => event.kind),
      events: view.record.events,
      statements: sent,
      modelStatements:
        mode === "agent"
          ? withoutCatalogReads(sent, engine.catalogReads)
          : withoutGroundingReads(sent, engine.groundingReads),
      transcripts: transcripts(),
      verdict: verifyRunGoal(view.record, BUNDLED_CLIENT_PACKS),
    };
  };

  return {
    runId: record.runId,
    dataDir,
    engine,
    async drive(script, driveOptions = {}) {
      const scripted = scriptedModel(...script);
      return driveWith(
        await modelOver(scripted.fetch),
        () => scripted.turns.map((turn) => turn.transcript),
        driveOptions,
      );
    },
    async driveModel(model, driveOptions = {}) {
      return driveWith(model, () => [], driveOptions);
    },
    async requestCancellation() {
      await boot().store.requestCancellation(record.runId, actor);
    },
    async events() {
      const view = await boot().store.read(record.runId);
      if (!view) throw new Error(`run ${record.runId} has no ledger`);
      return view.record.events;
    },
    async record() {
      const view = await boot().store.read(record.runId);
      if (!view) throw new Error(`run ${record.runId} has no ledger`);
      return view.record;
    },
    async dispose() {
      if (options.continues === undefined) await releaseLedgerFolder(dataDir);
    },
  };
}

/** The connection a run's drive hands its tools: the preset's, with the fields the run adds. */
function connectionOf(engine: EvalEnginePreset, options: EvalRunOptions): EngineConnection {
  return { ...engine.connection, ...options.connectionFields } as EngineConnection;
}

/**
 * A package engine run's sessions, each opened by Studio's own read-only session openers for the run's actor, as the
 * drive opens them for a record that offers no legacy provider.
 */
function packageSessions(
  actor: AgentRunActor,
  connection: EngineConnection,
  engine: EngineRecord,
): AgentEngineSessions {
  const role = { role: actor.role };
  return {
    metadataTree: async () => (await readOnlyMetadataSession(role, connection, engine)).tree,
    monitoring: async () => (await readOnlyMetadataSession(role, connection, engine)).monitoring,
    readOnlyStatements: () => readOnlyStatementSession(role, connection, engine),
    composedStatements: async () => (await readOnlyMetadataSession(role, connection, engine)).composed,
  };
}

/** What `provider`'s object member for `request`'s action answers, as a package's `objects.tree` would answer it. */
async function providerTree(provider: DatabaseProvider, request: TreeRequest): Promise<TreeAnswer> {
  switch (request.action) {
    case "containers":
      return { containers: await provider.listContainers(request.parent) };
    case "count":
      return { counts: await provider.countObjects(request.container) };
    case "list":
      return { objects: await provider.listObjects(request.container, request.kind) };
    case "describe":
      return { detail: await provider.describeObject(request.path, request.kind) };
    case "describeMany":
      return await provider.describeObjects(request.container, request.kind, request.limit);
  }
}

/** The member of the curated readings each monitoring panel is read through, as `readPanel` reads it. */
const PANEL_MEMBER = Object.freeze({
  overview: "getOverview",
  performance: "getPerformanceMetrics",
  slowQueries: "getSlowQueries",
  activeSessions: "getActiveSessions",
  tables: "getTableStats",
  indexes: "getIndexStats",
  storage: "getStorageStats",
} as const);

/**
 * A committed package engine run's sessions, stood in for by fake session entries over the package's calls
 * (`packageEngineSessions`): their execute answers each statement through `queryReadOnly`, the drive's scripted
 * engine, and their monitoring answers each panel and the health from `curated`, by the member each panel is read
 * through (`readPanel`), a panel the package offers being offered only where `curated` holds its member, as the
 * legacy bridge offers a provider's panels, and their tree reads answer what the drive's provider double's object
 * members answer (`tree`), each of which refuses, as the bridge read a legacy provider's. Each session open first asks
 * `options.acquireFails`, a reach that dies before any statement is sent, as the legacy preset's acquisition does.
 */
function stoodInSessions(
  engine: EngineRecord,
  connection: EngineConnection,
  queryReadOnly: (sql: string) => Promise<QueryResult>,
  curated: EvalCuratedReadings,
  options: EvalRunOptions,
  tree: (request: TreeRequest) => Promise<TreeAnswer>,
): AgentEngineSessions {
  const { type: _type, ...fields } = connection;
  const declared = engine.source.package?.session.panels;
  if (declared === undefined) throw new Error("the stood-in engine's package declares no monitoring panels");
  const reads = curated as unknown as Partial<Record<string, unknown>>;
  const panels = Object.freeze(
    Object.fromEntries(
      Object.entries(declared).map(([panel, offer]) => [
        panel,
        offer === "offered" && typeof reads[PANEL_MEMBER[panel as keyof typeof PANEL_MEMBER]] !== "function"
          ? "not-offered"
          : offer,
      ]),
    ),
  ) as typeof declared;
  const { sessions } = packageEngineSessions(engine, {
    connection: fields,
    answer: async (request) => asExecuteAnswer(await queryReadOnly(request.statement)),
    tree,
    monitoring: {
      panels,
      panel: (request) => readPanel(curated as unknown as PanelReads, request),
      health: async () => (await curated.getHealth()) as HealthInfo,
    },
  });
  const reached =
    <T>(open: () => Promise<T>) =>
    async (): Promise<T> => {
      const failure = options.acquireFails?.();
      if (failure) throw failure;
      return open();
    };
  return {
    metadataTree: reached(sessions.metadataTree),
    monitoring: reached(sessions.monitoring),
    readOnlyStatements: reached(sessions.readOnlyStatements),
    composedStatements: reached(sessions.composedStatements),
  };
}

/**
 * The statements the MODEL asked for, after the drive's own catalog reads.
 *
 * The prefix is VERIFIED rather than assumed: a bare `slice` would also return an
 * empty list for a run that never reached the database, so an assertion of `[]`
 * would pass both for a run that did exactly the right thing and for one that did
 * nothing at all. A drive that reused its run's recorded inventory reads no catalog,
 * which is why the expected prefix is only consumed while it matches.
 */
/**
 * The same subtraction for a drive that is not in agent mode.
 *
 * A planning drive reaches the database too since the grounding design of
 * 2026-08-15, so `[]` is no longer what one sends and attributing its grounding reads
 * to the MODEL would make every planning eval assert the opposite of what it means.
 *
 * By marker rather than by ordered prefix, because how many statements a plan run's
 * grounding costs depends on which of three paths grounded it — its own ledger, the
 * inventory this process already held, or a fresh capture — and a prefix would pin
 * which path ran. The cost is that a MODEL statement naming one of these catalogs
 * would be subtracted too; a planning model has no tools and sends none, so there is
 * no such statement to lose, and whether a drive was grounded at all is asserted on
 * its ledger and its transcript where it is visible directly.
 */
function withoutGroundingReads(sent: readonly string[], groundingReads: readonly string[]): readonly string[] {
  return sent.filter((sql) => !groundingReads.some((marker) => sql.includes(marker)));
}

function withoutCatalogReads(sent: readonly string[], catalogReads: readonly string[]): readonly string[] {
  let index = 0;
  while (index < catalogReads.length && sent[index]?.includes(catalogReads[index] ?? "")) index += 1;
  if (index !== 0 && index !== catalogReads.length) {
    throw new Error(
      `expected ${catalogReads.length} catalog read(s) first, got: ${sent.slice(0, index + 1).join(" | ")}`,
    );
  }
  return sent.slice(index);
}
