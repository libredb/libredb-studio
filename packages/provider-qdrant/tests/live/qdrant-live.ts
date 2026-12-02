/**
 * Live check of a built Studio serving this package over its HTTP routes, against the seeded Qdrant servers of
 * tests/fixtures/docker/README.md: does every editor surface answer over Studio's routes what the servers hold, does a
 * connection that reached nothing, or was refused, say so, and does a refused request leave the servers as they were?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what the fixture servers answered once (the captures under
 * tests/fixtures/), through the record. Only a running Studio and running servers say what the routes answer today:
 * the version a server reports, the vectors a point read carries, the keys a server accepts and the TLS it speaks.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection on `qdrant-auth` with the
 * read-only key and with the API key, with a key the server refuses (an authentication failure) and on a port with
 * nothing on it (a connection failure); on `qdrant`, each of the console's 17 routes on the seeded collections; the
 * points whose ids are above 2^53 read by exactly those ids; every dense, sparse and multi vector cell of
 * tests/fixtures/vector/expected-cells.json read back through Studio and compared as 32-bit floats; a sparse query
 * with no limit and the same query with Qdrant's default limit written out answer the same row set, compared without
 * order and without a score; a write route and a query naming a model the server does not run itself, which would
 * send its text to an inference service, refused before anything is sent, and every seeded collection's exact point
 * count the same before and after; the tree's collections and the Source of `docs` with its two parts; the monitoring
 * panels the manifest offers, and health; one-way TLS on `qdrant-tls` by the CA, mutual TLS on `qdrant-mtls` with the
 * client certificate, and the TLS server refused when the CA is not given. When the run states that Studio was started
 * with `DB_HTTP_BLOCK_PRIVATE_HOSTS=true`, it checks instead that Test Connection to the servers' private address is
 * refused by that setting, since every other check needs that address reachable.
 *
 * Not carried from Studio's legacy live scripts, which drove the legacy provider's classes and transport (each is held
 * by the package's own tests over the captures, or probed by hand at the server leg): the transport's connection
 * reuse, proxy variables and one request per lost answer; the uint64 id past the largest, the response cap and the
 * dot-segment name; the documentation corpus compared with REST; the inference and snapshot listeners; a slow scroll
 * stopped at the server timeout.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the services of tests/fixtures/docker/README.md, `qdrant`, `qdrant-auth`, `qdrant-tls` and `qdrant-mtls`,
 * brought up and seeded as it says (`qdrant-auth` seeded with its admin key), with the keys volume copied out to a
 * directory only you can read, outside the repository; then a built Studio with local auth and custom connections
 * allowed for the admin, which reaches the servers at LIBREDB_LIVE_QDRANT_HOST. Studio sends a key without TLS only to
 * this machine or through an SSH tunnel, so the host is a loopback address, which the TLS servers' certificate names.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL             Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD          Studio's admin's password
 *   LIBREDB_LIVE_QDRANT_HOST             the servers' host as Studio reaches them, such as 127.0.0.1
 *   LIBREDB_LIVE_QDRANT_PORT             qdrant's port, 6333 from the host
 *   LIBREDB_LIVE_QDRANT_AUTH_PORT        qdrant-auth's port, 6343 from the host
 *   LIBREDB_LIVE_QDRANT_TLS_PORT         qdrant-tls's port, 6353 from the host
 *   LIBREDB_LIVE_QDRANT_MTLS_PORT        qdrant-mtls's port, 6363 from the host
 *   LIBREDB_LIVE_QDRANT_KEYS             the copy of the keys volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS    `true` when Studio was started with DB_HTTP_BLOCK_PRIVATE_HOSTS=true, else
 *                                        `false`: the run never guesses it
 *
 * RUN, from packages/provider-qdrant:
 *   bun run live:qdrant
 *
 * It writes nothing to any server: every request it sends is a read, and the refusals it checks are Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import expectedCells from "../fixtures/vector/expected-cells.json" with { type: "json" };
import {
  answered,
  must,
  Outcomes,
  refused,
  requireEnvironment,
  rowSetText,
  servedEngine,
  Studio,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_QDRANT_HOST",
  "LIBREDB_LIVE_QDRANT_PORT",
  "LIBREDB_LIVE_QDRANT_AUTH_PORT",
  "LIBREDB_LIVE_QDRANT_TLS_PORT",
  "LIBREDB_LIVE_QDRANT_MTLS_PORT",
  "LIBREDB_LIVE_QDRANT_KEYS",
  "LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS",
]);
if (!["true", "false"].includes(env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS)) {
  throw new Error("LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS must be true or false, and nothing was sent");
}
const BLOCKS_PRIVATE_HOSTS = env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS === "true";

/** A file of the copied keys volume, trimmed. */
const keyFile = (relative: string): string => readFileSync(join(env.LIBREDB_LIVE_QDRANT_KEYS, relative), "utf8").trim();
const READ_ONLY_KEY = keyFile("auth/read-only.key");
const ADMIN_KEY = keyFile("auth/admin.key");
const TLS_READ_ONLY_KEY = keyFile("tls/read-only.key");
const MTLS_READ_ONLY_KEY = keyFile("mtls/read-only.key");
const CA = keyFile("ca.pem");
const CLIENT_CERT = keyFile("client.pem");
const CLIENT_KEY = keyFile("client.key");

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/** The collections the seed creates (tests/fixtures/docker/README.md), and the one `scratch` that holds nothing. */
const SEEDED = ["docs", "edge_values", "empty_novec", "payload_spread", "plain", "scratch", "small_dtypes"];

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  READ_ONLY_KEY,
  ADMIN_KEY,
  TLS_READ_ONLY_KEY,
  MTLS_READ_ONLY_KEY,
  CLIENT_KEY,
]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
  readonly warnings?: readonly unknown[];
}

/** An inline connection as the connection form sends one. */
function connection(name: string, port: string | number, password?: string, ssl?: Row): Row {
  return {
    id: `live-qdrant-${RUN}-${name}`,
    name: `qdrant live check (${name})`,
    type: "qdrant",
    host: env.LIBREDB_LIVE_QDRANT_HOST,
    port: Number(port),
    ...(password === undefined ? {} : { password }),
    ...(ssl === undefined ? {} : { ssl }),
  };
}

const OPEN = connection("open", env.LIBREDB_LIVE_QDRANT_PORT);
const READER = connection("reader", env.LIBREDB_LIVE_QDRANT_AUTH_PORT, READ_ONLY_KEY);
const ADMIN = connection("admin", env.LIBREDB_LIVE_QDRANT_AUTH_PORT, ADMIN_KEY);
const TLS = connection("tls", env.LIBREDB_LIVE_QDRANT_TLS_PORT, TLS_READ_ONLY_KEY, { mode: "verify-full", caCert: CA });
const MTLS = connection("mtls", env.LIBREDB_LIVE_QDRANT_MTLS_PORT, MTLS_READ_ONLY_KEY, {
  mode: "verify-full",
  caCert: CA,
  clientCert: CLIENT_CERT,
  clientKey: CLIENT_KEY,
});

/** A sparse query with no limit, which Studio sends with Qdrant's default of 10 written out. */
const SPARSE_BODY = '{"query": {"indices": [1, 3, 5, 7], "values": [0.1, 0.2, 0.3, 0.4]}, "using": "keywords"}';

/** One request of each of the console's 17 routes on the seeded collections, each with what its answer must hold. */
const ROUTES: readonly (readonly [string, (page: Page) => boolean])[] = [
  ["GET /", (page) => page.rows.length === 1],
  ["GET /collections", (page) => SEEDED.every((name) => JSON.stringify(page.rows).includes(`"${name}"`))],
  ["GET /collections/docs", (page) => page.rows.length > 0],
  ["GET /collections/docs/exists", (page) => JSON.stringify(page.rows).includes("true")],
  ["GET /aliases", (page) => JSON.stringify(page.rows).includes("docs_alias")],
  ["GET /collections/docs/aliases", (page) => JSON.stringify(page.rows).includes("docs_alias")],
  ['POST /collections/docs/points {"ids": [0, 42]}', (page) => page.rows.length === 2],
  ["GET /collections/docs/points/42", (page) => page.rows.length === 1],
  [
    'POST /collections/docs/points/scroll {"filter": {"must": [{"key": "category", "match": {"value": "alpha"}}]}, "limit": 1, "with_payload": true, "with_vector": false}',
    (page) => page.rows.length === 1,
  ],
  [
    'POST /collections/docs/points/count {"filter": {"must": [{"key": "category", "match": {"value": "alpha"}}]}, "exact": true}',
    (page) => page.rows.length === 1,
  ],
  ['POST /collections/docs/facet {"key": "category"}', (page) => page.rows.length > 0],
  [
    'POST /collections/plain/points/query?consistency=majority {"query": [0.2, 0.1, 0.9, 0.7], "filter": {"must": [{"key": "city", "match": {"value": "London"}}]}, "params": {"hnsw_ef": 128, "exact": false}, "limit": 3}',
    (page) => page.rows.length <= 3,
  ],
  [
    'POST /collections/docs/points/query/batch {"searches": [{"query": 42, "using": "text", "limit": 3}, {"query": 42, "using": "image", "limit": 3}]}',
    (page) => page.fields[0] === "$search",
  ],
  [
    'POST /collections/docs/points/query/groups {"query": 42, "using": "text", "group_by": "category", "group_size": 2, "limit": 3}',
    (page) => page.fields[0] === "$group",
  ],
  ["GET /collections/docs/optimizations", () => true],
  ["GET /collections/docs/snapshots", () => true],
  ["GET /collections/docs/cluster", (page) => page.rows.length > 0],
];

/** Each value as the 32-bit float a vector stores, a sparse vector's indices as they are. */
function asFloat32(value: unknown, key?: string): unknown {
  if (typeof value === "number") return key === "indices" ? value : Math.fround(value);
  if (Array.isArray(value)) return value.map((item) => asFloat32(item, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Row)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => [name, asFloat32(item, name)]),
    );
  }
  return value;
}

/** A point id as body text: an integer id unquoted, digits and all, a UUID as a JSON string. */
const idText = (value: number | string): string =>
  typeof value === "number" || /^\d+$/.test(value) ? String(value) : JSON.stringify(value);

async function main(): Promise<void> {
  console.log(`Qdrant live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console request on `target`, answered as a page. */
  const runOn = async (target: Row, sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: target, sql }));
  const run = (sql: string) => runOn(OPEN, sql);
  /** One console request on the open server that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: OPEN, sql }));
  const testConnection = (target: Row) => studio.post("/api/db/test-connection", { connection: target });
  const succeeds = async (target: Row): Promise<string> => {
    const answer = answered<{ success: boolean; message: string }>(
      "POST /api/db/test-connection",
      await testConnection(target),
    );
    must(answer.success, `the test answered ${answer.message}`);
    return answer.message;
  };
  /** Every seeded collection's exact point count, as one text. */
  const pointCounts = async (): Promise<string> => {
    const counts: string[] = [];
    for (const name of SEEDED) {
      // oxlint-disable-next-line no-await-in-loop -- one count at a time, in order
      const page = await run(`POST /collections/${name}/points/count {"exact": true}`);
      counts.push(`${name}=${JSON.stringify(page.rows[0])}`);
    }
    return counts.join(", ");
  };

  const opened: Row[] = [OPEN, READER, ADMIN, TLS, MTLS];
  try {
    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    if (BLOCKS_PRIVATE_HOSTS) {
      await check(
        "Test Connection to the servers' private address is refused by DB_HTTP_BLOCK_PRIVATE_HOSTS",
        async () => {
          const failure = refused("POST /api/db/test-connection", await testConnection(READER));
          must(failure.error.includes("DB_HTTP_BLOCK_PRIVATE_HOSTS"), `${failure.kind}: ${failure.error}`);
          return `${failure.status} ${failure.kind}: ${failure.error}`;
        },
      );
      outcomes.finish(`${env.LIBREDB_LIVE_BASE_URL}, which blocks private hosts, so no other check ran`);
      return;
    }

    await check("Test Connection with the read-only key succeeds", () => succeeds(READER));
    await check("Test Connection with the API key succeeds", () => succeeds(ADMIN));
    await check("Test Connection with a key the server refuses is an authentication failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection(connection("wrong", env.LIBREDB_LIVE_QDRANT_AUTH_PORT, crypto.randomUUID())),
      );
      must(failure.kind === "authentication", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection({ ...connection("silent", 1), host: "127.0.0.1" }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    for (const [request, holds] of ROUTES) {
      const line = request.split(" {")[0] as string;
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the console answers ${line}`, async () => {
        const page = await run(request);
        must(holds(page), `${page.rows.length} rows, fields ${page.fields.join(", ")}`);
        return `${page.rows.length} rows`;
      });
    }

    await check("the points whose ids are above 2^53 are read by exactly those ids", async () => {
      const ids = ["9007199254740993", "9223372036854775808", "18446744073709551615"];
      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- one read at a time, in order
        const page = await run(`GET /collections/docs/points/${id}`);
        must(String(page.rows[0]?.id) === id, `point ${id} read as ${String(page.rows[0]?.id)}`);
      }
      return ids.join(", ");
    });

    await check("every dense, sparse and multi vector cell reads back as the seed wrote it", async () => {
      const { cells } = expectedCells as {
        cells: { collection: string; match: { value: number | string }; field: string; cell: unknown; kind: string }[];
      };
      const kinds = new Set<string>();
      for (const cell of cells) {
        const column = cell.field === "" ? "vector" : `vector.${cell.field}`;
        const withVector = cell.field === "" ? "true" : JSON.stringify([cell.field]);
        // oxlint-disable-next-line no-await-in-loop -- one read at a time, in order
        const page = await run(
          `POST /collections/${cell.collection}/points {"ids": [${idText(cell.match.value)}], "with_vector": ${withVector}}`,
        );
        const where = `${cell.collection} ${String(cell.match.value)} ${column}`;
        must(page.fields.includes(column), `${where}: fields ${page.fields.join(", ")}`);
        must(
          JSON.stringify(asFloat32(page.rows[0]?.[column])) === JSON.stringify(asFloat32(cell.cell)),
          `${where}: the cell differs as float32`,
        );
        kinds.add(cell.kind);
      }
      return `${cells.length} cells of kinds ${[...kinds].sort().join(", ")}`;
    });

    await check("a sparse query answers the same row set with Qdrant's default limit written out", async () => {
      const bare = await run(`POST /collections/docs/points/query ${SPARSE_BODY}`);
      const written = await run(`POST /collections/docs/points/query ${SPARSE_BODY.replace(/}$/, ', "limit": 10}')}`);
      must(bare.rows.length > 0 && bare.rows.length <= 10, `${bare.rows.length} rows`);
      must(rowSetText(bare.rows) === rowSetText(written.rows), "the two answers hold other rows");
      return `${bare.rows.length} rows alike`;
    });

    await check("a write route and an inference input are refused before anything is sent", async () => {
      const before = await pointCounts();
      const write = await refuse('PUT /collections/docs/points {"points": [{"id": 1, "vector": {"text": [0.1]}}]}');
      const inference = await refuse(
        'POST /collections/docs/points/query {"query": {"text": "vector search", "model": "sentence-transformers/all-minilm-l6-v2"}, "using": "text", "limit": 1}',
      );
      const after = await pointCounts();
      must(after === before, `the point counts were ${before} and are ${after}`);
      return `${write.status} ${write.error} / ${inference.status} ${inference.error}`;
    });

    await check("the tree lists the seeded collections", async () => {
      const listed = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: OPEN, container: [], kind: "collection" }),
      );
      const names = listed.map((object) => object.name);
      const missing = SEEDED.filter((name) => !names.includes(name));
      must(missing.length === 0, `no ${missing.join(", ")} among ${names.join(", ")}`);
      return `${listed.length} listed`;
    });
    await check("a collection's Source tab carries its two parts", async () => {
      const document = answered<{ parts: { id: string; title?: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: OPEN, path: ["docs"], kind: "collection" }),
      );
      must(document.parts.length === 2, `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `parts ${document.parts.map((part) => part.title ?? part.id).join(", ")}`;
    });

    await check("the monitoring panels the manifest offers answer, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", {
          connection: OPEN,
          options: { includeTables: true, includeIndexes: true, includeStorage: true },
        }),
      );
      const offered = Object.entries(ENGINE.facets.monitoring)
        .filter(([, state]) => state === "offered")
        .map(([panel]) => panel);
      const missing = offered.filter((panel) => monitoring[panel] === undefined);
      must(missing.length === 0, `no ${missing.join(", ")} in ${Object.keys(monitoring).join(", ")}`);
      const health = answered<Record<string, unknown>>(
        "POST /api/db/health",
        await studio.post("/api/db/health", { connection: OPEN }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });

    await check("one-way TLS by the CA, and mutual TLS with the client certificate, succeed", async () => {
      const tls = await succeeds(TLS);
      const mtls = await succeeds(MTLS);
      return `${tls} / ${mtls}`;
    });
    await check("the TLS server is refused when the CA is not given", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection({ ...TLS, id: `${String(TLS.id)}-no-ca`, ssl: { mode: "verify-full" } }),
      );
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
  } finally {
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
