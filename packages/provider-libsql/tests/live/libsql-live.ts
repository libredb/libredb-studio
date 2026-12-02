/**
 * Live check of a built Studio serving this package over its HTTP routes, against libSQL servers of the operator's
 * choosing: does every editor surface answer over Studio's routes what the server holds, and does a connection that
 * reached nothing, or was refused, say so?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record against a fake Hrana server on a loopback listener,
 * so they say what the package answers to what a server answered once. Only a running Studio and a running sqld say
 * what the routes answer today, and only sqld says which credential it accepts.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection with each credential form (a
 * token on the server that checks JWTs, a user name and password on the one that checks HTTP Basic, nothing on the one
 * that checks none), a token signed by no key the server holds refused, and a port with nothing on it answered as a
 * connection failure; then, on a table the run makes with the writable token: a read with a bound parameter, a key
 * past 2^53 read back as its digits, a BLOB and a REAL cell, a page of one row that says another exists and the whole
 * table read unbounded, the estimating plan, the tree's four kinds, a table's Source tab, a reindex and the integrity
 * check, the monitoring panels and health.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: three sqld servers, as `ghcr.io/tursodatabase/libsql-server` (the version Studio's `database-compose.yml`
 * pins for its `libsql` service), each with `SQLD_NODE=primary`: one started with `SQLD_AUTH_JWT_KEY` (an Ed25519
 * public key), one with `SQLD_HTTP_AUTH=basic:<base64 of user:password>`, and one with neither; two tokens signed by
 * the first's private key, one carrying `"a": "rw"` and one `"a": "ro"`; then a built Studio with local auth and
 * custom connections allowed for the admin, which reaches the three servers at LIBREDB_LIVE_LIBSQL_HOST.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         the admin's password
 *   LIBREDB_LIVE_LIBSQL_HOST            the servers' host as Studio reaches them
 *   LIBREDB_LIVE_LIBSQL_JWT_PORT        the port of the server that checks JWTs
 *   LIBREDB_LIVE_LIBSQL_RW_TOKEN        a token that server accepts for writes
 *   LIBREDB_LIVE_LIBSQL_RO_TOKEN        a read-only token that server accepts
 *   LIBREDB_LIVE_LIBSQL_BASIC_PORT      the port of the server that checks HTTP Basic
 *   LIBREDB_LIVE_LIBSQL_BASIC_USER      its user name
 *   LIBREDB_LIVE_LIBSQL_BASIC_PASSWORD  its password
 *   LIBREDB_LIVE_LIBSQL_OPEN_PORT       the port of the server that checks no credential
 *
 * RUN, from packages/provider-libsql:
 *   bun run live:libsql
 *
 * Every table it makes carries the `libredb_lh_` prefix, on the server that checks JWTs, and is dropped on exit. The
 * test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_LIBSQL_HOST",
  "LIBREDB_LIVE_LIBSQL_JWT_PORT",
  "LIBREDB_LIVE_LIBSQL_RW_TOKEN",
  "LIBREDB_LIVE_LIBSQL_RO_TOKEN",
  "LIBREDB_LIVE_LIBSQL_BASIC_PORT",
  "LIBREDB_LIVE_LIBSQL_BASIC_USER",
  "LIBREDB_LIVE_LIBSQL_BASIC_PASSWORD",
  "LIBREDB_LIVE_LIBSQL_OPEN_PORT",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const PREFIX = "libredb_lh_";
const TABLE = `${PREFIX}data`;
/** A key past 2^53, which a JavaScript number cannot hold, so it must arrive as its digits. */
const BIG_KEY = "9007199254740993";

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_LIBSQL_RW_TOKEN,
  env.LIBREDB_LIVE_LIBSQL_RO_TOKEN,
  env.LIBREDB_LIVE_LIBSQL_BASIC_PASSWORD,
]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly pagination?: { readonly hasMore?: boolean };
}

/** An inline connection as the connection form sends one, on the server at `port`, with the credential given. */
function connection(name: string, port: number, credential: { user?: string; password?: string }): Row {
  return {
    id: `live-libsql-${RUN}-${name}`,
    name: `libsql live check (${name})`,
    type: "libsql",
    host: env.LIBREDB_LIVE_LIBSQL_HOST,
    port,
    ...credential,
  };
}

const JWT_PORT = Number(env.LIBREDB_LIVE_LIBSQL_JWT_PORT);
const WRITABLE = connection("rw", JWT_PORT, { password: env.LIBREDB_LIVE_LIBSQL_RW_TOKEN });

async function main(): Promise<void> {
  console.log(`libSQL live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console statement on the writable connection, answered as a page. */
  const run = async (sql: string, extra: object = {}): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: WRITABLE, sql, ...extra }));

  /** Test Connection on `target`, answered as Studio answers it. */
  const test = async (target: Row) => studio.post("/api/db/test-connection", { connection: target });

  const opened = [WRITABLE];
  try {
    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    const credentialForms: ReadonlyArray<readonly [string, Row]> = [
      ["a token on the server that checks JWTs", WRITABLE],
      [
        "a user name and password on the server that checks HTTP Basic",
        connection("basic", Number(env.LIBREDB_LIVE_LIBSQL_BASIC_PORT), {
          user: env.LIBREDB_LIVE_LIBSQL_BASIC_USER,
          password: env.LIBREDB_LIVE_LIBSQL_BASIC_PASSWORD,
        }),
      ],
      [
        "no credential on the server that checks none",
        connection("open", Number(env.LIBREDB_LIVE_LIBSQL_OPEN_PORT), {}),
      ],
    ];
    for (const [label, target] of credentialForms) {
      opened.push(target);
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`Test Connection with ${label} succeeds`, async () => {
        const answer = answered<{ success: boolean; message: string }>(
          "POST /api/db/test-connection",
          await test(target),
        );
        must(answer.success, `the test answered ${answer.message}`);
        return answer.message;
      });
    }

    await check("Test Connection with a token signed by no key the server holds is refused", async () => {
      const forged = `${env.LIBREDB_LIVE_LIBSQL_RO_TOKEN.split(".").slice(0, 2).join(".")}.not-a-real-signature`;
      const failure = refused(
        "POST /api/db/test-connection",
        await test(connection("forged", JWT_PORT, { password: forged })),
      );
      return `${failure.status} ${failure.kind ?? ""}: ${failure.error}`;
    });

    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await test({ ...connection("silent", 1, {}), host: "127.0.0.1" }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await run(`DROP TABLE IF EXISTS "${TABLE}"`);
    await run(`CREATE TABLE "${TABLE}" (id INTEGER PRIMARY KEY, v TEXT, b BLOB, r REAL)`);
    await run(
      `INSERT INTO "${TABLE}" (id, v, b, r) VALUES (1, 'a', x'00ff', 1.5), (2, 'b', NULL, NULL), (${BIG_KEY}, 'big', NULL, 2.25)`,
    );
    await run(`CREATE INDEX "${TABLE}_v" ON "${TABLE}" (v)`);
    await run(`CREATE VIEW "${TABLE}_view" AS SELECT id, v FROM "${TABLE}"`);
    await run(`CREATE TRIGGER "${TABLE}_trg" AFTER INSERT ON "${TABLE}" BEGIN SELECT 1; END`);

    await check("a read with a bound parameter answers the row it names", async () => {
      const page = await run(`SELECT id FROM "${TABLE}" WHERE v = ?`, { params: ["b"] });
      must(JSON.stringify(page.rows) === '[{"id":2}]', `rows ${JSON.stringify(page.rows)}`);
      return JSON.stringify(page.rows);
    });

    await check("a key past 2^53 arrives as its digits, a BLOB as its bytes and a REAL as itself", async () => {
      const page = await run(`SELECT id, b, r FROM "${TABLE}" WHERE id IN (1, ${BIG_KEY}) ORDER BY id`);
      const [small, big] = page.rows;
      must(String(big?.id) === BIG_KEY, `the big key arrived as ${JSON.stringify(big?.id)}`);
      must(
        JSON.stringify(small?.b) === JSON.stringify({ type: "Buffer", data: [0, 255] }),
        `the BLOB arrived as ${JSON.stringify(small?.b)}`,
      );
      must(small?.r === 1.5, `the REAL arrived as ${JSON.stringify(small?.r)}`);
      return JSON.stringify(page.rows);
    });

    await check("a page of one row says another exists, and the unbounded read answers every row", async () => {
      const first = await run(`SELECT id FROM "${TABLE}" ORDER BY id`, { options: { limit: 1, offset: 0 } });
      must(first.rows.length === 1 && first.pagination?.hasMore === true, `the first page ${JSON.stringify(first)}`);
      const second = await run(`SELECT id FROM "${TABLE}" ORDER BY id`, { options: { limit: 1, offset: 1 } });
      must(JSON.stringify(second.rows) === '[{"id":2}]', `the second page ${JSON.stringify(second.rows)}`);
      const all = await run(`SELECT id FROM "${TABLE}" ORDER BY id`, { options: { unlimited: true } });
      must(all.rows.length === 3, `the unbounded read answered ${all.rows.length} rows`);
      return `1, 1 and ${all.rows.length} rows`;
    });

    await check("the estimating plan answers", async () => {
      const page = await run(`SELECT * FROM "${TABLE}" WHERE v = 'a'`, { explain: { mode: "estimate" } });
      must(page.rows.length > 0, "the plan answered no row");
      return `${page.rows.length} plan rows, fields ${page.fields.join(", ")}`;
    });

    const kinds = ENGINE.objects.objectKinds.map((kind) => kind.id);
    for (const kind of kinds) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the tree lists the run's ${kind}`, async () => {
        const listed = answered<{ name: string }[]>(
          "POST /api/db/objects/list",
          await studio.post("/api/db/objects/list", { connection: WRITABLE, container: [], kind }),
        );
        must(
          listed.some((object) => object.name.startsWith(PREFIX)),
          `no ${PREFIX} ${kind} among ${listed.length} listed`,
        );
        return `${listed.length} listed`;
      });
    }

    await check("a table's Source tab carries its definition", async () => {
      const document = answered<{ parts: { id: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: WRITABLE, path: [TABLE], kind: "table" }),
      );
      const definition = document.parts.find((part) => part.id === "definition");
      must(definition?.text?.includes("CREATE TABLE") === true, `the definition part is ${JSON.stringify(definition)}`);
      return `parts ${document.parts.map((part) => part.id).join(", ")}`;
    });

    for (const [operation, target] of [
      ["reindex", TABLE],
      ["reindex", undefined],
      ["check", undefined],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(
        `maintenance ${operation}${target === undefined ? " on the whole database" : " on the table"}`,
        async () => {
          const result = answered<{ success: boolean; message: string }>(
            "POST /api/db/maintenance",
            await studio.post("/api/db/maintenance", { connection: WRITABLE, type: operation, target }),
          );
          must(result.success, `the run answered ${result.message}`);
          return result.message;
        },
      );
    }

    await check("the monitoring panels the manifest offers answer, and health answers", async () => {
      const monitoring = answered<Record<string, unknown>>(
        "POST /api/db/monitoring",
        // The three detail panels are read only when asked for, as the monitoring page asks.
        await studio.post("/api/db/monitoring", {
          connection: WRITABLE,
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
        await studio.post("/api/db/health", { connection: WRITABLE }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });
  } finally {
    await run(`DROP TRIGGER IF EXISTS "${TABLE}_trg"`);
    await run(`DROP VIEW IF EXISTS "${TABLE}_view"`);
    await run(`DROP TABLE IF EXISTS "${TABLE}"`);
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
