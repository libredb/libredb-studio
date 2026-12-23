import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PAGE_MAX_BYTES, rowsSource } from "@libredb/provider-sdk/calls";
import { captureContextSnapshot, packContextForTask, packOperationsInventory } from "@/lib/agent/context-snapshot";
import { renderErDiagram } from "@/lib/agent/er-diagram";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { inventoryGaps } from "@/lib/agent/inventory-objects";
import { readSchemaStatistics } from "@/lib/agent/schema-stats";
import { findUnindexedForeignKeys } from "@/lib/agent/table-profile";
import { type AgentToolContext, inspectSchemaTool, readCatalogForGrounding } from "@/lib/agent/tools";
import type { AgentContextSnapshot } from "@/lib/agent/types";
import { QueryError } from "@/lib/db/errors";
import { CATALOG_READ_MAX_BYTES, CATALOG_READ_MAX_ROWS } from "@/lib/db/inventory-bounds";
import { rowBudgetSentence } from "@/lib/db/read-only-budget";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servingCommittedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";
import { packageEngineRun, type PlantedRun } from "../../../helpers/planted-sql-overlay";

/**
 * The limits of the catalog reads a run is grounded on (#3878), and what one refused read costs.
 *
 * A catalog read's answer goes to the server and not to the model, so it is bounded for the server's memory and not
 * for a prompt: a schema of more than 200 tables, foreign keys or indexes used to lose the whole inventory. The two
 * engines served here are the ones whose dialect states a catalog capture, each composed by its own package.
 */

let SERVED: ServerCatalog;
beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  SERVED = await servingCommittedPackagesWithFunctions("provider-postgres", "provider-sqlite");
  installServerCatalog(SERVED);
});
afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});

type Row = Record<string, unknown>;
type CatalogPart = "columns" | "relations" | "indexes" | "statistics";
/** What the server answers for each catalog read: its rows, or the failure it raises. */
type Answers = Partial<Record<CatalogPart, readonly Row[] | Error>>;

/** Which catalog read a composed statement is, told by the catalog each engine's package reads it from. */
function partOf(statement: string): CatalogPart {
  if (statement.includes("pg_stat") || statement.includes("sqlite_stat1")) return "statistics";
  if (statement.includes("pg_constraint")) return "relations";
  if (statement.includes("pg_index") || statement.includes("type = 'index'")) return "indexes";
  return "columns";
}

function runOn(engine: string, answers: Answers): PlantedRun {
  const record = SERVED.engines.get(engine) as EngineRecord;
  return packageEngineRun(record, {
    mode: "agent",
    statementLanguage: "sql",
    connection: { id: "conn-1", name: "Orders", createdAt: new Date(0) },
    answer: async ({ statement }) => {
      const answer = answers[partOf(statement)] ?? [];
      if (answer instanceof Error) throw answer;
      const fields = Object.keys(answer[0] ?? { name: null });
      return {
        results: [
          rowsSource(
            fields.map((name) => ({ name, type: "text" })),
            answer.map((row) => fields.map((field) => row[field])),
          ),
        ],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      };
    },
  });
}

const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
const pgTables = (count: number): Row[] =>
  range(count).map((n) => ({
    table_schema: "public",
    table_name: `t${n}`,
    relkind: "r",
    columns: [
      { name: "id", type: "bigint", nullable: "NO" },
      { name: "parent_id", type: "bigint", nullable: "YES" },
    ],
  }));
/** `count` foreign keys spread over the first `tables` tables. */
const pgRelations = (count: number, tables: number): Row[] =>
  range(count).map((n) => ({
    table_schema: "public",
    table_name: `t${n % tables}`,
    column_name: `parent_id`,
    referenced_schema: "public",
    referenced_table: `t${(n * 7 + 1) % tables}`,
    referenced_column: "id",
  }));
/** `each` one-column indexes on each of `tables` tables, the first its primary key. */
const pgIndexes = (tables: number, each: number): Row[] =>
  range(tables).flatMap((table) =>
    range(each).map((n) => ({
      table_schema: "public",
      table_name: `t${table}`,
      index_name: `t${table}_ix${n}`,
      is_unique: n === 0,
      is_primary: n === 0,
      column_name: n === 0 ? "id" : "parent_id",
    })),
  );
const sqliteTables = (count: number): Row[] =>
  range(count).map((n) => ({
    name: `t${n}`,
    type: "table",
    sql: `CREATE TABLE t${n} (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES t0(id))`,
  }));
const sqliteIndexes = (tables: number, each: number): Row[] =>
  range(tables).flatMap((table) =>
    range(each).map((n) => ({
      name: `t${table}_ix${n}`,
      tbl_name: `t${table}`,
      sql: `CREATE INDEX t${table}_ix${n} ON t${table} (parent_id)`,
    })),
  );

async function captureOf(context: AgentToolContext): Promise<AgentContextSnapshot> {
  const capture = await captureContextSnapshot(context);
  if (capture.kind !== "captured") throw new Error(`expected a snapshot, got: ${capture.detail}`);
  return capture.snapshot;
}

describe("a schema of more than 200 catalog rows reaches the run", () => {
  test.each([
    { tables: 60, foreignKeys: 0, indexes: 4 },
    { tables: 150, foreignKeys: 267, indexes: 1 },
    { tables: 1_173, foreignKeys: 1_911, indexes: 1 },
  ])(
    "$tables tables with $foreignKeys foreign keys and $indexes indexes each",
    async ({ tables, foreignKeys, indexes }) => {
      const run = runOn("postgres", {
        columns: pgTables(tables),
        relations: pgRelations(foreignKeys, tables),
        indexes: pgIndexes(tables, indexes),
      });

      const snapshot = await captureOf(run.context);

      expect(snapshot.objects).toHaveLength(tables);
      expect(snapshot.objects.flatMap((table) => table.foreignKeys ?? [])).toHaveLength(foreignKeys);
      expect(snapshot.objects.flatMap((table) => table.indexes as readonly unknown[])).toHaveLength(tables * indexes);
      expect(snapshot).not.toHaveProperty("unreadCatalogParts");
    },
  );

  test("60 tables with four indexes each, and 1,173 tables, on the engine whose keys are in its table definitions", async () => {
    for (const [tables, each] of [
      [60, 4],
      [1_173, 1],
    ] as const) {
      const run = runOn("sqlite", { columns: sqliteTables(tables), indexes: sqliteIndexes(tables, each) });

      const snapshot = await captureOf(run.context);

      expect(run.requests).toHaveLength(2);
      expect(snapshot.objects).toHaveLength(tables);
      expect(snapshot.objects.flatMap((table) => table.indexes as readonly unknown[])).toHaveLength(tables * each);
      expect(snapshot.objects.flatMap((table) => table.foreignKeys ?? [])).toHaveLength(tables);
    }
  });

  test("the rows of a catalog read are not kept once the inventory is built from them", async () => {
    const run = runOn("postgres", { columns: pgTables(3), relations: pgRelations(2, 3), indexes: pgIndexes(3, 1) });

    await captureOf(run.context);

    expect(run.context.artifacts.size).toBe(0);
  });
});

describe("a refused foreign key or index read costs that part", () => {
  test("foreign keys: the tables and indexes stand, and the prompt and the panel say what was not read", async () => {
    const run = runOn("postgres", {
      columns: pgTables(3),
      relations: new QueryError("permission denied\nfor pg_constraint.", "postgres"),
      indexes: pgIndexes(3, 1),
    });

    const snapshot = await captureOf(run.context);

    expect(snapshot.objects).toHaveLength(3);
    expect(snapshot.objects.every((table) => Array.isArray(table.indexes) && table.indexes.length === 1)).toBe(true);
    expect(snapshot.unreadCatalogParts).toHaveLength(1);
    const [part] = snapshot.unreadCatalogParts ?? [];
    expect(part?.part).toBe("foreign-keys");
    expect(part?.reason).not.toContain("\n");
    const sentence = `The foreign keys of this database were not read: ${part?.reason}.`;
    expect(packContextForTask(snapshot, "orders", "the provider")).toContain(sentence);
    expect(sentence).not.toEndWith("..");
    expect(inventoryGaps(snapshot).named).toEqual([{ part: "the foreign keys", reason: String(part?.reason) }]);
  });

  test("indexes: the tables and foreign keys stand, and no table reads as one that has no index", async () => {
    for (const [engine, answers] of [
      ["postgres", { columns: pgTables(3), relations: pgRelations(3, 3) }],
      ["sqlite", { columns: sqliteTables(3) }],
    ] as const) {
      const run = runOn(engine, { ...answers, indexes: pgIndexes(1, CATALOG_READ_MAX_ROWS + 1) });

      const snapshot = await captureOf(run.context);

      expect(snapshot.objects).toHaveLength(3);
      expect(snapshot.objects.flatMap((table) => table.foreignKeys ?? [])).toHaveLength(3);
      const reason = rowBudgetSentence(CATALOG_READ_MAX_ROWS + 1, CATALOG_READ_MAX_ROWS);
      expect(snapshot.unreadCatalogParts).toEqual([{ part: "indexes", reason }]);
      const sentence = `The indexes of this database were not read: ${reason}.`;
      expect(packContextForTask(snapshot, "t1", "the provider")).toContain(sentence);
      const operations = packOperationsInventory(snapshot, "the provider");
      expect(operations).toContain(sentence);
      expect(operations).not.toContain("no indexes");
      expect(inventoryGaps(snapshot).named).toEqual([{ part: "the indexes", reason }]);
      expect(snapshot.objects.flatMap(findUnindexedForeignKeys)).toEqual([]);
      const relations = renderErDiagram(snapshot, "full");
      expect(relations).toContain("indexes not read");
      expect(relations).not.toContain("no index in this inventory");
    }
  });

  test("both parts: each is named, and neither costs the model one of its repair attempts", async () => {
    const run = runOn("postgres", {
      columns: pgTables(2),
      relations: new QueryError("relation read failed", "postgres"),
      indexes: new QueryError("index read failed", "postgres"),
    });

    const snapshot = await captureOf(run.context);

    expect(snapshot.unreadCatalogParts?.map(({ part }) => part)).toEqual(["foreign-keys", "indexes"]);
    expect(run.context.repairs.attemptsUsed).toBe(0);
  });

  test("a part the policy denied names the rule that denied it", async () => {
    const run = runOn("postgres", { columns: pgTables(2) });
    const { tracker, runId } = run.context;
    // Every statement of the run but one is spent, so the tables are read and the two parts are denied.
    for (const _ of range(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxStatementsPerRun - 1)) {
      tracker.beginExecution(runId);
      tracker.endExecution(runId, { statements: 1, elapsedMs: 1 });
    }

    const snapshot = await captureOf(run.context);

    const reason = "the read was not sent (STATEMENT_BUDGET_EXCEEDED)";
    expect(snapshot.unreadCatalogParts).toEqual([
      { part: "foreign-keys", reason },
      { part: "indexes", reason },
    ]);
  });

  test("a reason cut at its cap ends the sentence with the mark of the cut alone", async () => {
    const run = runOn("postgres", { columns: pgTables(1), relations: new QueryError("x".repeat(500), "postgres") });

    const snapshot = await captureOf(run.context);

    expect(snapshot.unreadCatalogParts?.[0]?.reason).toEndWith("xxx...");
    const packed = packContextForTask(snapshot, "t0", "the provider");
    expect(packed).toContain("xxx...\n");
    expect(packed).not.toContain("....");
  });

  test("a part whose read was never sent says why, in Studio's words", async () => {
    const run = runOn("postgres", { columns: pgTables(2) });
    let reads = 0;
    const { deadline } = run.context;
    const admit = deadline.admit.bind(deadline);
    deadline.admit = (request) => {
      reads += 1;
      return reads === 1 ? admit(request) : { admitted: false, reasonCode: "RUN_DEADLINE_EXCEEDED", remainingMs: 0 };
    };

    const snapshot = await captureOf(run.context);

    const reason = "the read was not sent (RUN_DEADLINE_EXCEEDED)";
    expect(snapshot.unreadCatalogParts).toEqual([
      { part: "foreign-keys", reason },
      { part: "indexes", reason },
    ]);
    expect(run.requests).toHaveLength(1);
  });

  test("a part whose rows are no longer held says so", async () => {
    const run = runOn("postgres", {
      columns: pgTables(2),
      relations: pgRelations(1, 2),
      indexes: pgIndexes(2, 1),
    });
    const { artifacts } = run.context;
    const put = artifacts.put.bind(artifacts);
    let reads = 0;
    artifacts.put = (artifact, nowMs) => {
      put(artifact, nowMs);
      reads += 1;
      if (reads === 2) artifacts.releaseRun(artifact.runId);
    };

    const snapshot = await captureOf(run.context);

    expect(snapshot.unreadCatalogParts).toEqual([
      { part: "foreign-keys", reason: "the rows were read but are no longer held by this run" },
    ]);
  });

  test("tables: there is no inventory, and the reason states the count and the limit", async () => {
    for (const engine of ["postgres", "sqlite"]) {
      const run = runOn(engine, { columns: range(CATALOG_READ_MAX_ROWS + 1).map((n) => ({ name: `t${n}` })) });

      const capture = await captureContextSnapshot(run.context);

      if (capture.kind !== "unavailable") throw new Error("expected no snapshot");
      expect(capture.reasonCode).toBe("CATALOG_READ_REFUSED");
      expect(capture.detail).toContain("row budget: 50001 rows > 50000 allowed");
      expect(capture.rowBudget).toEqual({ projected: 50_001, allowed: 50_000 });
      // The other reads would answer about tables nobody can name.
      expect(run.requests).toHaveLength(1);
    }
  });
});

describe("a refused read of the tables", () => {
  test("is told without the advice a model's own statement gets, because the model wrote none", async () => {
    const failure = new QueryError('relation "information_schema.tables" does not exist', "postgres");
    const refusal = async (limits?: "catalog") => {
      const { context } = runOn("postgres", { columns: failure });
      return (await readCatalogForGrounding(context, { kind: "columns" }, limits)) as { modelText: string };
    };
    const advice = "That catalog belongs to another engine";

    expect((await refusal()).modelText).toContain(advice);
    const { modelText } = await refusal("catalog");
    expect(modelText).toContain(failure.message);
    expect(modelText).not.toContain(advice);
    expect(modelText).toEndWith("<<<END UNTRUSTED DATABASE CONTENT>>>");
  });
});

describe("the limits themselves", () => {
  test("are 50,000 rows and 16 MiB, inside the one page the host answers", () => {
    expect(CATALOG_READ_MAX_ROWS).toBe(50_000);
    expect(CATALOG_READ_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(CATALOG_READ_MAX_BYTES).toBeLessThan(PAGE_MAX_BYTES);
  });

  test("50,000 rows pass and 50,001 do not", async () => {
    const rows = range(CATALOG_READ_MAX_ROWS).map((n) => ({ name: `t${n}` }));
    const read = (columns: readonly Row[]) =>
      readCatalogForGrounding(runOn("postgres", { columns }).context, { kind: "columns" }, "catalog");

    expect((await read(rows)).kind).toBe("completed");
    expect(await read([...rows, { name: "one more" }])).toMatchObject({
      kind: "refused",
      refusal: { class: "database-error", refusedBy: "studio", message: rowBudgetSentence(50_001, 50_000) },
    });
  });

  test("16 MiB pass and one byte more does not", async () => {
    const wrapper = Buffer.byteLength(JSON.stringify({ name: "" }));
    const read = (bytes: number) =>
      readCatalogForGrounding(
        runOn("postgres", { columns: [{ name: "x".repeat(bytes - wrapper) }] }).context,
        { kind: "columns" },
        "catalog",
      );

    expect((await read(CATALOG_READ_MAX_BYTES)).kind).toBe("completed");
    expect(await read(CATALOG_READ_MAX_BYTES + 1)).toMatchObject({
      kind: "refused",
      refusal: { class: "database-error", refusedBy: "studio", record: { kind: "studio-byte-budget-refusal" } },
    });
  });

  test("reach the provider's session on every read of the inventory", async () => {
    const run = runOn("postgres", { columns: pgTables(1) });

    await captureOf(run.context);

    expect(run.requests).toHaveLength(3);
    for (const { readOnly } of run.requests) {
      expect(readOnly?.budget).toMatchObject({
        maxRows: CATALOG_READ_MAX_ROWS,
        maxBytes: CATALOG_READ_MAX_BYTES,
      });
    }
  });

  test("a statistics read of 201 rows is still refused, because its answer goes into a prompt", async () => {
    const statistics = range(201).map((n) => ({ table_schema: "public", table_name: `t${n}`, estimated_rows: "1" }));
    const run = runOn("postgres", { statistics });

    expect((await readSchemaStatistics({ ...run.context, mode: "planning" })).kind).toBe("unavailable");
    expect((await readSchemaStatistics(runOn("postgres", { statistics: statistics.slice(1) }).context)).kind).toBe(
      "read",
    );
  });

  test("inspect_schema still refuses 201 rows, because its answer goes to the model", async () => {
    const outcome = await inspectSchemaTool(runOn("postgres", { columns: pgTables(201) }).context, {});

    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "database-error", message: rowBudgetSentence(201, 200) },
    });
    expect((await inspectSchemaTool(runOn("postgres", { columns: pgTables(200) }).context, {})).kind).toBe("completed");
  });
});
