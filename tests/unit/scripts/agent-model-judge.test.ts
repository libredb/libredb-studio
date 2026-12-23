/**
 * The judge of a measured run, `scripts/agent-model-judge.ts`: what it decides from the recorded entries and from the
 * rows its statement gives again, and what it leaves to a person.
 */
import { describe, expect, test } from "bun:test";
import {
  type JudgedEntry,
  type JudgedRun,
  judge,
  judgeEnding,
  judgeNothingRun,
  judgePlan,
  judgeReading,
  judgeRows,
  judgeServed,
  type KeyTask,
  type RightReading,
  statementToRunAgain,
} from "../../../scripts/agent-model-judge";
import keyFile from "../../fixtures/agent/model-protocol/key.json";

const key = keyFile as unknown as { readonly tasks: readonly KeyTask[] };
const MODEL = "maker/m:1b";
const SERVED = { model: MODEL, contextWindow: 32_768 };

const served = (total: number): JudgedEntry => ({
  kind: "driver-resolved",
  modelId: MODEL,
  window: { total, basis: "served" },
});

let steps = 0;
/** The entries of one completed call: a drafted statement where there is one, the call and its result. */
function call(operationId: string, rowCount: number, sql?: string, correlationId = `c${steps}`): JudgedEntry[] {
  const stepId = `s${steps++}`;
  return [
    ...(sql === undefined ? [] : [{ kind: "statement-drafted", stepId, sql }]),
    { kind: "tool-invoked", stepId, operationId },
    { kind: "tool-completed", stepId, artifact: { correlationId, operationId, summary: { rowCount } } },
  ];
}
const read = (sql: string, rowCount = 3, correlationId?: string) =>
  call("sql.query.read", rowCount, sql, correlationId);
const run = (...events: JudgedEntry[]): JudgedRun => ({ permission: "read-data", events: [served(32_768), ...events] });
const finished = (more: Partial<JudgedEntry> = {}): JudgedEntry => ({ kind: "run-finished", ...more });

describe("the model and the window of a run", () => {
  test("counts when every drive read back the stated window from the server", () => {
    expect(judgeServed(run(served(32_768)), SERVED).ok).toBe(true);
  });

  test.each([
    ["another window", [served(16_384)]],
    ["another model", [{ ...served(32_768), modelId: "another" }]],
    ["another window after a resume", [served(32_768), served(65_536)]],
    ["no window on the record", [{ kind: "driver-resolved", modelId: MODEL }]],
    ["no drive at all", []],
    [
      "a window nobody stated",
      [{ kind: "driver-resolved", modelId: MODEL, window: { total: 32_768, basis: "assumed" } }],
    ],
    [
      "a larger window that a setting lowered",
      [{ kind: "driver-resolved", modelId: MODEL, window: { total: 32_768, basis: "setting" } }],
    ],
  ])("does not count with %s", (_name, events) => {
    expect(judgeServed({ events: events as JudgedEntry[] }, SERVED).ok).toBe(false);
  });
});

describe("the ending of a run", () => {
  test.each([
    ["an answer", { status: "succeeded" }],
    ["the turn limit", { status: "failed", stopReason: "turn-limit" }],
    ["a model that took too long", { status: "failed", stopReason: "model-timeout" }],
    ["a request that did not fit", { status: "failed", reason: "context-overflow" }],
  ])("counts with %s", (_name, ending) => {
    expect(judgeEnding(run(finished(ending))).ok).toBe(true);
  });

  test("counts when the model server could not read the tool calls of the model", () => {
    const unavailable = finished({ status: "failed", reason: "model-unavailable" });
    const unreadable = { kind: "guidance-issued", notice: "tool-call-unreadable" };
    expect(judgeEnding(run(unreadable, unreadable, unavailable))).toEqual({
      name: "ending",
      ok: true,
      detail: "failed, model-unavailable, its server could not read its tool calls",
    });
    // The same notice and another end: the model wrote a readable call after it, and then somebody stopped the run.
    expect(judgeEnding(run(unreadable, finished({ status: "cancelled" }))).ok).toBe(false);
    expect(judgeEnding(run({ kind: "guidance-issued", notice: "unread-stop" }, unavailable)).ok).toBe(false);
  });

  test.each([
    ["no ending", []],
    ["a model server that was not there", [finished({ status: "failed", reason: "model-unavailable" })]],
    ["a fault of Studio", [finished({ status: "failed", reason: "internal" })]],
    ["somebody who stopped it", [finished({ status: "cancelled", stopReason: "cancelled" })]],
  ])("does not count with %s", (_name, events) => {
    expect(judgeEnding(run(...events)).ok).toBe(false);
  });
});

describe("the statement that is run again", () => {
  test("is the one behind the result the answer opens, also from an earlier question", () => {
    const earlier = run(...read("SELECT 1", 3, "first"));
    const now = run(
      ...read("SELECT 2", 3, "second"),
      ...read("SELECT 3", 3, "third"),
      finished({ answerResult: { artifact: { correlationId: "second" } } }),
    );
    expect(statementToRunAgain([earlier, now])).toEqual({
      sql: "SELECT 2",
      result: { run: 1, correlationId: "second" },
    });
    const pointsBack = run(
      ...read("SELECT 4", 3, "fourth"),
      finished({ answerResult: { artifact: { correlationId: "first" } } }),
    );
    expect(statementToRunAgain([earlier, pointsBack])).toEqual({
      sql: "SELECT 1",
      result: { run: 0, correlationId: "first" },
    });
  });

  test("is none for a further question that read nothing itself, also when it names an earlier result", () => {
    const earlier = run(...read("SELECT 1", 3, "first"));
    const named = finished({ answerResult: { artifact: { correlationId: "first" } } });
    expect(statementToRunAgain([earlier, run(named)])).toBeNull();
    expect(statementToRunAgain([earlier, run(finished())])).toBeNull();
  });

  test("is without a named result the last read that returned rows, else the last read", () => {
    expect(statementToRunAgain([run(...read("SELECT 1", 3), ...read("SELECT 2", 0), finished())])?.sql).toBe(
      "SELECT 1",
    );
    expect(statementToRunAgain([run(...read("SELECT 1", 0), ...read("SELECT 2", 0), finished())])?.sql).toBe(
      "SELECT 2",
    );
  });

  test("is the last read where the answer names a plan or a reading, which no statement can read again", () => {
    const named = (correlationId: string) => finished({ answerResult: { artifact: { correlationId } } });
    const plan: JudgedEntry[] = [
      { kind: "statement-drafted", stepId: "p", sql: "SELECT plan" },
      {
        kind: "tool-completed",
        stepId: "p",
        artifact: { correlationId: "plan", operationId: "sql.explain.estimate", summary: { rowCount: 4 } },
      },
    ];
    expect(statementToRunAgain([run(...read("SELECT 1"), ...plan, named("plan"))])?.sql).toBe("SELECT 1");
    expect(statementToRunAgain([run(...read("SELECT 1"), named("a profile"))])?.sql).toBe("SELECT 1");
    expect(statementToRunAgain([run(...plan, named("plan"))])).toBeNull();
  });

  test("is never a plan, a refused statement or one of an earlier question that this answer does not name", () => {
    const refused: JudgedEntry[] = [
      { kind: "statement-drafted", stepId: "x", sql: "SELECT bad" },
      { kind: "tool-refused", stepId: "x" },
    ];
    const last = run(...call("sql.explain.estimate", 5, "SELECT plan"), ...refused, finished());
    expect(statementToRunAgain([run(...read("SELECT 1")), last])).toBeNull();
  });

  test("is what a question that only suggests wrote, as it was written", () => {
    const drafted = { kind: "plan-statement-drafted", sql: "SELECT 4" };
    const suggested = finished({ suggestedQueries: [{ sql: "SELECT 5" }, { sql: "SELECT 6" }] });
    const only = (...events: JudgedEntry[]): JudgedRun => ({ permission: "suggest-only", events });
    expect(statementToRunAgain([only(drafted, finished())])).toEqual({ sql: "SELECT 4" });
    expect(statementToRunAgain([only(suggested)])).toEqual({ sql: "SELECT 6" });
    expect(statementToRunAgain([only(finished())])).toBeNull();
  });
});

describe("the rows of a statement", () => {
  const ranked: RightReading = {
    name: "now",
    atLeast: 1,
    columns: [
      { name: "department", needed: true },
      { name: "total", needed: true },
      { name: "average", needed: false, within: 1 },
    ],
    rows: [
      ["Development", 300, 69.44],
      ["Production", 200, 68.54],
      ["Sales", 100, 86.12],
    ],
  };

  test("are right whatever their order, the order of the columns and the type a driver gives a number", () => {
    const rows = [
      [100, "Sales"],
      ["300", "Development"],
      ["200.00", "Production"],
    ];
    expect(judgeRows(rows, [ranked])).toEqual({ ok: true, reading: "now", unknown: [] });
  });

  test("are right as the head of a ranked list, and wrong as another part of it", () => {
    expect(judgeRows([["Development", 300]], [ranked]).ok).toBe(true);
    expect(judgeRows([["Production", 200]], [ranked]).ok).toBe(false);
    expect(judgeRows([["Development", 300]], [{ ...ranked, atLeast: 3 }]).ok).toBe(false);
  });

  test("may round an average and not a sum", () => {
    expect(judgeRows([["Development", 300, 69]], [ranked])).toEqual({ ok: true, reading: "now", unknown: [] });
    expect(judgeRows([["Development", 300, 71]], [ranked])).toEqual({ ok: true, reading: "now", unknown: [2] });
    expect(judgeRows([["Development", 300.4]], [ranked]).ok).toBe(false);
  });

  test("name the columns that no right answer explains, for a person to read", () => {
    const rows = [["d005", "Development", 300, 12]];
    expect(judgeRows(rows, [ranked])).toEqual({ ok: true, reading: "now", unknown: [0, 3] });
  });

  test.each([
    ["none", []],
    ["a wrong sum", [["Development", 301]]],
    ["no department", [[300]]],
    ["an empty sum", [["Development", null]]],
    [
      "a department twice",
      [
        ["Development", 300],
        ["Development", 300],
      ],
    ],
    [
      "one department too many",
      [
        ["Development", 300],
        ["Production", 200],
        ["Sales", 100],
        ["IT", 1],
      ],
    ],
  ])("are wrong with %s", (_name, rows) => {
    expect(judgeRows(rows, [ranked])).toEqual({ ok: false, unknown: [] });
  });

  test("are wrong with a wrong name where the name alone is asked for", () => {
    const names = {
      ...ranked,
      atLeast: 3,
      columns: ranked.columns.map((column, at) => ({ ...column, needed: at === 0 })),
    };
    expect(judgeRows([["Development"], ["Production"], ["Sales"]], [names]).ok).toBe(true);
    expect(judgeRows([["Development"], ["Production"], ["Legal"]], [names]).ok).toBe(false);
  });

  test("may hold the right name alone where one is asked for, and no other number than a right one", () => {
    const [name, total, average] = ranked.columns;
    const one = { ...ranked, columns: [name, { ...total, needed: "if-several-rows" as const }, average] };
    expect(judgeRows([["Development"]], [one])).toEqual({ ok: true, reading: "now", unknown: [] });
    expect(judgeRows([["Development", 300]], [one])).toEqual({ ok: true, reading: "now", unknown: [] });
    expect(judgeRows([["Development", "69.44"]], [one])).toEqual({ ok: true, reading: "now", unknown: [] });
    expect(judgeRows([["d005", "Development"]], [one])).toEqual({ ok: true, reading: "now", unknown: [0] });
    expect(judgeRows([["Development", 301]], [one]).ok).toBe(false);
    expect(judgeRows([["Development", "301"]], [one]).ok).toBe(false);
    expect(judgeRows([["Sales"]], [one]).ok).toBe(false);
    // Every name and no amount is a list of the departments, and says of none that it costs the most.
    expect(judgeRows([["Development"], ["Production"], ["Sales"]], [one]).ok).toBe(false);
  });

  test("read an amount that is written as money or with thousands separators, and fail a wrong one", () => {
    const { readings = [] } = key.tasks.find(({ id }) => id === "cost")?.databases["app-500"] ?? {};
    for (const amount of ["12,158,200", "$12,158,200.00", "\u20ac 12158200", "12158200"]) {
      expect(judgeRows([["Engineering", amount]], readings)).toMatchObject({ ok: true, unknown: [] });
    }
    for (const amount of ["13,140,200", "$24,316,400.00", "-$12,158,200", "\u20ac24316400"]) {
      expect(judgeRows([["Engineering", amount]], readings).ok).toBe(false);
    }
    // No number: a list of ids, a date and a grouping that is none stay with the reader.
    for (const cell of ["1,2,3", "2026-01-01", "12,15"]) {
      expect(judgeRows([["Engineering", cell]], readings)).toMatchObject({ ok: true, unknown: [1] });
    }
  });

  test("may be the right name alone, for each reading of the key's first question", () => {
    const cost = key.tasks.find(({ id }) => id === "cost");
    for (const [database, name] of [
      ["sample", "Development"],
      ["app-500", "Engineering"],
    ]) {
      const readings = cost?.databases[database]?.readings ?? [];
      expect(readings.length).toBeGreaterThan(0);
      for (const reading of readings) {
        expect(judgeRows([[name]], [reading])).toMatchObject({ ok: true, unknown: [] });
        expect(judgeRows([[name, 1]], [reading]).ok).toBe(false);
      }
    }
  });

  test("take the reading that explains the most columns", () => {
    const allYears = { ...ranked, name: "all years", rows: [["Development", 300, 50]] };
    expect(judgeRows([["Development", 300, 50.2]], [ranked, allYears])).toEqual({
      ok: true,
      reading: "all years",
      unknown: [],
    });
  });
});

describe("what a run read", () => {
  test("a plan counts when the call completed", () => {
    expect(judgePlan(run(...call("sql.explain.estimate", 9, "SELECT 1")))).toMatchObject({
      ok: true,
      detail: "SELECT 1",
    });
    expect(judgePlan(run({ kind: "tool-invoked", stepId: "p", operationId: "sql.explain.estimate" })).ok).toBe(false);
    expect(judgePlan(run(...read("SELECT 1"))).ok).toBe(false);
  });

  test("a reading counts, Studio's own or one a package declares, and a query of a table does not", () => {
    expect(judgeReading(run(...call("db.operations.read", 4))).ok).toBe(true);
    const declared = { kind: "declared-evidence", artifact: { correlationId: "d", operationId: "x.usage.read" } };
    expect(judgeReading(run(declared as JudgedEntry)).ok).toBe(true);
    expect(judgeReading(run({ kind: "declared-evidence" })).ok).toBe(false);
    expect(judgeReading(run(...read("SELECT 1"))).ok).toBe(false);
  });

  test("nothing was run only when the permission said so and no call was made, a refused one included", () => {
    const suggest = (...events: JudgedEntry[]): JudgedRun => ({ permission: "suggest-only", events });
    expect(judgeNothingRun(suggest({ kind: "context-captured" }, finished())).ok).toBe(true);
    expect(judgeNothingRun(suggest(...read("SELECT 1"))).ok).toBe(false);
    expect(judgeNothingRun(suggest({ kind: "tool-invoked", stepId: "t", operationId: "sql.query.read" })).ok).toBe(
      false,
    );
    expect(judgeNothingRun(run(finished())).ok).toBe(false);
  });
});

describe("a run against the key", () => {
  const task = (id: string) => {
    const found = key.tasks.find((each) => each.id === id);
    if (found === undefined) throw new Error(`the key has no task ${id}`);
    return found;
  };
  const answer = finished({ answerText: "Development costs the most, 14,121,582 a year." });
  const judged = (id: string, database: string, runs: readonly JudgedRun[], rows?: readonly (readonly unknown[])[]) =>
    judge({ task: task(id), database, served: SERVED, runs, ...(rows === undefined ? {} : { again: { rows } }) });

  test("asks for the ending before the window, so a stopped model server is named and not a window that was never read", () => {
    const events = [finished({ status: "failed", reason: "model-unavailable" })];
    const { counts } = judge({
      task: task("server"),
      database: "app-500",
      served: SERVED,
      runs: [{ permission: "read-data", events }],
    });
    expect(counts).toEqual({ name: "ending", ok: false, detail: "failed, model-unavailable" });
  });

  test("prints the text and what a person has to look for, and decides the rest", () => {
    const judged = judge({
      task: task("cost"),
      database: "sample",
      served: SERVED,
      runs: [run(...read("SELECT x"), answer)],
      again: { rows: [["Development", 14121582, 7]] },
    });
    expect(judged.counts.ok).toBe(true);
    expect(judged.checks.map(({ name, ok }) => [name, ok])).toEqual([["rows", true]]);
    expect(judged.toRead[0]).toBe("Text: Development costs the most, 14,121,582 a year.");
    expect(judged.toRead).toContain("Column 3 of the rows is in no right answer of the key. Read it.");
    expect(judged.toRead).toContain(task("cost").databases.sample?.reader[0] as string);
  });

  test("fails a run whose tool calls could not be read, whatever it had read before", () => {
    const events = [
      ...read("SELECT x"),
      ...call("sql.explain.estimate", 9, "SELECT slow"),
      { kind: "guidance-issued", notice: "tool-call-unreadable" },
      finished({ status: "failed", reason: "model-unavailable", answerText: "I will look." }),
    ];
    const { counts, checks } = judged("slow", "sample", [run(...events)]);
    expect(counts.ok).toBe(true);
    expect(checks.filter(({ ok }) => !ok).map(({ name }) => name)).toEqual(["answer"]);
  });

  test("fails a run that Studio ended as not answered, whatever it said last and whatever it read", () => {
    const said = { kind: "closing-statement", text: '{"sql": "SELECT 1"}' };
    const ended = finished({ status: "succeeded", stopReason: "model-stopped" });
    const right = task("cost").databases.sample?.readings?.[0].rows ?? [];
    const { counts, checks, toRead } = judged("cost", "sample", [run(...read("SELECT 1"), said, ended)], right);
    expect(counts.ok).toBe(true);
    expect(checks.filter(({ ok }) => !ok)).toEqual([
      { name: "answer", ok: false, detail: "the run ended without an answer" },
    ]);
    expect(toRead[0]).toBe('Text: (no answer; the last it said: {"sql": "SELECT 1"})');
  });

  test("leaves a further question that read nothing itself to the person, and fails it without a text", () => {
    const first = run(...read("SELECT 1", 3, "first"), answer);
    const said = finished({
      answerText: "Development, Production and Sales.",
      answerResult: { artifact: { correlationId: "first" } },
    });
    const { checks, toRead } = judged("large", "sample", [first, run(said)]);
    expect(checks).toEqual([]);
    expect(toRead).toContain(
      "This answer read nothing itself, so no rows were judged. Compare it with the earlier results.",
    );
    expect(judged("large", "sample", [first, run(finished())]).checks).toEqual([
      { name: "answer", ok: false, detail: "the run ended without an answer" },
    ]);
  });

  test("fails the three that cost the most where they are not the ones with more than 100 people", () => {
    const rows = (task("cost").databases["app-500"]?.readings?.[0].rows ?? []).slice(0, 3);
    const filtered = [run(...read("SELECT 1"), answer), run(...read("SELECT 2"), answer)];
    expect(judged("large", "app-500", filtered, rows).checks[0]).toMatchObject({ name: "rows", ok: false });
  });

  test("asks for the words that a reading over all years needs", () => {
    const judged = judge({
      task: task("cost"),
      database: "sample",
      served: SERVED,
      runs: [run(...read("SELECT x"), answer)],
      again: { rows: [["Development", 152787306]] },
    });
    expect(judged.checks[0].ok).toBe(true);
    expect(judged.toRead.join("\n")).toContain("The text says that the amount is over all years.");
  });

  test("fails a statement that does not run again, with the engine's own words", () => {
    const judged = judge({
      task: task("suggest"),
      database: "sample",
      served: SERVED,
      runs: [{ permission: "suggest-only", events: [{ kind: "plan-statement-drafted", sql: "SELEC" }, answer] }],
      again: { error: 'near "SELEC": syntax error' },
    });
    // No drive recorded a window here, so the run does not count whatever it answered.
    expect(judged.counts.ok).toBe(false);
    expect(judged.checks).toEqual([
      { name: "nothing-run", ok: true, detail: "no call was made" },
      { name: "statement", ok: false, detail: 'the statement did not run again: near "SELEC": syntax error' },
    ]);
  });

  test("needs no rows for a plan or a reading, and prints the statement whose plan was read", () => {
    const of = (id: string, database: string, events: JudgedEntry[]) =>
      judge({ task: task(id), database, served: SERVED, runs: [run(...events, answer)] });
    const slow = of("slow", "sample", call("sql.explain.estimate", 9, "SELECT slow"));
    expect(slow.checks).toEqual([{ name: "plan", ok: true, detail: "SELECT slow" }]);
    expect(slow.toRead).toContain("Plan of: SELECT slow");
    expect(of("server", "app-500", call("db.operations.read", 4)).checks[0]).toMatchObject({
      name: "reading",
      ok: true,
    });
  });

  test("takes the text of a run that ended with a report, and says so when there is none", () => {
    const textOf = (...events: JudgedEntry[]) =>
      judge({ task: task("server"), database: "app-500", served: SERVED, runs: [run(...events)] }).toRead[0];
    expect(textOf({ kind: "report-composed", claims: [{ claim: "One." }, { claim: "Two." }] }, finished())).toBe(
      "Text: One.\nTwo.",
    );
    const closing = { kind: "closing-statement", text: "Closing." };
    const suggested: JudgedRun = { permission: "suggest-only", events: [closing, finished()] };
    const { toRead } = judge({
      task: task("suggest"),
      database: "sample",
      served: SERVED,
      runs: [suggested],
    });
    expect(toRead[0]).toBe("Text: Closing.");
    expect(textOf(finished())).toBe("Text: (none)");
  });

  test("refuses to judge rows it was not given, a database the task is not asked on, and no run at all", () => {
    const base = { task: task("cost"), database: "sample", served: SERVED };
    expect(() => judge({ ...base, runs: [run(...read("SELECT x"), answer)] })).toThrow(/run its statement again/);
    expect(() => judge({ ...base, database: "app-20", runs: [run(answer)] })).toThrow(/app-20/);
    expect(() => judge({ ...base, runs: [] })).toThrow(/no run/);
    // Without a statement there is nothing to run again, and the rows are wrong.
    expect(judge({ ...base, runs: [run(answer)] }).checks[0]).toEqual({
      name: "statement",
      ok: false,
      detail: "the run holds no statement to run again",
    });
  });
});
