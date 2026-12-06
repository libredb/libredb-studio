/**
 * Live check of a built Studio serving this package over its HTTP routes, against a ClickHouse server of the
 * operator's choosing: does every editor surface answer over Studio's routes what the server holds, and does a
 * connection that reached nothing, or was refused, say so?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests run the record against a scripted server and a fake HTTP listener,
 * so they say what the package answers to what a server answered once. Only a running Studio and a running ClickHouse
 * say what the routes answer today: the response headers a write's count and a mid-stream failure arrive in, the types
 * a result declares and the grants each system table asks.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; Test Connection with the admin's credential, with
 * a password the server refuses (an authentication failure) and on a port with nothing on it (a connection failure);
 * then, in a database the run makes: 64-bit integers and a wide decimal read back as their digits, a float's
 * non-finite values as their words and the declared column types verbatim; a statement that chooses its own format
 * answered as one text column; a statement ending in a SETTINGS clause left unpaged; a page of one row that says
 * another exists and the whole table read unbounded; an INSERT's row count, and a queued mutation's count of zero; a
 * statement the server refuses answered as a query failure carrying its code; the estimating plan; the tree's five
 * kinds; a table's Source tab, and a dictionary's with its credential hidden by the server; optimize and table
 * statistics, on the table and on the whole database; the monitoring panels and health.
 *
 * Studio's routes are a black box here: what each answers is written in ./live-support.ts.
 *
 * SETUP: a ClickHouse server, as `clickhouse/clickhouse-server` at the version the manifest's `compatibility` names,
 * with an admin user that may create databases, tables, views, dictionaries and functions; then a built Studio with
 * local auth and custom connections allowed for the admin, which reaches the server at LIBREDB_LIVE_CLICKHOUSE_HOST.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password
 *   LIBREDB_LIVE_CLICKHOUSE_HOST        the server's host as Studio reaches it
 *   LIBREDB_LIVE_CLICKHOUSE_PORT        its HTTP port as Studio reaches it
 *   LIBREDB_LIVE_CLICKHOUSE_USER        the server's admin user
 *   LIBREDB_LIVE_CLICKHOUSE_PASSWORD    its password
 *
 * RUN, from packages/provider-clickhouse:
 *   bun run live:clickhouse
 *
 * Every database and function it makes carries the `libredb_lh_` prefix and is dropped on exit. The test runner never
 * collects it: it excludes every `live` directory of a test root by name, and the file is no `*.test.ts`. It exits
 * non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import { answered, must, Outcomes, refused, requireEnvironment, servedEngine, Studio } from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_CLICKHOUSE_HOST",
  "LIBREDB_LIVE_CLICKHOUSE_PORT",
  "LIBREDB_LIVE_CLICKHOUSE_USER",
  "LIBREDB_LIVE_CLICKHOUSE_PASSWORD",
]);

const ENGINE = manifest.engines[0];
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const PREFIX = "libredb_lh_";
const DB = `${PREFIX}data`;
const TABLE = "data";
const FUNCTION = `${PREFIX}twice`;
/** The largest UInt64 and the smallest Int64, which a JavaScript number cannot hold, so each must arrive as its digits. */
const U64_MAX = "18446744073709551615";
const I64_MIN = "-9223372036854775808";

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, env.LIBREDB_LIVE_CLICKHOUSE_PASSWORD]);
const check = outcomes.check.bind(outcomes);

type Row = Record<string, unknown>;

interface Page {
  readonly rows: Row[];
  readonly fields: string[];
  readonly rowCount?: number;
  readonly columnTypes?: Readonly<Record<string, string>>;
  readonly pagination?: { readonly hasMore?: boolean };
}

/** An inline connection as the connection form sends one, with the credential given. */
function connection(name: string, credential: { user?: string; password?: string }, port?: number): Row {
  return {
    id: `live-clickhouse-${RUN}-${name}`,
    name: `clickhouse live check (${name})`,
    type: "clickhouse",
    host: env.LIBREDB_LIVE_CLICKHOUSE_HOST,
    port: port ?? Number(env.LIBREDB_LIVE_CLICKHOUSE_PORT),
    database: DB,
    ...credential,
  };
}

const ADMIN = connection("admin", {
  user: env.LIBREDB_LIVE_CLICKHOUSE_USER,
  password: env.LIBREDB_LIVE_CLICKHOUSE_PASSWORD,
});
/** The admin on the server's `default` database, through which the run makes and drops its own. */
const SETUP = { ...ADMIN, id: `live-clickhouse-${RUN}-setup`, database: "default" };

async function main(): Promise<void> {
  console.log(`ClickHouse live HTTP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );

  /** One console statement on `target`, answered as a page. */
  const runOn = async (target: Row, sql: string, extra: object = {}): Promise<Page> =>
    answered<Page>("POST /api/db/query", await studio.post("/api/db/query", { connection: target, sql, ...extra }));
  const run = (sql: string, extra: object = {}) => runOn(ADMIN, sql, extra);

  /** Test Connection on `target`, answered as Studio answers it. */
  const test = async (target: Row) => studio.post("/api/db/test-connection", { connection: target });

  const opened = [SETUP, ADMIN];
  try {
    await runOn(SETUP, `DROP DATABASE IF EXISTS ${DB} SYNC`);
    await runOn(SETUP, `DROP FUNCTION IF EXISTS ${FUNCTION}`);
    await runOn(SETUP, `CREATE DATABASE ${DB}`);
    await runOn(
      SETUP,
      `CREATE TABLE ${DB}.${TABLE} (id UInt64, big Int64, wide Decimal(38, 9), f Float64, tags Array(String), note Nullable(String)) ENGINE = MergeTree ORDER BY id`,
    );
    await runOn(
      SETUP,
      `INSERT INTO ${DB}.${TABLE} VALUES (1, ${I64_MIN}, 12345678901234567890.123456789, 1.5, ['a'], NULL), (2, 0, 0, nan, [], 'b'), (${U64_MAX}, 1, 1, inf, ['x', 'y'], 'c')`,
    );
    await runOn(SETUP, `CREATE VIEW ${DB}.${TABLE}_view AS SELECT id FROM ${DB}.${TABLE}`);
    await runOn(SETUP, `CREATE MATERIALIZED VIEW ${DB}.${TABLE}_mv ENGINE = Memory AS SELECT id FROM ${DB}.${TABLE}`);
    await runOn(
      SETUP,
      `CREATE DICTIONARY ${DB}.${TABLE}_dict (id UInt64, note String) PRIMARY KEY id SOURCE(CLICKHOUSE(TABLE '${TABLE}' DB '${DB}' USER '${env.LIBREDB_LIVE_CLICKHOUSE_USER}' PASSWORD '${env.LIBREDB_LIVE_CLICKHOUSE_PASSWORD.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}')) LAYOUT(FLAT()) LIFETIME(0)`,
    );
    await runOn(SETUP, `CREATE FUNCTION ${FUNCTION} AS x -> x * 2`);

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );

    await check("Test Connection with the admin's credential succeeds", async () => {
      const answer = answered<{ success: boolean; message: string }>("POST /api/db/test-connection", await test(ADMIN));
      must(answer.success, `the test answered ${answer.message}`);
      return answer.message;
    });
    await check("Test Connection with a password the server refuses is an authentication failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await test(connection("wrong", { user: env.LIBREDB_LIVE_CLICKHOUSE_USER, password: crypto.randomUUID() })),
      );
      must(failure.kind === "authentication", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });
    await check("Test Connection on a port with nothing on it is a connection failure", async () => {
      const failure = refused(
        "POST /api/db/test-connection",
        await test({ ...connection("silent", {}, 1), host: "127.0.0.1" }),
      );
      must(failure.kind === "connection", `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error}`;
    });

    await check(
      "64-bit integers and a wide decimal arrive as their digits, with the declared types verbatim",
      async () => {
        const page = await run(`SELECT id, big, wide, note FROM ${DB}.${TABLE} ORDER BY id`);
        const [first, , last] = page.rows;
        must(String(last?.id) === U64_MAX, `the UInt64 arrived as ${JSON.stringify(last?.id)}`);
        must(String(first?.big) === I64_MIN, `the Int64 arrived as ${JSON.stringify(first?.big)}`);
        must(
          String(first?.wide) === "12345678901234567890.123456789",
          `the decimal arrived as ${JSON.stringify(first?.wide)}`,
        );
        must(page.columnTypes?.note === "Nullable(String)", `the types ${JSON.stringify(page.columnTypes)}`);
        return JSON.stringify(page.columnTypes);
      },
    );
    await check("a float's non-finite values arrive as their words", async () => {
      const page = await run("SELECT nan AS a, inf AS b, -inf AS c");
      const row = page.rows[0] ?? {};
      const words = [row.a, row.b, row.c].map(String);
      must(JSON.stringify(words) === '["NaN","Infinity","-Infinity"]', `the row ${JSON.stringify(row)}`);
      return JSON.stringify(row);
    });
    await check("a statement that chooses its own format is answered as one text column", async () => {
      const page = await run(`SELECT id FROM ${DB}.${TABLE} ORDER BY id FORMAT TSV`);
      must(page.fields.length === 1, `fields ${page.fields.join(", ")}`);
      return `field ${page.fields[0]}, ${page.rows.length} rows`;
    });
    await check("a statement ending in a SETTINGS clause is left unpaged", async () => {
      const page = await run("SELECT number FROM numbers(5) SETTINGS max_threads = 1", {
        options: { limit: 2, offset: 0 },
      });
      must(page.rows.length === 5, `answered ${page.rows.length} rows`);
      return `${page.rows.length} rows`;
    });
    await check("a page of one row says another exists, and the unbounded read answers every row", async () => {
      const first = await run(`SELECT id FROM ${DB}.${TABLE} ORDER BY id`, { options: { limit: 1, offset: 0 } });
      must(first.rows.length === 1 && first.pagination?.hasMore === true, `the first page ${JSON.stringify(first)}`);
      const all = await run(`SELECT id FROM ${DB}.${TABLE} ORDER BY id`, { options: { unlimited: true } });
      must(all.rows.length === 3, `the unbounded read answered ${all.rows.length} rows`);
      return `1 and ${all.rows.length} rows`;
    });

    await check("an INSERT's row count is the server's, and a queued mutation's is zero", async () => {
      const inserted = await run(
        `INSERT INTO ${DB}.${TABLE} (id, big, wide, f, tags) VALUES (10, 0, 0, 0, []), (11, 0, 0, 0, [])`,
      );
      must(inserted.rowCount === 2, `the INSERT answered ${inserted.rowCount}`);
      const mutated = await run(`ALTER TABLE ${DB}.${TABLE} UPDATE big = 7 WHERE id = 10`);
      must(mutated.rowCount === 0, `the mutation answered ${mutated.rowCount}`);
      return `${inserted.rowCount} and ${mutated.rowCount}`;
    });
    await check("a statement the server refuses is a query failure carrying its code", async () => {
      const failure = refused(
        "POST /api/db/query",
        await studio.post("/api/db/query", { connection: ADMIN, sql: `SELECT * FROM ${DB}.no_such_table` }),
      );
      must(failure.kind === "query" && failure.error.includes("Code: 60"), `kind ${failure.kind}: ${failure.error}`);
      return `${failure.status} ${failure.kind}: ${failure.error.slice(0, 120)}`;
    });

    await check("the estimating plan answers", async () => {
      const page = await run(`SELECT * FROM ${DB}.${TABLE} WHERE id = 1`, { explain: { mode: "estimate" } });
      must(page.rows.length > 0, "the plan answered no row");
      return `${page.rows.length} plan rows, fields ${page.fields.join(", ")}`;
    });

    const made: Readonly<Record<string, string>> = {
      table: TABLE,
      view: `${TABLE}_view`,
      materialized_view: `${TABLE}_mv`,
      dictionary: `${TABLE}_dict`,
      function: FUNCTION,
    };
    for (const kind of ENGINE.objects.objectKinds.map((entry) => entry.id)) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the tree lists the run's ${kind}`, async () => {
        const name = made[kind];
        must(name !== undefined, `the run makes no ${kind}`);
        const listed = answered<{ name: string }[]>(
          "POST /api/db/objects/list",
          await studio.post("/api/db/objects/list", { connection: ADMIN, container: [DB], kind }),
        );
        must(
          listed.some((object) => object.name === name),
          `no ${name} among ${listed.length} listed`,
        );
        return `${listed.length} listed`;
      });
    }

    await check("a table's Source tab carries its definition", async () => {
      const document = answered<{ parts: { id: string; text?: string }[] }>(
        "POST /api/db/objects/source",
        await studio.post("/api/db/objects/source", { connection: ADMIN, path: [DB, TABLE], kind: "table" }),
      );
      const text = document.parts.map((part) => part.text ?? "").join("\n");
      must(text.includes("CREATE TABLE"), `the parts are ${JSON.stringify(document.parts).slice(0, 300)}`);
      return `parts ${document.parts.map((part) => part.id).join(", ")}`;
    });
    await check(
      "a dictionary's Source tab carries its definition with the credential hidden by the server",
      async () => {
        const document = answered<{ parts: { id: string; text?: string }[] }>(
          "POST /api/db/objects/source",
          await studio.post("/api/db/objects/source", {
            connection: ADMIN,
            path: [DB, `${TABLE}_dict`],
            kind: "dictionary",
          }),
        );
        const text = document.parts.map((part) => part.text ?? "").join("\n");
        must(text.includes("CREATE DICTIONARY") && text.includes("[HIDDEN]"), `the text is ${text.slice(0, 300)}`);
        return "the server's [HIDDEN] placeholder in place of the password";
      },
    );

    for (const [operation, target] of [
      ["optimize", `${DB}.${TABLE}`],
      ["analyze", `${DB}.${TABLE}`],
      ["analyze", undefined],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(
        `maintenance ${operation}${target === undefined ? " on the whole database" : " on the table"}`,
        async () => {
          const result = answered<{ success: boolean; message: string }>(
            "POST /api/db/maintenance",
            await studio.post("/api/db/maintenance", { connection: ADMIN, type: operation, target }),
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
          connection: ADMIN,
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
        await studio.post("/api/db/health", { connection: ADMIN }),
      );
      return `panels ${offered.join(", ")}; health ${Object.keys(health).join(", ")}`;
    });
  } finally {
    await runOn(SETUP, `DROP DATABASE IF EXISTS ${DB} SYNC`);
    await runOn(SETUP, `DROP FUNCTION IF EXISTS ${FUNCTION}`);
    for (const target of opened) {
      // oxlint-disable-next-line no-await-in-loop -- each connection is closed in turn
      answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: target }));
    }
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
