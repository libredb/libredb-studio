import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import type { AgentChosenContainers, AgentRunEvent } from "@/lib/agent/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { CATALOG_READ_MAX_ROWS } from "@/lib/db/inventory-bounds";
import type { QueryResult } from "@/lib/types";
import {
  type EvalRun,
  forgetEvalPostgres,
  openEvalRun,
  serveEvalPostgres,
} from "../isolated/fixtures/agent-eval-harness";
import {
  answersProse,
  callsTool,
  modelOver,
  promptText,
  type ScriptedTurn,
  scriptedModel,
} from "../isolated/fixtures/agent-scripted-model";

/**
 * A question limited to some schemas, driven through the real loop, store and guard: what the model reads of the
 * database, what of its queries is sent, and what is kept for the next question.
 */

const runs: EvalRun[] = [];
let quiet: ReturnType<typeof spyOn<Console, "log">>;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await serveEvalPostgres();
});
afterAll(() => {
  forgetEvalPostgres();
  forgetHostCore();
});
beforeEach(() => {
  forgetHeldSnapshots();
  quiet = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  quiet.mockRestore();
  // The last one opened first: a question that continues another leaves the folder to it.
  for (const run of runs.splice(0).toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, for the reason above.
    await run.dispose();
  }
});

const ONLY_ERP: AgentChosenContainers = { containers: [["erp"]], others: [["crm"], ["public"]], session: ["public"] };
const TABLES = [
  ["erp", "invoice"],
  ["crm", "customer"],
  ["public", "film"],
] as const;
/** The schema a catalog statement is narrowed to, as the package writes it. */
const NARROWED = /AND (?:table_schema|rn\.nspname|n\.nspname) = '([^']*)'/;

const answerOf = (rows: readonly Record<string, unknown>[]): QueryResult => ({
  rows: [...rows],
  fields: Object.keys(rows[0] ?? { none: null }),
  rowCount: rows.length,
  executionTime: 1,
});

/** A database of three schemas with one table in each, its statistics and values read for all of them at once. */
function catalogAnswer(sql: string): QueryResult | null {
  const only = NARROWED.exec(sql)?.[1];
  const tables = TABLES.filter(([schema]) => only === undefined || schema === only);
  const at = ([table_schema, table_name]: (typeof TABLES)[number]) => ({ table_schema, table_name });
  if (sql.includes("most_common_vals")) {
    return answerOf(tables.map((table) => ({ ...at(table), column_name: "state", listed: [`${table[1]}-state`] })));
  }
  if (sql.includes("pg_stats")) {
    return answerOf(
      tables.map((table) => ({
        ...at(table),
        estimated_rows: 41,
        column_name: "state",
        n_distinct: 3,
        null_frac: 0,
      })),
    );
  }
  if (!sql.includes("information_schema.columns")) return null;
  const columns = ["id", "state"].map((name) => ({ name, type: "text", nullable: "NO" }));
  return answerOf(tables.map((table) => ({ ...at(table), columns })));
}

async function open(options: Parameters<typeof openEvalRun>[0] = {}): Promise<EvalRun> {
  const run = await openEvalRun({
    permission: "read-data",
    verifier: "agent-investigation.2",
    objective: "How many invoices are there?",
    chosen: ONLY_ERP,
    catalogAnswer,
    columnValues: { except: [] },
    connectionFields: { agentColumnValues: true },
    ...options,
  });
  runs.push(run);
  return run;
}
const plan = (options: Parameters<typeof openEvalRun>[0] = {}) =>
  open({ mode: "planning", permission: "suggest-only", verifier: undefined, columnValues: undefined, ...options });

async function drive(run: EvalRun, ...script: readonly ScriptedTurn[]) {
  const model = scriptedModel(...script);
  const outcome = await run.driveModel(await modelOver(model.fetch));
  return { ...outcome, sent: model.turns };
}
const reads = (sql: string, id: string) => callsTool("run_read_query", { sql }, id);
const kindOf = <Kind extends AgentRunEvent["kind"]>(events: readonly AgentRunEvent[], kind: Kind) =>
  events.filter((event): event is Extract<AgentRunEvent, { kind: Kind }> => event.kind === kind);
const systemOf = (turn: Awaited<ReturnType<typeof drive>>["sent"][number] | undefined) =>
  ((turn?.body.messages ?? []) as readonly { role: string; content: unknown }[]).find(({ role }) => role === "system");

const NOTE = 'This question is limited to the Schema "erp". Not part of it: "crm" and "public".';
const ELSEWHERE =
  "The other parts were not read. If you do not find the answer, say that you looked only in this part and that another one can hold it.";

describe("a question limited to one schema", () => {
  test("is told so, a query on another schema is not sent, and the answer comes from the covered one", async () => {
    const run = await open({
      attachments: [
        { kind: "object", address: ["crm", "customer"], objectKind: "table" },
        { kind: "object", address: ["erp", "invoice"], objectKind: "table" },
      ],
    });
    const outcome = await drive(
      run,
      reads("SELECT count(*) FROM crm.customer", "call_1"),
      reads("SELECT count(*) FROM invoice", "call_2"),
      reads("SELECT count(*) AS n FROM erp.invoice", "call_3"),
      answersProse("There are 41."),
    );

    // The reading of the values is Studio's own and no query of the model's.
    const sent = outcome.modelStatements.filter((sql) => !sql.includes("most_common_vals"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("erp.invoice");
    expect(outcome.verdict).toMatchObject({ outcome: "answered" });
    const refusals = kindOf(outcome.events, "tool-refused").map(({ refusal }) => refusal);
    expect(refusals).toEqual([
      expect.objectContaining({
        detail: "crm.customer is in the schema crm. This question covers only erp, so the query was not sent.",
      }),
      expect.objectContaining({
        detail:
          "invoice has no schema before it, so it can mean a table in public, which this question does not cover. Write the name in full, for example erp.invoice.",
      }),
    ]);

    const first = promptText(outcome.sent[0]!);
    expect(first).toContain(NOTE);
    expect(first).toContain("The person limited this question to the part of the database that the first note");
    expect(first).toContain("A query that reads another part is not sent.");
    expect(first).toContain(ELSEWHERE);
    expect(first).toContain("the table crm.customer. This question does not cover it.");
    expect(first).toContain("the table erp.invoice.\n");
    // The table is written in full although the inventory holds one schema, and no value of another one is there.
    expect(first).toContain("erp.invoice(");
    expect(first).toContain("'invoice-state'");
    expect(first).not.toContain("customer-state");
    expect(first).not.toContain("film");
  });

  test("a result that holds nothing is told as one of the schemas it covers, and of no earlier question", async () => {
    const LOOKED = "say that you looked only in erp and that another part of the database can hold it.";
    const empty = async () => answerOf([{ n: 0 }]);
    const told = async (options: Parameters<typeof openEvalRun>[0], ...script: readonly ScriptedTurn[]) => {
      const run = await open({ answer: empty, ...options });
      const { sent } = await drive(run, ...script, answersProse("There are none."));
      return { run, count: (sent.at(-1)?.transcript.split(LOOKED).length ?? 0) - 1 };
    };
    const query = reads("SELECT count(*) AS n FROM erp.invoice", "call_1");
    const again = callsTool("read_result", { result: "r1" }, "call_2");

    // However its text comes back, and also where the run can send no further query.
    expect((await told({}, query, again)).count).toBe(2);
    const twelve = Array.from({ length: 12 }, (_, at) => reads(`SELECT ${at} AS n FROM erp.invoice`, `call_${at}`));
    expect((await told({}, ...twelve, again)).count).toBe(13);
    expect((await told({ answer: async () => answerOf([{ n: 41 }]) }, query)).count).toBe(0);

    const all = await told({ chosen: undefined }, query);
    expect(all.count).toBe(0);
    expect((await told({ continues: all.run }, again)).count).toBe(0);
  });

  test("leaves the rules of the conversation as they are, and the next question is told what this one covered", async () => {
    const limited = await open();
    const first = await drive(limited, answersProse("There are 41."));
    const next = await open({ chosen: undefined, continues: limited });
    const second = await drive(next, answersProse("There are 41."));

    expect(systemOf(second.sent[0])).toEqual(systemOf(first.sent[0]));
    const asked = promptText(second.sent[0]!);
    expect(asked).toContain("The person limited the next question to erp.\nHow many invoices are there?");
    expect(asked).not.toContain("This question is limited to");
    expect(asked).toContain("customer");
  });
});

describe("a limited question that only suggests", () => {
  const SUGGESTED = answersProse("```sql\nSELECT * FROM erp.invoice JOIN crm.customer c ON true\n```");

  test("is told so, and a name it did not cover is told apart in the draft", async () => {
    const outcome = await drive(await plan(), SUGGESTED, SUGGESTED);

    const sent = promptText(outcome.sent[0]!);
    expect(sent).toContain(NOTE);
    expect(sent).toContain("Suggest queries on that part only");
    expect(sent).not.toContain("is not sent");
    // The engine's estimates are read for the whole database and shown for the tables of the schema alone.
    expect(sent).toContain("roughly 41 row(s), estimated");
    expect(sent).not.toMatch(/customer|film/);
    expect(kindOf(outcome.events, "plan-statement-drafted")[0]).toMatchObject({
      identifiers: { kind: "checked", unknownTables: [], outside: ["crm.customer"] },
    });
  });

  test("is told what to suggest queries on where no schema could be read", async () => {
    const outcome = await drive(
      await plan({
        catalogAnswer: () => {
          throw new Error("permission denied for view columns");
        },
      }),
      answersProse("I cannot name a table."),
      answersProse("I cannot name a table."),
    );

    expect(kindOf(outcome.events, "context-unavailable")).toHaveLength(1);
    expect(promptText(outcome.sent[0]!)).toContain(
      `\nThe person limited this question to erp. Suggest queries on that part only, and write every table name in full. ${ELSEWHERE}`,
    );
  });

  /** What the model is first told of a question about two schemas, where the database answers with `catalogAnswer`. */
  const toldOfTwo = async (answer: typeof catalogAnswer): Promise<string> => {
    const chosen: AgentChosenContainers = { containers: [["erp"], ["crm"]], others: [["public"]], session: ["public"] };
    const outcome = await drive(await plan({ chosen, catalogAnswer: answer }), SUGGESTED, SUGGESTED);
    return promptText(outcome.sent[0]!);
  };
  const isTables = (sql: string) => sql.includes("information_schema.columns") && !sql.includes("pg_constraint");

  test("is told that every table it covers was read where the keys were not", async () => {
    const sent = await toldOfTwo((sql) => {
      if (sql.includes("pg_constraint")) throw new Error("permission denied for pg_constraint");
      return catalogAnswer(sql);
    });
    expect(sent).toContain(
      "Every table that the question covers was read. The foreign keys were not read: the inventory's notes say why.",
    );
  });

  test("is told that a note at the top names a schema that was refused", async () => {
    const sent = await toldOfTwo((sql) => {
      if (isTables(sql) && NARROWED.exec(sql)?.[1] === "crm") throw new Error("permission denied for schema crm");
      return catalogAnswer(sql);
    });
    expect(sent).toContain(
      "one part of this database could not be read. A note at the top of the inventory says which and why.",
    );
  });

  test("is told that a note at the top names a schema that did not fit", async () => {
    const row = { table_schema: "crm", table_name: "t", columns: [] };
    const sent = await toldOfTwo((sql) =>
      isTables(sql) && NARROWED.exec(sql)?.[1] === "crm"
        ? answerOf(Array.from({ length: CATALOG_READ_MAX_ROWS + 1 }, () => row))
        : catalogAnswer(sql),
    );
    expect(sent).toContain(
      "This inventory does not hold all that the question covers: a note at its top says what is missing.",
    );
  });

  test("takes the reading of the same schemas over in whatever order they were named", async () => {
    const both = (...names: readonly string[]) => ({ chosen: { containers: names.map((name) => [name]) } });
    await drive(await plan(both("erp", "crm")), SUGGESTED, SUGGESTED);

    const same = await drive(await plan(both("crm", "erp")), SUGGESTED, SUGGESTED);
    expect(kindOf(same.events, "context-reused")).toHaveLength(1);
  });

  test("takes the reading of the same schemas over, and never that of others", async () => {
    await drive(await open(), answersProse("There are 41."));

    const same = await drive(await plan(), SUGGESTED, SUGGESTED);
    expect(kindOf(same.events, "context-reused")).toMatchObject([{ onlyIn: [["erp"]] }]);

    const other = await drive(await plan({ chosen: { containers: [["crm"]] } }), SUGGESTED, SUGGESTED);
    expect(kindOf(other.events, "context-reused")).toEqual([]);
    expect(kindOf(other.events, "context-captured")).toHaveLength(1);
    const all = await drive(await plan({ chosen: undefined }), SUGGESTED, SUGGESTED);
    expect(kindOf(all.events, "context-captured")).toMatchObject([{ tableCount: 3 }]);
  });
});
