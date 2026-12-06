/**
 * The record served through the SDK, as Studio's host reaches it: each call the manifest offers answered by the session
 * the package ported from the legacy provider, on a real DuckDB database (the package's npm driver, through the
 * implementation's seam: tests/helpers/served.ts).
 *
 * The legacy provider's own behaviour is held by the ported suite (duckdb-provider.test.ts); this file holds the
 * served record's side of each call: the open under each policy, the page Studio writes, the answer shapes, the kinds
 * of the refusals and the calls a statement's run reaches.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import {
  AGENT_STATEMENTS,
  answered,
  callContext,
  DENIED_EDITOR,
  opened,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";

let root = "";
let open: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }[] = [];

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "duckdb-served-"));
});

afterEach(async () => {
  for (const { provider, handle } of open) await provider.close(handle, callContext());
  open = [];
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A served session on `file` under `opening`, closed after the test. */
async function session(file: string, opening: Parameters<typeof opened>[1] = {}) {
  const served = await opened(file, opening);
  open.push(served);
  return served;
}

/** A fresh database file under the test's directory, with one table of three rows written and closed. */
async function seeded(name: string): Promise<string> {
  const file = path.join(root, `${name}.duckdb`);
  const { provider, handle } = await opened(file);
  await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, name VARCHAR)");
  await query(provider, handle, "INSERT INTO t VALUES (1, 'a'), (2, 'b'), (3, 'c')");
  await provider.close(handle, callContext());
  return file;
}

describe("the open", () => {
  test("an editor opens a file in a folder that does not exist yet, creating both", async () => {
    const file = path.join(root, "made", "deeper", "new.duckdb");
    const { provider, handle } = await session(file);

    expect((await query(provider, handle, "SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  });

  test("an open handed no admitted file is refused by name as a configuration error", async () => {
    const refused = refusalOf(await rejection(opened(path.join(root, "x.duckdb"), { admittedFile: null })));

    expect(refused.kind).toBe("config");
    expect(refused.message).toContain("was not admitted by Studio");
  });

  test("the agent read-only profile refuses an in-memory database with its deny code", async () => {
    const refused = refusalOf(await rejection(opened(":memory:", { policy: AGENT_STATEMENTS })));

    expect(refused).toMatchObject({ kind: "execution-profile", reasonCode: "PROFILE_UNSUPPORTED_TARGET" });
  });

  test("the agent read-only profile does not create a missing file, and says so", async () => {
    const file = path.join(root, "missing-for-agent.duckdb");
    const refused = refusalOf(await rejection(opened(file, { policy: AGENT_STATEMENTS })));

    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain("does not exist and a read-only handle will not create one");
  });

  test("a file that is not a DuckDB database is refused before the engine opens it", async () => {
    const file = path.join(root, "not-duckdb.duckdb");
    writeFileSync(file, Buffer.alloc(64, 7));
    const refused = refusalOf(await rejection(opened(file)));

    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain("is not a DuckDB database file");
  });
});

describe("console execute", () => {
  test("a statement runs as sent, with its parameters, and a write answers the rows it changed", async () => {
    const { provider, handle } = await session(":memory:");
    await query(provider, handle, "CREATE TABLE t (id INTEGER, name VARCHAR)");

    const written = await query(provider, handle, "INSERT INTO t VALUES (?, ?), (?, ?)", [1, "a", 2, "b"]);
    expect(written).toMatchObject({ fields: [], rows: [], rowCount: 2 });

    const read = await query(provider, handle, "SELECT id, name FROM t WHERE id > ? ORDER BY id", [0]);
    expect(read.rows).toEqual([
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ]);
    expect(read.columns).toEqual([
      { name: "id", type: "INTEGER" },
      { name: "name", type: "VARCHAR" },
    ]);
    expect(read.rowCount).toBe(2);
  });

  test("the page is Studio's to write: the statement is sent as it arrives and no page is applied", async () => {
    const { provider, handle } = await session(":memory:");
    const answer = await provider.console.execute(
      handle,
      { statement: "SELECT * FROM range(5) t(i)", page: { limit: 2, offset: 0 } },
      callContext(),
    );
    const read = await answered(answer);

    expect(read.pageApplied).toBe(false);
    expect(read.rows).toHaveLength(5);
  });

  test("a statement the engine refuses is a query error in DuckDB's own words", async () => {
    const { provider, handle } = await session(":memory:");
    const refused = refusalOf(await rejection(query(provider, handle, "SELECT * FROM no_such_table")));

    expect(refused.kind).toBe("query");
    expect(refused.message).toStartWith("Catalog Error");
  });

  test("EXPLAIN answers the engine's plan", async () => {
    const { provider, handle } = await session(":memory:");
    const plan = await query(provider, handle, "EXPLAIN SELECT 42");

    expect(plan.fields).toEqual(["explain_key", "explain_value"]);
    expect(plan.rows.length).toBeGreaterThan(0);
  });
});

describe("the file access posture", () => {
  test("an admin's editor reaches a file beside the database", async () => {
    const file = await seeded("admin-reach");
    const side = path.join(root, "side.txt");
    writeFileSync(side, "beside");
    const { provider, handle } = await session(file);

    expect((await query(provider, handle, `SELECT content FROM read_text('${side}')`)).rows).toEqual([
      { content: "beside" },
    ]);
  });

  test("a denied editor writes its database and is refused a file beside it, the posture named", async () => {
    const file = await seeded("denied-reach");
    const side = path.join(root, "side-denied.txt");
    writeFileSync(side, "beside");
    const { provider, handle } = await session(file, { policy: DENIED_EDITOR });

    expect((await query(provider, handle, "INSERT INTO t VALUES (4, 'd')")).rowCount).toBe(1);
    const refused = refusalOf(await rejection(query(provider, handle, `SELECT * FROM read_text('${side}')`)));
    expect(refused.kind).toBe("query");
    expect(refused.message).toStartWith("File and network access is off on this DuckDB connection");
    expect(refused.message).toContain("Permission Error:");
  });
});

describe("the agent's reads", () => {
  /** A read-only execute of `statement` under `budget`'s rows and bytes. */
  function read(
    provider: ProviderImpl<ServedHandle>,
    handle: ServedHandle,
    statement: string,
    budget = { maxRows: 100, maxBytes: 1_000_000 },
    mode?: "execute" | "estimate-plan",
  ) {
    return provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget, ...(mode === undefined ? {} : { mode }) } },
      callContext(),
    );
  }

  test("a read answers its rows; a write is refused by the engine's read-only open", async () => {
    const file = await seeded("agent-reads");
    const { provider, handle } = await session(file, { policy: AGENT_STATEMENTS });

    expect((await answered(await read(provider, handle, "SELECT count(*)::INTEGER AS n FROM t"))).rows).toEqual([
      { n: 3 },
    ]);
    const refused = refusalOf(await rejection(read(provider, handle, "INSERT INTO t VALUES (9, 'z')")));
    expect(refused.kind).toBe("query");
    expect(refused.message).toContain("read-only");
  });

  test("a named file route is refused before it is sent", async () => {
    const file = await seeded("agent-guard");
    const { provider, handle } = await session(file, { policy: AGENT_STATEMENTS });
    const refused = refusalOf(await rejection(read(provider, handle, "COPY t TO 'out.csv'")));

    expect(refused).toMatchObject({ kind: "refused-before-send", outcome: "not-sent" });
    expect(refused.message).toStartWith("Read-only execution refused COPY");
  });

  test("a result past the row or the byte budget is refused, never cut", async () => {
    const file = await seeded("agent-budget");
    const { provider, handle } = await session(file, { policy: AGENT_STATEMENTS });

    const rows = refusalOf(await rejection(read(provider, handle, "SELECT * FROM t", { maxRows: 2, maxBytes: 1_000 })));
    expect(rows.kind).toBe("row-budget-refusal");
    expect(rows.message).toBe("Read-only execution exceeded the row budget: 3 rows > 2 allowed");

    const bytes = refusalOf(await rejection(read(provider, handle, "SELECT * FROM t", { maxRows: 10, maxBytes: 10 })));
    expect(bytes.kind).toBe("byte-budget-refusal");
  });

  test("the estimating plan mode is refused: DuckDB composes its estimate as a statement", async () => {
    const file = await seeded("agent-estimate");
    const { provider, handle } = await session(file, { policy: AGENT_STATEMENTS });
    const refused = refusalOf(await rejection(read(provider, handle, "SELECT 1", undefined, "estimate-plan")));

    expect(refused.kind).toBe("query");
  });
});

describe("cancel and the end of a scope", () => {
  test("a cancel stops a running statement, which answers cancelled, and the session goes on", async () => {
    const { provider, handle, session: own } = await session(":memory:");
    const execute = provider.console.execute;
    const cancel = provider.console.cancel;
    if (cancel === undefined) throw new Error("cancel is not served");
    const state = { settled: false };
    const running = execute(
      handle,
      { statement: "SELECT count(*) FROM range(10000000000) t(i)", page: { unlimited: true }, runId: "long" },
      callContext(),
    ).then(
      (answer) => answer,
      (error: unknown) => error,
    );
    void running.then(() => {
      state.settled = true;
    });
    // The interrupt is delivered until the statement ends: an interrupt that reaches the connection before the
    // statement starts is cleared by its start.
    let cancelled = false;
    while (!state.settled) {
      if (own.runningRunIds.has("long")) {
        cancelled = (await cancel(handle, { runId: "long" }, callContext())).cancelled || cancelled;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    const outcome = await running;

    expect(cancelled).toBe(true);
    expect(refusalOf(outcome).kind).toBe("cancelled");
    expect((await query(provider, handle, "SELECT 1 AS a")).rows).toEqual([{ a: 1 }]);
    expect(await cancel(handle, { runId: "long" }, callContext())).toEqual({ cancelled: false });
  }, 60_000);

  test("the end of a scope rolls back a transaction a statement left open, and answers none when there is none", async () => {
    const { provider, handle } = await session(":memory:");
    const endScope = provider.console.endScope;
    if (endScope === undefined) throw new Error("endScope is not served");
    await query(provider, handle, "CREATE TABLE t (i INTEGER)");
    await query(provider, handle, "BEGIN");
    await query(provider, handle, "INSERT INTO t VALUES (1)");

    expect(await endScope(handle, { scope: "run" }, callContext())).toEqual({ openTransaction: "rolled-back" });
    expect((await query(provider, handle, "SELECT count(*)::INTEGER AS n FROM t")).rows).toEqual([{ n: 0 }]);
    expect(await endScope(handle, { scope: "run" }, callContext())).toEqual({ openTransaction: "none" });
  });
});

describe("the object tree, the source, health, the panels and maintenance", () => {
  test("the tree lists the database, its schema, its objects and a table's columns", async () => {
    const file = await seeded("tree");
    const { provider, handle } = await session(file);
    const tree = provider.objects?.tree;
    if (tree === undefined) throw new Error("tree is not served");

    const catalogs = await tree(handle, { action: "containers" }, callContext());
    expect(catalogs).toMatchObject({
      containers: [{ path: ["tree"], name: "tree", level: 0, isSessionDefault: true }],
    });
    const schemas = await tree(handle, { action: "containers", parent: ["tree"] }, callContext());
    expect(schemas).toMatchObject({ containers: [{ path: ["tree", "main"], isSessionDefault: true }] });
    expect(await tree(handle, { action: "count", container: ["tree", "main"] }, callContext())).toEqual({
      counts: { table: { count: 1 }, view: { count: 0 }, macro: { count: 0 }, sequence: { count: 0 } },
    });
    expect(
      await tree(handle, { action: "list", container: ["tree", "main"], kind: "table" }, callContext()),
    ).toMatchObject({
      objects: [{ path: ["tree", "main", "t"], name: "t", kind: "table" }],
    });
    const described = await tree(
      handle,
      { action: "describe", path: ["tree", "main", "t"], kind: "table" },
      callContext(),
    );
    expect(described).toMatchObject({ detail: { columns: [{ name: "id" }, { name: "name" }] } });
  });

  test("the source of a table is DuckDB's regenerated statement", async () => {
    const file = await seeded("source");
    const { provider, handle } = await session(file);
    const source = provider.objects?.source;
    if (source === undefined) throw new Error("source is not served");
    const document = await source(handle, { path: ["source", "main", "t"], kind: "table" }, callContext());

    expect(document.parts[0]).toMatchObject({ id: "definition", form: "complete", origin: "regenerated" });
  });

  test("health and the four panels answer", async () => {
    const file = await seeded("panels");
    const { provider, handle } = await session(file);
    const panel = provider.monitoring?.panel;
    if (panel === undefined) throw new Error("panel is not served");

    expect(await provider.health(handle, callContext())).toMatchObject({
      activeConnections: 1,
      databaseSize: expect.any(String),
    });
    expect(await panel(handle, { panel: "overview" }, callContext())).toMatchObject({
      overview: { version: "DuckDB v1.5.5", tableCount: 1 },
    });
    expect(await panel(handle, { panel: "tables" }, callContext())).toMatchObject({ tables: [{ tableName: "t" }] });
    expect(await panel(handle, { panel: "indexes" }, callContext())).toHaveProperty("indexes");
    expect(await panel(handle, { panel: "storage" }, callContext())).toHaveProperty("storage");
  });

  test("maintenance runs VACUUM on a table, ANALYZE and CHECKPOINT over the database", async () => {
    const file = await seeded("maintenance");
    const { provider, handle } = await session(file);
    const run = provider.maintenance?.run;
    if (run === undefined) throw new Error("maintenance is not served");

    expect(await run(handle, { operation: "vacuum", target: "t" }, callContext())).toMatchObject({
      success: true,
      message: "VACUUM completed successfully",
    });
    expect(await run(handle, { operation: "analyze" }, callContext())).toMatchObject({ success: true });
    expect(await run(handle, { operation: "optimize" }, callContext())).toMatchObject({
      success: true,
      message: "OPTIMIZE completed successfully",
    });
  });
});
