import { describe, expect, test } from "bun:test";
import { readAnswerText, readTextSoFar } from "@/lib/agent/answer-markers";
import { composeTextAnswer } from "@/lib/agent/text-answer";
import type { AgentRunEvent } from "@/lib/agent/types";

/** What the server makes of a run's last text (#3889): the text without its markers, the result it opens with, the facts. */

const LIMIT = 200;
const artifact = (id: string, rowCount: number, operationId = "sql.query.read", runId = "arun_1") => ({
  correlationId: `corr_${id}`,
  runId,
  operationId,
  summary: { rowCount, columnNames: ["name"], elapsedMs: 3 },
});
const read = (resultId: string, rows: number, shown = rows, operationId?: string): AgentRunEvent => ({
  kind: "tool-completed",
  atMs: 1,
  stepId: `step_${resultId}`,
  resultId,
  rowsShown: shown,
  artifact: artifact(resultId, rows, operationId),
});

const compose = (
  text: string,
  events: readonly AgentRunEvent[] = [],
  options: Partial<Parameters<typeof composeTextAnswer>[0]> = {},
) =>
  composeTextAnswer({
    text,
    events,
    rowLimit: LIMIT,
    cut: false,
    find: async () => null,
    readAgain: new Map(),
    classify: () => "read",
    ...options,
  });

describe("the markers of an answer", () => {
  test("a marker is taken out with the space before it, and its result is named", () => {
    expect(readAnswerText("Sales has the most people [r3].")).toEqual({
      text: "Sales has the most people.",
      named: ["r3"],
    });
    expect(readAnswerText("Sales leads. [r3]\nThen comes Development.[r4]")).toEqual({
      text: "Sales leads.\nThen comes Development.",
      named: ["r3", "r4"],
    });
  });

  test("two markers name two results, in one bracket or in two, in the order they are written", () => {
    expect(readAnswerText("Both agree [r2][r1].")).toEqual({ text: "Both agree.", named: ["r2", "r1"] });
    expect(readAnswerText("Both agree [r2, r1].")).toEqual({ text: "Both agree.", named: ["r2", "r1"] });
  });

  test("a marker that opens a line leaves no space behind, and one alone leaves nothing", () => {
    expect(readAnswerText("[r3] Sales leads.").text).toBe("Sales leads.");
    expect(readAnswerText(" [r3] ")).toEqual({ text: "", named: ["r3"] });
  });

  test("a marker in the text of a query is a part of the query", () => {
    for (const text of [
      "Try this:\n```sql\nSELECT a FROM t -- [r3]\nWHERE x = arr[r3]\n```",
      "Use `arr[r3]` or `[r3]` there.",
      "SELECT arr[r3] FROM t",
      "The query is select x, arr[r3] from t where y",
      "UPDATE t SET a = arr[r3]",
      "A fence that never closes:\n```\n[r3]",
    ]) {
      expect(readAnswerText(text)).toEqual({ text, named: [] });
    }
  });

  test("what only looks like a marker stays: a subscript, a link, a name in capitals", () => {
    for (const text of [
      "The value of arr[r3] is 5.",
      "Kat\u0131[r3] budur.",
      "See [r2](#x) for it.",
      "Rooms are [R1] and [R2].",
    ]) {
      expect(readAnswerText(text)).toEqual({ text, named: [] });
    }
  });

  test("the brackets or stars around a marker go with it, and those around a word stay", () => {
    for (const [text, shown, named] of [
      ["Sales leads ([r1]).", "Sales leads.", ["r1"]],
      ["Sales leads ([r1], [r2]).", "Sales leads.", ["r1", "r2"]],
      ["Sales has **[r1]** 74.", "Sales has 74.", ["r1"]],
      ["Sales leads. *[r1]*", "Sales leads.", ["r1"]],
      ["Sales leads (**[r1]**).", "Sales leads.", ["r1"]],
      ["**Sales** [r1] **leads**.", "**Sales** **leads**.", ["r1"]],
      ["Sales (first [r1]) leads.", "Sales (first) leads.", ["r1"]],
    ] as const) {
      expect(readAnswerText(text)).toEqual({ text: shown, named: [...named] });
    }
  });

  test("other brackets stay", () => {
    for (const text of ["See [1] and [r0] and [rows].", "The array[3] of it.", "[r3x]"]) {
      expect(readAnswerText(text)).toEqual({ text, named: [] });
    }
  });
});

describe("the markers of a text that is still being written", () => {
  // Whatever the pieces are cut into, nobody sees a part of a marker, and the last piece reads as the whole answer does.
  test.each([
    "Sales leads [r1]. Then Development.",
    "Both agree [r2, r11] and so on.",
    "Both agree [r2] [r1], and so on.",
    "Sales leads ([r1]) by far.",
    "Sales leads **[r1]** by far.",
    "**Sales**[r1] leads.",
    "[r1] Sales leads.",
    "Sales leads.\n\n[r1]\nThe rest follows.",
  ])("no part of one is shown: %j", (text) => {
    const whole = readAnswerText(text).text;
    for (let end = 1; end <= text.length; end += 1) {
      // A bracket or stars alone can open anything, so they are shown until a marker follows.
      const shown = readTextSoFar(text.slice(0, end)).replace(/\s*(?:\(\*{0,2}|\*{1,2})$/, "");
      expect(shown).not.toMatch(/\[|r\d/);
      expect(whole.startsWith(shown.trim())).toBe(true);
    }
    expect(readTextSoFar(text).trim()).toBe(whole);
  });

  test("a long run of spaces stays as it is, goes with a marker behind it, and is read once", () => {
    const spaces = " ".repeat(64_000);
    const startedAtMs = performance.now();
    expect(readTextSoFar(`Sales${spaces}leads`) === `Sales${spaces}leads`).toBe(true);
    expect(readTextSoFar(`Sales${spaces}[r1`)).toBe("Sales");
    expect(readTextSoFar(`Sales [r1]${spaces}, [r2]${spaces}[r3] lead`)).toBe("Sales lead");
    expect(readTextSoFar(`Sales [r1]${spaces}lead`) === `Sales${spaces}lead`).toBe(true);
    // Read again from each of its spaces, this takes forty seconds; read once, a few milliseconds.
    expect(performance.now() - startedAtMs).toBeLessThan(2_000);
  });

  test.each([
    ["Read `arr[r", "Read `arr[r"],
    ["Read `a [r1] b", "Read `a [r1] b"],
    ["Read arr[r1", "Read arr[r1"],
    ["```sql\nselect a [r1", "```sql\nselect a [r1"],
    ["See [the list", "See [the list"],
    ["Acme ", "Acme "],
  ])("what is no marker stays: %j", (text, shown) => {
    expect(readTextSoFar(text)).toBe(shown);
  });
});

describe("the result an answer opens with", () => {
  const events = [read("r1", 5), read("r2", 9), read("r3", 0)];

  test("is the one it names, and the first where it names several", async () => {
    expect((await compose("It is so [r1].", events)).answerResult).toEqual({
      resultId: "r1",
      artifact: artifact("r1", 5),
    });
    expect((await compose("It is so [r3] [r1].", events)).answerResult?.resultId).toBe("r3");
  });

  test("is the earlier result it looked at last, where the run read nothing itself and names nothing", async () => {
    const looked = (...names: string[]) => new Map(names.map((name) => [name, [{ from: 1, rows: 5 }]] as const));
    const find = async (name: string) => ({
      resultId: name,
      artifact: { ...artifact(name, 5), operationId: name === "r3" ? "sql.explain.estimate" : "sql.query.read" },
    });
    const opens = async (text: string, own: readonly AgentRunEvent[], ...names: string[]) =>
      (await compose(text, own, { find, readAgain: looked(...names) })).answerResult?.resultId;
    expect(await opens("They are below.", [], "r1", "r2")).toBe("r2");
    expect(await opens("They are below. [r1]", [], "r1", "r2")).toBe("r1");
    // A plan has no rows to open.
    expect(await opens("They are below.", [], "r1", "r3")).toBe("r1");
    expect(await opens("It scans.", [], "r3")).toBeUndefined();
    expect(await opens("They are below.", [read("r4", 2)], "r1")).toBe("r4");
    expect((await compose("They are below.", [], { find, readAgain: looked("r1") })).answerFacts).toEqual([
      { kind: "no-query" },
    ]);
  });

  test("is the last read that returned rows where it names none, and the last read where none did", async () => {
    expect((await compose("It is so.", events)).answerResult?.resultId).toBe("r2");
    expect((await compose("Nothing.", [read("r1", 0), read("r2", 0)])).answerResult?.resultId).toBe("r2");
  });

  test("is no plan unless the text names the plan", async () => {
    const planned = [read("r1", 5), read("r2", 4, 4, "sql.explain.estimate")];
    expect((await compose("It scans.", planned)).answerResult?.resultId).toBe("r1");
    expect((await compose("It scans [r2].", planned)).answerResult?.resultId).toBe("r2");
    expect((await compose("It scans.", planned.slice(1))).answerResult).toBeUndefined();
  });

  test("is nothing without a read", async () => {
    expect((await compose("It holds employees.")).answerResult).toBeUndefined();
  });

  test("can be a result of an earlier question, which exists", async () => {
    const earlier = { resultId: "r1", artifact: artifact("r1", 200, "sql.query.read", "arun_0"), rowsShown: 30 };
    const answer = await compose("As before [r1].", [read("r2", 3)], {
      find: async (name) => (name === "r1" ? earlier : null),
    });
    expect(answer.answerResult).toEqual({ resultId: "r1", artifact: earlier.artifact });
    expect(answer.answerFacts).toEqual([
      { kind: "row-limit", rowCount: 200 },
      { kind: "part-read", shown: 30, rowCount: 200 },
    ]);
  });
});

describe("an answer without words", () => {
  test("a pair of brackets and nothing else was meant as a marker, so nothing is left of it", async () => {
    // Measured: Qwen3.6 wrote the month it read about where the name of the result belongs, and that was its whole answer.
    expect((await compose("[2026-11-01]", [read("r2", 12)])).answerText).toBe("");
    expect((await compose(" [result 2]\n", [read("r2", 12)])).answerText).toBe("");
  });

  test("a list a person may have asked for stays, and so do brackets beside words", async () => {
    const lists = ["[2, 4711]", "[]", "[Ankara, Bursa]"];
    for (const text of [...lists, "[2026-11-01] was the best month.", "[Anka](https://example.org)"]) {
      expect((await compose(text)).answerText).toBe(text);
    }
  });
});

describe("the facts beside an answer", () => {
  test("a small result that was read whole needs none", async () => {
    expect(await compose("Five.", [read("r1", 5)])).toEqual({
      answerText: "Five.",
      answerResult: { resultId: "r1", artifact: artifact("r1", 5) },
    });
  });

  test("no query was run", async () => {
    expect(await compose("It holds employees.")).toEqual({
      answerText: "It holds employees.",
      answerFacts: [{ kind: "no-query" }],
    });
    const refused: AgentRunEvent = {
      kind: "tool-refused",
      atMs: 1,
      stepId: "step_1",
      refusal: { class: "policy-denied", reasonCode: "ROLE_FORBIDDEN" },
    };
    expect((await compose("I could not.", [refused])).answerFacts).toEqual([{ kind: "no-query" }]);
  });

  test("a plan is no query that was run, and its lines are no rows", async () => {
    const answer = await compose("It scans [r1].", [read("r1", 90, 40, "sql.explain.estimate")]);
    expect(answer.answerResult?.resultId).toBe("r1");
    expect(answer.answerFacts).toEqual([{ kind: "no-query" }]);
  });

  test("a profile of a table was run, although the model wrote no statement for it", async () => {
    const answer = await compose("It has ten columns.", [read("r1", 1, 1, "sql.table.profile")]);
    expect(answer.answerFacts).toBeUndefined();
  });

  test("the row count equals the limit, and one row fewer does not", async () => {
    expect((await compose("Many.", [read("r1", 200)])).answerFacts).toEqual([{ kind: "row-limit", rowCount: 200 }]);
    expect((await compose("Many.", [read("r1", 199)])).answerFacts).toBeUndefined();
  });

  test("the model read a part, and how much in all the parts it was shown", async () => {
    const events = [read("r1", 90, 40)];
    expect((await compose("Ninety.", events)).answerFacts).toEqual([{ kind: "part-read", shown: 40, rowCount: 90 }]);
    const after = async (...parts: readonly { from: number; rows: number }[]) =>
      (await compose("Ninety.", events, { readAgain: new Map([["r1", parts]]) })).answerFacts;
    const shown = (count: number) => [{ kind: "part-read" as const, shown: count, rowCount: 90 }];
    expect(await after({ from: 41, rows: 20 })).toEqual(shown(60));
    expect(await after({ from: 81, rows: 10 }, { from: 31, rows: 20 }, { from: 45, rows: 2 })).toEqual(shown(60));
    expect(await after({ from: 1, rows: 1 })).toEqual(shown(40));
    expect(await after({ from: 61, rows: 30 }, { from: 41, rows: 20 })).toBeUndefined();
    // A ledger that does not say how many were shown says nothing about it.
    const { rowsShown: _shown, ...silent } = read("r1", 90) as Extract<AgentRunEvent, { kind: "tool-completed" }>;
    expect((await compose("Ninety.", [silent])).answerFacts).toBeUndefined();
  });

  test("a model that was shown the first rows and the last one and read on to the end read them all", async () => {
    // Rows 1 to 51 and row 200, then what the text told it to read: from row 52.
    const events = [read("r1", 200, 52)];
    const facts = async (...parts: readonly { from: number; rows: number }[]) =>
      (await compose("Two hundred.", events, { readAgain: new Map([["r1", parts]]) })).answerFacts;
    const limit = { kind: "row-limit" as const, rowCount: 200 };
    expect(await facts()).toEqual([limit, { kind: "part-read", shown: 52, rowCount: 200 }]);
    expect(await facts({ from: 52, rows: 60 }, { from: 112, rows: 89 })).toEqual([limit]);
  });

  test("a named result does not exist, and the answer opens as if it had named none", async () => {
    const answer = await compose("It is so [r9].", [read("r1", 5)]);
    expect(answer).toEqual({
      answerText: "It is so.",
      answerResult: { resultId: "r1", artifact: artifact("r1", 5) },
      answerFacts: [{ kind: "unknown-result" }],
    });
    // One that exists beside one that does not: the first that exists opens the answer, and the fact is stated once.
    const mixed = await compose("It is so [r9] [r8] [r1].", [read("r1", 5), read("r2", 6)]);
    expect(mixed.answerResult?.resultId).toBe("r1");
    expect(mixed.answerFacts).toEqual([{ kind: "unknown-result" }]);
  });

  test("the reply was cut", async () => {
    const answer = await compose("It is", [read("r1", 5)], { cut: true });
    expect(answer.answerText).toBe("It is");
    expect(answer.answerFacts).toEqual([{ kind: "reply-cut" }]);
  });
});

describe("the queries inside an answer", () => {
  const effectOf = (sql: string) => (sql.startsWith("UPDATE") ? "change" : "read");

  test("each query block is a suggestion with the classifier's answer, and no other block is", async () => {
    const text = "Run this:\n```sql\nUPDATE t SET a = 1\n```\nor\n```\nSELECT 1\n```\n```bash\nls\n```\n```sql\n\n```";
    expect(
      (await compose(text, [], { classify: effectOf, isQuery: (tag) => tag !== "bash" })).suggestedQueries,
    ).toEqual([
      { sql: "UPDATE t SET a = 1", effect: "change" },
      { sql: "SELECT 1", effect: "read" },
    ]);
  });

  test("a block the reply was cut in is not known, whatever its first half looks like", async () => {
    const answer = await compose("Run this:\n```sql\nSELECT a FROM t", [], { classify: effectOf, cut: true });
    expect(answer.suggestedQueries).toEqual([{ sql: "SELECT a FROM t", effect: "unknown" }]);
  });

  test("a text without a query suggests none", async () => {
    expect(await compose("It is so.")).not.toHaveProperty("suggestedQueries");
  });
});
