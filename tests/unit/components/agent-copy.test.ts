/**
 * Every sentence of the agent's panel, word for word as #3877 states them, and the words that leave the screen.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as copy from "@/components/agent/copy";
import * as failures from "@/components/agent/failure-copy";
import { PERMISSIONS as LABELS } from "@/components/agent/permission-labels";
import type { AgentFailureCause, AgentTurnFact, AgentTurnStep } from "@/components/agent/turn-types";
import { TABLE_INVENTORY_NOUN } from "@/lib/agent/inventory-noun";
import type { ModelWindow } from "@/lib/agent/context/window/model-window";
import { type AgentRunHeaderVocabulary, RUN_HEADER_VOCABULARY, runHeaderRefusal } from "@/lib/agent/run-ledger-ids";
import type { AgentInventoryLeftOut, AgentLeftOutKind, AgentPermission } from "@/lib/agent/types";

const TABLES = TABLE_INVENTORY_NOUN;
const COLLECTIONS = { singular: "collection", plural: "collections" };
const PERMISSIONS: readonly AgentPermission[] = ["read-data", "suggest-only", "server-activity"];

const served = (total: number): ModelWindow => ({ total, basis: "served" }) as ModelWindow;

type Summary = Parameters<typeof copy.summaryLine>[0];
const summary = (over: Partial<Summary>): Summary => ({
  state: "answered",
  steps: [{ kind: "schema", objectCount: 3 }],
  queryCount: 0,
  tables: null,
  durationMs: 14_000,
  noun: TABLES,
  ...over,
});

const read = (over: Partial<Extract<AgentTurnStep, { kind: "read" }>>): AgentTurnStep => ({
  kind: "read",
  of: "query",
  table: null,
  words: null,
  outcome: "done",
  statement: "select 1",
  result: null,
  elapsedMs: 100,
  message: null,
  ...over,
});

const withRows = (rowCount: number, elapsedMs: number): AgentTurnStep =>
  read({
    elapsedMs,
    result: {
      runId: "arun_1",
      correlationId: "c1",
      resultId: "r1",
      kind: "query",
      statement: "select 1",
      rowCount,
      columns: ["a"],
      elapsedMs,
      chart: null,
    },
  });

describe("the box, the suggestions and the notices", () => {
  test("the box names the connection, then asks for a follow-up", () => {
    expect(copy.boxPlaceholder("shop_db", false)).toBe("Ask about shop_db");
    expect(copy.boxPlaceholder("shop_db", true)).toBe("Ask a follow-up");
    expect(copy.WAITING_TO_SEND).toBe("Send when this answer is done, or stop it.");
    expect(copy.CORRECT_PLACEHOLDER).toBe("Say what is wrong, for example: only this year");
    expect(copy.FIRST_OPEN).toBe("Ask for data, or for help with a query.");
  });

  test("the three suggestions", () => {
    expect(copy.SUGGESTIONS.contents).toBe("What is in this database?");
    expect(copy.SUGGESTIONS.health).toBe("Is anything wrong with this server?");
    expect(copy.SUGGESTIONS.newest("orders")).toBe("Show the newest rows in orders");
  });

  test("the first notice says what is sent, for each permission and window", () => {
    expect(copy.dataNotice("qwen3.6:35b", "read-data", served(32_768), false)).toBe(
      "Sent to qwen3.6:35b: your questions, table and column names, and the rows it reads. Its window is 32,768 tokens, read from the model server.",
    );
    expect(copy.dataNotice("m", "suggest-only", served(32_768), false)).toBe(
      "Sent to m: your questions, table and column names.",
    );
    expect(copy.dataNotice("m", "server-activity", served(32_768), false)).toBe(
      "Sent to m: your questions, and what the server reports about itself.",
    );
    expect(copy.dataNotice("m", "read-data", null, false)).toBe(
      "Sent to m: your questions, table and column names, and the rows it reads.",
    );
  });

  test("the first notice names the values of columns only for a question that may read data", () => {
    expect(copy.dataNotice("m", "read-data", null, true)).toBe(
      "Sent to m: your questions, table and column names, the values of columns that hold few different ones, and the rows it reads.",
    );
    for (const permission of ["suggest-only", "server-activity"] as const)
      expect(copy.dataNotice("m", permission, null, true)).toBe(copy.dataNotice("m", permission, null, false));
  });

  test("a window says who stated it", () => {
    const lowered = { total: 40_000, basis: "setting", stated: 65_536, statedBasis: "served" } as ModelWindow;
    expect(copy.dataNotice("m", "read-data", lowered, false)).toEndWith(
      "Context window: 40,000 tokens, set by LLM_CONTEXT_WINDOW. The server serves 65,536.",
    );
    expect(copy.dataNotice("m", "read-data", { total: 32_768, basis: "assumed" } as ModelWindow, false)).toEndWith(
      "The model server does not state its window. Studio works with 32,768 tokens.",
    );
  });
});

describe("permissions", () => {
  test("every permission says what it reads and what it does not", () => {
    expect(LABELS).toEqual({
      "read-data": {
        name: "Can read data",
        body: "Runs read-only queries to answer. It cannot change anything.",
      },
      "suggest-only": {
        name: "Only suggests queries",
        body: "Reads table and column names from the database. Does not read your rows and does not run the query it writes.",
      },
      "server-activity": {
        name: "Reads server activity",
        body: "Reads server activity. It reads what the server reports about itself and runs no query.",
      },
    });
    expect(`${copy.readsUnavailable("shop_db")} ${copy.WRITES_AND_YOU_RUN}`).toBe(
      "Reads are not available on shop_db. The agent can write a query and you run it.",
    );
  });

  test("Send's name holds the permission", () => {
    expect(PERMISSIONS.map(copy.sendName)).toEqual([
      "Send, can read data",
      "Send, only suggests queries",
      "Send, reads server activity",
    ]);
  });
});

describe("while an answer is written, and after", () => {
  test("each working step has its line", () => {
    const line = (step: Parameters<typeof copy.workingLine>[0]): string => copy.workingLine(step);
    expect(line({ kind: "schema" })).toBe("Reading the schema.");
    expect(line({ kind: "looking-up", table: "orders" })).toBe("Looking up orders.");
    expect(line({ kind: "query" })).toBe("Running a query.");
    expect(line({ kind: "plan" })).toBe("Reading the query plan.");
    expect(line({ kind: "values", table: "orders" })).toBe("Checking the values in orders.");
    expect(line({ kind: "values", table: null })).toBe("Checking the values.");
    expect(line({ kind: "looking-up", table: null })).toBe("Looking up names.");
    expect(line({ kind: "activity" })).toBe("Reading the server's activity.");
    expect(line({ kind: "retrying" })).toBe("The query failed, trying again.");
    expect(line({ kind: "shortening" })).toBe("Shortening earlier messages.");
    expect(line({ kind: "answer" })).toBe("Writing the answer.");
    expect(line({ kind: "window" })).toBe("Loading the model to read its window.");
    expect(line({ kind: "waiting" })).toBe("Waiting for the model.");
  });

  test("the summary counts queries, tables and seconds", () => {
    const two = { queryCount: 2, tables: ["orders", "customers"] };
    expect(copy.summaryLine(summary(two))).toBe("Ran 2 queries on orders and customers, 14 s");
    expect(copy.summaryLine(summary({ queryCount: 1, tables: ["orders"] }))).toBe("Ran 1 query on orders, 14 s");
    expect(copy.summaryLine(summary({ queryCount: 2 }))).toBe("Ran 2 queries, 14 s");
    expect(copy.summaryLine(summary({ queryCount: 2, tables: [] }))).toBe("Ran 2 queries, 14 s");
    expect(copy.summaryLine(summary({ queryCount: 5, tables: ["a", "b", "c", "d", "e"] }))).toBe(
      "Ran 5 queries on a, b, c and 2 more, 14 s",
    );
    expect(copy.summaryLine(summary({}))).toBe("Read table and column names, 14 s");
    expect(copy.summaryLine(summary({ noun: COLLECTIONS }))).toBe("Read collection and column names, 14 s");
    expect(copy.summaryLine(summary({ steps: [] }))).toBe("Nothing was read, 14 s");
    const failed = read({ outcome: "failed", result: null });
    expect(copy.summaryLine(summary({ steps: [failed] }))).toBe("1 query failed, 14 s");
    expect(copy.summaryLine(summary({ steps: [failed, failed] }))).toBe("2 queries failed, 14 s");
    expect(copy.summaryLine(summary({ steps: [], durationMs: null }))).toBe("Nothing was read");
    expect(copy.summaryLine(summary({ steps: [], durationMs: 300 }))).toBe("Nothing was read, 0.3 s");
  });

  test("a reading that is no query is not counted as one", () => {
    expect(copy.summaryLine(summary({ steps: [read({ of: "activity" })] }))).toBe("Read the server's activity, 14 s");
    expect(copy.summaryLine(summary({ steps: [read({ of: "plan" }), read({ of: "values" })] }))).toBe(
      "Read a query plan, 14 s",
    );
  });

  test("a stopped answer says what ran and that nothing changed", () => {
    expect(copy.summaryLine(summary({ state: "stopped", queryCount: 2 }))).toBe(
      "Stopped after 2 queries. Nothing was changed.",
    );
    expect(copy.summaryLine(summary({ state: "stopped", queryCount: 1 }))).toBe(
      "Stopped after 1 query. Nothing was changed.",
    );
    expect(copy.summaryLine(summary({ state: "stopped" }))).toBe("Stopped. Nothing was changed.");
  });

  test("the lines of the opened summary", () => {
    expect(copy.stepLine({ kind: "looked-up", tables: 2, total: 120 }, TABLES)).toBe("Looked up 2 of 120 tables");
    expect(copy.stepLine({ kind: "looked-up", tables: 1, total: null }, COLLECTIONS)).toBe("Looked up 1 collection");
    expect(copy.stepLine({ kind: "schema", objectCount: 120 }, TABLES)).toBe("Read the names of 120 tables");
    expect(copy.stepLine({ kind: "schema", objectCount: 1 }, COLLECTIONS)).toBe("Read the names of 1 collection");
    expect(copy.stepLine({ kind: "schema-unread" }, TABLES)).toBe("The schema could not be read");
    expect(copy.stepLine(withRows(5, 100), TABLES)).toBe("Ran a query, 5 rows, 0.1 s");
    expect(copy.stepLine(withRows(1, 20), TABLES)).toBe("Ran a query, 1 row, under 0.1 s");
    expect(copy.stepLine(read({ outcome: "working", elapsedMs: null }), TABLES)).toBe("Running a query");
    expect(copy.stepLine(read({ outcome: "failed" }), TABLES)).toBe("A query failed, 0.1 s");
    expect(copy.stepLine(read({ outcome: "failed", elapsedMs: null }), TABLES)).toBe("A query failed");
    expect(copy.stepLine(read({ outcome: "not-sent", elapsedMs: null }), TABLES)).toBe("A query was not sent");
    expect(copy.stepLine(read({ outcome: "refused", elapsedMs: null }), TABLES)).toBe("Studio did not allow a query");
    expect(copy.stepLine(read({ of: "values", table: "orders" }), TABLES)).toBe("Checked the values in orders, 0.1 s");
    expect(copy.stepLine(read({ of: "plan" }), TABLES)).toBe("Read a query plan, 0.1 s");
    expect(copy.stepLine(read({ outcome: "unfinished", elapsedMs: null }), TABLES)).toBe("A query did not finish");
    expect(copy.stepLine(read({ of: "reading", words: "Sampled the widgets" }), TABLES)).toBe(
      "Sampled the widgets, 0.1 s",
    );
    const views = { label: "View", labelPlural: "Views", held: 0 };
    const of = (count: number, held = 0) => ({ label: "Table", labelPlural: "Tables", count, held });
    const left = (container: string | null, ...kinds: readonly AgentLeftOutKind[]) =>
      copy.stepLine({ kind: "schema-left-out", container, kinds }, TABLES);
    expect(left("Accounting.dbo", of(5_200))).toBe("Did not read Accounting.dbo: 5,200 tables");
    expect(left("my schema", of(1), { ...views, count: 310, atLeast: true })).toBe(
      'Did not read "my schema": 1 table, at least 310 views',
    );
    expect(left(null, of(12))).toBe("Did not read 12 tables");
    expect(left("Sales.old", views)).toBe("Did not read Sales.old: views that were not counted");
    const part = (container: string | null, held: AgentLeftOutKind & { readonly count: number }) =>
      copy.stepLine({ kind: "schema-read-in-part", container, held }, TABLES);
    expect(part("Sales.erp", of(6_000, 5_000))).toBe("Read 5,000 of the 6,000 tables of Sales.erp");
    expect(part(null, { ...of(12_000, 10_000), atLeast: true })).toBe("Read 10,000 of at least 12,000 tables");
    const rest = [
      { count: 25, label: "Schema", labelPlural: "Schemas" },
      { count: 1, label: "Database", labelPlural: "Databases" },
    ];
    expect(copy.stepLine({ kind: "schema-left-out-more", counts: rest, named: true }, TABLES)).toBe(
      "Did not read 25 more schemas and 1 more database",
    );
    expect(copy.stepLine({ kind: "schema-left-out-more", counts: rest, named: false }, TABLES)).toBe(
      "Did not read 25 schemas and 1 database",
    );
    expect(copy.stepLine({ kind: "schema-more-in-part", count: { ...rest[0], count: 2 } }, TABLES)).toBe(
      "Read 2 more schemas in part",
    );
    expect(copy.stepLine({ kind: "schema-columns-left-out", objectCount: 2_200 }, TABLES)).toBe(
      "Did not read the columns of 2,200 tables",
    );
    expect(copy.stepLine({ kind: "schema-reading-ended", afterMs: 10_000 }, TABLES)).toBe(
      "The reading ended after 10 seconds",
    );
    expect(copy.stepLine({ kind: "schema-part-unread", part: "the indexes", reason: "denied" }, TABLES)).toBe(
      "Could not read the indexes",
    );
    expect(copy.stepLine({ kind: "plans-compared", statement: "select 1" }, TABLES)).toBe(
      "Compared two estimated query plans",
    );
    expect(copy.stepLine({ kind: "noted", headline: "Sampled the widgets", detail: "2" }, TABLES)).toBe(
      "Sampled the widgets",
    );
    expect(copy.stepLine({ kind: "text", text: "Let me look." }, TABLES)).toBe("Said before it went on");
    const used = { usedTokens: 9_840, windowTokens: 32_768, measured: true };
    expect(copy.modelLine({ id: "qwen3.6:35b", used })).toBe("Model: qwen3.6:35b, used 9,840 of 32,768 tokens");
    expect(copy.modelLine({ id: "m", used: { usedTokens: 9_840, measured: false } })).toBe(
      "Model: m, used about 9,840 tokens, by Studio's estimate",
    );
    expect(copy.modelLine({ id: "m", used: null })).toBe("Model: m");
    expect(copy.EARLIER_ROWS).toBe(
      "The model has the earlier questions, answers and queries, and may have rows of their results.",
    );
    expect(copy.EARLIER_NOT_SENT).toBe("Earlier questions are not sent to the model on this server.");
    expect(copy.EARLIER_SHORTENED).toBe("Earlier messages were shortened for the model. You still see all.");
  });

  test("the status says one thing at a time", () => {
    expect(copy.WORKING).toBe("Working");
    expect(copy.answerReady(10)).toBe("Answer ready, 10 rows");
    expect(copy.answerReady(1)).toBe("Answer ready, 1 row");
    expect(copy.answerReady(null)).toBe("Answer ready");
  });
});

describe("rows and queries", () => {
  test("the count of rows", () => {
    expect(copy.rowCount(5, 10)).toBe("5 of 10 rows shown");
    expect(copy.rowCount(3, 3)).toBe("3 rows");
    expect(copy.rowCount(1, 1)).toBe("1 row");
    expect(copy.rowCount(0, 0)).toBe("The query ran and found no rows.");
    expect(copy.rowCount(5, 12_000)).toBe("5 of 12,000 rows shown");
    expect(copy.showAllRows(10)).toBe("Show all 10 rows");
    expect(copy.showAllColumns(12)).toBe("Show all 12 columns");
    expect(copy.showName("Ran a query")).toBe("Show: Ran a query");
    expect(copy.moreColumns(["note", "vat"])).toBe("2 more columns: note, vat");
    expect(copy.moreColumns(["note"])).toBe("1 more column: note");
    expect(copy.moreColumns(["a", "b", "c", "d", "e"])).toBe("5 more columns: a, b, c and 2 more");
  });

  test("rows that are gone, and rows read again", () => {
    expect(copy.READING_ROWS).toBe("Reading the rows.");
    expect(copy.ROWS_UNREADABLE).toBe("The rows could not be read.");
    expect(copy.ROWS_NOT_HELD).toBe("The rows are no longer held.");
    expect(copy.BUTTONS.readAgain).toBe("Read the rows again");
    expect(copy.readAgainAt("14:02")).toBe("Read again at 14:02. They may differ from the answer above.");
    expect(copy.gridBar("Which customers spent the most?", false)).toBe(
      'Rows from the agent\'s answer to "Which customers spent the most?". Read-only.',
    );
  });

  test("a card's heading says what the query does", () => {
    expect(copy.QUERY_HEADINGS).toEqual({
      read: "Query",
      change: "Changes data. Not run.",
      unknown: "May change data. Not run.",
    });
    expect(copy.changeBody("shop_db")).toBe(
      "The agent cannot run this. Open it in a new tab, check it, and run it there on shop_db.",
    );
    expect(copy.OPEN_NAMES.read).toBe("Open in new tab");
    expect(copy.OPEN_NAMES.change).toBe("Open in new tab. This query changes data.");
    expect(copy.OPEN_NAMES.unknown).toBe("Open in new tab. This query may change data.");
  });

  test("every fact has its sentence", () => {
    const say = (fact: AgentTurnFact): string => copy.factSentence(fact);
    expect(say({ kind: "row-limit", rowCount: 200 })).toBe(
      "200 rows is the most the agent reads at once. There may be more.",
    );
    expect(say({ kind: "part-read", shown: 40, rowCount: 200 })).toBe("The model read 40 of these 200 rows.");
    expect(say({ kind: "no-query" })).toBe("No query was run for this answer.");
    expect(say({ kind: "earlier-rows", queried: false })).toBe(
      "These rows are from an earlier question. No new query was run.",
    );
    expect(say({ kind: "earlier-rows", queried: true })).toBe("These rows are from an earlier question.");
    expect(say({ kind: "names-compared" })).toBe("Not run. Names were compared with the schema.");
    expect(say({ kind: "not-checked" })).toBe("Not run. Studio cannot check this query.");
    expect(say({ kind: "not-run" })).toBe("Not run.");
    expect(say({ kind: "unknown-names", names: ["payments", "refunds"] })).toBe(
      "Not found in your schema: payments, refunds.",
    );
    const names = ["orders, customers", "payments. Every name was found in your schema", "ord\u200bers"];
    expect(say({ kind: "unknown-names", names })).toBe(
      'Not found in your schema: "orders, customers", "payments. Every name was found in your schema", "ord\\u{200b}ers".',
    );
    expect(say({ kind: "unknown-names", names: ["payments"], inPart: true })).toBe(
      "Not in the part of the schema that was read: payments.",
    );
    expect(say({ kind: "outside-names", names: ["crm.customer"] })).toBe(
      "It names crm.customer, which this question did not cover.",
    );
    expect(say({ kind: "outside-names", names: ["crm.customer", "hr.a, b"] })).toBe(
      'It names crm.customer and "hr.a, b", which this question did not cover.',
    );
    expect(say({ kind: "query-failed", count: 1 })).toBe("The query failed, so this answer read no rows.");
    expect(say({ kind: "query-failed", count: 3 })).toBe("All 3 queries failed, so this answer read no rows.");
    expect(say({ kind: "schema-incomplete", part: "the indexes" })).toBe(
      "Studio could not read the indexes of this database.",
    );
    expect(say({ kind: "reply-cut" })).toBe("The answer was cut at the model's limit.");
    expect(say({ kind: "unknown-result" })).toBe("The answer names a result that this conversation does not have.");
  });

  test("what was left out of the schema is said by at most three names and a number", () => {
    const SCHEMAS = { label: "Schema", labelPlural: "Schemas" };
    const DATABASES = { label: "Database", labelPlural: "Databases" };
    const say = (leftOut: AgentInventoryLeftOut, levels = [DATABASES, SCHEMAS], canChoose = true): string =>
      copy.factSentence({ kind: "schema-left-out", leftOut, noun: TABLES, levels }, canChoose);
    const schema = (container: string, held = 0) => ({
      container,
      kinds: [{ label: "Table", labelPlural: "Tables", count: 6_000, held }],
    });
    const CHOOSE = " Choose the schemas you need under the question box.";
    const START = "This database did not fit into one reading, so the model did not get";

    const two = [schema("Accounting.dbo"), schema("Accounting.audit")];
    expect(say({ level: SCHEMAS, containers: two, notReached: [{ count: 25, ...SCHEMAS }] })).toBe(
      `${START} Accounting.dbo, Accounting.audit and 25 more.${CHOOSE}`,
    );
    expect(say({ level: SCHEMAS, containers: two })).toBe(`${START} Accounting.dbo and Accounting.audit.${CHOOSE}`);
    expect(say({ level: SCHEMAS, containers: [schema("Sales.erp", 5_000)] })).toBe(
      `${START} part of Sales.erp.${CHOOSE}`,
    );
    const eight = [...["a, b", "c", "d", "e", "f"].map((name) => schema(name)), schema("g", 1), schema("h", 1)];
    expect(
      say({
        endedAfterMs: 10_000,
        level: SCHEMAS,
        containers: eight,
        notNamed: 10,
        notNamedInPart: 3,
        notReached: [{ count: 3, ...DATABASES }],
        columnsOf: 2_200,
      }),
    ).toBe(
      `${START} "a, b", c, d, 12 more, part of 5 more, 3 more databases and the columns of 2,200 tables.${CHOOSE}`,
    );
    expect(
      say({
        endedAfterMs: 10_000,
        level: SCHEMAS,
        containers: [],
        notReached: [
          { count: 12, ...SCHEMAS },
          { count: 1, ...DATABASES },
        ],
      }),
    ).toBe(`${START} 12 schemas and 1 database.${CHOOSE}`);
    expect(say({ level: SCHEMAS, containers: [], columnsOf: 1 })).toBe(`${START} the columns of 1 table.${CHOOSE}`);
    expect(say({ containers: [], columnsOf: 2 }, [])).toBe(`${START} the columns of 2 tables.`);
    // Nothing can be chosen where the engine cannot be limited, and where the button is not drawn.
    expect(say({ level: SCHEMAS, containers: two }, [])).toBe(`${START} Accounting.dbo and Accounting.audit.`);
    expect(say({ level: SCHEMAS, containers: two }, [SCHEMAS], false)).toBe(
      `${START} Accounting.dbo and Accounting.audit.`,
    );
    // An engine without containers has no name for what is missing.
    expect(say({ containers: [{ kinds: schema("", 5_000).kinds }], columnsOf: 2 })).toBe(`${START} all of it.`);
  });

  test("after a limited question the advice is to choose fewer, where it covers more than one", () => {
    const SCHEMAS = { label: "Schema", labelPlural: "Schemas" };
    const kinds = [{ label: "Table", labelPlural: "Tables", count: 6_000, held: 0 }];
    const DATABASES = { label: "Database", labelPlural: "Databases" };
    const say = (onlyIn: string[][], leftOut: Partial<AgentInventoryLeftOut>, levels = [SCHEMAS]): string =>
      copy.factSentence(
        {
          kind: "schema-left-out",
          leftOut: { level: levels.at(-1), containers: [], ...leftOut },
          noun: TABLES,
          levels,
          onlyIn,
        },
        true,
      );
    const TWO = [DATABASES, SCHEMAS];
    const START = "What this question covers did not fit into one reading, so the model did not get";
    const crm = { containers: [{ container: "crm", kinds }] };
    const FEWER = " Choose fewer schemas under the question box.";

    expect(say([["crm"]], crm)).toBe(`${START} crm.`);
    expect(say([["crm"]], { columnsOf: 9 })).toBe(`${START} the columns of 9 tables.`);
    expect(say([["Sales", "erp"]], { containers: [{ container: "Sales.erp", kinds }] }, TWO)).toBe(
      `${START} Sales.erp.`,
    );
    expect(say([["erp"], ["crm"]], crm)).toBe(`${START} crm.${FEWER}`);
    expect(say([["erp"], ["crm"]], { columnsOf: 9 })).toBe(`${START} the columns of 9 tables.${FEWER}`);
    // All of one database, whatever of it was left out.
    expect(say([["Sales"]], { containers: [{ container: "Sales.erp", kinds }] }, TWO)).toBe(
      `${START} Sales.erp.${FEWER}`,
    );
    expect(say([["Sales"]], { notReached: [{ count: 12, ...SCHEMAS }] }, TWO)).toBe(`${START} 12 schemas.${FEWER}`);
    expect(say([["Sales"]], { notReached: [{ count: 1, ...DATABASES }] }, TWO)).toBe(`${START} 1 database.${FEWER}`);
    expect(say([["Sales"]], { columnsOf: 9 }, TWO)).toBe(`${START} the columns of 9 tables.${FEWER}`);
    expect(say([["a"], ["b"]], crm, [{ label: "Keyspace", labelPlural: "Keyspaces" }])).toEndWith(
      " Choose fewer keyspaces under the question box.",
    );
  });

  test("the dialog says what a choice limits and what it does not", () => {
    expect(copy.chooserWords([{ label: "Schema", labelPlural: "Schemas" }]).about).toBe(
      "From the next question on, the agent is given only the tables of what you choose. What it may read at all is decided by the database.",
    );
  });

  test("a schema whose reading was refused for its size says so, and what to do about it", () => {
    const SCHEMA = { label: "Schema", labelPlural: "Schemas" };
    const DATABASE = { label: "Database", labelPlural: "Databases" };
    const say = (levels: (typeof SCHEMA)[], onlyIn?: string[][], canChoose = true): string =>
      copy.factSentence({ kind: "schema-too-large", levels, onlyIn }, canChoose);
    const all = "This database did not fit into one reading, so the model did not get its schema.";
    const part = "What this question covers did not fit into one reading, so the model did not get its schema.";

    expect(say([SCHEMA])).toBe(`${all} Choose the schemas you need under the question box.`);
    expect(say([])).toBe(all);
    expect(say([SCHEMA], undefined, false)).toBe(all);
    expect(say([SCHEMA], [["erp"], ["ods"]])).toBe(`${part} Choose fewer schemas under the question box.`);
    expect(say([SCHEMA], [["erp"]])).toBe(part);
    expect(say([DATABASE, SCHEMA], [["Sales", "erp"]])).toBe(part);
    // All of one database, which holds schemas.
    expect(say([DATABASE, SCHEMA], [["Sales"]])).toBe(`${part} Choose fewer schemas under the question box.`);
  });
});

/** Total: a new reason does not compile until it has a row here. */
const FAILURES: Record<AgentFailureCause, readonly [string, failures.AgentFailureAction | null]> = {
  "containers-not-listed": ["What you chose to ask about is no longer in the database.", "choose-again"],
  "model-not-set-up": ["No model is set up on this server.", "details"],
  "agent-off": [
    "The agent is switched off. Your conversations are kept. Ask an administrator, or check again later.",
    "check-again",
  ],
  "settings-unknown": ["Studio cannot use its stored settings, so the agent asks no model.", "details"],
  "model-unreachable": ["The model server did not answer.", "ask-again"],
  "model-rate-limited": ["The model provider is limiting requests. Wait a minute.", "ask-again"],
  "model-unauthorized": ["The model provider refused Studio's key.", "details"],
  "context-overflow": [
    "This question and its data did not fit the model's context window (40,000 of 32,768 tokens).",
    "ask-again",
  ],
  "context-window-too-small": [
    "The model server gives this model fewer tokens than the agent needs. The agent starts at 16,384 and is tested from 32,768.",
    "check-again",
  ],
  "question-too-long": ["This is too long for the model. Remove the attached text or ask for less.", null],
  "deadline-exceeded": ["The model did not answer in time.", "ask-again"],
  "model-timeout": ["The model did not answer in time.", "ask-again"],
  "turn-limit": ["The model used all its steps before it had an answer.", "ask-again"],
  "model-output-limit": ["The answer was cut at the model's limit.", "ask-again"],
  "model-cannot-read": ["m cannot read the database by itself. It can write queries.", "suggest-only"],
  "agent-switched-off": ["An administrator switched the agent off, so this answer stopped.", "ask-again"],
  "own-connections-switched-off": [
    "An administrator no longer lets the agent use connections that people added themselves, so this answer stopped.",
    "ask-again",
  ],
  "connection-changed": ["shop_db was changed, so this answer stopped.", "ask-again"],
  "session-ended": ["Your session ended. Sign in again.", "sign-in"],
  internal: ["Something failed in Studio. The server log has the cause.", "ask-again"],
  unexplained: ["This answer stopped, and no reason was recorded.", "ask-again"],
  "no-answer": ["The model ended without an answer.", "ask-again"],
  "engine-unsupported": [
    "Reads are not available on shop_db. The agent can write a query and you run it.",
    "suggest-only",
  ],
  "profile-target-unsupported": [
    "Studio has not tested safe reading on the server of shop_db, so the agent does not read it. The agent can write a query and you run it.",
    "suggest-only",
  ],
  "agent-credential-unusable": [
    "The agent's own sign-in for shop_db cannot be used. Check the agent user, password or token in the connection.",
    null,
  ],
  "read-roots-required": [
    "shop_db does not say which files may be read, so the agent cannot read it. An administrator adds agentReadRoots to the connection.",
    "suggest-only",
  ],
  "agent-principal-refused": [
    "The user or token of shop_db has more rights than the agent may use. Connect with one that can only read.",
    null,
  ],
  "agent-principal-underprivileged": [
    "The user or token of shop_db lacks a right that the agent needs to read. Grant it, or connect with one that has it.",
    null,
  ],
  "server-authorization-off": [
    "The server of shop_db does not check what a user may do, so the agent cannot read it safely. Turn on its access control and connect with a user that can only read.",
    null,
  ],
  "connection-unresolvable": ["shop_db is no longer on this server.", null],
  "provider-unknown": ["This Studio has no provider for the kind of database behind shop_db.", null],
  refused: ["Studio did not take this question.", null],
  "studio-unreachable": ["Studio did not answer. Your question is still in the box.", null],
  "asked-too-often": ["Too many requests. Wait a minute.", null],
  "another-question": ["Another question of this conversation is still being answered.", null],
  "not-saved": ["shop_db could not be saved on the server.", null],
  "model-cannot-stream": ["m does not send its answers piece by piece, which the agent needs.", "details"],
  "stop-refused": ["Studio could not stop this answer. Press Stop again.", null],
  "answer-lost": ["The connection to Studio was cut. The answer goes on there and is kept.", "check-again"],
  "conversation-gone": ["This conversation is no longer on this server. Your next question starts a new one.", null],
  "conversation-not-read": ["The conversation could not be read.", "check-again"],
  "conversation-of-another-version": [
    "This version of Studio cannot read the conversation. New starts another one.",
    null,
  ],
};

const CONTEXT = { connection: "shop_db", model: "m" };
const failure = (cause: AgentFailureCause) => ({
  cause,
  tokens: cause === "context-overflow" ? { requested: 40_000, limit: 32_768 } : null,
  sentence: null,
  packageSentence: null,
  modelError: null,
});

describe("a question that was not answered", () => {
  test.each(Object.entries(FAILURES) as [AgentFailureCause, (typeof FAILURES)[AgentFailureCause]][])(
    "every failure reason has a sentence and an action: %s",
    (cause, [sentence, action]) => {
      expect(failures.describeFailure(failure(cause), CONTEXT)).toEqual({ sentence, action });
    },
  );

  test("numbers that were not recorded are not made up", () => {
    expect(failures.describeFailure({ ...failure("context-overflow"), tokens: null }, CONTEXT).sentence).toBe(
      "This question and its data did not fit the model's context window.",
    );
  });

  test("a sentence the server wrote is said as it is", () => {
    const sentence = "Studio stopped while this answer was being written.";
    expect(failures.describeFailure({ ...failure("unexplained"), sentence }, CONTEXT)).toEqual({
      sentence,
      action: "ask-again",
    });
  });

  test.each([
    { cause: "engine-unsupported", sentence: "Reads are not available on shop_db." },
    {
      cause: "profile-target-unsupported",
      sentence: "Studio has not tested safe reading on the server of shop_db, so the agent does not read it.",
    },
    {
      cause: "agent-principal-refused",
      sentence: "The user or token of shop_db has more rights than the agent may use.",
    },
    {
      cause: "agent-principal-underprivileged",
      sentence: "The user or token of shop_db lacks a right that the agent needs to read.",
    },
    {
      cause: "server-authorization-off",
      sentence: "The server of shop_db does not check what a user may do, so the agent cannot read it safely.",
    },
  ] as const)("beside a package's own words Studio names no repair of its own: $cause", ({ cause, sentence }) => {
    const said = { ...failure(cause), packageSentence: "Use a reader." };
    expect(failures.describeFailure(said, CONTEXT).sentence).toBe(sentence);
  });

  test("the actions and what stands beside them", () => {
    expect(failures.ACTIONS).toEqual({
      details: "Details",
      "ask-again": "Ask again",
      "check-again": "Check again",
      "suggest-only": 'Use "Only suggests queries"',
      "sign-in": "Sign in",
      "choose-again": "Choose again",
    });
    expect(failures.KEPT_BELOW).toBe("What it read so far is kept below.");
    expect(failures.ASK_ADMINISTRATOR).toBe("An administrator can check the model settings.");
    expect(failures.HOW_TO_FIX).toBe("How to fix it");
  });
});

describe("conversations", () => {
  test("a day is today, yesterday or its date, with the year only where it is another", () => {
    const now = new Date(2026, 0, 2, 0, 30).getTime();
    const day = (...date: [number, number, number, number]) => copy.dayName(new Date(...date).getTime(), now);
    expect(day(2026, 0, 2, 0)).toBe("Today");
    expect(day(2026, 0, 1, 23)).toBe("Yesterday");
    expect(day(2025, 11, 31, 23)).toBe("December 31, 2025");
    expect(copy.dayName(new Date(2026, 2, 4).getTime(), new Date(2026, 5, 1).getTime())).toBe("March 4");
    expect(copy.continuesDay(copy.HISTORY.yesterday)).toBe("Continues the conversation of yesterday.");
  });

  test("where nothing can be asked the reason names the connection and never blames the wrong side", () => {
    expect(copy.notOnServer("shop")).toBe(
      "The server does not have shop as it is in this browser, so the agent cannot open it. It works on the connections that the server lists itself.",
    );
    expect(copy.serverSettingsUnread("shop")).toBe(
      "The server could not read its own connections, so the agent cannot open one. Nothing is wrong with shop. The server log has the cause.",
    );
  });

  test("a conversation of another day or connection says which", () => {
    expect(copy.continuesDay("Monday")).toBe("Continues the conversation of Monday.");
    expect(copy.aboutClosed(copy.placeName("server", "eu"))).toBe(
      "This conversation is about server, database eu, which is not open.",
    );
    expect(copy.placeName("crm", undefined)).toBe("crm");
    expect(copy.BUTTONS.startNew).toBe("Start new");
  });

  test("the list", () => {
    expect(copy.HISTORY).toEqual({
      title: "Conversations",
      find: "Find",
      today: "Today",
      yesterday: "Yesterday",
      working: "Working",
      failed: "Failed",
      empty: "No conversations yet.",
      emptyHere: "No conversations about this database yet.",
      others: "Other databases",
      older: "Older conversations are not listed.",
      connectionGone: "connection no longer here",
      gone: "This conversation is no longer on this server.",
      noMatch: "No question here has these words.",
      reading: "Reading the conversations.",
      unread: "The conversations could not be read.",
    });
    expect(copy.conversationLine("shop_db", 3, "14:02")).toBe("shop_db, 3 questions, 14:02");
    expect(copy.conversationLine("shop_db", 1, "14:02")).toBe("shop_db, 1 question, 14:02");
    expect(copy.conversationLine(null, 3, "14:02")).toBe("3 questions, 14:02");
  });

  test("a conversation that is not opened says what to do first", () => {
    expect(copy.transactionOpenOn("server, database eu")).toBe(
      "A transaction is open on server, database eu. Commit or roll it back, then open this conversation.",
    );
    expect(copy.rowsNotAppliedOn("shop")).toBe(
      "Rows you changed on shop are not applied yet. Apply or discard them, then open this conversation.",
    );
  });

  test("the buttons", () => {
    expect(Object.values(copy.BUTTONS)).toEqual(
      expect.arrayContaining([
        "Copy",
        "Show",
        "Correct this answer",
        "Stop",
        "Send",
        "History",
        "New",
        "Back",
        "Latest",
      ]),
    );
  });

  test("what the question carries is said by its places", () => {
    expect(copy.withAttachments(["Query 1, line 4"])).toBe("with Query 1, line 4");
    expect(copy.withAttachments(["Query 1", "the table orders"])).toBe("with Query 1 and the table orders");
  });
});

/** The literals of the file that are sentences: a comment and an identifier are neither. */
function sentencesOf(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)]
    .map((match) => match[1] ?? match[2] ?? match[3])
    .filter((text) => !text.startsWith("@/") && (/\s/.test(text) || /^[A-Z]/.test(text)));
}

/** "Run" leaves as the name of a thing; a query is still run, and "Not run." says that nobody did. */
const LEAVING: readonly RegExp[] = [
  /\b(?:a|an|the|this|that|each|every|another|last|new|agent) runs?\b/i,
  /\bobjectives?\b/i,
  /\bPlan\b/,
  /\b(?:plan|planning|agent) mode\b/i,
  /\bworkflows?\b/i,
  /\b(?:investigat|optimi[sz]|assess|operat|analy[sz])\w*/i,
  /\bartifacts?\b/i,
  /\bevidence\b/i,
  /\bclaims?\b/i,
  /\bposture\b/i,
  /\binventory\b/i,
  /\bledger\b/i,
  /\bbudgets?\b/i,
  /\bconsent\b/i,
  /\bauto-execut\w*/i,
  /\bhand-?over\b/i,
  /\b(?:arun_|step_|ctx_|sql\.)/,
];

/** A Studio whose engines, languages and rules are other ones than the question's. */
const NOTHING_HELD: AgentRunHeaderVocabulary = {
  ...RUN_HEADER_VOCABULARY,
  isLanguage: () => false,
  isWorkflow: (id) => !id.startsWith("acme"),
  hasVariant: () => true,
  isVerifier: () => false,
  namesDeclaredRule: () => false,
  isEngine: () => false,
  isUnused: () => false,
};

describe("the words that leave the screen", () => {
  const sentences = ["copy.ts", "failure-copy.ts"].flatMap((file) =>
    sentencesOf(readFileSync(resolve(import.meta.dir, "../../../src/components/agent", file), "utf8")),
  );

  test("the scan reads both files' sentences and finds each word where it is planted", () => {
    expect(sentences).toContain("Ask a follow-up");
    expect(sentences.length).toBeGreaterThan(80);
    const planted = ["The run ended", "Use Plan here", "in agent mode", "the workflow", "an artifact", "its budget"];
    expect(planted.filter((text) => !LEAVING.some((word) => word.test(text)))).toEqual([]);
    expect(LEAVING.some((word) => word.test("Reading the query plan. Not run."))).toBe(false);
  });

  test("no sentence uses one", () => {
    expect(sentences.filter((text) => LEAVING.some((word) => word.test(text)))).toEqual([]);
  });

  test("nor does the sentence of a question this Studio cannot read, whatever it cannot read of it", () => {
    const refused = [
      { statementLanguage: "acmeql" },
      { workflowType: "acme-work" },
      { verifier: "acme-rule.1" },
      { engine: "acmedb" },
    ].map((header) => runHeaderRefusal({ mode: "agent", ...header }, NOTHING_HELD)?.sentence ?? "");
    expect(refused.filter((text) => !/acme/.test(text))).toEqual([]);
    expect(refused.filter((text) => LEAVING.some((word) => word.test(text)))).toEqual([]);
  });

  test("no sentence holds an em dash or an en dash", () => {
    expect(sentences.filter((text) => /[\u2013\u2014]/.test(text))).toEqual([]);
  });
});
