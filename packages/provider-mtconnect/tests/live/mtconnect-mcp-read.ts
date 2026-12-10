/**
 * Live check of the agent's path to MTConnect through a built Studio's MCP endpoint, against the fixture's agent and
 * adapter: does `run_mtconnect_read` read each GET route agent mode takes with the agent's adapter connections
 * withheld, is every request outside the closed table refused before anything is sent, and does the agent hold after
 * the run what it held before?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay captures through the record; only a running Studio says what
 * its MCP tools answer when they reach the package through the host core. It replaces Studio's legacy
 * tests/live/mtconnect-mcp-boundary.ts, which drove the legacy provider's classes and the MCP tool's handler; this one
 * knows Studio only by its endpoint, so every refusal it sees is the one an MCP client meets. The legacy script's raw
 * PUT probes against an agent started with `AllowPut = true`, its MQTT sink agent and its pause proxy need fixtures a
 * black box cannot make, so they are not carried; tests/fixtures/mtconnect/2.8.0.4/README.md says what they recorded.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool,
 * marked read-only; `list_connections` names the seed with it as its `read_tool`; `/probe`, `/current`,
 * `/sample?count=5`, `/assets` and `/asset/TOOL-1722` each answer rows, and no answer names the adapter the agent
 * reads; a PUT, a POST, `/cancel`, a streaming key and two request lines are each refused, saying nothing was sent;
 * `inspect_schema` answers the device's data items; the device model and the assets read the same after the run as
 * before it.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the agent and its adapter up, as for ./mtconnect-live.ts; then a built Studio with local auth, MCP enabled, an
 * MCP token the operator minted in the browser, and a seed file holding one MTConnect connection with `mcp: true` on
 * the agent.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN         the MCP token
 *   LIBREDB_LIVE_MTCONNECT_HOST    the agent's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_MTCONNECT_PORT    the agent's port as Studio reaches it, 17322 from the host under compose
 *   LIBREDB_LIVE_MTCONNECT_SEED    the seed connection's id
 *
 * RUN, from packages/provider-mtconnect:
 *   bun run live:mcp-read
 *
 * It writes nothing to the agent: every request it sends is a GET, and every refusal it checks is Studio's, before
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
  servedEngine,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_MTCONNECT_HOST",
  "LIBREDB_LIVE_MTCONNECT_PORT",
  "LIBREDB_LIVE_MTCONNECT_SEED",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED = env.LIBREDB_LIVE_MTCONNECT_SEED;
/** The fixture's device and its adapter's host name (tests/fixtures/docker/init/devices.xml and agent.cfg). */
const DEVICE = "LIBREDB-LATHE-1722";
const ADAPTER_HOST = "mtconnect-adapter";

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, env.LIBREDB_LIVE_MCP_TOKEN]);
const check = outcomes.check.bind(outcomes);

/** Each read agent mode takes. */
const READS: readonly string[] = ["/probe", "/current", "/sample?count=5", "/assets", "/asset/TOOL-1722"];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string])[] = [
  ["a PUT", "PUT /probe"],
  ["a POST", "POST /LATHE?x=1"],
  ["/cancel", "/cancel/id=1"],
  ["a streaming key", "/sample?interval=1000"],
  ["two request lines", "/current\n/sample"],
];

/** The rows of an answer that must not be an error. */
function rowsOf(result: ToolResult): Record<string, unknown>[] {
  must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
  const content = result.structuredContent as { rows?: Record<string, unknown>[] };
  must(content?.rows !== undefined, `no structured rows: ${resultText(result).slice(0, 300)}`);
  return content.rows;
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`MTConnect live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (statement: string): Promise<ToolResult> => mcp.callTool(READ_TOOL, { connection_id: SEED, statement });

  /** The editor's view of the agent, through Studio's console route: the state the run must keep. */
  const EDITOR = {
    id: `live-mtconnect-mcp-${crypto.randomUUID().slice(0, 8)}`,
    name: "mtconnect live MCP check (state)",
    type: "mtconnect",
    host: env.LIBREDB_LIVE_MTCONNECT_HOST,
    port: Number(env.LIBREDB_LIVE_MTCONNECT_PORT),
  };
  const console_ = async (sql: string) =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: EDITOR, sql }),
    ).rows;
  const state = async (): Promise<string> =>
    JSON.stringify({ probe: await console_("/probe"), assets: await console_("/assets") });

  try {
    const before = await state();

    await check("the served engine matches the manifest", () =>
      servedEngine(studio, {
        id: ENGINE.id,
        objectKinds: ENGINE.objects.objectKinds.map((kind) => kind.id),
        monitoring: ENGINE.facets.monitoring,
      }),
    );
    await check(`tools/list offers ${READ_TOOL}, marked read-only`, async () => {
      const listed = (await mcp.request("tools/list")) as {
        tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
      };
      const tool = listed.tools.find((entry) => entry.name === READ_TOOL);
      must(tool !== undefined, `tools ${listed.tools.map((entry) => entry.name).join(", ")}`);
      must(tool.annotations?.readOnlyHint === true, `annotations ${JSON.stringify(tool.annotations)}`);
      return listed.tools.map((entry) => entry.name).join(", ");
    });
    await check(`list_connections names the seed with ${READ_TOOL} as its read_tool`, async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
      const entry = content.connections.find((connection) => connection.id === SEED);
      must(entry !== undefined, `no seed among ${content.connections.map((c) => c.id).join(", ")}`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      return `read_tool ${entry.read_tool}`;
    });

    for (const statement of READS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${statement} answers rows, and none names the adapter the agent reads`, async () => {
        const result = await read(statement);
        const rows = rowsOf(result);
        must(rows.length > 0, `${statement} answered no row`);
        const text = `${resultText(result)}${JSON.stringify(result.structuredContent)}`;
        must(!text.includes(ADAPTER_HOST), `the answer names ${ADAPTER_HOST}`);
        return `${rows.length} rows`;
      });
    }
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(statement));
        must(refusal.includes("Nothing was sent."), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    await check(`inspect_schema answers ${DEVICE}'s data items`, async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: SEED, schema: DEVICE });
      must(result.isError !== true, `inspect_schema was refused: ${resultText(result).slice(0, 300)}`);
      const text = JSON.stringify(result.structuredContent ?? resultText(result));
      must(text.includes("Xposition") && text.includes("sequence"), `the answer is ${text.slice(0, 300)}`);
      return "Xposition and its sequence column listed";
    });

    await check("the device model and the assets read the same after the run", async () => {
      const after = await state();
      must(after === before, "the agent's device model or assets changed during the run");
      return "unchanged";
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: EDITOR }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
