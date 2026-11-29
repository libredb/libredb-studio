/**
 * Live check of the agent's path to Sparkplug B through a built Studio's MCP endpoint, against the pinned broker and
 * the fixture's publisher: does the statement tool this package's manifest declares answer metadata only, name no id,
 * metric name or value, refuse what its closed table leaves out, and does `inspect_schema` list nothing?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests hold the read-only execute and the read-only tree over a scripted
 * broker. Only a running Studio says what its MCP tools answer when they reach the package through the host core, on
 * the read-only sessions Studio opens for them.
 *
 * WHAT IT CHECKS, in order, held to the frozen capture of tests/fixtures/sparkplug/mosquitto-2.0.22/mcp-boundary: the
 * served engine against the manifest; `tools/list` offers the manifest's statement tool; `list_connections` names the
 * seed connection with that tool as its `read_tool` and without its `database`; the window, group, edge node and device
 * reads each answer exactly the metadata-only columns the manifest states for them and carry the completeness
 * sentence; a group nobody publishes under answers `seen` false; each request outside the closed table is refused,
 * saying nothing was sent; `inspect_schema` answers an empty page, not an error, as the capture's `inspect` row
 * records; and no answer names one of the fixture's ids or metric names.
 *
 * Studio's MCP answers are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the fixture up as for ./sparkplug-live.ts, then a built Studio with local auth, MCP enabled and a seed file
 * holding the Sparkplug B connection with `mcp: true` and an empty Group, and an MCP token the operator minted.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL           Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL        the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD     the admin's password
 *   LIBREDB_LIVE_MCP_TOKEN          the MCP token
 *   LIBREDB_LIVE_SPARKPLUG_SEED_ID  the seed connection's id, such as seed:sparkplug
 *
 * RUN, from packages/provider-sparkplug:
 *   bun run live:mcp-read
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  "LIBREDB_LIVE_SPARKPLUG_SEED_ID",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED_ID = env.LIBREDB_LIVE_SPARKPLUG_SEED_ID;
/** The least `timeout_ms` the read tool takes: the window, the least dial and the handshake's allowance. */
const TIMEOUT_MS = ENGINE.statementLanguageData.agent.mcp.leastTimeout.ms;
/** The fixture's ids and metric names, none of which an answer may carry. */
const FIXTURE_NAMES = [
  "SekoyaPlant",
  "AnkaraPlant",
  "Line1",
  "Line2",
  "Line3",
  "Line4",
  "Mixer1",
  "Press01",
  "Temperature",
  "CycleCount",
  "BatchName",
];
const CAPTURE = JSON.parse(
  readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "fixtures",
      "sparkplug",
      "mosquitto-2.0.22",
      "mcp-boundary",
      "boundary.json",
    ),
    "utf8",
  ),
) as { readonly inspect: { readonly totalTables: number; readonly isError: boolean } };

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

/** Every answer of this run, searched for a leak at its end. */
const answers: string[] = [];

async function read(mcp: Mcp, statement: object | string): Promise<ToolResult> {
  const result = await mcp.callTool(READ_TOOL, {
    connection_id: SEED_ID,
    statement: typeof statement === "string" ? statement : JSON.stringify(statement),
    timeout_ms: TIMEOUT_MS,
  });
  answers.push(JSON.stringify(result));
  return result;
}

/** The columns and rows of an answer that must not be an error. */
function rowsOf(result: ToolResult): { columns: string[]; rows: Record<string, unknown>[] } {
  must(result.isError !== true, `the read was refused: ${resultText(result)}`);
  const content = result.structuredContent as { columns?: { name: string }[]; rows?: Record<string, unknown>[] };
  must(
    content?.columns !== undefined && content.rows !== undefined,
    `no structured columns and rows: ${resultText(result)}`,
  );
  return { columns: content.columns.map((column) => column.name), rows: content.rows };
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`Sparkplug B live MCP check of ${env.LIBREDB_LIVE_BASE_URL} on ${SEED_ID}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  await check("the served engine", () =>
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
  await check(
    `list_connections names ${SEED_ID} with ${READ_TOOL} as its read_tool, and withholds its database`,
    async () => {
      const result = await mcp.callTool("list_connections", {});
      const content = result.structuredContent as {
        connections: { id: string; read_tool: string | null; database?: unknown }[];
      };
      const entry = content.connections.find((connection) => connection.id === SEED_ID);
      must(entry !== undefined, `no ${SEED_ID} among ${content.connections.map((c) => c.id).join(", ")}`);
      must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
      must(entry.database === undefined, `the entry names its database: ${JSON.stringify(entry.database)}`);
      return `read_tool ${entry.read_tool}`;
    },
  );

  const metadataOnly = new Map(
    ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((c) => c.column)]),
  );
  const READS: ReadonlyArray<readonly [string, object]> = [
    ["window", { read: "window" }],
    ["group", { read: "group", group: "SekoyaPlant" }],
    ["edgeNode", { read: "edgeNode", group: "SekoyaPlant", edgeNode: "Line1" }],
    ["device", { read: "device", group: "SekoyaPlant", edgeNode: "Line1", device: "Press01" }],
  ];
  for (const [operation, statement] of READS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`the ${operation} read answers exactly the manifest's metadata-only columns`, async () => {
      const result = await read(mcp, statement);
      const { columns, rows } = rowsOf(result);
      const declared = metadataOnly.get(operation) ?? [];
      must(
        JSON.stringify(columns) === JSON.stringify(declared),
        `columns ${columns.join(", ")}, declared ${declared.join(", ")}`,
      );
      must(rows.length === 1, `${rows.length} rows`);
      if (operation !== "window")
        must(rows[0]?.seen === true, `the fixture's object was not seen: ${JSON.stringify(rows[0])}`);
      must(resultText(result).includes("may still exist"), "the answer carries no completeness sentence");
      return JSON.stringify(rows[0]);
    });
  }
  await check("a group nobody publishes under answers seen false", async () => {
    const { rows } = rowsOf(
      await read(mcp, { read: "group", group: `NoSuchPlant-${crypto.randomUUID().slice(0, 8)}` }),
    );
    must(rows[0]?.seen === false, `the row is ${JSON.stringify(rows[0])}`);
    return JSON.stringify(rows[0]);
  });
  const REFUSED: ReadonlyArray<readonly [string, object | string]> = [
    ["a wildcard", { read: "group", group: "+" }],
    ["a group named STATE", { read: "group", group: "STATE" }],
    ["a command", { read: "NCMD", group: "SekoyaPlant", edgeNode: "Line1" }],
    ["a topic of the model's own", { read: "window", topic: "$sparkplug/certificates/#" }],
    ["text that is not one object", "SUBSCRIBE spBv1.0/#"],
  ];
  for (const [label, statement] of REFUSED) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`${label} is refused, saying nothing was sent`, async () => {
      const refusal = refusalOf(await read(mcp, statement));
      must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
      return refusal.slice(0, 120);
    });
  }
  await check("inspect_schema answers an empty page, not an error, as the capture records", async () => {
    const result = await mcp.callTool("inspect_schema", { connection_id: SEED_ID });
    answers.push(JSON.stringify(result));
    const page = result.structuredContent as { total_tables?: number } | undefined;
    const inspected = { totalTables: page?.total_tables ?? null, isError: result.isError === true };
    must(
      JSON.stringify(inspected) === JSON.stringify(CAPTURE.inspect),
      `inspect_schema answered ${JSON.stringify(inspected)}, the capture ${JSON.stringify(CAPTURE.inspect)}`,
    );
    return JSON.stringify(inspected);
  });
  await check("no answer names one of the fixture's ids or metric names", () => {
    const all = answers.join("\n");
    for (const name of FIXTURE_NAMES) must(!all.includes(name), `an answer names ${name}`);
    return `${answers.length} answers searched`;
  });
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
