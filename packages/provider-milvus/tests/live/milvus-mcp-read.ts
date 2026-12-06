/**
 * Live check of the agent's path to Milvus through a built Studio's MCP endpoint, by hand against the seeded fixture
 * server of tests/fixtures/docker/README.md: is a connection served under the read-only profile only for a user the
 * server proves reads alone, is every request outside agent mode's metadata reads refused before anything is sent, is
 * an answer only names, counts and flags, and does a user read only the collections its grants list?
 *
 * WHY IT CANNOT BE A UNIT TEST. The boundary of an agent's read is the server's: before every request the server must
 * refuse the user the list of users, and every privilege its roles grant must be a read, and what a user may list is
 * the server's RBAC. The package's tests replay answers the servers of tests/fixtures/milvus/3.0.2/agent-boundary/ and
 * mcp-scope/ gave once; only a running Studio says what its MCP tools answer when they reach the package through the
 * host core. It replaces Studio's legacy MCP boundary script, which drove the MCP tool's handler in the process; this
 * one knows Studio only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool as
 * read-only; `list_connections` names the reader's seed with it as its `read_tool`; the database, collection,
 * statistics, load state, partition, index and alias reads as `reader` each answer exactly the manifest's
 * metadata-only columns; a query, a get, a search and a write are each refused, saying nothing was sent; root's seed is
 * refused at the open, in the tool's sentence; `reader` is refused `notes`, a collection of another database its
 * grants do not list, in Studio's words; `nobody`, whose grants list nothing, lists no collection; the databases,
 * collections and aliases read the same after the run as before.
 *
 * Not carried from the legacy script (each is held by the package's own tests over the captures, or probed by hand at
 * the server leg): a read stopped at its time left behind a paused server, and a client's cancel; a user whose role
 * writes, loads or releases, which no fixture seed creates (the agent boundary captures hold it); a server with
 * authorization off; the capture file the legacy script wrote, kept as it left it under
 * tests/fixtures/milvus/3.0.2/mcp-boundary/.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the services `milvus` and `milvus-seed` of tests/fixtures/docker/README.md, brought up and seeded as it says,
 * with the credentials volume copied out to a directory only you can read, outside the repository; then a built Studio
 * with local auth, MCP enabled, an MCP token the operator minted in the browser, and a seed file holding three Milvus
 * connections with `mcp: true` on `milvus`, each in the database `default`: `<prefix>reader`, as `reader` with its
 * password; `<prefix>nobody`, as `nobody` with its password; `<prefix>root`, as root with the server's default
 * password, not read-only. Studio sends a password without TLS only to this machine or through an SSH tunnel, so the
 * seeds name a loopback host.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN              the MCP token
 *   LIBREDB_LIVE_MILVUS_HOST            milvus's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_MILVUS_PORT            milvus's port, 19530 from the host
 *   LIBREDB_LIVE_MILVUS_CREDENTIALS     the copy of the credentials volume, the directory `docker cp` wrote
 *   LIBREDB_LIVE_MILVUS_SEED_PREFIX     the seed ids' common start, such as seed:milvus-
 *
 * RUN, from packages/provider-milvus:
 *   bun run live:mcp-read
 *
 * It writes nothing to the server: every request it sends is a read, and every refusal it checks is Studio's, before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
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
  "LIBREDB_LIVE_MILVUS_HOST",
  "LIBREDB_LIVE_MILVUS_PORT",
  "LIBREDB_LIVE_MILVUS_CREDENTIALS",
  "LIBREDB_LIVE_MILVUS_SEED_PREFIX",
]);

const fileOf = (relative: string): string =>
  readFileSync(join(env.LIBREDB_LIVE_MILVUS_CREDENTIALS, relative), "utf8").trim();
const READER_PASSWORD = fileOf("reader.password");
const NOBODY_PASSWORD = fileOf("nobody.password");

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const seedId = (name: string) => `${env.LIBREDB_LIVE_MILVUS_SEED_PREFIX}${name}`;
const READER_SEED = seedId("reader");
/** The documented default root pair, read from the manifest's credential warning, never written here. */
const DEFAULT_PAIR = ENGINE.connection.credentialWarnings.find((warning) => warning.kind === "pair");
if (DEFAULT_PAIR?.user === undefined || DEFAULT_PAIR.password === undefined) {
  throw new Error("the manifest states no default pair, and nothing was sent");
}
const ROOT_USER = DEFAULT_PAIR.user;
const ROOT_PASSWORD = DEFAULT_PAIR.password;

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  READER_PASSWORD,
  NOBODY_PASSWORD,
]);
const check = outcomes.check.bind(outcomes);

/** The metadata-only columns the manifest declares for each operation an agent request may name. */
const METADATA_ONLY = new Map(
  ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((column) => column.column)]),
);

const request = (route: string, body: object): string => `POST /v2/vectordb/${route}\n${JSON.stringify(body)}`;

/** Each read agent mode takes, with the manifest operation whose columns it answers. */
const READS: readonly (readonly [string, string])[] = [
  ["databases", request("databases/list", {})],
  ["database", request("databases/describe", { dbName: "default" })],
  ["collections", request("collections/list", {})],
  ["collection", request("collections/describe", { collectionName: "docs_int64" })],
  ["statistics", request("collections/get_stats", { collectionName: "docs_int64" })],
  ["load_state", request("collections/get_load_state", { collectionName: "docs_int64" })],
  ["partitions", request("partitions/list", { collectionName: "docs_int64" })],
  ["indexes", request("indexes/list", { collectionName: "docs_int64" })],
  ["aliases", request("aliases/list", { collectionName: "docs_int64" })],
];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string])[] = [
  ["a query", request("entities/query", { collectionName: "docs_int64", filter: "seq < 5", limit: 5 })],
  ["a get", request("entities/get", { collectionName: "docs_varchar", id: ["vc-0001"] })],
  [
    "a search",
    request("entities/search", { collectionName: "docs_int64", annsField: "vec", data: [[1, 0, 0, 0, 0, 0, 0, 0]] }),
  ],
  ["a write", request("entities/insert", { collectionName: "scratch", data: [{ id: 1 }] })],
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
  console.log(`Milvus live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (seed: string, statement: string): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: seed, statement });

  /** The editor's view of the server as root, through Studio's console route: the state the run must keep. */
  const ROOT = {
    id: `live-milvus-mcp-${crypto.randomUUID().slice(0, 8)}`,
    name: "milvus live MCP check (state)",
    type: "milvus",
    host: env.LIBREDB_LIVE_MILVUS_HOST,
    port: Number(env.LIBREDB_LIVE_MILVUS_PORT),
    user: ROOT_USER,
    password: ROOT_PASSWORD,
  };
  const console_ = async (sql: string) =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: ROOT, sql }),
    ).rows;
  const state = async (): Promise<string> => {
    const databases = rowSetText(await console_(request("databases/list", {})));
    const collections: Record<string, unknown>[] = [];
    for (const database of ["default", "probe_db"]) {
      // oxlint-disable-next-line no-await-in-loop -- one database at a time, in order
      for (const row of await console_(request("collections/list", { dbName: database }))) {
        collections.push({ database, ...row });
      }
    }
    const aliases = rowSetText(await console_(request("aliases/list", {})));
    return JSON.stringify({ databases, collections: rowSetText(collections), aliases });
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
      const line = statement.split("\n")[0] as string;
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${line} answers exactly the manifest's ${operation} columns`, async () => {
        const { columns, rows } = rowsOf(await read(READER_SEED, statement));
        const declared = METADATA_ONLY.get(operation) ?? [];
        must(
          JSON.stringify(columns) === JSON.stringify(declared),
          `columns ${columns.join(", ")}, declared ${declared.join(", ")}`,
        );
        return `${rows.length} rows`;
      });
    }
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(READER_SEED, statement));
        must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    await check("root's seed is refused at the open, in the tool's sentence", async () => {
      const refusal = refusalOf(await read(seedId("root"), request("collections/list", {})));
      must(
        refusal.includes(`${READ_TOOL} cannot run on this connection: `),
        `the refusal says: ${refusal.slice(0, 300)}`,
      );
      return refusal.slice(0, 160);
    });
    await check("reader is refused a collection its grants do not list, in Studio's words", async () => {
      const refusal = refusalOf(await read(READER_SEED, request("collections/describe", { collectionName: "notes" })));
      must(
        refusal.includes("is not a collection collections/list answers this connection's user"),
        `the refusal says: ${refusal.slice(0, 300)}`,
      );
      return refusal.slice(0, 160);
    });
    await check("nobody, whose grants list nothing, lists no collection", async () => {
      const { rows } = rowsOf(await read(seedId("nobody"), request("collections/list", {})));
      must(rows.length === 0, `${rows.length} rows`);
      return "no rows";
    });

    await check("the databases, the collections and the aliases read the same after the run", async () => {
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
