#!/usr/bin/env bun
/**
 * Asks the model of a running Studio the tasks of measurement protocol 2 (#3893), over Studio's routes.
 *
 *   bun --env-file=<file> scripts/agent-model-protocol.ts ask --studio <url> --server "<name version>" --out <folder>
 *   bun scripts/agent-model-protocol.ts table --out <folder of the model>
 *
 * `ask` signs in with `ADMIN_PASSWORD` (and `ADMIN_EMAIL`, admin@libredb.org without it) from the environment, refuses
 * a window that is not the protocol's, and asks until each task has five passes in a row or cannot reach them within ten runs. It writes into
 * `<folder>/<model>-<window>/`:
 *
 * - `measurement.json`: the model, its window and server, and the hash of the key.
 * - `runs/<number>-<task>-<database>.json`: the run as Studio recorded it, the rows of its results, which Studio holds
 *   for an hour, and the rows of its final statement when it was executed again. `.stream.ndjson` beside it is the
 *   stream.
 * - `to-read.md`: what a person reads, run by run, with a place for each verdict.
 * - `table.md`: the numbers, and one line for each run.
 *
 * Called again it goes on where it stopped: it asks nothing it has, and follows an answer that was still written.
 * `table` reads the verdicts and writes `table.md` again. When a verdict changed what is still open, `ask` asks on.
 *
 * Options of `ask`: `--window <tokens>` for a larger window than the key's, and `--connection <database>=<id>` for
 * another connection than the key names, with the same engine. The database on which suggested queries are run keeps the
 * key's. It never starts or stops a model server.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AgentAttachment } from "../src/lib/agent/attachments";
import { ApiErrorCode } from "../src/lib/api/error-codes";
import { inspectAgentStatement } from "../src/lib/db/operations/statement-guard";
import { classifySelectPrefix } from "../src/lib/sql/select-prefix";
import { type JudgedRun, type Served, statementToRunAgain } from "./agent-model-judge";
import {
  type AskedTask,
  conversationOf,
  judgementOf,
  type KeptRun,
  lineOf,
  nextQuestion,
  type NextQuestion,
  type Outcome,
  outcomesOf,
  type ProtocolKey,
  readingHead,
  readingOf,
  runsIn,
  tableOf,
  taskOf,
  verdictsIn,
} from "./agent-model-protocol-runs";

const KEY_FILE = path.resolve(import.meta.dir, "../tests/fixtures/agent/model-protocol/key.json");
const DEFAULT_EMAIL = "admin@libredb.org";

/** Longer than a question may take on the server, 900 seconds, with the time a model needs to load. */
const ANSWER_DEADLINE_MS = 25 * 60_000;
const REQUEST_TIMEOUT_MS = 180_000;
const MOST_WAITS = 20;
/** A model server that is gone stays gone, so the driver stops after this many runs in a row that do not count. */
const MOST_UNCOUNTED_IN_A_ROW = 3;

type Fields = Readonly<Record<string, unknown>>;

/** What the driver is given from outside, so a test needs no process. */
export interface Outside {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  readonly pause: (ms: number) => Promise<void>;
}

class Studio {
  private cookie = "";

  constructor(
    private readonly base: string,
    private readonly signIn: { readonly email: string; readonly password: string },
    private readonly pause: Outside["pause"],
  ) {}

  /** Signs in. A refusal says its status and Studio's words, and never what was sent. */
  async enter(): Promise<void> {
    const response = await this.send("POST", "/api/auth/login", this.signIn);
    if (!response.ok) throw new Error(`Studio refused the sign-in: ${response.status} ${await response.text()}`);
    this.cookie = response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
  }

  /** One request. It waits where Studio's rate limit says so, and signs in again when the session has ended. */
  async ask(method: string, route: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
    for (let waits = 0; ; waits += 1) {
      const response = await this.send(method, route, body, timeoutMs);
      if (waits === MOST_WAITS || (response.status !== 429 && response.status !== 401)) return response;
      await response.body?.cancel();
      if (response.status === 401) await this.enter();
      else await this.pause(Number(response.headers.get("retry-after") ?? "10") * 1000);
    }
  }

  /** The body of a request that has to succeed. */
  async read(method: string, route: string, body?: unknown): Promise<Fields> {
    const response = await this.ask(method, route, body);
    if (!response.ok) throw new Error(`${method} ${route} was answered ${response.status}: ${await response.text()}`);
    return (await response.json()) as Fields;
  }

  private async send(method: string, route: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
    try {
      return await fetch(this.base + route, {
        method,
        headers: { "content-type": "application/json", origin: this.base, cookie: this.cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`Studio at ${this.base} did not answer: ${(error as Error).message}`, { cause: error });
    }
  }
}

interface Measurement extends Served {
  readonly server: string;
  readonly keySha256: string;
}

/** The files of one model. */
class Folder {
  constructor(readonly at: string) {}

  /** Written beside its place and moved there, so an interruption leaves the old file or the new one. */
  write(name: string, text: string): void {
    const file = path.join(this.at, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.part`, text);
    renameSync(`${file}.part`, file);
  }

  read(name: string): string | null {
    const file = path.join(this.at, name);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  }

  keep(run: KeptRun): void {
    this.write(`${fileOf(run)}.json`, `${JSON.stringify(run, null, 1)}\n`);
  }

  runs(): KeptRun[] {
    const folder = path.join(this.at, "runs");
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(path.join(folder, name), "utf8")) as KeptRun)
      .sort((a, b) => a.number - b.number);
  }
}

const fileOf = ({ number, task, database }: KeptRun): string =>
  `runs/${String(number).padStart(3, "0")}-${task}-${database}`;

function readKey(): { readonly key: ProtocolKey; readonly sha256: string } {
  const text = readFileSync(KEY_FILE, "utf8");
  return { key: JSON.parse(text) as ProtocolKey, sha256: createHash("sha256").update(text).digest("hex") };
}

/** The attachment a person makes by selecting everything in a tab. */
export function tabOf(text: string): AgentAttachment {
  const lines = text.split("\n");
  return {
    kind: "editor-text",
    tab: { id: "protocol-2", name: "Query 1", textHash: createHash("sha256").update(text).digest("hex") },
    range: {
      startLine: 1,
      startColumn: 1,
      endLine: lines.length,
      endColumn: (lines.at(-1) as string).length + 1,
    },
    whole: true,
    text,
  };
}

interface Followed {
  readonly report: { readonly record: JudgedRun };
  readonly stream: string;
}

/** Follows an answer to its end. Each request of the stream starts at the first line, so a cut one is asked again. */
async function follow(studio: Studio, runId: string, outside: Outside): Promise<Followed> {
  const route = `/api/agent/runs/${runId}`;
  const deadline = Date.now() + ANSWER_DEADLINE_MS;
  for (;;) {
    let stream = "";
    try {
      const response = await studio.ask("GET", `${route}/stream`, undefined, Math.max(1, deadline - Date.now()));
      stream = await response.text();
    } catch (error) {
      outside.log(`The stream of ${runId} was cut: ${(error as Error).message}`);
    }
    const report = (await studio.read("GET", route)) as unknown as Followed["report"];
    if (report.record.events.some(({ kind }) => kind === "run-finished")) return { report, stream };
    if (Date.now() >= deadline) {
      await studio.read("DELETE", route);
      throw new Error(`${runId} had no answer after ${ANSWER_DEADLINE_MS / 60_000} minutes and was stopped.`);
    }
    await outside.pause(2_000);
  }
}

/** The rows of an answer of Studio, each in the order of its columns. */
function rowsOf(result: unknown): readonly (readonly unknown[])[] {
  const { rows, fields } = result as { readonly rows: readonly Fields[]; readonly fields: readonly string[] };
  return rows.map((row) => fields.map((field) => row[field]));
}

type Again = NonNullable<KeptRun["ended"]>["again"];

/**
 * What a statement gave when it was run again. Its own refusal by the database is a result. Any other answer, such as
 * one of a Studio that restarts, says nothing about the statement: it is thrown, and the next call asks again.
 */
async function rowsOrRefusal(
  response: Response,
  isRefusal: (answer: Fields) => boolean,
  resultOf: (answer: Fields) => unknown,
): Promise<Again> {
  const text = await response.text();
  if (response.ok) return { rows: rowsOf(resultOf(JSON.parse(text) as Fields)) };
  if (response.status === 400) {
    const answer = JSON.parse(text) as Fields;
    if (isRefusal(answer)) return { error: String(answer.error) };
  }
  throw new Error(`A statement could not be run again: ${response.status} ${text}`);
}

/**
 * Runs a statement that Studio has not run, a suggested one. Studio runs again read-only only what an answer has read,
 * and not every engine has a transaction to roll back, so what is sent is only what the agent itself might read: the
 * agent's own guard reads the statement first. The guard is no boundary, so it is sent only to the sample the key
 * names, whose engine has no query that writes (`refuseOtherDatabases`).
 */
async function runSuggested(studio: Studio, connectionId: string, sql: string): Promise<Again> {
  const refused =
    inspectAgentStatement(sql) ?? (classifySelectPrefix(sql) === null ? "it leads with neither SELECT nor WITH" : null);
  if (refused !== null) return { error: `it was not run: ${refused}` };
  const response = await studio.ask("POST", "/api/db/query", { connectionId, sql, confirmation: "ask" });
  return rowsOrRefusal(
    response,
    ({ code }) => code === ApiErrorCode.QUERY_ERROR,
    (answer) => answer,
  );
}

/** Executes the final statement of the answer again, where the task is judged by its rows. */
async function runAgain(
  studio: Studio,
  task: AskedTask,
  database: string,
  connectionId: string,
  conversation: readonly { readonly runId: string; readonly record: JudgedRun }[],
): Promise<Again> {
  if (task.databases[database]?.readings === undefined) return undefined;
  const statement = statementToRunAgain(conversation.map(({ record }) => record));
  if (statement === null) return undefined;
  const { sql, result } = statement;
  if (result === undefined) return runSuggested(studio, connectionId, sql);
  const { runId } = conversation[result.run];
  const response = await studio.ask("POST", `/api/agent/runs/${runId}/results/${result.correlationId}/read`);
  return rowsOrRefusal(
    response,
    ({ reason }) => reason === "statement-failed",
    ({ result: read }) => read,
  );
}

const NO_LONGER_HELD = 410;

/** The rows of every result the run stored, as Studio answers them. One it no longer holds is kept as that answer. */
async function resultsOf(studio: Studio, runId: string, { events }: JudgedRun) {
  const results: { correlationId: string; answer: unknown }[] = [];
  for (const { kind, artifact } of events) {
    if (kind !== "tool-completed" || artifact === undefined) continue;
    const { correlationId } = artifact;
    const route = `/api/agent/runs/${runId}/artifacts/${correlationId}`;
    const response = await studio.ask("GET", route);
    if (!response.ok && response.status !== NO_LONGER_HELD) {
      throw new Error(`GET ${route} was answered ${response.status}: ${await response.text()}`);
    }
    results.push({ correlationId, answer: await response.json() });
  }
  return results;
}

/** The seconds from the first entry of a run to its last. */
function secondsOf({ events }: JudgedRun): number {
  const times = events.map((event) => (event as unknown as { readonly atMs: number }).atMs);
  return Math.round((Math.max(...times) - Math.min(...times)) / 100) / 10;
}

/** The number of the last turn whose text was streamed. */
function turnsOf(stream: string): number | undefined {
  const turns = stream
    .split("\n")
    .filter((line) => line.startsWith('{"kind":"answer-text"'))
    .map((line) => (JSON.parse(line) as { readonly turn: number }).turn);
  return turns.length === 0 ? undefined : Math.max(...turns);
}

interface Asking {
  readonly studio: Studio;
  readonly folder: Folder;
  readonly key: ProtocolKey;
  readonly connections: Readonly<Record<string, string>>;
  readonly outside: Outside;
}

/** Follows a run that was asked, keeps everything about it and answers it whole. */
async function finish(asking: Asking, runs: readonly KeptRun[], run: KeptRun): Promise<KeptRun> {
  const { studio, folder, key, connections, outside } = asking;
  const { report, stream } = await follow(studio, run.runId, outside);
  const { record } = report;
  folder.write(`${fileOf(run)}.stream.ndjson`, stream);
  const conversation = [
    ...conversationOf(key, runs, run)
      .slice(0, -1)
      .flatMap(({ runId, ended }) => (ended === undefined ? [] : [{ runId, record: ended.report.record }])),
    { runId: run.runId, record },
  ];
  const results = await resultsOf(studio, run.runId, record);
  const again = await runAgain(studio, taskOf(key, run.task), run.database, connections[run.database], conversation);
  const ended: KeptRun = {
    ...run,
    ended: { report, seconds: secondsOf(record), turns: turnsOf(stream), results, again },
  };
  folder.keep(ended);
  return ended;
}

/** Writes what a person reads for each run that has no place in the file yet, and never touches what stands there. */
function addReadings({ folder, key }: Asking, served: Served, runs: readonly KeptRun[]): void {
  const before = folder.read("to-read.md") ?? `${readingHead(served.model, served.contextWindow)}\n`;
  const present = new Set(runsIn(before));
  const added = runs.filter((run) => run.ended !== undefined && !present.has(run.number));
  if (added.length === 0) return;
  folder.write("to-read.md", before + added.map((run) => readingOf(key, served, runs, run)).join(""));
}

/**
 * Opens the run of `next` and keeps it. A further question that Studio opened without the one before it says nothing
 * about the model, so it is stopped and thrown. It is kept as refused: Studio hands on what stands before it in its
 * conversation, so from then on that conversation is without its first question.
 *
 * It is asked in the conversation, as a person asks it, also when it is asked again: the model then reads that the run
 * that was cut had no answer.
 */
async function openRun({ studio, folder, key, connections }: Asking, next: NextQuestion): Promise<KeptRun> {
  const { base, number, database, round } = next;
  const task = taskOf(key, next.task);
  const opened = await studio.read("POST", "/api/agent/runs", {
    objective: task.question,
    connectionId: connections[database],
    permission: task.permission,
    ...(base === undefined ? {} : { conversationId: base.runId }),
    ...(task.attachment === undefined ? {} : { attachments: [tabOf(task.attachment)] }),
  });
  const runId = String(opened.runId);
  const refused = base === undefined ? undefined : refusalOf(opened.thread as OpenedThread, base.runId);
  const run: KeptRun = { number, task: next.task, database, round, runId, askedAt: new Date().toISOString(), refused };
  folder.keep(run);
  if (refused === undefined) return run;
  await studio.read("DELETE", `/api/agent/runs/${runId}`);
  throw new Error(`Studio opened a further question without the question before it (${refused}), so it was stopped.`);
}

/** The conversation a run was opened in, as Studio answers it. */
interface OpenedThread {
  readonly threadId: string;
  readonly steps: readonly { readonly runId: string }[];
  readonly declined?: string;
}

/** Why a run does not continue the question `runId`, or undefined where it does. */
function refusalOf({ threadId, steps, declined }: OpenedThread, runId: string): string | undefined {
  if (declined !== undefined) return declined;
  if (threadId !== runId) return "it began another conversation";
  return steps.some((step) => step.runId === runId) ? undefined : "its conversation does not hold that question";
}

async function askAll(asking: Asking, measurement: Measurement): Promise<number> {
  const { folder, key, outside } = asking;
  let uncounted = 0;
  for (;;) {
    const runs = folder.runs();
    addReadings(asking, measurement, runs);
    // Read each time, because a person may read while the driver asks.
    const verdicts = verdictsIn(folder.read("to-read.md") ?? "");
    const open = runs.find(({ ended, refused }) => ended === undefined && refused === undefined);
    let run: KeptRun;
    if (open === undefined) {
      const outcomes = outcomesOf(key, measurement, runs, verdicts);
      folder.write("table.md", tableOf(measurement, key, runs, verdicts));
      const next = nextQuestion(key, runs, outcomes);
      if (next === null) {
        outside.log(`Every task is done. Read ${path.join(folder.at, "to-read.md")}, then call "table".`);
        return 0;
      }
      run = await openRun(asking, next);
    } else {
      outside.log(`Following run ${open.number} again, which was asked before.`);
      run = open;
    }

    const whole = [...runs.filter(({ number }) => number !== run.number), await finish(asking, runs, run)];
    const last = whole.at(-1) as KeptRun;
    const outcome = outcomesOf(key, measurement, whole, verdicts).get(last.number) as Outcome;
    outside.log(lineOf(key, measurement, whole, last, outcome, undefined));
    const { counts } = judgementOf(key, measurement, whole, last);
    uncounted = counts.ok ? 0 : uncounted + 1;
    if (counts.name === "served" && !counts.ok) {
      addReadings(asking, measurement, whole);
      const { model, contextWindow } = measurement;
      throw new Error(`The run was not served as measured: ${counts.detail}. Serve ${model} with ${contextWindow}.`);
    }
    if (uncounted === MOST_UNCOUNTED_IN_A_ROW) {
      addReadings(asking, measurement, whole);
      throw new Error(`${uncounted} runs in a row did not count. The last one: ${counts.detail}.`);
    }
  }
}

/** Reads the model with its window, and refuses any other window than `contextWindow`, or one nobody measured. */
async function servedModel(studio: Studio, contextWindow: number): Promise<string> {
  const { model, window } = (await studio.read("GET", "/api/agent/window")) as {
    readonly model: string;
    readonly window?: { readonly total: number; readonly basis: string };
  };
  if (window === undefined) {
    throw new Error(`${model} is not in the memory of its server, so it has no window yet. Load it and call again.`);
  }
  if (window.basis === "assumed") {
    throw new Error(
      `The model server of ${model} states no window, so Studio assumes ${window.total} tokens. Check that the model server runs.`,
    );
  }
  if (window.total !== contextWindow || window.basis !== "served") {
    throw new Error(
      `${model} has a window of ${window.total} tokens (${window.basis}). The measurement needs ${contextWindow} that the model server states.`,
    );
  }
  return model;
}

/** The databases on which a suggested query is run. */
const suggestedOn = (key: ProtocolKey): string[] =>
  key.tasks.filter(({ passes }) => passes === "suggestion").flatMap(({ databases }) => Object.keys(databases));

/** Refuses a connection that Studio does not offer, or whose engine is not the one the key's answers were read with. */
async function refuseOtherDatabases(
  studio: Studio,
  key: ProtocolKey,
  used: Readonly<Record<string, string>>,
): Promise<void> {
  const { connections } = (await studio.read("GET", "/api/connections/managed")) as {
    readonly connections: readonly { readonly id: string; readonly type: string }[];
  };
  for (const [database, id] of Object.entries(used)) {
    const engine = connections.find((connection) => connection.id === id)?.type;
    if (engine === key.engines[database]) continue;
    throw new Error(
      `${database}: Studio's connection ${id} is ${engine ?? "not there"}, not ${key.engines[database]}.`,
    );
  }
}

function required(name: string, value: string | undefined): string {
  if (value === undefined || value === "") throw new Error(`${name} is missing.`);
  return value;
}

async function ask(args: readonly string[], outside: Outside): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      studio: { type: "string" },
      out: { type: "string" },
      server: { type: "string" },
      window: { type: "string" },
      connection: { type: "string", multiple: true, default: [] },
    },
  });
  const { key, sha256 } = readKey();
  const contextWindow = values.window === undefined ? key.contextWindow : Number(values.window);
  const out = required("--out", values.out);
  const server = required("--server", values.server);
  const connections: Record<string, string> = { ...key.connections };
  for (const pair of values.connection) {
    const at = pair.indexOf("=");
    if (key.connections[pair.slice(0, at)] === undefined) throw new Error(`The key has no database for "${pair}".`);
    if (suggestedOn(key).includes(pair.slice(0, at))) {
      throw new Error(`Suggested queries are run on ${pair.slice(0, at)}, so it is always the key's own sample.`);
    }
    connections[pair.slice(0, at)] = pair.slice(at + 1);
  }
  const studio = new Studio(
    new URL(required("--studio", values.studio)).origin,
    {
      email: outside.env.ADMIN_EMAIL ?? DEFAULT_EMAIL,
      password: required("ADMIN_PASSWORD", outside.env.ADMIN_PASSWORD),
    },
    outside.pause,
  );
  await studio.enter();
  const model = await servedModel(studio, contextWindow);
  await refuseOtherDatabases(studio, key, connections);

  const folder = new Folder(path.join(out, `${model.replace(/[^\w.-]+/g, "-")}-${contextWindow}`));
  const measurement: Measurement = { model, contextWindow, server, keySha256: sha256 };
  const text = `${JSON.stringify(measurement, null, 2)}\n`;
  const before = folder.read("measurement.json");
  if (before !== null && before !== text) {
    throw new Error(`${folder.at} holds another measurement: the model, the window, the server or the key differs.`);
  }
  folder.write("measurement.json", text);
  outside.log(`${model} at ${contextWindow} tokens on ${server}, into ${folder.at}`);
  return askAll({ studio, folder, key, connections, outside }, measurement);
}

/** Writes the table with the verdicts that stand in the file by now. */
function table(args: readonly string[], outside: Outside): number {
  const { values } = parseArgs({ args: [...args], options: { out: { type: "string" } } });
  const folder = new Folder(required("--out", values.out));
  const measurement = JSON.parse(
    required(`${folder.at}/measurement.json`, folder.read("measurement.json") ?? undefined),
  ) as Measurement;
  const { key, sha256 } = readKey();
  if (sha256 !== measurement.keySha256) throw new Error("The key changed since these runs were made.");
  const verdicts = verdictsIn(folder.read("to-read.md") ?? "");
  const text = tableOf(measurement, key, folder.runs(), verdicts);
  folder.write("table.md", text);
  outside.log(text);
  return 0;
}

/** The command line; answers the exit code. */
export async function main(argv: readonly string[], outside: Outside): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === "ask") return await ask(args, outside);
    if (command === "table") return table(args, outside);
    outside.log("Usage: agent-model-protocol.ts ask --studio <url> --server <name version> --out <folder>");
    outside.log("       agent-model-protocol.ts table --out <folder of the model>");
    return 2;
  } catch (error) {
    outside.log((error as Error).message);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    log: (line) => console.log(line),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}
