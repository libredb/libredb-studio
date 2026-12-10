/**
 * Live check of a built Studio serving this package over its HTTP routes, against the seeded Oxia servers of
 * tests/fixtures/docker/README.md: does every editor surface answer over Studio's routes what the servers hold, does a
 * connection that reached nothing, or was refused, say so, and does a refused command leave the server as it was?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what the fixture servers answered once (the captures under
 * tests/fixtures/oxia/), through the record. Only a running Studio and running servers say what the routes answer
 * today: the keys a server holds, the leaders it names and the TLS and token it takes.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection on `oxia` (the open server), on a
 * port with nothing on it (a connection failure) and with a Data servers value holding a pattern (refused by name,
 * the pattern not repeated); the console's reads on the seeded keys (get, list, range-scan and their aliases), a
 * write verb and an internal key refused before anything is sent; the tree's shards and a key's Source; the Keys panel
 * walked from its first page to its end, and a prefix's pages; health; on `oxia-auth`, Test Connection over one-way
 * TLS by the CA with the fixture's token, the same with no token and with a token whose signature the server refuses,
 * each refused; and that MCP's tools/list offers no Oxia tool, since the grant keeps Oxia off MCP. The key count and
 * the rows of `/versions/counter` and of the marker are read before the first check and after the last, and any
 * difference fails the run (the legacy check's no-write rule). When the run states that Studio was started with
 * `DB_HTTP_BLOCK_PRIVATE_HOSTS=true`, it checks instead that Test Connection to the server's private address is refused
 * by that setting, since every other check needs that address reachable.
 *
 * Not carried from Studio's legacy live scripts, which drove the legacy provider's classes in the process (each is held
 * by the package's own tests over the captures, named in docs/oxia.md's Tests section): the provider's reads compared
 * with raw client reads, the Node bundle run, the factory build check and the natural-order blind spot read in
 * process. The token caution the connection dialog shows for a token with no expiry is the browser's, held by Studio's
 * e2e/oxia-provider.spec.ts; Test Connection does not answer it.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: the services of tests/fixtures/docker/README.md, `oxia` and `oxia-auth`, brought up and seeded as it says
 * (the raw seeder included), with the `oxia-auth-material` volume copied out to a directory only you can read, outside
 * the repository; then a built Studio with local auth and custom connections allowed for the admin, which reaches the
 * servers at LIBREDB_LIVE_OXIA_HOST. Studio sends a token without TLS only to this machine or through an SSH tunnel,
 * and `oxia-auth`'s certificate names `localhost`, so the host is `localhost`.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL             Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD          Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN               a bearer token of Studio's MCP endpoint
 *   LIBREDB_LIVE_OXIA_HOST               the servers' host as Studio reaches them, localhost
 *   LIBREDB_LIVE_OXIA_PORT               oxia's port, 6648 from the host
 *   LIBREDB_LIVE_OXIA_AUTH_PORT          oxia-auth's port, 6678 from the host
 *   LIBREDB_LIVE_OXIA_CERTS              the copy of the oxia-auth-material volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS    `true` when Studio was started with DB_HTTP_BLOCK_PRIVATE_HOSTS=true, else
 *                                        `false`: the run never guesses it
 *
 * RUN, from packages/provider-oxia:
 *   bun run live:oxia
 *
 * It sends no write: every command it runs is a read, and the refusals it checks are Studio's, before anything is
 * sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is
 * no `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, Mcp, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_OXIA_HOST",
  "LIBREDB_LIVE_OXIA_PORT",
  "LIBREDB_LIVE_OXIA_AUTH_PORT",
  "LIBREDB_LIVE_OXIA_CERTS",
  "LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS",
]);
if (!["true", "false"].includes(env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS)) {
  throw new Error("LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS must be true or false, and nothing was sent");
}
const BLOCKS_PRIVATE_HOSTS = env.LIBREDB_LIVE_BLOCKS_PRIVATE_HOSTS === "true";

/** A file of the copied volume, trimmed. */
const fileOf = (relative: string): string => readFileSync(join(env.LIBREDB_LIVE_OXIA_CERTS, relative), "utf8").trim();
const CA = fileOf("ca.crt");
const TOKEN = fileOf("token.jwt");
const BAD_SIGNATURE_TOKEN = fileOf("token-bad-signature.jwt");

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
/** The marker the seed writes last, with the set's name as its value (tests/fixtures/docker/README.md). */
const MARKER = "/libredb-fixture/seeded";
/** The key the seed writes five times, so its version moves on any write to it. */
const COUNTER = "/versions/counter";

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  TOKEN,
  BAD_SIGNATURE_TOKEN,
]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
}

/** An inline connection as the connection form sends one. */
function connection(name: string, port: string | number, extra: Row = {}): Row {
  return {
    id: `live-oxia-${RUN}-${name}`,
    name: `oxia live check (${name})`,
    type: "oxia",
    host: env.LIBREDB_LIVE_OXIA_HOST,
    port: Number(port),
    ...extra,
  };
}

const OPEN = connection("open", env.LIBREDB_LIVE_OXIA_PORT);
const AUTH = connection("auth", env.LIBREDB_LIVE_OXIA_AUTH_PORT, {
  password: TOKEN,
  ssl: { mode: "verify-full", caCert: CA },
});

/** The console's reads on the seeded keys, each with what its answer must hold. */
const READS: readonly (readonly [string, (page: Page) => boolean])[] = [
  [`get ${MARKER}`, (page) => page.rows.length === 1 && JSON.stringify(page.rows[0]).includes('"full"')],
  ["list -s /admin/ -e /admin//", (page) => page.rows.length > 0],
  ["ls -s /admin/ -e /admin//", (page) => page.rows.length > 0],
  ["range-scan -s /admin/ -e /admin//", (page) => page.rows.length > 0],
  ["scan -s /admin/ -e /admin//", (page) => page.rows.length > 0],
  ["oxia client get /libredb-fixture/seeded", (page) => page.rows.length === 1],
];

async function main(): Promise<void> {
  console.log(`Oxia live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console command on the open server, answered as a page. */
  const run = async (sql: string): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: OPEN, sql }));
  /** One console command on the open server that must be refused, answered as Studio's failure body. */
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
  /** One Keys panel page of the open server. */
  const keyPage = async (cursor: string | undefined, pattern?: string) =>
    answered<{ keys: string[]; cursor: string }>(
      "POST /api/db/keys/scan",
      await studio.post("/api/db/keys/scan", {
        connection: OPEN,
        ...(cursor === undefined ? {} : { cursor }),
        ...(pattern === undefined ? {} : { pattern }),
        count: ENGINE.objects.keyScan.maxCount,
      }),
    );
  /** Every page of the walk `pattern` names, from the first page to the cursor that ends it. */
  const walkPages = async (pattern?: string): Promise<string[][]> => {
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- each page follows the cursor of the one before
      const page = await keyPage(cursor, pattern);
      pages.push(page.keys);
      cursor = page.cursor;
    } while (cursor !== "0");
    return pages;
  };
  /** Every key of the walk `pattern` names, as its pages answered them. */
  const walk = async (pattern?: string): Promise<string[]> => (await walkPages(pattern)).flat();
  /** The key count and the rows of the counter and the marker, as one text. */
  const fingerprint = async (): Promise<string> => {
    const count = new Set(await walk()).size;
    const counter = await run(`get ${COUNTER}`);
    const marker = await run(`get ${MARKER}`);
    return JSON.stringify({ count, counter: counter.rows, marker: marker.rows });
  };

  const opened: Row[] = [OPEN, AUTH];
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
        "Test Connection to the server's private address is refused by DB_HTTP_BLOCK_PRIVATE_HOSTS",
        async () => {
          const failure = refused("POST /api/db/test-connection", await testConnection(OPEN));
          must(failure.error.includes("DB_HTTP_BLOCK_PRIVATE_HOSTS"), `${failure.kind}: ${failure.error}`);
          return `${failure.status} ${failure.kind}: ${failure.error}`;
        },
      );
      outcomes.finish(`${env.LIBREDB_LIVE_BASE_URL}, which blocks private hosts, so no other check ran`);
      return;
    }

    const before = await fingerprint();

    await check("Test Connection on the open server succeeds", () => succeeds(OPEN));
    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection({ ...connection("silent", 1), host: "127.0.0.1" }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("a Data servers value holding a pattern is refused, and the pattern is not repeated", async () => {
      const pattern = `${RUN}-*.invalid:6648`;
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection(connection("pattern", env.LIBREDB_LIVE_OXIA_PORT, { dataServers: pattern })),
      );
      must(!failure.error.includes(pattern), `the refusal repeats the pattern: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    for (const [command, holds] of READS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the console answers ${command}`, async () => {
        const page = await run(command);
        must(holds(page), `${page.rows.length} rows, fields ${page.fields.join(", ")}`);
        return `${page.rows.length} rows`;
      });
    }
    await check("a write verb is refused before anything is sent", async () => {
      const failure = await refuse(`delete ${MARKER}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("a key under __oxia/ is refused before anything is sent", async () => {
      const failure = await refuse("get __oxia/term");
      must(failure.error.includes("__oxia/"), `${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check("the tree lists the shards, and a key's Source tab answers", async () => {
      const shards = answered<{ name: string }[]>(
        "POST /api/db/objects/list",
        await studio.post("/api/db/objects/list", { connection: OPEN, container: [], kind: "shard" }),
      );
      must(shards.length > 0, "the tree lists no shard");
      const document = answered<{ parts: { id: string; title?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: OPEN, path: [MARKER], kind: "key" }),
      );
      must(document.parts.length > 0, `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `${shards.length} shards; parts ${document.parts.map((part) => part.title ?? part.id).join(", ")}`;
    });

    // The first page of a walk with no pattern lists the top-level folders discovery found before the walk's own keys
    // (src/key-scan.ts), and the walk answers each of those keys again where it reaches it, as the legacy live check's
    // "walk's part" rule held; the panel draws each key once. So no page holds a key twice, and past the first page the
    // walk answers each key once.
    await check(
      "the Keys panel walks every key to its end, the walk's part each key once, and a prefix's pages hold only its keys",
      async () => {
        const pages = await walkPages();
        const keys = pages.flat();
        must(
          pages.every((page) => new Set(page).size === page.length),
          "a page answered a key twice",
        );
        const later = pages.slice(1).flat();
        must(new Set(later).size === later.length, "the walk past the first page answered a key twice");
        must(!keys.some((key) => key.startsWith("__oxia/")), "an internal key was answered");
        const admin = await walk("/admin/");
        must(admin.length > 0, "the /admin/ prefix answered no key");
        must(
          admin.every((key) => key.startsWith("/admin/")),
          `a key outside the prefix: ${admin.find((key) => !key.startsWith("/admin/"))}`,
        );
        return `${new Set(keys).size} keys, ${keys.length - new Set(keys).size} of the first page's folder keys again, ${admin.length} under /admin/`;
      },
    );

    await check("health answers", async () => {
      const health = answered<Row>("POST /api/db/health", await studio.post("/api/db/health", { connection: OPEN }));
      return `health ${Object.keys(health).join(", ")}`;
    });

    await check("over one-way TLS by the CA, the fixture's token is accepted", () => succeeds(AUTH));
    await check("with no token, the authenticated server refuses the connection", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection({ ...AUTH, id: `${String(AUTH.id)}-no-token`, password: "" }),
      );
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("a token whose signature the server refuses is an authentication failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await testConnection({ ...AUTH, id: `${String(AUTH.id)}-bad-signature`, password: BAD_SIGNATURE_TOKEN }),
      );
      must(failure.kind === "authentication", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check("MCP's tools/list offers no Oxia tool, as the grant keeps Oxia off MCP", async () => {
      const listed = await new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN).request("tools/list");
      const names = ((listed.tools ?? []) as { name: string }[]).map((tool) => tool.name);
      must(!names.some((name) => name.includes("oxia")), `the tools are ${names.join(", ")}`);
      return `${names.length} tools, none of them Oxia's`;
    });

    await check(
      "the key count and the counter's and the marker's rows are what they were before the first check",
      async () => {
        const after = await fingerprint();
        must(after === before, `before ${before}, after ${after}`);
        return "unchanged";
      },
    );
  } finally {
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
