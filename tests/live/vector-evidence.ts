/**
 * The vector family's evidence harness (vector-family spec 7.3). It captures, over Milvus's REST API and before any
 * vector provider client exists, what tests/fixtures/vector/README.md catalogs, from the `milvus` service of
 * docker/milvus/README.md.
 *
 * Each capture calls one surface and records the image, its digest, the server version, the date and the runtime,
 * and a pass or the verbatim failure, the etcd and Kafka shape (tests/live/etcd-evidence.ts). Beside the captures it
 * writes each seed's manifest as the seed printed it, and what tests/live/vector-evidence-derive.ts derives from the
 * manifests: the expected VectorFieldInfo[] per collection, the expected cells in Studio's cell form, and the
 * expected non-finite score. Every derived cell is compared with its REST cell as float32 where the two have the
 * same shape. An answer with an outcome its capture does not declare, a claim a capture states that the answer does
 * not hold, or a derived cell that differs from REST stops the run before anything is written.
 *
 * No password, key or token is written: the Milvus request header is recorded as "<token>", and every file is
 * checked for each form of the credential this run sends before anything is written.
 *
 * Run by hand, never by `bun run test` (tests/runner/discover.ts excludes tests/live/):
 *   bun tests/live/vector-evidence.ts --report <file>             capture and write the fixtures
 *   bun tests/live/vector-evidence.ts --readme --report <file>    render tests/fixtures/vector/README.md
 * <file> is outside the repository. A run replaces milvus/ and expected-scores.json whole; `--readme` keeps the
 * cross-check lines of an engine the report holds none of.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import {
  compareCell,
  type ExpectedCell,
  expectedMilvusCells,
  expectedMilvusFields,
  type MilvusManifest,
  manifestProvenance,
  milvusNonFiniteScore,
  serialiseFixture,
} from "./vector-evidence-derive";

type Engine = "milvus";
type Outcome = "pass" | "fail" | "empty-body";

const ENGINES: readonly Engine[] = ["milvus"];
const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/vector");
const COMPOSE = ["compose", "-p", "libredb-studio", "-f", path.join(ROOT, "database-compose.yml")];
const ENDPOINTS: Readonly<
  Record<Engine, { readonly host: string; readonly port: number; readonly container: string }>
> = {
  milvus: { host: "127.0.0.1", port: 19530, container: "libredb-milvus" },
};
const SEED_ARGS: Readonly<Record<Engine, readonly string[]>> = {
  milvus: ["milvus-seed", "--uri", "http://milvus:19530", "--manifest"],
};
/** Milvus's documented default root credential: the server's built-in default, which the fixture keeps (spec 7). */
const MILVUS_ROOT_TOKEN = "root:Milvus";
/** Every form of the credential this run sends; none may appear in a written file. */
const SECRET_FORMS = [MILVUS_ROOT_TOKEN, Buffer.from(MILVUS_ROOT_TOKEN).toString("base64")];
const RUNTIME = typeof Bun === "undefined" ? `node ${process.versions.node}` : `bun ${Bun.version}`;
const REQUEST_TIMEOUT_MS = 30_000;
const DERIVED = { by: "tests/live/vector-evidence-derive.ts", from: "manifest.json" };

const parse = (text: string): unknown => JSON.parse(quoteUnsafeIntegers(text));

// -- the servers --------------------------------------------------------------------------------------------------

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
    throw new Error(`${container} is "${state}", not "running healthy": bring it up as its README says; no retry`);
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

/**
 * The seed's manifest, printed by its one-shot run with --manifest, which records the server's pinned image, its
 * digest and the date beside what the seed inserted; pip's output goes to stderr.
 */
function seedManifest(engine: Engine, pinned: { image: string; digest: string }): string {
  const image = `${pinned.image}@${pinned.digest}`;
  return `${docker([...COMPOSE, "run", "--rm", "--no-deps", "-T", ...SEED_ARGS[engine], "--image", image])}\n`;
}

// -- requests -----------------------------------------------------------------------------------------------------

interface Answer {
  readonly status: number;
  readonly bodyBytes: number;
  readonly body: string;
}

function send(engine: Engine, method: string, requestPath: string, body: string | undefined): Promise<Answer> {
  const { host, port } = ENDPOINTS[engine];
  const headers: Record<string, string> = {};
  headers.authorization = `Bearer ${MILVUS_ROOT_TOKEN}`;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host, port, method, path: requestPath, headers, timeout: REQUEST_TIMEOUT_MS },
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

// -- the captures -------------------------------------------------------------------------------------------------

interface Capture {
  readonly engine: Engine;
  /** The file under tests/fixtures/vector/<engine>/, without .json. */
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
  if (answer.bodyBytes === 0) return "empty-body";
  return (parse(answer.body) as { code?: unknown }).code === 0 ? "pass" : "fail";
}

function milvusPost(name: string, surface: string, route: string, body: object, extra: Partial<Capture> = {}): Capture {
  return {
    engine: "milvus",
    name,
    surface,
    method: "POST",
    path: `/v2/vectordb/${route}`,
    body: JSON.stringify(body),
    expect: "pass",
    ...extra,
  };
}

function milvusValues(manifest: MilvusManifest, collection: string, key: string | number): Record<string, unknown> {
  const row = manifest.databases.default?.[collection]?.sample.find((entry) => (entry.key ?? entry.seq) === key);
  if (row === undefined) throw new Error(`the Milvus manifest has no sample row ${key} of ${collection}`);
  return row.values;
}

/** A struct array's elements as the embedding list of one vector subfield. */
function embeddingListOf(elements: unknown, subfield: string): unknown[] {
  if (!Array.isArray(elements)) throw new Error(`the manifest holds no struct array with ${subfield}`);
  return elements.map((element) => (element as Record<string, unknown>)[subfield]);
}

const firstHit = (answer: unknown): Record<string, unknown> | undefined =>
  ((answer as { data?: Record<string, unknown>[] }).data ?? [])[0];

function milvusCaptures(manifest: MilvusManifest): Capture[] {
  const describe = Object.entries(manifest.databases).flatMap(([database, collections]) =>
    Object.keys(collections)
      .sort()
      .map((name) =>
        milvusPost(
          `describe-${database}-${name}`,
          `collections/describe of ${database}.${name}`,
          "collections/describe",
          {
            dbName: database,
            collectionName: name,
          },
        ),
      ),
  );
  const varchar = milvusValues(manifest, "docs_varchar", "vc-0000");
  const search = (
    name: string,
    surface: string,
    collectionName: string,
    annsField: string,
    data: unknown,
    outputField: string,
  ) =>
    milvusPost(name, surface, "entities/search", {
      collectionName,
      annsField,
      data: [data],
      outputFields: [outputField],
      limit: 3,
    });
  return [
    ...describe,
    milvusPost("query-docs_int64", "entities/query of docs_int64 seq 0 to 4 with vec", "entities/query", {
      collectionName: "docs_int64",
      filter: "seq < 5",
      outputFields: ["seq", "vec"],
      limit: 5,
    }),
    milvusPost(
      "query-docs_varchar",
      "entities/query of docs_varchar vc-0000 to vc-0004 with every vector field",
      "entities/query",
      {
        collectionName: "docs_varchar",
        filter: 'pk in ["vc-0000", "vc-0001", "vc-0002", "vc-0003", "vc-0004"]',
        outputFields: ["pk", "f16", "bf16", "bin", "sparse", "i8"],
        limit: 5,
      },
    ),
    milvusPost(
      "query-edge_values",
      "entities/query of every edge_values row with every vector field",
      "entities/query",
      {
        collectionName: "edge_values",
        filter: "id >= 1",
        outputFields: ["id", "label", "f32", "f16", "bf16", "bin", "i8", "sp"],
        limit: 10,
      },
    ),
    search(
      "search-cosine",
      "entities/search, COSINE, docs_int64.vec, the vector of seq 0",
      "docs_int64",
      "vec",
      milvusValues(manifest, "docs_int64", 0).vec,
      "seq",
    ),
    search(
      "search-l2-float16",
      "entities/search, L2, docs_varchar.f16, the vector of vc-0000",
      "docs_varchar",
      "f16",
      varchar.f16,
      "pk",
    ),
    search(
      "search-ip-bfloat16",
      "entities/search, IP, docs_varchar.bf16, the vector of vc-0000",
      "docs_varchar",
      "bf16",
      varchar.bf16,
      "pk",
    ),
    search(
      "search-hamming-binary",
      "entities/search, HAMMING, docs_varchar.bin, the bytes of vc-0000",
      "docs_varchar",
      "bin",
      varchar.bin,
      "pk",
    ),
    search(
      "search-l2-int8",
      "entities/search, L2, docs_varchar.i8, the vector of vc-0000",
      "docs_varchar",
      "i8",
      varchar.i8,
      "pk",
    ),
    search(
      "search-ip-sparse",
      "entities/search, IP, docs_varchar.sparse, the vector of vc-0000",
      "docs_varchar",
      "sparse",
      varchar.sparse,
      "pk",
    ),
    search(
      "search-bm25",
      "entities/search, BM25, fts.text_sparse, the text vector index",
      "fts",
      "text_sparse",
      "vector index",
      "id",
    ),
    milvusPost(
      "search-l2-origin",
      "entities/search, L2, edge_values.f32, (3,4) of the metric-probe row against the origin",
      "entities/search",
      {
        collectionName: "edge_values",
        annsField: "f32",
        data: [[0, 0, 0, 0]],
        filter: "id == 5",
        outputFields: ["id"],
        limit: 1,
      },
      {
        check: (answer) =>
          firstHit(answer)?.distance === 25 ? null : `answered ${JSON.stringify(firstHit(answer))}, not distance 25`,
      },
    ),
    milvusPost(
      "query-emb_list",
      "entities/query of every emb_list row with vec and its embedding list",
      "entities/query",
      {
        collectionName: "emb_list",
        filter: "id >= 1",
        outputFields: ["id", "vec", "chunks"],
        limit: 10,
      },
    ),
    milvusPost(
      "search-max-sim",
      "entities/search, MAX_SIM_COSINE, emb_list.chunks[emb], the embedding list of id 3",
      "entities/search",
      {
        collectionName: "emb_list",
        annsField: "chunks[emb]",
        data: [embeddingListOf(milvusValues(manifest, "emb_list", 3).chunks, "emb")],
        outputFields: ["id"],
        limit: 3,
      },
      {
        check: (answer) =>
          String(firstHit(answer)?.id) === "3" ? null : `answered ${JSON.stringify(firstHit(answer))}, not id 3 first`,
      },
    ),
    milvusPost(
      "search-non-finite",
      "entities/search, IP, edge_values.sp, the self-search of the 3.4e38 row",
      "entities/search",
      {
        collectionName: "edge_values",
        annsField: "sp",
        data: [milvusValues(manifest, "edge_values", 3).sp],
        filter: "id == 3",
        outputFields: ["id"],
        limit: 1,
      },
      { expect: "empty-body" },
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
    const answer = await send(capture.engine, capture.method, capture.path, capture.body);
    recorded.push({ capture, answer, outcome: outcomeOf(answer), date });
  }
  return recorded;
}

function problemsOf(recorded: readonly Recorded[]): string[] {
  return recorded.flatMap(({ capture, answer, outcome }) => {
    const where = `${capture.engine}/${capture.name}`;
    if (outcome !== capture.expect) {
      return [
        `${where}: expected ${capture.expect}, got ${outcome}: HTTP ${answer.status} ${answer.body.slice(0, 500)}`,
      ];
    }
    const why = outcome === "pass" && capture.check !== undefined ? capture.check(parse(answer.body)) : null;
    return why === null ? [] : [`${where}: ${why}`];
  });
}

function record(entry: Recorded, provenance: Provenance): object {
  const { capture, answer } = entry;
  return {
    $captured: {
      engine: capture.engine,
      image: provenance.image,
      digest: provenance.digest,
      version: provenance.version,
      date: entry.date,
      runtime: RUNTIME,
      surface: capture.surface,
      request: {
        method: capture.method,
        path: capture.path,
        headers: { authorization: "<token>" },
        body: capture.body ?? null,
      },
    },
    outcome: entry.outcome,
    payload: { status: answer.status, bodyBytes: answer.bodyBytes, body: answer.body },
  };
}

/** Where each engine's REST rows live in the captures, by the collection the expected cells name. */
const ROW_CAPTURES: Readonly<Record<Engine, Readonly<Record<string, string>>>> = {
  milvus: {
    "query-docs_int64": "default/docs_int64",
    "query-docs_varchar": "default/docs_varchar",
    "query-edge_values": "default/edge_values",
    "query-emb_list": "default/emb_list",
  },
};

function restRows(engine: Engine, recorded: readonly Recorded[]): Map<string, Record<string, unknown>[]> {
  const rows = new Map<string, Record<string, unknown>[]>();
  for (const entry of recorded) {
    const collection = ROW_CAPTURES[engine][entry.capture.name];
    if (entry.capture.engine !== engine || collection === undefined) continue;
    const result = (parse(entry.answer.body) as { data?: unknown }).data;
    rows.set(collection, (Array.isArray(result) ? result : []) as Record<string, unknown>[]);
  }
  return rows;
}

function restCell(row: Record<string, unknown>, field: string): unknown {
  // An embedding list, `<field>[<subfield>]`: REST answers the struct array as its elements.
  const subfield = /^(.+)\[(.+)\]$/.exec(field);
  if (subfield === null) return row[field];
  const elements = row[subfield[1]];
  return Array.isArray(elements)
    ? elements.map((element) => (element as Record<string, unknown>)[subfield[2]])
    : elements;
}

interface CrossCheck {
  readonly equal: number;
  readonly notComparable: readonly string[];
  readonly differs: readonly string[];
  readonly uncaptured: number;
}

function crossCheck(engine: Engine, cells: readonly ExpectedCell[], recorded: readonly Recorded[]): CrossCheck {
  const rows = restRows(engine, recorded);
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

/** expected-scores.json: the Milvus score REST cannot encode, derived from the manifest. */
function expectedScores(milvus: MilvusManifest): string {
  return serialiseFixture({
    $derived: { by: DERIVED.by, from: "milvus/manifest.json" },
    milvus: milvusNonFiniteScore(milvus),
  });
}

function assertNoSecret(name: string, text: string): void {
  for (const form of SECRET_FORMS) {
    if (text.includes(form)) throw new Error(`${name} would hold the credential this run sends: nothing written`);
  }
  if (/\\?"Milvus\\?"/.test(text))
    throw new Error(`${name} would hold the default password as a value: nothing written`);
  if (/-----BEGIN|PRIVATE KEY/.test(text))
    throw new Error(`${name} would hold a key or a certificate: nothing written`);
}

/** A run's report. */
interface RunReport {
  readonly runtime: string;
  readonly provenance: Readonly<Partial<Record<Engine, Provenance>>>;
  readonly crossCheck: Readonly<Partial<Record<Engine, Omit<CrossCheck, "differs">>>>;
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
  const engines = ENGINES;
  for (const engine of engines) requireHealthy(ENDPOINTS[engine].container);
  const pinned: Partial<Record<Engine, { image: string; digest: string }>> = {};
  const manifestText: Partial<Record<Engine, string>> = {};
  for (const engine of engines) {
    pinned[engine] = pinnedImage(ENDPOINTS[engine].container);
    manifestText[engine] = seedManifest(engine, pinned[engine] as { image: string; digest: string });
  }
  const milvus = parse(manifestText.milvus as string) as MilvusManifest;
  const provenance: Partial<Record<Engine, Provenance>> = {
    milvus: manifestProvenance("milvus", milvus, pinned.milvus as { image: string; digest: string }),
  };
  const recorded = await runCaptures(milvusCaptures(milvus));
  const problems = problemsOf(recorded);
  if (problems.length > 0) throw new Error(`Nothing written:\n${problems.join("\n")}`);
  const cells = { milvus: expectedMilvusCells(milvus) };
  const checks: Partial<Record<Engine, CrossCheck>> = {};
  for (const engine of engines) checks[engine] = crossCheck(engine, cells[engine].cells, recorded);
  const differing = engines.flatMap((engine) => checks[engine]?.differs ?? []);
  if (differing.length > 0)
    throw new Error(`A derived cell differs from REST; nothing written:\n${differing.join("\n")}`);

  const files = new Map<string, string>();
  files.set("milvus/manifest.json", manifestText.milvus as string);
  files.set(
    "milvus/expected-fields.json",
    serialiseFixture({ $derived: DERIVED, fields: expectedMilvusFields(milvus) }),
  );
  files.set("milvus/expected-cells.json", serialiseFixture({ $derived: DERIVED, ...cells.milvus }));
  files.set("expected-scores.json", expectedScores(milvus));
  for (const entry of recorded) {
    files.set(
      `${entry.capture.engine}/${entry.capture.name}.json`,
      serialiseFixture(record(entry, provenance[entry.capture.engine] as Provenance)),
    );
  }
  for (const [name, text] of files) assertNoSecret(name, text);
  for (const engine of engines) rmSync(path.join(OUT, engine), { recursive: true, force: true });
  for (const [name, text] of files) {
    const file = path.join(OUT, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const crossChecks: Partial<Record<Engine, Omit<CrossCheck, "differs">>> = {};
  for (const engine of engines) {
    const check = checks[engine] as CrossCheck;
    crossChecks[engine] = { equal: check.equal, notComparable: check.notComparable, uncaptured: check.uncaptured };
  }
  const report: RunReport = {
    runtime: RUNTIME,
    provenance,
    crossCheck: crossChecks,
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
      readonly engine: string;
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
  return ENGINES.flatMap((engine) =>
    readdirSync(path.join(OUT, engine))
      .filter((file) => file.endsWith(".json") && file !== "manifest.json" && !file.startsWith("expected-"))
      .sort()
      .map((file) => ({
        file: `${engine}/${file}`,
        record: JSON.parse(readFileSync(path.join(OUT, engine, file), "utf8")) as CapturedFile["record"],
      })),
  );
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

function renderReadme(): number {
  const report = JSON.parse(readFileSync(argument("--report"), "utf8")) as RunReport;
  const files = capturedFiles();
  const provenance = [
    "| Engine | Image | Digest | Server version | Captured | Runtime |",
    "|---|---|---|---|---|---|",
    ...ENGINES.map((engine) => {
      const own = files.filter(({ record: r }) => r.$captured.engine === engine).map(({ record: r }) => r.$captured);
      const dates = own.map((captured) => captured.date).sort();
      const runtimes = [...new Set(own.map((captured) => captured.runtime))].join(", ");
      return `| ${engine} | \`${own[0]?.image}\` | \`${own[0]?.digest}\` | ${own[0]?.version} | ${dates[0]} to ${dates.at(-1)} | ${runtimes} |`;
    }),
  ].join("\n");
  // An engine the report does not hold, after a one-engine run, keeps the lines the README holds for it.
  const file = path.join(OUT, "README.md");
  let readme = readFileSync(file, "utf8");
  const previous = blockOf(readme, "cross-check").split("\n");
  const row = (engine: Engine): string => {
    const check = report.crossCheck[engine];
    if (check !== undefined)
      return `| ${engine} | ${check.equal} | ${check.notComparable.length} | ${check.uncaptured} |`;
    const kept = previous.find((line) => line.startsWith(`| ${engine} |`));
    if (kept === undefined)
      throw new Error(`the report holds no cross-check of ${engine}, and the README none to keep`);
    return kept;
  };
  const notComparable = (engine: Engine): string[] => {
    const check = report.crossCheck[engine];
    if (check !== undefined) return check.notComparable.map((line) => `- ${engine}: ${line}.`);
    return previous.filter((line) => line.startsWith(`- ${engine}: `));
  };
  const cross = [
    "| Engine | Cells equal to REST as float32 | Cells REST answers in another shape | Cells no capture holds |",
    "|---|---|---|---|",
    ...ENGINES.map(row),
    "",
    ...ENGINES.flatMap(notComparable),
  ].join("\n");
  const catalog = [
    "| File | Outcome | Request | Surface |",
    "|---|---|---|---|",
    ...files.map(
      ({ file, record: r }) =>
        `| \`${file}\` | ${r.outcome} | \`${r.$captured.request.method} ${r.$captured.request.path}\` | ${r.$captured.surface} |`,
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
