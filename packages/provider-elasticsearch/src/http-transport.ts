/**
 * Elasticsearch / OpenSearch HTTP transport (issue #424, Phase 1)
 *
 * The only implementation of the `SearchTransport` seam, and the only file in the
 * provider allowed to know how either product encodes a request or an answer: the
 * endpoint paths, the query strings, the success-envelope keys
 * (`columns`/`rows` against `schema`/`datarows`/`total`/`size`), the two failure
 * envelopes and the engine fault names inside them, the `_cat` column names, the
 * mapping keys, and the request itself. `seam-guard.test.ts` fails the build the moment
 * any of that vocabulary appears elsewhere in the package's sources, which is what keeps
 * "the official client library is one new file" true rather than aspirational.
 *
 * Zero runtime dependency: every call is one request over the SDK's text transport
 * (`@libredb/provider-sdk/net`), and ONE class serves both products - everything they
 * disagree about is a row in {@link DIALECTS}. Two near-identical code paths would have
 * made the seam pointless, so the rule enforced below is that no method branches on
 * `this.dialect`; it reads `this.spec`.
 *
 * The request is the one Studio's own HTTP providers dial with: one Agent per transport, every socket dialled through
 * the lookup the caller's `lookup` source answers (the open passes its call's socket egress service), so the address
 * the host resolves to is checked by Studio's egress rule before a socket is handed it, and a refusal of that rule is
 * the request's error as raised. No redirect is followed, since it would carry the credential to wherever it points;
 * no proxy variable is read; nothing is decompressed; and every answer is counted as it streams and refused past its
 * byte cap: a bounded statement's page past `pageCap`, any other answer past `ANSWER_MAX_BYTES`. Every request carries
 * the caller's signal, which carries the call's deadline and any cancel.
 *
 * TLS follows the connection's SSL / TLS mode as the legacy provider read it: any mode but `disable` is https, and the
 * server's certificate is always verified against the runtime's trust store and checked against the connection's host,
 * or through an SSH tunnel against the tunnel's far end, never the local forward the socket dials.
 *
 * Everything asserted here was measured on 2026-08-19 against Elasticsearch 9.1.4
 * (basic licence, security disabled) and OpenSearch 3.8.0 (security disabled), on
 * a stock single node. The measurements that shaped the code, in the order they
 * cost the most design:
 *
 * 1. **Duplicate output names diverge.** `SELECT 1 AS c, 2 AS c, 3 AS c` answers
 *    HTTP 200 on Elasticsearch with THREE columns all named `c`
 *    (`{"columns":[{"name":"c",...},{"name":"c",...},{"name":"c",...}],"rows":[[1,2,3]]}`),
 *    and is REFUSED outright by OpenSearch - HTTP 400,
 *    `IllegalArgumentException`, "Multiple entries with same key: c=3 and c=2".
 *    So the seam's uniqueness invariant is load-bearing on exactly one of the two
 *    products, and `uniqueFieldNames` is what upholds it; on OpenSearch it can
 *    never fire, which is a fact about that engine and not dead code.
 * 2. **Rows are positional on both** (`rows` / `datarows` are arrays of arrays), so
 *    a row is rebuilt against the declared column list rather than read as an
 *    object. That is also why the declared order is authoritative.
 * 3. **The status code misclassifies, in both directions.** A missing index is
 *    HTTP **400** on Elasticsearch (`verification_exception`, "line 1:15: Unknown
 *    index [nope_missing]") and HTTP **404** on OpenSearch
 *    (`IndexNotFoundException`) - so a status-driven classifier would call the same
 *    typo a bad request on one product and a missing endpoint on the other. In the
 *    other direction, `SELECT 1/0` is HTTP **500** on Elasticsearch
 *    (`arithmetic_exception`, "/ by zero") for what is a user's arithmetic. Both
 *    are the #264 ClickHouse lesson again: categorisation is body-driven.
 * 4. **A string-valued `error` means the request never reached the SQL engine.**
 *    Measured: `POST /_plugins/_sql` against Elasticsearch answers HTTP 400 with
 *    `{"error":"no handler found for uri [/_plugins/_sql] and method [POST]"}`, and
 *    `POST /_sql` against OpenSearch answers HTTP 405 with
 *    `{"error":"Incorrect HTTP method for uri [/_sql?format=json] ...","status":405}`.
 *    Both spell `error` as a STRING where a real engine failure spells it as an
 *    OBJECT, which makes the JSON type of one field a reliable "the SQL plugin is
 *    not installed / this is not that product" discriminator.
 * 5. **`_cat` numbers are strings, and `null` for a closed index.** Even with
 *    `bytes=b`, `docs.count` and `pri.store.size` arrive quoted ("5913"), and a
 *    closed index answers JSON `null` for every one of them while still reporting
 *    `"status":"close"`. Both are parsed here; a caller sees a number or an
 *    admission that there is none.
 * 6. **ES's own `DESCRIBE` is the specification for the flattening.** On an index
 *    whose mapping has an object and a multi-field, `DESCRIBE probe_shapes` answers
 *    exactly `address`/STRUCT, `address.city`/VARCHAR, `note`/VARCHAR,
 *    `note.keyword`/VARCHAR - containers included, dotted, in that shape - and
 *    `SELECT note.keyword, address.city` then works. `flattenProperties` reproduces
 *    that set from `_mapping`, which is why a multi-field is emitted as a child
 *    rather than merely flagged.
 *
 * On authentication: both probe clusters run with security DISABLED, and it was
 * measured that a bogus `Basic` header is IGNORED there (HTTP 200 on both), so no
 * 401/403 body could be captured. Rather than invent one, `auth` is decided on the
 * HTTP status - the one signal whose meaning is fixed by HTTP itself - and no
 * unmeasured fault name is listed in the tables below. The one exception is a body
 * that names a fault which is not a security one: Elasticsearch 9.5.3 answers a SQL
 * read of a closed index with HTTP 403 and `cluster_block_exception` (#1413), and
 * that is reported as the engine's refusal, in its own words.
 */

import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TextTransport,
  type TextTransportOptions,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { SearchConfigError } from "./errors";
import {
  SearchBoundsError,
  type SearchClusterHealth,
  type SearchDataStreamMarks,
  type SearchDialectId,
  type SearchEndpoint,
  type SearchErrorCategory,
  type SearchIndexInfo,
  type SearchLoginReach,
  type SearchLoginWrites,
  type SearchMappingField,
  type SearchObjectDefinition,
  type SearchObjectInfo,
  type SearchQueryBounds,
  type SearchQueryResult,
  type SearchResolvedAlias,
  type SearchResolvedDataStream,
  type SearchResolvedIndex,
  type SearchResolvedTargets,
  type SearchRestrictedGrants,
  type SearchRow,
  type SearchTransport,
  SearchTransportError,
} from "./transport";

// ============================================================================
// Constants: paths and wire field names shared by both products
// ============================================================================

const DEFAULT_HOST = "localhost";

/**
 * One default port for both products and both schemes, deliberately.
 *
 * Both ship on 9200 out of the box, and a TLS deployment serves TLS on that SAME
 * port rather than on a second well-known one - unlike ClickHouse (#264), there is
 * no 8443-shaped alternative to fall back to, and inventing one would send
 * credentials somewhere nothing is listening. The connection form prefills this,
 * so it is a floor rather than a guess.
 */
const DEFAULT_PORT = 9200;

/**
 * The most bytes an answer outside a bounded statement may carry: 256 MiB. The SDK's request names a bound on every
 * request and counts the body as it streams, so an answer past this one is refused rather than held whole. Half of the
 * longest string the runtimes decode one body into (V8's 2^29 - 24 UTF-16 code units, Node 24 and Bun alike), so a body
 * under the bound always decodes; the legacy provider's `fetch` read such a body whole and failed on one past that
 * length with the runtime's own error.
 */
const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The most requests one transport has in flight at once, each on a socket of its own; a further request waits for one.
 * The editor's, the tree's, the monitoring's and the agent's calls of one connection share a session's transport, and
 * the object tree reads its four listings at once, so eight leaves room for each.
 */
const MAX_SOCKETS = 8;

/** Node's code, which Bun's TLS layer raises too, for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

/** The version payload (fixtures `es-root.json`, `os-root.json`). */
const ROOT_PATH = "/";

/**
 * The cluster settings, read for the one setting a product's SQL DELETE hangs on. A user reads it with the cluster
 * action `cluster:monitor/state` (measured on OpenSearch 3.8.0 with security on: 403 without it).
 */
const CLUSTER_SETTINGS_PATH = "/_cluster/settings";

/**
 * The server's own check of what the login making the request may do. Every user may ask it about itself: measured on
 * Elasticsearch 9.1.4, a user whose role holds no privilege at all is answered 200, and so is an API key.
 */
const HAS_PRIVILEGES_PATH = "/_security/user/_has_privileges";

/**
 * What a node started with security off answers the check: it registers no security endpoint, so the request is
 * refused before any handler (measured on 9.1.4, HTTP 400 with this string as `error`). It means no login exists to
 * check, and nothing else answers it, so an exact match is read as that and any other refusal as a failed check.
 */
const NO_SECURITY_ABSENCE: AbsenceRule = {
  status: 400,
  whateverTheBodyCarries: false,
  stringError: `no handler found for uri [${HAS_PRIVILEGES_PATH}] and method [POST]`,
};

/**
 * The server's listing of the privileges of the login making the request, as its roles grant them: each index
 * privilege with the `names` it is granted on and whether it is granted with `allow_restricted_indices`, and each
 * remote index privilege the same way with the `clusters` it is granted in. Every user may list its own (measured on
 * 9.1.4: a user whose role holds no privilege at all is answered 200, with empty lists).
 */
const LIST_PRIVILEGES_PATH = "/_security/user/_privileges";

/**
 * The listing's members the login check reads: the index privileges and the remote index privileges, and each one's
 * names, remote clusters and restricted flag. Measured on 9.1.4 (2026-11-02): `remote_indices` is left out of the
 * listing of a login that holds no remote index privilege, and each of its entries carries `clusters` beside the
 * members an index privilege carries, the flag always among them.
 */
const LISTING_FIELDS = Object.freeze({
  INDICES: "indices",
  REMOTE_INDICES: "remote_indices",
  NAMES: "names",
  CLUSTERS: "clusters",
  RESTRICTED: "allow_restricted_indices",
} as const);

/**
 * How the listing answers an API key that carries role descriptors of its own, measured on 9.1.4: HTTP 400, an
 * `illegal_argument_exception` whose reason starts with this sentence. Such a key's privileges are not listed, so it is
 * read as no listing; an API key without role descriptors of its own is listed with its owner's privileges, as a user
 * is, and any other refusal fails the check.
 */
const API_KEY_UNLISTED: AbsenceRule = {
  status: 400,
  whateverTheBodyCarries: false,
  objectError: {
    type: "illegal_argument_exception",
    reasonStart: "Cannot retrieve privileges for API keys with assigned role descriptors.",
  },
};

/** The index pattern every index matches; with `allow_restricted_indices` it takes in the restricted ones too. */
const EVERY_INDEX = "*";

/** Where a restricted index name carries the server's release: replaced by the version the open read. */
const VERSION_SLOT = "{version}";

/**
 * The security plugin's answer to what the login making the request may do through the plugin's REST API, which every
 * user may ask about itself. Measured on OpenSearch 3.8.0 with security on (2026-11-02): `admin` answers
 * `has_api_access` true and a user whose role holds only reads answers false, each with its `user_name`.
 */
const PERMISSIONS_INFO_PATH = "/_plugins/_security/api/permissionsinfo";

/**
 * What a node started with the security plugin off answers it: no such endpoint is registered, so the request is
 * refused before any handler (measured on 3.8.0, HTTP 400 with this string as `error`). It means no login exists to
 * check, and nothing else answers it, so an exact match is read as that and any other refusal as a failed check.
 */
const NO_SECURITY_PLUGIN_ABSENCE: AbsenceRule = {
  status: 400,
  whateverTheBodyCarries: false,
  stringError: `no handler found for uri [${PERMISSIONS_INFO_PATH}] and method [GET]`,
};

const PERMISSIONS_FIELDS = Object.freeze({ USER: "user_name", API_ACCESS: "has_api_access" } as const);

/** The fresh index name the login's probes name: this prefix and 32 random hex digits, so no index holds it. */
const LOGIN_PROBE_PREFIX = "libredb_write_probe_";

/**
 * The two probes of what a login may do to an index, each a request on the fresh name that the security plugin checks
 * against the login's roles before the index is looked up, and that changes nothing where it passes, since no index
 * holds the name. Measured on 3.8.0 with security on (2026-11-02): a user whose role holds `read` on `probe_*` is
 * refused both with 403 `security_exception`; `admin` reaches the missing index with both; a role granting `write` on
 * `*` reaches it with the delete by query alone, and one granting `manage` on `*` with the close alone; and no index
 * is created by either.
 */
const DELETE_BY_QUERY_SUFFIX = "/_delete_by_query";
const CLOSE_SUFFIX = "/_close";
const MATCH_NONE_BODY = JSON.stringify({ query: { match_none: {} } });

/** A probe that passed the security plugin's check and reached the missing index: 404, `no such index`. */
const PROBE_PASSED: AbsenceRule = {
  status: 404,
  whateverTheBodyCarries: false,
  objectError: { type: "index_not_found_exception", reasonStart: "no such index [" },
};

/**
 * The server's own resolution of an index expression for the login making the request: the indices, aliases and data
 * streams it names. Granted by the index privileges `read`, `view_index_metadata`, `manage` or `all` on what it names
 * (measured on 9.1.4: `libredb_agent_read` and `libredb_seed_read` call it, and a name the login may not see answers
 * 403 whether or not it exists).
 */
const RESOLVE_INDEX_PATH = "/_resolve/index";

/**
 * The wildcard expansion the SQL endpoint resolves a table with: open indices, no closed one, and a hidden one only
 * where the server's own rules let the expression reach it (by its name, or a dot-led wildcard over a dot-led name).
 * Measured on 9.1.4: `"*"` answers the aliases and data streams that are not hidden, and an alias over a hidden index
 * among them, exactly as `SELECT COUNT(*) FROM "*"` reads them; a name that does not exist answers 404, and a wildcard
 * that matches nothing answers three empty lists.
 */
const RESOLVE_QUERY = "expand_wildcards=open";

/**
 * The resolution's members, measured on 9.1.4: `indices`, each with `name` and `attributes` (`open` or `closed`, and
 * `hidden` and `system` when the server marks it so); `aliases`, each with `name` and the `indices` behind it; and
 * `data_streams`, each with `name` and its `backing_indices`. Neither an alias nor a data stream carries its own marks
 * there.
 */
const RESOLVE_FIELDS = Object.freeze({
  INDICES: "indices",
  ALIASES: "aliases",
  DATA_STREAMS: "data_streams",
  NAME: "name",
  ATTRIBUTES: "attributes",
  BEHIND: "indices",
  BACKING: "backing_indices",
} as const);

/**
 * The field capabilities of an index expression, which is how the SQL endpoint resolves a table: 9.1.4's resolver
 * sends this request for the table of a `SELECT` and of `SYS COLUMNS`, every table included, and reads the indices it
 * answers.
 */
const FIELD_CAPS_SUFFIX = "/_field_caps";

/**
 * The field capabilities answer's members the SQL table resolution reads, measured on 9.1.4: `indices`, the concrete
 * indices the expression resolves to, and `failures`, present only when an index could not be answered (a red one,
 * measured), each naming the `indices` it failed for.
 */
const FIELD_CAPS_FIELDS = Object.freeze({ INDICES: "indices", FAILURES: "failures" } as const);

/** The attributes the resolution marks an index with when it is hidden, or a system index. */
const HIDDEN_ATTRIBUTE = "hidden";
const SYSTEM_ATTRIBUTE = "system";

/** An alias's own mark in the alias listing, present and true only on a hidden alias (measured on 9.1.4). */
const ALIAS_HIDDEN_FIELD = "is_hidden";

/** A data stream's own marks in the data stream listing, both booleans on every entry (measured on 9.1.4). */
const DATA_STREAM_MARK_FIELDS = Object.freeze({ HIDDEN: "hidden", SYSTEM: "system" } as const);

/** The levels a setting is answered at, the one that wins first. */
const SETTING_LEVELS = Object.freeze(["transient", "persistent", "defaults"]);

/** The fresh name a DELETE probe names: this prefix and 32 random hex digits, so no index holds it. */
const DELETE_PROBE_PREFIX = "libredb_delete_probe_";

/**
 * The failures of a DELETE probe that say nothing about the DELETE: the request was refused, never reached the
 * engine, or was not waited for. Each is thrown as it is, so the open reports it rather than a DELETE it never read.
 */
const REQUEST_REFUSALS: ReadonlySet<SearchErrorCategory> = new Set(["auth", "unreachable", "cancelled", "timeout"]);

/**
 * The index listing. `bytes=b` asks for machine-readable sizes; the default is
 * human-formatted ("5.6kb") and unparseable without re-implementing the
 * formatter, which is the trap the seam records (fixtures `es-cat-indices.json`
 * against `es-cat-indices-bytes.json`).
 *
 * No `expand_wildcards`: measured, a CLOSED index is already listed by default
 * (`{"status":"close","index":"probe_empty","docs.count":null,...}`), so asking
 * for more would only add aliases this listing deliberately does not report.
 */
const CAT_INDICES_PATH = "/_cat/indices";
const CAT_INDICES_QUERY = "format=json&bytes=b";

/** Cluster health (fixtures `es-cluster-health.json`, `os-cluster-health.json`). */
const CLUSTER_HEALTH_PATH = "/_cluster/health";

/**
 * Where the cluster-wide store size lives - health carries no size at all on
 * either product. Measured on both: `indices.store.size_in_bytes` (5913 on the
 * Elasticsearch probe, 178811 on the OpenSearch one), as a real JSON NUMBER, which
 * is the one place in this file where a count is not a string.
 */
const CLUSTER_STATS_PATH = "/_cluster/stats";

/** The mapping of one index (fixtures `es-mapping.json`, `os-mapping.json`). */
const MAPPING_SUFFIX = "/_mapping";

/**
 * How many bytes of index names one bulk mapping request may carry (#789).
 *
 * The bound is the cluster's, not this client's, and it is measured: a `_mapping` request
 * whose index list is 3,999 characters answers HTTP 200 on Elasticsearch 9.1.4, and one of
 * 4,499 answers HTTP 400 with `too_long_http_line_exception`, "An HTTP line is larger than
 * 4096 bytes." The limit is on the whole REQUEST LINE, so the budget below leaves room for
 * the method, the `/_mapping` suffix and the HTTP version beside the names.
 *
 * A BYTE budget and not a count of names, because index names vary: both products cap a
 * name at 255 bytes, so one name always fits on its own line and every list can be split.
 *
 * That is an INVARIANT and not a guard, deliberately, and Task 28a's sweep re-examined it
 * rather than leaving the question in a comment (#789). A chunk is over budget only if ONE
 * name is, and the names are not a caller's: they are the cluster's own, read back from
 * `_cat/indices` on the same connection the mapping request goes out on. So the server that
 * would refuse the long request line is the same server that enforces the 255-byte cap on
 * every name it could have listed, and it enforces it at creation time. The headroom is
 * large enough to be checked by hand: 255 bytes percent-encode to at most 765 characters,
 * every one of them ASCII, which is four and a half times under this budget. A guard here
 * would be a branch no fixture built from a real cluster can reach, and an unreachable
 * branch is a line the 100 percent gate then has to be satisfied about by a fake that
 * asserts the guard exists rather than that it is needed.
 */
const MAPPING_TARGETS_MAX_BYTES = 3500;

/**
 * The index names of one bulk mapping read, split into request-line-sized, comma-joined
 * chunks.
 *
 * Names are percent-encoded FIRST and joined with a literal comma, because the comma is
 * the separator the endpoint reads: encoding it would make one request for a list of
 * indices into one request for an index whose name contains commas.
 */
function mappingChunks(indices: readonly string[]): string[] {
  const chunks: string[] = [];
  let current = "";

  for (const index of indices) {
    const encoded = encodeURIComponent(index);
    const joined = current === "" ? encoded : `${current},${encoded}`;
    if (current !== "" && joined.length > MAPPING_TARGETS_MAX_BYTES) {
      chunks.push(current);
      current = encoded;
      continue;
    }
    current = joined;
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

/**
 * The four object listings the tree reads (#789), measured identical in shape on
 * Elasticsearch 9.1.4 and OpenSearch 3.8.0 on 2026-09-11.
 *
 * None of them is reachable from the SQL endpoint: neither product's grammar has a
 * CREATE statement for any of these, and OpenSearch's has no CREATE at all, so this
 * is the only surface on which these objects exist.
 *
 * `_index_template` and NOT `_template`: the legacy templates API is a separate
 * namespace whose names may COLLIDE with the composable ones (measured, creating
 * `_template/probe_template` succeeds while the composable `probe_template` exists,
 * on both products), so one kind fed by both would hold two objects at one path.
 */
const ALIAS_PATH = "/_alias";
const INGEST_PIPELINE_PATH = "/_ingest/pipeline";
const INDEX_TEMPLATE_PATH = "/_index_template";
const DATA_STREAM_PATH = "/_data_stream";

/**
 * The alias listing's nesting. It is keyed by INDEX, and the aliases of that index
 * are the KEYS of this member: `{"probe_orders":{"aliases":{"probe_orders_alias":{}}}}`.
 * An index carrying no alias is still listed, with an empty object here.
 */
const ALIAS_FIELDS = Object.freeze({ ALIASES: "aliases" } as const);

/** The index-template listing: an ARRAY under one key, each entry naming itself. */
const TEMPLATE_FIELDS = Object.freeze({
  LIST: "index_templates",
  NAME: "name",
  BODY: "index_template",
} as const);

/**
 * The data-stream listing, the same array-under-one-key shape.
 *
 * Elasticsearch entries also carry `system` and `hidden` booleans and OpenSearch's
 * carry neither (measured), and the listing reads NEITHER: every data stream the engine
 * owns that could be measured is dot-prefixed, so the convention already catches it, and a
 * second rule that no fixture can distinguish from the first is a line nothing proves.
 * If a non-dotted system data stream is ever measured, `isEngineOwned` is where it goes.
 * The agent statement check reads both, for the streams it names, through
 * {@link SearchHttpTransport.dataStreamMarks}.
 */
const DATA_STREAM_FIELDS = Object.freeze({
  LIST: "data_streams",
  NAME: "name",
} as const);

/**
 * Where a pipeline and a template say the engine owns them.
 *
 * `{"_meta":{"managed":true}}`, measured on all 21 built-in Elasticsearch ingest
 * pipelines and on 57 of its 61 built-in index templates. The remaining four are
 * `.monitoring-*-mb`, which carry a dot instead - so neither signal alone catches
 * the engine's own objects and both are read.
 */
const META_FIELDS = Object.freeze({ META: "_meta", MANAGED: "managed" } as const);

/**
 * The status that means "there are none", on the ingest pipeline endpoint only.
 *
 * Measured on BOTH products on 2026-09-11, and on Elasticsearch the state had to be
 * MADE rather than found: a stock node ships 21 managed ingest pipelines, so
 * `DELETE /_ingest/pipeline/*` was sent first (HTTP 200, `{"acknowledged":true}`) and
 * `GET /_ingest/pipeline` then answered **HTTP 404 with the body `{}`** on
 * Elasticsearch 9.1.4 exactly as it does on a stock OpenSearch 3.8.0 node, which
 * ships none and reaches the state on its first run. Elasticsearch re-registers its
 * built-ins within about twenty seconds, so the state is transient upstream and
 * ordinary on the fork - but it is REACHABLE on both, which is what licenses one rule
 * for one implementation serving two type-ids. Classifying it as a failure would put
 * the engine's own sentence on the Ingest Pipelines folder of every fresh OpenSearch
 * cluster, where the truth is zero.
 *
 * It is a status and NOT a body, so on its own it cannot tell an empty set from a
 * refusal, and both reach this endpoint: a missing plugin, an endpoint a security
 * role may not read and an index-shaped 404 all answer 404 too. Measured on both
 * products, `GET /_data_stream/nope` answers HTTP 404 carrying the full error
 * envelope (`index_not_found_exception`, "no such index [nope]"), while the empty set
 * carries `{}` and nothing else. So {@link SearchHttpTransport.request} reads the
 * BODY before it trusts the status: a nominated status is "there is nothing here"
 * only while the body is a payload, and a 404 carrying the envelope this file
 * categorises everywhere else stays a refusal. A zero and a refusal are different
 * facts - that is the whole reason `KindCount` has both states - and a status alone
 * cannot tell them apart.
 *
 * Deliberately NOT generalised to the other three listings: `_alias`,
 * `_index_template` and `_data_stream` all answer HTTP 200 with an empty collection
 * when they hold nothing (measured on both), so a 404 from those really would be
 * something else.
 */
const HTTP_NOT_FOUND = 404;

/**
 * How a nominated status is read, because the two endpoints that use one mean
 * different things by it (#789).
 *
 * `whateverTheBodyCarries` is false for a LISTING, where a 404 has two meanings: the
 * pipeline listing answers it for "there are none" while a missing plugin, a denied
 * endpoint and an index-shaped 404 answer it too, so only a body that is a payload may
 * be read as empty. It is true for a SINGLE OBJECT, where 404 has one meaning and the
 * BODY is not a signal at all: measured on Elasticsearch 9.1.4 and OpenSearch 3.8.0 on
 * 2026-09-13, `GET /_ingest/pipeline/no_such` answers 404 with `{}` and
 * `GET /_index_template/no_such` answers 404 with the FULL error envelope
 * (`resource_not_found_exception`, "index template matching [no_such] not found") for
 * the same event. Reading the second as a refusal would put that sentence in the Source
 * pane as the cluster's refusal to show a definition, for an object that is simply not
 * there.
 */
interface AbsenceRule {
  readonly status: number;
  readonly whateverTheBodyCarries: boolean;
  /** When set, the status means absence only when the body's `error` is exactly this string. */
  readonly stringError?: string;
  /**
   * When set, the status means absence only when the body's `error` is an object of this `type` whose `reason` starts
   * with `reasonStart`.
   */
  readonly objectError?: { readonly type: string; readonly reasonStart: string };
}

/** A listing's 404, which means "there are none" only while the body is a payload. */
const LISTING_ABSENCE: AbsenceRule = { status: HTTP_NOT_FOUND, whateverTheBodyCarries: false };

/** A named object's 404, which means the object is not there whatever the body says. */
const OBJECT_ABSENCE: AbsenceRule = { status: HTTP_NOT_FOUND, whateverTheBodyCarries: true };

/**
 * The paging token an engine attaches when it has not sent every row.
 *
 * Measured on Elasticsearch 9.1.4: present on an AGGREGATION result even though no
 * `fetch_size` was requested - a `GROUP BY` over 1500 distinct values answered 1000
 * rows plus this field. Both products spell it the same way.
 */
const CURSOR_FIELD = "cursor";

/**
 * How many pages one statement may follow before the transport refuses.
 *
 * The engine decides when to stop sending pages, so this is the bound that keeps a
 * seam method from becoming an unbounded remote loop. At the measured page size of
 * 1000 rows this is a million-row ceiling: it exists to fail loudly on a
 * pathological statement, not to trim a normal result.
 */
const MAX_PAGES = 1000;

/** The request member that sets a statement's page size; both products spell it the same way. */
const FETCH_SIZE_FIELD = "fetch_size";

/**
 * The largest page a bounded statement asks for.
 *
 * Measured on Elasticsearch 9.1.4: `SELECT k FROM probe_buckets` with `fetch_size`
 * 10000 answers its rows, and with 10001 it fails ("Result window is too large, from +
 * size must be less than or equal to: [10000]"), the `index.max_result_window` default.
 * An aggregation took 20001 without complaint, so the limit is the hit query's alone, and
 * a bound past it is reached by following the cursor instead of by one larger page.
 */
const MAX_FETCH_SIZE = 10_000;

/**
 * How many bytes one page of a bounded statement may carry before it is abandoned unread:
 * three times the byte bound plus this. A page carries its rows as arrays and its first
 * page a column declaration, while the bound measures the rows as keyed objects, so a page
 * within the bound is well inside the cap and the cap only stops a page that could never
 * have been returned. The 64 KiB covers the declaration and the envelope of a small bound.
 */
const PAGE_ENVELOPE_ALLOWANCE = 65_536;

/** How long the close of a cursor a failed page left open may take, on a signal of its own. */
const CURSOR_CLOSE_MS = 5_000;

/**
 * The `_cat/indices` columns this transport reads, by their wire spelling.
 *
 * `pri.store.size` rather than `store.size`: the seam promises PRIMARY store size,
 * and the two differ the moment a replica is assigned. Measured on the probe
 * clusters they happen to be equal, which is exactly why the choice has to be made
 * deliberately here instead of discovered later.
 */
const CAT_FIELDS = Object.freeze({
  NAME: "index",
  STATUS: "status",
  DOC_COUNT: "docs.count",
  PRIMARY_SIZE: "pri.store.size",
} as const);

/** The version payload's nesting, measured identical on both products. */
const VERSION_FIELDS = Object.freeze({
  VERSION: "version",
  NUMBER: "number",
  /**
   * OpenSearch sends `"distribution":"opensearch"`; Elasticsearch sends no such
   * field at all. The fork added it precisely so a client could tell the two
   * apart, so its ABSENCE is Elasticsearch's signature and the fallback below is
   * a reading of the payload rather than a guess about it.
   */
  DISTRIBUTION: "distribution",
} as const);

/** Product name to report when the version payload names no distribution. */
const UNDISTRIBUTED_PRODUCT = "elasticsearch";

/** `_cluster/health` fields, measured present on both (OpenSearch adds others we ignore). */
const HEALTH_FIELDS = Object.freeze({
  STATUS: "status",
  CLUSTER_NAME: "cluster_name",
  NODE_COUNT: "number_of_nodes",
  ACTIVE_SHARDS: "active_shards",
  UNASSIGNED_SHARDS: "unassigned_shards",
} as const);

/** `_cluster/stats` nesting for the one number this transport takes from it. */
const STATS_FIELDS = Object.freeze({
  INDICES: "indices",
  STORE: "store",
  SIZE_IN_BYTES: "size_in_bytes",
} as const);

/**
 * Mapping payload nesting, measured identical on both products:
 * `{"<index>":{"mappings":{"properties":{...}}}}`, where a leaf carries `type`, a
 * container carries `properties`, and a multi-field carries `fields`.
 */
const MAPPING_FIELDS = Object.freeze({
  MAPPINGS: "mappings",
  PROPERTIES: "properties",
  FIELDS: "fields",
  TYPE: "type",
} as const);

/**
 * The type name given to a mapping node that declares none.
 *
 * Measured: `address` in `{"address":{"properties":{"city":{"type":"keyword"}}}}`
 * has NO `type`, and Elasticsearch's own `DESCRIBE` calls that node an `object`. So
 * this is the engine's word for the node, not our label for a gap.
 */
const CONTAINER_TYPE = "object";

/** Error-envelope fields. Both products nest under `error`; the members differ. */
const ERROR_FIELDS = Object.freeze({
  ENVELOPE: "error",
  /** The fault name on both - an ES snake_case type, an OpenSearch Java class. */
  TYPE: "type",
  /** Human text on both. On OpenSearch it is a constant banner, hence `DETAILS`. */
  REASON: "reason",
  /**
   * OpenSearch only, and the ONLY member carrying anything specific: measured,
   * `reason` is the literal string "Invalid SQL query" for a mistyped keyword, an
   * unknown column and an unparseable LIMIT alike, while `details` holds "Query
   * must start with SELECT, DELETE, SHOW or DESCRIBE: SELEKT 1" /
   * "can't resolve Symbol(namespace=FIELD_NAME, name=nosuchfield) in type env" /
   * "For input string: \"abc\"".
   */
  DETAILS: "details",
  /** The refusal's own HTTP status, beside the envelope; read when the response's status is a success. */
  STATUS: "status",
} as const);

/**
 * The trailing sentence OpenSearch appends to `details`, and the reason it is
 * removed: it instructs the reader to re-send the request in another format to see
 * the raw engine response, which is advice about OpenSearch's own REST API and not
 * about the statement the user just wrote. Measured verbatim in
 * `os-sql-missing-index.json`.
 */
const OPENSEARCH_DETAILS_FOOTER = /\s*For more details, please send request for Json format[\s\S]*$/;

/** HTTP statuses whose meaning HTTP itself fixes, so no body is needed. See the header. */
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

/**
 * Index names the engine created for its own bookkeeping.
 *
 * Both products mark their own with a leading dot by convention. Two exceptions
 * carry no dot at all, both measured on OpenSearch, and a name shape is the only
 * signal `_cat` gives for either. That is why the seam exposes a FLAG the provider
 * decides about rather than a filter applied here.
 *
 * The query-insights index `top_queries-2026.08.18-74305` - dateless-prefix, date,
 * and a numeric suffix - was on a stock 3.8.0 cluster with nothing indexed by hand,
 * so two of the three indices there were not the user's.
 *
 * The security plugin's audit index is the date-rolling default
 * `security-auditlog-YYYY.MM.dd` (docs.opensearch.org/latest/security/audit-logs).
 * OpenSearch 3.9.0 listed `security-auditlog-2026.10.04` as a table and as the
 * largest one (#1428). The prefix is the rule: the plugin also accepts weekly and
 * other date patterns, and a user index that does not start with it stays listed.
 */
const DOT_PREFIXED = /^\./;
const OPENSEARCH_QUERY_INSIGHTS = /^top_queries-\d{4}\.\d{2}\.\d{2}-\d+$/;
const OPENSEARCH_SECURITY_AUDITLOG = /^security-auditlog-/;

// ============================================================================
// The dialect table: everything the two products disagree about
// ============================================================================

/**
 * One product's wire dialect.
 *
 * Every field here is something that was MEASURED to differ. Anything the two
 * agree on is a module constant above, so this table stays a list of real
 * disagreements rather than a duplicated configuration of the whole protocol.
 */
interface SearchDialectSpec {
  /** How the product spells its own name in a message the user reads. */
  readonly label: string;
  /** The SQL endpoint, and the query string it needs (empty when it needs none). */
  readonly sqlPath: string;
  readonly sqlQuery: string;
  /** Whether SQL should tolerate multi-valued fields. Elasticsearch supports this request option. */
  readonly fieldMultiValueLeniency: boolean;
  /** The success envelope's declared-columns key. */
  readonly columnsKey: string;
  /**
   * The declared-column member holding the user's alias, or null when the product
   * puts the alias in `name` itself.
   *
   * Measured 2026-08-19, `SELECT customer AS who FROM probe_orders`:
   * Elasticsearch declares `{"name":"who","type":"keyword"}` - the alias IS the
   * name - while OpenSearch declares `{"name":"customer","alias":"who",...}`. So
   * reading `name` alone labels the same statement's column `who` on one product
   * and `customer` on the other, which is a wrong label rather than a missing one.
   */
  readonly aliasKey: string | null;
  /** The success envelope's positional-rows key. */
  readonly rowsKey: string;
  /** The matching-document count key, or null when the product sends none. */
  readonly totalKey: string | null;
  /** The error member holding text specific to this failure, if any. */
  readonly detailKey: string | null;
  /**
   * Whether this product accepts `Authorization: ApiKey base64(id:secret)` (#708).
   *
   * `true` for Elasticsearch on the strength of its own published REST auth docs
   * (elastic.co/docs/deploy-manage/api-keys/elasticsearch-api-keys) - a wire contract
   * the product states about itself, not a claim this file measured against a live
   * cluster the way a response envelope is. `false` for OpenSearch because nothing
   * here has measured whether its security plugin accepts the same scheme, and a
   * silent guess is not this file's convention. The constructor reads this flag rather
   * than `this.dialect`, per the header's rule.
   */
  readonly supportsApiKeyAuth: boolean;
  /** Fault name -> category, exact match. Only measured names appear. */
  readonly faults: Readonly<Record<string, SearchErrorCategory>>;
  /**
   * A last-resort shape rule for fault names this product generates from a
   * grammar, or null when it needs none.
   */
  readonly syntaxTypePattern: RegExp | null;
  /**
   * Whether a bounded statement asks for its page size (`fetch_size`), one row past the row bound.
   *
   * Elasticsearch 9.1.4: true, and its aggregations page by it. OpenSearch 3.8.0: false. With a page size, a
   * `GROUP BY` either fails ("invalid value operation on MISSING_VALUE", `IllegalStateException`) or is answered by the
   * plugin's older engine, which cuts it at 200 rows with no cursor and no sign of the cut (measured:
   * `SELECT COUNT(*) FROM probe_buckets GROUP BY k` over 1,500 groups answered 200 rows); without one, both answer
   * whole, and a plain `SELECT` past `plugins.query.size_limit` answers that many rows and a cursor, which is followed.
   */
  readonly boundedFetchSize: boolean;
  /** The DELETE the SQL plugin holds behind a cluster setting, or null where the grammar holds none. */
  readonly sqlDelete: SqlDeleteSwitch | null;
  /**
   * The cluster setting that caps how many rows the SQL plugin answers, or null where none is declared.
   *
   * OpenSearch: `plugins.query.size_limit`, 10000 by default. Measured on 3.8.0 with it at 1000: a 1,500-row
   * `SELECT k FROM probe_buckets` answers 1,000 rows and a cursor whose next page holds no row, and a 1,500-group
   * `GROUP BY` answers 1,000 rows and no cursor, so the cut carries no sign at all.
   */
  readonly sqlResultLimit: string | null;
  /**
   * The restricted system index patterns and names the login check asks about, or null where none are asked and no
   * login is checked. Asked about `read` with `allow_restricted_indices`, a pattern or name answers true only when the
   * login's roles reach every index it matches, whatever grants them: `*` answers true only for a login that reads
   * every index, a pattern for one that reads all of that family, and a name for one that reads that index. So the
   * check asks the families' patterns, which a role granting a family by any wider pattern answers, and the names
   * below, which a role granting one of those indices by any pattern answers. A restricted index this list does not
   * name is not asked about, and no list names them all: Kibana's indices carry Kibana's release, not the server's, so
   * a role granting `.kibana_9.1.0_001` by its name answers false to every ask (measured on 9.1.4). The listing of the
   * login's privileges is what reads such a grant, for every login it lists.
   *
   * Elasticsearch: each pattern and name below was answered false to a user whose role reads `*` without
   * `allow_restricted_indices` and true to the superuser (measured on 9.1.4, 2026-11-01), so each is restricted, or
   * holds restricted indices, on the release line the agent profile admits. A role reading `*` with these patterns
   * granted with `allow_restricted_indices` answered true on `.*`, so together the patterns match every restricted
   * index of 9.1.4. OpenSearch: null; the check is Elasticsearch's endpoint, never measured on OpenSearch's security
   * plugin.
   */
  readonly restrictedIndices: RestrictedIndices | null;
  /**
   * The index families the plugins bundled with the product write their own records into under a name with no leading
   * dot, on an index the server marks neither hidden nor system: each a name, or a prefix where it ends in `*`. The
   * server's own index resolution ({@link SearchHttpTransport.resolveTargets}) marks an index in one a system index, so
   * the agent statement check, which refuses a system index, refuses it on the concrete name the server resolves a
   * name, a wildcard, a comma list or an alias to.
   *
   * Elasticsearch: none; 9.1.4 marks its own system indices in the resolution.
   *
   * OpenSearch: measured on 3.8.0 (2026-11-02), single nodes with security off and on and the bundled plugins, after
   * searches, SQL statements and a failed sign-in, and after each plugin below was driven through its own REST API.
   * Every other index those plugins created was named with a leading dot. The resolution marks none of these:
   *
   *  - `top_queries-*`: the query insights plugin's local exporter, one index a day (`top_queries-2026.11.02-89252`),
   *    holding the search requests the node served, other users' among them;
   *  - `security-auditlog-*`: the security plugin's audit log in its default index (`security-auditlog-2026.11.02`),
   *    with security on: users' names, client addresses and the privileges they were refused;
   *  - `ubi_queries` and `ubi_events`: the user behavior insights plugin's stores, made by its initialize call;
   *  - `search-relevance-*`: the search relevance plugin's query sets, search configurations, judgments and
   *    experiments (`search-relevance-queryset` and `search-relevance-search-config` measured, the rest named in it);
   *  - `opensearch-forecast-*` and `opensearch-ad-plugin-*`: the anomaly detection plugin's forecast results
   *    (`opensearch-forecast-results-history-2026.11.02-1`, behind the alias `opensearch-forecast-results`) and its
   *    insights (`opensearch-ad-plugin-insights-history-2026.11.02-1`), and the custom result indices it requires
   *    under each prefix.
   *
   * A user index named into one of these families is refused with them.
   */
  readonly pluginIndexFamilies: readonly string[];
  /**
   * The query string of the field capabilities request that resolves a SQL table the way the product's SQL endpoint
   * does, which the agent statement check asks for the concrete indices a statement reads.
   *
   * Elasticsearch: 9.1.4's SQL resolver (`IndexResolver.FIELD_CAPS_INDICES_OPTIONS`) skips a name it cannot find
   * (`ignore_unavailable`), allows an expression that matches nothing (`allow_no_indices`) and expands wildcards to open
   * indices that are not hidden (`expand_wildcards=open`), resolving an alias to the indices behind it and a data stream
   * to its backing indices. Measured on 2026-11-01 over 25 expressions (names, wildcards, comma lists, exclusions,
   * aliases over hidden, visible, mixed and closed indices, hidden aliases, data streams, hidden data streams and an
   * alias over a data stream), with security off and as a role reading one index family with it on: the indices this
   * request answers are the indices whose columns `SYS COLUMNS` lists and whose rows `SELECT COUNT(*)` counts, wherever
   * the statement answered. `fields=_index` answers the same indices as the resolver's own `fields=*` (measured on each
   * expression), and every index maps `_index`, so the answer stays one name per index. Two of the resolver's options
   * are not sent: it admits a closed index, which this answer leaves out and no statement reads (each answered 403,
   * index closed, measured), and it leaves out a throttled index, which this answer keeps, since the parameter for it
   * is deprecated on 9.1.4 (measured) and keeping one only adds an index to what the check asks about.
   *
   * OpenSearch: the same request. 3.8.0's SQL plugin resolves a table through the index mappings, read with the
   * default index options (open indices that are not hidden, an alias to the indices behind it, a data stream to its
   * backing indices), and this request answered the same indices as `GET /<expression>/_mapping` over names,
   * wildcards, comma lists, aliases over hidden and visible indices, a hidden alias and a data stream, with security
   * off and as a role reading one index family with it on (measured 2026-11-02); `SELECT` read the rows of exactly
   * those indices wherever it answered.
   */
  readonly sqlTableResolution: string;
  /**
   * Whether the login check probes what the login may do: the security plugin's own answer to whether it administers
   * the plugin, and a document delete by query and an index close on a fresh name no index holds, each refused by the
   * plugin's permission check for a login that may not. Elasticsearch: false, its login check reads the privilege
   * endpoints instead. OpenSearch: true (measured on 3.8.0, see {@link PERMISSIONS_INFO_PATH} and {@link CLOSE_SUFFIX}).
   */
  readonly loginProbes: boolean;
}

/** The restricted system indices a login check asks about: family patterns, names, and names that carry the release. */
interface RestrictedIndices {
  readonly patterns: readonly string[];
  readonly names: readonly string[];
  /** Names that carry the server's release, written with {@link VERSION_SLOT} where the version the open read goes. */
  readonly versionedNames: readonly string[];
}

/**
 * A DELETE in a product's SQL grammar that a cluster setting turns on, and how the plugin answers it while it is off.
 */
interface SqlDeleteSwitch {
  /** The cluster setting, by its dotted name. */
  readonly setting: string;
  /** Each measured refusal of a DELETE while it is off: the fault name, and the exact detail for the statement sent. */
  readonly refusals: readonly { readonly type: string; readonly details: (statement: string) => string }[];
}

/**
 * The whole product difference, as data.
 *
 * Elasticsearch's `format=json` is not cosmetic: without it the endpoint answers
 * its own tabular text format, which has no column types in it at all. OpenSearch
 * needs no parameter - its default (`jdbc`) IS the `schema`/`datarows` envelope
 * parsed below (measured).
 */
const DIALECTS: Readonly<Record<SearchDialectId, SearchDialectSpec>> = Object.freeze({
  elasticsearch: {
    label: "Elasticsearch",
    sqlPath: "/_sql",
    sqlQuery: "format=json",
    fieldMultiValueLeniency: true,
    supportsApiKeyAuth: true,
    columnsKey: "columns",
    // Elasticsearch folds the alias into `name`, so there is no separate member.
    aliasKey: null,
    rowsKey: "rows",
    // Measured: no `total` and no `size` anywhere in a successful answer, which is
    // why the seam makes `totalHits` nullable rather than defaulting it.
    totalKey: null,
    detailKey: null,
    /**
     * Measured, one probe per row:
     * - `SELEKT 1` and `INSERT INTO ...` -> `parsing_exception`. Both are the same
     *   fault to this engine: its grammar has no INSERT, so a rejected mutation is
     *   reported as "mismatched input 'INSERT' expecting {..., 'SELECT', ...}",
     *   indistinguishable from a typo. Calling that `syntax` reports what the
     *   engine actually said; calling it `unsupported` would be our inference.
     * - `SELECT * FROM nope_missing` and `SELECT nosuchfield FROM probe_orders` and
     *   `SELECT sillyfunc(1)` -> `verification_exception` ("Unknown index [...]",
     *   "Unknown column [...]", "Unknown function [...]"): the statement parsed and
     *   named something absent, which is `unknown-object` in all three cases.
     * - `GET /nope_missing/_mapping` -> `index_not_found_exception`, HTTP 404. Same
     *   category, different endpoint, which is why introspection needs it here.
     * - `SELECT 1/0` -> `arithmetic_exception` at HTTP **500**. Reached, understood
     *   and refused: `engine`, and emphatically not a transport fault.
     */
    faults: {
      parsing_exception: "syntax",
      verification_exception: "unknown-object",
      index_not_found_exception: "unknown-object",
      arithmetic_exception: "engine",
    },
    // Not needed: every grammar rejection measured here is `parsing_exception`.
    syntaxTypePattern: null,
    boundedFetchSize: true,
    // The grammar has no DELETE at all: every one sent raw is a `parsing_exception` (9.1.4).
    sqlDelete: null,
    sqlResultLimit: null,
    restrictedIndices: Object.freeze({
      patterns: Object.freeze([
        ".security*",
        ".kibana*",
        ".fleet-*",
        ".ml-config*",
        ".ml-meta*",
        ".ml-inference-*",
        ".transform-internal-*",
        ".tasks*",
        ".async-search*",
        ".watches*",
        ".triggered_watches*",
        ".snapshot-blob-cache*",
        ".geoip_databases*",
        ".apm-agent-configuration*",
        ".apm-custom-link*",
        ".synonyms*",
        ".search-app*",
        ".logstash*",
        ".inference*",
        ".secrets-inference*",
        ".connector-secrets*",
        ".query-rules*",
        ".enrich-*",
        ".reporting-*",
        ".ds-*",
        ".fs-*",
        ".migrated-*",
      ]),
      names: Object.freeze([
        ".security-7",
        ".security-tokens-7",
        ".security-profile-8",
        ".async-search",
        ".tasks",
        ".fleet-secrets",
        ".fleet-agents-7",
        ".fleet-policies-7",
        ".fleet-actions-7",
        ".fleet-enrollment-api-keys-7",
        ".fleet-artifacts-7",
        ".fleet-servers-7",
        ".fleet-policies-leader-7",
        ".connector-secrets",
        ".secrets-inference",
        ".inference",
        ".ml-config",
        ".ml-meta",
        ".ml-inference-000005",
        ".transform-internal-007",
        ".watches",
        ".triggered_watches",
        ".geoip_databases",
        ".logstash",
        ".synonyms-2",
        ".snapshot-blob-cache",
        ".apm-agent-configuration",
        ".apm-custom-link",
        ".query-rules",
        ".search-app",
        ".kibana_security_session_1",
      ]),
      versionedNames: Object.freeze([
        `.kibana_${VERSION_SLOT}_001`,
        `.kibana_task_manager_${VERSION_SLOT}_001`,
        `.kibana_analytics_${VERSION_SLOT}_001`,
        `.kibana_ingest_${VERSION_SLOT}_001`,
        `.kibana_security_solution_${VERSION_SLOT}_001`,
        `.kibana_alerting_cases_${VERSION_SLOT}_001`,
        `.kibana_usage_counters_${VERSION_SLOT}_001`,
      ]),
    }),
    pluginIndexFamilies: Object.freeze([]),
    sqlTableResolution: "fields=_index&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open",
    loginProbes: false,
  },
  opensearch: {
    label: "OpenSearch",
    sqlPath: "/_plugins/_sql",
    sqlQuery: "",
    fieldMultiValueLeniency: false,
    supportsApiKeyAuth: false,
    columnsKey: "schema",
    aliasKey: "alias",
    rowsKey: "datarows",
    totalKey: "total",
    detailKey: ERROR_FIELDS.DETAILS,
    /**
     * Measured, one probe per row. The names are Java classes, so the table is
     * doing real work: nothing about `EOFParserException` reads as "syntax" to
     * anything but this table.
     * - `SELEKT 1`, `INSERT INTO ...` and `DELETE FROM probe_orders WHERE id = 99`
     *   -> `SQLFeatureNotSupportedException`, "Query must start with SELECT,
     *   DELETE, SHOW or DESCRIBE: ...". Note the ASYMMETRY this creates with
     *   Elasticsearch, which is not papered over: a mistyped leading keyword is
     *   `syntax` there and `unsupported` here, because that is what each engine
     *   claims about it. DELETE lands here on 3.8.0, whatever is attempted;
     *   see `sqlDelete` below for the setting older releases hold it behind.
     * - `SELECT * FROM nope_missing` -> `IndexNotFoundException`, HTTP 404.
     * - `GET /nope_missing/_mapping` -> `index_not_found_exception`, HTTP 404, in
     *   snake_case. Measured, and worth stating plainly: OpenSearch's SQL PLUGIN
     *   reports Java class names while its CORE REST layer keeps Elasticsearch's
     *   lineage and its snake_case names, so one product speaks both vocabularies
     *   depending on which endpoint answered. A live probe of `mapping()` is what
     *   caught this - the SQL fixtures alone would have left a missing index
     *   reported as an engine fault by introspection.
     * - `SELECT nosuchfield ...` -> `SemanticCheckException`, "can't resolve
     *   Symbol(namespace=FIELD_NAME, name=nosuchfield) in type env".
     * - `SELECT FROM probe_orders` -> `ParserException`; `SELECT * FROM x WHERE`
     *   -> `EOFParserException`; `... LIMIT abc` -> `NumberFormatException`. All
     *   three are the parser refusing text.
     * - `SELECT 1 AS c, 2 AS c` -> `IllegalArgumentException`, "Multiple entries
     *   with same key". `SELECT sillyfunc(1)` -> `NullPointerException` (a genuine
     *   engine-side NPE inside the parser). Neither is classifiable beyond
     *   "refused", so both land in `engine` by omission rather than by a guess.
     */
    faults: {
      SQLFeatureNotSupportedException: "unsupported",
      IndexNotFoundException: "unknown-object",
      index_not_found_exception: "unknown-object",
      SemanticCheckException: "unknown-object",
      NumberFormatException: "syntax",
    },
    /**
     * `ParserException` and `EOFParserException` were both measured; the shared
     * suffix is this product's own naming for parser faults, and matching it means
     * a third one (its grammar has several) is classified correctly the first time
     * a user hits it rather than reported as an engine fault.
     */
    syntaxTypePattern: /ParserException$/,
    boundedFetchSize: false,
    /**
     * Measured with `DELETE FROM` a name no index holds, on stock nodes (tests/fixtures/opensearch/):
     * - 3.8.0: `SQLFeatureNotSupportedException`, "Query must start with SELECT, DELETE, SHOW or DESCRIBE:
     *   <statement>", the same answer INSERT gets. Its dispatcher has no DELETE branch left, and the setting is not
     *   recognized (`settings_exception`), so this is the answer whatever is attempted.
     * - 2.19.4 with the setting off (its default): `SQLFeatureDisabledException`, the sentence below. With it on, the
     *   same DELETE answers HTTP 200 with an `IndexNotFoundException` body, and a DELETE on a real index deletes.
     */
    sqlResultLimit: "plugins.query.size_limit",
    restrictedIndices: null,
    pluginIndexFamilies: Object.freeze([
      "top_queries-*",
      "security-auditlog-*",
      "ubi_queries",
      "ubi_events",
      "search-relevance-*",
      "opensearch-forecast-*",
      "opensearch-ad-plugin-*",
    ]),
    sqlTableResolution: "fields=_index&ignore_unavailable=true&allow_no_indices=true&expand_wildcards=open",
    loginProbes: true,
    sqlDelete: {
      setting: "plugins.sql.delete.enabled",
      refusals: [
        {
          type: "SQLFeatureNotSupportedException",
          details: (statement: string) => `Query must start with SELECT, DELETE, SHOW or DESCRIBE: ${statement}`,
        },
        {
          type: "SQLFeatureDisabledException",
          details: () =>
            "DELETE clause is disabled by default and will be deprecated. Using the plugins.sql.delete.enabled setting to enable it",
        },
      ],
    },
  },
});

// ============================================================================
// Pure helpers
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * `parseJson` for a body that carries row VALUES: the SQL answer and each of its
 * cursor pages.
 *
 * Both products send a `long` and an `unsigned_long` as UNQUOTED JSON numbers, and
 * measured on Elasticsearch 9.5.3 and OpenSearch 3.9.0 a plain parse showed
 * 9223372036854775807 as 9223372036854776000 and 9007199254740993 as
 * 9007199254740992, in the grid and in every export, with no error. Quoted first,
 * such a value arrives as its exact digits, the way Druid's and Trino's transports
 * hand one over; a value in the safe range stays a number.
 *
 * Only the row bodies: an object definition is shown as re-serialised JSON
 * (D61), where turning a number into a string would change what the text says.
 */
function parseRowsJson(text: string): unknown {
  return parseJson(quoteUnsafeIntegers(text));
}

/** A field the payload reported as usable text, or null when it reported none. */
function textField(source: Record<string, unknown>, field: string): string | null {
  const value = source[field];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * A number the payload reported, or null when it reported nothing usable.
 *
 * String input is the NORMAL case, not a fallback: `_cat` quotes every number it
 * sends, even under `bytes=b` (measured, `"pri.store.size":"5913"`). A closed index
 * sends JSON `null` for the same fields, and `Number(null)` is 0, so the null and
 * empty-string cases are rejected explicitly - reporting a closed index as holding
 * zero bytes would be a claim the server never made.
 */
function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A count the payload sent as a real number, or 0 when it sent nothing usable. */
function toCount(value: unknown): number {
  return toNumberOrNull(value) ?? 0;
}

// ============================================================================
// The result envelope
// ============================================================================

/** What an answer that described no columns can honestly say about them. */
const UNDESCRIBED = Object.freeze({ fieldNames: null, columnTypes: null });

/** One declared column, as both products spell it inside their own columns key. */
interface DeclaredColumn {
  name?: unknown;
  type?: unknown;
}

/**
 * Declared order and types, or nulls when the envelope described neither.
 *
 * The types are copied verbatim because they are MAPPING types, not SQL types
 * (measured: `SELECT customer, total FROM probe_orders` declares `keyword` and
 * `double` on both products, and `SELECT note` declares `text`). That is the same
 * vocabulary `mapping()` reports, which is what keeps the grid and the schema tree
 * speaking one language.
 */
function describeColumns(
  spec: SearchDialectSpec,
  envelope: Record<string, unknown>,
): Pick<SearchQueryResult, "fieldNames" | "columnTypes"> {
  const declared = envelope[spec.columnsKey];
  if (!Array.isArray(declared)) return UNDESCRIBED;

  const columns = declared as DeclaredColumn[];
  // The alias is what the user typed and therefore what the grid must show. Only
  // OpenSearch keeps it separate from `name`; see `aliasKey` for the measurement.
  //
  // Measured on Elasticsearch: `SELECT 1 AS c, 2 AS c, 3 AS c` answers HTTP 200 with
  // three columns all named `c` and the row `[1,2,3]`. A `SearchRow` is a record, so
  // without unique names the second and third values would vanish BEFORE the seam,
  // and `columnTypes` would silently describe only the last of them. On OpenSearch
  // the same statement is refused with `IllegalArgumentException`, "Multiple entries
  // with same key: c=3 and c=2", which is a difference between the engines, not a
  // reason to make the transport branch.
  //
  // A declared name that is not text would reach the grid as its stringification
  // ("[object Object]"), a label the engine never sent, so it is refused; an absent
  // one is an unnamed column. An alias that is present but not text is refused too:
  // passing over it for `name` would show the name the user aliased away.
  const fieldNames = uniqueFieldNames(
    columns.map((column) => {
      const alias = spec.aliasKey === null ? undefined : (column as Record<string, unknown>)[spec.aliasKey];
      if (typeof alias === "string" && alias.length > 0) return alias;
      if (alias !== undefined && alias !== null && typeof alias !== "string") {
        throw new SearchTransportError(
          "engine",
          `${spec.label} declared a column whose alias is not text, so the result cannot be read`,
        );
      }
      const name = column.name ?? "";
      if (typeof name !== "string") {
        throw new SearchTransportError(
          "engine",
          `${spec.label} declared a column whose name is not text, so the result cannot be read`,
        );
      }
      return name;
    }),
  );

  return {
    fieldNames,
    // A column whose declaration carried no type name is left OUT rather than
    // given a placeholder: an invented type would be indistinguishable from one
    // the engine sent.
    columnTypes: Object.fromEntries(
      fieldNames.flatMap((name, index) => {
        const type = columns[index]?.type;
        return typeof type === "string" ? [[name, type]] : [];
      }),
    ),
  };
}

/**
 * One positional row, rebuilt as the record the seam promises.
 *
 * A row whose value count differs from its declaration is measured never to
 * happen, and it cannot be read by position: padding it would invent nulls and
 * cutting it would drop values, both silently. So it is refused.
 */
function toRow(spec: SearchDialectSpec, fieldNames: readonly string[], row: unknown): SearchRow {
  if (!Array.isArray(row) || row.length !== fieldNames.length) {
    const count = Array.isArray(row) ? row.length : 0;
    throw new SearchTransportError(
      "engine",
      `${spec.label} answered a row with ${count} values for ${fieldNames.length} columns, so the result cannot be read`,
    );
  }
  const values = row as unknown[];

  return Object.fromEntries(fieldNames.map((name, column) => [name, values[column]]));
}

/**
 * The rows and their description.
 *
 * A body that describes no columns yields no rows either, and says so with nulls -
 * measured, both products answer every accepted statement with a full declaration
 * (`SELECT * FROM probe_orders WHERE 1 = 0` still declares its columns), so an
 * undescribed body means something between here and the engine rewrote it. Saying
 * "no columns" is honest; fabricating names from the first row would not be, and
 * the seam's note about an all-null first row is exactly that argument.
 */
/**
 * Rebuild a later page's rows against page one's column declaration.
 *
 * Measured: a second page carries its rows and NO column declaration at all, so
 * there is nothing on it to derive names from. The names therefore have to come
 * from the caller, which is also the only way the seam's "these names are exactly
 * the key set of every row" invariant can hold across pages.
 */
function rebuildRows(
  spec: SearchDialectSpec,
  envelope: Record<string, unknown>,
  fieldNames: readonly string[] | null,
): SearchRow[] {
  const rows = envelope[spec.rowsKey];
  if (fieldNames === null || !Array.isArray(rows)) return [];

  return (rows as unknown[]).map((row) => toRow(spec, fieldNames, row));
}

function toQueryResult(spec: SearchDialectSpec, envelope: Record<string, unknown>): SearchQueryResult {
  const described = describeColumns(spec, envelope);
  const rows = envelope[spec.rowsKey];

  return {
    rows:
      described.fieldNames === null || !Array.isArray(rows)
        ? []
        : (rows as unknown[]).map((row) => toRow(spec, described.fieldNames as string[], row)),
    ...described,
    // Null on Elasticsearch by construction (`totalKey` is null): the product
    // sends no count, and the seam requires "unknown" rather than zero.
    totalHits: spec.totalKey === null ? null : toNumberOrNull(envelope[spec.totalKey]),
  };
}

// ============================================================================
// Failures
// ============================================================================

/** Text that describes the failure without naming the endpoint that reported it. */
function faultMessage(spec: SearchDialectSpec, error: Record<string, unknown>): string | null {
  const detail = spec.detailKey === null ? null : textField(error, spec.detailKey);
  const reason = textField(error, ERROR_FIELDS.REASON);

  // The detail comes first because on OpenSearch the reason is a constant banner
  // ("Invalid SQL query") that identifies nothing; on Elasticsearch there is no
  // detail and the reason is the good text ("line 1:15: Unknown index [...]").
  if (detail === null) return reason;

  const trimmed = detail.replace(OPENSEARCH_DETAILS_FOOTER, "").trim();
  return trimmed === "" ? reason : trimmed;
}

/**
 * The category the body describes.
 *
 * Nothing here reads the HTTP status: see the header for the two measured
 * directions in which it lies. An unrecognised fault name becomes `engine`
 * ("reached, understood, and refused") rather than a guess, because the honest
 * report for a name this table has never seen is that the engine refused the
 * statement - not a claim about why.
 */
function categorize(spec: SearchDialectSpec, engineType: string | null): SearchErrorCategory {
  if (engineType === null) return "engine";
  if (engineType in spec.faults) return spec.faults[engineType] as SearchErrorCategory;

  return spec.syntaxTypePattern?.test(engineType) ? "syntax" : "engine";
}

/** A fault name that is about who is asking rather than about what was asked. */
const SECURITY_FAULT_TYPE = /security|authenticat|authoriz|permission|access|credential|forbidden/i;

/**
 * Whether an `error` envelope names an engine fault that is NOT a security one (#1413).
 *
 * Elasticsearch spells a security refusal `security_exception` on both 401 and 403, and
 * reuses 403 for faults that have nothing to do with credentials. Measured on 9.5.3: a SQL
 * read of a closed index answers HTTP 403 with `cluster_block_exception`, "index
 * [closed_idx] blocked by: [FORBIDDEN/4/index closed];". Only an envelope that is an object
 * naming its type can say so; anything less leaves the status as the evidence.
 */
function namesNonSecurityFault(envelope: unknown): boolean {
  const engineType = textField(asRecord(envelope) ?? {}, ERROR_FIELDS.TYPE);
  return engineType !== null && !SECURITY_FAULT_TYPE.test(engineType);
}

/**
 * The failure a non-OK response describes.
 *
 * Three shapes, all measured, in the order they have to be tested:
 *
 * 1. HTTP 401/403 - `auth`, unless the body is an engine fault whose type is not a
 *    security one. A 401/403 with no body, a text body, a string `error` or a
 *    `security_exception` stays `auth`, decided on the status, which HTTP fixes. A
 *    403 carrying `cluster_block_exception` is the closed-index refusal (measured on
 *    Elasticsearch 9.5.3, #1413) and goes on to shape 3 with the engine's reason,
 *    because telling that user their credentials were refused sends them the wrong way.
 * 2. `error` as a STRING - `unreachable`. Measured only from requests that never
 *    reached the SQL engine at all: the wrong product's endpoint path (ES, HTTP
 *    400, "no handler found for uri [/_plugins/_sql]"), the wrong HTTP method
 *    (OpenSearch, HTTP 405) and a missing content type (both, HTTP 406). "The SQL
 *    plugin is not installed" is the seam's own wording for that category, and it
 *    is the same wire evidence.
 * 3. `error` as an OBJECT - the engine's own fault, classified by name.
 *
 * A body none of the three fits degrades to `engine` naming the status, because at
 * that point the status is the only thing that was actually observed.
 */
function responseFailure(spec: SearchDialectSpec, status: number, text: string): SearchTransportError {
  const fallback = `${spec.label} rejected the request with HTTP ${status}`;
  const envelope = asRecord(parseJson(text))?.[ERROR_FIELDS.ENVELOPE];
  if ((status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN) && !namesNonSecurityFault(envelope)) {
    return new SearchTransportError("auth", `${spec.label} refused the credentials (HTTP ${status})`);
  }

  if (typeof envelope === "string") {
    return new SearchTransportError(
      "unreachable",
      `${spec.label} did not route the request to its SQL endpoint: ${envelope}`,
    );
  }

  const error = asRecord(envelope);
  if (error === null) return new SearchTransportError("engine", fallback);

  const engineType = textField(error, ERROR_FIELDS.TYPE);
  // The engine's own wording is carried through verbatim: it is the only text that
  // tells the user WHICH part of their statement is wrong, and rewriting it would
  // throw away "line 1:15: Unknown index [nope_missing]".
  return new SearchTransportError(
    categorize(spec, engineType),
    faultMessage(spec, error) ?? fallback,
    engineType ?? undefined,
  );
}

/** A statement whose cursor outlived {@link MAX_PAGES}: refused, after the cursor was closed. */
function tooManyPages(spec: SearchDialectSpec): SearchTransportError {
  return new SearchTransportError(
    "engine",
    `${spec.label} returned more result pages than this connection will follow (${MAX_PAGES}). ` +
      `Narrow the statement - add a LIMIT or a tighter WHERE - so the result fits.`,
  );
}

/** The bound the rows read so far are past, rows first, or null while they are inside both. */
function outsideBounds(rows: number, bytes: number, bounds: SearchQueryBounds): SearchBoundsError | null {
  if (rows > bounds.maxRows) return new SearchBoundsError("row", rows, bounds.maxRows);
  if (bytes > bounds.maxBytes) return new SearchBoundsError("byte", bytes, bounds.maxBytes);
  return null;
}

/** How much of a body may be read before it is abandoned, and the byte bound a refusal of it names. */
interface BodyCap {
  readonly cap: number;
  readonly allowed: number;
}

/**
 * An answer past the byte cap its request named: the SDK destroyed the socket the moment the count passed the cap, so
 * the rest of the answer was never pulled into memory. A bounded statement's page reads it as the byte bound it went
 * past (`SearchHttpTransport.request`); any other request is refused with it as it is.
 */
class SearchAnswerTooLargeError extends SearchTransportError {
  constructor(message: string) {
    super("engine", message);
    this.name = "SearchAnswerTooLargeError";
  }
}

function ownCode(value: unknown): unknown {
  return typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
}

/** Whether what the runtime raised, or the error it wraps, is a certificate that does not name the host checked. */
function isCertificateNameMismatch(cause: unknown): boolean {
  const wrapped = typeof cause === "object" && cause !== null ? (cause as { cause?: unknown }).cause : undefined;
  return ownCode(cause) === CERTIFICATE_NAME_MISMATCH || ownCode(wrapped) === CERTIFICATE_NAME_MISMATCH;
}

/**
 * The SDK request's refusals and failures, built as this seam's own errors, in the legacy provider's words:
 *
 * - a refused option or request (a host, a port or a path that is not one) is a `SearchConfigError`, before any socket;
 * - a deadline is `timeout` and a cancel `cancelled`, told apart by the signal's reason (an `AbortSignal.timeout()`
 *   fired, or anything else), each naming the product;
 * - an answer past its byte cap is a `SearchAnswerTooLargeError`;
 * - a refused redirect is `unreachable`, the SDK's sentence alone, naming the status and only the target's origin;
 * - through an SSH tunnel, a certificate that does not name the far end is `unreachable`, naming that far end and only
 *   it, as the legacy provider's `TunnelCertificateNameError` did;
 * - any other TLS or network failure read from what the runtime raised is `unreachable`, worded by
 *   `describeFetchFailure` over that error; a body the server cut short and a refused encoding carry the SDK's
 *   sentence.
 *
 * A refusal of the egress lookup never reaches this factory: the SDK raises it as the lookup raised it.
 */
function searchFailures(spec: SearchDialectSpec, originUrl: string, tunnelFarEnd: string | null): TransportFailures {
  const unreachable = (detail: string) =>
    new SearchTransportError("unreachable", `${spec.label} could not be reached: ${detail}`);
  return {
    refusal: (message) => new SearchConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      switch (kind) {
        case "timeout":
          return new SearchTransportError(
            "timeout",
            `The ${spec.label} request ran past its deadline and was abandoned`,
          );
        case "aborted":
          return new SearchTransportError("cancelled", `The ${spec.label} request was cancelled`);
        case "too-large":
          return new SearchAnswerTooLargeError(`${spec.label} answered more than this request reads: ${message}`);
        case "redirect":
          return new SearchTransportError("unreachable", message);
        case "tls":
        case "network":
          if (kind === "tls" && tunnelFarEnd !== null && isCertificateNameMismatch(detail?.cause)) {
            return unreachable(
              `the server's certificate does not name ${tunnelFarEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`,
            );
          }
          return detail?.cause !== undefined && detail.truncated !== true
            ? unreachable(describeFetchFailure(detail.cause, originUrl))
            : unreachable(message);
        case "encoding":
        case "unreachable":
          return unreachable(message);
      }
    },
    unreachable: (endpoint, waitedMs) => unreachable(`${endpoint} could not be reached within ${waitedMs}ms`),
  };
}

/**
 * The size of one row as the byte bound measures it: the UTF-8 length of its JSON, as `measureResultBytes` counts a
 * row. A row here is parsed from JSON with every unsafe integer quoted first, so it holds no value JSON cannot write.
 */
function rowBytes(row: SearchRow): number {
  return Buffer.byteLength(JSON.stringify(row));
}

/** Builds the transport's text transport: the SDK's `createTextTransport`, or a test's recording stand-in. */
export type TextTransportFactory = (options: TextTransportOptions) => TextTransport;

/**
 * Whether a body is a failure envelope rather than a payload.
 *
 * The one signal that separates an empty set from a refusal when the two answer the
 * same HTTP status. Both products spell a failure as a member called `error` - an
 * OBJECT for an engine fault, a STRING for a request that never reached the handler -
 * and neither puts that member on a payload, so its PRESENCE is the discriminator and
 * its type is what {@link responseFailure} then reads.
 *
 * `Object.hasOwn` and never `in`: `in` walks the prototype chain, and a body is a
 * parsed JSON object whose prototype carries members of its own.
 */
function carriesFailureEnvelope(text: string): boolean {
  const body = asRecord(parseJson(text));
  return body !== null && Object.hasOwn(body, ERROR_FIELDS.ENVELOPE);
}

/** Whether a body that came with an absence rule's status means "there is nothing here" under that rule. */
function isAbsence(absence: AbsenceRule, text: string): boolean {
  const envelope = asRecord(parseJson(text))?.[ERROR_FIELDS.ENVELOPE];
  if (absence.stringError !== undefined) return envelope === absence.stringError;
  if (absence.objectError !== undefined) {
    const error = asRecord(envelope);
    const reason = error === null ? null : textField(error, ERROR_FIELDS.REASON);
    return (
      error?.[ERROR_FIELDS.TYPE] === absence.objectError.type &&
      reason !== null &&
      reason.startsWith(absence.objectError.reasonStart)
    );
  }
  return absence.whateverTheBodyCarries || !carriesFailureEnvelope(text);
}

/**
 * What a privilege listing grants with `allow_restricted_indices`, on this cluster from its `indices` and on remote
 * clusters from its `remote_indices`, or null when the listing is not the measured shape. A listing without
 * `remote_indices` grants no remote index, as 9.1.4 lists a login that holds none.
 */
function restrictedGrantsOf(listing: Record<string, unknown> | null): SearchRestrictedGrants | null {
  const local = restrictedNamesOf(listing?.[LISTING_FIELDS.INDICES], (_privilege, names) => names);
  const remote =
    listing !== null && Object.hasOwn(listing, LISTING_FIELDS.REMOTE_INDICES)
      ? restrictedNamesOf(listing[LISTING_FIELDS.REMOTE_INDICES], remoteNames)
      : [];
  return local === null || remote === null ? null : { local, remote };
}

/**
 * The names one list of a privilege listing grants with `allow_restricted_indices`, each once in the order listed, as
 * `written` writes an entry's names, or null when the list is not the measured shape: a list of objects, each with its
 * `names` as text and its flag a boolean, and each one `written` can read.
 */
function restrictedNamesOf(
  list: unknown,
  written: (privilege: Record<string, unknown>, names: readonly string[]) => readonly string[] | null,
): string[] | null {
  if (!Array.isArray(list)) return null;
  const granted = new Set<string>();
  for (const entry of list as unknown[]) {
    const privilege = asRecord(entry);
    const names = privilege?.[LISTING_FIELDS.NAMES];
    const restricted = privilege?.[LISTING_FIELDS.RESTRICTED];
    if (privilege === null || !isTextList(names) || typeof restricted !== "boolean") return null;
    const named = written(privilege, names);
    if (named === null) return null;
    if (restricted) for (const name of named) granted.add(name);
  }
  return [...granted];
}

/**
 * A remote index privilege's names, each written `<cluster>:<name>`, the way an index expression names a remote
 * cluster's index, for each cluster the privilege is granted in; null when its clusters are not a list of text.
 */
function remoteNames(privilege: Record<string, unknown>, names: readonly string[]): string[] | null {
  const clusters = privilege[LISTING_FIELDS.CLUSTERS];
  return isTextList(clusters) ? clusters.flatMap((cluster) => names.map((name) => `${cluster}:${name}`)) : null;
}

/** Whether a member is a list of strings, as an index's attributes and an alias's indices are. */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Whether an index name falls in one of the families: a name, or a prefix where the family ends in `*`. */
function inFamily(name: string, families: readonly string[]): boolean {
  return families.some((family) => (family.endsWith("*") ? name.startsWith(family.slice(0, -1)) : name === family));
}

/**
 * An index resolution as the seam's targets, or null when it is not the measured shape: three lists, every entry an
 * object with a name, an index's attributes and an alias's indices lists of text. An index is a system index where
 * the server marks it so, or where its name falls in one of the dialect's plugin index families
 * ({@link SearchDialectSpec.pluginIndexFamilies}).
 */
function resolvedTargets(
  answer: Record<string, unknown> | null,
  pluginIndexFamilies: readonly string[],
): SearchResolvedTargets | null {
  const indices = answer?.[RESOLVE_FIELDS.INDICES];
  const aliases = answer?.[RESOLVE_FIELDS.ALIASES];
  const dataStreams = answer?.[RESOLVE_FIELDS.DATA_STREAMS];
  if (!Array.isArray(indices) || !Array.isArray(aliases) || !Array.isArray(dataStreams)) return null;
  const read = {
    indices: [] as SearchResolvedIndex[],
    aliases: [] as SearchResolvedAlias[],
    dataStreams: [] as SearchResolvedDataStream[],
  };
  for (const entry of indices as unknown[]) {
    const index = asRecord(entry);
    const name = index === null ? null : textField(index, RESOLVE_FIELDS.NAME);
    const attributes = index?.[RESOLVE_FIELDS.ATTRIBUTES];
    if (name === null || !isTextList(attributes)) return null;
    read.indices.push({
      name,
      hidden: attributes.includes(HIDDEN_ATTRIBUTE),
      system: attributes.includes(SYSTEM_ATTRIBUTE) || inFamily(name, pluginIndexFamilies),
    });
  }
  for (const entry of aliases as unknown[]) {
    const alias = asRecord(entry);
    const name = alias === null ? null : textField(alias, RESOLVE_FIELDS.NAME);
    const behind = alias?.[RESOLVE_FIELDS.BEHIND];
    if (name === null || !isTextList(behind)) return null;
    read.aliases.push({ name, indices: behind });
  }
  for (const entry of dataStreams as unknown[]) {
    const stream = asRecord(entry);
    const name = stream === null ? null : textField(stream, RESOLVE_FIELDS.NAME);
    const backing = stream?.[RESOLVE_FIELDS.BACKING];
    if (name === null || !isTextList(backing)) return null;
    read.dataStreams.push({ name, backingIndices: backing });
  }
  return read;
}

/** A body the server announced as JSON that is not the object this file parses. */
function unreadableBody(spec: SearchDialectSpec, what: string): SearchTransportError {
  return new SearchTransportError("engine", `${spec.label} answered ${what} the client could not read`);
}

// ============================================================================
// Introspection payloads
// ============================================================================

/** One row of the `_cat/indices` listing, as measured. */
function toIndexInfo(row: Record<string, unknown>): SearchIndexInfo {
  const name = String(row[CAT_FIELDS.NAME] ?? "");

  return {
    name,
    docCount: toNumberOrNull(row[CAT_FIELDS.DOC_COUNT]),
    sizeBytes: toNumberOrNull(row[CAT_FIELDS.PRIMARY_SIZE]),
    // Copied verbatim: the seam promises the engine's own word, and both products
    // say `open` / `close` (not "closed" - measured).
    status: String(row[CAT_FIELDS.STATUS] ?? ""),
    isSystem:
      DOT_PREFIXED.test(name) || OPENSEARCH_QUERY_INSIGHTS.test(name) || OPENSEARCH_SECURITY_AUDITLOG.test(name),
  };
}

/**
 * One mapping level, flattened to dotted paths.
 *
 * The output set is specified by Elasticsearch's own `DESCRIBE`, measured on an
 * index mapping `note` (text + `keyword` multi-field) and `address.city`:
 *
 *     address        STRUCT   object
 *     address.city   VARCHAR  keyword
 *     note           VARCHAR  text
 *     note.keyword   VARCHAR  keyword
 *
 * Containers appear, leaves appear, and a multi-field appears as a CHILD - and
 * `SELECT note.keyword, address.city FROM probe_shapes` then returns both columns,
 * so the dotted child is genuinely selectable and not a display convenience. Both
 * `properties` (objects) and `fields` (multi-fields) are therefore descended, and
 * either one makes `hasSubfields` true.
 *
 * Nothing outside `properties` is read. Measured: OpenSearch's own
 * `.plugins-ml-config` mapping carries a sibling `_meta` object at the same level,
 * which is metadata about the mapping rather than a field in it.
 */
function flattenProperties(
  properties: Record<string, unknown>,
  prefix: string,
  /**
   * True while descending a `fields` object, so every path produced below it is
   * marked as a multi-field. It is inherited rather than recomputed because a
   * multi-field's own children are still multi-fields as far as SQL is concerned.
   */
  underMultiField = false,
): SearchMappingField[] {
  return Object.entries(properties).flatMap(([name, raw]) => {
    const definition = asRecord(raw);
    if (definition === null) return [];

    const path = prefix === "" ? name : `${prefix}.${name}`;
    const children = asRecord(definition[MAPPING_FIELDS.PROPERTIES]);
    const multiFields = asRecord(definition[MAPPING_FIELDS.FIELDS]);
    const declared = definition[MAPPING_FIELDS.TYPE];

    const self: SearchMappingField = {
      path,
      // A node with children and no `type` is the implicit object the engine
      // itself calls `object`; see CONTAINER_TYPE.
      type: typeof declared === "string" ? declared : CONTAINER_TYPE,
      hasSubfields: children !== null || multiFields !== null,
      isMultiField: underMultiField,
    };

    return [self].concat(
      children === null ? [] : flattenProperties(children, path, underMultiField),
      // Everything below `fields` is a multi-field, whatever it is nested in.
      multiFields === null ? [] : flattenProperties(multiFields, path, true),
    );
  });
}

// ============================================================================
// Object listings (#789)
// ============================================================================

/**
 * Whether the engine says it owns this object.
 *
 * The NAME carries the convention both products use for their own things, and
 * `_meta.managed` carries Elasticsearch's explicit marker. Both are read because
 * neither is sufficient: all 21 built-in ingest pipelines are managed and dot-free,
 * and four of the 61 built-in index templates (`.monitoring-*-mb`) are dotted and
 * unmanaged - measured 2026-09-11, and both halves are pinned by a mutation.
 *
 * The cost is the same one the index listing already pays and it is recorded rather
 * than hidden: a user CAN create a dot-prefixed alias or template (measured, adding
 * `.dot_alias` answers `acknowledged: true`), and this hides it. The provider docs say
 * so under the object-kinds section.
 */
function isEngineOwned(name: string, body: Record<string, unknown> | null): boolean {
  if (DOT_PREFIXED.test(name)) return true;
  return asRecord(body?.[META_FIELDS.META])?.[META_FIELDS.MANAGED] === true;
}

/**
 * The names in a listing keyed BY NAME, each value carrying its own definition.
 *
 * This is the ingest pipeline shape: `{"<name>":{...}}`. A missing or non-object
 * payload is an empty set rather than a throw, because the only way to reach it is a
 * body the server announced as JSON and did not fill - the callers below decide.
 */
function namedObjects(payload: Record<string, unknown>): SearchObjectInfo[] {
  return Object.entries(payload).map(([name, body]) => ({ name, isSystem: isEngineOwned(name, asRecord(body)) }));
}

/**
 * The names in a listing that is an ARRAY under one key, each entry naming itself.
 *
 * This is the index-template and data-stream shape. `nameKey` is the member that
 * entry names itself in - taken from the caller's OWN field table rather than from
 * whichever table happens to be in scope, because the two spell it the same way today
 * and a constant nothing reads is a cross-wiring nobody can mutate. `bodyKey` is where
 * the entry keeps the definition the `_meta` marker lives in, or null when the entry
 * IS the definition.
 *
 * Nothing here is DROPPED. An entry that is not an object, an entry with no readable
 * name, and a list key that is not an array are all refused, because a drop takes the
 * object out of the count and out of the listing together: the two still agree
 * (ruling 5f) while the badge is short by exactly the objects nobody can see. That is
 * ruling 5a's failure shape reached from the payload rather than from a `CASE` arm,
 * and the measured licence to refuse is that both products always send the list key
 * (`{"index_templates":[]}` / `{"data_streams":[]}` on an empty cluster, 2026-09-11)
 * and always name every entry.
 */
function listedObjects(
  spec: SearchDialectSpec,
  what: string,
  payload: Record<string, unknown>,
  listKey: string,
  nameKey: string,
  bodyKey: string | null,
): SearchObjectInfo[] {
  const entries = payload[listKey];
  if (!Array.isArray(entries)) throw unreadableBody(spec, what);

  return (entries as unknown[]).map((raw) => {
    const entry = asRecord(raw);
    const name = entry === null ? null : textField(entry, nameKey);
    if (entry === null || name === null) throw unreadableBody(spec, what);

    const body = bodyKey === null ? entry : asRecord(entry[bodyKey]);
    return { name, isSystem: isEngineOwned(name, body) };
  });
}

// ============================================================================
// Transport
// ============================================================================

export class SearchHttpTransport implements SearchTransport {
  public readonly dialect: SearchDialectId;

  private readonly spec: SearchDialectSpec;
  private readonly origin: HttpOrigin;
  /** The one text transport every request of this connection goes over, built with the connection's credential. */
  private readonly http: TextTransport;

  /**
   * `lookup` is the source of the lookup every socket dials through: the open passes its call's socket egress service,
   * `(host) => ctx.socketEgress.lookup(host)`. `createTransport` is a test's seam. The constructor opens nothing, and
   * asks the lookup source once, for the connection's host.
   *
   * @throws {SearchConfigError} For a host or port that is not one, before anything is built or sent.
   */
  constructor(
    dialect: SearchDialectId,
    endpoint: SearchEndpoint,
    lookup: LookupSource,
    createTransport: TextTransportFactory = createTextTransport,
  ) {
    this.dialect = dialect;
    this.spec = DIALECTS[dialect];
    const refusal = (message: string) => new SearchConfigError(message);
    // `ssl` is a first-class connection field and independent of the form's
    // `connectionFields`, and an explicit `disable` has to turn TLS OFF as well as
    // an explicit mode turns it on (the #264 lesson). No connection-string parsing:
    // this provider is configured by host and port, like Druid.
    const secure = endpoint.tls !== undefined && endpoint.tls.mode !== "disable";
    const host = endpoint.host ?? DEFAULT_HOST;
    this.origin = httpOrigin(secure ? "https" : "http", host, endpoint.port ?? DEFAULT_PORT, refusal);
    // Through an SSH tunnel the URL names the tunnel's local forward, so the certificate is checked against the far
    // end; directly against the connection's host. Verified always, against the runtime's trust store, as the legacy
    // provider's `fetch` verified it on every mode but `disable`.
    const farEnd = endpoint.tunnelFarEnd?.host ?? null;
    const identity = (farEnd ?? host).replace(/^\[|\]$/g, "");
    // Measured on both probe clusters, which run with security disabled: a bogus
    // `Basic` header is IGNORED (HTTP 200), so credentials are optional and sending
    // none is the normal local case. When they are configured they are for the
    // product's security plugin, whose refusal this transport reads off the status.
    //
    // The API key pair (#708) wins when both it and user/password are configured: it
    // is the scheme the issue exists because operators prefer over Basic, so a
    // connection edited to add one and never scrubbed of the other should use the one
    // that was added on purpose. A HALF-configured pair is not a shorter key - it is
    // one field left over from switching schemes - so it falls through to Basic/none
    // exactly as if it were never set, rather than sending `ApiKey base64("id:")`.
    //
    // Both halves are trimmed first: a trailing newline in either half measured as
    // HTTP 401 on a key that works once the whitespace is gone. OpenSearch is not a
    // silent drop either: core refuses an OpenSearch connection that sets either half
    // before the provider is built (`REFUSED_CONNECTION_FIELDS` in
    // src/lib/db/connection-fields.ts), so no pair reaches its transport, and the
    // dialect flag still decides that only Elasticsearch sends `ApiKey`.
    const apiKeyId = endpoint.apiKeyId?.trim() ?? "";
    const apiKeySecret = endpoint.apiKeySecret?.trim() ?? "";
    const authorization =
      this.spec.supportsApiKeyAuth && apiKeyId && apiKeySecret
        ? `ApiKey ${Buffer.from(`${apiKeyId}:${apiKeySecret}`).toString("base64")}`
        : endpoint.user
          ? `Basic ${Buffer.from(`${endpoint.user}:${endpoint.password ?? ""}`).toString("base64")}`
          : undefined;
    this.http = createTransport({
      origin: this.origin,
      tls: secure ? { rejectUnauthorized: true, identity } : null,
      maxSockets: MAX_SOCKETS,
      headers: authorization === undefined ? {} : { authorization },
      lookup,
      failures: searchFailures(this.spec, endpointUrl(this.origin, ROOT_PATH, refusal), farEnd),
    });
  }

  /** Destroys the transport's sockets: each statement is its own request, so no server-side session is held. */
  public close(): void {
    this.http.close();
  }

  /**
   * Run one SQL statement, following the engine's pages until it stops sending
   * them.
   *
   * The paging is NOT an optimisation, it is a correctness fix, and it exists
   * because an earlier version of this file asserted the opposite. Measured
   * 2026-08-19 on Elasticsearch 9.1.4: `SELECT k, COUNT(*) FROM probe_buckets
   * GROUP BY k` over an index holding 1500 distinct values answers HTTP 200 with
   * **1000 rows and a `cursor`** even though no `fetch_size` was ever requested -
   * an aggregation is paged by the engine's own default. Dropping that cursor
   * returned two thirds of the buckets and labelled the result complete, which is
   * worse than an error: a user reading a GROUP BY has no way to notice 500
   * missing groups. Following it retrieves exactly the remaining 500 and the
   * second page carries NO cursor, so the loop terminates on the engine's word.
   *
   * Two traps the loop has to respect, both measured on that same run:
   * - page two answers with rows and NO `columns` member at all, so the column
   *   declaration comes from page one and must be carried forward rather than
   *   re-read;
   * - `MAX_PAGES` bounds the loop because the terminating condition is the
   *   server's, and a seam must not offer an unbounded remote loop. Hitting it is
   *   reported rather than silently accepted - the failure mode being fixed here
   *   is precisely a truncation nobody was told about.
   *
   * On the abort the seam asks about: aborting closes the CLIENT's socket and
   * nothing else. No cancellation request is sent, because neither product's SQL
   * endpoint offers one for a RUNNING statement - measured, Elasticsearch's
   * `POST /_sql/close` exists (a bogus cursor answers HTTP 400 rather than "no
   * handler found") but it closes a paging cursor. So the cluster finishes the
   * query it was given after a cancellation, which is what the `cancelled` message
   * must not pretend otherwise about. A cursor this method is still holding when it
   * stops early is closed on the way out, because that one IS server-side state.
   */
  public async query(sql: string, signal: AbortSignal): Promise<SearchQueryResult> {
    const url = this.url(this.spec.sqlPath, this.spec.sqlQuery);

    const first = asRecord(
      await this.request(
        url,
        signal,
        JSON.stringify({
          query: sql,
          ...(this.spec.fieldMultiValueLeniency ? { field_multi_value_leniency: true } : {}),
        }),
        undefined,
        parseRowsJson,
      ),
    );
    if (first === null) throw unreadableBody(this.spec, "a SQL result");

    const result = toQueryResult(this.spec, first);
    let cursor = textField(first, CURSOR_FIELD);
    let pages = 1;

    while (cursor !== null && cursor !== "" && pages < MAX_PAGES) {
      const next = asRecord(await this.request(url, signal, JSON.stringify({ cursor }), undefined, parseRowsJson));
      if (next === null) throw unreadableBody(this.spec, "a SQL result page");

      // The column declaration is page one's; `result.fieldNames` is what the rows
      // of every later page are rebuilt against.
      result.rows.push(...rebuildRows(this.spec, next, result.fieldNames));
      cursor = textField(next, CURSOR_FIELD);
      pages += 1;
    }

    if (cursor !== null && cursor !== "") {
      // Close the cursor we are abandoning, then say so. Silence here would
      // reintroduce the exact defect this loop was written to remove.
      await this.closeCursor(cursor, signal);
      throw tooManyPages(this.spec);
    }

    return result;
  }

  /**
   * One statement whose answer must stay within `bounds`, or be refused whole.
   *
   * The page size is one row past the row bound, clamped to {@link MAX_FETCH_SIZE}, so
   * a plain `SELECT` that goes past the bound does so on its first page. A page may still
   * hold fewer rows than asked while the cursor goes on (a `HAVING` filters a page of
   * groups after the engine cut it), so the pages are followed, and every one is checked
   * against both bounds before the next is asked for. The rows' bytes are counted as
   * `measureResultBytes` would count the rows read so far: the JSON array of them.
   *
   * The cursor matters here more than in {@link query}: asking for a page size opens a
   * search context on the cluster that only reading to the end, closing the cursor or the
   * keep-alive expiring releases (measured on 9.1.4: `open_contexts` 1 while the cursor is
   * held, 0 after `/_sql/close`). So a refusal closes the cursor it read before it throws, and
   * a later page that fails (past its byte cap, an engine error, an unreadable page, a deadline
   * or a cancel) closes the cursor the page before it left open, on a signal of its own, which
   * releases the same context (measured on 9.1.4). A first page past its byte cap is abandoned
   * before any cursor could be read, and that one context waits for the engine's own keep-alive.
   */
  public async queryBounded(sql: string, bounds: SearchQueryBounds, signal: AbortSignal): Promise<SearchQueryResult> {
    const url = this.url(this.spec.sqlPath, this.spec.sqlQuery);
    const pageCap = bounds.maxBytes * 3 + PAGE_ENVELOPE_ALLOWANCE;
    const readPage = async (body: Record<string, unknown>, what: string): Promise<Record<string, unknown>> => {
      const read = await this.request(url, signal, JSON.stringify(body), undefined, parseRowsJson, {
        cap: pageCap,
        allowed: bounds.maxBytes,
      });
      const page = asRecord(read);
      if (page === null) throw unreadableBody(this.spec, what);
      return page;
    };

    const first = await readPage(
      {
        query: sql,
        ...(this.spec.boundedFetchSize ? { [FETCH_SIZE_FIELD]: Math.min(bounds.maxRows + 1, MAX_FETCH_SIZE) } : {}),
        ...(this.spec.fieldMultiValueLeniency ? { field_multi_value_leniency: true } : {}),
      },
      "a SQL result",
    );
    const result = toQueryResult(this.spec, first);
    let cursor = textField(first, CURSOR_FIELD);
    // `[` and `]`, and one comma between each two rows: what JSON.stringify(rows) adds to the rows.
    let bytes = 2 + result.rows.reduce((sum, row) => sum + rowBytes(row), 0) + Math.max(result.rows.length - 1, 0);
    let pages = 1;

    for (;;) {
      const outside = outsideBounds(result.rows.length, bytes, bounds);
      if (outside !== null) {
        // oxlint-disable-next-line no-await-in-loop -- the loop ends here: the cursor is closed, then the refusal thrown.
        if (cursor !== null && cursor !== "") await this.closeCursor(cursor, signal);
        throw outside;
      }
      if (cursor === null || cursor === "" || pages >= MAX_PAGES) break;

      let next: Record<string, unknown>;
      try {
        // oxlint-disable-next-line no-await-in-loop -- each page is asked for only after the one before it was checked.
        next = await readPage({ cursor }, "a SQL result page");
      } catch (error) {
        // The page before this one left its cursor open, and closing it releases the search context (measured on
        // 9.1.4: the context a later page still holds goes back to 0). The caller's signal may be the one that ended
        // this read, so the close goes out on a signal of its own.
        // oxlint-disable-next-line no-await-in-loop -- the loop ends here: the cursor is closed, then the failure thrown.
        await this.closeCursor(cursor, AbortSignal.timeout(CURSOR_CLOSE_MS));
        throw error;
      }
      for (const row of rebuildRows(this.spec, next, result.fieldNames)) {
        bytes += rowBytes(row) + (result.rows.length > 0 ? 1 : 0);
        result.rows.push(row);
      }
      cursor = textField(next, CURSOR_FIELD);
      pages += 1;
    }

    if (cursor !== null && cursor !== "") {
      await this.closeCursor(cursor, signal);
      throw tooManyPages(this.spec);
    }
    return result;
  }

  /**
   * Release a paging cursor we are not going to finish reading.
   *
   * Best-effort by design: the statement already produced everything the caller
   * will see, and failing the whole query because a cleanup call failed would turn
   * a served result into an error. Elasticsearch frees the cursor on its own
   * keep-alive expiry anyway; this only shortens the window.
   */
  private async closeCursor(cursor: string, signal: AbortSignal): Promise<void> {
    try {
      await this.request(this.url(`${this.spec.sqlPath}/close`), signal, JSON.stringify({ cursor }));
    } catch {
      // Deliberately swallowed; see the doc comment.
    }
  }

  public async version(signal: AbortSignal): Promise<{ version: string; product: string }> {
    const version = asRecord(asRecord(await this.request(this.url(ROOT_PATH), signal))?.[VERSION_FIELDS.VERSION]);
    if (version === null) throw unreadableBody(this.spec, "a version payload");

    return {
      version: textField(version, VERSION_FIELDS.NUMBER) ?? "",
      product: textField(version, VERSION_FIELDS.DISTRIBUTION) ?? UNDISTRIBUTED_PRODUCT,
    };
  }

  public async loginReach(version: string, signal: AbortSignal): Promise<SearchLoginReach | null> {
    const restricted = this.spec.restrictedIndices;
    if (restricted === null) {
      throw new SearchTransportError(
        "unsupported",
        `${this.spec.label} declares no restricted system indices to check a login against`,
      );
    }
    const asked = [
      ...restricted.patterns,
      ...restricted.names,
      ...restricted.versionedNames.map((name) => name.split(VERSION_SLOT).join(version)),
    ];
    const names = [EVERY_INDEX, ...asked];
    const answered = await this.request(
      this.url(HAS_PRIVILEGES_PATH),
      signal,
      JSON.stringify({
        cluster: ["all"],
        index: [{ names, privileges: ["read"], allow_restricted_indices: true }],
      }),
      NO_SECURITY_ABSENCE,
      (text) => {
        const parsed = parseJson(text);
        if (parsed === null) throw unreadableBody(this.spec, "a privilege check");
        return parsed;
      },
    );
    if (answered === null) return null;
    const answer = asRecord(answered);
    const user = answer === null ? null : textField(answer, "username");
    const clusterAll = asRecord(answer?.cluster)?.all;
    const index = asRecord(answer?.index);
    const reads = names.map((name) => asRecord(index?.[name])?.read);
    if (user === null || typeof clusterAll !== "boolean" || !reads.every((read) => typeof read === "boolean")) {
      throw unreadableBody(this.spec, "a privilege check");
    }
    const listing = await this.request(this.url(LIST_PRIVILEGES_PATH), signal, undefined, API_KEY_UNLISTED, (text) => {
      const parsed = parseJson(text);
      if (parsed === null) throw unreadableBody(this.spec, "a privilege listing");
      return parsed;
    });
    let restrictedGrants: SearchRestrictedGrants | null = null;
    if (listing !== null) {
      restrictedGrants = restrictedGrantsOf(asRecord(listing));
      if (restrictedGrants === null) throw unreadableBody(this.spec, "a privilege listing");
    }
    return {
      user,
      clusterAll,
      everyIndex: reads[0] === true,
      restrictedIndices: asked.filter((_name, i) => reads[i + 1] === true),
      restrictedGrants,
    };
  }

  public async loginWrites(signal: AbortSignal): Promise<SearchLoginWrites | null> {
    if (!this.spec.loginProbes) {
      throw new SearchTransportError("unsupported", `${this.spec.label} declares no probes to check a login with`);
    }
    const info = await this.request(this.url(PERMISSIONS_INFO_PATH), signal, undefined, NO_SECURITY_PLUGIN_ABSENCE);
    if (info === null) return null;
    const answer = asRecord(info);
    const user = answer === null ? null : textField(answer, PERMISSIONS_FIELDS.USER);
    const administersSecurity = answer?.[PERMISSIONS_FIELDS.API_ACCESS];
    if (user === null || typeof administersSecurity !== "boolean") {
      throw unreadableBody(this.spec, "a permissions answer");
    }
    const index = `/${LOGIN_PROBE_PREFIX}${crypto.randomUUID().replaceAll("-", "")}`;
    return {
      user,
      administersSecurity,
      deletesDocuments: await this.passesPermissionCheck(`${index}${DELETE_BY_QUERY_SUFFIX}`, MATCH_NONE_BODY, signal),
      managesIndices: await this.passesPermissionCheck(`${index}${CLOSE_SUFFIX}`, "{}", signal),
    };
  }

  /**
   * Whether a probe passed the security plugin's permission check: true where it reached the missing index, false
   * where the plugin refused it with 403; any other answer fails the check, since what the login may do is then
   * unproven.
   */
  private async passesPermissionCheck(path: string, body: string, signal: AbortSignal): Promise<boolean> {
    try {
      const answer = await this.request(this.url(path), signal, body, PROBE_PASSED);
      if (answer !== null) throw unreadableBody(this.spec, "a permission probe");
      return true;
    } catch (error) {
      if (
        error instanceof SearchTransportError &&
        error.message === `${this.spec.label} refused the credentials (HTTP 403)`
      ) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Each expression goes out percent-encoded whole, so its own commas, exclusions and wildcards are the server's to
   * read, and several are joined by a literal comma into request lines no longer than the bulk mapping read's
   * ({@link mappingChunks}): measured on 9.1.4, the server decodes `%2C` before it splits a list, so either comma
   * splits it.
   */
  public async resolveTargets(expressions: readonly string[], signal: AbortSignal): Promise<SearchResolvedTargets> {
    const indices: SearchResolvedIndex[] = [];
    const aliases: SearchResolvedAlias[] = [];
    const dataStreams: SearchResolvedDataStream[] = [];
    for (const chunk of mappingChunks(expressions)) {
      // oxlint-disable-next-line no-await-in-loop -- one request line at a time, each read before the next is sent.
      const answer = asRecord(await this.request(this.url(`${RESOLVE_INDEX_PATH}/${chunk}`, RESOLVE_QUERY), signal));
      const read = resolvedTargets(answer, this.spec.pluginIndexFamilies);
      if (read === null) throw unreadableBody(this.spec, "an index resolution");
      indices.push(...read.indices);
      aliases.push(...read.aliases);
      dataStreams.push(...read.dataStreams);
    }
    return { indices, aliases, dataStreams };
  }

  /**
   * The expression goes out percent-encoded whole, as {@link resolveTargets} sends one, so its commas and wildcards are
   * the server's to read.
   */
  public async sqlTableIndices(expression: string, signal: AbortSignal): Promise<string[]> {
    const answer = asRecord(
      await this.request(
        this.url(`/${encodeURIComponent(expression)}${FIELD_CAPS_SUFFIX}`, this.spec.sqlTableResolution),
        signal,
      ),
    );
    const indices = answer?.[FIELD_CAPS_FIELDS.INDICES];
    const failures = answer?.[FIELD_CAPS_FIELDS.FAILURES];
    if (!isTextList(indices) || (failures !== undefined && !Array.isArray(failures))) {
      throw unreadableBody(this.spec, "a field capabilities request");
    }
    if (failures !== undefined && failures.length > 0) {
      throw new SearchTransportError(
        "engine",
        `${this.spec.label} could not answer the field capabilities of every index the expression resolves to, so the indices its SQL endpoint reads are not all known`,
      );
    }
    return indices;
  }

  /** The alias listing of the named aliases: keyed by index, each alias's own entry carrying its mark. */
  public async hiddenAliases(names: readonly string[], signal: AbortSignal): Promise<string[]> {
    const answered = new Set<string>();
    const hidden = new Set<string>();
    for (const chunk of mappingChunks(names)) {
      // oxlint-disable-next-line no-await-in-loop -- one request line at a time, each read before the next is sent.
      const listing = asRecord(await this.request(this.url(`${ALIAS_PATH}/${chunk}`), signal));
      for (const entry of Object.values(listing ?? {})) {
        for (const [alias, definition] of Object.entries(asRecord(asRecord(entry)?.[ALIAS_FIELDS.ALIASES]) ?? {})) {
          const mark = asRecord(definition)?.[ALIAS_HIDDEN_FIELD];
          if (mark !== undefined && typeof mark !== "boolean") throw unreadableBody(this.spec, "an alias listing");
          answered.add(alias);
          if (mark === true) hidden.add(alias);
        }
      }
    }
    if (!names.every((name) => answered.has(name))) throw unreadableBody(this.spec, "an alias listing");
    return names.filter((name) => hidden.has(name));
  }

  public async dataStreamMarks(names: readonly string[], signal: AbortSignal): Promise<SearchDataStreamMarks[]> {
    const marks: SearchDataStreamMarks[] = [];
    for (const chunk of mappingChunks(names)) {
      // oxlint-disable-next-line no-await-in-loop -- one request line at a time, each read before the next is sent.
      const listing = asRecord(await this.request(this.url(`${DATA_STREAM_PATH}/${chunk}`), signal));
      const entries = listing?.[DATA_STREAM_FIELDS.LIST];
      for (const entry of Array.isArray(entries) ? (entries as unknown[]) : []) {
        const stream = asRecord(entry);
        const name = stream === null ? null : textField(stream, DATA_STREAM_FIELDS.NAME);
        const hidden = stream?.[DATA_STREAM_MARK_FIELDS.HIDDEN];
        const system = stream?.[DATA_STREAM_MARK_FIELDS.SYSTEM];
        if (name === null || typeof hidden !== "boolean" || typeof system !== "boolean") {
          throw unreadableBody(this.spec, "a data stream listing");
        }
        marks.push({ name, hidden, system });
      }
    }
    if (!names.every((name) => marks.some((mark) => mark.name === name))) {
      throw unreadableBody(this.spec, "a data stream listing");
    }
    return marks;
  }

  public async sqlDeleteSetting(signal: AbortSignal): Promise<{ setting: string; enabled: boolean | null }> {
    const { setting } = this.sqlDeleteSwitch();
    const value = await this.clusterSetting(setting, signal);
    if (value === undefined) return { setting, enabled: null };
    if (value === true || value === "true") return { setting, enabled: true };
    if (value === false || value === "false") return { setting, enabled: false };
    throw unreadableBody(this.spec, `the ${setting} setting`);
  }

  public async sqlResultLimit(signal: AbortSignal): Promise<{ setting: string; rows: number }> {
    const setting = this.spec.sqlResultLimit;
    if (setting === null) {
      throw new SearchTransportError("unsupported", `${this.spec.label} SQL declares no result limit setting`);
    }
    const value = await this.clusterSetting(setting, signal);
    const rows = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
    if (!Number.isSafeInteger(rows) || rows < 1) throw unreadableBody(this.spec, `the ${setting} setting`);
    return { setting, rows };
  }

  /**
   * One cluster setting's effective value, or undefined when the server does not recognize it. A setting set at one
   * level hides the levels below it, and the answer lists only the levels that hold it, so an empty answer is a
   * setting the server does not know.
   */
  private async clusterSetting(setting: string, signal: AbortSignal): Promise<unknown> {
    const answer = asRecord(
      await this.request(this.url(CLUSTER_SETTINGS_PATH, `include_defaults=true&filter_path=*.${setting}`), signal),
    );
    if (answer === null) throw unreadableBody(this.spec, `the ${setting} setting`);
    const level = SETTING_LEVELS.find((name) => answer[name] !== undefined);
    if (level === undefined) return undefined;
    let value: unknown = answer[level];
    for (const key of setting.split(".")) value = asRecord(value)?.[key];
    if (value === undefined) throw unreadableBody(this.spec, `the ${setting} setting`);
    return value;
  }

  public async unrefusedSqlDelete(signal: AbortSignal): Promise<string | null> {
    const deletion = this.sqlDeleteSwitch();
    const statement = `DELETE FROM ${DELETE_PROBE_PREFIX}${crypto.randomUUID().replaceAll("-", "")}`;
    let answer: unknown;
    try {
      answer = await this.request(
        this.url(this.spec.sqlPath, this.spec.sqlQuery),
        signal,
        JSON.stringify({ query: statement }),
      );
    } catch (error) {
      if (!(error instanceof SearchTransportError) || REQUEST_REFUSALS.has(error.category)) throw error;
      const refused = deletion.refusals.some(
        (refusal) => refusal.type === error.engineType && refusal.details(statement) === error.message,
      );
      return refused ? null : `${error.engineType ?? error.category}: ${error.message}`;
    }
    return JSON.stringify(answer);
  }

  /** The product's DELETE switch, or a refusal before any request where its grammar holds none. */
  private sqlDeleteSwitch(): SqlDeleteSwitch {
    if (this.spec.sqlDelete === null) {
      throw new SearchTransportError("unsupported", `${this.spec.label} SQL holds no DELETE behind a setting`);
    }
    return this.spec.sqlDelete;
  }

  public async indices(signal: AbortSignal): Promise<SearchIndexInfo[]> {
    const listing = await this.request(this.url(CAT_INDICES_PATH, CAT_INDICES_QUERY), signal);
    if (!Array.isArray(listing)) throw unreadableBody(this.spec, "an index listing");

    return (listing as unknown[]).flatMap((row) => {
      const record = asRecord(row);
      return record === null ? [] : [toIndexInfo(record)];
    });
  }

  public async mapping(index: string, signal: AbortSignal): Promise<SearchMappingField[]> {
    const payload = asRecord(await this.request(this.url(`/${encodeURIComponent(index)}${MAPPING_SUFFIX}`), signal));
    if (payload === null) throw unreadableBody(this.spec, "a mapping");

    // Keyed by the CONCRETE index name, which is not necessarily the name asked
    // for - an alias resolves to the index behind it - so the single entry is
    // taken rather than looked up by `index`.
    const mappings = asRecord(asRecord(Object.values(payload)[0])?.[MAPPING_FIELDS.MAPPINGS]);
    const properties = asRecord(mappings?.[MAPPING_FIELDS.PROPERTIES]);
    // Measured on both: an index created with no mapping answers
    // `{"<index>":{"mappings":{}}}` - a present, EMPTY object. That is a fact about
    // the index, and the seam says an empty list, not an error.
    return properties === null ? [] : flattenProperties(properties, "");
  }

  public async mappings(indices: readonly string[], signal: AbortSignal): Promise<Map<string, SearchMappingField[]>> {
    const byIndex = new Map<string, SearchMappingField[]>();

    for (const chunk of mappingChunks(indices)) {
      const payload = asRecord(await this.request(this.url(`/${chunk}${MAPPING_SUFFIX}`), signal));
      if (payload === null) throw unreadableBody(this.spec, "a mapping");

      for (const [name, entry] of Object.entries(payload)) {
        const mappings = asRecord(asRecord(entry)?.[MAPPING_FIELDS.MAPPINGS]);
        const properties = asRecord(mappings?.[MAPPING_FIELDS.PROPERTIES]);
        byIndex.set(name, properties === null ? [] : flattenProperties(properties, ""));
      }
    }
    return byIndex;
  }

  /**
   * Every alias in the cluster (#789).
   *
   * The listing is keyed by INDEX and the alias names are the keys INSIDE each entry,
   * so this is a flatten and a dedupe rather than a read: measured, adding
   * `shared_alias` to two indices lists it under both, and the tree addresses an alias
   * by name, so without the dedupe one alias would be two rows at one path. A `Map`
   * rather than a `Set` because the first sighting's system verdict is kept and the
   * verdict depends only on the name.
   */
  public async aliases(signal: AbortSignal): Promise<SearchObjectInfo[]> {
    const payload = asRecord(await this.request(this.url(ALIAS_PATH), signal));
    if (payload === null) throw unreadableBody(this.spec, "an alias listing");

    const byName = new Map<string, SearchObjectInfo>();
    for (const entry of Object.values(payload)) {
      const aliases = asRecord(asRecord(entry)?.[ALIAS_FIELDS.ALIASES]);
      // Measured on both: an index carrying no alias is still listed, with a PRESENT
      // and empty map - so a member with no readable alias map is a body this client
      // does not understand, and it is refused rather than skipped. Skipping would
      // drop that index's aliases from the count and the listing together, leaving a
      // folder whose badge is short by exactly the objects nobody can see (ruling 5a).
      if (aliases === null) throw unreadableBody(this.spec, "an alias listing");
      for (const alias of namedObjects(aliases)) byName.set(alias.name, alias);
    }
    return [...byName.values()];
  }

  /**
   * Every ingest pipeline in the cluster (#789).
   *
   * The one place a STATUS decides anything outside the 401/403 pair, and the reason
   * is measured rather than defensive: an empty set answers HTTP 404 on both products,
   * which is the first-run state of a stock OpenSearch node and was reproduced upstream
   * by deleting the 21 built-ins. The status is not trusted alone - a 404 carrying the
   * error envelope is still a refusal, so a missing plugin or a denied endpoint reaches
   * the folder as the engine's own sentence instead of a zero. See
   * {@link HTTP_NOT_FOUND}.
   */
  public async pipelines(signal: AbortSignal): Promise<SearchObjectInfo[]> {
    const body = await this.request(this.url(INGEST_PIPELINE_PATH), signal, undefined, LISTING_ABSENCE);
    if (body === null) return [];

    const payload = asRecord(body);
    if (payload === null) throw unreadableBody(this.spec, "an ingest pipeline listing");

    return namedObjects(payload);
  }

  /** Every composable index template in the cluster (#789). */
  public async templates(signal: AbortSignal): Promise<SearchObjectInfo[]> {
    const payload = asRecord(await this.request(this.url(INDEX_TEMPLATE_PATH), signal));
    if (payload === null) throw unreadableBody(this.spec, "an index template listing");

    return listedObjects(
      this.spec,
      "an index template listing",
      payload,
      TEMPLATE_FIELDS.LIST,
      TEMPLATE_FIELDS.NAME,
      TEMPLATE_FIELDS.BODY,
    );
  }

  /**
   * Every data stream in the cluster (#789).
   *
   * `null` for the body key: a data stream entry IS its own definition - it carries
   * `system` at the top level on Elasticsearch and nothing equivalent on OpenSearch -
   * whereas a template nests its definition one level down.
   */
  public async dataStreams(signal: AbortSignal): Promise<SearchObjectInfo[]> {
    const payload = asRecord(await this.request(this.url(DATA_STREAM_PATH), signal));
    if (payload === null) throw unreadableBody(this.spec, "a data stream listing");

    return listedObjects(
      this.spec,
      "a data stream listing",
      payload,
      DATA_STREAM_FIELDS.LIST,
      DATA_STREAM_FIELDS.NAME,
      null,
    );
  }

  /**
   * ONE ingest pipeline's definition (#789 Phase 2).
   *
   * THE ID KEY IS READ EXACTLY, and that is a measurement rather than a defensive
   * habit: on both products a `*` in the name is a WILDCARD on this endpoint, and
   * `%2A` is decoded before the match, so `GET /_ingest/pipeline/probe%2A` answers HTTP
   * 200 carrying every pipeline whose name starts with `probe`. Reading "the only key"
   * or "the first key" would render another object's definition as this one's, which is
   * the one failure the whole source design exists to prevent. A name the answer does
   * not carry is ABSENCE, and the provider raises for it.
   *
   * `encodeURIComponent` and not the name verbatim: measured on both products, a
   * pipeline may be called `probe pipe/slash`, `GET /_ingest/pipeline/probe%20pipe%2Fslash`
   * answers it and the same request with the slash unencoded is HTTP 400, "no handler
   * found for uri". `tests/fixtures/docker/search-init/01-object-fixture.sh` creates that object so the
   * escaping is driven by a fixture rather than by an argument.
   */
  public async pipelineSource(name: string, signal: AbortSignal): Promise<SearchObjectDefinition | null> {
    const body = await this.request(
      this.url(`${INGEST_PIPELINE_PATH}/${encodeURIComponent(name)}`),
      signal,
      undefined,
      OBJECT_ABSENCE,
    );
    if (body === null) return null;

    const payload = asRecord(body);
    if (payload === null) throw unreadableBody(this.spec, "an ingest pipeline definition");
    // `Object.hasOwn` and never `name in payload`, ruling 5g: a pipeline called
    // `toString` would otherwise resolve up the prototype chain to a function.
    if (!Object.hasOwn(payload, name)) return null;

    const definition = asRecord(payload[name]);
    if (definition === null) throw unreadableBody(this.spec, "an ingest pipeline definition");
    return definition;
  }

  /**
   * ONE composable index template's definition (#789 Phase 2).
   *
   * The per-object endpoint answers the LISTING shape, an array under one key, so the
   * entry is found BY NAME. `entries[0]` is what the design specified and it is wrong
   * for the same measured reason the pipeline read matches its key exactly:
   * `GET /_index_template/probe*` answers two entries on both products, and entry zero
   * is then another template's definition under the name the caller asked for.
   */
  public async templateSource(name: string, signal: AbortSignal): Promise<SearchObjectDefinition | null> {
    const body = await this.request(
      this.url(`${INDEX_TEMPLATE_PATH}/${encodeURIComponent(name)}`),
      signal,
      undefined,
      OBJECT_ABSENCE,
    );
    if (body === null) return null;

    const what = "an index template definition";
    const payload = asRecord(body);
    const entries = payload === null ? null : payload[TEMPLATE_FIELDS.LIST];
    if (!Array.isArray(entries)) throw unreadableBody(this.spec, what);

    for (const raw of entries as unknown[]) {
      const entry = asRecord(raw);
      // An entry this client cannot read is refused rather than skipped, the same rule
      // `listedObjects` follows: skipping would report the object as absent, which is a
      // different fact and the one a user cannot act on.
      if (entry === null || textField(entry, TEMPLATE_FIELDS.NAME) === null) throw unreadableBody(this.spec, what);
      if (entry[TEMPLATE_FIELDS.NAME] !== name) continue;

      const definition = asRecord(entry[TEMPLATE_FIELDS.BODY]);
      if (definition === null) throw unreadableBody(this.spec, what);
      return definition;
    }
    return null;
  }

  public async health(signal: AbortSignal): Promise<SearchClusterHealth> {
    const health = asRecord(await this.request(this.url(CLUSTER_HEALTH_PATH), signal));
    if (health === null) throw unreadableBody(this.spec, "a cluster health payload");

    return {
      status: String(health[HEALTH_FIELDS.STATUS] ?? ""),
      clusterName: String(health[HEALTH_FIELDS.CLUSTER_NAME] ?? ""),
      nodeCount: toCount(health[HEALTH_FIELDS.NODE_COUNT]),
      activeShards: toCount(health[HEALTH_FIELDS.ACTIVE_SHARDS]),
      unassignedShards: toCount(health[HEALTH_FIELDS.UNASSIGNED_SHARDS]),
      storeSizeBytes: await this.storeSizeBytes(signal),
    };
  }

  /**
   * Cluster-wide store size, from the second call health needs.
   *
   * Its failure is swallowed on purpose: `_cluster/stats` is a heavier, more
   * privileged call than `_cluster/health`, so a cluster that answers health and
   * refuses stats is an ordinary configuration - and losing the health status over
   * a missing byte count would blank a monitoring panel that had the important
   * number already. Null is the seam's "unknown", which is exactly what happened.
   */
  private async storeSizeBytes(signal: AbortSignal): Promise<number | null> {
    try {
      const stats = asRecord(await this.request(this.url(CLUSTER_STATS_PATH), signal));
      const store = asRecord(asRecord(stats?.[STATS_FIELDS.INDICES])?.[STATS_FIELDS.STORE]);

      return toNumberOrNull(store?.[STATS_FIELDS.SIZE_IN_BYTES]);
    } catch {
      return null;
    }
  }

  /** One fixed path on the connection's origin, with the query string an endpoint needs. */
  private url(pathname: string, query = ""): string {
    return endpointUrl(
      this.origin,
      pathname,
      (message) => new SearchConfigError(message),
      query === "" ? undefined : new URLSearchParams(query),
    );
  }

  /**
   * One request, and the only place the text transport is asked for one: a POST when it carries a body, a GET when it
   * does not, on the caller's signal, read no further than its cap.
   *
   * The body is read as text before anything is parsed, so a failure envelope and a result envelope are read the same
   * way - and so a non-OK response is described by its body rather than by its status.
   */
  private async request(
    url: string,
    signal: AbortSignal,
    body?: string,
    /**
     * How this endpoint says "there is nothing here", answered as `null` instead of a
     * failure. Two callers' worth of rule and the difference between them is measured;
     * see {@link AbsenceRule} and {@link HTTP_NOT_FOUND}.
     */
    absence?: AbsenceRule,
    /** How a successful body is read; {@link parseRowsJson} for the bodies that carry row values. */
    parse: (text: string) => unknown = parseJson,
    /** Read the body no further than this; a bounded statement's pages alone pass one. */
    bodyCap?: BodyCap,
  ): Promise<unknown> {
    let response: { readonly status: number; readonly text: string };
    try {
      response = await this.http.request({
        method: body === undefined ? "GET" : "POST",
        url,
        // A POST without a JSON content type is refused with HTTP 406 on both products (measured); the transport
        // sends every body under application/json.
        ...(body === undefined ? {} : { body }),
        signal,
        maxResponseBytes: bodyCap?.cap ?? ANSWER_MAX_BYTES,
      });
    } catch (error) {
      // A bounded page past its cap is the byte bound it went past: the bytes read are at least one past the cap.
      if (bodyCap !== undefined && error instanceof SearchAnswerTooLargeError) {
        throw new SearchBoundsError("byte", bodyCap.cap + 1, bodyCap.allowed);
      }
      throw error;
    }
    const { status, text } = response;
    const ok = status >= 200 && status <= 299;

    // The BODY decides, not the status: an empty set carries `{}` while a refusal
    // carries the error envelope this file categorises everywhere else, and both
    // arrive with the same code (see {@link HTTP_NOT_FOUND}). A folder badged 0 where
    // the truth is "the engine would not answer" is the exact confusion `KindCount`
    // has two states to prevent.
    if (status === absence?.status && isAbsence(absence, text)) return null;
    if (!ok) throw responseFailure(this.spec, status, text);

    // A 2xx can still carry a refusal: OpenSearch's SQL plugin answers some with HTTP 200, its error envelope and the
    // refusal's own status in the body (measured on 3.8.0: `DESCRIBE TABLES LIKE %` by a user missing
    // `indices:admin/get` on an index it names, `OpenSearchSecurityException` with `"status": 403`; on 2.19.4, a
    // DELETE on a missing index with the delete setting on, `IndexNotFoundException` with `"status": 404`). Read as a
    // success, the envelope would be an answer with no rows.
    const parsed = parse(text);
    const answer = asRecord(parsed);
    const bodyStatus = answer?.[ERROR_FIELDS.STATUS];
    if (asRecord(answer?.[ERROR_FIELDS.ENVELOPE]) !== null && typeof bodyStatus === "number" && bodyStatus >= 400) {
      throw responseFailure(this.spec, bodyStatus, text);
    }
    return parsed;
  }
}
