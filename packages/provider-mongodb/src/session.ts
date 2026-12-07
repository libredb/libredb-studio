/**
 * One MongoDB session: the legacy provider (src/lib/db/providers/document/mongodb/index.ts at 99045ca7a) carried into
 * the package with its methods and their bodies, so the console's commands, the object surface, Source, maintenance,
 * monitoring and the agent read-only profile answer as they did. What changed is what the legacy class took from
 * Studio: the connection it opens is the open context's (`MongoConnection`), its pool and its connect's deadline are
 * the open's (`MongoSessionOptions`), Studio's error classes are the package's of the same names (`kinds.ts`), Studio's
 * shared helpers are the SDK's or the package's copies, and the driver's client constructor is a seam
 * (`MongoDriver`), which the record hands from `wire.ts` and a test hands its stand-in for. The record (`provider.ts`)
 * maps the SDK's calls onto these methods.
 *
 * A collection may be named `fs.files`, and the columns a collection shows are inferred from a sample of 100 of its
 * documents.
 */

import { MongoClient, ObjectId, Binary, Decimal128, type Db, type Document, type MongoClientOptions } from "mongodb";
// The Extended JSON serializer, reached through a NAMESPACE import rather than named beside
// `MongoClient` above. Measured on bun 1.4.2: `import { BSON } from "mongodb"` fails at load with
// "Export named 'BSON' not found", because the driver's CommonJS entry declares it as the innermost
// term of a chained `exports.A = exports.B = ... = void 0` and then installs it with
// `Object.defineProperty`, which bun's named-export detection does not see. The runtime export is
// real - `require("mongodb").BSON` answers it - so the namespace form reaches the same object with
// no extra dependency (#789).
import * as mongodbDriver from "mongodb";
import {
  type ActiveSession,
  type ActiveSessionDetails,
  applySourceBound,
  type ColumnSchema,
  type Container,
  type DatabaseObject,
  type DatabaseOverview,
  type HealthInfo,
  type IndexStats,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
  type ObjectSourcePart,
  type PerformanceMetrics,
  type SlowQuery,
  type SlowQueryStats,
  type StorageStats,
  type TableStats,
} from "@libredb/provider-sdk/calls";
import type { MaintenanceOperation } from "@libredb/provider-sdk/manifest";
import { tlsIdentityOptions } from "@libredb/provider-sdk/net";
import { comparePaths } from "@libredb/provider-sdk/objects";
import { unionFields, uniquelyKeyedRows } from "@libredb/provider-sdk/rows";
import { formatBytes } from "@libredb/provider-sdk/values";
import {
  assertContainerPathShape,
  assertObjectPathShape,
  callerBoundTruncationReason,
  type ContainerLevels,
  type ContainerLevelSpec,
  type ContainerPathShapeEngine,
  containerDepth,
  declaredKinds,
  findKind,
  isCountUnavailable,
  type ObjectKindSpec,
  type ObjectPathShapeEngine,
} from "./object-kinds";
import {
  DatabaseConfigError,
  ConnectionError,
  QueryError,
  ExecutionProfileError,
  PermissionDeniedError,
  RefusedBeforeSendError,
} from "./kinds";
import { mapMongoError } from "./map-error";
import { CACHE_HIT_RATIO_UNAVAILABLE, formatCacheHitRatio, measuredNumber } from "./monitoring-values";
import { AGENT_COMMAND_COMMENT, readMongoForAgent } from "./agent-read";
import { AGENT_VERIFY_MAX_TIME_MS, agentHostsOf, verifyAgentProfile } from "./agent-boundary";
import { parseExtendedJson, reviveEnvelope } from "./extended-json";
import { readMongoCommand } from "./envelope";
import { collectionProfileCommand, collectionProfileRows, COLLECTION_PROFILE_COLUMNS } from "./profile";
import { assertReadOnlyBudget, type ReadOnlyStatementBudget } from "./read-only-budget";
import { bsonTypeOf, serializeMongoDocument, uuidText } from "./values";

/**
 * MongoDB's identity for the shared container-path renderer.
 *
 * Which paths this engine accepts is not a field here: it is `containerPathShapes` in
 * `getCapabilities()`, which the object routes read too (#1147).
 */
const MONGODB_CONTAINER_PATH_ENGINE: ContainerPathShapeEngine = {
  label: "A MongoDB",
  shapeNames: "label",
};

// ============================================================================
// Types
// ============================================================================

interface MongoQuery {
  collection: string;
  // The database the command runs in. Absent means the connected database, which is
  // every statement written before the key existed (#843).
  database?: string;
  operation:
    | "find"
    | "findOne"
    | "aggregate"
    | "count"
    | "distinct"
    | "insertOne"
    | "insertMany"
    | "updateOne"
    | "updateMany"
    | "deleteOne"
    | "deleteMany";
  filter?: Document;
  pipeline?: Document[];
  update?: Document;
  documents?: Document[];
  // `distinct` only, and the driver's own parameter name. Typed as unknown because
  // parseQuery() casts unvalidated JSON: the dispatch re-checks it the way it
  // re-checks `operation`.
  field?: unknown;
  options?: {
    limit?: number;
    skip?: number;
    sort?: Document;
    projection?: Document;
  };
}

// Operations query() accepts. parseQuery() casts unvalidated JSON, so the
// operation value is re-checked against this set at runtime before dispatch.
const SUPPORTED_OPERATIONS: ReadonlySet<MongoQuery["operation"]> = new Set([
  "find",
  "findOne",
  "aggregate",
  "count",
  "distinct",
  "insertOne",
  "insertMany",
  "updateOne",
  "updateMany",
  "deleteOne",
  "deleteMany",
]);

/** The type name schema inference gives each BSON class, MongoDB's own `$type` alias where there is one. */
const BSON_TYPE_NAMES: Readonly<Record<string, string>> = {
  Long: "long",
  Timestamp: "timestamp",
  BSONRegExp: "regex",
  Int32: "int",
  Double: "double",
  Code: "javascript",
  BSONSymbol: "symbol",
  MinKey: "minKey",
  MaxKey: "maxKey",
  DBRef: "dbRef",
  ObjectId: "objectId",
  Decimal128: "decimal",
  Binary: "binary",
};

/**
 * How deep `inferSchemaFromDocuments` walks a subdocument, counting the top level as
 * 1, so `shipping.geo.lat` is named and `shipping.geo.deep.tooFar` is not. Three
 * levels is where the dotted paths a query actually groups or filters on live; past
 * that the tree stops describing the collection and starts transcribing one document.
 * The container at the boundary is still listed, so the nesting continuing is visible.
 */
const MAX_NESTED_FIELD_DEPTH = 3;

/**
 * Upper bound on the fields one collection reports. Nesting multiplies, and both
 * consumers of this list are bounded surfaces: the schema tree a person scrolls and
 * the inventory an agent run is given.
 */
const MAX_INFERRED_FIELDS = 200;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * The WiredTiger cache hit ratio, or `undefined` when there is nothing to compute
 * one from.
 *
 * Two different absences, and neither is a number: a deployment can publish no
 * `wiredTiger` section at all (mongos, the in-memory storage engine, the
 * wire-compatible services), and a freshly opened one publishes the section with a
 * request count of 0, where there are no hits and no misses rather than perfect
 * hits. Both used to reach the panel as 99% - a figure this provider invented, not
 * one the server ever reported (#424, and the rule #448/#452 settled).
 */
function wiredTigerCacheHitRatio(cache: Document | undefined): number | undefined {
  const requested = measuredNumber(cache?.["pages requested from the cache"]);
  const read = measuredNumber(cache?.["pages read into cache"]);
  if (requested === undefined || read === undefined || requested === 0) return undefined;
  return round2(Math.max(0, Math.min(100, (1 - read / requested) * 100)));
}

/**
 * How much of the configured WiredTiger cache currently holds data, or `undefined`
 * when the section is absent. A measured 0 is kept: an untouched cache really does
 * hold nothing.
 */
function wiredTigerCacheUsage(cache: Document | undefined): number | undefined {
  const bytes = measuredNumber(cache?.["bytes currently in the cache"]);
  const maxBytes = measuredNumber(cache?.["maximum bytes configured"]);
  if (bytes === undefined || maxBytes === undefined || maxBytes === 0) return undefined;
  return round2(Math.max(0, Math.min(100, (bytes / maxBytes) * 100)));
}

// Maintenance operations runMaintenance() accepts; validated the same way.
const SUPPORTED_MAINTENANCE_TYPES: ReadonlySet<string> = new Set<MaintenanceType>([
  "analyze",
  "reindex",
  "vacuum",
  "optimize",
  "check",
  "kill",
]);

/** Whether `type`, which a caller passes unchecked, is one of the operations `runMaintenance` dispatches. */
function isSupportedMaintenance(type: MaintenanceOperation): type is MaintenanceType {
  return SUPPORTED_MAINTENANCE_TYPES.has(type);
}

// ============================================================================
// Object surface (#789)
//
// MongoDB is the first NON-SQL engine in this epic to get one, so the four methods and
// the model are the shared ones and the catalog is not a query: `listDatabases` and
// `listCollections` are COMMANDS, and everything below was measured against a live
// MongoDB 8.3.9 holding `tests/fixtures/docker/mongodb-init/01-object-fixture.js`. That fixture is
// committed and the recipe that applies it is in `docs/providers/mongodb.md`, so every
// claim here can be re-measured rather than trusted.
//
// WHERE THE 5f SEAM IS ON A COMMAND CATALOG. The rule is that the LISTING must contain
// exactly what the COUNT counted, and on a SQL engine the two drift apart in a second
// WHERE clause. There is no WHERE clause here, so the seam moves to the CLASSIFIER: the
// count tallies `listCollections` rows by kind and the listing filters the same rows by
// kind, and if those two decisions were written twice they would be free to disagree.
// `mongoObjectKind()` is the one place that decision is made, and it is the only reader
// of both the `type` field and the internal-namespace rule. `countObjects`,
// `listObjects` and `describeObject` all route through it, over rows from the same
// `collectionInfos()` command. There is nothing left for the two answers to differ in.
//
// Five measurements shape this section, and each one produces a wrong tree if forgotten:
//
// 1. `listCollections` ANSWERS A THIRD `type`. Beside "collection" and "view" there is
//    "timeseries", which a time series collection reports. A classifier written
//    `type === "collection"` loses such a collection from the COUNT and the LISTING at
//    once, so ruling 5f would still hold while an object a person created was invisible
//    in the tree - the absence that passes every gate standing ruling 5a exists for. The
//    classifier is therefore "view versus everything else", and the fixture creates a
//    time series collection so the other spelling is refuted rather than unattractive.
// 2. A TIME SERIES COLLECTION IS NOT A KIND OF ITS OWN, and that is a decision. It holds
//    documents, `find` reads them, `listIndexes` answers real indexes and `collStats`
//    answers a size (all measured), so everything the tree does with a collection it
//    does with this one. MongoDB's own `show collections` lists it beside the others.
//    Splitting the folder would divide a person's collections by a storage detail.
// 3. AN INDEX NAME IS UNIQUE PER COLLECTION, NOT PER DATABASE. Measured: creating
//    `by_thing` on `app.customers` and again on `app.orders` both succeed, and creating
//    it twice on ONE collection is refused with "An existing index has the same name as
//    the requested index". So the catalog does not model an index as a first-class
//    container-level object, which is the test standing ruling 4 sets, and no `index`
//    kind is declared: an index appears in `describeObject`'s output, where it is.
// 4. THE RESERVED NAMESPACE PREFIX IS "system." WITH THE DOT. Measured: `createCollection
//    ("system.mine")` is refused with "not authorized on app to execute command", while
//    `systemetrics` is created without complaint. The fixture holds `systemetrics`, so a
//    rule written on the letters "system" without the dot hides a real collection and a
//    test says so by name. `system.views` and `system.buckets.<name>` are the two the
//    server creates by itself, both measured in the fixture's own listing.
// 5. THE THREE RESERVED DATABASES ARE EXCLUDED BY EXACT NAME. `admin`, `config` and
//    `local` are the server's own. Measured: databases named `configstore`, `localx` and
//    `adminx` are all created without complaint, so a prefix rule would hide a database a
//    person made. The fixture creates `configstore` for exactly that reason.
//
// Two absences are declarations rather than gaps. There is NO routine kind of any shape:
// `$function`, `$accumulator`, `$where` and `system.js` are all deprecated as of
// MongoDB 8.0, `mapReduce` since 5.0, `db.eval` was removed in 4.2, and Atlas Triggers
// and Atlas Functions are an Atlas CONTROL PLANE feature that the wire protocol this
// provider speaks cannot reach at all. And there is no kind for an on-demand
// materialized view: `$merge` and `$out` write an ordinary collection carrying no
// server-side marker of its provenance, so there is nothing to list.

/**
 * One level, and there is no second one to add: MongoDB has no container above a
 * database and none between a database and a collection. The structural `id` is `schema`
 * because that is what `ContainerLevelSpec` calls the innermost level on every engine;
 * the LABEL is the engine's own word, which is Database.
 */
const MONGODB_CONTAINER_LEVELS: ContainerLevels = Object.freeze([
  { id: "schema", label: "Database", labelPlural: "Databases" },
] as const);

const MONGODB_KIND_COLLECTION = "collection";
const MONGODB_KIND_VIEW = "view";

const MONGODB_OBJECT_KINDS: readonly ObjectKindSpec[] = Object.freeze([
  {
    id: MONGODB_KIND_COLLECTION,
    role: "relation",
    label: "Collection",
    labelPlural: "Collections",
    // A collection takes a document write, which is the per-KIND half and is
    // deliberately not conjoined with the engine-wide `supportsInlineRowEdit: false`
    // this provider also declares. That flag is about the results grid's
    // `UPDATE ... SET`, which has no MongoDB spelling; an import into a collection is
    // an ordinary `insertMany`. See `kindAcceptsRowWrites()` in Studio's src/lib/db/object-kinds.ts.
    acceptsRowWrites: true,
    // Fields, and they are SAMPLED rather than read from a schema: `describeObject` infers
    // them from up to `OBJECT_SAMPLE_SIZE` documents because MongoDB stores no schema at
    // all. What a reader sees under a collection is therefore what those documents happen
    // to carry, which is still the only answer this engine can give.
    hasColumns: true,
  },
  {
    id: MONGODB_KIND_VIEW,
    role: "relation",
    label: "View",
    labelPlural: "Views",
    // No `acceptsRowWrites`. A view is read-only and the server says so on the same
    // call that classifies it: `info.readOnly` is true on every one, measured.
    //
    // A view IS its definition and this is the one kind here that has one (#789). The
    // `options` document on its `listCollections` row is exactly what `createCollection`
    // took, so the text this product renders from it is the whole definition rather than a
    // summary of one. `json` is a Monaco RICH language the installed editor really
    // registers, unlike `plsql`, `tsql` and `cql`, which are not language ids at all.
    hasSource: true,
    sourceLanguage: "json",
    // Sampled the same way a collection's are, over the view's own output rather than over
    // the collection underneath it, which is the reason a view is worth listing at all
    // (`describeObject` below). Both kinds this provider declares have columns, so nothing
    // here abstains.
    hasColumns: true,
  },
] as const);

/**
 * The `type` a view reports, and the ONLY thing that distinguishes one. There is no
 * separate catalog: `listCollections` returns collections and views together and this
 * field is the whole difference, along with `options.viewOn` and `options.pipeline`,
 * which arrive on the same call and are what Phase 2 will read.
 */
const MONGODB_VIEW_TYPE = "view";

/**
 * The prefix the server reserves for its own namespaces, dot included.
 *
 * Not "system": `systemetrics` is a collection a person can create and does in the
 * fixture, while `system.mine` is refused outright. Both measured on 8.3.9.
 */
const MONGODB_INTERNAL_PREFIX = "system.";

/**
 * The `type` a time series collection reports, and the reason one collection can appear
 * twice in a listing: beside the collection itself the server also lists its internal
 * bucket collection, and `collStats` answers the same bytes for each (#1455).
 */
const MONGODB_TIMESERIES_TYPE = "timeseries";

/**
 * The prefix the server gives the internal bucket collection behind a time series
 * collection. `system.buckets.weather` is where the documents of the time series
 * collection `weather` live, and `collStats` reports the same bytes under both names, so a
 * byte total that counts both counts that collection twice (#1455).
 */
const MONGODB_TIMESERIES_BUCKET_PREFIX = `${MONGODB_INTERNAL_PREFIX}buckets.`;

/**
 * The databases the server owns, by exact NAME.
 *
 * `admin`, `config` and `local` are MongoDB's own three. An exact list rather than a
 * prefix, and that is refuted rather than preferred: `configstore`, `localx` and
 * `adminx` are all creatable, measured, and the fixture holds the first.
 */
const MONGODB_RESERVED_DATABASES: readonly string[] = Object.freeze(["admin", "config", "local"]);

/**
 * How long the driver's server selection waits before it gives up (#1458).
 *
 * `serverSelectionTimeoutMS` is a `MongoClient` option, not a connect-only one. The
 * driver reads it when the client connects (`mongodb/lib/sdam/topology.js`) and again for
 * every query and write for the life of that client
 * (`mongodb/lib/operations/execute_operation.js`), so the value has to clear a replica set
 * election as well as the initial dial. MongoDB documents the median election after an
 * unplanned primary loss as up to 12 s and notes that network latency can extend it, so
 * 30 s - the driver's own default - is the bound: above that window, and still half the
 * 60 s that `pool.acquireTimeout` produced here.
 *
 * That 60 s was the defect (#1458). Server selection is a RETRY loop, not one attempt: the
 * driver walks the topology it knows and re-attempts a member the moment a connect fails,
 * until this deadline passes. Pointing it at a host and port where nothing listens
 * therefore answered `connect ECONNREFUSED` only after the full deadline, so Test
 * Connection spun for a minute over a typo in the port while Cassandra and Couchbase
 * reported the same refusal in well under a second. `connectTimeoutMS` does not bound
 * this: it caps ONE TCP attempt, and a refused connection fails that attempt immediately;
 * it is the loop that kept going.
 *
 * `connectTimeoutMS` stays on `pool.acquireTimeout`, because that is the pool's own dial
 * bound and not the selection loop's.
 */
const MONGODB_SERVER_SELECTION_TIMEOUT_MS = 30_000;

/**
 * Why a connection that holds a connection string is refused through an SSH tunnel: the string names the server's
 * address, which the driver would dial past the tunnel, while the tunnel forwards to Host and Port.
 */
const CONNECTION_STRING_BESIDE_TUNNEL =
  "This connection names its server twice: in Host and Port, which the SSH tunnel forwards to, and in its " +
  "connection string, which would be dialled past the tunnel. Remove the connection string, or turn the tunnel off.";

/**
 * The `listDatabases` command, as one frozen document so the count and the listing of
 * containers cannot be asked two different questions.
 *
 * `authorizedDatabases: true` is load-bearing rather than tidy. The server's default for
 * it depends on whether the connecting role holds the cluster-wide `listDatabases`
 * action, so a role granted only `read` on one database is at the mercy of a default
 * this provider did not state. Measured both ways on 8.3.9: with the flag, a root role
 * still sees every database and a read-on-one role sees exactly its own.
 */
const MONGODB_LIST_DATABASES_COMMAND: Document = Object.freeze({
  listDatabases: 1,
  nameOnly: true,
  authorizedDatabases: true,
});

/**
 * The same `listDatabases` command without `authorizedDatabases`, sent only when the server
 * has refused that one field.
 *
 * FerretDB 2.7.0 does not know the flag. Measured: the command above is refused with code 2,
 * `BadValue`, reading "authorizedDatabases is an unknown field", while this one is accepted
 * and lists the databases. Without the retry the object tree on FerretDB lists nothing at
 * all. MongoDB never takes this path, because MongoDB accepts the flag, so a role granted
 * `read` on one database there still sees exactly its own.
 */
const MONGODB_LIST_DATABASES_COMMAND_WITHOUT_AUTHORIZED: Document = Object.freeze({
  listDatabases: 1,
  nameOnly: true,
});

/** The code a server replies with for a command field it does not accept: `BadValue`. */
const MONGODB_BAD_VALUE_CODE = 2;

/**
 * Whether a `listDatabases` refusal is the server rejecting `authorizedDatabases` itself,
 * and nothing else.
 *
 * All three must hold: it is the server's own reply (not a transport failure), it carries
 * `BadValue`, and its sentence names the field as unknown. Any other refusal, such as code 13
 * `Unauthorized`, is a real answer about this connection and is raised as it is rather than
 * retried with a command that asks a different question.
 */
function isUnknownAuthorizedDatabasesField(error: unknown): boolean {
  if (!isServerErrorReply(error)) return false;
  const { code, message } = error as Error & { code?: unknown };
  return (
    code === MONGODB_BAD_VALUE_CODE && message.includes("authorizedDatabases") && message.includes("unknown field")
  );
}

/**
 * How many documents one object is sampled for.
 *
 * It is the bound the DELETED flat schema reading sampled with (`find({}).limit(100)` per
 * collection), kept unchanged when that reading went, so a column list inferred through the
 * object surface is the same reading it always was. The constant now has two readers and no
 * third: `describeObject` samples one collection with it, and `sampleByCollection`'s
 * `$unionWith` chain gives every arm the same `$limit`, so the single read and the bulk read
 * cannot infer one collection's fields from different amounts of evidence (#789).
 */
const OBJECT_SAMPLE_SIZE = 100;

/**
 * How many collections ONE sample aggregate covers (#789).
 *
 * `describeObjects` samples a whole folder in one `$unionWith` chain, which is one stage
 * per collection, and MongoDB bounds a pipeline's stage count (`internalPipelineLengthLimit`,
 * 1,000 by default). A folder wider than that would be refused outright, so the chain is
 * CHUNKED and the round trips grow as the folder divided by this number rather than with
 * the folder itself.
 *
 * 100 is measured rather than picked. On mongo:latest (8.2.12) over a 200-collection
 * database, sampling 100 documents from each: one 200-arm aggregate took 81 ms, two 100-arm
 * ones took 67 ms and four 50-arm ones took 55 ms, against 171 ms for the 400 sequential
 * reads a loop over `describeObject` costs. 100 keeps a tenfold margin under the server's own ceiling
 * and sits at the point where a smaller chunk stops buying much.
 */
const SAMPLE_CHUNK_SIZE = 100;

/**
 * The field one sample row carries its collection's name in.
 *
 * A `$unionWith` chain answers one flat stream, so every arm has to tag its own rows or
 * nothing downstream can tell which collection a document came from. `$` is one of the two
 * characters a MongoDB collection name may not contain (the other is the null byte), so this
 * key cannot collide with a real field name either.
 */
const SAMPLE_KEYSPACE_FIELD = "__ks";

/** The field one sample row carries the document itself in. */
const SAMPLE_DOCUMENT_FIELD = "d";

/** A string the server sent, or "" when it sent nothing usable. */
function readText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * The container levels this provider declares, sliced to the depth `containerDepth()`
 * reports.
 *
 * One reader for the whole file, so the depth and the level list can never be taken by
 * two different rules. `containerDepth()` decides, never `containerLevels.length`:
 * absent and empty are the same fact.
 */
function declaredLevels(capabilities: MongoCapabilities): readonly ContainerLevelSpec[] {
  return (capabilities.containerLevels ?? []).slice(0, containerDepth(capabilities));
}

/**
 * The segment of `path` belonging to the declared container level `id`.
 *
 * NEVER `path[0]`, which is standing ruling 5g's general form: a container level's
 * POSITION is a property of the declaration and not a constant. MongoDB declares one
 * level, so the database IS the first segment here and every literal-index spelling
 * would be behaviour-identical on this engine - which is exactly why three of them
 * shipped across earlier providers and each was found a review later than the last. The
 * suite pins this with a two-level declaration swapped in through `getCapabilities` and
 * driven to the database name the driver was BOUND with.
 *
 * Both failure modes raise through one guard: a declaration carrying no level of this
 * `id`, and a path too short to hold it. Neither may fall through to `undefined`, which
 * would reach `MongoClient.db()` as the string "undefined" and quietly open a database
 * of that name - the driver accepts any string, so nothing downstream would complain.
 */
function containerSegment(
  capabilities: MongoCapabilities,
  path: readonly string[],
  id: ContainerLevelSpec["id"],
): string {
  const levels = declaredLevels(capabilities);
  const index = levels.findIndex((level) => level.id === id);
  const segment = index < 0 ? undefined : path.slice(0, levels.length)[index];
  if (segment === undefined) {
    throw new QueryError(
      `A MongoDB path needs a "${id}" container level and a segment for it; the declaration is ` +
        `[${levels.map((level) => level.id).join(", ")}] and the path is ${JSON.stringify(path)}`,
    );
  }
  return segment;
}

/**
 * The one database a container path names.
 *
 * The expected depth is read through `containerDepth()` and the segment NAMES come from
 * the declared level labels, so the check and its message are the same array and nothing
 * here can inherit a hardcoded 1. A path of another length is a caller that built it
 * from another engine's model, and it raises rather than reading a segment and carrying
 * on: an empty folder looks exactly like a database holding nothing, which is the worst
 * way to report a caller mistake.
 */
function containerDatabase(capabilities: MongoCapabilities, container: readonly string[]): string {
  assertContainerPathShape(capabilities, container, MONGODB_CONTAINER_PATH_ENGINE);
  return containerSegment(capabilities, container, "schema");
}

/**
 * Every declared kind seeded at zero, before any row is read.
 *
 * Seeding is what makes "this server has this kind and this database holds none" render
 * as a 0 badge. Building the record from the catalog rows alone would leave the kind out
 * entirely, and an absent kind already means something else and stronger: the server has
 * no such concept, so the tree draws no folder at all.
 */
function seedZeroCounts(kinds: readonly ObjectKindSpec[]): Record<string, KindCount> {
  return Object.fromEntries(kinds.map((kind) => [kind.id, { count: 0 } as KindCount]));
}

/**
 * The server's own sentence, verbatim, for a catalog read that was refused.
 *
 * Deliberately NOT through this provider's error mapping: that gives a THROWN error a
 * type and this product's prefix, and nothing here throws. The sentence is rendered to a
 * person as the reason a folder has no number, so prefixing it would put our words in
 * front of MongoDB's. A refused read is never 0 - measured, a role holding `read` on one
 * database answers `listCollections` on any other with "not authorized on <db> to
 * execute command { listCollections: 1 ... }", and reporting that as an empty database
 * would say nothing is there when nobody has looked.
 */
function refusalReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether a driver rejection is the SERVER's own error reply, rather than a transport failure
 * (#789 Phase 2).
 *
 * MEASURED against mongodb 7.6.0 and a MongoDB 8.2.12 container created for the measurement. A
 * server error reply rejects with `MongoServerError`: `name` and `constructor.name` are both
 * that, the prototype chain is `MongoServerError < MongoError < Error`, and an unauthorized
 * `listCollections` arrives that way carrying `code: 13`, `codeName: "Unauthorized"` and the
 * "not authorized on <db> to execute command { listCollections: 1, ... }" sentence. A TRANSPORT
 * failure rejects with something else entirely: nothing listening on the port gives
 * `MongoServerSelectionError` reading "connect ECONNREFUSED 127.0.0.1:27999"
 * (`MongoServerSelectionError < MongoSystemError < MongoError < Error`), an unroutable host gives
 * the same class reading "Socket 'connect' timed out after 1502ms", and a client closed
 * underneath the read gives `MongoNotConnectedError` reading "Client must be connected before
 * running operations".
 *
 * The two are not the same fact and must not arrive as the same document. On a refusal the
 * SERVER answered "no" and its sentence is the honest thing to show; on a transport failure
 * nobody answered at all, so presenting "connect ECONNREFUSED" as this object's own refusal
 * would be a symptom rendered as a fact about the object, with no raise and nothing to tell it
 * apart from a real `not authorized`. The same rule is written on the Redis read, which keys on
 * `ReplyError`.
 *
 * The NAME and not `instanceof`: the suite hands the session a stand-in for the driver's client,
 * whose errors are no instance of the driver's classes, and the name is the one fact both the real
 * driver and a double can carry.
 */
function isServerErrorReply(error: unknown): boolean {
  return error instanceof Error && error.name === "MongoServerError";
}

/** The code a server replies with for a command this user's roles do not grant: `Unauthorized`. */
const MONGODB_UNAUTHORIZED_CODE = 13;

/**
 * Whether a rejection is the server refusing this user the command (code 13), as it does `currentOp`, `serverStatus`
 * and `system.profile` to a user holding only `read` (measured on 7.0, 8.3.11 and 9.0.4).
 *
 * Told apart because "not allowed to look" is not "nothing there": answered as an empty list, a read-only user's
 * sessions and slow queries read as none, and a live Operate run on 2026-10-17 reported the server "idle with no
 * active sessions" while an admin saw 46.
 */
function isUnauthorizedReply(error: unknown): boolean {
  return isServerErrorReply(error) && (error as Error & { code?: unknown }).code === MONGODB_UNAUTHORIZED_CODE;
}

/**
 * WHICH KIND one `listCollections` row is, or `undefined` for a namespace the server
 * owns.
 *
 * THIS IS THE WHOLE 5f SEAM, in one function, because the catalog here is a command and
 * not a query. `countObjects` tallies its answers and `listObjects` filters on them, so
 * the count and the listing cannot be looking at different sets: there is no second
 * predicate for them to drift apart in, the way Oracle, MySQL, ClickHouse and Trino each
 * drifted in a WHERE clause on a first pass.
 *
 * "View versus everything else" and not "collection versus view". `type` has a third
 * measured value, "timeseries", and a `=== "collection"` test would drop such an object
 * from both answers at once - which keeps ruling 5f true while hiding an object a person
 * created. The fixture holds one so that spelling stays refuted.
 */
function mongoObjectKind(info: Document): string | undefined {
  const name = readText(info.name);
  if (name.startsWith(MONGODB_INTERNAL_PREFIX)) return undefined;
  return readText(info.type) === MONGODB_VIEW_TYPE ? MONGODB_KIND_VIEW : MONGODB_KIND_COLLECTION;
}

/**
 * The objects of one kind in one container, from one catalog answer, sorted.
 *
 * ONE function because `listObjects` and `describeObjects` must name exactly the same set
 * in exactly the same order: every caller joins the two answers on PATH, and a bounded bulk
 * read's membership is decided by this sort, so two spellings of it would let the batch
 * describe an object the listing does not name.
 *
 * Ordering is done here rather than relying on the server: `listCollections` returns rows
 * in no documented order (measured, two fresh containers holding one fixture answered `app`
 * in two different orders), and the tree addresses by path.
 */
function objectsFrom(container: readonly string[], kind: string, infos: readonly Document[]): DatabaseObject[] {
  const objects: DatabaseObject[] = [];
  for (const info of infos) {
    if (mongoObjectKind(info) !== kind) continue;
    const name = readText(info.name);
    objects.push({ path: [...container, name], name, kind });
  }
  return objects.sort((left, right) => comparePaths(left.path, right.path));
}

/**
 * The one part id and label a MongoDB source document carries (#789).
 *
 * One part, always, because one `listCollections` row holds the whole definition: there is
 * no MongoDB shape like an Oracle package's specification and body for a second part to be.
 */
const MONGODB_SOURCE_PART_ID = "definition";
const MONGODB_SOURCE_PART_LABEL = "Definition";

/** The indent the rendered definition is printed with. Two, as the rest of this product prints JSON. */
const MONGODB_SOURCE_INDENT = 2;

/**
 * MongoDB: no kind declares `attachedTo`, so the shape is always the declared level plus
 * the name, shared by `describeObject` and `readObjectSource` so both refuse the same
 * shape in the same words.
 */
const PATH_SHAPE_ENGINE: ObjectPathShapeEngine = {
  label: "A MongoDB",
  attachedSegment: "required",
};

/**
 * One catalog row's definition, rendered as MongoDB Extended JSON, or `undefined` when the
 * row carried none (#789).
 *
 * WHAT THE TEXT IS. `options` is the document `createCollection` was given, so this is the
 * whole definition and not a summary: `form: "complete"`. It is printed BY THIS PRODUCT
 * rather than handed back by the server, so `origin: "rendered"` - MongoDB stores no
 * statement for a view and there is nothing here anybody typed.
 *
 * THE WHOLE `options` DOCUMENT AND NOT TWO FIELDS OF IT, which is a measurement rather than
 * a preference. On MongoDB 8.2.12 a view created with a collation answers `options` carrying
 * `collation` beside `viewOn` and `pipeline`, expanded by the server from the two fields the
 * fixture asked for to ten. Rendering only the two would drop it while still claiming
 * `complete`. For an ordinary view `options` holds exactly `viewOn` and `pipeline`, so the
 * common case is unchanged. `tests/fixtures/docker/mongodb-init/01-object-fixture.js` builds both.
 *
 * EXTENDED JSON AND NOT `JSON.stringify`, and this one is a silent-loss measurement. A
 * pipeline may hold BSON values, and `JSON.stringify` renders a regular expression as `{}`:
 * measured, the fixture's `/^th/i` disappears with no error anywhere, which is a
 * reconstruction presented as an original by the exact route `origin` exists to prevent.
 * `BSON.EJSON.stringify` in RELAXED mode renders it as `$regularExpression` and a date as
 * `$date`, and for a pipeline holding no BSON value the two are byte-identical. Relaxed
 * rather than canonical because canonical prints every integer as `$numberInt`, which would
 * make an ordinary pipeline unreadable for the type fidelity a view definition does not turn
 * on.
 *
 * THE UNDEFINED ARM IS THE GUARD RECIPE RULE 6 ASKS FOR. A catalog row is a DOCUMENT, so a
 * misspelt field name reads as `undefined` rather than failing to compile, and rendering
 * `{}` over it would put an empty definition in a reader's editor. Both fields must be
 * present and of the right shape or the read reports a refusal instead. The reduced row that
 * carries neither is real but this provider cannot ask for it: measured on 8.2.12, a
 * `listCollections` answering name and type alone arrives only for
 * `{ nameOnly: true, authorizedCollections: true }`, and `collectionInfos()` sends neither
 * flag, so on a MongoDB server this arm is unreachable and the suite is what drives it.
 */
function renderedDefinition(info: Document): string | undefined {
  const options = info.options;
  if (typeof options !== "object" || options === null) return undefined;
  const definition = options as Document;
  if (typeof definition.viewOn !== "string" || definition.viewOn === "") return undefined;
  if (!Array.isArray(definition.pipeline)) return undefined;
  return mongodbDriver.BSON.EJSON.stringify(definition, undefined, MONGODB_SOURCE_INDENT, { relaxed: true });
}

// ============================================================================
// The session's connection, its options and its driver
// ============================================================================

/** The connection's TLS panel as the open context carries it (`TlsSettings` of the SDK's calls). */
export interface MongoTls {
  readonly mode: string;
  readonly caCert?: string;
  readonly clientCert?: string;
  readonly clientKey?: string;
  readonly rejectUnauthorized?: boolean;
}

/**
 * The connection a session opens: the open context's connection fields MongoDB reads, its TLS panel, and, through an
 * SSH tunnel, the tunnel's far end, which only Studio's host sets (`OpenContext.tunnelFarEnd`), since `host` and `port`
 * then name the tunnel's local forward.
 */
export interface MongoConnection {
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  readonly database?: string;
  readonly connectionString?: string;
  readonly authSource?: string;
  readonly ssl?: MongoTls;
  readonly tunnelFarEnd?: { readonly host: string; readonly port: number };
}

/** The pool the session's client opens, with the host's defaults filled in (`OpenContext.pool`). */
export interface MongoPool {
  readonly min: number;
  readonly max: number;
  readonly idleTimeout: number;
  readonly acquireTimeout: number;
}

/**
 * What the session is opened with beside its connection: the pool, and `queryTimeout`, the most milliseconds its
 * connect waits for a server before it answers the refusal the driver saw, the role the legacy provider's query
 * timeout had there.
 */
export interface MongoSessionOptions {
  readonly pool: MongoPool;
  readonly queryTimeout: number;
}

/** The execution profile the session is opened under, as the open's policy states it (`OpenContext.policy`). */
export interface MongoExecution {
  readonly readOnly?: boolean;
  readonly sendsStatements?: boolean;
}

/**
 * The driver's side the session is built on: the client constructor. The record hands the real driver's (`wire.ts`);
 * a test hands its stand-in, so no test replaces the driver module.
 */
export interface MongoDriver {
  readonly MongoClient: new (uri: string, options?: MongoClientOptions) => MongoClient;
}

/** What one command answers: its documents as rows under the union of their keys, and its time. */
export interface QueryResult {
  readonly rows: Record<string, unknown>[];
  readonly fields: string[];
  readonly rowCount: number;
  readonly executionTime: number;
}

/** The maintenance operations the legacy dispatch knows, the four the session declares among them. */
export type MaintenanceType = "vacuum" | "analyze" | "reindex" | "kill" | "optimize" | "check";

/** What a maintenance run answers. */
export interface MaintenanceResult {
  readonly success: boolean;
  readonly executionTime: number;
  readonly message: string;
}

/** One maintenance operation's own wording and placements, as the legacy capabilities declared them. */
interface MaintenanceOperationSpec {
  readonly label: string;
  readonly perEntity: boolean;
  readonly global: boolean;
}

/** The legacy provider's capabilities, which the object surface reads its model from. */
export interface MongoCapabilities {
  readonly queryLanguage: "json";
  readonly supportsExplain: boolean;
  readonly supportsExternalQueryLimiting: boolean;
  readonly supportsInlineRowEdit: boolean;
  readonly supportsTestDataGeneration: boolean;
  readonly supportsResultPagination: boolean;
  readonly supportsTransactions: boolean;
  readonly declaresForeignKeys: boolean;
  readonly supportsMaintenance: boolean;
  readonly maintenanceOperations: readonly MaintenanceType[];
  readonly maintenanceOperationSpecs: Readonly<Partial<Record<MaintenanceType, MaintenanceOperationSpec>>>;
  readonly supportsConnectionString: boolean;
  readonly defaultPort: number;
  readonly containerLevels: ContainerLevels;
  readonly containerPathShapes: "exact" | "prefixes";
  readonly objectKinds: readonly ObjectKindSpec[];
  readonly schemaRefreshPattern: string;
}

/** The legacy provider's labels, which the manifest's presentation states. */
export interface MongoLabels {
  readonly entityName: string;
  readonly entityNamePlural: string;
  readonly rowName: string;
  readonly rowNamePlural: string;
  readonly selectAction: string;
  readonly generateAction: string;
  readonly analyzeAction: string;
  readonly vacuumAction: string;
  readonly searchPlaceholder: string;
  readonly analyzeGlobalLabel: string;
  readonly analyzeGlobalTitle: string;
  readonly analyzeGlobalDesc: string;
  readonly vacuumGlobalLabel: string;
  readonly vacuumGlobalTitle: string;
  readonly vacuumGlobalDesc: string;
  readonly statementLanguage: string;
  readonly slowQueriesEmptyState: string;
}

/** A server name a TLS check reads: a host without the brackets an IPv6 literal is written in. */
function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

// ============================================================================
// MongoDB Session
// ============================================================================

export class MongoDBSession {
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connected = false;

  readonly config: MongoConnection;
  private readonly poolConfig: MongoPool;
  private readonly queryTimeout: number;
  private readonly driver: MongoDriver;

  /**
   * Whether this provider was opened to send an agent's statements: under an execution profile (`readOnly`) whose
   * acquisition calls `queryReadOnly` (`sendsStatements`). Only then does `connect()` prove the profile's boundary
   * (`verifyAgentProfile` in `agent-boundary.ts`), and only then does `queryReadOnly` answer.
   * The operations profile's acquisitions send no statement, so they open unverified, as every MongoDB connection did
   * before agent mode reached the engine, and the profiled cache, which keys on the profile, never hands such a handle
   * to a statement-sending one (`OpenPolicy.sendsStatements`).
   */
  private readonly readOnlyProfile: boolean;

  /**
   * Whether this provider was opened under any execution profile. Its client then retries no write, so a write the
   * server accepts is attempted once, and names itself to the server as the agent (`AGENT_COMMAND_COMMENT`), so the
   * server's own records of what it sent can be told from the editor's.
   */
  private readonly executionProfile: boolean;

  constructor(config: MongoConnection, options: MongoSessionOptions, execution: MongoExecution, driver: MongoDriver) {
    this.config = config;
    this.poolConfig = options.pool;
    this.queryTimeout = options.queryTimeout;
    this.driver = driver;
    this.executionProfile = execution.readOnly === true;
    this.readOnlyProfile = this.executionProfile && execution.sendsStatements === true;
    this.validate();
  }

  // ============================================================================
  // Provider Metadata
  // ============================================================================

  public getCapabilities(): MongoCapabilities {
    return {
      queryLanguage: "json",
      supportsExplain: false,
      supportsExternalQueryLimiting: false,
      // The query language is JSON commands, not SQL, so the inline row editor's
      // `UPDATE ... SET` has nothing here to run against (issue #269).
      supportsInlineRowEdit: false,
      // A different question from the flag above: the Generate Test Data dialog writes one
      // `insertMany` command, which a collection takes (#1468).
      supportsTestDataGeneration: true,
      // The console applies no offset (the manifest's execute honours none), so page two
      // would be page one. The find document's own `limit` stays the bound here.
      supportsResultPagination: false,
      // Multi-document transactions need a client session this provider does not hold.
      supportsTransactions: false,
      // MongoDB has no foreign key constraint at all, so the empty `foreignKeys` every
      // reading here answers is the engine's model rather than this database's shape. A
      // reader told only "none were found" would hedge over causes that do not apply
      // here (#414).
      declaresForeignKeys: false,
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum", "analyze", "check", "kill"],
      // `validate` and `compact` are both per-collection commands that this provider
      // also loops over `listCollections()` when no target is named, so both
      // placements are real. `dbCheck` is not looped and refuses to run without a
      // collection name, so it is offered on a collection row only (#496). `kill` is
      // `killOp` on a session row's opid, which neither a collection row nor a
      // whole-database card can supply (#1424).
      maintenanceOperationSpecs: {
        vacuum: { label: "Compact Collection", perEntity: true, global: true },
        analyze: { label: "Validate Collection", perEntity: true, global: true },
        check: { label: "Check Collection", perEntity: true, global: false },
        kill: { label: "Kill Operation", perEntity: false, global: false },
      },
      supportsConnectionString: true,
      defaultPort: 27017,
      containerLevels: MONGODB_CONTAINER_LEVELS,
      // Only the declared depth is an address: a partial path would leave a level unbound and
      // answer an empty folder. Read through `acceptedContainerShapes()` (#1147).
      containerPathShapes: "exact",
      objectKinds: MONGODB_OBJECT_KINDS,
      schemaRefreshPattern: '"operation"\\s*:\\s*"(insert|delete|update)',
    };
  }

  public getLabels(): MongoLabels {
    return {
      entityName: "Collection",
      entityNamePlural: "Collections",
      rowName: "document",
      rowNamePlural: "documents",
      selectAction: "Find Documents",
      generateAction: "Generate Find",
      analyzeAction: "Validate Collection",
      vacuumAction: "Compact Collection",
      searchPlaceholder: "Search collections or fields...",
      analyzeGlobalLabel: "Run Validate",
      analyzeGlobalTitle: "Validate Collections",
      analyzeGlobalDesc: "Checks collection structure and indexes integrity for all collections.",
      vacuumGlobalLabel: "Run Compact",
      vacuumGlobalTitle: "Compact Storage",
      vacuumGlobalDesc: "Defragments and compacts collection storage to reclaim disk space.",
      // Stated verbatim in the agent's plan contract, and needed for the reason the
      // search products needed theirs: told to write "one runnable statement in this
      // MongoDB database's own query language", a live plan run on 2026-08-22 wrote
      // mongosh - `db.orders.aggregate([{ $group: ... }])`. That is correct MongoDB
      // and unrunnable here, because `query()` parses the JSON command object and
      // nothing else, so what the user was handed was a plan they could not execute.
      // The sentence therefore carries the envelope itself and names the shell form
      // it excludes: naming only what the language IS did not survive contact with
      // the model's prior on Elasticsearch, and does not here either.
      //
      // Each operation is shown with the keys it takes and no others, because one envelope listing every key led live
      // runs on 2026-10-17 to put `filter` and `options` on an aggregate and `limit` on a findOne, each refused. And
      // the value syntax is said here, where both plan and agent mode read it: nothing told a model that a date is
      // `{"$date": ...}` and an ObjectId `{"$oid": ...}`, so runs filtered both as strings, matched nothing, and
      // reported zero orders and a missing event; a plan draft wrote mongosh's `ISODate(...)`, which is not JSON.
      statementLanguage:
        'the JSON command object this editor executes, one of {"collection": "<name>", "operation": "find", "filter": {...}, "options": {"projection": {...}, "sort": {...}, "skip": N, "limit": N}}, {"collection": "<name>", "operation": "findOne", "filter": {...}, "options": {"projection": {...}}}, {"collection": "<name>", "operation": "aggregate", "pipeline": [...]} (an aggregate takes no "filter" and no "options": write them as $match, $sort, $skip, $limit and $project stages), {"collection": "<name>", "operation": "count", "filter": {...}} and {"collection": "<name>", "operation": "distinct", "field": "<name>", "filter": {...}}, each with an optional "database": "<name>" (in the editor another database than the connected one; an agent run reads only the database its connection is bound to). A date is written {"$date": "2026-03-01T00:00:00Z"} and an ObjectId {"$oid": "<24 hex digits>"}, in a filter and in a pipeline alike: a plain string never equals a date or an ObjectId, so a filter that compares one with a string matches nothing. It is NOT mongosh shell syntax: a statement that starts with `db.`, or writes ISODate(...) or ObjectId(...), cannot be run here',
      // `getSlowQueries()` reads `system.profile`, which does not exist until the
      // profiler is switched on - so the empty panel is the ordinary case here, and it
      // used to name a PostgreSQL extension (#463).
      slowQueriesEmptyState:
        "Query stats come from the database profiler - run db.setProfilingLevel() to start recording into system.profile.",
    };
  }

  // ============================================================================
  // Validation
  // ============================================================================

  public validate(): void {
    if (!this.config.connectionString) {
      // No database check: it is only the default for a statement that names none, and
      // every statement the product writes names its own (#843).
      if (!this.config.host) {
        throw new DatabaseConfigError("Host or connection string is required for MongoDB");
      }
    }
  }

  // ============================================================================
  // Connection Management
  // ============================================================================

  public async connect(): Promise<void> {
    if (this.client && this.db) {
      return;
    }

    // The driver dials the hosts a connection string names, so beside an SSH tunnel it would reach the server past the
    // tunnel: refused here, before any socket opens. Core sets the far end only when it opened the tunnel.
    if (this.config.connectionString && this.config.tunnelFarEnd !== undefined) {
      throw new DatabaseConfigError(CONNECTION_STRING_BESIDE_TUNNEL);
    }

    // The refusal the driver's monitoring saw, kept from the heartbeat events the
    // client relays. When the request's deadline closes the client underneath a
    // connect that is still selecting, the wait queue is drained with
    // `MongoTopologyClosedError` (`topology.js`), which names no reason at all, so
    // without this the person is told "client closed" over the `ECONNREFUSED` the
    // driver already knew (#1573).
    let lastRefusal: Error | undefined;
    const onHeartbeatFailed = (event: mongodbDriver.ServerHeartbeatFailedEvent) => {
      lastRefusal = event.failure;
    };
    // The client this connect created, for the second close on the deadline path:
    // once the deadline has closed it, `this.client` is null and the settle handler
    // in the race below would otherwise have nothing to close again.
    let clientToClose: MongoClient | null = null;

    try {
      const connectionString = this.buildConnectionString();
      const options: MongoClientOptions = {
        maxPoolSize: this.poolConfig.max,
        minPoolSize: this.poolConfig.min,
        maxIdleTimeMS: this.poolConfig.idleTimeout,
        connectTimeoutMS: this.poolConfig.acquireTimeout,
        serverSelectionTimeoutMS: MONGODB_SERVER_SELECTION_TIMEOUT_MS,
        ...this.buildTLSOptions(),
        ...(this.executionProfile ? { retryWrites: false, appName: AGENT_COMMAND_COMMENT } : {}),
      };

      this.client = new this.driver.MongoClient(connectionString, options);
      this.client.on("serverHeartbeatFailed", onHeartbeatFailed);
      clientToClose = this.client;

      // The request's own bound on this connect (#1573). `serverSelectionTimeoutMS`
      // is client-wide and has to clear a replica set election, so the driver holds
      // a closed port for its full 30 s (#1458, #1518). `queryTimeout` is the
      // deadline the request that started this connect already carries, so the race
      // answers within it while every later operation keeps the 30 s election bound.
      const connecting = this.client.connect();
      let timedOut = false;
      const deadline = new Promise<"deadline">((resolve) => {
        const timer = setTimeout(() => {
          timedOut = true;
          resolve("deadline");
        }, this.queryTimeout);
        // The connect settled first: the timer must not hold the process open.
        // When the deadline had already won, the settled connect closes the
        // client a second time: over `mongodb+srv` the first close can land
        // before the topology exists (`MongoClient._connect` resolves SRV
        // before it creates the topology and never checks `hasBeenClosed`),
        // so the topology created afterwards stays open. `finally` covers both
        // settle outcomes; the catch below owns the cleanup when the driver
        // refuses before the deadline.
        connecting
          .finally(() => {
            if (timedOut) {
              void clientToClose?.close().catch(() => {});
            } else {
              clearTimeout(timer);
            }
          })
          .catch(() => {});
      });
      const first = await Promise.race([connecting, deadline]);
      if (first !== "deadline" && !timedOut) {
        await connecting;

        // Get database name from connection string or config
        const dbName = this.getDatabaseName();
        this.db = this.client.db(dbName);

        // Test connection
        await this.db.command({ ping: 1 });

        // A connection that will send an agent's statements proves the boundary before it is used:
        // the server is MongoDB, its user holds only reads of this database, and the server
        // enforces that (`verifyAgentProfile`). A refusal is an `ExecutionProfileError`, which the
        // run reads as its own refusal with advice rather than as a broken connection.
        if (this.readOnlyProfile) {
          await verifyAgentProfile(this.client, dbName, {
            maxTimeMS: AGENT_VERIFY_MAX_TIME_MS,
            hosts: agentHostsOf(this.client),
          });
        }

        this.setConnected(true);
        return;
      }
    } catch (error) {
      // A profile verdict is not a connection failure and must not be wrapped as one:
      // the refusal's own deny code (`PROFILE_PRIVILEGES_TOO_BROAD`, `PROFILE_SERVER_UNENFORCED`
      // and the rest) is what the run reads to name its reason and the advice, and a
      // `ConnectionError` here would bury it in "failed to connect". The client still
      // closes below before it is rethrown.
      const isProfileVerdict = error instanceof ExecutionProfileError;
      this.setConnected(false);
      // The error path must leave no client behind (#1573): `connect()` used to keep
      // `this.client` set while `this.db` stayed null, so a later `connect()` found
      // the half-open one and returned as if it were connected.
      if (this.client) {
        const client = this.client;
        this.client = null;
        this.db = null;
        await client.close().catch(() => {});
      }
      if (isProfileVerdict) throw error;
      throw new ConnectionError(`Failed to connect to MongoDB: ${error instanceof Error ? error.message : error}`);
    }

    // The request's deadline closed this connect (#1573). Reached only on the timed
    // out path, outside the catch above so the refusal is not wrapped twice.
    // Draining the selection wait queue with `MongoTopologyClosedError` is what
    // `Topology.close()` does (`Topology.close` in mongodb 7.7.0's `lib/sdam/topology.js`), so the in-flight connect
    // rejects on its own. The client is closed again once the connect settles
    // (`connecting.then` in the race above), so no client and no socket outlives
    // the request even when the first close lands during the SRV window and is a
    // no-op (`mongo_client.js`, see above).
    const refusal = lastRefusal?.message ?? `timed out after ${this.queryTimeout} ms`;
    const client = this.client;
    this.client = null;
    this.db = null;
    this.setConnected(false);
    void client?.close().catch(() => {});
    throw new ConnectionError(`Failed to connect to MongoDB: ${refusal}`);
  }

  public async disconnect(): Promise<void> {
    if (this.client) {
      try {
        await this.client.close();
      } finally {
        this.client = null;
        this.db = null;
        this.setConnected(false);
      }
    }
  }

  /**
   * `tls`, `ca`, `cert`, `key` and `rejectUnauthorized` are all on the driver's own
   * allow-list of TLS options (`LEGAL_TLS_SOCKET_OPTIONS` in mongodb/lib/cmap/connect.js)
   * and reach `tls.connect` under Node's names, so the connection form's material maps
   * the same way it does for PostgreSQL, MySQL and Couchbase. `require` encrypts
   * without checking the chain, because a self-hosted replica set presents a
   * self-signed certificate; the verifying modes check it. An explicit flag wins.
   *
   * Unlike `authSource`, this is applied with a pasted `connectionString` as well: the
   * URI is returned verbatim so a `tls=` cannot be appended to it, but the options
   * object is a second channel the driver reads, and the dialog shows the SSL panel in
   * connection-string mode too.
   *
   * Through an SSH tunnel, the options also carry the server name and the check of the server's
   * certificate for the tunnel's far end (`tlsIdentityOptions`), since the URI names the local forward
   * core wrote into `host` and the driver checks each server against the host it dials. Directly,
   * neither: the driver checks each replica set member against the name it dials, and one name
   * bound for every connection would refuse every member but one.
   */
  private buildTLSOptions(): MongoClientOptions {
    const ssl = this.config.ssl;
    if (!ssl || ssl.mode === "disable") return {};

    const options: MongoClientOptions = {
      tls: true,
      // `require` encrypts without checking; every other mode verifies. `verify-system`
      // does it against the runtime's own trust store, which is what an Atlas / `tls=true`
      // paste needs - no `ca` is set below unless the form carries one (D26).
      rejectUnauthorized: ssl.rejectUnauthorized ?? ssl.mode !== "require",
    };
    if (ssl.caCert) options.ca = ssl.caCert;
    if (ssl.clientCert) options.cert = ssl.clientCert;
    if (ssl.clientKey) options.key = ssl.clientKey;
    const farEnd = this.config.tunnelFarEnd;
    if (farEnd === undefined) return options;
    if (farEnd.host === "") {
      throw new DatabaseConfigError(
        "The SSH tunnel's far end names no host, so there is no name to check the server's certificate against.",
      );
    }
    return { ...options, ...tlsIdentityOptions(unbracketed(farEnd.host)) };
  }

  private buildConnectionString(): string {
    if (this.config.connectionString) {
      return this.config.connectionString;
    }

    const auth =
      this.config.user && this.config.password
        ? `${encodeURIComponent(this.config.user)}:${encodeURIComponent(this.config.password)}@`
        : "";

    const host = this.config.host || "localhost";
    const port = this.config.port || 27017;
    // Empty when none is configured. The path database is also the driver's default auth
    // database, so a stand-in such as `test` would authenticate against it instead of
    // `admin`, the driver's own default for an empty path (#843).
    const database = this.config.database || "";

    // The database the credentials live in, which is not always the one being opened:
    // without it the driver authenticates against the database in the path, so users
    // in `admin` and data elsewhere - the ordinary deployment - failed as a
    // credentials error. A pasted connection string returned above carries its own.
    const authSource = this.config.authSource ? `?authSource=${encodeURIComponent(this.config.authSource)}` : "";

    return `mongodb://${auth}${host}:${port}/${database}${authSource}`;
  }

  private getDatabaseName(): string {
    if (this.config.database) {
      return this.config.database;
    }

    // The URI's path, after the authority. The authority cannot hold a `/` (a password
    // carrying one is percent-encoded), so the first `/` after `://` starts the path. A
    // pattern over the whole string took the host of `mongodb://host:27017` as the name.
    if (this.config.connectionString) {
      const match = this.config.connectionString.match(/^[^:]+:\/\/[^/]*\/([^?]+)/);
      if (match) {
        return match[1];
      }
    }

    return "test";
  }

  // ============================================================================
  // Query Execution
  // ============================================================================

  /**
   * Execute a MongoDB query
   * Accepts JSON-formatted MQL queries
   *
   * @example
   * // Find documents
   * {"collection": "users", "operation": "find", "filter": {"age": {"$gt": 18}}, "options": {"limit": 10}}
   *
   * // Aggregate
   * {"collection": "orders", "operation": "aggregate", "pipeline": [{"$group": {"_id": "$status", "count": {"$sum": 1}}}]}
   *
   * // Insert
   * {"collection": "users", "operation": "insertOne", "documents": [{"name": "John", "email": "john@example.com"}]}
   */
  public async query(queryStr: string): Promise<QueryResult> {
    this.ensureConnected();

    const { result, executionTime } = await this.measureExecution(async () => {
      try {
        const query = this.parseQuery(queryStr);
        // #843: a statement may name the database it runs in. `this.db` is the
        // connected database and nothing else, so a collection in another database
        // read the same-named collection of the connected one instead.
        const db = query.database !== undefined ? this.client!.db(query.database) : this.db!;
        const collection = db.collection(query.collection);

        if (!SUPPORTED_OPERATIONS.has(query.operation)) {
          throw new QueryError(`Unsupported operation: ${query.operation}`);
        }

        let rows: Document[] = [];
        let affectedCount = 0;

        switch (query.operation) {
          case "find": {
            const cursor = collection.find(query.filter || {});
            if (query.options?.projection) cursor.project(query.options.projection);
            if (query.options?.sort) cursor.sort(query.options.sort);
            if (query.options?.skip) cursor.skip(query.options.skip);
            if (query.options?.limit) cursor.limit(query.options.limit);
            else cursor.limit(100); // Default limit
            try {
              rows = await cursor.toArray();
            } finally {
              await cursor.close();
            }
            break;
          }

          case "findOne": {
            const doc = await collection.findOne(query.filter || {}, {
              projection: query.options?.projection,
            });
            rows = doc ? [doc] : [];
            break;
          }

          case "aggregate":
            rows = await collection.aggregate(query.pipeline || []).toArray();
            break;

          case "count":
            const count = await collection.countDocuments(query.filter || {});
            rows = [{ count }];
            break;

          case "distinct": {
            // Named, and required. The field used to be the FIRST KEY of
            // `options.projection` with `_id` as the fallback, which meant
            // `{"operation":"distinct","field":"category"}` - the driver's own
            // spelling - answered 120 rows of `_id` on a live probe (2026-08-22,
            // 120 products in five categories). A plausible list is worse than an
            // error, so the projection spelling is gone rather than aliased:
            // nothing in the product generates a `distinct`.
            const field = query.field;
            if (typeof field !== "string" || field.length === 0) {
              throw new QueryError('distinct requires a "field": the name of the field to collect values of');
            }
            const values = await collection.distinct(field, query.filter || {});
            rows = values.map((v) => ({ [field]: v }));
            break;
          }

          case "insertOne":
            if (!query.documents || query.documents.length === 0) {
              throw new QueryError("Document is required for insertOne");
            }
            const insertOneResult = await collection.insertOne(query.documents[0]);
            rows = [{ insertedId: insertOneResult.insertedId, acknowledged: insertOneResult.acknowledged }];
            affectedCount = insertOneResult.acknowledged ? 1 : 0;
            break;

          case "insertMany":
            if (!query.documents || query.documents.length === 0) {
              throw new QueryError("Documents are required for insertMany");
            }
            const insertManyResult = await collection.insertMany(query.documents);
            rows = [{ insertedCount: insertManyResult.insertedCount, insertedIds: insertManyResult.insertedIds }];
            affectedCount = insertManyResult.insertedCount;
            break;

          case "updateOne":
            if (!query.update) {
              throw new QueryError("Update document is required for updateOne");
            }
            const updateOneResult = await collection.updateOne(query.filter || {}, query.update);
            rows = [{ matchedCount: updateOneResult.matchedCount, modifiedCount: updateOneResult.modifiedCount }];
            affectedCount = updateOneResult.modifiedCount;
            break;

          case "updateMany":
            if (!query.update) {
              throw new QueryError("Update document is required for updateMany");
            }
            const updateManyResult = await collection.updateMany(query.filter || {}, query.update);
            rows = [{ matchedCount: updateManyResult.matchedCount, modifiedCount: updateManyResult.modifiedCount }];
            affectedCount = updateManyResult.modifiedCount;
            break;

          case "deleteOne":
            const deleteOneResult = await collection.deleteOne(query.filter || {});
            rows = [{ deletedCount: deleteOneResult.deletedCount }];
            affectedCount = deleteOneResult.deletedCount;
            break;

          case "deleteMany":
            const deleteManyResult = await collection.deleteMany(query.filter || {});
            rows = [{ deletedCount: deleteManyResult.deletedCount }];
            affectedCount = deleteManyResult.deletedCount;
            break;
        }

        // Convert ObjectId to string for display
        const serializedRows = rows.map((row) => this.serializeDocument(row));

        return {
          // Documents of one collection need not share keys, so the columns are every
          // document's keys, not the first one's, and an empty key is named (the SDK's rows helpers).
          ...uniquelyKeyedRows(unionFields(serializedRows), serializedRows),
          affectedCount,
        };
      } catch (error) {
        if (error instanceof QueryError) throw error;
        throw mapMongoError(error);
      }
    });

    return {
      rows: result.rows,
      fields: result.fields,
      rowCount: result.rows.length || result.affectedCount,
      executionTime,
    };
  }

  /**
   * The agent read-only execution profile's statement path (issue #1614).
   *
   * The statement is read once, by the command reader the run's tool path admits it with (`readMongoCommand` in
   * `envelope.ts`): the provider reads the text again rather than trusting the caller, so a statement that reached
   * this method any other way meets the same refusal the model would. Its Extended JSON values are then revived by the
   * editor's own rules (`reviveEnvelope`), and the read runs under the profile's bounds (`readMongoForAgent` in
   * `agent-read.ts`): in the database the connection is bound to, `maxTimeMS` and a deadline this provider owns, a
   * server-side row bound, and the row and byte budgets on the documents as they arrive.
   *
   * The connection was verified at open (`verifyAgentProfile`): the server is MongoDB, its user holds only reads of
   * this database, and the server enforces that. Refused outside that profile: a provider nobody verified has no
   * boundary to run agent semantics on, and `query()`'s own envelope accepts writes this path must never send.
   */
  public async queryReadOnly(
    statement: string,
    budget: ReadOnlyStatementBudget,
    mode: "execute" | "estimate-plan" = "execute",
  ): Promise<QueryResult> {
    this.ensureConnected();
    this.assertOpenedToSendStatements();
    const reading = readMongoCommand(statement);
    if (!reading.ok) {
      throw new RefusedBeforeSendError(reading.message);
    }
    const envelope = reviveEnvelope(reading.envelope);
    const read = await readMongoForAgent(this.client!, this.getDatabaseName(), envelope, budget, mode);
    return {
      rows: read.rows,
      fields: read.fields,
      rowCount: read.rowCount,
      executionTime: read.executionTime,
    };
  }

  /**
   * The `profile` curated reading of one collection of the database the connection is bound to (`profile.ts`): its
   * fields inferred from a sample of at most `OBJECT_SAMPLE_SIZE` of its documents by the rule the inventory is
   * inferred by (`inferSchemaFromDocuments`), read with the agent's comment and the budget's time as its `maxTimeMS`,
   * and then one `$group` counting them in the time the sample left, sent through the agent's bounded read
   * (`queryReadOnly`), so the counts are read as every agent command is. The sample's documents never leave this method; only its field paths and types do.
   * Refused outside the agent read-only profile, as `queryReadOnly` is.
   */
  public async profileCollectionReadOnly(collection: string, budget: ReadOnlyStatementBudget): Promise<QueryResult> {
    this.ensureConnected();
    this.assertOpenedToSendStatements();
    assertReadOnlyBudget(budget);
    const startedAt = Date.now();
    const sample = await this.client!.db(this.getDatabaseName())
      .collection(collection)
      .find({}, { maxTimeMS: budget.statementTimeoutMs, comment: AGENT_COMMAND_COMMENT })
      .limit(OBJECT_SAMPLE_SIZE)
      .toArray()
      .catch((error: unknown) => {
        throw mapMongoError(error);
      });
    const fields = this.inferSchemaFromDocuments(sample).map(({ name, type }) => ({ name, type }));
    // The count is handed the time the sample left, so the reading as a whole stays within the budget's time.
    const left = Math.max(1, budget.statementTimeoutMs - (Date.now() - startedAt));
    const counted = await this.queryReadOnly(collectionProfileCommand(collection, fields), {
      ...budget,
      statementTimeoutMs: left,
    });
    const rows = collectionProfileRows(fields, counted.rows);
    return {
      fields: [...COLLECTION_PROFILE_COLUMNS],
      rows: rows.map((row) => Object.fromEntries(COLLECTION_PROFILE_COLUMNS.map((name, at) => [name, row[at]]))),
      rowCount: rows.length,
      executionTime: Date.now() - startedAt,
    };
  }

  /** Refuses the agent's reads on a provider not opened to send statements: it carries no proven boundary. */
  private assertOpenedToSendStatements(): void {
    if (!this.readOnlyProfile) {
      throw new QueryError("Read-only execution requires a provider opened under the agent read-only profile");
    }
  }

  private parseQuery(queryStr: string): MongoQuery {
    try {
      const parsed = parseExtendedJson(queryStr.trim());

      if (!parsed.collection) {
        throw new QueryError("Collection name is required in query");
      }
      if (!parsed.operation) {
        throw new QueryError("Operation is required in query (find, findOne, aggregate, etc.)");
      }
      // Refused rather than handed to `MongoClient.db()`, which opens any string it is
      // given: a database that does not exist answers every read with 0 rows.
      if (parsed.database !== undefined && (typeof parsed.database !== "string" || parsed.database.length === 0)) {
        throw new QueryError('"database" must be a non-empty string: the database the command runs in');
      }

      return parsed as MongoQuery;
    } catch (error) {
      if (error instanceof QueryError) throw error;
      throw new QueryError(
        `Invalid MongoDB query format. Expected JSON with "collection" and "operation" fields. Example: {"collection": "users", "operation": "find", "filter": {}}`,
      );
    }
  }

  private serializeDocument(doc: Document): Record<string, unknown> {
    return serializeMongoDocument(doc);
  }

  // ============================================================================
  // Schema Operations
  // ============================================================================

  private inferSchemaFromDocuments(docs: Document[]): ColumnSchema[] {
    const fieldTypes = new Map<string, Set<string>>();
    // In how many sampled documents each path is present. MongoDB declares no
    // nullability, so a field is empty in two ways: absent, or present as `null`.
    // Counting only the second marked a field most documents lack as NOT NULL (#1456).
    // `_id` follows the same rule: present and non-null in every document of an ordinary
    // collection, so not nullable there, but a `{_id: null}` document or a `$group` view
    // answers null, and a fixed "never nullable" would contradict the sample.
    const fieldPresence = new Map<string, number>();

    for (const doc of docs) {
      this.extractFieldTypes(doc, "", fieldTypes, fieldPresence);
    }

    const columns: ColumnSchema[] = [];

    for (const [fieldName, types] of fieldTypes) {
      const typeArray = Array.from(types);
      const type = typeArray.length === 1 ? typeArray[0] : `mixed(${typeArray.join("|")})`;

      columns.push({
        name: fieldName,
        type,
        nullable: (fieldPresence.get(fieldName) ?? 0) < docs.length || types.has("null") || types.has("undefined"),
        isPrimary: fieldName === "_id",
        // No `defaultValue`: MongoDB declares none, and a member present as undefined is outside the value codec's
        // domain, so it would not cross the contract's frames (the legacy object carried one, which JSON dropped).
      });
    }

    // Sort: _id first, then alphabetically
    columns.sort((a, b) => {
      if (a.name === "_id") return -1;
      if (b.name === "_id") return 1;
      return a.name.localeCompare(b.name);
    });

    // Bounded AFTER sorting, so what survives is a deterministic prefix rather than
    // whichever fields the sampled documents happened to mention first - and `_id`,
    // the field every generated statement addresses, always survives. The bound
    // exists because nesting multiplies: a document with 60 subdocuments of 10 fields
    // each is 661 rows in the schema tree and 661 lines in a model's context window,
    // for one collection.
    return columns.slice(0, MAX_INFERRED_FIELDS);
  }

  private extractFieldTypes(
    doc: Document,
    prefix: string,
    fieldTypes: Map<string, Set<string>>,
    fieldPresence: Map<string, number>,
    depth = 1,
  ): void {
    for (const [key, value] of Object.entries(doc)) {
      const fieldName = prefix ? `${prefix}.${key}` : key;

      if (!fieldTypes.has(fieldName)) {
        fieldTypes.set(fieldName, new Set());
      }
      // Once per document: keys are unique within a (sub)document and arrays are not descended.
      fieldPresence.set(fieldName, (fieldPresence.get(fieldName) ?? 0) + 1);

      const type = this.getMongoType(value);
      fieldTypes.get(fieldName)!.add(type);

      // Descend into subdocuments, because `shipping.city` is a field name in this
      // engine's own query language and a schema that stops at `shipping: object`
      // does not name it. That absence is not only cosmetic: the same inventory
      // grounds an agent plan run, and a run on 2026-08-22 grouped by
      // `$shipping.region` - a path the database does not have - which MongoDB
      // answers with a single null group rather than an error, so the plan read as
      // runnable and was silently wrong.
      //
      // `getMongoType` has already ruled out every object that is really a scalar
      // (Date, ObjectId, Binary, Decimal128) and arrays, which are deliberately left
      // closed: `items.sku` addresses one value PER ARRAY ENTRY, so it does not mean
      // on an array what the same syntax means on a subdocument, and listing it
      // beside the others would invite exactly that confusion.
      if (type === "object" && depth < MAX_NESTED_FIELD_DEPTH) {
        this.extractFieldTypes(value as Document, fieldName, fieldTypes, fieldPresence, depth + 1);
      }
    }
  }

  private getMongoType(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (Array.isArray(value)) return "array";
    if (value instanceof Date) return "date";
    if (value instanceof ObjectId) return "objectId";
    if (typeof value === "object" && uuidText(value) !== null) return "uuid";
    if (value instanceof Binary) return "binary";
    if (value instanceof Decimal128) return "decimal";
    if (value instanceof RegExp) return "regex";
    // Every BSON class is a scalar, so inference never descends into a Long's `high` and `low`
    // or a Timestamp's (#1423). An unlisted class keeps its own name, still a scalar.
    if (typeof value === "object") {
      const bsonType = bsonTypeOf(value);
      return bsonType === undefined ? "object" : (BSON_TYPE_NAMES[bsonType] ?? bsonType);
    }
    return typeof value;
  }

  // ============================================================================
  // Health & Monitoring
  // ============================================================================

  public async getHealth(): Promise<HealthInfo> {
    this.ensureConnected();

    try {
      const serverStatus = await this.db!.admin().serverStatus();
      const dbStats = await this.db!.stats();

      // Get current operations
      const currentOps = await this.db!.admin().command({ currentOp: 1 });

      const activeSessions: ActiveSession[] = (currentOps.inprog || [])
        .slice(0, 10)
        .map((op: Record<string, unknown>) => ({
          pid: op.opid || "N/A",
          user: op.client || "N/A",
          database: op.ns || this.getDatabaseName(),
          state: op.active ? "active" : "idle",
          query: JSON.stringify(op.command || {}).substring(0, 100),
          duration:
            typeof op.microsecs_running === "number" && op.microsecs_running > 0
              ? `${(op.microsecs_running / 1000000).toFixed(2)}s`
              : "N/A",
        }));

      const slowQueries: SlowQuery[] = [];

      // Try to get slow query info from profiler
      try {
        const profilerDocs = await this.db!.collection("system.profile").find({}).sort({ ts: -1 }).limit(5).toArray();

        for (const doc of profilerDocs) {
          slowQueries.push({
            query: JSON.stringify(doc.command || doc.query || {}).substring(0, 100),
            calls: 1,
            avgTime: `${doc.millis || 0}ms`,
          });
        }
      } catch {
        slowQueries.push({
          query: "Profiler not enabled. Run db.setProfilingLevel(1) to enable.",
          calls: 0,
          avgTime: "N/A",
        });
      }

      const healthCacheHitRatio = wiredTigerCacheHitRatio(serverStatus.wiredTiger?.cache);

      // measuredNumber and a conditional spread, not `|| 0`, for the same reason
      // `HealthInfo.activeConnections` is optional: an API-compatible service - or any
      // deployment whose serverStatus answers without a `connections` section - publishes
      // no figure. `connections` is a network-layer field, so unlike `wiredTiger` above
      // its absence is not tied to the storage engine, and which deployments omit it is
      // not measured here. The agent's curated health reading forwards this key to
      // the model (`src/lib/agent/tools.ts` projects it with `?? null`), so a
      // fabricated 0 told the model a server it could not measure had nothing
      // connected. A server that really has 0 open connections keeps the 0.
      const currentConnections = measuredNumber(serverStatus.connections?.current);

      // The byte figure has the same two inputs, and this is the method whose reading
      // reaches the model - the curated `health` projection sends `databaseSize` verbatim
      // - so `dbStats.dataSize || 0` reported a `db.stats()` that answered without the
      // field as a measured "0 B". `HealthInfo.databaseSize` is a required string, and
      // "N/A" is the absence this method's own catch below already spells. MongoDB's
      // dbStats reference documents `dataSize` unconditionally (only the three
      // `freeStorage*` fields are gated, on the command's own `freeStorage: 1` option), so
      // this arm is not a deployment measured here; a database that really holds 0 bytes
      // still formats as "0 B".
      //
      // The figure is `dataSize + indexSize`, the same sum `getOverview()` publishes and
      // under the same omit-when-either-is-missing rule. The two are shown side by side -
      // the admin fleet view prints this one per row and adds the overview's bytes up as
      // its total, and the Monitoring Overview's DB Size card reads the overview's - so
      // publishing `dataSize` alone here made one MongoDB read two sizes at once.
      const dataSizeBytes = measuredNumber(dbStats.dataSize);
      const indexSizeBytes = measuredNumber(dbStats.indexSize);
      const healthDatabaseSize =
        dataSizeBytes === undefined || indexSizeBytes === undefined ? undefined : dataSizeBytes + indexSizeBytes;

      return {
        ...(currentConnections === undefined ? {} : { activeConnections: currentConnections }),
        databaseSize: healthDatabaseSize === undefined ? "N/A" : formatBytes(healthDatabaseSize),
        cacheHitRatio:
          healthCacheHitRatio === undefined
            ? CACHE_HIT_RATIO_UNAVAILABLE
            : `${formatCacheHitRatio(healthCacheHitRatio)}%`,
        slowQueries,
        activeSessions,
      };
    } catch {
      // A resolved HealthInfo on purpose, NOT a rethrow: `POST /api/db/health`
      // serialises what this resolves with and `POST /api/admin/fleet-health` reads
      // `healthy` from a read that returned, so rethrowing here would report a server
      // that is up as an error - the health-gate lockout class. What it must not do is
      // name a figure: nothing was read, so `activeConnections` is omitted entirely
      // rather than resolved as a measured 0.
      return {
        databaseSize: "N/A",
        cacheHitRatio: "N/A",
        slowQueries: [{ query: "Error fetching health info", calls: 0, avgTime: "N/A" }],
        activeSessions: [],
      };
    }
  }

  // ============================================================================
  // Maintenance Operations
  // ============================================================================

  /**
   * A maintenance command runs on the database the provider is bound to, and MongoDB has no
   * way to retarget one mid-command. A container naming a DIFFERENT database is refused
   * rather than quietly acted on against the bound one, which is what #843 is about; the
   * bound database itself is accepted so a caller that echoes it back still works.
   *
   * The comparison is against `getDatabaseName()`, the name `connect()` actually opened, and
   * not against `config.database` alone: a connection-string connection sets no
   * `config.database`, so comparing with it refused the database the provider IS bound to and
   * every per-collection button on that connection answered `bound to the database ""`.
   */
  private assertContainerIsBound(container?: string): void {
    const bound = this.getDatabaseName();
    if (container && container !== bound) {
      throw new QueryError(
        `This connection is bound to the database "${bound}", so it cannot run maintenance in "${container}".`,
      );
    }
  }

  /**
   * Runs `validate` or `compact` on every entry `listCollections()` answers, for the
   * whole-database actions that name no target (#1408).
   *
   * Views are skipped: the server refuses both commands on a view, and the first view
   * used to abort the validate loop with a 500, so neither the collections before it
   * nor the ones after it were reported. The test is view versus everything else, as in
   * `mongoObjectKind`, so a time series collection is attempted rather than
   * dropped. A refusal from any one collection is collected and named in the result
   * instead of ending the run, and the compact loop no longer swallows it into a bare
   * success.
   */
  private async maintainEachCollection(
    command: "validate" | "compact",
    verb: string,
  ): Promise<Omit<MaintenanceResult, "executionTime">> {
    const collections = await this.db!.listCollections().toArray();
    let done = 0;
    let views = 0;
    const failed: string[] = [];
    for (const coll of collections) {
      if (readText(coll.type) === MONGODB_VIEW_TYPE) {
        views++;
        continue;
      }
      try {
        await this.db!.command({ [command]: coll.name });
        done++;
      } catch (error) {
        failed.push(`${coll.name} (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    const parts = [`${verb} ${done} ${done === 1 ? "collection" : "collections"}`];
    if (views > 0) parts.push(`skipped ${views} ${views === 1 ? "view" : "views"}`);
    if (failed.length > 0) parts.push(`failed on ${failed.length}: ${failed.join(", ")}`);
    return { success: failed.length === 0, message: parts.join("; ") };
  }

  public async runMaintenance(
    type: MaintenanceOperation,
    target?: string,
    container?: string,
  ): Promise<MaintenanceResult> {
    this.assertContainerIsBound(container);
    this.ensureConnected();

    const { result, executionTime } = await this.measureExecution(async () => {
      try {
        // Callers pass unvalidated JSON, so the type is re-checked before dispatch
        // (same pattern as SUPPORTED_OPERATIONS in query()).
        if (!isSupportedMaintenance(type)) {
          throw new QueryError(`Unsupported maintenance type for MongoDB: ${type}`);
        }
        switch (type) {
          case "analyze":
            // Validate collection
            if (target) {
              await this.db!.command({ validate: target });
              return { success: true, message: `Validated collection: ${target}` };
            } else {
              return await this.maintainEachCollection("validate", "Validated");
            }

          case "reindex":
            // reIndex was removed in MongoDB 6.0+
            return {
              success: false,
              message: "Reindex is not supported in MongoDB 6.0+. Use compact instead to defragment collections.",
            };

          case "vacuum":
          case "optimize":
            // Compact collection (similar to vacuum)
            if (target) {
              await this.db!.command({ compact: target });
              return { success: true, message: `Compacted collection: ${target}` };
            } else {
              return await this.maintainEachCollection("compact", "Compacted");
            }

          case "check": {
            // Run dbCheck: requires a collection name as target
            if (!target) {
              throw new QueryError("Collection name is required for dbCheck operation");
            }
            const checkResult = await this.db!.command({ dbCheck: target });
            return {
              success: true,
              message: `Database check completed for ${target}: ${JSON.stringify(checkResult)}`,
            };
          }

          case "kill":
            if (!target) {
              throw new QueryError("Operation ID is required for kill operation");
            }
            await this.db!.admin().command({ killOp: 1, op: parseInt(target, 10) });
            return { success: true, message: `Killed operation: ${target}` };
        }
      } catch (error) {
        if (error instanceof QueryError) throw error;
        throw mapMongoError(error);
      }
    });

    return {
      success: result.success,
      executionTime,
      message: result.message,
    };
  }

  // ============================================================================
  // Monitoring Operations
  // ============================================================================

  public async getOverview(): Promise<DatabaseOverview> {
    this.ensureConnected();

    try {
      const serverStatus = await this.db!.admin().serverStatus();
      const dbStats = await this.db!.stats();
      const serverInfo = await this.db!.admin().command({ buildInfo: 1 });

      // Calculate uptime
      const uptimeSeconds = serverStatus.uptime || 0;
      const uptime = this.formatUptimeString(uptimeSeconds);

      // Get collection count
      const collections = await this.db!.listCollections().toArray();

      // The limit is what the server has plus what it is still willing to hand out.
      // A truthiness test read an exhausted pool (`available: 0`) as "not published"
      // and substituted 100 - a limit no server stated, which the Overview card then
      // divided the live connection count by. 0 is how every provider in this repo
      // spells "no limit published", and the card renders it as exactly that.
      //
      // `current` is also the connection count itself, and it stays optional for the
      // reason `getHealth()` above spells out: a deployment whose serverStatus answers
      // without a `connections` section publishes no figure, and `?.current || 0`
      // reported that as zero open connections - while destroying a genuinely idle
      // server's real 0 into the same value. The Overview card prints the figure and
      // its history plots one point per refresh, dropping absent samples and plotting
      // present ones, so a fabricated 0 became a flat line nobody measured.
      const current = measuredNumber(serverStatus.connections?.current);
      const available = measuredNumber(serverStatus.connections?.available);
      const maxConnections = current === undefined || available === undefined ? undefined : current + available;

      // `databaseSizeBytes` is optional and `|| 0` could not tell its two inputs apart:
      // a database that measures 0 bytes and a `db.stats()` that answers without
      // `dataSize` both arrived as a measured 0. MongoDB's dbStats reference documents
      // `dataSize` unconditionally - only the three `freeStorage*` fields are gated, on
      // the command's own `freeStorage: 1` option - so this arm is not a deployment
      // measured here; it is the absence the optional field exists to carry, and the
      // Storage tab keys its whole breakdown off the key being present.
      const dataSizeBytes = measuredNumber(dbStats.dataSize);
      const indexSizeBytes = measuredNumber(dbStats.indexSize);

      // The published size is the SUM of the two measures the collection rows are built
      // from, because it is the denominator of every share on the Storage tab and those
      // numerators carry both: a collection's row is `collStats.size +
      // collStats.totalIndexSize` (`getTableStats()`) and the Indexes card sums
      // `totalIndexSize`. `dataSize` alone left index bytes in the numerator only, so the
      // Indexes share and every collection carrying an index read far above 100% (measured
      // on MongoDB 8.2: 1062.8% and 354.7%). The reason for the sum is FIELD PARITY, and
      // MongoDB documents it: `dbStats.dataSize` and `dbStats.indexSize` are the
      // database-level sums of the collection-level `collStats.size` and
      // `collStats.totalIndexSize` - the two fields `getTableStats()` builds each row from -
      // so the database figure is exactly the sum of the row figures. `dbStats.totalSize` is
      // the other candidate and the wrong one: it is `storageSize + indexSize`, and
      // `storageSize` is the on-disk footprint including pre-allocated space, so it is not
      // the measure the rows are in. One absent addend is not a zero here: a sum of a
      // reading and a guess is not a reading, and `dataSize` alone is the state the shares
      // were wrong in.
      const databaseSizeBytes =
        dataSizeBytes === undefined || indexSizeBytes === undefined ? undefined : dataSizeBytes + indexSizeBytes;

      // Get index count
      let indexCount = 0;
      for (const coll of collections) {
        try {
          const indexes = await this.db!.collection(coll.name).indexes();
          indexCount += indexes.length;
        } catch {
          // Skip if can't get indexes
        }
      }

      return {
        version: `MongoDB ${serverInfo.version || "Unknown"}`,
        uptime,
        startTime: new Date(Date.now() - uptimeSeconds * 1000),
        ...(current === undefined ? {} : { activeConnections: current }),
        maxConnections: maxConnections ?? 0,
        databaseSize: databaseSizeBytes === undefined ? "N/A" : formatBytes(databaseSizeBytes),
        ...(databaseSizeBytes === undefined ? {} : { databaseSizeBytes }),
        tableCount: collections.length,
        indexCount,
      };
    } catch {
      // A resolved DatabaseOverview, NOT a rethrow: Studio's monitoring read
      // (`readDeclaredPanels`) reads this panel through `Promise.allSettled`, so a rethrow
      // would drop the whole overview in favour of an `errors.overview` entry instead of
      // the placeholders the tab renders. What it must not do is name a figure it did
      // not read, so BOTH optional fields - `activeConnections` and `databaseSizeBytes`
      // - are omitted entirely rather than resolved as measured 0s. `StorageTab.tsx`
      // keys its whole breakdown off `databaseSizeBytes !== undefined`: with the key
      // present as 0 it drew tables, indexes and an "Other (unattributed)" remainder
      // over a 0 B total, and that remainder is `0 - tables - indexes`, so a table read
      // that answered (it goes through `listCollections` + `collStats`, not
      // `serverStatus`) drove it negative - and the tab formats bytes with its own local
      // threshold cascade, whose last arm returns its input unchanged, so the remainder
      // read "-1536 B": a negative byte count drawn as a measurement (measured against
      // the cascade). Absent, the tab says "No storage size information available."
      //
      // The three figures below stay because their types leave nothing else: `0` MEANS
      // "no limit published" for `maxConnections` (its docblock in `types.ts` says
      // absence and zero are the same fact there), and `tableCount` / `indexCount` are
      // required numbers, so 0 is the only value available on a path that counted
      // nothing. Those two remain the one place this object states more than it read.
      return {
        version: "MongoDB Unknown",
        uptime: "N/A",
        maxConnections: 0,
        databaseSize: "N/A",
        tableCount: 0,
        indexCount: 0,
      };
    }
  }

  public async getPerformanceMetrics(): Promise<PerformanceMetrics> {
    this.ensureConnected();

    try {
      const serverStatus = await this.db!.admin().serverStatus();

      // Every reading below is optional on purpose: a metric nobody measured must
      // stay absent rather than arrive as a number the panels would then rate.
      const cache = serverStatus.wiredTiger?.cache;
      const cacheHitRatio = wiredTigerCacheHitRatio(cache);
      const bufferPoolUsage = wiredTigerCacheUsage(cache);

      // Queries per second from opcounters. A server that publishes no opcounters
      // has not counted zero operations, it has counted nothing.
      const opcounters = serverStatus.opcounters;
      const uptimeSeconds = measuredNumber(serverStatus.uptime);
      const totalOps =
        opcounters === undefined
          ? undefined
          : (measuredNumber(opcounters.query) ?? 0) +
            (measuredNumber(opcounters.insert) ?? 0) +
            (measuredNumber(opcounters.update) ?? 0) +
            (measuredNumber(opcounters.delete) ?? 0);

      return {
        ...(cacheHitRatio === undefined ? {} : { cacheHitRatio }),
        ...(totalOps === undefined || !uptimeSeconds ? {} : { queriesPerSecond: round2(totalOps / uptimeSeconds) }),
        ...(bufferPoolUsage === undefined ? {} : { bufferPoolUsage }),
        // MongoDB has no deadlocks to count: WiredTiger aborts and retries a write
        // conflict instead of holding two waiters. The 0 is a statement about the
        // engine, and it is only made when serverStatus answered at all.
        deadlocks: 0,
      };
    } catch {
      // serverStatus failed - an unprivileged user, a proxied deployment - so
      // nothing was measured and nothing is reported. This branch used to answer
      // the panel with a 99% cache hit ratio and three zeroes.
      return {};
    }
  }

  public async getSlowQueries(options?: { limit?: number }): Promise<SlowQueryStats[]> {
    this.ensureConnected();
    const limit = options?.limit ?? 10;

    try {
      // Try to get slow queries from system.profile
      const profilerDocs = await this.db!.collection("system.profile")
        .find({})
        .sort({ millis: -1 })
        .limit(limit)
        .toArray();

      return profilerDocs.map((doc) => ({
        query: JSON.stringify(doc.command || doc.query || {}).substring(0, 500),
        calls: 1,
        totalTime: doc.millis || 0,
        avgTime: doc.millis || 0,
        rows: doc.nreturned || 0,
      }));
    } catch (error) {
      if (isUnauthorizedReply(error)) {
        throw new PermissionDeniedError(
          "This connection's user may not read system.profile, where the profiler records slow operations (MongoDB 13 Unauthorized), so slow queries are unknown here, not absent.",
        );
      }
      // Profiler not enabled or system.profile doesn't exist
      return [];
    }
  }

  public async getActiveSessions(options?: { limit?: number }): Promise<ActiveSessionDetails[]> {
    this.ensureConnected();
    const limit = options?.limit ?? 50;

    try {
      const currentOps = await this.db!.admin().command({ currentOp: 1, $all: true });

      return (currentOps.inprog || []).slice(0, limit).map((op: Document) => {
        const microseconds = op.microsecs_running || 0;
        const durationMs = microseconds / 1000;
        // `currentOp.active` is the operation's own flag. The row shows that word, and the
        // cards count it: a statement in flight is Active, and one that is not is Idle.
        const state = op.active ? "active" : "idle";
        // An operation queued on a lock (`waitingForLock`) counts on Wait instead.
        const activity = op.waitingForLock ? "waiting" : state;

        return {
          pid: op.opid || "N/A",
          user: op.client || "N/A",
          database: op.ns?.split(".")[0] || this.getDatabaseName(),
          applicationName: op.appName || undefined,
          clientAddr: op.client?.split(":")[0] || undefined,
          state,
          activity,
          query: JSON.stringify(op.command || {}).substring(0, 500),
          duration: this.formatDurationString(durationMs),
          durationMs,
          waitEventType: op.waitingForLock ? "Lock" : undefined,
          waitEvent: op.lockStats ? "Acquiring lock" : undefined,
          // `$all` also answers rows `killOp` cannot end: an idle connection and a server thread carry no
          // opid, and a server job with one (`Checkpointer`, `JournalFlusher`) answers `killOp` with
          // "attempting to kill op" and keeps running, measured on MongoDB 9.0.2 (#1424). This read's own
          // `currentOp` is listed too and has finished before anyone can click it. Only another client's
          // operation is offered Terminate.
          ...(op.opid === undefined || !op.client || op.command?.currentOp !== undefined ? { terminable: false } : {}),
        };
      });
    } catch (error) {
      if (isUnauthorizedReply(error)) {
        throw new PermissionDeniedError(
          "This connection's user may not run currentOp (MongoDB 13 Unauthorized), so the active sessions are unknown here, not absent.",
        );
      }
      return [];
    }
  }

  public async getTableStats(): Promise<TableStats[]> {
    this.ensureConnected();

    const collections = await this.db!.listCollections().toArray();
    const stats: TableStats[] = [];

    // A time series collection is listed TWICE: the collection itself (`type:
    // "timeseries"`) and the server's own bucket collection, `system.buckets.<name>`, and
    // `collStats` answers the same bytes for both. Counting both put the collection's bytes
    // into the rows twice, so the figures the Storage tab divides summed past
    // `dbStats.dataSize + dbStats.indexSize`, every share read above 100% and the "Other
    // (unattributed)" remainder went negative (measured on `mongo:8`: 110334 B of rows
    // against a 105066 B total, #1455). Which rows are one collection is read from the
    // listing itself rather than assumed: the bucket is skipped only when this same answer
    // also reported the time series collection it belongs to.
    const timeseriesCollections = new Set<string>();
    for (const info of collections) {
      if (readText(info.type) === MONGODB_TIMESERIES_TYPE) timeseriesCollections.add(readText(info.name));
    }

    for (const collInfo of collections) {
      const collName = collInfo.name;

      // `system.buckets.<name>` is the storage behind the time series collection `<name>`,
      // which this answer already lists, and the two are one collection to a reader.
      if (
        collName.startsWith(MONGODB_TIMESERIES_BUCKET_PREFIX) &&
        timeseriesCollections.has(collName.slice(MONGODB_TIMESERIES_BUCKET_PREFIX.length))
      ) {
        continue;
      }

      // Every other namespace the server reserves, `system.views` included. The object
      // browser already skips these through `MONGODB_INTERNAL_PREFIX`; Monitoring was
      // listing them as tables (#1428). `systemetrics` does not start with the prefix
      // and stays.
      if (collName.startsWith(MONGODB_INTERNAL_PREFIX)) continue;

      try {
        const collStats = await this.db!.command({ collStats: collName });

        stats.push({
          schemaName: this.getDatabaseName(),
          tableName: collName,
          rowCount: collStats.count || 0,
          tableSize: formatBytes(collStats.size || 0),
          tableSizeBytes: collStats.size || 0,
          indexSize: formatBytes(collStats.totalIndexSize || 0),
          // `collStats.totalIndexSize` is a byte count the server measured; it was formatted for
          // display and then dropped, leaving the storage panel with no index total to add up.
          indexSizeBytes: collStats.totalIndexSize || 0,
          totalSize: formatBytes((collStats.size || 0) + (collStats.totalIndexSize || 0)),
          totalSizeBytes: (collStats.size || 0) + (collStats.totalIndexSize || 0),
        });
      } catch {
        // Skip if can't get stats for this collection
      }
    }

    // Sort by total size descending
    return stats.sort((a, b) => b.totalSizeBytes - a.totalSizeBytes);
  }

  public async getIndexStats(): Promise<IndexStats[]> {
    this.ensureConnected();

    const collections = await this.db!.listCollections().toArray();
    const stats: IndexStats[] = [];

    for (const collInfo of collections) {
      const collName = collInfo.name;
      const collection = this.db!.collection(collName);

      try {
        // Get index stats using aggregation
        const indexStatsDocs = await collection.aggregate([{ $indexStats: {} }]).toArray();

        // Get index definitions
        const indexes = await collection.indexes();

        for (const idx of indexes) {
          const indexStats = indexStatsDocs.find((s) => s.name === idx.name);

          stats.push({
            schemaName: this.getDatabaseName(),
            tableName: collName,
            indexName: idx.name || "unknown",
            indexType: idx.key ? (Object.values(idx.key).includes("text") ? "text" : "btree") : "btree",
            columns: Object.keys(idx.key || {}),
            isUnique: idx.unique || false,
            isPrimary: idx.name === "_id_",
            indexSize: "N/A",
            indexSizeBytes: 0,
            scans: indexStats?.accesses?.ops || 0,
          });
        }
      } catch {
        // Skip if can't get index stats for this collection
      }
    }

    return stats;
  }

  public async getStorageStats(): Promise<StorageStats[]> {
    this.ensureConnected();

    const stats: StorageStats[] = [];

    try {
      const dbStats = await this.db!.stats();
      const serverStatus = await this.db!.admin().serverStatus();

      // Database data size
      stats.push({
        name: "Data",
        location: this.getDatabaseName(),
        size: formatBytes(dbStats.dataSize || 0),
        sizeBytes: dbStats.dataSize || 0,
      });

      // Index size
      stats.push({
        name: "Indexes",
        size: formatBytes(dbStats.indexSize || 0),
        sizeBytes: dbStats.indexSize || 0,
      });

      // Storage size (includes pre-allocated space)
      stats.push({
        name: "Storage",
        size: formatBytes(dbStats.storageSize || 0),
        sizeBytes: dbStats.storageSize || 0,
      });

      // WiredTiger cache if available
      if (serverStatus.wiredTiger?.cache) {
        const bytesInCache = serverStatus.wiredTiger.cache["bytes currently in the cache"] || 0;
        const maxCache = serverStatus.wiredTiger.cache["maximum bytes configured"] || 0;

        stats.push({
          name: "WiredTiger Cache",
          size: formatBytes(bytesInCache),
          sizeBytes: bytesInCache,
          usagePercent: maxCache > 0 ? (bytesInCache / maxCache) * 100 : 0,
        });
      }
    } catch {
      // The storage read failed: the panel answers the areas read before it, which a provider reports through its
      // answer and never through the console.
    }

    return stats;
  }

  private formatUptimeString(seconds: number): string {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  }

  // ============================================================================
  // Object surface (#789)
  // ============================================================================

  /**
   * One database's catalog: every collection and view in it, internal namespaces already
   * dropped.
   *
   * The ONE read all three of `countObjects`, `listObjects` and `describeObject` go
   * through, against the database the CONTAINER names rather than the one the session
   * opened. `this.db` is bound to the connection's own database and is deliberately not
   * used here: `MongoClient.db(name)` is what ends the single-database confinement
   * section 3 of the provider doc records.
   */
  private async collectionInfos(database: string): Promise<Document[]> {
    return await this.client!.db(database).listCollections().toArray();
  }

  /**
   * Sends `listDatabases`, falling back to the form without `authorizedDatabases` only when
   * the server refuses that field (FerretDB). See `isUnknownAuthorizedDatabasesField`.
   */
  private async runListDatabases(): Promise<Document> {
    const admin = this.db!.admin();
    try {
      return await admin.command(MONGODB_LIST_DATABASES_COMMAND);
    } catch (error) {
      if (!isUnknownAuthorizedDatabasesField(error)) throw error;
      return admin.command(MONGODB_LIST_DATABASES_COMMAND_WITHOUT_AUTHORIZED);
    }
  }

  /**
   * The databases this connection can see, minus the server's own three.
   *
   * One level, so `parent` can only ever name a database, and nothing nests under one
   * here - that answers `[]` rather than raising, because "this level has no children"
   * is a true statement about MongoDB and not a caller mistake. It also answers without
   * a round trip, which is the difference between a tree that opens a database and one
   * that asks the server what is under it first.
   *
   * `isSessionDefault` compares against the database this connection was opened with,
   * which `getDatabaseName()` already resolves from the config or from a pasted
   * connection string. That is the same value `connect()` handed `MongoClient.db()`, so
   * the flag names the database every other read of this provider is bound to.
   *
   * This is the one place a path is CONSTRUCTED rather than read, which is the single
   * exception standing ruling 5g allows to the no-positional-index rule.
   */
  public async listContainers(parent?: readonly string[]): Promise<Container[]> {
    this.ensureConnected();
    if (parent !== undefined && parent.length > 0) return [];

    const result = await this.runListDatabases();
    const sessionDatabase = this.getDatabaseName();
    const entries: Document[] = Array.isArray(result.databases) ? result.databases : [];

    const containers: Container[] = [];
    for (const entry of entries) {
      const name = readText(entry.name);
      if (MONGODB_RESERVED_DATABASES.includes(name)) continue;
      containers.push({ path: [name], name, level: 0, isSessionDefault: name === sessionDatabase });
    }
    return containers.sort((left, right) => comparePaths(left.path, right.path));
  }

  /**
   * How many objects of each declared kind one database holds, in ONE command.
   *
   * `listCollections` answers for both kinds at once, and the tally is over
   * `mongoObjectKind()` - the same function `listObjects` filters on. That is where
   * standing ruling 5f is held on a command catalog: there is no second predicate for a
   * count and a listing to disagree in.
   *
   * Three outcomes, and the type keeps all three apart. A kind the catalog answered for
   * carries its number. A kind it did not carries `{ count: 0 }`, because every declared
   * kind is seeded before the rows are read. A refused read carries the server's own
   * sentence, for every kind, which is right here and not a shortcut: the two kinds come
   * from ONE command, so a refusal is one fact about the whole database rather than a
   * per-kind privilege the way it is on Cassandra's seven catalog tables.
   *
   * The container path is checked BEFORE the read and raises, because a path of the
   * wrong shape is a caller mistake and not something the engine refused.
   */
  public async countObjects(container: readonly string[]): Promise<Record<string, KindCount>> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const database = containerDatabase(capabilities, container);
    const declared = declaredKinds(capabilities);
    const counts = seedZeroCounts(declared);

    let infos: Document[];
    try {
      infos = await this.collectionInfos(database);
    } catch (error) {
      const reason = refusalReason(error);
      return Object.fromEntries(declared.map((kind) => [kind.id, { unavailable: reason } as KindCount]));
    }

    for (const info of infos) {
      const kind = mongoObjectKind(info);
      // `Object.hasOwn` and not a bare index or an `in`: `in` walks the prototype chain,
      // so a classifier answering "toString" would find a function where a count belongs.
      // The record is seeded from the DECLARATION, so this guard is exactly "is this kind
      // declared" - and answering for an undeclared kind is what conformance invariant 2
      // fails a provider for.
      if (kind === undefined || !Object.hasOwn(counts, kind)) continue;
      const current = counts[kind];
      counts[kind] = { count: (isCountUnavailable(current) ? 0 : current.count) + 1 };
    }
    return counts;
  }

  /**
   * The objects of one kind in one database, names only.
   *
   * Two questions, asked in order, and only the DECLARATION answers the first. Deciding
   * "is this kind declared" from whether the classifier can produce it would make the two
   * methods disagree, and would report "declares no object kind" about a kind
   * `MONGODB_OBJECT_KINDS` does declare.
   *
   * No `rowCount` and no `sizeBytes` on any object, and that is a bound rather than a
   * gap: both would need `collStats` or `estimatedDocumentCount` PER COLLECTION, one
   * round trip each, and the folder this fills is the one a person opens to see what is
   * there. `describeObject` is where a single object's detail is paid for. It is also
   * the reason there is one command behind this method and behind the count.
   *
   * Ordering is done here rather than relying on the server: `listCollections` returns
   * rows in no documented order (the fixture's own listing comes back unsorted,
   * measured), and the tree addresses by PATH, so a code-point sort over the segments is
   * one rule shared with every other provider in #789.
   */
  public async listObjects(container: readonly string[], kind: string): Promise<DatabaseObject[]> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    if (findKind(capabilities, kind) === undefined) {
      throw new QueryError(`MongoDB declares no object kind "${kind}"`);
    }
    const database = containerDatabase(capabilities, container);
    return objectsFrom(container, kind, await this.collectionInfos(database));
  }

  /**
   * One object's fields and indexes.
   *
   * The KIND decides, and nothing here reads the name to work out what it is holding: the
   * lookup requires the catalog row to classify as the kind that was asked for, so asking
   * for a view by the name of a collection is a miss rather than a collection described
   * as a view.
   *
   * Fields are INFERRED from a document sample, bounded by `OBJECT_SAMPLE_SIZE`, because
   * MongoDB stores no schema to read: a collection has whatever fields its documents
   * happen to carry. That works on a view exactly as it
   * works on a collection, which is why a view is worth listing at all.
   *
   * A VIEW is given no indexes, and that is measured rather than defensive: `listIndexes`
   * on one is refused with `CommandNotSupportedOnView` (code 166), and the indexes its
   * pipeline actually uses belong to the collection underneath it, so claiming them here
   * would misattribute them. `foreignKeys` is ALWAYS empty, because MongoDB has no
   * foreign key constraint at all - the same measurement behind `declaresForeignKeys:
   * false`.
   */
  public async describeObject(path: readonly string[], kind: string): Promise<ObjectDetail> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec === undefined) {
      throw new QueryError(`MongoDB declares no object kind "${kind}"`);
    }

    // Derived, not counted. One segment per declared container level plus the name, and
    // shared with `readObjectSource` so both refuse the same shape in the same words.
    assertObjectPathShape(capabilities, spec, kind, path, PATH_SHAPE_ENGINE);

    // Neither read is positional. The database comes from the segment the DECLARATION
    // assigns to the `schema` level, and the object's own name is the LAST segment.
    const database = containerSegment(capabilities, path, "schema");
    const name = path[path.length - 1];

    const infos = await this.collectionInfos(database);
    const info = infos.find((candidate) => readText(candidate.name) === name && mongoObjectKind(candidate) === kind);
    if (info === undefined) {
      throw new QueryError(`No MongoDB ${kind} named ${name} in ${database}`);
    }

    const collection = this.client!.db(database).collection(name);
    const sample = await collection.find({}).limit(OBJECT_SAMPLE_SIZE).toArray();
    const indexes = kind === MONGODB_KIND_VIEW ? [] : await collection.indexes();

    return this.objectDetailFrom(path, sample, indexes);
  }

  /**
   * One object's definition text (#789 Phase 2).
   *
   * ONE kind can answer here and the DECLARATION says which: `view` declares `hasSource` and
   * `collection` does not. That is a product judgement rather than a technical limit and it
   * is worth stating, because the engine would answer something either way: a collection's
   * `options` is a property sheet (a validator, a capped size, a time series spec) rather
   * than a definition anybody authored, and measured on 8.2.12 an ORDINARY collection's
   * `options` is `{}`, so a Source tab on that kind would open on nothing for the common
   * case. The refusal is read off the declaration and never off the kind id, so a kind this
   * engine does not declare at all takes the same path.
   *
   * THE READ IS THE CATALOG READ EVERY OTHER OBJECT METHOD MAKES. `listCollections` answers
   * the definition on the same row that classifies the object, so there is no second
   * statement to send and nothing here can look at a different set from the count or the
   * listing.
   *
   * A REFUSAL HERE IS PER DATABASE AND NOT PER OBJECT, which is unusual in this fleet and is
   * a consequence of that: both kinds come from ONE command, so a caller who cannot run it
   * cannot read any object in the database rather than this one. Measured on 8.2.12, a role
   * holding `read` on one database is refused another with
   * `not authorized on <db> to execute command { listCollections: 1, ... }`, and that
   * sentence is carried unprefixed, exactly as `countObjects` carries it.
   *
   * A REFUSAL IS ALSO ONLY THE SERVER'S OWN ERROR REPLY. A transport failure RAISES a
   * `ConnectionError` naming the object and the database, because it is nobody answering rather
   * than the server answering "no", and the two must not arrive as one document.
   * `isServerErrorReply` carries the measurement that tells `MongoServerError` from
   * `MongoServerSelectionError` and `MongoNotConnectedError`.
   *
   * THE PART'S LANGUAGE IS READ OFF THE DECLARATION AND NEVER DEFAULTED. A kind declaring
   * `hasSource` and no `sourceLanguage` raises here rather than being answered `json`, so design
   * guarantee 6.3.4 cannot be satisfied vacuously by a fallback nothing drives.
   *
   * A VIEW THE CATALOG DOES NOT HOLD RAISES, and it has to: a row simply not being in the
   * listing is ABSENCE on this engine, there is no error to carry, and answering a document
   * would invent one. The kind decides the match as it does in `describeObject`, so asking
   * for a view by the name of a collection is a miss rather than a collection rendered as a
   * view.
   *
   * The database comes from the segment the DECLARATION assigns to the `schema` level and the
   * name is `path[path.length - 1]`, never `path[0]` and never `path[1]`: standing ruling 5g,
   * pinned in the suite by two swapped-in two-level declarations driven to the database the
   * driver was BOUND with.
   */
  public async readObjectSource(path: readonly string[], kind: string, limit?: number): Promise<ObjectSourceDocument> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    const spec = findKind(capabilities, kind);
    if (spec?.hasSource !== true) {
      throw new QueryError(`MongoDB declares no readable source for the kind "${kind}"`);
    }
    // The Monaco language is READ off the declaration and never defaulted. A `?? "json"` here is
    // dead against the shipped declaration and silently wrong the moment it fires: a kind that
    // gained `hasSource` without a language would be answered `json` for something that is not
    // JSON, design guarantee 6.3.4 would hold vacuously, and the pane would pick a wrong mode
    // with nothing anywhere saying so. A declaration missing half of itself is a defect in the
    // declaration, so it raises exactly as the kind check above it does.
    const language = spec.sourceLanguage;
    if (language === undefined) {
      throw new QueryError(
        `MongoDB declares source for the kind "${kind}" and no sourceLanguage, so its text has no language to render in`,
      );
    }
    assertObjectPathShape(capabilities, spec, kind, path, PATH_SHAPE_ENGINE);
    const database = containerSegment(capabilities, path, "schema");
    const name = path[path.length - 1];

    let infos: Document[];
    try {
      infos = await this.collectionInfos(database);
    } catch (error) {
      // ONLY the server's own error reply is a refusal. A transport failure is nobody answering
      // at all, and answering a document for it would put "connect ECONNREFUSED" in the Source
      // pane as this object's own refusal, with no raise, no destructive state, no retry
      // affordance and nothing distinguishing it from a real `not authorized`.
      // `isServerErrorReply` carries the measurement that tells the two shapes apart.
      if (!isServerErrorReply(error)) {
        throw new ConnectionError(
          `Failed to read the MongoDB ${kind} ${JSON.stringify(name)} in ${database}: ${refusalReason(error)}`,
        );
      }
      return this.sourceRefusal(path, kind, refusalReason(error));
    }

    const info = infos.find((candidate) => readText(candidate.name) === name && mongoObjectKind(candidate) === kind);
    if (info === undefined) {
      throw new QueryError(`No MongoDB ${kind} named ${name} in ${database}`);
    }

    const rendered = renderedDefinition(info);
    if (rendered === undefined) {
      // OUR sentence and not the server's, and that is declared rather than smuggled: the
      // read SUCCEEDED and the row it answered carried no definition, so MongoDB said
      // nothing there is anything to carry. `docs/providers/mongodb.md` records it as ours.
      return this.sourceRefusal(
        path,
        kind,
        `The listCollections row MongoDB answered for ${name} in ${database} carries no "viewOn" and ` +
          `"pipeline", so this ${kind} has no definition to show`,
      );
    }

    const bounded = applySourceBound(rendered, limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: MONGODB_SOURCE_PART_ID,
          label: MONGODB_SOURCE_PART_LABEL,
          text: bounded.text,
          language,
          // The whole `options` document, so nothing of the definition is left out.
          form: "complete",
          // PRINTED BY THIS PRODUCT. MongoDB stores no statement for a view, so calling this
          // `stored` would show a reader a rendering as an original.
          origin: "rendered",
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        },
      ],
    };
  }

  /**
   * One refusal document, built in ONE place (#789).
   *
   * The part is written as an object LITERAL carrying `unavailable` and nothing else, never
   * spread from a branch that could also carry a `text`. A part holding both keys COMPILES,
   * because TypeScript's excess-property check on a union admits any property declared on any
   * member of it, and it narrows to the refusal arm while carrying a real definition, which
   * would put a refusal sentence over text the engine returned. Four instances of that shape
   * were found in this epic before it was written down.
   */
  private sourceRefusal(path: readonly string[], kind: string, unavailable: string): ObjectSourceDocument {
    const part: ObjectSourcePart = { id: MONGODB_SOURCE_PART_ID, label: MONGODB_SOURCE_PART_LABEL, unavailable };
    return { path: [...path], kind, parts: [part] };
  }

  /**
   * One sampled object turned into one `ObjectDetail`, shared by the single and the bulk
   * read.
   *
   * One function because a caller joins the two answers together: two copies would be two
   * chances for the bulk read to spell an index differently from the single read of the
   * same collection. `foreignKeys` is ALWAYS empty, which is the measurement behind
   * `declaresForeignKeys: false` - MongoDB has no foreign key constraint at all.
   */
  private objectDetailFrom(
    path: readonly string[],
    sample: readonly Document[],
    indexes: readonly Document[],
  ): ObjectDetail {
    return {
      path: [...path],
      columns: this.inferSchemaFromDocuments(sample as Document[]),
      indexes: indexes.map((index) => ({
        name: readText(index.name) || "unknown",
        columns: Object.keys(index.key || {}),
        unique: index.unique || false,
      })),
      foreignKeys: [],
    };
  }

  /**
   * Documents sampled from EVERY named collection, in one aggregate per chunk (#789).
   *
   * This is the bulk read's whole gain, and it exists because MongoDB stores no schema:
   * a collection has whatever fields its documents happen to carry, so a column list is a
   * SAMPLE and the only way to avoid one read per object is to ask for every sample in one
   * pipeline. `$unionWith` does exactly that - one arm per collection, each bounded by the
   * same `OBJECT_SAMPLE_SIZE` the single read uses, each tagging its rows with the
   * collection they came from because the chain answers one flat stream.
   *
   * It works on a VIEW and on a TIME SERIES collection as readily as on an ordinary one,
   * measured against the committed fixture: a `$unionWith` arm on
   * `active_customers` answers the view's own rows and one on `readings` answers the time
   * series documents.
   *
   * CHUNKED, so a wide folder cannot outgrow MongoDB's own pipeline-length ceiling, and the
   * chunks are issued in PARALLEL because they are independent reads of one stateless
   * server.
   */
  private async sampleByCollection(database: string, names: readonly string[]): Promise<Map<string, Document[]>> {
    const db = this.client!.db(database);
    const chunks: string[][] = [];
    for (let start = 0; start < names.length; start += SAMPLE_CHUNK_SIZE) {
      chunks.push(names.slice(start, start + SAMPLE_CHUNK_SIZE));
    }

    // One arm: take this collection's first `OBJECT_SAMPLE_SIZE` documents and tag them.
    const arm = (name: string): Document[] => [
      { $limit: OBJECT_SAMPLE_SIZE },
      { $project: { [SAMPLE_KEYSPACE_FIELD]: { $literal: name }, [SAMPLE_DOCUMENT_FIELD]: "$$ROOT" } },
    ];

    const pages = await Promise.all(
      chunks.map(async (chunk) => {
        const [first, ...rest] = chunk;
        // The first arm is the aggregate's own target and the rest are unioned onto it,
        // which is the only shape `$unionWith` has: there is no collectionless form.
        return await db
          .collection(first)
          .aggregate([...arm(first), ...rest.map((name) => ({ $unionWith: { coll: name, pipeline: arm(name) } }))])
          .toArray();
      }),
    );

    const byName = new Map<string, Document[]>(names.map((name) => [name, []]));
    for (const row of pages.flat()) {
      const bucket = byName.get(readText(row[SAMPLE_KEYSPACE_FIELD]));
      // A row whose tag is not one this call asked for cannot be placed, and there is no
      // honest place to put it. It cannot happen through this construction; dropping it is
      // the answer that keeps one collection's fields out of another's column list.
      if (bucket === undefined) continue;
      bucket.push(row[SAMPLE_DOCUMENT_FIELD] as Document);
    }
    return byName;
  }

  /**
   * Columns and indexes for EVERY object of one kind in one database (#789).
   *
   * WHAT THIS ENGINE CAN AND CANNOT BULK-READ, measured rather than assumed, because the
   * answer is not the same for the two halves of an `ObjectDetail`.
   *
   * The COLUMNS can. There is no catalog of fields to read - a collection has whatever its
   * documents carry - so the single read samples documents, and `$unionWith` samples every
   * collection in one pipeline. A 200-collection database: two aggregates and 67 ms, against
   * the 200 `find()` calls a loop costs.
   *
   * The INDEXES cannot, and three separate measurements say so:
   *
   *   1. `$listCatalog` is the only server-side bulk index listing, and its collectionless
   *      form must run against `admin` with `{aggregate: 1}`. A role holding `read` on one
   *      database - which `listCollections`, `listIndexes` and every other read in this
   *      surface accept - is refused it: "not authorized on admin to execute command
   *      { aggregate: 1, pipeline: [ { $listCatalog: {} } ... ] }". Using it would make this
   *      one method need a cluster privilege the other four do not.
   *   2. `$listCatalog` also answers the WRONG indexes for a time series collection. It
   *      reports `app.readings`, the namespace a person addresses, with NO indexes at all,
   *      and `app.system.buckets.readings` carrying `sensor_1_ts_1` under the bucket
   *      collection's rewritten keys (`meta`, `control.min.ts`, `control.max.ts`).
   *      `listIndexes` on the collection answers the index a person created, `sensor_1_ts_1`
   *      over `sensor` and `ts`, and the single read answers that one.
   *   3. `$indexStats` needs a privilege this surface does not have. A `$unionWith`
   *      sub-pipeline does accept it - measured, so "only valid as the first stage" is not
   *      what the server answers - but a role holding `read` on one database is refused it
   *      both directly and inside the chain, while the same role runs `listIndexes` on the
   *      same collection without complaint.
   *
   * So the index reads are one per described object, issued in PARALLEL and bounded by the
   * caller's `limit`. This per-object read is one of several in Studio's providers, and
   * it is still not the N+1 the inventory route removed: that was
   * up to 5,000 SEQUENTIAL round trips over the whole listing, while this is one parallel
   * batch over the objects the caller asked for. Measured over 200 collections: 171 ms for
   * the sequential fan-out a loop over `describeObject` costs, 67 ms for the same fan-out
   * in parallel, 63 ms for this shape. A VIEW folder pays none of it - a view has no
   * indexes of its own, `listIndexes` on one is refused with code 166, and nothing is sent.
   *
   * NO KIND HERE ANSWERS AN EMPTY BATCH FOR WANT OF COLUMNS. The reference's fourth guard
   * covers a routine, a trigger or a sequence, and MongoDB declares none: both kinds are
   * relations whose fields are inferred from documents. An empty FOLDER still sends nothing,
   * and there is deliberately no guard written for it: with no names there are no chunks and
   * no index reads, so an early return would be a branch no data can reach - a mutation
   * deleting it failed nothing, which is what dead means (standing ruling 5b).
   *
   * THE BOUND IS THE CALLER'S AND THERE IS NO `limit + 1`. That extra row exists to tell a
   * saturated read from an exact one without a second count, and it is unnecessary here:
   * `listCollections` answers the whole catalog in one command, so the target set is
   * COMPLETE before anything is cut and the comparison is exact. The driver's cursor cannot
   * be bounded anyway - `listCollections` takes no limit - so the cut is applied in code,
   * after `objectsFrom`'s sort, and a bounded read's membership on this engine is
   * `comparePaths`' rather than the server's. The deleted flat reading's silent
   * `.slice(0, 200)` over the collection list is not carried here.
   */
  public async describeObjects(container: readonly string[], kind: string, limit?: number): Promise<ObjectDetailBatch> {
    this.ensureConnected();
    const capabilities = this.getCapabilities();
    // The four guards, in the reference's order: the DECLARATION first, because an
    // undeclared kind is a fact about the engine and an empty answer is a claim about the
    // data; then the container, through the same reader `listObjects` uses.
    if (findKind(capabilities, kind) === undefined) {
      throw new QueryError(`MongoDB declares no object kind "${kind}"`);
    }
    const database = containerDatabase(capabilities, container);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      // Not clamped and not ignored. A 0 would answer nothing while reporting a truncation
      // the caller never asked for, and a fraction cannot cut a list; both are caller
      // mistakes and neither has a right answer to guess at.
      throw new QueryError(`A MongoDB bulk column read limit must be a positive whole number, received ${limit}`);
    }

    const listed = objectsFrom(container, kind, await this.collectionInfos(database));
    const bounded = limit !== undefined && listed.length > limit;
    const chosen = bounded ? listed.slice(0, limit) : listed;
    const names = chosen.map((object) => object.name);
    const db = this.client!.db(database);
    // A VIEW has no indexes of its own and asking is refused with code 166, so the whole
    // index half is skipped for that kind rather than guarded per object.
    const [samples, indexes] = await Promise.all([
      this.sampleByCollection(database, names),
      kind === MONGODB_KIND_VIEW
        ? Promise.resolve(names.map(() => [] as Document[]))
        : Promise.all(names.map((name) => db.collection(name).indexes())),
    ]);

    const details = chosen.map((object, index) =>
      this.objectDetailFrom(object.path, samples.get(object.name) ?? [], indexes[index]),
    );
    // The bound reported here is the CALLER's and there is no other on this engine:
    // `listCollections` answers the whole catalog in one command, so the target set is
    // complete before anything is cut, and no cap of this provider's own reaches the
    // answer. The deleted flat reading's silent `.slice(0, 200)` is NOT carried here, which
    // is the reference's first "do not copy": an unreported bound is the defect `truncated`
    // exists to prevent. The sentence itself is shared (#789), so one event reads one way
    // on every engine.
    return bounded ? { details, truncated: { limit, reason: callerBoundTruncationReason(limit) } } : { details };
  }

  // ============================================================================
  // The connection state the legacy base class kept
  // ============================================================================

  /** Whether `connect()` succeeded and no `disconnect()` or failure has followed. */
  public isConnected(): boolean {
    return this.connected;
  }

  private ensureConnected(): void {
    if (!this.connected) {
      throw new DatabaseConfigError("Provider is not connected. Call connect() first.");
    }
  }

  private async measureExecution<T>(fn: () => Promise<T>): Promise<{ result: T; executionTime: number }> {
    const startTime = performance.now();
    const result = await fn();
    const executionTime = Math.round(performance.now() - startTime);
    return { result, executionTime };
  }

  private setConnected(connected: boolean): void {
    this.connected = connected;
  }

  private formatDurationString(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
    return `${Math.floor(ms / 3600000)}h ${Math.floor((ms % 3600000) / 60000)}m`;
  }
}
