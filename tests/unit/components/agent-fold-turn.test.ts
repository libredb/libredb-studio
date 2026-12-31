/**
 * What the panel makes of a question's recorded entries (#3891): the same turn live, after a reload and for a question
 * an earlier release answered.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describeFailure } from "@/components/agent/failure-copy";
import type { ContainerChoice } from "@/components/agent/chosen-containers";
import { foldTurn, type TurnReading } from "@/components/agent/fold-turn";
import { parseLedgerLine } from "@/components/agent/timeline";
import { isNoteLine, servedEntries, type TurnEntry } from "@/components/agent/turn-notes";
import type { AgentConversationTurn } from "@/lib/agent/conversations";
import { PLAN_NO_STATEMENT_MARKER } from "@/lib/agent/plan-draft";
import { INTERRUPTED_ANSWER } from "@/lib/agent/run-state";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import { readStatementTables } from "@/lib/agent/statement-tables";
import { streamedLedgerEntry } from "@/lib/agent/streamed-entry";
import type { AgentPermission, AgentRunEvent } from "@/lib/agent/types";
import type { ClientAgentReadingWords } from "@/lib/catalog/client-catalog";

const RUN = "arun_1";
const ASKED = 1_000;

/** Events are written here as the ledger holds them, so a field of a later or an earlier release can stand in one. */
type Written = { readonly kind: string; readonly atMs?: number } & Readonly<Record<string, unknown>>;
const event = (written: Written): TurnEntry =>
  ({ kind: "event", event: { atMs: ASKED + 500, ...written } }) as unknown as TurnEntry;

/** A note beside the ledger, whose time is that of the entries around it or the one given. */
const note = (written: Written): TurnEntry => ({ atMs: ASKED + 501, ...written }) as unknown as TurnEntry;

const driver = event({ kind: "driver-resolved", modelId: "qwen3.6:35b", provider: "ollama", tuning: {} });
const captured = event({
  kind: "context-captured",
  fingerprint: "ctx",
  tableCount: 8,
  noun: { singular: "table", plural: "tables" },
});

const artifact = (id: string, rowCount: number, over: Record<string, unknown> = {}) => ({
  correlationId: id,
  runId: RUN,
  operationId: "sql.query.read",
  summary: { rowCount, columnNames: ["name", "total"], elapsedMs: 100 },
  ...over,
});

const invoked = (id: string, tool = "run_read_query"): TurnEntry => event({ kind: "tool-invoked", stepId: id, tool });
const drafted = (id: string, sql: string): TurnEntry =>
  event({ kind: "statement-drafted", stepId: id, sql, rationale: "because" });
const completed = (id: string, rowCount: number, over: Record<string, unknown> = {}): TurnEntry =>
  event({ kind: "tool-completed", stepId: id, artifact: artifact(id, rowCount), ...over });
const refused = (id: string, refusal: Record<string, unknown>): TurnEntry =>
  event({ kind: "tool-refused", stepId: id, refusal });

/** A query the model wrote, sent, and what came back. */
const query = (id: string, sql: string, rowCount: number, over: Record<string, unknown> = {}): TurnEntry[] => [
  drafted(id, sql),
  invoked(id),
  completed(id, rowCount, over),
];
const activity = (id: string, rowCount = 3): TurnEntry[] => [
  invoked(id, "inspect_operations"),
  completed(id, rowCount),
];
const report = (...claims: readonly (readonly [string, string])[]): TurnEntry =>
  event({
    kind: "report-composed",
    claims: claims.map(([claim, correlationId]) => ({ claim, evidence: [{ source: "artifact", correlationId }] })),
  });
const finished = (over: Record<string, unknown> = {}): TurnEntry =>
  event({
    kind: "run-finished",
    atMs: ASKED + 14_000,
    status: "succeeded",
    stopReason: "report-composed",
    goalVerdict: { outcome: "answered", verifier: "v" },
    ...over,
  });
const failed = (reason: string, over: Record<string, unknown> = {}): TurnEntry =>
  event({ kind: "run-finished", atMs: ASKED + 14_000, status: "failed", reason, ...over });
const lookedUp = (tables: readonly string[]): TurnEntry =>
  note({ kind: "schema-looked-up", tool: "describe_tables", tables, found: 9 });
const saidBefore = (text: string): TurnEntry => note({ kind: "text-before-call", text });
const shortened = note({ kind: "request-shortened", results: 2, steps: 0 });
const says = (turn: number, text: string): TurnEntry => ({ kind: "answer-text", turn, text });
const saidNoAnswer = (turn: number): TurnEntry => ({ kind: "answer-text-end", turn, final: false });

/** A question as the server serves it with its conversation. */
const foldConversationTurn = (turn: AgentConversationTurn, reading: TurnReading = {}) =>
  foldTurn({ ...turn, entries: servedEntries(turn) }, reading);

const fold = (
  entries: readonly TurnEntry[],
  over: {
    permission?: AgentPermission | null;
    state?: "working" | "failed" | "stopped";
    stateReason?: string;
    containers?: ContainerChoice;
  } = {},
  reading: TurnReading = { tablesOf: readStatementTables },
) =>
  foldTurn(
    { runId: RUN, question: "Who?", attachments: [], permission: "read-data", askedAtMs: ASKED, entries, ...over },
    reading,
  );

describe("a question that is being answered", () => {
  test("each entry says what the agent does now", () => {
    const now = (...entries: TurnEntry[]) => fold(entries).working;
    expect(now()).toEqual({ kind: "window" });
    expect(now(driver)).toEqual({ kind: "schema" });
    expect(now(driver, captured)).toEqual({ kind: "waiting" });
    expect(now(driver, captured, invoked("a"))).toEqual({ kind: "query" });
    expect(now(driver, captured, invoked("a", "inspect_plan"))).toEqual({ kind: "plan" });
    expect(now(driver, captured, invoked("a", "profile_table"))).toEqual({ kind: "values", table: null });
    expect(now(driver, captured, invoked("a", "inspect_operations"))).toEqual({ kind: "activity" });
    expect(now(driver, captured, invoked("a", "inspect_schema"))).toEqual({ kind: "schema" });
    expect(now(driver, captured, invoked("a", "some_package_reading"))).toEqual({ kind: "activity" });
    expect(now(driver, captured, ...query("a", "select 1", 1))).toEqual({ kind: "waiting" });
    expect(now(driver, captured, says(1, "Emma"))).toEqual({ kind: "answer" });
    expect(now(driver, captured, lookedUp(["orders"]))).toEqual({ kind: "looking-up", table: "orders" });
    expect(now(driver, captured, lookedUp(["orders", "items"]))).toEqual({ kind: "looking-up", table: null });
    expect(now(driver, captured, ...query("a", "select 1", 1), shortened)).toEqual({ kind: "shortening" });
    expect(now(driver, captured, says(1, "Let me look."), saidNoAnswer(1))).toEqual({ kind: "waiting" });
    expect(now(driver, captured, event({ kind: "run-resumed" }))).toEqual({ kind: "window" });
  });

  test("a query the database refused is tried again, one that was never sent is not said to have failed", () => {
    const wrong = { class: "database-error", statementFingerprint: "f", message: "no such column: totl" };
    expect(fold([driver, captured, invoked("a"), refused("a", wrong)]).working).toEqual({ kind: "retrying" });
    expect(fold([driver, captured, invoked("a"), refused("a", { ...wrong, sent: false })]).working).toEqual({
      kind: "waiting",
    });
  });

  test("text comes into the answer's place, and moves into the fold when a tool was called after it", () => {
    const writing = [driver, captured, says(1, "Let me "), says(1, "look.")];
    expect(fold(writing)).toMatchObject({ state: "working", text: "Let me look.", steps: [{ kind: "schema" }] });
    const called = fold([
      ...writing,
      saidNoAnswer(1),
      saidBefore("Let me look."),
      drafted("a", "select 1"),
      event({ kind: "tool-invoked", stepId: "a", tool: "run_read_query", atMs: ASKED + 502 }),
      completed("a", 1, { atMs: ASKED + 503 }),
      says(2, "Emma."),
    ]);
    expect(called.text).toBe("Emma.");
    expect(called.steps.map((step) => step.kind)).toEqual(["schema", "text", "read"]);
    expect(called.steps[1]).toEqual({ kind: "text", text: "Let me look." });
  });

  test("a text that was no answer and stands before no call is not kept, as after a reload", () => {
    const turn = fold([driver, captured, says(1, "Emma"), saidNoAnswer(1), says(2, "Emma.")]);
    expect(turn).toMatchObject({ text: "Emma.", steps: [{ kind: "schema" }] });
  });

  test("a look into the schema is a step, counted against the schema that was read", () => {
    expect(fold([driver, captured, lookedUp(["orders", "items"])]).steps[1]).toEqual({
      kind: "looked-up",
      tables: 2,
      total: 8,
    });
    expect(fold([driver, lookedUp(["orders"])]).steps).toEqual([{ kind: "looked-up", tables: 1, total: null }]);
  });

  test("no result is opened, no fact is said and no failure is shown before the end", () => {
    const turn = fold([driver, captured, ...query("a", "select 1", 200, { rowsShown: 20 })]);
    expect(turn).toMatchObject({ state: "working", opened: null, facts: [], failure: null, durationMs: null });
    expect(turn.lastNewsAtMs).toBe(ASKED + 500);
    expect(fold([]).lastNewsAtMs).toBe(ASKED);
  });

  test("a stop that was asked for stands, whatever the server said before", () => {
    const entries = [driver, captured, ...query("a", "select 1", 1), { kind: "cancellation-requested", atMs: 1_600 }];
    expect(fold(entries as TurnEntry[], { state: "working" })).toMatchObject({ state: "stopped", working: null });
  });

  test("a paused run is not an answered one", () => {
    expect(fold([driver, captured, event({ kind: "run-paused" })])).toMatchObject({
      state: "stopped",
      working: null,
      failure: null,
    });
  });
});

describe("a question that was answered", () => {
  const asked = [
    driver,
    captured,
    ...query("a", "select * from orders", 0),
    ...query("b", "select * from customers c join orders o on 1=1", 10),
  ];

  test("a report's claims are the text, with the results they name", () => {
    const turn = fold([...asked, report(["Emma spent the most.", "b"], ["Nobody else came close.", "a"]), finished()]);
    expect(turn).toMatchObject({
      state: "answered",
      text: "Emma spent the most.\n\nNobody else came close.",
      opened: {
        correlationId: "b",
        runId: RUN,
        rowCount: 10,
        kind: "query",
        columns: ["name", "total"],
        elapsedMs: 100,
      },
      queryCount: 2,
      durationMs: 14_000,
      working: null,
      failure: null,
      model: { id: "qwen3.6:35b", used: null },
      facts: [],
    });
    expect(turn.opened?.statement).toBe("select * from customers c join orders o on 1=1");
    expect(turn.tables).toEqual(["orders", "customers"]);
  });

  test("where the answer names no result, the last read that returned rows is opened, then the last read", () => {
    const answered = finished({ answerText: "Done." });
    expect(fold([...asked, ...query("c", "select 1", 0), answered]).opened?.correlationId).toBe("b");
    expect(
      fold([driver, captured, ...query("a", "select 1", 0), ...query("c", "select 2", 0), answered]).opened
        ?.correlationId,
    ).toBe("c");
    expect(fold([driver, captured, ...activity("m"), answered]).opened).toMatchObject({
      correlationId: "m",
      kind: "activity",
      statement: null,
    });
    expect(fold([driver, captured, invoked("s", "inspect_schema"), completed("s", 8), answered]).opened).toBeNull();
  });

  test("a result keeps the number its rows are read again by, and an old run has none", () => {
    const numbered = [driver, captured, ...query("a", "select 1", 2, { resultId: "r4" }), finished()];
    expect(fold(numbered).opened?.resultId).toBe("r4");
    expect(fold([...asked, finished()]).opened?.resultId).toBeNull();
  });

  test("the text, the result and the facts the ending records win over what can be read from the entries", () => {
    const turn = fold([
      ...asked,
      finished({
        answerText: "As before.",
        answerResult: { resultId: "r1", artifact: artifact("old", 5, { runId: "arun_0" }) },
        answerFacts: [{ kind: "no-query" }, { kind: "part-read", shown: 2, rowCount: 5 }],
      }),
    ]);
    expect(turn.text).toBe("As before.");
    expect(turn.opened).toMatchObject({
      runId: "arun_0",
      correlationId: "old",
      resultId: "r1",
      rowCount: 5,
      kind: "query",
      statement: null,
    });
    expect(turn.facts).toEqual([
      { kind: "earlier-rows", queried: false },
      { kind: "part-read", shown: 2, rowCount: 5 },
    ]);
  });

  test("an ending in text that states no fact has none, also where the entries alone would give one", () => {
    // The model asked for the rest of the rows, which only the server knows.
    const part = query("a", "select 1", 50, { rowsShown: 20 });
    const answer = { resultId: "r1", artifact: artifact("a", 50) };
    const ending = { stopReason: "answered-in-text", answerText: "Fifty.", answerResult: answer };
    expect(fold([driver, captured, ...part, finished(ending)])).toMatchObject({
      state: "answered",
      text: "Fifty.",
      opened: { correlationId: "a", statement: "select 1" },
      failure: null,
      facts: [],
    });
  });

  test("rows of an earlier question say so beside what this one sent, which can have failed", () => {
    const earlier = { resultId: "r1", artifact: artifact("old", 5, { runId: "arun_0" }) };
    const ending = { answerText: "As before.", answerResult: earlier };
    const message = { class: "database-error", statementFingerprint: "f", message: "no such table", elapsedMs: 9 };
    const failed = [driver, captured, invoked("a"), refused("a", message)];
    expect(fold([...asked, finished(ending)]).facts).toEqual([{ kind: "earlier-rows", queried: true }]);
    expect(fold([...failed, finished({ ...ending, answerFacts: [{ kind: "no-query" }] })]).facts).toEqual([
      { kind: "earlier-rows", queried: true },
      { kind: "query-failed", count: 1 },
    ]);
  });

  test("a text that is being written shows no marker and no part of one", () => {
    const writing = (text: string) => fold([driver, captured, { kind: "answer-text", turn: 1, text } as TurnEntry]);
    expect(writing("There are nine [r1]. Each").text).toBe("There are nine. Each");
    expect(writing("There are nine [r").text).toBe("There are nine");
  });

  test("an ending in text that says no query was run names the queries the database refused", () => {
    const message = { class: "database-error", statementFingerprint: "f", message: "no such table", elapsedMs: 9 };
    const ending = finished({
      stopReason: "answered-in-text",
      answerText: "There is no such table.",
      answerFacts: [{ kind: "no-query" }, { kind: "reply-cut" }],
    });
    expect(fold([driver, captured, invoked("a"), refused("a", message), ending]).facts).toEqual([
      { kind: "query-failed", count: 1 },
      { kind: "reply-cut" },
    ]);
  });

  test("an answered turn has no failure", () => {
    expect(fold([...asked, finished({ stopReason: "deadline-exceeded", answerText: "Yes." })]).failure).toBeNull();
  });

  test("a chart the answer asked for goes with its result", () => {
    const spec = { type: "bar", x: "name", y: ["total"], caption: "Spend" };
    const composed = event({
      kind: "answer-composed",
      sql: "select 1",
      artifact: artifact("a", 0),
      presentation: { kind: "chart", spec },
      handover: "none",
    });
    expect(fold([...asked, composed, finished()]).opened).toMatchObject({ correlationId: "a", chart: spec });
    const table = event({ ...(composed as { event: AgentRunEvent }).event, presentation: { kind: "table" } } as never);
    expect(fold([...asked, table, finished()]).opened).toMatchObject({ correlationId: "a", chart: null });
  });

  test("a result the entries do not hold is not invented", () => {
    expect(fold([driver, captured, report(["Emma.", "gone"]), finished()])).toMatchObject({
      text: "Emma.",
      opened: null,
      facts: [{ kind: "unknown-result" }],
    });
  });

  test("tables are named only where the caller can read them", () => {
    expect(fold([...asked, finished()], {}, {}).tables).toBeNull();
  });

  test("the window's use and the shortened questions come from the ending, and older steps sent short are no such question", () => {
    const contextUse = { usedTokens: 9_840, windowTokens: 32_768, measured: true };
    expect(fold([...asked, finished({ contextUse })])).toMatchObject({
      model: { id: "qwen3.6:35b", used: contextUse },
      earlierShortened: false,
    });
    const some = finished({ contextUse: { ...contextUse, earlierShortened: 2 } });
    expect(fold([...asked, some]).earlierShortened).toBe(true);
    expect(fold([...asked, shortened, finished()])).toMatchObject({ model: { used: null }, earlierShortened: false });
  });
});

describe("what the server knows and the text does not say", () => {
  const facts = (entries: readonly TurnEntry[], permission: AgentPermission = "read-data") =>
    fold([driver, captured, ...entries], { permission }).facts;

  test("a full page and a part that was read are facts of the open result", () => {
    expect(facts([...query("a", "select 1", 200, { rowsShown: 40 }), report(["Many.", "a"]), finished()])).toEqual([
      { kind: "row-limit", rowCount: 200 },
      { kind: "part-read", shown: 40, rowCount: 200 },
    ]);
    expect(facts([...query("a", "select 1", 5, { rowsShown: 5 }), report(["Five.", "a"]), finished()])).toEqual([]);
  });

  test("an answer without a query says so, and one that was only to suggest does not", () => {
    const answered = finished({ stopReason: "model-stopped", answerText: undefined });
    const text = event({ kind: "closing-statement", text: "It holds sales." });
    expect(facts([text, answered])).toEqual([{ kind: "no-query" }]);
    expect(facts([text, answered], "suggest-only")).toEqual([]);
    expect(facts([...activity("m"), text, answered], "server-activity")).toEqual([]);
  });

  test("an answer after a query that failed says that, and one whose query was never sent has none", () => {
    const failed = { class: "database-error", statementFingerprint: "f", message: "no such table", elapsedMs: 9 };
    const text = event({ kind: "closing-statement", text: "It holds sales." });
    const after = (refusal: Record<string, unknown>) =>
      facts([driver, captured, invoked("a"), refused("a", refusal), text, finished()]);
    expect(after(failed)).toEqual([{ kind: "query-failed", count: 1 }]);
    expect(after({ ...failed, sent: false })).toEqual([{ kind: "no-query" }]);
  });

  test("a text that was cut says so beside the text", () => {
    const cut = finished({ stopReason: "model-output-limit", goalVerdict: undefined });
    const turn = fold([driver, captured, ...query("a", "select 1", 1), says(1, "Emma sp"), cut]);
    expect(turn).toMatchObject({ text: "Emma sp", failure: null, facts: [{ kind: "reply-cut" }] });
    expect(fold([driver, captured, cut]).failure?.cause).toBe("model-output-limit");
  });

  test("an unread part of the schema is a fact", () => {
    const unread = { named: [{ part: "the indexes", reason: "permission denied" }], notNamed: 2 };
    const reused = event({ kind: "context-reused", fingerprint: "c", tableCount: 8, ageMs: 5, unread });
    const turn = fold([driver, reused, finished({ answerText: "Yes.", answerFacts: [] })]);
    expect(turn.facts).toEqual([
      { kind: "schema-incomplete", part: "the indexes" },
      { kind: "schema-incomplete", part: "2 more parts" },
    ]);
    expect(turn.steps).toContainEqual({ kind: "schema-part-unread", part: "the indexes", reason: "permission denied" });
    const snapshot = {
      connectionId: "c",
      fingerprint: "ctx",
      capturedAtMs: 1,
      objects: [],
      objectCount: 8,
      unreadCatalogParts: [{ part: "foreign-keys", reason: "denied" }],
    };
    const own = event({ kind: "context-captured", fingerprint: "ctx", tableCount: 8, snapshot });
    expect(fold([driver, own, finished({ answerText: "Yes.", answerFacts: [] })]).facts).toEqual([
      { kind: "schema-incomplete", part: "the foreign keys" },
    ]);
  });

  test("what the reading left out is a fact and the first five of it are steps, of a capture and of a reuse", () => {
    const table = { label: "Table", labelPlural: "Tables", count: 6_000, held: 0 };
    const view = { label: "View", labelPlural: "Views", count: 3, held: 0 };
    const leftOut = {
      level: { label: "Schema", labelPlural: "Schemas" },
      containers: [
        { container: "Sales.erp", kinds: [{ ...table, held: 5_000 }, view, { ...table, held: 6_000 }] },
        ...Array.from({ length: 6 }, (_unused, at) => ({ container: `Sales.s${at}`, kinds: [table] })),
      ],
      notNamed: 3,
      notNamedInPart: 2,
      columnsOf: 4,
      endedAfterMs: 10_000,
    };
    const ending = finished({ answerText: "Yes.", answerFacts: [] });
    const snapshot = { connectionId: "c", fingerprint: "ctx", capturedAtMs: 1, objects: [], objectCount: 8, leftOut };
    for (const reading of [
      event({ kind: "context-captured", fingerprint: "ctx", tableCount: 8, snapshot }),
      event({ kind: "context-reused", fingerprint: "ctx", tableCount: 8, ageMs: 5, leftOut }),
    ]) {
      const levels = [leftOut.level];
      const turn = fold([driver, reading, ending], {}, { levels });
      const noun = { singular: "table", plural: "tables" };
      expect(turn.facts).toEqual([{ kind: "schema-left-out", leftOut, noun, levels }]);
      // An engine whose levels are not known, or that cannot be limited.
      expect(fold([driver, reading, ending]).facts).toEqual([{ kind: "schema-left-out", leftOut, noun, levels: [] }]);
      expect(turn.steps).toEqual([
        { kind: "schema", objectCount: 8 },
        { kind: "schema-read-in-part", container: "Sales.erp", held: { ...table, held: 5_000 } },
        { kind: "schema-left-out", container: "Sales.erp", kinds: [view] },
        ...[0, 1, 2, 3].map((at) => ({ kind: "schema-left-out" as const, container: `Sales.s${at}`, kinds: [table] })),
        {
          kind: "schema-left-out-more",
          counts: [{ count: 5, label: "Schema", labelPlural: "Schemas" }],
          named: true,
        },
        { kind: "schema-more-in-part", count: { count: 2, label: "Schema", labelPlural: "Schemas" } },
        { kind: "schema-columns-left-out", objectCount: 4 },
        { kind: "schema-reading-ended", afterMs: 10_000 },
      ]);
    }
  });

  test("an engine without containers has no name for what was left out, and an ended reading may have counts alone", () => {
    const held = { label: "Collection", labelPlural: "Collections", count: 12_000, held: 10_000 };
    const steps = (leftOut: unknown) =>
      fold([driver, event({ kind: "context-reused", fingerprint: "c", tableCount: 8, ageMs: 5, leftOut })]).steps;
    expect(steps({ containers: [{ kinds: [held] }] }).slice(1)).toEqual([
      { kind: "schema-read-in-part", container: null, held },
    ]);
    const level = { label: "Schema", labelPlural: "Schemas" };
    const databases = { count: 3, label: "Database", labelPlural: "Databases" };
    expect(steps({ endedAfterMs: 10_000, level, containers: [], notReached: [databases] }).slice(1)).toEqual([
      { kind: "schema-left-out-more", counts: [databases], named: false },
      { kind: "schema-reading-ended", afterMs: 10_000 },
    ]);
  });

  test("values of columns that could not be read are a step, and how many were read is none", () => {
    const captured = (columnValues: unknown) =>
      fold([driver, event({ kind: "context-captured", fingerprint: "ctx", tableCount: 8, columnValues })]).steps;
    expect(captured({ unread: "READ_REFUSED" })).toEqual([
      { kind: "schema", objectCount: 8 },
      { kind: "column-values-unread" },
    ]);
    expect(captured({ columns: 45 })).toEqual([{ kind: "schema", objectCount: 8 }]);
  });

  test("values a drive that goes on could not read again are a step where it went on", () => {
    const unread = note({ kind: "column-values-unread", reason: "READ_REFUSED" });
    expect(isNoteLine({ kind: "column-values-unread", atMs: 1, reason: "READ_REFUSED" })).toBe(true);
    expect(fold([driver, captured, ...query("a", "select 1", 1), unread]).steps.map(({ kind }) => kind)).toEqual([
      "schema",
      "read",
      "column-values-unread",
    ]);
  });

  test("a schema that lists nothing until the connection is set up says why, not that it is empty", () => {
    const reason = "Name a cluster in the connection.";
    const kinds = [{ id: "table", labelPlural: "Tables", unavailable: reason }];
    const snapshot = { connectionId: "c", fingerprint: "ctx", capturedAtMs: 1, objects: [], objectCount: 0, kinds };
    const unlisted = event({ kind: "context-captured", fingerprint: "ctx", tableCount: 0, snapshot });
    const turn = fold([driver, unlisted, finished({ answerText: "Yes.", answerFacts: [] })]);
    expect(turn.steps).toEqual([{ kind: "schema-part-unread", part: "the schema", reason }]);
    expect(turn.facts).toEqual([{ kind: "schema-incomplete", part: "the schema" }]);
  });

  test("a schema that could not be read is a fact, and no engine text is shown with it", () => {
    const none = event({ kind: "context-unavailable", reasonCode: "CATALOG_READ_FAILED", detail: "ORA-1 <raw>" });
    const turn = fold([driver, none, finished({ answerText: "Yes.", answerFacts: [] })]);
    expect(turn.facts).toEqual([{ kind: "schema-incomplete", part: "the schema" }]);
    expect(turn.steps).toEqual([{ kind: "schema-unread" }]);
    expect(JSON.stringify(turn)).not.toContain("ORA-1");
  });

  test("a schema whose reading was refused for its size is a fact of its own, with what the question covered", () => {
    const none = event({
      kind: "context-unavailable",
      reasonCode: "CATALOG_READ_REFUSED",
      detail: "refused <raw>",
      tooLarge: true,
    });
    const levels = [{ label: "Schema", labelPlural: "Schemas" }];
    const entries = [driver, none, finished({ answerText: "Yes.", answerFacts: [] })];
    const turn = fold(entries, {}, { levels });
    expect(turn.facts).toEqual([{ kind: "schema-too-large", levels }]);
    expect(turn.steps).toEqual([{ kind: "schema-unread" }]);
    expect(fold(entries, { containers: [["erp"]] }, { levels }).facts).toEqual([
      { kind: "schema-too-large", levels, onlyIn: [["erp"]] },
    ]);
    // An engine whose levels are not known, or that has none.
    expect(fold(entries).facts).toEqual([{ kind: "schema-too-large", levels: [] }]);
  });

  test("the noun comes from the capture", () => {
    const noun = { singular: "collection", plural: "collections" };
    expect(fold([driver, event({ kind: "context-captured", fingerprint: "c", tableCount: 2, noun })]).noun).toEqual(
      noun,
    );
    expect(fold([]).noun).toEqual({ singular: "table", plural: "tables" });
  });
});

describe("the fold", () => {
  test("a read that did not work keeps the statement and the words of who refused it", () => {
    const wrong = { class: "database-error", statementFingerprint: "f", message: "no such column", elapsedMs: 100 };
    const turn = fold([
      driver,
      captured,
      drafted("a", "select totl"),
      invoked("a"),
      refused("a", wrong),
      invoked("b"),
      refused("b", { ...wrong, elapsedMs: undefined, sent: false, message: "Too many rows were read already." }),
      invoked("c"),
      refused("c", { class: "not-sent", reasonCode: "X_CODE", detail: "It names no column." }),
      invoked("d"),
      refused("d", { class: "policy-denied", reasonCode: "STATEMENT_BUDGET_EXCEEDED" }),
      invoked("e", "inspect_operations"),
      refused("e", { class: "reading-refused", reasonCode: "READING_OVER_BUDGET", elapsedMs: 5 }),
      invoked("f"),
      refused("f", { class: "approval-required", operationId: "sql.x" }),
      invoked("g"),
      finished({ stopReason: "deadline-exceeded", goalVerdict: undefined }),
    ]);
    const reads = turn.steps.filter((step) => step.kind === "read");
    expect(reads.map(({ outcome, message, elapsedMs }) => [outcome, message, elapsedMs])).toEqual([
      ["failed", "no such column", 100],
      ["not-sent", "Too many rows were read already.", null],
      ["not-sent", "It names no column.", null],
      ["refused", null, null],
      ["failed", "The reading was larger than the run may carry", 5],
      ["refused", null, null],
      ["unfinished", null, null],
    ]);
    expect(reads[0].statement).toBe("select totl");
    expect(turn).toMatchObject({ queryCount: 0, failure: { cause: "deadline-exceeded" } });
    expect(JSON.stringify(turn)).not.toMatch(/X_CODE|STATEMENT_BUDGET|sql\.x/);
  });

  test("a check of values names its table once it is recorded", () => {
    const profiled = event({
      kind: "table-profiled",
      artifact: artifact("p", 1),
      profile: { table: "orders", rowCount: 5, columns: [], findings: [], depth: "sample" },
    });
    const turn = fold([driver, captured, invoked("p", "profile_table"), completed("p", 1), profiled, finished()]);
    expect(turn.steps[1]).toMatchObject({ kind: "read", of: "values", table: "orders" });
  });

  test("compared plans are a step with the proposed query", () => {
    const side = { correlationId: "x", summary: {} };
    const compared = event({
      kind: "plan-comparison",
      before: { ...side, sql: "select 1" },
      after: { ...side, sql: "select 2" },
    });
    expect(fold([driver, captured, compared]).steps[1]).toEqual({ kind: "plans-compared", statement: "select 2" });
  });

  const WORDS = {
    evidence: {
      "widget-sampled": {
        fields: ["name"],
        headline: ["Sampled ", { fill: "name" }],
        detail: [{ fill: "rows" }, " widgets"],
      },
    },
    refusalEvents: {
      "widget-refused": { fields: ["name"], headline: ["Refused ", { fill: "name" }], detail: "Too many" },
    },
    refusalHeadlines: {},
    shortfalls: {},
  } as ClientAgentReadingWords;

  test("a declared reading uses its engine's words", () => {
    const declared = (over: Record<string, unknown>) =>
      event({ kind: "declared-evidence", event: "widget-sampled", values: { name: "blue" }, ...over });
    const entries = [driver, captured, invoked("w", "sample_widgets"), completed("w", 3)];
    const said = fold([...entries, declared({ artifact: artifact("w", 3) })], {}, { words: WORDS });
    expect(said.steps[1]).toMatchObject({ kind: "read", of: "reading", words: "Sampled blue", message: "3 widgets" });
    const alone = fold([driver, captured, declared({ event: "widget-refused" })], {}, { words: WORDS });
    expect(alone.steps[1]).toMatchObject({ kind: "noted", headline: "Refused blue", detail: "Too many" });
    expect(fold([driver, captured, declared({})]).steps).toHaveLength(1);
    expect(fold([...entries, declared({ artifact: artifact("w", 3) })]).steps[1]).toMatchObject({ words: null });
  });
});

describe("queries nobody ran", () => {
  const plan = (over: Record<string, unknown> = {}): TurnEntry =>
    event({
      kind: "plan-statement-drafted",
      sql: "select * from orders",
      dialect: "postgres",
      readOnly: true,
      guardApplicable: true,
      identifiers: { kind: "checked", unknownTables: [] },
      ...over,
    });
  const closing = (text: string): TurnEntry => event({ kind: "closing-statement", text });
  const started = event({ kind: "run-started", mode: "planning" });
  const suggested = (entries: readonly TurnEntry[], ending: Record<string, unknown> = {}) =>
    fold([started, driver, captured, ...entries, finished({ stopReason: "model-stopped", ...ending })], {
      permission: "suggest-only",
    });

  test("a plan's prose is the text and its query the card", () => {
    const turn = suggested([closing("Here it is.\n```sql\nselect * from orders\n```"), plan()]);
    expect(turn.text).toStartWith("Here it is.");
    expect(turn.queries).toEqual([
      {
        statement: "select * from orders",
        effect: "read",
        reason: null,
        refusal: null,
        opens: true,
        facts: [{ kind: "names-compared" }],
      },
    ]);
    expect(turn).toMatchObject({ opened: null, failure: null, facts: [] });
  });

  test("names compared, not compared and not readable are three facts", () => {
    const facts = (over: Record<string, unknown>) => suggested([plan(over)]).queries[0].facts;
    expect(facts({})).toEqual([{ kind: "names-compared" }]);
    expect(facts({ identifiers: { kind: "no-inventory" } })).toEqual([{ kind: "not-run" }]);
    expect(facts({ identifiers: { kind: "not-applicable" } })).toEqual([{ kind: "not-checked" }]);
  });

  test("unknown names are listed", () => {
    expect(
      suggested([plan({ identifiers: { kind: "checked", unknownTables: ["paymnts"] } })]).queries[0].facts,
    ).toEqual([{ kind: "names-compared" }, { kind: "unknown-names", names: ["paymnts"] }]);
  });

  test("an unknown name is called one only where the whole schema was read", () => {
    const leftOut = { containers: [{ kinds: [{ label: "Table", labelPlural: "Tables", count: 9, held: 2 }] }] };
    const reused = (left: unknown) =>
      event({ kind: "context-reused", fingerprint: "c", tableCount: 2, ageMs: 5, leftOut: left });
    const drafted = plan({ identifiers: { kind: "checked", unknownTables: ["paymnts"] } });
    expect(suggested([reused(leftOut), drafted]).queries[0].facts).toEqual([
      { kind: "names-compared" },
      { kind: "unknown-names", names: ["paymnts"], inPart: true },
    ]);
    // Every name was read, and columns were not.
    expect(suggested([reused({ containers: [], columnsOf: 1 }), drafted]).queries[0].facts).toEqual([
      { kind: "names-compared" },
      { kind: "unknown-names", names: ["paymnts"] },
    ]);
  });

  test("an unknown name is called one of the part that was read where the question covered a part", () => {
    const inventory = { connectionId: "c", fingerprint: "ctx", capturedAtMs: 1, objects: [], objectCount: 2 };
    const onlyIn = [["erp"]];
    const drafted = plan({ identifiers: { kind: "checked", unknownTables: ["paymnts"] } });
    for (const reading of [
      event({ kind: "context-captured", fingerprint: "ctx", tableCount: 2, snapshot: { ...inventory, onlyIn } }),
      event({ kind: "context-reused", fingerprint: "ctx", tableCount: 2, ageMs: 5, onlyIn }),
    ]) {
      const { queries, steps } = suggested([reading, drafted]);
      expect(queries[0].facts).toEqual([
        { kind: "names-compared" },
        { kind: "unknown-names", names: ["paymnts"], inPart: true },
      ]);
      expect(steps.at(-1)).toEqual({ kind: "schema", objectCount: 2 });
    }
  });

  test("a name the question did not cover is a fact of its own beside an unknown one", () => {
    const facts = (identifiers: Record<string, unknown>) => suggested([plan({ identifiers })]).queries[0].facts;
    expect(facts({ kind: "checked", unknownTables: ["paymnts"], outside: ["crm.customer"] })).toEqual([
      { kind: "names-compared" },
      { kind: "outside-names", names: ["crm.customer"] },
      { kind: "unknown-names", names: ["paymnts"] },
    ]);
    expect(facts({ kind: "checked", unknownTables: [], outside: ["crm.customer"] })).toHaveLength(2);
  });

  test("what did not fit is said of the part that the question covered", () => {
    const table = { label: "Table", labelPlural: "Tables", held: 0 };
    const leftOut = {
      level: { label: "Schema", labelPlural: "Schemas" },
      containers: [{ container: "crm", kinds: [table] }],
    };
    const reused = event({
      kind: "context-reused",
      fingerprint: "ctx",
      tableCount: 2,
      ageMs: 5,
      leftOut,
      onlyIn: [["crm"], ["erp"]],
    });
    expect(fold([driver, reused, finished({ answerText: "Yes.", answerFacts: [] })]).facts).toEqual([
      {
        kind: "schema-left-out",
        leftOut,
        noun: { singular: "table", plural: "tables" },
        levels: [],
        onlyIn: [["crm"], ["erp"]],
      },
    ]);
  });

  test("a query that changes data, one that may, and one nobody read are told apart", () => {
    const effect = (over: Record<string, unknown>) => suggested([plan(over)]).queries[0].effect;
    expect(effect({})).toBe("read");
    expect(effect({ readOnly: false, guardViolation: "NON_READ_STATEMENT" })).toBe("change");
    expect(effect({ readOnly: false, guardViolation: "SIDE_EFFECT_KEYWORD" })).toBe("change");
    expect(effect({ readOnly: false, guardViolation: "MULTIPLE_STATEMENTS" })).toBe("unknown");
    expect(effect({ readOnly: false, guardApplicable: false })).toBe("unknown");
  });

  test("a statement nobody read is not a query", () => {
    const [card] = suggested([
      plan({ readOnly: false, guardApplicable: false, identifiers: { kind: "not-applicable" } }),
    ]).queries;
    expect(card).toMatchObject({ effect: "unknown", facts: [{ kind: "not-checked" }] });
  });

  test("a plan recorded before guardApplicable keeps its objection", () => {
    const old = plan({ guardApplicable: undefined, readOnly: false, guardViolation: "NON_READ_STATEMENT" });
    expect(suggested([old]).queries[0].effect).toBe("change");
  });

  test("the engine's own check speaks in its own sentence, and an accepted query is only not run", () => {
    const check = { rules: "editor", verdict: "refused", sentence: "The command needs a key." };
    const identifiers = { kind: "not-applicable" };
    expect(suggested([plan({ requestCheck: check, identifiers })]).queries[0]).toMatchObject({
      refusal: "The command needs a key.",
      facts: [{ kind: "not-run" }],
    });
    expect(
      suggested([plan({ requestCheck: { rules: "editor", verdict: "accepted" }, identifiers })]).queries[0],
    ).toMatchObject({
      refusal: null,
      facts: [{ kind: "not-run" }],
    });
  });

  test("a refusal to draft is text without its marker", () => {
    const turn = suggested([closing(`${PLAN_NO_STATEMENT_MARKER} there is no table of payments.`)]);
    expect(turn).toMatchObject({ text: "there is no table of payments.", queries: [] });
  });

  test("an index is a change with its reason, a rewrite is a read only where it was tried", () => {
    const recommend = (change: string, statement: string) =>
      event({ kind: "recommendation", change, statement, rationale: "It scans.", evidence: [] });
    const index = fold([driver, captured, recommend("index", "create index i on t (a)"), finished()]);
    expect(index.queries[0]).toMatchObject({ effect: "change", reason: "It scans.", opens: true, facts: [] });
    expect(fold([driver, captured, recommend("rewrite", "select 2"), finished()]).queries[0]).toMatchObject({
      effect: "unknown",
      facts: [],
    });
    const tried = [drafted("a", "select 2"), invoked("a", "inspect_plan"), completed("a", 1)];
    expect(
      fold([driver, captured, ...tried, recommend("rewrite", "select 2;\n"), finished()]).queries[0],
    ).toMatchObject({
      effect: "read",
      facts: [{ kind: "not-run" }],
    });
  });

  test("a recommendation nobody declares is text without a query", () => {
    const gone = event({ kind: "recommendation", change: "widget-scale", rationale: "It is small.", evidence: [] });
    const turn = fold([driver, captured, gone, finished()]);
    expect(turn.queries).toEqual([]);
    expect(turn.steps[1]).toEqual({ kind: "noted", headline: "Change recommended", detail: "It is small." });
  });

  test("a change a package words itself is a card that opens nothing", () => {
    const card = {
      change: "widget-scale",
      fields: [{ kind: "text", name: "size", required: true, maxLength: 20 }],
      headline: "Scale the widget",
      caveat: "Nothing was changed.",
      quoted: ["size: ", { fill: "size" }],
    };
    const words = { evidence: {}, refusalEvents: {}, refusalHeadlines: {}, shortfalls: {}, card } as never;
    const scale = event({
      kind: "recommendation",
      change: "widget-scale",
      size: "4",
      rationale: "Small.",
      evidence: [],
    });
    expect(fold([driver, captured, scale, finished()], {}, { words }).queries).toEqual([
      {
        statement: "size: 4",
        effect: "change",
        reason: "Scale the widget. Small. Nothing was changed.",
        refusal: null,
        opens: false,
        facts: [],
      },
    ]);
  });

  test("a query the text already holds is carded once", () => {
    const turn = suggested([plan()], {
      answerText: "Use this:\n```sql\nselect * from orders;\n```",
      suggestedQueries: [
        { sql: "select * from orders;", effect: "read" },
        { sql: "delete from orders", effect: "change" },
      ],
    });
    expect(turn.queries.map(({ statement, effect, facts }) => [statement, effect, facts])).toEqual([
      ["select * from orders", "read", [{ kind: "names-compared" }]],
      ["delete from orders", "change", []],
    ]);
  });
});

describe("a question that was not answered", () => {
  const CONTEXT = { connection: "shop_db", model: "m" };

  test("a failed turn keeps what it read", () => {
    const turn = fold([driver, captured, ...query("a", "select 1", 3), says(1, "Emma"), failed("model-rate-limited")]);
    expect(turn).toMatchObject({
      state: "failed",
      text: "Emma",
      opened: { correlationId: "a" },
      failure: { cause: "model-rate-limited", tokens: null, sentence: null, packageSentence: null, modelError: null },
      facts: [],
    });
  });

  test("a model that was reached before is not said to be missing", () => {
    expect(fold([failed("model-unavailable")]).failure?.cause).toBe("model-not-set-up");
    expect(fold([driver, failed("model-unavailable")]).failure?.cause).toBe("model-unreachable");
  });

  test("a request that did not fit says both numbers, or none", () => {
    const over = (modelWindow: Record<string, unknown>) => fold([driver, failed("context-overflow", { modelWindow })]);
    expect(over({ requestedTokens: 40_012, limitTokens: 32_768 }).failure?.tokens).toEqual({
      requested: 40_012,
      limit: 32_768,
    });
    expect(over({ requestedTokens: 40_012 }).failure?.tokens).toBeNull();
  });

  test("the part of a request that was too large is named, with what to do about it", () => {
    const largest = { part: "attachments", tokens: 31_000 };
    const modelWindow = { requestedTokens: 40_012, limitTokens: 32_768, largest };
    expect(fold([driver, failed("context-overflow", { modelWindow })]).failure?.sentence).toBe(
      "This question and its data did not fit the model's context window of 32,768 tokens, which also holds the reply. The text attached to the question is 31,000 tokens. Remove the attached text or attach less of it, or serve the model with a larger window.",
    );
  });

  test("a window that is too small is named as the server names it", () => {
    const turn = fold([driver, failed("context-window-too-small", { modelWindow: { limitTokens: 4_096 } })]);
    expect(turn.failure).toMatchObject({ cause: "context-window-too-small" });
    expect(turn.failure?.sentence).toStartWith(
      "The model server gives this model 4,096 tokens. The agent starts at 16,384 and is tested from 32,768.",
    );
  });

  test("a package's sentence is kept apart from Studio's", () => {
    const { failure } = fold([driver, failed("agent-principal-refused", { packageSentence: "Use a reader." })]);
    expect(failure).toMatchObject({ sentence: null, packageSentence: "Use a reader." });
  });

  test("every limit a run can reach is named where there is no answer", () => {
    const ended = (stopReason: string | undefined, ...before: TurnEntry[]) =>
      fold([driver, captured, ...before, finished({ stopReason, goalVerdict: undefined })]).failure?.cause;
    expect(ended("deadline-exceeded")).toBe("deadline-exceeded");
    expect(ended("model-timeout", says(1, "Emma"))).toBe("model-timeout");
    expect(ended("turn-limit")).toBe("turn-limit");
    expect(ended("model-stopped")).toBe("no-answer");
    expect(ended(undefined)).toBe("no-answer");
    expect(ended("model-stopped", event({ kind: "closing-statement", text: "I cannot tell." }))).toBeUndefined();
  });

  test.each([
    "agent-switched-off",
    "own-connections-switched-off",
    "deadline-exceeded",
    "model-timeout",
    "turn-limit",
    "model-output-limit",
  ])("a run that failed is explained by how its loop ended: %s", (stopReason) => {
    const ended = finished({ status: "failed", stopReason, goalVerdict: { outcome: "unanswered", verifier: "v" } });
    expect(fold([driver, captured, says(1, "Emma"), ended])).toMatchObject({
      state: "failed",
      failure: { cause: stopReason },
    });
  });

  test("the last words of a model that stopped are the text", () => {
    const stopped = event({ kind: "model-stopped-saying", text: "I could not find it." });
    expect(
      fold([driver, captured, stopped, finished({ stopReason: "model-stopped", goalVerdict: undefined })]),
    ).toMatchObject({
      state: "not-answered",
      text: "I could not find it.",
      failure: null,
    });
  });

  test("an ending without a reason does not name one", () => {
    const { failure } = fold([driver, event({ kind: "run-finished", status: "failed" })]);
    expect(failure).toEqual({
      cause: "unexplained",
      tokens: null,
      sentence: null,
      packageSentence: null,
      modelError: null,
    });
  });

  test("an answer Studio was stopped in says what the server says of it", () => {
    const turn = fold([driver, captured, ...query("a", "select 1", 3)], {
      state: "failed",
      stateReason: INTERRUPTED_ANSWER,
    });
    expect(turn).toMatchObject({ state: "failed", working: null, opened: { correlationId: "a" }, durationMs: null });
    if (turn.failure === null) throw new Error("no failure");
    expect(describeFailure(turn.failure, CONTEXT).sentence).toBe(INTERRUPTED_ANSWER);
  });

  test("a turn that recorded nothing says so", () => {
    expect(fold([], { state: "failed" })).toMatchObject({ text: null, steps: [], failure: { cause: "unexplained" } });
  });

  test("a stopped turn is not a failed one, and keeps what it read", () => {
    const turn = fold([
      driver,
      captured,
      ...query("a", "select 1", 3),
      event({ kind: "run-finished", status: "cancelled", stopReason: "cancelled" }),
    ]);
    expect(turn).toMatchObject({
      state: "stopped",
      failure: null,
      facts: [],
      queryCount: 1,
      opened: { correlationId: "a" },
    });
  });
});

/** What the server serves of a stored ledger, and what a page that followed it from the start saw. */
function ledger(name: string): { entries: readonly AgentLedgerEntry[]; turn: AgentConversationTurn } {
  const file = resolve(import.meta.dir, "../../fixtures/agent", name);
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .map(parseLedgerLine)
    .filter((entry): entry is AgentLedgerEntry => entry !== null)
    // As both routes send them.
    .map((entry) => streamedLedgerEntry(entry));
  const [opened] = entries;
  if (opened?.kind !== "run-opened") throw new Error(`${name} has no header`);
  return {
    entries,
    turn: {
      runId: opened.runId,
      question: opened.objective,
      attachments: [],
      permission: null,
      askedAtMs: opened.atMs,
      events: entries.flatMap((entry) => (entry.kind === "event" ? [entry.event] : [])),
      notes: [],
      answerText: null,
      state: "failed",
    },
  };
}

describe("a question an earlier release answered", () => {
  test("a failed one keeps its two reads, its tables and its time", () => {
    const { turn } = ledger("pre-workflow-type-ledger.ndjson");
    expect(foldConversationTurn(turn, { tablesOf: readStatementTables })).toMatchObject({
      question: "Which department has the most employees?",
      state: "failed",
      text: null,
      opened: { correlationId: "e9d72001-acef-40d3-8cdb-55458150d790", rowCount: 9 },
      queryCount: 2,
      tables: ["department", "dept_emp"],
      durationMs: 12_254,
      failure: { cause: "model-rate-limited" },
    });
  });

  test("an old report, an old plan and an old closing statement are the same turn", () => {
    const { turn } = ledger("pre-statement-language-ledger.ndjson");
    expect(foldConversationTurn(turn, {})).toMatchObject({
      state: "answered",
      text: "The lookup scans the whole orders table.",
      opened: { kind: "plan", statement: "SELECT * FROM orders WHERE customer_id = 42" },
      queries: [{ statement: "CREATE INDEX idx_orders_customer_id ON orders (customer_id)", effect: "change" }],
      queryCount: 0,
      failure: null,
    });
  });

  test.each(["pre-workflow-type-ledger.ndjson", "pre-statement-language-ledger.ndjson"])(
    "a followed question and a reloaded one are the same turn: %s",
    (name) => {
      const { entries, turn } = ledger(name);
      const { runId, question, attachments, permission, askedAtMs } = turn;
      expect(foldTurn({ runId, question, attachments, permission, askedAtMs, entries })).toEqual(
        foldConversationTurn(turn),
      );
    },
  );
});

describe("what was attached", () => {
  test("each attachment is named as the question says it", () => {
    const tab = { id: "t", name: "Query 1", textHash: "0".repeat(64) };
    const range = { startLine: 4, startColumn: 1, endLine: 9, endColumn: 2 };
    const attachments = [
      { kind: "editor-text", tab, range, whole: false, text: "x" },
      { kind: "editor-text", tab, range, whole: true, text: "x" },
      { kind: "query-error", tab, statement: "x", message: "y", range },
      { kind: "query-error", tab, statement: "x", message: "y" },
      { kind: "object", address: ["public", "orders"], objectKind: "table" },
      { kind: "result", tab, statement: "x" },
    ] as const;
    const turn = foldTurn({ runId: RUN, question: "Why?", permission: null, askedAtMs: 1, entries: [], attachments });
    expect(turn.attachments).toEqual([
      "Query 1, lines 4 to 9",
      "Query 1",
      "the error in Query 1, lines 4 to 9",
      "the error in Query 1",
      "the table public.orders",
      "the result of Query 1",
    ]);
  });
});
