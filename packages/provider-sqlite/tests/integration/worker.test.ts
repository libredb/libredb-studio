/**
 * The SQLite child process, exercised for real: the client driven directly, and the provider through the record
 * Studio's host serves. The child is `node` with `node:sqlite` on every runtime, and is handed only the declared
 * environment.
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/sqlite-worker.test.ts at the parent of the move,
 * f4b581dfe); the move's case table in the lane's ledger names each legacy title's home, here or elsewhere, or the
 * reason it has none. No case awaits a timer and then asserts a rejection a later timer settles: each outcome is
 * captured with a handler attached before the kill, which is what keeps windows-latest from spinning (PR 2331).
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { ValueCodecError } from "@libredb/provider-sdk/values";
import type { SQLiteSession } from "../../src/provider";
import { SQLiteWorkerClient, type SQLiteWorkerOpen, workerEnvironment } from "../../src/worker";
import {
  AGENT_STATEMENTS,
  answered,
  callContext,
  declaredEnv,
  opened,
  openedWithSession,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";
import { MISSING_IN_PROCESS_WAL_READ_ONLY, titleUnless } from "../helpers/special-files";

/** A statement that cannot finish before it is killed: one billion recursive steps. */
const SLOW =
  "WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 1000000000) SELECT count(*) AS n FROM r";

const dir = mkdtempSync(join(tmpdir(), "sqlite-package-worker-"));

/**
 * Removes `path`, and everything under it, retrying while Windows still holds a file a killed child had open: it keeps
 * a WAL -shm memory mapping for a beat after SIGKILL ends the child. The retry is this loop's own, since Bun's `rmSync`
 * does not apply Node's `maxRetries`: on windows-latest a removal handed `maxRetries: 20` and `retryDelay: 50` failed
 * with EBUSY in a case that took 187 ms in all.
 */
async function removeWhenReleased(path: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(200);
    }
  }
  rmSync(path, { recursive: true, force: true });
}

afterAll(async () => {
  await removeWhenReleased(dir);
});

/** Starts a child on `name` under the suite's directory, handed the declared environment. */
function start(name: string, timeoutMs?: number, open: Partial<SQLiteWorkerOpen> = {}): Promise<SQLiteWorkerClient> {
  return SQLiteWorkerClient.start({
    open: { dbPath: join(dir, name), readonly: false, queryOnly: false, ...open },
    env: workerEnvironment(declaredEnv()),
    timeoutMs,
  });
}

/**
 * A statement far larger than the 64 KiB pipe buffer, so most of its write is still queued on the child's stdin when
 * the child is killed, and that write then fails (EPIPE on Linux and macOS) or, when the exit reaches the client first,
 * is dropped by the runtime.
 */
const LARGE = `SELECT '${"x".repeat(8 * 1024 * 1024)}' AS v`;

/** The child process a client talks to. */
function childOf(client: SQLiteWorkerClient): ChildProcessWithoutNullStreams {
  return (client as unknown as { child: ChildProcessWithoutNullStreams }).child;
}

/**
 * Resolve when the worker's stdin, the stream a request is written to, has closed: by then a failed write has already
 * been reported. Not `events.once`, which would reject on that very `error` event.
 */
function stdinClosed(client: SQLiteWorkerClient): Promise<void> {
  const stdin = childOf(client).stdin;
  return new Promise((resolve) => stdin.once("close", () => resolve()));
}

/** What the runtime delivered on the worker's pipes and child, in its order. */
type WorkerEvent =
  | { readonly event: "stream-error"; readonly stream: "stdin" | "stdout" | "stderr"; readonly error: Error }
  | { readonly event: "stdin-close" }
  | { readonly event: "exit" };

/**
 * Record the worker's pipe failures, its stdin closing and its exit, in the order the runtime delivers them. When the
 * child dies under a large write, either the failed write or the exit can reach the client first: Linux and macOS fail
 * the write first, and windows-latest can deliver the exit first. Node's and Bun's `ChildProcess` both destroy stdin
 * just before they emit `exit`, so after an exit that came first the rest of the write is dropped without a stdin error.
 *
 * A pipe's events are read where the stream emits them, by wrapping its `emit`, and NOT with an `error` listener of the
 * test's own: a stream with no `error` listener throws the error out of its event handler, and a listener here would
 * hide a client that lost its own, which is the regression these cases hold.
 */
function recordWorkerEvents(client: SQLiteWorkerClient): WorkerEvent[] {
  const child = childOf(client);
  const events: WorkerEvent[] = [];
  for (const stream of ["stdin", "stdout", "stderr"] as const) {
    const target = child[stream];
    const emit = target.emit.bind(target) as (event: string | symbol, ...args: unknown[]) => boolean;
    target.emit = ((event: string | symbol, ...args: unknown[]) => {
      if (event === "error") events.push({ event: "stream-error", stream, error: args[0] as Error });
      if (stream === "stdin" && event === "close") events.push({ event: "stdin-close" });
      return emit(event, ...args);
    }) as typeof target.emit;
  }
  child.once("exit", () => events.push({ event: "exit" }));
  return events;
}

/** Record every uncaught exception and unhandled rejection until `stop()`. */
function watchUncaught(): { readonly seen: unknown[]; stop(): void } {
  const seen: unknown[] = [];
  const record = (error: unknown): void => {
    seen.push(error);
  };
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  return {
    seen,
    stop() {
      process.off("uncaughtException", record);
      process.off("unhandledRejection", record);
    },
  };
}

/** One turn of the event loop. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Resolve once the statement under `runId` is the one the session's child is running, one loop turn at a time. */
async function whileRunning(session: SQLiteSession, runId: string): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- polls one turn of the event loop at a time.
  while (session.worker?.isRunning(runId) !== true) await nextTurn();
}

/** The settled outcome of `promise`: its value, or the error it rejected with. */
function outcome<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

describe("SQLite child-process worker", () => {
  test("values of every tag survive a bound round trip through the worker", async () => {
    // Seeded, so a failure names a case that replays: mulberry32 over fixed seeds.
    const mulberry32 = (seed: number) => {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const MIN_I64 = -(BigInt(2) ** BigInt(63));
    const SPAN_I64 = BigInt(2) ** BigInt(64);
    const client = await start("tags.db");
    try {
      for (const seed of [1, 7, 42]) {
        const random = mulberry32(seed);
        const params: unknown[] = [];
        const expected: unknown[] = [];
        for (let n = 0; n < 40; n++) {
          const kind = Math.floor(random() * 5);
          if (kind === 0) {
            let acc = BigInt(0);
            for (let i = 0; i < 2; i++) acc = (acc << BigInt(32)) | BigInt(Math.floor(random() * 2 ** 32));
            const value = MIN_I64 + (acc % SPAN_I64);
            params.push(value);
            const asNumber = Number(value);
            expected.push(Number.isSafeInteger(asNumber) ? asNumber : value.toString());
          } else if (kind === 1) {
            const bytes = Uint8Array.from({ length: Math.floor(random() * 20) }, () => Math.floor(random() * 256));
            params.push(bytes);
            expected.push(Buffer.from(bytes));
          } else if (kind === 2) {
            const value = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN][Math.floor(random() * 3)];
            params.push(value);
            // SQLite stores no NaN: it binds as NULL.
            expected.push(Number.isNaN(value) ? null : value);
          } else if (kind === 3) {
            const value = ["$", "i64", "obj", "__libredb_sqlite_bigint", "__libredb_sqlite_bytes", "x"][
              Math.floor(random() * 6)
            ];
            params.push(value);
            expected.push(value);
          } else {
            const value = (random() - 0.5) * 1e6;
            params.push(value);
            expected.push(value);
          }
        }
        const read = await client.queryRows(`SELECT ${params.map((_, index) => `?${index + 1}`).join(", ")}`, params);
        expect(read.values, `seed ${seed}`).toEqual([expected]);
        for (const [index, cell] of (read.values[0] ?? []).entries()) {
          if (expected[index] instanceof Uint8Array)
            expect(Buffer.isBuffer(cell), `seed ${seed}, cell ${index}`).toBe(true);
        }
      }
    } finally {
      await client.close();
    }
  });

  test("cancelling a running statement rejects the statement queued behind it", async () => {
    const client = await start("queue.db");
    try {
      const slow = outcome(client.queryRows(SLOW, [], undefined, "slow"));
      const queued = outcome(client.queryRows("SELECT 1 AS one", [], undefined, "queued"));
      expect(client.isRunning("slow")).toBe(true);
      client.terminate("cancelled");
      expect(await slow).toMatchObject({ name: "SQLiteWorkerError", stop: "cancelled" });
      // Nobody cancelled the queued statement: it is answered with the stop of the child it waited on, as the legacy
      // provider answered it, never as a cancel of its own.
      const bystander = await queued;
      expect(bystander).toMatchObject({ name: "SQLiteWorkerError", message: "SQLite worker was terminated" });
      expect((bystander as { stop?: unknown }).stop).toBeUndefined();
    } finally {
      client.terminate();
    }
  });

  test("get, inTransaction and a graceful close round-trip through the worker", async () => {
    const client = await start("surface.db");
    try {
      await client.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
      await client.exec("INSERT INTO t VALUES (1, 'one')");
      expect(await client.get("SELECT v FROM t WHERE id = 1")).toEqual({ v: "one" });
      expect(await client.inTransaction()).toBe(false);
      await client.exec("BEGIN");
      expect(await client.inTransaction()).toBe(true);
      await client.exec("ROLLBACK");
      expect(await client.inTransaction()).toBe(false);
    } finally {
      await client.close();
    }
    expect(client.isAlive()).toBe(false);
  });

  test("an infinite REAL crosses the worker as the number it is", async () => {
    const client = await start("nonfinite.db");
    try {
      const read = await client.queryRows("SELECT 1e999 AS p, -1e999 AS n", []);
      expect(read.values).toEqual([[Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]]);
      await client.exec("CREATE TABLE r (v REAL)");
      await client.queryRows("INSERT INTO r (v) VALUES (?1), (?2)", [
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]);
      expect(await client.all("SELECT v, typeof(v) AS t FROM r ORDER BY v")).toEqual([
        { v: Number.NEGATIVE_INFINITY, t: "real" },
        { v: Number.POSITIVE_INFINITY, t: "real" },
      ]);
    } finally {
      await client.close();
    }
  });

  test("a bigint wider than SQLite's signed 64 bits still meets the driver's own refusal", async () => {
    const client = await start("wide.db");
    try {
      const refused = await outcome(client.queryRows("SELECT ?1", [BigInt(2) ** BigInt(63)]));
      expect((refused as Error).message).toContain("too large");
      expect((await client.queryRows("SELECT 1 AS one", [])).values).toEqual([[1]]);
    } finally {
      await client.close();
    }
  });

  test("a column named like a wire tag stays a column", async () => {
    const client = await start("lookalike.db");
    try {
      expect(await client.all("SELECT 'i64' AS \"$\", '9' AS v")).toEqual([{ $: "i64", v: "9" }]);
      expect(await client.get("SELECT 'nf' AS \"$\", 'NaN' AS v")).toEqual({ $: "nf", v: "NaN" });
    } finally {
      await client.close();
    }
  });

  test("a parameter the worker cannot bind is refused by name, and the next statement runs", async () => {
    const client = await start("unbindable.db");
    try {
      const refused = await outcome(client.queryRows("SELECT ?1", [new Date(0)]));
      expect((refused as Error).message).toBe('The SQLite worker cannot bind a timestamp (ts) value, at "/0".');
      expect((await client.queryRows("SELECT 2 AS two", [])).values).toEqual([[2]]);
      const undefinedParam = await outcome(client.queryRows("SELECT ?1", [undefined]));
      expect(undefinedParam).toBeInstanceOf(ValueCodecError);
      expect((undefinedParam as ValueCodecError).path).toBe("/0");
      expect((await client.queryRows("SELECT 3 AS three", [])).values).toEqual([[3]]);
    } finally {
      await client.close();
    }
  });

  test("more than 64 KB of multibyte text round-trips through the worker unchanged", async () => {
    const client = await start("utf8.db");
    try {
      const text = "İstanbul ğüşiöç ÜĞİŞÇÖ 東京日本語 한국어 😀".repeat(1_800);
      expect(Buffer.byteLength(text, "utf8")).toBeGreaterThan(64 * 1024);
      expect((await client.queryRows("SELECT ? AS v", [text])).values).toEqual([[text]]);
    } finally {
      await client.close();
    }
  });

  test("cancelling a queued statement leaves the running statement alone", async () => {
    const client = await start("cancel-queued.db");
    try {
      const running = outcome(client.queryRows(SLOW, [], undefined, "running"));
      const queued = outcome(client.queryRows("SELECT 1 AS one", [], undefined, "queued"));
      expect(client.cancelQueued("queued")).toBe(true);
      expect(await queued).toMatchObject({ stop: "cancelled", message: "SQLite statement was cancelled" });
      expect(client.isRunning("running")).toBe(true);
      expect(client.cancelQueued("queued")).toBe(false);
      client.terminate("cancelled");
      expect(await running).toMatchObject({ stop: "cancelled" });
    } finally {
      client.terminate();
    }
  });

  test("LIBREDB_SQLITE_WORKER_TIMEOUT_MS bounds every request; a value that is not a positive number sets none", async () => {
    const declared = (value: string) => ({ LIBREDB_SQLITE_WORKER_TIMEOUT_MS: value });
    const { workerTimeoutMs } = await import("../../src/worker");
    expect(workerTimeoutMs(declaredEnv(declared("not-a-number")))).toBeUndefined();
    expect(workerTimeoutMs(declaredEnv(declared("-5")))).toBeUndefined();
    expect(workerTimeoutMs(declaredEnv(declared("50")))).toBe(50);
    // The bound covers the child's open too, and a Windows child takes longer than 50 ms to start and open its file, so
    // the client is started under a bound its open fits in and the statement still cannot.
    const client = await start("env-timeout.db", 2_000);
    try {
      const killed = await outcome(client.all(SLOW));
      expect(killed).toMatchObject({ message: "SQLite worker timed out after 2000ms (all)", stop: "timed-out" });
      expect(client.isAlive()).toBe(false);
    } finally {
      client.terminate();
    }
  });

  test("a request after the child was terminated is refused at once rather than written to a dead pipe", async () => {
    const client = await start("dead.db");
    client.terminate();
    expect(await outcome(client.all("SELECT 1 AS one"))).toMatchObject({ message: "SQLite worker is not running" });
  });

  test("a stdout line that is not a response is skipped, and the next answer still arrives", async () => {
    // The child writes only JSON lines, so this is the parent's guard against anything else that reaches the pipe; it
    // is fed here straight into the child's stdout stream.
    const client = await start("noise.db");
    try {
      childOf(client).stdout.emit("data", "not a response line\n");
      expect(await client.all("SELECT 1 AS one")).toEqual([{ one: 1 }]);
    } finally {
      await client.close();
    }
  });

  // The child's bootstrap throws on a request line that is not an object, and dies with its stack on stderr: the
  // statement waiting behind that line is rejected with the exit, and the stderr text the child wrote rides in its
  // message, where a reader of that failure looks for it. The runtime may deliver the child's exit before the last of
  // its stderr (the two arrive on separate descriptors, and a Windows pipe is asynchronous), so the client answers once
  // the child's pipes have closed; this case makes that order certain by holding the parent's read of stderr until the
  // exit has been delivered.
  test("a child that dies writing to stderr carries what it wrote in the failure of the statement in flight", async () => {
    const client = await start("stderr-tail.db");
    const child = childOf(client);
    try {
      child.stderr.pause();
      child.once("exit", () => child.stderr.resume());
      child.stdin.write("null\n");
      const failure = (await outcome(client.all("SELECT 1 AS one"))) as Error;
      expect(failure.name).toBe("SQLiteWorkerError");
      expect(failure.message).toMatch(/^SQLite worker exited \(code \d+, signal none\): [\s\S]*TypeError/);
      expect(client.isAlive()).toBe(false);
    } finally {
      client.terminate();
    }
  });

  test("terminating the worker while a large statement is still being written rejects it with the worker's named error", async () => {
    const watch = watchUncaught();
    const client = await start("large-terminate.db");
    try {
      const events = recordWorkerEvents(client);
      const closed = stdinClosed(client);
      const exited = once(childOf(client), "exit");
      const pending = outcome(client.queryRows(LARGE, []));

      client.terminate();

      const failure = (await pending) as Error;
      expect(failure.name).toBe("SQLiteWorkerError");
      expect(failure.message).toBe("SQLite worker was terminated");
      await closed;
      await exited;
      await nextTurn();
      // A write that failed once the child was gone is dropped by the client, not thrown out of its event handler.
      expect(watch.seen).toEqual([]);
      // The stream did not close cleanly before the child died. When the exit comes first this cannot tell a dropped
      // write from a finished one; terminate() right after the write is what keeps the write queued.
      expect(events[0]?.event).not.toBe("stdin-close");
    } finally {
      watch.stop();
      client.terminate();
    }
  });

  test("a large statement written to a child that has already died is rejected with the worker's named error", async () => {
    const watch = watchUncaught();
    const client = await start("large-dead.db");
    try {
      const events = recordWorkerEvents(client);
      const closed = stdinClosed(client);
      const exited = once(childOf(client), "exit");
      // Killed from outside the client, so the client still believes it is alive and writes the statement into a pipe
      // nobody reads any more.
      childOf(client).kill("SIGKILL");
      const failure = (await outcome(client.queryRows(LARGE, []))) as Error;

      await closed;
      await exited;
      await nextTurn();
      expect(watch.seen).toEqual([]);
      // Either the exit or the failed write reaches the client first, and whichever does rejects the request with the
      // worker's named error in its own words. Windows reports a killed child with an exit code and no signal.
      const [first] = events.filter((entry) => entry.event !== "stdin-close");
      expect(failure.name).toBe("SQLiteWorkerError");
      if (first?.event === "stream-error") {
        expect(failure.message).toBe(`SQLite worker ${first.stream} failed: ${first.error.message}`);
      } else {
        expect(failure.message).toMatch(/^SQLite worker exited \(code (null|\d+), signal (SIGKILL|none)\)$/);
      }
    } finally {
      watch.stop();
      client.terminate();
    }
  });

  test("a child whose exit reaches the client before its large write fails rejects the statement with the exit, reported once", async () => {
    const watch = watchUncaught();
    const client = await start("large-exit-first.db");
    const child = childOf(client);
    try {
      const events = recordWorkerEvents(client);
      const closed = stdinClosed(client);
      const exited = once(child, "exit");
      // The order windows-latest can deliver, made certain here: the statement's write is held until the runtime has
      // delivered the child's exit, and only then handed to the stream, which the runtime destroyed on that exit.
      const held: string[] = [];
      const write = spyOn(child.stdin, "write").mockImplementation(((chunk: string) => {
        held.push(chunk);
        return false;
      }) as unknown as typeof child.stdin.write);
      child.kill("SIGKILL");
      const pending = outcome(client.queryRows(LARGE, []));
      await exited;
      write.mockRestore();
      expect(held).toHaveLength(1);
      child.stdin.write(held[0]);

      const failure = (await pending) as Error;
      await closed;
      await nextTurn();
      expect(watch.seen).toEqual([]);
      expect(failure.name).toBe("SQLiteWorkerError");
      expect(failure.message).toMatch(/^SQLite worker exited \(code (null|\d+), signal (SIGKILL|none)\)$/);
      // The runtime closed stdin without an error, so the exit is the only report.
      expect(events.map((entry) => entry.event)).toEqual(["exit", "stdin-close"]);
    } finally {
      watch.stop();
      client.terminate();
    }
  });

  test.each(["stdout", "stderr"] as const)(
    "an error on the worker's %s rejects the request in flight with the worker's named error and stops the child",
    async (stream) => {
      const client = await start(`${stream}-error.db`);
      try {
        const pending = outcome(client.queryRows(SLOW, []));
        childOf(client)[stream].emit("error", new Error(`${stream} broke`));

        const failure = (await pending) as Error;
        expect(failure.name).toBe("SQLiteWorkerError");
        expect(failure.message).toBe(`SQLite worker ${stream} failed: ${stream} broke`);
        // A child whose pipe broke cannot answer again, so the next statement starts a new one.
        expect(client.isAlive()).toBe(false);
      } finally {
        client.terminate();
      }
    },
  );

  test("a worker whose executable cannot be found fails to start with the worker's named error", async () => {
    const watch = watchUncaught();
    const realSpawn = childProcess.spawn;
    const spawn = spyOn(childProcess, "spawn").mockImplementation(((
      _command: string,
      args: readonly string[],
      options: childProcess.SpawnOptions,
    ) => realSpawn("libredb-missing-sqlite-worker", args, options)) as unknown as typeof childProcess.spawn);
    try {
      const failure = (await outcome(start("missing-executable.db"))) as Error;
      expect(failure.name).toBe("SQLiteWorkerError");
      expect(failure.message).toMatch(/^SQLite worker failed: .*libredb-missing-sqlite-worker/);
      expect(watch.seen).toEqual([]);
    } finally {
      watch.stop();
      spawn.mockRestore();
    }
  });

  test("a spawn that cannot create the worker's pipes fails to start with the worker's named error", async () => {
    // Out of file descriptors (EMFILE, ENFILE), Node returns a child with no pipes and reports the reason as the
    // child's `error` event on the next tick.
    const watch = watchUncaught();
    const spawn = spyOn(childProcess, "spawn").mockImplementation((() => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit("error", Object.assign(new Error("spawn node EMFILE"), { code: "EMFILE" })));
      return child;
    }) as unknown as typeof childProcess.spawn);
    try {
      const failure = (await outcome(start("no-pipes.db"))) as Error;
      expect(failure.name).toBe("SQLiteWorkerError");
      expect(failure.message).toBe("SQLite worker failed: spawn node EMFILE");
      await nextTurn();
      expect(watch.seen).toEqual([]);
    } finally {
      watch.stop();
      spawn.mockRestore();
    }
  });

  test("a child killed from outside rejects its statement with the exit, naming the code and signal", async () => {
    const client = await start("killed.db");
    const child = (client as unknown as { child: { kill(signal: string): boolean } }).child;
    const running = outcome(client.queryRows(SLOW, []));
    child.kill("SIGKILL");
    const error = (await running) as Error;
    // Windows reports a killed child with an exit code and no signal; POSIX with the signal.
    expect(error.message).toMatch(/^SQLite worker exited \(code (null|\d+), signal (SIGKILL|none)\)/);
    expect(client.isAlive()).toBe(false);
  });
});

const IN_PROCESS_PAST_DEADLINE = titleUnless(
  "on the in-process driver a statement that ends past the deadline is refused with the time it took and the budget it was handed",
  MISSING_IN_PROCESS_WAL_READ_ONLY,
);

describe("the worker through the provider", () => {
  test("100,000 rows and a BLOB come back whole through the worker", async () => {
    const { provider, handle } = await opened(join(dir, `big-${crypto.randomUUID()}.db`));
    try {
      await query(provider, handle, "CREATE TABLE big (id INTEGER PRIMARY KEY, v TEXT)");
      await query(
        provider,
        handle,
        "WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 100000) INSERT INTO big (id, v) SELECT i, 'row-' || i FROM r",
      );
      const started = Date.now();
      const result = await query(provider, handle, "SELECT id, v FROM big ORDER BY id");
      const elapsed = Date.now() - started;
      expect(result.rows.length).toBe(100_000);
      expect(result.rows[0]).toEqual({ id: 1, v: "row-1" });
      expect(result.rows[99_999]).toEqual({ id: 100_000, v: "row-100000" });
      // The parent scans only each new chunk, so a quadratic whole-buffer rescan would blow this bound.
      expect(elapsed).toBeLessThan(30_000);
      await query(provider, handle, "CREATE TABLE blobs (id INTEGER PRIMARY KEY, b BLOB)");
      await query(provider, handle, "INSERT INTO blobs (id, b) VALUES (1, X'DEADBEEF00FF')");
      const blob = (await query(provider, handle, "SELECT b FROM blobs WHERE id = 1")).rows[0]?.b;
      // Bytes cross the value codec as bytes: the host reads a Uint8Array, where Studio's provider handed it a Buffer.
      expect(blob).toBeInstanceOf(Uint8Array);
      expect([...(blob as Uint8Array)]).toEqual([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  /** A file holding `t` with one row, written by an editor session. */
  async function seeded(name: string): Promise<string> {
    const file = join(dir, name);
    const { provider, handle } = await opened(file);
    await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    await query(provider, handle, "INSERT INTO t (id, v) VALUES (1, 'seeded')");
    await provider.close(handle, callContext());
    return file;
  }

  test("a cancelled statement is answered as cancelled, and the next statement starts a fresh child", async () => {
    const { provider, handle } = await opened(await seeded("cancel.db"));
    try {
      const slow = outcome(query(provider, handle, SLOW, undefined, { runId: "run-1" }));
      expect(await provider.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: true });
      expect(refusalOf(await slow)).toEqual({ kind: "cancelled", message: "Query was cancelled" });
      expect(await provider.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: false });
      expect((await query(provider, handle, "SELECT v FROM t")).rows).toEqual([{ v: "seeded" }]);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("a statement queued behind a cancelled one is answered with the worker's terminated error, not as cancelled", async () => {
    const { provider, handle, session } = await openedWithSession(await seeded("cancel-bystander.db"));
    // Passes every call through; read only to see the second statement handed to the child's queue.
    const sent = spyOn(SQLiteWorkerClient.prototype, "queryRows");
    try {
      const slow = outcome(query(provider, handle, SLOW, undefined, { runId: "run-cancelled" }));
      await whileRunning(session, "run-cancelled");
      const queued = outcome(query(provider, handle, "SELECT v FROM t", undefined, { runId: "run-queued" }));
      // oxlint-disable-next-line no-await-in-loop -- polls one turn of the event loop at a time.
      while (!sent.mock.calls.some((call) => call[3] === "run-queued")) await nextTurn();
      expect(await provider.console.cancel?.(handle, { runId: "run-cancelled" }, callContext())).toEqual({
        cancelled: true,
      });
      expect(refusalOf(await slow)).toEqual({ kind: "cancelled", message: "Query was cancelled" });
      expect(refusalOf(await queued)).toEqual({ kind: "database", message: "SQLite worker was terminated" });
      expect((await query(provider, handle, "SELECT v FROM t")).rows).toEqual([{ v: "seeded" }]);
    } finally {
      sent.mockRestore();
      await provider.close(handle, callContext());
    }
  });

  // The statement is the one the child runs before the cancel is sent, so the cancel has to stop the child itself.
  test("a cancel stops the statement the child is running, and the next statement starts a fresh child", async () => {
    const { provider, handle, session } = await openedWithSession(await seeded("cancel-running.db"));
    try {
      const first = session.worker;
      const slow = outcome(query(provider, handle, SLOW, undefined, { runId: "run-running" }));
      await whileRunning(session, "run-running");
      expect(await provider.console.cancel?.(handle, { runId: "run-running" }, callContext())).toEqual({
        cancelled: true,
      });
      expect(refusalOf(await slow)).toMatchObject({ kind: "cancelled" });
      expect(first?.isAlive()).toBe(false);
      expect((await query(provider, handle, "SELECT v FROM t")).rows).toEqual([{ v: "seeded" }]);
      expect(session.worker).not.toBe(first);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("parallel restarts after a cancel share one child", async () => {
    const { provider, handle, session } = await openedWithSession(await seeded("restart.db"));
    const starts = spyOn(SQLiteWorkerClient, "start");
    try {
      const slow = outcome(query(provider, handle, SLOW, undefined, { runId: "restart-q" }));
      await whileRunning(session, "restart-q");
      expect(await provider.console.cancel?.(handle, { runId: "restart-q" }, callContext())).toEqual({
        cancelled: true,
      });
      expect(refusalOf(await slow)).toMatchObject({ kind: "cancelled" });

      // Two statements racing to restart must share the one pending start.
      const [a, b] = await Promise.all([
        query(provider, handle, "SELECT 1 AS one"),
        query(provider, handle, "SELECT 2 AS two"),
      ]);
      expect(a.rows).toEqual([{ one: 1 }]);
      expect(b.rows).toEqual([{ two: 2 }]);
      expect(starts).toHaveBeenCalledTimes(1);
    } finally {
      starts.mockRestore();
      await provider.close(handle, callContext());
    }
  });

  test("the read-only path serves two statements after a deadline kills the worker", async () => {
    const { provider, handle } = await opened(await seeded("readonly-restart.db"), { policy: AGENT_STATEMENTS });
    /** A read-only execute of `statement` under the call's deadline. */
    const readOnly = async (statement: string, deadlineMs = 30_000) =>
      answered(
        await provider.console.execute(
          handle,
          { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 10, maxBytes: 1024 } } },
          callContext(deadlineMs),
        ),
      );
    try {
      expect(refusalOf(await rejection(readOnly(SLOW, 50))).kind).toBe("time-budget-refusal");
      // The kill left the worker dead; these two restart it and both succeed.
      expect((await readOnly("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
      expect((await readOnly("SELECT 2 AS two")).rows).toEqual([{ two: 2 }]);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  /** A read-only execute of `statement` on `handle` under a call deadline of `deadlineMs`. */
  function readOnlyOn(
    provider: ProviderImpl<ServedHandle>,
    handle: ServedHandle,
    statement: string,
    deadlineMs: number,
  ) {
    return provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 10, maxBytes: 1024 } } },
      callContext(deadlineMs),
    );
  }

  /** Has the session's `query_only` re-assert wait `ms` before it runs, as a slow restart of the child would. */
  function delayQueryOnly(session: SQLiteSession, ms: number): void {
    const enforce = session.enforceQueryOnly.bind(session);
    session.enforceQueryOnly = async () => {
      await Bun.sleep(ms);
      await enforce();
    };
  }

  test("the read-only time budget's refusal states the budget the call was handed, not the time a slow start left", async () => {
    const { provider, handle, session } = await openedWithSession(await seeded("budget-sentence.db"), {
      policy: AGENT_STATEMENTS,
    });
    try {
      delayQueryOnly(session, 300);
      const refusal = refusalOf(await rejection(readOnlyOn(provider, handle, SLOW, 1_000)));
      expect(refusal.kind).toBe("time-budget-refusal");
      const allowed = Number(
        /^Read-only execution exceeded the time budget: (\d+)ms allowed$/.exec(refusal.message)?.[1],
      );
      // The budget as the legacy provider stated its statement timeout: the deadline the call was handed, measured when
      // the call began, never the milliseconds the re-assert left.
      expect(allowed).toBeGreaterThan(990);
      expect(allowed).toBeLessThanOrEqual(1_000);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test.skipIf(MISSING_IN_PROCESS_WAL_READ_ONLY !== null)(IN_PROCESS_PAST_DEADLINE, async () => {
    const { provider, handle, session } = await openedWithSession(await seeded("budget-in-process.db"), {
      policy: AGENT_STATEMENTS,
      env: { LIBREDB_SQLITE_WORKER: "0" },
    });
    try {
      delayQueryOnly(session, 450);
      const refusal = refusalOf(await rejection(readOnlyOn(provider, handle, "SELECT v FROM t", 400)));
      expect(refusal.kind).toBe("time-budget-refusal");
      const [, took, allowed] = /^Read-only execution exceeded the time budget: (\d+)ms > (\d+)ms allowed$/
        .exec(refusal.message)
        ?.map(Number) ?? [NaN, NaN, NaN];
      expect(took).toBeGreaterThanOrEqual(440);
      expect(allowed).toBeGreaterThan(390);
      expect(allowed).toBeLessThanOrEqual(400);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("a read-only statement whose killed child cannot be restarted is answered as a database failure, as the editor's statement is", async () => {
    const file = await seeded("restart-fails.db");
    const { provider, handle, session } = await openedWithSession(file, { policy: AGENT_STATEMENTS });
    try {
      const worker = session.worker;
      if (worker === null) throw new Error("the read-only session runs no child");
      const exited = once(childOf(worker), "exit");
      worker.terminate();
      await exited;
      // The read-only open creates nothing, so the restarted child cannot open a file that is gone.
      await Promise.all([file, `${file}-wal`, `${file}-shm`].map(removeWhenReleased));
      const refusal = refusalOf(await rejection(readOnlyOn(provider, handle, "SELECT v FROM t", 30_000)));
      expect(refusal.kind).toBe("database");
      expect(refusal.message).toContain("unable to open database file");
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("the editor's deadline kills an overrunning statement", async () => {
    const { provider, handle } = await opened(await seeded("deadline.db"));
    try {
      const error = await rejection(query(provider, handle, SLOW, undefined, { deadlineMs: 200 }));
      expect(refusalOf(error).kind).toBe("timeout");
      expect((await query(provider, handle, "SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await provider.close(handle, callContext());
    }
  });

  test("disconnect returns at once while a long statement runs", async () => {
    const { provider, handle } = await opened(await seeded("disconnect.db"));
    const slow = outcome(query(provider, handle, SLOW));
    const started = Date.now();
    await provider.close(handle, callContext());
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(refusalOf(await slow).kind).toBe("database");
  });

  /**
   * A statement larger than the pipe buffer, stopped while it is still being written. The child is given a statement
   * it takes minutes to answer first, written to its stdin by the test itself under an id the client never issues, so
   * the statement under test stays queued in the pipe however late the stop comes: the child answers one line at a
   * time, and while it counts it reads nothing more. Without it the child could read the whole statement before a late
   * stop, as it did on a slow windows-latest runner, and then no write was left to fail.
   */
  test.each([
    ["the call's deadline", "deadline.db", "timeout"],
    ["a cancel", "cancel.db", "cancelled"],
    ["a disconnect", "disconnect.db", "database"],
  ] as const)(
    "%s rejects it with the worker's named error, and the failed write is dropped rather than thrown",
    async (trigger, name, kind) => {
      const watch = watchUncaught();
      const { provider, handle, session } = await openedWithSession(join(dir, `large-${name}`));
      const worker = session.worker;
      try {
        if (worker === null) throw new Error("a file session runs on a child");
        const events = recordWorkerEvents(worker);
        const closed = stdinClosed(worker);
        childOf(worker).stdin.write(`${JSON.stringify({ id: 0, op: "get", sql: SLOW })}\n`);
        const pending = outcome(
          query(provider, handle, LARGE, undefined, {
            runId: "large-q",
            ...(trigger === "the call's deadline" ? { deadlineMs: 200 } : {}),
          }),
        );
        if (trigger === "a cancel") {
          await whileRunning(session, "large-q");
          expect(await provider.console.cancel?.(handle, { runId: "large-q" }, callContext())).toEqual({
            cancelled: true,
          });
        } else if (trigger === "a disconnect") {
          await whileRunning(session, "large-q");
          await provider.close(handle, callContext());
        }

        expect(refusalOf(await pending).kind).toBe(kind);
        await closed;
        await nextTurn();
        expect(watch.seen).toEqual([]);
        // The stream did not close cleanly before the child died: the queued statement is what keeps the write
        // pending, so the case is not passing vacuously.
        expect(events[0]?.event).not.toBe("stdin-close");
      } finally {
        // A case that fails before its stop leaves the child counting for minutes.
        worker?.terminate();
        watch.stop();
        if (trigger !== "a disconnect") await provider.close(handle, callContext());
      }
    },
  );
});
