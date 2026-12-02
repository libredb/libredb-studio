/**
 * The types of an SQL dialect's agent members (docs/providers/CONTRACT.md, clauses M-32, M-67 and M-68): what a
 * statistics read answers and how it is read back, how a table profile is composed, and the signature of each function
 * a package exports for a dialect slot Studio calls.
 */
import type { CatalogRows, ComposedKindResolver, TableIndex } from "./catalog-rows";
import type { AgentCatalogSelector } from "./composed-sql";

/** One column's distribution, exactly as the engine reported it. Nothing is derived here. */
export interface AgentColumnEstimate {
  readonly column: string;
  /**
   * The engine's distinct estimate. Positive is a count of distinct values; negative is a ratio of the row count, the
   * spelling of an engine whose column distinctness scales with the table. `null` is no estimate at all.
   */
  readonly distinct: number | null;
  /** Fraction of rows that are NULL, 0..1, or `null` where the engine holds none. */
  readonly nullFraction: number | null;
}

export interface AgentTableEstimate {
  /** The engine's row estimate, or `null` where it has never counted this table. */
  readonly estimatedRows: number | null;
  /** Empty where the engine records no per-column distribution, or none this read can reach. */
  readonly columns: readonly AgentColumnEstimate[];
}

/** How one engine's statistics are read back: its dialect's statistics member. */
export interface AgentStatisticsReading {
  /** The statement that asks whether the engine holds any statistics, or `null` where none is needed. */
  readonly probe: string | null;
  /** The estimates, keyed by the same qualified name the inventory uses, from the statistics read's rows. */
  readonly build: (rows: readonly Record<string, unknown>[]) => Map<string, AgentTableEstimate>;
  /** The engine's absolute limit, said once ahead of the fence rather than implied by a gap per column. */
  readonly limitNote?: string;
}

/**
 * How one engine composes a table profile, one aggregate over one scan: its shape tests in its own spelling, and the
 * type patterns of the columns it leaves out. Studio passes the shapes' own constants into the shape tests.
 */
export interface AgentProfileComposition {
  /** The shape tests, each over an already-quoted column reference, in this engine's spelling. */
  readonly shapeTests: {
    readonly email: (quotedColumn: string, likePattern: string) => string;
    readonly digitRun: (quotedColumn: string, runLength: number) => string;
  };
  /**
   * Types with no equality operator, so a distinct count refuses them. An exclusion rather than an allowlist of
   * comparable types, since the comparable set is open.
   */
  readonly incomparableType: RegExp;
  /**
   * Types the engine refuses to count at all, so the column is left out whole: one such column would fail the one
   * aggregate and with it every other column's statistics. Absent where the engine counts every type.
   */
  readonly uncountableType?: RegExp;
}

/**
 * A catalog composer a package exports for one of the slots `agent.overlay.dialect.catalogRead.compose` names: the
 * selector, and the literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`), which `equalsClause`
 * takes; it answers one statement.
 */
export type AgentCatalogComposer = (selector: AgentCatalogSelector, quoteLiteral: (value: string) => string) => string;

/** The fold a package exports for `agent.overlay.dialect.catalogRead.declaredSchema`. */
export type AgentDeclaredSchemaFold = (schema: string) => string;

/** The email shape test a package exports for `agent.overlay.dialect.profileComposition.shapeTests.email`. */
export type AgentEmailShapeTest = AgentProfileComposition["shapeTests"]["email"];

/** The digit run shape test a package exports for `agent.overlay.dialect.profileComposition.shapeTests.digitRun`. */
export type AgentDigitRunShapeTest = AgentProfileComposition["shapeTests"]["digitRun"];

/** The statistics builder a package exports for `agent.overlay.dialect.statistics.build`. */
export type AgentStatisticsBuilder = AgentStatisticsReading["build"];

/**
 * The capture builder a package exports for `agent.overlay.dialect.catalogCapture.build`: the rows of each kind the
 * capture states, read in its order, and the resolver of the engine's word for a relation; it answers the tables those
 * rows read as, keyed by each table's own name.
 *
 * Studio calls it synchronously, with `this` undefined, and it answers at once, never a promise. The rows it is handed
 * are frozen copies, so a write into a list or a row throws; the map that holds them is the builder's own copy, so a
 * write into it changes neither the run's rows nor the count of rows its answer is bounded by. The resolver answers
 * only during the call: it keeps neither argument past its return, since the resolver throws from then on, and a
 * table's `kind` is one the resolver answered in that call, or absent.
 */
export type AgentCaptureBuilder = (rows: CatalogRows, kindOf: ComposedKindResolver) => TableIndex;
