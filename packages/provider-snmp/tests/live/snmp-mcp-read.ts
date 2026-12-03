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
 * answer rows; a walk of the SNMP modules answers the rows outside the withheld modules, none inside them, and a note
 * naming each one it stepped over on its way to the subtree's end; a get inside a withheld subtree answers a withheld
 * row with no value; a set, a trap, a Net-SNMP tool line and a walk inside a withheld subtree are each refused, saying
 * nothing was sent; `inspect_schema`, read page by page, lists the bundled catalog's tables, none inside a withheld
 * subtree; the agent's name, location and playpen values read the same after the run as before it.
 *
 * WHY THE STEP-OVER IS READ UNDER THE SNMP MODULES, NOT THE HOST GROUP. On this fixture a walk of the host group
 * (1.3.6.1.2.1.25) reads past the 1,000 rows the server reads for one agent call, so it is refused whole, never cut,
 * and no subtree of it crosses the running processes; measured on 3 December 2026 against Studio built from both the
 * legacy provider and this package. The SNMP modules (1.3.6.1.6.3) answer eight rows, and the agent holds instances
 * raw in three withheld modules there, so the walk steps over all three within the budget. A step-over with rows on
 * both sides is held with a fake agent by tests/unit/agent-read.test.ts.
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
/** The running processes, which agent mode withholds. */
const PROCESSES = "1.3.6.1.2.1.25.4";
/** The SNMP modules, a walk of which steps over the withheld modules below, within the row budget on this fixture. */
const SNMP_MODULES = "1.3.6.1.6.3";
/** The withheld modules under SNMP_MODULES the fixture holds instances in, read raw: the walk must step over each. */
const STEPPED_OVER = [
  "SNMP-TARGET-MIB (1.3.6.1.6.3.12)",
  "SNMP-USER-BASED-SM-MIB (1.3.6.1.6.3.15)",
  "SNMP-VIEW-BASED-ACM-MIB (1.3.6.1.6.3.16)",
];
/** The roots of every module withheld under SNMP_MODULES. */
const WITHHELD_UNDER_MODULES = ["12", "13", "14", "15", "16", "18"].map((arc) => `${SNMP_MODULES}.${arc}`);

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

const insideWithheldModule = (row: Record<string, unknown>): boolean =>
  WITHHELD_UNDER_MODULES.some((root) => String(row.object) === root || String(row.object).startsWith(`${root}.`));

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
    await check("a walk of the SNMP modules steps over each withheld module and says why", async () => {
      const { rows, notes } = answerOf(await read(`walk ${SNMP_MODULES}`));
      must(rows.length > 0, "the walk answered no row");
      must(!rows.some(insideWithheldModule), "the walk answered a row inside a withheld module");
      const missing = STEPPED_OVER.filter(
        (module) => !notes.some((note) => note.startsWith(`${module} is withheld from agent mode`)),
      );
      must(missing.length === 0, `no note names ${missing.join(", ")}: ${JSON.stringify(notes).slice(0, 300)}`);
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
      // The tool answers the catalog in pages bounded by size, so every page is read before anything is asserted.
      const names: string[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        // oxlint-disable-next-line no-await-in-loop -- each page names the offset of the next
        const result = await mcp.callTool("inspect_schema", { connection_id: SEED, offset });
        must(result.isError !== true, `inspect_schema was refused: ${resultText(result).slice(0, 300)}`);
        const page = result.structuredContent as { tables?: { name: string }[]; next_offset?: number | null };
        must(page?.tables !== undefined, `no structured tables: ${resultText(result).slice(0, 300)}`);
        names.push(...page.tables.map((table) => table.name));
        offset = page.next_offset ?? null;
      }
      must(names.includes("ifTable") && names.includes("hrSWRunPerfTable"), `the catalog lists ${names.join(", ")}`);
      must(!names.includes("hrSWRunTable"), "the catalog lists hrSWRunTable, which agent mode withholds");
      return `${names.length} entries; ifTable and hrSWRunPerfTable listed, hrSWRunTable not`;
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
