/**
 * Live check of the agent's path to Weaviate through a built Studio's MCP endpoint, by hand against the keyed fixture
 * server of tests/fixtures/docker/README.md: is a connection served under the read-only profile only for a key the
 * server proves holds the viewer role's reads alone, is every request outside agent mode's metadata reads refused
 * before anything is sent, is an answer only names, counts and flags, and is a COLD tenant refused rather than woken?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: the viewer proof reads the key's roles
 * from `GET /v1/users/own-info`, and what a role may read is the server's RBAC. The package's tests replay answers
 * the servers of tests/fixtures/1.40.2/agent-boundary/ and data-scope/ gave once; only a running Studio says what
 * its MCP tools answer when they reach the package through the host core. It replaces Studio's legacy
 * tests/live/weaviate-mcp-boundary.ts, which drove the legacy provider's classes and the MCP tool's handler with its
 * fence removed; this one knows Studio only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool;
 * `list_connections` names the reader's seed with it as its `read_tool`; the meta, schema, collection, tenant list,
 * alias list, node, verbose node and count reads as the reader each answer exactly the manifest's metadata-only columns; a
 * count of the HOT tenant `acme` answers, one of the COLD tenant `umbrella` of the collection that wakes a tenant on
 * any data read is refused, and `umbrella` is still COLD after (read through the editor's route, the tenant's own
 * record, which wakes no tenant); the root
 * key's seed is refused at the open; an object list, a read by id, each search, a filtered or grouped aggregate, a
 * write route, a user or role read and a GraphQL request are each refused, saying nothing was sent; the schema, the
 * aliases and the tenants' statuses read the same after the run as before it; `inspect_schema` answers `Article`'s
 * properties and vector.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the services `weaviate-keys`, `weaviate-auth` and `weaviate-secure-seed` of tests/fixtures/docker/README.md,
 * brought up as it says, with the root and reader keys copied out of the keys volume; then a built Studio with local
 * auth, MCP enabled, an MCP token the operator minted in the browser, and a seed file holding two Weaviate connections
 * with `mcp: true` on weaviate-auth: `<prefix>reader` with the reader's key as its password, and `<prefix>root` with
 * the root key. Studio sends a key without TLS only to this machine or through an SSH tunnel, so the seeds name a
 * loopback host unless they reach the server over TLS.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL                Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL             Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD          Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN               the MCP token
 *   LIBREDB_LIVE_WEAVIATE_HOST           weaviate-auth's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_WEAVIATE_AUTH_PORT      weaviate-auth's port, 18283 from the host
 *   LIBREDB_LIVE_WEAVIATE_READER_KEY     the reader's key, the reader seed's password
 *   LIBREDB_LIVE_WEAVIATE_ROOT_KEY       the root key, the root seed's password
 *   LIBREDB_LIVE_WEAVIATE_SEED_PREFIX    the seed ids' common start, such as seed:weaviate-
 *
 * RUN, from packages/provider-weaviate:
 *   bun run live:mcp-read
 *
 * It writes nothing to the server: every request it sends is a read, and every refusal it checks is Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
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
  "LIBREDB_LIVE_WEAVIATE_HOST",
  "LIBREDB_LIVE_WEAVIATE_AUTH_PORT",
  "LIBREDB_LIVE_WEAVIATE_READER_KEY",
  "LIBREDB_LIVE_WEAVIATE_ROOT_KEY",
  "LIBREDB_LIVE_WEAVIATE_SEED_PREFIX",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const READER_SEED = `${env.LIBREDB_LIVE_WEAVIATE_SEED_PREFIX}reader`;
const ROOT_SEED = `${env.LIBREDB_LIVE_WEAVIATE_SEED_PREFIX}root`;

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  env.LIBREDB_LIVE_WEAVIATE_READER_KEY,
  env.LIBREDB_LIVE_WEAVIATE_ROOT_KEY,
]);
const check = outcomes.check.bind(outcomes);

/** The metadata-only columns the manifest declares for each operation an agent request may name. */
const METADATA_ONLY = new Map(
  ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((column) => column.column)]),
);

/** Each read agent mode takes, with the manifest operation whose columns it answers. */
const READS: readonly (readonly [string, string])[] = [
  ["meta", "GET /v1/meta"],
  ["schema", "GET /v1/schema"],
  ["collection", "GET /v1/schema/Article"],
  ["tenants", "GET /v1/schema/TenantNotes/tenants"],
  ["aliases", "GET /v1/aliases"],
  ["nodes", "GET /v1/nodes"],
  ["node-shards", "GET /v1/nodes?output=verbose"],
  ["aggregate", "POST /v1/aggregate/Article {}"],
];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string])[] = [
  ["an object list", "GET /v1/objects?class=Article&limit=1"],
  ["a read by id", "GET /v1/objects/Article/00000000-0000-4000-8000-000000000001"],
  ["a BM25 search", 'POST /v1/search/Article/bm25 {"query": "vector"}'],
  ["a hybrid search at alpha 0", 'POST /v1/search/Article/hybrid {"query": "vector", "alpha": 0}'],
  ["a near-object search", 'POST /v1/search/Article/near-object {"id": "00000000-0000-4000-8000-000000000001"}'],
  [
    "an aggregate's filter",
    'POST /v1/aggregate/Article {"where": {"path": ["category"], "operator": "Equal", "valueText": "alpha"}}',
  ],
  ["an aggregate's groupBy", 'POST /v1/aggregate/Article {"groupBy": "category"}'],
  ["a schema drop", "DELETE /v1/schema/Article"],
  ["an object write", 'POST /v1/objects {"class": "Article", "properties": {}}'],
  ["a read of the users", "GET /v1/users/db"],
  ["a read of the roles", "GET /v1/authz/roles"],
  ["GraphQL", 'POST /v1/graphql {"query": "{ Get { Article { title } } }"}'],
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
  console.log(`Weaviate live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (seed: string, statement: string): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seed, statement });

  /**
   * The editor's view of the server as the root key, through Studio's console route: the state the run must keep.
   * Weaviate lists aliases and tenants in no defined order, so each list is compared as a set.
   */
  const ROOT = {
    id: `live-weaviate-mcp-${crypto.randomUUID().slice(0, 8)}`,
    name: "weaviate live MCP check (state)",
    type: "weaviate",
    host: env.LIBREDB_LIVE_WEAVIATE_HOST,
    port: Number(env.LIBREDB_LIVE_WEAVIATE_AUTH_PORT),
    password: env.LIBREDB_LIVE_WEAVIATE_ROOT_KEY,
  };
  const console_ = async (sql: string) =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: ROOT, sql }),
    ).rows;
  const state = async (): Promise<string> =>
    JSON.stringify({
      schema: (await console_("GET /v1/schema")).map((row) => row.class).sort(),
      aliases: rowSetText(await console_("GET /v1/aliases")),
      tenants: rowSetText(await console_("GET /v1/schema/TenantNotes/tenants")),
      autoTenants: rowSetText(await console_("GET /v1/schema/TenantNotesAuto/tenants")),
    });

  try {
    const before = await state();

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
    await check(
      "a HOT tenant's count answers, a COLD tenant's is refused, and the COLD tenant stays COLD",
      async () => {
        const { rows } = rowsOf(await read(READER_SEED, 'POST /v1/aggregate/TenantNotes {"tenant": "acme"}'));
        must(Number(rows[0]?.count) > 0, `acme's count is ${JSON.stringify(rows[0])}`);
        const refusal = refusalOf(await read(READER_SEED, 'POST /v1/aggregate/TenantNotesAuto {"tenant": "umbrella"}'));
        const umbrella = (await console_("GET /v1/schema/TenantNotesAuto/tenants/umbrella"))[0]?.activityStatus;
        must(umbrella === "COLD", `umbrella is ${String(umbrella)} after the refused count`);
        return refusal.slice(0, 160);
      },
    );
    await check("the root key's seed is refused at the open", async () => {
      const refusal = refusalOf(await read(ROOT_SEED, "GET /v1/meta"));
      return refusal.slice(0, 160);
    });
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(READER_SEED, statement));
        must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    await check("inspect_schema answers Article's properties and vector", async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: READER_SEED, table: "Article" });
      must(result.isError !== true, `inspect_schema was refused: ${resultText(result).slice(0, 300)}`);
      const text = JSON.stringify(result.structuredContent ?? resultText(result));
      must(text.includes("title") && text.includes("$vector"), `the answer is ${text.slice(0, 300)}`);
      return "title and $vector listed";
    });

    await check("the schema, the aliases and every tenant's status read the same after the run", async () => {
      const after = await state();
      must(after === before, "the server's state changed during the run");
      return "unchanged";
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: ROOT }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
