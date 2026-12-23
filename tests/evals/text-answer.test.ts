import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  type EvalDrive,
  type EvalRun,
  forgetEvalPostgres,
  serveEvalPostgres,
  openEvalRun,
} from "../isolated/fixtures/agent-eval-harness";
import {
  answersProse,
  callsTool,
  modelOver,
  promptText,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "../isolated/fixtures/agent-scripted-model";
import { chatTextCutStream, chatTextStream } from "../isolated/fixtures/agent-transport";
import { LLMStreamError } from "@/lib/llm/types";
import { AGENT_MINIMUM_CALL_MS, AGENT_REPORT_RESERVE_MS, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import type { AgentAttachment } from "@/lib/agent/attachments";
import { calendarNote } from "@/lib/agent/context/calendar";
import type { AgentRunEvent } from "@/lib/agent/types";
import { installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";

/** A question that ends when the model answers in text, driven through the real loop, store and guard (#3889). */

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);
beforeAll(serveEvalPostgres);
afterAll(forgetEvalPostgres);

const runs: EvalRun[] = [];
let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

beforeEach(() => {
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  consoleSpy.mockRestore();
  await Promise.all(runs.splice(0).map((run) => run.dispose()));
});

const FIXTURES = path.resolve(import.meta.dir, "../fixtures/agent");
const SQL = "SELECT department, count(*) AS headcount FROM employees GROUP BY department";
const reads = (sql = SQL, callId?: string) => callsTool("run_read_query", { sql, rationale: "count" }, callId);

/** A reply the model server ended at its length limit. */
const cutAt =
  (text: string): ScriptedTurn =>
  () =>
    chatTextCutStream(text);

async function drive(
  script: readonly ScriptedTurn[],
  options: Parameters<typeof openEvalRun>[0] = {},
  driveOptions: Parameters<EvalRun["drive"]>[1] = {},
): Promise<EvalDrive & { readonly sent: readonly Turn[] }> {
  const run = await openEvalRun({ verifier: "agent-investigation.2", ...options });
  runs.push(run);
  const model = scriptedModel(...script);
  const outcome = await run.driveModel(await modelOver(model.fetch), driveOptions);
  return { ...outcome, sent: model.turns };
}

const endingOf = (events: readonly AgentRunEvent[]) => {
  const last = events.at(-1);
  if (last?.kind !== "run-finished") throw new Error("the run did not finish");
  return last;
};
const noticesOf = (events: readonly AgentRunEvent[]) =>
  events.flatMap((event) => (event.kind === "guidance-issued" ? [event.notice] : []));
const toolsOf = (turn: Turn | undefined) =>
  ((turn?.body.tools ?? []) as { function: { name: string } }[]).map((tool) => tool.function.name);
const ANSWERED = { outcome: "answered", verifier: "agent-investigation.2", unmet: [] } as const;
const UNANSWERED = { outcome: "unanswered", verifier: "agent-investigation.2", unmet: ["no-answer"] } as const;

describe("the first text without a call is the answer", () => {
  test("the model is told what day it is, in the message that asks the question", async () => {
    const objective = "Which department has the most people?";
    // The day can change while the run goes on.
    const days = [calendarNote(Date.now())];
    const run = await drive([reads(), answersProse("Engineering has the most, 41.")], { objective });
    days.push(calendarNote(Date.now()));
    const asked = days.map((day) => `${objective}\n\n(${day})`);
    expect(run.sent).toHaveLength(2);
    for (const { body } of run.sent) {
      const messages = body.messages as readonly { content: unknown }[];
      expect(messages.filter(({ content }) => asked.includes(String(content)))).toHaveLength(1);
      expect(messages.filter(({ content }) => String(content).includes("Today is "))).toHaveLength(1);
    }
  });

  test("it ends the question with its evidence, and nothing else is written about it", async () => {
    const run = await drive([reads(), answersProse("Engineering has the most, 41 [r1].")]);

    expect(run).toMatchObject({ status: "succeeded", stopReason: "answered-in-text", turns: 2 });
    expect(run.verdict).toEqual(ANSWERED);
    expect(run.text).toBe("Engineering has the most, 41.");
    const ending = endingOf(run.events);
    expect(ending.answerText).toBe("Engineering has the most, 41.");
    expect(ending.answerResult).toMatchObject({
      resultId: "r1",
      artifact: { operationId: "sql.query.read", summary: { rowCount: 1 } },
    });
    expect(ending.answerFacts).toBeUndefined();
    expect(run.kinds).not.toContain("closing-statement");
    expect(run.kinds).not.toContain("model-stopped-saying");
    expect(run.kinds).not.toContain("report-composed");
    expect(noticesOf(run.events)).toEqual([]);
  });

  test("its facts are written to the ledger with it", async () => {
    // The ledger refuses a member that could hold rows, so the facts are held here to one it takes.
    const rows = Array.from({ length: 200 }, (_, at) => ({ name: `employee ${at} ${"x".repeat(400)}` }));
    const answer = async () => ({ rows, fields: ["name"], rowCount: rows.length, executionTime: 3 });
    const run = await drive([reads("SELECT name FROM employees"), answersProse("Two hundred [r9].")], { answer });
    expect(run.verdict).toEqual(ANSWERED);
    const facts = endingOf(run.events).answerFacts ?? [];
    expect(facts.map(({ kind }) => kind)).toEqual(["row-limit", "part-read", "unknown-result"]);
    expect(facts[0]).toEqual({ kind: "row-limit", rowCount: 200 });
  });

  test("it needs no read", async () => {
    const run = await drive([answersProse("It has one table of employees.")]);
    expect(run.verdict).toEqual(ANSWERED);
    expect(endingOf(run.events).answerFacts).toEqual([{ kind: "no-query" }]);
  });

  test("the model is told how to answer, and is told of no report anywhere", async () => {
    const run = await drive([reads(), answersProse("Engineering.")]);
    for (const turn of run.sent) {
      expect(toolsOf(turn)).not.toContain("compose_report");
      expect(promptText(turn)).not.toMatch(/compose_report|claim's evidence|"source":/);
      expect(promptText(turn)).toContain("Answer in one to four short sentences, the answer first.");
    }
    expect(run.sent[1]?.transcript).toContain("This is result r1.");
  });

  test("only a result of more than ten rows is not to be written out, however its text comes back", async () => {
    const LONG = 'call them \\"the rows below\\" and do not write them out';
    const again = callsTool("read_result", { result: "r1", rows: 1 }, "call_2");
    const repeated = reads(undefined, "call_3");
    const drives = [0, 10, 11].map(async (count) => {
      const rows = Array.from({ length: count }, (_, at) => ({ n: at }));
      const answer = async () => ({ rows, fields: ["n"], rowCount: count, executionTime: 1 });
      const run = await drive([reads(), again, repeated, answersProse("Done.")], { answer });
      return run.sent.at(-1)?.transcript ?? "";
    });
    const [none, ten, eleven] = await Promise.all(drives);
    expect(none).not.toContain("below your answer");
    expect(ten?.split("The person sees its rows in a table below your answer.")).toHaveLength(4);
    expect(ten).not.toContain(LONG);
    expect(eleven?.split(`The person sees all 11 of its rows in a table below your answer: ${LONG}`)).toHaveLength(4);
  });

  test("a result that holds nothing sends it to the values of the column, however its text comes back", async () => {
    const LOOK = "select the distinct values";
    const again = callsTool("read_result", { result: "r1" }, "call_2");
    const drives = [[{ count: "0" }], [], [{ count: "4" }]].map(async (rows) => {
      const answer = async () => ({ rows, fields: ["count"], rowCount: rows.length, executionTime: 1 });
      const run = await drive([reads(), again, reads(undefined, "call_3"), answersProse("None.")], { answer });
      return run.sent.at(-1)?.transcript.split(LOOK).length;
    });
    expect(await Promise.all(drives)).toEqual([4, 4, 1]);
  });

  test("nor is it sent there once it can run no further query", async () => {
    const answer = async () => ({ rows: [], fields: ["name"], rowCount: 0, executionTime: 1 });
    const twelve = Array.from({ length: 12 }, (_, at) => reads(`SELECT ${at} FROM employees`, `call_${at}`));
    const run = await drive([...twelve, callsTool("read_result", { result: "r1" }, "call_12"), answersProse("None.")], {
      answer,
    });
    expect(toolsOf(run.sent.at(-1))).toEqual(["read_result"]);
    expect(run.sent.at(-1)?.transcript.split("select the distinct values")).toHaveLength(13);
  });

  test("nor by the tools a question that may read data has beside the workflow's, also where a call is repeated", async () => {
    const answer = async (sql: string) => {
      const row = sql.includes("count(") ? { row_count: 1000, present_0: 1000, present_1: 400 } : { x: 1 };
      return { rows: [row], fields: Object.keys(row), rowCount: 1, executionTime: 2 };
    };
    const profile = (id: string) => callsTool("profile_table", { table: "engineering" }, id);
    const storage = (id: string) => callsTool("inspect_operations", { kind: "storage" }, id);
    const run = await drive(
      [profile("call_1"), profile("call_2"), storage("call_3"), storage("call_4"), answersProse("It is small.")],
      { permission: "read-data", answer },
    );
    const last = run.sent.at(-1) as Turn;
    expect(last.transcript).toContain("That exact profile was already taken in this run.");
    expect(last.transcript).toContain("This is result r1.");
    expect(last.transcript.split("This is result r2.")).toHaveLength(3);
    expect(promptText(last)).not.toMatch(/compose_report|in a claim|The person sees/);
    expect(run.verdict).toEqual(ANSWERED);
    // Something was run for this answer, although the model wrote no statement.
    expect(endingOf(run.events).answerFacts).toBeUndefined();
  });

  test("a tool the run does not hold is refused, and the run goes on to its answer", async () => {
    const run = await drive([
      reads(),
      callsTool("compose_report", { claims: [] }, "call_2"),
      answersProse("Engineering."),
    ]);
    expect(run.sent[2]?.transcript).toContain("There is no tool called");
    expect(run.verdict).toEqual(ANSWERED);
  });
});

describe("a query inside the answer", () => {
  const text = "You have to run this yourself:\n```sql\nUPDATE employees SET salary = 1 WHERE id = 2\n```";

  test("is a suggested change and never reaches the database", async () => {
    const run = await drive([reads(), answersProse(text)]);
    expect(run.modelStatements).toEqual([SQL]);
    expect(endingOf(run.events)).toMatchObject({
      answerText: text,
      suggestedQueries: [{ sql: "UPDATE employees SET salary = 1 WHERE id = 2", effect: "change" }],
    });
  });

  test("the same in the last turn the run has", async () => {
    const run = await drive([reads(), answersProse(text)], {}, { maxTurns: 2 });
    expect(run.verdict).toEqual(ANSWERED);
    expect(run.modelStatements).toEqual([SQL]);
    expect(endingOf(run.events).suggestedQueries).toHaveLength(1);
  });
});

describe("what the answer says of its reading", () => {
  const LONG = Array.from({ length: 200 }, (_, at) => ({ name: `employee ${at} ${"x".repeat(400)}` }));
  const answer = async () => ({ rows: LONG, fields: ["name"], rowCount: LONG.length, executionTime: 3 });
  const partOf = (events: readonly AgentRunEvent[]) =>
    endingOf(events).answerFacts?.find((fact) => fact.kind === "part-read");

  test("how many rows the model was shown in all, and only a successful look at more of them counts", async () => {
    const first = reads("SELECT name FROM employees");
    const say = answersProse("Two hundred.");
    const shownFirst = partOf((await drive([first, say], { answer })).events)!.shown;
    expect(shownFirst).toBeGreaterThan(5);
    for (const [what, input, shown] of [
      ["a column that is not there", { result: "r1", columns: ["nope"] }, shownFirst],
      ["a row it saw already", { result: "r1", from: 1, rows: 1 }, shownFirst],
      ["a row past the end", { result: "r1", from: 9999 }, shownFirst],
      // The first rows end one before `shownFirst`, which counts the last row too, so this is one row too few.
      ["five more rows, one of them seen", { result: "r1", from: shownFirst - 1, rows: 5 }, shownFirst + 3],
      ["rows further on", { result: "r1", from: 100, rows: 4 }, shownFirst + 4],
    ] as const) {
      const run = await drive([first, callsTool("read_result", input, "call_2"), say], { answer });
      expect(partOf(run.events), what).toEqual({ kind: "part-read", shown, rowCount: 200 });
    }
  });

  test("a plan is no query that was run", async () => {
    const run = await drive([callsTool("inspect_plan", { sql: SQL }), answersProse("It reads the whole table.")], {
      answer: async () => ({ rows: [{ "QUERY PLAN": "[]" }], fields: ["QUERY PLAN"], rowCount: 1, executionTime: 1 }),
    });
    expect(run.events.find((event) => event.kind === "tool-completed")).toMatchObject({
      artifact: { operationId: "sql.explain.estimate" },
    });
    expect(endingOf(run.events).answerFacts).toEqual([{ kind: "no-query" }]);
  });

  test("a rewrite suggested after a plan is not asked to be run", async () => {
    const plan = async () => ({
      rows: [{ "QUERY PLAN": "[]" }],
      fields: ["QUERY PLAN"],
      rowCount: 1,
      executionTime: 1,
    });
    const text = "Write it so:\n```sql\nSELECT count(*) FROM employees\n```";
    const run = await drive([callsTool("inspect_plan", { sql: SQL }), answersProse(text)], { answer: plan });
    expect(noticesOf(run.events)).toEqual([]);
    expect(endingOf(run.events).answerText).toBe(text);
  });

  /** The first `part` of `surrounding`, selected on one line. */
  const chosen = (surrounding: string, part: string, isAttachedWith = true): AgentAttachment => {
    const at = surrounding.indexOf(part);
    return {
      kind: "editor-text",
      tab: { id: "tab-1", name: "Query 1", textHash: "0".repeat(64) },
      range: { startLine: 1, startColumn: at + 1, endLine: 1, endColumn: at + 1 + part.length },
      whole: false,
      text: part,
      ...(isAttachedWith ? { surrounding } : {}),
    };
  };
  const THREE = "SELECT 1; SELECT dept_nme FROM department; SELECT 3;";
  const IN_DELETE = "DELETE FROM a WHERE id IN (SELECT id FROM b)";
  const blockOf = (sql: string) => `This:\n\`\`\`sql\n${sql}\n\`\`\``;
  test.each([
    ["a read around it, beside other statements", [chosen(THREE, "dept_nme")], blockOf("dept_name"), "read"],
    ["a change around it", [chosen("DELETE FROM a WHERE id = 1", "id = 1")], blockOf("id = 2"), "change"],
    ["a change only beside it", [chosen("DELETE FROM a; SELECT b FROM c", "b")], blockOf("d"), "read"],
    ["the blanks at its ends kept", [chosen(THREE, "dept_nme ")], blockOf("dept_name"), "read"],
    ["a block with an effect of its own", [chosen(IN_DELETE, "SELECT id FROM b")], blockOf("SELECT id FROM c"), "read"],
    ["a tab that is not attached", [chosen(THREE, "dept_nme", false)], blockOf("dept_name"), "unknown"],
    ["two parts", [chosen(THREE, "dept_nme"), chosen(THREE, "3")], blockOf("dept_name"), "unknown"],
    ["two blocks", [chosen(THREE, "dept_nme")], `${blockOf("a")}\n${blockOf("b")}`, "unknown"],
    ["a place it does not fit in", [chosen("SELECT 'a b'", "b")], blockOf("c"), "unknown"],
    ["no attachment", [], blockOf("dept_name"), "unknown"],
  ] as const)("a part of a query is read where it would stand: %s", async (_what, attachments, text, effect) => {
    const run = await drive([reads(), answersProse(text)], { attachments });
    const effects = endingOf(run.events).suggestedQueries?.map((query) => query.effect);
    expect(new Set(effects)).toEqual(new Set([effect]));
  });

  test("a query tagged for another engine is not classified by this one", async () => {
    forgetEvalPostgres();
    installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres", "provider-mysql"));
    try {
      const text = "There:\n```mysql\nSELECT 1\n```\nHere:\n```sql\nSELECT 1\n```";
      const run = await drive([reads(), answersProse(text)]);
      expect(endingOf(run.events).suggestedQueries?.map(({ effect }) => effect)).toEqual(["unknown", "read"]);
    } finally {
      forgetEvalPostgres();
      await serveEvalPostgres();
    }
  });
});

describe("a turn that is no answer yet", () => {
  test("an empty turn is asked for the answer", async () => {
    const run = await drive([reads(), answersProse(""), answersProse("Engineering.")]);
    expect(noticesOf(run.events)).toEqual(["answer-due"]);
    expect(run.verdict).toEqual(ANSWERED);
  });

  test("a marker alone is an empty turn", async () => {
    const run = await drive([reads(), answersProse("[r1]"), answersProse("Engineering.")]);
    expect(noticesOf(run.events)).toEqual(["answer-due"]);
    expect(endingOf(run.events).answerText).toBe("Engineering.");
  });

  test("a run that stays empty ends not answered, and so does one whose last turn is empty", async () => {
    const silent = await drive([reads(), answersProse(""), answersProse(""), answersProse("")]);
    expect(silent.verdict).toEqual(UNANSWERED);
    expect(silent.stopReason).toBe("model-stopped");
    expect(noticesOf(silent.events)).toEqual(["answer-due", "answer-due"]);
    const last = await drive([reads(), answersProse("")], {}, { maxTurns: 2 });
    expect(last.verdict).toEqual(UNANSWERED);
    expect(endingOf(last.events)).not.toHaveProperty("answerText");
  });

  test("a turn that announces a call is asked for the call once, and is the answer after that", async () => {
    const run = await drive([answersProse("Let me count them."), reads(), answersProse("Engineering, 41.")]);
    expect(noticesOf(run.events)).toEqual(["announced-call"]);
    expect(run.modelStatements).toEqual([SQL]);
    expect(endingOf(run.events).answerText).toBe("Engineering, 41.");
    const twice = await drive([answersProse("Let me count them."), answersProse("Let me count them.")]);
    expect(twice.verdict).toEqual(ANSWERED);
  });

  test("a read query written out instead of being run is asked to be run, once", async () => {
    const written = "This query finds it:\n```sql\nSELECT count(*) FROM employees\n```";
    const run = await drive([answersProse(written), reads(), answersProse("Engineering, 41.")]);
    expect(noticesOf(run.events)).toEqual(["query-not-run"]);
    expect(endingOf(run.events).answerText).toBe("Engineering, 41.");
    // A person who asked for the query itself gets it: the second time the text is the answer.
    const wanted = await drive([answersProse(written), answersProse(written)]);
    expect(endingOf(wanted.events)).toMatchObject({ answerText: written, answerFacts: [{ kind: "no-query" }] });
    // A run that did read may show the query it means, and a change is the person's to run.
    const read = await drive([reads(), answersProse(written)]);
    expect(noticesOf(read.events)).toEqual([]);
    const change = await drive([answersProse("Run this:\n```sql\nDELETE FROM employees\n```")]);
    expect(noticesOf(change.events)).toEqual([]);
  });

  const TAB = { id: "tab-1", name: "Query 1", textHash: "0".repeat(64) };
  const RANGE = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 9 };
  const TABLE: AgentAttachment = { kind: "object", address: ["employees"], objectKind: "table" };
  test.each<[string, readonly AgentAttachment[], ReturnType<typeof noticesOf>]>([
    ["a tab", [{ kind: "editor-text", tab: TAB, range: RANGE, whole: true, text: "SELECT 1" }], []],
    ["a selection", [TABLE, { kind: "editor-text", tab: TAB, range: RANGE, whole: false, text: "SELECT 1" }], []],
    ["a failed query", [{ kind: "query-error", tab: TAB, statement: "SELECT nme", message: "no column" }], []],
    ["a table", [TABLE], ["query-not-run"]],
    ["a result", [{ kind: "result", tab: TAB, statement: "SELECT 1" }], ["query-not-run"]],
  ])(
    "a written query is the answer where it can replace what was attached: %s",
    async (_what, attachments, notices) => {
      const text = "The correct query:\n```sql\nSELECT name FROM employees\n```";
      const run = await drive([answersProse(text), answersProse(text)], { attachments });
      expect(noticesOf(run.events)).toEqual(notices);
      expect(run.turns).toBe(notices.length + 1);
      expect(endingOf(run.events).answerText).toBe(text);
    },
  );

  test("an earlier ask for something else uses none of these up", async () => {
    const announced = answersProse("Let me count them.");
    const written = answersProse("```sql\nSELECT count(*) FROM employees\n```");
    const done = answersProse("Engineering, 41.");
    const afterEmpty = await drive([reads(), answersProse(""), announced, done]);
    expect(noticesOf(afterEmpty.events)).toEqual(["answer-due", "announced-call"]);
    expect(endingOf(afterEmpty.events).answerText).toBe("Engineering, 41.");
    const writtenAfterEmpty = await drive([answersProse(""), written, done]);
    expect(noticesOf(writtenAfterEmpty.events)).toEqual(["answer-due", "query-not-run"]);
    expect(endingOf(writtenAfterEmpty.events).answerText).toBe("Engineering, 41.");
    // Past the ceiling the run holds no tool to make the call with, so it is told to answer and not to call.
    const twelve = Array.from({ length: 12 }, (_, at) => reads(`SELECT ${at} FROM employees`, `call_${at}`));
    const afterCeiling = await drive([...twelve, announced, done]);
    expect(noticesOf(afterCeiling.events)).toEqual(["answer-due", "announced-call"]);
    expect(endingOf(afterCeiling.events).answerText).toBe("Engineering, 41.");
    expect(promptText(afterCeiling.sent.at(-1) as Turn)).not.toContain("Make that tool call now");
  });

  test("a resumed run knows what it was asked before its process died", async () => {
    const run = await openEvalRun({ verifier: "agent-investigation.2" });
    runs.push(run);
    await expect(run.drive([answersProse("Let me count them.")])).rejects.toThrow();
    const outcome = await run.driveModel(await modelOver(scriptedModel(answersProse("Let me count them.")).fetch));
    expect(noticesOf(outcome.events)).toEqual(["announced-call"]);
    expect(outcome.verdict).toEqual(ANSWERED);
  });

  test("a reply that is only JSON is asked about once, and is the answer when it comes again", async () => {
    const json = JSON.stringify([{ department: "Engineering", headcount: 41 }]);
    const fenced = `\`\`\`json\n${json}\n\`\`\``;
    for (const reply of [json, fenced, "[]", JSON.stringify({ name: "compose_report", arguments: {} })]) {
      const run = await drive([answersProse(reply), reads(), answersProse("Engineering, 41.")]);
      expect(noticesOf(run.events), reply).toEqual(["json-reply"]);
      expect(endingOf(run.events).answerText).toBe("Engineering, 41.");
    }
    const wanted = await drive([reads(), answersProse(json), answersProse(fenced)]);
    expect(wanted.sent.at(-1)?.transcript).toContain("If the person asked for JSON, give it again in a fenced block.");
    expect(wanted.verdict).toEqual(ANSWERED);
    expect(endingOf(wanted.events).answerText).toBe(fenced);
    // Without a turn left to ask in, nobody knows that it was not wanted.
    const last = await drive([reads(), answersProse(json)], {}, { maxTurns: 2 });
    expect(last.verdict).toEqual(ANSWERED);
    // A text with an object in it is an answer.
    const shown = await drive([reads(), answersProse(`The settings are:\n${fenced}`)]);
    expect(noticesOf(shown.events)).toEqual([]);
  });

  test("a reply that is only a pair of brackets is asked about once, and is the answer when it comes again", async () => {
    // Measured: Qwen3.6 wrote a value of the result where its name belongs, and that was all the person saw.
    for (const reply of ["[2026-11-01]", "[Ankara, Bursa]", "[There is no such customer.]"]) {
      const run = await drive([reads(), answersProse(reply), answersProse("Engineering, 41.")]);
      expect(noticesOf(run.events), reply).toEqual(["json-reply"]);
      expect(promptText(run.sent.at(-1) as Turn)).toContain("Your last turn holds only a text in brackets");
      expect(endingOf(run.events).answerText).toBe("Engineering, 41.");
      // Nobody but the model knows whether it was meant, so what it writes again is not taken from the person.
      const again = await drive([reads(), answersProse(reply), answersProse(reply)]);
      expect(again.verdict).toEqual(ANSWERED);
      expect(endingOf(again.events).answerText).toBe(reply);
      const last = await drive([reads(), answersProse(reply)], {}, { maxTurns: 2 });
      expect(last.verdict).toEqual(ANSWERED);
    }
    // An empty turn does not use the ask up, and the ask uses none of an empty turn's.
    const answer = answersProse("Engineering, 41.");
    const later = await drive([reads(), answersProse(""), answersProse("[Ankara]"), answer]);
    expect(noticesOf(later.events)).toEqual(["answer-due", "json-reply"]);
    const silent = await drive([reads(), answersProse("[Ankara]"), answersProse(""), answersProse(""), answer]);
    expect(noticesOf(silent.events)).toEqual(["json-reply", "answer-due", "answer-due"]);
    expect(silent.verdict).toEqual(ANSWERED);
    // Where the name of the result follows, the brackets do not stand in its place.
    const named = await drive([reads(), answersProse("[Ankara]\n[r1]")]);
    expect(noticesOf(named.events)).toEqual([]);
    expect(endingOf(named.events)).toMatchObject({ answerText: "[Ankara]", answerResult: { resultId: "r1" } });
    // One that names a tool announces a call.
    const call = await drive([answersProse("[run_read_query]"), reads(), answersProse("Engineering, 41.")]);
    expect(noticesOf(call.events)).toEqual(["announced-call"]);
  });

  test("JSON that names a tool of the run is made as a call, and is never the answer", async () => {
    const call = { name: "run_read_query", arguments: { sql: "SELECT 2 FROM employees" } };
    for (const written of [call, [call]]) {
      const run = await drive([reads(), answersProse(JSON.stringify(written)), answersProse("Two.")]);
      expect(run.modelStatements).toHaveLength(2);
      expect(endingOf(run.events).answerText).toBe("Two.");
    }
  });

  test("bare arguments inside an answer are a part of it, and are not run", async () => {
    const shown = 'This would list them, and I did not run it:\n```json\n{"sql": "SELECT 1", "rationale": "list"}\n```';
    const run = await drive([answersProse(shown), answersProse(shown)]);
    expect(run.modelStatements).toEqual([]);
    expect(run.verdict).toEqual(ANSWERED);
    expect(endingOf(run.events).answerText).toBe(shown);
    // Behind a sentence they can also be a call the model meant to make, so that is asked once.
    expect(noticesOf(run.events)).toEqual(["announced-call"]);
    const meant = await drive([answersProse(shown), reads(), answersProse("Engineering, 41.")]);
    expect(meant.modelStatements).toEqual([SQL]);
    expect(endingOf(meant.events).answerText).toBe("Engineering, 41.");
    for (const plain of [`${shown}\nIt reads one row.`, 'The settings are:\n```json\n{"size": 41}\n```']) {
      expect(noticesOf((await drive([answersProse(plain)])).events), plain).toEqual([]);
    }
    // A reply that is the object and nothing else is still a call, as it is for a run that files a report.
    for (const alone of [
      '{"sql": "SELECT 1", "rationale": "list"}',
      '```json\n{"sql": "SELECT 1", "rationale": "list"\n```',
    ]) {
      const called = await drive([answersProse(alone), answersProse("One.")]);
      expect(called.modelStatements, alone).toEqual(["SELECT 1"]);
      expect(endingOf(called.events).answerText).toBe("One.");
    }
  });

  test("the same bare arguments are made as a call once, and are the answer when they come again", async () => {
    const reply = '```json\n{"tables": ["employees"]}\n```';
    const run = await drive([reads(), ...Array.from({ length: 20 }, () => answersProse(reply))]);
    expect(run.verdict).toEqual(ANSWERED);
    expect(endingOf(run.events).answerText).toBe(reply);
    // The first is a call. The same again is not made a second time: it can be the JSON the person asked for.
    expect(run.turns).toBe(4);
    expect(run.sent[2]?.transcript).toContain("The server ran describe_tables");
    expect(noticesOf(run.events)).toEqual(["json-reply"]);
    expect(run.sent.at(-1)?.transcript).toContain("If the person asked for JSON, give it again in a fenced block.");
  });

  test("bare arguments are made again after another call, for a query and for a page of a result", async () => {
    const page = (from: number) => answersProse(JSON.stringify({ result: "r1", from, rows: 3 }));
    const query = (sql: string) => answersProse(JSON.stringify({ sql, rationale: "list" }));
    const ran = (run: { readonly sent: readonly Turn[] }, tool: string) =>
      (run.sent.at(-1)?.transcript ?? "").split(`The server ran ${tool}`).length - 1;
    const pages = await drive([reads(), page(1), page(4), page(1), answersProse("Listed.")]);
    expect(ran(pages, "read_result")).toBe(3);
    const queries = await drive([query("SELECT 1"), query("SELECT 2"), query("SELECT 1"), answersProse("Listed.")]);
    expect(ran(queries, "run_read_query")).toBe(3);
    // A call through the tool channel stands between them as well.
    const native = await drive([query("SELECT 1"), reads(), query("SELECT 1"), answersProse("Listed.")]);
    expect(ran(native, "run_read_query")).toBe(2);
    for (const run of [pages, queries, native]) {
      expect(noticesOf(run.events)).toEqual([]);
      expect(endingOf(run.events).answerText).toBe("Listed.");
    }
  });

  test("a run that files a report makes the same bare arguments every time", async () => {
    const query = answersProse('{"sql": "SELECT 1", "rationale": "list"}');
    const run = await drive(
      [query, query, answersProse("One.")],
      { verifier: "agent-investigation.1" },
      { maxTurns: 3 },
    );
    expect((run.sent.at(-1)?.transcript ?? "").split("The server ran run_read_query")).toHaveLength(3);
  });

  test("a question before the arguments is an answer: the person decides", async () => {
    const asks = 'Shall I run this for you?\n```json\n{"sql": "SELECT 1", "rationale": "list"}\n```';
    const run = await drive([answersProse(asks)]);
    expect(run.modelStatements).toEqual([]);
    expect(noticesOf(run.events)).toEqual([]);
    expect(endingOf(run.events).answerText).toBe(asks);
  });

  test("a tool the request did not offer takes no arguments out of a reply", async () => {
    const twelve = Array.from({ length: 12 }, (_, at) => reads(`SELECT ${at} FROM employees`, `call_${at}`));
    const reply = '{"tables": ["employees"]}';
    const run = await drive([...twelve, answersProse(reply), answersProse(reply)]);
    expect(toolsOf(run.sent.at(-1))).toEqual(["read_result"]);
    expect(noticesOf(run.events)).toEqual(["answer-due", "json-reply"]);
    expect(endingOf(run.events).answerText).toBe(reply);
    const behindWords = `These hold people:\n\`\`\`json\n${reply}\n\`\`\``;
    const shown = await drive([...twelve, answersProse(behindWords)]);
    expect(noticesOf(shown.events)).toEqual(["answer-due"]);
    expect(endingOf(shown.events).answerText).toBe(behindWords);
  });

  test("JSON in the shape of a call that no tool can be named for is never the answer", async () => {
    for (const sql of ["SELECT count(*) FROM employees", "DELETE FROM employees"]) {
      const bare = JSON.stringify({ sql });
      const fenced = `\`\`\`json // the call\n${bare}\n\`\`\``;
      for (const reply of [bare, `\`\`\`json\n${bare}\n\`\`\``, fenced, bare.slice(0, -1)]) {
        const run = await drive([answersProse(reply), answersProse(reply)]);
        expect(noticesOf(run.events), reply).toEqual(["json-reply"]);
        // It would not be the answer a second time, so it is not asked for again.
        expect(run.sent.at(-1)?.transcript).toContain("If you meant to call a tool, call it now.");
        expect(run.sent.at(-1)?.transcript).not.toContain("give it again");
        expect(run.modelStatements).toEqual([]);
        expect(run.stopReason).toBe("model-stopped");
        expect(run.verdict).toEqual(UNANSWERED);
      }
    }
    const last = await drive([reads(), answersProse('{"sql": "SELECT 1"}')], {}, { maxTurns: 2 });
    expect(last.verdict).toEqual(UNANSWERED);
  });

  test("in the last turns nothing but the answer is asked for", async () => {
    const done = answersProse("Engineering, 41.");
    const lastWords = async (reply: string) => {
      const run = await drive([reads(), answersProse(reply), done], {}, { maxTurns: 3 });
      expect(noticesOf(run.events)[0]).toBe("report-reserve");
      expect(endingOf(run.events).answerText).toBe("Engineering, 41.");
      return promptText(run.sent.at(-1) as Turn).split("treat this as your last turn").length - 1;
    };
    expect(await lastWords("Let me check one more thing.")).toBe(2);
    expect(await lastWords("[]")).toBe(2);
    const announced = await drive([answersProse("Let me count them."), done], {}, { maxTurns: 2 });
    expect(promptText(announced.sent.at(-1) as Turn)).not.toContain("Make that tool call now");
    const json = await drive([reads(), answersProse("[]"), done], {}, { maxTurns: 3 });
    expect(promptText(json.sent.at(-1) as Turn)).toContain("If the person asked for JSON, give it again");
    const unreadable = (): never => {
      throw new LLMStreamError("error parsing tool call: raw='Now {', err=invalid character 'N'", "openai");
    };
    const args = await drive([answersProse('{"sql": "SELECT 1"}'), done], {}, { maxTurns: 2 });
    expect(noticesOf(args.events)).toEqual(["report-reserve", "json-reply"]);
    expect(promptText(args.sent.at(-1) as Turn)).not.toContain("give it again");
    // In a run of two turns the first is in the reserve already.
    const callAsText = `\`\`\`\nrun_read_query(sql="${SQL}")\n\`\`\``;
    for (const [notice, reply] of [
      ["query-not-run", answersProse("```sql\nSELECT count(*) FROM employees\n```")],
      ["answer-due", answersProse("")],
      ["model-output-limit", cutAt("")],
      ["model-output-limit", cutAt("Let me count them")],
      ["tool-call-as-text", answersProse(callAsText)],
      ["tool-call-unreadable", unreadable],
      ["turn-cut-off", () => new Promise<Response>(() => {})],
    ] as const) {
      const run = await drive(
        [reply, done],
        {},
        { maxTurns: 2, turnTimeoutMs: notice === "turn-cut-off" ? 200 : 60_000 },
      );
      expect(noticesOf(run.events)).toEqual(["report-reserve", notice]);
      const asked = promptText(run.sent.at(-1) as Turn);
      expect(asked.split("treat this as your last turn"), notice).toHaveLength(3);
      expect(asked).not.toMatch(
        /Run it now with your tool|make the tool call you need|make one tool call|Make the (?:same )?call again/i,
      );
    }
  });

  /** What Qwen3.6 wrote until the time for one reply was over. */
  const CIRCLES = (
    "But without a history table, I cannot determine this. Let me try to run a query to see if there is any table that tracks segment changes. " +
    "I will search for tables with that word in the name before I answer the question. "
  ).repeat(60);
  /** An answer that looks the same and is none. */
  const EQUAL_ROWS = `| status |\n| --- |\n${"| delivered |\n".repeat(400)}`.trim();

  test("a reply that writes in circles is stopped, and asked for again", async () => {
    const circles = answersProse(...(CIRCLES.match(/[^ ]* /g) ?? []));
    const run = await drive([circles, answersProse("No table keeps the history of a segment.")]);

    expect(run).toMatchObject({ status: "succeeded", stopReason: "answered-in-text", turns: 2 });
    expect(noticesOf(run.events)).toEqual(["reply-repeats"]);
    expect(endingOf(run.events).answerText).toBe("No table keeps the history of a segment.");
    const asked = promptText(run.sent[1] as Turn);
    expect(asked).toContain("wrote the same passage over and over");
    // An honest list of lines that are alike keeps its content, and a run that ends in text files no report.
    expect(asked).toContain("where many lines are alike, write one of them and say how many there are");
    expect(asked).not.toContain("compose_report");
    expect(asked).not.toContain("any table that tracks segment changes");
    // The model server stops writing only when its request is ended.
    expect(run.sent.map(({ signal }) => signal?.aborted)).toEqual([true, false]);
  });

  test("a reply that only looks like it is taken whole when it comes again, and where no turn or no time is left", async () => {
    const rows = answersProse(...(EQUAL_ROWS.match(/[^\n]*\n?/g) ?? []));
    const again = await drive([rows, rows]);
    expect(noticesOf(again.events)).toEqual(["reply-repeats"]);
    expect(again.verdict).toEqual(ANSWERED);
    expect(endingOf(again.events).answerText).toBe(EQUAL_ROWS);
    const { runDeadlineMs } = AGENT_WORKFLOW_BUDGETS.investigation;
    for (const left of [{ maxTurns: 1 }, { spentMs: runDeadlineMs - AGENT_REPORT_RESERVE_MS + 1_000 }]) {
      const last = await drive([rows], {}, left);
      expect(noticesOf(last.events), JSON.stringify(left)).not.toContain("reply-repeats");
      expect(endingOf(last.events).answerText).toBe(EQUAL_ROWS);
    }
  });

  test("a run that files a report keeps its own words in the last turns", async () => {
    const written = `\`\`\`\nrun_read_query(sql="${SQL}")\n\`\`\``;
    const run = await drive(
      [answersProse(written), answersProse("Engineering.")],
      { verifier: "agent-investigation.1" },
      { maxTurns: 2 },
    );
    expect(noticesOf(run.events).slice(0, 2)).toEqual(["report-reserve", "tool-call-as-text"]);
    const asked = promptText(run.sent.at(-1) as Turn);
    expect(asked).toContain("Make the same call again as a tool call");
    expect(asked).not.toContain("Answer now, in text");
  });

  test("a plan is given its name only, and no rows the person would see", async () => {
    const answer = async () => ({
      rows: Array.from({ length: 12 }, () => ({ "QUERY PLAN": "[]" })),
      fields: ["QUERY PLAN"],
      rowCount: 12,
      executionTime: 1,
    });
    const plan = (id: string) => callsTool("inspect_plan", { sql: SQL }, id);
    const again = callsTool("read_result", { result: "r1" }, "call_2");
    const run = await drive([plan("call_1"), again, plan("call_3"), answersProse("It scans.")], { answer });
    const told = run.sent.at(-1)?.transcript ?? "";
    expect(told.split("This is result r1.")).toHaveLength(4);
    expect(told).not.toContain("The person sees");
  });

  test("a call written as text is made where it can be read, and is not shown as the answer", async () => {
    const written = JSON.stringify({ name: "run_read_query", arguments: { sql: SQL, rationale: "count" } });
    const run = await drive([answersProse(written), answersProse("Engineering.")]);
    expect(run.modelStatements).toEqual([SQL]);
    expect(endingOf(run.events).answerText).toBe("Engineering.");
  });

  test("a call written as text that cannot be read is asked for as a call, and is never the answer", async () => {
    const written = `\`\`\`\nrun_read_query(sql="${SQL}")\n\`\`\``;
    const run = await drive([answersProse(written), reads(), answersProse("Engineering.")]);
    expect(noticesOf(run.events)).toEqual(["tool-call-as-text"]);
    expect(run.verdict).toEqual(ANSWERED);
    const twice = await drive([answersProse(written), answersProse(written)]);
    expect(twice.verdict).toEqual(UNANSWERED);
  });
});

describe("a reply the model server cut", () => {
  test("keeps its text and says so", async () => {
    const run = await drive([reads(), cutAt("Engineering has the most, and after")]);
    expect(run.verdict).toEqual(ANSWERED);
    expect(endingOf(run.events)).toMatchObject({
      answerText: "Engineering has the most, and after",
      answerFacts: [{ kind: "reply-cut" }],
    });
  });

  test("with nothing in it is asked to write less, in words that name no report", async () => {
    const run = await drive([reads(), cutAt(""), answersProse("Engineering.")]);
    expect(noticesOf(run.events)).toEqual(["model-output-limit"]);
    expect(promptText(run.sent[2] as Turn)).not.toContain("compose_report");
    expect(run.verdict).toEqual(ANSWERED);
  });
});

describe("a run that has read enough", () => {
  test("keeps only the tool that costs no query, and is asked for its answer", async () => {
    const many = Array.from({ length: 40 }, (_, at) => reads(`SELECT ${at} FROM employees`, `call_${at}`));
    let asked = false;
    const script = many.map((read): ScriptedTurn => (turn) => {
      if (!toolsOf(turn).includes("run_read_query")) {
        asked = true;
        expect(toolsOf(turn)).toEqual(["read_result"]);
        return chatTextStream("Engineering.");
      }
      return read(turn);
    });
    const run = await drive(script);
    expect(asked).toBe(true);
    expect(run.verdict).toEqual(ANSWERED);
    expect(noticesOf(run.events)).not.toContain("report-reminder");
  });
});

describe("a run whose time is almost used up", () => {
  test("is asked for its answer and never for a report, also in what the ledger keeps of the refusal", async () => {
    const run = await drive(
      [reads(), answersProse("I could not read it.")],
      {},
      { spentMs: AGENT_WORKFLOW_BUDGETS.investigation.runDeadlineMs - (AGENT_MINIMUM_CALL_MS - 50) },
    );
    const refused = run.events.find((event) => event.kind === "tool-refused");
    expect(refused).toMatchObject({ refusal: { class: "not-sent", reasonCode: "INSUFFICIENT_TIME_REMAINING" } });
    expect(JSON.stringify(refused)).toContain("answer now, in text");
    expect(JSON.stringify([run.sent, run.events])).not.toContain("compose_report");
    expect(run.verdict).toEqual(ANSWERED);
  });
});

describe("a run resumed after its process died", () => {
  test("is told the day its question was asked on", async () => {
    const written = fs.readFileSync(`${FIXTURES}/pre-text-answer-unfinished-ledger.ndjson`, "utf8");
    const askedAt = Date.parse("2026-11-05T12:00:00Z");
    // Under a name of its own, because a run that ended takes no further entries in this process. The first line of a
    // ledger says when its run was opened.
    const ledger = written
      .replaceAll(/arun_[0-9a-f]+/g, `arun_${"0".repeat(32)}`)
      .replace(/"atMs":\d+/, `"atMs":${askedAt}`);
    const run = await drive([answersProse("It is so."), answersProse("It is so.")], { ledger });
    expect(promptText(run.sent[0] as Turn)).toContain(`(${calendarNote(askedAt)})`);
  });

  test("ends in text, and its earlier read is the evidence", async () => {
    const run = await openEvalRun({ verifier: "agent-investigation.2" });
    runs.push(run);
    await expect(run.drive([reads()])).rejects.toThrow();
    const next = scriptedModel(answersProse("Engineering [r1]."));
    const outcome = await run.driveModel(await modelOver(next.fetch));
    expect(outcome.verdict).toEqual(ANSWERED);
    expect(endingOf(outcome.events).answerResult?.resultId).toBe("r1");
    expect(next.turns[0]?.transcript).not.toMatch(/compose_report|citable|Cite /);
  });
});

describe("the other workflows and the old rule", () => {
  test("a run the release before left unfinished files its report and is judged by its own rule", async () => {
    // Written by the code of commit 7a1727395c, whose process stopped after the first read.
    const ledger = fs.readFileSync(`${FIXTURES}/pre-text-answer-unfinished-ledger.ndjson`, "utf8");
    const [, correlationId] = /"correlationId":"([^"]+)"/.exec(ledger) ?? [];
    const run = await drive(
      [
        answersProse("Engineering has the most."),
        callsTool("compose_report", {
          claims: [{ claim: "Engineering has the most.", evidence: [{ source: "artifact", correlationId }] }],
        }),
      ],
      { ledger },
    );
    expect(toolsOf(run.sent[0])).toContain("compose_report");
    // The old notice of a drive that stopped without reading: the text did not end the run.
    expect(noticesOf(run.events)).toEqual(["unread-stop"]);
    expect(run.stopReason).toBe("report-composed");
    expect(run.verdict).toEqual({ outcome: "answered", verifier: "agent-investigation.1", unmet: [] });
  });

  test("a text does not end them as an answer", async () => {
    for (const workflowType of ["query-optimization", "database-assessment", "operations", "data-analysis"] as const) {
      const run = await drive([answersProse("It is so."), answersProse("It is so."), answersProse("It is so.")], {
        workflowType,
        verifier: undefined,
      });
      expect(run.verdict.outcome, workflowType).toBe("unanswered");
      expect(endingOf(run.events), workflowType).not.toHaveProperty("answerText");
      expect(toolsOf(run.sent[0]), workflowType).toContain("compose_report");
    }
    const old = await drive([answersProse("It is so."), answersProse("It is so.")], { verifier: undefined });
    expect(old.verdict).toEqual({ outcome: "unanswered", verifier: "agent-investigation.1", unmet: ["no-report"] });
  });
});
