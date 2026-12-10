/**
 * The record served through the SDK: the open's refusals in the legacy provider's words, the console's commands, the
 * agent read under its budgets, the object tree, the panels and health, each read as Studio's host reads it.
 *
 * The legacy provider's integration test is ported over the session in ./libredb-provider.test.ts; this file holds the
 * served record's own calls, each at least once, so the contract's edge (the answer forms, the error kinds) is held
 * here.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { doc, open, table } from "@libredb/libredb";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { LibreDBQueryError, LibreDBRefusedBeforeSend } from "../../src/errors";
import { LIBREDB_ACTIVE_SESSIONS_REFUSAL, LIBREDB_INDEX_STATS_REFUSAL, LibreDBSession } from "../../src/session";
import {
  AGENT_STATEMENTS,
  callContext,
  EDITOR,
  OPERATIONS,
  opened,
  openContext,
  query,
  readOnly,
  refusalOf,
  rejection,
  served,
} from "../helpers/served";

const directories: string[] = [];
const sessions: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((close) => close()));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function scratchDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "libredb-served-"));
  directories.push(directory);
  return directory;
}

async function session(file: string, policy = EDITOR) {
  const { provider, handle } = await opened(file, { policy });
  sessions.push(() => provider.close(handle, callContext()));
  return { provider, handle: handle as ServedHandle };
}

/** A store holding a cataloged table, a cataloged collection and raw keys, written and closed before the test opens it. */
function fixtureStore(): string {
  const file = path.join(scratchDirectory(), "fixture.libredb");
  const db = open({ path: file });
  try {
    const users = table(db, "users", { primaryKey: "id", columns: { id: "string", name: "string" } });
    users.insert({ id: "1", name: "Ada" });
    doc(db, "articles").put("a1", { title: "Welcome" });
  } finally {
    db.close();
  }
  return file;
}

describe("the open", () => {
  test("an editor open creates a missing file in an existing directory", async () => {
    const file = path.join(scratchDirectory(), "new.libredb");
    const { provider, handle } = await session(file);
    expect((await query(provider, handle, "get anything")).rows).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  test("a missing directory is refused in the user's terms, and nothing is created", async () => {
    const directory = path.join(scratchDirectory(), "absent");
    const file = path.join(directory, "store.libredb");
    expect(refusalOf(await rejection(served().open(openContext(file))))).toEqual({
      kind: "connection",
      message: `The directory ${directory} does not exist. Create it, or choose a file in an existing directory.`,
    });
    expect(existsSync(directory)).toBe(false);
  });

  test("SQLite's in-memory name is refused: LibreDB has no in-memory mode", async () => {
    const opening = { database: ":memory:", admittedFile: ":memory:" };
    expect(refusalOf(await rejection(served().open(openContext(":memory:", opening))))).toEqual({
      kind: "config",
      message:
        'LibreDB has no in-memory mode: ":memory:" would create a file of that name. Give the path of a .libredb file, e.g. /data/app.libredb',
    });
  });

  test("a connection with no file path is refused by name", async () => {
    expect(refusalOf(await rejection(served().open(openContext("", { database: null, admittedFile: null }))))).toEqual({
      kind: "config",
      message: 'LibreDB requires a file path (use the "database" field, e.g. /data/app.libredb)',
    });
  });

  test("an open handed no admitted file is refused by name", async () => {
    const file = path.join(scratchDirectory(), "store.libredb");
    expect(refusalOf(await rejection(served().open(openContext(file, { admittedFile: null }))))).toEqual({
      kind: "config",
      message:
        "This connection's file was not admitted by Studio: a LibreDB session opens only the file the host admitted for it",
    });
  });

  // POSIX only: Windows has no FIFO in the file system, and mkfifo is not on its PATH.
  test.skipIf(process.platform === "win32")("a FIFO at the path is refused before the kernel opens it", async () => {
    const file = path.join(scratchDirectory(), "fifo.libredb");
    expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
    const refusal = refusalOf(await rejection(served().open(openContext(file))));
    expect(refusal.kind).toBe("connection");
    expect(refusal.message).toStartWith("Failed to open LibreDB file: ");
  });

  test("a file that is not a LibreDB store is refused and left untouched", async () => {
    const file = path.join(scratchDirectory(), "text.libredb");
    await Bun.write(file, "not a store at all");
    expect(refusalOf(await rejection(served().open(openContext(file))))).toEqual({
      kind: "connection",
      message: "The file is not a LibreDB database. It was left untouched \u2014 check the path.",
    });
    expect(await Bun.file(file).text()).toBe("not a store at all");
  });
});

describe("the console", () => {
  test("put, get, prefix, range and delete answer as the legacy console did, and the first command line runs", async () => {
    const { provider, handle } = await session(path.join(scratchDirectory(), "store.libredb"));
    expect(await query(provider, handle, "put users:1 Ada")).toEqual({
      fields: ["changed"],
      rows: [{ changed: 1 }],
      rowCount: 1,
    });
    await query(provider, handle, '# a comment\n\nput users:2 \'{"name":"Grace"}\'\nput users:3 never');
    expect((await query(provider, handle, "prefix users:")).rows).toEqual([
      { key: "users:1", value: "Ada" },
      { key: "users:2", value: '{\n  "name": "Grace"\n}' },
    ]);
    expect((await query(provider, handle, "range users:1 users:2")).rows).toEqual([{ key: "users:1", value: "Ada" }]);
    expect((await query(provider, handle, "DELETE users:1")).rows).toEqual([{ changed: 1 }]);
    expect((await query(provider, handle, "get users:1")).rows).toEqual([]);
  });

  test.each([
    ["# only a comment", "No command to run (only comments or blank lines)"],
    ["get", "Usage: get <key>"],
    ["put k", "Usage: put <key> <value>"],
    ["get 'open", "Unmatched quote in command"],
    ["scan users", 'Unknown command "scan". Supported: get, put, delete, prefix, range'],
  ])("the console refuses %p as a query error in the legacy words", async (statement, message) => {
    const { provider, handle } = await session(path.join(scratchDirectory(), "store.libredb"));
    expect(
      refusalOf(
        await rejection(provider.console.execute(handle, { statement, page: { unlimited: true } }, callContext())),
      ),
    ).toEqual({ kind: "query", message });
  });

  test("the reserved catalog namespace never reaches a row", async () => {
    const { provider, handle } = await session(fixtureStore());
    const rows = (await query(provider, handle, 'range "" "\uffff"')).rows as { key: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(({ key }) => !key.startsWith("\u0000"))).toBe(true);
  });
});

describe("the agent read", () => {
  test("an admitted read answers its rows, and a write is refused before the file is read", async () => {
    const file = fixtureStore();
    const { provider, handle } = await session(file, AGENT_STATEMENTS);
    expect((await readOnly(provider, handle, "get users:1")).fields).toEqual(["key", "value"]);
    expect(
      refusalOf(
        await rejection(
          provider.console.execute(
            handle,
            {
              statement: "delete users:1",
              page: { unlimited: true },
              readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } },
            },
            callContext(),
          ),
        ),
      ),
    ).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message:
        '"delete" writes, and an agent read only reads: the reads are get <key>, prefix <p> and range <start> <end>. Nothing was sent.',
    });
  });

  test("a read past the row budget or the byte budget is refused, never cut", async () => {
    const file = path.join(scratchDirectory(), "store.libredb");
    const editor = await session(file);
    await query(editor.provider, editor.handle, "put a:1 value");
    await query(editor.provider, editor.handle, "put a:2 value");
    await query(editor.provider, editor.handle, "put a:3 value");
    const { provider, handle } = await session(file, AGENT_STATEMENTS);
    expect(
      refusalOf(
        await rejection(
          provider.console.execute(
            handle,
            {
              statement: "prefix a:",
              page: { unlimited: true },
              readOnly: { budget: { maxRows: 2, maxBytes: 10_000 } },
            },
            callContext(),
          ),
        ),
      ),
    ).toEqual({
      kind: "row-budget-refusal",
      message:
        "Read-only execution exceeded the row budget: 3 rows > 2 allowed; the read stops one key past the budget, so at least 3 keys match and the total is not known: narrow the prefix or the range",
    });
    const bytes = refusalOf(
      await rejection(
        provider.console.execute(
          handle,
          { statement: "prefix a:", page: { unlimited: true }, readOnly: { budget: { maxRows: 10, maxBytes: 40 } } },
          callContext(),
        ),
      ),
    );
    expect(bytes.kind).toBe("byte-budget-refusal");
    expect(bytes.message).toStartWith("Read-only execution exceeded the byte budget: ");
  });

  // The contract states the deadline in epoch milliseconds and promises no whole number, and the session refuses a
  // budget field that is not a positive integer, the time budget included.
  test("a deadline that is no whole number of milliseconds is a time budget the read honours", async () => {
    const file = fixtureStore();
    const { provider, handle } = await session(file, AGENT_STATEMENTS);
    const answer = await readOnly(provider, handle, "get users:1", { maxRows: 10, maxBytes: 10_000 }, 60_000.5);
    expect(answer.fields).toEqual(["key", "value"]);
  });

  test("an editor session takes no read-only execute, and an agent session takes no console statement", () => {
    // Studio's host refuses both before the package is called; the session holds the same line for a caller that
    // reaches it directly, as the legacy provider did.
    const file = fixtureStore();
    const editor = LibreDBSession.open(openContext(file));
    try {
      expect(() =>
        editor.queryReadOnly("get users:1", { maxRows: 1, maxBytes: 1_000, timeoutMs: 1_000 }, false),
      ).toThrow(
        new LibreDBRefusedBeforeSend(
          "Read-only execution requires a provider opened under the agent read-only profile",
        ),
      );
    } finally {
      editor.close();
    }
    const agent = LibreDBSession.open(openContext(file, { policy: AGENT_STATEMENTS }));
    try {
      expect(() => agent.query("get users:1")).toThrow(
        new LibreDBRefusedBeforeSend(
          "A handle opened under the agent read-only profile answers statements through queryReadOnly only",
        ),
      );
      expect(() => agent.queryReadOnly("get users:1", { maxRows: 1, maxBytes: 1_000, timeoutMs: 1_000 }, true)).toThrow(
        new LibreDBRefusedBeforeSend("LibreDB has no query plan: there is no plan to estimate for a command"),
      );
    } finally {
      agent.close();
    }
  });
});

describe("the tree, the panels and health", () => {
  test("the tree counts, lists and describes the three kinds from one enumeration", async () => {
    const { provider, handle } = await session(fixtureStore(), OPERATIONS);
    const tree = provider.objects?.tree;
    if (tree === undefined) throw new Error("the tree is not served");
    expect(await tree(handle, { action: "containers" }, callContext())).toEqual({ containers: [] });
    expect(await tree(handle, { action: "count", container: [] }, callContext())).toEqual({
      counts: { table: { count: 1 }, collection: { count: 1 }, keyspace: { count: 0 } },
    });
    expect(await tree(handle, { action: "list", container: [], kind: "table" }, callContext())).toEqual({
      objects: [{ path: ["users:*"], name: "users:*", kind: "table", rowCount: 1 }],
    });
    expect(await tree(handle, { action: "describe", path: ["articles:*"], kind: "collection" }, callContext())).toEqual(
      {
        detail: {
          path: ["articles:*"],
          columns: [
            { name: "id", type: "string", nullable: false, isPrimary: true },
            { name: "document", type: "object", nullable: true, isPrimary: false },
          ],
          indexes: [],
          foreignKeys: [],
        },
      },
    );
    expect(await tree(handle, { action: "describeMany", container: [], kind: "table" }, callContext())).toEqual({
      details: [
        {
          path: ["users:*"],
          columns: [
            { name: "id", type: "string", nullable: false, isPrimary: true },
            { name: "name", type: "string", nullable: false, isPrimary: false },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
    });
  });

  test("the overview, tables and storage panels answer", async () => {
    const file = fixtureStore();
    const { provider, handle } = await session(file);
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("the panels are not served");
    expect(await panel(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: {
        version: "0.2.2",
        uptime: "-",
        activeConnections: 1,
        maxConnections: 1,
        tableCount: 2,
        indexCount: 0,
      },
    });
    expect(await panel(handle, { panel: "storage" }, callContext())).toMatchObject({
      storage: [{ name: "File", location: file }],
    });
    expect(await panel(handle, { panel: "tables" }, callContext())).toEqual({
      tables: [
        // In key order, articles before users, kept by the sort on row count where the counts are equal.
        { schemaName: "document", tableName: "articles:*", rowCount: 1, totalSize: "N/A", totalSizeBytes: 0 },
        { schemaName: "relational", tableName: "users:*", rowCount: 1, totalSize: "N/A", totalSizeBytes: 0 },
      ],
    });
  });

  test("the sessions and indexes panels, which the manifest does not offer, keep the engine's own refusals", () => {
    // Studio's host never asks for a panel the manifest does not offer; the session keeps the legacy provider's words
    // for a caller that reaches it directly.
    const session = LibreDBSession.open(openContext(fixtureStore()));
    try {
      expect(() => session.getActiveSessions()).toThrow(new LibreDBQueryError(LIBREDB_ACTIVE_SESSIONS_REFUSAL));
      expect(() => session.getIndexStats()).toThrow(new LibreDBQueryError(LIBREDB_INDEX_STATS_REFUSAL));
    } finally {
      session.close();
    }
  });

  test("health answers one connection and the file's size, and no cache ratio it cannot measure", async () => {
    const { provider, handle } = await session(fixtureStore());
    expect(await provider.health(handle, callContext())).toMatchObject({
      activeConnections: 1,
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
  });
});
