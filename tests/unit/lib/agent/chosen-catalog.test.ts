import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { captureContextSnapshot } from "@/lib/agent/context-snapshot";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { AgentChosenContainers, AgentContextSnapshot, AgentRunWorkflowType } from "@/lib/agent/types";
import { QueryError } from "@/lib/db/errors";
import { CATALOG_READ_MAX_BYTES, CATALOG_READ_MAX_ROWS } from "@/lib/db/inventory-bounds";
import { measureRowBytes } from "@/lib/db/read-only-budget";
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
 * The composed catalog reading of a question limited to some schemas: read one by one while they are few, out of the
 * whole database's rows where they are many, and within the limits one reading of everything has.
 */

let SERVED: ServerCatalog;
beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  SERVED = await servingCommittedPackagesWithFunctions("provider-postgres");
  installServerCatalog(SERVED);
});
afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});

type Row = Record<string, unknown>;
type Part = "columns" | "relations" | "indexes";
interface Sent {
  readonly part: Part;
  /** The one schema the statement reads, null where it reads the whole database. */
  readonly schema: string | null;
  readonly maxRows: number;
  readonly maxBytes: number;
}

const partOf = (statement: string): Part =>
  statement.includes("pg_constraint") ? "relations" : statement.includes("pg_index") ? "indexes" : "columns";

/** The schema a statement is narrowed to: the last literal the package compares a schema's name with. */
const schemaOf = (statement: string): string | null =>
  /(?:AND (?:table_schema|rn\.nspname|n\.nspname) = '([^']*)')/.exec(statement)?.[1] ?? null;

const table = (schema: string, name: string): Row => ({
  table_schema: schema,
  table_name: name,
  relkind: "r",
  columns: [{ name: "id", type: "bigint", nullable: "NO" }],
});
const index = (schema: string, name: string): Row => ({
  table_schema: schema,
  table_name: name,
  index_name: `${name}_pkey`,
  is_unique: true,
  is_primary: true,
  column_name: "id",
});
const key = (schema: string, name: string, referenced: readonly [string, string]): Row => ({
  table_schema: schema,
  table_name: name,
  column_name: "id",
  referenced_schema: referenced[0],
  referenced_table: referenced[1],
  referenced_column: "id",
});

interface Server {
  readonly rows: Readonly<Record<Part, readonly Row[]>>;
  /** Raised in place of an answer, for the statements it answers an error for. */
  readonly failure?: (sent: Sent) => Error | undefined;
  readonly workflow?: AgentRunWorkflowType;
}

function runOn(
  { rows, failure, workflow = "investigation" }: Server,
  chosen: AgentChosenContainers | undefined,
): { readonly run: PlantedRun; readonly context: AgentToolContext; readonly sent: Sent[] } {
  const record = SERVED.engines.get("postgres") as EngineRecord;
  const sent: Sent[] = [];
  const run = packageEngineRun(record, {
    mode: "agent",
    statementLanguage: "sql",
    connection: { id: "conn-1", name: "Orders", createdAt: new Date(0) },
    answer: async ({ statement, readOnly }) => {
      const part = partOf(statement);
      const schema = schemaOf(statement);
      const { maxRows, maxBytes } = readOnly?.budget ?? { maxRows: 0, maxBytes: 0 };
      const at = { part, schema, maxRows, maxBytes };
      sent.push(at);
      const raised = failure?.(at);
      if (raised !== undefined) throw raised;
      const answer = rows[part].filter((row) => schema === null || row.table_schema === schema);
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
  const context: AgentToolContext = {
    ...run.context,
    workflowType: workflow,
    capabilities: agentEngineDeclarations(record).capabilities,
    ...(chosen === undefined ? {} : { chosen }),
  };
  return { run, context, sent };
}

const SCHEMAS = ["crm", "erp", "ods", "public"];
const ROWS: Server["rows"] = {
  columns: SCHEMAS.map((schema) => table(schema, "invoice")),
  relations: [key("erp", "invoice", ["crm", "invoice"]), key("ods", "invoice", ["erp", "invoice"])],
  indexes: SCHEMAS.map((schema) => index(schema, "invoice")),
};
const limitedTo = (...names: readonly string[]): AgentChosenContainers => ({ containers: names.map((name) => [name]) });

async function snapshotOf(context: AgentToolContext): Promise<AgentContextSnapshot> {
  const capture = await captureContextSnapshot(context);
  if (capture.kind !== "captured") throw new Error(`expected a snapshot, got: ${capture.detail}`);
  return capture.snapshot;
}
const namesOf = ({ objects }: AgentContextSnapshot): readonly string[] => objects.map(({ name }) => name);
const order = (sent: readonly Sent[]): readonly string[] => sent.map(({ part, schema }) => `${part} ${schema}`);

describe("few schemas are read one by one", () => {
  test("each kind of each, the session's own first, and nothing else is asked for", async () => {
    const { context, sent } = runOn({ rows: ROWS }, { ...limitedTo("ods", "erp"), session: ["erp"] });

    const snapshot = await snapshotOf(context);

    expect(order(sent)).toEqual([
      "columns erp",
      "columns ods",
      "relations erp",
      "relations ods",
      "indexes erp",
      "indexes ods",
    ]);
    expect(namesOf(snapshot)).toEqual(["erp.invoice", "ods.invoice"]);
    expect(snapshot.onlyIn).toEqual([["ods"], ["erp"]]);
    expect(snapshot).not.toHaveProperty("leftOut");
    // A key that leads out of the chosen schemas stays: its name says where the rest is.
    expect(snapshot.objects[0].foreignKeys).toEqual([
      { columnName: "id", referencedTable: "crm.invoice", referencedColumn: "id" },
    ]);
    expect(snapshot.objects.map(({ indexes }) => (indexes as readonly unknown[]).length)).toEqual([1, 1]);
  });

  test("no rows of a statement stay held once it was read", async () => {
    const { run, context } = runOn({ rows: ROWS }, limitedTo("erp", "ods"));

    await snapshotOf(context);

    expect(run.context.artifacts.size).toBe(0);
  });

  test("a question about everything is read as before, and says of no choice", async () => {
    const { context, sent } = runOn({ rows: ROWS }, undefined);

    const snapshot = await snapshotOf(context);

    expect(order(sent)).toEqual(["columns null", "relations null", "indexes null"]);
    expect(snapshot.objects).toHaveLength(4);
    expect(snapshot).not.toHaveProperty("onlyIn");
  });
});

describe("as many as cost a third of the run's statements", () => {
  const names = ["s1", "s2", "s3", "s4", "s5", "s6"];
  const rows: Server["rows"] = {
    columns: [...names, "other"].map((schema) => table(schema, "invoice")),
    relations: [],
    indexes: [...names, "other"].map((schema) => index(schema, "invoice")),
  };

  test.each([
    ["investigation", 5],
    ["operations", 2],
  ] as const)("%s reads %d one by one, and one more out of the whole database", async (workflow, most) => {
    expect(Math.floor(AGENT_WORKFLOW_BUDGETS[workflow].policy.budgets.maxStatementsPerRun / 3 / 3)).toBe(most);
    const few = runOn({ rows, workflow }, limitedTo(...names.slice(0, most)));
    const many = runOn({ rows, workflow }, limitedTo(...names.slice(0, most + 1)));

    expect(await snapshotOf(few.context)).toMatchObject({ onlyIn: names.slice(0, most).map((name) => [name]) });
    expect(few.sent).toHaveLength(most * 3);

    const snapshot = await snapshotOf(many.context);
    expect(order(many.sent)).toEqual(["columns null", "relations null", "indexes null"]);
    expect(namesOf(snapshot)).toEqual(names.slice(0, most + 1).map((name) => `${name}.invoice`));
    expect(snapshot.onlyIn).toEqual(names.slice(0, most + 1).map((name) => [name]));
  });

  test("a table with a dot in its name stands in its schema, and a schema with one is that schema", async () => {
    const dotted = [
      table("s1", "a.b"),
      table("s2", "s1.x"),
      table("my.app", "t"),
      table("other", "my.app.t"),
      table("s10", "y"),
    ];
    const { context } = runOn(
      { rows: { columns: dotted, relations: [], indexes: [] } },
      limitedTo("s1", "my.app", "s3", "s4", "s5", "s6"),
    );

    expect(namesOf(await snapshotOf(context))).toEqual(["my.app.t", "s1.a.b"]);
  });

  test("a schema whose name starts with a chosen one's and a dot keeps its tables", async () => {
    const columns = [table("sales", "a"), table("sales.eu", "b"), table("sales.eu.old", "c"), table("sales", "us.d")];
    const chosen = limitedTo("sales", "s2", "s3", "s4", "s5", "sales.eu.old");
    const { context } = runOn(
      { rows: { columns, relations: [], indexes: [] } },
      { ...chosen, others: [["sales.eu"], ["other"]] },
    );

    expect([...namesOf(await snapshotOf(context))].toSorted()).toEqual(["sales.a", "sales.eu.old.c", "sales.us.d"]);
  });
});

describe("the schemas share the limits of one reading", () => {
  const many = (schema: string, count: number): readonly Row[] =>
    Array.from({ length: count }, (_, at) => ({
      table_schema: schema,
      table_name: `t${at}`,
      relkind: "r",
      columns: [],
    }));

  test("each statement may answer what the ones before it left, in rows and in bytes, for each kind anew", async () => {
    const { context, sent } = runOn({ rows: ROWS }, limitedTo("erp", "ods"));

    await snapshotOf(context);

    const bytes = (row: Row): number => measureRowBytes(row);
    expect(
      sent.map(({ maxRows, maxBytes }) => [CATALOG_READ_MAX_ROWS - maxRows, CATALOG_READ_MAX_BYTES - maxBytes]),
    ).toEqual([
      [0, 0],
      [1, bytes(ROWS.columns[1])],
      [0, 0],
      [1, bytes(ROWS.relations[0])],
      [0, 0],
      [1, bytes(ROWS.indexes[1])],
    ]);
  });

  test("a schema that does not fit is left out by name, and the next one is read", async () => {
    const rows: Server["rows"] = {
      columns: [...many("big", CATALOG_READ_MAX_ROWS), table("erp", "invoice"), table("ods", "invoice")],
      relations: [],
      indexes: [index("ods", "invoice")],
    };
    const { context, sent } = runOn({ rows }, { ...limitedTo("big", "erp", "ods"), session: ["erp"] });

    const snapshot = await snapshotOf(context);

    // The keys and indexes are asked for only where the tables were read.
    expect(order(sent)).toEqual([
      "columns erp",
      "columns big",
      "columns ods",
      "relations erp",
      "relations ods",
      "indexes erp",
      "indexes ods",
    ]);
    expect(namesOf(snapshot)).toEqual(["erp.invoice", "ods.invoice"]);
    const kinds = agentEngineDeclarations(SERVED.engines.get("postgres") as EngineRecord)
      .capabilities.objectKinds?.filter(({ role }) => role === "relation")
      .map(({ label, labelPlural }) => ({ label, labelPlural, held: 0 }));
    expect(kinds?.length).toBeGreaterThan(0);
    expect(snapshot.leftOut).toEqual({
      level: { label: "Schema", labelPlural: "Schemas" },
      containers: [{ container: "big", kinds: kinds ?? [] }],
    });
    expect(snapshot).not.toHaveProperty("unreadParts");
  });

  test("where the first fills the limit, a schema with a table is left out and one without any is read", async () => {
    const rows = {
      columns: [...many("big", CATALOG_READ_MAX_ROWS), table("erp", "invoice")],
      relations: [],
      indexes: [],
    };
    const { context, sent } = runOn({ rows }, limitedTo("big", "erp", "empty"));

    const snapshot = await snapshotOf(context);

    expect(sent.filter(({ part }) => part === "columns").map(({ maxBytes }) => maxBytes)).toEqual([
      CATALOG_READ_MAX_BYTES,
      1,
      1,
    ]);
    expect(snapshot.leftOut?.containers.map(({ container }) => container)).toEqual(["erp"]);
    expect(order(sent).slice(3, 5)).toEqual(["relations big", "relations empty"]);
  });
});

describe("a statement that fails", () => {
  const failing =
    (part: Part, schema: string | null) =>
    (sent: Sent): Error | undefined =>
      sent.part === part && sent.schema === schema ? new QueryError("permission denied", "postgres") : undefined;

  test("for the tables of one schema costs that schema, which is named with the reason", async () => {
    const { context, sent } = runOn({ rows: ROWS, failure: failing("columns", "erp") }, limitedTo("erp", "ods"));

    const snapshot = await snapshotOf(context);

    expect(namesOf(snapshot)).toEqual(["ods.invoice"]);
    expect(snapshot.unreadParts).toEqual([
      { read: "containers", container: "erp", containerLabel: "Schema", reason: "permission denied" },
    ]);
    expect(snapshot).not.toHaveProperty("leftOut");
    expect(order(sent)).toEqual(["columns erp", "columns ods", "relations ods", "indexes ods"]);
  });

  test("for the indexes of one schema costs the indexes of all, and no more of them are asked for", async () => {
    const { context, sent } = runOn(
      { rows: ROWS, failure: failing("indexes", "ods") },
      limitedTo("erp", "ods", "public"),
    );

    const snapshot = await snapshotOf(context);

    expect(snapshot.unreadCatalogParts?.map(({ part }) => part)).toEqual(["indexes"]);
    expect(snapshot.objects.map(({ indexes }) => indexes)).toEqual(
      snapshot.objects.map(() => ({ unavailable: "not read" })),
    );
    expect(order(sent).slice(-2)).toEqual(["indexes erp", "indexes ods"]);
  });

  test("for the keys of one schema drops the keys that were read of another", async () => {
    const { context } = runOn({ rows: ROWS, failure: failing("relations", "ods") }, limitedTo("erp", "ods"));

    const snapshot = await snapshotOf(context);

    expect(snapshot.unreadCatalogParts?.map(({ part }) => part)).toEqual(["foreign-keys"]);
    expect(snapshot.objects.flatMap(({ foreignKeys }) => foreignKeys ?? [])).toEqual([]);
  });

  test("for the tables of every schema leaves no inventory, with the first reason", async () => {
    const failure = ({ schema }: Sent): Error => new QueryError(`no ${schema}`, "postgres");
    const { context, sent } = runOn({ rows: ROWS, failure }, limitedTo("erp", "ods"));

    const capture = await captureContextSnapshot(context);

    expect(capture).toMatchObject({ kind: "unavailable", reasonCode: "CATALOG_READ_REFUSED" });
    if (capture.kind !== "unavailable") throw new Error("unreachable");
    expect(capture.detail).toContain("no erp");
    expect(capture).not.toHaveProperty("tooLarge");
    expect(capture.detail).not.toContain("fewer");
    expect(order(sent)).toEqual(["columns erp", "columns ods"]);
  });
});

describe("a reading refused for its size", () => {
  const tooMany: Server["rows"] = {
    columns: Array.from({ length: CATALOG_READ_MAX_ROWS + 1 }, (_, at) => ({
      table_schema: "erp",
      table_name: `t${at}`,
    })),
    relations: [],
    indexes: [],
  };
  const helps = "A question limited to fewer or smaller Schemas can be read.";

  test.each([["everything", undefined] as const, ["one schema", limitedTo("erp")] as const])(
    "%s: says what helps, in the engine's word",
    async (_name, chosen) => {
      const capture = await captureContextSnapshot(runOn({ rows: tooMany }, chosen).context);

      if (capture.kind !== "unavailable") throw new Error("expected no snapshot");
      expect(capture.detail).toContain("row budget: 50001 rows > 50000 allowed");
      expect(capture.detail).toEndWith(helps);
      expect(capture.modelText).toContain(helps);
      expect(capture.rowBudget).toEqual({ projected: 50_001, allowed: 50_000 });
      expect(capture.tooLarge).toBe(true);
    },
  );

  test("an engine without such a level is told nothing of one", async () => {
    const { context } = runOn({ rows: tooMany }, undefined);
    const { containerLevels: _levels, ...capabilities } = context.capabilities;

    const capture = await captureContextSnapshot({ ...context, capabilities });

    if (capture.kind !== "unavailable") throw new Error("expected no snapshot");
    expect(capture.detail).not.toContain("fewer");
    expect(capture.tooLarge).toBe(true);
  });
});
