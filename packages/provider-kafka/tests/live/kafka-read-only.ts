/**
 * Live check of a built Studio serving this package, by hand against a live broker: does every editor surface answer
 * over Studio's routes, and does the broker stay exactly as it was found?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record over the recorded library, so they say what the
 * package answers to what the library answered once. Only a running Studio and a real broker say what the routes answer
 * today, and only the broker says whether a run changed anything: a future client version whose read path joins a
 * group, commits an offset or creates a topic would pass every recorded test. So this script snapshots the broker's
 * state with its own tools before and after a run of every surface, and fails on any line that differs.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; the snapshot; Test Connection to the bootstrap, a
 * SASL mechanism without TLS refused before any client exists with no password in the answer, and a port nothing listens
 * on; every `from` form on `orders`, each codec topic, `big`, `bytes`, `ts-append` and `txn`, and a read on a
 * connection marked read-only; the refusals of a missing topic (which the broker's listing then still lacks), an
 * out-of-range offset and `__consumer_offsets`; the counts against the CLI, each kind's listing, a topic's columns,
 * the inventory, each kind's source; the overview and storage panels and health; the group listing against the CLI and
 * each group's lag against `kafka-consumer-groups.sh --describe`; a read through a bootstrap forwarder that sees no
 * Fetch frame (K2); `::1` through a forwarder of its own; three reads started together, each under 500 ms (K8); after
 * `POST /api/db/disconnect`, no socket of the server's process open to a broker port (K8); the flags' branches; the
 * snapshot again, which must equal the first; and the broker's log since the first snapshot, searched for an automatic
 * topic creation and the adapter's sentinel group, each search paired with a control over the whole log.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts. A row cell arrives as a
 * legacy provider's row cell is written, and every cell Kafka's read answers is plain JSON, so cells are compared as
 * JSON.
 *
 * HAND SETUP, from the repository root:
 *   docker compose -f database-compose.yml up -d kafka kafka-init
 *   bun docker/kafka/seed-binary.ts localhost:9092
 * then a built Studio started by the operator ON THE HOST (the broker advertises localhost:9092, reachable only from
 * the host), with local auth and custom connections allowed for the admin, and RATE_LIMIT_QUERY_MAX raised to at least
 * 300 so a whole run fits the query bucket.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL         Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL      the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD   the admin's password
 *   LIBREDB_LIVE_SERVER_PID       the Studio server's process id, whose sockets K8 counts
 *   LIBREDB_LIVE_REPOSITORY_ROOT  with --tripwire: the repository root, which holds database-compose.yml and docker/kafka/
 *   KAFKA_AUTH_PASSWORD, KAFKA_AUTH_CA  with --auth: the `reader` principal's password and the CA file's path
 *
 * RUN, from packages/provider-kafka:
 *   bun run live:read-only                     # `kafka`, localhost:9092
 *   bun run live:read-only -- --tripwire       # recreates and re-seeds `kafka` first
 *   bun run live:read-only -- --bootstrap localhost:9192 --failover   # `kafka-cluster`, stops and starts node 3
 *   bun run live:read-only -- --auth           # `kafka-auth`, localhost:19094, as `reader`
 *   bun run live:read-only -- --bootstrap localhost:9095              # the JBOD node with an offline log directory
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { sameSnapshot, snapshotDiff, snapshotLines } from "./kafka-snapshot";
import {
  answered,
  dockerLogs,
  type Forwarder,
  kafkaTool,
  must,
  Outcomes,
  refused,
  requireEnvironment,
  servedEngine,
  sh,
  socketPeerPorts,
  sortedLines,
  startForwarder,
  Studio,
} from "./live-support";

// ============================================================================
// Fixtures, flags and environment
// ============================================================================

interface Fixture {
  /** Where the broker's own tools run. */
  readonly container: string;
  /** Whose logs are searched after the run; none where no control could show the search would see a line. */
  readonly logContainers: readonly string[];
  /** The listener the tools inside `container` use. */
  readonly toolBootstrap: string;
  readonly auth: boolean;
  /** On the two-log-dir node: the topic whose partitions went offline, and one that did not. */
  readonly offline?: { readonly topic: string; readonly healthy: string };
}

const FIXTURES: Readonly<Record<string, Fixture>> = {
  "localhost:9092": {
    container: "libredb-kafka",
    logContainers: ["libredb-kafka"],
    toolBootstrap: "localhost:19092",
    auth: false,
  },
  "localhost:9192": {
    container: "libredb-kafka-cluster-1",
    logContainers: ["libredb-kafka-cluster-1", "libredb-kafka-cluster-2", "libredb-kafka-cluster-3"],
    toolBootstrap: "localhost:19092",
    auth: false,
  },
  "localhost:19094": {
    container: "libredb-kafka-auth",
    logContainers: [],
    toolBootstrap: "localhost:19092",
    auth: true,
  },
  "localhost:9095": {
    container: "libredb-kafka-jbod",
    logContainers: [],
    toolBootstrap: "localhost:9095",
    auth: false,
    offline: { topic: "jbod", healthy: "healthy" },
  },
};

/** The group id the adapter's Consumer is built with and never sends. */
const SENTINEL_GROUP = "libredb-studio-never-joined";
const CODEC_TOPICS = ["codec-gzip", "codec-snappy", "codec-lz4", "codec-zstd"];
/** K8's bound for each of three reads started together, measured through the route, which a direct call did not pay. */
const CONCURRENT_READ_BOUND_MS = 500;

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
function option(name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

const TRIPWIRE = flag("--tripwire");
const FAILOVER = flag("--failover");
const AUTH = flag("--auth");
const BOOTSTRAP = AUTH ? "localhost:19094" : (option("--bootstrap") ?? "localhost:9092");
const fixture = FIXTURES[BOOTSTRAP];
if (fixture === undefined) {
  throw new Error(`No fixture is known at ${BOOTSTRAP}. Known: ${Object.keys(FIXTURES).join(", ")}`);
}
if (TRIPWIRE && BOOTSTRAP !== "localhost:9092") throw new Error("--tripwire recreates the single-node `kafka` only");
if (FAILOVER && BOOTSTRAP !== "localhost:9192") throw new Error("--failover runs on `kafka-cluster` only");

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_SERVER_PID",
  ...(TRIPWIRE ? (["LIBREDB_LIVE_REPOSITORY_ROOT"] as const) : []),
  ...(AUTH ? (["KAFKA_AUTH_PASSWORD", "KAFKA_AUTH_CA"] as const) : []),
]);
const [BOOTSTRAP_HOST, BOOTSTRAP_PORT_TEXT] = BOOTSTRAP.split(":") as [string, string];
const BOOTSTRAP_PORT = Number(BOOTSTRAP_PORT_TEXT);
const SERVER_PID = env.LIBREDB_LIVE_SERVER_PID;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

// ============================================================================
// The broker's tools and snapshot
// ============================================================================

const tool = (name: string, ...args: string[]) => kafkaTool(fixture.container, fixture.toolBootstrap, name, ...args);
const cliTopics = () => sortedLines(tool("kafka-topics.sh", "--list"));
const cliGroups = () => sortedLines(tool("kafka-consumer-groups.sh", "--list"));

/** The broker's state: topics, groups with their offsets, every partition's earliest and latest offset, configs, ACLs. */
function snapshot(): string[] {
  const parts: [string, string][] = [
    ["kafka-topics.sh --list", tool("kafka-topics.sh", "--list")],
    ["kafka-consumer-groups.sh --list --type", tool("kafka-consumer-groups.sh", "--list", "--type")],
    [
      "kafka-consumer-groups.sh --describe --all-groups --offsets",
      tool("kafka-consumer-groups.sh", "--describe", "--all-groups", "--offsets"),
    ],
    ["kafka-get-offsets.sh --time -1", tool("kafka-get-offsets.sh", "--time", "-1")],
    ["kafka-get-offsets.sh --time -2", tool("kafka-get-offsets.sh", "--time", "-2")],
    [
      "kafka-configs.sh --describe --all --entity-type topics",
      tool("kafka-configs.sh", "--describe", "--all", "--entity-type", "topics"),
    ],
    [
      "kafka-configs.sh --describe --all --entity-type brokers --entity-name 1",
      tool("kafka-configs.sh", "--describe", "--all", "--entity-type", "brokers", "--entity-name", "1"),
    ],
  ];
  if (fixture.auth) parts.push(["kafka-acls.sh --list", tool("kafka-acls.sh", "--list")]);
  return snapshotLines(parts);
}

// ============================================================================
// Connections and routes
// ============================================================================

/** An inline connection to `host:port`, as the connection form sends one; on `--auth`, as `reader` over TLS. */
function connectionTo(host: string, port: number, extra: object = {}): Record<string, unknown> {
  const base = { id: `live-kafka-${host}-${port}`, name: "kafka live check", type: "kafka", host, port, ...extra };
  if (!fixture.auth) return base;
  return {
    ...base,
    saslMechanism: "SCRAM-SHA-512",
    user: "reader",
    password: env.KAFKA_AUTH_PASSWORD,
    ssl: { mode: "verify-full", caCert: readFileSync(env.KAFKA_AUTH_CA, "utf8") },
  };
}

const BOOTSTRAP_CONNECTION = connectionTo(BOOTSTRAP_HOST, BOOTSTRAP_PORT);

interface Page {
  readonly rows: Record<string, unknown>[];
  readonly fields: string[];
  readonly rowCount: number;
  readonly warnings?: { message: string }[];
  readonly pagination: { readonly wasLimited: boolean };
}

async function read(studio: Studio, request: object, connection = BOOTSTRAP_CONNECTION): Promise<Page> {
  return answered<Page>(
    "POST /api/db/query",
    await studio.post("/api/db/query", { connection, sql: JSON.stringify(request) }),
  );
}

/** A read that must be refused: its status, code, kind and words. */
async function readRefusal(studio: Studio, request: object) {
  return refused(
    "POST /api/db/query",
    await studio.post("/api/db/query", { connection: BOOTSTRAP_CONNECTION, sql: JSON.stringify(request) }),
  );
}

async function objects<T>(studio: Studio, route: string, body: object, connection = BOOTSTRAP_CONNECTION): Promise<T> {
  return answered<T>(
    `POST /api/db/objects/${route}`,
    await studio.post(`/api/db/objects/${route}`, { connection, ...body }),
  );
}

interface ListedObject {
  readonly path: string[];
  readonly name: string;
  readonly kind: string;
  readonly status?: string;
}
interface SourceDocument {
  readonly parts: {
    readonly id: string;
    readonly label?: string;
    readonly text?: string;
    readonly unavailable?: string;
  }[];
}
interface PartitionRow {
  readonly partition: number;
  readonly leader: number;
  readonly earliestOffset?: string | null;
  readonly latestOffset?: string | null;
}

function partText(document: SourceDocument, id: string): string {
  const part = document.parts.find((candidate) => candidate.id === id);
  must(
    part?.text !== undefined,
    `the source has no "${id}" part with text: ${JSON.stringify(document.parts.map((p) => p.id))}`,
  );
  return part.text;
}

async function topicPartitions(
  studio: Studio,
  topic: string,
  connection = BOOTSTRAP_CONNECTION,
): Promise<PartitionRow[]> {
  const document = await objects<SourceDocument>(studio, "source", { path: [topic], kind: "topic" }, connection);
  return JSON.parse(partText(document, "partitions")) as PartitionRow[];
}

async function disconnect(studio: Studio, connection: Record<string, unknown>): Promise<void> {
  answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection }));
}

/** The server's sockets to a broker port: the fixture's bootstrap and every advertised broker port the listing names. */
function serverBrokerSockets(brokerPorts: readonly number[]): number[] {
  const ports = new Set([BOOTSTRAP_PORT, ...brokerPorts]);
  return socketPeerPorts(SERVER_PID).filter((port) => ports.has(port));
}

// ============================================================================
// Test Connection
// ============================================================================

async function testConnections(studio: Studio): Promise<void> {
  await check("Test Connection to the bootstrap answers", async () => {
    const body = answered<{ success: boolean; message: string }>(
      "POST /api/db/test-connection",
      await studio.post("/api/db/test-connection", { connection: BOOTSTRAP_CONNECTION }),
    );
    must(body.success === true, `success ${body.success}: ${body.message}`);
    return body.message;
  });
  if (fixture.auth) return;
  await check(
    "Test Connection with a SASL mechanism and TLS disabled is refused before any client exists",
    async () => {
      const password = crypto.randomUUID();
      const connection = connectionTo(BOOTSTRAP_HOST, BOOTSTRAP_PORT, {
        saslMechanism: "PLAIN",
        user: "u",
        password,
        ssl: { mode: "disable" },
      });
      const answer = await studio.post("/api/db/test-connection", { connection });
      const failure = refused("POST /api/db/test-connection", answer);
      must(failure.error.includes("PLAIN requires TLS"), `words: ${failure.error}`);
      must(failure.kind === "config", `kind ${failure.kind}`);
      must(!JSON.stringify(answer.body).includes(password), "the answer holds the password");
      return `${failure.status} ${failure.code} ${failure.kind}: ${failure.error}`;
    },
  );
  await check("Test Connection to a port nothing listens on is a connection failure", async () => {
    const connection = connectionTo("127.0.0.1", 1, {});
    const failure = refused(
      "POST /api/db/test-connection",
      await studio.post("/api/db/test-connection", { connection }),
    );
    must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
}

// ============================================================================
// Reads and refusals
// ============================================================================

async function readSurfaces(studio: Studio): Promise<void> {
  const partitions = await topicPartitions(studio, "orders");
  const span = partitions.reduce((sum, p) => sum + Number(p.latestOffset) - Number(p.earliestOffset), 0);
  let firstTimestamp = "";
  await check("query orders from earliest", async () => {
    const page = await read(studio, { topic: "orders", from: "earliest", limit: 500 });
    must(
      page.rowCount === Math.min(span, 500),
      `expected ${Math.min(span, 500)} rows, the offset span, got ${page.rowCount}`,
    );
    firstTimestamp = String(page.rows[0]?.timestamp);
    return `${page.rowCount} rows`;
  });
  await check("query orders from latest (default limit)", async () => {
    const page = await read(studio, { topic: "orders" });
    must(page.rowCount === Math.min(span, 50), `expected ${Math.min(span, 50)} rows, got ${page.rowCount}`);
    return `${page.rowCount} rows`;
  });
  await check("query orders partition 0 from an offset", async () => {
    const start = Number(partitions.find((p) => p.partition === 0)?.earliestOffset ?? 0) + 5;
    const page = await read(studio, { topic: "orders", partition: 0, from: { offset: String(start) }, limit: 3 });
    const offsets = page.rows.map((row) => `${row.partition}@${row.offset}`);
    must(offsets.join(",") === [0, 1, 2].map((n) => `0@${start + n}`).join(","), `got ${offsets.join(",")}`);
    const first = page.rows[0] as { key_encoding?: string; headers?: Record<string, unknown> };
    must(first.key_encoding === "text", `expected a text key, got ${first.key_encoding}`);
    must(
      Array.isArray(first.headers?.trace),
      `expected the repeated trace header as an array, got ${JSON.stringify(first.headers)}`,
    );
    return offsets.join(", ");
  });
  await check("query orders from a timestamp", async () => {
    must(firstTimestamp !== "", "the earliest read gave no timestamp to start from");
    const page = await read(studio, { topic: "orders", from: { timestamp: firstTimestamp }, limit: 500 });
    must(page.rowCount > 0, "no rows at or after the first record's timestamp");
    must(
      page.rows.every((row) => String(row.timestamp) >= firstTimestamp),
      "a row lies before the requested timestamp",
    );
    return `${page.rowCount} rows at or after ${firstTimestamp}`;
  });
  for (const topic of CODEC_TOPICS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`query ${topic}`, async () => {
      const page = await read(studio, { topic, from: "earliest", limit: 50 });
      const codec = topic.slice("codec-".length);
      must(page.rowCount === 20, `expected 20 rows, got ${page.rowCount}`);
      must(
        page.rows.every((row) => row.value_encoding === "json" && (row.value as { codec?: string }).codec === codec),
        "a row is not the seeded JSON of its codec",
      );
      return "20 JSON rows";
    });
  }
  await check("query big (one 900,000-byte record): a cut cell, its warning and the page limited", async () => {
    const page = await read(studio, { topic: "big", from: "earliest", limit: 1 });
    must(page.rowCount === 1, `expected 1 row, got ${page.rowCount}`);
    const warnings = (page.warnings ?? []).map((w) => w.message).join(" | ");
    must(/cut/.test(warnings), `expected a cell-cut warning, got "${warnings}"`);
    must(page.pagination.wasLimited, "wasLimited is not set");
    return `value cut to ${String(page.rows[0]?.value).length} characters, warning "${warnings}"`;
  });
  await check("query bytes (a Confluent frame and a non-UTF-8 value)", async () => {
    const page = await read(studio, { topic: "bytes", from: "earliest" });
    const encodings = page.rows.map((row) => row.value_encoding).join(",");
    must(encodings === "confluent,base64", `expected confluent,base64, got ${encodings}`);
    return page.rows.map((row) => String(row.value)).join(" | ");
  });
  await check("query ts-append (LogAppendTime)", async () => {
    const page = await read(studio, { topic: "ts-append", from: "earliest" });
    must(page.rowCount === 2, `expected 2 rows, got ${page.rowCount}`);
    must(
      page.rows.every((row) => typeof row.timestamp === "string"),
      "a row has no timestamp",
    );
    return page.rows.map((row) => String(row.timestamp)).join(", ");
  });
  await check("query txn (committed rows only, no marker)", async () => {
    const page = await read(studio, { topic: "txn", from: "earliest" });
    const values = page.rows.map((row) => JSON.stringify(row.value));
    must(
      values.join(",") === '{"txn":"committed","n":1},{"txn":"committed","n":2}',
      `expected the two committed records only, got ${values.join(",")}`,
    );
    return values.join(", ");
  });
  await check("a read on a connection marked read-only answers as on any other", async () => {
    const readOnly = connectionTo(BOOTSTRAP_HOST, BOOTSTRAP_PORT, {
      id: `live-kafka-read-only-${process.pid}`,
      readOnly: true,
    });
    const page = await read(studio, { topic: "codec-gzip", from: "earliest", limit: 5 }, readOnly);
    must(page.rowCount === 5, `expected 5 rows, got ${page.rowCount}`);
    await disconnect(studio, readOnly);
    return `${page.rowCount} rows`;
  });
}

async function refusalSurfaces(studio: Studio): Promise<void> {
  const missing = `libredb-live-missing-${process.pid}`;
  await check("query a missing topic is refused, and the broker's listing still lacks it", async () => {
    const failure = await readRefusal(studio, { topic: missing });
    must(failure.kind === "query" && failure.error.includes("does not exist"), `${failure.kind}: ${failure.error}`);
    must(!cliTopics().includes(missing), `${missing} now exists on the broker`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
  await check("query an out-of-range offset is refused naming the range", async () => {
    const failure = await readRefusal(studio, { topic: "orders", partition: 0, from: { offset: "999999999" } });
    must(failure.kind === "query" && failure.error.includes("range"), `${failure.kind}: ${failure.error}`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
  await check("query __consumer_offsets is refused as internal", async () => {
    const failure = await readRefusal(studio, { topic: "__consumer_offsets" });
    must(failure.kind === "query" && failure.error.includes("internal"), `${failure.kind}: ${failure.error}`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
}

// ============================================================================
// The object surface, the panels and the groups
// ============================================================================

async function objectSurfaces(studio: Studio): Promise<number[]> {
  const brokerPorts: number[] = [];
  await check("the counts equal the broker's own listings", async () => {
    const counts = await objects<Record<string, { count?: number }>>(studio, "counts", { container: [] });
    const topics = cliTopics().filter((name) => !name.startsWith("__"));
    must(
      counts.topic?.count === topics.length,
      `topics ${JSON.stringify(counts.topic)}, the CLI lists ${topics.length}`,
    );
    must(
      counts.consumer_group?.count === cliGroups().length,
      `groups ${JSON.stringify(counts.consumer_group)}, the CLI lists ${cliGroups().length}`,
    );
    return JSON.stringify(counts);
  });
  for (const kind of manifest.engines[0].objects.objectKinds.map((objectKind) => objectKind.id)) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`the ${kind} listing`, async () => {
      const rows = await objects<ListedObject[]>(studio, "list", { container: [], kind });
      must(rows.length > 0, "no rows");
      if (kind === "broker")
        for (const row of rows) brokerPorts.push(Number(row.name.slice(row.name.lastIndexOf(":") + 1)));
      if (kind === "topic") {
        const flagged = rows.filter((row) => row.status !== undefined).map((row) => `${row.name}: ${row.status}`);
        must(flagged.length === 0, `topics with a status on a healthy broker: ${flagged.join(", ")}`);
      }
      return rows.map((row) => row.name).join(", ");
    });
  }
  await check("a topic's columns", async () => {
    const detail = await objects<{ columns: { name: string }[] }>(studio, "describe", {
      path: ["orders"],
      kind: "topic",
    });
    must(detail.columns.length > 0, "no columns");
    return detail.columns.map((column) => column.name).join(", ");
  });
  await check("the inventory", async () => {
    const inventory = await objects<{ objects: unknown[]; truncated?: unknown }>(studio, "inventory", {});
    must(inventory.objects.length > 0, "no objects");
    return `${inventory.objects.length} objects${inventory.truncated === undefined ? "" : `, truncated ${JSON.stringify(inventory.truncated)}`}`;
  });
  await check("the source of topic orders", async () => {
    const partitions = await topicPartitions(studio, "orders");
    must(
      partitions.every((p) => typeof p.latestOffset === "string"),
      "a partition has no latest offset",
    );
    return `${partitions.length} partitions`;
  });
  await check("the source of consumer group lag-classic", async () => {
    const document = await objects<SourceDocument>(studio, "source", { path: ["lag-classic"], kind: "consumer_group" });
    return `parts ${document.parts.map((p) => p.id).join(", ")}`;
  });
  await check("the source of a broker", async () => {
    const [broker] = await objects<ListedObject[]>(studio, "list", { container: [], kind: "broker" });
    must(broker !== undefined, "no broker listed");
    const document = await objects<SourceDocument>(studio, "source", { path: broker.path, kind: "broker" });
    const text = document.parts.map((part) => part.text ?? "").join("\n");
    const redacted = (text.match(/redacted by the broker/g) ?? []).length;
    return `broker ${broker.name}, ${redacted} value(s) redacted by the broker`;
  });
  return brokerPorts;
}

async function monitoringSurfaces(studio: Studio, connection = BOOTSTRAP_CONNECTION): Promise<void> {
  await check("the overview and storage panels", async () => {
    const data = answered<{ overview?: unknown; storage?: unknown }>(
      "POST /api/db/monitoring",
      await studio.post("/api/db/monitoring", { connection }),
    );
    must(data.overview !== undefined, `no overview: ${JSON.stringify(data).slice(0, 300)}`);
    return `overview ${JSON.stringify(data.overview)}; storage ${JSON.stringify(data.storage)}`;
  });
  await check("health", async () =>
    JSON.stringify(answered("POST /api/db/health", await studio.post("/api/db/health", { connection }))),
  );
}

interface CliLagRow {
  readonly topic: string;
  readonly partition: number;
  readonly committed: string | null;
  readonly logEnd: string;
  readonly lag: string | null;
}

const dash = (cell: string | undefined): string | null => (cell === undefined || cell === "-" ? null : cell);

/** A group's committed offsets, log ends and lag as the broker's own tool reports them. */
function cliLag(group: string): CliLagRow[] {
  return tool("kafka-consumer-groups.sh", "--describe", "--group", group, "--offsets")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((row) => row[0] === group && row[1] !== "TOPIC")
    .map((row) => ({
      topic: row[1] ?? "",
      partition: Number(row[2]),
      committed: dash(row[3]),
      logEnd: row[4] ?? "",
      lag: dash(row[5]),
    }));
}

async function groupSurfaces(studio: Studio): Promise<void> {
  const listed = (await objects<ListedObject[]>(studio, "list", { container: [], kind: "consumer_group" }))
    .map((row) => row.name)
    .sort();
  await check("the consumer group listing equals the broker's own", () => {
    const cli = cliGroups();
    must(listed.length > 0, "Studio listed no group");
    must(JSON.stringify(listed) === JSON.stringify(cli), `Studio [${listed.join(", ")}], CLI [${cli.join(", ")}]`);
    return listed.join(", ");
  });
  for (const group of listed) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`the lag of ${group} equals the CLI's describe`, async () => {
      const document = await objects<SourceDocument>(studio, "source", { path: [group], kind: "consumer_group" });
      const rows = JSON.parse(partText(document, "offsets")) as {
        topic: string;
        partition: number;
        committedOffset: string | null;
        latestOffset: string | null;
        lag: string | null;
      }[];
      const cli = cliLag(group);
      must(cli.length > 0, "the CLI describes no partition for the group");
      const keys = rows.map((r) => `${r.topic}/${r.partition}`);
      must(new Set(keys).size === keys.length, `a partition appears twice: ${keys.join(", ")}`);
      for (const expected of cli) {
        const row = rows.find((r) => r.topic === expected.topic && r.partition === expected.partition);
        must(row !== undefined, `Studio shows no row for ${expected.topic}/${expected.partition}`);
        const got = `${row.committedOffset}/${row.latestOffset}/${row.lag}`;
        const want = `${expected.committed}/${expected.logEnd}/${expected.lag}`;
        must(
          got === want,
          `${expected.topic}/${expected.partition}: Studio ${got}, CLI ${want} (committed/log end/lag)`,
        );
      }
      const extra = rows.filter((r) => !cli.some((c) => c.topic === r.topic && c.partition === r.partition));
      must(
        extra.every((r) => r.committedOffset === null && r.lag === null),
        `rows the CLI does not print carry an offset: ${JSON.stringify(extra)}`,
      );
      return rows
        .map((r) => `${r.topic}/${r.partition} ${r.committedOffset ?? "-"}/${r.latestOffset ?? "-"}/${r.lag ?? "-"}`)
        .join(", ");
    });
  }
}

// ============================================================================
// Wire checks
// ============================================================================

async function forwardedRead(studio: Studio): Promise<void> {
  let forwarder: Forwarder | undefined;
  let connection: Record<string, unknown> | undefined;
  await check(
    "K2: a read through a bootstrap forwarder reaches the advertised address, with no Fetch frame through it",
    async () => {
      try {
        forwarder = await startForwarder(
          "127.0.0.1",
          BOOTSTRAP_HOST === "localhost" ? "127.0.0.1" : BOOTSTRAP_HOST,
          BOOTSTRAP_PORT,
        );
        connection = connectionTo("127.0.0.1", forwarder.port, { id: `live-kafka-forwarded-${process.pid}` });
        const page = await read(studio, { topic: "orders", from: "latest", limit: 5 }, connection);
        must(page.rowCount > 0, "the read answered no rows");
        const stats = await forwarder.stats();
        must(stats.accepts > 0, "the forwarder accepted no connection");
        must((stats.requests["1"] ?? 0) === 0, `${stats.requests["1"]} Fetch frame(s) went through the forwarder`);
        return `the forwarder accepted ${stats.accepts} bootstrap connection(s) and saw no Fetch frame`;
      } finally {
        if (connection !== undefined) await disconnect(studio, connection);
        forwarder?.close();
      }
    },
  );
}

async function ipv6Bootstrap(studio: Studio): Promise<void> {
  let forwarder: Forwarder | undefined;
  let connection: Record<string, unknown> | undefined;
  await check("a bracket-free IPv6 bootstrap (::1) connects", async () => {
    try {
      forwarder = await startForwarder("::1", "127.0.0.1", BOOTSTRAP_PORT);
      connection = connectionTo("::1", forwarder.port, { id: `live-kafka-ipv6-${process.pid}` });
      const brokers = await objects<ListedObject[]>(studio, "list", { container: [], kind: "broker" }, connection);
      const names = brokers.map((row) => row.name);
      must(names.length > 0 && names.every((name) => name.includes(" localhost:")), `brokers ${names.join(", ")}`);
      const stats = await forwarder.stats();
      must(stats.accepts > 0, "the IPv6 forwarder accepted no connection");
      return `brokers ${names.join(", ")}; the IPv6 forwarder accepted ${stats.accepts} bootstrap connection(s)`;
    } finally {
      if (connection !== undefined) await disconnect(studio, connection);
      forwarder?.close();
    }
  });
}

async function concurrentReads(studio: Studio): Promise<void> {
  await check(`K8: three reads started together each answer under ${CONCURRENT_READ_BOUND_MS} ms`, async () => {
    const timed = async () => {
      const started = performance.now();
      const page = await read(studio, { topic: "orders", from: "latest", limit: 50 });
      return { rows: page.rowCount, ms: performance.now() - started };
    };
    const answers = await Promise.all([timed(), timed(), timed()]);
    const text = answers.map((a) => `${a.rows} rows in ${a.ms.toFixed(1)} ms`).join(", ");
    must(
      answers.every((a) => a.rows > 0 && a.ms < CONCURRENT_READ_BOUND_MS),
      text,
    );
    return text;
  });
}

async function noSocketAfterDisconnect(studio: Studio, brokerPorts: readonly number[]): Promise<void> {
  await check(
    "K8: after POST /api/db/disconnect, no socket of the server's process is open to a broker port",
    async () => {
      await disconnect(studio, BOOTSTRAP_CONNECTION);
      const open = serverBrokerSockets(brokerPorts);
      must(open.length === 0, `still connected to ports ${open.join(", ")}`);
      return "none";
    },
  );
}

// ============================================================================
// Flags: the tripwire, the failover, auth and the offline node
// ============================================================================

/** A path under the repository root `--tripwire` names, which that flag alone requires. */
function repositoryPath(relative: string): string {
  const root = env.LIBREDB_LIVE_REPOSITORY_ROOT;
  if (root === undefined) throw new Error("--tripwire needs LIBREDB_LIVE_REPOSITORY_ROOT");
  return join(root, relative);
}

function compose(...args: string[]): void {
  sh("docker", ["compose", "-f", repositoryPath("database-compose.yml"), ...args]);
}

/** The compose fixture's seed in a throwaway container, bounded as the fixture containers are. */
function seed(part: "topics" | "groups"): void {
  const seedScript = repositoryPath("docker/kafka/seed.sh");
  sh("docker", [
    "run",
    "--rm",
    "--network",
    "host",
    "--cpus",
    "1.5",
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "-v",
    `${seedScript}:/seed.sh:ro`,
    "--entrypoint",
    "bash",
    "apache/kafka:4.3.1",
    "/seed.sh",
    "localhost:9092",
    part,
  ]);
}

async function tripwire(studio: Studio): Promise<void> {
  console.log("tripwire: recreating the kafka service and seeding topics and records only");
  compose("rm", "-sf", "kafka", "kafka-init");
  compose("up", "-d", "--wait", "kafka");
  seed("topics");
  await check("tripwire: the binary seed ran", () =>
    sh("bun", [repositoryPath("docker/kafka/seed-binary.ts"), "localhost:9092"]).trim(),
  );
  await readSurfaces(studio);
  await disconnect(studio, BOOTSTRAP_CONNECTION);
  await check("tripwire: the reads left __consumer_offsets absent", () => {
    const topics = cliTopics();
    must(
      topics.includes("orders"),
      `control failed: the topic list does not hold the seeded orders: ${topics.join(", ")}`,
    );
    must(!topics.includes("__consumer_offsets"), "__consumer_offsets exists: something asked for a group coordinator");
    return `${topics.length} topics, no __consumer_offsets`;
  });
  seed("groups");
  await check("tripwire control: the group seed creates __consumer_offsets", () => {
    must(
      cliTopics().includes("__consumer_offsets"),
      "the group seed did not create __consumer_offsets, so its absence proves nothing",
    );
    return "present after the group seed";
  });
}

async function waitFor(what: string, done: () => boolean, timeoutMs: number): Promise<number> {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting until ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polls the broker until the state holds
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return Date.now() - started;
}

const underReplicated = () => tool("kafka-topics.sh", "--describe", "--under-replicated-partitions").trim();

async function failover(studio: Studio): Promise<void> {
  const before = snapshot();
  sh("docker", ["stop", "libredb-kafka-cluster-3"]);
  try {
    const waited = await waitFor(
      "the cluster reports under-replicated partitions",
      () => underReplicated() !== "",
      120_000,
    );
    console.log(`failover: node 3 stopped, under-replicated after ${waited} ms`);
    await check("failover: orders reads as under-replicated", async () => {
      const rows = await objects<ListedObject[]>(studio, "list", { container: [], kind: "topic" });
      const orders = rows.find((row) => row.name === "orders");
      must(orders?.status === "under-replicated", `orders status ${orders?.status}`);
      return "under-replicated";
    });
    await check("failover: the Brokers folder lists nodes 1 and 2 only", async () => {
      const names = (await objects<ListedObject[]>(studio, "list", { container: [], kind: "broker" })).map(
        (row) => row.name,
      );
      must(names.join(",") === "1 localhost:9192,2 localhost:9193", names.join(", "));
      return names.join(", ");
    });
    await check("failover: every partition of orders still reads", async () => {
      const answeredRows: string[] = [];
      for (const p of await topicPartitions(studio, "orders")) {
        // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
        const page = await read(studio, { topic: "orders", partition: p.partition, from: "earliest", limit: 5 });
        must(page.rowCount > 0, `partition ${p.partition} answered no rows`);
        answeredRows.push(`${p.partition} (leader ${p.leader}) ${page.rowCount} rows`);
      }
      return answeredRows.join(", ");
    });
    await monitoringSurfaces(studio);
    await disconnect(studio, BOOTSTRAP_CONNECTION);
  } finally {
    sh("docker", ["start", "libredb-kafka-cluster-3"]);
  }
  const waited = await waitFor("nothing is under-replicated", () => underReplicated() === "", 300_000);
  console.log(`failover: node 3 started, fully replicated after ${waited} ms`);
  await check("failover: after the restart every topic is ok again", async () => {
    const flagged = (await objects<ListedObject[]>(studio, "list", { container: [], kind: "topic" })).filter(
      (row) => row.status !== undefined,
    );
    must(flagged.length === 0, flagged.map((row) => `${row.name}: ${row.status}`).join(", "));
    const names = (await objects<ListedObject[]>(studio, "list", { container: [], kind: "broker" })).map(
      (row) => row.name,
    );
    must(names.length === 3, `brokers ${names.join(", ")}`);
    return `no topic status; brokers ${names.join(", ")}`;
  });
  await disconnect(studio, BOOTSTRAP_CONNECTION);
  await check("K4 failover: the snapshot after the restart equals the one before the stop", () => {
    const after = snapshot();
    must(sameSnapshot(before, after), `the broker state changed:\n${snapshotDiff(before, after)}`);
    return `${before.length} lines identical`;
  });
}

async function authSurfaces(studio: Studio): Promise<void> {
  await check("auth: a principal with no ACL lists no topic and no group, with no error", async () => {
    const counts = await objects<Record<string, { count?: number }>>(studio, "counts", { container: [] });
    must(counts.topic?.count === 0 && counts.consumer_group?.count === 0, JSON.stringify(counts));
    return JSON.stringify(counts);
  });
  await check("auth: a read of orders is refused as the authentication kind", async () => {
    const failure = await readRefusal(studio, { topic: "orders" });
    must(failure.kind === "authentication", `${failure.kind}: ${failure.error}`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
  await monitoringSurfaces(studio);
}

async function offlineSurfaces(studio: Studio, offline: { topic: string; healthy: string }): Promise<void> {
  await check(
    `offline: the Topics listing shows ${offline.topic} offline and ${offline.healthy} with no status`,
    async () => {
      const rows = await objects<ListedObject[]>(studio, "list", { container: [], kind: "topic" });
      const status = (name: string) => rows.find((row) => row.name === name)?.status;
      must(status(offline.topic) === "offline", `${offline.topic} status ${status(offline.topic)}`);
      must(status(offline.healthy) === undefined, `${offline.healthy} status ${status(offline.healthy)}`);
      return rows.map((row) => `${row.name}${row.status ? ` (${row.status})` : ""}`).join(", ");
    },
  );
  await check(`offline: the source of ${offline.topic} shows its partitions without offsets`, async () => {
    const partitions = await topicPartitions(studio, offline.topic);
    must(partitions.length > 0, "no partitions");
    must(
      partitions.every((p) => p.latestOffset == null && p.earliestOffset == null),
      "a partition carries offsets",
    );
    const leaderless = partitions.filter((p) => p.leader === -1).map((p) => p.partition);
    must(leaderless.length > 0, "no partition without a leader");
    return `${partitions.length} partitions, no offsets, leaderless ${leaderless.join(", ")}`;
  });
  await check(`offline: a read of ${offline.topic} is refused naming its partitions`, async () => {
    const failure = await readRefusal(studio, { topic: offline.topic });
    must(failure.kind === "query" && failure.error.includes("partition"), `${failure.kind}: ${failure.error}`);
    return `${failure.status} ${failure.code}: ${failure.error}`;
  });
  await check(`offline: a read of ${offline.healthy} still answers`, async () => {
    const page = await read(studio, { topic: offline.healthy, from: "earliest" });
    must(page.rowCount > 0, "no rows");
    return `${page.rowCount} rows`;
  });
  await monitoringSurfaces(studio);
}

// ============================================================================
// The broker's log
// ============================================================================

/**
 * The broker log lines that would show a write the snapshot can miss: an empty group with no offsets is deleted on the
 * broker's cleanup tick, and an automatic topic creation is caught by the snapshot only if the topic survives. Each
 * search is paired with a control over the container's whole log, which must match, so a renamed logger cannot pass it.
 */
async function logChecks(since: string): Promise<void> {
  if (fixture.logContainers.length === 0) return;
  const whole = fixture.logContainers.map((container) => dockerLogs(container)).join("");
  await check("log controls: the whole log shows both kinds of line the window searches for", () => {
    must(whole.includes("DefaultAutoTopicCreationManager"), "no DefaultAutoTopicCreationManager line in the whole log");
    must(/GroupCoordinator.*lag-classic/.test(whole), "no GroupCoordinator line naming lag-classic in the whole log");
    return "the automatic creation of __consumer_offsets, and lag-classic's coordination";
  });
  for (const container of fixture.logContainers) {
    const lines = dockerLogs(container, since)
      .split("\n")
      .filter((line) => line !== "");
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`log ${container}: no automatic topic creation since the first snapshot`, () => {
      const hits = lines.filter((line) => line.includes("DefaultAutoTopicCreationManager"));
      must(hits.length === 0, `the broker logged ${hits.length} automatic topic creation(s): ${hits.join(" | ")}`);
      return `none in ${lines.length} line(s)`;
    });
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`log ${container}: no line names ${SENTINEL_GROUP} since the first snapshot`, () => {
      const hits = lines.filter((line) => line.includes(SENTINEL_GROUP));
      must(hits.length === 0, `the broker logged the sentinel group: ${hits.join(" | ")}`);
      return `none in ${lines.length} line(s)`;
    });
  }
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  console.log(`Kafka live read-only check of ${env.LIBREDB_LIVE_BASE_URL} against ${BOOTSTRAP}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  await check("the served engine", () =>
    servedEngine(studio, {
      objectKinds: manifest.engines[0].objects.objectKinds.map((kind) => kind.id),
      monitoring: manifest.engines[0].facets.monitoring,
    }),
  );
  if (TRIPWIRE) await tripwire(studio);
  if (FAILOVER) {
    await failover(studio);
    outcomes.finish(BOOTSTRAP);
    return;
  }
  const since = new Date().toISOString();
  const before = snapshot();
  console.log(`snapshot taken at ${since}: ${before.length} lines`);
  await testConnections(studio);
  let brokerPorts: number[] = [];
  if (fixture.auth) {
    await authSurfaces(studio);
  } else if (fixture.offline !== undefined) {
    await offlineSurfaces(studio, fixture.offline);
  } else {
    brokerPorts = await objectSurfaces(studio);
    await readSurfaces(studio);
    await refusalSurfaces(studio);
    await monitoringSurfaces(studio);
    await groupSurfaces(studio);
    await forwardedRead(studio);
    await ipv6Bootstrap(studio);
    await concurrentReads(studio);
  }
  await noSocketAfterDisconnect(studio, brokerPorts);
  await check("K4: the snapshot after the run equals the one before it", () => {
    const after = snapshot();
    must(sameSnapshot(before, after), `the broker state changed:\n${snapshotDiff(before, after)}`);
    return `${before.length} lines identical`;
  });
  await logChecks(since);
  outcomes.finish(BOOTSTRAP);
}

await main();
