/**
 * The product table: everything the two products disagree about above the wire, one row per engine the manifest
 * declares.
 *
 * ONE implementation serves TWO engines (`provider.ts`). Everything the two products disagree about on the wire is a
 * row in the transport's dialect table (`http-transport.ts`); everything they disagree about in the provider is a
 * field of {@link SearchProduct}, read as a trait. The open reads the engine once (`productOf`), and every later call
 * reads the session's product, so a method states which capability it depends on, and a third product declares its own
 * answer instead of being added to a condition someone has to find.
 *
 * What the legacy provider also kept here and the manifest now states as data: the identifier quote
 * (`sqlStatements.identifierQuoting`), the statement language a model is told (`sqlStatements.writtenIn`), and whether
 * the grammar has `OFFSET` (`sqlText.paging`: Elasticsearch's `limit`, OpenSearch's `limit-offset`, so Studio writes
 * the page and refuses a later page on Elasticsearch itself).
 */
import {
  agentIndexReference as elasticsearchIndexReference,
  assertReferenceVisible as assertElasticsearchReferenceVisible,
} from "./elasticsearch-agent-index-fence";
import { checkOpenSearchAgentStatement } from "./opensearch-agent-index-fence";
import type { SearchDialectId, SearchTransport } from "./transport";

/** One product, as the provider sees it. */
export interface SearchProduct {
  /** Which transport dialect to construct, and the engine id the manifest declares it under. */
  readonly dialect: SearchDialectId;
  /**
   * How the product spells its own name in a message a user reads.
   *
   * The transport labels its own failures already; this is for the sentences the provider adds around them (a connect
   * failure, a refused read), so the two never disagree about what the cluster is called.
   */
  readonly label: string;

  /**
   * Mapping types whose values this product's SQL surface refuses to project in a SELECT list (#1459).
   *
   * Measured on Elasticsearch 9.5.3: `flattened` fails with HTTP 400, "Cannot use field [blob] with
   * unsupported type [flattened]". Elasticsearch's SQL data types page lists `unsigned_long` and `version`
   * as supported.
   *
   * Measured on OpenSearch 3.9.0: `flat_object`, `unsigned_long` and `version` fail with
   * "can't resolve Symbol(...) in type env".
   *
   * Introspection keeps these columns in the schema tree so the mapping is faithfully represented,
   * but flags them with `projectable: false` so starter query generators leave them out.
   */
  readonly unprojectableTypes: readonly string[];

  /**
   * Whether the product's SQL grammar holds a DELETE that a cluster setting turns on. The agent read-only profile runs
   * on the SQL endpoint's own refusal of every write, since that endpoint carries free statement text and no
   * credential is asked to hold it, so where a setting can turn a DELETE on, the open of a connection that sends agent
   * statements proves it off twice before admitting the server: the setting must not read true, and one DELETE on a
   * fresh name no index holds must be refused in one of the measured ways.
   *
   * Elasticsearch: false. Twenty write and DDL statements sent raw to the endpoint on a 9.1.4 node with security
   * disabled each answered 400 `parsing_exception`, and the cluster read back unchanged after each
   * (`tests/fixtures/elasticsearch/9.1.4/write-refusal/`).
   *
   * OpenSearch: true. On 2.19.4 the setting reads false by default and, turned on, a DELETE deletes documents; 3.8.0
   * no longer recognizes the setting and refuses every DELETE as it refuses an INSERT, but a release that brings the
   * setting back would turn it on again, and a version check alone would not see it
   * (`tests/fixtures/opensearch/`).
   *
   * The open is the only reader.
   */
  readonly sqlDeleteSwitch: boolean;

  /**
   * Whether the product's SQL plugin answers at most a cluster-set number of rows and cuts the rest with no sign of
   * the cut. The agent read-only profile's budgets refuse rather than truncate, so where the engine cuts, the open of
   * a connection that sends agent statements reads the limit, each agent statement reads it again before it is sent,
   * and an answer that reaches it is refused, since nothing in it tells a whole answer from a cut one.
   *
   * Elasticsearch: false; its pages follow a cursor to the end. OpenSearch: true, `plugins.query.size_limit`, 10000 by
   * default (measured on 3.8.0 with it at 1000: a 1,500-row read answers 1,000 rows and a cursor whose next page holds
   * no row, and a 1,500-group aggregation answers 1,000 rows and no cursor).
   */
  readonly cutsAtResultLimit: boolean;

  /**
   * The release lines, as the version's first two numbers, on which the SQL endpoint's write refusals were captured
   * from a live server: the only lines the open of an agent read-only connection admits, since the boundary is the
   * grammar of the release the server runs, and a release never measured is an unknown server that refuses the profile.
   *
   * Elasticsearch: 9.1 (9.1.4, `tests/fixtures/elasticsearch/9.1.4/write-refusal/`). OpenSearch: 3.8 (3.8.0,
   * `tests/fixtures/opensearch/3.8.0/write-refusal/`); 2.19.4's refusals were captured too, but its catalog commands
   * answer a wildcard's columns under the wildcard rather than under each table, so it is not admitted.
   */
  readonly checkedSqlReleases: readonly string[];

  /**
   * The check an agent statement passes before it is sent: a reader admits only a statement whose one index
   * expression it names with certainty, with no exclusion and no name that starts with a dot, and the server then
   * resolves that expression for the login, in its own index resolution and in the one the SQL endpoint makes, and the
   * statement is refused where either names a target the product keeps from the agent. A login that may read those
   * reads them through SQL, so this is the boundary that keeps them from an agent statement, and with security off,
   * where no login exists to check, the only one. Each product's reader and marks are its own, since the grammars and
   * the server's marks differ.
   *
   * Elasticsearch (`elasticsearch-agent-index-fence.ts`): measured on 9.1.4 with security off, a hidden index answers
   * its rows to a statement that names it, with or without a leading dot, and so does a hidden data stream, and an
   * alias that is not hidden over a hidden index answers that index's rows to a statement naming the alias or `"*"`;
   * the check refuses an index, alias or data stream the server marks hidden or system.
   *
   * OpenSearch (`opensearch-agent-index-fence.ts`): measured on 3.8.0, with security off and as `admin` with it on, a
   * hidden index, an alias over one, a backing index named directly, an index whose name starts with a dot and a
   * bundled plugin's index with neither, such as `top_queries-<date>-<n>`, each answer to a statement that names them,
   * and the security index answers its columns; OpenSearch marks no index a system index, so the check refuses an
   * index the server marks hidden, an index or data stream whose name starts with a dot, and an index of a plugin
   * family the dialect declares, which the transport's resolution marks system.
   */
  readonly agentStatementCheck: (sql: string, transport: SearchTransport, signal: AbortSignal) => Promise<void>;

  /**
   * Whether the open of a connection that sends agent statements asks the server what its login may do, after the
   * version read and before any statement is sent, and refuses a login that holds the cluster privilege `all`, reads
   * every index with the restricted ones included, or reads a restricted system index family by its pattern or a
   * restricted index by a name the check asks (the names that carry the release built from the version read among
   * them), and one whose listed privileges grant any index privilege with `allow_restricted_indices`, on this cluster
   * or a remote one. It narrows the login and stands beside the statement check, which is the boundary: no list names
   * every restricted index, and the server lists no privileges for an API key with role descriptors of its own, so a
   * login granted a restricted index by a name the check does not ask can still open. A server with security off has
   * no login and answers the check with no security endpoint at all; it is admitted with the statement check alone.
   *
   * Elasticsearch: true, through `_has_privileges` and `_privileges`, which every user may call about itself (measured
   * on 9.1.4: the superuser answers cluster `all`, `read` on every index with the restricted ones included, and a
   * listed grant with `allow_restricted_indices` on `*`; `libredb_agent_read` and `libredb_seed_read` answer none of
   * them). OpenSearch: false; the check is Elasticsearch's endpoint, never measured on OpenSearch's security plugin;
   * its open probes the login instead ({@link SearchProduct.checksLoginWrites}).
   */
  readonly checksLoginReach: boolean;

  /**
   * Whether the open of a connection that sends agent statements probes, after the version read and before any agent
   * statement is sent, what its login may do, and refuses a login the security plugin lets call its REST API, or whose
   * document delete by query or index close on a fresh index name passes the plugin's permission check. It narrows the
   * login and does not show that it cannot write: a role granting index writes, creation, deletion or aliases by
   * granular actions, or on a pattern the fresh name does not match, passes the probes. The boundary is the statement
   * check and the SQL plugin, which refuse every write whatever the login. A server with its security plugin off has
   * no login and is admitted with the statement check alone.
   *
   * Elasticsearch: false; its login check reads its privilege endpoints. OpenSearch: true (measured on 3.8.0: `admin`
   * fails all three, a role granting `write` on `*` the delete by query, one granting `manage` on `*` the close, and
   * `libredb_agent_read` and `libredb_seed_read` none).
   */
  readonly checksLoginWrites: boolean;
}

/** The statement check an agent statement passes on Elasticsearch: its reader, then the server's answer about the index. */
async function checkElasticsearchAgentStatement(
  sql: string,
  transport: SearchTransport,
  signal: AbortSignal,
): Promise<void> {
  const reference = elasticsearchIndexReference(sql);
  if (reference !== null) await assertElasticsearchReferenceVisible(reference, transport, signal);
}

/**
 * Elasticsearch, over its SQL endpoint. Measured on 9.1.4 with a basic licence: the SQL endpoint is not licence-gated,
 * which is what makes it the shared query language rather than ES|QL.
 */
export const ELASTICSEARCH_PRODUCT: SearchProduct = Object.freeze({
  dialect: "elasticsearch",
  label: "Elasticsearch",
  unprojectableTypes: Object.freeze(["flattened"]),
  sqlDeleteSwitch: false,
  cutsAtResultLimit: false,
  checkedSqlReleases: Object.freeze(["9.1"]),
  agentStatementCheck: checkElasticsearchAgentStatement,
  checksLoginReach: true,
  checksLoginWrites: false,
});

/** OpenSearch, over its SQL plugin, which ships with the distribution (measured on 3.8.0). */
export const OPENSEARCH_PRODUCT: SearchProduct = Object.freeze({
  dialect: "opensearch",
  label: "OpenSearch",
  unprojectableTypes: Object.freeze(["flat_object", "unsigned_long", "version"]),
  sqlDeleteSwitch: true,
  cutsAtResultLimit: true,
  checkedSqlReleases: Object.freeze(["3.8"]),
  agentStatementCheck: checkOpenSearchAgentStatement,
  checksLoginReach: false,
  checksLoginWrites: true,
});

/** Each engine the manifest declares, with its product: the one table the open reads the engine through. */
const SEARCH_PRODUCTS: Readonly<Record<SearchDialectId, SearchProduct>> = Object.freeze({
  elasticsearch: ELASTICSEARCH_PRODUCT,
  opensearch: OPENSEARCH_PRODUCT,
});

/**
 * The product of the engine an open names.
 *
 * @throws {Error} For an engine the package does not declare, a defect of the caller: Studio's host opens only an
 * engine the manifest states.
 */
export function productOf(engine: string): SearchProduct {
  if (!Object.hasOwn(SEARCH_PRODUCTS, engine)) {
    throw new Error(`The search record was asked to open the engine ${JSON.stringify(engine)}`);
  }
  return SEARCH_PRODUCTS[engine as SearchDialectId];
}
