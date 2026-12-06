/**
 * The agent's read through the served record, under the agent statement profile, against real files: the engine half
 * of Studio's tests/integration/mcp/run-libredb-read.test.ts at 1689df5c3, which ran MCP's `run_libredb_read` over the
 * legacy provider.
 *
 * What stays Studio's is not restated here: the tool's listing and description, the audit events, the admission's
 * refusal text (the package's request reader answers it, tests/unit/agent-request.test.ts), the target path refusals of
 * Studio's own storage files (Studio admits the file before any open), the result size cap of the tool and its hint, and
 * the wait on a cancel. What the package answers is: the rows of `get`, `prefix` and `range`, read beside the editor's
 * writer; a write refused by the package's own reader before the file is read, the file unchanged; the row, byte and
 * time budgets, refused and never cut; a file that is no store, a missing file and a procfs file refused at the open; an
 * empty store read as empty; and the file's reserved namespace left out of every answer.
 */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG_PREFIX, kv, open, RESERVED_MARKER, table } from "@libredb/libredb";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { LibreDBSession } from "../../src/session";
import {
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  openContext,
  opened,
  query,
  readOnly,
  refusalOf,
  rejection,
  served,
} from "../helpers/served";

const dir = mkdtempSync(join(tmpdir(), "libredb-agent-read-"));
const KV = join(dir, "kv.libredb");
const MANY = join(dir, "many.libredb");
const LARGE = join(dir, "large.libredb");
const SCRATCH = join(dir, "scratch.libredb");

/** The budget the agent's tool reads under: 1,000 rows and 1 MiB. */
const BUDGET = { maxRows: 1_000, maxBytes: 1024 * 1024 };

beforeAll(() => {
  const db = open({ path: KV });
  const store = kv(db);
  store.set("users:1", "Ada");
  store.set("users:2", JSON.stringify({ name: "Grace" }));
  store.set("users:3", "Linus");
  store.set("orders:1", "42");
  store.set("a key", "spaced");
  // A relational table writes its catalog entry under the reserved namespace.
  table(db, "employees", { primaryKey: "id", columns: { id: "string", name: "string" } }).insert({
    id: "1",
    name: "Ada",
  });
  db.close();

  // Each file below is written in one transaction: the kv lens commits and fsyncs every set on its own, and the 1,044
  // commits took 1.3 s on a Linux NVMe disk, and on windows-latest they ran the hook past its 60 s timeout.
  const many = open({ path: MANY });
  many.transact((tx) => {
    const manyStore = kv({ transact: (run) => run(tx) });
    for (let i = 0; i < 1_001; i += 1) manyStore.set(`n:${String(i).padStart(4, "0")}`, "x");
  });
  many.close();

  const large = open({ path: LARGE });
  large.transact((tx) => {
    const largeStore = kv({ transact: (run) => run(tx) });
    for (let i = 0; i < 40; i += 1) largeStore.set(`l:${String(i).padStart(2, "0")}`, "w".repeat(30 * 1024));
  });
  large.close();
});

const sessions: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((close) => close()));
  rmSync(SCRATCH, { force: true });
  rmSync(`${SCRATCH}.lock`, { force: true });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A served session on `file` under `policy`, closed after the case. */
async function session(file: string, policy = AGENT_STATEMENTS) {
  const { provider, handle } = await opened(file, { policy });
  sessions.push(() => provider.close(handle, callContext()));
  return { provider, handle };
}

/** The rows the agent's read of `statement` answers on `file`. */
async function rows(file: string, statement: string) {
  const { provider, handle } = await session(file);
  return (await readOnly(provider, handle, statement, BUDGET)).rows;
}

/** What the record refused the agent's read of `statement` with, as the host reads it. */
async function refusal(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return refusalOf(await rejection(readOnly(provider, handle, statement, BUDGET)));
}

/** What the agent session's open of `file` was refused with, as the host reads it. */
async function refusedOpen(file: string) {
  return refusalOf(await rejection(served().open(openContext(file, { policy: AGENT_STATEMENTS }))));
}

describe("a read", () => {
  test("get answers the key and its value", async () => {
    const { provider, handle } = await session(KV);
    const answer = await readOnly(provider, handle, "get users:1", BUDGET);
    expect(answer.fields).toEqual(["key", "value"]);
    expect(answer.rows).toEqual([{ key: "users:1", value: "Ada" }]);
    expect(answer.rowCount).toBe(1);
  });

  test("prefix reads every key that starts with it, range up to but not including its end, and a quoted key", async () => {
    expect((await rows(KV, "prefix users:")).map((row) => row.key)).toEqual(["users:1", "users:2", "users:3"]);
    expect((await rows(KV, "range users:1 users:3")).map((row) => row.key)).toEqual(["users:1", "users:2"]);
    expect(await rows(KV, 'get "a key"')).toEqual([{ key: "a key", value: "spaced" }]);
  });

  test("reads beside the editor's writer, which holds the lock, and sees what it has committed", async () => {
    copyFileSync(KV, SCRATCH);
    const writer = await session(SCRATCH, EDITOR);
    expect(existsSync(`${SCRATCH}.lock`)).toBe(true);
    await query(writer.provider, writer.handle, "put users:9 Margaret");
    const reader = await session(SCRATCH);
    expect((await readOnly(reader.provider, reader.handle, "get users:9", BUDGET)).rows).toEqual([
      { key: "users:9", value: "Margaret" },
    ]);
    // The writer keeps writing after the read.
    await query(writer.provider, writer.handle, "put users:10 Barbara");
    expect((await readOnly(reader.provider, reader.handle, "get users:10", BUDGET)).rows).toEqual([
      { key: "users:10", value: "Barbara" },
    ]);
  });
});

describe("a refusal", () => {
  // Studio's admission refuses a write before anything is acquired; a write that reached the record anyway is refused
  // by the package's own reader before the file is read.
  test.each([
    ["a put", "put users:1 Eve"],
    ["a delete", "delete users:1"],
  ])(
    "%s that reaches the record is refused by the package's own reader, and the file is unchanged",
    async (_shape, statement) => {
      copyFileSync(KV, SCRATCH);
      const before = readFileSync(SCRATCH);
      const { provider, handle } = await session(SCRATCH);
      const refused = await refusal(provider, handle, statement);
      expect(refused.kind).toBe("refused-before-send");
      expect(refused.outcome).toBe("not-sent");
      expect(readFileSync(SCRATCH)).toEqual(before);
      expect(existsSync(`${SCRATCH}.lock`)).toBe(false);
      // The positive control: the same command on the editor's writable session changes the file.
      const writer = await session(SCRATCH, EDITOR);
      await query(writer.provider, writer.handle, statement);
      expect(readFileSync(SCRATCH)).not.toEqual(before);
    },
  );

  test("a read past the 1000-key budget is refused, never cut", async () => {
    const { provider, handle } = await session(MANY);
    const refused = await refusal(provider, handle, "prefix n:");
    expect(refused.kind).toBe("row-budget-refusal");
    expect(refused.message).toStartWith("Read-only execution exceeded the row budget: 1001 rows > 1000 allowed");
  });

  test("a read past the 1 MiB budget is refused, never cut", async () => {
    const { provider, handle } = await session(LARGE);
    const refused = await refusal(provider, handle, "prefix l:");
    expect(refused.kind).toBe("byte-budget-refusal");
    expect(refused.message).toMatch(/^Read-only execution exceeded the byte budget: \d+ bytes > 1048576 allowed$/);
  });

  test("a read that outruns the call's deadline is refused as the time budget when it ends, since it cannot be stopped midway", async () => {
    const { provider, handle } = await session(KV);
    // Every agent read spends 400 ms on the thread before it reads, as a slow read would.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the slow read replaces a private method.
    const prototype = LibreDBSession.prototype as any;
    const original = prototype.readForAgent;
    const slow = spyOn(prototype, "readForAgent").mockImplementation(function (this: unknown, ...args: unknown[]) {
      const until = Date.now() + 400;
      while (Date.now() < until) {
        /* the read holds the thread */
      }
      return original.apply(this, args);
    });
    try {
      const refused = refusalOf(await rejection(readOnly(provider, handle, "get users:1", BUDGET, 200)));
      expect(refused.kind).toBe("time-budget-refusal");
      expect(refused.message).toMatch(/^Read-only execution exceeded the time budget: \d+ms > \d+ms allowed$/);
    } finally {
      slow.mockRestore();
    }
  });
});

describe("the data scope", () => {
  test("a file that is no LibreDB file is refused by the kernel's format check, and left as it was", async () => {
    const copy = join(dir, "not-a-store.db");
    writeFileSync(copy, "SQLite format 3\u0000 and nothing a LibreDB store holds");
    const before = readFileSync(copy);
    const refused = await refusedOpen(copy);
    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain("The file is not a LibreDB database. It was left untouched");
    expect(readFileSync(copy)).toEqual(before);
  });

  test("a file that does not exist is refused, and none is created", async () => {
    const absent = join(dir, "absent.libredb");
    const refused = await refusedOpen(absent);
    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain(`The LibreDB file ${absent} does not exist.`);
    expect(existsSync(absent)).toBe(false);
    expect(existsSync(`${absent}.lock`)).toBe(false);
  });

  // Only Linux has /proc; there it reports a size of 0 for a file that holds bytes.
  test.skipIf(!existsSync("/proc/self/environ"))(
    "a pseudo-file whose size reads 0 but which holds bytes is refused as no LibreDB file",
    async () => {
      const refused = await refusedOpen("/proc/self/environ");
      expect(refused.message).toContain("The file is not a LibreDB database. It was left untouched");
      expect(refused.message).not.toContain("does not exist");
    },
  );

  test("a zero-length file is an empty store, as a freshly created one is, and the read answers it", async () => {
    const fresh = join(dir, "fresh.libredb");
    const zero = join(dir, "zero.libredb");
    open({ path: fresh }).close();
    writeFileSync(zero, "");
    // Measured: a store the kernel created and closed with no commit is zero bytes on disk.
    expect(readFileSync(fresh).length).toBe(0);
    expect(await Promise.all([fresh, zero].map((file) => rows(file, "prefix u")))).toEqual([[], []]);
    expect(readFileSync(fresh).length).toBe(0);
    expect(readFileSync(zero).length).toBe(0);
  });

  test("the file's reserved namespace holds the catalog, and no command reads a key of it", async () => {
    // The control: the kernel holds the catalog entry under the reserved marker.
    const db = open({ path: KV });
    let catalog: string[];
    try {
      catalog = [...kv(db).prefix(RESERVED_MARKER)].map((entry) => entry.key);
    } finally {
      db.close();
    }
    expect(catalog).toContain(`${CATALOG_PREFIX}employees`);
    const statements = [
      `get "${CATALOG_PREFIX}employees"`,
      `prefix "${RESERVED_MARKER}"`,
      `prefix "${CATALOG_PREFIX}"`,
      `range "${RESERVED_MARKER}" "${RESERVED_MARKER}~"`,
    ];
    const answers = await Promise.all(
      statements.map(async (statement) => ({ statement, rows: await rows(KV, statement) })),
    );
    expect(answers).toEqual(statements.map((statement) => ({ statement, rows: [] })));
    // A range across the whole keyspace answers every user key and no reserved one.
    const keys = (await rows(KV, `range "${RESERVED_MARKER}" "~"`)).map((row) => String(row.key));
    expect(keys).toContain("users:1");
    expect(keys).toContain("employees:1");
    expect(keys.filter((key) => key.startsWith(RESERVED_MARKER))).toEqual([]);
  });
});
