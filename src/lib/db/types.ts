/**
 * Database Provider Types & Interfaces
 * Strategy Pattern implementation for multi-database support
 */

// Re-export common types from main types file
export type {
  DatabaseType,
  DatabaseConnection,
  ColumnSchema,
  // `ObjectDetail` below is defined over these two, so a provider implementing
  // `describeObject` needs them from here rather than reaching past this module (#789).
  IndexSchema,
  ForeignKeySchema,
  ExclusionConstraintSchema,
  QueryResult,
  QueryWarning,
} from "../types";

import type {
  DatabaseType,
  DatabaseConnection,
  QueryResult,
  QueryWarning,
  ColumnSchema,
  IndexSchema,
  ForeignKeySchema,
  ExclusionConstraintSchema,
} from "../types";
import type { DialectRequests } from "@libredb/provider-sdk/manifest";
import type { MonitoringPanel } from "./engine-facets/types";
import type { RunReadAllowance } from "./read-allowance";
import type { DialectRequestColumn, MetadataOnlyDeclaration } from "@libredb/provider-sdk/calls";
import type { SchemaDiff } from "../schema-diff/types";

// ============================================================================
// Pool Configuration
// ============================================================================

export interface PoolConfig {
  /** Minimum number of connections in pool (default: 2) */
  min: number;
  /** Maximum number of connections in pool (default: 10) */
  max: number;
  /** Close idle connections after this time in ms (default: 30000) */
  idleTimeout: number;
  /** Wait for connection timeout in ms (default: 60000) */
  acquireTimeout: number;
}

export const DEFAULT_POOL_CONFIG: PoolConfig = {
  min: 2,
  max: 10,
  idleTimeout: 30000,
  acquireTimeout: 60000,
};

/** Query timeout in milliseconds (default: 60 seconds) */
export const DEFAULT_QUERY_TIMEOUT = 60000;

// ============================================================================
// Health Information
// ============================================================================

export interface SlowQuery {
  query: string;
  calls: number;
  avgTime: string;
}

export interface ActiveSession {
  pid: number | string;
  user: string;
  database: string;
  state: string;
  query: string;
  duration: string;
}

export interface HealthInfo {
  /**
   * The count of connections currently open, or absent when the engine cannot
   * measure it at all.
   *
   * Optional for the same reason `DatabaseOverview.activeConnections` is: absence
   * and zero are different facts, and a provider that cannot read the figure must
   * omit the key rather than send a fabricated 0. This is the field the agent's
   * curated "health" reading forwards to the model (`src/lib/agent/tools.ts`), so a
   * fabricated 0 here is not a display quirk - it is telling the model a fact about
   * a server it could not measure. Most providers compose this straight from
   * `DatabaseOverview.activeConnections`, which is where the absence already comes
   * from (ScyllaDB has no `system_views` keyspace; a Cassandra role can be denied
   * the grant); no `?? 0` fallback belongs at that seam.
   */
  activeConnections?: number;
  databaseSize: string;
  cacheHitRatio: string;
  slowQueries: SlowQuery[];
  activeSessions: ActiveSession[];
}

// ============================================================================
// Maintenance Operations
// ============================================================================

/**
 * The six maintenance operations of the engines that shipped before etcd, the type each of their providers'
 * own `runMaintenance` dispatches on.
 *
 * Kept to these six (#1089, section 7.2): the legacy MongoDB provider's `runMaintenance` ended its work in a `switch`
 * over exactly these members with no `default`, so a seventh member here made that method's result possibly
 * undefined to the compiler, and the etcd work edited no other provider's file. Every operation a provider may
 * declare and be asked to run is `MaintenanceOperation`.
 */
export type MaintenanceType = "vacuum" | "analyze" | "reindex" | "kill" | "optimize" | "check";

/**
 * Every maintenance operation a provider may declare in `maintenanceOperations` and be asked to run through
 * `runMaintenance`: the six of `MaintenanceType`, etcd's three and Milvus's two.
 *
 * `compact`, `defragment` and `disarm` are etcd's history compaction, member defragmentation and alarm disarm
 * (#1089, section 7.2), operations of their own rather than `vacuum` and `optimize` under other words: a reused
 * `vacuum` is audited as VACUUM and read by the monitoring Tables tab's vacuum column, and `optimize` has no global
 * card, so a defragmentation declared as it would have had no control at all.
 *
 * `load` and `release` are Milvus's per-collection Load and Release (#424): a load
 * reads a collection into the query-node memory every client of the cluster shares, and a release frees it, which no
 * existing member means; the maintenance route audits them as LOAD and RELEASE.
 */
export type MaintenanceOperation = MaintenanceType | "compact" | "defragment" | "disarm" | "load" | "release";

export interface MaintenanceResult {
  success: boolean;
  executionTime: number;
  message: string;
  /**
   * The table this operation produced, when its answer is something to read rather
   * than only a sentence. `fields` is present whenever `rows` is.
   *
   * Redis `analyze` is `INFO`: each `key:value` line is one row and the section it sat
   * under travels with it, so the count in the message is `rows.length` (#1453). Both
   * are absent on every operation that only succeeded or failed.
   */
  rows?: Record<string, unknown>[];
  /** Column order for `rows`. */
  fields?: string[];
}

/**
 * What ONE maintenance operation can be pointed at on ONE engine, declared next to
 * that engine's own wording for it.
 *
 * `maintenanceOperations` says only that an operation EXISTS here, and #427 measured
 * what a surface built on that alone offers. Oracle declares `optimize`, so the
 * per-table button sent `optimize` with a TABLE name - and Oracle's provider built
 * `ALTER INDEX "<target>" REBUILD` from it, so every click answered ORA-01418
 * (reproduced 2026-08-25 against Oracle AI Database 26ai Free before this change). The target
 * grammar differs between engines that declare the SAME `MaintenanceType`, so a
 * generic label-to-operation mapping is wrong by construction and the declaration has
 * to travel with the provider.
 *
 * `perEntity` and `global` are independent because both halves occur: Couchbase's
 * `reindex` is BUILD INDEX for ONE keyspace and has no whole-database form (its global
 * card answered *"The reindex operation requires a target"*), while SQLite's `VACUUM`
 * rewrites the whole file and ignores a target entirely (a per-table control there
 * names one table and vacuums the database). An operation whose target is a session or
 * query id - every engine's `kill` - is `false` for both: the Sessions panel supplies
 * that id, and no table or global control can.
 *
 * The engine declaration states each spec at `facets.maintenanceSpecs`, one per listed operation, and the census reads
 * it back to this declaration (docs/providers/CONTRACT.md, clause M-64).
 */
export interface MaintenanceOperationSpec {
  /** This engine's own wording for a control that runs the operation. */
  label: string;
  /** Runs against ONE object the browser lists: a table, a collection, a keyspace. */
  perEntity: boolean;
  /** Runs with no target at all, over the whole database. */
  global: boolean;
  /**
   * The heading of this operation's own card in the Operations tab's Global Operations section (#1089, section 7.2).
   *
   * Declaring it IS the request for that card: the tab draws one card, with `label` on its button, this heading and
   * `description` as its body, for every operation `maintenanceControl` offers globally with a title, and withholds
   * the card it would otherwise draw for the operation from `ProviderLabels`. Absent keeps the operation on the
   * tab's own cards, which is every provider that shipped before the field existed.
   */
  title?: string;
  /** The body of this operation's card, and of its typed dialog when it asks for one (#1089, section 7.2). */
  description?: string;
  /**
   * How a control of this operation is confirmed before it sends anything.
   *
   * `"typed"`: the operation's card asks for the connection's name, typed exactly (#1089, section 7.2). Honoured on a
   * declared card only, so a spec that asks declares `title`, `description` and `perEntity: false`: no per-row
   * control asks, and the typed dialog takes its title and body from those two fields.
   *
   * `"typed-target"`: a per-row control asks for its target object's own name, typed exactly and case-sensitively,
   * never a fixed word and never the connection's name (spec 3.11). Honoured on a per-row control only, so a spec
   * that asks declares `perEntity: true` and `global: false`: a whole-database run has no object to name.
   *
   * `tests/unit/db/maintenance-confirmation-capability.test.ts` holds every shipped provider to both rules.
   */
  confirmation?: "typed" | "typed-target";
  /**
   * The per-row control's dialog reads `POST /api/db/maintenance/preview` and shows the provider's
   * `MaintenancePreview` before it offers the confirm button (spec 3.11). Declared only beside an implemented
   * `DatabaseProvider.previewMaintenance`: the route answers 400 for an operation whose spec does not declare it.
   */
  preview?: true;
  /**
   * The object kinds a per-entity control of this operation runs on, by kind id (#786).
   *
   * Absent means every relation kind, which is what every surface offered before the field
   * existed. Db2 declares it because RUNSTATS and REORG run on a table and a materialized query
   * table and are refused on a view (SQLSTATE 428DY), and its views are relations too.
   */
  kinds?: readonly string[];
}

/**
 * The grammar the Create Table form writes for this engine (`src/components/CreateTableModal.tsx`).
 * Plain data: `/api/db/provider-meta` sends capabilities to the browser as JSON.
 * Each engine's measured reasons live in `docs/providers/<type-id>.md`, section "Create Table form".
 */
export interface CreateTableSpec {
  /**
   * The auto-increment primary key. Absent: the engine cannot express one and the form does not offer it.
   * `clause` is everything after the column NAME, `PRIMARY KEY` included, stored whole because engines
   * disagree on where `PRIMARY KEY` sits inside it. `sequence`: the clause defaults from a sequence the
   * form creates first in the table's own container (`CREATE SEQUENCE IF NOT EXISTS`, `DEFAULT nextval(...)`).
   */
  readonly autoIncrement?: { readonly clause: string; readonly sequence?: true };
  /** Whether `PRIMARY KEY` and `UNIQUE` are column constraints this engine takes. False hides both checkboxes; NOT NULL stays. */
  readonly columnConstraints: boolean;
  /** The plain integer type of a key column that is not auto-increment. Must be one of `types`, or the dropdown trigger renders empty. */
  readonly keyType: string;
  /** The types the dropdown lists, in order; the first is an added column's default. */
  readonly types: readonly [string, ...string[]];
}

/**
 * What one per-row maintenance operation will do, as its provider reads it before an admin confirms (spec 3.11).
 *
 * Answered by `DatabaseProvider.previewMaintenance` through `POST /api/db/maintenance/preview`, and published:
 * `src/exports/types.ts` names it.
 */
export interface MaintenancePreview {
  /** One sentence saying what the operation will do to this object. */
  readonly summary: string;
  /** The figures the summary rests on, each printed as a label and its value. */
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  /** A preflight that refuses the operation: the dialog shows it and offers no confirm button. */
  readonly refusal?: string;
  /** How fresh or exact the facts are, for example "as reported by the server, possibly several seconds old". */
  readonly note?: string;
}

/** One rule of a `PreviewProjection`: which declared types it reads, and how. */
export interface PreviewProjectionRule {
  /**
   * A regular expression, as source text so the declaration stays plain data, tested against
   * `ColumnSchema.type`. The author anchors it.
   */
  readonly type: string;
  /**
   * The expression the column is read through, `{column}` standing for the quoted column name,
   * or null to leave the column out of the preview.
   */
  readonly expression: string | null;
}

/** How a preview reads its columns (see `ProviderCapabilities.previewProjection`). */
export interface PreviewProjection {
  /** Tested in order; the first match wins, and a column no rule matches is read as it is. */
  readonly rules: readonly PreviewProjectionRule[];
  /** Why a left-out column is not read, written after the list of them in the comment. */
  readonly omittedNote: string;
  /** The comment above a preview whose column list was not loaded, so nothing could be projected. */
  readonly unprojectedNote: string;
}

/**
 * A preview that reads a recent window, newest first (see `ProviderCapabilities.previewTimeWindow`):
 * `SELECT * FROM <table> WHERE <column> >= <since> ORDER BY <column> DESC`, under `note`.
 */
export interface PreviewTimeWindow {
  /** The time column, written through `quoteIdentifier`. */
  readonly column: string;
  /** The window's lower bound as the engine's own expression, InfluxDB 3's `now() - INTERVAL '1 hour'`. */
  readonly since: string;
  /**
   * The preview's first comment line, written without its `-- `: why an empty preview is empty.
   * Nothing reads it back, and no provider recognises its own generated text.
   */
  readonly note: string;
  /**
   * The commented lines Generate Query writes below its statement, each without its `-- `.
   * `{table}` is filled with the quoted table and `{column}` with the first `float` or
   * `integer` column of the described columns, quoted, else `"value"`.
   */
  readonly examples: readonly string[];
}

/** Where a surface wants to put a control: on one row, or on a whole-database card. */
export type MaintenancePlacement = "perEntity" | "global";

/**
 * Whether ONE maintenance control may be offered in ONE place, and the wording to
 * give it - the single gate both maintenance surfaces ask, so that they cannot
 * disagree about what a provider declared.
 *
 * `label` is undefined rather than a fallback string on purpose: only the provider
 * may name the operation, so a caller that gets no name keeps its own generic word.
 * That is also the whole of the compatibility story for the optional
 * `maintenanceOperationSpecs` - a provider that declares no spec is offered in both
 * placements under the caller's own wording, which is what both surfaces did before
 * #U9.
 *
 * A spec's card fields, `title`, `description` and `confirmation`, travel with the answer
 * only where the spec declares them, for the Operations tab's declared cards (#1089,
 * section 7.2): a spec that declares none answers exactly what it answered before they
 * existed. `preview` travels on the same terms, for the per-row dialog (spec 3.11).
 */
export function maintenanceControl(
  capabilities:
    | Pick<ProviderCapabilities, "supportsMaintenance" | "maintenanceOperations" | "maintenanceOperationSpecs">
    | undefined,
  type: MaintenanceOperation,
  placement: MaintenancePlacement,
  kind?: string,
): {
  offered: boolean;
  label?: string;
  title?: string;
  description?: string;
  confirmation?: "typed" | "typed-target";
  preview?: true;
} {
  // Unknown capabilities are not a permission: `/api/db/provider-meta` answers with
  // nothing both while it is in flight and when it failed, and failing open there
  // puts the dead buttons back on exactly the connections the #272/#282 gates exist
  // for.
  if (capabilities?.supportsMaintenance !== true || !capabilities.maintenanceOperations.includes(type)) {
    return { offered: false };
  }

  const spec = capabilities.maintenanceOperationSpecs?.[type];
  if (spec === undefined) {
    return { offered: true };
  }

  // A row of a kind the operation does not run on is offered nothing. Only a caller that names
  // the row's kind is asked this, so the Operations and Tables tabs, which list tables, are not.
  const kindRefused = kind !== undefined && spec.kinds !== undefined && !spec.kinds.includes(kind);

  return {
    offered: spec[placement] && !kindRefused,
    label: spec.label,
    ...(spec.title === undefined ? {} : { title: spec.title }),
    ...(spec.description === undefined ? {} : { description: spec.description }),
    ...(spec.confirmation === undefined ? {} : { confirmation: spec.confirmation }),
    ...(spec.preview === undefined ? {} : { preview: spec.preview }),
  };
}

/** The placements of one maintenance operation a connected server accepted, as a provider measured them (#1387). */
export type MeasuredMaintenancePlacements = Readonly<Record<MaintenancePlacement, boolean>>;

/** The maintenance half of `ProviderCapabilities`: the operations and how each is targeted. */
export type MaintenanceDeclaration = Pick<ProviderCapabilities, "maintenanceOperations" | "maintenanceOperationSpecs">;

/**
 * A provider's declared maintenance narrowed to what the connected server accepted (#1387).
 *
 * The PostgreSQL and MySQL type ids each serve a family of wire-compatible engines, and the
 * declaration is the engine-family default: CockroachDB, RisingWave, YugabyteDB, TiDB and Vitess
 * each refuse part of it. A provider that measures its server at connect hands the answer here,
 * one entry per operation it asked about, and the declaration loses every placement the server
 * refused. An operation left with no placement leaves the list, so the gate both surfaces ask
 * (`maintenanceControl`) offers it nowhere and the route refuses it before the engine is reached.
 *
 * An operation the measurement does not name keeps its declaration: `kill` takes a session id and
 * no probe here can ask about it. `measured` undefined is "not measured", the unconnected provider
 * `POST /api/db/provider-meta` reads, and answers the declaration unchanged.
 *
 * A connection's narrowing is the provider's answer for that connection, which no member of the engine declaration
 * states (docs/providers/CONTRACT.md, clause M-66).
 */
export function narrowMaintenance(
  declared: Required<MaintenanceDeclaration>,
  measured: Partial<Record<MaintenanceOperation, MeasuredMaintenancePlacements>> | undefined,
): Required<MaintenanceDeclaration> {
  if (measured === undefined) return declared;
  const maintenanceOperations: MaintenanceOperation[] = [];
  const maintenanceOperationSpecs: Partial<Record<MaintenanceOperation, MaintenanceOperationSpec>> = {};
  for (const operation of declared.maintenanceOperations) {
    const spec = declared.maintenanceOperationSpecs[operation];
    const accepted = measured[operation];
    if (spec === undefined || accepted === undefined) {
      maintenanceOperations.push(operation);
      if (spec !== undefined) maintenanceOperationSpecs[operation] = spec;
      continue;
    }
    const perEntity = spec.perEntity && accepted.perEntity;
    const global = spec.global && accepted.global;
    if (!perEntity && !global) continue;
    maintenanceOperations.push(operation);
    maintenanceOperationSpecs[operation] = { ...spec, perEntity, global };
  }
  return { maintenanceOperations, maintenanceOperationSpecs };
}

/**
 * Declared capabilities with the CONNECTED provider's maintenance laid over them (#1387).
 *
 * The two maintenance surfaces read capabilities from `POST /api/db/provider-meta`, which never
 * connects (#457), so it answers the type id's declaration and not what this server accepts.
 * `POST /api/db/monitoring` does connect, and its payload carries the connected provider's
 * maintenance declaration as `maintenance`; the tabs fed by it take that half from there. Either
 * side absent answers the declared capabilities as they are, so an embedded host whose monitoring
 * payload carries no `maintenance` sees exactly what it saw before.
 */
export function withConnectedMaintenance(
  capabilities: ProviderCapabilities | undefined,
  connected: MaintenanceDeclaration | undefined,
): ProviderCapabilities | undefined {
  if (capabilities === undefined || connected === undefined) return capabilities;
  return { ...capabilities, ...connected };
}

/**
 * Whether a session row may offer Terminate, asked by both session lists (#1424).
 *
 * `/api/db/maintenance` refuses `kill` unless the provider declares maintenance and lists `kill`
 * in `maintenanceOperations`, so a control drawn anywhere else can only produce that refusal.
 * Unknown capabilities are not a permission, for the reason `maintenanceControl` gives.
 */
export function offersSessionTermination(capabilities: ProviderCapabilities | undefined): boolean {
  return capabilities?.supportsMaintenance === true && capabilities.maintenanceOperations.includes("kill");
}

/**
 * The six members of `MaintenanceType`, as a value. A record rather than a list, so a seventh member of the type
 * fails to compile here until it is placed.
 */
const MAINTENANCE_TYPE_MEMBERS: Readonly<Record<MaintenanceType, true>> = {
  vacuum: true,
  analyze: true,
  reindex: true,
  kill: true,
  optimize: true,
  check: true,
};

/** One per-row control a provider declares outside `MaintenanceType` (spec 3.11). */
export interface DeclaredEntityOperation {
  readonly type: MaintenanceOperation;
  /** The spec's `label`, the only wording the control has: no surface has a generic verb for it. */
  readonly label: string;
}

/**
 * Every declared operation outside `MaintenanceType` that a per-row control may offer, in declaration order (spec 3.11).
 *
 * The four per-row surfaces, the Operations tab, the monitoring Tables tab and both row menus, draw their own
 * candidates from `MaintenanceType`, with their own icons and fallback verbs, and append these after them under a
 * generic icon. An operation is listed only where `maintenanceControl` offers it per row and its spec names it:
 * unknown capabilities, an engine with no maintenance and an operation with no spec list nothing, because an operation
 * outside `MaintenanceType` has no generic wording to fall back on. etcd's three declare `perEntity: false`.
 *
 * A row menu names its row's `kind`, and is then offered an operation only on the kinds its spec names (#786); the two
 * tabs list tables and name none, as they do for their own candidates.
 */
export function declaredEntityOperations(
  capabilities: ProviderCapabilities | undefined,
  kind?: string,
): readonly DeclaredEntityOperation[] {
  return [...new Set(capabilities?.maintenanceOperations ?? [])].flatMap((type): DeclaredEntityOperation[] => {
    if (Object.hasOwn(MAINTENANCE_TYPE_MEMBERS, type)) return [];
    const control = maintenanceControl(capabilities, type, "perEntity", kind);
    return control.offered && control.label !== undefined ? [{ type, label: control.label }] : [];
  });
}

/**
 * What a typed confirmation asks the person to type (#1089, section 5.5): a text, such as the key prefix a range
 * delete names, or the connection's name, with every target the statement reaches listed beside the field.
 *
 * Answered by a confirmation-gate vocabulary's `typedConfirmation` (`src/lib/db/destructive-commands.ts`) and drawn
 * by `QuerySafetyDialog`. Not published: `src/exports/types.ts` does not name it.
 */
export type TypedConfirmationAsk =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "connection-name"; readonly targets: readonly string[] };

/**
 * The answers of an engine's dialect row that decide what the row menus and the result export offer: its catalog
 * entry's `client.editor.dialect` (docs/providers/CONTRACT.md, clause M-50), or null where the engine states no
 * dialect. A served engine's entry and a server record both carry it, and each reader passes its engine's; no reader
 * looks a dialect up by name. The four offers, the row's request templates, which `offersCountQuery` reads because
 * a template writes no count, and its request functions where it names them, whose count function `offersColumnProfiling`
 * reads, since a profile beside a language other than SQL is read over the documents those functions' requests read.
 */
export interface DialectOffers {
  readonly offersColumnProfiling: boolean;
  readonly offersCodeGeneration: boolean;
  readonly offersCountQuery: boolean;
  readonly offersSqlExport: boolean;
  readonly generators: DialectRequests;
  readonly requestFunctions?: { readonly count?: string };
}

/**
 * Whether column profiling may be offered for this engine: the one gate both row menus
 * (`src/components/object-tree/row-actions.ts` and the mobile
 * `src/components/schema-explorer/TableItem.tsx`) and `POST /api/db/profile` ask, so that no
 * menu offers an action the route refuses.
 *
 * The route writes SQL aggregates for `"sql"`, so profiling is offered for it whatever the engine's dialect row says: a
 * dialect declared beside `"sql"` is offered profiling, while `offersCountQuery` below withholds its count. Beside any
 * other language a language's own grammar is never sent an SQL aggregate (#1085): it is offered only where its dialect
 * row, `dialect`, offers the profile (`offersColumnProfiling`) and names its package's request functions with a count
 * among them, and the route then reads the documents the row's Generate Query request reads and the total its count
 * request answers, both written on Studio's server. A row's `offersColumnProfiling` beside such a language offers
 * nothing where the row names no count function.
 *
 * An engine declaring `supportsColumnProfiling: false` is refused before the language rule, whatever it speaks.
 *
 * Unknown capabilities are not a permission, for the reason `maintenanceControl` gives:
 * `/api/db/provider-meta` answers with nothing both while it is in flight and when it failed.
 */
export function offersColumnProfiling(
  capabilities: ProviderCapabilities | undefined,
  dialect: DialectOffers | null,
): boolean {
  if (capabilities === undefined) return false;
  if (capabilities.supportsColumnProfiling === false) return false;
  if (capabilities.queryLanguage === "sql") return true;
  return dialect !== null && dialect.offersColumnProfiling && dialect.requestFunctions?.count !== undefined;
}

/**
 * Whether the code generator may be offered for this engine, asked by both row menus.
 *
 * `src/components/CodeGenerator.tsx` maps an object's columns onto a TypeScript interface, a Zod
 * schema, a Prisma model, a Go struct, a Python dataclass and a Java POJO: the models an
 * application writes over a table or a document collection. It is offered for `"sql"` and
 * `"json"`, dialects included, because it names the row rather than addressing it, which is why
 * Redis and LibreDB keep it (#427). A PromQL metric's columns are its label names, and a record
 * type over them models nothing an application stores, so `"promql"` is not offered it (#1085).
 * The two languages are named rather than `"promql"` excluded, so a language added later is not
 * offered the generator until somebody decides that it should be.
 *
 * A dialect refuses it through its row's `offersCodeGeneration: false` (`dialect`, from the engine's catalog entry), and
 * a row that says `true` leaves the answer to the language.
 *
 * A dialect whose groups are key prefixes refuses it (#1089, section 3.3): a key-prefix group's columns are the fixed
 * shape of a `get` row, and a model written over them is not a record an application stores in a key-value store.
 *
 * Unknown capabilities are not a permission, as for `offersColumnProfiling`.
 */
export function offersCodeGeneration(
  capabilities: ProviderCapabilities | undefined,
  dialect: DialectOffers | null,
): boolean {
  if (dialect?.offersCodeGeneration === false) return false;
  return capabilities?.queryLanguage === "sql" || capabilities?.queryLanguage === "json";
}

/**
 * Whether "Generate Count Query" may be offered for this engine, asked by both row menus and by
 * `generateCountQuery` itself (#702).
 *
 * The generator writes a SQL `SELECT COUNT(*)`, a JSON dialect's count where its row offers one, and a language row's
 * own count, and refuses a JSON declaration with no dialect by the language's sentence, which the menus draw. So
 * it is offered for `"sql"` and `"json"`, and only when no dialect row says the language is
 * some other grammar. The row is read for both languages rather than for JSON alone, as
 * `offersColumnProfiling` does, so that a dialect declared on a SQL engine later refuses the
 * action until somebody writes its count. Redis and LibreDB have no count
 * statement in their command grammars, Kafka's read request reads a topic's messages and counts
 * none (#1088), etcd declares a dialect and derived groupings both, either of which withholds it
 * (#1089), and `"promql"` is not offered it either: `count()` in
 * PromQL counts series at an instant, which is not the row count this action promises.
 *
 * An engine with a dialect row is offered it only where its row's `offersCountQuery` (`dialect`, from the engine's
 * catalog entry) says so, and its row states no request templates: a template writes a tree click's request and
 * Generate Query's, never a count (docs/providers/CONTRACT.md, clause M-50), so a row stating templates is offered no
 * count whatever its `offersCountQuery` states, and no menu draws a count its writer refuses. A row naming request
 * functions offers the count exactly where it names a count function, which admission holds, and that count is written
 * on Studio's server (`requestFunctionNamed`, src/lib/db/query-generators/index.ts).
 *
 * A derived grouping is refused on top of the language, because a Redis `user:*` row is a
 * summary this server built and there is no object to address (#427).
 *
 * Unknown capabilities are not a permission, as for `offersColumnProfiling`.
 */
export function offersCountQuery(
  capabilities: ProviderCapabilities | undefined,
  dialect: DialectOffers | null,
): boolean {
  if (capabilities === undefined) return false;
  if (capabilities.tablesAreDerivedGroupings === true) return false;
  if (dialect !== null && (!dialect.offersCountQuery || dialect.generators !== null)) return false;
  return capabilities.queryLanguage === "sql" || capabilities.queryLanguage === "json";
}

/**
 * Whether the result export menu offers SQL `INSERT` and `CREATE TABLE` DDL, asked by `BottomPanel` for both its
 * Export and its Copy items (backlog U69).
 *
 * Both formats write a table of rows for a SQL database. A result whose records are not rows of such a table
 * cannot become one: a vector cell is written as quoted text into a `TEXT` column, a file that loads nowhere as a
 * vector. A dialect declines them through its row's `offersSqlExport: false` (`dialect`, from the engine's catalog
 * entry).
 *
 * Everything else keeps them, unlike the row-menu gates above: no dialect row, and a row that offers them. The gate
 * reads no capabilities: the row is the entry's, known before provider-meta answers. The menu offered both to every
 * engine before the field existed, so each of those answers is the menu as it was, and an export the user asks for
 * writes a file from rows already on screen, which is no permission this gate guards.
 */
export function offersSqlExport(dialect: DialectOffers | null): boolean {
  return dialect?.offersSqlExport !== false;
}

/**
 * Whether the connection's session offers the object tree (`objects.tree`), read through `supportsObjectTree`: absent
 * reads as offered, as every legacy provider's session offers it, and so do capabilities that have not answered yet;
 * false withholds it. Where it is withheld Studio reads none of the connection's objects, and the sidebar, the schema
 * explorer and the flat object list say the engine lists no objects.
 */
export function offersObjectTree(capabilities: ProviderCapabilities | undefined): boolean {
  return capabilities?.supportsObjectTree !== false;
}

/**
 * Whether the schema diagram (ERD) may be offered for this engine, asked by every entry point that opens
 * it: the sidebar button and the command palette item, in both shells.
 *
 * Never where the session offers no object tree (`offersObjectTree`): the diagram draws the object list, which Studio
 * never reads for such an engine.
 *
 * The diagram draws objects as tables and infers an edge from a column named like another table's
 * `_id`. A graph's relationship types are not tables and its edges are data, not columns, so on a
 * `"cypher"` connection the heuristic would invent edges and draw none of the real ones (Neo4j spec, SR20).
 * Every other language keeps the diagram it always had where the tree is offered, and so does a
 * connection whose capabilities have not answered yet: the entry point was offered before this gate
 * existed, and only a declared Cypher is known not to fit it.
 */
export function offersSchemaDiagram(capabilities: ProviderCapabilities | undefined): boolean {
  if (!offersObjectTree(capabilities)) return false;
  // InfluxDB spec 6.3: a measurement's columns are the union of the tag and field keys its points happened to carry,
  // read with two SHOW statements per measurement, so a diagram would cost two requests per box to draw a schema the
  // engine never declares, with no relation between boxes.
  if (capabilities?.queryLanguage === "influxql") return false;
  return capabilities?.queryLanguage !== "cypher";
}

// ============================================================================
// Provider Capabilities & Labels
// ============================================================================

/**
 * Dialect discriminant for client-side EXPLAIN handling (issue #194).
 * Each id selects one strategy module in `src/lib/explain`. Extended per
 * provider as explain support lands.
 */
export type ExplainFormat =
  | "postgres-json"
  | "postgres-text"
  | "postgres-text-analyze"
  | "mysql-json"
  | "mysql-text"
  | "sqlite-queryplan"
  | "couchbase-json"
  | "clickhouse-json"
  | "druid-native"
  | "trino-json"
  | "duckdb-json"
  | "databend-text"
  | "bigquery-dryrun"
  | "snowflake-json"
  | "spark-text"
  | "plan-rows";

/**
 * How deep an engine's container chain is, in the TYPE rather than only in a derivation.
 *
 * Phase 1's tree models zero, one or two levels and `containerDepth()` answers `0 | 1 | 2`, so a
 * provider declaring a third level used to have it silently clamped away: the level would exist in
 * the declaration, `ContainerLevelSpec.level` indices would still point at it, and nothing would
 * read it. Spelling the ceiling as a tuple union makes that declaration a compile error at the
 * provider that writes it, which is where the person who meant to add it is standing. No engine in
 * this repository declares three; the first one that needs to is a Phase 2 question about the tree,
 * not a number to widen here (#789).
 */
export type ContainerLevels =
  | readonly []
  | readonly [ContainerLevelSpec]
  | readonly [ContainerLevelSpec, ContainerLevelSpec];

/**
 * How an engine lists its key space ONE LEVEL AT A TIME under `separator`, for an engine whose server
 * groups keys into folder prefixes (S3's `delimiter` and `CommonPrefixes`).
 * Absent: the walk pages keys only, which is every walk declared before this field existed.
 */
export interface KeyScanLevels {
  /**
   * The object kind whose rows name the key space's FIRST SEGMENT, when one does: a row of this kind
   * named `sales` is the folder `sales<separator>` of the walk. The row menu offers Browse Keys on it.
   * Only for an engine with no container level: a key space per container has no first segment
   * that a row could name.
   * Absent: no tree row stands for a folder of the walk.
   */
  readonly rootKind?: string;
}

/**
 * Whether an engine can page a resumable walk of its own KEY SPACE, and the batch sizes it
 * will accept.
 *
 * THE ENGINES THIS EXISTS FOR ARE THE ONES WITH NO CATALOG. Most engines answer
 * `listObjects` from a stored definition — a table, a collection, an index — and a stored
 * definition is enumerable in full. A Redis key is not: there is no prefix index and no
 * directory, so the only way to learn what exists is `SCAN`, and `SCAN` is a CURSOR rather
 * than a listing. A caller who stops at one batch holds a SAMPLE; a caller who wants the
 * whole key space has to come back with the cursor it was handed.
 *
 * That difference is why this is a capability and not an object kind. `listObjects` answers
 * "what is here" in one call and is allowed to be finite. This answers "here is the next
 * batch and the cursor after it", which is a different contract, and expressing it as an
 * object kind would have to lie about either the bound or the completeness.
 *
 * The declaration is STATIC, like `objectKinds` and for a related reason: it states what the
 * PROVIDER can do, not what the connected server answered. A Redis-wire relative that
 * refuses `SCAN` would be a different provider, not a different capability.
 *
 * THE WALK'S SHAPE IS DECLARED TOO, in four optional fields read only through `keyScanShape` below
 * (spec 3.4): which string separates a key's segments, how the cursor is spelled, what the pattern
 * is, and what the total counts. An absent field is Redis's walk, the one this interface described
 * before the fields existed, so a declaration written then still means what it meant. etcd declares
 * all four: a `/` convention, a cursor only it can read, a literal prefix rather than a glob, and a
 * total that counts the range the walk covers.
 */
export interface KeyScanCapability {
  /** Batch size used when the caller names none. */
  readonly defaultCount: number;
  /**
   * Largest batch this provider forwards. A caller asking for more is REFUSED rather than
   * clamped: a silent clamp answers a request for 10,000 with a batch of 1,000 and says
   * nothing, which is a wrong answer about what a batch is. The caller can ask again.
   */
  readonly maxCount: number;
  /**
   * What separates one segment of a key from the next in the panel's tree, and in the prefix a
   * folder stands for. Absent reads `":"`, Redis's convention; etcd's is `"/"`.
   */
  readonly separator?: string;
  /**
   * How the cursor is spelled. Absent reads `"decimal"`, a run of digits the route shape-checks, as a
   * Redis cursor is; `"opaque"` is a string only the provider that wrote it can read, which the route
   * passes through untouched; a provider package's is held to the SDK's opaque spelling too
   * (`isKeyScanCursor` of `@libredb/provider-sdk/calls`). `"0"` starts and ends a walk under both.
   */
  readonly cursor?: "decimal" | "opaque";
  /**
   * What `KeyScanOptions.pattern` is. Absent reads `"glob"`, a `MATCH` pattern whose prefix half the
   * panel escapes; `"prefix"` is the literal bytes every walked key begins with, unescaped, untrimmed
   * and with no `*`.
   */
  readonly pattern?: "glob" | "prefix";
  /**
   * What `KeyScanPage.total` counts. Absent reads `"database"`, the engine's own count of the database
   * walked; `"walk"` is the exact count of the keys this walk covers at its pinned revision. `"none"` is
   * an engine that publishes no count and pins no revision: `total` is not read, and a provider answers 0.
   */
  readonly totalScope?: "database" | "walk" | "none";
  /**
   * Present iff `scanKeysPage` also answers a LEVEL page: asked with `KeyScanOptions.level`, it returns
   * the keys directly under the pattern and the folder prefixes one separator deeper, each folder once,
   * at most `count` entries in all, and the cursor of that level. Requires `pattern: "prefix"`,
   * `totalScope: "none"` and a separator one UTF-16 code unit long, such as `/`.
   * A provider that declares it still answers a walk without `level` exactly as before.
   *
   * THE LEVEL-PROVIDER CONTRACT (Keys panel levels, spec 3.3). A level page never holds more than `count`
   * entries, keys and prefixes together, whatever the server returns in one response, and no prefix or
   * key twice. A provider whose server answers a level unpaged removes repeated entries, sorts the full answer
   * by UTF-8 byte order, returns the first `count` entries after the cursor, and spells its cursor as the
   * last entry returned (start-after semantics), so a list that changes order between calls neither skips
   * nor repeats an entry. A level cursor is valid in every process that serves the connection: a provider
   * may bind it to the request's scope but not to its own instance. The route enforces the count and the
   * no-repeat rule, and for a provider package's walk, whose shape's `levels` reads as this member
   * (`capabilityKeyScan`), the host core's `checkKeyScanAnswer` does; the ordering and cursor rules are the
   * provider's to meet.
   */
  readonly levels?: KeyScanLevels;
  /**
   * Present where the walk names a numbered database: the Keys panel then walks the database the reader picks at the
   * engine's first container level, and draws that picker nowhere else, since a walk that names no database walks one
   * key space whatever level the tree draws. Projected from a provider package's key scan shape
   * (`capabilityKeyScan`); a legacy engine's walk states none.
   */
  readonly database?: "numbered";
}

/**
 * A key-space walk's shape with every field present: what `keyScanShape` answers for a declaration.
 *
 * A TYPE OF ITS OWN SO A READER HOLDS THE ANSWER AND NOT THE QUESTION. A panel that read
 * `capability.separator ?? ":"` in one place and `capability.separator` in another would draw one key
 * space two ways; a reader handed this has no default left to forget.
 */
export interface KeyScanShape {
  readonly separator: string;
  readonly cursor: "decimal" | "opaque";
  readonly pattern: "glob" | "prefix";
  readonly totalScope: "database" | "walk" | "none";
}

/**
 * The one reader of `KeyScanCapability`'s four optional fields (spec 3.4).
 *
 * An absent field is today's walk, `":"`, `"decimal"`, `"glob"` and `"database"`: the compatibility
 * rule `maintenanceControl` states for the optional `maintenanceOperationSpecs`, which is why Redis's
 * declaration, naming none of the four, keeps its panel as it was.
 */
export function keyScanShape(capability: KeyScanCapability): KeyScanShape {
  return {
    separator: capability.separator ?? ":",
    cursor: capability.cursor ?? "decimal",
    pattern: capability.pattern ?? "glob",
    totalScope: capability.totalScope ?? "database",
  };
}

export interface KeyScanOptions {
  /** The cursor the previous page answered with, in the declaration's `cursor` spelling; `"0"` starts a walk. */
  readonly cursor: string;
  /**
   * The walk's pattern in the declaration's `pattern` shape, or omitted for every key: a `MATCH` glob
   * under `"glob"`, and under `"prefix"` the literal prefix every walked key begins with.
   */
  readonly pattern?: string;
  /** Batch size, within `[1, maxCount]`. */
  readonly count: number;
  /**
   * Which numbered database to walk, for an engine that declares a container level to name. An engine
   * that declares none walks one key space, and both key routes refuse the field for it (spec 3.4).
   */
  readonly database?: number;
  /**
   * List one level: the keys whose text after `pattern` holds no separator, and the folder prefixes
   * that end at the first separator after `pattern`. Sent only to an engine that declares
   * `KeyScanCapability.levels`; absent is the key walk every engine answers.
   */
  readonly level?: true;
}

export interface KeyScanPage {
  /** The keys this batch returned. NOT deduplicated: `SCAN` may repeat a key. */
  readonly keys: readonly string[];
  /** The cursor for the next batch. `"0"` means this walk reached the end. */
  readonly cursor: string;
  /**
   * Each key's value type, by key name.
   *
   * IT TRAVELS WITH THE PAGE RATHER THAN BEING ASKED FOR SEPARATELY, because the type is what makes
   * a key row readable and a panel that fetched it afterwards would draw a list without it and then
   * fill it in. `TYPE` is a single-key command — Redis publishes no batch form — so the provider
   * pipelines one per key in the page: the cost is ONE extra round trip per page whatever the page
   * holds, not one per key.
   *
   * A KEY ABSENT FROM THIS MAP IS ONE WHOSE TYPE COULD NOT BE READ, and the honest thing to draw is
   * nothing. A key that vanished between the walk and this read is present, with the server's own
   * answer for it (`"none"`): a row the sample says is there, beside a type that says it is not, is
   * a true pair and a reader can act on it.
   *
   * WHAT IT DESCRIBES IS THE MOMENT IT WAS READ. The walk is a sample and so is this: a key whose
   * type changed between two pages is described by the earlier page's answer for as long as that
   * answer is what the caller holds.
   *
   * An engine that declares a key-browser kind opens a key's Source tab rather than a typed read, so the
   * value it carries here is not read as a type; such an engine may carry a short descriptor of the key
   * instead, which the panel draws in the same cell.
   */
  readonly types: Readonly<Record<string, string>>;
  /**
   * What a progress indicator divides by, in the scope the declaration's `totalScope` names (spec 4.6).
   *
   * UNDER `"database"`, THE ABSENT DEFAULT, IT IS SERVER-WIDE AND NOT THE WALK'S OWN TOTAL, which is
   * why it looks like a naive field. A `SCAN` cursor says nothing about how much is left, so no
   * denominator can be computed from the batches a caller has already seen; this is the one number the
   * engine publishes (`DBSIZE`, which is O(1)). On a clustered deployment it is the LOCAL node's key
   * count, because `DBSIZE` has no cluster-wide form and `SCAN` walks one node's slots: a panel drawing
   * 2000/6355 there is showing a fraction of one node and not of the cluster.
   *
   * UNDER `"walk"` IT IS THE EXACT COUNT OF THE KEYS THIS WALK COVERS at the revision its pages are
   * pinned to: the pattern's prefix range, or the whole key space, and for a caller whose grants are
   * narrower, the keys of the ranges it may read (spec 4.7). Every page answers it, and a panel replaces
   * its total with each page's.
   *
   * UNDER `"none"` IT IS NOT READ. `"none"` is an engine that publishes no count and pins no revision:
   * `total` is not read, and a provider answers 0.
   */
  readonly total: number;
  /**
   * Whether this answer is about ONE NODE of a clustered deployment.
   *
   * `SCAN` and `DBSIZE` are per node and neither has a cluster-wide form, so on a cluster the keys
   * and the count describe the node that answered and nothing else. Absent means the deployment
   * does not say it is clustered, which is the ordinary server.
   */
  readonly clustered?: boolean;
  /**
   * Keys this page read and left out, and why: present only when it left any out (spec 4.6).
   *
   * A KEY IS LEFT OUT WHEN NO NAME A ROW COULD CARRY ADDRESSES IT. etcd keys are bytes, and one that
   * is not UTF-8 text, decoded with replacement characters, would name a different key, so it is
   * counted here rather than listed; a typed read shows it in base64. `reason` is the provider's own
   * words. Redis's pages never carry it.
   */
  readonly skipped?: { readonly count: number; readonly reason: string };
  /**
   * What the provider can and cannot establish about this read's completeness, for an engine where that is
   * not a settled question (#1635).
   *
   * ABSENT IS THE ORDINARY CASE AND MEANS NOTHING IS CLAIMED EITHER WAY. An engine that walks a key space it
   * can see the end of says nothing here, exactly as it always did; the panel draws no line for it.
   *
   * `scope` has two values and `complete` is not one of them. An engine declares `incomplete` only where it
   * can PROVE the read is short - a refused subscription, a server that closed the connection, a message
   * skipped for its size - and `unknown` everywhere else. A provider that inferred incompleteness from
   * timing would be guessing: measured on MQTT, the quiet gap before a lossless read and before a lossy one
   * do not separate and their ordering is inverted.
   *
   * `endReason` is why the read stopped, in the provider's own words, and is never empty. `provenLoss` lists
   * what the provider can show was lost, each entry its own sentence; an empty list means nothing was proved
   * lost, never that nothing was.
   */
  readonly readOutcome?: {
    readonly scope: "incomplete" | "unknown";
    readonly endReason: string;
    readonly provenLoss?: readonly string[];
  };
  /**
   * The folder prefixes of a LEVEL page, each the full prefix ending in the separator, each one
   * separator deeper than the pattern asked about, none twice. Present only on an answer to `level`;
   * a folder is complete for its level, so a reader lists it by asking for its own level and never
   * infers it from keys. Counted with `keys` against the page's `count`.
   */
  readonly prefixes?: readonly string[];
}

/**
 * One action a row of a NON-RELATION kind offers, declared by the provider that writes its statement.
 *
 * The row menu offers it on every object of a kind named in `kinds`, and choosing it opens a new tab
 * that runs what the dialect's `rowAction` generator writes for that object (`src/lib/db/query-generators/index.ts`).
 * `id` is what the generator is asked for and stays stable; `label` is what the menu and the tab read.
 *
 * A row action reads and never writes: it runs on click, with no role asked and no editing step, so
 * one that wrote would put a write behind an ungated menu item.
 */
export interface KindRowAction {
  readonly id: string;
  readonly label: string;
  /** The `ObjectKindSpec.id`s whose rows offer this action. */
  readonly kinds: readonly string[];
  /**
   * Activating a row of these kinds (a click, Enter or Space in the object tree) runs this action
   * instead of opening the kind's source, the way activating a relation previews its rows.
   *
   * At most one action may declare it for a kind: one gesture has one behaviour per row, so a second
   * is a declaration error that `activationRowActionForKind` raises. A relation kind's data preview
   * still wins over it. Absent means the action runs from the row menu only.
   */
  readonly activates?: true;
}

/**
 * The shapes an engine takes the agent's own credential in, `ProviderCapabilities.agentCredential`, read from
 * `agentUser` and `agentPassword`. The factory reads each engine's form from its record's `grants.agentCredentialForm`,
 * Studio's grant of the claim against the engine's row of the grant register, where null is the absent form. An agent credential
 * beside a connection string is refused in every form, because the connection string's own credential would win.
 *
 * - absent: `agentUser` and `agentPassword`, both required.
 * - `"token"`: `agentPassword` alone, as the bearer token the agent's acquisitions send instead of the connection's
 *   own; an `agentUser` beside it is refused.
 * - `"service-account-key"`: `agentPassword` alone, holding a service-account key JSON (`"type": "service_account"`),
 *   from which the provider mints its own access token at the scope it asks for. An `agentUser`, an access token or
 *   a user's own credential is refused, since a token minted elsewhere carries a scope Studio cannot read.
 * - `"dedicated-user"`: `agentUser` and `agentPassword`, both required, where `agentUser` names a user other than the
 *   connection's own, compared without case or surrounding space; the secret is that user's own.
 * - `"none"`: the engine has no principal to sign an agent in as, so any agent credential is refused.
 */
export type AgentCredentialForm = "token" | "service-account-key" | "dedicated-user" | "none";

/**
 * A Studio server route that can send an engine a request that changes stored data, schema or server state.
 *
 * - `editor`: `POST /api/db/query` and `POST /api/db/multi-query`, and every surface that builds a statement and
 *   runs it there: inline row edit, Import, Generate Test Data and Create Table.
 * - `objectEdit`: `POST /api/db/objects/edit-apply`, through `buildObjectEdit` and `applyObjectEdit`.
 * - `maintenance`: `POST /api/db/maintenance`, through `supportsMaintenance` and `maintenanceOperations`; a session
 *   kill and any other operation that changes what the next user of the engine sees counts as a write.
 * - `transaction`: `POST /api/db/transaction`, which keys on the four transaction methods being present.
 *
 * Schema Diff's migration DDL, plan mode, the agent and MCP, cancel and disconnect, and the object reads are not
 * write paths: none of them sends a write.
 */
export type WritePath = "editor" | "objectEdit" | "maintenance" | "transaction";

/** A named export that keeps a claim: the module path from the repository root and the export's name. */
export type WriteProof = { readonly module: string; readonly symbol: string };

/**
 * One write path's answer. `absent`: the provider has no code on this path that can send a write, and on the
 * editor path it names the structural proof (a closed route table, an encoder with no write function, or a
 * statement policy that refuses every non-read before any request). `gated`: provider code on the server refuses
 * every write on this path while read-only mode holds, naming the mode, before any request. `open`: a write no
 * Studio gate refuses.
 */
export type WritePathReach =
  | { readonly reach: "absent"; readonly proof?: WriteProof }
  | { readonly reach: "gated"; readonly gate: WriteProof }
  | { readonly reach: "open" };

export interface ProviderCapabilities {
  /**
   * The language this engine's statements are written in: what its editor tabs are typed and
   * highlighted as (`src/lib/editor/tab-language.ts`), and the arm the query generators take for a
   * tree click and for "Generate Query" (`src/lib/query-generators.ts`).
   *
   * A CLOSED union, and a member added to it is not neutral: a reader written `=== "json"` sends
   * the new member into its SQL branch, and one written `!== "sql"` sends it into its JSON
   * (MongoDB) branch. So a new member lands with an explicit arm in every reader, or with a test
   * pinning that the branch it falls into is right for it. `"promql"` is the Prometheus provider's
   * (#1085), served from its provider package, which states a `queryDialect` of its own beside it.
   * `"cypher"` is the Neo4j provider's (Neo4j spec 6.5), served from its provider package, which
   * states a `queryDialect` of its own beside it: Cypher is neither JSON nor SQL. Its tabs render in
   * the `graph-cypher` language the package states as data, a tree click writes the bounded Cypher
   * read the package's request functions write, and the count, profiling and code-generation gates
   * refuse it by naming the languages they serve.
   * `"influxql"` is the InfluxDB provider's (InfluxDB spec I12), served from its provider package,
   * which states a `queryDialect` of its own beside it. Its tabs render in the `influxql` language
   * the package states as data, a tree click writes a time-windowed newest-first read, and the count,
   * profiling and code-generation gates refuse it by naming the languages they serve.
   *
   * Published through `src/exports/types.ts`, so widening it breaks a consumer's exhaustive
   * switch over it; that ships with a release note, not a compatibility layer.
   */
  queryLanguage: "sql" | "json" | "promql" | "cypher" | "influxql";
  /**
   * Optional client-side query dialect, declared beside `queryLanguage: "json"`, where it
   * names the grammar the editor text really is: JSON of this product's own schema (Kafka) or a
   * command line (LibreDB, and etcd from its provider package), for which `"json"` means only
   * "not SQL", or by a provider package beside its own language (Prometheus's `promql`); a
   * package's request functions write its tree click and Generate Query. `queryLanguage`
   * says SQL, JSON, PromQL, Cypher or InfluxQL; for a `"json"` provider the query generators otherwise
   * assume MongoDB syntax.
   * A provider sets `queryDialect` to opt its tables into a custom client-side
   * generator (see `query-generators.ts`), and it is checked BEFORE
   * `queryLanguage` everywhere. Left undefined by SQL and MongoDB, so their
   * generation is unchanged; a command-line engine declares its own dialect because it
   * too says `queryLanguage: "json"` while speaking neither MongoDB JSON nor SQL, and the
   * first one silently got MongoDB commands its own driver rejected (#427).
   *
   * Kafka's member (#1088) was the first: its editor text is JSON, a read request of that
   * product's own schema, so it declares `"json"` with this dialect rather than a language of its
   * own. A reader keyed on `"json"` alone treats that text as MongoDB, which is the #427 class, so
   * a member lands with an explicit arm in every reader of either field, or with a test pinning
   * that the branch it falls into is right for its engine. Widening this published union breaks a
   * consumer's exhaustive switch over it, which ships with a release note, as `queryLanguage`'s did, so the
   * member of an engine a provider package now serves stays in it until the one release.
   *
   * `"etcd"` is the etcd provider's (#1089): a subset of etcdctl's command line, the command language its provider
   * package states as data; no arm of Studio's names it.
   *
   * `"milvus"` is the Milvus provider's (vector-family spec 5.7): its editor text is one `POST /v2/vectordb/<route>`
   * line and one JSON body, the closed console its provider package states as data and lowers to typed gRPC calls; no
   * arm of Studio's names it.
   *
   * `"qdrant"` is the Qdrant provider's (vector-family spec 6.4): its editor text is one `METHOD /path` request
   * line and one JSON body, the closed console its provider package states as data and re-serialises from its own
   * parse; no arm of Studio's names it.
   *
   * `"weaviate"` is the Weaviate provider's (#1566 spec 5.1): its editor text is one `METHOD /v1/path` request line
   * and one JSON body in Weaviate's REST shape, the closed console the provider runs over REST or GraphQL as the
   * server's version decides. It landed through one record in each registry and no arm anywhere else, and its provider
   * package now states the console as data.
   *
   * `"oxia"` is the Oxia provider's: one `oxia client` read command per run (O10), the command language its provider
   * package states as data; no arm of Studio's names it.
   *
   * `"s3"` is the S3 provider's: one AWS CLI read command per run, `aws s3 ls`, the `aws s3api` reads its table names,
   * or the package's own `preview`, the command language its provider package states as data; no arm of Studio's
   * names it.
   *
   * `"kubectl"` is the Kubernetes provider's: one statement of a read-only kubectl subset per run, the language its
   * provider package states as data; no arm of Studio's names it.
   *
   * `"firestore"` is the Firestore provider's, served from its provider package: one statement of a read-only subset of
   * the Admin SDK's query chain per run, `db.collection(...)` and the rest of its chain.
   *
   * Those arms are now records keyed by the dialects the bundled declarations state: a dialect a bundled declaration
   * states has its row in `QUERY_DIALECTS` (`src/lib/db/query-dialects.ts`) and `DIALECT_EDITORS`
   * (`src/lib/editor/dialect-editors.ts`) by construction, and does not compile until its row states request templates
   * or Studio holds its generator functions for `DIALECT_GENERATORS` (`src/lib/db/query-generators/index.ts`); every
   * other reader of this field and of `queryLanguage` is held to a closed list by
   * `tests/unit/lib/dialect-reader-allowlist.test.ts`.
   */
  queryDialect?:
    | "libredb"
    | "redis"
    | "kafka"
    | "etcd"
    | "milvus"
    | "qdrant"
    | "weaviate"
    | "oxia"
    | "s3"
    | "mqtt"
    | "firestore"
    | "rabbitmq"
    | "kubectl"
    | "opcua"
    | "mtconnect"
    | "modbus"
    | "netconf"
    | "snmp"
    | "sparkplug";
  supportsExplain: boolean;
  /**
   * Present iff supportsExplain is true (enforced by provider tests).
   * Undefined = no explain support; the UI hides the Explain button and tab.
   */
  explainFormat?: ExplainFormat;
  supportsExternalQueryLimiting: boolean;
  /**
   * The create-table grammar Studio writes for this engine. Absent: no Create Table button, no
   * object-tree "Create <kind>" item, and no import into a new table. Optional for the published-
   * interface reason `maxIdentifierBytes` gives; a provider that declares nothing offers no form
   * rather than one written in another engine's dialect (#648).
   */
  createTable?: CreateTableSpec;
  /**
   * Whether this engine accepts the single-table row update the results grid's
   * inline editor builds — `UPDATE <table> SET <col> = <val> WHERE <pk> = <val>`
   * (`src/hooks/use-inline-editing.ts`). False hides the editing affordance
   * entirely rather than offering a control that can only produce an error
   * (issue #269): ClickHouse spells a row mutation `ALTER TABLE ... UPDATE`,
   * Druid SQL has no row-level DML, and the JSON-language providers have no
   * `UPDATE` statement at all.
   *
   * Optional because this interface is published (`src/exports/types.ts`) and a
   * required field added after the fact stops every external implementer from
   * compiling. Every provider in this repo declares it; the UI gates on
   * `=== true`, so an absent flag reads as unsupported rather than inheriting a
   * permissive default.
   */
  supportsInlineRowEdit?: boolean;
  /**
   * The result columns the inline editor must not write, where the engine accepts the editor's
   * `UPDATE` for other columns but not for these.
   *
   * `type` is a regular expression source matched against the type the result itself declares for
   * the column (`QueryResult.columnTypes`), because that is the only per-column fact a grid holds;
   * a column that declares no type is never matched. `reason` is shown on each such cell, which
   * opens no editor. A string pattern rather than a `RegExp` because capabilities travel to the
   * client as JSON.
   *
   * Db2 is the case: db2-node writes nothing, and reports no error, for a value bound to a CLOB,
   * DBCLOB or BLOB column declared 32768 bytes or longer (K24 in `docs/providers/db2.md`), and a
   * result declares those columns without their length.
   *
   * The engine declaration states it at `safeguards.inlineEditRefusedColumns`, read back to this
   * declaration by the census (docs/providers/CONTRACT.md, clause M-60).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`; absent refuses no
   * column.
   */
  inlineEditRefusedColumns?: { readonly type: string; readonly reason: string };
  /**
   * The result columns this engine's own vocabulary names in a way the masking rules would
   * otherwise read as personal data, where the value is not personal data at all.
   *
   * `column` is a regular expression source matched against the result's column NAME, because
   * the masking rules match on the name too (`detectSensitiveColumnsFromConfig` is handed
   * `fields: string[]` and nothing else) and this engine declares no `columnTypes` to match on.
   * `reason` is shown in the column header where the masked-column lock would have been, so the
   * question "why is this one not masked" is answered where the reader already looks. A string
   * pattern rather than a `RegExp` because capabilities travel to the client as JSON.
   *
   * ANCHOR IT. Measured: an unanchored `address` reaches `ip_address` too, which belongs to the
   * IP rule, so an exemption written for one column of one engine crosses into a second rule.
   * Studio reads it from the engine record's `maskingExemptColumns` grant, its grant against the
   * engine's row of the grant register, never from the
   * provider: its producers of client capabilities answer that grant (`clientCapabilities` and
   * `recordCapabilities`, docs/providers/CONTRACT.md clauses M-54 and M-57), and `tests/unit/db/masking-exemption-guard.test.ts`
   * holds the review rows equal to this declaration and measures the protected names each row reaches.
   * The embedded workspace and the published grid components take it from their embedder instead,
   * as the record's own docblock says, so the record does not bind them.
   *
   * It exempts, it never adds: a column this does not name is masked exactly as before, so no
   * engine can widen what another engine's user sees.
   *
   * The case it was made for: a read answers a column named `address` that is the register
   * number the caller asked for rather than a place, and `builtin-address` stars out the one
   * value the request was about.
   *
   * WHERE THIS BOUNDARY WILL BREAK. The exemption is read, through `splitMaskedColumns`, by the
   * grid, `PivotTable.tsx` and `DataCharts.tsx` from the capabilities `BottomPanel.tsx` hands them,
   * and by `Studio.tsx` for the result rows it hands on. That is enough TODAY only because the two
   * other surfaces that mask do not read it and cannot reach the engines needing it: the Graph
   * tab is offered only for a result holding a graph value (`hasGraphValues`), and the column
   * profiler only where `offersColumnProfiling` is true, which every one of the eighteen
   * JSON dialects declares false. The day a JSON dialect opens profiling, this exemption has to
   * travel to `DataProfiler.tsx` with it, or the same column reads one way in the grid and
   * another in the profiler.
   *
   * An engine declaration requests it at `policy.maskingExemptColumns`, and what Studio answers is
   * its grant of that request (docs/providers/CONTRACT.md, clauses M-54 and M-59).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`; absent exempts
   * no column.
   */
  maskingExemptColumns?: { readonly column: string; readonly reason: string };
  /**
   * Whether this provider can take the rows the Generate Test Data dialog writes
   * (`src/components/TestDataGenerator.tsx`): one multi-row `INSERT INTO ... VALUES` for a
   * SQL engine, one `insertMany` command for a JSON-language engine. False or absent keeps
   * the item out of both row menus (`src/components/object-tree/row-actions.ts` and
   * `src/components/schema-explorer/TableItem.tsx`).
   *
   * It is NOT `supportsInlineRowEdit`, which answers whether the results grid's
   * `UPDATE ... SET` runs. The menus borrowed that flag until #1468, which made the
   * generator unreachable on MongoDB: its collection takes the generator's `insertMany`,
   * and its grid has no `UPDATE` to emit.
   *
   * The per-kind `acceptsRowWrites` still applies on top: `offersTestDataGeneration` in
   * `src/lib/db/object-kinds.ts` conjoins the two, so a view is never offered it on an
   * engine that declares this flag.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every external
   * implementer compiling. Every provider in this repo declares it, and the menus gate on
   * `=== true`, so an absent flag reads as not offered rather than inheriting a permissive
   * default.
   */
  supportsTestDataGeneration?: boolean;
  /**
   * Whether this provider can be asked for the page AFTER the first one — whether
   * `prepareQuery(sql, { limit, offset })` with a positive `offset` really applies it.
   *
   * It is NOT `supportsExternalQueryLimiting`, which answers whether a bound can be
   * injected at all. Elasticsearch declares that one `true` and still throws on any
   * `offset > 0`, because Elasticsearch SQL has no `OFFSET` clause.
   *
   * False hides the Load More control entirely rather than offering one that can only
   * re-fetch page one — issue #269's rule, applied to #816. Measured 2026-09-20 by
   * calling each provider's own `prepareQuery` with `offset: 50`: Cassandra and
   * Elasticsearch throw; MongoDB and Redis pin `offset` to 0 and return the statement
   * untouched; LibreDB inherits `BaseDatabaseProvider.prepareQuery`, which echoes the
   * offset back while applying nothing — the silent case the refusals exist to prevent.
   * The other twelve emit a real offset clause. Pinned as a behaviour, not as a
   * declaration, over the legacy providers until LibreDB, the last, moved into its provider
   * package (#3182); a package's paging is its record's, which Studio writes.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every external
   * implementer compiling. Every provider in this repo declares it, and the UI gates on
   * `=== true`, so an absent flag reads as unsupported rather than inheriting a
   * permissive default.
   */
  supportsResultPagination?: boolean;
  /**
   * Whether the column profiler may be offered for this SQL engine, read by `offersColumnProfiling`.
   *
   * An SQL engine declares false when a profile's full-column scans would bill a warehouse per click and cannot be
   * cancelled; absent keeps the SQL rule. The capabilities Studio composes from a provider package's record write false
   * exactly where the record offers no column profile (`recordCapabilities` in ./client-capabilities).
   * Only `false` is accepted, so the field can withhold the profiler and never grant it to an engine the language
   * rule refuses.
   */
  supportsColumnProfiling?: false;
  /**
   * False where the shared SQL formatter rewrites this engine's valid text: the editor offers no Format for its tabs.
   * Absent: the tab's language decides, as before.
   * Only `false` is accepted, so the field can withhold Format and never grant it to a language without a formatter.
   */
  supportsSqlFormat?: false;
  /**
   * False where the connection's session offers no object tree (`objects.tree`): Studio reads none of its objects, and
   * the schema explorer and the object list say the engine lists no objects (`offersObjectTree`), as the sidebar does
   * unless the session offers a key scan (`keyScan`), whose Keys panel is then the whole sidebar. Absent:
   * the tree is offered, as every legacy provider's session offers it through the legacy bridge. Written by
   * `recordCapabilities` (src/lib/db/client-capabilities.ts) for a provider package's engine from its session's declared
   * calls; a provider never writes it.
   * Only `false` is accepted, so the field can withhold the tree and never grant it to an engine whose session lacks it.
   */
  supportsObjectTree?: false;
  /**
   * Whether THIS PROVIDER implements the interactive transaction session that
   * `POST /api/db/transaction` drives — `beginTransaction()` / `commitTransaction()`
   * / `rollbackTransaction()` over one held connection. It is a statement about the
   * provider's surface, not about whether the engine has a transaction concept
   * somewhere: SQLite has `BEGIN`, and this provider still declares `false`, because
   * it holds no session for one and the route refuses the call.
   *
   * It exists because the route's own gate is the session's offer of `console.transaction`,
   * which for a legacy provider's bridged session is `isTransactionProvider(provider)`, a
   * runtime shape check no client can read. `Studio.tsx` therefore supplied
   * BEGIN/COMMIT/ROLLBACK — and SANDBOX, which auto-rolls-back through the same
   * route — on every connection. Measured 2026-08-19 on OpenSearch: HTTP 400,
   * "Transaction control is not supported for this database type", for both `begin`
   * and `rollback`. Elasticsearch, Druid, Couchbase, MongoDB, Redis, Trino,
   * Cassandra, SQLite and LibreDB were all in that position.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every
   * external implementer compiling. Every provider in this repo declares it, and the
   * UI gates on `=== true`, so an absent flag — and an unresolved `metadata` — reads
   * as no transactions rather than inheriting a permissive default.
   *
   * For a provider package's engine, `/api/db/provider-meta` answers it from the session's declared
   * `console.transaction` call (`recordCapabilities` in `src/lib/db/client-capabilities.ts`).
   */
  supportsTransactions?: boolean;
  /**
   * Whether `POST /api/db/cancel` can reach a running statement on this provider: whether it
   * implements `cancelQuery(queryId)`. The route answers 400 "Query cancellation is not
   * supported for this database type" everywhere else, and the editor used to offer Cancel
   * there anyway and report it as done (#1364): measured on SQLite, ClickHouse and libSQL, the
   * statement kept running and the toast said "Query Cancelled".
   *
   * Never read from a provider's own declaration: `/api/db/provider-meta` stamps it, over any
   * value a provider declares, from the same shape check the cancel route and the query route
   * make (`supportsQueryCancel` in `src/lib/db/query-cancel.ts`), so the declaration and the
   * route cannot disagree, which a second, hand-written declaration of the same fact would
   * allow. For a provider package's engine it answers it from the session's declared
   * `console.cancel` call (`recordCapabilities` in `src/lib/db/client-capabilities.ts`), the
   * offer the cancel route checks, before the editor's session is open, and from that open
   * session's own calls once it is (`sessionRunControls` in the same file).
   *
   * It says the provider CAN ask; whether one cancel worked is the route's `cancelled`
   * answer, because a provider's engine can still refuse (a PostgreSQL-wire engine that does
   * not honour `pg_cancel_backend`, a statement that ended first).
   *
   * Optional, and the UI reads it only on `=== false`: an embedded host declares its own
   * capabilities and runs its own queries, so an absent flag keeps the control it had. Where
   * it is false the control reads "Stop waiting": it ends the editor's wait and says the
   * statement keeps running on the server.
   */
  supportsQueryCancel?: boolean;
  /**
   * The engine runs a statement on the Studio server's own JavaScript thread, synchronously,
   * so while one runs the server answers no other request: SQLite, whose `node:sqlite` and
   * `bun:sqlite` drivers are both synchronous (#1364; measured 2026-10-03, `/api/health`
   * answered after 69.7 s during one statement).
   *
   * Declared by the provider, unlike `supportsQueryCancel`: it is a property of the driver,
   * and nothing on the provider's surface shows it.
   * A provider package's session states it in the answer of its open (the refinement's
   * `runsStatements`), answered once the editor's session is open (`sessionRunControls` in
   * `src/lib/db/client-capabilities.ts`). It is why the editor disables its
   * Cancel control there instead of offering "Stop waiting": with the server blocked,
   * nothing else the user could do next would be answered before the statement ends.
   */
  blocksServerWhileRunning?: boolean;
  /**
   * The statements that can END the transaction they run inside on this engine, beyond the
   * `COMMIT` / `ROLLBACK` / `ABORT` every engine has: the ones it COMMITS IMPLICITLY (MySQL
   * and Oracle DDL), a dialect's own synonym for COMMIT (PostgreSQL's `END`), or code that
   * may commit and that the provider cannot check afterwards (an Oracle PL/SQL block). Each
   * entry is a sequence of leading words, upper-cased and space-separated (`"CREATE"`,
   * `"PREPARE TRANSACTION"`), matched against the statement's operative keyword and the words
   * right after it. A ROLLBACK after such a statement answers success and can undo nothing,
   * neither the statement nor anything the transaction ran before it.
   *
   * It exists because SANDBOX promises a rollback. Measured 2026-10-04 on MySQL 26.7.0:
   * `START TRANSACTION`, `INSERT`, `CREATE TABLE`, `ROLLBACK` left both the table and the
   * row, and the OK packet of the CREATE already carried `SERVER_STATUS_IN_TRANS` cleared
   * (16387 after the START, 3 after the INSERT, 16386 after the CREATE). The UI said
   * "Changes auto-rolled back. No data was modified." So SANDBOX refuses a statement
   * these entries name before anything is sent, rather than running it and reporting
   * afterwards that the data changed.
   *
   * A declaration and not a measurement, because the harm happens on the server before
   * any answer could be read. The providers that can read the server's own transaction
   * state after a statement also do (`queryInTransaction` ends the held session when the
   * server says the transaction is gone, and the transaction route reports
   * `inTransaction: false`), which covers a statement this list does not name. Absent
   * means nothing beyond the universal three, or no transactions at all. A provider package
   * states it as its manifest's `editor.implicitCommit.statements` (`recordCapabilities`).
   */
  implicitCommitStatements?: readonly string[];
  /**
   * Word sequences that an `implicitCommitStatements` entry would match and that do NOT end
   * the transaction, in the same form: Oracle's `ALTER SESSION` and `ALTER SYSTEM` are
   * session and system control rather than DDL, and MySQL's `CREATE TEMPORARY TABLE` does
   * not commit. Only read together with that list.
   */
  implicitCommitExceptions?: readonly string[];
  /**
   * Whether this engine has foreign keys to declare at all — not whether any
   * particular schema declares one, and not whether the current role can see them.
   *
   * It exists because an empty foreign-key list means two different things
   * and the reader cannot tell them apart. On PostgreSQL an empty list means this
   * schema declares none, or that the role this connection reads with cannot see the
   * ones it declares — an empty read cannot tell those two apart, which is why the
   * agent's relations block reports neither of them as fact; on an engine that declares
   * this `false`, such as MongoDB or Kafka, it means the engine has no such constraint in
   * its model, so no reading of any kind could ever return one. A consumer that hedges
   * between "the schema is like that" and "the application enforces them" is wrong in BOTH
   * branches on every such engine, and #414 hit that when grounding reached the six that
   * declared it first: MongoDB, Redis, LibreDB, Druid, ClickHouse and Couchbase. Reading
   * `connection.type` at the consumer was the alternative and is forbidden by `CLAUDE.md`:
   * engine behaviour is declared by the provider that has it.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every
   * external implementer compiling. Consumers therefore gate on `=== false`, so an
   * absent flag reads as "this engine may declare foreign keys" — the weaker claim,
   * which keeps the existing hedge rather than asserting an absence nobody declared.
   */
  declaresForeignKeys?: boolean;
  /**
   * Whether this provider's relation-shaped rows are objects the engine holds, or
   * groupings this server derived from a bounded scan of what it found.
   *
   * True on the engines whose rows are key-prefix groups, among them Redis, LibreDB
   * and etcd. None of them has a schema to read, and on Redis and LibreDB
   * the walk scans a bounded slice of the keyspace — 1000 keys on Redis, 10000 on
   * LibreDB — and collapses the real key names it found into one row per common
   * prefix. So a row named `user:*` is not a key, was never named by anybody, and no
   * command can be given it; and the set of rows is what that one scan happened to
   * reach rather than everything the database holds.
   *
   * It exists because a consumer cannot tell the two apart from the inventory itself,
   * and #414 measured what that costs: plan mode, grounded on a seeded Redis with 17
   * real prefixes, drafted `KEYS user:*` and `ZCARD user:*` against rows it had been
   * handed under the word "table". Both name a key that does not exist. The model was
   * not wrong to treat them as addressable — nothing it was shown said they were not,
   * and only this server knows, because the grouping is this server's own.
   *
   * Optional for the same published-interface reason as `declaresForeignKeys`
   * (`src/exports/types.ts`): a required field added after the fact stops every
   * external implementer compiling. Consumers therefore gate on `=== true`, so an
   * absent flag reads as "these rows are real objects" — the ordinary case, and the
   * one every SQL engine and every document engine is in. Reading `connection.type` at
   * the consumer was the alternative and is forbidden by `CLAUDE.md` for the reason
   * for the reason the engines that answer true demonstrate: they are not the ones a
   * reader would guess, and the next one would be added to a provider and forgotten here.
   */
  tablesAreDerivedGroupings?: boolean;
  /**
   * True when a bare table name resolves nowhere unless the connection names a default container, so a completion
   * must insert the container too even when no default is known. BigQuery: a table is addressed `dataset.table`, and
   * with no default dataset a bare name is an error. Absent means a bare name may resolve, which keeps the editor's
   * rule: qualify only outside a KNOWN default container.
   */
  tablesNeedContainer?: boolean;
  /**
   * True when the engine admits exactly ONE open handle per database FILE, because
   * opening the file takes an exclusive lock: a second open of a file this process
   * already holds does not return a second handle, it throws.
   *
   * `libredb` declared it while a legacy provider served it, and its provider package's grant states it now; its
   * package keeps one writer per file in its own handle registry. `lib.open({ path })` takes an
   * exclusive `<path>.lock` sidecar and a second open of the same path throws
   * `LibreDbError` with `code: "LOCKED"` - measured 2026-08-25 against
   * `@libredb/libredb` 0.2.2, in one process. SQLite is the engine a reader would
   * expect beside it and does NOT belong: measured the same day on `bun:sqlite`, a
   * second `new Database(path, { readwrite: true })` on a WAL file this process
   * already holds both opens and writes, because SQLite takes its file locks per
   * transaction rather than at open.
   *
   * It exists because three code paths open a SECOND handle on a file the connection's
   * own cached provider is already holding, and on this engine the lock defeated every
   * one of them every time (#498): `POST /api/db/test-connection`
   * reported the lock as a failed connection test - which made the built-in LibreDB
   * sample impossible to EDIT, because the dialog tests before it saves;
   * `acquireExecutionProfileProvider` lost every agent grounding read on the
   * connection to it, silently, since a `ConnectionError` becomes an unavailable
   * capture rather than a failure; and `POST /api/db/schema-snapshot` answered 503, so
   * the Schema Diff tab could not snapshot a schema the sidebar was listing.
   * `findOpenSingleWriterProvider` (`factory.ts`) now hands all three the handle that
   * is already open, keyed by the RESOLVED FILE PATH rather than the connection id: the
   * second opener is usually a different connection record pointing at the same file.
   *
   * Studio never reads this declaration where it decides: the provider cache key and the
   * single-writer borrow read the engine record's `grants.singleWriterFile`, Studio's grant of the
   * claim against the engine's row of the grant register, which
   * `tests/unit/db/compatibility.test.ts` holds equal to
   * this declaration for every shipped type-id (docs/providers/CONTRACT.md, clauses M-54 and
   * M-57). Absent reads as "this engine serves as many handles as we open", the ordinary case,
   * and the one every client-server engine is in.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every
   * external implementer compiling.
   */
  singleWriterFile?: boolean;
  /**
   * What this provider can write, per write path: whether each Studio route that can change the engine has no code
   * here that sends a write (`absent`), is refused by a named gate while read-only mode holds (`gated`), or sends
   * writes no Studio gate refuses (`open`). `summarizeWriteReach` in `src/lib/db/write-reach.ts` folds it into one
   * value, and `tests/unit/db/write-reach-capability.test.ts` holds Studio's review row of each shipped engine's write
   * reach equal to that value for every shipped type-id.
   *
   * A frozen module constant of static strings, never built from the connection: `GET /api/db/provider-meta` sends
   * the capabilities to the browser, so nothing a connection supplies may reach this field.
   *
   * A read-only mode a provider ignores would be a promise nobody keeps: the connection would be listed as read-only
   * and send its writes (#1089). So `readOnly: true` is accepted only where the summary is not `open`, and refused
   * everywhere else: by `assertReadOnlyHonoured` in `src/lib/db/open-check.ts`, which reads the engine record's
   * `grants.readOnlyEnforced`, by the seed schema, which reads the engine record's `grants.writeReach`, and by the
   * connection form, which reads the engine's catalog entry's `grants.writeReach`, each before a provider exists; all
   * are derived in `src/lib/db/claim-grants.ts` from Studio's grant of the engine's write reach.
   * `tests/unit/db/read-only-enforced-capability.test.ts` holds each legacy engine's `readOnlyEnforced` grant equal to
   * this declaration's summary as well.
   *
   * Absent means open on every path; every provider whose reach is not open declares all four paths. Optional for the
   * same published-interface reason as `supportsInlineRowEdit` (`src/exports/types.ts`): a required field added after
   * the fact stops every external implementer compiling.
   *
   * The engine declaration states it at `safeguards.writePaths`, every path open where it is absent, read back to this
   * declaration by the census (docs/providers/CONTRACT.md, clauses M-60 and M-61).
   */
  readonly writeReach?: Readonly<Record<WritePath, WritePathReach>>;
  /**
   * How this engine takes the agent's own credential, one of the `AgentCredentialForm` forms; absent is the
   * user-and-password form. Studio never reads this declaration where it decides: every agent acquisition
   * (`acquireExecutionProfileProvider` in `src/lib/db/factory.ts`) reads the engine record's
   * `grants.agentCredentialForm`, Studio's grant of the claim against the engine's row of the grant register, and
   * refuses a credential in a shape the form does not take before the provider connects (docs/providers/CONTRACT.md,
   * clauses M-54 and M-57).
   * `tests/unit/db/agent-credential-capability.test.ts` holds that record equal to this declaration for every shipped
   * type-id. An engine declaration requests it at `policy.agentCredentialForm`, each shipped engine's request the
   * record's row, `pair` for the user-and-password form (clause M-58).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`.
   */
  readonly agentCredential?: AgentCredentialForm;
  /**
   * The object kinds whose names this provider masks in `queryReadOnly` output, the agent's read path, by kind id.
   * Absent: it masks none. A kind declared `machineNames: "withheld"` keeps that promise on a provider with
   * `queryReadOnly` only when it is listed here, which the legacy fleet's source census held until LibreDB, the last
   * legacy engine, moved into its provider package (#3182); the masking itself is the provider's own, proved by its
   * redaction test. Kubernetes declares `["secrets"]`.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`.
   */
  readonly machineRedaction?: { readonly maskedNameKinds: readonly string[] };
  /**
   * The metadata-only answer mode of `queryReadOnly`, the agent's read path, for a store whose answers carry stored
   * values (objects, vectors, payloads, message bodies) that no machine surface may pass on: per metadata operation the
   * provider permits, the typed output projection its answer is built from, column by column, each a name, a count
   * or a flag. Every other operation is refused before anything is sent. Absent: the provider answers as it reads.
   * The projection helpers are provider-neutral, in `packages/provider-sdk/src/calls/metadata-only.ts`, which derives
   * this declaration from the provider's projections, so the two cannot differ. Separate from `machineRedaction`, which
   * masks names and neither names nor withholds a value. The engine declaration states it at `safeguards.metadataOnly`,
   * read back to this declaration by the census (docs/providers/CONTRACT.md, clause M-60).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`.
   */
  readonly metadataOnly?: MetadataOnlyDeclaration;
  /**
   * True when this engine's provider reads `ProviderExecutionContext.allowExternalFileAccess` and
   * opens its editor handle under that file-access posture: `false` closes every statement-level file
   * and network route outside the handle's private temp directory and its database's own file names
   * while the database stays writable, `true` keeps the full reach (the non-admin DuckDB file-access change; DuckDB
   * and SQLite read it in their provider packages since their moves, and no legacy provider declares it).
   *
   * It is what tells `src/lib/db` that an editor handle of this engine must be split by posture: the
   * writable cache key carries the deny posture as a segment, and the single-writer borrow lends a
   * handle only to a caller of its own posture. Both read the engine record's `grants.readsFileAccessPosture`,
   * Studio's grant of `policy.readsFileAccessPosture` (the cache key through `servedEngineRecord`),
   * rather than this field, because each decides before a provider exists (the cache key is computed
   * to find or open one), and `tests/unit/db/reads-file-access-posture-capability.test.ts` holds each
   * shipped engine's legacy register row equal to this declaration, so the two cannot drift and no
   * `connection.type` branch is needed in `src/lib/db` (forbidden by `CLAUDE.md`).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`: a required field added
   * after the fact stops every external implementer compiling. Only the literal `true` is declared, so
   * an absent flag reads as "this engine has no file-access posture", the answer for every legacy engine.
   */
  readonly readsFileAccessPosture?: true;
  /**
   * True when a request to this connection can resume compute the engine bills for: a suspended
   * Databend Cloud warehouse wakes on any statement and is charged until it suspends again.
   *
   * Studio then sends the connection no background request of its own, since each one would keep
   * the compute awake: no connection pulse (the header shows "not checked") and no admin fleet
   * health check (the row answers `not-checked`). The monitoring auto-refresh toggle carries a
   * sentence saying each refresh keeps the billed compute running; auto-refresh stays off until the
   * user starts it, as it does for every provider, and then polls on its timer. A request the user
   * makes still runs and still resumes the compute.
   * Read from an unconnected provider, so the declaration answers before any connect. A provider package states it as
   * data instead, its manifest's `connection.billedCompute`, which `recordResumesBilledCompute`
   * (src/lib/db/client-capabilities.ts) reads for each connection, since the answer is the connection's
   * (docs/providers/CONTRACT.md, clause M-63).
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`: a required field added
   * after the fact stops every external implementer compiling. Only the literal `true` is declared,
   * so an absent flag reads as "a request costs nothing to send", the answer for every engine whose
   * compute is not suspended and billed per resume.
   */
  readonly resumesBilledCompute?: true;
  supportsMaintenance: boolean;
  maintenanceOperations: MaintenanceOperation[];
  /**
   * Per-operation targeting for the operations above, keyed by `MaintenanceOperation`.
   *
   * Optional for the published-interface reason `supportsInlineRowEdit` records
   * (`src/exports/types.ts`): a required field added after the fact stops every
   * external implementer compiling. Absent means "gate on `maintenanceOperations`
   * alone", which is what both maintenance surfaces did before #U9 - so an
   * implementation that declares nothing here behaves exactly as it did.
   */
  maintenanceOperationSpecs?: Partial<Record<MaintenanceOperation, MaintenanceOperationSpec>>;
  supportsConnectionString: boolean;
  defaultPort: number | null;
  /**
   * How this engine quotes an identifier in what the query generators write, where it is not the default.
   *
   * The generators answer in this order: a query language that spells names its own way, this declaration, the
   * engine's own quoting from the SQL generator forms its catalog entry states, and the default, under which an
   * unquoted name folds to lower case.
   * Elasticsearch and OpenSearch share one provider package and disagree about the quote character, which is why its
   * manifest states it per engine (`sqlStatements.identifierQuoting`): on OpenSearch 3.8.0 a double-quoted identifier is a STRING LITERAL, so
   * `SELECT customer FROM probe_orders WHERE "customer" = 'acme'` answers HTTP 200 with `total: 0`, a generated query
   * silently returning no rows instead of failing; backticks return the row.
   *
   * Absent means the engine's row under its type id, or the default where it has none; the declared `defaultPort` is
   * not read.
   *
   * `"double"` and `"backtick"` quote only a name that would not round-trip bare;
   * `"double-always"` quotes every name. InfluxDB 3 declares it: its read policy
   * refuses a bare `$`, which the `"double"` rule lets through, so a generated Count
   * of a table named `a$b` was refused by Studio itself.
   *
   * `"backtick-always"` puts a backtick around every name, doubling one inside. Databend
   * declares it: it folds an unquoted name to lower case, so a bare `MyTable` would name
   * `mytable`, and a backtick quotes an identifier in every one of its `sql_dialect`s.
   */
  identifierQuoting?: "double" | "backtick" | "double-always" | "backtick-always";
  /**
   * The longest identifier, in UTF-8 bytes, this engine keeps whole, declared only by an engine
   * that SHORTENS a longer one instead of refusing it (#1435).
   *
   * PostgreSQL truncates an identifier to NAMEDATALEN-1 bytes, 63 by default, and says so only
   * in a NOTICE, so a Create Table name one byte longer lands under a name nobody typed. The
   * form reads this and refuses such a name under its field. An engine that refuses an
   * over-long name with an error of its own declares nothing: that error already reaches the
   * user through the normal execute path.
   *
   * Absent means no client-side limit. Optional for the same published-interface reason as
   * `supportsInlineRowEdit` (`src/exports/types.ts`): a required field added after the fact
   * stops every external implementer compiling.
   */
  maxIdentifierBytes?: number;
  /**
   * Whether a statement this product runs may end with `;`.
   *
   * Absent means it may, which is every engine that shipped before #424 Phase 1 and
   * is what `src/lib/query-generators.ts` has always emitted. `"none"` says the
   * terminator is not in the grammar at all.
   *
   * Measured 2026-08-19 on Elasticsearch 9.1.4: the generator's own
   * `SELECT * FROM orders LIMIT 50;` - the query behind "Select Top 50 Documents",
   * the first thing a user clicks on an index - answered `parsing_exception`,
   * "line 1:30: extraneous input ';' expecting <EOF>". The same shape without the
   * `;` returns the rows. OpenSearch 3.8.0 accepts both spellings, so the two
   * products need no separate answer: omitting it runs everywhere, and declaring it
   * here keeps `query-generators.ts` from having to know which engine it is
   * generating for.
   *
   * Oracle is the second product that declares it, and for a different reason worth
   * keeping apart: `;` is a SQL*Plus convention rather than Oracle SQL, and node-oracledb
   * sends one statement with no terminator in it. Measured on Oracle AI Database 26ai Free
   * on 2026-09-12 by clicking a table in the object browser -
   * `SELECT * FROM app_customers FETCH FIRST 50 ROWS ONLY;` answers ORA-00933 "SQL command
   * not properly ended" and the same statement without the `;` returns the rows (#789).
   *
   * It bounds the generators, and it also tells the editor to read a one-statement
   * SELECTION through the statement splitter, which drops its trailing `;` (#1414; a T-SQL
   * `MERGE` keeps it, `script.terminatedStatements`): a
   * selection is otherwise sent exactly as selected, and a selected line ending in `;`
   * answered that same `extraneous input ';'` on Elasticsearch 9.5.3. With the caret
   * in a statement the editor reads it through the splitter on every engine, so that
   * path does not consult this field. The raw API passes text through untouched.
   */
  statementTerminator?: "none";
  /**
   * Whether the grammar takes a constant predicate such as `WHERE 1=1` (#1410).
   *
   * Absent means it does, which is every SQL engine the generators served before #1410: "Generate
   * Query" writes `WHERE 1=1` as a place to type a filter. `false` says the grammar has no such
   * predicate, so the generator writes no WHERE clause at all. Measured on Cassandra 5.0.9 and
   * ScyllaDB 2026.3.2: `SELECT ... FROM shop.customers WHERE 1=1 LIMIT 100;` answers "line 24:6 no
   * viable alternative at input '1'", because a CQL predicate names a column. A package states it as
   * its SQL statement facts' `constantPredicate` (`sqlStatementMembers` in
   * src/lib/db/client-capabilities.ts), read by `generateSelectQuery`, never by a type-id.
   */
  supportsConstantPredicate?: boolean;
  /**
   * Whether one INSERT may carry several rows in its VALUES list (#1410).
   *
   * Absent means it may: the import builder writes up to 100 rows per INSERT and the Test Data
   * Generator one INSERT for all its rows. `false` says an INSERT takes exactly one row, so both write
   * one statement per row. Measured on Cassandra
   * 5.0.9: `INSERT INTO shop.e2e_t (id, v, n) VALUES (10, 'on', 100), (11, 'x', 110);` answers
   * "line 3:17 mismatched input ',' expecting EOF" and inserts nothing. A package states it as its
   * SQL statement facts' `multiRowInsert` (`sqlStatementMembers` in src/lib/db/client-capabilities.ts),
   * read by the import builder and the Test Data Generator, never by a type-id.
   */
  supportsMultiRowInsert?: boolean;
  /**
   * The count Generate Count Query writes, for an SQL engine whose count is not `COUNT(*)`.
   *
   * Absent means `COUNT(*)`. An engine whose `COUNT(*)` answers a 32-bit int, which overflows past 2,147,483,647 rows,
   * states its 64-bit count, such as `COUNT_BIG(*)`. A package states it as its SQL statement facts' `countExpression`
   * (`sqlStatementMembers` in src/lib/db/client-capabilities.ts), read by `generateCountQuery`, never by a type-id.
   */
  countExpression?: string;
  /**
   * How a preview reads each column, for an engine whose driver misreads some column types
   * when they are selected as they are (#786).
   *
   * Absent means a preview is `SELECT *`, which is every engine today. Present, the object
   * browser's preview names every column and reads each through the first rule whose `type`
   * matches its declared type, so a column the driver would misread arrives as text it reads
   * correctly, and a column it cannot read at all is left out and named in a comment above the
   * statement. A preview whose column list is not loaded yet still reads `SELECT *`, under the
   * `unprojectedNote` comment, because no list exists to project.
   */
  previewProjection?: PreviewProjection;
  /**
   * A preview that reads a recent window, newest first (InfluxDB spec 6.6, I20), for an engine
   * where an unwindowed `SELECT *` reads the oldest rows first or past a file limit.
   *
   * Absent means a preview is the engine's usual `SELECT *`. Present, the SQL arms of the
   * generators write `WHERE <column> >= <since> ORDER BY <column> DESC` under the `note`
   * comment, with no `LIMIT` in the text: the preview cap travels as the `limit` execution
   * option, so the limiter appends it and Load More pages. Generate Query adds the `examples`
   * as comment lines. Count and Profile stay unwindowed. Read by the generators, never by a
   * type-id.
   */
  previewTimeWindow?: PreviewTimeWindow;
  /**
   * Where Generate Query's starter SELECT bounds its rows, for an SQL engine whose grammar takes no `LIMIT` clause.
   *
   * Absent means after the WHERE, as `LIMIT 100`, which every SQL engine the shared form served wrote. `"top"` writes
   * the bound at the head, `SELECT TOP 100`, and no `LIMIT`. `"fetch-first"` writes the bound after the WHERE in the
   * standard's words, `FETCH FIRST 100 ROWS ONLY`, and no `LIMIT`. Composed from a package's SQL statement facts
   * (`sqlStatements.selectRowBound`, `sqlStatementMembers` in src/lib/db/client-capabilities.ts) and read by
   * `generateSelectQuery`, never by a type-id.
   */
  selectRowBound?: "top" | "fetch-first";
  /**
   * The container levels this engine nests its objects in, outermost first (#789).
   *
   * Absent or empty means the engine has none, and that is a claim about the engine
   * rather than a gap in the declaration: SQLite, libSQL, Elasticsearch, OpenSearch,
   * Prometheus, Kafka and LibreDB address every object by a bare name, so the tree draws
   * objects directly under the connection. One level is a database, a keyspace or a
   * bucket; two is a catalog plus a schema. The per-engine inventory each provider
   * declares from is on the epic, issue #789.
   *
   * Read it through `containerDepth()` in `src/lib/db/object-kinds.ts` and never by
   * length here, so the empty and the absent cases cannot be answered differently by
   * two callers.
   *
   * Optional for the same published-interface reason as `supportsInlineRowEdit`
   * (`src/exports/types.ts`): a required field added after the fact stops every external
   * implementer compiling.
   */
  containerLevels?: ContainerLevels;
  /**
   * The schema-level segment of this engine's container and object paths is the engine's own spelling of a possibly
   * multi-part name, already quoted where it needs quoting; absent: every segment is a raw name.
   *
   * `quoteObjectPath` reads that segment as parts joined by dots, each bare or quoted with the character
   * `identifierQuoting` declares (that character doubled inside), so a declaration needs `identifierQuoting` beside it.
   * That reading applies only when a segment follows the schema level, so the last segment is always the object's own
   * name, and a container path passed alone keeps its schema segment as one name. Editor completion writes and matches
   * a qualified name by the same reading (`containerSpellingOf`).
   * Apache Spark declares it: a namespace of a catalog such as Iceberg's can hold several parts, and the tree shows it
   * as Spark spells it.
   */
  containerNameSpelling?: "engine";
  /**
   * Which container paths this engine accepts as an ADDRESS, beside `containerLevels` (#1147).
   *
   * `exact` accepts only the declared depth: every declared level is named, or the path is
   * refused. `prefixes` accepts every depth from one level up to the declared one, because on
   * those engines a container named by its outer levels alone is a real address: a catalog with no
   * schema on Trino, a database with no schema on SQL Server and DuckDB, a bucket with no scope on
   * Couchbase. Both refuse a path longer than the declaration.
   *
   * Absent reads as `exact`, the conservative answer. Read as `prefixes`, a provider that forgot
   * the field would let a partial path reach a read that binds its segments by position, and
   * `undefined` bound where a segment belongs answers an empty folder that looks exactly like a
   * container holding nothing.
   *
   * Read it through `acceptedContainerShapes()` in `src/lib/db/object-kinds.ts` and never
   * directly, so the provider's own refusal (`assertContainerPathShape`) and the HTTP object routes
   * in `src/lib/api/object-route.ts` apply one rule to one declaration. It governs an address, the
   * `container` a count or a listing names; the `parent` a container listing starts from is a tree
   * cursor and keeps the depth ceiling on every engine.
   * The legacy bridge's projection (`declaredObjectModel` in `src/lib/provider-host/legacy-object-model.ts`) copies it
   * into the declaration's form, absent written as `exact`, and decides nothing on it.
   *
   * Optional for the same published-interface reason as `containerLevels` (`src/exports/types.ts`):
   * a required field added after the fact stops every external implementer compiling.
   */
  containerPathShapes?: "exact" | "prefixes";
  /**
   * The connection reaches a whole server and names no catalog (#1530): each request runs in the
   * catalog the caller picks through `forCatalog()`. Absent means requests run where it points.
   *
   * Studio honours it only where the engine record's `serverLevelAtCatalogChoice` grant holds and the
   * connection names no database and no connection string (`catalogChoice` in
   * `src/lib/db/catalog-scope.ts`, docs/providers/CONTRACT.md clause M-57), and elsewhere refuses a
   * caller's catalog by name; `assertNotWholeServer` reads it as declared.
   */
  catalogSessions?: true;
  /**
   * Every object kind this engine has, each declared in full by the provider that has
   * it (#789).
   *
   * Absent means no object kind is declared, so the tree stays empty for this engine
   * rather than falling back to a table-shaped default. The permissive default is wrong
   * here for the reason the flat model was replaced: it would claim a concept on an
   * engine nobody asked: Druid has no view, no materialized view, no routine and no
   * trigger, Cassandra has no view, and MySQL has never had a materialized view. The
   * per-engine inventory behind those absences is on issue #789.
   *
   * A kind that is absent from this list is a different fact from a kind that is
   * declared and holds nothing, which is what `KindCount` carries. Read this through
   * `declaredKinds()` in `src/lib/db/object-kinds.ts`, and walk it through
   * `enumerableKinds()` there, which leaves out a kind only the Keys panel enumerates
   * (`ObjectKindSpec.enumeratedBy`, #1089 3.4).
   *
   * Optional for the same published-interface reason as `containerLevels` above.
   *
   * WHAT AN EMPTY DECLARATION COSTS, said here because the type is what an external
   * implementer of this interface reads. Since the flat schema reading was deleted, this
   * list is the ONLY thing that grounds a database: a provider declaring no kind draws no
   * folder in the object browser, and its agent runs are ungrounded. That is refused
   * LOUDLY rather than silently - `readObjectInventoryForGrounding()` answers
   * `unsupported` before it spends a statement, and the run is told
   * "the provider declares no object kinds, so there is nothing to list" as a
   * `CATALOG_READ_REFUSED` capture - so a run is never handed an empty inventory as
   * though it were an empty database. It is deliberately not a construction-time throw:
   * every shipped type id declares kinds, so the shape is
   * unreachable here, and refusing to CONNECT over it would take a connection away from
   * an implementer whose query editor works perfectly well while their catalog reading is
   * still being written (#789).
   */
  objectKinds?: readonly ObjectKindSpec[];
  /**
   * Present iff this engine can page a resumable key-space walk. See `KeyScanCapability`.
   *
   * OPTIONAL BECAUSE THIS INTERFACE IS PUBLISHED. A required field added after the fact stops
   * every external implementer from compiling — the same reason `supportsInlineRowEdit` is
   * optional. Absent reads as "no such walk", which is the honest answer for the other sixteen
   * shipped type ids: they enumerate what they hold from a catalog, so there is nothing to page.
   *
   * Present IMPLIES `scanKeysPage` is implemented, and a provider test enforces that pair the
   * way it already enforces `explainFormat` against `supportsExplain`. A declaration with no
   * reader behind it would draw a panel whose every gesture fails.
   */
  keyScan?: KeyScanCapability;
  /**
   * Which containers the agent's grounding walk reads.
   *
   * Absent: every container, as before. `{ mode: "session-default" }`: the one container `listContainers` marks
   * `isSessionDefault` at the deepest level, plus each container `alsoWalk` names by its full path. The walk counts
   * the containers it left out and the inventory says so as `AgentInventory.unreadContainers`, so a model is never
   * handed one container as the whole database. It is for an engine whose container count makes a whole walk cost
   * hundreds of reads.
   *
   * `whenNoDefault`, where the deepest level marks no session default: `{ walk: "parent-default-children" }` reads
   * the children of the one container the level above marks `isSessionDefault`, in the walk's order, minus each
   * child whose name `skip` holds, within the walk's own limits and timer. Absent, or with no single parent default,
   * no container is read beyond `alsoWalk`, as before. It is for an engine whose session has a catalog and no schema
   * when only the catalog is configured.
   *
   * `{ mode: "none" }`: no container: every open whose policy is read-only answers no container and no object, so the
   * agent's grounding reads nothing and the run is ungrounded; it states no `alsoWalk` and no `whenNoDefault`.
   *
   * Optional for the same published-interface reason as `containerLevels`.
   */
  agentWalkScope?: {
    readonly mode: "session-default" | "none";
    readonly alsoWalk?: readonly (readonly string[])[];
    readonly whenNoDefault?: {
      readonly walk: "parent-default-children";
      readonly skip?: readonly string[];
    };
  };
  /**
   * Which containers a Schema Diff reads.
   *
   * Absent: every container the connection reaches, as before (a server-level connection is still read one database
   * at a time). `"agent-walk"`: the containers `agentWalkScope` names, listed one level at a time from the top, and a
   * connection that names none is refused in a sentence rather than read whole. Ignored without `agentWalkScope`.
   * `"session-container"` (#1791): a one-level engine whose connection names its container, MySQL's Database. A diff
   * reads the container the server says the session is in, and the Diff tab offers a picker over the others with
   * "Whole connection" kept as an explicit choice. A connection the server places in no container reads whole, as
   * before. Needs no `agentWalkScope`.
   *
   * It is for an engine whose connection fields name the session's containers, so the walk's default is the
   * connection's own choice: Snowflake's Database and Schema, without which a diff read every database the role sees.
   * An engine whose walk default is only a container the server happens to hold leaves it absent: RabbitMQ marks `/`
   * when the broker has it, and its form names no virtual host, so a narrowed diff would miss every other virtual
   * host and advise setting a field that does not exist.
   *
   * Optional for the same published-interface reason as `containerLevels`.
   */
  schemaDiffScope?: "agent-walk" | "session-container";
  /**
   * The row actions this engine offers on objects of named kinds, in menu order. See `KindRowAction`.
   *
   * Absent: no row offers one, which is every engine declared before this field existed. Read through
   * `rowActionsForKind()` in `src/lib/db/object-kinds.ts`. Present implies the engine's query dialect
   * writes each one through `DialectGenerators.rowAction`.
   */
  rowActions?: readonly KindRowAction[];
  /**
   * This engine's containers answer `Container.kinds`, the kinds each one holds.
   *
   * Read by the inventory route for the containers a body NAMES: only an engine that declares it pays
   * one container listing per distinct parent to learn their kinds, and a named container that listing
   * does not hold is refused, because the kinds it holds are unknown. Absent: named containers are read
   * for every enumerable kind with no listing, which is every engine declared before this field
   * existed. The object-surface conformance refuses a container answering `kinds` on an engine that
   * does not declare it.
   */
  containersNameKinds?: true;
  schemaRefreshPattern: string;
}

export interface ProviderLabels {
  entityName: string;
  entityNamePlural: string;
  rowName: string;
  rowNamePlural: string;
  selectAction: string;
  generateAction: string;
  analyzeAction: string;
  vacuumAction: string;
  /**
   * Which operation `vacuumAction` and the `vacuumGlobal*` triad actually NAME.
   *
   * Several providers point that wording at something that is not `vacuum`. ClickHouse's
   * *"Optimize Table"* and SQL Server's, Oracle's and MySQL's *"Rebuild Indexes"* /
   * *"Optimize Table"*, for example, each stand for the `optimize` the provider declares.
   * MySQL rendered the base default *"Vacuum Table"* for an engine whose operations
   * are `analyze`/`optimize`/`check`/`kill`. The global vacuum card was gated on the
   * literal `vacuum`, so every one of those provider's own words was written and never
   * shown, and the per-row item named an operation the page behind it could not run.
   *
   * Absent means `vacuum`, so no provider that really vacuums declares anything - and
   * a provider whose vacuum wording names NOTHING it can run leaves this absent too:
   * Couchbase's *"Compact"* says in its own description that the server compacts
   * automatically and there is no manual equivalent, so `vacuum` stays undeclared and
   * the card stays withheld, which is the honest outcome rather than pointing the
   * words at the unrelated `reindex` it does declare.
   * `analyzeAction` needs no twin of this, but not because every engine's analyze
   * wording stands for `analyze`: read across the providers, several point it at nothing
   * runnable, among them Trino's *"Table Statistics"*, the search family's
   * *"Index Statistics"* and the embedded LibreDB's *"Key Info"*. What makes the twin
   * unnecessary is the other half of each of those: none of them declares an `analyze` operation
   * (`maintenanceOperations` is `['kill']` on Trino and `[]` on the search family and on
   * LibreDB), so the control is withheld there by the declaration alone. Not one
   * provider points its analyze wording at a DIFFERENT operation it does declare, which is
   * the only case a twin field would resolve.
   */
  vacuumActionOperation?: MaintenanceType;
  searchPlaceholder: string;
  analyzeGlobalLabel: string;
  analyzeGlobalTitle: string;
  analyzeGlobalDesc: string;
  vacuumGlobalLabel: string;
  vacuumGlobalTitle: string;
  vacuumGlobalDesc: string;
  /**
   * The Operations tab's global Reindex card, in this engine's own terms.
   *
   * The analyze and vacuum cards have carried per-provider wording since #427; the
   * reindex card stayed hardcoded to PostgreSQL's "Run Reindex" / "Rebuild Indexes" /
   * "Reconstructs all indexes in the database." Several providers declare the `reindex`
   * maintenance operation, and on one of them, Couchbase, that
   * copy is wrong the way the analyze copy was wrong for Redis: its reindex builds
   * deferred GSI indexes, which is not a table reindex.
   *
   * Optional, unlike the `analyzeGlobal*` and `vacuumGlobal*` triads above, because
   * `ProviderLabels` is published (`src/exports/types.ts`) and a required field added
   * after the fact stops every external implementer compiling — the rule
   * `supportsInlineRowEdit` records, and the one the newer `statementLanguage` and
   * `slowQueriesEmptyState` follow. `OperationsTab` keeps the hardcoded strings as
   * its fallback, which it needs anyway: `metadata` may carry capabilities with no
   * labels at all.
   */
  reindexGlobalLabel?: string;
  reindexGlobalTitle?: string;
  reindexGlobalDesc?: string;
  /**
   * What a statement for this engine is WRITTEN IN, named for a model rather than
   * for a person, and declared only where the engine's own name misleads one.
   *
   * Said by agent mode's rules and by the agent's plan contract (`PlanningEngine.statementLanguage` in
   * `src/lib/agent/investigation.ts`); a provider package states it as its declared language's
   * `agent.text.writtenIn` instead, or, for an SQL engine, as its `sqlStatements.writtenIn`, each
   * said only under its register row's grant. An engine
   * whose statements a model would write correctly unprompted leaves it absent: a
   * connection stamped `postgres` needs nobody to add that its statements are PostgreSQL
   * SQL, and a sentence saying so would spend
   * prompt on a fact the dialect line already carries.
   *
   * It exists because `queryLanguage: "sql"` is not always believable from outside.
   * Measured 2026-08-19: a plan run on an OpenSearch connection, asked for one
   * runnable statement, produced a native aggregation body - correct for the
   * product, unrunnable through a SQL endpoint - and the names of the two search engines
   * carry a stronger prior than their capability.
   * A provider sets this when a model asked for "a statement" would reasonably write
   * the wrong language.
   */
  statementLanguage?: string;
  /**
   * Why an offered "Slowest Queries" list is empty on this engine, in that engine's own
   * terms.
   *
   * Read by the monitoring `QueriesTab`, which renders it under "No query statistics
   * available."; absent, the tab says only that line. PostgreSQL declares its
   * `pg_stat_statements` advice here, so the extension is named only on the engine that
   * has it.
   *
   * An engine whose `ENGINE_FACETS` row does not offer `slowQueries` declares none,
   * because nothing draws the panel there; the monitoring panels census holds that.
   */
  slowQueriesEmptyState?: string;

  /**
   * What an empty answer of an offered session panel means on this engine, where "No active
   * sessions found." would mislead: for example a list of running statements rather than of
   * sessions.
   *
   * Read by the monitoring Sessions tab and the admin Operations session list. A failed read
   * renders its own reason instead (`activeSessions` absent from the payload, the reason under
   * `errors`), because a refusal is not an empty answer.
   *
   * An engine whose `ENGINE_FACETS` row does not offer `activeSessions` declares none, because
   * nothing draws the panel there; the monitoring panels census holds that.
   */
  sessionsEmptyState?: string;

  /**
   * What the rows `getTableStats()` answers ARE, declared only by an engine whose list is a
   * ranked subset of what the database holds rather than every table in it.
   *
   * Three readers. The monitoring `TablesTab` renders it above its cards and then counts the rows
   * as listed rather than as the database's tables. The admin Operations list renders it above its
   * rows, titles them "Listed (N)" rather than "Tables (N)", and answers a filter that matches none
   * of them with "No listed table matches the filter.", because a table outside the list may match.
   * The agent's table-stats reading puts it in the header a model reads the rows under. Neither list
   * shows it where the read was refused or published no statistics: there is no list to scope.
   * Without it both lists titled a cut list "Tables" and the tab summed it as the database:
   * measured 2026-09-23 on the compose Prometheus, the 50 metrics with the most head series read
   * "Tables 50, 858 rows" beside an Overview of 344 metrics and a head of 1,237 series (#1085 6.2
   * frames the list as the top N).
   *
   * Every engine whose list is whole leaves this absent, and both lists then render as they always
   * have. An engine whose `ENGINE_FACETS` row does not offer `tables` declares none, because neither
   * list nor the agent's table reading exists for it; the monitoring panels census holds that.
   * Optional, like every field added to this published interface after the fact, so an external
   * implementer keeps compiling.
   */
  tableStatsCaption?: string;
}

/**
 * Enforcement caps for a single statement executed through an agent read-only
 * execution profile (#328). Every field must be a positive integer, and queryReadOnly
 * refuses the whole call otherwise (fail closed).
 *
 * The row and byte caps bound the result, which is refused rather than truncated when it
 * would carry more. The timeout is held by the engine's own per-statement deadline, by a
 * deadline the provider owns, or by both, as each engine allows:
 *
 * - PostgreSQL: `SET LOCAL statement_timeout`, transaction-local.
 * - MySQL and MariaDB: the provider kills the statement from another session at the deadline,
 *   and the session's `max_execution_time` or `max_statement_time`, set past it, is the backstop.
 * - MongoDB: `maxTimeMS` on every command, and a session the provider kills at its deadline.
 * - SQL Server and Kubernetes: a client deadline the provider owns, which cancels the request.
 * - SQLite: the worker the statement runs in is killed at the deadline.
 * - DuckDB, and SQLite without its worker: no interrupt is wired, so the deadline is checked
 *   once the statement returns, and an overrun result is refused rather than served.
 *
 * On the agent statement path, the hand-over replay and every MCP statement tool, core holds the provider's answer to
 * the same caps again (`runReadOnlyExecute` in `src/lib/api/read-only-execute.ts`): it refuses an answer past the row
 * cap (an estimating plan excepted, whose rows are operators), sums each served row's UTF-8 JSON bytes against the
 * byte cap, and stops waiting at the timeout, which for an MCP statement is the call's own deadline. Stopping the wait
 * does not stop the statement, and the wait includes the provider's connection checkout. A provider that runs its
 * statement synchronously on the event loop (LibreDB, SQLite without its worker) returns only once the statement has
 * ended, so no timer of core's bounds it, and its own check once the statement returns is the time bound there.
 *
 * The three caps bound one statement. `readAllowance` is the one bound that spans statements:
 * the billed-read allowance of the agent run, or of the single call (an MCP statement call, the
 * editor's replay of a run's answer), the statement belongs to.
 */
export interface ReadOnlyStatementBudget {
  statementTimeoutMs: number;
  maxResultRows: number;
  maxResultBytes: number;
  /**
   * The billed reads the run this statement belongs to may still spend (`read-allowance.ts`).
   * The same object rides in every budget one agent drive hands out, grounding and catalog
   * reads included, opened with what the run's earlier drives spent; an MCP call and a
   * hand-over replay each get their own. So it carries the run identity that a provider shared
   * by many runs cannot keep. An engine that bills every read charges it
   * before each request it sends, with what that request may cost at most, and refuses a
   * budget that carries none; every other engine ignores it. Optional, like every field added
   * to this published interface after the fact, so an external implementer keeps compiling.
   */
  readonly readAllowance?: RunReadAllowance;
}

/**
 * What the agent's catalog read asks of `readCatalogReadOnly`: one container's objects, or one object's description.
 */
export interface ReadOnlyCatalogSelector {
  /**
   * The container to read. Absent or empty reads the container the provider is bound to, so the agent layer never
   * guesses one; a container the provider is not bound to is refused, never read.
   */
  readonly container?: string;
  /**
   * One object in the container, by the name the engine holds it under, taken whole and never split on a separator
   * (a MongoDB collection may be named `fs.files`). Absent lists the container's objects.
   */
  readonly object?: string;
}

/**
 * What `readCatalogReadOnly` answers. `container` is the container actually read: an absent or empty selector container
 * resolves to the bound one. A listed object's `kind`, and a described one's `objectKind`, are ids of the provider's
 * declared object kinds, as the engine's own catalog classifies the object, so a view is never described as the
 * collection underneath it.
 *
 * `described` carries both halves, columns and indexes, so the caller presents whichever one it was asked for and
 * neither is ever answered empty for not having been read. Its columns are inferred from a sample of the object's own
 * records, because an engine answering this read declares no columns, and `sampled` is how many records that sample
 * held: no columns with `sampled: 0` is an object whose sample held nothing. `not-found` is the only answer for an
 * object the container does not hold.
 */
export type ReadOnlyCatalogReading =
  | {
      readonly kind: "listed";
      readonly container: string;
      readonly objects: readonly { readonly name: string; readonly kind: string }[];
    }
  | {
      readonly kind: "described";
      readonly container: string;
      readonly object: string;
      readonly objectKind: string;
      readonly columns: readonly { readonly name: string; readonly type: string }[];
      readonly indexes: readonly { readonly name: string; readonly columns: readonly string[] }[];
      readonly sampled: number;
    }
  | { readonly kind: "not-found"; readonly container: string; readonly object: string };

/**
 * What the caller wants out of the one statement it is sending: the statement's own
 * result, or the engine's ESTIMATE of how it would be run.
 *
 * It exists because an estimating plan is not the same KIND of thing on every engine.
 * On PostgreSQL, SQLite and DuckDB it is a statement prefix, so the agent composes
 * `EXPLAIN …` and the provider never has to know; on SQL Server there is no prefix and
 * no `EXPLAIN` keyword at all: the estimating plan is a SESSION MODE
 * (`SET SHOWPLAN_ALL ON`), which must be its own batch and must be turned off again on
 * the same connection. A prefix cannot express that, and a private marker smuggled
 * inside the statement text would be a protocol between two modules that nothing checks.
 * So the caller says which of the two it wants, and each provider answers it the way
 * its engine can.
 *
 * `"execute"` is the default everywhere, including for a provider that ignores the
 * argument entirely: a provider written before this existed keeps its behaviour.
 *
 * A provider handed `"estimate-plan"` answers a plan or refuses, as LibreDB and
 * Kubernetes refuse; it never executes the statement instead. Core (`holdReadOnlyRows`)
 * holds an estimating plan's answer to the byte budget only, because its rows are
 * operators rather than data rows, so a provider that executed the statement there
 * would serve data rows no row cap in core checks.
 */
export type ReadOnlyStatementMode = "execute" | "estimate-plan";

export interface PreparedQuery {
  query: string;
  wasLimited: boolean;
  limit: number;
  offset: number;
}

export interface QueryPrepareOptions {
  limit?: number;
  offset?: number;
  unlimited?: boolean;
}

// ============================================================================
// Provider Interface (Strategy Pattern)
// ============================================================================

/**
 * What `endOpenQueryTransaction()` found and did: `"none"` when the session carried no
 * open transaction, `"rolled-back"` when it did and the transaction has been discarded.
 *
 * Discarded rather than committed, deliberately. A script that opened a transaction and
 * never said COMMIT did not ask for its work to be kept, and committing on its behalf
 * would write changes on an authority nobody gave. The caller is expected to tell the
 * user which of the two happened; silence is what shipped, and silence is what let a
 * script's unfinished transaction reach another user.
 */
export type OpenQueryTransactionOutcome = "none" | "rolled-back";

/** What the caller of `beginTransaction()` needs from the transaction it is opening. */
export interface BeginTransactionOptions {
  /**
   * Refuse a transaction the server does not report the state of, and leave nothing open.
   * SANDBOX asks for this: it promises the user a rollback, and on a server that never says
   * whether a transaction is open no answer can show that the rollback undid anything.
   */
  requireReportedState?: boolean;
}

/**
 * What a provider that reads the server's transaction state learned when it opened one.
 *
 * `stateReported: false` means the server answered the BEGIN without saying whether a
 * transaction is open, and will not say it after any later statement either. Measured
 * 2026-10-04 over the MySQL wire: Databend 1.2.881, StarRocks 4.1.6 and Apache Doris 4.1.3
 * answer every OK packet with status 0, inside a transaction and outside one, although all
 * three roll back what ran after a `BEGIN`. The session is then the user's own to drive,
 * and nothing in it is judged by a status the server never sends.
 */
export interface BeginTransactionResult {
  stateReported: boolean;
}

/**
 * The transaction methods `POST /api/db/transaction` calls on a provider: the five a provider that supports
 * transactions has, beside its `DatabaseProvider` members, found by the route's duck typing rather than declared on
 * `DatabaseProvider`. The provider contract's census places each of them (docs/providers/CONTRACT.md, clause C-7).
 */
export interface TransactionProvider {
  // `void` from the providers that read no transaction state when they open one.
  beginTransaction(options?: BeginTransactionOptions): Promise<BeginTransactionResult | void>;
  commitTransaction(): Promise<void>;
  rollbackTransaction(): Promise<void>;
  isInTransaction(): boolean;
  queryInTransaction(sql: string, params?: unknown[]): Promise<QueryResult>;
}

/**
 * Whether `provider` holds the transaction session `POST /api/db/transaction` drives: the duck typing of begin, commit
 * and rollback the route has always read, shared with the legacy bridge, which offers `console.transaction` exactly
 * for such a provider (docs/providers/CONTRACT.md, clause C-50).
 */
export function isTransactionProvider(provider: unknown): provider is TransactionProvider {
  return (
    typeof provider === "object" &&
    provider !== null &&
    "beginTransaction" in provider &&
    "commitTransaction" in provider &&
    "rollbackTransaction" in provider
  );
}

/**
 * A fresh name for one caller's call scope (D87). One per request, minted by the route
 * that will also end it, so that the token cannot collide with another request's and
 * cannot be supplied by the client: a caller-chosen scope would let one request end
 * another's transaction, which is the defect this parameter exists to close.
 */
export function newQueryCallScope(): string {
  return crypto.randomUUID();
}

/**
 * Whether this provider can end a transaction its own `query()` path left open.
 *
 * A runtime shape check, the same one `POST /api/db/transaction` uses for the interactive
 * session: the method is optional on `DatabaseProvider` because only a provider that can
 * name the session its statements ran on can answer truthfully (`endOpenQueryTransaction`'s
 * declaration argues why). No legacy provider implements it now: PostgreSQL and DuckDB end their scope in their
 * provider packages since their moves (`console.endScope`); on the rest a caller leaves the handle exactly as it found
 * it, because inventing a rollback there would be guessing at another engine's state. Apache Spark, which releases
 * the scope's Spark session and answers `"none"`, ends its scope in its provider package
 * since its move. Read by the legacy bridge alone, which offers `console.endScope` exactly where it
 * holds, so every caller that ends a run's scope asks the same provider the same question
 * (docs/providers/CONTRACT.md, clause C-60).
 */
export function endsOpenQueryTransactions(
  provider: DatabaseProvider,
): provider is DatabaseProvider & Required<Pick<DatabaseProvider, "endOpenQueryTransaction">> {
  return typeof provider.endOpenQueryTransaction === "function";
}

export interface DatabaseProvider {
  /** Database type identifier */
  readonly type: DatabaseType;

  /**
   * The connection this provider was built from, as `providerConnection` (./provider-connection) hands it to a provider:
   * a copy of the caller's record holding only the fields its engine declares (`providerFields`) and core's markers, the
   * tunnel's route under `TUNNEL_ROUTE` (@/lib/types) for a record that carries a tunnel. A connection to an engine
   * whose record grants `opensLocalFile` also carries `ADMITTED_FILE` (@/lib/types), the file the factory admitted, and
   * one to an engine whose record's `hostPathFields` grant names fields carries `ADMITTED_HOST_PATHS`, the files it
   * admitted for them.
   */
  readonly config: DatabaseConnection;

  /**
   * Initialize connection pool or single connection
   */
  connect(): Promise<void>;

  /**
   * Cautions about the connection `connect()` just opened, built only from what `connect()`
   * learned or derived on the requests it made anyway, with no request of its own. The
   * server's words where the server gave them; empty when there is nothing worth showing. A
   * connect that succeeded is not always the connection asked for: Materialize accepts a
   * session database that does not exist and reports it only as a startup NOTICE (#1401).
   * Optional, because most engines have no such channel; `POST /api/db/test-connection` reads
   * it when it is there, on the provider it built for that click and never on a borrowed one,
   * whose connect was not the connection under test. A caution that needs a request of its own belongs in
   * `testConnectionWarnings()`, because `connect()` also runs on every background cache miss,
   * where nobody reads a caution.
   */
  connectWarnings?(): QueryWarning[];

  /**
   * Extra probes run only when a user asks to test the connection; cautions, never an error.
   *
   * `POST /api/db/test-connection` is its one caller (pinned by a source scan), and both Test
   * Connection and the connection dialog's Save post to it. It calls the method once,
   * after a successful `connect()` and after `connectWarnings()`, on the provider it built for
   * that click and never on a cached or borrowed one, and lists its cautions after
   * `connectWarnings()`'s. So each request it makes is paid for by a user who asked and by no
   * background path. Any caution turns the dialog's answer amber, so a connection with nothing
   * to caution about answers `[]`. A rejection is a defect: the route shows one caution of its
   * own in its place and the connection still counts as tested. It bounds its own probes with a
   * deadline, because the route waits for it before answering. The dialog's second Save stops
   * again when it meets a caution other than the one the first showed, so a caution's text
   * depends only on what the server reports, in a fixed order, except a count a check deadline
   * cut short, which can differ between the two clicks; the dialog then shows the new text once
   * more before saving. A caution is the provider's own sentence, never a caught error's or a
   * library's text, because every user who can test the connection reads it. Optional, because
   * most engines have nothing to check beyond `connect()`.
   */
  testConnectionWarnings?(): Promise<QueryWarning[]>;

  /**
   * Close all connections and cleanup resources
   */
  disconnect(): Promise<void>;

  /**
   * Whether a run this provider started is still running or waiting, so that closing the provider now would end it.
   *
   * The factory's idle sweep reads it and keeps an idle cached provider that answers true. Optional, because only a
   * provider whose `disconnect()` ends running work needs it, and absent reads as false. It answers synchronously from
   * state the provider holds, sends nothing and never throws; a throw is a defect of the provider, logged as an error,
   * and the entry is then evicted as it would be without the method. Every run it counts must end at its own deadline,
   * or a busy entry would be kept for the life of the process.
   *
   * A method and not a capability flag, because its answer changes from moment to moment while `getCapabilities()` is
   * a declaration the censuses read once. The legacy fleet's census of who declares it left with LibreDB, the last
   * legacy engine (#3182).
   */
  hasRunsInFlight?(): boolean;

  /**
   * Check if provider is currently connected
   */
  isConnected(): boolean;

  /**
   * Execute a SQL query
   * @param sql - SQL query string
   * @param params - Optional query parameters for prepared statements
   * @param queryId - The caller's own name for this run, so that `cancelQuery(queryId)`
   *   can reach the statement while it is still on the wire. Declared here because six
   *   providers already take it as their third parameter and the query route reached it
   *   through a cast; a provider that cannot cancel ignores it.
   * @param scope - The caller's own name for the CALL SCOPE this statement belongs to,
   *   which is what makes `endOpenQueryTransaction(scope)` able to name the session this
   *   request ran on rather than whichever one anybody touched last (D87). One request
   *   mints one scope and passes the same one to every statement it runs and to the
   *   ender; two concurrent requests on the same cached provider therefore never see
   *   each other's sessions. Absent means "this caller will not end anything", and a
   *   provider then records nothing for it.
   * @returns Query result with rows, fields, and execution time
   */
  query(sql: string, params?: unknown[], queryId?: string, scope?: string): Promise<QueryResult>;

  /**
   * Execute exactly one statement, in the language the provider declares (`queryLanguage`,
   * `queryDialect`), under a declared read-only boundary (#328). The boundary takes one of
   * three forms, and it never rests on parsing the statement text:
   *
   * - the engine's own read-only handle or transaction: SQLite and DuckDB open the file
   *   read-only; PostgreSQL, MySQL and MariaDB run the statement in a read-only transaction,
   *   beside a role or principal verified as least-privilege, because a transaction alone
   *   does not stop everything a privileged role can do;
   * - a least-privilege principal proved by the server's own answers, on an engine with no
   *   read-only session: SQL Server, whose optimizer also admits the statement without
   *   running it, and MongoDB, with Studio's command fence as defence in depth;
   * - a Studio-enforced allowlist on every final request, plus the identity's own
   *   authorization: Kubernetes (RBAC).
   *
   * Optional on purpose: only providers with a verified boundary implement it, and
   * execution-profile acquisition (`acquireExecutionProfileProvider` in factory.ts) refuses
   * provider types that lack it rather than falling back to `query()` (fail closed).
   *
   * Implementing it is required and never sufficient: the acquisition and the core read path
   * (`runReadOnlyReading`) also require the engine on Studio's review record
   * (the `agentExecution` grant of its engine record, `assertStatementsReviewed`), and refuse one off it by name with
   * `PROFILE_ENGINE_NOT_REVIEWED` before this method is reached.
   */
  queryReadOnly?(
    statement: string,
    budget: ReadOnlyStatementBudget,
    mode?: ReadOnlyStatementMode,
  ): Promise<QueryResult>;

  /**
   * One container's objects, or one object's columns and indexes, for the agent's catalog read on an engine whose
   * catalog is not a statement the agent composes (`inspect_schema`). Optional: only a provider whose agent catalog
   * read needs it has it, and it answers only where `queryReadOnly` on the same provider would, bounded by `budget`
   * as `queryReadOnly` is. The editor's `listObjects` and `describeObject` are unchanged by it.
   */
  readCatalogReadOnly?(
    selector: ReadOnlyCatalogSelector,
    budget: ReadOnlyStatementBudget,
  ): Promise<ReadOnlyCatalogReading>;

  /**
   * End a transaction that a statement run through `query()` left open on the session
   * `query()` runs on, and say whether there was one (D71).
   *
   * WHY IT EXISTS. `getOrCreateProvider` caches one provider per `connection.id` for the
   * whole process, so a transaction that outlives the request belongs to whoever borrows
   * that handle next. Measured 2026-09-13 through the product's own routes:
   * `POST /api/db/multi-query` with `BEGIN; CREATE TABLE ...; SELECT * FROM <missing>`
   * stops on the third statement and leaves the first one's transaction open. On
   * PostgreSQL 17 the next request — a DIFFERENT user, on `POST /api/db/query` — answered
   * HTTP 500 "current transaction is aborted, commands ignored until end of transaction
   * block", and so did `POST /api/db/maintenance` minutes later; on SQLite and DuckDB the
   * next user's INSERT answered 200 and read its own row back while an independent reader
   * saw nothing, and a later ROLLBACK destroyed it with no error anywhere.
   *
   * WHY IT IS ONE CALL AND NOT AN ASK FOLLOWED BY A ROLLBACK. Two engines cannot separate
   * them. On PostgreSQL the answer lives on ONE pooled client (`pg`'s ReadyForQuery status)
   * and a rollback issued through a second pool checkout is not guaranteed to reach the
   * same one, so the ask and the act have to name the same client. On DuckDB v1.5.5 there
   * is no ask at all: `current_transaction_id()` answers in both states,
   * `transaction_timestamp()` is an alias of `get_current_timestamp()`, and the client
   * context carries only a connection id, so the engine's own refusal of a ROLLBACK is the
   * only reading available. The RESULT still answers the question, which is what the
   * caller needs in order to tell the user what became of the transaction they opened.
   *
   * `"none"` is an ANSWER, never a failure: an unconditional ROLLBACK is not an option
   * because a rollback with nothing to roll back raises — measured on bun:sqlite 1.4.2 and
   * DuckDB v1.5.5, both "cannot rollback - no transaction is active".
   *
   * OPTIONAL, for the reason `queryReadOnly` is: only a provider that can name the session
   * its own `query()` ran on can answer truthfully, and a provider that cannot must say
   * nothing rather than guess. No legacy provider implements it now: the three engines D71 was measured on,
   * PostgreSQL, DuckDB and SQLite, each end their scope in their provider package since their move, and D75 walked
   * every remaining type-id, added the
   * one engine it could, which ends its scope in its provider package since its move too,
   * and wrote the absence down where it could not. Apache Spark, which releases the scope's
   * Spark session and answers `"none"` since Spark has no transaction across statements,
   * ends its scope in its provider package since its move as well. A caller shape-checks for it; there is no default,
   * because a default that answered `"none"` would certify an absence nobody read. Every
   * type-id that does NOT implement it says which absence it is in its own
   * `docs/providers/<type-id>.md`.
   *
   * `scope` IS THE WHOLE CONTRACT, and an earlier form of this surface took no argument.
   * It said the method "does NOT touch the interactive transaction session
   * `POST /api/db/transaction` drives", because that session holds a connection of its own.
   * MEASURED FALSE on 2026-09-15 (D87), on PostgreSQL 18.4 through `pg` 8.23: a provider
   * that records one client per PROVIDER records it for every concurrent caller at once,
   * and `pg`'s LIFO idle list hands `beginTransaction()` the very object a previous
   * `query()` recorded, so the ender rolled an interactive session's committed CREATE TABLE
   * away while `commit` still answered "Transaction committed", and a plain read's ender
   * rolled back a concurrent multi-statement script mid-flight while the script was told
   * all four of its statements had succeeded. So the caller now NAMES its own call scope:
   * the same string it passed to every `query()` it made, and nothing this scope did not
   * run on can be ended here. A scope that left nothing open answers `"none"`.
   *
   * An implementer that holds ONE session for the whole provider, as DuckDB's legacy provider
   * did, has nothing to disambiguate and takes no argument at all, which is exactly
   * assignable to this declaration. The parameter is required rather than optional because
   * an unnamed call on a POOLED implementer has no truthful answer, and answering `"none"`
   * there would certify an absence nobody read.
   */
  endOpenQueryTransaction?(scope?: string): Promise<OpenQueryTransactionOutcome>;

  /**
   * Containers at `parent`, or the top level when `parent` is absent (#789).
   *
   * REQUIRED, along with the four below. They were optional through the phase that landed
   * them one provider at a time, and that phase is over: the flat reading they replaced
   * (`getSchema`, `getSchemaList`, `getSchemaRelations`) no longer exists, so a provider
   * that does not implement these answers nothing at all about what a database holds.
   * Optionality also bought a 501 the object routes had to carry for a provider gap, and a
   * gap that cannot occur is a guard nothing executes.
   */
  listContainers(parent?: readonly string[]): Promise<Container[]>;
  /**
   * Why this connection's inventory cannot be listed at all without configuration it lacks, in the provider's own
   * words, or `undefined` where it can be listed (U189).
   *
   * Optional, declared only by a provider whose engine has no request that lists what it holds, so its inventory is
   * the configuration a connection keeps, such as a map of what to read that the user supplies. With none kept,
   * such a provider lists no container, and a reader of that empty answer could not tell "holds nothing" from
   * "was asked nothing". The legacy bridge asks it on the tree's top-level `containers` listing and answers its reason
   * as the containers answer's `needsConfiguration` (docs/providers/CONTRACT.md, clauses C-50 and C-61), which the
   * agent's grounding walk reads first (`walkObjectInventory` in `src/lib/agent/tools.ts`), marking every kind
   * unavailable with this sentence and saying nothing was listed, instead of "reported no tables". The sentence
   * completes "could be listed:", so it is written in lower case and with no stop.
   */
  inventoryNeedsConfiguration?(): Promise<string | undefined>;
  /** Per-kind counts for one container. A refused read is `{ unavailable }`, never 0. */
  countObjects(container: readonly string[], options?: ObjectReadOptions): Promise<Record<string, KindCount>>;
  /** Objects of one kind in one container. Names only: columns come from describeObject. */
  listObjects(container: readonly string[], kind: string, options?: ObjectReadOptions): Promise<DatabaseObject[]>;
  /**
   * One page of a resumable walk of this engine's own KEY SPACE, for an engine that declares
   * `getCapabilities().keyScan`.
   *
   * A different contract from `listObjects`, which is why it is not that method with a cursor
   * bolted on. `listObjects` is finite by definition and answers a whole folder; this answers
   * one batch of a walk with no end until the cursor returns `"0"`, and the CALLER holds the
   * position between two calls. Nothing is retained on the provider side, so a page is a round
   * trip rather than a session, and a cursor arriving after a reconnect is still valid: it is a
   * position, not a handle, spelled as the declaration's `cursor` says. Under `"decimal"` (Redis)
   * it is a position in a hash table. Under `"opaque"` it is a string only the provider that
   * wrote it can read, and the engine can overtake it between two pages: etcd's cursor carries
   * the revision its walk is pinned to, and once a compaction passes that revision the next page
   * answers the compacted error, which the panel reports with the instruction to start again
   * (spec 4.6).
   *
   * The optional shape follows `endOpenQueryTransaction`: an engine with no key space of its
   * own has nothing truthful to implement here. `keyScan` is the declaration a route checks
   * first, so reaching this method at all means the capability was already claimed.
   */
  scanKeysPage?(options: KeyScanOptions): Promise<KeyScanPage>;
  /**
   * Columns, indexes and foreign keys for one object.
   *
   * `kind` is required, not a convenience. Without it a provider has to work out what it
   * is holding from what the path's last segment happens to match in a catalog, and
   * "answers nothing because no relation is called that" is not the same as "this is a
   * routine and routines have no columns" - the first is correct by accident and stops
   * being correct the moment a name collides. The caller always has the kind, because an
   * object is only ever reached through its kind's folder.
   */
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;

  /**
   * Columns, indexes and foreign keys for EVERY object of one kind in one container, in
   * one round trip (#789).
   *
   * The fifth method, and it exists because a consumer none of the other four serves was
   * measured rather than imagined: `src/lib/agent/tools.ts` read the agent's whole column,
   * index and foreign-key grounding through the flat reading, and deleting that reading
   * would otherwise have left the agent with no columns at all on fifteen engines. It is
   * the object-model-shaped successor of that method, not a new invention, so each provider
   * reshaped the old body rather than writing a new statement: those bodies carried which
   * catalog answers which fact, which system schemas are excluded and how an
   * extension-owned relation is hidden.
   *
   * ONE ROUND TRIP PER CONTAINER AND KIND, never one per object. `includeColumns` on the
   * inventory route was built as one `describeObject` per object, up to 5000 sequential
   * round trips, and removed as an N+1 this epic should not ship. A provider that loops
   * `describeObject` here has re-introduced it.
   *
   * The arguments are a container and a kind, the same pair `listObjects` takes, and not
   * a list of paths. Three reasons, in order of how much they cost. A caller's fan-out is
   * then bounded by the SAME container-and-kind product it already bounds for listing
   * (`INVENTORY_PAIR_LIMIT`), instead of by a second, differently shaped budget. A path
   * list would have to reach the engine as an IN list, which on a two-level engine is an
   * IN list over TUPLES and on a kind with mixed path depth (an Oracle schema-level
   * trigger against a table-level one) is two of them, so the statement's shape would
   * depend on the caller's selection rather than on the engine. And a caller holding 5000
   * paths would have to chunk them itself, which is a fan-out no bound in this repo
   * describes.
   *
   * `limit` bounds ONE read, which nothing else in the object surface does: the inventory
   * route's own docblock records that it can bound the number of listings and the number
   * of objects returned, and cannot bound a single listing from the outside. Absent means
   * unbounded, and a provider must not invent a cap of its own and stay silent about it -
   * it may cap, but then `truncated` says so.
   *
   * A kind that legitimately has no columns - a routine, a trigger, a sequence on some
   * engines - answers an empty `details` array without a round trip, exactly as
   * `describeObject` answers three empty arrays for one of them.
   *
   * `options` is the one sanctioned exception to "one round trip per container and kind",
   * and it is OPT-IN for that reason: see `DescribeObjectsOptions`.
   */
  describeObjects(
    container: readonly string[],
    kind: string,
    limit?: number,
    options?: DescribeObjectsOptions,
  ): Promise<ObjectDetailBatch>;

  /**
   * The definition text of ONE object, as a document of named parts (#789 Phase 2).
   *
   * OPTIONAL, unlike the five object methods above, and the asymmetry is argued rather than
   * inherited. Those five are required because a provider that does not implement them
   * answers nothing at all about what a database holds. A provider that does not implement
   * this one answers everything about what the database holds and simply declares no
   * source-bearing kind, which is the TRUE and measured state of `druid` and `libredb`:
   * neither has a kind with a definition text anywhere, so a required method would put an
   * unreachable throw in each, which is precisely the shape that got the 501 deleted.
   *
   * `kind` is required for the reason `describeObject`'s is: measured on MySQL, MariaDB and
   * DuckDB, one name addresses more than one object of different kinds in one container, so a
   * path alone reads the wrong object.
   *
   * `limit` bounds ONE PART's character count. Absent means unbounded. A provider may apply a
   * bound of its own, and must then set `truncated` on the part it bounded and never on a part
   * it read whole.
   *
   * The declaration and the method cannot disagree: `assertObjectSurface` asserts, in BOTH
   * directions, that a provider declares a kind with `hasSource` exactly when it implements
   * this method.
   */
  readObjectSource?(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument>;

  /**
   * Build the artifact an apply will send, or answer the engine fact that refuses one (#789
   * Phase 3).
   *
   * OPTIONAL for exactly the reason `readObjectSource` is optional and undefaulted: a provider
   * that omits it answers everything about what the database holds and simply declares no
   * editable kind, which is the TRUE and measured state of fourteen of the seventeen type ids on
   * day one. `BaseDatabaseProvider` declares no implementation, defaulted or otherwise, so a
   * provider either writes the method or the property is `undefined`.
   *
   * ONE OPTIONS OBJECT and not four positional arguments, and the reason is measured in this
   * repository rather than aesthetic: `requireSourceKind` takes its engine as
   * `{ displayName, type }` because "both are strings, a positional pair of them can be swapped
   * silently, and an object at the call site names each one". `(path, kind, partId, text)` is
   * three adjacent strings, two of them swappable with no compile error and one of them the
   * reader's entire definition.
   *
   * THE PROVIDER RE-READS THE OBJECT HERE, and that one read serves five purposes, none of which
   * can be taken from the document the pane is showing: it produces the revision, it is the
   * catalog fact a collateral consequence must be built from, it is the pre-image the preview's
   * left side needs, it answers the ownership pre-flight, and it is what refuses a part carrying
   * `truncated`. The editable predicate reads `truncated` and NEVER `form`: MEASURED on
   * PostgreSQL 18.4, `form` stays `"complete"` on a truncated part.
   *
   * Both methods or neither. `tests/helpers/object-surface-conformance.ts` asserts the pairing in
   * BOTH directions with both populations pinned: a build with no apply is a mandatory preview
   * with nothing behind it, and an apply with no build is ruling 1a violated.
   */
  buildObjectEdit?(request: ObjectEditRequest): Promise<ObjectEditBuild>;

  /**
   * Send the plan. Never the text again (ruling 1a).
   *
   * What this method may NOT do, each carried from a measurement rather than from a preference:
   *
   * - It may NOT call `beginTransaction()`/`rollbackTransaction()` on itself. MEASURED through
   *   the product: `txActive` is one flag per `connection.id`, a second Studio user's `begin` is
   *   refused 400 "Transaction already active", and their `rollback` then destroyed the first
   *   user's uncommitted write while answering HTTP 200.
   * - It may NOT leave a transaction open on the shared handle, and if it emits `BEGIN` it owns
   *   the matching GUARDED end in a `finally`. MEASURED on SQLite 3.53.2 that an unconditional
   *   `ROLLBACK` throws `cannot rollback - no transaction is active`, and MEASURED through the
   *   product on PostgreSQL that a dangling `BEGIN` poisons one pooled client for the whole
   *   process: every later request that lands on it, from any user on any route, answers HTTP 500
   *   "current transaction is aborted", until the 30-minute idle eviction.
   * - It may NOT leave session state behind. MEASURED with three controls: a `SET` by one Studio
   *   user was read back by another on the same backend. A plan's `pinned` session arm is issued
   *   inside the apply's own implicit transaction and is gone when the round trip ends; a bare
   *   `SET` is forbidden.
   * - It may NOT route through `/api/db/multi-query` or `splitStatements`. MEASURED: the splitter
   *   cuts a MySQL routine body into five fragments and a PostgreSQL `BEGIN ATOMIC` body into two,
   *   and `BEGIN ATOMIC` bodies exist on 18.4.
   */
  applyObjectEdit?(plan: ObjectEditPlan): Promise<ObjectEditOutcome>;

  /**
   * Get health and performance metrics
   */
  getHealth(): Promise<HealthInfo>;

  /**
   * Get comprehensive monitoring data
   * @param options - What to include in the monitoring data
   */
  getMonitoringData(options?: MonitoringOptions): Promise<MonitoringData>;

  /**
   * Get database overview metrics
   */
  getOverview(): Promise<DatabaseOverview>;

  /**
   * Get performance metrics
   */
  getPerformanceMetrics(): Promise<PerformanceMetrics>;

  /**
   * Get slow query statistics
   * @param options - Query options (limit)
   */
  getSlowQueries(options?: { limit?: number }): Promise<SlowQueryStats[]>;

  /**
   * Get active sessions with details
   * @param options - Query options (limit)
   */
  getActiveSessions(options?: { limit?: number }): Promise<ActiveSessionDetails[]>;

  /**
   * Get table statistics
   * @param options - Query options (schema filter)
   */
  getTableStats(options?: { schema?: string }): Promise<TableStats[]>;

  /**
   * Get index statistics
   * @param options - Query options (schema filter)
   */
  getIndexStats(options?: { schema?: string }): Promise<IndexStats[]>;

  /**
   * Get storage/tablespace statistics
   */
  getStorageStats(): Promise<StorageStats[]>;

  /**
   * Run maintenance operations
   * @param type - Type of maintenance operation. A provider's own implementation may take the narrower
   * `MaintenanceType` when it runs none of etcd's three: `POST /api/db/maintenance` hands a provider only an
   * operation its `maintenanceOperations` declares.
   * @param target - Optional target (table name or process ID)
   * @param container - Optional namespace the target lives in. What a container means is
   * per-engine and the provider decides: a schema for PostgreSQL, DuckDB and SQL Server, a
   * database for MySQL and ClickHouse, an owner for Oracle, a bucket or scope for Couchbase,
   * the attached database for SQLite and libSQL. Providers that cannot act on one ignore it
   * rather than guessing a dialect from the target string.
   */
  runMaintenance(type: MaintenanceOperation, target?: string, container?: string): Promise<MaintenanceResult>;

  /**
   * What one per-row maintenance operation will do, read before an admin confirms it (spec 3.11).
   *
   * Optional, as `readObjectSource` is: a provider implements it exactly when it declares `preview: true` on an
   * operation's spec, and `POST /api/db/maintenance/preview` answers 400 for a spec that does not declare it or a
   * provider without this method. `path` is the object's address, container levels then the object, rather than
   * `runMaintenance`'s `(target, container)`, because a later engine's tenant, namespace and two container levels
   * cannot be named by one container string. It reads only, checks that the object exists and raises a `QueryError`
   * naming what is missing, and sets `refusal` on its answer for a preflight that refuses.
   */
  previewMaintenance?(type: MaintenanceOperation, path: readonly string[]): Promise<MaintenancePreview>;

  /**
   * The engine principal this connection acts as, written on every maintenance audit row as `engineUser`
   * (spec 3.11): a user name, never any part of a secret. Optional: a provider that cannot name one omits it, and
   * its rows carry no such key.
   */
  engineUser?(): string | undefined;

  /**
   * The provider for one catalog of a server-level connection, owned (and closed) by this one (#1530).
   * Called only where `catalogChoice` honours the connection (M-57).
   */
  forCatalog?(catalog: string): Promise<DatabaseProvider>;

  /**
   * Validate provider configuration
   * @throws DatabaseConfigError if configuration is invalid
   */
  validate(): void;

  /**
   * Get provider capabilities (query language, supported features, etc.)
   */
  getCapabilities(): ProviderCapabilities;

  /**
   * Get UI labels for this provider (entity names, action labels, etc.)
   */
  getLabels(): ProviderLabels;

  /**
   * Prepare a query for execution (apply limits, analyze query type, etc.)
   */
  prepareQuery(query: string, options?: QueryPrepareOptions): PreparedQuery;
}

// ============================================================================
// Provider Configuration Options
// ============================================================================

export interface ProviderOptions {
  /** Connection pool configuration */
  pool?: Partial<PoolConfig>;
  /** Query timeout in milliseconds */
  queryTimeout?: number;
  /** Enable SSL/TLS connection */
  ssl?: boolean | { rejectUnauthorized: boolean };
  /** Connection timezone */
  timezone?: string;
}

/**
 * Server-injected construction context for a provider (#328, non-admin DuckDB file access).
 * Deliberately NOT a member of `ProviderOptions`: that object is caller-supplied
 * and flows all the way into `getOrCreateProvider`, so a flag living there could
 * be set, or cleared, by whoever builds the options for a request.
 *
 * Two producers pass it. `acquireExecutionProfileProvider` passes an execution
 * profile's context (`readOnly` and `sendsStatements`, with the requester's file-access
 * posture), which `executionContextFor` builds. The db routes pass the editor file-access posture
 * (`allowExternalFileAccess`), and under governance the owner of a per-user provider
 * (`owner`, `ownerPoolMax`), through `getOrCreateProvider` or `createDatabaseProvider`,
 * derived by `editorExecutionContext` (`src/lib/api/execution-context.ts`) from the
 * verified session and the resolved connection. `getOrCreateProvider` takes only those
 * fields (`EditorExecutionContext`) and refuses a `readOnly`, because its cache holds
 * writable providers.
 *
 * For an embedder of `@libredb/studio/providers` the posture is a behaviour change: a
 * factory called without a context opens a provider that reads the posture with file access denied, see
 * `allowExternalFileAccess`.
 *
 * The legacy adapter's open (`openLegacyEngine` in src/lib/provider-host/legacy-adapter/open.ts) hands a provider a
 * copy of this context with core's egress decision and, for the engines that take it, core's trust material added, as
 * `ProviderBuildContext`, so `createDatabaseProvider` refuses a context that is not plain data with a
 * `DatabaseConfigError`, in the open check it runs first.
 */
export interface ProviderExecutionContext {
  /**
   * Open the connection under an execution profile's read-only boundary. Every execution
   * profile sets it.
   *
   * Every provider that implements `queryReadOnly` reads it, and refuses `queryReadOnly`
   * outright on a provider not opened this way, so agent semantics are never served without
   * the layer that makes them true. What each one ESTABLISHES with it differs:
   *
   * - SQLite and DuckDB open the file read-only, so the boundary is the handle.
   * - PostgreSQL and SQL Server open an ordinary connection and verify, at open and under
   *   every profile, that the session's own role or principal is least-privilege.
   * - MySQL and MariaDB refuse nothing at open: the engine's version answers, recorded there,
   *   and the session's grants are checked once, at the first `queryReadOnly`.
   * - Kubernetes verifies nothing at open: each request is bounded by the request allowlist
   *   and the identity's RBAC.
   * - MongoDB, at open and only when `sendsStatements` is also set, reads the server's
   *   identity and the principal's privileges, and sends a probe that changes nothing,
   *   which the server must refuse.
   *
   * A provider without `queryReadOnly` may read it too, to refuse its own writes for the
   * life of the handle, as etcd, Oxia, Milvus, Qdrant and S3 do. Whatever the engine, an
   * open never changes what the server holds. Test Connection also passes it for a test
   * handle of a single-writer engine opened beside a writer of the other file-access posture, where only a
   * read-only handle is safe.
   */
  readOnly?: boolean;
  /**
   * Whether this acquisition will call `queryReadOnly` with statements: a model's, or the one
   * a run already answered with, replayed in the editor.
   *
   * A provider that proves its statement boundary at open (MongoDB) proves it only when this
   * is set beside `readOnly`, and refuses `queryReadOnly` on a handle opened without it, which
   * carries no proof. So an acquisition that sends no statement, the operations profile's
   * curated reads, is neither verified nor refused by a check it would never use, and the
   * profiled cache, which keys on the profile, never hands that handle to a profile that sends
   * statements. PostgreSQL and SQL Server do not read it: they verify on `readOnly` alone.
   *
   * Absent reads as false. Set only by `acquireExecutionProfileProvider`, through
   * `executionContextFor` (factory.ts), which derives it from the profile's
   * `requiresReadOnlyStatements`, so the proof and the engine gate cannot disagree.
   */
  sendsStatements?: boolean;
  /**
   * Whether an ordinary (editor) handle may reach files and the network (non-admin DuckDB file access).
   *
   * Server-derived and never taken from the request body: the db routes set it with
   * `editorExecutionContext(guard.session, connection)`, which answers `true` only for an
   * admin, and never on a seed a non-admin role can use, because that record is one handle
   * for every role. A provider that declares `readsFileAccessPosture` reads it on its writable (editor) open:
   * `false` closes every statement-level file and network route while that database stays read-write (DuckDB's
   * legacy provider opened its handle with `enable_external_access: 'false'`, as its provider package does since its
   * move, reading the same posture from its open context's `policy`); `true` keeps the full editor reach. It closes
   * statement-level reach only: the database path itself is the connection's. Every other engine ignores it.
   *
   * For such a provider, ABSENT MEANS DENY (fail closed): a caller that forgets to pass it gets the
   * denied handle, never the open one, so a forged or missing context cannot widen file access.
   * That includes an embedder calling `createDatabaseProvider` or `getOrCreateProvider` without
   * a context, which had the full reach before this field existed and now passes `true` to keep
   * it. `readOnly: true` already implies external access off there and keeps precedence.
   *
   * SQLite refuses only an explicit `false`. `getOrCreateProvider` reads an absent posture as
   * `false`, and so does `executionContextFor`, which carries the requester's posture into
   * every execution profile; `createDatabaseProvider` called without a context opens SQLite
   * with the trusted reach (packages/provider-sqlite/docs/sqlite.md).
   */
  allowExternalFileAccess?: boolean;
  /**
   * The user this provider is opened for (docs/GOVERNANCE.md#per-user-providers): in Studio, the identity provider
   * subject of the session, which `editorExecutionContext` sets under governance only.
   *
   * Server-derived like the posture above. A provider with an owner is that user's own: the
   * cache keys frame the owner, so two users of one connection never share a pool, a database
   * session state or an interactive transaction, and the provider opens the pool of one user's
   * share, see `ownerPoolMax`. Absent, which is every install without governance, the provider is
   * the one every caller of the connection shares, exactly as before this field existed. An engine
   * granted a single-writer file, one handle per file (src/lib/db/claim-grants.ts), shares
   * that handle whatever the owner.
   */
  owner?: string;
  /**
   * The most connections the pool of an owned provider may open: the factory opens it with
   * `min: 0` and this `max`, so an idle user holds no connection and a busy one no more than this.
   * Required with an `owner`, as a whole number from 1, and refused with a `DatabaseConfigError`
   * otherwise; read only together with an owner.
   */
  ownerPoolMax?: number;
}

/**
 * What `editorExecutionContext` derives from the verified session and the resolved connection: the editor
 * file-access posture (non-admin DuckDB file access), and under governance the owner of a per-user provider
 * (docs/GOVERNANCE.md#per-user-providers). It is what `getOrCreateProvider` takes, and what an execution-profile
 * acquisition is told about the requester it serves, so it borrows only a handle opened under that requester's own
 * posture and keeps a provider per owner. An absent posture means deny, and an absent owner means the provider every
 * caller shares.
 */
export type EditorExecutionContext = Pick<
  ProviderExecutionContext,
  "allowExternalFileAccess" | "owner" | "ownerPoolMax"
>;

/**
 * The egress decision: which way the process decided `DB_HTTP_BLOCK_PRIVATE_HOSTS`, and whether that is the
 * documented default (an unset, empty or blank variable). Core takes it once per process (`./egress-decision`); it
 * lives here, beside `ProviderBuildContext`, so a provider names the type without importing the module that reads the
 * variable.
 */
export interface EgressDecision {
  readonly blocksPrivateHosts: boolean;
  readonly source: "default" | "set";
}

/**
 * The trust material: the certificate blocks of the file `NODE_EXTRA_CA_CERTS` names, in the file's order, each from its
 * `-----BEGIN CERTIFICATE-----` line through its `-----END CERTIFICATE-----` line, with every other text of the file
 * dropped; no certificate when the variable is unset or empty. Core reads it once per process (`./trust-material`); it
 * lives here, beside `ProviderBuildContext`, so a provider names the type without importing the module that reads the
 * file. It holds certificates only, never the path. Frozen, with its list.
 */
export interface TrustMaterial {
  readonly certificates: readonly string[];
}

/**
 * What the legacy adapter's open (`openLegacyEngine` in src/lib/provider-host/legacy-adapter/open.ts) hands a provider
 * it builds as its context argument: the caller's execution context, `egress`, the egress decision core took, and
 * `trust`, the trust material core read (FND-2, the provider plugins design section 0.1). The open builds it; `egress`
 * and `trust` are always core's, never a caller's. A provider whose
 * connections pass the shared egress guard keeps `egress` and, when it builds its origin, transport or dial, hands
 * `requireEgressDecision(context.egress)` from `./http/egress-policy` to the guard, so a provider built without a
 * decision refuses by name and dials nothing.
 * Internal: the package exports `ProviderExecutionContext`, not this type.
 */
export interface ProviderBuildContext extends ProviderExecutionContext {
  readonly egress?: EgressDecision;
  /**
   * Core's trust material, for an engine whose `READS_TRUST_MATERIAL` row in `./compatibility` is true, the engines
   * whose TLS library does not read Node.js's trust store and so never sees `NODE_EXTRA_CA_CERTS` on its own (Db2
   * today); `undefined` for every other engine, whose TLS Node.js already gives the variable's certificates. Such a
   * provider hands `requireTrustMaterial(context.trust)` from `./utils/require-trust-material` to its TLS wherever a
   * connection verifies against the system trust store, so built without it the provider refuses by name and dials
   * nothing.
   */
  readonly trust?: TrustMaterial;
}

/**
 * A state directory an engine declares: a directory on Studio's host in which its provider keeps its own state across
 * connections, such as a client identity. `name` is the directory's name under Studio's data directory, the default
 * root, and `environment` the variable an operator sets to an absolute path to put the root elsewhere. Core alone
 * resolves the root (`stateDirectoryRoot` in `./provider-files`), and no connection's database file may name a path in
 * it (`admittedFile` in `./provider-files`). A legacy engine states it in its engine facets row (`EngineFacets` in
 * `./engine-facets/types`), and a provider package Studio's own distribution ships in its manifest's
 * `runtime.stateDirectory`. Internal: the package does not export this type.
 */
export interface StateDirectoryDeclaration {
  readonly name: string;
  readonly environment: string;
}

/**
 * What core decides for a legacy provider build beyond its context, handed by the legacy adapter's open
 * (`openLegacyEngine` in src/lib/provider-host/legacy-adapter/open.ts) to every build, frozen: `stateDirectory`, the
 * root core resolved at this open for the state directory the engine's record declares (`stateDirectoryRoot` in
 * `./provider-files`), or undefined for an engine whose record declares none. A provider module cannot resolve it
 * itself, since no provider module reaches Studio's data directory. Internal: the package exports neither this type nor
 * `LegacyProviderBuild`.
 */
export interface LegacyProviderHost {
  readonly stateDirectory: string | undefined;
}

/**
 * A legacy engine's provider build, exported by its provider entry module as `<ID>_LEGACY_PROVIDER` and loaded through
 * the generated legacy provider index (src/lib/db/engine-catalog/legacy-providers.generated.ts): it constructs the
 * engine's provider, unconnected, from the connection copy, the options and the build context the legacy adapter's open
 * (`openLegacyEngine` in src/lib/provider-host/legacy-adapter/open.ts) prepared, and the host.
 */
export type LegacyProviderBuild = (
  connection: DatabaseConnection,
  options: ProviderOptions,
  context: ProviderBuildContext,
  host: LegacyProviderHost,
) => DatabaseProvider;

// ============================================================================
// Internal Types
// ============================================================================

export interface ConnectionState {
  connected: boolean;
  lastConnected?: Date;
  lastError?: Error;
  activeQueries: number;
}

// ============================================================================
// Monitoring Types (Extended)
// ============================================================================

/**
 * Database overview metrics
 */
export interface DatabaseOverview {
  version: string;
  uptime: string;
  startTime?: Date;
  /**
   * The count of connections currently open, or absent when the engine cannot
   * measure it at all.
   *
   * Optional for the same reason `databaseSizeBytes` below is: absence and zero are
   * different facts, and a provider that cannot read the figure must omit the key
   * rather than send a fabricated 0. ScyllaDB is the case that forced this - the
   * count lives in Cassandra's `system_views` keyspace, which ScyllaDB does not
   * have - and a Cassandra role denied that same grant has answered a fabricated 0
   * since the provider shipped (#476). `HealthInfo.activeConnections`
   * is optional for the identical reason and the absence travels THROUGH that seam:
   * a provider composing one from the other must carry the missing key across rather
   * than flatten it with `?? 0`, which is what the docblock on that field says and
   * what MSSQL, Oracle and MongoDB were corrected to do - all three initialised a
   * local to 0 and swallowed the read's failure into it, so a denied DMV, an
   * unprivileged `V$SESSION` and a whole failed `serverStatus` each reached the
   * agent's curated reading as a measured zero.
   */
  activeConnections?: number;
  /**
   * The published ceiling, where `0` MEANS "no limit published" rather than "no
   * capacity" - unlike `activeConnections` above, `0` and absence are the SAME fact
   * here, so this field stays a required number. See `OverviewTab.tsx`'s
   * `connectionLimit`.
   */
  maxConnections: number;
  databaseSize: string;
  /**
   * Total on-disk size in bytes, or absent when the engine publishes no byte figure
   * at all.
   *
   * Optional because absence and zero are different facts: a 0 is a measurement, and
   * the Storage tab formats whatever it is given. Apache Cassandra is the case - its
   * `system_views.disk_usage` reports whole mebibytes (measured: "1 MiB" for a
   * 19,476-byte table), so it omits this field rather than send a zero that renders
   * as "0 B" and a 0.0% breakdown (#424).
   */
  databaseSizeBytes?: number;
  tableCount: number;
  /**
   * Present only when `tableCount` may be a FLOOR: the provider's own sentence for what it counted,
   * phrased to follow "counted from", the discipline `KindCount.sampledFrom` carries (etcd spec
   * 7.1).
   *
   * `tableCount` is required, so it has no way to spell "at least" on its own, and omitting it
   * would render as 0. etcd is the case: a user who is not root counts only the ranges it may
   * read, so the number is real and bounded, and this names the ranges, whatever they cover, so a
   * reader granted every key is told the same (etcd spec 4.7). The Overview's Tables card then
   * draws `N+` with "At least N: counted from <sentence>", the words the object tree's floor badge
   * uses. Absent means `tableCount` is the whole count, which every other engine answers, so its
   * card renders as it always has.
   *
   * The sentence may name those ranges, and so a key, because no model is handed an overview: its
   * readers are the monitoring dashboard and the fleet-health route, which takes only
   * `databaseSizeBytes` (etcd spec E13).
   *
   * ADDITIVE ON PURPOSE, for the reason `KindCount`'s fourth state is: this type reaches package
   * users through `DatabaseProvider.getOverview`, and a consumer that has not heard of the field
   * still reads a true, only imprecise, number.
   */
  tableCountSampledFrom?: string;
  indexCount: number;
}

/**
 * Performance metrics for the database
 */
export interface PerformanceMetrics {
  /**
   * Cache hit ratio as percentage (0-100), or absent when the engine does not
   * measure one.
   *
   * Optional because "not measured" and "measured as zero" are different facts
   * and only one of them should raise an alarm. `DEFAULT_THRESHOLDS` treats this
   * metric as `direction: "below"` with `critical: 80`, so a provider that has no
   * ratio to report and substitutes a neutral-looking `0` makes every healthy
   * cluster show a red critical cache fault. Apache Druid is that case - its cache
   * statistics reach a metrics emitter and never a SQL-readable table - and the
   * monitoring tabs already read this field as optional, defaulting the THRESHOLD
   * to a healthy 100 when it is absent.
   */
  cacheHitRatio?: number;
  /**
   * What to do about a low `cacheHitRatio`, declared by a provider whose engine has a
   * setting to point at ("Increase shared_buffers" on PostgreSQL). Absent where the engine
   * has no such knob, so the Performance tab falls back to a line that names no setting
   * rather than advising a ClickHouse or MySQL server to tune PostgreSQL.
   */
  cacheHitAdvice?: string;
  /** Transactions per second */
  transactionsPerSecond?: number;
  /** Queries per second */
  queriesPerSecond?: number;
  /** Buffer pool usage as percentage (0-100) */
  bufferPoolUsage?: number;
  /** Number of deadlocks */
  deadlocks?: number;
  /** Checkpoint write time */
  checkpointWriteTime?: string;
}

/**
 * Slow query with detailed statistics
 */
export interface SlowQueryStats {
  queryId?: string;
  query: string;
  calls: number;
  totalTime: number;
  avgTime: number;
  minTime?: number;
  maxTime?: number;
  rows: number;
  sharedBlksHit?: number;
  sharedBlksRead?: number;
}

/**
 * Which summary card a session belongs on. The engine's own word stays in `state` for the row.
 * `waiting` is a session that is blocked, not one that is merely sitting ready for the next command.
 */
export type SessionActivity = "active" | "idle" | "idle-in-transaction" | "waiting" | "other";

/**
 * Active session with detailed information
 */
export interface ActiveSessionDetails {
  pid: number | string;
  user: string;
  database: string;
  applicationName?: string;
  clientAddr?: string;
  /** The engine's own status word, shown on the row. */
  state: string;
  /**
   * The card this session counts toward. Absent when the engine does not classify its own
   * vocabulary, which the cards render as N/A rather than a measured 0 (#1426).
   */
  activity?: SessionActivity;
  query: string;
  queryStart?: Date;
  duration: string;
  durationMs: number;
  waitEventType?: string;
  waitEvent?: string;
  blocked?: boolean;
  /**
   * `false` on a row the provider's `kill` cannot end, so neither session list draws a Terminate
   * control on it. Absent means the declared `kill` applies to the row (#1424).
   */
  terminable?: boolean;
}

/**
 * Table statistics
 */
export interface TableStats {
  schemaName: string;
  tableName: string;
  /**
   * Omitted where the catalog that answered publishes no estimate. On the PostgreSQL
   * pg_class path this is `reltuples`, which CockroachDB answers NULL and PostgreSQL
   * itself answers -1 for a table it has not analysed yet (#1540). It used to be
   * required, and a `?? 0` filled it, which the Tables tab then summed and printed as
   * "0 rows" over tables holding rows - the same fabricated zero as `tableSize` below,
   * in a different column. Every consumer of the figure gates on it.
   */
  rowCount?: number;
  liveRowCount?: number;
  deadRowCount?: number;
  /**
   * The table's own bytes, and its formatted spelling. BOTH are omitted when the engine
   * publishes no per-table size at all: SQLite's per-object page counts live in the
   * `dbstat` virtual table, which is a compile-time option the build behind the driver
   * decides - present on node:sqlite, absent on bun:sqlite through Bun 1.3.14 ("no such
   * table: dbstat", measured 2026-08-24 on SQLite 3.53.0) and present again from Bun
   * 1.4.0 / SQLite 3.53.2 (re-measured 2026-08-31 on Linux x86_64, where both drivers
   * return identical bytes). Those are Bun's Linux/Windows builds: on macOS `bun:sqlite`
   * dlopens Apple's `/usr/lib/libsqlite3.dylib` rather than Bun's own amalgamation
   * (oven-sh/bun#16717, open, reproduced upstream), so the SQLite behind it there is
   * Apple's and is not measured by any row here. So the omission is a property of the
   * build, not of the driver's name, and
   * the fields stay optional for every build that still has nothing to read. It used to be
   * required, and what filled it was `rowCount * 100` ("Assume 100 bytes average per
   * row"), which the Storage tab then summed into the Data figure it draws beside the
   * measured database size: a guess presented as a measurement. A `0` would be the
   * same lie in a different digit, so absence is the answer, and every consumer of the
   * aggregate gates on it - see `StorageTab`'s `tableSizeKnown`.
   */
  tableSize?: string;
  tableSizeBytes?: number;
  indexSize?: string;
  indexSizeBytes?: number;
  totalSize: string;
  totalSizeBytes: number;
  lastVacuum?: Date;
  lastAnalyze?: Date;
  bloatRatio?: number;
}

/**
 * Index statistics
 */
export interface IndexStats {
  schemaName: string;
  tableName: string;
  indexName: string;
  indexType?: string;
  columns: string[];
  isUnique: boolean;
  isPrimary: boolean;
  indexSize: string;
  /**
   * Omitted when the engine publishes no size for this index. MySQL keeps per-index sizes in
   * `mysql.innodb_index_stats`, which a restricted user cannot read and which holds no row for a
   * MyISAM table, so a `0` there would be a fabricated measurement rather than a small index.
   */
  indexSizeBytes?: number;
  scans: number;
  usageRatio?: number;
}

/**
 * Storage statistics
 */
export interface StorageStats {
  name: string;
  location?: string;
  size: string;
  sizeBytes: number;
  usagePercent?: number;
  walSize?: string;
  walSizeBytes?: number;
}

/**
 * Comprehensive monitoring data combining all metrics
 */
export interface MonitoringData {
  timestamp: Date;
  /**
   * Every panel is optional, and ABSENCE is not ZERO here - the same distinction the
   * `activeConnections` comment above draws for a single field, applied to a whole panel.
   * `getMonitoringData` reads the panels the engine offers independently, so one read failing
   * costs only its own panel. A panel is in one of four states:
   *
   * - answered: the field is present;
   * - failed: the field is absent and `errors` carries the engine's own sentence;
   * - not requested: the field is absent, with no `errors` entry, and not listed in `notOffered`;
   * - not offered: the field is absent and listed in `notOffered`; it was never read.
   *
   * A failed panel means "this engine could not answer", which is a different fact from an
   * empty array or a zero - StarRocks 3.3 has no `information_schema.PROCESSLIST`, so
   * `activeSessions` is absent there while an idle PostgreSQL answers `[]`. Rendering the
   * first as the second would claim a measurement the engine refused to make (the very error
   * `QueriesTab` in `src/components/monitoring/tabs/QueriesTab.tsx` documents for
   * `slowQueries`). A consumer therefore gates on the field being present, shows the `errors`
   * entry in place of a failed panel, and draws nothing for a panel not offered.
   */
  overview?: DatabaseOverview;
  performance?: PerformanceMetrics;
  slowQueries?: SlowQueryStats[];
  activeSessions?: ActiveSessionDetails[];
  tables?: TableStats[];
  indexes?: IndexStats[];
  storage?: StorageStats[];
  /**
   * Per-panel failure messages, keyed by the panel whose read rejected. The value is the
   * ENGINE's own sentence (`Error.message`, not a generic stand-in), because it is the only
   * text that tells the user what the database actually refused. Absence of a panel plus its
   * entry here is how a partial read is reported; a panel that is absent with no entry here
   * was not requested (`includeTables` and friends) or is listed in `notOffered`.
   */
  errors?: Partial<Record<MonitoringPanel, string>>;
  /**
   * Every panel the engine does not offer, in `MONITORING_PANELS` order, whether or not the
   * caller requested it: the engine's `ENGINE_FACETS` row says it has nothing to read for it,
   * so it was never read, and no surface draws it. `getMonitoringData` always sets it (`[]`
   * on an engine that offers all seven). Optional because a payload an embedding host builds
   * itself may predate it.
   */
  notOffered?: readonly MonitoringPanel[];
  /**
   * The connected provider's maintenance declaration, added by `POST /api/db/monitoring` (#1387).
   *
   * What the server this connection reached accepts, measured at connect, where
   * `POST /api/db/provider-meta` can only answer the type id's declaration. The Operations and
   * monitoring Tables tabs lay it over the declared capabilities with `withConnectedMaintenance`.
   * Optional: a provider's own `getMonitoringData` never sets it, and an embedded host's payload
   * may not carry it.
   */
  maintenance?: MaintenanceDeclaration;
}

/**
 * Options for monitoring queries
 */
export interface MonitoringOptions {
  /** Include table statistics */
  includeTables?: boolean;
  /** Include index statistics */
  includeIndexes?: boolean;
  /** Include storage/tablespace info */
  includeStorage?: boolean;
  /** Limit for slow queries (default: 10) */
  slowQueryLimit?: number;
  /** Limit for active sessions (default: 50) */
  sessionLimit?: number;
  /** Schema filter (default: 'public' for PostgreSQL) */
  schemaFilter?: string;
}

// ============================================================================
// Object Model
// ============================================================================

/**
 * Behaviour the UI may derive from an object. CLOSED on purpose: a new engine adds
 * kinds, never roles. The UI switches on this and never on `ObjectKindSpec.id`, which
 * is what keeps `CLAUDE.md`'s "never branch on the type id" rule true one level up.
 */
export type ObjectRole =
  | "relation" // has rows, is selected from
  | "routine" // is called, has source
  | "group" // holds routines: an Oracle package
  | "attached" // belongs to another object: a trigger
  | "config"; // defined by text or JSON: a dictionary, a lookup, a pipeline

/**
 * One object kind, declared in full by the provider that has it.
 *
 * `id` is an OPEN string, and that is the design rather than a shortcut. DBeaver's
 * `DBSObjectType`, CloudBeaver's `nodeType`, Azure Data Studio's `nodeType` and
 * pgAdmin's `node_type` are all open for the same reason, and JDBC's closed model is
 * the counter-example: it cannot express a trigger, a sequence, a materialized view or
 * a package at all. A ClickHouse dictionary, a Druid lookup and an Oracle package
 * therefore reach the tree through a provider-local declaration and no core change.
 */
export interface ObjectKindSpec {
  readonly id: string;
  readonly role: ObjectRole;
  /** The engine's own word, singular. Rendered as-is. */
  readonly label: string;
  readonly labelPlural: string;
  /** Phase 2. Absent means this kind has no readable definition, so no Source tab. */
  readonly hasSource?: boolean;
  /** Phase 2. The Monaco language id the source renders in. */
  readonly sourceLanguage?: string;
  /**
   * Whether an object of THIS KIND has COLUMNS a reader can be shown (#789, and the restoration
   * of what the flat explorer drew until 0.15.0).
   *
   * Absent and undeclared both read as FALSE, and the name states the scope, for the reason
   * `acceptsRowWrites` states it: the permissive default is wrong when only the provider knows.
   * Read through `kindHasColumns()`. The object tree draws a twisty on an object of a kind that
   * declares this and asks `describeObject` when it is opened; a kind that declares nothing is a
   * leaf, exactly as every object row was before this field existed, so no read is ever derived
   * for it and no twisty opens on nothing.
   *
   * IT IS NOT `role === "relation"`, and that is measured rather than argued. Five declarations
   * in the fleet disagree with the role, all one way: a `config` kind that DOES have columns.
   * PostgreSQL `sequence` answers `last_value`, `log_cnt` and `is_called`, MariaDB `sequence`
   * answers eight columns, a ClickHouse `dictionary` answers its structure out of
   * `system.dictionaries`, a Cassandra `type` answers the UDT's fields, and a Druid `lookup`
   * answers `k` and `v`. Nothing in the fleet declares `relation` and answers no columns, so the
   * role would never withhold a twisty a relation deserved; it would withhold those five and
   * grant one it should not. Oracle's `sequence` is that one, and it is the case that settles the
   * whole question: same kind id as PostgreSQL's, opposite answer, because that provider gates on
   * the role in `OracleSession.describeObject()` (`packages/provider-oracle/src/session.ts`) and
   * PostgreSQL gates on `RELKIND_BY_KIND` in `PostgresSession.describeObject()`
   * (`packages/provider-postgres/src/session.ts`).
   * A rule written above the providers is wrong for at least one engine whichever way it is
   * written, so the provider declares and nothing else decides.
   *
   * The declaration is pinned in BOTH directions, which is what `assertObjectSurface` already
   * does for `hasSource` and what the first issue of this design left half done. Invariant 8 in
   * `tests/helpers/object-surface-conformance.ts` asks the provider's own `describeObject`, for
   * a sample object the provider's own `listObjects` produced: a kind declaring nothing must
   * answer `columns: []`, and a kind declaring this must answer at least one column unless the
   * expectation names it in `columnlessSamples` with the engine fact that makes an empty answer
   * legal.
   *
   * It is a CLIENT GATE, unlike `acceptsSourceEdits`, and the MariaDB lever that field records
   * cannot reach it: the client reads this off the same `ProviderCapabilities` copy that decides
   * which folders draw at all, so a kind missing from that copy has no folder, no object rows and
   * no column rows, and this field can never be wrong about a kind whose folder the reader sees.
   */
  readonly hasColumns?: boolean;
  /**
   * Phase 3. Whether an object of THIS KIND can have its definition text edited and applied
   * back (#789, discussion #778).
   *
   * Absent and undeclared both read as FALSE, and the name states the scope, for the reason
   * `acceptsRowWrites` states it: the permissive default is wrong when only the provider knows.
   * It is NOT conjoined with anything. Read through `kindAcceptsSourceEdits()`.
   *
   * THIS FIELD IS NOT A CLIENT GATE AND NOTHING IN THE BROWSER READS IT. MEASURED end to end
   * through two product routes against a live MariaDB 12.3.2: `POST /api/db/provider-meta`
   * answered the MySQL six for a server whose connected provider serves `package` in full,
   * because that route builds a provider it never connects while `objectKindsFor(version)`
   * (now in MySQL's provider package's session) resolves from a version measured in `connect()`. A client predicate built on the client's
   * capability copy therefore answers for the wrong server. The per-object affordance travels
   * with the READ instead, on `ObjectSourcePart.edit`; this field is the conformance anchor and
   * the census population.
   */
  readonly acceptsSourceEdits?: boolean;
  /** Kinds nested under an object of this kind: a package holds procedures. */
  readonly childKinds?: readonly string[];
  /** This kind hangs off another object rather than off the container: a trigger. */
  readonly attachedTo?: string;
  /**
   * Whether a row write against an object of this kind is meaningful.
   *
   * Absent reads as false, so a kind that declares nothing never appears as an import
   * or inline-edit target. The permissive default is wrong here: writing rows into a
   * view is meaningless on most engines and only sometimes possible on PostgreSQL, and
   * only the provider knows which.
   *
   * The engine-wide `supportsInlineRowEdit` stays, and it is a SEPARATE fact rather than
   * the other half of a conjunction. It gates the results grid's inline row editor
   * (`canEditRows` in `src/components/Studio.tsx`), and no row menu reads it. MongoDB,
   * Couchbase and Cassandra declare it false, and #789 declares a kind that accepts row
   * writes on each of those three, so requiring both would refuse an import all three
   * engines do support.
   * Read this field through `kindAcceptsRowWrites()` in `src/lib/db/object-kinds.ts`,
   * whose name states that scope. The two row menus ask `offersTestDataGeneration()`
   * there for Generate Test Data, which conjoins this field with the engine-wide
   * `supportsTestDataGeneration` rather than with `supportsInlineRowEdit` (#1468).
   */
  readonly acceptsRowWrites?: boolean;
  /**
   * Who enumerates the objects of THIS KIND (#1089 3.4).
   *
   * Absent: the object surface does, so the kind draws a folder in the tree, is counted and
   * listed, and is walked by the `inventory` and `search` routes and by the agent's grounding
   * read. `"key-browser"`: only the Keys panel does, a page at a time, so the kind draws no folder
   * and no walk over all kinds lists it, while `findKind` still resolves it for the Source tab and
   * both edit routes. etcd's `key` is the case: a folder or an inventory entry per key would put
   * every key name in the tree and in plan mode's prompt.
   *
   * Read through `enumerableKinds()` and `keyBrowserKind()` in `src/lib/db/object-kinds.ts`, never
   * inline. A provider that declares it leaves the kind out of `countObjects` and refuses it by
   * name in `listObjects`, and the legacy fleet's source census refused a second such kind, one without `hasSource`
   * and one on capabilities without `keyScan`, until LibreDB, the last legacy engine, moved into its provider package
   * (#3182).
   */
  readonly enumeratedBy?: "key-browser";
  /**
   * Whether the count and the listing of THIS KIND are one read, so a refused count is a refused
   * listing (#1089 3.4, 4.7).
   *
   * Absent reads as false; read through `kindCountIsListing()`. The agent's grounding walk is its
   * reader: for such a kind whose count answered `{ unavailable }` it sends no listing, which would
   * meet the same refusal and lose the whole capture, and carries the sentence as
   * `AgentInventoryKind.unavailable` instead. etcd's `lease`, `user` and `role` declare it, because a
   * user who is not root may list none of them. A kind that declares nothing is walked exactly as
   * before, a refused count and all.
   */
  readonly countIsListing?: true;
  /**
   * Whether THIS KIND's object names may reach a machine surface.
   *
   * Absent: they may, as every kind's always have. `"withheld"`: the object surface lists them to the user, in the
   * tree and the console, and the agent's grounding walk counts the kind and lists none of it, so no name of this
   * kind reaches the model; the inventory carries the count as `AgentInventoryKind.withheldCount`, or marks the kind
   * `withheldUncounted` where a container read gave no count for it. It is for a kind whose names are themselves
   * sensitive, such as stored secrets, whose names often say what they hold.
   *
   * Read through `kindNamesWithheld()` in `src/lib/db/object-kinds.ts`. The walk knows such a kind's size only
   * through its count, so a provider that declares it counts it in `countObjects`. The declaration holds only where
   * no other machine surface lists the kind: the kind's role is not `relation` (MCP's `inspect_schema` and the app's
   * schema read list relations, and `relationKindIds` refuses a withheld one), and every MCP statement tool reads
   * through `queryReadOnly`, so an engine offered to MCP keeps it too (Kubernetes, offered only machine-redacted).
   * The kind's names are withheld from grounding, and masked in `queryReadOnly` output where the provider has one,
   * which the provider declares in `ProviderCapabilities.machineRedaction.maskedNameKinds`; the legacy fleet's source
   * census held that declaration static until LibreDB, the last legacy engine, moved into its provider package
   * (#3182), and the behaviour is the provider's own redaction test.
   */
  readonly machineNames?: "withheld";
  /**
   * The folder this kind is drawn in, between its container and its own folder: Workloads, Config.
   *
   * Absent: the kind's folder hangs directly under the container, as every kind did before this
   * field existed. A group is drawn only where at least two of its kinds apply to the container; with
   * one, that kind's folder sits directly under the container, and with none the group is not drawn.
   * Kinds that share an `id` share the folder, which takes the `label` of the first of them.
   */
  readonly group?: { readonly id: string; readonly label: string };
}

/** One container level. Zero, one or two of these; the engine says which. */
export interface ContainerLevelSpec {
  /** Structural role, used for ordering only. */
  readonly id: "catalog" | "schema";
  /** The engine's own word: Schema, Keyspace, Bucket, Scope, User, Database. */
  readonly label: string;
  readonly labelPlural: string;
}

export interface Container {
  readonly path: readonly string[];
  readonly name: string;
  /** Index into `containerLevels`. */
  readonly level: number;
  /**
   * Whether this container is the one the session is already in (#789).
   *
   * Absent means the engine does not publish the fact, which is most of them: on
   * PostgreSQL a `search_path` names several schemas and none of them owns the session.
   * Oracle is the case this exists for, and there it is not decoration: the connecting
   * user IS a container, every other owner in `ALL_USERS` is a peer of it, and without
   * this a user connecting as `SYSADM` gets an alphabetical list with no indication which
   * entry is their own.
   */
  readonly isSessionDefault?: boolean;
  /**
   * The ids of the enumerable kinds this container holds, when it does not hold all of them.
   *
   * Absent: every enumerable kind applies, which is every engine declared before this field existed.
   * A cluster's cluster-scoped kinds and its namespaced kinds are the case it exists for. Read through
   * `applicableKinds()` in `src/lib/db/object-kinds.ts`: the tree, the inventory and search routes and
   * the agent's grounding walk ask a container only for these, and a provider answers a kind outside
   * them with an error sentence rather than an empty list. An engine whose containers answer it
   * declares `ProviderCapabilities.containersNameKinds`.
   */
  readonly kinds?: readonly string[];
}

/**
 * One piece of an object's key range that this connection may read: a single key, every key
 * under a prefix, or every key from `start` up to but not including `end`, the three shapes an
 * etcd grant reads as (etcd spec 3.4, 4.7).
 *
 * Keys are the engine's own text, never escaped or quoted here, so a reader that writes one into
 * a command quotes it for the place it lands.
 */
export type ObjectReadRange =
  | { readonly key: string }
  | { readonly prefix: string }
  | { readonly start: string; readonly end: string };

/**
 * One object. `path` ADDRESSES it and `name` LABELS it, and they are allowed to differ.
 *
 * `path` is never a joined string: the old flat model spelled a qualified name
 * `"sales.orders"`, and `query-generators.ts` split it back on `.`, so a table literally
 * named `a.b` in `public` generated `"a"."b"`. An array cannot be misread that way.
 */
export interface DatabaseObject {
  /**
   * The container path, then one segment per nesting level down to this object, each
   * segment being the identifier that is UNIQUE WITHIN ITS PARENT.
   *
   * Two consequences, and both are engines this repo serves rather than hypotheticals.
   * A kind that declares `attachedTo` nests under the object it is attached to, so a
   * PostgreSQL trigger is `[schema, table, trigger]`: a trigger name is unique per table
   * and not per schema, and `[schema, trigger]` gives two triggers on two tables one
   * address. A routine's segment carries the engine's own disambiguated form, so an
   * overloaded PostgreSQL function is `["app", "order_total(integer)"]`: PostgreSQL
   * identifies a routine by name AND ARGUMENT TYPES, and a bare `proname` gives two
   * overloads one address.
   *
   * That segment is the argument TYPES and never the parameter names. Overloads differ by
   * types and never by names, so a name adds nothing to identity while making the identity
   * change when somebody renames a parameter, and a segment carrying information
   * irrelevant to identity is wrong even where it round-trips through DDL. PostgreSQL's
   * `pg_get_function_identity_arguments()` is the obvious candidate and is the wrong one
   * for exactly that reason: measured on postgres:18 it answers
   * `order_total(order_id integer)`. See `packages/provider-postgres/src/session.ts` for the
   * expression that is used instead.
   */
  readonly path: readonly string[];
  /**
   * The display label, which is NOT required to equal the last path segment.
   *
   * A tree renders this and addresses with `path`, so the disambiguation the path needs
   * never has to be read by a person: the overloaded function above shows as
   * `order_total` while its path stays unique. Where the two would be the same string,
   * they are, and every relation kind on every engine is in that case.
   */
  readonly name: string;
  readonly kind: string;
  /**
   * The engine's own word for a state a reader should act on, and PRESENT ONLY THEN (#789).
   *
   * Absence means ordinary, not unknown. Oracle publishes `VALID` for nearly every row in
   * a real schema and SQL Server calls almost every trigger `ENABLED`, so a provider that
   * set this field on every object put a badge beside every name that carried no
   * information, and a reader learns to skip a field that is always there. What survives
   * is `INVALID` on an Oracle object and `DISABLED` on a SQL Server trigger: the cases
   * somebody has something to do about.
   *
   * The decision belongs to the PROVIDER and cannot be moved to a reader. Only the
   * provider knows which of its engine's words is the ordinary one, and a renderer that
   * knew the strings `VALID` and `ENABLED` would be a branch on the database type moved up
   * a layer, which this codebase refuses inside `src/lib/db` for the same reason. So a new
   * provider sets this field where its engine reports something notable, in the engine's
   * own vocabulary rather than a normalised one, and leaves it unset otherwise.
   */
  readonly status?: string;
  /** Relations only, and only where the engine counts. */
  readonly rowCount?: number;
  readonly sizeBytes?: number;
  /**
   * The pieces of this object's range the connection may read, PRESENT ONLY WHERE THEY DO NOT
   * COVER IT (etcd spec 3.4, 4.7).
   *
   * Absent means the connection may read the whole object, which is the answer of every engine
   * whose grants never split one. etcd's are the case this exists for: etcd refuses a whole range
   * the caller's grants do not cover, so a user who is not root, granted one key of a prefix
   * group, would meet a permission error on the group's own generated read. The tree click's read
   * and Generate Command are written in the browser from the listed object alone
   * (`generateTableQuery` and `generateSelectQuery` in `src/lib/query-generators.ts`), so the
   * pieces travel with it, and the generated read addresses the first piece rather than the group.
   *
   * A piece can be a single key, which makes this the one field of a listed object that may name
   * one, so it is for those two generators and nothing else: the object tree draws no row, badge
   * or title from it, the agent's inventory walk copies no such field, and `schemaContextOf` in
   * `src/lib/db/detailed-object.ts` leaves it out of the schema the AI panels are handed (etcd
   * spec E13).
   */
  readonly readRanges?: readonly ObjectReadRange[];
}

/**
 * Four facts, not two.
 *
 * A kind that is not declared draws no folder at all: the engine has no such concept.
 * `{ count: 0 }` is the engine answering none. `{ unavailable }` is a read that was
 * refused, carrying the engine's own sentence. All three collapsed into an empty array
 * before this change, and `docs/providers/postgres.md` section 3.1.2 records what that
 * costs a reader on the monitoring side.
 *
 * The fourth is `{ count, sampledFrom }`: a number that is REAL but BOUNDED, because the
 * provider counted what a capped read saw rather than what the engine holds. It is a
 * FLOOR, so the tree badges it `1,204+` and never `1,204`. No engine that answers this way
 * does so for all of its kinds, which is why the state is per KIND and not a provider-wide
 * flag: Redis counts its key groupings from a 1000-key `SCAN` while `FUNCTION LIST` is
 * complete, LibreDB counts `table` and `collection` from a persisted catalog while
 * `keyspace` comes from the bounded key walk, Prometheus counts its metrics from one capped
 * label-values read while its other kinds are counted whole, and Kafka counts its topics
 * from one listing capped at 2,000 names while its consumer groups and brokers are counted
 * whole. MongoDB is NOT one of them: its `countObjects` tallies a complete `listCollections`
 * (#789).
 *
 * `sampledFrom` is the provider's own sentence for what bounded the read, phrased to
 * follow "counted from": `"one 1,000-key SCAN walk"`. It is the same discipline
 * `unavailable` carries, which is that the thing a person reads comes from whoever knows
 * the fact, not from the renderer.
 *
 * ADDITIVE ON PURPOSE. This type is published through `src/exports/types.ts`, so the two
 * existing spellings stay valid unchanged: a required field on `{ count }` would break
 * every external implementer of the provider surface. A consumer that has not heard of
 * the fourth state still reads `.count` off it and gets a number that is true, only
 * imprecise, rather than failing to narrow.
 */
export type KindCount =
  | { readonly count: number }
  | { readonly count: number; readonly sampledFrom: string }
  | { readonly unavailable: string };

export interface ObjectDetail {
  readonly path: readonly string[];
  readonly columns: readonly ColumnSchema[];
  readonly indexes: readonly IndexSchema[] | { readonly unavailable: string };
  readonly foreignKeys: readonly ForeignKeySchema[];
  /** Only where the engine has EXCLUDE constraints (PostgreSQL). Absent elsewhere. */
  readonly exclusionConstraints?: readonly ExclusionConstraintSchema[];
}

/**
 * What a `describeObjects` caller may ask for beyond the default read (#1031).
 *
 * `defaultSql` asks for `ColumnSchema.defaultExpression` on a provider whose catalog does not
 * spell a default as SQL. MySQL is the one such provider today: its catalog reports the
 * VALUE (`abc`, not `'abc'`) and truncates a binary default at its first zero byte, so the
 * SQL text has to come from `SHOW CREATE TABLE`, ONE ROUND TRIP PER TABLE that has a default.
 * Measured on MySQL 26.7.0: 5000 tables cost 2.35 s against 64 ms for the four-statement
 * read, so about 100 s at a 20 ms round trip. That is why it is not the default. SchemaDiff
 * asks, because a migration pastes the text and a snapshot must capture it when taken; the
 * agent's inventory never asks, because it only reads. The caller's `limit` bounds the extra
 * reads as it bounds the objects, and a provider whose catalog already spells SQL ignores it.
 */
export interface DescribeObjectsOptions extends ObjectReadOptions {
  readonly defaultSql?: boolean;
}

/**
 * What an object-surface read of an agent run carries: the run's billed-read allowance (`read-allowance.ts`).
 *
 * The grounding walk reads `countObjects`, `listObjects` and `describeObjects` with no statement budget, so on an
 * engine that bills every read those reads would be the run's only spending that nothing charged. The walk's session
 * of the legacy bridge hands each of them the allowance its drive carries, by reference (`bridgedConsole`'s third
 * input, docs/providers/CONTRACT.md clause C-50), and an engine that bills charges it before every request the read
 * sends and sends nothing when a read carries none; every other engine ignores it. Absent on every other caller, the
 * editor's routes included.
 */
export interface ObjectReadOptions {
  readonly readAllowance?: RunReadAllowance;
}

/**
 * What one bulk column read answered, and whether it was complete (#789).
 *
 * `details` is keyed by `ObjectDetail.path`, which is the only key this surface has: a
 * joined name is what `query-generators.ts` used to split back on `.`, and every
 * dot-splitting defect this epic fixed came from a name standing in for an address. A
 * caller matches these against the objects `listObjects` named, path against path.
 *
 * `truncated` carries the bound the provider actually applied and its own sentence for
 * why, the same two fields `POST /api/db/objects/inventory` answers with. It is present
 * whenever the read stopped short and absent whenever it did not, because a bounded read
 * handed over as a complete one is what makes its reader treat a missing table as an
 * absent one - the #414 defect, measured against the agent. `details.length` never
 * exceeds `truncated.limit`.
 *
 * `limit` is the bound where the bound IS an object count, which is every caller-bounded
 * read. Where the bound is not one - a provider that stops a key walk after a fixed
 * number of KEYS and derives its objects from what it saw - there is no object count to
 * report, and such a provider answers `details.length`, the number the read actually produced. So
 * read `limit` as an upper bound on `details.length` that a caller may not read back as a
 * cap somebody set: `reason` is the field that says WHICH bound bit, and it is the one to
 * show a person. Making the field optional was considered and refused: it is published
 * through `src/exports/types.ts`, every consumer compares against it, and an absent number
 * would buy accuracy on two engines by making the comparison conditional on every engine.
 *
 * `reason` is ONE SENTENCE for one event across every engine, and that is a rule rather
 * than a convention: build the caller's half with `callerBoundTruncationReason()` in
 * `src/lib/db/object-kinds.ts` and never spell it per provider. Eleven implementers wrote
 * three unrelated phrasings for the same bound before this was written down, so the same
 * event read three ways depending on which engine was open, and once the flat surface is
 * gone this sentence is the only thing explaining a short answer. A provider that applies
 * a SECOND bound of its own, a bounded key walk say, names that one in its own words and
 * joins the two: they are two different bounds, not two phrasings of one. The shared
 * conformance guard asks that a caller-bounded batch's reason CONTAIN the shared sentence,
 * never that it equal it.
 */
export interface ObjectDetailBatch {
  readonly details: readonly ObjectDetail[];
  /** Absent when every object of that kind in that container was described. */
  readonly truncated?: { readonly limit: number; readonly reason: string };
}

/**
 * What this text IS, so a reader is never shown a fragment that looks like a statement (#789).
 *
 * CLOSED: two arms, both with producers in the shipped fleet. `complete` runs as given;
 * `partial` is a body or a bare SELECT that does not. PostgreSQL's `pg_get_viewdef`, DuckDB's
 * `macro_definition` and Couchbase's `definition.text` are the measured `partial` producers.
 */
export type ObjectSourceForm = "complete" | "partial";

/**
 * Where this text came from, so a reader is never shown a reconstruction as an original (#789).
 *
 * CLOSED: three arms, each with at least one producer. `stored` is the author's own bytes
 * (SQL Server modules, SQLite's `sqlite_schema.sql`); `regenerated` is the engine rebuilding
 * from its catalog, which PostgreSQL documents as "a decompiled reconstruction, not the
 * original text of the command"; `rendered` is a structured definition this product prints as
 * JSON (a MongoDB view, a search pipeline or template) or as YAML (a Kubernetes object), and the
 * caption names the part's language.
 */
export type ObjectSourceOrigin = "stored" | "regenerated" | "rendered";

/**
 * One text belonging to one object, or the engine's own reason there is none (#789).
 *
 * A UNION and not one shape with an optional `text`, for the reason `KindCount` is a union: a
 * refusal and an empty answer are different facts, and a shape carrying `text?: string` makes
 * them the same value at every call site. The refused arm declares NO `text`, so a value
 * narrowed to it cannot reach an editor buffer. That composition is what DBeaver gets wrong:
 * measured in its source, an unreadable definition reaches a WRITABLE editor holding one
 * comment line.
 *
 * The union closes that path in ONE DIRECTION ONLY, and saying so here is what stops the next
 * implementer from trusting it for the other. MEASURED against tsc 6.0.3 with no cast
 * anywhere: a literal carrying `unavailable` BESIDE `text`, `language`, `form` and `origin`
 * COMPILES as an `ObjectSourcePart`, because TypeScript's excess-property check on a union
 * admits any property declared on ANY member of it. Such a part narrows to the refusal arm, so
 * a provider composing one (spreading a catalog row, or spreading a conditional
 * `{unavailable}` onto a bounded text) would put a refusal sentence over a definition the
 * engine really returned. `assertObjectSurface` refuses that part by name for our own
 * providers, and that is the ONLY refusal standing today. A HOST's answer is unguarded: the
 * embedded seam's runtime shape check, the one `isRenderableShape` in
 * `src/components/object-tree/use-tree-nodes.ts` is the precedent for, is later work in #789
 * Phase 2 and does not exist in this tree.
 *
 * `id` is provider-local. Core reads it as an identity WITHIN ONE DOCUMENT and for nothing
 * else: the part switcher's selection key, and the Source tab's remembered selection. Core
 * never compares it against a literal, never branches on it, and never carries it between two
 * documents.
 *
 * `text` is never empty and never whitespace only. TypeScript cannot express that, so it is a
 * runtime invariant, asserted in `assertObjectSurface` for our own providers and, for a host's
 * answer, by the same shape check that does not exist yet. Where an engine answers empty, the
 * provider emits a REFUSAL carrying the engine's own fact instead.
 */
export type ObjectSourcePart =
  | {
      readonly id: string;
      /** The engine's own word: "Package body", "Specification". Rendered as-is. */
      readonly label: string;
      readonly text: string;
      /** A Monaco language id the installed bundle registers. `plsql`, `tsql` and `cql` are not. */
      readonly language: string;
      readonly form: ObjectSourceForm;
      readonly origin: ObjectSourceOrigin;
      readonly truncated?: { readonly limit: number; readonly reason: string };
      /**
       * Whether THIS PART of THIS OBJECT can be submitted back, as the CONNECTED provider
       * answered it (#789 Phase 3).
       *
       * It lives on the document and not on the client's declaration for the reason
       * `language` does, and the reason is the same measurement: `provider-meta` never
       * connects, so the client's own copy of a declaration can be a different server's.
       *
       * PER PART and not per object, because the fleet has parts of one object with different
       * answers: MEASURED on MariaDB 12.3.2, a `package` SPEC replace destroys the BODY while
       * the BODY replaces cleanly, and MEASURED on Oracle 21.3 the two parts are independently
       * appliable.
       *
       * `offered: false` carries the PROVIDER'S OWN SENTENCE, unprefixed, the same grammar
       * `unavailable` and `truncated.reason` already use. Its day-one producer is the
       * PostgreSQL ownership pre-flight: MEASURED on 18.4, `CREATE OR REPLACE` on somebody
       * else's function is an OWNERSHIP check and not a privilege check, it answers
       * `must be owner of function order_total` with SQLSTATE 42501, and the shipped error
       * mapper turns that into HTTP 500 because the message matches none of its substrings. A
       * user who learns that before typing is the whole point of this field.
       *
       * ABSENT means this provider offers no edit for this part, and only a HOST, a provider
       * that declares no editable kind or a provider package's engine produces absence, because the route deletes the field
       * from any part whose kind fails `kindAcceptsSourceEdits` on the CONNECTED provider, and from
       * every part where the engine's record offers no object edit, as the record of a provider package that does not
       * offer `objects.edit` does not.
       */
      readonly edit?: ObjectPartEdit;
    }
  | {
      readonly id: string;
      readonly label: string;
      /** The engine's own sentence, unprefixed, never a rewrite of it. */
      readonly unavailable: string;
    }
  /**
   * A neutral statement about the object, never a failure: "this engine cannot show X without
   * changing it, so nothing is read here". The viewer draws the sentence as plain text, without the
   * "could not be read" heading the refusal arm gets.
   *
   * A SUPERSET of the refusal arm, and that is the point of its shape: `unavailable` carries the
   * statement's sentence and `statement: true` marks it neutral. Every reader that narrows with
   * `isSourcePartUnavailable` still lands it on the refusal arm, so the host core's check of a
   * refusal (`checkSourceAnswer`) holds for it unchanged: never truncated, never an `edit`, never a
   * `text` beside it.
   * `isSourcePartStatement` is the narrowing that tells the two apart, and it accepts `true` only.
   *
   * The compiler does NOT keep `statement` off the readable arm: a union admits a property any of
   * its members declares, so `{ text, ..., statement: true }` type-checks. Run time closes it, as it
   * closes the text-plus-refusal hybrid: the host core's check, the client's shape check and
   * `assertObjectSurface` refuse a `statement` key on a part without `unavailable`, and the client
   * then refuses the whole document.
   *
   * ADDITIVE ON PURPOSE, for the reason `KindCount` is: this type is published through
   * `src/exports/types.ts`, so the two existing members stay valid unchanged. The cost is not the
   * same as `KindCount`'s, and saying so is what a host needs: a consumer that has not heard of
   * `statement` narrows this member to the refusal arm and shows a neutral fact under "This
   * definition could not be read", a mislabelled fact where an unknown count state degrades only to
   * an imprecise number.
   */
  | {
      readonly id: string;
      readonly label: string;
      /** The statement itself: a neutral fact about the object, never a failure. */
      readonly unavailable: string;
      readonly statement: true;
    };

/**
 * One object's definition, as its provider reads it (#789).
 *
 * `parts` is a NON-EMPTY tuple, which makes a zero-part document a compile error at every
 * provider: there is no shape in which the renderer is handed a document and has nothing to
 * draw. Two spellings satisfy it and no third is accepted: an array literal, and
 * `const parts: [ObjectSourcePart, ...ObjectSourcePart[]] = [first]` plus a conditional push.
 * `rows.map(...)` does not, and casting past it defeats the whole invariant.
 *
 * More than one part is not a special case for one engine: an Oracle package and a MariaDB
 * package are each ONE node over two texts, and core branches on `parts.length` and on nothing
 * else.
 */
export interface ObjectSourceDocument {
  readonly path: readonly string[];
  readonly kind: string;
  readonly parts: readonly [ObjectSourcePart, ...ObjectSourcePart[]];
}

/**
 * Which request is asked for, of an engine whose provider package writes its own requests: the one an object's
 * activation runs (`table`), the one Generate Query writes into a tab (`select`), the one Generate Count Query writes
 * into a tab (`count`), or the one a row action the engine's object model declares for the object's kind runs
 * (`rowAction`). The words are the forms a package's dialect row names
 * its request functions under (`editor.dialect.requestFunctions`).
 */
export type ObjectRequestForm = "table" | "select" | "count" | "rowAction";

/**
 * One of the object's columns as a request is written from it: its name and the type its column reader answered, and
 * nothing else (the SDK's `DialectRequestColumn`, what a package's request function is handed).
 */
export type ObjectRequestColumn = DialectRequestColumn;

/**
 * What a request is written from, one record per form:
 * - a tree click's (`table`), Generate Query's (`select`) and Generate Count Query's (`count`): the object's path, its columns as the tree holds them (an
 *   empty list where it holds none), each a record of a name and a type alone, `namesKey`, true where the path names
 *   one key the key browser opened and left out otherwise, and `readRanges`, the object's readable pieces as the tree
 *   listed them (`DatabaseObject.readRanges`), left out where it listed none;
 * - a row action's (`rowAction`): the object's path, `action`, the id of the row action the row menu offered, and
 *   `kind`, the object's kind, both as the engine's object model declares them, which Studio checks against that model
 *   before the package is called.
 *
 * Neither holds a read-only mode: Studio reads that from the connection the host's server passes. A record rather than
 * arguments, so a host that forwards the record whole carries an input a later dialect needs without a change.
 */
export type ObjectRequestInput =
  | {
      readonly form: "table" | "select" | "count";
      readonly path: readonly string[];
      readonly columns: readonly ObjectRequestColumn[];
      readonly namesKey?: true;
      readonly readRanges?: readonly ObjectReadRange[];
    }
  | {
      readonly form: "rowAction";
      readonly path: readonly string[];
      readonly action: string;
      readonly kind: string;
    };

/**
 * What Studio's server writes an engine's SQL from, for an engine whose provider package names a function of its own
 * at an SQL writing or migration DDL slot (the SDK's `PACKAGE_SQL_WRITING_SLOTS` and `PACKAGE_MIGRATION_DDL_SLOTS`),
 * one record per form:
 * - the result export's SQL forms (`export`): `format`, `sql-insert` or `sql-ddl`; the columns the rows are written by,
 *   `fields`, resolved over every row exported; the rows themselves, as the person sees them, so masked where the page
 *   masks; `firstRow`, the index among every row exported of `rows[0]`, which a skipped row's comment numbers from, so
 *   an export sent in row chunks names each row as one sent whole does; the tab's title, `tabName`, and the statement
 *   that read the rows, `query`, where the rows are the tab's own, which name the table; and the declared column types,
 *   `columnTypes`, where the result declared them;
 * - the schema diff's migration (`migration`): the diff;
 * - the inline edit's bound values (`bound-edit`): the edits of one row that are not NULL, in their order, each the text
 *   it writes and its column's declared type, null where the result declared none.
 *
 * None holds a connection, which the route or the host's server passes beside it. A record rather than arguments, as
 * `ObjectRequestInput` is.
 */
export type SqlWritingInput =
  | {
      readonly form: "export";
      readonly format: "sql-insert" | "sql-ddl";
      readonly fields: readonly string[];
      readonly rows: readonly Readonly<Record<string, unknown>>[];
      readonly firstRow: number;
      readonly tabName: string;
      readonly query?: string;
      readonly columnTypes?: Readonly<Record<string, string>>;
    }
  | { readonly form: "migration"; readonly diff: SchemaDiff }
  | {
      readonly form: "bound-edit";
      readonly edits: readonly { readonly text: string; readonly declaredType: string | null }[];
    };

/**
 * What Studio's server answers for a `SqlWritingInput`: the export's or the migration's text (`{ text }`), or for the
 * bound edits each edit's SET right-hand side in their order and the values those bind (`{ values, binds }`), the
 * placeholders numbered from one in the order the binds are listed, so the browser binds them first, before its key.
 */
export type SqlWritingAnswer =
  | { readonly text: string }
  | { readonly values: readonly string[]; readonly binds: readonly string[] };

export type ObjectPartEdit = { readonly offered: true } | { readonly offered: false; readonly reason: string };

/**
 * The MECHANISM an apply uses, and never its consequence (#789 Phase 3).
 *
 * A CLOSED union of six, one member per shipping mechanism measured in wave 1a, and the two
 * destructive members of that vocabulary are deliberately absent so that no plan can carry one:
 * `capture-and-restore` CAN lose the object because the restore can fail, and `drop-then-create`
 * loses it by construction. Ruling 1b's first clause is therefore a compile-time property of
 * this union rather than a review checklist, and a later phase that wanted one would have to add
 * a member, which is a deliberate act with a failing census attached.
 *
 * `replace-in-place-with-collateral-loss` is NOT a member, for a stronger reason than economy: a
 * plan whose `consequences` is non-empty IS that class, so there is no innocent-looking label a
 * provider could pair with a silent collateral.
 *
 * CLOSED rather than an open string, against this repository's own precedent for
 * `ObjectKindSpec.id`, and the cost is that a host whose engine has a seventh mechanism has
 * nothing to name. It is closed anyway because the module docblock in
 * `src/lib/db/operations/execution.ts` states the audit's rule, that "the audited action is the
 * registry-RESOLVED descriptor id, never the caller's raw operation string", and this value is
 * what an apply's audit event carries in `action`.
 *
 * NOTHING IN `src/lib/db` OR IN CORE MAY SWITCH ON IT. Three things read it: the preview
 * caption, the audit's `action`, and the census. A member with no producer is therefore not a
 * line of code and costs nothing under the 100 percent line gate.
 *
 * Day-one producers: `guarded-atomic-batch` on PostgreSQL 18.4, `replace-in-place-statement` on
 * Trino 476, `replace-in-place-command` on Redis 8.10.0. The other three are named with their
 * first producer in the provider docs and in the census.
 */
export type ObjectEditStrategy =
  | "guarded-atomic-batch"
  | "transactional-replace"
  | "replace-in-place-statement"
  | "replace-in-place-command"
  | "alter-in-place"
  | "temp-name-test-create";

/**
 * Where one piece of the executed text came from (#789 Phase 3).
 *
 * `start` and `end` are 0-based UTF-16 code-unit offsets into the USER'S PART TEXT, the
 * half-open range the string methods take.
 *
 * A MAP and not a scalar prefix length, and the requirement is measured three times: on
 * PostgreSQL 18.4 the same body error is `position 23` bare and `position 63` assembled, prefix
 * 40; Trino 476 splices ` OR REPLACE` INSIDE the first line, so the user's text is not a suffix
 * of anything; and a temp-name test create REPLACES a range, which on Oracle 21.3 shifted
 * `USER_ERRORS.POSITION` from 45 to 63 for the same error, a delta a prefix cannot express.
 */
export type ObjectEditSegment =
  | { readonly from: "provider"; readonly text: string }
  | { readonly from: "user"; readonly start: number; readonly end: number };

/**
 * ONE ROUND TRIP. A round trip may carry more than one statement, and that distinction is
 * load-bearing rather than pedantic: MEASURED on PostgreSQL 18.4, a guard block and a
 * `CREATE OR REPLACE` travelling in ONE parameterless `client.query()` run inside the engine's
 * implicit transaction, so a failure anywhere aborts everything and the function keeps the same
 * `oid` and the same `xmin`.
 *
 * The plan NEVER carries parameters, and binding one does not degrade the atomicity, it refuses
 * it: MEASURED, `42601 cannot insert multiple commands into a prepared statement`. An identifier
 * position takes no bind on any engine and a routine body is not a value, so nothing is lost.
 *
 * `text` is AUTHORITATIVE and is what executes, per ruling 1a. `segments` is the coordinate map
 * and never a second source of the bytes, and `renderSegments` in `src/lib/db/object-edit.ts`
 * pins them together.
 */
export interface ObjectEditStep {
  readonly text: string;
  /** A Monaco language id the installed bundle registers, so the preview highlights what runs. */
  readonly language: string;
  readonly segments: readonly [ObjectEditSegment, ...ObjectEditSegment[]];
}

/**
 * The exact artifact ONE apply sends (#789 Phase 3).
 *
 * TWO ARMS AND NOT A STRING, needed on day one rather than deferred: Redis 8.10.0 is in the
 * day-one set and its apply is `FUNCTION LOAD REPLACE <library code>`, a COMMAND and not a
 * statement, whose reply is the library name the server read out of the shebang. Rendering that
 * as pseudo-SQL would be a lie about what runs, and `medium` is what stops the preview pane
 * having to guess.
 *
 * The command arm's last two fields are OPTIONAL and additive, so a unit that sets neither, which
 * Redis's is, keeps its wire shape and its preview byte for byte. etcd's value edit is the case
 * that needs them (etcd spec 3.4, 4.5): one `Txn` whose failure branch reads the key back, so a
 * literal read follows the payload, and whose payload is a key's value and not library code.
 */
export type ObjectEditUnit =
  | { readonly medium: "statement"; readonly steps: readonly [ObjectEditStep, ...ObjectEditStep[]] }
  | {
      readonly medium: "command";
      /** The command verb as the engine names it: "FUNCTION". */
      readonly name: string;
      /** The literal tokens before the payload: ["LOAD", "REPLACE"]. */
      readonly arguments: readonly string[];
      /** The one argument carrying the user's text. */
      readonly payload: ObjectEditStep;
      /**
       * The literal tokens after the payload, sent with the rest: etcd's ["get", "/app/cfg"].
       * Absent, or empty, means none.
       */
      readonly trailing?: readonly string[];
      /**
       * What the payload is, for the preview's summary line: etcd's "value". It is never sent.
       * Absent reads "library code", the words the summary used before the field existed.
       */
      readonly payloadLabel?: string;
    };

/**
 * A session setting this plan depends on, and what the apply does about it (#789 Phase 3,
 * ruling 2e).
 *
 * Every field is the engine's own spelling: `setting` is the name the engine uses and `value` is
 * the value that was read, or the value that will be set.
 *
 * TWO ARMS, and the axis is WHAT THE APPLY DOES, because the two have different safety
 * properties and the preview has to say which one a reader is looking at.
 *
 * `asserted` is READ AT BUILD AND COMPARED AT APPLY, and it never writes. Day-one producer:
 * PostgreSQL's `check_function_bodies`, a GUC any borrower of the pooled connection can turn
 * off, and with it off the engine accepts a body it would otherwise reject, which would be a
 * successful apply storing a definition that cannot run.
 *
 * `pinned` is SET FOR THE DURATION OF THE APPLY'S OWN ROUND TRIP and is gone when it ends. Day-one
 * producer: PostgreSQL's `search_path`, and it exists because MEASURED on 18.4 a `LANGUAGE sql`
 * body and a `BEGIN ATOMIC` body are name-resolved at CREATE time against the session path,
 * while a `LANGUAGE plpgsql` body is not, and MEASURED through the product a `SET` issued by one
 * Studio user's request is read back by every later request on the same `connection.id`,
 * including another user's. So the same edit would succeed or fail depending on who used the
 * connection last. A deterministic refusal the user can act on beats a non-deterministic success.
 *
 * A `pinned` arm may NEVER be implemented with a bare `SET`. The pin is issued inside the same
 * implicit transaction as the write, which is what makes it invisible to the next borrower, and
 * `packages/provider-postgres/tests/integration/postgres-provider.test.ts` proves that by reading the setting back on the
 * SAME cached provider after the apply. `pg_proc.proconfig` is NULL for a function that does not
 * declare its own `SET search_path`, so there is no catalog fact to restore and nothing to
 * restore it to: the pin is the answer, not a workaround for a missing restore.
 *
 * The limit, stated because a reader will otherwise over-read the `asserted` arm: comparing
 * equality catches a session that MOVED between the build and the apply. It does not catch one
 * that was already polluted when the build read it.
 */
export type ObjectEditSessionPin =
  | { readonly mode: "asserted"; readonly setting: string; readonly value: string }
  | { readonly mode: "pinned"; readonly setting: string; readonly value: string };

/**
 * How this apply detects that the object moved between the read and the write (H3, #789 Phase 3).
 *
 * THREE STATES, and the axis is WHAT THE APPLY WILL DO rather than whether a token exists,
 * because that is the thing the user acts on and because two engines with a token have different
 * safety properties. `guarded` closes the window: the comparison and the write are one atomic
 * unit and a mismatch aborts before anything is written. `compared` narrows it: the apply
 * re-reads and compares in its own round trip, and another session can still get in between.
 * `unavailable` is said OUT LOUD and is never collapsed into absence, because `revision?: string`
 * cannot express "this provider cannot produce one" in either of its spellings.
 *
 * `basis` is the engine expression the comparison is over, so a reader of a plan can see what was
 * hashed and two tokens from two engines can never be compared by accident. Core never compares
 * two tokens, never parses one, and never carries one between two plans.
 *
 * `scope` exists because DuckDB v1.5.5's candidate token is `view_oid`/`function_oid` plus the
 * text and is valid only inside one connection, since the oid is reassigned at catalog load.
 * `connection` has NO day-one producer, and a later phase may not trust it without an identity
 * for the PROVIDER INSTANCE, which `getOrCreateProvider` does not mint: it caches one instance
 * per `connection.id` and a reconnect replaces it silently.
 *
 * Recorded plainly, as H3 requires: a token NARROWS the window and does not close it, only a
 * transaction or a lock closes it, and of the day-one three only PostgreSQL has one across the
 * read and the write. The `conflict` outcome exists because even a closed window is not enough:
 * MEASURED on 18.4, `tuple concurrently updated` refuses a well-formed, UP-TO-DATE apply purely
 * on timing.
 */
export type ObjectEditRevision =
  | {
      readonly check: "guarded";
      readonly token: string;
      readonly basis: string;
      readonly scope: "server" | "connection";
    }
  | {
      readonly check: "compared";
      readonly token: string;
      readonly basis: string;
      readonly scope: "server" | "connection";
    }
  | { readonly check: "unavailable"; readonly reason: string };

/** A catalog surface and the value it answered, both as the engine spells them. */
export interface ObjectEditCatalogFact {
  readonly source: string;
  /** Never empty. The route refuses an empty one: a NULL comment means NO consequence, not an empty one. */
  readonly observed: string;
}

/**
 * What a SUCCESSFUL apply of this shape destroys (ruling 1b amended, #789 Phase 3).
 *
 * Eight members, one per measured path, and the engine and version for each is in the comment
 * beside it so a reader never has to take the class name on trust.
 */
export type ObjectEditConsequenceClass =
  /** Redis 8.10.0: the unit is the LIBRARY, and a body registering fewer functions deletes the others and reports success. */
  | "replaces-whole-container"
  /** MariaDB 12.3.2: CREATE OR REPLACE PACKAGE on the SPEC destroys the BODY, on byte-identical spec text. */
  | "destroys-sibling-part"
  /** DuckDB v1.5.5: CREATE OR REPLACE MACRO replaces the NAME and deletes every other overload. */
  | "destroys-overloads"
  /** SQL Server 16.0.4265.3: an indexed view loses its clustered index on a byte-identical body. */
  | "destroys-index"
  /** DuckDB v1.5.5: a byte-identical view replace discards the view's COMMENT. */
  | "destroys-comment"
  /** PostgreSQL 18.4 and Trino 476: an ARGUMENT TYPE change creates a second object and every call site fails 42725. */
  | "forks-object"
  /** MySQL 26.7.0 and MariaDB 12.3.2: a stripped DEFINER moves the object to the pooled Studio credential, silently. */
  | "transfers-security-principal"
  /** SQL Server: an ANSI_NULLS OFF module applies cleanly and `equal` becomes `not-equal`, with no error. */
  | "changes-module-semantics";

/**
 * NO SENTENCE FIELD, on purpose, and this inverts the repository's usual grammar deliberately.
 *
 * Where a refusal carries the ENGINE'S own words (`KindCount.unavailable`,
 * `ObjectSourcePart.unavailable`), an engine produced the sentence. Here no engine produces one:
 * the warning is OUR inference from a catalog VALUE, and letting a provider write prose is
 * letting a provider write an inference in a measurement's voice. That exact defect is shipped in
 * this tree, in a security docblock, beside a real measurement about a different thing, and it is
 * MEASURED FALSE. So core renders the sentence, from the class and the fact, in
 * `describeConsequence()`.
 */
export interface ObjectEditConsequence {
  readonly loses: ObjectEditConsequenceClass;
  readonly fact: ObjectEditCatalogFact;
}

/**
 * What a preview IS, as a value: the exact artifact an apply will send, issued by the provider
 * that will send it (ruling 1a, #789 Phase 3).
 *
 * The preview is not a copy of this plan, it is a FIELD of it: the dialog renders `unit` and the
 * apply sends `unit`, so byte-identity between what the reader approved and what executed is
 * structural rather than asserted. Nothing here is re-derived at apply time, and that is not a
 * preference: MEASURED, a rebuild depends on the server version, on the object's current
 * definition and on session state another borrower of the same pooled connection can change
 * between the two calls, all of which move with no attacker and no bug.
 *
 * The plan is READABLE and UNFORGEABLE, which are different properties. "Opaque" in ruling 1a is
 * read as "the client may not MINT or ALTER a plan" rather than "the client may not READ one".
 * The integrity envelope is the ROUTE's (`planToken`) and not a field here, because an embedded
 * host returns this same type and has no key.
 *
 * `planVersion` is bumped whenever the digest walk changes, so a plan minted by one process and
 * applied against another inside the TTL is REFUSED rather than mis-verified.
 */
export interface ObjectEditPlan {
  readonly planVersion: 1;
  /** Server-minted, opaque, and the audit's correlationId. Identifies one edit and never a session or a user. */
  readonly planId: string;
  readonly issuedAt: string;
  /**
   * A digest of the SERVER this plan was built against, not of the connection's id.
   *
   * MEASURED, `resolveServedConnection()` in `src/lib/seed/resolve-connection.ts` returns a non-seed
   * inline connection object verbatim, `id` included, and the browser drove it: a made-up id with
   * different credentials connected as them. So `connection.id` is a string the caller typed on the
   * majority path, and binding to it would be vacuous for exactly the case the binding exists for.
   * The fingerprint is a hash over a length-framed walk of the RESOLVED connection's `type`,
   * `host`, `port`, `database` and `user`, which are the fields that decide which server and which
   * principal. Stated as a limit rather than left to be discovered: it does not catch a different
   * server that answers on the same host and port.
   */
  readonly connectionFingerprint: string;
  readonly type: DatabaseType;
  readonly path: readonly string[];
  readonly kind: string;
  /**
   * WHICH part. Required by the ENGINE and not by tidiness: MEASURED on Oracle 21.3 a package's
   * two parts are independently appliable and MEASURED on MariaDB 12.3.2 they are not, and both
   * facts are unstateable by a method that does not know which text it was handed.
   */
  readonly partId: string;
  readonly strategy: ObjectEditStrategy;
  readonly unit: ObjectEditUnit;
  readonly session: readonly ObjectEditSessionPin[];
  readonly revision: ObjectEditRevision;
  readonly consequences: readonly ObjectEditConsequence[];
}

/**
 * The definition the BUILD read, for the preview's LEFT side (#789 Phase 3).
 *
 * It is NOT a field of the plan and that placement is arithmetic rather than taste. The apply
 * request carries the plan, and MEASURED, Next 16.3.4 clones every request body for middleware at
 * exactly 10,485,760 bytes and TRUNCATES above it. One maximal part is 1,000,000 UTF-16 code
 * units, up to 4 MB as UTF-8 and up to 6 MB once JSON-escaped, so a plan carrying the unit AND the
 * pre-image would be about 12 MB inbound and would be silently cut. The build RESPONSE is outbound
 * and subject to no such clone, so the pre-image rides beside the plan in the response and never
 * inside it.
 *
 * Why it exists at all: the dialog's left side must be the definition the BUILD read and never the
 * text the tab has been showing. A left side taken from the tab hides a change somebody else made
 * while the tab sat open, which is the whole shape of the failure this phase exists to prevent.
 */
export interface ObjectEditPreimage {
  readonly text: string;
  readonly language: string;
  readonly truncated?: { readonly limit: number; readonly reason: string };
}

/** Why a build would not issue a plan. */
export type ObjectEditRefusalClass =
  /** The submitted text does not name the object the plan is addressed to. Day-one producer: all three engines. */
  | "identity"
  /** The caller may not write this object. Day-one producer: PostgreSQL ownership, MEASURED `must be owner of function order_total`, 42501. */
  | "privilege"
  /** The text is wrong, or would fork. Day-one producers: PostgreSQL 42601 and 42P13, Trino argument-type fork. */
  | "definition"
  /** A precondition this design placed failed: the revision moved inside the guard, or a session pin did not hold. */
  | "guard"
  /** The engine or the connector will not do this at all. MEASURED on Trino 476: NOT_SUPPORTED, errorCode 13, on `memory`. */
  | "unsupported";

/**
 * Where a refusal points, in the coordinates of the text the USER submitted (#789 Phase 3).
 *
 * THREE ARMS AND NOT AN OPTIONAL PAIR, and the third is the one that matters. MEASURED with a
 * control in a real browser: an UNCORRECTED coordinate handed to `setModelMarkers` did not throw,
 * did not warn and did not look wrong, because Monaco silently CLAMPED it to the end of the model,
 * and the marker sat at line 10 column 1 while the real error was at line 7 column 3. Nothing in
 * the platform catches that. So a coordinate the provider cannot place inside the user's own text
 * is `outside`, which the dialog renders as a sentence, and never a number the client will clamp.
 *
 * 1-based on both axes, which is what `IMarkerData.startLineNumber` and `startColumn` take. TWO
 * conversions sit between the engine and this value and BOTH are the provider's:
 * `model.getPositionAt()` is 0-based and PostgreSQL's `position` is a 1-based CHARACTER offset
 * that arrives as a STRING although `QueryError.position` is typed `number`.
 */
export type ObjectEditPosition =
  | { readonly within: "user"; readonly line: number; readonly column: number }
  | { readonly within: "outside" }
  | { readonly within: "none" };

export interface ObjectEditRefusal {
  readonly refusal: ObjectEditRefusalClass;
  /** The engine's own sentence where an engine spoke, unprefixed. The provider's where the provider refused. */
  readonly sentence: string;
  /** The engine's own identifier AS DATA: SQLSTATE "42P13", a Trino errorName, a MySQL errno. Absent where the engine publishes none. */
  readonly code?: string;
  /** The engine's own hint, kept because the shipped mapper destroys it: PostgreSQL's "Use DROP FUNCTION app.f_demo(integer) first." */
  readonly hint?: string;
  readonly at: ObjectEditPosition;
}

/**
 * What a build answered (#789 Phase 3).
 *
 * `refuse` is a first-class member of the strategy vocabulary and not the absence of one, so it is
 * an ARM and not a throw. The union narrows on a LITERAL discriminant rather than on property
 * presence, so a hybrid carrying both narrows to the arm it declares rather than to whichever
 * property a predicate tested first, and the route refuses the hybrid outright.
 */
export type ObjectEditBuild =
  | { readonly built: true; readonly plan: ObjectEditPlan; readonly preimage: ObjectEditPreimage }
  | { readonly built: false; readonly refusal: ObjectEditRefusal };

/** The server's text for that part as the conflict check read it, for the diff H3 requires. */
export interface ObjectEditCurrentText {
  readonly text: string;
  readonly language: string;
  readonly truncated?: { readonly limit: number; readonly reason: string };
}

/**
 * What an apply DID, as the engine answered it (#789 Phase 3).
 *
 * Seven arms and none of them is a boolean, because a boolean records the wrong fact three
 * different ways: a log saying `success` for an apply that also destroyed something the reader was
 * not shown is false; `tuple concurrently updated` refuses a well-formed, up-to-date apply purely
 * on timing; and an apply whose answer never arrived has no truth value at all.
 *
 * A PROVIDER DOES NOT THROW FOR A VERDICT ITS ENGINE REACHED. It RETURNS one of these, which is
 * what makes "a deliberate engine refusal is never a 500" a property of this type rather than of a
 * mapping table. MEASURED against the mapper this repository had when this type was written: `42501`
 * became HTTP 401 "Authentication failed: permission denied for schema app" for a credential that is
 * connected and correct, `42P13` became HTTP 500, and SQLSTATE, `hint`, `severity`, `detail` and
 * `where` were all destroyed. Exceptions stay for what they are for, a programming error or an
 * unexpected driver fault.
 */
export type ObjectEditOutcome =
  /** The engine replaced the addressed object and destroyed nothing else. */
  | { readonly outcome: "applied"; readonly revision: ObjectEditRevision; readonly duration: number }
  /**
   * The engine replaced the addressed object AND destroyed something else, and the plan warned
   * about it and the caller acknowledged it.
   *
   * `lost` is a catalog fact READ AFTER the apply, never a restatement of the warning: the plan
   * said what WOULD be lost, this says what WAS. NON-EMPTY TUPLE, so an outcome that claims a
   * collateral and names none is a compile error at every provider.
   *
   * Day-one producer: Redis 8.10.0, where the provider reads `FUNCTION LIST LIBRARYNAME <n>`
   * before the load and after it and the difference is the set of functions that disappeared.
   * MEASURED: a body carrying only the edited function DELETED the sibling function and reported
   * success. No Lua parser is involved anywhere.
   */
  | {
      readonly outcome: "applied-with-collateral";
      readonly lost: readonly [ObjectEditConsequence, ...ObjectEditConsequence[]];
      readonly revision: ObjectEditRevision;
      readonly duration: number;
    }
  /**
   * The engine accepted the text and the ADDRESSED object is not what changed.
   *
   * MEASURED on Redis 8.10.0: a CONSISTENT rename of a library and its functions succeeds, the
   * reply is the NEW library name, and the original library is still there and still answering.
   * MEASURED on PostgreSQL 18.4: `CREATE OR REPLACE FUNCTION` with a changed argument type
   * produces a SECOND `pg_proc` row and leaves the original untouched, and every call site then
   * fails `42725 is not unique`. Without this arm the reader sees a success, the pane re-reads the
   * ORIGINAL address and shows the ORIGINAL text, their edit has vanished from the screen, and the
   * audit carries one row saying the addressed object was edited.
   *
   * `undone` says whether the engine let this design take it back. PostgreSQL's post-condition
   * raises inside the same implicit transaction, so the fork is rolled back and `undone` is true.
   * Trino has no transaction, so `undone` is false and the second object is there.
   */
  | {
      readonly outcome: "applied-elsewhere";
      readonly undone: boolean;
      /** The engine's own name for what it did write, where the engine says: Redis's reply is the library name it read from the shebang. */
      readonly wrote?: string;
      readonly duration: number;
    }
  /**
   * The object moved between the read and the write. NOTHING was executed.
   * `current` is REQUIRED: a detector that cannot show what it found asks the reader for trust,
   * and H3 asks for a diff.
   */
  | {
      readonly outcome: "conflict";
      readonly conflict: "object-changed";
      readonly current: ObjectEditCurrentText;
      readonly duration: number;
    }
  /**
   * The engine refused a well-formed, UP-TO-DATE apply on CONCURRENCY, not on content. Nothing
   * changed and the SAME plan may be sent again.
   *
   * A separate arm from `object-changed` because the reader's next action differs: this one is
   * "do it again" and that one is "look at the diff". MEASURED through the product: two
   * overlapping applies of one object answered `tuple concurrently updated`, HTTP 500
   * `DATABASE_ERROR`, after blocking for 2.8 seconds.
   */
  | {
      readonly outcome: "conflict";
      readonly conflict: "engine-refused-concurrent";
      readonly sentence: string;
      readonly code?: string;
      readonly duration: number;
    }
  /**
   * The engine refused the write, or Studio did before sending anything, in Studio's own sentence (a `guard` or
   * `privilege` refusal). Nothing changed.
   */
  | { readonly outcome: "refused"; readonly refusal: ObjectEditRefusal; readonly duration: number }
  /**
   * The statement was SENT and the engine's answer never arrived: a timeout, a cancellation, a
   * dropped socket, or any throw out of `applyObjectEdit`.
   *
   * `committed: "unknown"` is the day-one answer on all three engines, because no day-one strategy
   * wraps its own transaction. `"rolled-back"` may be claimed ONLY by a provider that opened and
   * closed the transaction itself, which is `transactional-replace`.
   *
   * There is NO `retryable` field on this type and no retry advice in it. MEASURED on the general
   * query path (`POST /api/db/query`), which routes through `mapDatabaseError`: since #1145 a
   * PostgreSQL statement timeout answers HTTP 504 `TIMEOUT_ERROR` `retryable: true`, the same as
   * a provider package's failure of the `timeout` kind (Trino's `mapTrinoError` in
   * `packages/provider-trino/src/errors.ts`). The apply route
   * (`edit-apply/route.ts`) deliberately does NOT inherit that 504: it always answers 200 and never
   * carries a `retryable` flag, because a client that retries an apply whose disposition is unknown
   * applies twice. A PostgreSQL apply-time timeout does not even reach this `interrupted` arm —
   * `classifyApplyFailure` reads its SQLSTATE `57014`, which is not in `APPLY_VERDICT_BY_SQLSTATE`,
   * so `verdict` is `undefined` and the outcome is `refused` with the `definition` class.
   */
  | {
      readonly outcome: "interrupted";
      readonly committed: "unknown" | "rolled-back";
      readonly sentence: string;
      readonly duration: number;
    };

export interface ObjectEditRequest {
  readonly path: readonly string[];
  readonly kind: string;
  readonly partId: string;
  /** The reader's edited text for THAT part. Never assembled, never split, never escaped. */
  readonly text: string;
}
