/**
 * OpenSearch's provider calls over a scripted cluster (issue #424, Phase 1): the record's open under the editor's and
 * the agent read-only profile's policies, console execute on both paths, the object tree and its source, and the
 * monitoring panels and health, each driven through the package's record (`src/index.ts`).
 *
 * Moved from Studio's tests/integration/db/opensearch-provider.test.ts with the provider, which drove the legacy class
 * through a replaced `globalThis.fetch`. The package dials with the SDK's text transport, which never reads `fetch`, so
 * the cluster here is a node:http listener on a real loopback socket (tests/helpers/scripted-server.ts) that routes as
 * the legacy `installFetch` did, by the request's path and query and its JSON body, and every socket dials through a
 * stand-in for the call's egress service that answers 127.0.0.1 for every name (tests/helpers/egress.ts).
 *
 * Every payload below was captured from a live OpenSearch 3.8.0 cluster on
 * 2026-08-19 (security disabled, stock single node, indices `probe_orders` and
 * `probe_shapes`), so the scripted cluster speaks exactly what the server speaks.
 *
 * The titles that read Studio's own surfaces stayed with Studio: the capabilities, labels and object kinds the
 * manifest now states (tests/unit/manifest.test.ts holds them), the query preparation the manifest's `sqlText.paging`
 * replaced, the shared object-surface conformance helper, the caller's source bound (Studio's host cuts a source part),
 * `endOpenQueryTransaction()` (the manifest offers no `console.endScope`, so the host answers it), maintenance (the
 * manifest offers none), and MCP's `run_read_query`, which drives Studio's MCP and host core.
 *
 * Before Studio's shells read the transaction offer from the manifest, they showed begin and rollback on every
 * engine, and on OpenSearch POST /api/db/transaction answered 400 "Transaction control is not supported for this
 * database type" for both (measured 2026-08-19).
 *
 * THIS FILE'S JOB IS THE DIVERGENCE. One implementation serves two type-ids
 * (the header of `src/provider.ts`), and the Elasticsearch
 * sibling covers the behaviour the two share; what is asserted here is what
 * OpenSearch does DIFFERENTLY, so that "two type-ids, one implementation" is a
 * tested claim rather than an assumption. The seven measured differences the
 * assertions below are built on:
 *
 * - The success envelope is `schema`/`datarows` with `total` and `size` beside it,
 *   not Elasticsearch's `columns`/`rows` with no count at all
 *   (`DIALECTS` in `http-transport.ts`).
 * - `SELECT customer AS who` declares `{"name":"customer","alias":"who"}` here and
 *   `{"name":"who"}` on Elasticsearch, so reading `name` alone would put the WRONG
 *   label on the same statement's column (`describeColumns` in `http-transport.ts`).
 * - A missing index is HTTP **404** (`IndexNotFoundException`) where Elasticsearch
 *   answers HTTP 400 - the same typo, two statuses, which is why categorisation is
 *   body-driven (the header of `http-transport.ts`).
 * - The SQL plugin names its faults with JAVA CLASSES
 *   (`SQLFeatureNotSupportedException`, `SemanticCheckException`,
 *   `EOFParserException`, ...) while the CORE REST layer keeps Elasticsearch's
 *   lineage and answers `index_not_found_exception` in snake_case, so one product
 *   speaks both vocabularies depending on which endpoint replied
 *   (`DIALECTS` in `http-transport.ts`).
 * - `SELECT 1 AS c, 2 AS c` is REFUSED here (`IllegalArgumentException`, "Multiple
 *   entries with same key") and answers 200 with three columns named `c` on
 *   Elasticsearch, so the seam's uniqueness invariant is load-bearing on exactly
 *   one of the two products (the header of `http-transport.ts`).
 * - `LIMIT n OFFSET m` is accepted here and is a syntax error on Elasticsearch,
 *   which is the one behavioural difference ABOVE the wire (each engine's `sqlText.paging` in the manifest).
 * - A stock node ships system indices the dot rule alone does not catch:
 *   `.plugins-ml-config` AND `top_queries-<date>-<n>`, so two of four indices on a
 *   cluster holding two probe indices are not the user's
 *   (`DOT_PREFIXED` in `http-transport.ts`).
 *
 * Where a divergence is only visible below the provider - a fault CATEGORY, for
 * instance, since four of them collapse onto one query error by design
 * (`mapSearchError` in `provider.ts`) - the transport is driven directly. That is the seam the
 * categorisation lives on, and asserting it through a call that erases it would
 * have tested nothing.
 */
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { LookupFunction } from "node:net";
import { join } from "node:path";
import {
  type CallContext,
  type DatabaseObject,
  type DatabaseOverview,
  encodedRowBytes,
  type ExecuteAnswer,
  type HealthInfo,
  type KindCount,
  type MonitoringPanelAnswer,
  type MonitoringPanelRequest,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  type OpenContext,
  type OpenPolicy,
  type ReadBudget,
  type ReadOnlyMode,
  type StorageStats,
  type TableStats,
  type TreeAnswer,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import type { ComposedObjectModel, ObjectModel } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { SearchHttpTransport } from "../../src/http-transport";
import {
  CHARACTER_REFUSAL,
  COMMENT_REFUSAL,
  DOT_INDEX_REFUSAL,
  EXCLUSION_REFUSAL,
  hiddenTargetRefusal,
  STATEMENT_REFUSAL,
  unresolvedRefusal,
} from "../../src/opensearch-agent-index-fence";
import type { SearchSession } from "../../src/provider";
import { type SearchDialectId, type SearchErrorCategory, SearchTransportError } from "../../src/transport";
import { loopbackEgress } from "../helpers/egress";
import {
  type ScriptedAnswer,
  type ScriptedRequest,
  type ScriptedServer,
  startScriptedServer,
} from "../helpers/scripted-server";

// ============================================================================
// Connection
// ============================================================================

/** The editor's open: neither read-only nor sent an agent's statements. */
const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** A signal nothing aborts, for the requests a test sends over the transport itself. */
const SIGNAL = new AbortController().signal;

let server: ScriptedServer;

/**
 * The egress stand-in's lookup, as the service's `lookup` is typed: it answers one for every host, so the lookup
 * source's `null`, which the transport reads as the runtime's own resolver, never arises here.
 */
function loopbackLookup(host: string): LookupFunction {
  const lookup = loopbackEgress().source(host);
  if (lookup === null) throw new Error("the loopback egress stand-in answers a lookup for every host");
  return lookup;
}

/** A call's context over the egress stand-in that answers 127.0.0.1 for every name. */
function callContext(signal: AbortSignal = SIGNAL): CallContext {
  return {
    deadline: Date.now() + 30_000,
    signal,
    env: { get: () => undefined },
    socketEgress: { lookup: loopbackLookup },
  };
}

/** The open's context for `engine` (OpenSearch unless named) against the scripted cluster, with a made-up password. */
function openContext(policy: OpenPolicy = EDITOR, engine: SearchDialectId = "opensearch"): OpenContext {
  return {
    ...callContext(),
    engine,
    connectionId: "os-1",
    connection: { host: "127.0.0.1", port: server.port, user: "admin", password: randomUUID() },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy,
  };
}

const transports: SearchHttpTransport[] = [];

/** A transport of `dialect` (OpenSearch unless named) to the scripted cluster, closed after the test. */
function transport(dialect: SearchDialectId = "opensearch"): SearchHttpTransport {
  const built = new SearchHttpTransport(dialect, { host: "127.0.0.1", port: server.port }, loopbackLookup);
  transports.push(built);
  return built;
}

// ============================================================================
// Success envelopes (captured verbatim from OpenSearch 3.8.0)
// ----------------------------------------------------------------------------
// `schema` / `datarows` / `total` / `size` / `status`, all five, on every answer.
// Elasticsearch's answer to the same statements carries `columns` / `rows` and
// nothing else - the asymmetry `SearchQueryResult.totalHits` is nullable for.
// ============================================================================

/** `SELECT 1` - the connect probe. Measured: one column literally named `1`. */
const PROBE_BODY = JSON.stringify({
  schema: [{ name: "1", type: "integer" }],
  datarows: [[1]],
  total: 1,
  size: 1,
  status: 200,
});

/**
 * `SELECT customer AS who FROM probe_orders`.
 *
 * The alias is a SEPARATE member here. Elasticsearch answers
 * `{"name":"who","type":"keyword"}` for the same statement, so a transport reading
 * `name` alone would label this column `customer` - the name the user aliased AWAY.
 */
const ALIASED_BODY = JSON.stringify({
  schema: [{ name: "customer", alias: "who", type: "keyword" }],
  datarows: [["acme"]],
  total: 1,
  size: 1,
  status: 200,
});

/** `SELECT id, customer, total FROM probe_orders` - mapping types, not SQL types. */
const ORDERS_BODY = JSON.stringify({
  schema: [
    { name: "id", type: "long" },
    { name: "customer", type: "keyword" },
    { name: "total", type: "double" },
  ],
  datarows: [[1, "acme", 99.5]],
  total: 1,
  size: 1,
  status: 200,
});

/**
 * `SELECT address, items FROM probe_shapes` - and it SUCCEEDS.
 *
 * Elasticsearch refuses the same projection ("Cannot use field [address] type
 * [object] only its subfields", HTTP 400). `SEARCH_CONTAINER_TYPES` in `introspect.ts` deliberately does
 * NOT branch on that: the starter query projects leaves on both products, because a
 * query that works on one type-id and fails on the other is worse than one that
 * works on both. The schema assertions below are what hold that decision in place.
 */
const CONTAINERS_BODY = JSON.stringify({
  schema: [
    { name: "address", type: "object" },
    { name: "items", type: "nested" },
  ],
  datarows: [[{ city: "Ankara" }, [{ sku: "A1" }]]],
  total: 1,
  size: 1,
  status: 200,
});

// ----------------------------------------------------------------------------
// Paging, measured by walking a cursor to its end
// ----------------------------------------------------------------------------
// `{"query":"SELECT id FROM `top_queries-2026.08.18-74305`","fetch_size":30}` over
// 67 documents answered THREE pages: 30 rows + cursor + total, then 30 rows +
// cursor and NOTHING else, then 7 rows and no cursor. So a later page carries no
// `schema`, no `total` and no `size` - exactly the shape Elasticsearch's later
// pages have, under the other rows key. The provider sends no `fetch_size`, so a
// cursor is not the normal case here; the loop is asserted because the rows key
// it rebuilds against is the one thing that differs.
// ----------------------------------------------------------------------------

const CURSOR_ONE = "d:eyJwIjoib18tN1FRRWNkRzl3WDNGMVpYSnBaWE10";
const CURSOR_TWO = "d:eyJwIjoiYlhrdGMyVmpiMjVrTFhCaFoyVXRZM1Z5";

const PAGE_ONE_BODY = JSON.stringify({
  schema: [{ name: "id", type: "keyword" }],
  cursor: CURSOR_ONE,
  total: 67,
  datarows: [["b7d2a470-2ba6-435c-a345-7991c20f0d86"], ["ed6ff224-3167-496c-a41c-d954421e0765"]],
  size: 2,
  status: 200,
});

/** Page two: rows and a cursor, and no column declaration to read them against. */
const PAGE_TWO_BODY = JSON.stringify({
  cursor: CURSOR_TWO,
  datarows: [["d5aca9b5-e1d9-43d9-a476-f065717d9a46"], ["16d4c3f4-86c3-48e7-a289-fee6d21135dc"]],
});

/** The last page: `datarows` alone. The loop terminates on the engine's word. */
const PAGE_THREE_BODY = JSON.stringify({ datarows: [["3c1f1d19-0a4b-4a52-9f6a-2b1c0d3e4f50"]] });

// ============================================================================
// Failure envelopes (captured verbatim)
// ----------------------------------------------------------------------------
// `reason` is a CONSTANT banner here ("Invalid SQL query") and `details` holds the
// only text specific to the failure, which is the reverse of Elasticsearch, whose
// `reason` is the good text ("line 1:15: Unknown index [nope_missing]") and which
// has no `details` at all. `faultMessage` in `http-transport.ts` prefers the detail for
// exactly that reason.
// ============================================================================

function sqlFault(type: string, details: string, status: number): Reply {
  return { status, body: JSON.stringify({ error: { reason: "Invalid SQL query", details, type }, status }) };
}

/**
 * The missing-index answer, HTTP **404** - Elasticsearch answers HTTP 400 for the
 * same typo. The trailing sentence is OpenSearch's own advice about re-sending the
 * request in another format, and `OPENSEARCH_DETAILS_FOOTER` strips it.
 */
const MISSING_INDEX_BODY = JSON.stringify({
  error: {
    reason: "Error occurred in OpenSearch engine: no such index [nope_missing]",
    details:
      "[nope_missing] IndexNotFoundException[no such index [nope_missing]]\n" +
      "For more details, please send request for Json format to see the raw response from OpenSearch engine.",
    type: "IndexNotFoundException",
  },
  status: 404,
});

/**
 * `GET /nope_missing/_mapping`, HTTP 404 - and the fault name is snake_case.
 *
 * The SQL plugin above answers `IndexNotFoundException` for the same missing
 * index; the CORE REST layer keeps Elasticsearch's lineage. Both are measured, and
 * `DIALECTS` in `http-transport.ts` lists both spellings for that reason.
 */
const MAPPING_NOT_FOUND_BODY = JSON.stringify({
  error: {
    root_cause: [{ type: "index_not_found_exception", reason: "no such index [nope_missing]" }],
    type: "index_not_found_exception",
    reason: "no such index [nope_missing]",
    index: "nope_missing",
    "resource.type": "index_or_alias",
    index_uuid: "_na_",
  },
  status: 404,
});

/**
 * What OpenSearch answers a request for ELASTICSEARCH's SQL endpoint: HTTP 405,
 * and `error` as a STRING where a real engine fault spells it as an object. That
 * JSON type is the "this is not that product / the SQL plugin is not installed"
 * discriminator (the header of `http-transport.ts`).
 */
const WRONG_ENDPOINT_BODY = JSON.stringify({
  error: "Incorrect HTTP method for uri [/_sql?format=json] and method [POST], allowed: [PUT, DELETE, HEAD, GET]",
  status: 405,
});

// ============================================================================
// Introspection and monitoring payloads (captured verbatim)
// ============================================================================

/**
 * `GET /_cat/indices?format=json&bytes=b`.
 *
 * Two facts this listing carries, both measured: every number is a STRING even
 * under `bytes=b`, and two of these four indices are the engine's own - one
 * dot-prefixed, one date-suffixed with no dot anywhere in it. Elasticsearch's
 * equivalent listing on a stock node has none of either.
 *
 * A third fact, not asserted because the transport deliberately sends no
 * `expand_wildcards`: this cluster also holds `.opensearch-sap-log-types-config`
 * (455 documents), which the default listing does NOT report because it is hidden.
 * So the provider's inventory is the visible indices, and that is what the numbers
 * below are.
 *
 * The last row is the data stream's BACKING INDEX, and it is here because the whole
 * argument for declaring `stream` as its own kind rests on it: a backing index is
 * `.ds-`-prefixed, so the index listing's own dot rule already hides it, which is why
 * a data stream is reachable through nothing in the tree without that kind AND why
 * counting both kinds double-counts nothing. Without this row that premise is prose;
 * with it, `index` is still 2 and `stream` is still 1.
 */
const CAT_INDICES_BODY = JSON.stringify([
  {
    health: "yellow",
    status: "open",
    index: ".ds-probe_stream-000001",
    uuid: "NzcJ_j43QlaXdvqSuGPRrA",
    pri: "1",
    rep: "1",
    "docs.count": "1",
    "docs.deleted": "0",
    "store.size": "5211",
    "pri.store.size": "5211",
  },
  {
    health: "green",
    status: "open",
    index: ".plugins-ml-config",
    uuid: "4qPAl0CbQwKHmLmfNwpS0w",
    pri: "1",
    rep: "0",
    "docs.count": "1",
    "docs.deleted": "0",
    "store.size": "4783",
    "pri.store.size": "4783",
  },
  {
    health: "yellow",
    status: "open",
    index: "probe_orders",
    uuid: "e4QJ354KTqyCX763SC2eag",
    pri: "1",
    rep: "1",
    "docs.count": "1",
    "docs.deleted": "0",
    "store.size": "4807",
    "pri.store.size": "4807",
  },
  {
    health: "yellow",
    status: "open",
    index: "probe_shapes",
    uuid: "ixRPSJQRTp2P1hyzU-HbGg",
    pri: "1",
    rep: "1",
    "docs.count": "2",
    "docs.deleted": "0",
    "store.size": "6070",
    "pri.store.size": "6070",
  },
  {
    health: "green",
    status: "open",
    index: "top_queries-2026.08.18-74305",
    uuid: "KhZng745RK2TcVooSMqQ0Q",
    pri: "1",
    rep: "0",
    "docs.count": "67",
    "docs.deleted": "0",
    "store.size": "119107",
    "pri.store.size": "119107",
  },
]);

/**
 * The same listing with one OPEN index and one CLOSED one, so the cluster-wide
 * aggregate has both inputs. Constructed from this product's measured closed-index
 * shape (status word `close`, counts as JSON `null` - docs/providers/opensearch.md
 * §6); the open row is the captured `probe_orders` verbatim.
 */
const CAT_INDICES_MIXED_BODY = JSON.stringify([
  {
    health: "yellow",
    status: "open",
    index: "probe_orders",
    uuid: "e4QJ354KTqyCX763SC2eag",
    pri: "1",
    rep: "1",
    "docs.count": "1",
    "docs.deleted": "0",
    "store.size": "4807",
    "pri.store.size": "4807",
  },
  {
    health: "yellow",
    status: "close",
    index: "probe_closed",
    uuid: "Pjif3CuaTwW2pmgHmRr8iQ",
    pri: "1",
    rep: "1",
    "docs.count": null,
    "docs.deleted": null,
    "store.size": null,
    "pri.store.size": null,
  },
]);

/** `GET /probe_orders/_mapping`. */
const ORDERS_MAPPING_BODY = JSON.stringify({
  probe_orders: {
    mappings: { properties: { customer: { type: "keyword" }, id: { type: "long" }, total: { type: "double" } } },
  },
});

/**
 * `GET /probe_shapes/_mapping` - an object, a nested container and a multi-field.
 *
 * `SELECT address, items` succeeds here (see CONTAINERS_BODY) and fails on
 * Elasticsearch, and the schema tree is identical on both anyway: containers are
 * not columns, and `note.keyword` is.
 */
const SHAPES_MAPPING_BODY = JSON.stringify({
  probe_shapes: {
    mappings: {
      properties: {
        address: { properties: { city: { type: "keyword" } } },
        items: { type: "nested", properties: { sku: { type: "keyword" } } },
        note: { type: "text", fields: { keyword: { type: "keyword" } } },
      },
    },
  },
});

/**
 * `GET /` - and `version.distribution` is the member Elasticsearch does not send
 * at all. The fork added it so a client could tell the two apart, so its presence
 * here and its absence there are both readings of the payload
 * (`VERSION_FIELDS` in `http-transport.ts`).
 */
const ROOT_BODY = JSON.stringify({
  name: "898fbd5c381a",
  cluster_name: "docker-cluster",
  cluster_uuid: "s6gmd4TDQT2z2JFFQvU-iQ",
  version: {
    distribution: "opensearch",
    number: "3.8.0",
    build_type: "tar",
    lucene_version: "10.5.0",
  },
  tagline: "The OpenSearch Project: https://opensearch.org/",
});

/** `GET /_cluster/health` - the same five members Elasticsearch sends, plus its own. */
const HEALTH_BODY = JSON.stringify({
  cluster_name: "docker-cluster",
  status: "yellow",
  timed_out: false,
  number_of_nodes: 1,
  number_of_data_nodes: 1,
  discovered_cluster_manager: true,
  active_primary_shards: 5,
  active_shards: 5,
  relocating_shards: 0,
  initializing_shards: 0,
  unassigned_shards: 2,
  active_shards_percent_as_number: 71.42857142857143,
});

/** `GET /_cluster/stats` - the one place a count arrives as a real JSON number. */
const STATS_BODY = JSON.stringify({
  cluster_name: "docker-cluster",
  indices: { count: 5, store: { size_in_bytes: 279104, reserved_in_bytes: 0 } },
});

// ============================================================================
// Object-surface payloads (#789), captured from OpenSearch 3.8.0 on 2026-09-11
// ============================================================================

/**
 * `GET /_alias`, keyed by INDEX with an inner map of that index's aliases.
 *
 * A stock node's own indices are listed too, each with an EMPTY alias map, so the
 * flattening has to tolerate an index that contributes nothing rather than assume
 * every entry yields a name.
 */
const ALIAS_BODY = JSON.stringify({
  "top_queries-2026.09.11-04089": { aliases: {} },
  ".plugins-ml-config": { aliases: {} },
  ".ds-probe_stream-000001": { aliases: {} },
  probe_orders: { aliases: { probe_orders_alias: {} } },
  ".opensearch-sap-log-types-config": { aliases: {} },
});

/**
 * `GET /_ingest/pipeline` on a node that HAS a pipeline.
 *
 * The whole listing is the user's, because this product ships no built-in pipeline
 * at all - which is what makes the empty case below a 404 rather than an empty set.
 */
const PIPELINES_BODY = JSON.stringify({
  probe_pipeline: {
    description: "libredb object-surface fixture (#789)",
    processors: [{ set: { field: "seen", value: "yes" } }],
  },
  // The two objects the SOURCE read (#789) needs, both created by
  // `tests/fixtures/docker/search-init/01-object-fixture.sh` on this product too. `probe pipe/slash`
  // sorts FIRST (a space is below an underscore), so the first pipeline of the folder is
  // the one whose name has to be percent-encoded to be readable at all.
  "probe pipe/slash": {
    description: "libredb source-read escaping fixture (#789)",
    processors: [{ set: { field: "escaped", value: "yes" } }],
  },
  probe_json_edges: {
    description: "libredb source-render fidelity fixture (#789)",
    processors: [{ set: { field: "big", value: 1 } }],
  },
});

// ----------------------------------------------------------------------------
// The per-object source endpoints (#789 Phase 2), captured verbatim from
// OpenSearch 3.8.0 on 2026-09-13 with the fixture applied.
// ----------------------------------------------------------------------------

/**
 * `GET /_ingest/pipeline/probe_pipeline` - keyed by the id, exactly as upstream.
 *
 * The per-object endpoint answers the same wrapper the listing does, so the definition
 * is the value under the id key and never the body: rendering the body would show a
 * reader a map whose only key is the name of the object they already opened.
 */
const PIPELINE_SOURCE_BODY =
  '{"probe_pipeline":{"description":"libredb object-surface fixture (#789)",' +
  '"processors":[{"set":{"field":"seen","value":"yes"}}]}}';

/** `GET /_ingest/pipeline/probe%20pipe%2Fslash` - the name that must be encoded. */
const PIPELINE_SLASH_SOURCE_BODY =
  '{"probe pipe/slash":{"description":"libredb source-read escaping fixture (#789)",' +
  '"processors":[{"set":{"field":"escaped","value":"yes"}}]}}';

/**
 * `GET /_ingest/pipeline/probe_json_edges` - the renderer-fidelity object.
 *
 * The three values a JSON re-serialisation changes, and the fixture line that creates
 * them is the same on both products with ONE difference recorded in the script: this
 * product refuses `_meta` on an ingest pipeline outright ("doesn't support one or more
 * provided configuration parameters [_meta]", HTTP 400), so the integer-like keys live
 * inside a processor's value instead.
 */
const PIPELINE_JSON_EDGES_BODY =
  '{"probe_json_edges":{"description":"libredb source-render fidelity fixture (#789)",' +
  '"processors":[{"set":{"field":"big","value":9223372036854775807}},' +
  '{"set":{"field":"sci","value":1.0E30}},' +
  '{"set":{"field":"keys","value":{"zz":1,"10":"ten","2":"two","aa":2}}}]}}';

/**
 * `GET /_index_template/probe_template` - the LISTING shape for one object.
 *
 * Measured identical to upstream's answer for the same fixture line. The definition is
 * the entry whose `name` matches, never entry zero: `GET /_index_template/probe*`
 * answers two entries on this product too.
 */
const TEMPLATE_SOURCE_BODY =
  '{"index_templates":[{"name":"probe_template","index_template":{"index_patterns":["probe-template-*"],' +
  '"template":{"mappings":{"properties":{"id":{"type":"long"}}}},"composed_of":[]}}]}';

/**
 * `GET /_index_template/probe_stream_template`, and the ONE definition the two products
 * do not agree on.
 *
 * The fixture writes `"data_stream": {}` and this product expands it to
 * `timestamp_field` while Elasticsearch expands it to `hidden` and
 * `allow_custom_routing` (both measured 2026-09-13). So the two suites' expected TEXTS
 * for this object are deliberately different, and a shared expectation would have hidden
 * whichever product it was not written from.
 */
const STREAM_TEMPLATE_SOURCE_BODY =
  '{"index_templates":[{"name":"probe_stream_template","index_template":{"index_patterns":["probe_stream*"],' +
  '"template":{"mappings":{"properties":{"@timestamp":{"type":"date"}}}},"composed_of":[],' +
  '"data_stream":{"timestamp_field":{"name":"@timestamp"}}}}]}';

/**
 * `GET /_index_template/no_such_template` - HTTP 404 carrying the FULL error envelope.
 *
 * The measurement that refutes the design's row, and it is the CORE REST layer's
 * envelope rather than the SQL plugin's Java class name: this endpoint is not the SQL
 * plugin's. A 404 on a NAMED object is absence whatever the body carries, because the
 * pipeline endpoint answers `{}` for the same event.
 */
const TEMPLATE_ABSENT_BODY =
  '{"error":{"root_cause":[{"type":"resource_not_found_exception","reason":' +
  '"index template matching [no_such_template] not found"}],"type":"resource_not_found_exception",' +
  '"reason":"index template matching [no_such_template] not found"},"status":404}';

/**
 * `GET /_ingest/pipeline` on a node that has NONE - HTTP 404, body `{}`.
 *
 * THE measured difference between the two products this one implementation serves,
 * and it is not a difference in the wire contract: both answer 404 for an empty set.
 * It is a difference in what a stock cluster HOLDS. A stock Elasticsearch node ships
 * 21 managed pipelines, so reaching this state there took `DELETE /_ingest/pipeline/*`
 * and the built-ins returned about twenty seconds later (measured 2026-09-11); a stock
 * OpenSearch node ships none, so this IS the ordinary first-run answer here. A transport that classified on
 * the status would put "unavailable" on the Ingest Pipelines folder of every fresh
 * OpenSearch cluster, when the truth is zero.
 */
const PIPELINES_ABSENT_BODY = "{}";

/** `GET /_index_template`. This product ships none, so both entries are the fixture's. */
const TEMPLATES_BODY = JSON.stringify({
  index_templates: [
    { name: "probe_template", index_template: { index_patterns: ["probe-template-*"], composed_of: [] } },
    {
      name: "probe_stream_template",
      index_template: { index_patterns: ["probe_stream*"], data_stream: {}, composed_of: [] },
    },
  ],
});

/**
 * `GET /_data_stream`.
 *
 * Measured shorter than Elasticsearch's: no `system`, no `hidden`, no `index_mode`,
 * and the backing index name carries no date. `name` and the backing indices are the
 * members both products share, and `name` is the only one the listing reads - through
 * this product's OWN name key, which is why the constant exists rather than the
 * template listing's being borrowed for both.
 */
const DATA_STREAMS_BODY = JSON.stringify({
  data_streams: [
    {
      name: "probe_stream",
      timestamp_field: { name: "@timestamp" },
      indices: [{ index_name: ".ds-probe_stream-000001", index_uuid: "NzcJ_j43QlaXdvqSuGPRrA" }],
      generation: 1,
      status: "YELLOW",
      template: "probe_stream_template",
    },
  ],
});

/** The mapping an alias and a data stream resolve to, keyed by the CONCRETE index. */
const ALIAS_MAPPING_BODY = JSON.stringify({
  probe_orders: { mappings: { properties: { customer: { type: "keyword" }, id: { type: "long" } } } },
});
const STREAM_MAPPING_BODY = JSON.stringify({
  ".ds-probe_stream-000001": {
    mappings: { _data_stream_timestamp: { enabled: true }, properties: { "@timestamp": { type: "date" } } },
  },
});

// ============================================================================
// Fake cluster
// ============================================================================

interface Reply {
  status?: number;
  body: string;
}

let sentPaths: string[] = [];
let sentBodies: (Record<string, unknown> | null)[] = [];
let replyFor: (path: string, body: Record<string, unknown> | null) => Reply;

function ok(body: string): Reply {
  return { body };
}

/** The paths the transport asks for, answered as the live cluster answers them. */
function defaultReply(path: string, body: Record<string, unknown> | null): Reply {
  // Elasticsearch's endpoint, which this cluster refuses to route - and the refusal
  // is what proves an `elasticsearch` connection is pointed at the wrong product.
  if (path.startsWith("/_sql")) return { status: 405, body: WRONG_ENDPOINT_BODY };

  if (path.startsWith("/_plugins/_sql")) {
    if (typeof body?.cursor === "string") {
      return ok(body.cursor === CURSOR_ONE ? PAGE_TWO_BODY : PAGE_THREE_BODY);
    }
    return sqlReply(String(body?.query));
  }

  if (path === "/") return ok(ROOT_BODY);
  // The agent open's login check: the default node runs with its security plugin off, which registers no such endpoint.
  if (path === "/_plugins/_security/api/permissionsinfo") {
    return {
      status: 400,
      body: '{"error":"no handler found for uri [/_plugins/_security/api/permissionsinfo] and method [GET]"}',
    };
  }
  // The agent statement check's two questions about a statement's index expression.
  if (path.startsWith("/_resolve/index/")) return resolveReply(path);
  if (path.includes("/_field_caps?")) return fieldCapsReply(path);
  // 3.8.0 does not recognize the DELETE setting, so the filtered read answers nothing, and its result limit is the
  // default (both measured).
  if (path.startsWith("/_cluster/settings") && path.endsWith("plugins.query.size_limit")) {
    return ok('{"defaults":{"plugins":{"query":{"size_limit":"10000"}}}}');
  }
  if (path.startsWith("/_cluster/settings")) return ok("{}");
  if (path.startsWith("/_cat/indices")) return ok(CAT_INDICES_BODY);
  if (path === "/_cluster/health") return ok(HEALTH_BODY);
  if (path === "/_cluster/stats") return ok(STATS_BODY);
  if (path === "/probe_orders/_mapping") return ok(ORDERS_MAPPING_BODY);
  if (path === "/probe_shapes/_mapping") return ok(SHAPES_MAPPING_BODY);
  // The object-surface listings (#789), each one GET against a REST endpoint rather
  // than the SQL surface: neither product's grammar can reach any of these objects.
  if (path === "/_alias") return ok(ALIAS_BODY);
  if (path === "/_ingest/pipeline") return ok(PIPELINES_BODY);
  if (path === "/_index_template") return ok(TEMPLATES_BODY);
  // The per-object source reads (#789 Phase 2). Each path is exact, percent-encoding
  // included, so a name written into the URL unencoded reaches the unrouted-path throw
  // below rather than being served the object it names.
  if (path === "/_ingest/pipeline/probe_pipeline") return ok(PIPELINE_SOURCE_BODY);
  if (path === "/_ingest/pipeline/probe%20pipe%2Fslash") return ok(PIPELINE_SLASH_SOURCE_BODY);
  if (path === "/_ingest/pipeline/probe_json_edges") return ok(PIPELINE_JSON_EDGES_BODY);
  if (path === "/_index_template/probe_template") return ok(TEMPLATE_SOURCE_BODY);
  if (path === "/_index_template/probe_stream_template") return ok(STREAM_TEMPLATE_SOURCE_BODY);
  if (path === "/_data_stream") return ok(DATA_STREAMS_BODY);
  if (path === "/probe_orders_alias/_mapping") return ok(ALIAS_MAPPING_BODY);
  if (path === "/probe_stream/_mapping") return ok(STREAM_MAPPING_BODY);
  // The bulk column read (#789): ONE `_mapping` request naming the whole index folder,
  // answered by COMPOSING the single-index bodies rather than by writing a third one, so
  // the batch and the single read cannot be compared against two different servers.
  if (path === "/probe_orders,probe_shapes/_mapping") {
    return ok(JSON.stringify({ ...JSON.parse(ORDERS_MAPPING_BODY), ...JSON.parse(SHAPES_MAPPING_BODY) }));
  }

  // Every other NAMED object on the two source endpoints, answered the way the cluster
  // answers it (#789): the pipeline endpoint spells absence as HTTP 404 with `{}` and the
  // template endpoint spells the same event as HTTP 404 with the full error envelope.
  // Both measured 2026-09-13, and the two spellings are why absence is decided on the
  // status alone for a named object.
  if (path.startsWith("/_ingest/pipeline/")) return { status: 404, body: "{}" };
  if (path.startsWith("/_index_template/")) return { status: 404, body: TEMPLATE_ABSENT_BODY };

  // Every other index name: the core REST layer's snake_case 404.
  if (path.endsWith("/_mapping")) return { status: 404, body: MAPPING_NOT_FOUND_BODY };

  throw new Error(`the fake cluster was asked for an unrouted path: ${path}`);
}

/**
 * What a stock 3.8.0 node seeded per docs/providers/opensearch.md section 11.4 resolves `*` to with the SQL endpoint's
 * expansion (measured 2026-11-02): visible indices whose names start with a dot among them, and its field
 * capabilities read the same concrete indices.
 */
const STOCK_RESOLVE_BODY = JSON.stringify({
  indices: [
    { name: ".plugins-ml-config", attributes: ["open"] },
    { name: "probe_orders", aliases: ["probe_orders_alias"], attributes: ["open"] },
    { name: "top_queries-2026.08.18-74305", attributes: ["open"] },
  ],
  aliases: [{ name: "probe_orders_alias", indices: ["probe_orders"] }],
  data_streams: [],
});

/** The query insights plugin's index on that node: no leading dot and no hidden mark. */
const STOCK_INSIGHTS = { name: "top_queries-2026.08.18-74305", attributes: ["open"] };

/** The index expression a resolution or a field capabilities path names, decoded. */
function expressionOf(path: string, prefix: string, suffix: string): string {
  const raw = path.slice(prefix.length, path.indexOf(suffix, prefix.length));
  return decodeURIComponent(raw);
}

/**
 * The server's own resolution: `*` as a stock node answers it, a name with `no_such` in it as nothing (measured: 200
 * with three empty lists), the alias over `probe_orders` as that alias, and any other name as one visible index.
 */
function resolveReply(path: string): Reply {
  const expression = expressionOf(path, "/_resolve/index/", "?");
  if (expression === "*") return ok(STOCK_RESOLVE_BODY);
  if (expression.includes("no_such")) return ok('{"indices":[],"aliases":[],"data_streams":[]}');
  if (expression === "probe_orders_alias") {
    return ok('{"indices":[],"aliases":[{"name":"probe_orders_alias","indices":["probe_orders"]}],"data_streams":[]}');
  }
  if (expression === "t*") return ok(JSON.stringify({ indices: [STOCK_INSIGHTS], aliases: [], data_streams: [] }));
  if (expression === "probe_insights_view") {
    return ok(
      JSON.stringify({
        indices: [],
        aliases: [{ name: "probe_insights_view", indices: [STOCK_INSIGHTS.name] }],
        data_streams: [],
      }),
    );
  }
  return ok(JSON.stringify({ indices: [{ name: expression, attributes: ["open"] }], aliases: [], data_streams: [] }));
}

/** The indices the SQL endpoint reads for an expression, consistent with {@link resolveReply}. */
function fieldCapsReply(path: string): Reply {
  const expression = expressionOf(path, "/", "/_field_caps");
  if (expression === "*") {
    return ok('{"indices":[".plugins-ml-config","probe_orders","top_queries-2026.08.18-74305"],"fields":{}}');
  }
  if (expression.includes("no_such")) return ok('{"indices":[],"fields":{}}');
  const read =
    expression === "probe_orders_alias"
      ? "probe_orders"
      : expression === "t*" || expression === "probe_insights_view"
        ? STOCK_INSIGHTS.name
        : expression;
  return ok(JSON.stringify({ indices: [read], fields: {} }));
}

/** Route a statement onto the measured answer for it. */
function sqlReply(sql: string): Reply {
  if (sql === "SELECT 1") return ok(PROBE_BODY);
  // The open's DELETE probe, refused as 3.8.0 refuses every DELETE (tests/fixtures/opensearch/3.8.0/delete-setting/).
  if (sql.startsWith("DELETE FROM libredb_delete_probe_")) {
    return sqlFault(
      "SQLFeatureNotSupportedException",
      `Query must start with SELECT, DELETE, SHOW or DESCRIBE: ${sql}`,
      400,
    );
  }
  if (sql.includes("nope_missing")) return { status: 404, body: MISSING_INDEX_BODY };
  if (sql.includes(" AS who")) return ok(ALIASED_BODY);
  if (sql.includes("address")) return ok(CONTAINERS_BODY);
  if (sql.includes("top_queries") || sql.includes("probe_paged")) return ok(PAGE_ONE_BODY);

  return ok(ORDERS_BODY);
}

/** The paths `defaultReply` was asked for and routes nowhere, each a failure of the test that sent it. */
let unrouted: string[] = [];

/**
 * The scripted cluster's route, as the legacy `installFetch` routed: each request recorded by its path and query and
 * its JSON body, then answered by `replyFor`, every answer as JSON (measured: success and failure alike). A path no
 * reply routes answers HTTP 500 and is kept in `unrouted`, which `afterEach` asserts empty.
 */
function clusterRoute(request: ScriptedRequest): ScriptedAnswer {
  const url = new URL(request.url);
  const path = `${url.pathname}${url.search}`;
  const body = request.body === "" ? null : (JSON.parse(request.body) as Record<string, unknown>);
  sentPaths.push(path);
  sentBodies.push(body);
  let reply: Reply;
  try {
    reply = replyFor(path, body);
  } catch (error) {
    unrouted.push(path);
    return { status: 500, text: JSON.stringify({ error: String(error) }) };
  }
  return { status: reply.status ?? 200, text: reply.body, headers: { "content-type": "application/json" } };
}

/** Serve one path differently and leave every other read alone. */
function overridePath(match: string, reply: Reply): void {
  replyFor = (path, body) => (path.includes(match) ? reply : defaultReply(path, body));
}

/** The statement the provider sent that mentions `match`, or a failure naming it. */
function sqlWith(match: string): string {
  const sent = sentBodies.find((body) => typeof body?.query === "string" && body.query.includes(match));
  if (!sent) throw new Error(`no statement matching "${match}" was sent`);
  return String(sent.query);
}

// ============================================================================
// The record's calls
// ============================================================================

/** What a failure carries as the record throws it: its record's kind, deny code and outcome, and its words. */
interface Failure extends ProviderErrorRecord {
  readonly message: string;
}

/** The record's failure a rejected call threw; anything that is no record's failure is thrown on. */
async function failureOf(run: Promise<unknown>): Promise<Failure> {
  try {
    await run;
  } catch (error) {
    const found = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as ProviderErrorRecord | undefined;
    if (found === undefined) throw error;
    return { ...found, message: (error as Error).message };
  }
  throw new Error("the call was expected to fail and did not");
}

/** One statement's answer, read as Studio's host reads it: the columns, the rows keyed by them, the count. */
interface Ran {
  readonly fields: string[];
  readonly columnTypes: Record<string, string>;
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number | undefined;
  readonly answer: ExecuteAnswer;
}

async function read(answer: ExecuteAnswer): Promise<Ran> {
  expect(answer.results).toHaveLength(1);
  const [result] = answer.results;
  const fields = result.columns.map((column) => column.name);
  const columnTypes = Object.fromEntries(
    result.columns.flatMap((column) => (column.type === undefined ? [] : [[column.name, column.type] as const])),
  );
  const batch = await result.next({ maxRows: 100_000, maxBytes: 32 * 1024 * 1024, measure: encodedRowBytes });
  const rows = batch.rows.map((row) => Object.fromEntries(fields.map((name, i) => [name, row[i]] as const)));
  return { fields, columnTypes, rows, rowCount: result.rowCount, answer };
}

/**
 * One opened session's record calls, each named as the legacy suite named the provider method it stood for, so a
 * title reads as it did: console execute on the editor's path (`query`) and the agent's (`queryReadOnly`), the
 * object tree's actions and the source, the monitoring panels and health. Each call carries a fresh call context.
 */
interface RecordCalls {
  readonly handle: SearchSession;
  query(statement: string, params?: readonly unknown[]): Promise<Ran>;
  queryReadOnly(statement: string, budget: ReadBudget, mode?: ReadOnlyMode): Promise<Ran>;
  getOverview(): Promise<DatabaseOverview>;
  getTableStats(): Promise<readonly TableStats[]>;
  getStorageStats(): Promise<readonly StorageStats[]>;
  getHealth(): Promise<HealthInfo>;
  countObjects(container: readonly string[]): Promise<Readonly<Record<string, KindCount>>>;
  listObjects(container: readonly string[], kind: string): Promise<readonly DatabaseObject[]>;
  describeObject(path: readonly string[], kind: string): Promise<ObjectDetail>;
  describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch>;
  readObjectSource(path: readonly string[], kind: string, ctx?: CallContext): Promise<ObjectSourceDocument>;
}

/** One monitoring panel's answer. */
function panel(handle: SearchSession, request: MonitoringPanelRequest): Promise<MonitoringPanelAnswer> {
  return record.impl.monitoring!.panel!(handle, request, callContext());
}

/** One object tree action's answer. */
function treeAnswer(handle: SearchSession, request: TreeRequest): Promise<TreeAnswer> {
  return record.impl.objects!.tree!(handle, request, callContext());
}

/** The answer's member `key`, or a failure naming the member that was missing. */
function memberOf<T>(answer: object, key: string): T {
  if (!(key in answer)) throw new Error(`expected the ${key} member`);
  return (answer as Record<string, T>)[key] as T;
}

function callsOf(handle: SearchSession): RecordCalls {
  return {
    handle,
    query: async (statement, params) =>
      read(
        await record.impl.console.execute(
          handle,
          { statement, page: { unlimited: true }, ...(params === undefined ? {} : { params }) },
          callContext(),
        ),
      ),
    queryReadOnly: async (statement, budget, mode) =>
      read(
        await record.impl.console.execute(
          handle,
          { statement, page: { unlimited: true }, readOnly: { budget, ...(mode === undefined ? {} : { mode }) } },
          callContext(),
        ),
      ),
    getOverview: async () => memberOf(await panel(handle, { panel: "overview" }), "overview"),
    getTableStats: async () => memberOf(await panel(handle, { panel: "tables" }), "tables"),
    getStorageStats: async () => memberOf(await panel(handle, { panel: "storage" }), "storage"),
    getHealth: () => record.impl.health!(handle, callContext()),
    countObjects: async (container) => memberOf(await treeAnswer(handle, { action: "count", container }), "counts"),
    listObjects: async (container, kind) =>
      memberOf(await treeAnswer(handle, { action: "list", container, kind }), "objects"),
    describeObject: async (path, kind) =>
      memberOf(await treeAnswer(handle, { action: "describe", path, kind }), "detail"),
    describeObjects: async (container, kind, limit) => {
      const answer = await treeAnswer(
        handle,
        limit === undefined
          ? { action: "describeMany", container, kind }
          : { action: "describeMany", container, kind, limit },
      );
      if (!("details" in answer)) throw new Error("expected a batch");
      return answer as ObjectDetailBatch;
    },
    readObjectSource: (path, kind, ctx = callContext()) => record.impl.objects!.source!(handle, { path, kind }, ctx),
  };
}

const opened: SearchSession[] = [];

/** Opens an OpenSearch session (or one of `engine`) through the record under `policy`, closed after the test. */
async function openSession(policy: OpenPolicy = EDITOR, engine: SearchDialectId = "opensearch"): Promise<RecordCalls> {
  const { handle } = await record.impl.open(openContext(policy, engine));
  opened.push(handle as SearchSession);
  return callsOf(handle as SearchSession);
}

/** The editor's session, as the legacy provider's `connect()` opened it. */
function connectProvider(): Promise<RecordCalls> {
  return openSession();
}

/** Whether a source part is a refusal, which carries no text. */
function isSourcePartUnavailable(part: ObjectSourcePart): part is Extract<ObjectSourcePart, { unavailable: string }> {
  return "unavailable" in part;
}

/** The object model the manifest declares for OpenSearch. */
function openSearchModel(): ObjectModel {
  const engine = manifest.engines.find((candidate) => candidate.id === "opensearch");
  if (engine === undefined) throw new Error("the manifest declares no opensearch engine");
  return engine.objects as unknown as ObjectModel;
}

/** The seam error a rejected call threw, typed so its category can be read. */
async function faultOf(call: () => Promise<unknown>): Promise<SearchTransportError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof SearchTransportError) return error;
    throw error;
  }
  throw new Error("the call was expected to fail and did not");
}

beforeAll(async () => {
  server = await startScriptedServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  sentPaths = [];
  sentBodies = [];
  unrouted = [];
  replyFor = defaultReply;
  server.route = clusterRoute;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => record.impl.close(handle, callContext())));
  for (const built of transports.splice(0)) built.close();
  expect(unrouted).toEqual([]);
});

// ============================================================================
// The envelope
// ============================================================================

describe("OpenSearch envelope", () => {
  test("reads rows out of schema/datarows, which is not where Elasticsearch puts them", async () => {
    const result = await transport().query("SELECT id, customer, total FROM probe_orders", SIGNAL);

    expect(result.fieldNames).toEqual(["id", "customer", "total"]);
    // Mapping types, not SQL types - the same vocabulary the schema tree shows.
    expect(result.columnTypes).toEqual({ id: "long", customer: "keyword", total: "double" });
    expect(result.rows).toEqual([{ id: 1, customer: "acme", total: 99.5 }]);
  });

  test("prefers the alias member over name, which Elasticsearch folds together", async () => {
    // Measured on both for `SELECT customer AS who FROM probe_orders`:
    //   OpenSearch     {"name":"customer","alias":"who","type":"keyword"}
    //   Elasticsearch  {"name":"who","type":"keyword"}
    // Reading `name` alone would label this column `customer` here - the name the
    // user aliased away - which is a wrong label rather than a missing one.
    const result = await transport().query("SELECT customer AS who FROM probe_orders", SIGNAL);

    expect(result.fieldNames).toEqual(["who"]);
    expect(result.columnTypes).toEqual({ who: "keyword" });
    expect(result.rows).toEqual([{ who: "acme" }]);
  });

  // An alias that is present but not text would otherwise be passed over for `name`, which is
  // the name the user aliased away: the wrong label above. It is refused, as a name that is
  // not text is; an alias the engine sends as null is no alias, and the name stands.
  test.each<[string, string]>([
    ["an object", '{"first":"who"}'],
    ["a number", "7"],
  ])("refuses a column whose declared alias is %s", async (_label, alias) => {
    replyFor = () =>
      ok(
        `{"schema":[{"name":"customer","alias":${alias},"type":"keyword"}],"datarows":[["acme"]],"total":1,"size":1,"status":200}`,
      );

    await expect(transport().query("SELECT customer AS who FROM probe_orders", SIGNAL)).rejects.toThrow(
      "OpenSearch declared a column whose alias is not text, so the result cannot be read",
    );
  });

  test("names a column by its name when the alias is null", async () => {
    replyFor = () =>
      ok(
        '{"schema":[{"name":"customer","alias":null,"type":"keyword"}],"datarows":[["acme"]],"total":1,"size":1,"status":200}',
      );

    const result = await transport().query("SELECT customer FROM probe_orders", SIGNAL);
    expect(result.fieldNames).toEqual(["customer"]);
  });

  test("reports the total member as totalHits, which Elasticsearch sends no counterpart for", async () => {
    const result = await transport().query("SELECT id, customer, total FROM probe_orders", SIGNAL);

    // 1, and it is a number the SERVER stated. `SearchQueryResult.totalHits` is
    // nullable precisely because Elasticsearch states nothing here, so a caller
    // must read null as "unknown" rather than as zero.
    expect(result.totalHits).toBe(1);
  });

  test("targets the SQL plugin's own path, which Elasticsearch does not have", async () => {
    await transport().query("SELECT 1", SIGNAL);

    // No query string either: the plugin's default format IS the envelope above,
    // while Elasticsearch needs `?format=json` or answers its own tabular text.
    expect(sentPaths).toEqual(["/_plugins/_sql"]);
  });

  test("follows a cursor and rebuilds pages that carry datarows and no schema", async () => {
    // Measured by walking `{"query":"SELECT id FROM top_queries-...","fetch_size":30}`
    // to its end: 30 rows + cursor + total, then 30 rows + cursor and NOTHING else,
    // then 7 rows and no cursor. Later pages have no column declaration on them, so
    // the names have to come from page one - and here they are rebuilt against the
    // OTHER rows key, which is the part that is specific to this product.
    const result = await transport().query("SELECT id FROM `top_queries-2026.08.18-74305`", SIGNAL);

    expect(result.fieldNames).toEqual(["id"]);
    expect(result.rows).toHaveLength(5);
    expect(result.rows[4]).toEqual({ id: "3c1f1d19-0a4b-4a52-9f6a-2b1c0d3e4f50" });
    // Page one's count, unchanged by pages that report none of their own.
    expect(result.totalHits).toBe(67);
  });

  test("reads the distribution member as the product, which Elasticsearch omits", async () => {
    // The fork added `distribution` so a client could tell the two apart, so its
    // ABSENCE is Elasticsearch's signature and this presence is OpenSearch's.
    expect(await transport().version(SIGNAL)).toEqual({ version: "3.8.0", product: "opensearch" });
  });
});

// ============================================================================
// Faults
// ============================================================================

describe("OpenSearch faults", () => {
  /**
   * Every name here is a JAVA CLASS, and every row was measured with one probe
   * against the live plugin. The table in `DIALECTS` in `http-transport.ts` is doing real
   * work: nothing about `EOFParserException` reads as "syntax" to anything but that
   * table, and nothing about `SQLFeatureNotSupportedException` reads as the answer
   * to a MISTYPED keyword - which is what it is here, while Elasticsearch calls the
   * same typo a `parsing_exception`. The asymmetry is reported, not papered over.
   */
  test.each([
    [
      "SELEKT 1",
      "SQLFeatureNotSupportedException",
      "Query must start with SELECT, DELETE, SHOW or DESCRIBE: SELEKT 1",
      "unsupported",
    ],
    [
      "DELETE FROM probe_orders WHERE id = 99",
      "SQLFeatureNotSupportedException",
      "Query must start with SELECT, DELETE, SHOW or DESCRIBE: DELETE FROM probe_orders WHERE id = 99",
      // DELETE is in this grammar and off by default, so a stock node refuses it
      // here; Elasticsearch's grammar has no DELETE at all.
      "unsupported",
    ],
    [
      "SELECT nosuchfield FROM probe_orders",
      "SemanticCheckException",
      "can't resolve Symbol(namespace=FIELD_NAME, name=nosuchfield) in type env",
      "unknown-object",
    ],
    ["SELECT FROM probe_orders", "ParserException", "ERROR. token : FROM, pos : 11", "syntax"],
    // Matched by the `/ParserException$/` shape rule rather than by an entry, so a
    // third parser fault is classified correctly the first time a user hits it.
    ["SELECT * FROM probe_orders WHERE", "EOFParserException", "EOF", "syntax"],
    ["SELECT customer FROM probe_orders LIMIT abc", "NumberFormatException", 'For input string: "abc"', "syntax"],
    [
      "SELECT 1 AS c, 2 AS c",
      "IllegalArgumentException",
      "Multiple entries with same key: c=2 and c=1",
      // Not classifiable beyond "refused", so it lands in `engine` by omission from
      // the fault table rather than by a guess about what it means.
      "engine",
    ],
    [
      "SELECT sillyfunc(1)",
      "NullPointerException",
      'Cannot invoke "com.alibaba.druid.sql.ast.statement.SQLTableSource.getAlias()" because the return value of "com.alibaba.druid.sql.dialect.mysql.ast.statement.MySqlSelectQueryBlock.getFrom()" is null',
      "engine",
    ],
    // Typed as the seam's own category union rather than as `string`, so a category
    // that stops existing fails the typecheck here instead of the assertion.
  ] as [string, string, string, SearchErrorCategory][])(
    "classifies %s by its Java class name",
    async (sql, type, details, category) => {
      overridePath("/_plugins/_sql", sqlFault(type, details, 400));

      const fault = await faultOf(() => transport().query(sql, SIGNAL));

      expect(fault.category).toBe(category);
      expect(fault.engineType).toBe(type);
      // The engine's own words, verbatim: they are the only text that locates the
      // fault, and the constant `reason` banner identifies nothing.
      expect(fault.message).toBe(details);
    },
  );

  test("reads a missing index off the body, not off its 404", async () => {
    // The same typo is HTTP 400 on Elasticsearch and HTTP 404 here, so a
    // status-driven classifier would call it a bad request on one product and a
    // missing endpoint on the other.
    const fault = await faultOf(() => transport().query("SELECT * FROM nope_missing", SIGNAL));

    expect(fault.category).toBe("unknown-object");
    expect(fault.engineType).toBe("IndexNotFoundException");
    // The footer OpenSearch appends - advice about re-sending the request in
    // another format - is stripped; it is about this REST API, not about the
    // statement the user wrote.
    expect(fault.message).toBe("[nope_missing] IndexNotFoundException[no such index [nope_missing]]");
  });

  test("classifies the mapping endpoint's snake_case fault, which the SQL plugin never sends", async () => {
    // The SQL plugin answers `IndexNotFoundException` for a missing index and the
    // CORE REST layer answers `index_not_found_exception` for the same one, so this
    // product speaks BOTH vocabularies depending on which endpoint replied. Only a
    // live probe of `mapping()` catches it: with the SQL spellings alone, a missing
    // index would reach introspection as an unclassified engine fault.
    const fault = await faultOf(() => transport().mapping("nope_missing", SIGNAL));

    expect(fault.category).toBe("unknown-object");
    expect(fault.engineType).toBe("index_not_found_exception");
    // The core layer puts its text in `reason` and sends no `details`, which is
    // Elasticsearch's shape rather than the plugin's.
    expect(fault.message).toBe("no such index [nope_missing]");
  });

  test("refuses duplicate output names instead of needing them disambiguated", async () => {
    // `SELECT 1 AS c, 2 AS c` answers HTTP 200 on Elasticsearch with TWO columns
    // named `c`, which is what `uniqueFieldNames` upholds the seam's uniqueness
    // invariant against. Here the engine refuses the statement outright, so that
    // code can never fire on this product - a fact about the engine, not dead code.
    overridePath(
      "/_plugins/_sql",
      sqlFault("IllegalArgumentException", "Multiple entries with same key: c=2 and c=1", 400),
    );

    const fault = await faultOf(() => transport().query("SELECT 1 AS c, 2 AS c", SIGNAL));

    expect(fault.message).toBe("Multiple entries with same key: c=2 and c=1");
  });

  test("reads a string-valued error as never having reached the SQL engine", async () => {
    // What this cluster answers a request for ELASTICSEARCH's endpoint: HTTP 405,
    // with `error` as a STRING where an engine fault spells it as an object. That
    // JSON type is the discriminator, and the status is not consulted at all.
    const fault = await faultOf(() => transport("elasticsearch").query("SELECT 1", SIGNAL));

    expect(fault.category).toBe("unreachable");
    expect(fault.message).toContain("Incorrect HTTP method for uri [/_sql?format=json]");
  });
});

// ============================================================================
// One implementation, two type-ids
// ============================================================================

describe("OpenSearch shares the Elasticsearch implementation", () => {
  test("names OpenSearch in the messages it writes itself", async () => {
    const provider = await connectProvider();

    const failure = await failureOf(provider.query("SELECT 1", [1]));
    expect(failure.kind).toBe("query");
    expect(failure.message).toMatch(/^OpenSearch binds statement parameters/);
  });
});

// ============================================================================
// Query
// ============================================================================

describe("OpenSearch console execute", () => {
  test("keeps a long past 2^53 exact, as its digits, on every page", async () => {
    // Measured on 3.9.0 on 2026-10-04: `datarows` carries a `long` as an UNQUOTED JSON
    // number, and a plain JSON.parse showed 9223372036854776000 and 9007199254740992 in
    // the grid, the API and every export. A value in the safe range stays a number.
    const provider = await connectProvider();
    replyFor = (path, body) => {
      if (!path.startsWith("/_plugins/_sql")) return defaultReply(path, body);
      if (typeof body?.cursor === "string") {
        return ok('{"datarows":[["b",-9223372036854775808,7,9007199254740991]],"status":200}');
      }
      return ok(
        '{"schema":[{"name":"k","type":"keyword"},{"name":"lng","type":"long"},{"name":"small","type":"integer"},' +
          '{"name":"big","type":"long"}],"cursor":"c1","total":2,' +
          '"datarows":[["a",9223372036854775807,42,9007199254740993]],"size":1,"status":200}',
      );
    };

    const result = await provider.query("SELECT k, lng, small, big FROM types");

    expect(result.rows).toEqual([
      { k: "a", lng: "9223372036854775807", small: 42, big: "9007199254740993" },
      { k: "b", lng: "-9223372036854775808", small: 7, big: 9007199254740991 },
    ]);
  });

  test("reports a missing index as a query error even though the answer is a 404", async () => {
    // A status-driven mapping would have made this a connection failure and sent the
    // user to check a cluster that answered perfectly well; the same statement on
    // Elasticsearch arrives as a 400. The category comes from the body on both.
    const provider = await connectProvider();

    const failure = await failureOf(provider.query("SELECT * FROM nope_missing"));

    expect(failure.kind).toBe("query");
    expect(failure.message).toContain("no such index [nope_missing]");
  });

  test("a 403 naming an engine fault is that fault, not a refused login (#1413)", async () => {
    // The transport is shared with Elasticsearch, which answers a closed index with 403 and
    // `cluster_block_exception` (measured on 9.5.3). The same rule holds here: a 401/403 whose body
    // names a fault that is not a security one is a query error carrying the engine's reason.
    const provider = await connectProvider();
    overridePath("/_plugins/_sql", {
      status: 403,
      body: JSON.stringify({
        error: {
          type: "cluster_block_exception",
          reason: "index [closed_idx] blocked by: [FORBIDDEN/4/index closed];",
        },
        status: 403,
      }),
    });

    const failure = await failureOf(provider.query("SELECT a FROM closed_idx"));

    expect(failure.kind).toBe("query");
    expect(failure.message).toContain("index [closed_idx] blocked by: [FORBIDDEN/4/index closed];");
  });

  test("carries the plugin's own wording through, banner and footer removed", async () => {
    const provider = await connectProvider();
    // The connect probe has already run, so only the user's statement is refused.
    const unknownColumn = "can't resolve Symbol(namespace=FIELD_NAME, name=nosuchfield) in type env";
    overridePath("/_plugins/_sql", sqlFault("SemanticCheckException", unknownColumn, 400));

    // `reason` is the constant "Invalid SQL query" here, so the detail is the only
    // text that says which part of the statement is wrong. On Elasticsearch the
    // roles are reversed and `reason` is the good text.
    await expect(provider.query("SELECT nosuchfield FROM probe_orders")).rejects.toThrow(unknownColumn);
  });

  test("drops the total the answer carried, so both type-ids report one row count", async () => {
    // `total` is 67 on page one of the measured paged answer while the served rows
    // are 5. Elasticsearch reports no total at all, so surfacing it would put a
    // "showing 5 of 67" notice on one type-id and never on the other for identical
    // statements - which is why `executeAnswer` in `provider.ts` drops it knowingly.
    const provider = await connectProvider();

    const result = await provider.query("SELECT id FROM `top_queries-2026.08.18-74305`");

    expect(result.rowCount).toBe(5);
    expect(result.fields).toEqual(["id"]);
    expect(result.columnTypes).toEqual({ id: "keyword" });
    expect(result.answer.results[0]).not.toHaveProperty("totalHits");
  });

  test("connects on SELECT 1, which needs no index and proves the product", async () => {
    await connectProvider();

    // The plugin's path is product-specific and the wrong one never reaches a SQL
    // engine, so a connected transport is evidence that the type-id names the
    // product actually listening.
    expect(sqlWith("SELECT 1")).toBe("SELECT 1");
    expect(sentBodies[0]).toEqual({ query: "SELECT 1" });
    expect(sentPaths).toEqual(["/_plugins/_sql"]);
  });

  test("fails an Elasticsearch connection pointed at this cluster, quoting its refusal", async () => {
    // The measured cross-product mistake: `POST /_sql?format=json` answers HTTP 405
    // here. The connect probe is what turns a mis-typed connection into an error at
    // the connection form rather than at the user's first query.
    const failure = await failureOf(openSession(EDITOR, "elasticsearch"));

    expect(failure.kind).toBe("connection");
    expect(failure.message).toContain("Incorrect HTTP method for uri [/_sql?format=json]");
  });
});

// ============================================================================
// Schema
// ============================================================================

// ============================================================================
// Monitoring
// ============================================================================

describe("OpenSearch monitoring", () => {
  test("names the product from the connection, not from the distribution member", async () => {
    // The payload says `"distribution":"opensearch"` - a wire word - and the
    // connect probe already proved which product is listening, so the overview
    // reads the name this product goes by.
    const provider = await connectProvider();

    const overview = await provider.getOverview();

    expect(overview.version).toBe("OpenSearch 3.8.0");
  });

  test("counts only the user's indices, which is half of what this cluster lists", async () => {
    const provider = await connectProvider();

    const overview = await provider.getOverview();

    // Four visible indices, two of them the engine's own. Counting everything
    // would report a cluster holding data nobody put there - and on a stock
    // Elasticsearch node the same count would be honest, which is exactly why the
    // filter has to be here rather than product-specific.
    expect(overview.tableCount).toBe(2);
    expect(overview.indexCount).toBe(0);
    expect(overview.databaseSize).toBe("272.56 KB");
    expect(overview.databaseSizeBytes).toBe(279104);
    // A cluster that publishes the figure keeps it, including a real measured 0: only an
    // unpublished size is absent.
    expect("databaseSizeBytes" in overview).toBe(true);
  });

  test("hides the security plugin's audit indices and keeps a user index of another name", async () => {
    // OpenSearch 3.9.0 listed `security-auditlog-2026.10.04` as a table (#1428). The security
    // plugin's default name is the rolling pattern security-auditlog-YYYY.MM.dd, so the rule is
    // the prefix. `app-security-notes` shares none of it and stays; `security-auditlog` without
    // the trailing hyphen-and-suffix is not the rolling pattern and stays too.
    const provider = await connectProvider();
    overridePath(
      "/_cat/indices",
      ok(
        JSON.stringify([
          {
            health: "yellow",
            status: "open",
            index: "probe_orders",
            "docs.count": "1",
            "pri.store.size": "4807",
          },
          {
            health: "green",
            status: "open",
            index: "security-auditlog-2026.10.04",
            "docs.count": "40",
            "pri.store.size": "9000",
          },
          {
            health: "yellow",
            status: "open",
            index: "app-security-notes",
            "docs.count": "3",
            "pri.store.size": "100",
          },
          {
            health: "yellow",
            status: "open",
            index: "security-auditlog",
            "docs.count": "1",
            "pri.store.size": "50",
          },
        ]),
      ),
    );

    const stats = await provider.getTableStats();
    const listed = (await provider.listObjects([], "index")).map((object) => object.name);

    expect(stats.map((row) => row.tableName).sort()).toEqual([
      "app-security-notes",
      "probe_orders",
      "security-auditlog",
    ]);
    expect(listed.sort()).toEqual(["app-security-notes", "probe_orders", "security-auditlog"]);
    expect(stats.map((row) => row.tableName)).not.toContain("security-auditlog-2026.10.04");
  });

  test("excludes the same bookkeeping indices from the table stats", async () => {
    const provider = await connectProvider();

    const stats = await provider.getTableStats();

    expect(stats.map((row) => row.tableName)).toEqual(["probe_orders", "probe_shapes"]);
    // No namespace above an index: this product's own `SHOW TABLES` answers
    // `TABLE_SCHEM` null, so the row carries no schema name rather than one this
    // provider made up.
    expect(stats.every((row) => row.schemaName === "")).toBe(true);
    expect(stats[1]).toMatchObject({ rowCount: 2, tableSizeBytes: 6070, totalSizeBytes: 6070 });
  });

  test("omits the optional size fields for a closed index, which takes the cluster's Data figure away", async () => {
    // The closed row's shape is this product's own, documented in docs/providers/opensearch.md
    // §6: the status word is `close` and `docs.count` / `pri.store.size` arrive as JSON null
    // while the listing still names the index. `TableStats.rowCount`, `totalSize` and
    // `totalSizeBytes` are required, so a closed index has nowhere to read but zero there;
    // `tableSize` and `tableSizeBytes` are OPTIONAL and are omitted, because a 0 would be a
    // fabricated measurement.
    const provider = await connectProvider();
    overridePath("/_cat/indices", ok(CAT_INDICES_MIXED_BODY));

    const stats = await provider.getTableStats();

    expect(stats).toEqual([
      {
        schemaName: "",
        tableName: "probe_orders",
        rowCount: 1,
        tableSize: "4.69 KB",
        tableSizeBytes: 4807,
        totalSize: "4.69 KB",
        totalSizeBytes: 4807,
      },
      {
        schemaName: "",
        tableName: "probe_closed",
        rowCount: 0,
        totalSize: "0 B",
        totalSizeBytes: 0,
      },
    ]);
    // The cluster-wide consequence, asserted rather than inferred: `StorageTab` gates its
    // Data figure on `tables.every((t) => t.tableSizeBytes !== undefined)`, so the open
    // index's measured 4807 bytes stop being drawn as a total the moment one index beside it
    // published nothing. A partial sum would read as a measurement.
    expect(stats.every((row) => row.tableSizeBytes !== undefined)).toBe(false);
    expect("tableSizeBytes" in stats[1]).toBe(false);
  });

  test("reports the cluster as the one storage unit there is", async () => {
    const provider = await connectProvider();

    expect(await provider.getStorageStats()).toEqual([
      { name: "docker-cluster", size: "272.56 KB", sizeBytes: 279104 },
    ]);
  });

  test("keeps the health status when the heavier stats read is refused", async () => {
    // `_cluster/stats` is a more privileged call than `_cluster/health`, so a
    // cluster that answers one and refuses the other is an ordinary configuration
    // on both products. Losing the status over a missing byte count would blank a
    // panel that had the important number already.
    replyFor = (path, body) => (path === "/_cluster/stats" ? { status: 403, body: "{}" } : defaultReply(path, body));
    const provider = await connectProvider();

    expect(await provider.getStorageStats()).toEqual([]);

    const overview = await provider.getOverview();

    expect(overview.databaseSize).toBe("N/A");
    // The number used to say 0 bytes while the string beside it said "N/A", in the same
    // object (backlog D44). `in` rather than `toBeUndefined()` because a
    // fabricated 0 is the other outcome being told apart, and it is not undefined.
    expect("databaseSizeBytes" in overview).toBe(false);
  });

  test("OMITS activeConnections rather than sending a 0 that reads as a count", async () => {
    // Nothing in this seam carries a connection count on either product: the open HTTP
    // connections per node live in a stats API this provider never calls. Absence is how
    // the optional field says "not published" (#517), and the composed
    // health summary has to carry it across rather than fill it in.
    const provider = await connectProvider();

    const overview = await provider.getOverview();
    const health = await provider.getHealth();

    expect("activeConnections" in overview).toBe(false);
    expect("activeConnections" in health).toBe(false);
    // The ceiling keeps its 0: for `maxConnections` the type says 0 and absence are the
    // SAME fact, and the Connections card reads it as "no limit published".
    expect(overview.maxConnections).toBe(0);
  });
});

// ============================================================================
// The object surface (#789)
// ============================================================================

describe("object surface", () => {
  test("declares columns on exactly the kinds that resolve to a mapping", async () => {
    const provider = await connectProvider();
    const kinds = openSearchModel().objectKinds;

    // ONE declaration serves both type-ids, so this expectation is written out here
    // rather than compared against the other product's. The three kinds are the ones
    // `describeObject` reads `_mapping` for (`provider.ts`, gated on `SEARCH_MAPPED_KINDS`).
    expect(
      kinds
        .filter((kind) => kind.hasColumns === true)
        .map((kind) => kind.id)
        .sort(),
    ).toEqual(["alias", "index", "stream"]);
    // The other direction, so a kind added later cannot quietly gain a twisty. A pipeline
    // and a template are JSON documents with no field list at all.
    expect(
      kinds
        .filter((kind) => kind.hasColumns !== true)
        .map((kind) => kind.id)
        .sort(),
    ).toEqual(["pipeline", "template"]);

    // The declaration against the engine's own answer, one kind each way. A data stream
    // row's columns are the mapping of its CURRENT backing index, which is what the
    // transport takes (`SearchHttpTransport.mapping` in `http-transport.ts`).
    const stream = await provider.describeObject(["probe_stream"], "stream");
    expect(stream.columns.length).toBeGreaterThan(0);
    for (const column of stream.columns) {
      expect(typeof column.name).toBe("string");
      expect(column.name.trim()).not.toBe("");
      expect(typeof column.type).toBe("string");
      expect(column.type.trim()).not.toBe("");
    }
    expect((await provider.describeObject(["probe_pipeline"], "pipeline")).columns).toEqual([]);
  });

  test("describing an index with flat_object, unsigned_long, or version marks them projectable: false (#1459)", async () => {
    replyFor = (path) => {
      if (path.startsWith("/_cat/indices")) {
        return ok(
          JSON.stringify([
            {
              health: "yellow",
              status: "open",
              index: "probe_unsupported",
              uuid: "test-uuid",
              pri: "1",
              rep: "1",
              "docs.count": "1",
              "docs.deleted": "0",
              "store.size": "100",
              "pri.store.size": "100",
            },
          ]),
        );
      }
      if (path === "/probe_unsupported/_mapping") {
        return ok(
          JSON.stringify({
            probe_unsupported: {
              mappings: {
                properties: {
                  id: { type: "keyword" },
                  flat: { type: "flat_object" },
                  big: { type: "unsigned_long" },
                  ver: { type: "version" },
                },
              },
            },
          }),
        );
      }
      return defaultReply(path, null);
    };
    const provider = await connectProvider();
    const detail = await provider.describeObject(["probe_unsupported"], "index");
    expect(detail.columns).toEqual([
      { name: "big", type: "unsigned_long", nullable: true, isPrimary: false, projectable: false },
      { name: "flat", type: "flat_object", nullable: true, isPrimary: false, projectable: false },
      { name: "id", type: "keyword", nullable: true, isPrimary: false },
      { name: "ver", type: "version", nullable: true, isPrimary: false, projectable: false },
    ]);
  });

  // --------------------------------------------------------------------------
  // describeObjects, the bulk column read (#789)
  // --------------------------------------------------------------------------

  test("reads the whole index folder's mappings in ONE request, and each alias in its own", async () => {
    const provider = await connectProvider();
    sentPaths = [];

    const indices = await provider.describeObjects([], "index");

    expect(indices.details.map((detail) => detail.path)).toEqual([["probe_orders"], ["probe_shapes"]]);
    expect(indices.details.map((detail) => detail.columns.map((column) => column.name))).toEqual([
      ["customer", "id", "total"],
      ["address.city", "items.sku", "note"],
    ]);
    expect(sentPaths.filter((path) => path.endsWith("/_mapping"))).toEqual(["/probe_orders,probe_shapes/_mapping"]);

    // An alias and a data stream resolve to the index behind them, so their mappings come
    // back keyed by THAT index and a combined request cannot be attributed. Measured on
    // 3.8.0, the same as on Elasticsearch, which is why one provider serves both.
    sentPaths = [];
    const aliases = await provider.describeObjects([], "alias");
    expect(aliases.details.map((detail) => detail.columns.map((column) => column.name))).toEqual([["customer", "id"]]);
    expect(sentPaths.filter((path) => path.endsWith("/_mapping"))).toEqual(["/probe_orders_alias/_mapping"]);
  });

  test("the bulk read spells an object exactly as the single read does", async () => {
    const provider = await connectProvider();

    for (const kind of ["index", "alias", "stream"]) {
      const listed = await provider.listObjects([], kind);
      const batch = await provider.describeObjects([], kind);
      expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
      for (const detail of batch.details) {
        expect(detail).toEqual(await provider.describeObject(detail.path, kind));
      }
    }
  });

  test("the caller's bound cuts the sorted objects and reaches the mapping request", async () => {
    const provider = await connectProvider();
    sentPaths = [];

    const batch = await provider.describeObjects([], "index", 1);

    expect(batch.details.map((detail) => detail.path)).toEqual([["probe_orders"]]);
    expect(batch.truncated).toEqual({
      limit: 1,
      reason: "the bulk column read was bounded at 1 object by its caller",
    });
    // Singular, because a bound of one object is one object. The bound reaches the wire:
    // `probe_shapes` is not in the URL.
    expect(sentPaths.filter((path) => path.endsWith("/_mapping"))).toEqual(["/probe_orders/_mapping"]);
    expect((await provider.describeObjects([], "index", 2)).truncated).toBeUndefined();
  });

  test("a kind with no columns answers an empty batch with no round trip at all", async () => {
    const provider = await connectProvider();

    for (const kind of ["pipeline", "template"]) {
      sentPaths = [];
      expect(await provider.describeObjects([], kind)).toEqual({ details: [] });
      expect(sentPaths).toEqual([]);
    }
  });

  test("the guards refuse in order: the declaration, the container, then the limit", async () => {
    const provider = await connectProvider();

    await expect(provider.describeObjects([], "view", 0)).rejects.toThrow(/declares no object kind "view"/);
    await expect(provider.describeObjects(["nope"], "index", 0)).rejects.toThrow(/container path has 0 segment/);
    await expect(provider.describeObjects([], "index", 0)).rejects.toThrow(
      /bulk column read limit must be a positive whole number/,
    );
  });

  test("a backing index is hidden by the dot rule, so a data stream is counted once", async () => {
    // The premise the `stream` kind rests on, asserted rather than argued on this
    // product too: the listing carries `.ds-probe_stream-000001` and the index folder
    // does not, so the stream's data is reachable through the `stream` kind and
    // through nothing else, and the two kinds do not count the same bytes twice.
    const provider = await connectProvider();

    const indices = (await provider.listObjects([], "index")).map((object) => object.name);

    expect(indices).toEqual(["probe_orders", "probe_shapes"]);
    expect(indices.some((name) => name.startsWith(".ds-"))).toBe(false);
    expect(await provider.countObjects([])).toMatchObject({ index: { count: 2 }, stream: { count: 1 } });
  });

  test("a 404 carrying this product's error envelope is a refusal, not an empty folder", async () => {
    // The same rule from the other side, and the fork's envelope is its own: a Java
    // class name where Elasticsearch spells a snake_case type. Measured on OpenSearch
    // 3.8.0 2026-09-11, `GET /_data_stream/nope` answers HTTP 404 carrying the full
    // envelope while the empty pipeline set answers HTTP 404 carrying `{}` - so the
    // BODY is what separates a folder that holds nothing from one nobody may read.
    const provider = await connectProvider();
    overridePath("/_ingest/pipeline", {
      status: 404,
      body: JSON.stringify({
        error: {
          type: "IndexNotFoundException",
          reason: "Invalid SQL query",
          details: "no such index [nope_pipeline_store]",
        },
        status: 404,
      }),
    });

    const counts = await provider.countObjects([]);

    expect(counts.pipeline).toEqual({ unavailable: "no such index [nope_pipeline_store]" });
    expect(counts.pipeline).not.toEqual({ count: 0 });
    // And the control is the test below: the same status with `{}` is still zero.
    expect(counts.template).toEqual({ count: 2 });
  });

  test("a listing entry with no readable name is refused, never dropped", async () => {
    // Ruling 5a's failure shape reached from the payload rather than from a CASE arm:
    // a dropped entry leaves the count and the listing agreeing with each other
    // (ruling 5f) and both short by exactly the objects nobody can see.
    const provider = await connectProvider();
    overridePath("/_data_stream", ok(JSON.stringify({ data_streams: [{ template: "probe_stream_template" }] })));

    await expect(provider.listObjects([], "stream")).rejects.toThrow(
      /OpenSearch answered a data stream listing the client could not read/,
    );
  });

  test("an alias payload member that is not an object is refused, never skipped", async () => {
    // This product's listing is the one that names the engine's own indices with an
    // EMPTY alias map, so "an entry contributing nothing" and "an entry this cannot
    // read" are genuinely different here, and only the second is a refusal.
    const provider = await connectProvider();
    overridePath("/_alias", ok(JSON.stringify({ probe_orders: { aliases: { probe_orders_alias: {} } } })));
    expect((await provider.listObjects([], "alias")).map((object) => object.name)).toEqual(["probe_orders_alias"]);

    overridePath("/_alias", ok(JSON.stringify({ probe_orders: { aliases: { probe_orders_alias: {} } }, bad: 7 })));
    await expect(provider.listObjects([], "alias")).rejects.toThrow(/an alias listing/);
  });

  test("reads a 404 from the pipeline endpoint as an empty set, not a refusal", async () => {
    // The one behaviour that differs between the two products in practice, and it is
    // the stock state of THIS one: a node with no pipeline answers HTTP 404 with `{}`.
    // Counting it as a refusal would put the engine's own sentence on the Ingest
    // Pipelines folder of every fresh OpenSearch cluster.
    const provider = await connectProvider();
    overridePath("/_ingest/pipeline", { status: 404, body: PIPELINES_ABSENT_BODY });

    const counts = await provider.countObjects([]);

    expect(counts.pipeline).toEqual({ count: 0 });
    expect(await provider.listObjects([], "pipeline")).toEqual([]);
    // And the other folders are untouched: a 404 on one endpoint is one kind's answer
    // and not a fact about the cluster.
    expect(counts.template).toEqual({ count: 2 });
  });
});

/**
 * The source read on THIS product (#789 Phase 2).
 *
 * One implementation and one declaration constant serve both type-ids, so a mutation on
 * one kind fails two rows at once. That is exactly why this block drives the reads
 * itself instead of pointing at the other suite: a shared implementation certified from
 * one product is a product certified by assumption, and every text below was captured
 * from OpenSearch 3.8.0 on 2026-09-13 with the same fixture script applied.
 */
describe("OpenSearch object source", () => {
  const SLASH_PIPELINE_TEXT = `{
  "description": "libredb source-read escaping fixture (#789)",
  "processors": [
    {
      "set": {
        "field": "escaped",
        "value": "yes"
      }
    }
  ]
}`;

  const PIPELINE_TEXT = `{
  "description": "libredb object-surface fixture (#789)",
  "processors": [
    {
      "set": {
        "field": "seen",
        "value": "yes"
      }
    }
  ]
}`;

  /** The data-stream template, whose `data_stream` member THIS product expands its own way. */
  const STREAM_TEMPLATE_TEXT = `{
  "index_patterns": [
    "probe_stream*"
  ],
  "template": {
    "mappings": {
      "properties": {
        "@timestamp": {
          "type": "date"
        }
      }
    }
  },
  "composed_of": [],
  "data_stream": {
    "timestamp_field": {
      "name": "@timestamp"
    }
  }
}`;

  test("reads an ingest pipeline's definition and says what the text is", async () => {
    const provider = await connectProvider();
    sentPaths = [];

    const document = await provider.readObjectSource(["probe_pipeline"], "pipeline");

    expect(document.path).toEqual(["probe_pipeline"]);
    expect(document.kind).toBe("pipeline");
    expect(document.parts).toHaveLength(1);
    const [part] = document.parts;
    expect(isSourcePartUnavailable(part)).toBe(false);
    if (isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.id).toBe("definition");
    expect(part.label).toBe("Definition");
    expect(part.text).toBe(PIPELINE_TEXT);
    expect(part.language).toBe("json");
    expect(part.form).toBe("complete");
    expect(part.origin).toBe("rendered");
    expect(part.truncated).toBeUndefined();
    expect(sentPaths).toEqual(["/_ingest/pipeline/probe_pipeline"]);
  });

  test("reads a text for every kind that DECLARES one, and the population is the declaration", async () => {
    // Recipe rule 6 on the second type-id: the population comes from the declaration,
    // never from a number typed here, because a kind that quietly became a refusal
    // passes every count and every length assertion.
    const provider = await connectProvider();
    const expected: Record<string, string> = {
      // The FIRST object of each folder, which is what the conformance walk reads too.
      pipeline: SLASH_PIPELINE_TEXT,
      template: STREAM_TEMPLATE_TEXT,
    };

    const declared = openSearchModel().objectKinds.filter((kind) => kind.sourceLanguage !== undefined);
    expect(declared.map((kind) => kind.id).sort()).toEqual(Object.keys(expected).sort());

    let read = 0;
    for (const kind of declared) {
      const [first] = await provider.listObjects([], kind.id);
      const document = await provider.readObjectSource(first.path, kind.id);
      const [part] = document.parts;
      if (isSourcePartUnavailable(part)) {
        throw new Error(`the ${kind.id} read answered a refusal: ${part.unavailable}`);
      }
      expect(part.text).toBe(expected[kind.id]);
      read += 1;
    }
    // A zero-iteration walk certifies nothing, so it is refused BY NAME.
    if (read !== declared.length || read === 0) {
      throw new Error(`the source walk read ${read} of ${declared.length} declared kinds`);
    }
  });

  test("the data stream template's definition is NOT the other product's", async () => {
    // The one definition the two products disagree about, from the SAME fixture line:
    // `"data_stream": {}` comes back as `timestamp_field` here and as `hidden` plus
    // `allow_custom_routing` upstream. A suite that shared its expected text with the
    // other product's would have asserted whichever one it was written from.
    const provider = await connectProvider();

    const [part] = (await provider.readObjectSource(["probe_stream_template"], "template")).parts;

    if (isSourcePartUnavailable(part)) throw new Error("the template read answered a refusal");
    expect(part.text).toBe(STREAM_TEMPLATE_TEXT);
    expect(part.text).toContain('"timestamp_field"');
    expect(part.text).not.toContain('"allow_custom_routing"');
  });

  test("renders the cluster's own JSON, and re-spells three things while doing it", async () => {
    // Recipe rule 10, measured on this product too: there is no extended-JSON writer for
    // a REST payload, so the renderer is `JSON.parse` plus `JSON.stringify` and what it
    // costs is asserted rather than assumed. Nothing is DROPPED, which is the difference
    // from the MongoDB regular expression that produced the rule.
    const provider = await connectProvider();

    const [part] = (await provider.readObjectSource(["probe_json_edges"], "pipeline")).parts;

    if (isSourcePartUnavailable(part)) throw new Error("the fidelity read answered a refusal");
    expect(PIPELINE_JSON_EDGES_BODY).toContain("9223372036854775807");
    expect(part.text).toContain("9223372036854776000");
    expect(part.text).not.toContain("9223372036854775807");
    expect(part.text).toContain("1e+30");
    expect(part.text.indexOf('"2": "two"')).toBeLessThan(part.text.indexOf('"zz": 1'));
    expect(part.form).toBe("complete");
  });

  test("percent-encodes the object's name, so a name holding a space and a slash is readable", async () => {
    const provider = await connectProvider();
    sentPaths = [];

    const [part] = (await provider.readObjectSource(["probe pipe/slash"], "pipeline")).parts;

    if (isSourcePartUnavailable(part)) throw new Error("the escaped read answered a refusal");
    expect(part.text).toBe(SLASH_PIPELINE_TEXT);
    expect(sentPaths).toEqual(["/_ingest/pipeline/probe%20pipe%2Fslash"]);
  });

  test("never renders another object's definition as this one's", async () => {
    // `encodeURIComponent` leaves the asterisk alone, and encoding it would not help:
    // measured on this product too, `%2A` is decoded before the match and wildcards just
    // the same. The exact-key match is the whole guard, so the fake answers a real
    // wildcard result here.
    const provider = await connectProvider();
    replyFor = (path, body) =>
      path === "/_ingest/pipeline/probe*" ? ok(PIPELINE_SOURCE_BODY) : defaultReply(path, body);

    await expect(provider.readObjectSource(["probe*"], "pipeline")).rejects.toThrow(
      /No OpenSearch pipeline named probe\*/,
    );

    replyFor = (path, body) =>
      path === "/_index_template/probe*" ? ok(TEMPLATE_SOURCE_BODY) : defaultReply(path, body);
    await expect(provider.readObjectSource(["probe*"], "template")).rejects.toThrow(
      /No OpenSearch template named probe\*/,
    );
  });

  test("an object the cluster does not hold RAISES, and the two endpoints spell absence differently", async () => {
    // `GET /_ingest/pipeline/no_such` is HTTP 404 with `{}` and
    // `GET /_index_template/no_such` is HTTP 404 with the FULL error envelope, on this
    // product as on the other. Both are absence, and reading the second as a refusal
    // would print "index template matching [x] not found" in the Source pane as the
    // cluster refusing to show a definition for an object that is not there.
    const provider = await connectProvider();

    await expect(provider.readObjectSource(["no_such_pipeline"], "pipeline")).rejects.toThrow(
      /No OpenSearch pipeline named no_such_pipeline/,
    );
    await expect(provider.readObjectSource(["no_such_template"], "template")).rejects.toThrow(
      /No OpenSearch template named no_such_template/,
    );
  });

  test("a refusal is per ENDPOINT: the pipeline read is denied while the template read answers", async () => {
    // Not producible against the compose service: the security plugin is DISABLED there
    // and a bogus Basic header is ignored (measured, HTTP 200), so this drives the shape
    // the transport builds from the one status HTTP itself fixes.
    // `docs/providers/opensearch.md` says CANNOT rather than reporting around it.
    const provider = await connectProvider();
    replyFor = (path, body) =>
      path.startsWith("/_ingest/pipeline/") ? { status: 403, body: "" } : defaultReply(path, body);

    const [part] = (await provider.readObjectSource(["probe_pipeline"], "pipeline")).parts;

    expect(isSourcePartUnavailable(part)).toBe(true);
    if (!isSourcePartUnavailable(part)) throw new Error("narrowing");
    expect(part.unavailable).toBe("OpenSearch refused the credentials (HTTP 403)");
    // A part carrying BOTH keys narrows to the refusal arm while holding a real
    // definition, so the absence of a text is asserted rather than assumed.
    expect(Object.hasOwn(part, "text")).toBe(false);

    // The control, in the same test: the OTHER endpoint still answers a definition.
    const [readable] = (await provider.readObjectSource(["probe_template"], "template")).parts;
    if (isSourcePartUnavailable(readable)) throw new Error("the template read was denied too");
    expect(readable.text).toContain('"index_patterns"');
  });

  test("an engine fault the cluster ANSWERED is a refusal carrying its own sentence", async () => {
    // The other half of the refusal set, and it is this product's own envelope: the core
    // REST layer keeps upstream's snake_case fault names even though the SQL plugin
    // answers Java class names, so the sentence carried here comes from the endpoint that
    // replied and not from the product's SQL vocabulary.
    const provider = await connectProvider();
    replyFor = (path, body) =>
      path.startsWith("/_index_template/")
        ? {
            status: 500,
            body: JSON.stringify({
              error: {
                root_cause: [{ type: "illegal_state_exception", reason: "cluster state is not recovered yet" }],
                type: "illegal_state_exception",
                reason: "cluster state is not recovered yet",
              },
              status: 500,
            }),
          }
        : defaultReply(path, body);

    const [part] = (await provider.readObjectSource(["probe_template"], "template")).parts;

    if (!isSourcePartUnavailable(part)) throw new Error("an answered fault was not reported as a refusal");
    expect(part.unavailable).toBe("cluster state is not recovered yet");
    expect(Object.hasOwn(part, "text")).toBe(false);
  });

  test("a dropped socket RAISES rather than printing as the object's own refusal", async () => {
    // The cluster answering "no" and nobody answering at all are different facts, and
    // only the first belongs in the Source pane as this object's refusal.
    const provider = await connectProvider();
    server.route = () => ({ write: (response) => response.socket?.destroy() });

    expect((await failureOf(provider.readObjectSource(["probe_pipeline"], "pipeline"))).kind).toBe("connection");
  });

  test("a kind that declares no source is refused by the DECLARATION, before any request", async () => {
    const provider = await connectProvider();
    sentPaths = [];

    for (const kind of ["index", "alias", "stream", "view"]) {
      await expect(provider.readObjectSource(["probe_orders"], kind)).rejects.toThrow(
        new RegExp(`OpenSearch declares no readable source for the kind "${kind}"`),
      );
    }
    expect(sentPaths).toEqual([]);
  });

  test("the source read takes the name from the END of the path, under a declaration with levels", async () => {
    // Standing ruling 5g for `readObjectSource`, driven to a BOUND VALUE: the URL the
    // transport builds. This engine declares ZERO container levels, which makes a
    // hardcoded depth and a positional bind behaviour-identical on its own fixture, so
    // the derivations are driven with a TWO-LEVEL declaration swapped in.
    const opened = await connectProvider();
    const levels: ObjectModel["containerLevels"] = [
      { id: "catalog", label: "Cluster", labelPlural: "Clusters" },
      { id: "schema", label: "Namespace", labelPlural: "Namespaces" },
    ];
    const provider = callsOf({ ...opened.handle, model: { ...opened.handle.model, containerLevels: levels } });
    sentPaths = [];

    await expect(provider.readObjectSource(["probe_pipeline"], "pipeline")).rejects.toThrow(
      /"pipeline" path has 3 segment\(s\)/,
    );
    expect(sentPaths).toEqual([]);

    const document = await provider.readObjectSource(["prod", "search", "probe_pipeline"], "pipeline");

    expect(document.path).toEqual(["prod", "search", "probe_pipeline"]);
    const [part] = document.parts;
    if (isSourcePartUnavailable(part)) throw new Error("the two-level read answered a refusal");
    expect(part.text).toBe(PIPELINE_TEXT);
    // The bound value: the cluster was asked for the object's OWN name and for nothing
    // the container carries.
    expect(sentPaths).toEqual(["/_ingest/pipeline/probe_pipeline"]);
  });

  /** A CORE REST failure envelope, the snake_case shape this endpoint answers. */
  function restFault(type: string, reason: string): string {
    return JSON.stringify({ error: { root_cause: [{ type, reason }], type, reason }, status: 400 });
  }

  /**
   * `GET /_ingest/pipeline/probe_pipeline?nope=1`, HTTP 400, captured from OpenSearch
   * 3.8.0 on 2026-09-13 (#789), byte-identical to the Elasticsearch answer.
   *
   * The only refusal either source endpoint could be MADE to produce on a node with the
   * security plugin disabled, and the name is `illegal_argument_exception`, which
   * classifies as `engine`.
   */
  const UNRECOGNIZED_PARAMETER = restFault(
    "illegal_argument_exception",
    "request [/_ingest/pipeline/probe_pipeline] contains unrecognized parameter: [nope]",
  );

  test("a pipeline body this client cannot read is a REFUSAL and never an absence", async () => {
    // An unreadable body reported as absence would say "No OpenSearch pipeline named
    // probe_pipeline" about a row the tree is currently showing: a claim about the
    // cluster where the truth is a claim about this client, and the one a user cannot
    // act on.
    const provider = await connectProvider();

    replyFor = (path, body) => (path === "/_ingest/pipeline/probe_pipeline" ? ok("[]") : defaultReply(path, body));
    const [outer] = (await provider.readObjectSource(["probe_pipeline"], "pipeline")).parts;
    if (!isSourcePartUnavailable(outer)) throw new Error("an unreadable wrapper was not refused");
    expect(outer.unavailable).toBe("OpenSearch answered an ingest pipeline definition the client could not read");
    expect(Object.hasOwn(outer, "text")).toBe(false);

    replyFor = (path, body) =>
      path === "/_ingest/pipeline/probe_pipeline" ? ok('{"probe_pipeline":7}') : defaultReply(path, body);
    const [inner] = (await provider.readObjectSource(["probe_pipeline"], "pipeline")).parts;
    if (!isSourcePartUnavailable(inner)) throw new Error("an unreadable definition was not refused");
    expect(inner.unavailable).toBe("OpenSearch answered an ingest pipeline definition the client could not read");
    expect(Object.hasOwn(inner, "text")).toBe(false);

    // The control, so none of the above is a test of a broken fake.
    replyFor = defaultReply;
    const [readable] = (await provider.readObjectSource(["probe_pipeline"], "pipeline")).parts;
    if (isSourcePartUnavailable(readable)) throw new Error("the control read was refused");
    expect(readable.text).toBe(PIPELINE_TEXT);
  });

  test("an index template entry this client cannot read is REFUSED rather than skipped", async () => {
    // Skipping an unreadable entry walks off the end of the array and reports the object
    // as absent, which is a different fact and the wrong one.
    const provider = await connectProvider();
    const unreadable: readonly (readonly [string, string])[] = [
      ["the list is not an array", '{"index_templates":{}}'],
      ["an entry is not an object", '{"index_templates":[7]}'],
      ["an entry carries no name", '{"index_templates":[{"index_template":{"index_patterns":["x"]}}]}'],
      [
        "the named entry's definition is not an object",
        '{"index_templates":[{"name":"probe_template","index_template":7}]}',
      ],
    ];

    let refused = 0;
    for (const [what, body] of unreadable) {
      replyFor = (path, requested) =>
        path === "/_index_template/probe_template" ? ok(body) : defaultReply(path, requested);
      const [part] = (await provider.readObjectSource(["probe_template"], "template")).parts;
      if (!isSourcePartUnavailable(part)) throw new Error(`${what}: the read answered a text`);
      expect(part.unavailable).toBe("OpenSearch answered an index template definition the client could not read");
      expect(Object.hasOwn(part, "text")).toBe(false);
      refused += 1;
    }
    if (refused !== unreadable.length || refused === 0) {
      throw new Error(`${refused} of ${unreadable.length} unreadable bodies were refused`);
    }
  });

  test("every category the cluster ANSWERED in is a refusal, and it carries the cluster's own sentence", async () => {
    // Four of the five arms on the refusal side of `isClusterRefusal`, `auth` being the
    // fifth and driven by the per-endpoint test above. A category moved to the raising
    // half throws instead of answering a document, and the Source pane then shows the
    // sentence the cluster wrote to nobody.
    //
    // Only the FIRST body is a capture and the rest are disclosed rather than presented
    // as measurements: on OpenSearch 3.8.0 with the security plugin disabled, every fault
    // either source GET produces is `illegal_argument_exception`, so the other three
    // names cannot be provoked on these endpoints. They are pinned anyway, because the
    // switch classifies the seam's CATEGORY and the seam is shared with the SQL surface,
    // where all three names are measured (see the fault table above).
    const provider = await connectProvider();
    const answered: readonly (readonly [string, string, string])[] = [
      [
        "engine",
        UNRECOGNIZED_PARAMETER,
        "request [/_ingest/pipeline/probe_pipeline] contains unrecognized parameter: [nope]",
      ],
      [
        "syntax",
        restFault("EOFParserException", "Failed to parse query due to offending symbol"),
        "Failed to parse query due to offending symbol",
      ],
      [
        "unknown-object",
        restFault("SemanticCheckException", "can't resolve Symbol(namespace=INDEX_NAME)"),
        "can't resolve Symbol(namespace=INDEX_NAME)",
      ],
      ["unsupported", restFault("SQLFeatureNotSupportedException", "Unsupported operation"), "Unsupported operation"],
    ];

    let refused = 0;
    for (const [category, body, sentence] of answered) {
      replyFor = (path, requested) =>
        path === "/_ingest/pipeline/probe_pipeline" ? { status: 400, body } : defaultReply(path, requested);
      const [part] = (await provider.readObjectSource(["probe_pipeline"], "pipeline")).parts;
      if (!isSourcePartUnavailable(part)) throw new Error(`${category}: an answered fault was not a refusal`);
      // Unprefixed and unrewritten, which the docblock promises for every arm but `auth`,
      // where no body could be captured and the sentence is composed from the status.
      expect(part.unavailable).toBe(sentence);
      expect(Object.hasOwn(part, "text")).toBe(false);
      refused += 1;
    }
    if (refused !== answered.length || refused === 0) {
      throw new Error(`${refused} of ${answered.length} answered faults became refusals`);
    }
  });

  test("an expired deadline and a cancellation RAISE, because nobody answered at all", async () => {
    // The other two thirds of the docblock's sentence, and the same defect MongoDB
    // shipped in this phase in the other direction. A deadline this client armed and a
    // cancellation this client made say nothing about the object, so neither may be
    // printed in the Source pane as the object's own refusal.
    // The call's signal already aborted: by its deadline (a `TimeoutError` reason, as `AbortSignal.timeout()` aborts),
    // and by a cancel (any other reason).
    const provider = await connectProvider();
    const expired = AbortSignal.abort(new DOMException("The operation timed out.", "TimeoutError"));

    const timedOut = await failureOf(provider.readObjectSource(["probe_pipeline"], "pipeline", callContext(expired)));
    expect(timedOut.kind).toBe("timeout");
    expect(timedOut.message).toMatch(/ran past its deadline/);

    const cancelled = await failureOf(
      provider.readObjectSource(["probe_pipeline"], "pipeline", callContext(AbortSignal.abort())),
    );
    expect(cancelled.kind).toBe("cancelled");
    expect(cancelled.message).toMatch(/was cancelled/);
  });

  test("a declaration this provider cannot honour is refused BY NAME, before any request", async () => {
    // Both guards compare the DECLARATION against the reader table, and the shipped
    // declaration agrees with it, so the disagreement is swapped into the session's
    // model the way ruling 5g swaps the container depth in. Without the
    // first, a `?? "json"` default would render a text that is not JSON as JSON with
    // nothing anywhere saying so; without the second, a declared kind with no reader
    // would call `undefined`.
    const opened = await connectProvider();
    const { model } = opened.handle;
    const withKinds = (objectKinds: ComposedObjectModel["objectKinds"]) =>
      callsOf({ ...opened.handle, model: { ...model, objectKinds } });
    sentPaths = [];

    const languageless = withKinds(
      model.objectKinds.map((kind) =>
        kind.id === "pipeline" ? { ...kind, hasSource: true, sourceLanguage: null } : kind,
      ),
    );
    await expect(languageless.readObjectSource(["probe_pipeline"], "pipeline")).rejects.toThrow(
      /OpenSearch declares source for the kind "pipeline" and no sourceLanguage/,
    );

    const readerless = withKinds(
      model.objectKinds.map((kind) =>
        kind.id === "index" ? { ...kind, hasSource: true, sourceLanguage: "json" } : kind,
      ),
    );
    await expect(readerless.readObjectSource(["probe_orders"], "index")).rejects.toThrow(
      /OpenSearch declares source for the object kind "index" and has no reader for it/,
    );

    // Neither guard let a request out, which is the half that says they run before the
    // read rather than after it.
    expect(sentPaths).toEqual([]);
  });
});

// ============================================================================
// The SQL route's write refusals, replayed
// ============================================================================

/** One capture of tests/fixtures/opensearch/<version>/write-refusal/, written by tests/live/opensearch-write-refusals.ts. */
interface WriteRefusalCapture {
  readonly version: string;
  readonly name: string;
  readonly image: string;
  readonly request: {
    readonly method: string;
    readonly path: string;
    readonly body: { readonly query: string };
    readonly auth: string;
  };
  readonly status: number;
  readonly body: string;
  readonly legacyRoute: { readonly path: string; readonly sameAnswer?: boolean; readonly status?: number };
}

function readCaptures<T>(dir: string): readonly T[] {
  const path = join(import.meta.dir, "../fixtures/opensearch", dir);
  return readdirSync(path)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(path, file), "utf8")) as T);
}

const WRITE_REFUSALS_3_8 = readCaptures<WriteRefusalCapture>("3.8.0/write-refusal");
const WRITE_REFUSALS_2_19 = readCaptures<WriteRefusalCapture>("2.19.4/write-refusal");

/** The three forms the plugin answers as plain reads: they write nothing, and the cluster read back unchanged. */
const READ_ANSWERS = new Set([
  "write-refusal/select-into",
  "write-refusal/describe-second-statement",
  "write-refusal/show-second-statement",
]);

/** The error a refusal capture carries. */
function captureError(entry: WriteRefusalCapture): { type: string; details: string } {
  return (JSON.parse(entry.body) as { error: { type: string; details: string } }).error;
}

/**
 * The SQL route's boundary, replayed: what 3.8.0 and 2.19.4 answered each write and DDL statement sent raw to
 * `/_plugins/_sql` on a node with security disabled (tests/live/opensearch-write-refusals.ts, 2026-10-29). The route
 * carries free statement text, so the claim that it cannot write rests on these answers, and on the cluster reading
 * back unchanged after each.
 */
describe("OpenSearch's write refusals, replayed", () => {
  const verbOf = (entry: WriteRefusalCapture): string => entry.request.body.query.split(" ")[0];

  test.each([
    ["3.8.0", WRITE_REFUSALS_3_8],
    ["2.19.4", WRITE_REFUSALS_2_19],
  ] as const)("%s: 22 statements were captured raw on the SQL route, every write refused", (version, captures) => {
    expect(captures).toHaveLength(22);
    for (const entry of captures) {
      expect(entry.version).toBe(version);
      expect(entry.image).toBe(`opensearchproject/opensearch:${version}`);
      expect([entry.request.method, entry.request.path, entry.request.auth]).toEqual([
        "POST",
        "/_plugins/_sql",
        "none",
      ]);
      if (READ_ANSWERS.has(entry.name)) {
        expect(entry.status).toBe(200);
        continue;
      }
      expect(entry.status).toBe(400);
      const error = captureError(entry);
      if (error.type === "ParserException") {
        expect(entry.request.body.query).toContain("; DELETE");
        expect(error.details).toBe(`Illegal SQL expression : ${entry.request.body.query}`);
      } else if (error.type === "SQLFeatureDisabledException") {
        // 2.19.4 alone: its DELETE is behind the setting, off by default.
        expect([version, verbOf(entry)]).toEqual(["2.19.4", "DELETE"]);
        expect(error.details).toContain("plugins.sql.delete.enabled");
      } else {
        expect(error.type).toBe("SQLFeatureNotSupportedException");
        expect(error.details).toBe(
          `Query must start with SELECT, DELETE, SHOW or DESCRIBE: ${entry.request.body.query}`,
        );
      }
    }
  });

  test("the captures cover INSERT, UPDATE, DELETE, CREATE, ALTER, DROP and a smuggled second statement", () => {
    const verbs = new Set(WRITE_REFUSALS_3_8.map(verbOf));
    for (const verb of ["INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "DROP", "TRUNCATE", "MERGE"]) {
      expect(verbs).toContain(verb);
    }
    for (const reader of ["EXPLAIN", "WITH", "SELECT", "DESCRIBE", "SHOW"]) expect(verbs).toContain(reader);
    expect(WRITE_REFUSALS_3_8.filter((entry) => entry.request.body.query.includes("; DELETE"))).toHaveLength(4);
  });

  test("3.8.0 serves no legacy route, and 2.19.4's legacy route answered every statement the same", () => {
    for (const entry of WRITE_REFUSALS_3_8) {
      expect(entry.legacyRoute).toMatchObject({ path: "/_opendistro/_sql", status: 400 });
    }
    for (const entry of WRITE_REFUSALS_2_19) {
      expect(entry.legacyRoute).toEqual({ path: "/_opendistro/_sql", sameAnswer: true });
    }
  });

  test.each(
    WRITE_REFUSALS_3_8.filter((entry) => !READ_ANSWERS.has(entry.name)).map((entry) => [entry.name, entry] as const),
  )(
    "%s: the provider sends the captured request, and the refusal reaches the caller in the engine's words",
    async (_name, entry) => {
      const provider = await connectProvider();
      overridePath("/_plugins/_sql", { status: entry.status, body: entry.body });

      const error = await failureOf(provider.query(entry.request.body.query));

      expect(error.kind).toBe("query");
      expect(error.message).toContain(captureError(entry).details);
      expect(sentBodies.at(-1)).toEqual(entry.request.body);
    },
  );
});

// ============================================================================
// The agent read-only profile's open: the DELETE proved off, and the measured release only
// ============================================================================

/** The agent read-only profile's acquisition: read-only, and it sends statements. */
const AGENT_PROFILE: OpenPolicy = { ...EDITOR, readOnly: true, sendsStatements: true };

/** The agent's read budget, its rows and its bytes; its time is the call's deadline. */
const AGENT_BUDGET: ReadBudget = { maxRows: 100, maxBytes: 65_536 };

/** One capture of tests/fixtures/opensearch/<version>/delete-setting/. */
function deleteSettingReply(version: string, name: string): Reply {
  const capture = readCaptures<{ name: string; status: number; body: string }>(`${version}/delete-setting`).find(
    (entry) => entry.name === `delete-setting/${name}`,
  );
  if (capture === undefined) throw new Error(`no capture ${version} ${name}`);
  return { status: capture.status, body: capture.body };
}

function rootWith(number: string, distribution = "opensearch"): Reply {
  return ok(JSON.stringify({ name: "n", cluster_name: "c", version: { distribution, number } }));
}

/** Serve the root (`GET /`, the version payload) differently and leave every other read alone. */
function overrideRoot(reply: Reply): void {
  replyFor = (path, body) => (path === "/" ? reply : defaultReply(path, body));
}

/** Opens a session through the record under `policy`, the agent read-only profile's unless named. */
function openAgent(policy: OpenPolicy = AGENT_PROFILE): Promise<RecordCalls> {
  return openSession(policy);
}

/** The paths sent, and each statement where one was sent. */
const sentRequests = (): string[] =>
  sentPaths.map((path, i) => {
    const query = sentBodies[i]?.query;
    return typeof query === "string" ? `${path} ${query.replace(/[0-9a-f]{32}$/, "<nonce>")}` : path;
  });

/**
 * OpenSearch's SQL grammar holds a DELETE behind the `plugins.sql.delete.enabled` setting: on 2.19.4 the setting reads
 * false by default and, turned on, a DELETE deletes; 3.8.0 no longer recognizes the setting and refuses every DELETE.
 * A version gate alone stops nothing a setting can turn back on, so the open of a connection that sends agent
 * statements proves the DELETE off twice, by reading the setting and by sending one DELETE on a fresh name that must
 * be refused, and then admits only the release line whose write refusals were captured.
 */
describe("OpenSearch agent read-only profile open", () => {
  test("reads the setting, sends the DELETE probe, reads the version, and admits 3.8", async () => {
    await openAgent();

    expect(sentRequests()).toEqual([
      "/_plugins/_sql SELECT 1",
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.sql.delete.enabled",
      "/_plugins/_sql DELETE FROM libredb_delete_probe_<nonce>",
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.query.size_limit",
      "/",
      "/_plugins/_security/api/permissionsinfo",
    ]);
  });

  test("refuses a result limit it cannot read", async () => {
    overridePath("plugins.query.size_limit", ok("{}"));

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    expect(error.message).toStartWith(
      "The agent read-only profile needs OpenSearch SQL's result limit, past which the engine cuts an answer without saying so, and it could not be read, so this server is refused (a user needs the cluster privilege cluster:monitor/state to read it): ",
    );
  });

  test("a patch release of the measured line is admitted", async () => {
    overrideRoot(rootWith("3.8.2"));

    await openAgent();
  });

  test("a setting that reads false is admitted, as the probe is still refused", async () => {
    overridePath("plugins.sql.delete.enabled", deleteSettingReply("2.19.4", "setting-default"));

    await openAgent();
  });

  test("refuses a server whose DELETE setting reads true, and sends no DELETE", async () => {
    overridePath("plugins.sql.delete.enabled", deleteSettingReply("2.19.4", "setting-after-on-write"));

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    expect(error.message).toBe(
      "The agent read-only profile needs OpenSearch SQL's DELETE off, and this server's plugins.sql.delete.enabled reads true, so it is refused",
    );
    expect(sentRequests().some((request) => request.includes("DELETE FROM"))).toBe(false);
  });

  test("refuses a server whose DELETE probe was not refused, before reading its version", async () => {
    // What 2.19.4 answers the probe with the setting on: HTTP 200, carrying the missing index's fault.
    replyFor = (path, body) =>
      String(body?.query).startsWith("DELETE FROM")
        ? deleteSettingReply("2.19.4", "missing-index-setting-on")
        : defaultReply(path, body);

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
    expect(error.message).toStartWith(
      "The agent read-only profile needs OpenSearch SQL's DELETE off, and a DELETE on a name no index holds was not refused, so this server is refused: ",
    );
    expect(error.message).toContain("IndexNotFoundException");
    expect(sentPaths).not.toContain("/");
  });

  test.each([
    [
      "the settings read",
      "plugins.sql.delete.enabled",
      "The agent read-only profile needs OpenSearch SQL's DELETE proved off, and the settings read failed, so this server is refused (a user needs the cluster privilege cluster:monitor/state to read the setting): ",
    ],
    [
      "the DELETE probe",
      "DELETE FROM",
      "The agent read-only profile needs OpenSearch SQL's DELETE proved off, and the DELETE probe failed, so this server is refused: ",
    ],
  ])(
    "refuses when %s is refused by the cluster, naming only a privilege that step reads with",
    async (_name, match, prefix) => {
      replyFor = (path, body) =>
        path.includes(match) || String(body?.query).startsWith(match)
          ? {
              status: 403,
              body: JSON.stringify({ error: { type: "security_exception", reason: "no permissions" }, status: 403 }),
            }
          : defaultReply(path, body);

      const error = await failureOf(openAgent());

      expect(error.kind).toBe("execution-profile");
      expect(error.reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
      expect(error.message).toStartWith(prefix);
      expect(error.message).toEndWith("(HTTP 403)");
    },
  );

  test("refuses an unreadable setting", async () => {
    overridePath("plugins.sql.delete.enabled", ok('{"defaults":{"plugins":{"sql":{"delete":{"enabled":"maybe"}}}}}'));

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.message).toContain("the settings read failed");
  });

  test.each(["2.19.4", "3.9.0", "3.7.1", "30.8.0", ""])(
    "refuses version %p: its refusals were never captured",
    async (number) => {
      overrideRoot(rootWith(number));

      const error = await failureOf(openAgent());

      expect(error.kind).toBe("execution-profile");
      expect(error.reasonCode).toBe("PROFILE_UNSUPPORTED_TARGET");
      expect(error.message).toBe(
        `The agent read-only profile is checked on OpenSearch 3.8, and this server reports OpenSearch ${number || "with no version"}: its write refusals have not been captured, so it is refused`,
      );
    },
  );

  test("refuses an Elasticsearch server behind an OpenSearch connection", async () => {
    // Elasticsearch sends no distribution member, which the transport reads as Elasticsearch.
    overrideRoot(ok(JSON.stringify({ version: { number: "3.8.0" } })));

    const error = await failureOf(openAgent());

    expect(error.message).toBe(
      "The agent read-only profile is checked on OpenSearch 3.8, and this server reports elasticsearch 3.8.0: its write refusals have not been captured, so it is refused",
    );
  });

  test.each([
    ["an editor handle", EDITOR],
    ["a read-only acquisition that sends no statement", { ...EDITOR, readOnly: true }],
  ] as const)("reads nothing more on %s", async (_name, execution) => {
    overrideRoot(rootWith("2.19.4"));

    await openAgent(execution);
    expect(sentRequests()).toEqual(["/_plugins/_sql SELECT 1"]);
  });
});

// ============================================================================
// The read-only execute: the agent read-only profile's statement path
// ============================================================================

/**
 * The open's login probes, measured on 3.8.0 with security on: the security plugin's own answer to whether the login
 * administers it, and a document delete by query and an index close on one fresh name, each refused with 403 by the
 * plugin's permission check for a login that may not, and answered 404 (no such index) for one that may.
 */
describe("OpenSearch agent read-only profile open: the login probes", () => {
  const securityOn = (user: string, apiAccess: boolean, passes: { byQuery: boolean; close: boolean }) => {
    const missing = (path: string) => ({
      status: 404,
      body: JSON.stringify({
        error: { type: "index_not_found_exception", reason: `no such index [${path.split("/")[1]}]` },
        status: 404,
      }),
    });
    const forbidden = {
      status: 403,
      body: '{"error":{"type":"security_exception","reason":"no permissions"},"status":403}',
    };
    replyFor = (path, body) => {
      if (path === "/_plugins/_security/api/permissionsinfo") {
        return ok(JSON.stringify({ user_name: user, has_api_access: apiAccess, disabled_endpoints: {} }));
      }
      if (path.endsWith("/_delete_by_query")) return passes.byQuery ? missing(path) : forbidden;
      if (path.endsWith("/_close")) return passes.close ? missing(path) : forbidden;
      return defaultReply(path, body);
    };
  };

  test("admits a login the plugin refuses both probes and no administration, after the version read", async () => {
    securityOn("libredb_agent", false, { byQuery: false, close: false });

    await openAgent();
    expect(
      sentRequests()
        .slice(-4)
        .map((request) => request.replace(/[0-9a-f]{32}/, "<hex>")),
    ).toEqual([
      "/",
      "/_plugins/_security/api/permissionsinfo",
      "/libredb_write_probe_<hex>/_delete_by_query",
      "/libredb_write_probe_<hex>/_close",
    ]);
  });

  test.each([
    [
      "admin",
      true,
      { byQuery: true, close: true },
      "may call the security plugin's REST API, and passed the delete by query on a fresh index name, and passed the index close on a fresh index name",
    ],
    ["libredb_wr", false, { byQuery: true, close: false }, "passed the delete by query on a fresh index name"],
    ["libredb_mg", false, { byQuery: false, close: true }, "passed the index close on a fresh index name"],
    ["libredb_sec", true, { byQuery: false, close: false }, "may call the security plugin's REST API"],
  ] as const)("refuses %s, naming what it may do", async (user, apiAccess, passes, findings) => {
    securityOn(user, apiAccess, passes);

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(error.message).toBe(
      `The agent read-only profile refuses an OpenSearch login that the security plugin lets call its REST API, or whose delete by query or index close on a fresh index name passes the plugin's permission check; these probes narrow the login and do not show that it cannot write, since the statement check and the SQL plugin refuse every write whatever the login. The user ${user} ${findings}, so the connection is refused. Give the agent a user whose role holds the cluster actions cluster:monitor/main and cluster:monitor/state and only reads on the indices it reads, such as the libredb_agent_read role, or libredb_seed_read for a seed that MCP reads`,
    );
  });

  test("refuses the profile when the check fails, in the server's words", async () => {
    overridePath("/_plugins/_security/api/permissionsinfo", ok("[]"));

    const error = await failureOf(openAgent());

    expect(error.kind).toBe("execution-profile");
    expect(error.reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(error.message).toBe(
      "The agent read-only profile needs OpenSearch's own answer to what this login may do, and the check failed, so the connection is refused: OpenSearch answered a permissions answer the client could not read",
    );
  });

  test("the operations profile probes nothing", async () => {
    securityOn("admin", true, { byQuery: true, close: true });

    await openAgent({ ...EDITOR, readOnly: true });
    expect(sentPaths).toEqual(["/_plugins/_sql"]);
  });
});

describe("OpenSearch read-only execute", () => {
  function agentProvider(policy: OpenPolicy = AGENT_PROFILE): Promise<RecordCalls> {
    return openSession(policy);
  }

  const refusal = failureOf;

  test("returns the rows of an answer inside the budget, asking for no page size", async () => {
    const provider = await agentProvider();

    const result = await provider.queryReadOnly("SELECT id, customer, total FROM probe_orders", AGENT_BUDGET);

    expect(result.rows).toEqual([{ id: 1, customer: "acme", total: 99.5 }]);
    expect(result.rowCount).toBe(1);
    expect(result.fields).toEqual(["id", "customer", "total"]);
    expect(sentBodies.at(-1)).toEqual({ query: "SELECT id, customer, total FROM probe_orders" });
  });

  // The statement check runs on OpenSearch too: its reader, then the server's own resolution of the one index
  // expression and the SQL endpoint's, each asked as the login before the statement is sent.
  test("asks the server about the statement's index expression, in its two resolutions, before sending it", async () => {
    const provider = await agentProvider();
    const before = sentPaths.length;

    await provider.queryReadOnly("SELECT id FROM probe_orders_alias", AGENT_BUDGET);

    expect(sentPaths.slice(before)).toEqual([
      "/_resolve/index/probe_orders_alias?expand_wildcards=open",
      "/probe_orders_alias/_field_caps?fields=_index&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open",
      "/_resolve/index/probe_orders?expand_wildcards=open",
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.query.size_limit",
      "/_plugins/_sql",
    ]);
    expect(sentBodies.at(-1)).toEqual({ query: "SELECT id FROM probe_orders_alias" });
  });

  test.each([
    ["SELECT id FROM `.opendistro_security`", DOT_INDEX_REFUSAL],
    ["SELECT id FROM probe_orders /* note */", COMMENT_REFUSAL],
    ["SELECT id FROM `probe_*,-probe_shapes`", EXCLUSION_REFUSAL],
    ['SELECT id FROM "probe_orders"', CHARACTER_REFUSAL],
    ["SHOW TABLES LIKE %", STATEMENT_REFUSAL],
    ["DESCRIBE TABLES LIKE %", STATEMENT_REFUSAL],
  ])("refuses %p before anything is sent", async (sql, sentence) => {
    const provider = await agentProvider();
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly(sql, AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe(sentence);
    expect(sentPaths.length).toBe(before);
  });

  test.each([
    ["SELECT COUNT(*) AS n FROM `*`", hiddenTargetRefusal("*")],
    ["SELECT id FROM zq_no_such_index", unresolvedRefusal("zq_no_such_index")],
    // The query insights plugin's index carries no dot and no hidden mark: its family is what marks it.
    [
      "SELECT source, indices FROM `top_queries-2026.08.18-74305` LIMIT 2",
      hiddenTargetRefusal("top_queries-2026.08.18-74305"),
    ],
    ["SELECT * FROM `t*`", hiddenTargetRefusal("t*")],
    ["SELECT * FROM `security-auditlog-2026.11.02`", hiddenTargetRefusal("security-auditlog-2026.11.02")],
    ["SELECT * FROM ubi_queries", hiddenTargetRefusal("ubi_queries")],
    ["SELECT * FROM probe_insights_view", hiddenTargetRefusal("probe_insights_view")],
    ["DESCRIBE TABLES LIKE 'top_queries-2026.08.18-74305'", hiddenTargetRefusal("top_queries-2026.08.18-74305")],
  ])("refuses %p after the server's resolution, with no statement sent", async (sql, sentence) => {
    const provider = await agentProvider();
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly(sql, AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe(sentence);
    expect(
      sentPaths.slice(before).every((path) => path.startsWith("/_resolve/index/") || path.includes("/_field_caps")),
    ).toBe(true);
  });

  test("refuses an answer past the row budget, after closing the cursor that answer left open", async () => {
    const provider = await agentProvider();

    const error = await refusal(provider.queryReadOnly("SELECT id FROM probe_paged", { ...AGENT_BUDGET, maxRows: 1 }));

    expect(error.message).toBe("Read-only execution exceeded the row budget: 2 rows > 1 allowed");
    expect(error.kind).toBe("row-budget-refusal");
    expect(sentPaths.at(-1)).toBe("/_plugins/_sql/close");
    expect(sentBodies.at(-1)).toEqual({ cursor: CURSOR_ONE });
  });

  test("follows the cursor while the answer stays inside the budget", async () => {
    const provider = await agentProvider();

    const result = await provider.queryReadOnly("SELECT id FROM probe_paged", AGENT_BUDGET);

    expect(result.rowCount).toBe(5);
  });

  test("refuses an answer that reaches the engine's result limit, which may have been cut", async () => {
    overridePath("plugins.query.size_limit", ok('{"transient":{"plugins":{"query":{"size_limit":"1"}}}}'));
    const provider = await agentProvider();

    const error = await refusal(provider.queryReadOnly("SELECT id, customer, total FROM probe_orders", AGENT_BUDGET));

    expect(error.message).toBe(
      "Read-only execution exceeded the row budget: OpenSearch answers at most 1 rows (plugins.query.size_limit) and cuts the rest without saying so, so an answer that reaches it is refused",
    );
    expect(error.kind).toBe("row-budget-refusal");
  });

  test("refuses an answer that reaches a result limit equal to the row budget, which may have been cut", async () => {
    overridePath("plugins.query.size_limit", ok('{"transient":{"plugins":{"query":{"size_limit":"1"}}}}'));
    const provider = await agentProvider();

    const error = await refusal(
      provider.queryReadOnly("SELECT id, customer, total FROM probe_orders", { ...AGENT_BUDGET, maxRows: 1 }),
    );

    expect(error.message).toBe(
      "Read-only execution exceeded the row budget: OpenSearch answers at most 1 rows (plugins.query.size_limit) and cuts the rest without saying so, so an answer that reaches it is refused",
    );
    expect(error.kind).toBe("row-budget-refusal");
  });

  test("reads the result limit again before each statement, so a limit lowered on an open handle is honoured", async () => {
    const provider = await agentProvider();
    let limit = "10000";
    const fifty = JSON.stringify({
      schema: [{ name: "id", type: "long" }],
      datarows: Array.from({ length: 50 }, (_, i) => [i]),
      total: 50,
      size: 50,
      status: 200,
    });
    replyFor = (path, body) => {
      if (path.endsWith("plugins.query.size_limit")) {
        return ok(`{"transient":{"plugins":{"query":{"size_limit":"${limit}"}}}}`);
      }
      if (String(body?.query) === "SELECT id FROM probe_fifty") return ok(fifty);
      return defaultReply(path, body);
    };
    const before = sentPaths.length;

    expect((await provider.queryReadOnly("SELECT id FROM probe_fifty", AGENT_BUDGET)).rowCount).toBe(50);
    limit = "50";
    const error = await refusal(provider.queryReadOnly("SELECT id FROM probe_fifty", AGENT_BUDGET));

    expect(error.message).toBe(
      "Read-only execution exceeded the row budget: OpenSearch answers at most 50 rows (plugins.query.size_limit) and cuts the rest without saying so, so an answer that reaches it is refused",
    );
    expect(error.kind).toBe("row-budget-refusal");
    const check = (name: string) => [
      `/_resolve/index/${name}?expand_wildcards=open`,
      `/${name}/_field_caps?fields=_index&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open`,
    ];
    expect(sentRequests().slice(before)).toEqual([
      ...check("probe_fifty"),
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.query.size_limit",
      "/_plugins/_sql SELECT id FROM probe_fifty",
      ...check("probe_fifty"),
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.query.size_limit",
      "/_plugins/_sql SELECT id FROM probe_fifty",
    ]);
  });

  test("refuses a statement, before sending it, when the result limit can no longer be read", async () => {
    const provider = await agentProvider();
    overridePath("plugins.query.size_limit", {
      status: 403,
      body: JSON.stringify({ error: { type: "security_exception", reason: "no permissions" }, status: 403 }),
    });
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly("SELECT id, customer, total FROM probe_orders", AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toStartWith(
      "OpenSearch SQL's result limit, past which the engine cuts an answer without saying so, could not be read, so the statement was not sent (a user needs the cluster privilege cluster:monitor/state to read it): ",
    );
    expect(error.message).toEndWith("(HTTP 403)");
    expect(sentRequests().slice(before)).toEqual([
      "/_resolve/index/probe_orders?expand_wildcards=open",
      "/probe_orders/_field_caps?fields=_index&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open",
      "/_cluster/settings?include_defaults=true&filter_path=*.plugins.query.size_limit",
    ]);
  });

  test("a result limit past the row budget leaves the row budget's own refusal", async () => {
    overridePath("plugins.query.size_limit", ok('{"transient":{"plugins":{"query":{"size_limit":"3"}}}}'));
    const provider = await agentProvider();

    const error = await refusal(provider.queryReadOnly("SELECT id FROM probe_paged", { ...AGENT_BUDGET, maxRows: 1 }));

    expect(error.message).toBe("Read-only execution exceeded the row budget: 2 rows > 1 allowed");
    expect(error.kind).toBe("row-budget-refusal");
  });

  test("refuses an answer past the byte budget", async () => {
    const provider = await agentProvider();

    const error = await refusal(
      provider.queryReadOnly("SELECT id, customer, total FROM probe_orders", { ...AGENT_BUDGET, maxBytes: 10 }),
    );

    expect(error.message).toMatch(/^Read-only execution exceeded the byte budget: \d+ bytes > 10 allowed$/);
    expect(error.kind).toBe("byte-budget-refusal");
  });

  // The index is resolved before the statement is sent and can be removed between the two, a residual the check names.
  test("an engine refusal keeps the engine's words", async () => {
    const provider = await agentProvider();

    const error = await refusal(provider.queryReadOnly("SELECT * FROM nope_missing", AGENT_BUDGET));

    expect(error.kind).toBe("query");
    expect(error.message).toContain("no such index [nope_missing]");
  });

  test.each([
    ["an editor handle", EDITOR],
    ["a read-only acquisition that sends no statement", { ...EDITOR, readOnly: true }],
  ] as const)("refuses on %s, with nothing sent", async (_name, execution) => {
    const provider = await agentProvider(execution);
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly("SELECT 1", AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe("Read-only execution requires a provider opened under the agent read-only profile");
    expect(sentPaths.length).toBe(before);
  });

  test("refuses the estimate-plan mode, with nothing sent: no plan is composed here", async () => {
    const provider = await agentProvider();
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly("SELECT 1", AGENT_BUDGET, "estimate-plan"));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe("OpenSearch composes no estimating plan for the agent");
    expect(sentPaths.length).toBe(before);
  });

  test.each(
    WRITE_REFUSALS_3_8.filter((entry) => !READ_ANSWERS.has(entry.name)).map((entry) => [entry.name, entry] as const),
  )("%s: refused by the statement check before it is sent", async (_name, entry) => {
    const provider = await agentProvider();
    overridePath("/_plugins/_sql", { status: entry.status, body: entry.body });
    const before = sentPaths.length;

    const error = await refusal(provider.queryReadOnly(entry.request.body.query, AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    // A second statement holds a `;`, outside the statement's character set; every other write is no SELECT.
    expect(error.message).toBe(entry.request.body.query.includes(";") ? CHARACTER_REFUSAL : STATEMENT_REFUSAL);
    expect(sentPaths.length).toBe(before);
  });

  test("the one SELECT-shaped capture reads one visible index, so it is sent, and the plugin answers it as a read", async () => {
    const entry = WRITE_REFUSALS_3_8.find((capture) => capture.name === "write-refusal/select-into");
    if (entry === undefined) throw new Error("no capture");
    const provider = await agentProvider();
    overridePath("/_plugins/_sql", { status: entry.status, body: entry.body });

    const result = await provider.queryReadOnly(entry.request.body.query, AGENT_BUDGET);

    expect(result.rowCount).toBe((JSON.parse(entry.body) as { datarows: unknown[] }).datarows.length);
    expect(sentBodies.at(-1)).toEqual(entry.request.body);
  });
});

// ============================================================================
// The agent's catalog read, replayed
// ============================================================================

/** One capture of tests/fixtures/opensearch/3.8.0/catalog-read/, written by tests/live/opensearch-catalog-captures.ts. */
interface CatalogReadCapture {
  readonly name: string;
  readonly request: { readonly body: { readonly query: string } };
  readonly status: number;
  readonly body: string;
}

const CATALOG_READS = readCaptures<CatalogReadCapture>("3.8.0/catalog-read");

/**
 * The agent's catalog read is a `DESCRIBE TABLES` command the agent composes (its OpenSearch overlay), and the provider
 * path has no statement fence of its own: the SQL plugin takes the command as it takes a SELECT. Each capture is what
 * 3.8.0 answered the composed statement (tests/live/opensearch-catalog-captures.ts, 2026-10-29), replayed through
 * console execute's read-only path under the agent profile.
 */
describe("OpenSearch 3.8.0's catalog-read answers, replayed through the read-only execute", () => {
  test("three composed DESCRIBE TABLES statements were captured", () => {
    expect(CATALOG_READS.map((entry) => [entry.name, entry.status])).toEqual([
      ["catalog-read/columns-alias", 200],
      ["catalog-read/columns-missing", 404],
      ["catalog-read/columns-table", 200],
    ]);
    for (const entry of CATALOG_READS) expect(entry.request.body.query).toStartWith("DESCRIBE TABLES LIKE ");
  });

  test.each(CATALOG_READS.filter((entry) => entry.status === 200).map((entry) => [entry.name, entry] as const))(
    "%s: the provider sends the composed command unchanged and answers the engine's rows",
    async (_name, entry) => {
      const agent = await openAgent();
      overridePath("/_plugins/_sql", ok(entry.body));

      const result = await agent.queryReadOnly(entry.request.body.query, { ...AGENT_BUDGET, maxRows: 1_000 });

      const answer = JSON.parse(entry.body) as { schema: { name: string }[]; datarows: unknown[][] };
      expect(result.fields).toEqual(answer.schema.map((column) => column.name));
      expect(result.rowCount).toBe(answer.datarows.length);
      expect(result.rows.map((row) => row.TABLE_NAME)).toEqual(answer.datarows.map((row) => row[2]));
      expect(sentBodies.at(-1)).toEqual({ query: entry.request.body.query });
    },
  );

  // Every table is `*`, which reaches the indices whose names start with a dot on a stock node: the overlay never
  // composes it, and the reader refuses it when it arrives anyway, before any request.
  test("the every-table read is refused by the reader, before anything is sent", async () => {
    const agent = await openAgent();
    const before = sentPaths.length;

    const error = await failureOf(agent.queryReadOnly("DESCRIBE TABLES LIKE %", AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe(STATEMENT_REFUSAL);
    expect(sentPaths.length).toBe(before);
  });

  test("a name the node does not hold is refused as resolving to none, before the command is sent", async () => {
    const entry = CATALOG_READS.find((capture) => capture.name === "catalog-read/columns-missing");
    if (entry === undefined) throw new Error("no capture");
    const agent = await openAgent();
    overridePath("/_plugins/_sql", { status: entry.status, body: entry.body });

    const error = await failureOf(agent.queryReadOnly(entry.request.body.query, AGENT_BUDGET));

    expect([error.kind, error.outcome]).toEqual(["refused-before-send", "not-sent"]);
    expect(error.message).toBe(unresolvedRefusal("zq_no_such_index"));
  });
});
