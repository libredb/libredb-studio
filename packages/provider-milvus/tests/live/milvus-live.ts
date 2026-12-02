/**
 * Live check of a built Studio serving this package over its HTTP routes, against the seeded Milvus servers of
 * tests/fixtures/docker/README.md: does every editor surface answer over Studio's routes what the servers hold, does a
 * connection that reached nothing, or was refused, say so, and does a refused request leave the servers as they were?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what the fixture servers answered once (the captures under
 * tests/fixtures/), through the record. Only a running Studio and running servers say what the routes answer today:
 * the version a server reports, the vectors a query carries, the users a server accepts and the TLS it speaks.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection on `milvus` as root with the
 * documented default pair (whose warning the connection dialog shows, held by e2e/milvus-provider.spec.ts) and as
 * `reader`, with a password the server refuses (an authentication failure) and on a port with nothing on it (a
 * connection failure); each of the console's 15 routes on the seeded collections; every dense and sparse vector cell
 * of tests/fixtures/vector/milvus/expected-cells.json on a loaded collection read back through Studio and compared as
 * 32-bit floats; a query of `shadowed`, whose rows hold different dynamic keys, answered with each row's absent key
 * left out; a search answering the same row set twice, compared without order and without its distance; a write route
 * refused before anything is sent, with every loaded seeded collection's row count the same before and after; the
 * tree's collections and a collection's Source; the monitoring panels the manifest offers, and health; Release and
 * then Load of `scratch` as the admin, each with its preview and an audit row, which leave it loaded as the seed left
 * it, and both refused on a read-only connection before any request; one-way TLS on `milvus-tls` by the CA, mutual
 * TLS on `milvus-mtls` with the client certificate, and the TLS server refused when the CA is not given. When the run
 * states that Studio was started with `DB_HTTP_BLOCK_PRIVATE_HOSTS=true`, it checks instead that Test Connection to
 * the servers' private address is refused by that setting, since every other check needs that address reachable.
 *
 * Not carried from Studio's legacy live scripts, which drove the legacy provider's classes and transport in the
 * process (each is held by the package's own tests over the captures, or probed by hand at the server leg): the
 * transport's channel reuse, proxy variables, keepalive and one request per lost answer; the provider's reads
 * compared with raw client reads; the embedding-list and binary cells compared through a raw client, which the
 * package's vector-fixture-cells test holds over the captures; a load the live check owns of a collection it created.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the services of tests/fixtures/docker/README.md, `milvus`, `milvus-tls` and `milvus-mtls`, brought up and
 * seeded as it says, with the credentials and certificate volumes copied out to directories only you can read, outside
 * the repository; then a built Studio with local auth and custom connections allowed for the admin, which reaches the
 * servers at LIBREDB_LIVE_MILVUS_HOST. Studio sends a password without TLS only to this machine or through an SSH
 * tunnel, so the host is a loopback address, which the TLS servers' certificate names.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL             Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD          Studio's admin's password
 *   LIBREDB_LIVE_MILVUS_HOST             the servers' host as Studio reaches them, such as 127.0.0.1
 *   LIBREDB_LIVE_MILVUS_PORT             milvus's port, 19530 from the host
 *   LIBREDB_LIVE_MILVUS_TLS_PORT         milvus-tls's gRPC port, 19531 from the host
 *   LIBREDB_LIVE_MILVUS_MTLS_PORT        milvus-mtls's port, 19532 from the host
 *   LIBREDB_LIVE_MILVUS_CREDENTIALS      the copy of the credentials volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_MILVUS_CERTS            the copy of the certificate volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS    `true` when Studio was started with DB_HTTP_BLOCK_PRIVATE_HOSTS=true, else
 *                                        `false`: the run never guesses it
 *
 * RUN, from packages/provider-milvus:
 *   bun run live:milvus
 *
 * Its only writes are the Release and the Load of `scratch`, which no capture reads and the seed leaves loaded and
 * empty; every other request it sends is a read, and the refusals it checks are Studio's, before anything is sent. The
 * test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import expectedCells from "../fixtures/vector/milvus/expected-cells.json" with { type: "json" };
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
  "LIBREDB_LIVE_MILVUS_HOST",
  "LIBREDB_LIVE_MILVUS_PORT",
  "LIBREDB_LIVE_MILVUS_TLS_PORT",
  "LIBREDB_LIVE_MILVUS_MTLS_PORT",
  "LIBREDB_LIVE_MILVUS_CREDENTIALS",
  "LIBREDB_LIVE_MILVUS_CERTS",
  "LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS",
]);
if (!["true", "false"].includes(env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS)) {
  throw new Error("LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS must be true or false, and nothing was sent");
}
const BLOCKS_PRIVATE_HOSTS = env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS === "true";

/** A file of a copied volume, trimmed. */
const fileOf = (directory: string, relative: string): string => readFileSync(join(directory, relative), "utf8").trim();
const READER_PASSWORD = fileOf(env.LIBREDB_LIVE_MILVUS_CREDENTIALS, "reader.password");
const CA = fileOf(env.LIBREDB_LIVE_MILVUS_CERTS, "ca.pem");
const CLIENT_CERT = fileOf(env.LIBREDB_LIVE_MILVUS_CERTS, "client.pem");
const CLIENT_KEY = fileOf(env.LIBREDB_LIVE_MILVUS_CERTS, "client.key");

const ENGINE = manifest.engines[0];
/** The documented default root pair, read from the manifest's credential warning, never written here. */
const DEFAULT_PAIR = ENGINE.connection.credentialWarnings.find((warning) => warning.kind === "pair");
if (DEFAULT_PAIR?.user === undefined || DEFAULT_PAIR.password === undefined) {
  throw new Error("the manifest states no default pair, and nothing was sent");
}
const ROOT_USER = DEFAULT_PAIR.user;
const ROOT_PASSWORD = DEFAULT_PAIR.password;
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/** The loaded collections of `default` the seed creates (tests/fixtures/docker/README.md); `unloaded_big` is released. */
const LOADED = [
  "docs_int64",
  "docs_varchar",
  "edge_values",
  "emb_list",
  "fts",
  "large_topk",
  "pk_partitioned",
  "scratch",
  "shadowed",
  "wide_768",
];

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, READER_PASSWORD, CLIENT_KEY]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
  readonly warnings?: readonly unknown[];
}

/** An inline connection as the connection form sends one. */
function connection(name: string, port: string | number, user?: string, password?: string, extra: Row = {}): Row {
  return {
    id: `live-milvus-${RUN}-${name}`,
    name: `milvus live check (${name})`,
    type: "milvus",
    host: env.LIBREDB_LIVE_MILVUS_HOST,
    port: Number(port),
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...extra,
  };
}

const ROOT = connection("root", env.LIBREDB_LIVE_MILVUS_PORT, ROOT_USER, ROOT_PASSWORD);
const READER = connection("reader", env.LIBREDB_LIVE_MILVUS_PORT, "reader", READER_PASSWORD);
const READ_ONLY_ROOT = connection("read-only", env.LIBREDB_LIVE_MILVUS_PORT, ROOT_USER, ROOT_PASSWORD, {
  readOnly: true,
});
const TLS = connection("tls", env.LIBREDB_LIVE_MILVUS_TLS_PORT, ROOT_USER, ROOT_PASSWORD, {
  ssl: { mode: "verify-full", caCert: CA },
});
const MTLS = connection("mtls", env.LIBREDB_LIVE_MILVUS_MTLS_PORT, ROOT_USER, ROOT_PASSWORD, {
  ssl: { mode: "verify-full", caCert: CA, clientCert: CLIENT_CERT, clientKey: CLIENT_KEY },
});

const request = (route: string, body: object): string => `POST /v2/vectordb/${route}\n${JSON.stringify(body)}`;
const VECTOR8 = [0.35355339, 0.35355339, 0.35355339, 0.35355339, 0.35355339, 0.35355339, 0.35355339, 0.35355339];

/**
 * One request of each of the console's 15 routes on the seeded objects, each with what its answer must hold, or
 * `refused` where the server's answer is a query failure: no alias is seeded, so describing one names a missing alias.
 */
const ROUTES: readonly (readonly [string, string, ((page: Page) => boolean) | "refused"])[] = [
  ["databases/list", request("databases/list", {}), (page) => JSON.stringify(page.rows).includes('"probe_db"')],
  ["databases/describe", request("databases/describe", { dbName: "default" }), (page) => page.rows.length > 0],
  [
    "collections/list",
    request("collections/list", { dbName: "default" }),
    (page) => LOADED.every((name) => JSON.stringify(page.rows).includes(`"${name}"`)),
  ],
  [
    "collections/describe",
    request("collections/describe", { collectionName: "docs_int64" }),
    (page) => page.rows.length > 0,
  ],
  [
    "collections/get_stats",
    request("collections/get_stats", { collectionName: "docs_int64" }),
    (page) => page.rows.length === 1,
  ],
  [
    "collections/get_load_state",
    request("collections/get_load_state", { collectionName: "unloaded_big" }),
    (page) => JSON.stringify(page.rows).includes("NotLoad"),
  ],
  ["partitions/list", request("partitions/list", { collectionName: "docs_int64" }), (page) => page.rows.length >= 3],
  ["indexes/list", request("indexes/list", { collectionName: "docs_int64" }), (page) => page.rows.length > 0],
  [
    "indexes/describe",
    request("indexes/describe", { collectionName: "docs_int64", indexName: "vec" }),
    (page) => page.rows.length > 0,
  ],
  ["aliases/list", request("aliases/list", { collectionName: "docs_int64" }), () => true],
  ["aliases/describe", request("aliases/describe", { aliasName: `no_such_alias_${RUN.slice(5)}` }), "refused"],
  [
    "entities/query",
    request("entities/query", { collectionName: "docs_int64", filter: "seq < 5", outputFields: ["seq"], limit: 5 }),
    (page) => page.rows.length === 5,
  ],
  [
    "entities/get",
    request("entities/get", { collectionName: "docs_varchar", id: ["vc-0001", "vc-0002"], outputFields: ["pk"] }),
    (page) => page.rows.length === 2,
  ],
  [
    "entities/search",
    request("entities/search", { collectionName: "docs_int64", annsField: "vec", data: [VECTOR8], limit: 3 }),
    (page) => page.rows.length === 3 && page.fields.includes("distance"),
  ],
  [
    "entities/hybrid_search",
    request("entities/hybrid_search", {
      collectionName: "docs_varchar",
      search: [
        { annsField: "f16", data: [[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]], limit: 10 },
        { annsField: "sparse", data: [{ "17": 0.4, "230": 0.2 }], limit: 10 },
      ],
      rerank: { strategy: "rrf", params: { k: 60 } },
      outputFields: ["pk"],
      limit: 5,
    }),
    (page) => page.rows.length > 0,
  ],
];

/** Each value as the 32-bit float a vector stores; a byte cell, as Studio's route writes bytes, as its bytes. */
function asFloat32(value: unknown): unknown {
  if (typeof value === "number") return Math.fround(value);
  if (Array.isArray(value)) return value.map(asFloat32);
  if (value !== null && typeof value === "object") {
    const object = value as Row;
    if (object.type === "Buffer" && Array.isArray(object.data)) return object.data;
    return Object.fromEntries(
      Object.entries(object)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => [name, asFloat32(item)]),
    );
  }
  return value;
}

/** A filter's value as Milvus's expression text: a string quoted, a number as its digits. */
const valueText = (value: number | string): string =>
  typeof value === "number" ? String(value) : JSON.stringify(value);

async function main(): Promise<void> {
  console.log(`Milvus live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console request on `target`, answered as a page. */
  const runOn = async (target: Row, sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: target, sql }));
  const run = (sql: string) => runOn(ROOT, sql);
  /** One console request on root's connection that must be refused, answered as Studio's failure body. */
  const refuse = async (sql: string) =>
    refused("POST /api/db/query", await studio.post("/api/db/query", { connection: ROOT, sql }));
  const testConnection = (target: Row) => studio.post("/api/db/test-connection", { connection: target });
  const succeeds = async (target: Row): Promise<string> => {
    const answer = answered<{ success: boolean; message: string }>(
      "POST /api/db/test-connection",
      await testConnection(target),
    );
    must(answer.success, `the test answered ${answer.message}`);
    return answer.message;
  };
  /** Every loaded seeded collection's row count, as one text. */
  const rowCounts = async (): Promise<string> => {
    const counts: string[] = [];
    for (const name of LOADED) {
      // oxlint-disable-next-line no-await-in-loop -- one count at a time, in order
      const page = await run(request("entities/query", { collectionName: name, outputFields: ["count(*)"] }));
      counts.push(`${name}=${JSON.stringify(page.rows[0])}`);
    }
    return counts.join(", ");
  };
  /** One maintenance call on `target`: its preview, or its run. */
  const maintenance = (target: Row, path: "/api/db/maintenance" | "/api/db/maintenance/preview", type: string) =>
    studio.post(path, { connection: target, type, target: "scratch", container: "default" });

  const opened: Row[] = [ROOT, READER, READ_ONLY_ROOT, TLS, MTLS];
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

    await check("Test Connection as root with the documented default pair succeeds", () => succeeds(ROOT));
    await check("Test Connection as reader succeeds", () => succeeds(READER));
    await check("Test Connection with a password the server refuses is an authentication failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection(connection("wrong", env.LIBREDB_LIVE_MILVUS_PORT, "reader", crypto.randomUUID())),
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

    for (const [route, text, holds] of ROUTES) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the console answers ${route}`, async () => {
        if (holds === "refused") {
          const failure = await refuse(text);
          must(failure.kind === "query", `kind ${failure.kind}: ${failure.error}`);
          return `${failure.status} ${failure.kind}: ${failure.error}`;
        }
        const page = await run(text);
        must(holds(page), `${page.rows.length} rows, fields ${page.fields.join(", ")}`);
        return `${page.rows.length} rows`;
      });
    }

    await check(
      "every dense and sparse vector cell of a loaded collection reads back as the seed wrote it",
      async () => {
        const { cells } = expectedCells as {
          cells: {
            collection: string;
            match: { field: string; value: number | string };
            field: string;
            cell: unknown;
            kind: string;
          }[];
        };
        let compared = 0;
        for (const cell of cells) {
          const [database, collection] = cell.collection.split("/") as [string, string];
          if (cell.kind === "multi" || database !== "default" || !LOADED.includes(collection)) continue;
          // oxlint-disable-next-line no-await-in-loop -- one read at a time, in order
          const page = await run(
            request("entities/query", {
              collectionName: collection,
              filter: `${cell.match.field} == ${valueText(cell.match.value)}`,
              outputFields: [cell.field],
              limit: 1,
            }),
          );
          const where = `${cell.collection} ${cell.match.field} ${String(cell.match.value)} ${cell.field}`;
          must(page.fields.includes(cell.field), `${where}: fields ${page.fields.join(", ")}`);
          must(
            JSON.stringify(asFloat32(page.rows[0]?.[cell.field])) === JSON.stringify(asFloat32(cell.cell)),
            `${where}: the cell differs as float32`,
          );
          compared += 1;
        }
        return `${compared} cells`;
      },
    );

    await check("a query of shadowed leaves each row's absent dynamic key out", async () => {
      const page = await run(request("entities/query", { collectionName: "shadowed", filter: "id >= 0", limit: 10 }));
      must(page.rows.length > 0, "no rows");
      const lacking = page.rows.filter((row) => page.fields.some((field) => !Object.hasOwn(row, field)));
      must(lacking.length > 0, `every row holds every field ${page.fields.join(", ")}`);
      return `${page.rows.length} rows, ${lacking.length} lacking a dynamic key; fields ${page.fields.join(", ")}`;
    });

    await check("a search answers the same row set twice, compared without its distance", async () => {
      const text = request("entities/search", {
        collectionName: "docs_int64",
        annsField: "vec",
        data: [VECTOR8],
        outputFields: ["seq"],
        limit: 5,
      });
      const once = await run(text);
      const again = await run(text);
      must(once.rows.length === 5, `${once.rows.length} rows`);
      must(rowSetText(once.rows) === rowSetText(again.rows), "the two answers hold other rows");
      return `${once.rows.length} rows alike`;
    });

    await check("a write route is refused before anything is sent, and no row count moves", async () => {
      const before = await rowCounts();
      const write = await refuse(request("entities/insert", { collectionName: "scratch", data: [{ id: 1 }] }));
      const after = await rowCounts();
      must(after === before, `the row counts were ${before} and are ${after}`);
      return `${write.status} ${write.error}`;
    });

    await check("the tree lists the seeded collections", async () => {
      const listed = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: ROOT, container: ["default"], kind: "collection" }),
      );
      const names = listed.map((object) => object.name);
      const missing = LOADED.filter((name) => !names.includes(name));
      must(missing.length === 0, `no ${missing.join(", ")} among ${names.join(", ")}`);
      return `${listed.length} listed`;
    });
    await check("a collection's Source tab answers", async () => {
      const document = answered<{ parts: { id: string; title?: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", {
          connection: ROOT,
          path: ["default", "docs_int64"],
          kind: "collection",
        }),
      );
      must(document.parts.length > 0, `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `parts ${document.parts.map((part) => part.title ?? part.id).join(", ")}`;
    });

    await check("the monitoring panels the manifest offers answer, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        await studio.post("/api/db/monitoring", {
          connection: ROOT,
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
        await studio.post("/api/db/health", { connection: ROOT }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });

    await check("Release and Load of scratch are refused on a read-only connection before any request", async () => {
      const lines: string[] = [];
      for (const type of ["release", "load"]) {
        // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, in order
        const answer = await maintenance(READ_ONLY_ROOT, "/api/db/maintenance", type);
        const failure = refused("POST /api/db/maintenance", answer);
        must(failure.outcome === "not-sent", `${type}: outcome ${failure.outcome}: ${failure.error}`);
        lines.push(`${type}: ${failure.error}`);
      }
      return lines.join(" / ");
    });
    await check("Release and then Load of scratch run as the admin, each previewed and audited", async () => {
      const lines: string[] = [];
      for (const type of ["release", "load"]) {
        // oxlint-disable-next-line no-await-in-loop -- the preview, then the run, then the next operation
        const previewed = await maintenance(ROOT, "/api/db/maintenance/preview", type);
        const preview = answered<Row>("POST /api/db/maintenance/preview", previewed);
        // oxlint-disable-next-line no-await-in-loop -- the run follows its preview
        const ran = await maintenance(ROOT, "/api/db/maintenance", type);
        const result = answered<{ success?: boolean; message?: string }>("POST /api/db/maintenance", ran);
        must(result.success !== false, `${type}: ${result.message}`);
        lines.push(`${type}: ${result.message} (preview ${Object.keys(preview).join(", ")})`);
      }
      const audit = answered<{ events: { action?: string; target?: string }[] }>(
        "GET /api/admin/audit",
        await studio.get("/api/admin/audit?type=maintenance&limit=20"),
      );
      for (const action of ["RELEASE", "LOAD"]) {
        must(
          audit.events.some((event) => event.action === action && event.target === "scratch"),
          `no ${action} row for scratch among the audit's last 20 maintenance rows`,
        );
      }
      const state = await run(request("collections/get_load_state", { collectionName: "scratch" }));
      must(JSON.stringify(state.rows).includes("Loaded"), `scratch is ${JSON.stringify(state.rows)}`);
      return lines.join(" / ");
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
