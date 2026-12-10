/**
 * The vector evidence harness of Qdrant (vector-family spec 7.3). It captures, over Qdrant's REST API, what
 * tests/fixtures/vector/README.md catalogs, from the `qdrant` service of tests/fixtures/docker/README.md.
 *
 * Each capture calls one surface and records the image, its digest, the server version, the date and the runtime,
 * and a pass or the verbatim failure. Beside the captures it writes the seed's manifest as the seed printed it, and
 * what tests/live/vector-evidence-derive.ts derives from the manifest: the expected VectorFieldInfo[] per collection
 * and the expected cells in Studio's cell form. Every derived cell is compared with its REST cell as float32 where the
 * two have the same shape, and every derived index kind with the HNSW settings each collection's description states.
 * An answer with an outcome its capture does not declare, a claim a capture states that the answer does not hold, a
 * derived cell that differs from REST, or an index kind the description contradicts stops the run before anything is
 * written.
 *
 * The Qdrant half of what was Studio's tests/live/vector-evidence.ts, which captured the package's
 * tests/fixtures/vector/.
 * The seed's manifest is printed by the command tests/fixtures/docker/README.md gives into a file outside the
 * repository, which `--manifest` names; the run checks it was printed from the build the running server is.
 *
 * Run by hand, never by `bun run test`, from the package directory:
 *   bun tests/live/vector-evidence.ts --manifest <file> --report <file>   capture and write the fixtures
 *   bun tests/live/vector-evidence.ts --readme --report <file>            render tests/fixtures/vector/README.md
 * Each <file> is outside the repository. A run replaces tests/fixtures/vector/*.json whole.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import {
  compareCell,
  type ExpectedCell,
  expectedQdrantCells,
  expectedQdrantFields,
  manifestProvenance,
  type QdrantHnswConfig,
  type QdrantManifest,
  serialiseFixture,
} from "./vector-evidence-derive";

type Outcome = "pass" | "fail";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/vector");
const ENDPOINT = { host: "127.0.0.1", port: 6333, container: "libredb-qdrant" };
const RUNTIME = typeof Bun === "undefined" ? `node ${process.versions.node}` : `bun ${Bun.version}`;
const REQUEST_TIMEOUT_MS = 30_000;
const DERIVED = { by: "tests/live/vector-evidence-derive.ts", from: "manifest.json" };

const parse = (text: string): unknown => JSON.parse(quoteUnsafeIntegers(text));

// -- the server ---------------------------------------------------------------------------------------------------

function docker(args: readonly string[]): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function requireHealthy(container: string): void {
  const state = docker([
    "inspect",
    "--format",
    "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}",
    container,
  ]);
  if (state !== "running healthy") {
    throw new Error(
      `${container} is "${state}", not "running healthy": bring it up as tests/fixtures/docker/README.md says; no retry`,
    );
  }
}

interface Provenance {
  readonly image: string;
  readonly digest: string;
  readonly version: string;
}

function pinnedImage(container: string): { image: string; digest: string } {
  const configured = docker(["inspect", "--format", "{{.Config.Image}}", container]);
  const [image, digest] = configured.split("@");
  if (digest === undefined) throw new Error(`${container} runs ${configured}, which is not pinned by digest`);
  return { image, digest };
}

// -- requests -----------------------------------------------------------------------------------------------------

interface Answer {
  readonly status: number;
  readonly bodyBytes: number;
  readonly body: string;
}

function send(method: string, requestPath: string, body: string | undefined): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: ENDPOINT.host, port: ENDPOINT.port, method, path: requestPath, headers, timeout: REQUEST_TIMEOUT_MS },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: response.statusCode ?? 0, bodyBytes: bytes.length, body: bytes.toString("utf8") });
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error(`${method} ${requestPath} answered nothing in 30 s`)));
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/** Qdrant reads a two-row array of integers as a sparse pair, so every vector number is written as a double. */
const INTEGER_KEYS = new Set(["limit", "has_id", "indices", "ids"]);

function qdrantJson(value: unknown, integer = false): string {
  if (typeof value === "number") {
    return integer || !Number.isInteger(value) || Math.abs(value) >= 1e21 ? JSON.stringify(value) : `${value}.0`;
  }
  if (Array.isArray(value)) return `[${value.map((item) => qdrantJson(item, integer)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).map(
      ([key, item]) => `${JSON.stringify(key)}:${qdrantJson(item, integer || INTEGER_KEYS.has(key))}`,
    );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

// -- the captures -------------------------------------------------------------------------------------------------

interface Capture {
  /** The file under tests/fixtures/vector/, without .json. */
  readonly name: string;
  readonly surface: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: string;
  readonly expect: Outcome;
  /** A measured claim the answer must hold: null when it holds, else why not. */
  readonly check?: (answer: unknown) => string | null;
}

function outcomeOf(answer: Answer): Outcome {
  if (answer.status !== 200) return "fail";
  const parsed = parse(answer.body) as { status?: unknown; version?: unknown };
  // Qdrant's root answers its version with no status; every other Qdrant answer carries "status": "ok".
  return parsed.status === "ok" || typeof parsed.version === "string" ? "pass" : "fail";
}

function qdrantRequest(
  name: string,
  surface: string,
  method: "GET" | "POST",
  requestPath: string,
  body?: unknown,
  extra: Partial<Capture> = {},
): Capture {
  return {
    name,
    surface,
    method,
    path: requestPath,
    ...(body === undefined ? {} : { body: qdrantJson(body) }),
    expect: "pass",
    ...extra,
  };
}

function qdrantVectors(manifest: QdrantManifest, collection: string, id: number): Readonly<Record<string, unknown>> {
  const point = manifest.collections[collection]?.sample.find((entry) => String(entry.id) === String(id));
  if (point === undefined) throw new Error(`the Qdrant manifest has no sample point ${id} of ${collection}`);
  return point.vectors;
}

const firstPoint = (answer: unknown): Record<string, unknown> | undefined =>
  ((answer as { result?: { points?: Record<string, unknown>[] } }).result?.points ?? [])[0];

function qdrantCaptures(manifest: QdrantManifest): Capture[] {
  const docs = qdrantVectors(manifest, "docs", 0);
  const query = (name: string, surface: string, collection: string, body: object, extra: Partial<Capture> = {}) =>
    qdrantRequest(name, surface, "POST", `/collections/${collection}/points/query`, body, extra);
  const retrieve = (collection: string, ids: readonly number[]) =>
    qdrantRequest(
      `retrieve-${collection}`,
      `POST /collections/${collection}/points, ids ${ids.join(", ")}, with every vector`,
      "POST",
      `/collections/${collection}/points`,
      { ids, with_payload: true, with_vector: true },
    );
  return [
    qdrantRequest("root", "GET /, the server's version", "GET", "/"),
    qdrantRequest("aliases", "GET /aliases", "GET", "/aliases"),
    ...Object.keys(manifest.collections)
      .sort()
      .map((name) => qdrantRequest(`describe-${name}`, `GET /collections/${name}`, "GET", `/collections/${name}`)),
    qdrantRequest(
      "scroll-docs",
      "points/scroll of docs seq 0 to 4 with every vector",
      "POST",
      "/collections/docs/points/scroll",
      {
        filter: { must: [{ key: "seq", range: { lt: 5 } }] },
        limit: 5,
        with_payload: ["seq"],
        with_vector: true,
      },
    ),
    retrieve("small_dtypes", [0, 1, 2, 3, 4]),
    retrieve("plain", [1, 2, 3, 4, 5]),
    retrieve("edge_values", [1, 2, 3]),
    query("search-cosine", "points/query, Cosine, docs.text, the dense probe vector", "docs", {
      query: Array.from({ length: 384 }, () => Math.fround(1 / Math.sqrt(384))),
      using: "text",
      limit: 3,
      with_payload: ["seq"],
    }),
    query("search-euclid", "points/query, Euclid, docs.image, the vector of id 0", "docs", {
      query: docs.image,
      using: "image",
      limit: 3,
      with_payload: ["seq"],
    }),
    query("search-dot", "points/query, Dot, plain, the vector of id 1", "plain", {
      query: qdrantVectors(manifest, "plain", 1)[""],
      limit: 3,
    }),
    query("search-manhattan", "points/query, Manhattan, small_dtypes.manhattan, the vector of id 0", "small_dtypes", {
      query: qdrantVectors(manifest, "small_dtypes", 0).manhattan,
      using: "manhattan",
      limit: 3,
    }),
    query("search-multivector", "points/query, Dot max_sim, docs.colbert, the multivector of id 0", "docs", {
      query: docs.colbert,
      using: "colbert",
      limit: 3,
      with_payload: ["seq"],
    }),
    query("search-sparse", "points/query, sparse, docs.keywords, the sparse vector of id 0", "docs", {
      query: docs.keywords,
      using: "keywords",
      limit: 3,
      with_payload: ["seq"],
    }),
    query(
      "search-euclid-origin",
      "points/query, Euclid, edge_values.f32, (3,4) of the metric-probe point against the origin",
      "edge_values",
      { query: [0, 0, 0, 0], using: "f32", filter: { must: [{ has_id: [3] }] }, limit: 1 },
      {
        check: (answer) =>
          firstPoint(answer)?.score === 5 ? null : `answered ${JSON.stringify(firstPoint(answer))}, not score 5`,
      },
    ),
    query(
      "search-non-finite",
      "points/query, sparse, edge_values.sp, the self-search of the 3.4e38 point",
      "edge_values",
      { query: { indices: [7], values: [3.4e38] }, using: "sp", filter: { must: [{ has_id: [2] }] }, limit: 1 },
      {
        check: (answer) =>
          firstPoint(answer)?.score === null
            ? null
            : `answered ${JSON.stringify(firstPoint(answer))}, not the score null`,
      },
    ),
  ];
}

// -- the run ------------------------------------------------------------------------------------------------------

interface Recorded {
  readonly capture: Capture;
  readonly answer: Answer;
  readonly outcome: Outcome;
  readonly date: string;
}

async function runCaptures(captures: readonly Capture[]): Promise<Recorded[]> {
  const recorded: Recorded[] = [];
  for (const capture of captures) {
    const date = new Date().toISOString();
    // oxlint-disable-next-line no-await-in-loop -- one request at a time, in catalog order, so each date says when it was answered.
    const answer = await send(capture.method, capture.path, capture.body);
    recorded.push({ capture, answer, outcome: outcomeOf(answer), date });
  }
  return recorded;
}

function problemsOf(recorded: readonly Recorded[]): string[] {
  return recorded.flatMap(({ capture, answer, outcome }) => {
    if (outcome !== capture.expect) {
      return [
        `${capture.name}: expected ${capture.expect}, got ${outcome}: HTTP ${answer.status} ${answer.body.slice(0, 500)}`,
      ];
    }
    const why = outcome === "pass" && capture.check !== undefined ? capture.check(parse(answer.body)) : null;
    return why === null ? [] : [`${capture.name}: ${why}`];
  });
}

function record(entry: Recorded, provenance: Provenance): object {
  const { capture, answer } = entry;
  return {
    $captured: {
      engine: "qdrant",
      image: provenance.image,
      digest: provenance.digest,
      version: provenance.version,
      date: entry.date,
      runtime: RUNTIME,
      surface: capture.surface,
      request: { method: capture.method, path: capture.path, headers: {}, body: capture.body ?? null },
    },
    outcome: entry.outcome,
    payload: { status: answer.status, bodyBytes: answer.bodyBytes, body: answer.body },
  };
}

/** Where the REST rows live in the captures, by the collection the expected cells name. */
const ROW_CAPTURES: Readonly<Record<string, string>> = {
  "scroll-docs": "docs",
  "retrieve-small_dtypes": "small_dtypes",
  "retrieve-plain": "plain",
  "retrieve-edge_values": "edge_values",
};

function restRows(recorded: readonly Recorded[]): Map<string, Record<string, unknown>[]> {
  const rows = new Map<string, Record<string, unknown>[]>();
  for (const entry of recorded) {
    const collection = ROW_CAPTURES[entry.capture.name];
    if (collection === undefined) continue;
    const result = (parse(entry.answer.body) as { result?: unknown }).result;
    const list = Array.isArray(result) ? result : (result as { points?: unknown[] } | undefined)?.points;
    rows.set(collection, (list ?? []) as Record<string, unknown>[]);
  }
  return rows;
}

function restCell(row: Record<string, unknown>, field: string): unknown {
  const vector = row.vector;
  if (field === "" && Array.isArray(vector)) return vector;
  return (vector as Record<string, unknown> | undefined)?.[field] ?? null;
}

interface CrossCheck {
  readonly equal: number;
  readonly notComparable: readonly string[];
  readonly differs: readonly string[];
  readonly uncaptured: number;
}

function crossCheck(cells: readonly ExpectedCell[], recorded: readonly Recorded[]): CrossCheck {
  const rows = restRows(recorded);
  let equal = 0;
  let uncaptured = 0;
  const notComparable: string[] = [];
  const differs: string[] = [];
  for (const cell of cells) {
    const candidates = rows.get(cell.collection);
    if (candidates === undefined) {
      uncaptured++;
      continue;
    }
    const where = `${cell.collection} ${cell.match.field} ${String(cell.match.value)} ${cell.field}`;
    const row = candidates.find((entry) => String(entry[cell.match.field]) === String(cell.match.value));
    if (row === undefined) {
      differs.push(`${where}: no REST row`);
      continue;
    }
    const compared = compareCell(cell.cell, restCell(row, cell.field));
    if (compared.status === "equal") equal++;
    else if (compared.status === "not-comparable") notComparable.push(`${where}: ${compared.detail}`);
    else differs.push(`${where}: ${compared.detail}`);
  }
  return { equal, notComparable, differs, uncaptured };
}

/**
 * The seed's manifest states no HNSW settings, so the derivation takes Qdrant's default `m` for every vector. This
 * reads each collection's and each vector's `hnsw_config` from its describe capture and derives the expected fields
 * again with them: any field whose index kind changes names a collection that does not hold the default, and stops
 * the run.
 */
function hnswDifferences(manifest: QdrantManifest, recorded: readonly Recorded[]): string[] {
  type Described = { result: { config: { hnsw_config: QdrantHnswConfig; params: { vectors?: unknown } } } };
  const collections = Object.fromEntries(
    Object.entries(manifest.collections).map(([name, collection]) => {
      const entry = recorded.find((r) => r.capture.name === `describe-${name}`);
      if (entry === undefined) throw new Error(`no describe capture of the Qdrant collection ${name}`);
      const { hnsw_config, params } = (parse(entry.answer.body) as Described).result.config;
      const named = (params.vectors ?? {}) as Record<string, { hnsw_config?: QdrantHnswConfig }>;
      const vectors = collection.vectors.map((vector) => {
        // An unnamed vector's settings sit on params.vectors itself, a named vector's under its name.
        const own = (vector.name === "" ? (named as { hnsw_config?: QdrantHnswConfig }) : named[vector.name])
          ?.hnsw_config;
        return own === undefined ? vector : { ...vector, hnsw_config: own };
      });
      return [name, { ...collection, hnsw_config, vectors }];
    }),
  );
  const derived = expectedQdrantFields(manifest);
  const described = expectedQdrantFields({ ...manifest, collections });
  return Object.entries(derived).flatMap(([name, fields]) =>
    fields.flatMap((field, index) =>
      field.indexKind === described[name]?.[index]?.indexKind
        ? []
        : [
            `${name}.${field.name}: derived ${field.indexKind}, the described hnsw_config gives ${described[name]?.[index]?.indexKind}`,
          ],
    ),
  );
}

function assertNoKey(name: string, text: string): void {
  if (/-----BEGIN|PRIVATE KEY/.test(text))
    throw new Error(`${name} would hold a key or a certificate: nothing written`);
}

interface RunReport {
  readonly runtime: string;
  readonly provenance: Provenance;
  readonly crossCheck: Omit<CrossCheck, "differs">;
  readonly written: readonly string[];
}

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} <value> is required`);
  return value;
}

async function captureRun(): Promise<number> {
  const reportFile = argument("--report");
  const manifestText = readFileSync(argument("--manifest"), "utf8");
  requireHealthy(ENDPOINT.container);
  const manifest = parse(manifestText) as QdrantManifest;
  const provenance = manifestProvenance("qdrant", manifest, pinnedImage(ENDPOINT.container));
  const recorded = await runCaptures(qdrantCaptures(manifest));
  const problems = problemsOf(recorded);
  if (problems.length > 0) throw new Error(`Nothing written:\n${problems.join("\n")}`);
  const cells = expectedQdrantCells(manifest);
  const check = crossCheck(cells.cells, recorded);
  if (check.differs.length > 0)
    throw new Error(`A derived cell differs from REST; nothing written:\n${check.differs.join("\n")}`);
  const hnsw = hnswDifferences(manifest, recorded);
  if (hnsw.length > 0)
    throw new Error(`A derived index kind differs from describe; nothing written:\n${hnsw.join("\n")}`);

  const files = new Map<string, string>();
  files.set("manifest.json", manifestText);
  files.set("expected-fields.json", serialiseFixture({ $derived: DERIVED, fields: expectedQdrantFields(manifest) }));
  files.set("expected-cells.json", serialiseFixture({ $derived: DERIVED, ...cells }));
  for (const entry of recorded) files.set(`${entry.capture.name}.json`, serialiseFixture(record(entry, provenance)));
  for (const [name, text] of files) assertNoKey(name, text);
  for (const file of readdirSync(OUT).filter((name) => name.endsWith(".json"))) rmSync(path.join(OUT, file));
  for (const [name, text] of files) writeFileSync(path.join(OUT, name), text);
  const report: RunReport = {
    runtime: RUNTIME,
    provenance,
    crossCheck: { equal: check.equal, notComparable: check.notComparable, uncaptured: check.uncaptured },
    written: [...files.keys()].sort(),
  };
  writeFileSync(reportFile, serialiseFixture(report));
  console.error(`wrote ${files.size} files under tests/fixtures/vector`);
  return 0;
}

// -- the README's generated blocks ----------------------------------------------------------------------------------

interface CapturedFile {
  readonly file: string;
  readonly record: {
    readonly $captured: {
      readonly image: string;
      readonly digest: string;
      readonly version: string;
      readonly date: string;
      readonly runtime: string;
      readonly surface: string;
      readonly request: { readonly method: string; readonly path: string };
    };
    readonly outcome: string;
  };
}

function capturedFiles(): CapturedFile[] {
  return readdirSync(OUT)
    .filter((file) => file.endsWith(".json") && file !== "manifest.json" && !file.startsWith("expected-"))
    .sort()
    .map((file) => ({
      file,
      record: JSON.parse(readFileSync(path.join(OUT, file), "utf8")) as CapturedFile["record"],
    }));
}

/** The content of one generated block, between its markers. */
function blockOf(readme: string, block: string): string {
  const start = `<!-- generated:${block} -->`;
  const end = `<!-- /generated:${block} -->`;
  const from = readme.indexOf(start);
  const to = readme.indexOf(end);
  if (from === -1 || to < from) throw new Error(`tests/fixtures/vector/README.md has no ${start} ... ${end} block`);
  return readme.slice(from + start.length, to);
}

function replaceBlock(readme: string, block: string, content: string): string {
  const start = `<!-- generated:${block} -->`;
  const end = `<!-- /generated:${block} -->`;
  const from = readme.indexOf(start);
  const to = readme.indexOf(end);
  if (from === -1 || to < from) throw new Error(`tests/fixtures/vector/README.md has no ${start} ... ${end} block`);
  return `${readme.slice(0, from + start.length)}\n${content}\n${readme.slice(to)}`;
}

/**
 * Renders the three blocks from the captures and the report a capture run wrote. A report without a cross-check, as
 * `{}`, keeps the cross-check lines the README holds, so the blocks can be rendered again without a server.
 */
function renderReadme(): number {
  const report = JSON.parse(readFileSync(argument("--report"), "utf8")) as Partial<RunReport>;
  const files = capturedFiles();
  const own = files.map(({ record: r }) => r.$captured);
  const dates = own.map((captured) => captured.date).sort();
  const runtimes = [...new Set(own.map((captured) => captured.runtime))].join(", ");
  const provenance = [
    "| Image | Digest | Server version | Captured | Runtime |",
    "|---|---|---|---|---|",
    `| \`${own[0]?.image}\` | \`${own[0]?.digest}\` | ${own[0]?.version} | ${dates[0]} to ${dates.at(-1)} | ${runtimes} |`,
  ].join("\n");
  const file = path.join(OUT, "README.md");
  let readme = readFileSync(file, "utf8");
  const check = report.crossCheck;
  const previous = blockOf(readme, "cross-check").split("\n");
  const row =
    check === undefined
      ? previous.find((line) => /^\| \d/.test(line))
      : `| ${check.equal} | ${check.notComparable.length} | ${check.uncaptured} |`;
  if (row === undefined) throw new Error("the report holds no cross-check, and the README none to keep");
  const notComparable =
    check === undefined
      ? previous.filter((line) => line.startsWith("- "))
      : check.notComparable.map((line) => `- ${line}.`);
  const cross = [
    "| Cells equal to REST as float32 | Cells REST answers in another shape | Cells no capture holds |",
    "|---|---|---|",
    row,
    ...(notComparable.length === 0 ? [] : ["", ...notComparable]),
  ].join("\n");
  const catalog = [
    "| File | Outcome | Request | Surface |",
    "|---|---|---|---|",
    ...files.map(
      ({ file: name, record: r }) =>
        `| \`${name}\` | ${r.outcome} | \`${r.$captured.request.method} ${r.$captured.request.path}\` | ${r.$captured.surface} |`,
    ),
  ].join("\n");
  readme = replaceBlock(readme, "provenance", provenance);
  readme = replaceBlock(readme, "cross-check", cross);
  readme = replaceBlock(readme, "catalog", catalog);
  writeFileSync(file, readme);
  console.error(`rendered ${files.length} captures into ${path.relative(ROOT, file)}`);
  return 0;
}

async function main(): Promise<number> {
  if (process.argv.includes("--readme")) return renderReadme();
  return captureRun();
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  },
);
