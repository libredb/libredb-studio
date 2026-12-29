/**
 * One case of the host page benchmark (docs/TOOLCHAIN.md, "The host page benchmark"): a generated page answered through
 * the provider host, timed, with the memory it adds and the longest event-loop slice it holds.
 *
 * The rows are P-21's generator: row i is a pure function of i, in a narrow shape of 5 columns and a wide shape of 20,
 * in driver forms (a 64-bit integer as its decimal string, bytes as a `Buffer`, a `Date`), answered as they are by a
 * fake provider package's session. The case runs the production code: `runEditorQuery` (src/lib/api/editor-query.ts)
 * on the console target of a provider package's session (`entryConsoleTarget` in src/lib/api/session-target.ts), a
 * fake whose execute applies the page it is sent and answers its rows as a rows source, so the host core's execute
 * call, the SDK's pump with a turn of the event loop before and after every pull, and the facade's answer, whose rows are held as
 * text as the query route holds them, then the pieces that route sends (`rowAnswer` in src/lib/api/row-answer.ts).
 *
 * Every run asks for the case's whole page (`limit` set to its row count), as the UI asks for its largest page, and the
 * case checks before it times anything that the host answers every row the 32 MiB page holds, with a next page only
 * where the generated rows pass it (`assertWholePage`, `heldRows`), so a case never measures a page the default limit
 * cut. The legacy path it was once compared with
 * went in M18a (#3204). It defines no pump, source or measure of its own: tests/unit/host-page-benchmark.test.ts holds
 * that.
 *
 * Memory: the live heap after a forced gc and the buffers outside it, read at every turn the host yields while it pumps
 * and at the answer, minus the same with the case's rows built; the rows' own heap is reported beside it. Slice: the longest gap between
 * two `setImmediate` turns of a ticker while the installed host core's `executeCall` runs on the package session, with
 * the statement form its console target writes, on the process's one page budget as production runs it, the part of
 * the host path P-21's slice measured, each page released once it answered.
 */
import {
  type Column,
  deadlineSignal,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import { type EditorQueryBody, runEditorQuery } from "@/lib/api/editor-query";
import type { HeldRows } from "@/lib/api/held-rows";
import { type RowAnswer, rowAnswer } from "@/lib/api/row-answer";
import { type ConsoleTarget, entryConsoleTarget, type TargetEntry } from "@/lib/api/session-target";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { QueryPrepareOptions } from "@/lib/db/types";
import type { ConsoleSession } from "@/lib/provider-host/core/console";
import { hostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection } from "@/lib/types";

export type Shape = "narrow" | "wide";

/** P-21's row counts; `max` is the most rows a 32 MiB page holds. */
export const ROW_COUNTS = ["50", "500", "10000", "100000", "max"] as const;
export type RowCount = (typeof ROW_COUNTS)[number];

/** P-21's warm-ups and repetitions per row count. */
export const REPETITIONS: Readonly<Record<RowCount, { readonly warmup: number; readonly reps: number }>> = {
  "50": { warmup: 50, reps: 300 },
  "500": { warmup: 20, reps: 100 },
  "10000": { warmup: 3, reps: 25 },
  "100000": { warmup: 2, reps: 9 },
  max: { warmup: 2, reps: 9 },
};

/** What one case reports, one JSON line on the child's standard output. */
export interface CaseReport {
  readonly runtime: string;
  readonly shape: Shape;
  readonly rowsArg: RowCount;
  readonly rows: number;
  readonly reps: number;
  readonly answerBytes: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  /** The live memory the host adds beside the case's rows, its buffers outside the heap included, in MiB. */
  readonly heapAddedMiB: number;
  /** The live heap the case's generated rows hold, in MiB. */
  readonly rowsHeapMiB: number;
  /** The longest event-loop slice while the host's execute call ran, in ms. */
  readonly sliceMaxMs: number;
}

// ---- P-21's deterministic generator: row i is a pure function of i ----

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ["lo", "re", "mi", "da", "ta", "ne", "su", "ko", "ra", "vi", "pe", "an", "or", "el", "us", "it"];

function text(random: () => number, min: number, max: number): string {
  const target = min + Math.floor(random() * (max - min + 1));
  const words: string[] = [];
  let length = 0;
  while (length < target) {
    const count = 1 + Math.floor(random() * 4);
    let word = "";
    for (let k = 0; k < count; k += 1) word += SYLLABLES[Math.floor(random() * SYLLABLES.length)];
    words.push(word);
    length += word.length + 1;
  }
  return words.join(" ").slice(0, target);
}

function bytes(random: () => number, count: number): Buffer {
  const buffer = Buffer.alloc(count);
  for (let k = 0; k < count; k += 1) buffer[k] = Math.floor(random() * 256);
  return buffer;
}

const STATUS = ["active", "pending", "closed", "archived", "failed"];
const REGION = ["eu-west-1", "us-east-1", "ap-south-1", "sa-east-1"];
const T0 = Date.UTC(2024, 0, 1);

export const COLUMNS: Readonly<Record<Shape, readonly string[]>> = {
  narrow: ["id", "name", "status", "amount", "created_at"],
  wide: [
    "id",
    "account_id",
    "score",
    "active",
    "code",
    "title",
    "body",
    "email",
    "status",
    "created_at",
    "updated_at",
    "deleted_at",
    "checksum",
    "payload",
    "attrs",
    "note",
    "qty",
    "price",
    "ratio",
    "region",
  ],
};

/** The cells of row `index` in driver forms. */
function cells(shape: Shape, index: number): unknown[] {
  const random = rng(0x9e3779b9 ^ Math.imul(index + 1, 0x85ebca6b));
  if (shape === "narrow") {
    return [
      index + 1,
      text(random, 8, 24),
      STATUS[Math.floor(random() * 5)],
      Math.round(random() * 1e6) / 100,
      new Date(T0 + Math.floor(random() * 3e10)),
    ];
  }
  const created = T0 + Math.floor(random() * 3e10);
  return [
    (BigInt("9000000000000000000") + BigInt(index) * BigInt(7919)).toString(),
    Math.floor(random() * 2_000_000),
    index % 1000 === 999 ? Number.NaN : Math.round(random() * 1e4) / 100,
    random() < 0.5,
    text(random, 20, 40),
    text(random, 20, 200),
    text(random, 20, 2000),
    `${text(random, 6, 12).replaceAll(" ", ".")}@example.test`,
    STATUS[Math.floor(random() * 5)],
    new Date(created),
    new Date(created + Math.floor(random() * 1e9)),
    random() < 0.8 ? null : new Date(created + Math.floor(random() * 2e9)),
    bytes(random, 16),
    bytes(random, 32 + Math.floor(random() * 225)),
    {
      tags: [text(random, 3, 8), text(random, 3, 8), text(random, 3, 8)],
      meta: {
        source: REGION[Math.floor(random() * 4)],
        retries: Math.floor(random() * 5),
        nested: { flag: random() < 0.5, ratio: Math.round(random() * 1000) / 1000 },
      },
      version: 1 + Math.floor(random() * 9),
    },
    random() < 0.5 ? null : text(random, 20, 500),
    random() < 0.3 ? null : Math.floor(random() * 10000),
    (Math.floor(random() * 1e8) / 100).toFixed(2),
    random() < 0.3 ? null : random(),
    REGION[Math.floor(random() * 4)],
  ];
}

/** Row `index` as an object keyed by the shape's columns. */
function objectRow(shape: Shape, index: number): Record<string, unknown> {
  const values = cells(shape, index);
  const row: Record<string, unknown> = {};
  COLUMNS[shape].forEach((column, k) => {
    row[column] = values[k];
  });
  return row;
}

/** The size of `row` as the host's page budget measures it. */
function rowBytes(shape: Shape, row: Record<string, unknown>): number {
  return encodedRowBytes(COLUMNS[shape].map((column) => row[column]));
}

/**
 * The rows of a case: `count` rows, or for `max` every row while their size, as the host's page budget measures it,
 * stays within 32 MiB, so the host answers the whole page.
 */
export function generateRows(shape: Shape, count: RowCount | number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  if (count !== "max") {
    for (let index = 0; index < Number(count); index += 1) rows.push(objectRow(shape, index));
    return rows;
  }
  let size = 0;
  for (let index = 0; ; index += 1) {
    const row = objectRow(shape, index);
    size += rowBytes(shape, row);
    if (size > PAGE_MAX_BYTES) return rows;
    rows.push(row);
  }
}

/**
 * How many of `rows` the host's 32 MiB page holds, by the page budget's measure: all of them, except where the
 * generated rows pass the budget (wide 100,000), where the host answers the rows before the one that passes it and
 * says a next page exists.
 */
export function heldRows(shape: Shape, rows: readonly Record<string, unknown>[]): number {
  let size = 0;
  for (let index = 0; index < rows.length; index += 1) {
    size += rowBytes(shape, rows[index] as Record<string, unknown>);
    if (size > PAGE_MAX_BYTES) return index;
  }
  return rows.length;
}

// ---- the host path: a fake provider package's session ----

// A type id no engine is served under: the connection's type is never resolved, since the host's session is handed to
// its console target directly. The id only names the connection in the scrub.
const CONNECTION = {
  id: "bench",
  name: "Bench",
  type: "bench",
  createdAt: new Date(0),
} as unknown as DatabaseConnection;
const SCRUB = providerTextScrub(CONNECTION, "any");
const STATEMENT = "SELECT * FROM bench";

/** The run's options: the whole page of `rows`, so the default limit never cuts a case. */
function wholePage(rows: readonly unknown[]): QueryPrepareOptions {
  return { limit: rows.length };
}

/** What a whole page is told by of an answer's body: how many rows it holds, and whether a next page exists. */
export interface AnswerBody {
  readonly rows: { readonly length: number };
  readonly pagination: { readonly hasMore: boolean };
}

/**
 * A provider package's session whose execute applies the page it is sent to `rows` and answers that page as one rows
 * source, its columns the shape's with no declared type; it offers no other call. Its rows are lists of cells, as a
 * driver hands them, before the execute runs: making them of the case's records inside it held the loop for 26 ms with
 * 100,000 wide rows, and the slice read there is the host's.
 */
function packageSession(shape: Shape, rows: Record<string, unknown>[]): ConsoleSession {
  const columns: readonly Column[] = COLUMNS[shape].map((name) => ({ name }));
  const cells = rows.map((row) => COLUMNS[shape].map((column) => row[column]));
  return {
    calls: {
      console: {
        execute: { honours: ["limit", "offset"] } as ConsoleSession["calls"]["console"]["execute"],
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    },
    readOnlyStatements: false,
    execute: async (request: ExecuteRequest): Promise<ExecuteAnswer> => {
      const page = request.page as { readonly limit: number; readonly offset: number };
      const answered = cells.slice(page.offset, page.offset + page.limit);
      return { results: [rowsSource(columns, answered)], warnings: [], executionTimeMs: 12, pageApplied: true };
    },
  };
}

/**
 * The console target of a provider package's session over `rows`: an entry of the session, as the provider factory's
 * cache holds one, whose engine record holds the two fields a statement's run reads of it (`packageStatement` in
 * src/lib/api/session-target.ts): no host paging, so the session is sent the page, and the grant of its own words a
 * record with no register row holds, which no warning reaches, since the session answers none.
 */
function hostTarget(shape: Shape, rows: Record<string, unknown>[]): ConsoleTarget {
  const entry = {
    opened: { form: "session", session: packageSession(shape, rows), env: envReader([], () => undefined) },
    engine: { paging: null, grants: { ownWords: "code-only" } },
    running: 0,
    lastUsed: 0,
  } as unknown as TargetEntry;
  return entryConsoleTarget(entry, { ...CONNECTION, queryTimeout: 600_000 } as unknown as EngineConnection);
}

/** The answer of one request, as the query route opens it. */
const answerOf = (): RowAnswer => rowAnswer(new AbortController().signal, "bench");

/** The host's answer body: `runEditorQuery`'s, its rows held by `answer`. */
async function hostBody(
  answer: RowAnswer,
  shape: Shape,
  rows: Record<string, unknown>[],
): Promise<EditorQueryBody<HeldRows>> {
  const { body } = await runEditorQuery(hostTarget(shape, rows), {
    statement: STATEMENT,
    options: wholePage(rows),
    rows: answer.rows,
    signal: new AbortController().signal,
    route: "bench",
    scrub: SCRUB,
  });
  return body;
}

/** The host's answer: `runEditorQuery`'s body as the route sends it. */
async function hostResponse(shape: Shape, rows: Record<string, unknown>[]): Promise<Response> {
  const answer = answerOf();
  return answer.json(await hostBody(answer, shape, rows));
}

/** The host's answer text. */
export async function hostText(shape: Shape, rows: Record<string, unknown>[]): Promise<string> {
  return (await hostResponse(shape, rows)).text();
}

/** The bytes of the host's answer, each piece let go of once it was taken, as a client that reads it takes them. */
async function hostBytes(shape: Shape, rows: Record<string, unknown>[]): Promise<number> {
  const { body } = await hostResponse(shape, rows);
  let taken = 0;
  for await (const piece of body as ReadableStream<Uint8Array>) taken += piece.length;
  return taken;
}

/**
 * Checks that `body` is the whole page asked for over `generated` rows: the `held` rows the page budget holds (see
 * `heldRows`), and a next page exactly when `held` is fewer than `generated`.
 *
 * @throws {Error} When the answer holds another number of rows, or its next page is not the one the rows imply.
 */
export function assertWholePage(body: AnswerBody, generated: number, held: number): void {
  if (body.rows.length !== held) {
    throw new Error(`The host answered ${body.rows.length} of ${held} rows, not the whole page.`);
  }
  const cut = held < generated;
  if (body.pagination.hasMore !== cut) {
    throw new Error(
      cut
        ? `The host answered the ${held} of ${generated} rows its page holds but did not say there is a next page.`
        : `The host answered all ${generated} rows but did not say there is no next page.`,
    );
  }
}

/**
 * The longest gap between two `setImmediate` turns of a ticker while the host's execute call runs on the package
 * session, with the statement form its console target writes for the editor's statement.
 */
async function executeSlice(shape: Shape, rows: Record<string, unknown>[]): Promise<number> {
  const answer = answerOf();
  const form = hostTarget(shape, rows).statement({
    statement: STATEMENT,
    options: wholePage(rows),
    rows: answer.rows,
    scrub: SCRUB,
    route: "bench",
  });
  const deadline = Date.now() + 600_000;
  let running = true;
  let last = performance.now();
  let longest = 0;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  const record = await hostCore().executeCall(
    form.session,
    { statement: form.statement, page: form.page },
    { deadline, signal: deadlineSignal(deadline), env: envReader([], () => undefined) },
    form.pumpLimits,
    { late: () => {}, cancelFailed: () => {} },
  );
  running = false;
  if (record.kind !== "page") throw new Error(`The host's execute call answered ${record.kind}, not a page.`);
  record.release();
  answer.end();
  return Math.max(longest, performance.now() - last);
}

// ---- one case in a fresh child ----

const runtime = globalThis as unknown as { gc?: () => void };

function collect(): void {
  if (runtime.gc === undefined) throw new Error("No gc: run the case under node --expose-gc.");
  runtime.gc();
  runtime.gc();
}

function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1))] as number;
}

/** The live heap after the last gc, and the buffers outside it, in bytes. */
function live(): number {
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
}

/**
 * The live memory the host adds over `rows`, read after a forced gc at every turn the host yields and at the answer.
 * The sample scheduled for the turn after the answer is cleared, so no forced gc of this reading runs inside the
 * slice read next: a pending one held the first slice of the wide 100,000-row case for two full collections, about
 * 85 ms with that case's rows live.
 */
export async function heapAdded(shape: Shape, rows: Record<string, unknown>[]): Promise<number> {
  collect();
  const base = live();
  let peak = base;
  let pending: NodeJS.Immediate | undefined;
  const sample = () => {
    collect();
    peak = Math.max(peak, live());
    pending = setImmediate(sample);
  };
  pending = setImmediate(sample);
  const answer = await hostResponse(shape, rows);
  clearImmediate(pending);
  collect();
  peak = Math.max(peak, live());
  if ((await answer.text()).length === 0) throw new Error("The answer is empty.");
  return (peak - base) / 2 ** 20;
}

/**
 * Checks the host's answer over `rows` with `assertWholePage`, in a function of its own: a body awaited in `runCase`
 * itself stayed referenced from its frame while `heapAdded` read its base and was released once `runCase` suspended,
 * which took the answer's size off the reading (narrow 100,000: 0.0 MiB in place of 11.6, measured under Node 24).
 */
async function checkWholePage(shape: Shape, rows: Record<string, unknown>[]): Promise<void> {
  const answer = answerOf();
  assertWholePage(await hostBody(answer, shape, rows), rows.length, heldRows(shape, rows));
  answer.end();
}

/**
 * Runs one case, `--shape` and `--rows`, from `argv`, and answers its report: the rows' own heap, the host's answer
 * checked to be the whole page, then the heap the host adds, the slice, and the timed repetitions after warm-up, each
 * after a forced gc.
 *
 * @throws {Error} When the host does not answer the whole page asked for, or an argument is not one the benchmark defines.
 */
export async function runCase(argv: readonly string[]): Promise<CaseReport> {
  const args = new Map<string, string>();
  for (let index = 0; index + 1 < argv.length; index += 2) args.set(argv[index].replace(/^--/, ""), argv[index + 1]);
  const shape = args.get("shape") as Shape;
  const rowsArg = args.get("rows") as RowCount;
  if (args.size !== 2 || !(shape in COLUMNS) || !ROW_COUNTS.includes(rowsArg)) {
    throw new Error(`Not a benchmark case: ${argv.join(" ")}`);
  }
  const { warmup, reps } = REPETITIONS[rowsArg];
  collect();
  const empty = process.memoryUsage().heapUsed;
  const rows = generateRows(shape, rowsArg);
  collect();
  const rowsHeapMiB = (process.memoryUsage().heapUsed - empty) / 2 ** 20;

  await checkWholePage(shape, rows);

  const heapAddedMiB = await heapAdded(shape, rows);
  let sliceMaxMs = 0;
  for (let k = 0; k < reps; k += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run at a time: a slice is read on an otherwise idle loop.
    sliceMaxMs = Math.max(sliceMaxMs, await executeSlice(shape, rows));
  }

  const times: number[] = [];
  let answerBytes = 0;
  for (let k = 0; k < warmup + reps; k += 1) {
    collect();
    const started = performance.now();
    // oxlint-disable-next-line no-await-in-loop -- one timed run at a time, each after its own forced gc.
    answerBytes = await hostBytes(shape, rows);
    const elapsed = performance.now() - started;
    if (k >= warmup) times.push(elapsed);
  }

  return {
    runtime: `node ${process.version}`,
    shape,
    rowsArg,
    rows: rows.length,
    reps,
    answerBytes,
    medianMs: quantile(times, 0.5),
    p95Ms: quantile(times, 0.95),
    heapAddedMiB,
    rowsHeapMiB,
    sliceMaxMs,
  };
}
