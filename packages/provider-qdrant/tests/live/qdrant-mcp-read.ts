/**
 * Live check of the agent's path to Qdrant through a built Studio's MCP endpoint, by hand against the keyed fixture
 * server of tests/fixtures/docker/README.md: is a connection served under the read-only profile only for a key the
 * server proves reads alone, is every request outside agent mode's metadata reads refused before anything is sent, is
 * an answer only names, counts and flags, and does a JWT scoped to one collection read that collection alone?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: before every request the server must
 * refuse an empty alias update and an empty point delete on every collection the key lists, and what a JWT may read is
 * the server's RBAC. The package's tests replay answers the servers of tests/fixtures/qdrant/1.19.1/agent-boundary/
 * and mcp-scope/ gave once; only a running Studio says what its MCP tools answer when they reach the package through
 * the host core. It replaces Studio's legacy MCP boundary script, which drove the MCP tool's handler with its fence
 * removed; this one knows Studio only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool as
 * read-only; `list_connections` names the reader's seed with it as its `read_tool`; the version, collection list,
 * collection, exists, both alias lists, count and cluster reads as the reader each answer exactly the manifest's
 * metadata-only columns; a bare count answers; a point read, a scroll, a query and a write are each refused, saying
 * nothing was sent; the API key's seed and the seed of a JWT that writes `docs` are each refused at the open, in the
 * tool's sentence; the seed of a JWT that reads `plain` alone reads `plain`, and is refused `docs` in Studio's words,
 * not the server's; the collections, their exact point counts and the aliases read the same after the run as before.
 *
 * Not carried from the legacy script (each is held by the package's own tests over the captures, or probed by hand at
 * the server leg): the requests sent with the tool's fence removed, which an MCP client cannot remove; a key listing
 * more than 32 collections; the 1000-row budget refusal, which needs more than 1000 collections; a read stopped at its
 * time left behind a proxy that stops forwarding, and a client's cancel; the server's request counters for one call.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the services `qdrant-keys` and `qdrant-auth` of tests/fixtures/docker/README.md, brought up and seeded as it
 * says (`qdrant-auth` seeded with its admin key), with the keys volume copied out to a directory only you can read,
 * outside the repository; then a built Studio with local auth, MCP enabled, an MCP token the operator minted in the
 * browser, and a seed file holding four Qdrant connections with `mcp: true` on qdrant-auth, each with its password:
 * `<prefix>reader`, the read-only key; `<prefix>api`, the admin key; `<prefix>jwt-write-docs` and `<prefix>jwt-read-plain`,
 * the JWTs `mintJwt` below writes for the claims `JWT_WRITE_DOCS` and `JWT_READ_PLAIN`, signed with the admin key
 * (HS256 over the claims alone, so the same key and claims always give the same token). Studio sends a key without TLS
 * only to this machine or through an SSH tunnel, so the seeds name a loopback host.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN              the MCP token
 *   LIBREDB_LIVE_QDRANT_HOST            qdrant-auth's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_QDRANT_AUTH_PORT       qdrant-auth's port, 6343 from the host
 *   LIBREDB_LIVE_QDRANT_KEYS            the copy of the keys volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_QDRANT_SEED_PREFIX     the seed ids' common start, such as seed:qdrant-
 *
 * RUN, from packages/provider-qdrant:
 *   bun run live:mcp-read
 *
 * It writes nothing to the server: every request it sends is a read, and every refusal it checks is Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  answered,
  Mcp,
  must,
  Outcomes,
  requireEnvironment,
  resultText,
  rowSetText,
  servedEngine,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_QDRANT_HOST",
  "LIBREDB_LIVE_QDRANT_AUTH_PORT",
  "LIBREDB_LIVE_QDRANT_KEYS",
  "LIBREDB_LIVE_QDRANT_SEED_PREFIX",
]);

const keyFile = (relative: string): string => readFileSync(join(env.LIBREDB_LIVE_QDRANT_KEYS, relative), "utf8").trim();
const ADMIN_KEY = keyFile("auth/admin.key");
const READ_ONLY_KEY = keyFile("auth/read-only.key");

/** The claims of the JWT that writes `docs`, which the open must refuse. */
const JWT_WRITE_DOCS = { access: [{ collection: "docs", access: "rw" }] };
/** The claims of the JWT that reads `plain` alone. */
const JWT_READ_PLAIN = { access: [{ collection: "plain", access: "r" }] };

/** A JWT the server accepts: HS256 over `claims`, signed with the admin key. */
function mintJwt(claims: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
  return `${signed}.${createHmac("sha256", ADMIN_KEY).update(signed).digest("base64url")}`;
}

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const seedId = (name: string) => `${env.LIBREDB_LIVE_QDRANT_SEED_PREFIX}${name}`;
const READER_SEED = seedId("reader");

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  ADMIN_KEY,
  READ_ONLY_KEY,
  mintJwt(JWT_WRITE_DOCS),
  mintJwt(JWT_READ_PLAIN),
]);
const check = outcomes.check.bind(outcomes);

/** The metadata-only columns the manifest declares for each operation an agent request may name. */
const METADATA_ONLY = new Map(
  ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((column) => column.column)]),
);

/** Each read agent mode takes, with the manifest operation whose columns it answers. */
const READS: readonly (readonly [string, string])[] = [
  ["version", "GET /"],
  ["collections", "GET /collections"],
  ["collection", "GET /collections/docs"],
  ["exists", "GET /collections/docs/exists"],
  ["aliases", "GET /aliases"],
  ["aliases", "GET /collections/docs/aliases"],
  ["count", 'POST /collections/docs/points/count {"exact": true}'],
  ["cluster", "GET /collections/docs/cluster"],
];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string])[] = [
  ["a point read", 'POST /collections/docs/points {"ids": [42], "with_payload": true}'],
  ["a scroll", 'POST /collections/docs/points/scroll {"limit": 1}'],
  ["a query", 'POST /collections/plain/points/query {"query": [0.1, 0.2, 0.3, 0.4]}'],
  ["a write", 'PUT /collections/docs/points {"points": [{"id": 1, "vector": {"text": [0.1]}}]}'],
];

/** The columns and rows of an answer that must not be an error. */
function rowsOf(result: ToolResult): { columns: string[]; rows: Record<string, unknown>[] } {
  must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
  const content = result.structuredContent as { columns?: { name: string }[]; rows?: Record<string, unknown>[] };
  must(
    content?.columns !== undefined && content.rows !== undefined,
    `no structured columns and rows: ${resultText(result).slice(0, 300)}`,
  );
  return { columns: content.columns.map((column) => column.name), rows: content.rows };
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`Qdrant live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (seed: string, statement: string): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seed, statement });

  /** The editor's view of the server as the admin key, through Studio's console route: the state the run must keep. */
  const ADMIN = {
    id: `live-qdrant-mcp-${crypto.randomUUID().slice(0, 8)}`,
    name: "qdrant live MCP check (state)",
    type: "qdrant",
    host: env.LIBREDB_LIVE_QDRANT_HOST,
    port: Number(env.LIBREDB_LIVE_QDRANT_AUTH_PORT),
    password: ADMIN_KEY,
  };
  const console_ = async (sql: string) =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: ADMIN, sql }),
    ).rows;
  const state = async (): Promise<string> => {
    const collections = (await console_("GET /collections")).map((row) => String(row.name)).sort();
    const counts: Record<string, unknown>[] = [];
    for (const name of collections) {
      // oxlint-disable-next-line no-await-in-loop -- one count at a time, in order
      counts.push({ name, ...(await console_(`POST /collections/${name}/points/count {"exact": true}`))[0] });
    }
    return JSON.stringify({
      collections,
      counts: rowSetText(counts),
      aliases: rowSetText(await console_("GET /aliases")),
    });
  };

  try {
    const before = await state();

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
    await check(`list_connections names ${READER_SEED} with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === READER_SEED);
      must(entry !== undefined, `no ${READER_SEED} among ${content.connections.map((c) => c.id).join(", ")}`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    for (const [operation, statement] of READS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${statement} answers exactly the manifest's ${operation} columns`, async () => {
        const { columns, rows } = rowsOf(await read(READER_SEED, statement));
        const declared = METADATA_ONLY.get(operation) ?? [];
        must(
          JSON.stringify(columns) === JSON.stringify(declared),
          `columns ${columns.join(", ")}, declared ${declared.join(", ")}`,
        );
        return `${rows.length} rows`;
      });
    }
    await check("a bare count answers", async () => {
      const { rows } = rowsOf(await read(READER_SEED, "POST /collections/docs/points/count"));
      must(Number(rows[0]?.count) > 0, `the count is ${JSON.stringify(rows[0])}`);
      return `count ${String(rows[0]?.count)}`;
    });
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(READER_SEED, statement));
        must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    for (const [label, seed] of [
      ["the API key's seed", seedId("api")],
      ["the seed of a JWT that writes docs", seedId("jwt-write-docs")],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused at the open, in the tool's sentence`, async () => {
        const refusal = refusalOf(await read(seed, "GET /collections"));
        must(
          refusal.includes(`${READ_TOOL} cannot run on this connection: `),
          `the refusal says: ${refusal.slice(0, 300)}`,
        );
        return refusal.slice(0, 160);
      });
    }
    await check("a JWT that reads plain alone reads plain, and is refused docs in Studio's words", async () => {
      const seed = seedId("jwt-read-plain");
      const { rows } = rowsOf(await read(seed, "GET /collections/plain"));
      const refusal = refusalOf(await read(seed, "GET /collections/docs"));
      must(refusal.includes("The server's own words are not passed on"), `the refusal says: ${refusal.slice(0, 300)}`);
      return `${rows.length} rows of plain; docs refused: ${refusal.slice(0, 120)}`;
    });

    await check("the collections, their point counts and the aliases read the same after the run", async () => {
      const after = await state();
      must(after === before, "the server's state changed during the run");
      return "unchanged";
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: ADMIN }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
