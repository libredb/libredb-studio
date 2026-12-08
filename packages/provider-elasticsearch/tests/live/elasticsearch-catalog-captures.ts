/**
 * The Elasticsearch catalog-read captures: what 9.1.4 answers each statement the agent's catalog read composes.
 *
 * WHY THIS EXISTS. Elasticsearch SQL answers its catalog only to commands, and the agent's catalog read maps the
 * command's answer into the column inventory. Whether the mapper reads the right cells is the engine's answer to say,
 * so each statement below is composed by the overlay itself (src/overlay.ts's `catalogColumns`), sent straight to the cluster over
 * `fetch` with the body the provider's bounded read sends, and the answer is written as
 * tests/fixtures/elasticsearch/9.1.4/catalog-read/<name>.json, which tests/unit/overlay.test.ts drives the mapper from and
 * tests/integration/elasticsearch-provider.test.ts replays
 * through the record's read-only execute.
 *
 * The run stops, writing nothing, when any statement answers other than 200 or leaves a cursor open (a page past the
 * fetch size), or when the cluster's state after the run differs from its state before it.
 *
 * Run by hand, never by `bun run test` (Studio's tests/runner/discover.ts excludes tests/live/), from the package
 * directory, against the `elasticsearch` service of Studio's `database-compose.yml` seeded per
 * section 11.4 of the Elasticsearch provider document Studio held before the move:
 *   bun tests/live/elasticsearch-catalog-captures.ts
 * LIBREDB_ES_ORIGIN and LIBREDB_ES_CONTAINER name another node of the same image.
 */
// oxlint-disable no-await-in-loop -- one statement at a time on purpose, so each answer is the node's alone.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentCatalogSelector } from "@libredb/provider-sdk/agent";
import { literalStandard } from "@libredb/provider-sdk/sql";
import { SEARCH_FUNCTIONS } from "../../src/overlay";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/elasticsearch/9.1.4/catalog-read");
const CONTAINER = process.env.LIBREDB_ES_CONTAINER ?? "libredb-elasticsearch";
const ORIGIN = process.env.LIBREDB_ES_ORIGIN ?? "http://127.0.0.1:9200";
const SQL_PATH = "/_sql";
const SQL_QUERY = { format: "json" };
/** The provider's bounded read asks for one row past the row budget; this is past every answer the seed gives. */
const FETCH_SIZE = 1_001;

/** Every catalog read captured, by name: the whole inventory, one index, one alias, and a name the node does not hold. */
const SELECTORS: readonly (readonly [string, AgentCatalogSelector])[] = [
  ["columns", { kind: "columns" }],
  ["columns-table", { kind: "columns", table: "probe_shapes" }],
  ["columns-alias", { kind: "columns", table: "probe_orders_alias" }],
  ["columns-missing", { kind: "columns", table: "zq_no_such_index" }],
];

function docker(args: readonly string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

const IMAGE = docker(["inspect", "--format", "{{.Config.Image}}", CONTAINER]);
if (IMAGE !== "docker.elastic.co/elasticsearch/elasticsearch:9.1.4") throw new Error(`${CONTAINER} runs ${IMAGE}`);
const CAPTURED_AT = new Date().toISOString().slice(0, 10);

async function send(method: "GET" | "POST", pathname: string, body?: unknown) {
  const response = await fetch(`${ORIGIN}${pathname}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: response.status, contentType: response.headers.get("content-type"), body: await response.text() };
}

/** Everything the run could change, as one comparable text. */
async function clusterState(): Promise<string> {
  const indices = await send("GET", "/_cat/indices?format=json&h=index,docs.count,status&s=index&expand_wildcards=all");
  const mappings = await send("GET", "/_mapping");
  return `${indices.body}\n${mappings.body}`;
}

async function main(): Promise<void> {
  const before = await clusterState();
  if (!before.includes('"probe_shapes"')) throw new Error("probe_shapes is not seeded; see section 11.4 of the doc");
  const captures: Record<string, unknown>[] = [];
  for (const [name, selector] of SELECTORS) {
    const query = SEARCH_FUNCTIONS.elasticsearch.catalogColumns(selector, literalStandard);
    const body = { query, fetch_size: FETCH_SIZE, field_multi_value_leniency: true };
    const answer = await send("POST", `${SQL_PATH}?format=json`, body);
    if (answer.status !== 200) throw new Error(`${name}: ${query} answered ${answer.status}: ${answer.body}`);
    if ((JSON.parse(answer.body) as { cursor?: string }).cursor !== undefined) {
      throw new Error(`${name}: ${query} left a cursor open; raise FETCH_SIZE`);
    }
    console.log(`answered 200 ${name}: ${query}`);
    captures.push({
      version: "9.1.4",
      name: `catalog-read/${name}`,
      image: IMAGE,
      capturedAt: CAPTURED_AT,
      request: { method: "POST", path: SQL_PATH, query: SQL_QUERY, body, auth: "none" },
      status: answer.status,
      contentType: answer.contentType,
      body: answer.body,
    });
  }
  const after = await clusterState();
  if (after !== before) throw new Error(`the cluster's state changed during the run\n${before}\n---\n${after}`);

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const capture of captures) {
    const name = (capture.name as string).slice("catalog-read/".length);
    writeFileSync(path.join(OUT, `${name}.json`), `${JSON.stringify(capture, null, 2)}\n`);
  }
  console.log(`${captures.length} captures written to ${path.relative(ROOT, OUT)}; the cluster read back the same`);
}

await main();
