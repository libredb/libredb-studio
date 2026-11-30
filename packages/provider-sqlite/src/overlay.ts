/**
 * SQLite's agent overlay functions: the eight names its manifest states under `agent.overlay.dialect`, served in the
 * record's function table (`SQLITE_FUNCTIONS`), which Studio calls from its own copy of the table to compose agent
 * mode's catalog reads, its table profile's shape tests and its statistics reading. Every other overlay member, the plan
 * estimate's prefix, the statistics probe and its limit note and the profile's incomparable types, is data in the
 * manifest.
 *
 * The ninth function of the legacy overlay, the grounding capture's builder (`captureBuild`, which parses the stored
 * `CREATE TABLE` and `CREATE INDEX` text), is not served yet: the slot is refused at admission until Studio binds it
 * (issue #2852), so the manifest states `catalogCapture` null until then and the move's case table names the gap.
 *
 * Each statement reads the file's own catalog, `sqlite_master`, and the statistics `ANALYZE` writes to `sqlite_stat1`,
 * a table that exists only after an explicit `ANALYZE`; SQLite resolves table names when it prepares a statement, so
 * the manifest's availability probe runs first and a zero-row answer reads as statistics absent.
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

/** SQLite's only schema on the agent path: the read-only profile opens one file, so `main` is the whole set. */
const SQLITE_ONLY_SCHEMA = "main";

/** SQLite serves one schema, and a selector naming another is refused rather than quietly read as `main`. */
function assertSqliteSchema(selector: AgentCatalogSelector): void {
  if (selector.schema === undefined) return;
  const schema = assertSelector(selector.schema, "schema");
  if (schema.toLowerCase() !== SQLITE_ONLY_SCHEMA) {
    throw new AgentComposedSqlError(
      `SQLite serves one schema on the agent path ("${SQLITE_ONLY_SCHEMA}"), so "${schema}" cannot be selected`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
}

/**
 * The tables and views with their DDL, which serves the relation read too: a foreign key is declared inside its
 * table's `CREATE TABLE`. The escape character is `@` rather than a backslash, for the reason `assertSelector` states.
 */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) => {
  assertSqliteSchema(selector);
  return (
    "SELECT name, type, sql FROM sqlite_master " +
    "WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite@_%' ESCAPE '@'" +
    equalsClause("name", selector.table, "table", quoteLiteral) +
    " ORDER BY type, name"
  );
};

/** The relation read is the object read: a foreign key is declared inside its table's `CREATE TABLE`. */
export const catalogRelations: AgentCatalogComposer = (selector, quoteLiteral) =>
  catalogColumns(selector, quoteLiteral);

/**
 * The index inventory with its DDL. `sql IS NOT NULL` leaves out the indexes a `UNIQUE` or `PRIMARY KEY` constraint
 * creates, which carry no DDL; their columns are in the table's own DDL. The selector narrows on the indexed table.
 */
export const catalogIndexes: AgentCatalogComposer = (selector, quoteLiteral) => {
  assertSqliteSchema(selector);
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
  assertSqliteSchema(selector);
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

/** `LIKE` for the email shape. */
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

/** The record's function table: sqlite's eight overlay functions, under the names its manifest states. */
export const SQLITE_FUNCTIONS = {
  sqlite: {
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    declaredSchema,
    emailShapeTest,
    digitRunShapeTest,
    statisticsBuild,
  },
};
