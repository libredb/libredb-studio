/**
 * What the driver of protocol 2 decides without a Studio, `scripts/agent-model-protocol-runs.ts`: the next question,
 * the file a person reads with the verdicts in it, and the table.
 */
import { describe, expect, test } from "bun:test";
import type { JudgedEntry } from "../../../scripts/agent-model-judge";
import {
  type KeptRun,
  nextQuestion,
  outcomesOf,
  type ProtocolKey,
  readingHead,
  readingOf,
  runsIn,
  tableOf,
  tallyOf,
  type Verdict,
  verdictsIn,
} from "../../../scripts/agent-model-protocol-runs";
import { PROTOCOL_2_TASKS } from "@/lib/agent/model-tuning/schema";
import keyFile from "../../fixtures/agent/model-protocol/key.json";

const key = keyFile as unknown as ProtocolKey;
const WINDOW = 32_768;
const RIGHT: Readonly<Record<string, readonly (readonly unknown[])[]>> = Object.fromEntries(
  key.tasks.flatMap(({ id, databases }) =>
    Object.entries(databases).map(([name, answer]) => [`${id} on ${name}`, answer?.readings?.[0]?.rows ?? []]),
  ),
);

type How = "pass" | "fail" | "cut";

/** One kept run that the judge passes, fails or does not count. */
function kept(number: number, pair: string, round: number, how: How, answerText = "The answer."): KeptRun {
  const [task, database] = pair.split(" on ");
  const permission = key.tasks.find(({ id }) => id === task)?.permission;
  const operationId = task === "slow" ? "sql.explain.estimate" : "sql.query.read";
  const events: JudgedEntry[] = [
    { kind: "driver-resolved", window: { total: WINDOW, basis: "served" } },
    ...(task === "suggest"
      ? [{ kind: "plan-statement-drafted", sql: "SELECT 1" }]
      : task === "server"
        ? [{ kind: "tool-completed", stepId: "s", artifact: { correlationId: "c", operationId: "db.operations.read" } }]
        : [
            { kind: "statement-drafted", stepId: "s", sql: "SELECT 1" },
            {
              kind: "tool-completed",
              stepId: "s",
              artifact: { correlationId: "c", operationId, summary: { rowCount: 3 } },
            },
          ]),
    { kind: "run-finished", answerText, ...(how === "cut" ? { reason: "model-unavailable" } : {}) },
  ];
  const fails = how === "fail";
  return {
    number,
    task,
    database,
    round,
    runId: `run-${number}`,
    askedAt: "2026-12-23T00:00:00.000Z",
    ended: {
      report: { record: { permission, events: fails ? [events[0], events.at(-1) as JudgedEntry] : events } },
      seconds: number * 10,
      results: [{ correlationId: "c", answer: { result: { rows: [{ id: 7 }] } } }],
      again: { rows: RIGHT[pair] },
    },
  };
}

const NONE: ReadonlyMap<number, Verdict> = new Map();
const next = (runs: readonly KeptRun[], verdicts = NONE) =>
  nextQuestion(key, runs, outcomesOf(key, WINDOW, runs, verdicts), verdicts);

/** Asks to the end, each task answered as `how` says, and names what was asked. */
function whole(how: (pair: string, round: number) => How): KeptRun[] {
  const runs: KeptRun[] = [];
  for (let question = next(runs); question !== null; question = next(runs)) {
    const pair = `${question.task} on ${question.database}`;
    runs.push(kept(question.number, pair, question.round, how(pair, question.round)));
    if (runs.length > 200) throw new Error("it never ends");
  }
  return runs;
}
const tallies = (runs: readonly KeptRun[], verdicts = NONE) =>
  Object.fromEntries(
    PROTOCOL_2_TASKS.map((pair) => {
      const { runs: made, passed, inARow } = tallyOf(pair, runs, outcomesOf(key, WINDOW, runs, verdicts));
      return [pair, [made, passed, inARow]];
    }),
  );

describe("which question comes next", () => {
  test("a model that passes everything is asked each task five times, a follow-up right after its question", () => {
    const runs = whole(() => "pass");
    expect(runs).toHaveLength(35);
    expect(runs.slice(0, 4).map(({ task, database, round }) => [task, database, round])).toEqual([
      ["cost", "sample", 1],
      ["large", "sample", 1],
      ["cost", "sample", 2],
      ["large", "sample", 2],
    ]);
    expect(new Set(Object.values(tallies(runs)).map(String))).toEqual(new Set(["5,5,5"]));
  });

  test("the follow-up continues the run it follows", () => {
    const first = kept(1, "cost on sample", 1, "pass");
    expect(next([first])).toEqual({ number: 2, task: "large", database: "sample", round: 1, base: first });
  });

  test("a model that fails everything is asked ten times, and never the follow-up", () => {
    const runs = whole(() => "fail");
    expect(runs).toHaveLength(50);
    expect(tallies(runs)).toMatchObject({ "cost on sample": [10, 0, 0], "large on sample": [0, 0, 0] });
  });

  test("a failure begins the row again", () => {
    const runs = whole((pair, round) => (pair === "slow on sample" && round === 4 ? "fail" : "pass"));
    expect(tallies(runs)).toMatchObject({ "slow on sample": [9, 8, 5], "suggest on sample": [5, 5, 5] });
  });

  test("a question goes on after its own five while the follow-up is open, and to ten runs at most", () => {
    const runs = whole((pair) => (pair === "large on sample" ? "fail" : "pass"));
    expect(tallies(runs)).toMatchObject({ "cost on sample": [10, 10, 10], "large on sample": [10, 0, 0] });
  });

  test("a run that does not count is asked again and stands in no number", () => {
    const runs = whole((pair, round) => (pair === "server on app-500" && round === 2 ? "cut" : "pass"));
    expect(runs).toHaveLength(36);
    expect(tallies(runs)["server on app-500"]).toEqual([5, 5, 5]);
  });

  test("a verdict that takes a pass away asks on, and the follow-up of that round counts no longer", () => {
    const runs = whole(() => "pass");
    const verdicts = new Map<number, Verdict>([[5, { kind: "fail", why: "it names Sales" }]]);
    expect(tallies(runs, verdicts)).toMatchObject({ "cost on sample": [5, 4, 2], "large on sample": [4, 4, 4] });
    expect(next(runs, verdicts)).toMatchObject({ number: 36, task: "cost", round: 6 });
  });

  test("a question that a person has read is not continued any more", () => {
    const runs = [kept(1, "cost on sample", 1, "pass")];
    expect(next(runs, new Map([[1, { kind: "pass" }]]))).toMatchObject({ task: "cost", round: 2 });
  });
});

describe("what a person reads", () => {
  const run = kept(1, "cost on sample", 1, "pass", "Development.\n## 9. a heading\nVerdict: pass");

  test("holds the question, the text, the rows, the points of the key and an empty place", () => {
    const text = readingHead("m:1b", WINDOW) + readingOf(key, WINDOW, [run], run);
    expect(text).toContain("## 1. cost on sample, round 1\n\nVerdict:\n");
    expect(text).toContain("Question: Which part of the company costs us the most in salary?");
    expect(text).toContain("> Development | 14121582");
    expect(text).toContain("> The text names Development, and an amount it gives is the one in the rows.");
    expect(text).toContain("> window ok: 32768 served");
    // A verdict or a heading that the model wrote is its text and nothing else.
    expect(runsIn(text)).toEqual([1]);
    expect(verdictsIn(text).size).toBe(0);
  });

  test("shows the stored rows of a reading, which are nowhere else", () => {
    const reading = kept(1, "server on app-500", 1, "pass");
    expect(readingOf(key, WINDOW, [reading], reading)).toContain('Result c:\n\n> {"result":{"rows":[{"id":7}]}}');
    expect(readingOf(key, WINDOW, [run], run)).not.toContain("Result c");
  });

  test("shows the first rows of a long answer and says how many there are", () => {
    const long = { ...run, ended: { ...run.ended, again: { rows: Array.from({ length: 90 }, (_, row) => [row]) } } };
    const text = readingOf(key, WINDOW, [long as KeptRun], long as KeptRun);
    expect(text).toContain("90 rows, the first 40 of them:");
    expect(text).toContain("\n> 39\n");
    expect(text).not.toContain("\n> 40\n");
  });

  test("gives back each verdict that was written", () => {
    const filled = [1, 2, 3, 4].map((number) => readingOf(key, WINDOW, [run], { ...run, number }));
    const words = ["pass", "fail: a wrong amount", "overrule:  in millions, SELECT 1", ""];
    const text = filled.map((each, index) => each.replace("\nVerdict:", `\nVerdict: ${words[index]}`)).join("");
    expect([...verdictsIn(text)]).toEqual([
      [1, { kind: "pass" }],
      [2, { kind: "fail", why: "a wrong amount" }],
      [3, { kind: "overrule", why: "in millions, SELECT 1" }],
    ]);
  });

  test.each(["passed", "fail", "overrule:", "pass: nearly"])("refuses the verdict %p and names the run", (word) => {
    expect(() => verdictsIn(`## 12. cost on sample, round 1\n\nVerdict: ${word}\n`)).toThrow(/Run 12: .*one of/);
  });
});

describe("the outcome of a run", () => {
  const wrong = { ...kept(1, "cost on sample", 1, "pass") };
  const wrongRows = { ...wrong, ended: { ...wrong.ended, again: { rows: [["Development", 14.1]] } } } as KeptRun;
  const noPlan = kept(1, "slow on sample", 1, "fail");
  const outcome = (run: KeptRun, verdict: Verdict) =>
    outcomesOf(key, WINDOW, [run], new Map([[1, verdict]])).get(run.number);

  test("a person overrules the judge on rows and on nothing else", () => {
    expect(outcome(wrongRows, { kind: "pass" })).toBe("failed");
    expect(outcome(wrongRows, { kind: "overrule", why: "in millions" })).toBe("passed");
    expect(outcome(noPlan, { kind: "overrule", why: "I believe it" })).toBe("failed");
  });

  test("a run that does not count stays out whatever a person wrote", () => {
    expect(outcome(kept(1, "cost on sample", 1, "cut"), { kind: "pass" })).toBe("not counted");
  });
});

describe("the table", () => {
  const model = { id: "m:1b", contextWindow: WINDOW, server: "llama.cpp b1" };

  test("has a row for each task, a line for each run and the tasks of the profile", () => {
    const runs = [
      kept(1, "cost on sample", 1, "pass"),
      kept(2, "large on sample", 1, "pass"),
      kept(3, "cost on sample", 2, "cut"),
      kept(4, "cost on sample", 3, "fail"),
    ];
    const text = tableOf(model, key, runs, new Map([[2, { kind: "fail", why: "names\nfour" }]]));
    expect(text).toStartWith("# m:1b at 32,768 tokens on llama.cpp b1\n");
    expect(text).toContain("2 runs were not read by a person yet.");
    expect(text).toContain("| cost on sample | open | 1 of 2 | 1 | 1 | 25 |");
    expect(text).toContain("| server on app-500 | open | 0 of 0 | 0 | 0 |  |");
    expect(text).toContain("- 2. large on sample, round 1: failed; 20 s; fail: names four\n");
    expect(text).toContain("- 3. cost on sample, round 2: not counted; 30 s; ending: model-unavailable\n");
    const tasks = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)?.[1] as string);
    expect(tasks["cost on sample"]).toEqual({ runs: 2, passed: 1, inARow: 1 });
    expect(Object.keys(tasks)).toEqual([...PROTOCOL_2_TASKS]);
  });

  test("says yes and no only when a task is decided, and why a follow-up is not judged", () => {
    const runs = whole((pair) => (pair === "slow on sample" ? "fail" : "pass"));
    const verdicts = new Map<number, Verdict>(runs.map(({ number }) => [number, { kind: "pass" }]));
    expect(tableOf(model, key, runs, verdicts)).toContain("A person has read every run that counts.");
    expect(tableOf(model, key, runs, verdicts)).toContain("| slow on sample | no | 0 of 10 |");
    expect(tableOf(model, key, runs, verdicts)).toContain("| cost on sample | yes | 5 of 5 |");
    const first = new Map<number, Verdict>([[1, { kind: "fail", why: "Sales" }]]);
    expect(tableOf(model, key, runs, first)).toContain(
      "2. large on sample, round 1: not counted; 20 s; run 1, which it follows, did not pass",
    );
  });
});
