/**
 * Apache Cassandra's agent overlay functions: the four catalog composers its manifest states under
 * `agent.overlay.dialect.catalogRead.compose`, served in the record's function table (`CASSANDRA_FUNCTIONS`), which
 * Studio calls from its own copy of the table to compose agent mode's catalog reads. Studio hands each composer the
 * literal writer the engine's SQL writing names (`sqlWriting.escapeLiteral`, `literalStandard`).
 *
 * CQL reads its catalog with a SELECT on `system_schema`, which every role may read, so the column inventory is
 * `system_schema.columns` with its columns renamed to the ones the other engines answer (measured on 5.0.9,
 * `tests/fixtures/cassandra/5.0.9/agent-boundary/` capture 04). Its partition key is `keyspace_name`, and CQL has no
 * `NOT IN` to leave the system keyspaces out of a read of every keyspace, so the read names one keyspace and a
 * selector without one is refused. `kind` says which columns make the primary key (`partition_key`, `clustering`,
 * `regular`, `static`); `position` orders the key columns and reads -1 for every other one. CQL has no foreign key,
 * its index catalog names no column a key read could use, and it records no honest row count, so those three kinds
 * are refused. It has no `EXPLAIN`, so no estimating plan is composed, and a table profile, the statistics reading and
 * the grounding capture have no composition measured here: the manifest states each as null. CQL has no arithmetic
 * on aggregates and no `COUNT(DISTINCT ...)`, which Studio's profile reads as a measure the engine refuses.
 *
 * The manifest states no grounding of its own, so a plan run on Cassandra is told the SQL family's grounding: the
 * legacy overlay's three CQL planning rules and its `relations: false` have no form a package can state yet.
 *
 * On 2026-11-02 Apache Cassandra 5.0.9, as a role holding only SELECT on its keyspace, ran a `SELECT` (`JSON` and
 * `DISTINCT` too) and answered `WITH`, `VALUES`, `TABLE`, `EXPLAIN` and `OFFSET` with a syntax error, so a read pages
 * by `WHERE token(<partition key>) > token(<last key read>)`; the manifest's read query forms follow it. A missing
 * table answers `unconfigured table`, which Studio reads as an absent monitoring panel; CQL has no constant predicate,
 * so a preview carries no WHERE clause (#1410); and a result with a repeated column name is refused, since the driver
 * has already kept only one of the values.
 *
 * Measured on Cassandra 5.0.9 and ScyllaDB 2026.3.2: `SELECT ... FROM shop.customers WHERE 1=1 LIMIT 100;` answers
 * "line 24:6 no viable alternative at input '1'"; on Cassandra 5.0.9 `INSERT INTO shop.e2e_t (id, v, n) VALUES (10,
 * 'on', 100), (11, 'x', 110);` answers "line 3:17 mismatched input ',' expecting EOF" and inserts nothing (#1410).
 * ScyllaDB's `BYPASS CACHE` and `USING TIMEOUT` may follow a statement's bound, as `ALLOW FILTERING` may: a bound
 * appended after one answers `line 1:38 : Syntax error`, which is why the manifest's trailing limit clauses hold them.
 * On 2026-08-25 Cassandra 5.0.9 and ScyllaDB 2026.2.4 read `//` as a line comment, so `SELECT ... // note; DROP ...`
 * is one statement there, which is why the manifest states `doubleSlashComment`. A role denied
 * the `system_views` grant answered a fabricated 0 for active connections until that figure became optional (#476).
 */
import {
  type AgentCatalogComposer,
  AgentComposedSqlError,
  assertSelector,
  equalsClause,
} from "@libredb/provider-sdk/agent";
import { cassandraAddColumn, cassandraColumnDef, cassandraDropColumn } from "./migration-ddl";
import { cassandraCreateTableKeyClause, cassandraFrozenDeclaration, cassandraLiteral } from "./sql-writing";

/** The column inventory of one keyspace, or of one of its tables, in the server's own key order. */
export const catalogColumns: AgentCatalogComposer = (selector, quoteLiteral) => {
  if (selector.schema === undefined) {
    throw new AgentComposedSqlError(
      "Cassandra's catalog is read one keyspace at a time, so name the keyspace as the schema",
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  return (
    "SELECT keyspace_name AS table_schema, table_name, column_name, type AS data_type, kind AS column_kind, " +
    "position AS ordinal_position FROM system_schema.columns " +
    `WHERE keyspace_name = ${quoteLiteral(assertSelector(selector.schema, "schema"))}` +
    equalsClause("table_name", selector.table, "table", quoteLiteral)
  );
};

/** A kind the engine has nothing to answer: refused, naming what it lacks. */
function refusing(lacks: string): AgentCatalogComposer {
  return () => {
    throw new AgentComposedSqlError(
      `Cassandra keeps no ${lacks}, so there is no such inventory to read`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  };
}

/** The foreign-key inventory, refused: CQL has no referential constraint. */
export const catalogRelations: AgentCatalogComposer = refusing("foreign key");

/** The index inventory, refused: the index catalog names no column a key read could use. */
export const catalogIndexes: AgentCatalogComposer = refusing(
  "index a key read uses apart from the primary key, which the column inventory's column_kind names",
);

/** The statistics inventory, refused: the engine records no row count it can vouch for. */
export const catalogStatistics: AgentCatalogComposer = refusing("row count it can vouch for");

/**
 * The record's function table: the four names the manifest's overlay states, its export's typed literal, frozen
 * declaration and CREATE TABLE key clause (./sql-writing), and its migration's column definition, added column and
 * dropped column (./migration-ddl), for the one engine it declares.
 */
export const CASSANDRA_FUNCTIONS = {
  cassandra: {
    cassandraLiteral,
    cassandraFrozenDeclaration,
    cassandraCreateTableKeyClause,
    cassandraColumnDef,
    cassandraAddColumn,
    cassandraDropColumn,
    catalogColumns,
    catalogRelations,
    catalogIndexes,
    catalogStatistics,
  },
};
