import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { UNAVAILABLE_TEXT } from "@/lib/agent/tool-contracts";
import {
  type AgentToolContext,
  inspectPlanTool,
  planTableProfile,
  runReadQueryTool,
  schemaToolAnswer,
} from "@/lib/agent/tools";
import type { AgentChosenContainers, AgentContextSnapshot } from "@/lib/agent/types";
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

/** What the tools of a question limited to some schemas refuse, and what they say of a name outside them. */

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

const CHOSEN: AgentChosenContainers = {
  containers: [["erp"], ["ods"]],
  others: [["crm"], ["public"]],
  session: ["public"],
};
const column = { name: "id", type: "bigint", nullable: false, isPrimary: true };
const SNAPSHOT: AgentContextSnapshot = {
  connectionId: "conn-1",
  fingerprint: "ctx",
  capturedAtMs: 0,
  objects: ["erp.invoice", "ods.stock"].map((name) => ({ name, kind: "table", columns: [column], indexes: [] })),
  kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
  onlyIn: CHOSEN.containers,
};

function runOf(chosen: AgentChosenContainers | undefined = CHOSEN): {
  readonly run: PlantedRun;
  readonly context: AgentToolContext;
} {
  const record = SERVED.engines.get("postgres") as EngineRecord;
  const run = packageEngineRun(record, {
    mode: "agent",
    statementLanguage: "sql",
    answer: async () => ({
      results: [rowsSource([{ name: "n", type: "int8" }], [[1]])],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
    }),
  });
  const { capabilities } = agentEngineDeclarations(record);
  return { run, context: { ...run.context, capabilities, ...(chosen === undefined ? {} : { chosen }) } };
}

const REFUSED = [
  {
    name: "a table of another schema",
    sql: "SELECT * FROM erp.invoice i JOIN crm.customer c ON c.id = i.id",
    detail: "crm.customer is in the schema crm. This question covers only erp and ods, so the query was not sent.",
  },
  {
    name: "a table without its schema, with the full name of the covered one",
    sql: "SELECT * FROM Invoice",
    detail:
      "Invoice has no schema before it, so it can mean a table in public, which this question does not cover. Write the name in full, for example erp.invoice.",
  },
  {
    name: "one that is in no covered schema",
    sql: "SELECT * FROM customer",
    detail:
      "customer has no schema before it, so it can mean a table in public, which this question does not cover. Write the name in full, with its schema. A system view has one too.",
  },
] as const;

describe("a query about a part the question does not cover", () => {
  test.each(REFUSED)("$name is refused before anything is sent, read or explained", async ({ sql, detail }) => {
    const { run, context } = runOf();
    const spent = context.tracker.usage(context.runId);

    for (const refused of [
      await runReadQueryTool(context, { sql }, SNAPSHOT),
      await inspectPlanTool(context, { sql }, SNAPSHOT),
    ]) {
      expect(refused).toEqual({
        kind: "unavailable",
        reasonCode: "STATEMENT_OUTSIDE_CHOSEN",
        detail,
        modelText: `${UNAVAILABLE_TEXT.STATEMENT_OUTSIDE_CHOSEN} (${detail})`,
      });
    }

    expect(run.requests).toEqual([]);
    expect(context.tracker.usage(context.runId)).toEqual(spent);
    expect(context.repairs.attemptsUsed).toBe(0);
  });

  test("a covered one, a system catalog and a name nobody listed are sent", async () => {
    const { run, context } = runOf();
    const sent = [
      "SELECT count(*) FROM erp.invoice",
      "SELECT count(*) FROM pg_catalog.pg_class",
      "SELECT count(*) FROM elsewhere.t",
    ];

    for (const sql of sent) {
      // oxlint-disable-next-line no-await-in-loop -- one statement of a run at a time.
      expect(await runReadQueryTool(context, { sql }, SNAPSHOT)).toMatchObject({
        kind: "completed",
      });
    }

    expect(run.requests).toHaveLength(sent.length);
  });

  test("a covered table whose name has a dot is sent by that name", async () => {
    const { context } = runOf({ ...CHOSEN, session: ["ods"] });
    const table = { name: "ods.crm.2024", path: ["ods", "crm.2024"], kind: "table", columns: [column], indexes: [] };
    const read = await runReadQueryTool(
      context,
      { sql: 'SELECT * FROM "crm.2024"' },
      { ...SNAPSHOT, objects: [...SNAPSHOT.objects, table] },
    );
    expect(read.kind).toBe("completed");
  });

  test("without a choice every schema is read", async () => {
    const { context } = runOf(undefined);

    const read = await runReadQueryTool(
      { ...context, chosen: undefined },
      { sql: "SELECT * FROM crm.customer" },
      SNAPSHOT,
    );

    expect(read.kind).toBe("completed");
  });

  test("with no inventory a name is still held to the listing", async () => {
    const read = await runReadQueryTool(runOf().context, { sql: "SELECT * FROM invoice" }, null);

    expect(read).toMatchObject({
      reasonCode: "STATEMENT_OUTSIDE_CHOSEN",
      detail: expect.stringContaining("with its schema."),
    });
  });
});

describe("a name a tool is asked about", () => {
  const SAID = "crm.customer is in crm, which this question does not cover.";

  test("describe_tables says that the question does not cover it", () => {
    const { context } = runOf();

    const answer = schemaToolAnswer(context, SNAPSHOT, "describe_tables", { tables: ["crm.customer", "gone"] }, 2_000);

    if (answer.kind !== "answered") throw new Error(answer.modelText);
    expect(answer.text).toContain(SAID);
    expect(answer.text).toContain('No table called "gone" is among those that this question covers.');
  });

  test("profile_table says so for both ways to name it, and of any other name what it said before", () => {
    const { context } = runOf();
    for (const asked of [{ schema: "crm", table: "customer" }, { table: "crm.customer" }]) {
      expect(planTableProfile(context, SNAPSHOT, asked)).toMatchObject({
        reasonCode: "TABLE_NOT_INVENTORIED",
        detail: SAID,
      });
    }
    expect(planTableProfile(context, SNAPSHOT, { table: "gone" })).toMatchObject({
      detail: "it lists erp.invoice, ods.stock",
    });
    // A covered table of the name in another schema is not profiled in its place.
    expect(planTableProfile(context, SNAPSHOT, { schema: "archive", table: "invoice" })).toMatchObject({
      reasonCode: "TABLE_NOT_INVENTORIED",
      detail: "it lists erp.invoice",
    });
  });
});
