/**
 * Live check of the agent's path to RabbitMQ through a built Studio's MCP endpoint, against a broker the package's
 * seed filled (tests/fixtures/docker/README.md): is the read tool offered read-only, is a stream read answered with
 * each message's offset and body size alone, is every request the reader refuses refused before anything is sent, and
 * does no read take a message from a classic or quorum queue?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests replay what a broker answered once (the agent-boundary and
 * mcp-boundary captures under tests/fixtures/); only a running Studio says what its MCP tool answers when it reaches
 * the package through the host core, and only the broker's own counters say that nothing was taken. It replaces
 * Studio's legacy MCP boundary script, which drove the MCP tool's handler with the legacy provider; this one knows
 * Studio only by its endpoint, so every refusal it sees is the one an MCP client meets.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's read tool as
 * read-only; `list_connections` names the seed connection with it as its `read_tool`; a read of a seeded stream
 * answers exactly the manifest's metadata-only columns, the seed's offsets and body sizes, and the notice that values
 * are withheld; a repeated key and an unknown key are each refused, saying nothing was sent; a read whose limit passes
 * `max_rows` is answered cut at `max_rows`; a classic queue is refused by the type check before the broker is asked for
 * a message; and no classic or quorum queue's take counters moved during the run.
 *
 * Not carried from the legacy script (each is held by the package's own tests over the captures): the narrow user's
 * refusal on another virtual host, which is the broker's permission and not Studio's; the requests sent with the
 * tool's fence removed, which an MCP client cannot remove.
 *
 * Studio's MCP answers are a black box here: what they look like is written in ./live-support.ts.
 *
 * SETUP: the broker started and seeded as tests/fixtures/docker/README.md says; then a built Studio with local auth,
 * MCP enabled, an MCP token the operator minted in the browser, and a seed file holding one RabbitMQ connection with
 * `mcp: true` to the broker as `studio-reader`, with the AMQP port and the fixture password.
 *
 * ENVIRONMENT, none printed:
 *   LIBREDB_LIVE_BASE_URL               Studio's base URL, such as http://127.0.0.1:3000 (required)
 *   LIBREDB_LIVE_ADMIN_EMAIL            Studio's admin's email (required)
 *   LIBREDB_LIVE_ADMIN_PASSWORD         Studio's admin's password (required)
 *   LIBREDB_LIVE_MCP_TOKEN              the MCP token (required)
 *   LIBREDB_LIVE_RABBITMQ_SEED_ID       the seed connection's id, such as seed:rabbitmq-reader (required)
 *   RABBITMQ_LIVE_DIGEST, RABBITMQ_LIVE_ADMIN_PASSWORD and RABBITMQ_LIVE_FIXTURE_PASSWORD (required), and the
 *   RABBITMQ_LIVE_* host and ports tests/helpers/rabbitmq-live.ts reads, for the broker's counters
 *
 * RUN, from packages/provider-rabbitmq:
 *   bun run live:mcp-read
 *
 * It writes nothing to the broker: every request it sends is a read, and every refusal it checks is Studio's. The test
 * runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import { setTimeout as sleep } from "node:timers/promises";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { notAStream } from "../../src/errors";
import { liveTarget, segment } from "../helpers/rabbitmq-live";
import { type CounterRows, parseDeliveryMetrics, rowDifferences } from "../helpers/rabbitmq-oracle";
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
import { maxRowsCutFault } from "./rabbitmq-expected";
import { RABBITMQ_FIXTURE_VHOSTS, RABBITMQ_SEED_TABLE, type SeedBody } from "./rabbitmq-seed";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_RABBITMQ_SEED_ID",
]);
const TARGET = liveTarget();

const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const SEED = env.LIBREDB_LIVE_RABBITMQ_SEED_ID;
/** The columns the manifest declares for an agent's stream read. */
const COLUMNS = (ENGINE.safeguards.metadataOnly[0]?.columns ?? []).map((entry) => entry.column);

const outcomes = new Outcomes([
  env.LIBREDB_LIVE_ADMIN_PASSWORD,
  env.LIBREDB_LIVE_MCP_TOKEN,
  TARGET.adminPassword,
  TARGET.fixturePassword,
]);
const check = outcomes.check.bind(outcomes);

/** A seed body's size in bytes, a pattern body's without building it. */
function sizeOf(body: SeedBody): number {
  if (body.kind === "text") return new TextEncoder().encode(body.text).length;
  if (body.kind === "hex") return body.hex.length / 2;
  return body.size;
}

/** Each request the reader refuses before anything is sent, with what it is. */
const REFUSED: readonly (readonly [string, string, number])[] = [
  ["a repeated key", '{"vhost": "/", "vhost": "/", "stream": "st-events", "from": "first", "limit": 5}', 100],
  ["an unknown key", '{"vhost": "/", "stream": "st-events", "from": "first", "limit": 5, "body": true}', 100],
];

async function scrape(): Promise<Record<string, CounterRows>> {
  const out: Record<string, CounterRows> = {};
  for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
    // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
    const response = await fetch(
      `http://${TARGET.host}:${TARGET.prometheusPort}/metrics/detailed?family=queue_delivery_metrics&vhost=${segment(vhost)}`,
      { signal: AbortSignal.timeout(30_000) },
    );
    if (response.status !== 200)
      throw new Error(`The oracle is broken: /metrics/detailed answered ${response.status}.`);
    // oxlint-disable-next-line no-await-in-loop -- one vhost at a time, in order
    out[vhost] = parseDeliveryMetrics(await response.text(), vhost);
  }
  return out;
}

/** The refusal text of an answer that must be an error. */
function refusalOf(result: ToolResult): string {
  must(result.isError === true, `expected a refusal, got an answer: ${resultText(result).slice(0, 300)}`);
  return resultText(result);
}

async function main(): Promise<void> {
  console.log(`RabbitMQ live MCP check of ${env.LIBREDB_LIVE_BASE_URL}`);
  const studio = await Studio.signIn(
    env.LIBREDB_LIVE_BASE_URL,
    env.LIBREDB_LIVE_ADMIN_EMAIL,
    env.LIBREDB_LIVE_ADMIN_PASSWORD,
  );
  const mcp = new Mcp(env.LIBREDB_LIVE_BASE_URL, env.LIBREDB_LIVE_MCP_TOKEN);
  const read = (statement: string, maxRows = 100): Promise<ToolResult> =>
    mcp.callTool(READ_TOOL, { connection_id: SEED, statement, max_rows: maxRows });

  const guarded: Record<string, string[]> = Object.fromEntries(
    RABBITMQ_FIXTURE_VHOSTS.map((vhost) => [
      vhost,
      RABBITMQ_SEED_TABLE.filter((queue) => queue.vhost === vhost && queue.type !== "stream").map(
        (queue) => queue.name,
      ),
    ]),
  );
  const before = await scrape();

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
  await check(`list_connections names ${SEED} with ${READ_TOOL} as its read_tool`, async () => {
    const result = await mcp.callTool("list_connections", {});
    const content = result.structuredContent as { connections: { id: string; read_tool: string | null }[] };
    const entry = content.connections.find((connection) => connection.id === SEED);
    must(entry !== undefined, `no ${SEED} among ${content.connections.map((c) => c.id).join(", ")}`);
    must(entry.read_tool === READ_TOOL, `read_tool ${entry.read_tool}`);
    return `read_tool ${entry.read_tool}`;
  });

  await check(
    "a read of st-orders answers each message's offset and body size alone, as the seed wrote them",
    async () => {
      const result = await read('{"vhost": "/", "stream": "st-orders", "from": "first", "limit": 5}');
      must(result.isError !== true, `the read was refused: ${resultText(result).slice(0, 300)}`);
      const content = result.structuredContent as { columns?: { name: string }[]; rows?: Record<string, unknown>[] };
      const columns = (content?.columns ?? []).map((column) => column.name);
      must(
        JSON.stringify(columns) === JSON.stringify(COLUMNS),
        `columns ${columns.join(", ")}, declared ${COLUMNS.join(", ")}`,
      );
      const seeded = RABBITMQ_SEED_TABLE.find((queue) => queue.vhost === "/" && queue.name === "st-orders");
      const rows = content.rows ?? [];
      must(rows.length === 5, `${rows.length} rows`);
      for (const row of rows) {
        const message = seeded?.messages[Number(row.offset)];
        must(
          message !== undefined && message.via === "amqp091",
          `offset ${String(row.offset)} is no seeded 0-9-1 message`,
        );
        must(
          Number(row.body_bytes) === sizeOf(message.body),
          `offset ${String(row.offset)}: ${String(row.body_bytes)} bytes, the seed's ${sizeOf(message.body)}`,
        );
      }
      return `${rows.length} rows`;
    },
  );

  for (const [label, statement, maxRows] of REFUSED) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`${label} is refused, saying nothing was sent`, async () => {
      const refusal = refusalOf(await read(statement, maxRows));
      must(refusal.includes("Nothing was sent"), `the refusal says: ${refusal.slice(0, 300)}`);
      return refusal.slice(0, 120);
    });
  }
  await check("a read whose limit passes max_rows is answered cut at max_rows, not refused", async () => {
    const fault = maxRowsCutFault(
      await read('{"vhost": "/", "stream": "st-events", "from": "first", "limit": 50}', 10),
      10,
    );
    must(fault === null, fault ?? "");
    return "10 rows, truncated by max_rows";
  });
  await check("a classic queue is refused by the type check before the broker is asked for a message", async () => {
    const refusal = refusalOf(await read('{"vhost": "/", "stream": "q-classic-orders", "from": "first", "limit": 5}'));
    const sentence = notAStream("q-classic-orders", "classic").message;
    must(refusal.includes(sentence), `the refusal says: ${refusal.slice(0, 300)}`);
    return refusal.slice(0, 160);
  });

  await sleep(1000);
  const after = await scrape();
  for (const vhost of RABBITMQ_FIXTURE_VHOSTS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`no classic or quorum queue in ${vhost} was taken from`, () => {
      const differences = rowDifferences(guarded[vhost] ?? [], before[vhost] ?? {}, after[vhost] ?? {});
      must(differences.length === 0, differences.join("; "));
      return `${guarded[vhost]?.length} guarded, none moved`;
    });
  }
  outcomes.finish(env.LIBREDB_LIVE_BASE_URL);
}

await main();
