/**
 * libSQL's agent overlay functions: the eight names its manifest states under `agent.overlay.dialect` beside its plan
 * reading's, which ./plan serves, all served in the record's function table (`LIBSQL_FUNCTIONS`), which Studio calls
 * from its own copy of the table to compose agent mode's catalog reads, its table profile's shape tests and its
 * statistics reading. Every other overlay member, the plan estimate's prefix, the statistics probe and its limit note
 * and the profile's incomparable types, is data in the manifest.
 *
 * libSQL embeds SQLite, so every statement here is SQLite's, and each was run on sqld 0.24.33 (SQLite 3.45.1) with a
 * read-only token: the catalog reads off `sqlite_master`, the statistics probe, `EXPLAIN QUERY PLAN` and the table
 * profile's `LIKE` and `GLOB` counts all answered. The server refuses `ANALYZE` for every token, so `sqlite_stat1`
 * exists only in a database that brought one with it, and the probe reads its absence as statistics absent. The
 * manifest states no grounding capture: it would read through the agent's read-only path, which only a read-only token
 * opens, and plan mode grounds on a connection whose token may write.
 *
 * On 2026-11-01 libSQL (sqld 0.24.33, through a read-only token) ran a bare `VALUES`, `EXPLAIN` and `EXPLAIN QUERY
 * PLAN`, and answered `TABLE` and `EXPLAIN ANALYZE` with a syntax error as SQLite does, which the manifest's read query
 * forms follow. The statistics reading costs two statements of an agent run's budget here, the probe and the read.
 */
import {
  type AgentCatalogComposer,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  type AgentDeclaredSchemaFold,
  type AgentDigitRunShapeTest,
  type AgentEmailShapeTest,
  type AgentStatisticsBuilder,
  type AgentTableEstimate,
  assertSelector,
  equalsClause,
  numeric,
  text,
} from "@libredb/provider-sdk/agent";
import { planStatement, renderPlan, summarisePlan } from "./plan";

/** libSQL's only schema: the server refuses `ATTACH` for every token, so `main` is the whole set. */
const LIBSQL_ONLY_SCHEMA = "main";

/** libSQL serves one schema, and a selector naming another is refused rather than quietly read as `main`. */
function assertLibsqlSchema(selector: AgentCatalogSelector): void {
  if (selector.schema === undefined) return;
  const schema = assertSelector(selector.schema, "schema");
  if (schema.toLowerCase() !== LIBSQL_ONLY_SCHEMA) {
    throw new AgentComposedSqlError(
      `libSQL serves one schema on the agent path ("${LIBSQL_ONLY_SCHEMA}"), so "${schema}" cannot be selected`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
}

/**
 * The tables and views with their DDL, which serves the relation read too: a foreign key is declared inside its
 * table's `CREATE TABLE`. The escape character is `@` rather than a backslash, for the reason `assertSelector` states.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) => {
  assertLibsqlSchema(selector);
  return (
    "SELECT name, type, sql FROM sqlite_master " +
    "WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite@_%' ESCAPE '@'" +
    equalsClause("name", selector.table, "table", quoteLiteral) +
    " ORDER BY type, name"
  );
};

/** The relation read is the object read, as on SQLite: a foreign key is read from its table's DDL. */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  catalogColumns(selector, quoteLiteral);

/**
 * The index inventory with its DDL. `sql IS NOT NULL` leaves out the indexes a `UNIQUE` or `PRIMARY KEY` constraint
 * creates, which carry no DDL; their columns are in the table's own DDL. The selector narrows on the indexed table.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) => {
  assertLibsqlSchema(selector);
  return (
    "SELECT name, tbl_name, sql FROM sqlite_master " +
    "WHERE type = 'index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite@_%' ESCAPE '@'" +
    equalsClause("tbl_name", selector.table, "table", quoteLiteral) +
    " ORDER BY tbl_name, name"
  );
};

/**
 * The statistics inventory from `sqlite_stat1`, every table kept by the LEFT JOIN, since a table with no analysed index
 * has no row there. The table must exist when the statement is prepared, so the manifest's availability probe runs
 * first.
 */
export const catalogStatistics: AgentCatalogComposer = (selector, quoteLiteral) => {
  assertLibsqlSchema(selector);
  return (
    "SELECT m.name AS table_name, s.idx AS index_name, s.stat AS stat " +
    "FROM sqlite_master m LEFT JOIN sqlite_stat1 s ON s.tbl = m.name " +
    "WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite@_%' ESCAPE '@'" +
    equalsClause("m.name", selector.table, "table", quoteLiteral) +
    " ORDER BY m.name, s.idx"
  );
};

/** `main` is matched without case, so the canonical spelling is the one a scope allowlist is written against. */
export const declaredSchema: AgentDeclaredSchemaFold = (schema) => schema.toLowerCase();

/** `LIKE` for the email shape, as on SQLite: the engine is SQLite. */
export const emailShapeTest: AgentEmailShapeTest = (quoted, likePattern) => `${quoted} LIKE '${likePattern}'`;

/** `GLOB` for the digit run: SQLite has no quantifier, so the run is spelled out one class at a time. */
export const digitRunShapeTest: AgentDigitRunShapeTest = (quoted, runLength) =>
  `${quoted} GLOB '*${"[0-9]".repeat(runLength)}*'`;

/**
 * One estimate per table from `sqlite_stat1`: the first field of `stat` is the row count at the last `ANALYZE`. The
 * fields after it describe an index prefix, not a column, so no per-column figure is read from them.
 */
export const statisticsBuild: AgentStatisticsBuilder = (rows) => {
  const byTable = new Map<string, AgentTableEstimate>();
  for (const row of rows) {
    const name = text(row.table_name);
    const estimatedRows = numeric(text(row.stat).split(" ")[0]);
    const held = byTable.get(name);
    // The first index that carries an estimate wins; a later NULL `stat` never overwrites a reading with an absence.
    if (held !== undefined && held.estimatedRows !== null) continue;
    byTable.set(name, { estimatedRows, columns: [] });
  }
  return byTable;
};

/**
 * The record's function table: libsql's eight overlay functions and its three plan functions (./plan), under the names
 * its manifest states.
 */
export const LIBSQL_FUNCTIONS = {
  libsql: {
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    declaredSchema,
    emailShapeTest,
    digitRunShapeTest,
    statisticsBuild,
    planStatement,
    renderPlan,
    summarisePlan,
  },
};
