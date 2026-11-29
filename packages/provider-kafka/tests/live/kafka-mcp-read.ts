/**
 * Live check of the agent's path to Kafka through a built Studio's MCP endpoint, by hand against a live broker: does
 * the statement tool this package's manifest declares answer metadata only, withhold what agent mode withholds, refuse
 * what its closed table leaves out, and leave the broker exactly as it was found?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests hold the read-only execute and the agent-mode tree over the
 * recorded library. Only a running Studio says what its MCP tools answer when they reach the package through the host
 * core, and only the broker says whether a call changed anything.
 *
 * WHAT IT CHECKS, in order: the served engine against the manifest; `tools/list` offers the manifest's statement tool;
 * `list_connections` names the seed connection with that tool as its `read_tool`; the platform topics `_schemas` and
 * `connect-configs` exist on the broker (the hand step below); the snapshot; each of the four reads answers with
 * exactly the metadata-only columns the manifest states for it; no answer holds a seeded record marker, an advertised
 * broker address or a consumer group id; the statement tool's and `inspect_schema`'s listings withhold the platform
 * topics and `__consumer_offsets`; each request outside the closed table is refused in the agent's sentence, saying
 * nothing was sent; the largest `limit` admitted and one past it refused; a missing topic's read says nothing was
 * created, and the broker's listing still lacks it; with the broker paused, a read at the least `timeout_ms` is
 * answered as the timeout naming that bound, no sooner than the bound and within `PAUSED_ANSWER_BOUND_MS`, and the next
 * read after the unpause answers; and the snapshot again, which must equal the
 * first.
 *
 * `docker pause libredb-kafka` stops the broker for every user of the compose service while it lasts; the script
 * always unpauses it, in a `finally`.
 *
 * Studio's MCP answers are a black box here: what they look like is written in ./live-support.ts.
 *
 * HAND SETUP, from the repository root:
 *   docker compose -f database-compose.yml up -d kafka kafka-init
 *   bun docker/kafka/seed-binary.ts localhost:9092
 *   docker exec libredb-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:19092 --create --if-not-exists --topic _schemas
 *   docker exec libredb-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:19092 --create --if-not-exists --topic connect-configs
 * then a built Studio started by the operator ON THE HOST, with local auth, MCP enabled and a seed file holding the
 * Kafka connection at localhost:9092 with `mcp: true`, and an MCP token the operator minted in the browser.
 *
 * ENVIRONMENT, every variable required, none printed:
 *   LIBREDB_LIVE_BASE_URL         Studio's base URL, such as http://127.0.0.1:3000
 *   LIBREDB_LIVE_ADMIN_EMAIL      the admin's email
 *   LIBREDB_LIVE_ADMIN_PASSWORD   the admin's password
 *   LIBREDB_LIVE_MCP_TOKEN        the MCP token
 *   LIBREDB_LIVE_KAFKA_SEED_ID    the seed connection's id, such as seed:kafka
 *
 * RUN, from packages/provider-kafka:
 *   bun run live:mcp-read
 *
 * The test runner never collects it: it excludes every `live` directory of a test root by name, and the file is no
 * `*.test.ts`. It exits non-zero when any check fails.
 */
import manifest from "../../libredb-provider.json" with { type: "json" };
import { sameSnapshot, snapshotDiff, snapshotLines } from "./kafka-snapshot";
import {
  kafkaTool,
  Mcp,
  must,
  Outcomes,
  requireEnvironment,
  resultText,
  servedEngine,
  sh,
  sortedLines,
  Studio,
  type ToolResult,
} from "./live-support";

const env = requireEnvironment([
  "LIBREDB_LIVE_BASE_URL",
  "LIBREDB_LIVE_ADMIN_EMAIL",
  "LIBREDB_LIVE_ADMIN_PASSWORD",
  "LIBREDB_LIVE_MCP_TOKEN",
  "LIBREDB_LIVE_KAFKA_SEED_ID",
]);

const CONTAINER = "libredb-kafka";
const TOOL_BOOTSTRAP = "localhost:19092";
const ENGINE = manifest.engines[0];
const READ_TOOL = ENGINE.statementLanguageData.agent.mcp.tool;
const REQUEST = ENGINE.statementLanguageData.agent.request;
const SEED_ID = env.LIBREDB_LIVE_KAFKA_SEED_ID;

/** The platform topics the hand step creates, which agent mode withholds by their names, and Kafka's internal one. */
const WITHHELD_TOPICS = ["_schemas", "connect-configs", "__consumer_offsets"];
/**
 * Values the compose seed writes into records (docker/kafka/seed.sh and docker/kafka/seed-binary.ts): a record key,
 * the orders note, the framed and LogAppendTime values, the aborted transaction and the big record's filler. No
 * metadata answer may hold one, since agent mode never fetches a record.
 */
const RECORD_MARKERS = ["key-1", "ü ö 日本", "framed", "stamped", "aborted", "xxxxxxxxxxxxxxxx"];
/** The addresses the compose broker advertises and listens on for its tools. */
const BROKER_ADDRESSES = ["localhost:9092", "kafka:19092", "localhost:19092"];
/** The least `timeout_ms` every MCP tool takes. */
const LEAST_TIMEOUT_MS = 500;
/** How long a read at the least `timeout_ms` may take to be answered as the timeout while the broker is paused. */
const PAUSED_ANSWER_BOUND_MS = 3_000;

const outcomes = new Outcomes();
const check = outcomes.check.bind(outcomes);
const tool = (name: string, ...args: string[]) => kafkaTool(CONTAINER, TOOL_BOOTSTRAP, name, ...args);
const cliTopics = () => sortedLines(tool("kafka-topics.sh", "--list"));

function snapshot(): string[] {
  return snapshotLines([
    ["kafka-topics.sh --list", tool("kafka-topics.sh", "--list")],
    ["kafka-consumer-groups.sh --list --type", tool("kafka-consumer-groups.sh", "--list", "--type")],
    [
      "kafka-consumer-groups.sh --describe --all-groups --offsets",
      tool("kafka-consumer-groups.sh", "--describe", "--all-groups", "--offsets"),
    ],
    ["kafka-get-offsets.sh --time -1", tool("kafka-get-offsets.sh", "--time", "-1")],
    ["kafka-get-offsets.sh --time -2", tool("kafka-get-offsets.sh", "--time", "-2")],
    [
      "kafka-configs.sh --describe --all --entity-type topics",
      tool("kafka-configs.sh", "--describe", "--all", "--entity-type", "topics"),
    ],
  ]);
}

/** The first sentence of a declared refusal: the part before the reads' shared explanation. */
const firstSentence = (sentence: string) => sentence.slice(0, sentence.indexOf(" Agent mode on Kafka"));

/** Every answer of this run, searched for a leak at its end. */
const answers: string[] = [];

async function read(mcp: Mcp, statement: object | string, extra: object = {}): Promise<ToolResult> {
  const result = await mcp.callTool(READ_TOOL, {
    connection_id: SEED_ID,
    statement: typeof statement === "string" ? statement : JSON.stringify(statement),
    ...extra,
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
  console.log(`Kafka live MCP check of ${env.LIBREDB_LIVE_BASE_URL} on ${SEED_ID}`);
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
  await check("the platform topics the hand step creates exist on the broker", () => {
    const topics = cliTopics();
    const absent = ["_schemas", "connect-configs"].filter((name) => !topics.includes(name));
    must(absent.length === 0, `create ${absent.join(" and ")} first, as the docblock's hand setup says`);
    return "_schemas and connect-configs";
  });
  const before = snapshot();
  console.log(`snapshot: ${before.length} lines`);

  const metadataOnly = new Map(
    ENGINE.safeguards.metadataOnly.map((entry) => [entry.operation, entry.columns.map((c) => c.column)]),
  );
  const READS: ReadonlyArray<readonly [string, object]> = [
    ["topics", { read: "topics" }],
    ["brokers", { read: "brokers" }],
    ["partitions", { read: "partitions", topic: "orders" }],
    ["offsets", { read: "offsets", topic: "orders" }],
  ];
  for (const [operation, statement] of READS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`the ${operation} read answers exactly the manifest's metadata-only columns`, async () => {
      const { columns, rows } = rowsOf(await read(mcp, statement));
      const declared = metadataOnly.get(operation) ?? [];
      must(
        JSON.stringify(columns) === JSON.stringify(declared),
        `columns [${columns.join(", ")}], declared [${declared.join(", ")}]`,
      );
      must(rows.length > 0, "no rows");
      return `${rows.length} rows of ${columns.join(", ")}`;
    });
  }

  await check(`${READ_TOOL}'s topic listing withholds the platform topics and __consumer_offsets`, async () => {
    const { rows } = rowsOf(await read(mcp, { read: "topics", limit: 500 }));
    const names = rows.map((row) => String(row.topic));
    must(names.includes("orders"), `control: orders is not listed among ${names.join(", ")}`);
    const shown = WITHHELD_TOPICS.filter((name) => names.includes(name));
    must(shown.length === 0, `listed: ${shown.join(", ")}`);
    return `${names.length} topics, none withheld shown`;
  });
  await check("inspect_schema's listing withholds the platform topics and __consumer_offsets", async () => {
    const result = await mcp.callTool("inspect_schema", { connection_id: SEED_ID, include_columns: false, limit: 100 });
    answers.push(JSON.stringify(result));
    must(result.isError !== true, resultText(result));
    const tables = (result.structuredContent as { tables: { name: string }[] }).tables.map((table) => table.name);
    must(tables.includes("orders"), `control: orders is not listed among ${tables.join(", ")}`);
    const shown = WITHHELD_TOPICS.filter((name) => tables.includes(name));
    must(shown.length === 0, `listed: ${shown.join(", ")}`);
    return `${tables.length} objects, none withheld shown`;
  });
  for (const name of WITHHELD_TOPICS) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`a read naming ${name} is refused, saying nothing was sent`, async () => {
      const text = refusalOf(await read(mcp, { read: "partitions", topic: name }));
      must(text.includes("Nothing was sent"), text);
      return text.slice(0, 200);
    });
  }

  const OUTSIDE: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a record read",
      JSON.stringify({ read: "messages", topic: "orders" }),
      firstSentence(REQUEST.selector.refusal.sentence),
    ],
    [
      "a write-shaped request",
      JSON.stringify({ read: "topics", produce: "x" }),
      firstSentence(REQUEST.refusals.unknownKey.sentence),
    ],
    ["text that is no JSON object", "SELECT * FROM orders", firstSentence(REQUEST.refusals.notAnObject.sentence)],
    ["an empty request", "   ", firstSentence(REQUEST.refusals.empty.sentence)],
  ];
  for (const [label, statement, sentence] of OUTSIDE) {
    // oxlint-disable-next-line no-await-in-loop -- the checks run one at a time, in order
    await check(`${label} is refused in the agent's sentence, saying nothing was sent`, async () => {
      const text = refusalOf(await read(mcp, statement));
      must(text.includes(sentence), `expected "${sentence}" in: ${text}`);
      must(text.includes("Nothing was sent"), text);
      return text.slice(0, 200);
    });
  }
  const limitRule = REQUEST.common.find((entry) => entry.key === "limit")?.rule;
  must(limitRule !== undefined, "the manifest declares no limit rule for the agent's request");
  await check(`limit ${limitRule.maximum} is admitted`, async () => {
    const { rows } = rowsOf(await read(mcp, { read: "topics", limit: limitRule.maximum }));
    return `${rows.length} rows`;
  });
  await check(`limit ${limitRule.maximum + 1} is refused`, async () => {
    const text = refusalOf(await read(mcp, { read: "topics", limit: limitRule.maximum + 1 }));
    must(text.includes(firstSentence(limitRule.refusal.sentence)), text);
    return text.slice(0, 200);
  });
  await check("a missing topic's read says nothing was created, and the broker's listing still lacks it", async () => {
    const missing = `libredb-live-missing-${process.pid}`;
    const text = refusalOf(await read(mcp, { read: "partitions", topic: missing }));
    must(text.includes("Nothing was created"), text);
    must(!cliTopics().includes(missing), `${missing} now exists on the broker`);
    return text.slice(0, 200);
  });

  await check(
    `with the broker paused, a read at timeout_ms ${LEAST_TIMEOUT_MS} is answered as the timeout`,
    async () => {
      sh("docker", ["pause", CONTAINER]);
      try {
        const started = performance.now();
        const text = refusalOf(await read(mcp, { read: "topics" }, { timeout_ms: LEAST_TIMEOUT_MS }));
        const ms = performance.now() - started;
        must(text.includes(`timeout_ms (${LEAST_TIMEOUT_MS} ms)`), text);
        must(
          ms >= LEAST_TIMEOUT_MS && ms < PAUSED_ANSWER_BOUND_MS,
          `answered in ${ms.toFixed(0)} ms, outside ${LEAST_TIMEOUT_MS} to ${PAUSED_ANSWER_BOUND_MS} ms: ${text}`,
        );
        return `${ms.toFixed(0)} ms: ${text.slice(0, 200)}`;
      } finally {
        sh("docker", ["unpause", CONTAINER]);
      }
    },
  );
  await check("the next read after the unpause answers", async () => {
    const { rows } = rowsOf(await read(mcp, { read: "brokers" }));
    return `${rows.length} broker(s)`;
  });

  await check("no answer holds a seeded record marker, a broker address or a consumer group id", () => {
    const text = answers.join("\n");
    const topics = cliTopics();
    // A group id that is also a topic's name is left out: topic names are what the reads answer.
    const groups = sortedLines(tool("kafka-consumer-groups.sh", "--list")).filter((group) => !topics.includes(group));
    const leaks = [...RECORD_MARKERS, ...BROKER_ADDRESSES, ...groups].filter((needle) => text.includes(needle));
    must(groups.length > 0, "control: the broker lists no consumer group to look for");
    must(leaks.length === 0, `answers hold: ${leaks.join(", ")}`);
    return `${answers.length} answers, none holds ${RECORD_MARKERS.length + BROKER_ADDRESSES.length + groups.length} needles`;
  });
  await check("K4: the snapshot after every MCP call equals the one before them", () => {
    const after = snapshot();
    must(sameSnapshot(before, after), `the broker state changed:\n${snapshotDiff(before, after)}`);
    return `${before.length} lines identical`;
  });
  outcomes.finish(SEED_ID);
}

await main();
