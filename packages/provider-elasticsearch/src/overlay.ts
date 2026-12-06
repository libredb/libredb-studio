/**
 * Elasticsearch's and OpenSearch's agent overlay functions: the four catalog composers and the row mapper each
 * engine's manifest states under `agent.overlay.dialect.catalogRead`, served in the record's function table
 * (`SEARCH_FUNCTIONS`, keyed by engine id), which Studio calls from its own copy of the table to compose agent mode's
 * catalog reads and to read their answers. Studio hands each composer the literal writer the engine's SQL writing
 * names; neither engine's composer writes a literal through it (see each composer).
 *
 * Elasticsearch SQL reads its catalog only through commands (`SHOW`, `DESCRIBE`, `SYS`), never through a SELECT, so
 * the catalog read is declared a command: the column inventory is `SYS COLUMNS`, and its JDBC-shaped answer is mapped
 * into the column rows the other engines answer. Every statement and answer here was measured on 9.1.4
 * (`tests/fixtures/elasticsearch/9.1.4/catalog-read/`). The engine has no foreign key, no index object apart from the
 * table itself, and no row estimate a catalog command reads, so those three kinds are refused rather than answered
 * with invented rows. Its `EXPLAIN` answers the engine's own plan text, which no explain strategy reads (the manifest
 * declares no explain), so no estimating plan is composed. A table profile would be an aggregate over a whole index,
 * never measured here, and the statistics reading and grounding capture have nothing to read.
 *
 * OpenSearch SQL reads its catalog only through commands (`SHOW TABLES` and `DESCRIBE TABLES`), never through a
 * SELECT (it has no `information_schema`), so the catalog read is declared a command: the column inventory is one
 * table's `DESCRIBE TABLES LIKE '<table>'`, and its JDBC-shaped answer is mapped into the column rows the other engines
 * answer. Every statement and answer here was measured on 3.8.0 (`tests/fixtures/opensearch/3.8.0/catalog-read/`). The
 * quoted name is answered by the older of the two engines inside the plugin, which takes the name as written (an
 * unquoted name is a LIKE pattern there, so `probe_orders` also matches `probeXorders`). Every table's read, an
 * unquoted `%`, resolves `*`, which reaches the indices whose names start with a dot on every 3.8.0 node, so it is
 * refused when composed rather than sent for the provider's statement check to refuse. The engine has no foreign key,
 * no index object apart from the table itself, and no row estimate a catalog command reads, so those three kinds are
 * refused rather than answered with invented rows. It answers no `EXPLAIN` the provider reads (the manifest declares
 * no explain), so no estimating plan is composed, and a table profile, the statistics reading and the grounding capture
 * were never measured here.
 *
 * The manifest states each of those as null, and states no grounding of its own.
 */
import {
  type AgentCatalogComposer,
  type AgentCatalogKind,
  type AgentCatalogRows,
  type AgentCatalogSelector,
  AgentComposedSqlError,
  assertSelector,
} from "@libredb/provider-sdk/agent";

/**
 * What makes a quoted name an index expression rather than one name on Elasticsearch, each measured on 9.1.4 with
 * `SYS COLUMNS`: `*` and `,` widen it to every match (`"probe_*"`, `"a,b"`), `<...>` is date math, `:` names a remote
 * cluster, and a leading `-`, `+` or `_` is an exclusion, an inclusion or `_all`. No index, alias or data stream can
 * be named with any of them, so refusing them refuses no table.
 */
const ELASTICSEARCH_INDEX_EXPRESSION = /[*,:<>]|^[-+_]/;

/**
 * The selector's table as one Elasticsearch quoted name, its double quotes doubled, the escape the engine reads inside
 * one. A name, not a literal, so Studio's literal writer is not the one that writes it.
 */
function quotedElasticsearchTable(selector: AgentCatalogSelector): string {
  if (selector.table === undefined) return "";
  const table = assertSelector(selector.table, "table");
  if (ELASTICSEARCH_INDEX_EXPRESSION.test(table)) {
    throw new AgentComposedSqlError(
      `catalog selector "table" (${table}) is an Elasticsearch index expression, not one table name`,
      "INVALID_SELECTOR",
    );
  }
  return ` "${table.replaceAll('"', '""')}"`;
}

/**
 * Elasticsearch's column inventory: `SYS COLUMNS`, every table's columns, or one table's with its name. A table is an
 * index, an alias or a data stream's backing index, each in the engine's own listing order.
 */
const elasticsearchColumns: AgentCatalogComposer = (selector) => {
  if (selector.schema !== undefined) {
    throw new AgentComposedSqlError(
      "Elasticsearch SQL has no schema to narrow by, so name a table instead",
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  return `SYS COLUMNS${quotedElasticsearchTable(selector)}`;
};

/**
 * What makes a quoted name an index expression rather than one name on OpenSearch, each measured on 3.8.0 with
 * `DESCRIBE TABLES LIKE '<name>'`: `*` and `,` widen it to every match, `%` is read as `*`, `<...>` is date math
 * (`'<probe_orders>'` answered `probe_orders`), `:` names a remote cluster (`'remote:probe_orders'` answered
 * `probe_orders`), and a leading `_` reads `_all` as every index; a leading `-` or `+` is an exclusion or an
 * inclusion elsewhere in the engine. No index, alias or data stream can be named with any of them, so refusing them
 * refuses no table.
 */
const OPENSEARCH_INDEX_EXPRESSION = /[*,%:<>]|^[-+_]/;

/**
 * The selector's table as one OpenSearch string, its single quotes doubled, the escape 3.8.0 reads inside one. The
 * literal writer Studio hands the composer doubles a backslash as well, which the selector check refuses anyway; this
 * is the escape measured on the older engine inside the plugin, which reads the name.
 */
function quotedOpenSearchTable(table: string): string {
  const name = assertSelector(table, "table");
  if (OPENSEARCH_INDEX_EXPRESSION.test(name)) {
    throw new AgentComposedSqlError(
      `catalog selector "table" (${name}) is an OpenSearch index expression, not one table name`,
      "INVALID_SELECTOR",
    );
  }
  return `'${name.replaceAll("'", "''")}'`;
}

/**
 * OpenSearch's column inventory: one table's columns, read by its name. A table is an index or an alias. With no table
 * named it is refused: every table's read, `DESCRIBE TABLES LIKE %`, names every index, `*`, which reaches the indices
 * whose names start with a dot on every 3.8.0 node, and the provider's statement check refuses it on the agent
 * read-only path anyway, so the agent is told to name a table here instead.
 */
const openSearchColumns: AgentCatalogComposer = (selector) => {
  if (selector.schema !== undefined) {
    throw new AgentComposedSqlError(
      "OpenSearch SQL has no schema to narrow by, so name a table instead",
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  if (selector.table === undefined) {
    throw new AgentComposedSqlError(
      "OpenSearch's every-table catalog read reaches the indices whose names start with a dot, so name a table instead",
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  }
  return `DESCRIBE TABLES LIKE ${quotedOpenSearchTable(selector.table)}`;
};

/** A kind the product has nothing to answer: refused, naming the product and what it lacks. */
function refusing(product: string, lacks: string): AgentCatalogComposer {
  return () => {
    throw new AgentComposedSqlError(
      `${product} keeps no ${lacks}, so there is no such inventory to read`,
      "SELECTOR_UNSUPPORTED_BY_DIALECT",
    );
  };
}

/** The column rows the inventory reads as, in this order. */
const COLUMN_FIELDS = Object.freeze(["table_name", "column_name", "data_type", "is_nullable", "ordinal_position"]);

/**
 * The column inventory command's answer as column rows: each row's `TABLE_NAME`, `COLUMN_NAME`, `TYPE_NAME`,
 * `IS_NULLABLE` and `ORDINAL_POSITION`, one row per engine row, with a cell the engine did not answer read as null.
 * Only the column kind composes a statement, so it is the only answer this meets. The values are the engine's own.
 *
 * On Elasticsearch the answer is `SYS COLUMNS`': `TYPE_NAME` is the engine's own type name, such as `KEYWORD` or
 * `TEXT`, and an object field's own position is skipped by the engine, which lists its leaves (`address.city`) instead.
 * On OpenSearch it is `DESCRIBE TABLES`': `TYPE_NAME` is the mapping type, such as `keyword` or `text`, `IS_NULLABLE` is
 * an empty string, and the position counts from 0, as the older engine inside the plugin answers it.
 */
function mapColumnRows(_kind: AgentCatalogKind, rows: readonly Record<string, unknown>[]): AgentCatalogRows {
  return {
    fields: COLUMN_FIELDS,
    rows: rows.map((row) => ({
      table_name: row.TABLE_NAME ?? null,
      column_name: row.COLUMN_NAME ?? null,
      data_type: row.TYPE_NAME ?? null,
      is_nullable: row.IS_NULLABLE ?? null,
      ordinal_position: row.ORDINAL_POSITION ?? null,
    })),
  };
}

/**
 * The record's function table: for each engine the manifest declares, the five names its overlay states, each engine's
 * catalog read a command with the column kind alone composed.
 */
export const SEARCH_FUNCTIONS = {
  elasticsearch: {
    catalogColumns: elasticsearchColumns,
    catalogRelations: refusing("Elasticsearch", "foreign key"),
    catalogIndexes: refusing("Elasticsearch", "index object apart from the table itself"),
    catalogStatistics: refusing("Elasticsearch", "row estimate a catalog command reads"),
    mapRows: mapColumnRows,
  },
  opensearch: {
    catalogColumns: openSearchColumns,
    catalogRelations: refusing("OpenSearch", "foreign key"),
    catalogIndexes: refusing("OpenSearch", "index object apart from the table itself"),
    catalogStatistics: refusing("OpenSearch", "row estimate a catalog command reads"),
    mapRows: mapColumnRows,
  },
};
