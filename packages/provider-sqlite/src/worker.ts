/**
 * The child process a file's statements run in.
 *
 * `node:sqlite` is SYNCHRONOUS: a long statement runs on the JavaScript thread that called it, and no other request is
 * answered while it runs (measured 2026-10-03, `/api/health` answered after 69.7 s during one recursive CTE). The driver
 * exposes no `sqlite3_interrupt` and no progress handler, so the only way to make a deadline or a cancel preemptive is
 * to run the statement somewhere the host's process can kill: a child process.
 *
 * The child is started as `node -e <bootstrap>` with its program inline and its requests on stdin, on purpose: a
 * provider package ships one bundle and no second script file, so an inline program needs no file beside it. It runs
 * under Node in every environment: production already runs Node, so the child is `process.execPath`; under Bun the
 * child is a real `node` from PATH, since this was measured on Node and a Bun child of a `bun test` run hung (Bun 1.4.x).
 * `SIGKILL` can always stop it.
 *
 * THE BOUNDARY IS DELIBERATELY NARROW. The child opens the handle, runs SQL and reads raw rows; every value crosses the
 * line in the SDK's value codec (`@libredb/provider-sdk/values`) in both directions: the parent encodes bound parameters
 * with `encodeValue` and decodes every answer with `decodeValue`, then gives it the in-process driver's shapes (a 64-bit
 * integer through `normalizeSQLiteBigInt`, a BLOB as a `Buffer`). The child cannot import the module (it runs from
 * `node -e`), so its bootstrap carries a plain-JavaScript copy (`ser` and `deser`) restricted to what it binds and reads:
 * 64-bit integers (`i64`), BLOBs (`bytes`), infinities (`nf`) and the `obj` escape, so a row whose columns are named `$`
 * and `v` stays a row. It refuses every other tag by name, so a `Date` parameter (`ts`) is answered as a value the worker
 * cannot bind rather than handed to the driver. The two copies are held together by round trips through the real child
 * in the package's tests/integration/worker.test.ts.
 *
 * The handle is ONE connection and requests are SERIALISED: a second request waits for the first, exactly as one
 * in-process handle would. Cancelling or timing out a statement kills the child, which drops the operating system's file
 * descriptors, and the provider's next statement starts a fresh child and re-applies the PRAGMAs.
 *
 * The child's environment is exactly the names the package declares for it (`WORKER_ENV_NAMES`), read through the
 * call's declared environment and never from the process, so a secret in the host's environment never reaches it.
 *
 * Nothing is written to a log: the legacy provider relayed the child's stderr to Studio's and logged an unexpected exit,
 * and a package writes to no console. The child's last stderr text is carried in the failure's message instead when the
 * child died before answering, which is where a reader of that failure looks for it.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { decodeValue, encodeValue, type WireValue } from "@libredb/provider-sdk/values";
import { normalizeSQLiteBigInt, toSQLiteBindValue } from "./driver";
import { SQLiteWorkerError } from "./errors";
import { SQLITE_OPEN_BUSY_TIMEOUT_MS, type SQLiteHandle, type SQLiteRawRead } from "./handle";

/** The open-time facts that decide how the child opens the handle. */
export interface SQLiteWorkerOpen {
  readonly dbPath: string;
  readonly readonly: boolean;
  readonly queryOnly: boolean;
}

/**
 * Every bound parameter of one call, on the way IN: decimal 64-bit digits become a BigInt first (`toSQLiteBindValue`,
 * the same conversion the in-process driver applies), then the whole list is encoded at once, so a refusal names the
 * parameter's place (`/0` is the first).
 */
export function serializeBinds(params: readonly unknown[]): WireValue {
  return encodeValue(params.map(toSQLiteBindValue));
}

/**
 * Give a decoded value the in-process driver's shapes, in place: a BigInt goes through `normalizeSQLiteBigInt` and a
 * `Uint8Array` becomes a `Buffer` over the same memory. In place is safe because `decodeValue` built every array and
 * object this walks.
 */
function toInProcessShapes(value: unknown): unknown {
  if (typeof value === "bigint") return normalizeSQLiteBigInt(value);
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) value[index] = toInProcessShapes(value[index]);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = toInProcessShapes(record[key]);
  }
  return value;
}

/** Decode one value the child answered, then give it the in-process driver's shapes. */
export function deserializeCell(value: unknown): unknown {
  return toInProcessShapes(decodeValue(value));
}

/**
 * The program the child runs. Plain JavaScript on purpose: it must load under `node -e`, with no TypeScript and no
 * `import`. It talks JSON lines on stdin and stdout and writes nothing else to stdout, so the parent can read every line
 * as a response.
 */
const WORKER_BOOTSTRAP = [
  '"use strict";',
  "var db = null;",
  "// The child's copy of the SDK's value codec (@libredb/provider-sdk/values), restricted to",
  "// what the child binds and reads. Its agreement with the module is held by round trips",
  "// through this child in the package's tests/integration/worker.test.ts.",
  "function pointerSegment(key) {",
  '  return "/" + String(key).replace(/~/g, "~0").replace(/\\//g, "~1");',
  "}",
  "function refuse(what, path) {",
  '  var error = new Error("The SQLite worker cannot " + what + ", at " + (path === "" ? "the root" : JSON.stringify(path)) + ".");',
  '  error.name = "SQLiteWorkerValueError";',
  "  throw error;",
  "}",
  "function isTagShape(keys) {",
  '  return keys.length === 2 && keys.indexOf("$") !== -1 && keys.indexOf("v") !== -1;',
  "}",
  "function deserRecord(v, keys, path) {",
  "  var out = Object.create(null);",
  "  for (var k = 0; k < keys.length; k++) out[keys[k]] = deser(v[keys[k]], path + pointerSegment(keys[k]));",
  "  return out;",
  "}",
  "function deser(v, path) {",
  '  if (v === null || typeof v === "string" || typeof v === "boolean" || typeof v === "number") return v;',
  "  if (Array.isArray(v)) return v.map(function (item, index) { return deser(item, path + pointerSegment(index)); });",
  "  var keys = Object.keys(v);",
  "  if (!isTagShape(keys)) return deserRecord(v, keys, path);",
  "  var payload = v.v;",
  '  if (v.$ === "i64" && typeof payload === "string" && /^(?:0|-?[1-9][0-9]*)$/.test(payload)) return BigInt(payload);',
  '  if (v.$ === "bytes" && typeof payload === "string") return new Uint8Array(Buffer.from(payload, "base64"));',
  '  if (v.$ === "nf" && payload === "NaN") return NaN;',
  '  if (v.$ === "nf" && payload === "Infinity") return Infinity;',
  '  if (v.$ === "nf" && payload === "-Infinity") return -Infinity;',
  '  if (v.$ === "obj" && payload !== null && typeof payload === "object" && isTagShape(Object.keys(payload))) return deserRecord(payload, Object.keys(payload), path);',
  '  if (v.$ === "ts") refuse("bind a timestamp (ts) value", path);',
  '  refuse("read a tagged value it does not carry", path);',
  "}",
  "function deserParams(params) {",
  "  return (params || []).map(function (param, index) { return deser(param, pointerSegment(index)); });",
  "}",
  "function ser(v, path) {",
  '  if (v === null || typeof v === "string" || typeof v === "boolean") return v;',
  '  if (typeof v === "number") return isFinite(v) ? (v === 0 ? 0 : v) : { $: "nf", v: String(v) };',
  '  if (typeof v === "bigint") return { $: "i64", v: v.toString() };',
  '  if (v instanceof Uint8Array) return { $: "bytes", v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };',
  "  if (Array.isArray(v)) return v.map(function (item, index) { return ser(item, path + pointerSegment(index)); });",
  '  if (typeof v !== "object") refuse("read a value of type " + typeof v, path);',
  "  var keys = Object.keys(v);",
  "  var out = Object.create(null);",
  "  for (var k = 0; k < keys.length; k++) out[keys[k]] = ser(v[keys[k]], path + pointerSegment(keys[k]));",
  '  return isTagShape(keys) ? { $: "obj", v: out } : out;',
  "}",
  "function allRows(sql, params) {",
  "  var stmt = db.prepare(sql);",
  "  return stmt.all.apply(stmt, params);",
  "}",
  "function open(payload) {",
  '  var node = require("node:sqlite");',
  "  db = new node.DatabaseSync(payload.dbPath, { readOnly: payload.readonly === true, readBigInts: true });",
  `  db.exec("PRAGMA busy_timeout = ${SQLITE_OPEN_BUSY_TIMEOUT_MS}");`,
  "  if (payload.queryOnly) {",
  '    db.exec("PRAGMA query_only = true");',
  '    var readback = allRows("PRAGMA query_only", []);',
  "    var first = readback[0];",
  "    // `readBigInts` reads the pragma back as a BigInt; compare as a number.",
  '    if (!first || Number(first.query_only) !== 1) throw new Error("query_only readback failed");',
  "  }",
  '  db.exec("PRAGMA foreign_keys = ON");',
  "  if (!payload.readonly) {",
  '    db.exec("PRAGMA journal_mode = WAL");',
  '    db.exec("PRAGMA synchronous = NORMAL");',
  "  } else if (!payload.queryOnly) {",
  "    // A read-only open fails here, not at the open itself: SQLite opens its files",
  "    // lazily, and a WAL-mode database cannot be read without its -shm file beside it.",
  "    // The agent read-only profile skips this read.",
  '    allRows("PRAGMA journal_mode", []);',
  "  }",
  '  db.exec("PRAGMA busy_timeout = 0");',
  "}",
  "function query(sql, params) {",
  "  var stmt = db.prepare(sql);",
  "  var returnsRows = stmt.columns().length > 0;",
  "  if (returnsRows) {",
  "    var values;",
  "    var columns;",
  "    stmt.setReturnArrays(true);",
  "    try { values = stmt.all.apply(stmt, params) || []; } finally { stmt.setReturnArrays(false); }",
  "    columns = stmt.columns().map(function (column) { return [column.name, column.type === null ? undefined : column.type]; });",
  '    return { values: ser(values, ""), columns: columns, returnsRows: true, changes: 0 };',
  "  }",
  "  // `changes` is `sqlite3_changes()`, which a statement that changes no row leaves as the",
  "  // previous write set it, so node:sqlite handed a DDL statement that count. If",
  "  // `total_changes()` did not move, the statement changed no row. DirectSQLiteHandle",
  "  // does the same.",
  "  var before = totalChanges();",
  "  var info = stmt.run.apply(stmt, params);",
  "  var changes = totalChanges() === before ? 0 : Number(info.changes);",
  "  return { values: [], columns: [], returnsRows: false, changes: changes };",
  "}",
  "function totalChanges() {",
  '  return Number(db.prepare("SELECT total_changes() AS n").get().n);',
  "}",
  "function handle(req) {",
  "  try {",
  '    if (req.op === "ping") return { ok: true };',
  '    if (req.op === "open") { open(req); return { ok: true }; }',
  '    if (req.op === "exec") { db.exec(req.sql); return { ok: true }; }',
  '    if (req.op === "all") { return { ok: true, rows: ser(allRows(req.sql, deserParams(req.params)), "") }; }',
  '    if (req.op === "get") {',
  "      var stmt = db.prepare(req.sql);",
  "      var row = stmt.get.apply(stmt, deserParams(req.params));",
  '      return { ok: true, row: row === undefined ? null : ser(row, "") };',
  "    }",
  '    if (req.op === "query") { return { ok: true, read: query(req.sql, deserParams(req.params)) }; }',
  '    if (req.op === "inTransaction") { return { ok: true, value: db.isTransaction }; }',
  '    if (req.op === "close") {',
  "      db.close();",
  "      db = null;",
  "      return { ok: true };",
  "    }",
  '    return { ok: false, error: { name: "Error", message: "Unknown op: " + req.op } };',
  "  } catch (error) {",
  "    return { ok: false, error: {",
  '      name: error && error.name ? error.name : "Error",',
  "      message: error && error.message ? error.message : String(error),",
  "      code: error && error.code !== undefined ? error.code : undefined,",
  "      errcode: error && error.errcode !== undefined ? error.errcode : undefined,",
  "    } };",
  "  }",
  "}",
  'var stdinBuf = "";',
  "function handleLine(line) {",
  "  var req;",
  "  try { req = JSON.parse(line); } catch (error) { return; }",
  "  var resp = { id: req.id };",
  "  var result = handle(req);",
  "  resp.ok = result.ok;",
  "  if (result.ok) {",
  "    if (result.rows !== undefined) resp.rows = result.rows;",
  "    if (result.row !== undefined) resp.row = result.row;",
  "    if (result.value !== undefined) resp.value = result.value;",
  "    if (result.read !== undefined) resp.read = result.read;",
  "  } else {",
  "    resp.error = result.error;",
  "  }",
  '  process.stdout.write(JSON.stringify(resp) + "\\n");',
  "}",
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", function (chunk) {',
  "  stdinBuf += chunk;",
  "  var idx;",
  '  while ((idx = stdinBuf.indexOf("\\n")) !== -1) {',
  "    var line = stdinBuf.slice(0, idx);",
  "    stdinBuf = stdinBuf.slice(idx + 1);",
  "    handleLine(line);",
  "  }",
  "});",
].join("\n");
/**
 * The names the child is handed, each the declared name the package reads it under and the name the child receives it
 * as, and nothing else: the host's full environment can hold database passwords and JWT secrets the child has no reason
 * to see.
 *
 * `PATH` MUST be handed: the spawner resolves `node` against the CHILD's PATH, and without it POSIX spawners fall back to
 * the OS default search path, which on CI picks a node that predates `node:sqlite`, or no node at all. `SystemRoot`,
 * `TEMP` and `TMP` (Windows) and `TMPDIR` and `HOME` (POSIX) are the rest of what the child needs to load its own
 * libraries and place SQLite's temporary files, and `USERPROFILE` is Windows' `HOME`. `ELECTRON_RUN_AS_NODE` keeps an
 * Electron parent's binary in Node mode: the VS Code extension's backend runs on VS Code's own binary with it set, and a
 * child spawned from that binary without it starts as the app and dies. None of these carries a secret.
 *
 * `SystemRoot` is read under `SYSTEMROOT`, the only spelling a manifest's name pattern admits; Windows reads an
 * environment name without regard to case, so the value is the same, and the child receives it under the spelling
 * Windows documents.
 */
export const WORKER_ENV_NAMES: ReadonlyArray<readonly [declared: string, handed: string]> = [
  ["PATH", "PATH"],
  ["SYSTEMROOT", "SystemRoot"],
  ["TEMP", "TEMP"],
  ["TMP", "TMP"],
  ["TMPDIR", "TMPDIR"],
  ["HOME", "HOME"],
  ["USERPROFILE", "USERPROFILE"],
  ["ELECTRON_RUN_AS_NODE", "ELECTRON_RUN_AS_NODE"],
];

/** The child's environment: each of `WORKER_ENV_NAMES` the host sets, read through the declared environment. */
export function workerEnvironment(env: EnvReader): Record<string, string> {
  const handed: Record<string, string> = {};
  for (const [declared, name] of WORKER_ENV_NAMES) {
    const value = env.get(declared);
    if (value !== undefined) handed[name] = value;
  }
  return handed;
}

/**
 * The executable the child runs under: the host's own binary where the host runs Node (`process.execPath`, the exact
 * binary, VS Code's Electron in Node mode included), and a `node` from the child's PATH where the host runs Bun.
 * `process.versions.bun` tells the two apart without a `Bun` global.
 */
function workerExecutable(): string {
  return typeof process.versions.bun === "string" ? "node" : process.execPath;
}

/**
 * The upper bound every request gets when `LIBREDB_SQLITE_WORKER_TIMEOUT_MS` is set: an answer that never arrives then
 * kills the child instead of hanging the caller forever (a watchdog for the unexpected, not a replacement for the
 * read-only budget). A value that is not a positive number sets none.
 */
export function workerTimeoutMs(env: EnvReader): number | undefined {
  const raw = env.get("LIBREDB_SQLITE_WORKER_TIMEOUT_MS");
  if (raw === undefined) return undefined;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** How much of the child's stderr the client keeps, the last characters, for a failure's message. */
const STDERR_TAIL_CHARACTERS = 2000;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  rows?: unknown;
  row?: unknown;
  value?: unknown;
  read?: SQLiteRawRead;
  error?: { name?: string; message?: string; code?: unknown; errcode?: unknown };
}

/** What starting a child takes: the open's facts, the declared environment it is handed from, and the watchdog. */
export interface SQLiteWorkerStart {
  readonly open: SQLiteWorkerOpen;
  readonly env: Record<string, string>;
  readonly timeoutMs: number | undefined;
}

/**
 * The parent half of the boundary. One child, one serialised request at a time.
 *
 * `terminate()` is the preemptive stop: it ends the child's stdin, kills it with SIGKILL, rejects the request in flight
 * and every request still queued, and leaves the client dead until the provider starts a fresh one. A cancel, the
 * read-only deadline and a disconnect during a statement each call it, naming why, so the rejection says which.
 */
export class SQLiteWorkerClient implements SQLiteHandle {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly timeouts = new Map<number, ReturnType<typeof setTimeout>>();
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly queue: Array<{ run(): void; reject(error: Error): void; key?: string }> = [];
  private busy = false;
  private alive = true;
  /** Whether `terminate()` stopped the child, as opposed to the child exiting on its own. */
  private terminated = false;
  /** The `queryId` of the request the child is executing now; null for internal ops. */
  private runningKey: string | null = null;
  /** The last characters the child wrote to stderr. */
  private stderrTail = "";

  private constructor(
    child: ChildProcessWithoutNullStreams,
    private readonly timeoutMs: number | undefined,
  ) {
    this.child = child;
    // Manual line buffering rather than `node:readline`: readline pauses the stream, and under `bun test` that
    // pause/resume balance can leave a response undelivered. Decode whole chunks as one stream rather than decoding each
    // chunk alone: a multibyte character split across two 64 KB chunks would otherwise become U+FFFD.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk: string) => {
      // Scan only the newly appended text, so one very large line is read in linear, not quadratic, time.
      const start = buffer.length;
      buffer += chunk;
      let from = start;
      let idx: number;
      while ((idx = buffer.indexOf("\n", from)) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        this.onLine(line);
        from = 0;
      }
    });
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CHARACTERS);
    });
    child.stdin.on("error", (error) => this.onStreamError("stdin", error));
    child.stdout.on("error", (error) => this.onStreamError("stdout", error));
    child.stderr.on("error", (error) => this.onStreamError("stderr", error));
    child.on("error", (error) => this.failAll(new SQLiteWorkerError(`SQLite worker failed: ${error.message}`)));
    // The child is dead from its `exit`, so nothing more is written to it; the requests still waiting are answered on
    // `close`, which Node emits once the child's stdio streams have closed as well (documented for `ChildProcess`). The
    // exit can be delivered before the last of the child's stderr, which arrives on another descriptor, so answering
    // on `exit` could leave out what the child wrote on its way down.
    child.on("exit", () => {
      this.alive = false;
    });
    child.on("close", (code, signal) => {
      this.alive = false;
      const stderr = this.stderrTail.trim();
      this.failAll(
        new SQLiteWorkerError(
          `SQLite worker exited (code ${code}, signal ${signal ?? "none"})${stderr === "" ? "" : `: ${stderr}`}`,
        ),
      );
    });
  }

  /** Start a child and open the handle; rejects with the child's own error on failure. */
  static async start({ open, env, timeoutMs }: SQLiteWorkerStart): Promise<SQLiteWorkerClient> {
    const child = spawn(workerExecutable(), ["-e", WORKER_BOOTSTRAP], {
      stdio: ["pipe", "pipe", "pipe"],
      env: env as unknown as NodeJS.ProcessEnv,
    });
    if (child.pid === undefined) {
      // The spawn failed: the executable is missing or not runnable, or no file descriptor was left for the pipes, which
      // are then not created at all. Node reports the reason as the child's `error` event on the next tick; the listener
      // is attached here, before anything touches a pipe.
      const [error] = (await once(child, "error")) as [Error];
      throw new SQLiteWorkerError(`SQLite worker failed: ${error.message}`);
    }
    const client = new SQLiteWorkerClient(child, timeoutMs);
    try {
      await client.request("open", open);
      return client;
    } catch (error) {
      // The child can hold the file open when the open itself succeeded and a later PRAGMA failed ("file is not a
      // database"). Close it gracefully before killing: the close releases the file synchronously, which a caller that
      // renames, deletes or retries the path needs before it proceeds.
      await client.close().catch(() => {});
      throw error;
    }
  }

  /** Ask the child one question and wait for its answer, in queue order. */
  private request(
    op: string,
    payload?: unknown,
    timeoutMs: number | undefined = this.timeoutMs,
    key?: string,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.queue.push({ run: () => this.send(op, payload, resolve, reject, timeoutMs, key), reject, key });
      this.pump();
    });
  }

  private send(
    op: string,
    payload: unknown,
    resolve: (value: unknown) => void,
    reject: (error: Error) => void,
    timeoutMs?: number,
    key?: string,
  ): void {
    if (!this.alive) {
      this.busy = false;
      reject(new SQLiteWorkerError("SQLite worker is not running"));
      return;
    }
    const id = this.nextId++;
    this.pending.set(id, { resolve, reject });
    this.runningKey = key ?? null;
    if (timeoutMs !== undefined && timeoutMs > 0) {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timeouts.delete(id);
        this.terminate();
        reject(new SQLiteWorkerError(`SQLite worker timed out after ${timeoutMs}ms (${op})`, "timed-out"));
      }, timeoutMs);
      this.timeouts.set(id, timer);
    }
    this.child.stdin.write(`${JSON.stringify({ id, op, ...(payload as Record<string, unknown> | undefined) })}\n`);
  }

  private pump(): void {
    if (this.busy) return;
    const next = this.queue.shift();
    if (next === undefined) return;
    this.busy = true;
    next.run();
  }

  private onLine(line: string): void {
    let response: WorkerResponse;
    try {
      response = JSON.parse(line) as WorkerResponse;
    } catch {
      return;
    }
    const pending = this.pending.get(response.id);
    if (pending === undefined) return;
    const timer = this.timeouts.get(response.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timeouts.delete(response.id);
    }
    this.pending.delete(response.id);
    this.busy = false;
    this.runningKey = null;
    if (response.ok) {
      pending.resolve(response);
    } else {
      const message = response.error?.message ?? "SQLite worker reported an error";
      pending.reject(new SQLiteWorkerError(message, undefined, response.error?.code, response.error?.errcode));
    }
    this.pump();
  }

  /**
   * A pipe to the child failed. Without a listener the stream's `error` event is thrown out of its event handler; here
   * it is the worker's named error instead.
   *
   * The usual case is a statement still being written when `terminate()` kills the child: the rest of the write meets a
   * closed pipe (EPIPE). The request has already been rejected, by `terminate()` or by the deadline that called it, so
   * this failure is the expected tail of a cancel, a deadline or a disconnect and is dropped. Any other stream failure
   * is unexpected (the child died on its own, or a pipe broke under a live child): it rejects every request with the
   * named error and stops the child, which can no longer be talked to, so the provider's next statement starts a fresh
   * one. Nothing is retried.
   */
  private onStreamError(stream: "stdin" | "stdout" | "stderr", error: Error): void {
    if (this.terminated) return;
    this.failAll(new SQLiteWorkerError(`SQLite worker ${stream} failed: ${error.message}`));
    this.kill();
  }

  /** Rejects the request in flight with `error`, and every queued request with `queuedError`, by default the same. */
  private failAll(error: Error, queuedError: Error = error): void {
    for (const timer of this.timeouts.values()) clearTimeout(timer);
    this.timeouts.clear();
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    for (const queued of this.queue) queued.reject(queuedError);
    this.queue.length = 0;
    this.busy = false;
    this.runningKey = null;
  }

  /** Whether the statement under `key` is the one the child is executing now. */
  isRunning(key: string): boolean {
    return this.runningKey === key;
  }

  /**
   * Remove a statement still waiting in the queue and reject it as cancelled, leaving the running statement alone.
   * Returns false when nothing under that key is queued.
   */
  cancelQueued(key: string): boolean {
    const index = this.queue.findIndex((entry) => entry.key === key);
    if (index === -1) return false;
    const [entry] = this.queue.splice(index, 1);
    entry?.reject(new SQLiteWorkerError("SQLite statement was cancelled", "cancelled"));
    return true;
  }

  /** Whether a request is in flight, so a graceful close would wait behind it. */
  hasWork(): boolean {
    return this.busy || this.queue.length > 0;
  }

  /**
   * Kill the child now; every request in flight and queued is rejected. The request in flight is rejected as cancelled
   * when `stop` says a cancel stopped it; a queued request is always rejected with the worker's terminated error, since
   * nobody cancelled it: it is answered with the stop of the child it waited on, as the legacy provider answered it.
   * `child.kill()` alone can leave the child's read loop alive on some runtimes, so the child's stdin is ended first and
   * the kill is a SIGKILL. `end()` on a pipe that is already closed does not throw on Node or Bun.
   */
  terminate(stop?: "cancelled"): void {
    if (!this.alive) return;
    this.terminated = true;
    this.kill();
    const terminated = new SQLiteWorkerError("SQLite worker was terminated");
    this.failAll(
      stop === "cancelled" ? new SQLiteWorkerError("SQLite statement was cancelled", "cancelled") : terminated,
      terminated,
    );
  }

  /** End the child's stdin and SIGKILL it, leaving the client dead. */
  private kill(): void {
    if (!this.alive) return;
    this.alive = false;
    this.child.stdin.end();
    this.child.kill("SIGKILL");
  }

  /** Whether the child is still running; false after `terminate()` or an exit. */
  isAlive(): boolean {
    return this.alive;
  }

  async exec(sql: string): Promise<void> {
    await this.request("exec", { sql });
  }

  async all(sql: string, params?: readonly unknown[]): Promise<unknown[]> {
    const response = (await this.request("all", { sql, params: params && serializeBinds(params) })) as WorkerResponse;
    return ((response.rows ?? []) as unknown[]).map(deserializeCell);
  }

  async get(sql: string, params?: readonly unknown[]): Promise<unknown> {
    const response = (await this.request("get", { sql, params: params && serializeBinds(params) })) as WorkerResponse;
    return deserializeCell(response.row ?? null);
  }

  async queryRows(
    sql: string,
    params: readonly unknown[],
    timeoutMs?: number,
    queryId?: string,
  ): Promise<SQLiteRawRead> {
    const response = (await this.request(
      "query",
      { sql, params: serializeBinds(params) },
      timeoutMs ?? this.timeoutMs,
      queryId,
    )) as WorkerResponse;
    const read = response.read ?? { values: [], columns: [], returnsRows: false, changes: 0 };
    return {
      values: read.values.map((row) => row.map(deserializeCell)),
      // The wire turns the child's `undefined` column type into JSON `null`; restore `undefined` so the in-process and
      // worker paths answer the same declared shape.
      columns: read.columns.map(([name, type]) => [name, type ?? undefined] as const),
      returnsRows: read.returnsRows,
      changes: read.changes,
    };
  }

  async inTransaction(): Promise<boolean> {
    const response = (await this.request("inTransaction")) as WorkerResponse;
    return response.value === true;
  }

  async close(): Promise<void> {
    if (!this.alive) return;
    try {
      await this.request("close");
    } finally {
      this.terminate();
    }
  }
}
