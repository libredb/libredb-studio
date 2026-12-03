/**
 * Live check of the agent's path to OPC UA through a built Studio's MCP endpoint, against the pinned OPC PLC fixture
 * (tests/fixtures/docker): does `run_opcua_read` read beneath the seed's read roots alone, answer every node id outside
 * them exactly as one the server does not hold, and refuse every form outside its three reads before anything is sent?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay captures through the record; only a running Studio says what
 * its MCP tools answer when they reach the package through the host core. It replaces Studio's legacy
 * tests/live/opcua-mcp-boundary.ts, which drove the legacy provider and the MCP tool's handler; this one knows Studio
 * only by its endpoint, so every refusal it sees is the one an MCP client meets. The legacy script's identities (a user
 * and an administrator added to the fixture), its raw Write and its cancellation timings need fixtures a black box
 * cannot make, so they are not carried; tests/fixtures/opcua/2.15.10/README.md says what they recorded.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool,
 * marked read-only; `list_connections` names the seed with it as its `read_tool`; a browse of `i=85` lists the read
 * roots; a value read, a history read and a browse beneath the roots each answer rows; a node id outside the roots
 * answers exactly as a node id the server does not hold; a write, a method call, a subscription, an index range and
 * two reads in one request are each refused, saying nothing was sent.
 *
 * Studio's MCP answers are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the fixture up, as for ./opcua-live.ts; then a built Studio with local auth, MCP enabled, an MCP token the
 * operator minted in the browser, and a seed file holding one OPC UA connection with `mcp: true` on the fixture, its
 * read roots the ones the frozen MCP boundary capture names: `nsu=http://microsoft.com/Opc/OpcPlc/;s=Telemetry`,
 * `nsu=http://microsoft.com/Opc/OpcPlc/ReferenceTest;s=DataAccess` and `i=2256`.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN         the MCP token
 *   LIBREDB_LIVE_OPCUA_SEED        the seed connection's id
 *
 * RUN, from packages/provider-opcua:
 *   bun run live:mcp-read
 *
 * It writes nothing to the server: every request it sends is a read, and every refusal it checks is made before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import { randomUUID } from "node:crypto";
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
  "LIBREDB_LIVE_OPCUA_SEED",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED = env.LIBREDB_LIVE_OPCUA_SEED;
/** The server's status, one of the seed's read roots. */
const SERVER_STATUS = "i=2256";
/** The fixture's historized node, beneath the Telemetry root. */
const HISTORIZED = "ns=3;s=HistorianInt32";
/** The Server object, outside every root the seed declares. */
const OUTSIDE = "i=2253";

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, env.LIBREDB_LIVE_MCP_TOKEN]);
const check = outcomes.check.bind(outcomes);

/** Each read agent mode takes beneath the roots, with what it is. */
const READS: readonly (readonly [string, object])[] = [
  ["a value read", { read: [SERVER_STATUS] }],
  ["a history read", { history: HISTORIZED, limit: 5 }],
  ["a browse", { browse: SERVER_STATUS }],
];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, object])[] = [
  ["a write", { write: SERVER_STATUS, value: 1 }],
  ["a method call", { call: "i=11492", inputs: [] }],
  ["a subscription", { subscribe: [SERVER_STATUS] }],
  ["an index range", { read: [SERVER_STATUS], indexRange: "0:1" }],
  ["two reads in one request", { read: [SERVER_STATUS], history: HISTORIZED }],
];

interface Answer {
  readonly rows: Record<string, unknown>[];
  readonly notes: readonly string[];
}

/** The rows and notes of an answer that must not be an error. */
function answerOf(result: ToolResult): Answer {
  must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
  const content = result.structuredContent as { rows?: Record<string, unknown>[]; notes?: string[] };
  must(content?.rows !== undefined, `no structured rows: ${resultText(result).slice(0, 300)}`);
  return { rows: content.rows, notes: content.notes ?? [] };
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`OPC UA live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (request: object): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: SEED, statement: JSON.stringify(request) });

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

  await check("a browse of i=85 lists the read roots, and says they are the operator's", async () => {
    const { rows, notes } = answerOf(await read({ browse: "i=85" }));
    must(rows.length > 0, "the browse answered no root");
    must(
      notes.some((note) => note.startsWith("These are this connection's read roots")),
      `the notes are ${JSON.stringify(notes).slice(0, 300)}`,
    );
    return `${rows.length} roots`;
  });
  for (const [label, request] of READS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`${label} beneath the roots answers rows`, async () => {
      const { rows } = answerOf(await read(request));
      must(rows.length > 0, `${JSON.stringify(request)} answered no row`);
      return `${rows.length} rows`;
    });
  }
  await check("a node id outside the roots answers exactly as one the server does not hold", async () => {
    const outside = answerOf(await read({ read: [OUTSIDE] })).rows;
    const missing = `ns=3;s=NoSuchNode-${randomUUID()}`;
    const twin = answerOf(await read({ read: [missing] })).rows;
    must(outside.length === 1 && outside[0]?.statusCode === "BadNodeIdUnknown", `${JSON.stringify(outside)}`);
    const shape = (row: Record<string, unknown> | undefined) => JSON.stringify({ ...row, nodeId: undefined });
    must(shape(outside[0]) === shape(twin[0]), `outside ${shape(outside[0])}, missing ${shape(twin[0])}`);
    return "BadNodeIdUnknown, alike";
  });
  for (const [label, request] of REFUSED) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`${label} is refused, saying nothing was sent`, async () => {
      const refusal = refusalOf(await read(request));
      must(refusal.includes("Nothing was sent."), `the refusal says: ${refusal.slice(0, 300)}`);
      return refusal.slice(0, 120);
    });
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
