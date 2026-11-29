/**
 * Live check of the agent's path to MQTT through a built Studio's MCP endpoint, by hand against a live broker: does
 * the statement tool this package's manifest declares answer metadata only, withhold every topic name and payload,
 * refuse what its closed table leaves out, and leave the broker's retained set exactly as it was found?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests hold the read-only execute over a scripted broker. Only a running
 * Studio says what its MCP tools answer when they reach the package through the host core, and only the broker says
 * whether a call changed anything.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's statement tool;
 * `list_connections` names the seed connection with that tool as its `read_tool`; the retained set the run seeds; the
 * window read and a topic read each answer exactly the metadata-only columns the manifest states for them, carry the
 * completeness sentence, and name no seeded topic or payload; a topic nobody published to answers `seen` false; each
 * request outside the closed table is refused in the agent's sentence, saying nothing was sent; `inspect_schema`
 * refuses the connection; and the retained set again, which must equal the first.
 *
 * Studio's MCP answers are a black box here: what they look like is written in ./live-support.ts.
 *
 * HAND SETUP: a Mosquitto 2.1.2 as for ./mqtt-read-only.ts, then a built Studio started by the operator on the host,
 * with local auth, MCP enabled and a seed file holding the MQTT connection with `mcp: true` and a login that may read
 * every topic, and an MCP token the operator minted in the browser.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL         Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL      the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD   the admin's password
 *   LIBREDB_LIVE_MCP_TOKEN        the MCP token
 *   LIBREDB_LIVE_MQTT_SEED_ID     the seed connection's id, such as seed:mqtt
 *   LIBREDB_LIVE_MQTT_CONTAINER   the broker's container, whose `mosquitto_pub` and `mosquitto_sub` seed and read it
 *   LIBREDB_LIVE_MQTT_USER        a user that may read and write every topic, for the seeding alone
 *   LIBREDB_LIVE_MQTT_PASSWORD    that user's password
 *
 * RUN, from packages/provider-mqtt:
 *   bun run live:mcp-read
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  Mcp,
  mosquittoTimedRead,
  mosquittoTool,
  must,
  Outcomes,
  requireEnvironment,
  resultText,
  servedEngine,
  sortedLines,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_MQTT_SEED_ID",
  "LIBREDB_LIVE_MQTT_CONTAINER",
  "LIBREDB_LIVE_MQTT_USER",
  "LIBREDB_LIVE_MQTT_PASSWORD",
]);

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED_ID = env.LIBREDB_LIVE_MQTT_SEED_ID;
/** The run's own topics, under a prefix of its own, with payloads no answer's figures or sentences can spell. */
const RUN = `live-${crypto.randomUUID().slice(0, 8)}`;
const SEEDED: Readonly<Record<string, string>> = {
  [`${RUN}/homes/door`]: `OPEN-${crypto.randomUUID()}`,
  [`${RUN}/people/heart-rate`]: `BEAT-${crypto.randomUUID()}`,
};
/** The least `timeout_ms` the read tool takes: the window, the least dial and the handshake's allowance. */
const TIMEOUT_MS = 5_000;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);

const client = (name: string, ...args: string[]) =>
  mosquittoTool(
    env.LIBREDB_LIVE_MQTT_CONTAINER,
    name,
    "-u",
    env.LIBREDB_LIVE_MQTT_USER,
    "-P",
    env.LIBREDB_LIVE_MQTT_PASSWORD,
    ...args,
  );
const retainedSet = () =>
  sortedLines(
    mosquittoTimedRead(
      env.LIBREDB_LIVE_MQTT_CONTAINER,
      "-u",
      env.LIBREDB_LIVE_MQTT_USER,
      "-P",
      env.LIBREDB_LIVE_MQTT_PASSWORD,
      "-t",
      `${RUN}/#`,
      "-v",
      "--retained-only",
      "-W",
      "2",
    ),
  );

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
  console.log(`MQTT live MCP check of ${env.LIBREDB_LIVE_BASE_URL} on ${SEED_ID}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  await check("the served engine", () =>
    servedEngine(studio, {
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
  await check(`list_connections names ${SEED_ID} with ${READ_TOOL} as its read_tool`, async () => {
    const result = await mcp.callTool("list_connections", {});
    const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
    const entry = content.connections.find((connection) => connection.id === SEED_ID);
    must(entry !== undefined, `no ${SEED_ID} among ${content.connections.map((c) => c.id).join(", ")}`);
    must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
    return `read_tool ${entry.read_tool}`;
  });

  for (const [topic, payload] of Object.entries(SEEDED)) client("mosquitto_pub", "-r", "-t", topic, "-m", payload);
  const before = retainedSet();
  try {
    const metadataOnly = new Map(
      ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((c) => c.column)]),
    );
    const topic = Object.keys(SEEDED)[0] as string;
    const READS: ReadonlyArray<readonly [string, object]> = [
      ["window", { read: "window" }],
      ["topic", { read: "topic", topic }],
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
        must(resultText(result).includes("may still exist"), "the answer carries no completeness sentence");
        return JSON.stringify(rows[0]);
      });
    }
    await check("a topic the run never published to answers seen false", async () => {
      const { rows } = rowsOf(await read(mcp, { read: "topic", topic: `${RUN}/never/published` }));
      must(rows[0]?.seen === false, `the row is ${JSON.stringify(rows[0])}`);
      return JSON.stringify(rows[0]);
    });
    const REFUSED: ReadonlyArray<readonly [string, object | string]> = [
      ["a publish", { read: "publish", topic }],
      ["a wildcard", { read: "topic", topic: `${RUN}/+/door` }],
      ["a $SYS topic", { read: "topic", topic: "$SYS/broker/clients/connected" }],
      ["a will", { read: "window", will: { topic } }],
      ["text that is not one object", "SUBSCRIBE #"],
    ];
    for (const [label, statement] of REFUSED) {
      // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
      await check(`${label} is refused, saying nothing was sent`, async () => {
        const refusal = refusalOf(await read(mcp, statement));
        must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
        return refusal.slice(0, 120);
      });
    }
    await check("inspect_schema refuses the connection, since topic names are withheld", async () => {
      const result = await mcp.callTool("inspect_schema", { connection_id: SEED_ID });
      answers.push(JSON.stringify(result));
      return refusalOf(result).slice(0, 160);
    });
    await check("no answer names a seeded topic or holds a seeded payload", () => {
      const all = answers.join("\n");
      for (const [seeded, payload] of Object.entries(SEEDED)) {
        must(!all.includes(seeded.slice(RUN.length + 1)), `an answer names ${seeded}`);
        must(!all.includes(payload), "an answer holds a seeded payload");
      }
      return `${answers.length} answers searched`;
    });
  } finally {
    await check("the broker's retained set is as the run found it", () => {
      const after = retainedSet();
      must(
        JSON.stringify(after) === JSON.stringify(before),
        `before ${before.join(" | ")}, after ${after.join(" | ")}`,
      );
      return `${after.length} retained topics, unchanged`;
    });
    for (const seeded of Object.keys(SEEDED)) client("mosquitto_pub", "-r", "-t", seeded, "-n");
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
