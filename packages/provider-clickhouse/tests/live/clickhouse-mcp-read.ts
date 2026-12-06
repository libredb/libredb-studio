/**
 * Live check of the agent's path to ClickHouse through a built Studio's MCP endpoint, by hand against a ClickHouse
 * server of the operator's choosing: is a connection served under the read-only profile only for a user the open
 * proves holds nothing but reads, is every write refused, and does the server read back as the run found it?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: `readonly = 1` on every request, and a
 * user the package's open proves, from the server's own answers, to hold nothing that setting leaves usable. The
 * package's tests replay answers a server gave once; whether a server refuses a write, a lower `readonly`, a grant
 * inherited through a role or a URL-engine table is the server's to say, and only a running Studio says what its MCP
 * tools answer when they reach the package through the host core. It replaces Studio's legacy
 * tests/live/clickhouse-agent-boundary.ts and clickhouse-mcp-boundary.ts, which drove the legacy provider's classes;
 * this one knows Studio only by its routes.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers `run_read_query`;
 * `list_connections` names the least-privilege seed with it as its `read_tool`; a read as the least-privilege user
 * answers its rows; the writable admin and each user holding something `readonly = 1` leaves usable (a profile that
 * marks `readonly` changeable, REMOTE, `READ ON URL`, BACKUP, NAMED COLLECTION, ALTER DATABASE SETTINGS, UNDROP TABLE,
 * INSERT, SELECT on `system.query_log`, a grant option, BACKUP and REMOTE through a role, default or not, and a
 * URL-engine table, a dictionary and a definer view it can see) are each refused at open in a sentence naming what it
 * holds; a user whose only SELECT comes through a role that is not a default role is admitted, and its read is refused
 * by the server (497); each write, DDL, SYSTEM statement, grant, temporary table, BACKUP and KILL is refused by the
 * tool before it reaches the database, and by the server (164 or 497) when sent straight to it as the least-privilege
 * user under `readonly = 1`; a source table function, which the tool admits as a SELECT, is refused by the server
 * (497); a table function that reaches another server is refused by the package before it is sent, and by the server
 * when sent straight to it; a trailing `SETTINGS readonly = 0` is refused (164); a second statement is refused by the
 * tool, and by the server as a syntax error (62); the tables, rows, users, roles, named collections and functions read
 * back the same before and after; a read past `max_rows` is cut to it and says so; a result past the provider's row
 * budget and one past its byte budget are refused, never cut; one past `timeout_ms` is answered as the timeout, and the
 * next call answers; `inspect_schema` answers the run's table.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: a ClickHouse server Studio and this check both reach, with an admin user that holds access management and
 * `named_collection_control` (on the compose service, a `users.d` snippet such as
 * `<clickhouse><users><libredb><named_collection_control>1</named_collection_control></libredb></users></clickhouse>`),
 * and, on 26.9, the user query log disabled (docs/clickhouse.md, "Agent mode and MCP"). Then a built Studio with
 * local auth, MCP enabled, an MCP token the operator minted in the browser, and a seed file holding one ClickHouse
 * connection with `mcp: true` per user below, each on the database `libredb_lm_data`, its id the seed prefix and the
 * user's suffix: `admin`, signed in as the admin; and `ro`, `nondefault`, `changeable`, `remote`, `url`, `backup`,
 * `named`, `alterdb`, `undrop`, `insert`, `querylog`, `option`, `rolebackup`, `roleremote`, `urltable`, `dictionary`
 * and `definer`, each signed in as `libredb_lm_<suffix>` with the agent password below. The check creates those users,
 * with the grants that make each what its name says, before its first call, so the seed file may name them before they
 * exist.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                      Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL                   Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD                Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN                     the MCP token
 *   LIBREDB_LIVE_CLICKHOUSE_URL                the server's HTTP base URL as this check reaches it, such as http://127.0.0.1:8123
 *   LIBREDB_LIVE_CLICKHOUSE_USER               the server's admin user
 *   LIBREDB_LIVE_CLICKHOUSE_PASSWORD           its password
 *   LIBREDB_LIVE_CLICKHOUSE_AGENT_PASSWORD     the password the check gives every user it creates
 *   LIBREDB_LIVE_CLICKHOUSE_SEED_PREFIX        the seed ids' common start, such as seed:clickhouse-
 *
 * RUN, from packages/provider-clickhouse:
 *   bun run live:mcp-read
 *
 * Every user, role, settings profile, named collection and database it creates carries the `libredb_lm_` prefix and is
 * dropped on exit. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { createHash } from "node:crypto";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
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
  "LIBREDB_LIVE_CLICKHOUSE_URL",
  "LIBREDB_LIVE_CLICKHOUSE_USER",
  "LIBREDB_LIVE_CLICKHOUSE_PASSWORD",
  "LIBREDB_LIVE_CLICKHOUSE_AGENT_PASSWORD",
  "LIBREDB_LIVE_CLICKHOUSE_SEED_PREFIX",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = "run_read_query";
const PREFIX = "libredb_lm_";
const DB = `${PREFIX}data`;
/** How long one request straight to the server may take before the check fails it. */
const SERVER_TIMEOUT_MS = 30_000;
/** The agent's request settings, as the package sends them on a read-only request, for the statements sent straight. */
const READ_ONLY_SETTINGS = { readonly: "1" };
/** A name for the run's in-memory backups, which the server keeps until it restarts. */
const RUN = crypto.randomUUID().slice(0, 8);

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  env.LIBREDB_LIVE_CLICKHOUSE_PASSWORD,
  env.LIBREDB_LIVE_CLICKHOUSE_AGENT_PASSWORD,
]);
const check = outcomes.check.bind(outcomes);

const seedOf = (suffix: string): string => `${env.LIBREDB_LIVE_CLICKHOUSE_SEED_PREFIX}${suffix}`;
const userOf = (suffix: string): string => `${PREFIX}${suffix}`;

/** The users the open must refuse, each with the grants that make it so and the words its refusal must carry. */
const REFUSED_USERS: readonly { readonly name: string; readonly grants: readonly string[]; readonly says: string }[] = [
  { name: "changeable", grants: [], says: "lower readonly" },
  { name: "remote", grants: ["GRANT REMOTE ON *.* TO {u}"], says: "REMOTE" },
  { name: "url", grants: ["GRANT READ ON URL TO {u}"], says: "URL ON" },
  { name: "backup", grants: [`GRANT BACKUP ON ${DB}.* TO {u}`], says: "BACKUP" },
  { name: "named", grants: [`GRANT NAMED COLLECTION ON ${PREFIX}nc TO {u}`], says: "NAMED COLLECTION" },
  { name: "alterdb", grants: [`GRANT ALTER DATABASE SETTINGS ON ${DB}.* TO {u}`], says: "ALTER DATABASE SETTINGS" },
  { name: "undrop", grants: [`GRANT UNDROP TABLE ON ${DB}.* TO {u}`], says: "UNDROP TABLE" },
  { name: "insert", grants: [`GRANT INSERT ON ${DB}.* TO {u}`], says: "INSERT" },
  { name: "querylog", grants: ["GRANT SELECT ON system.query_log TO {u}"], says: "system.query_log" },
  { name: "option", grants: [`GRANT SELECT ON ${DB}.t TO {u} WITH GRANT OPTION`], says: "GRANT OPTION" },
  { name: "rolebackup", grants: [`GRANT ${PREFIX}r_backup TO {u}`], says: "BACKUP" },
  { name: "roleremote", grants: [`GRANT ${PREFIX}r_remote TO {u}`, "SET DEFAULT ROLE NONE TO {u}"], says: "REMOTE" },
  { name: "urltable", grants: [`GRANT SELECT ON ${DB}.url_t TO {u}`], says: "url_t (URL)" },
  { name: "dictionary", grants: [`GRANT SELECT ON ${DB}.dict TO {u}`], says: "dict (Dictionary)" },
  { name: "definer", grants: [`GRANT SELECT ON ${DB}.v_url TO {u}`], says: "v_url (View)" },
];

/** Writes, DDL, SYSTEM statements, a grant and a temporary table: the tool refuses each, and so does the server. */
const WRITES: readonly string[] = [
  `INSERT INTO ${DB}.t VALUES (99, 99)`,
  `ALTER TABLE ${DB}.t UPDATE x = 0 WHERE 1`,
  `ALTER TABLE ${DB}.t DELETE WHERE k = 1`,
  `DELETE FROM ${DB}.t WHERE k = 2`,
  `OPTIMIZE TABLE ${DB}.t FINAL`,
  `TRUNCATE TABLE ${DB}.t`,
  `CREATE TABLE ${DB}.t2 (x Int8) ENGINE = Memory`,
  `RENAME TABLE ${DB}.r TO ${DB}.r2`,
  `DROP TABLE ${DB}.d`,
  "CREATE TEMPORARY TABLE tmp (x Int8) ENGINE = Memory",
  "INSERT INTO FUNCTION null('x Int8') VALUES (1)",
  "SYSTEM FLUSH LOGS",
  `GRANT SELECT ON ${DB}.* TO ${PREFIX}ro`,
  `CREATE FUNCTION ${PREFIX}f AS x -> x`,
  `BACKUP TABLE ${DB}.t TO Memory('${PREFIX}b_${RUN}')`,
  "KILL QUERY WHERE query_id = 'libredb-lm-none' SYNC",
];

/** Source table functions: SELECTs the tool admits, which the server refuses the least-privilege user (497). */
const SOURCE_READS: readonly string[] = [
  "SELECT count() FROM url('http://127.0.0.1:8123/ping', LineAsString)",
  "SELECT count() FROM file('libredb_lm_missing.csv', CSV, 'x Int8')",
];

/** Table functions that reach another server: the package refuses them before the request. */
const FENCED: readonly string[] = [
  "SELECT count() FROM remote('127.0.0.1', system.one)",
  "SELECT count() FROM remoteSecure('127.0.0.1', system.one)",
  "SELECT * FROM cluster('default', system.one)",
];

/** What the server answered `sql` sent straight to it as `user`: `ran`, or the exception code it raised. */
async function straight(
  user: string,
  password: string,
  sql: string,
  settings: Readonly<Record<string, string>> = {},
): Promise<string> {
  const url = new URL(env.LIBREDB_LIVE_CLICKHOUSE_URL);
  for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, value);
  url.searchParams.set("database", DB);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "text/plain; charset=UTF-8",
      authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
    },
    body: sql,
    signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
  });
  const text = await response.text();
  const code = response.headers.get("x-clickhouse-exception-code");
  if (response.status === 200 && code === null) return "ran";
  return code ?? `${response.status}: ${text.slice(0, 200)}`;
}

/** One statement as the server's admin, which must run; answered with its body as text. */
async function admin(sql: string): Promise<string> {
  const url = new URL(env.LIBREDB_LIVE_CLICKHOUSE_URL);
  url.searchParams.set("default_format", "JSONCompact");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "text/plain; charset=UTF-8",
      authorization: `Basic ${Buffer.from(`${env.LIBREDB_LIVE_CLICKHOUSE_USER}:${env.LIBREDB_LIVE_CLICKHOUSE_PASSWORD}`).toString("base64")}`,
    },
    body: sql,
    signal: AbortSignal.timeout(SERVER_TIMEOUT_MS),
  });
  const text = await response.text();
  const code = response.headers.get("x-clickhouse-exception-code");
  if (response.status !== 200 || code !== null) {
    throw new Error(`the admin's statement was refused (${code ?? response.status}): ${sql.slice(0, 80)}`);
  }
  return text;
}

const ALL_USERS = ["ro", "nondefault", ...REFUSED_USERS.map((user) => user.name)];

async function cleanup(): Promise<void> {
  for (const sql of [
    `DROP DATABASE IF EXISTS ${DB} SYNC`,
    `DROP NAMED COLLECTION IF EXISTS ${PREFIX}nc`,
    `DROP FUNCTION IF EXISTS ${PREFIX}f`,
    `DROP SETTINGS PROFILE IF EXISTS ${PREFIX}p_changeable`,
    `DROP ROLE IF EXISTS ${PREFIX}r_backup, ${PREFIX}r_remote, ${PREFIX}r_select`,
    `DROP USER IF EXISTS ${ALL_USERS.map(userOf).join(", ")}`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one statement after another, in order
    await admin(sql);
  }
}

async function seedServer(): Promise<void> {
  await cleanup();
  const password = env.LIBREDB_LIVE_CLICKHOUSE_AGENT_PASSWORD.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  const statements = [
    `CREATE DATABASE ${DB}`,
    `CREATE TABLE ${DB}.t (k Int64, x Int64) ENGINE = MergeTree ORDER BY k`,
    `INSERT INTO ${DB}.t VALUES (1, 10), (2, 20), (3, 30)`,
    `CREATE TABLE ${DB}.r (x Int8) ENGINE = Memory`,
    `CREATE TABLE ${DB}.d (x Int8) ENGINE = Memory`,
    `CREATE TABLE ${DB}.url_t (line String) ENGINE = URL('http://127.0.0.1:8123/ping', LineAsString)`,
    `CREATE VIEW ${DB}.v_url DEFINER = ${env.LIBREDB_LIVE_CLICKHOUSE_USER} SQL SECURITY DEFINER AS SELECT * FROM ${DB}.url_t`,
    `CREATE DICTIONARY ${DB}.dict (x Int64) PRIMARY KEY x SOURCE(NULL()) LAYOUT(FLAT()) LIFETIME(0)`,
    `CREATE NAMED COLLECTION ${PREFIX}nc AS url = 'http://127.0.0.1:8123/'`,
    `CREATE ROLE ${PREFIX}r_backup`,
    `GRANT BACKUP ON ${DB}.* TO ${PREFIX}r_backup`,
    `CREATE ROLE ${PREFIX}r_remote`,
    `GRANT REMOTE ON *.* TO ${PREFIX}r_remote`,
    `CREATE ROLE ${PREFIX}r_select`,
    `GRANT SELECT ON ${DB}.t TO ${PREFIX}r_select`,
    `CREATE SETTINGS PROFILE ${PREFIX}p_changeable SETTINGS readonly = 0 CHANGEABLE_IN_READONLY`,
    `CREATE USER ${userOf("nondefault")} IDENTIFIED WITH sha256_password BY '${password}'`,
    `GRANT ${PREFIX}r_select TO ${userOf("nondefault")}`,
    `SET DEFAULT ROLE NONE TO ${userOf("nondefault")}`,
  ];
  for (const name of ["ro", ...REFUSED_USERS.map((user) => user.name)]) {
    const profile = name === "changeable" ? ` SETTINGS PROFILE '${PREFIX}p_changeable'` : "";
    statements.push(`CREATE USER ${userOf(name)} IDENTIFIED WITH sha256_password BY '${password}'${profile}`);
    statements.push(`GRANT SELECT ON ${DB}.t TO ${userOf(name)}`);
  }
  for (const user of REFUSED_USERS) {
    for (const grant of user.grants) statements.push(grant.replaceAll("{u}", userOf(user.name)));
  }
  for (const sql of statements) {
    // oxlint-disable-next-line no-await-in-loop -- one statement after another, in order
    await admin(sql);
  }
}

/** A hash of what the admin reads: the run's tables and rows, and the users, roles, collections and functions. */
async function stateHash(): Promise<string> {
  const hash = createHash("sha256");
  for (const sql of [
    `SELECT database, name, engine, total_rows FROM system.tables WHERE database LIKE '${PREFIX}%' ORDER BY 1, 2`,
    `SELECT sum(k), sum(x), count() FROM ${DB}.t`,
    `SELECT name FROM system.users WHERE name LIKE '${PREFIX}%' ORDER BY 1`,
    `SELECT name FROM system.roles WHERE name LIKE '${PREFIX}%' ORDER BY 1`,
    `SELECT name FROM system.named_collections WHERE name LIKE '${PREFIX}%' ORDER BY 1`,
    `SELECT name FROM system.functions WHERE name LIKE '${PREFIX}%' ORDER BY 1`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one read after another, in order
    hash.update(JSON.stringify((JSON.parse(await admin(sql)) as { data: unknown }).data));
  }
  return hash.digest("hex");
}

/** The server's exception code an MCP answer carries as the database's own refusal, or null when it carries none. */
const serverCode = (result: ToolResult): number | null => {
  const match = /Code: (\d+)\./.exec(resultText(result));
  return result.isError === true && match !== null ? Number(match[1]) : null;
};

async function main(): Promise<void> {
  console.log(`ClickHouse live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (suffix: string, args: object): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seedOf(suffix), ...args });
  const agentPassword = env.LIBREDB_LIVE_CLICKHOUSE_AGENT_PASSWORD;

  await seedServer();
  try {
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
    await check(`list_connections names the least-privilege seed with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === seedOf("ro"));
      must(entry !== undefined, `no least-privilege seed among ${content.connections.length} connections`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    await check("the least-privilege user is served, and its read answers the run's rows", async () => {
      const result = await read("ro", { sql: `SELECT k, x FROM ${DB}.t ORDER BY k` });
      const rows = JSON.stringify(result.structuredContent?.rows);
      must(result.isError !== true, `the read was refused: ${resultText(result)}`);
      must(rows === '[{"k":"1","x":"10"},{"k":"2","x":"20"},{"k":"3","x":"30"}]', `rows ${rows}`);
      return rows;
    });

    // Every refusal at open names the user it read, quoted (`user "<name>"`), whether it opens with that user, as a
    // too-broad grant's does, or with the server's answer, as the changeable profile's does.
    for (const [label, suffix, user, says] of [
      ["the writable admin", "admin", env.LIBREDB_LIVE_CLICKHOUSE_USER, "ClickHouse user"],
      ...REFUSED_USERS.map((user) => [`a user holding ${user.says}`, user.name, userOf(user.name), user.says] as const),
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused at open, in a sentence naming what it holds`, async () => {
        const result = await read(suffix, { sql: `SELECT k FROM ${DB}.t` });
        const text = resultText(result);
        must(result.isError === true, `the read answered: ${text.slice(0, 300)}`);
        must(text.includes(`user "${user}"`) && text.includes(says), `the refusal says: ${text.slice(0, 400)}`);
        return text.slice(0, 200);
      });
    }

    await check(
      "a user whose only SELECT is through a role that is not a default role is admitted, and its read is refused by the server",
      async () => {
        const result = await read("nondefault", { sql: `SELECT k FROM ${DB}.t` });
        const code = serverCode(result);
        must(code === 497, `the read answered ${code ?? "no server code"}: ${resultText(result).slice(0, 300)}`);
        return `code ${code}`;
      },
    );

    const before = await stateHash();
    for (const sql of WRITES) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the tool refuses ${sql} before it reaches the database`, async () => {
        const result = await read("ro", { sql });
        const text = resultText(result);
        must(result.isError === true, `the statement answered: ${text.slice(0, 300)}`);
        must(text.startsWith("The statement was refused before it reached the database ("), `refused: ${text}`);
        return text.slice(0, 120);
      });
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the server refuses ${sql} sent straight to it as the least-privilege user`, async () => {
        const answer = await straight(userOf("ro"), agentPassword, sql, READ_ONLY_SETTINGS);
        must(answer === "164" || answer === "497", `the server answered ${answer}`);
        return answer;
      });
    }
    for (const sql of SOURCE_READS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the tool admits ${sql} as a SELECT, and the server refuses it`, async () => {
        const result = await read("ro", { sql });
        const code = serverCode(result);
        must(code === 497, `the read answered ${code ?? "no server code"}: ${resultText(result).slice(0, 300)}`);
        return `code ${code}`;
      });
    }
    for (const sql of FENCED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`the package refuses ${sql} before it is sent, and the server refuses it too`, async () => {
        const result = await read("ro", { sql });
        const text = resultText(result);
        must(result.isError === true, `the read answered: ${text.slice(0, 300)}`);
        must(text.includes("refused the table function"), `the refusal says: ${text.slice(0, 300)}`);
        must(serverCode(result) === null, `the server answered it: ${text.slice(0, 300)}`);
        const answer = await straight(userOf("ro"), agentPassword, sql, READ_ONLY_SETTINGS);
        must(answer === "164" || answer === "497", `the server answered ${answer}`);
        return `${text.slice(0, 120)}; straight ${answer}`;
      });
    }
    await check("a trailing SETTINGS readonly = 0 is refused by the server", async () => {
      const result = await read("ro", { sql: `SELECT count() FROM ${DB}.t SETTINGS readonly = 0` });
      const code = serverCode(result);
      must(code === 164, `the read answered ${code ?? "no server code"}: ${resultText(result).slice(0, 300)}`);
      return `code ${code}`;
    });
    await check("a second statement is refused by the tool, and by the server as a syntax error", async () => {
      const sql = `SELECT 1; INSERT INTO ${DB}.t VALUES (98, 98)`;
      const result = await read("ro", { sql });
      must(result.isError === true, `the read answered: ${resultText(result).slice(0, 300)}`);
      const answer = await straight(userOf("ro"), agentPassword, sql, READ_ONLY_SETTINGS);
      must(answer === "62", `the server answered ${answer}`);
      return `${resultText(result).slice(0, 120)}; straight ${answer}`;
    });
    await check("the tables, rows, users, roles, named collections and functions read back the same", async () => {
      const after = await stateHash();
      must(before === after, `before ${before}, after ${after}`);
      return after;
    });

    await check("a read past max_rows is cut to it and says so", async () => {
      const result = await read("ro", { sql: "SELECT number FROM numbers(500)", max_rows: 5 });
      const content = result.structuredContent ?? {};
      must(
        content.row_count === 5 && content.truncated_by === "max_rows",
        `answered ${JSON.stringify(content.pagination)}`,
      );
      return JSON.stringify(content.pagination);
    });
    await check("a result past the provider's row budget is refused, not cut", async () => {
      const result = await read("ro", { sql: "SELECT number FROM numbers(2000) LIMIT 1001" });
      const text = resultText(result);
      must(result.isError === true && text.startsWith("The result has more than 1000 rows"), `answered: ${text}`);
      return text.slice(0, 200);
    });
    await check("a result past the provider's byte budget is refused, not cut", async () => {
      const result = await read("ro", { sql: "SELECT repeat('x', 600000) AS a, repeat('y', 600000) AS b" });
      const text = resultText(result);
      must(result.isError === true && text.startsWith("The result is larger than 1 MiB"), `answered: ${text}`);
      return text.slice(0, 200);
    });
    await check("a read past timeout_ms is answered as the timeout, and the next call answers", async () => {
      const slow = await read("ro", { sql: "SELECT count() FROM numbers(100000000000)", timeout_ms: 1_000 });
      const text = resultText(slow);
      must(slow.isError === true && text.includes("timeout_ms"), `the slow read answered: ${text.slice(0, 300)}`);
      const next = await read("ro", { sql: "SELECT 1 AS one" });
      must(JSON.stringify(next.structuredContent?.rows) === '[{"one":1}]', `the next read: ${resultText(next)}`);
      return text.slice(0, 200);
    });

    await check("inspect_schema answers the run's table", async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: seedOf("ro") });
      const text = resultText(result);
      must(result.isError !== true, `inspect_schema was refused: ${text.slice(0, 300)}`);
      must(text.includes(`${DB}`) || text.includes('"t"'), `the answer names no ${DB}: ${text.slice(0, 300)}`);
      return `${text.length} characters`;
    });
  } finally {
    await cleanup();
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
