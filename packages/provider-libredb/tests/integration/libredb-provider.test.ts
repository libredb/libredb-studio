/**
 * LibreDB's session, end to end over the real driver the package bundles, against files in a temporary directory.
 *
 * Ported by title from Studio's legacy suite (tests/integration/db/libredb-provider.test.ts at 1689df5c3), which drove
 * the legacy provider class; here each case drives the session that class became (src/session.ts), opened as the
 * record opens it, with the open context Studio's host hands it (tests/helpers/served.ts). The session is synchronous,
 * so a legacy `connect()` is `LibreDBSession.open`, a `disconnect()` is `close()`, and an open that is refused leaves no
 * session behind, where the legacy class answered `isConnected()` false. A legacy title that asserted a `DatabaseError`
 * class asserts the package's error of the same contract kind. Every legacy title has a case here or a sentence:
 *
 * - the cases that read `getCapabilities()` or `getLabels()` (the capabilities, the key labels, the absent slow query
 *   sentence, the statement language sentence, the three declared kinds, `hasColumns`, the derived grouping refusal's
 *   flag, no maintenance, the panels not offered) are the manifest's now, and tests/unit/manifest.test.ts holds them
 *   against the legacy declaration and capabilities captured at 1689df5c3;
 * - "getPerformanceMetrics measures nothing" and "getSlowQueries stays empty" are gone with the two methods: the
 *   manifest offers neither panel, so Studio's host never asks (manifest.test "the calls offer ...");
 * - "runMaintenance is unsupported" is gone with the method: the manifest offers no maintenance;
 * - the two "two-level declaration" cases (standing ruling 5g) are gone: the container shape is the manifest's
 *   (`containerLevels: []`, `containerPathShapes: "exact"`), Studio's host refuses another shape before the call, and
 *   the session keeps only its own root check, so there is no declaration left to vary;
 * - "endOpenQueryTransaction() is not implemented" reads the record's implementation: no end of a scope and no
 *   transaction.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CATALOG_PREFIX, doc, kv, open, table } from "@libredb/libredb";
import type { OpenPolicy } from "@libredb/provider-sdk/calls";
import type { ObjectKind } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  LibreDBBudgetRefusal,
  LibreDBConfigError,
  LibreDBConnectionError,
  LibreDBError,
  LibreDBQueryError,
  LibreDBRefusedBeforeSend,
} from "../../src/errors";
import { libredbProviderImpl } from "../../src/provider";
import {
  LIBREDB_ACTIVE_SESSIONS_REFUSAL,
  LIBREDB_INDEX_STATS_REFUSAL,
  LIBREDB_MAX_KEY_SCAN,
  type LibreDBReadBudget,
  type LibreDBRows,
  LibreDBSession,
} from "../../src/session";
import { buildObjectFixture } from "../fixtures/object-fixture/01-object-fixture";
import { assertObjectSurface } from "../helpers/object-surface";
import { AGENT_STATEMENTS, EDITOR, OPERATIONS, type Opening, openContext } from "../helpers/served";
import {
  CHILD_TEST_TIMEOUT_MS,
  MISSING_POSIX_SPECIAL_FILES,
  makeFifo,
  runInChild,
  SERVED_MODULE,
  SESSION_MODULE,
} from "../helpers/special-files";

/** Remove a database file AND its 0.2.x exclusive-lock sidecar (`<path>.lock`). */
function rmDbFile(file: string): void {
  for (const f of [file, `${file}.lock`]) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* the file not being there is the state this function is asked for */
    }
  }
}

let tmpFile: string;
let tmpDir: string;

/** Every session a case opened, closed after it whatever the case did: the package's handle registry is process-wide. */
const openedSessions: LibreDBSession[] = [];

/** A session on `file` as the record opens it, under `policy`, with the opening's other members. */
function openSession(file: string, policy: OpenPolicy = EDITOR, opening: Opening = {}): LibreDBSession {
  const session = LibreDBSession.open(openContext(file, { ...opening, policy }));
  openedSessions.push(session);
  return session;
}

/** What `run` threw; a case that expected a refusal fails when it answered. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal, and the call answered");
}

/** A command's rows keyed by their columns, as the legacy provider's `QueryResult.rows` were. */
function rowsOf(answer: LibreDBRows): Record<string, unknown>[] {
  return answer.values.map((row) => Object.fromEntries(answer.fields.map((field, i) => [field, row[i]])));
}

function seed(file: string): void {
  const db = open({ path: file });
  const store = kv(db);
  store.set("user:1", "Ada");
  store.set("user:2", JSON.stringify({ name: "Grace", age: 45 }));
  store.set("order:1", "42");
  store.set("config", "on");
  db.close();
}

/**
 * Seed that, in addition to raw kv keys, creates a catalog-backed relational
 * table ("employees") and a document collection ("articles"). This populates the
 * database's reserved catalog so the session's catalog-aware schema view can be
 * exercised. The raw kv keys mirror the plain `seed()` so its assertions still
 * hold (user:*, order:*, config).
 */
function seedWithCatalog(file: string): void {
  const db = open({ path: file });

  // Raw kv keys (uncataloged namespaces).
  const store = kv(db);
  store.set("user:1", "Ada");
  store.set("user:2", JSON.stringify({ name: "Grace", age: 45 }));
  store.set("order:1", "42");
  store.set("config", "on");

  // A relational table: records a relational catalog entry with a schema.
  const employees = table(db, "employees", {
    primaryKey: "id",
    columns: { id: "string", name: "string", salary: "number", active: "boolean" },
  });
  employees.insert({ id: "1", name: "Ada", salary: 100, active: true });
  employees.insert({ id: "2", name: "Grace", salary: 120, active: false });

  // A document collection: records a document catalog entry on first put.
  const articles = doc(db, "articles");
  articles.put("a1", { title: "Hello", body: "world" });

  db.close();
}

beforeEach(() => {
  // A directory of our own (mode 0700), so no other user of the temp dir can plant or swap the file.
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-test-"));
  tmpFile = path.join(tmpDir, "test.libredb");
  seed(tmpFile);
});

afterEach(() => {
  for (const session of openedSessions.splice(0)) session.close();
  rmDbFile(tmpFile);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("LibreDBProvider: lifecycle & metadata", () => {
  test("an open with no file path is refused (no silent in-memory open)", () => {
    const error = thrown(() => openSession(tmpFile, EDITOR, { database: null }));
    expect(error).toBeInstanceOf(LibreDBConfigError);
    expect((error as Error).message).toMatch(/path/i);
  });

  test("a session opened without the file Studio's host admits is refused by name and creates nothing", () => {
    const neverAdmitted = path.join(tmpDir, "never-admitted.libredb");
    const error = thrown(() => openSession(neverAdmitted, EDITOR, { admittedFile: null }));
    expect(error).toBeInstanceOf(LibreDBConfigError);
    expect((error as Error).message).toBe(
      "This connection's file was not admitted by Studio: a LibreDB session opens only the file the host admitted for it",
    );
    expect(fs.existsSync(neverAdmitted)).toBe(false);
  });

  // #1450: `path.resolve(":memory:")` named a file `:memory:` in the server's working directory,
  // and Test Connection answered "Connected successfully" for it.
  test("refuses :memory: and leaves no file behind", () => {
    const stray = path.join(tmpDir, ":memory:");
    const error = thrown(() => openSession(stray, EDITOR, { database: ":memory:" }));
    expect(error).toBeInstanceOf(LibreDBConfigError);
    expect((error as Error).message).toMatch(/no in-memory mode/);
    expect(fs.existsSync(stray)).toBe(false);
  });

  // #1450: the kernel opens its `.lock` sidecar first, so a missing directory read as an ENOENT
  // about a `.lock` file the user never named.
  test("a path under a missing directory names the directory, not a .lock file", () => {
    const missingDir = path.join(tmpDir, `libredb-missing-${crypto.randomUUID()}`, "sub");
    const error = thrown(() => openSession(path.join(missingDir, "missing.libredb")));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toBe(
      `The directory ${missingDir} does not exist. Create it, or choose a file in an existing directory.`,
    );
    expect((error as Error).message).not.toContain(".lock");
    expect(fs.existsSync(missingDir)).toBe(false);
  });

  test("a directory is refused before the kernel opens it, naming the path, and no .lock is taken", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-special-"));
    try {
      const dir = path.join(parent, "a-directory");
      fs.mkdirSync(dir);
      const error = thrown(() => openSession(dir));
      expect(error).toBeInstanceOf(LibreDBConnectionError);
      expect((error as Error).message).toBe(`Failed to open LibreDB file: ${dir} is a directory, not a regular file`);
      expect(fs.readdirSync(parent)).toEqual(["a-directory"]);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  // The kernel opened a FIFO, took a `.lock` beside it, and Test Connection answered "Connected"
  // (measured on bun 1.4.2). In a child under a hard limit, so a regression to an open that blocks
  // fails here instead of hanging the suite. Linux and macOS only: Windows has no mkfifo.
  describe.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a FIFO as the database path or its .lock", () => {
    /** The child's open of `file` under the editor's policy: whether it opened, else the error's name and message. */
    const openInChild = (file: string) =>
      runInChild(
        [
          `const { LibreDBSession } = await import(${JSON.stringify(SESSION_MODULE)});`,
          `const { openContext } = await import(${JSON.stringify(SERVED_MODULE)});`,
          "try {",
          `  LibreDBSession.open(openContext(${JSON.stringify(file)})).close();`,
          "  report({ connected: true });",
          "} catch (error) {",
          "  report({ connected: false, error: error.name, message: error.message });",
          "}",
        ].join("\n"),
      );

    test(
      "is refused at once, naming the path, and no .lock is taken beside it",
      async () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-fifo-"));
        try {
          const fifo = path.join(parent, "nobody-writes.libredb");
          makeFifo(fifo);
          expect(await openInChild(fifo)).toEqual({
            report: {
              connected: false,
              error: "LibreDBConnectionError",
              message: `Failed to open LibreDB file: ${fifo} is a named pipe (FIFO), not a regular file`,
            },
            failure: null,
          });
          expect(fs.readdirSync(parent)).toEqual(["nobody-writes.libredb"]);
          expect(fs.statSync(fifo).isFIFO()).toBe(true);
        } finally {
          fs.rmSync(parent, { recursive: true, force: true });
        }
      },
      CHILD_TEST_TIMEOUT_MS,
    );

    // The kernel's lock() finds the `.lock` taken and reads it to judge whether it is stale, and that
    // read of a FIFO waited for a writer on the server's own thread: no tick for 8 s (measured on
    // bun 1.4.2 and Node v24.14.0), with the database itself missing.
    test(
      "a FIFO at its .lock is refused at once, naming the .lock, and the database is not created",
      async () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-fifo-lock-"));
        try {
          const dbPath = path.join(parent, "app.libredb");
          makeFifo(`${dbPath}.lock`);
          expect(await openInChild(dbPath)).toEqual({
            report: {
              connected: false,
              error: "LibreDBConnectionError",
              message: `Failed to open LibreDB file: ${dbPath}.lock is a named pipe (FIFO), not a regular file`,
            },
            failure: null,
          });
          expect(fs.readdirSync(parent)).toEqual(["app.libredb.lock"]);
        } finally {
          fs.rmSync(parent, { recursive: true, force: true });
        }
      },
      CHILD_TEST_TIMEOUT_MS,
    );
  });

  // The built-in sample connection lives under the default `./data`, so a relative path must keep
  // opening. Studio's host resolves it against the server's working directory and admits the absolute
  // path, and the session opens that admitted file, never the configured spelling.
  test("a relative path in an existing directory still opens", () => {
    const admitted = path.join(tmpDir, "relative.libredb");
    const session = openSession(admitted, EDITOR, { database: "relative.libredb" });
    session.close();
    expect(fs.existsSync(admitted)).toBe(true);
  });

  test("open then close against a real file, and a second close is a no-op", () => {
    const session = openSession(tmpFile);
    expect(session.listContainers()).toEqual([]);
    session.close();
    expect(() => session.listContainers()).toThrow(new LibreDBConnectionError("The LibreDB session is closed"));
    session.close();
  });
});

describe("LibreDBProvider: catalog-aware schema", () => {
  test("range/prefix queries never surface the reserved catalog keys", () => {
    const catalogFile = path.join(tmpDir, "catalog.libredb");
    seedWithCatalog(catalogFile);
    const session = openSession(catalogFile);

    // Full-keyspace range: the reserved keys sort first (U+0000) but must be filtered.
    const rng = rowsOf(session.query("range \x00 \u{10FFFF}"));
    expect(rng.every((r) => !String(r.key).startsWith("\x00"))).toBe(true);
    expect(rng.some((r) => String(r.key).includes("libredb:catalog:"))).toBe(false);

    // A prefix scan over the reserved marker returns nothing user-facing.
    expect(session.query("prefix \x00").rowCount).toBe(0);
  });
});

describe("LibreDBProvider: query commands", () => {
  test("get returns one row, JSON value pretty-printed", () => {
    const session = openSession(tmpFile);
    expect(rowsOf(session.query("get user:1"))).toEqual([{ key: "user:1", value: "Ada" }]);
    expect(rowsOf(session.query("get user:2"))[0]?.value).toBe(JSON.stringify({ name: "Grace", age: 45 }, null, 2));
  });

  test("get and prefix show a JSON value holding an integer past 2^53 exactly as stored", () => {
    // Measured on 0.2.2 on 2026-10-04: `put k '{"n":9007199254740993}'` stores those
    // digits, and pretty-printing through JSON.parse showed `"n": 9007199254740992`, which
    // Copy, every export and an edit-and-put cycle then carried. The stored text is shown
    // instead, so the digits are the file's own.
    const stored = '{"n":9007199254740993,"m":-9223372036854775808,"note":"ok"}';
    const session = openSession(tmpFile);
    session.query(`put big:1 '${stored}'`);
    expect(rowsOf(session.query("get big:1"))).toEqual([{ key: "big:1", value: stored }]);
    expect(rowsOf(session.query("prefix big:"))).toEqual([{ key: "big:1", value: stored }]);
  });

  test("get shows a wide decimal, a long fraction and an out-of-range exponent as stored", () => {
    // The same round trip rounds these too: measured on 0.2.2, 12345678901234567890.12 came
    // back as 12345678901234567000, 0.1234567890123456789 as 0.12345678901234568 and 1e400
    // as null.
    const session = openSession(tmpFile);
    const stored = ['{"amount":12345678901234567890.12}', '{"ratio":0.1234567890123456789}', '{"huge":1e400}'];
    for (const [index, value] of stored.entries()) session.query(`put wide:${index} '${value}'`);
    expect(rowsOf(session.query("prefix wide:")).map((row) => row.value)).toEqual(stored);
  });

  test("get on a missing key returns zero rows", () => {
    const res = openSession(tmpFile).query("get nope");
    expect(res.rowCount).toBe(0);
    expect(rowsOf(res)).toEqual([]);
  });

  test("prefix scans a group; range scans a half-open interval", () => {
    const session = openSession(tmpFile);
    expect(rowsOf(session.query("prefix user:")).map((r) => r.key)).toEqual(["user:1", "user:2"]);
    expect(rowsOf(session.query("range user:1 user:2")).map((r) => r.key)).toEqual(["user:1"]); // end excluded
  });

  test("put then delete round-trips durably", () => {
    const session = openSession(tmpFile);
    expect(rowsOf(session.query("put greeting hello"))).toEqual([{ changed: 1 }]);
    expect(rowsOf(session.query("get greeting"))[0]?.value).toBe("hello");
    expect(rowsOf(session.query("delete greeting"))).toEqual([{ changed: 1 }]);
    expect(session.query("get greeting").rowCount).toBe(0);
  });

  test("put preserves the rest of a multi-word value", () => {
    const session = openSession(tmpFile);
    session.query("put note hello world");
    expect(rowsOf(session.query("get note"))[0]?.value).toBe("hello world");
  });

  test("an unknown command throws a query error listing supported verbs", () => {
    const error = thrown(() => openSession(tmpFile).query("select * from users"));
    expect(error).toBeInstanceOf(LibreDBQueryError);
    expect((error as Error).message).toMatch(/get, put, delete, prefix, range/);
  });

  test("an unterminated quote is rejected", () => {
    expect(() => openSession(tmpFile).query('put key "unterminated')).toThrow(/quote/i);
  });

  test("a leading # comment line is skipped; the command runs", () => {
    expect(rowsOf(openSession(tmpFile).query("# read Ada\nget user:1"))).toEqual([{ key: "user:1", value: "Ada" }]);
  });

  test("blank lines are skipped", () => {
    expect(openSession(tmpFile).query("\n  \nget user:1").rowCount).toBe(1);
  });

  test("a multi-line cheatsheet runs its first real command (the prefix scan)", () => {
    const cheatsheet = [
      '# LibreDB commands for "user:*"',
      "",
      "# List every key under this prefix",
      "prefix user:",
      "",
      "# Read one entry",
      "get user:1",
    ].join("\n");
    // prefix ran, not get
    expect(rowsOf(openSession(tmpFile).query(cheatsheet)).map((r) => r.key)).toEqual(["user:1", "user:2"]);
  });

  test("input that is only comments/blank lines is rejected", () => {
    expect(() => openSession(tmpFile).query("# just a note\n\n")).toThrow(/only comments|no command/i);
  });
});

describe("LibreDBProvider: 0.2.x error mapping & locking", () => {
  test("a second open of a live-locked file is a clear connection error (LOCKED)", () => {
    const writer = open({ path: tmpFile }); // holds the exclusive <path>.lock
    try {
      const error = thrown(() => openSession(tmpFile));
      expect(error).toBeInstanceOf(LibreDBConnectionError);
      expect((error as Error).message).toMatch(/already open by another process/i);
    } finally {
      writer.close();
    }
  });

  test("an open takes the exclusive lock; close releases it (.lock removed)", () => {
    const session = openSession(tmpFile);
    expect(fs.existsSync(`${tmpFile}.lock`)).toBe(true);
    session.close();
    expect(fs.existsSync(`${tmpFile}.lock`)).toBe(false);
  });

  test("a non-LibreDB file is refused (NOT_A_DATABASE) and left byte-for-byte untouched", () => {
    const foreign = path.join(tmpDir, "foreign.libredb");
    const bytes = Buffer.from("definitely not a libredb database; long enough to pass the header probe\n");
    fs.writeFileSync(foreign, bytes);
    const error = thrown(() => openSession(foreign));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toMatch(/not a LibreDB database/i);
    // The refusal must not mutate the file (0.1.x used to truncate it to zero).
    expect(fs.readFileSync(foreign).equals(bytes)).toBe(true);
    // A refused open must not keep holding the exclusive lock.
    expect(fs.existsSync(`${foreign}.lock`)).toBe(false);
  });

  test("a file written by a newer format version is refused (UNSUPPORTED_VERSION)", () => {
    const future = path.join(tmpDir, "future.libredb");
    // "LRDB" magic + big-endian format version 99: a valid header from the future.
    fs.writeFileSync(future, Buffer.from([0x4c, 0x52, 0x44, 0x42, 0x00, 0x63, 0x00, 0x00]));
    const error = thrown(() => openSession(future));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toMatch(/newer version of LibreDB/i);
  });

  test("a write-ahead log damaged mid-file is refused (CORRUPT_WAL) and left byte-for-byte untouched", () => {
    // tmpFile holds four committed records. One byte of the FIRST record's payload is flipped, so its
    // checksum fails with intact records after it: damage, not a torn tail. The file header is 8 bytes
    // and a record header 12 (@libredb/libredb 0.2.2), so the payload starts at offset 20.
    const bytes = fs.readFileSync(tmpFile);
    bytes[8 + 12] = (bytes[8 + 12] as number) ^ 0xff;
    fs.writeFileSync(tmpFile, bytes);
    const before = fs.readFileSync(tmpFile);

    const error = thrown(() => openSession(tmpFile));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toMatch(/write-ahead log is corrupt mid-file; refusing to open/);
    expect(fs.readFileSync(tmpFile).equals(before)).toBe(true);
  });

  // The legacy provider swallowed a failing close and answered disconnected; the session raises the failure, and the
  // session is closed all the same, its handle let go of first.
  test("a close that fails is raised, and still leaves the session closed and the file free", () => {
    const session = openSession(tmpFile);
    const held = (session as unknown as { db: { close: () => void } }).db;
    const close = held.close.bind(held);
    held.close = () => {
      close();
      throw new Error("EIO: i/o error, close");
    };
    expect(() => session.close()).toThrow("EIO: i/o error, close");
    expect(() => session.query("get user:1")).toThrow(new LibreDBConnectionError("The LibreDB session is closed"));
    // The lock was released by the close that ran, so the file opens again.
    openSession(tmpFile).close();
  });

  test("a malformed UTF-16 put value (lone surrogate) is a query error, and the session survives", () => {
    const session = openSession(tmpFile);
    const error = thrown(() => session.query("put broken \uD800"));
    expect(error).toBeInstanceOf(LibreDBQueryError);
    expect((error as Error).message).toMatch(/utf-16|surrogate/i);
    // The invalid write must not poison the open handle.
    expect(session.query("get user:1").rowCount).toBe(1);
  });
});

describe("LibreDBProvider: monitoring", () => {
  test("getHealth reports a single embedded connection and the file size", () => {
    const health = openSession(tmpFile).getHealth();
    expect(health.activeConnections).toBe(1);
    expect(health.databaseSize).toMatch(/\d/); // human-formatted, e.g. "12.0 KB"
    // The kernel publishes no cache statistics, so there is no ratio to report.
    expect(health.cacheHitRatio).toBe("N/A");
    expect(health.slowQueries).toEqual([]);
    expect(health.activeSessions).toEqual([]);
  });

  test("getActiveSessions is refused with its reason, not answered as an empty session list", () => {
    const session = openSession(tmpFile);
    expect(() => session.getActiveSessions()).toThrow(LIBREDB_ACTIVE_SESSIONS_REFUSAL);
    // Health must keep answering: Test Connection calls it and the connection dialog's save is
    // gated on that request (#455).
    expect(session.getHealth().activeSessions).toEqual([]);
  });

  test("getIndexStats is refused: this engine has no index object to count", () => {
    expect(() => openSession(tmpFile).getIndexStats()).toThrow(LIBREDB_INDEX_STATS_REFUSAL);
  });

  test("getTableStats counts every namespace's keys and names the lens it belongs to", () => {
    rmDbFile(tmpFile);
    seedWithCatalog(tmpFile);
    const stats = openSession(tmpFile).getTableStats();
    const byName = new Map(stats.map((s) => [s.tableName, s]));
    // The same groups the schema tree shows, with the same counts: both read one scan.
    expect(byName.get("employees:*")?.rowCount).toBe(2);
    expect(byName.get("articles:*")?.rowCount).toBe(1);
    expect(byName.get("user:*")?.rowCount).toBe(2);
    expect(byName.get("order:*")?.rowCount).toBe(1);
    expect(byName.get("config")?.rowCount).toBe(1);
    // LibreDB has no schema namespace, so the column carries the namespace's lens: the
    // one thing the catalog does declare about it.
    expect(byName.get("employees:*")?.schemaName).toBe("relational");
    expect(byName.get("articles:*")?.schemaName).toBe("document");
    expect(byName.get("config")?.schemaName).toBe("kv");

    // No per-namespace bytes exist in the file format, so the byte fields stay ABSENT
    // rather than carrying a zero the Storage tab would sum as a measurement.
    for (const row of stats) {
      expect(row.tableSizeBytes).toBeUndefined();
      expect(row.indexSizeBytes).toBeUndefined();
      expect(row.totalSize).toBe("N/A");
    }
    // Five namespaces: the panel that fabricated zero tables on a database with tables answers them all.
    expect(stats).toHaveLength(5);
  });

  test("getTableStats reports an empty cataloged namespace as a real zero", () => {
    rmDbFile(tmpFile);
    const db = open({ path: tmpFile });
    table(db, "empty_table", { primaryKey: "id", columns: { id: "string" } });
    db.close();

    // The catalog declares the table and the scan found none of its keys: zero rows is
    // the measurement here, which is exactly what an empty answered panel may mean.
    expect(openSession(tmpFile).getTableStats()).toEqual([
      {
        schemaName: "relational",
        tableName: "empty_table:*",
        rowCount: 0,
        totalSize: "N/A",
        totalSizeBytes: 0,
      },
    ]);
  });

  test("getOverview reports file size and group count", () => {
    const overview = openSession(tmpFile).getOverview();
    expect(overview.databaseSizeBytes).toBeGreaterThan(0);
    expect(overview.tableCount).toBe(3); // user:*, order:*, config
  });

  test("getStorageStats lists the file path", () => {
    const storage = openSession(tmpFile).getStorageStats();
    expect(storage).toHaveLength(1);
    expect(storage[0]?.location).toBe(tmpFile);
    expect(storage[0]?.sizeBytes).toBeGreaterThan(0);
  });

  // `fileSizeBytes()` used to return 0 on any statSync failure, so getOverview() published a
  // measured-looking zero indistinguishable from an empty database (#546).
  // `DatabaseOverview.databaseSizeBytes` is optional exactly so a failed read can say nothing
  // instead; `StorageStats.sizeBytes` has no such escape (required number), so it keeps 0 as its
  // own fallback.
  describe("when the database file cannot be stat'd", () => {
    function failingStat() {
      return spyOn(fs, "statSync").mockImplementation(() => {
        throw new Error("EACCES: permission denied, stat");
      });
    }

    test("getOverview omits databaseSizeBytes, and databaseSize reads N/A", () => {
      const session = openSession(tmpFile);
      const spy = failingStat();
      try {
        const overview = session.getOverview();
        expect(overview.databaseSizeBytes).toBeUndefined();
        expect("databaseSizeBytes" in overview).toBe(false);
        expect(overview.databaseSize).toBe("N/A");
        // The catalog scan does not go through statSync, so the rest of the
        // overview is unaffected by the mocked failure.
        expect(overview.tableCount).toBe(3);
      } finally {
        spy.mockRestore();
      }
    });

    test("getHealth reads N/A rather than a formatted zero", () => {
      const session = openSession(tmpFile);
      const spy = failingStat();
      try {
        expect(session.getHealth().databaseSize).toBe("N/A");
      } finally {
        spy.mockRestore();
      }
    });

    test("getStorageStats keeps sizeBytes at 0, its own required-field fallback", () => {
      const session = openSession(tmpFile);
      const spy = failingStat();
      try {
        const storage = session.getStorageStats();
        expect(storage[0]?.sizeBytes).toBe(0);
        // The formatted string moves with the same absence getHealth/getOverview
        // report, even though the byte figure itself is coerced back to 0 here.
        expect(storage[0]?.size).toBe("N/A");
      } finally {
        spy.mockRestore();
      }
    });
  });
});

// ============================================================================
// Object surface (#789)
//
// Built by the package's tests/fixtures/object-fixture/01-object-fixture.ts, imported rather than
// retyped: standing ruling 5i makes the fixture part of the deliverable, and this engine is
// embedded, so the fixture is a module a person can also run to get a durable file instead of a
// compose mount.
// ============================================================================

describe("LibreDBProvider object surface (#789)", () => {
  let fixtureDir: string;
  let fixtureFile: string;
  let session: LibreDBSession;

  /** The kinds the manifest's object model declares, which the session reads too. */
  const kinds = (manifest.engines[0]?.objects?.objectKinds ?? []) as readonly ObjectKind[];

  /** Close the session, run `write` on a writer of the fixture's own, and open the session again. */
  function rewrite(write: (db: ReturnType<typeof open>) => void): void {
    session.close();
    const writer = open({ path: fixtureFile });
    try {
      write(writer);
    } finally {
      writer.close();
    }
    session = openSession(fixtureFile);
  }

  /** Writes `LIBREDB_MAX_KEY_SCAN + 500` keys named by `name`, in one kernel transaction (about 30 ms, not 12 s). */
  function pastTheCap(name: (i: number) => string): void {
    rewrite((writer) => {
      const encoder = new TextEncoder();
      writer.transact((tx) => {
        for (let i = 0; i < LIBREDB_MAX_KEY_SCAN + 500; i++) {
          tx.set(encoder.encode(name(i)), encoder.encode("x"));
        }
      });
    });
  }

  beforeEach(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-objects-"));
    fixtureFile = path.join(fixtureDir, "object-fixture.libredb");
    buildObjectFixture(fixtureFile);
    session = openSession(fixtureFile);
  });

  afterEach(() => {
    session.close();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  // The legacy case's capability half (three kinds, no container level, no row writes, no source)
  // is the manifest's object model, held by manifest.test.ts; what stays here is the record's half:
  // a declaration with no reader behind it would surface as a refusal at runtime rather than a red
  // build, and the record offers the tree and no source.
  test("declares the three kinds the store holds and no container level", () => {
    expect(kinds.map((kind) => kind.id)).toEqual(["table", "collection", "keyspace"]);
    expect(manifest.engines[0]?.objects?.containerLevels).toEqual([]);
    const objects = libredbProviderImpl().objects;
    expect(objects?.tree).toBeFunction();
    expect(objects?.source).toBeUndefined();
  });

  test("object surface conformance against the fixture", () => {
    assertObjectSurface(session, {
      containers: [],
      kinds: { table: 3, collection: 2, keyspace: 3 },
      sampleObject: { path: ["employees:*"], kind: "table" },
    });
  });

  test("describeObject answers a named, typed column for each of the three kinds", () => {
    // One object per kind, all three from the fixture: a cataloged table, a cataloged
    // document collection and a derived raw grouping, which are exactly the three arms of
    // `columnsForGroup`. Both fields are checked because the tree feeds `column.name` to
    // `pathKey`, where a non-string throws inside the walk and unmounts the tree.
    for (const [kind, objectPath] of [
      ["table", ["employees:*"]],
      ["collection", ["notes:*"]],
      ["keyspace", ["cache:*"]],
    ] as const) {
      const detail = session.describeObject(objectPath, kind);
      expect(detail.columns.length).toBeGreaterThan(0);
      for (const column of detail.columns) {
        expect(typeof column.name).toBe("string");
        expect(column.name.trim()).not.toBe("");
        expect(typeof column.type).toBe("string");
        expect(String(column.type).trim()).not.toBe("");
      }
    }
  });

  /**
   * The fourth `KindCount` state, and this engine is the proof that it is PER KIND: one
   * record answers two populations and one floor. `table` and `collection` come from
   * `catalog(db)`, which is read whole however far the key walk got, so they stay exact
   * while the derived `keyspace` count becomes a floor once the walk stops short (#789).
   */
  test("a key scan stopped at its cap makes the derived count a FLOOR while the cataloged counts stay exact", () => {
    pastTheCap((i) => `bulk:${i}`);
    const counts = session.countObjects([]);
    // ONE, on a file whose derived groupings are four: the walk spent its whole budget
    // inside `bulk:` and never reached `cache:*`, `notes` or `standalone`, which sort after
    // it. A bare `1` on this file is not an imprecise number, it is a wrong fact, and that
    // is the whole reason the state exists.
    expect(counts.keyspace).toEqual({
      count: 1,
      sampledFrom: "the first 10,000 keys of a bounded key scan",
    });
    // The two cataloged kinds are NOT marked, in the same answer, from the same pass.
    expect(counts.table).toEqual({ count: 3 });
    expect(counts.collection).toEqual({ count: 2 });
  });

  test("a key scan that reached the end of the file leaves every count exact", () => {
    // The control for the test above: without it, marking the derived count a floor
    // unconditionally passes that assertion and is wrong on every ordinary file, where the
    // walk reached every key there is and `3` is a measurement rather than a lower bound.
    const counts = session.countObjects([]);
    expect(counts.keyspace).toEqual({ count: 3 });
    expect("sampledFrom" in (counts.keyspace ?? {})).toBe(false);
  });

  test("listContainers answers no container, because the engine has none", () => {
    expect(session.listContainers()).toEqual([]);
  });

  test("the catalog names the tables and collections; the scan derives the rest", () => {
    expect(session.countObjects([])).toEqual({
      table: { count: 3 },
      collection: { count: 2 },
      keyspace: { count: 3 },
    });

    // Addressed by the GROUP, which is the only identifier unique within the parent here,
    // and labelled with the same pattern the tree answers. SORTED, and `applicants` is the row
    // that proves it: the enumerator reaches it after `employees`, because `scanGroups` appends
    // a cataloged namespace the scan never saw.
    expect(session.listObjects([], "table")).toEqual([
      { path: ["applicants:*"], name: "applicants:*", kind: "table", rowCount: 0 },
      { path: ["employees:*"], name: "employees:*", kind: "table", rowCount: 2 },
      // Cataloged and empty: the scan reached none of its keys because it has none, and
      // the catalog still names it. A count of 0 rows here is the engine answering none.
      { path: ["vacancies:*"], name: "vacancies:*", kind: "table", rowCount: 0 },
    ]);
    expect(session.listObjects([], "collection")).toEqual([
      { path: ["articles:*"], name: "articles:*", kind: "collection", rowCount: 2 },
      { path: ["notes:*"], name: "notes:*", kind: "collection", rowCount: 1 },
    ]);
    // The derived groupings, and NOT the four cataloged namespaces whose keys they would
    // otherwise double-count.
    expect(session.listObjects([], "keyspace")).toEqual([
      { path: ["cache:*"], name: "cache:*", kind: "keyspace", rowCount: 2 },
      { path: ["notes"], name: "notes", kind: "keyspace", rowCount: 1 },
      { path: ["standalone"], name: "standalone", kind: "keyspace", rowCount: 1 },
    ]);
  });

  /**
   * ONE ADDRESS, ONE OBJECT, across every kind this engine declares (#789).
   *
   * All three kinds here are `role: "relation"`, so nothing downstream that filters by role can
   * tell two same-addressed objects apart, and the flat reading, which spells one string per
   * object, then addresses both and resolves to neither. Measured on @libredb/libredb 0.2.2: with
   * a bare key `notes` written beside a document collection `notes`, `doc(db, "notes").all()`
   * yields `n1` and not the bare key, and `kv.get("notes")` answers the bare value with the
   * collection intact. Two objects, not one listed twice. So they must not share an address.
   */
  test("no two objects share an address, whatever the catalog and the key scan both hold", () => {
    const listed = kinds.flatMap((kind) => session.listObjects([], kind.id));
    const addresses = listed.map((object) => object.path.join("\u0000"));

    expect(listed.length).toBeGreaterThan(1);
    expect([...new Set(addresses)].sort()).toEqual([...addresses].sort());
  });

  test("one NAME, two objects, two addresses: the collision the catalog allows is separated by the group", () => {
    // They used to be published at ONE address, `["notes"]`, under two kinds that are both
    // `role: "relation"`. The group separates them, and the engine's own grammar is what it
    // separates them by: `prefix notes:` reaches the collection and `get notes` the key.
    const collection = session.describeObject(["notes:*"], "collection");
    const key = session.describeObject(["notes"], "keyspace");
    expect(collection.columns.map((column) => column.name)).toEqual(["id", "document"]);
    expect(key.columns.map((column) => column.name)).toEqual(["key", "value"]);
    expect(collection.path).toEqual(["notes:*"]);
    expect(key.path).toEqual(["notes"]);
    // The LABEL is unchanged and is still the key pattern, which is what a generated
    // command needs: `get notes` reads a key nobody stored (#518).
    const listed = session.listObjects([], "collection");
    expect(listed.find((object) => object.path[0] === "notes:*")?.name).toBe("notes:*");
  });

  test("describeObject answers a cataloged table's real columns, and no index or foreign key", () => {
    const detail = session.describeObject(["employees:*"], "table");
    expect(detail.columns).toEqual([
      { name: "id", type: "string", nullable: false, isPrimary: true },
      { name: "name", type: "string", nullable: false, isPrimary: false },
      { name: "salary", type: "number", nullable: false, isPrimary: false },
      { name: "active", type: "boolean", nullable: false, isPrimary: false },
    ]);
    // Facts about the engine: the kernel has no secondary index and the catalog records
    // nothing that references another namespace.
    expect(detail.indexes).toEqual([]);
    expect(detail.foreignKeys).toEqual([]);
  });

  test("an object the current read does not hold raises rather than answering an empty shape", () => {
    expect(() => session.describeObject(["no_such_table"], "table")).toThrow(/holds no "table" named "no_such_table"/);
    // A cataloged name under the WRONG kind is the same refusal: the kind decides.
    expect(() => session.describeObject(["employees"], "collection")).toThrow(
      /holds no "collection" named "employees"/,
    );
  });

  test("an undeclared kind is refused by the DECLARATION, on both methods", () => {
    expect(() => session.listObjects([], "view")).toThrow(/declares no object kind "view"/);
    expect(() => session.describeObject(["x"], "view")).toThrow(/declares no object kind "view"/);
  });

  test("a container path of another engine's shape is refused, from the declaration", () => {
    expect(() => session.countObjects(["main"])).toThrow(/container path is empty, received \["main"\]/);
    expect(() => session.listObjects(["main"], "table")).toThrow(/container path is empty/);
    expect(() => session.describeObject(["main", "employees"], "table")).toThrow(
      /path is \[name\], received \["main","employees"\]/,
    );
  });

  /**
   * Standing ruling 5a, enumerate the ENGINE and not the fixture.
   *
   * `CatalogEntry.kind` is a union of three and only `relational` and `document` are ever
   * written by @libredb/libredb 0.2.2 (measured: a raw kv write leaves the catalog untouched,
   * and the two lens constructors are its only writers). The third arm, `kv`, and any arm a
   * later release adds, must still reach the tree rather than falling out of both the count
   * and the listing, so the mapping is total and lands on the derived grouping where the
   * namespace's keys are visible anyway. No fixture the driver can build produces such an
   * entry, so the catalog key is written through the RAW kv lens, the layer the driver
   * documents as having full keyspace access.
   */
  test("a catalog entry this declaration does not model keeps its keys in the derived grouping", () => {
    rewrite((writer) => {
      kv(writer).set(`${CATALOG_PREFIX}legacy`, JSON.stringify({ kind: "kv" }));
      kv(writer).set("legacy:1", "a namespace cataloged under an arm this session does not model");
    });

    expect(session.countObjects([])).toEqual({
      table: { count: 3 },
      collection: { count: 2 },
      keyspace: { count: 4 },
    });
    expect(session.listObjects([], "keyspace").map((object) => object.path)).toEqual([
      ["cache:*"],
      ["legacy:*"],
      ["notes"],
      ["standalone"],
    ]);
    // And it describes, so the row is not a dead entry in a listing.
    expect(session.describeObject(["legacy:*"], "keyspace").columns.map((column) => column.name)).toEqual([
      "key",
      "value",
    ]);
  });

  /**
   * The same ruling, on the case the test above cannot see: the unmodelled entry holds NO keys.
   * A cataloged entry with zero keys is never produced by the scan, and the injection that
   * exists for exactly that case (the one that makes the empty table `vacancies` a listable
   * object) used to skip the `kv` arm before `objectKindFor` was ever asked. The injection is
   * now total too: it asks the same mapping every other group is put through.
   */
  test("a cataloged entry of an unmodelled arm holding ZERO keys is still counted and listed", () => {
    rewrite((writer) => {
      // The entry and nothing under it: the key scan can never reach this namespace, so only
      // the injection can put it in front of the mapping.
      kv(writer).set(`${CATALOG_PREFIX}orphan`, JSON.stringify({ kind: "kv" }));
    });

    expect(session.countObjects([])).toEqual({
      table: { count: 3 },
      collection: { count: 2 },
      keyspace: { count: 4 },
    });
    const keyspaces = session.listObjects([], "keyspace");
    expect(keyspaces.map((object) => object.path)).toEqual([["cache:*"], ["notes"], ["orphan:*"], ["standalone"]]);
    expect(keyspaces.find((object) => object.path[0] === "orphan:*")?.rowCount).toBe(0);
    // And it describes, so the row is not a dead entry in a listing.
    expect(session.describeObject(["orphan:*"], "keyspace").columns.map((column) => column.name)).toEqual([
      "key",
      "value",
    ]);
  });

  /**
   * Standing ruling 4: `tablesAreDerivedGroupings` is a REFUSAL, and the manifest states it
   * (manifest.test.ts holds it beside the declaration, with no maintenance offered). It costs
   * the two CATALOGED kinds their Profile item as well, and measured, that costs nothing: the
   * profile route profiles SQL and a MongoDB `aggregate` document only, and the pipeline it sent
   * a LibreDB table before its own refusal existed is what the grammar rejects with the message
   * this test pins.
   */
  test("the derived-grouping refusal survives the declaration, and Profile could not work anyway", () => {
    expect(manifest.engines[0]?.objects?.tablesAreDerivedGroupings).toBe(true);
    expect(() =>
      session.query(JSON.stringify({ collection: "employees", operation: "aggregate", pipeline: [] })),
    ).toThrow(/Unknown command .* Supported: get, put, delete, prefix, range/);
  });

  // ==========================================================================
  // The bulk column read (#789)
  // ==========================================================================

  /**
   * ONE enumeration for the whole folder, and the count of passes is what is asserted.
   *
   * `enumerate()` is the single reader of the catalog and the keyspace on this engine, so the
   * thing that would re-introduce the N+1 here is not a second statement but a second PASS: a
   * body looping `describeObject` would scan the file once per object. `scanGroups` is spied to
   * count the passes rather than the time, because an embedded engine is fast enough that a
   * timing comparison would pass either way.
   */
  test("describeObjects reads the file ONCE for a whole folder, not once per object", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the pass counter reaches a private method.
    const scan = spyOn(session as any, "scanGroups");
    const batch = session.describeObjects([], "table");
    expect(scan).toHaveBeenCalledTimes(1);
    expect(batch.details.map((detail) => detail.path)).toEqual([["applicants:*"], ["employees:*"], ["vacancies:*"]]);
    expect(batch.truncated).toBeUndefined();
  });

  test("every kind on this engine has columns, and the bulk read spells them as the single read does", () => {
    for (const kind of ["table", "collection", "keyspace"] as const) {
      const batch = session.describeObjects([], kind);
      const listed = session.listObjects([], kind);
      // Every detail path was NAMED by the listing, and nothing the listing named is missing.
      expect(batch.details.map((detail) => detail.path)).toEqual(listed.map((object) => object.path));
      for (const detail of batch.details) {
        // Byte-identical to the single read of the same object, which is what one shared
        // mapper buys: two copies would be two chances to spell a column differently.
        expect(detail).toEqual(session.describeObject(detail.path, kind));
      }
    }
  });

  test("the three lenses come through the bulk read intact", () => {
    const tables = session.describeObjects([], "table");
    expect(tables.details.find((detail) => detail.path[0] === "employees:*")?.columns).toEqual([
      { name: "id", type: "string", nullable: false, isPrimary: true },
      { name: "name", type: "string", nullable: false, isPrimary: false },
      { name: "salary", type: "number", nullable: false, isPrimary: false },
      { name: "active", type: "boolean", nullable: false, isPrimary: false },
    ]);
    const collections = session.describeObjects([], "collection");
    expect(collections.details.find((detail) => detail.path[0] === "notes:*")?.columns).toEqual([
      { name: "id", type: "string", nullable: false, isPrimary: true },
      { name: "document", type: "object", nullable: true, isPrimary: false },
    ]);
    const keyspaces = session.describeObjects([], "keyspace");
    // The RAW half of the `notes` collision, described as key/value while the cataloged
    // half above is described as a document collection. Two objects, two shapes, one name.
    expect(keyspaces.details.find((detail) => detail.path[0] === "notes")?.columns).toEqual([
      { name: "key", type: "string", nullable: false, isPrimary: true },
      { name: "value", type: "string", nullable: true, isPrimary: false },
    ]);
    // Facts about the engine, on every kind: one ordered keyspace has no secondary index
    // and the catalog records nothing that references another namespace.
    for (const batch of [tables, collections, keyspaces]) {
      for (const detail of batch.details) {
        expect(detail.indexes).toEqual([]);
        expect(detail.foreignKeys).toEqual([]);
      }
    }
  });

  test("the caller's bound cuts the SORTED enumeration and reports the caller's own limit", () => {
    const batch = session.describeObjects([], "table", 2);
    // `applicants:*` and `employees:*`, in the order `comparePaths` puts them, and NOT the
    // order the enumerator reached them in: `applicants:*` is injected after `employees:*`
    // because the key scan never saw it. The cut is applied after the sort, so a bounded
    // read's membership on this engine is OURS rather than the engine's.
    expect(batch.details.map((detail) => detail.path)).toEqual([["applicants:*"], ["employees:*"]]);
    expect(batch.truncated).toEqual({
      limit: 2,
      reason: "the bulk column read was bounded at 2 objects by its caller",
    });
  });

  test("a bound the folder fits inside reports nothing", () => {
    const batch = session.describeObjects([], "collection", 2);
    expect(batch.details.length).toBe(2);
    expect(batch.truncated).toBeUndefined();
  });

  test("a bound of exactly the folder size reports nothing, which is the off-by-one", () => {
    expect(session.describeObjects([], "table", 3).truncated).toBeUndefined();
    expect(session.describeObjects([], "table", 4).truncated).toBeUndefined();
  });

  /**
   * The bound this session did NOT choose, reported rather than hidden.
   *
   * The key walk stops at `LIBREDB_MAX_KEY_SCAN`, which is a cap nobody asked for on this call,
   * and on a file larger than it the derived groupings are the groupings of a SAMPLE. The two
   * CATALOGED kinds are not marked in the same answer, because `catalog()` is read whole.
   */
  test("a key scan stopped at its cap is reported as truncation on the derived kind alone", () => {
    pastTheCap((i) => `bulk:${i}`);
    const keyspaces = session.describeObjects([], "keyspace");
    expect(keyspaces.details.map((detail) => detail.path)).toEqual([["bulk:*"]]);
    expect(keyspaces.truncated).toEqual({
      limit: 1,
      reason: "the key walk stopped at the first 10,000 keys of a bounded key scan",
    });
    // The same answer, unmarked, for the two kinds the CATALOG enumerates.
    expect(session.describeObjects([], "table").truncated).toBeUndefined();
    expect(session.describeObjects([], "collection").truncated).toBeUndefined();
  });

  test("both bounds at once name both, and the limit reported is the caller's", () => {
    pastTheCap((i) => `b${i % 3}:${i}`);
    const batch = session.describeObjects([], "keyspace", 1);
    expect(batch.details.map((detail) => detail.path)).toEqual([["b0:*"]]);
    expect(batch.truncated).toEqual({
      limit: 1,
      reason:
        "the bulk column read was bounded at 1 object by its caller, and the key walk " +
        "stopped at the first 10,000 keys of a bounded key scan",
    });
  });

  test("an undeclared kind is refused by the DECLARATION, naming the engine and the kind", () => {
    expect(() => session.describeObjects([], "view")).toThrow(/LibreDB declares no object kind "view"/);
  });

  test("a container path of another engine's shape is refused before anything is read", () => {
    expect(() => session.describeObjects(["main"], "table")).toThrow(/container path is empty, received \["main"\]/);
  });

  test("a limit that is not a positive whole number is refused, never clamped", () => {
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      expect(() => session.describeObjects([], "table", limit)).toThrow(
        /bulk column read limit must be a positive whole number/,
      );
    }
    // The guard runs AFTER the declaration check and AFTER the container check, which is
    // the order the reference sets: a caller gets the strongest true statement first.
    expect(() => session.describeObjects([], "view", 0)).toThrow(/declares no object kind "view"/);
    expect(() => session.describeObjects(["main"], "table", 0)).toThrow(/container path is empty/);
  });

  /**
   * The sort is OURS and the walk is the ENGINE's, and on these two names they disagree.
   *
   * The kernel walks `U+E000` first (bytes `ee 80 80` below `f0 9f 98 80`) and `comparePaths`
   * puts `U+1F600` first (the high surrogate `D83D` below `E000`), so a bounded read keeps the
   * emoji and not the private-use character.
   */
  test("the bounded read cuts in comparePaths order, which is the reverse of the kernel's byte order", () => {
    rewrite((writer) => {
      kv(writer).set("\u{E000}", "private use");
      kv(writer).set("\u{1F600}", "emoji");
    });

    const exotic = session
      .describeObjects([], "keyspace")
      .details.map((detail) => detail.path[0])
      .filter((name) => name === "\u{E000}" || name === "\u{1F600}");
    expect(exotic).toEqual(["\u{1F600}", "\u{E000}"]);
    // The control, and it is what makes the assertion above non-vacuous: the kernel's own
    // walk answers the two the other way round. The `range` covers exactly this pair,
    // because every other key in the fixture is ASCII and sorts below both on either order.
    const walked = rowsOf(session.query("range \u{E000} \u{10FFFF}")).map((row) => String(row.key));
    expect(walked).toEqual(["\u{E000}", "\u{1F600}"]);
  });
});

// ============================================================================
// endOpenQueryTransaction() (D75)
// ============================================================================

describe("endOpenQueryTransaction()", () => {
  test("is not implemented: the record offers no end of a scope and no transaction", () => {
    const { console } = libredbProviderImpl();
    expect(console.endScope).toBeUndefined();
    expect(console.transaction).toBeUndefined();
  });
});

// ============================================================================
// The agent's read-only path
// ----------------------------------------------------------------------------
// Opened under the agent read-only profile, the session reads the file through the read-only file adapter: no writer
// lock is taken, so it opens beside the editor's writer, and nothing it is asked can change the file. Every case
// compares the directory byte for byte, because the property is the file's, not what the session reports.
// ============================================================================

describe("LibreDBProvider: the agent read-only profile", () => {
  const BUDGET: LibreDBReadBudget = { timeoutMs: 5000, maxRows: 100, maxBytes: 1_000_000 };

  /** Every file in the test directory with its bytes and its modification time. */
  function directory(): Record<string, { bytes: string; mtimeMs: number }> {
    return Object.fromEntries(
      fs
        .readdirSync(tmpDir)
        .sort()
        .map((name) => {
          const full = path.join(tmpDir, name);
          return [name, { bytes: fs.readFileSync(full).toString("base64"), mtimeMs: fs.statSync(full).mtimeMs }];
        }),
    );
  }

  const reader = (file = tmpFile) => openSession(file, AGENT_STATEMENTS);
  const read = (session: LibreDBSession, statement: string, budget: LibreDBReadBudget = BUDGET) =>
    rowsOf(session.queryReadOnly(statement, budget, false));

  test("queryReadOnly refuses a session the editor opened, before anything is read", () => {
    const error = thrown(() => openSession(tmpFile).queryReadOnly("get user:1", BUDGET, false));
    expect(error).toBeInstanceOf(LibreDBRefusedBeforeSend);
    expect((error as LibreDBError).kind).toBe("refused-before-send");
    expect((error as Error).message).toBe(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
  });

  test("an operations session, which sends no statement, is refused too", () => {
    const error = thrown(() => openSession(tmpFile, OPERATIONS).queryReadOnly("get user:1", BUDGET, false));
    expect(error).toBeInstanceOf(LibreDBRefusedBeforeSend);
  });

  test("a profiled reader opens beside the editor's writer, with no LOCKED, and changes no byte", () => {
    const writer = openSession(tmpFile);
    const before = directory();
    expect(Object.keys(before)).toEqual(["test.libredb", "test.libredb.lock"]);
    const agent = reader();

    expect(read(agent, "get user:1")).toEqual([{ key: "user:1", value: "Ada" }]);
    expect(read(agent, "prefix user:").map((row) => row.key)).toEqual(["user:1", "user:2"]);
    expect(read(agent, "range order: user:")).toEqual([{ key: "order:1", value: "42" }]);
    expect(directory()).toEqual(before);
    // The writer is not locked out by the reader: it still writes, and the reader's next statement sees it.
    writer.query("put user:3 Linus");
    expect(read(agent, "get user:3")).toEqual([{ key: "user:3", value: "Linus" }]);
  });

  test("a writer opens beside a profiled reader that already holds the file", () => {
    const agent = reader();
    const writer = openSession(tmpFile);
    writer.query("put user:4 Barbara");
    expect(read(agent, "get user:4")).toHaveLength(1);
  });

  test.each([
    "put user:9 Mallory",
    "PUT user:9 Mallory",
    '"put" user:9 Mallory',
    "delete user:1",
    "Delete user:1",
    "'delete' user:1",
    "set user:9 Mallory",
    "get user:1\nput user:9 Mallory",
    "get user:1\rput user:9 Mallory",
    "# put user:9 Mallory",
  ])("queryReadOnly refuses %p before it opens the file, and the file is unchanged", (statement) => {
    const agent = reader();
    const before = directory();
    const error = thrown(() => agent.queryReadOnly(statement, BUDGET, false));
    expect(error).toBeInstanceOf(LibreDBRefusedBeforeSend);
    expect((error as Error).message).toEndWith("Nothing was sent.");
    expect(directory()).toEqual(before);
  });

  test("query() on a profiled reader is refused before it reaches the handle, and the file is unchanged", () => {
    const agent = reader();
    const before = directory();
    for (const command of ["put user:9 Mallory", "delete user:1", "get user:1"]) {
      expect(() => agent.query(command)).toThrow(
        new LibreDBRefusedBeforeSend(
          "A handle opened under the agent read-only profile answers statements through queryReadOnly only",
        ),
      );
    }
    expect(directory()).toEqual(before);
    // The held handle was never reached, so the object reads still answer.
    expect(agent.getOverview().tableCount).toBeGreaterThan(0);
  });

  test("a write sent around everything, on the session's own store, fails on the read-only handle, and the file is unchanged", () => {
    const writer = openSession(tmpFile);
    const agent = reader();
    const before = directory();
    const store = (agent as unknown as { kv: { set(k: string, v: string): void; delete(k: string): void } }).kv;
    for (const write of [() => store.set("user:9", "Mallory"), () => store.delete("user:1")]) {
      expect((thrown(write) as Error & { code?: string }).code).toBe("FAILED");
    }
    expect(directory()).toEqual(before);
    // Nothing reached the store, and the latched handle does not reach the next statement, which opens its own.
    expect(writer.query("get user:9").rowCount).toBe(0);
    expect(read(agent, "get user:1")).toEqual([{ key: "user:1", value: "Ada" }]);
  });

  // Each statement's handle, and a snapshot handle replaced by a newer one, holds a descriptor and a replay of the store:
  // each is closed when it is done with, on every path out, or every statement leaks both.
  describe("every handle it opens is closed", () => {
    function track() {
      const opens = spyOn(fs, "openSync");
      const closes = spyOn(fs, "closeSync");
      return {
        opened: () => opens.mock.results.map((result) => result.value as number),
        closed: () => closes.mock.calls.map((call) => call[0]),
        clear() {
          opens.mockClear();
          closes.mockClear();
        },
        restore() {
          opens.mockRestore();
          closes.mockRestore();
        },
      };
    }

    test.each([
      ["an answered read", "get user:1", BUDGET],
      ["a read refused over the row budget", "prefix user:", { ...BUDGET, maxRows: 1 }],
      ["a key the kernel refuses", "get \uD800", BUDGET],
    ] as const)("%s closes the statement's own handle", (_name, statement, budget) => {
      const agent = reader();
      const fds = track();
      try {
        try {
          agent.queryReadOnly(statement, budget, false);
        } catch {
          /* the refusals are the cases' subject elsewhere; here only the descriptors are */
        }
        expect(fds.opened()).toHaveLength(1);
        expect(fds.closed()).toEqual(fds.opened());
      } finally {
        fds.restore();
      }
    });

    test("a snapshot reopened after a commit closes the handle it replaces", () => {
      const writer = openSession(tmpFile);
      const fds = track();
      try {
        const agent = reader();
        const [held] = fds.opened();
        expect(fds.opened()).toHaveLength(1);
        writer.query("put audit:1 created");
        fds.clear();
        agent.listObjects([], "keyspace");
        expect(fds.opened()).toHaveLength(1);
        expect(fds.closed()).toEqual([held]);
      } finally {
        fds.restore();
      }
    });
  });

  test("the object surface of a profiled reader reads what the writer committed since it opened", () => {
    const writer = openSession(tmpFile);
    const agent = reader();
    const names = () => agent.listObjects([], "keyspace").map((object) => object.name);
    expect(names()).not.toContain("audit:*");
    writer.query("put audit:1 created");
    expect(names()).toContain("audit:*");
    // Read twice with nothing written between: the same answer.
    expect(names()).toContain("audit:*");
  });

  test("hides the reserved catalog namespace, on get as on a scan", () => {
    seedWithCatalog(tmpFile);
    const agent = reader();
    const all = read(agent, `range "" "\u{10FFFF}"`);
    expect(all.some((row) => String(row.key).startsWith(CATALOG_PREFIX))).toBe(false);
    expect(read(agent, `get "${CATALOG_PREFIX}employees"`)).toHaveLength(0);
  });

  test("a result past the row budget is refused, never cut", () => {
    const agent = reader();
    const error = thrown(() => agent.queryReadOnly("prefix user:", { ...BUDGET, maxRows: 1 }, false));
    expect(error).toBeInstanceOf(LibreDBBudgetRefusal);
    expect((error as Error).message).toBe(
      "Read-only execution exceeded the row budget: 2 rows > 1 allowed; the read stops one key past the budget, so at least 2 keys match and the total is not known: narrow the prefix or the range",
    );
    expect((error as LibreDBError).kind).toBe("row-budget-refusal");
    expect(agent.queryReadOnly("prefix user:", { ...BUDGET, maxRows: 2 }, false).rowCount).toBe(2);
  });

  test("a result past the byte budget is refused, never cut", () => {
    const error = thrown(() => reader().queryReadOnly("prefix user:", { ...BUDGET, maxBytes: 20 }, false));
    expect(error).toBeInstanceOf(LibreDBBudgetRefusal);
    expect((error as Error).message).toMatch(/^Read-only execution exceeded the byte budget: \d+ bytes > 20 allowed$/);
    expect((error as LibreDBError).kind).toBe("byte-budget-refusal");
  });

  test("a read that outran its time budget is refused, since an in-process read cannot be stopped midway", () => {
    const agent = reader();
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => (now += 50));
    try {
      const error = thrown(() => agent.queryReadOnly("get user:1", { ...BUDGET, timeoutMs: 10 }, false));
      expect((error as Error).message).toBe("Read-only execution exceeded the time budget: 50ms > 10ms allowed");
      expect((error as LibreDBError).kind).toBe("time-budget-refusal");
    } finally {
      clock.mockRestore();
    }
  });

  test("refuses a malformed budget and an estimating plan, which this engine has none of", () => {
    const agent = reader();
    // The SDK hands the budget over as the host wrote it, so the session refuses one it cannot honour, as the legacy
    // provider did, rather than answering a zero-row budget's refusal of the first key.
    const malformed = thrown(() => agent.queryReadOnly("get user:1", { ...BUDGET, maxRows: 0 }, false));
    expect(malformed).toBeInstanceOf(LibreDBQueryError);
    expect((malformed as Error).message).toBe(
      `Read-only execution budget field maxResultRows must be a positive integer <= ${Number.MAX_SAFE_INTEGER}`,
    );
    const plan = thrown(() => agent.queryReadOnly("get user:1", BUDGET, true));
    expect(plan).toBeInstanceOf(LibreDBRefusedBeforeSend);
    expect((plan as Error).message).toBe("LibreDB has no query plan: there is no plan to estimate for a command");
  });

  test("a key the kernel refuses is the statement's error to repair", () => {
    const error = thrown(() => reader().queryReadOnly("get \uD800", BUDGET, false));
    expect(error).toBeInstanceOf(LibreDBQueryError);
    expect((error as LibreDBError).kind).toBe("query");
  });

  test("a file gone since the open is refused as the connection's failure, and nothing is created", () => {
    const agent = reader();
    rmDbFile(tmpFile);
    const error = thrown(() => agent.queryReadOnly("get user:1", BUDGET, false));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toBe(
      `The LibreDB file ${tmpFile} does not exist. The agent opens an existing file only and creates none.`,
    );
    expect(fs.existsSync(tmpFile)).toBe(false);
  });

  test("an object read after the file is gone is refused as the connection's failure", () => {
    const agent = reader();
    rmDbFile(tmpFile);
    const error = thrown(() => agent.getOverview());
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toBe(
      `The LibreDB file ${tmpFile} does not exist. The agent opens an existing file only and creates none.`,
    );
  });

  // The open refuses a FIFO before it opens, but the agent's handles reopen the file after that, per statement and when
  // the file changed. A FIFO put at the path since then would block the server's own thread at that open, so what was
  // opened is asked, in a child under a hard limit, so a regression fails here instead of hanging the suite. Linux and
  // macOS only: Windows has no mkfifo.
  describe.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a FIFO put at the path after the open", () => {
    test(
      "is refused at the next statement and object read, not waited on",
      async () => {
        const outcome = await runInChild(
          [
            `const { LibreDBSession } = await import(${JSON.stringify(SESSION_MODULE)});`,
            `const { openContext, AGENT_STATEMENTS } = await import(${JSON.stringify(SERVED_MODULE)});`,
            `const { unlinkSync } = await import("node:fs");`,
            `const file = ${JSON.stringify(tmpFile)};`,
            "const session = LibreDBSession.open(openContext(file, { policy: AGENT_STATEMENTS }));",
            "unlinkSync(file);",
            `const made = Bun.spawnSync(["mkfifo", "-m", "644", file]);`,
            "if (made.exitCode !== 0) throw new Error('mkfifo failed');",
            "const outcome = (run) => { try { run(); return 'answered'; } catch (error) { return `${error.name}: ${error.message}`; } };",
            "report({",
            "  statement: outcome(() => session.queryReadOnly('get user:1', { timeoutMs: 5000, maxRows: 10, maxBytes: 100000 }, false)),",
            "  objects: outcome(() => session.getOverview()),",
            "});",
          ].join("\n"),
        );
        const refusal = `LibreDBConnectionError: Failed to open LibreDB file: ${tmpFile} is a named pipe (FIFO), not a regular file`;
        expect(outcome).toEqual({ report: { statement: refusal, objects: refusal }, failure: null });
      },
      CHILD_TEST_TIMEOUT_MS,
    );
  });

  test("a missing file is refused at the open, and no file and no lock are created", () => {
    const missing = path.join(tmpDir, "missing.libredb");
    const error = thrown(() => reader(missing));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toBe(
      `The LibreDB file ${missing} does not exist. The agent opens an existing file only and creates none.`,
    );
    expect(fs.readdirSync(tmpDir)).toEqual(["test.libredb"]);
  });

  test("an operations session opens an existing file only: a missing one is refused, and no file and no lock are created", () => {
    const missing = path.join(tmpDir, "missing.libredb");
    const error = thrown(() => openSession(missing, OPERATIONS));
    expect(error).toBeInstanceOf(LibreDBConnectionError);
    expect((error as Error).message).toBe(
      `The LibreDB file ${missing} does not exist. The agent opens an existing file only and creates none.`,
    );
    expect(fs.readdirSync(tmpDir)).toEqual(["test.libredb"]);
  });

  test("an operations session takes the writer lock as the editor does, reads the file, and changes no byte", () => {
    const before = fs.readFileSync(tmpFile);
    const session = openSession(tmpFile, OPERATIONS);
    expect(fs.readdirSync(tmpDir).sort()).toEqual(["test.libredb", "test.libredb.lock"]);
    expect(session.getOverview().tableCount).toBeGreaterThan(0);
    session.close();
    expect(fs.readFileSync(tmpFile)).toEqual(before);
    expect(fs.readdirSync(tmpDir)).toEqual(["test.libredb"]);
  });

  test("the editor still creates a missing file, as a new connection does", () => {
    const created = path.join(tmpDir, "created.libredb");
    openSession(created).close();
    expect(fs.readFileSync(created).length).toBe(0);
  });

  // Linux only: /proc/self/environ reports a size of 0 while it holds bytes.
  describe.skipIf(!fs.existsSync("/proc/self/environ"))(
    "a procfs file, whose size reads 0 while it holds bytes",
    () => {
      test("is refused as no LibreDB file under both agent profiles", () => {
        for (const policy of [AGENT_STATEMENTS, OPERATIONS]) {
          const error = thrown(() => openSession("/proc/self/environ", policy));
          expect(error).toBeInstanceOf(LibreDBConnectionError);
          expect((error as Error).message).toBe(
            "The file is not a LibreDB database. It was left untouched \u2014 check the path.",
          );
        }
      });
    },
  );

  test("a file that is no database is refused at the open with the editor's sentence", () => {
    const junk = path.join(tmpDir, "junk.libredb");
    fs.writeFileSync(junk, "not a database at all");
    expect(thrown(() => reader(junk))).toBeInstanceOf(LibreDBConnectionError);
    expect(fs.readFileSync(junk, "utf8")).toBe("not a database at all");
  });

  test("queryReadOnly on a reader that is closed is refused", () => {
    const agent = reader();
    agent.close();
    expect(() => agent.queryReadOnly("get user:1", BUDGET, false)).toThrow(
      new LibreDBConnectionError("The LibreDB session is closed"),
    );
  });
});
