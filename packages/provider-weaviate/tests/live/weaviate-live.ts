/**
 * Live check of a built Studio serving this package over its HTTP routes, against the seeded Weaviate servers of
 * tests/fixtures/docker/README.md: does every editor surface answer over Studio's routes what the servers hold, does
 * a connection that reached nothing, or was refused, say so, and does a search answer the same rows over REST and over
 * GraphQL?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what the fixture servers answered the legacy provider once
 * (tests/fixtures/README.md), through the record. Only a running Studio and running servers say what the routes answer
 * today: the version a server reports, the path its searches take, the vectors an object read carries and the
 * refusals a key meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection with the reader's key, with a key
 * the server refuses (an authentication failure) and on a port with nothing on it (a connection failure); on the keyed
 * server, the meta read, the schema read, an object list of `Article` with `include=vector` whose `$vector` cells are
 * 16 numbers, a BM25 search, an aggregate count of the 500 seeded objects and a count of the HOT tenant `acme`, a read
 * naming the COLD tenant `umbrella` of the collection that wakes a tenant on any data read refused before it is
 * sent and the tenant still COLD after, a write route and a
 * hybrid search at `alpha` 0.5 each refused before anything is sent; the tree's collections and `Article`'s Source tab
 * with its two parts; the monitoring panels the manifest offers, and health; then the path parity: each request of
 * `PARITY_REQUESTS` on the anonymous 1.40.2 server, which answers it over REST search, and on 1.38.22 and 1.37.4,
 * which answer it over GraphQL, answered the same rows once each row set is sorted, since a grouped aggregate's groups
 * come in no defined order, and without a search's distance or score, which REST and GraphQL write to other
 * precisions.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the services of tests/fixtures/docker/README.md, `weaviate`, `weaviate-1-37`, `weaviate-1-38` and
 * `weaviate-auth`, brought up and seeded as it says, with the reader's key copied out of the keys volume; then a built
 * Studio with local auth and custom connections allowed for the admin, which reaches the servers at
 * LIBREDB_LIVE_WEAVIATE_HOST. Studio sends a key without TLS only to this machine or through an SSH tunnel, so the host
 * is a loopback address unless the keyed server is reached over TLS.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                 Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL              Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD           Studio's admin's password
 *   LIBREDB_LIVE_WEAVIATE_HOST            the servers' host as Studio reaches them, such as 127.0.0.1
 *   LIBREDB_LIVE_WEAVIATE_AUTH_PORT       weaviate-auth's port, 18283 from the host
 *   LIBREDB_LIVE_WEAVIATE_READER_KEY      the reader's key on weaviate-auth
 *   LIBREDB_LIVE_WEAVIATE_REST_PORT       weaviate's port (1.40.2, anonymous), 18280 from the host
 *   LIBREDB_LIVE_WEAVIATE_138_PORT        weaviate-1-38's port, 18285 from the host
 *   LIBREDB_LIVE_WEAVIATE_137_PORT        weaviate-1-37's port, 18281 from the host
 *
 * RUN, from packages/provider-weaviate:
 *   bun run live:weaviate
 *
 * It writes nothing to any server: every request it sends is a read, and the refusals it checks are Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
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
  "LIBREDB_LIVE_WEAVIATE_HOST",
  "LIBREDB_LIVE_WEAVIATE_AUTH_PORT",
  "LIBREDB_LIVE_WEAVIATE_READER_KEY",
  "LIBREDB_LIVE_WEAVIATE_REST_PORT",
  "LIBREDB_LIVE_WEAVIATE_138_PORT",
  "LIBREDB_LIVE_WEAVIATE_137_PORT",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/** The seeded `Article` collection's objects and its one unnamed vector's dimension (tests/fixtures/docker/README.md). */
const ARTICLES = 500;
const ARTICLE_DIMENSION = 16;

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, env.LIBREDB_LIVE_WEAVIATE_READER_KEY]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
  readonly warnings?: readonly unknown[];
}

/** An inline connection as the connection form sends one. */
function connection(name: string, port: string | number, password?: string): Row {
  return {
    id: `live-weaviate-${RUN}-${name}`,
    name: `weaviate live check (${name})`,
    type: "weaviate",
    host: env.LIBREDB_LIVE_WEAVIATE_HOST,
    port: Number(port),
    ...(password === undefined ? {} : { password }),
  };
}

const READER = connection("reader", env.LIBREDB_LIVE_WEAVIATE_AUTH_PORT, env.LIBREDB_LIVE_WEAVIATE_READER_KEY);
const PATHS = [
  ["1.40.2 over REST", connection("rest", env.LIBREDB_LIVE_WEAVIATE_REST_PORT)],
  ["1.38.22 over GraphQL", connection("v138", env.LIBREDB_LIVE_WEAVIATE_138_PORT)],
  ["1.37.4 over GraphQL", connection("v137", env.LIBREDB_LIVE_WEAVIATE_137_PORT)],
] as const;

const V16 = "[0.1, -0.2, 0.3, 0.4, -0.5, 0.6, 0.7, -0.8, 0.9, 0.1, 0.2, -0.3, 0.4, 0.5, -0.6, 0.7]";

/**
 * The searches and aggregates the path parity sends to every server, each written in the REST shape: every search
 * kind the console runs, the where operators of each value type, and the aggregate with and without groupBy. A filter
 * by `WithinGeoRange` is left out, since 1.37 counts such an aggregate as 0 (docs/weaviate.md, "Known limitations").
 * A search for `article`, which every title holds, scores its matches alike, and a limit below their number picks any
 * of the ties on each server, so those two ask for every one of the 500 articles a filter admits.
 */
const PARITY_REQUESTS: readonly string[] = [
  'POST /v1/search/Article/bm25 {"query": "vector", "limit": 5, "returnProperties": ["title", "wordCount"]}',
  'POST /v1/search/Article/bm25 {"query": "vector", "where": {"path": ["category"], "operator": "Equal", "valueText": "alpha"}, "limit": 5, "returnProperties": ["title"]}',
  'POST /v1/search/Article/hybrid {"query": "graph", "alpha": 0, "limit": 5, "returnProperties": ["title"]}',
  `POST /v1/search/Article/near-vector {"vector": ${V16}, "limit": 5, "returnProperties": ["title"], "returnMetadata": ["distance"]}`,
  'POST /v1/search/Article/bm25 {"query": "article", "where": {"path": ["wordCount"], "operator": "GreaterThan", "valueInt": 400}, "limit": 500, "returnProperties": ["wordCount"]}',
  'POST /v1/search/Article/bm25 {"query": "article", "where": {"path": ["tags"], "operator": "ContainsAny", "valueTextArray": ["graph", "shard"]}, "limit": 500, "returnProperties": ["title"]}',
  'POST /v1/aggregate/Article {"where": {"path": ["published"], "operator": "Equal", "valueBoolean": false}}',
  'POST /v1/aggregate/Article {"groupBy": "category"}',
];

/** A page's rows as one comparable text, without a search's measures (./live-support.ts, `rowSetText`). */
function rowsText(page: Page): string {
  return rowSetText(page.rows);
}

async function main(): Promise<void> {
  console.log(`Weaviate live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console request on `target`, answered as a page. */
  const runOn = async (target: Row, sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: target, sql }));
  const run = (sql: string) => runOn(READER, sql);
  /** One console request on the reader's connection that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: READER, sql }));
  /** The COLD tenant's status as the server reports it, read through its own record, which wakes no tenant. */
  const umbrellaStatus = async (): Promise<unknown> =>
    (await run("GET /v1/schema/TenantNotesAuto/tenants/umbrella")).rows[0]?.activityStatus;

  const opened: Row[] = [READER, ...PATHS.map(([, target]) => target)];
  try {
    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("Test Connection with the reader's key succeeds", async () => {
      const answer = answered<{ success: boolean; message: string }>(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: READER }),
      );
      must(answer.success, `the test answered ${answer.message}`);
      return answer.message;
    });
    await check("Test Connection with a key the server refuses is an authentication failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", {
          connection: connection("wrong", env.LIBREDB_LIVE_WEAVIATE_AUTH_PORT, crypto.randomUUID()),
        }),
      );
      must(failure.kind === "authentication", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await studio.post("/api/db/test-connection", { connection: { ...connection("silent", 1), host: "127.0.0.1" } }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check("the meta read names the server's version", async () => {
      const page = await run("GET /v1/meta");
      must(page.rows.length === 1, `${page.rows.length} rows`);
      return `fields ${page.fields.join(", ")}`;
    });
    await check("the schema read lists the seeded collections", async () => {
      const text = JSON.stringify((await run("GET /v1/schema")).rows);
      const missing = ["Article", "Author", "Product", "TenantNotes"].filter((name) => !text.includes(`"${name}"`));
      must(missing.length === 0, `no ${missing.join(", ")} in the schema read`);
      return "Article, Author, Product and TenantNotes listed";
    });
    await check("an object list with include=vector carries each object's vector as its numbers", async () => {
      const page = await run("GET /v1/objects?class=Article&limit=3&include=vector");
      must(page.rows.length === 3, `${page.rows.length} rows`);
      must(page.fields.includes("$vector"), `fields ${page.fields.join(", ")}`);
      const cell = page.rows[0]?.$vector;
      must(
        Array.isArray(cell) && cell.length === ARTICLE_DIMENSION && cell.every((n) => typeof n === "number"),
        `the first $vector cell is ${JSON.stringify(cell).slice(0, 120)}`,
      );
      return `3 objects, each $vector ${ARTICLE_DIMENSION} numbers`;
    });
    await check("a BM25 search answers its rows", async () => {
      const page = await run(
        'POST /v1/search/Article/bm25 {"query": "vector", "limit": 5, "returnMetadata": ["score"]}',
      );
      must(
        page.rows.length > 0 && page.fields.includes("$score"),
        `${page.rows.length} rows, ${page.fields.join(", ")}`,
      );
      return `${page.rows.length} rows`;
    });
    await check("an aggregate counts every seeded object, and a HOT tenant's count answers", async () => {
      const all = (await run("POST /v1/aggregate/Article {}")).rows[0]?.count;
      must(Number(all) === ARTICLES, `the count is ${String(all)}`);
      const acme = (await run('POST /v1/aggregate/TenantNotes {"tenant": "acme"}')).rows[0]?.count;
      must(Number(acme) > 0, `acme's count is ${String(acme)}`);
      return `Article ${String(all)}, acme ${String(acme)}`;
    });
    await check("a read naming a COLD tenant is refused before it is sent, and the tenant stays COLD", async () => {
      const before = await umbrellaStatus();
      must(before === "COLD", `umbrella is ${String(before)} before the read`);
      const failure = await refuse('POST /v1/aggregate/TenantNotesAuto {"tenant": "umbrella"}');
      const after = await umbrellaStatus();
      must(after === "COLD", `umbrella is ${String(after)} after the read`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("a write route and a hybrid search at alpha 0.5 are refused before anything is sent", async () => {
      const write = await refuse("DELETE /v1/schema/Article");
      const hybrid = await refuse('POST /v1/search/Article/hybrid {"query": "graph", "alpha": 0.5}');
      const left = (await run("POST /v1/aggregate/Article {}")).rows[0]?.count;
      must(Number(left) === ARTICLES, `Article holds ${String(left)} after the refused write`);
      return `${write.status} ${write.error} / ${hybrid.status} ${hybrid.error}`;
    });

    await check("the tree lists the seeded collections", async () => {
      const listed = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: READER, container: [], kind: "collection" }),
      );
      const names = listed.map((object) => object.name);
      must(names.includes("Article") && names.includes("TenantNotes"), `listed ${names.join(", ")}`);
      return `${listed.length} listed`;
    });
    await check("a collection's Source tab carries its schema and its state", async () => {
      const document = answered<{ parts: { id: string; title?: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: READER, path: ["Article"], kind: "collection" }),
      );
      must(document.parts.length === 2, `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `parts ${document.parts.map((part) => part.title ?? part.id).join(", ")}`;
    });

    await check("the monitoring panels the manifest offers answer, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", {
          connection: READER,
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
        await studio.post("/api/db/health", { connection: READER }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });

    for (const [index, request] of PARITY_REQUESTS.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`path parity ${index + 1}: REST and GraphQL answer the same rows`, async () => {
        const [first, ...others] = await Promise.all(
          PATHS.map(async ([label, target]) => ({ label, rows: rowsText(await runOn(target, request)) })),
        );
        if (first === undefined) throw new Error("no server to compare");
        const differing = others.filter((other) => other.rows !== first.rows).map((other) => other.label);
        must(differing.length === 0, `${differing.join(" and ")} answered other rows than ${first.label}`);
        return `${PATHS.map(([label]) => label).join(", ")} answered ${JSON.parse(first.rows).length} rows alike`;
      });
    }
  } finally {
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
