/**
 * Couchbase's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`COUCHBASE_FUNCTIONS`) beside
 * the two request functions (./requests) and the two plan functions (./plan), which Studio calls from its own copy of
 * the table to compose agent mode's catalog reads. Studio hands each composer the
 * literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalBackslash`).
 *
 * A Couchbase collection declares no columns, so the column inventory is read from its documents: a SELECT of at most
 * 100 documents of one collection, each top-level field's name and JSON type (`TYPE()`) once, which describes that
 * sample rather than a declared shape, as the schema explorer's INFER does. A user holding only query_select reads it
 * (measured on 8.0.2, `tests/fixtures/couchbase/8.0.2/agent-boundary/` capture 07). A collection is named by its
 * scope and its own name inside the connection's bucket, so the read names both, and a selector without them is
 * refused. SQL++ has no foreign key, an index list a user holding only query_select is shown none of
 * (`system:indexes` filters every row out, capture 02), and no row count it can vouch for, so those three kinds are
 * refused. The provider sends only a SELECT to the server, so no estimating plan (`EXPLAIN`) is composed, and a table
 * profile, the statistics reading and the grounding capture have no composition measured here: the manifest states
 * each as null, and it states no grounding of its own, so a plan run on Couchbase is told the SQL family's grounding.
 */
import { type AgentCatalogComposer, AgentComposedSqlError, assertSelector } from "@libredb/provider-sdk/agent";
import { planStatement, renderPlan } from "./plan";
import { couchbaseSelect, couchbaseTable } from "./requests";

/**
 * A name as SQL++ quotes one: in backticks, a backtick inside doubled (the manifest's `sqlText.grammar`). A
 * double-quoted run is a string literal in SQL++, not a name, so the standard identifier quote cannot name a
 * collection here.
 */
const backticked = (name: string): string => `\`${name.replaceAll("`", "``")}\``;

/** Documents the column inventory samples from one collection, as many as the schema explorer's INFER reads. */
const COLUMN_SAMPLE_SIZE = 100;

/** The field names and JSON types of a sample of one collection's documents, each pair once. */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) => {
  if (selector.schema === undefined || selector.table === undefined) {
    throw new AgentComposedSqlError(
      "Couchbase's collections declare no columns, so the fields are read from one collection's documents at a time: name its scope as the schema and the collection as the table",
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  const scope = assertSelector(selector.schema, "schema");
  const collection = assertSelector(selector.table, "table");
  return (
    `SELECT DISTINCT ${quoteLiteral(scope)} AS table_schema, ` +
    `${quoteLiteral(collection)} AS table_name, p.name AS column_name, TYPE(p.val) AS data_type ` +
    `FROM (SELECT RAW d FROM ${backticked(scope)}.${backticked(collection)} AS d ` +
    `LIMIT ${COLUMN_SAMPLE_SIZE}) AS doc UNNEST OBJECT_PAIRS(doc) AS p ORDER BY column_name, data_type`
  );
};

/** A kind the engine has nothing to answer: refused, naming what it lacks. */
function refusing(lacks: string): AgentCatalogComposer {
  return () => {
    throw new AgentComposedSqlError(
      `Couchbase keeps no ${lacks}, so there is no such inventory to read`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  };
}

/** The foreign-key inventory, refused: SQL++ has no referential constraint. */
export const catalogRelations: AgentCatalogComposer = refusing("foreign key");

/** The index inventory, refused: `system:indexes` shows a user holding only query_select no row (capture 02). */
export const catalogIndexes: AgentCatalogComposer = refusing("index list a user holding only query_select is shown");

/** The statistics inventory, refused: the engine keeps no row count the agent user can vouch for. */
export const catalogStatistics: AgentCatalogComposer = refusing("row count it can vouch for");

/**
 * The record's function table, for the one engine it declares: the four names the manifest's overlay states, the two
 * request functions its SQL statement facts name (`requests.ts`), and the two plan functions its `editor.plan` names
 * (`plan.ts`).
 */
export const COUCHBASE_FUNCTIONS = {
  couchbase: {
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
    couchbaseTable,
    couchbaseSelect,
    planStatement,
    renderPlan,
  },
};
