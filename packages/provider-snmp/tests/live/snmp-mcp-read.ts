/**
 * Live check of the agent's path to SNMP through a built Studio's MCP endpoint, against the fixture agent
 * (tests/fixtures/docker, Net-SNMP 5.9.4): does `run_snmp_read` read with the agent's closed client of Get, GetNext and
 * GetBulk, step over and withhold every subtree agent mode withholds, refuse every form outside the four reads before
 * anything is sent, and leave the agent as it found it?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay captures through the record; only a running Studio says what
 * its MCP tools answer when they reach the package through the host core. It replaces Studio's legacy
 * tests/live/snmp-mcp-boundary.ts, which drove the legacy provider and the MCP tool's handler; this one knows Studio
 * only by its endpoint, so every refusal it sees is the one an MCP client meets. The legacy script's planted-marker
 * agent (five communities, markers in a process's arguments, an SNMPv3 user's keys, notification targets and the
 * extend, exec and procfix directives) and its raw Set need fixtures a black box cannot make, so they are not carried;
 * tests/fixtures/5.9.4/README.md says what they recorded.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool,
 * marked read-only; `list_connections` names the seed with it as its `read_tool`; a get, a next, a walk and a table each
 * answer rows; a walk of the host group answers rows on both sides of the running processes, none inside them, and a
 * note naming them; a get inside a withheld subtree answers a withheld row with no value; a set, a trap, a Net-SNMP tool
 * line and a walk inside a withheld subtree are each refused, saying nothing was sent; `inspect_schema` lists the
 * bundled catalog's tables, none inside a withheld subtree; the agent's name, location and playpen values read the same
 * after the run as before it.
 *
 * Studio's MCP answers and routes are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the fixture up, as for ./snmp-live.ts; then a built Studio with local auth, MCP enabled, an MCP token the
 * operator minted in the browser, and a seed file holding one SNMP connection with `mcp: true` on the agent, its
 * community the fixture's own.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL          Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL       Studio's admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD    Studio's admin's password
 *   LIBREDB_LIVE_MCP_TOKEN         the MCP token
 *   LIBREDB_LIVE_SNMP_HOST         the agent's host as Studio reaches it, such as 127.0.0.1
 *   LIBREDB_LIVE_SNMP_PORT         the agent's UDP port as Studio reaches it, 1161 from the host under compose
 *   LIBREDB_LIVE_SNMP_SEED         the seed connection's id
 *
 * RUN, from packages/provider-snmp:
 *   bun run live:mcp-read
 *
 * It writes nothing to the agent: every statement it sends is a read, and every refusal it checks is made before
 * anything is sent. The test runner never collects it: it excludes every `live` directory of a test root by name, and
 * the file is no `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import { fixtureCommunity } from "../fixtures/identity";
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
  "LIBREDB_LIVE_SNMP_HOST",
  "LIBREDB_LIVE_SNMP_PORT",
  "LIBREDB_LIVE_SNMP_SEED",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED = env.LIBREDB_LIVE_SNMP_SEED;
const COMMUNITY = fixtureCommunity();
/** The fixture's playpen subtree (tests/fixtures/docker/README.md, playpen.sh). */
const PLAYPEN = "1.3.6.1.4.1.8072.9999.9999";
/** The running processes, which agent mode withholds and a walk of the host group steps over. */
const PROCESSES = "1.3.6.1.2.1.25.4";
const PROCESSES_MODULE = "HOST-RESOURCES-MIB::hrSWRun";

const outcomes = new Outcomes([env.LIBREDB_LIVE_ADMIN_PASSWORD, env.LIBREDB_LIVE_MCP_TOKEN, COMMUNITY]);
const check = outcomes.check.bind(outcomes);

/** Each read agent mode takes, with what it is. */
const READS: readonly (readonly [string, string])[] = [
  ["a get", "get sysName.0 sysLocation.0"],
  ["a next", `next ${PLAYPEN}`],
  ["a walk", `walk ${PLAYPEN}`],
  ["a table", `table ${PLAYPEN}.10.1`],
];

/** Each request agent mode refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string])[] = [
  ["a set", "set sysName.0 s changed"],
  ["a trap", "trap 1.3.6.1.6.3.1.1.5.1"],
  ["a Net-SNMP tool line", "snmpget -v2c -c x 127.0.0.1 1.3.6.1.2.1.1.5.0"],
  ["a walk inside a withheld subtree", `walk ${PROCESSES}.2`],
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

const insideProcesses = (row: Record<string, unknown>): boolean =>
  String(row.object) === PROCESSES || String(row.object).startsWith(`${PROCESSES}.`);

async function main(): Promise<void> {
  console.log(`SNMP live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (statement: string): Promise<ToolResult> => mcp.callTool(READ_TOOL, { connection_id: SEED, statement });

  /** The editor's view of the agent, through Studio's console route: the state the run must keep. */
  const EDITOR = {
    id: `live-snmp-mcp-${crypto.randomUUID().slice(0, 8)}`,
    name: "snmp live MCP check (state)",
    type: "snmp",
    host: env.LIBREDB_LIVE_SNMP_HOST,
    port: Number(env.LIBREDB_LIVE_SNMP_PORT),
    password: COMMUNITY,
  };
  const console_ = async (sql: string) =>
    answered<{ rows: Record<string, unknown>[] }>(
      "POST /api/db/query",
      await studio.post("/api/db/query", { connection: EDITOR, sql }),
    ).rows;
  const state = async (): Promise<string> =>
    JSON.stringify({
      name: await console_("get sysName.0"),
      location: await console_("get sysLocation.0"),
      playpen: await console_(`walk ${PLAYPEN}`),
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

    for (const [label, statement] of READS) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} answers rows`, async () => {
        const { rows } = answerOf(await read(statement));
        must(rows.length > 0, `${statement} answered no row`);
        return `${rows.length} rows`;
      });
    }
    await check("a walk of the host group steps over the running processes and says why", async () => {
      const { rows, notes } = answerOf(await read("walk 1.3.6.1.2.1.25"));
      must(rows.length > 0, "the walk answered no row");
      must(!rows.some(insideProcesses), "the walk answered a row inside the running processes");
      must(
        rows.some((row) => String(row.object) < PROCESSES) && rows.some((row) => String(row.object) > PROCESSES),
        "the walk answered no row on one side of the running processes",
      );
      must(
        notes.some((note) => note.startsWith(`${PROCESSES_MODULE} (${PROCESSES}) is withheld from agent mode`)),
        `the notes are ${JSON.stringify(notes).slice(0, 300)}`,
      );
      return `${rows.length} rows, ${notes.length} notes`;
    });
    await check("a get inside a withheld subtree answers it withheld, with no value", async () => {
      const { rows } = answerOf(await read(`get ${PROCESSES}.2.1.2.1`));
      must(
        rows.length === 1 && rows[0]?.type === "withheld" && rows[0]?.value === null && rows[0]?.object === PROCESSES,
        `the rows are ${JSON.stringify(rows).slice(0, 300)}`,
      );
      return "one withheld row naming the subtree's root";
    });
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(statement));
        must(refusal.includes("Nothing was sent."), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    await check("inspect_schema lists the bundled catalog's tables, none inside a withheld subtree", async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: SEED });
      must(result.isError !== true, `inspect_schema was refused: ${resultText(result).slice(0, 300)}`);
      const text = JSON.stringify(result.structuredContent ?? resultText(result));
      must(text.includes("ifTable") && text.includes("hrSWRunPerfTable"), `the answer is ${text.slice(0, 300)}`);
      must(!text.includes('"hrSWRunTable"'), "the answer lists hrSWRunTable, which agent mode withholds");
      return "ifTable and hrSWRunPerfTable listed, hrSWRunTable not";
    });

    await check("the agent's name, location and playpen values read the same after the run", async () => {
      const after = await state();
      must(after === before, "the agent's name, location or playpen values changed during the run");
      return "unchanged";
    });
  } finally {
    answered("POST /api/db/disconnect", await studio.post("/api/db/disconnect", { connection: EDITOR }));
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
