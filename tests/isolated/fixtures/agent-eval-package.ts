/**
 * The second reference engine of the agent evals (tests/isolated/fixtures/agent-eval-harness.ts): a planted provider
 * package SQL engine, written into a scratch providers directory and admitted through Studio's own boot admission
 * (tests/helpers/package-session-fixture.ts), so the eval scenarios also run on an engine a provider package serves and
 * not only on PostgreSQL's.
 *
 * What the package states, it states here and nowhere else, and the evals read these constants rather than copying
 * them:
 *
 *  - its catalog: four tables of its own (`EVAL_PACKAGE_CATALOG`), one per catalog read the SQL language composes, and
 *    a capture of two of them, columns then indexes (`EVAL_PACKAGE_CAPTURE_KINDS`), so a run's inventory costs two
 *    reads where PostgreSQL's costs three;
 *  - one unnamed schema: each composer refuses a schema selector as `SELECTOR_UNSUPPORTED_BY_DIALECT`, so a schema read
 *    the model asks for stores no artifact;
 *  - its statistics: an availability probe (`EVAL_PACKAGE_STATISTICS_PROBE`), one estimate per row of its statistics
 *    read, `estimatedRows: null` where the row states none, so an unanalysed table is listed as having no estimate,
 *    and one limit note (`EVAL_PACKAGE_LIMIT_NOTE`) in place of per-column statistics;
 *  - its foreign keys: read from a columns row that states `referenced_table` and `referenced_column`;
 *  - its plans: an explain format of its own (`EVAL_PACKAGE_EXPLAIN_FORMAT`), which Studio holds no strategy for, so
 *    its plan is asked and read through the package's functions: its plan statement is the planted estimating prefix
 *    (`PLANTED_ESTIMATE_PREFIX`) in front of the statement, and its uncosted plan reading reads each row's `detail`, a
 *    leading `SEARCH` as an indexed step and a leading `SCAN` as a full read, and counts every other row as a step it
 *    did not read;
 *  - its readings: the storage panel, the one curated reading it offers.
 *
 * The package's functions answer through hooks (`installEvalPackageHooks`), which a drive sets over its own seams
 * after clearing the provider cache, since a drive is a fresh process's view. A run on the package engine before
 * `admitEvalPackageEngine` ran in the process is refused by name (`admittedEvalPackageEngine`): nothing is admitted
 * lazily. Each eval file runs in its own process and calls `forgetEvalPackageEngine` when it ends.
 */
import {
  AgentComposedSqlError,
  type AgentPlanSummary,
  attach,
  type CatalogRows,
  type ComposedKindResolver,
  emptyTable,
  equalsClause,
  type PlanAccessTally,
  planAccessOf,
  type TableIndex,
} from "@libredb/provider-sdk/agent";
import { type ExecuteAnswer, type PlanStatementAnswer, rowsSource } from "@libredb/provider-sdk/calls";
import { type AgentEngineDeclarations, agentEngineDeclarations } from "@/lib/agent/engine-view";
import { clearProviderCache } from "@/lib/db/factory";
import { type EngineConnection, type EngineRecord, forgetServerCatalog } from "@/lib/db/server-catalog";
import type { QueryResult } from "@/lib/types";
import { type EditableEngine, kindWordsModel } from "../../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { PLANTED_ESTIMATE_PREFIX, plantedSqlAgent } from "../../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { committedPackagesWithFunctions } from "../../helpers/committed-package-catalog";

/** The package engine's id, a fixture word no engine of Studio's uses. */
const EVAL_PACKAGE_ENGINE = "acmeevalsql";

/** The connection a run on the package engine opens on, with the id every eval preset's connection carries. */
export const EVAL_PACKAGE_CONNECTION: EngineConnection = Object.freeze({
  id: "conn_eval",
  name: "Company (package engine)",
  type: EVAL_PACKAGE_ENGINE,
  createdAt: new Date(0),
});

/** The package's catalog tables, one per catalog read the SQL language composes. */
export const EVAL_PACKAGE_CATALOG = Object.freeze({
  columns: "acme_columns",
  relations: "acme_relations",
  indexes: "acme_indexes",
  statistics: "acme_statistics",
} as const);

/** The kinds the package's catalog capture reads, in the order it reads them. */
export const EVAL_PACKAGE_CAPTURE_KINDS = Object.freeze(["columns", "indexes"] as const);

/** The statement that asks whether the package's statistics were ever collected; it names the statistics table. */
export const EVAL_PACKAGE_STATISTICS_PROBE = `SELECT name FROM ${EVAL_PACKAGE_CATALOG.statistics}_present`;

/** What the package says once of its statistics, in place of a per-column gap. */
export const EVAL_PACKAGE_LIMIT_NOTE = "This engine records no per-column distinct count or null fraction.";

/** The package's own explain format, a name Studio holds no explain strategy for. */
const EVAL_PACKAGE_EXPLAIN_FORMAT = "acme-eval-plan";

/** The package's one relation kind, by the word its catalog rows carry. */
const KIND_WORDS = Object.freeze([{ word: "table", kind: "table" }] as const);

/** The readings the package offers, in its declaration and in its register row alike. */
const READINGS = Object.freeze(["storage"] as const);

/**
 * The manifest's edit: the object model, the agent segment with its plan reading, the explain format with its plan
 * statement, and the storage reading.
 */
function declare(engine: EditableEngine): void {
  const model = kindWordsModel(KIND_WORDS) as { objectKinds: Record<string, unknown>[] };
  for (const kind of model.objectKinds) {
    kind.label = "Table";
    kind.labelPlural = "Tables";
  }
  (engine as Record<string, unknown>).objects = model;
  engine.agent = plantedSqlAgent(EVAL_PACKAGE_STATISTICS_PROBE, EVAL_PACKAGE_LIMIT_NOTE, {
    kinds: [...EVAL_PACKAGE_CAPTURE_KINDS],
    kindWords: [...KIND_WORDS],
  });
  (engine.agent as { overlay: { dialect: Record<string, unknown> } }).overlay.dialect.planReading = {
    summarise: "planSummarise",
  };
  engine.editor.explainFormat = EVAL_PACKAGE_EXPLAIN_FORMAT;
  engine.editor.plan = { statement: "planStatement" };
  engine.facets = {
    ...engine.facets,
    monitoring: { ...(engine.facets.monitoring as Record<string, unknown>), storage: "offered" },
    agentReadings: [...READINGS],
  };
}

const PACKAGE: SessionPackage = {
  name: "acme-eval-sql",
  engine: EVAL_PACKAGE_ENGINE,
  offered: ["monitoring.panel"],
  honours: ["readOnly"],
  edit: declare,
};

/** A composer of one catalog read: narrows on a table, and refuses a schema selector, since the engine has none. */
function composer(table: string) {
  return (selector: { readonly table?: string; readonly schema?: string }, quoteLiteral: (value: string) => string) => {
    if (selector.schema !== undefined) {
      throw new AgentComposedSqlError("this engine has no schema to select", "SELECTOR_UNSUPPORTED_BY_DIALECT");
    }
    return `SELECT * FROM ${table} WHERE kind = 'object'${equalsClause("name", selector.table, "table", quoteLiteral)}`;
  };
}

/** The capture builder: a table per columns row's table with its column and foreign key, then its indexes. */
function captureBuild(rows: CatalogRows, kindOf: ComposedKindResolver): TableIndex {
  const tables: TableIndex = new Map();
  for (const row of rows.get("columns") ?? []) {
    const name = String(row.table_name);
    const table = tables.get(name) ?? { ...emptyTable(name), kind: kindOf(row.word) };
    table.columns.push({
      name: String(row.column_name),
      type: String(row.column_type),
      nullable: true,
      isPrimary: false,
    });
    if (typeof row.referenced_table === "string") {
      table.foreignKeys.push({
        columnName: String(row.column_name),
        referencedTable: row.referenced_table,
        referencedColumn: String(row.referenced_column),
      });
    }
    tables.set(name, table);
  }
  for (const row of rows.get("indexes") ?? []) {
    attach(tables, String(row.table_name), (table) => {
      table.indexes.push({ name: String(row.index_name), columns: [String(row.column_name)], unique: false });
    });
  }
  return tables;
}

/** The statistics builder: every row's table, with its estimate, and `null` where the row states none. */
function statisticsBuild(rows: readonly Record<string, unknown>[]) {
  return new Map(
    rows.map((row) => [
      String(row.table_name),
      { estimatedRows: row.estimated_rows === null ? null : Number(row.estimated_rows), columns: [] },
    ]),
  );
}

/** The plan statement: the planted estimating prefix in front of the statement, in every mode. */
function planStatement(_format: string, statement: string): PlanStatementAnswer {
  return { statement: `${PLANTED_ESTIMATE_PREFIX} ${statement}` };
}

/**
 * The plan reading's summary: each row's `detail`, a leading `SEARCH` an indexed step and a leading `SCAN` a full read,
 * every other row a step it did not read. Uncosted: the plan carries no cost and no row estimate.
 */
function planSummarise(rows: readonly Readonly<Record<string, unknown>>[]): AgentPlanSummary {
  const tally: PlanAccessTally = { scanned: false, indexed: false, uninterpreted: false };
  for (const row of rows) {
    const detail = typeof row.detail === "string" ? row.detail.trim() : "";
    if (/^SEARCH\b/.test(detail)) tally.indexed = true;
    else if (/^SCAN\b/.test(detail)) tally.scanned = true;
    else tally.uninterpreted = true;
  }
  return { access: planAccessOf(tally), ...(tally.uninterpreted && { uninterpretedStep: true }) };
}

/** The package's function table, by the names its agent segment and its editor state. */
const FUNCTIONS = Object.freeze({
  catalogColumns: composer(EVAL_PACKAGE_CATALOG.columns),
  catalogRelations: composer(EVAL_PACKAGE_CATALOG.relations),
  catalogIndexes: composer(EVAL_PACKAGE_CATALOG.indexes),
  catalogStatistics: composer(EVAL_PACKAGE_CATALOG.statistics),
  declaredSchema: (schema: string) => schema.toLowerCase(),
  emailShapeTest: (quoted: string, likePattern: string) => `${quoted} LIKE '${likePattern}'`,
  digitRunShapeTest: (quoted: string, runLength: number) => `${quoted} LIKE '%${"_".repeat(runLength)}%'`,
  statisticsBuild,
  captureBuild,
  planStatement,
  planSummarise,
});

/**
 * A scripted engine's answer as a package's execute answers it: one rows source, in the answer's field order, counting
 * the rows the answer counts (a driver counts an `EXPLAIN`'s plan as no rows) and stating its warnings.
 */
export function asExecuteAnswer(result: QueryResult): ExecuteAnswer {
  if (result.fields.length === 0 && result.rows.length > 0) {
    throw new Error("a scripted answer states rows but no fields, so the package could not name its cells");
  }
  return {
    results: [
      rowsSource(
        result.fields.map((name) => ({ name })),
        result.rows.map((row) => result.fields.map((field) => row[field])),
        result.rowCount,
      ),
    ],
    warnings: (result.warnings ?? []).map(({ message, code, severity }) => ({
      message,
      ...(code === undefined ? {} : { code }),
      ...(severity === undefined ? {} : { severity }),
    })),
    executionTimeMs: result.executionTime ?? 0,
    pageApplied: false,
  };
}

/** The package engine as this process admitted it: its record and its declarations as a drive reads them. */
export interface AdmittedEvalPackage extends AgentEngineDeclarations {
  readonly engine: EngineRecord;
}

let admitted: { readonly providers: string; readonly engine: AdmittedEvalPackage } | undefined;

/**
 * Writes the package into a scratch providers directory, admits it with its register row, installs the catalog it
 * composes beside PostgreSQL's committed provider package with its function table (the harness's other reference
 * engine) and LibreDB's (the engine the harness cannot ground, served from its package since #3182), and reads its engine's declarations as a drive builds them (`agentEngineDeclarations`) for its connection
 * (`EVAL_PACKAGE_CONNECTION`).
 *
 * @throws {Error} When this process already admitted it, or when the fixture is refused.
 */
export async function admitEvalPackageEngine(): Promise<void> {
  if (admitted !== undefined) throw new Error("admitEvalPackageEngine ran twice in one process: a test defect");
  const providers = scratchDirectory("studio-eval-package-");
  const engines = await admitSessionPackages(
    providers,
    [PACKAGE],
    {
      [EVAL_PACKAGE_ENGINE]: {
        deniedFileAccessRefusal: null,
        statementLanguage: "sql",
        grammarSha256: declaredGrammarSha256(PACKAGE),
        agentExecution: true,
        readRootsRequired: false,
        agentReadings: [...READINGS],
      },
    },
    await committedPackagesWithFunctions("provider-postgres", "provider-libredb"),
  );
  const engine = engines.get(EVAL_PACKAGE_ENGINE);
  if (engine === undefined) throw new Error(`the eval package's engine ${EVAL_PACKAGE_ENGINE} was not admitted`);
  const declarations = agentEngineDeclarations(engine);
  admitted = { providers, engine: { engine, ...declarations } };
}

/**
 * The package engine this process admitted.
 *
 * @throws {Error} Naming `admitEvalPackageEngine`, when no case of the process called it first.
 */
export function admittedEvalPackageEngine(): AdmittedEvalPackage {
  if (admitted === undefined) {
    throw new Error("the eval package engine is not admitted: call admitEvalPackageEngine() before opening its run");
  }
  return admitted.engine;
}

/** Closes the package's sessions, forgets the installed catalog and removes the scratch providers directory. */
export async function forgetEvalPackageEngine(): Promise<void> {
  await clearProviderCache();
  forgetServerCatalog();
  if (admitted !== undefined) removeScratch(admitted.providers);
  admitted = undefined;
}

/** What one drive answers through the package: its statements, and its storage reading. */
export interface EvalPackageSeams {
  readonly execute: (statement: string) => Promise<QueryResult>;
  readonly storage: () => Promise<unknown[]>;
}

/**
 * Sets the package's hooks over one drive's seams, after closing the sessions an earlier drive opened, so the drive
 * opens the package afresh as a new process would.
 */
export async function installEvalPackageHooks(seams: EvalPackageSeams): Promise<void> {
  await clearProviderCache();
  setHooks(EVAL_PACKAGE_ENGINE, {
    ...FUNCTIONS,
    open: async () => ({ handle: { session: EVAL_PACKAGE_ENGINE } }),
    close: async () => undefined,
    health: async () => ({ ok: true }),
    execute: async (_handle: unknown, request: unknown) =>
      asExecuteAnswer(await seams.execute((request as { statement: string }).statement)),
    panel: async (_handle: unknown, request: unknown) => {
      const panel = (request as { panel: string }).panel;
      if (panel === "storage") return { storage: await seams.storage() };
      throw new Error(`the eval package offers no ${panel} panel`);
    },
  } as never);
}
