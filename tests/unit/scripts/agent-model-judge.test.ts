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
  judgeWindow,
  type RightReading,
  statementToRunAgain,
} from "../../../scripts/agent-model-judge";
import key from "../../fixtures/agent/model-protocol/key.json";

const served = (total: number): JudgedEntry => ({
  kind: "driver-resolved",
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

describe("the window of a run", () => {
  test("counts when every drive read back the stated window from the server", () => {
    expect(judgeWindow(run(served(32_768)), 32_768).ok).toBe(true);
  });

  test.each([
    ["another window", [served(16_384)]],
    ["another window after a resume", [served(32_768), served(65_536)]],
    ["no window on the record", [{ kind: "driver-resolved" }]],
    ["no drive at all", []],
    ["a window nobody stated", [{ kind: "driver-resolved", window: { total: 32_768, basis: "assumed" } }]],
    [
      "a larger window that a setting lowered",
      [{ kind: "driver-resolved", window: { total: 32_768, basis: "setting" } }],
    ],
  ])("does not count with %s", (_name, events) => {
    expect(judgeWindow({ events: events as JudgedEntry[] }, 32_768).ok).toBe(false);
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
    const pointsBack = run(finished({ answerResult: { artifact: { correlationId: "first" } } }));
    expect(statementToRunAgain([earlier, pointsBack])).toEqual({
      sql: "SELECT 1",
      result: { run: 0, correlationId: "first" },
    });
  });

  test("is without a named result the last read that returned rows, else the last read", () => {
    expect(statementToRunAgain([run(...read("SELECT 1", 3), ...read("SELECT 2", 0), finished())])?.sql).toBe(
      "SELECT 1",
    );
    expect(statementToRunAgain([run(...read("SELECT 1", 0), ...read("SELECT 2", 0), finished())])?.sql).toBe(
      "SELECT 2",
    );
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

  test("asks for the ending before the window, so a stopped model server is named and not a window that was never read", () => {
    const events = [finished({ status: "failed", reason: "model-unavailable" })];
    const { counts } = judge({
      task: task("server"),
      database: "app-500",
      contextWindow: 32_768,
      runs: [{ permission: "read-data", events }],
    });
    expect(counts).toEqual({ name: "ending", ok: false, detail: "failed, model-unavailable" });
  });

  test("prints the text and what a person has to look for, and decides the rest", () => {
    const judged = judge({
      task: task("cost"),
      database: "sample",
      contextWindow: 32_768,
      runs: [run(...read("SELECT x"), answer)],
      again: { rows: [["Development", 14121582, 7]] },
    });
    expect(judged.counts.ok).toBe(true);
    expect(judged.checks.map(({ name, ok }) => [name, ok])).toEqual([["rows", true]]);
    expect(judged.toRead[0]).toBe("Text: Development costs the most, 14,121,582 a year.");
    expect(judged.toRead).toContain("Column 3 of the rows is in no right answer of the key. Read it.");
    expect(judged.toRead).toContain(task("cost").databases.sample?.reader[0] as string);
  });

  test("asks for the words that a reading over all years needs", () => {
    const judged = judge({
      task: task("cost"),
      database: "sample",
      contextWindow: 32_768,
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
      contextWindow: 32_768,
      runs: [{ permission: "suggest-only", events: [{ kind: "plan-statement-drafted", sql: "SELEC" }, finished()] }],
      again: { error: 'near "SELEC": syntax error' },
    });
    // No drive recorded a window here, so the run does not count whatever it answered.
    expect(judged.counts.ok).toBe(false);
    expect(judged.checks).toEqual([
      { name: "nothing-run", ok: true, detail: "no call was made" },
      { name: "rows", ok: false, detail: 'the statement did not run again: near "SELEC": syntax error' },
    ]);
  });

  test("needs no rows for a plan or a reading, and prints the statement whose plan was read", () => {
    const of = (id: string, database: string, events: JudgedEntry[]) =>
      judge({ task: task(id), database, contextWindow: 32_768, runs: [run(...events, answer)] });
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
      judge({ task: task("server"), database: "app-500", contextWindow: 32_768, runs: [run(...events)] }).toRead[0];
    expect(textOf({ kind: "report-composed", claims: [{ claim: "One." }, { claim: "Two." }] }, finished())).toBe(
      "Text: One.\nTwo.",
    );
    expect(textOf({ kind: "closing-statement", text: "Closing." }, finished())).toBe("Text: Closing.");
    expect(textOf(finished())).toBe("Text: (none)");
  });

  test("refuses to judge rows it was not given, a database the task is not asked on, and no run at all", () => {
    const base = { task: task("cost"), database: "sample", contextWindow: 32_768 };
    expect(() => judge({ ...base, runs: [run(...read("SELECT x"), answer)] })).toThrow(/run its statement again/);
    expect(() => judge({ ...base, database: "app-20", runs: [run(answer)] })).toThrow(/app-20/);
    expect(() => judge({ ...base, runs: [] })).toThrow(/no run/);
    // Without a statement there is nothing to run again, and the rows are wrong.
    expect(judge({ ...base, runs: [run(answer)] }).checks[0]).toEqual({
      name: "rows",
      ok: false,
      detail: "the run holds no statement to run again",
    });
  });
});
