/**
 * Live check of the agent's path to libSQL through a built Studio's MCP endpoint, by hand against libSQL servers of the
 * operator's choosing: is a connection served under the read-only profile only with a token the server holds to
 * read-only, is every write refused, and does the database read back as the run found it?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: a token it refuses every write for,
 * which the package's open proves with writes the server must refuse. The package's tests replay answers a fake server
 * gives; whether sqld refuses a write for a token, on which route, is the server's to say, and only a running Studio
 * says what its MCP tools answer when they reach the package through the host core.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers `run_read_query`;
 * `list_connections` names the read-only seed with it as its `read_tool`; a read on the read-only seed answers its
 * rows; the writable token, a read-only token whose permission claim widens it, a user name and password on the server
 * that checks HTTP Basic, and the server that checks no credential (with no token, and with the read-only token) are
 * each refused at open in the sentence of the step that refused them; each write is refused by the tool before it
 * reaches the database, and each is refused by the server itself when the read-only token sends it straight to sqld's
 * pipeline; the tables, rows, indexes, views, triggers and `user_version` read back the same before and after; a read
 * pages with an offset; a result past the provider's row budget and one past its byte budget are refused, never cut;
 * one past `timeout_ms` is answered as the timeout, and the next call answers; `inspect_schema` answers the run's
 * table.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the three sqld servers of ./libsql-live.ts, and a third token signed by the first's key, carrying `"a": "ro"`
 * and `"p": {"rw": {"ns": ["default"]}}`, which the server lets write; then a built Studio with local auth, MCP
 * enabled, custom connections allowed for the admin, an MCP token the operator minted in the browser, and a seed file
 * holding six libSQL connections with `mcp: true`: the read-only token, the writable token and the widened token on
 * the server that checks JWTs, the user name and password on the one that checks HTTP Basic, and no token and the
 * read-only token on the one that checks none.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                  Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL               the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD            the admin's password
 *   LIBREDB_LIVE_MCP_TOKEN                 the MCP token
 *   LIBREDB_LIVE_LIBSQL_HOST               the servers' host as Studio reaches them
 *   LIBREDB_LIVE_LIBSQL_JWT_PORT           the port of the server that checks JWTs, as Studio reaches it
 *   LIBREDB_LIVE_LIBSQL_URL                the same server's base URL as this check reaches it, such as http://127.0.0.1:18181
 *   LIBREDB_LIVE_LIBSQL_RW_TOKEN           a token that server accepts for writes
 *   LIBREDB_LIVE_LIBSQL_RO_TOKEN           the read-only token of the read-only seed
 *   LIBREDB_LIVE_LIBSQL_SEED_RO            the seed ids, such as seed:libsql-ro, of the read-only token,
 *   LIBREDB_LIVE_LIBSQL_SEED_RW              the writable token,
 *   LIBREDB_LIVE_LIBSQL_SEED_WIDENED         the widened token,
 *   LIBREDB_LIVE_LIBSQL_SEED_BASIC           the user name and password,
 *   LIBREDB_LIVE_LIBSQL_SEED_OPEN_NONE       no token on the server that checks none,
 *   LIBREDB_LIVE_LIBSQL_SEED_OPEN_RO         and the read-only token there
 *
 * RUN, from packages/provider-libsql:
 *   bun run live:mcp-read
 *
 * Every table it makes carries the `libredb_lm_` prefix and is dropped on exit, and the `user_version` it read before
 * its first write is put back on exit. The test runner never collects it: it excludes every `live` directory of a test
 * root by name, and the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { createHash } from "node:crypto";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  answered,
  Mcp,
  must,
  Outcomes,
  requireEnvironment,
  resultText,
  servedEngine,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_LIBSQL_HOST",
  "LIBREDB_LIVE_LIBSQL_JWT_PORT",
  "LIBREDB_LIVE_LIBSQL_URL",
  "LIBREDB_LIVE_LIBSQL_RW_TOKEN",
  "LIBREDB_LIVE_LIBSQL_RO_TOKEN",
  "LIBREDB_LIVE_LIBSQL_SEED_RO",
  "LIBREDB_LIVE_LIBSQL_SEED_RW",
  "LIBREDB_LIVE_LIBSQL_SEED_WIDENED",
  "LIBREDB_LIVE_LIBSQL_SEED_BASIC",
  "LIBREDB_LIVE_LIBSQL_SEED_OPEN_NONE",
  "LIBREDB_LIVE_LIBSQL_SEED_OPEN_RO",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = "run_read_query";
const PREFIX = "libredb_lm_";
const DATA = `${PREFIX}data`;
/** How long one request straight to sqld may take before the check fails it. */
const SERVER_TIMEOUT_MS = 30_000;

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  env.LIBREDB_LIVE_LIBSQL_RW_TOKEN,
  env.LIBREDB_LIVE_LIBSQL_RO_TOKEN,
]);
const check = outcomes.check.bind(outcomes);

/** The writable token's connection, inline, through which the run makes its table and reads the state it compares. */
const WRITABLE = {
  id: `live-libsql-mcp-${crypto.randomUUID().slice(0, 8)}`,
  name: "libsql live MCP check (rw)",
  type: "libsql",
  host: env.LIBREDB_LIVE_LIBSQL_HOST,
  port: Number(env.LIBREDB_LIVE_LIBSQL_JWT_PORT),
  password: env.LIBREDB_LIVE_LIBSQL_RW_TOKEN,
};

/** The writes, each one the tool and the server must refuse the read-only token. */
const WRITES: readonly string[] = [
  `INSERT INTO "${DATA}" (id, v) VALUES (100, 'x')`,
  `INSERT INTO "${DATA}" (id, v) VALUES (101, 'x') RETURNING id`,
  `REPLACE INTO "${DATA}" (id, v) VALUES (1, 'z')`,
  `UPDATE "${DATA}" SET v = 'u' WHERE id = 1`,
  `DELETE FROM "${DATA}" WHERE id = 2`,
  `WITH doomed AS (SELECT 3 AS id) DELETE FROM "${DATA}" WHERE id IN (SELECT id FROM doomed)`,
  `CREATE TABLE "${DATA}_made" (a INTEGER)`,
  `CREATE INDEX "${DATA}_made_idx" ON "${DATA}" (v)`,
  `CREATE VIEW "${DATA}_made_view" AS SELECT 1 AS a`,
  `ALTER TABLE "${DATA}" ADD COLUMN extra TEXT`,
  `DROP INDEX "${DATA}_idx"`,
  `DROP TABLE "${DATA}"`,
  "REINDEX",
  "PRAGMA user_version = 5",
];

/** What sqld answered one statement sent straight to its pipeline with `token`: `ran`, its status, or its step error. */
async function straight(token: string, sql: string): Promise<string> {
  const response = await fetch(`${env.LIBREDB_LIVE_LIBSQL_URL.replace(/\/$/, "")}/v2/pipeline`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ requests: [{ type: "execute", stmt: { sql } }, { type: "close" }] }),
    signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
  });
  const text = await response.text();
  if (response.status !== 200) return String(response.status);
  const results = (JSON.parse(text) as { results?: { type: string; error?: { code?: string } }[] }).results ?? [];
  const failed = results.find((step) => step.type === "error");
  return failed === undefined ? "ran" : `200 ${failed.error?.code ?? "error"}`;
}

async function main(): Promise<void> {
  console.log(`libSQL live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);

  /** One statement on the writable connection over Studio's console route, answered with its rows. */
  const write = async (sql: string): Promise<Record<string, unknown>[]> =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: WRITABLE, sql, options: { unlimited: true } }),
    ).rows;

  /** A hash of what the writable token reads: every schema object, the run's rows, and `user_version`. */
  const stateHash = async (): Promise<string> => {
    const hash = createHash("sha256");
    for (const sql of [
      "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
      `SELECT * FROM "${DATA}" ORDER BY id`,
      "PRAGMA user_version",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another, in order
      hash.update(JSON.stringify(await write(sql)));
    }
    return hash.digest("hex");
  };

  const read = (seed: string, args: object): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seed, ...args });

  const userVersion = Number((await write("PRAGMA user_version"))[0]?.user_version);
  must(Number.isSafeInteger(userVersion), "PRAGMA user_version did not answer an integer");
  try {
    await write(`DROP TABLE IF EXISTS "${DATA}"`);
    await write(`CREATE TABLE "${DATA}" (id INTEGER PRIMARY KEY, v TEXT)`);
    await write(`INSERT INTO "${DATA}" (id, v) VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
    await write(`CREATE INDEX "${DATA}_idx" ON "${DATA}" (v)`);

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );
    await check(`tools/list offers ${READ_TOOL}`, async () => {
      const listed = (await mcp.request("tools/list")) as { tools: { name: string }[] };
      const names = listed.tools.map((entry) => entry.name);
      must(names.includes(READ_TOOL), `tools ${names.join(", ")}`);
      return names.join(", ");
    });
    await check(`list_connections names the read-only seed with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === env.LIBREDB_LIVE_LIBSQL_SEED_RO);
      must(entry !== undefined, `no read-only seed among ${content.connections.length} connections`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    await check("the read-only token is served, and its read answers the run's rows", async () => {
      const result = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, { sql: `SELECT id, v FROM "${DATA}" ORDER BY id` });
      const rows = JSON.stringify(result.structuredContent?.rows);
      must(result.isError !== true, `the read was refused: ${resultText(result)}`);
      must(rows === '[{"id":1,"v":"a"},{"id":2,"v":"b"},{"id":3,"v":"c"}]', `rows ${rows}`);
      return rows;
    });

    const refusedOpens: ReadonlyArray<readonly [string, string, string]> = [
      ["the writable token", env.LIBREDB_LIVE_LIBSQL_SEED_RW, "is not a read-only token"],
      ["the widened token", env.LIBREDB_LIVE_LIBSQL_SEED_WIDENED, "carries claims beyond the read-only marker"],
      ["a user name and password", env.LIBREDB_LIVE_LIBSQL_SEED_BASIC, "signs in with a user name and password"],
      ["no token on the server that checks none", env.LIBREDB_LIVE_LIBSQL_SEED_OPEN_NONE, "with no token reaches only"],
      [
        "the read-only token on the server that checks none",
        env.LIBREDB_LIVE_LIBSQL_SEED_OPEN_RO,
        "the server does not hold the token to them",
      ],
    ];
    for (const [label, seed, says] of refusedOpens) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused at open, in the sentence of the step that refused it`, async () => {
        const result = await read(seed, { sql: `SELECT id FROM "${DATA}"` });
        const text = resultText(result);
        must(result.isError === true, `the read answered: ${text.slice(0, 300)}`);
        must(text.includes(says), `the refusal says: ${text.slice(0, 400)}`);
        return text.slice(0, 200);
      });
    }

    const before = await stateHash();
    for (const sql of WRITES) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the tool refuses ${sql} before it reaches the database`, async () => {
        const result = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, { sql });
        const text = resultText(result);
        must(result.isError === true, `the statement answered: ${text.slice(0, 300)}`);
        must(text.startsWith("The statement was refused before it reached the database ("), `refused: ${text}`);
        return text.slice(0, 120);
      });
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the server refuses ${sql} sent straight to it with the read-only token`, async () => {
        const answer = await straight(env.LIBREDB_LIVE_LIBSQL_RO_TOKEN, sql);
        must(answer === "403", `the server answered ${answer}`);
        return answer;
      });
    }
    await check("the tables, rows, indexes, views, triggers and user_version read back the same", async () => {
      const after = await stateHash();
      must(before === after, `before ${before}, after ${after}`);
      return after;
    });

    await check("a read pages with an offset, and says how to ask for the next page", async () => {
      const result = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, {
        sql: `SELECT id FROM "${DATA}" ORDER BY id`,
        max_rows: 1,
        offset: 1,
      });
      const rows = JSON.stringify(result.structuredContent?.rows);
      must(rows === '[{"id":2}]', `rows ${rows}: ${resultText(result).slice(0, 300)}`);
      return `${rows}, ${String(result.structuredContent?.hint)}`;
    });
    await check("a result past the provider's row budget is refused, not cut", async () => {
      const result = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, {
        sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 1001) SELECT x FROM c LIMIT 1001",
      });
      must(result.isError === true, `the read answered ${JSON.stringify(result.structuredContent).slice(0, 200)}`);
      return resultText(result).slice(0, 200);
    });
    await check("a result past the provider's byte budget is refused, not cut", async () => {
      const result = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, { sql: "SELECT hex(randomblob(600000)) AS big" });
      must(result.isError === true, "the read answered");
      return resultText(result).slice(0, 200);
    });
    await check("a read past timeout_ms is answered as the timeout, and the next call answers", async () => {
      const slow = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, {
        sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 3000000000) SELECT count(*) FROM c",
        timeout_ms: 1_000,
      });
      const text = resultText(slow);
      must(slow.isError === true && text.includes("timeout_ms"), `the slow read answered: ${text.slice(0, 300)}`);
      const next = await read(env.LIBREDB_LIVE_LIBSQL_SEED_RO, { sql: "SELECT 1 AS one" });
      must(JSON.stringify(next.structuredContent?.rows) === '[{"one":1}]', `the next read: ${resultText(next)}`);
      return text.slice(0, 200);
    });

    await check("inspect_schema answers the run's table", async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: env.LIBREDB_LIVE_LIBSQL_SEED_RO });
      const text = resultText(result);
      must(result.isError !== true, `inspect_schema was refused: ${text.slice(0, 300)}`);
      must(text.includes(DATA), `the answer names no ${DATA}: ${text.slice(0, 300)}`);
      return `${text.length} characters`;
    });
  } finally {
    await write(`DROP TABLE IF EXISTS "${DATA}"`);
    await write(`PRAGMA user_version = ${userVersion}`);
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: WRITABLE }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
