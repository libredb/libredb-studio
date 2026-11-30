/**
 * The SQLite child process, exercised for real: the client driven directly, and the provider through the record
 * Studio's host serves. The child is `node` with `node:sqlite` on every runtime, and is handed only the declared
 * environment.
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/sqlite-worker.test.ts at the parent of the move,
 * f4b581dfe); the move's case table in the lane's ledger names each legacy title's home here, and each title the port
 * has not carried yet. No case awaits a timer and then asserts a rejection a later timer settles: each outcome is
 * captured with a handler attached before the kill, which is what keeps windows-latest from spinning (PR 2331).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ValueCodecError } from "@libredb/provider-sdk/values";
import { SQLiteWorkerClient, type SQLiteWorkerOpen, workerEnvironment } from "../../src/worker";
import { callContext, declaredEnv, opened, query, refusalOf, rejection } from "../helpers/served";

/** A statement that cannot finish before it is killed: one billion recursive steps. */
const SLOW =
  "WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 1000000000) SELECT count(*) AS n FROM r";

const dir = mkdtempSync(join(tmpdir(), "sqlite-package-worker-"));

afterAll(async () => {
  // Windows keeps a WAL -shm memory mapping for a beat after SIGKILL ends its child, so the removal retries.
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(200);
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

/** Starts a child on `name` under the suite's directory, handed the declared environment. */
function start(name: string, timeoutMs?: number, open: Partial<SQLiteWorkerOpen> = {}): Promise<SQLiteWorkerClient> {
  return SQLiteWorkerClient.start({
    open: { dbPath: join(dir, name), readonly: false, queryOnly: false, ...open },
    env: workerEnvironment(declaredEnv()),
    timeoutMs,
  });
}

/** The settled outcome of `promise`: its value, or the error it rejected with. */
function outcome<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

describe("SQLite child-process worker", () => {
  test("cancelling a running statement rejects the statement queued behind it", async () => {
    const client = await start("queue.db");
    try {
      const slow = outcome(client.queryRows(SLOW, [], undefined, "slow"));
      const queued = outcome(client.queryRows("SELECT 1 AS one", [], undefined, "queued"));
      expect(client.isRunning("slow")).toBe(true);
      client.terminate("cancelled");
      expect(await slow).toMatchObject({ name: "SQLiteWorkerError", stop: "cancelled" });
      expect(await queued).toMatchObject({ name: "SQLiteWorkerError", stop: "cancelled" });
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
    const client = await start("env-timeout.db", 50);
    try {
      const killed = await outcome(client.all(SLOW));
      expect(killed).toMatchObject({ message: "SQLite worker timed out after 50ms (all)", stop: "timed-out" });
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

describe("the worker through the provider", () => {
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
});
