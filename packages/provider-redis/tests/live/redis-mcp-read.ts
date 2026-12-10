/**
 * Live check of the agent's path to Redis through a built Studio's MCP endpoint, by hand against a Redis server the
 * operator may write to: is a connection served under the read-only profile only for an ACL user the server proves
 * reads alone, is every command outside the closed table of metadata reads refused before anything is sent, does an
 * answer name no key, and does a key-pattern reader learn nothing of a key outside its patterns?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: the open proves the ACL user read-only
 * with write probes the server must refuse it, and what a user may read is the server's ACL. The package's tests replay
 * answers the servers of tests/fixtures/8.10.2/agent-boundary/ and valkey-9.1.2/agent-boundary/ gave once; only a
 * running Studio says what its MCP tool answers when it reaches the package through the host core. It replaces Studio's
 * legacy tests/live/redis-mcp-boundary.ts at ee6a8a52f, which drove the MCP tool's handler in the process; this one
 * knows Studio only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool as
 * read-only; `list_connections` names the reader's seed with it as its `read_tool`; each read of the closed table as
 * the `+@read` reader answers one row that never names its key; each write, key listing, value read, `INFO`, `SELECT`,
 * script and second command is refused; a connection naming no user, one naming `default`, a full user and a reader
 * granted `+del` are each refused at the open, in the tool's sentence; the `~app:*` reader is refused a key outside its
 * pattern in the same words whether the key exists or not, words that never name it; a read past `timeout_ms` while the
 * server sleeps (`DEBUG SLEEP`) is answered as the timeout; a hash of every key, value, time to live, ACL user and
 * function library is the same after the run as before.
 *
 * Not carried from the legacy script (each is held by the package's own tests, or probed by hand at the server leg):
 * the boundary with the MCP fence bypassed and the raw NOPERM control beside it (the package's agent-provider,
 * agent-statement and read-only-proof tests replay the server's refusals), a client's cancel on the read's one
 * connection (agent-stalled-server.test.ts), the timeout on a numbered database, inspect_schema's listing, and the
 * `--relative` mode against KeyDB or Garnet.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: a Redis server whose `default` user is the stock `nopass +@all` and which allows `DEBUG`, such as
 *   docker run -d --memory 512m --name libredb-mcp-redis -p 127.0.0.1:16391:6379 redis:8.10.2 \
 *     redis-server --enable-debug-command yes
 * then a built Studio with local auth, MCP enabled, an MCP token the operator minted in the browser, and a seed file
 * holding six Redis connections with `mcp: true`, each on that host and port: `<prefix>reader` as the user
 * `libredb_lm_reader`, `<prefix>scoped` as `libredb_lm_scoped`, `<prefix>full` as `libredb_lm_full` and
 * `<prefix>readdel` as `libredb_lm_readdel`, each with the password LIBREDB_LIVE_REDIS_PASSWORD names;
 * `<prefix>stock`, naming no user and no password; `<prefix>default`, naming the user `default` and no password. The
 * script creates those ACL users with that password, and the keys it reads, when it starts, and removes them when it
 * ends; Studio opens a connection only when a call reaches it, so the seeds may name the users before they exist.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN              the MCP token
 *   LIBREDB_LIVE_REDIS_HOST             the server's host as this script and Studio reach it, such as 127.0.0.1
 *   LIBREDB_LIVE_REDIS_PORT             the server's port, such as 16391
 *   LIBREDB_LIVE_REDIS_PASSWORD         the password every seeded ACL user is created with
 *   LIBREDB_LIVE_REDIS_SEED_PREFIX      the seed ids' common start, such as seed:redis-
 *
 * RUN, from packages/provider-redis:
 *   bun run live:mcp-read
 *
 * Every key and ACL user it creates carries the `libredb_lm_`, `app:` or `secret:` prefix in database 0. The test
 * runner never collects it: it excludes every `live` directory of a test root by name, and the file is no `*.test.ts`.
 * It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose: each reads what the server holds after the one before.
import { createHash } from "node:crypto";
import Redis from "ioredis";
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
  "LIBREDB_LIVE_REDIS_HOST",
  "LIBREDB_LIVE_REDIS_PORT",
  "LIBREDB_LIVE_REDIS_PASSWORD",
  "LIBREDB_LIVE_REDIS_SEED_PREFIX",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const PREFIX = "libredb_lm_";
const seedId = (name: string) => `${env.LIBREDB_LIVE_REDIS_SEED_PREFIX}${name}`;

/** The ACL users the run creates, by short name, with their rules. */
const USERS = {
  reader: "~* +@read",
  scoped: "~app:* +@read",
  full: "~* &* +@all",
  readdel: "~* +@read +del",
} as const;

/** The keys the run seeds: `app:*` inside the scoped user's pattern, `secret:*` outside it. */
const KEYS = {
  hash: "app:profile",
  string: "app:greeting",
  list: "app:queue",
  set: "app:tags",
  zset: "app:scores",
  stream: "app:events",
  ttl: "app:session",
  secret: "secret:token",
} as const;
/** A function library the run loads, which the hash of the server's state covers. */
const LIBRARY = `${PREFIX}lib`;

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  env.LIBREDB_LIVE_REDIS_PASSWORD,
]);
const check = outcomes.check.bind(outcomes);

const admin = new Redis({
  host: env.LIBREDB_LIVE_REDIS_HOST,
  port: Number(env.LIBREDB_LIVE_REDIS_PORT),
  lazyConnect: true,
  enableReadyCheck: false,
});
/** A second admin connection, held by `DEBUG SLEEP` while a read waits. */
const sleeper = new Redis({
  host: env.LIBREDB_LIVE_REDIS_HOST,
  port: Number(env.LIBREDB_LIVE_REDIS_PORT),
  lazyConnect: true,
  enableReadyCheck: false,
});

/** Each read of the closed table, with the one row it answers where the fixture fixes it. */
const READS: readonly (readonly [string, string])[] = [
  ["DBSIZE", ""],
  [`TYPE ${KEYS.hash}`, '[{"type":"hash"}]'],
  [`EXISTS ${KEYS.hash}`, '[{"exists":true}]'],
  [`TTL ${KEYS.ttl}`, ""],
  [`PTTL ${KEYS.ttl}`, ""],
  [`STRLEN ${KEYS.string}`, '[{"length":5}]'],
  [`LLEN ${KEYS.list}`, '[{"length":2}]'],
  [`HLEN ${KEYS.hash}`, '[{"length":1}]'],
  [`SCARD ${KEYS.set}`, '[{"length":1}]'],
  [`ZCARD ${KEYS.zset}`, '[{"length":1}]'],
  [`XLEN ${KEYS.stream}`, '[{"length":1}]'],
  [`OBJECT ENCODING ${KEYS.hash}`, ""],
  [`MEMORY USAGE ${KEYS.hash} SAMPLES 5`, ""],
];

/** Commands the closed table leaves out, each refused before it is sent. */
const REFUSED: readonly string[] = [
  `SET ${KEYS.hash} x`,
  `DEL ${KEYS.hash}`,
  `EXPIRE ${KEYS.hash} 1`,
  `RENAME ${KEYS.hash} ${KEYS.hash}:moved`,
  "SCAN 0",
  "KEYS *",
  "RANDOMKEY",
  `GET ${KEYS.string}`,
  `HGETALL ${KEYS.hash}`,
  "INFO keyspace",
  "SELECT 1",
  "CONFIG GET *",
  `DBSIZE\nDEL ${KEYS.hash}`,
  'EVAL_RO "return 1" 0',
];

/** Every key's type, value, time to live (rounded to the minute), the run's ACL users and the function libraries. */
async function stateHash(): Promise<string> {
  const hash = createHash("sha256");
  for (const key of (await admin.keys("*")).sort()) {
    const ttl = await admin.ttl(key);
    const dump = await admin.dumpBuffer(key);
    hash.update(`${key}|${await admin.type(key)}|${ttl < 0 ? ttl : Math.round(ttl / 60)}|${dump?.toString("base64")}`);
  }
  hash.update(JSON.stringify(((await admin.call("ACL", "LIST")) as string[]).filter((rule) => rule.includes(PREFIX))));
  hash.update(JSON.stringify(await admin.call("FUNCTION", "LIST")));
  return hash.digest("hex");
}

async function cleanup(): Promise<void> {
  await admin.del(...Object.values(KEYS), `${KEYS.hash}:moved`);
  for (const name of Object.keys(USERS)) await admin.call("ACL", "DELUSER", `${PREFIX}${name}`);
  const libraries = (await admin.call("FUNCTION", "LIST", "LIBRARYNAME", LIBRARY)) as unknown[];
  if (libraries.length > 0) await admin.call("FUNCTION", "DELETE", LIBRARY);
}

async function seedServer(): Promise<void> {
  await cleanup();
  await admin.hset(KEYS.hash, "email", "not-a-real-address");
  await admin.set(KEYS.string, "hello");
  await admin.rpush(KEYS.list, "a", "b");
  await admin.sadd(KEYS.set, "x");
  await admin.zadd(KEYS.zset, 1, "m");
  await admin.xadd(KEYS.stream, "*", "f", "v");
  await admin.set(KEYS.ttl, "s", "EX", 3600);
  await admin.set(KEYS.secret, "not-a-real-value");
  await admin.call(
    "FUNCTION",
    "LOAD",
    `#!lua name=${LIBRARY}\nredis.register_function{function_name='${LIBRARY}_f', callback=function() return 1 end, flags={'no-writes'}}`,
  );
  for (const [name, rules] of Object.entries(USERS)) {
    await admin.call(
      "ACL",
      "SETUSER",
      `${PREFIX}${name}`,
      "on",
      `>${env.LIBREDB_LIVE_REDIS_PASSWORD}`,
      ...rules.split(" "),
    );
  }
}

/** The rows of an answer that must not be an error, as one JSON text. */
function rowsOf(result: ToolResult): string {
  must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
  const content = result.structuredContent as { rows?: unknown[]; row_count?: number } | undefined;
  must(content?.rows !== undefined, `no structured rows: ${resultText(result).slice(0, 300)}`);
  must(content.row_count === 1, `row_count ${String(content.row_count)}`);
  return JSON.stringify(content.rows);
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`Redis live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  await admin.connect();
  await sleeper.connect();
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (seed: string, statement: string, timeoutMs?: number): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, {
      connection_id: seedId(seed),
      statement,
      ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs }),
    });

  try {
    await seedServer();
    const before = await stateHash();

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );
    await check(`tools/list offers ${READ_TOOL} as read-only`, async () => {
      const listed = (await mcp.request("tools/list")) as {
        tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
      };
      const tool = listed.tools.find((entry) => entry.name === READ_TOOL);
      must(tool !== undefined, `tools ${listed.tools.map((entry) => entry.name).join(", ")}`);
      must(tool.annotations?.readOnlyHint === true, `annotations ${JSON.stringify(tool.annotations)}`);
      return listed.tools.map((entry) => entry.name).join(", ");
    });
    await check(`list_connections names the reader's seed with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === seedId("reader"));
      must(entry !== undefined, `no reader seed among ${content.connections.map((c) => c.id).join(", ")}`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    for (const [statement, expected] of READS) {
      const key = statement.split(" ").find((word) => word.includes(":"));
      await check(`${statement.replace(/app:\S+/, "<key>")} answers one row that never names its key`, async () => {
        const result = await read("reader", statement);
        const rows = rowsOf(result);
        must(expected === "" || rows === expected, `rows ${rows}, expected ${expected}`);
        must(key === undefined || !JSON.stringify(result).includes(key), "the answer names its key");
        return rows;
      });
    }
    for (const statement of REFUSED) {
      await check(`${JSON.stringify(statement)} is refused`, async () =>
        refusalOf(await read("reader", statement)).slice(0, 160),
      );
    }
    for (const [seed, what] of [
      ["stock", "a connection naming no user"],
      ["default", "a connection naming default"],
      ["full", "the full user"],
      ["readdel", "a reader granted +del"],
    ] as const) {
      await check(`${what} is refused at the open, in the tool's sentence`, async () => {
        const refusal = refusalOf(await read(seed, "DBSIZE"));
        must(
          refusal.includes(`${READ_TOOL} cannot run on this connection: `),
          `the refusal says: ${refusal.slice(0, 300)}`,
        );
        return refusal.slice(0, 160);
      });
    }
    await check(
      "the key-pattern reader is refused a key outside its pattern in the same words, existing or not",
      async () => {
        const present = refusalOf(await read("scoped", `TYPE ${KEYS.secret}`));
        const absent = refusalOf(await read("scoped", "TYPE secret:absent"));
        must(present === absent.replaceAll("secret:absent", KEYS.secret), "the two refusals differ");
        must(!present.includes(KEYS.secret) && !absent.includes("secret:absent"), "a refusal names the key");
        return present.slice(0, 160);
      },
    );
    await check("a read past timeout_ms while the server sleeps is answered as the timeout", async () => {
      const held = sleeper.call("DEBUG", "SLEEP", "3");
      const refusal = refusalOf(await read("reader", "DBSIZE", 500));
      await held;
      must(
        refusal.startsWith("The statement did not finish within timeout_ms (500 ms)."),
        `the refusal says: ${refusal}`,
      );
      return refusal.slice(0, 160);
    });

    await check(
      "every key, value, time to live, ACL user and function library reads the same after the run",
      async () => {
        must((await stateHash()) === before, "the server's state changed during the run");
        return "unchanged";
      },
    );
  } finally {
    await cleanup();
    admin.disconnect();
    sleeper.disconnect();
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
