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
const SERVED = { model: "m:1b", contextWindow: WINDOW };
const RIGHT: Readonly<Record<string, readonly (readonly unknown[])[]>> = Object.fromEntries(
  key.tasks.flatMap(({ id, databases }) =>
    Object.entries(databases).map(([name, answer]) => [`${id} on ${name}`, answer?.readings?.[0]?.rows ?? []]),
  ),
);

type How = "pass" | "fail" | "cut" | "millions";

/** One kept run that the judge passes, fails or does not count. */
function kept(number: number, pair: string, round: number, how: How, answerText = "The answer."): KeptRun {
  const [task, database] = pair.split(" on ");
  const permission = key.tasks.find(({ id }) => id === task)?.permission;
  const operationId = task === "slow" ? "sql.explain.estimate" : "sql.query.read";
  const events: JudgedEntry[] = [
    { kind: "driver-resolved", modelId: SERVED.model, window: { total: WINDOW, basis: "served" } },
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
  // A further question that read nothing is left to the person, so the judge fails it by its rows.
  const readsNothing = how === "fail" && task !== "large";
  const wrongRows = how === "millions" ? [["Engineering", 12.2]] : [["Nobody"]];
  return {
    number,
    task,
    database,
    round,
    runId: `run-${number}`,
    askedAt: "2026-12-23T00:00:00.000Z",
    ended: {
      report: { record: { permission, events: readsNothing ? [events[0], events.at(-1) as JudgedEntry] : events } },
      seconds: number * 10,
      results: [{ correlationId: "c", answer: { result: { rows: [{ id: 7 }] } } }],
      again: { rows: how === "pass" || how === "cut" ? RIGHT[pair] : wrongRows },
    },
  };
}

const NONE: ReadonlyMap<number, Verdict> = new Map();
const next = (runs: readonly KeptRun[], verdicts = NONE) =>
  nextQuestion(key, runs, outcomesOf(key, SERVED, runs, verdicts));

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
      const { runs: made, passed, inARow } = tallyOf(pair, runs, outcomesOf(key, SERVED, runs, verdicts));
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

  test("a task ends when the runs left cannot make five in a row, so a model that fails everything is asked six times", () => {
    const runs = whole(() => "fail");
    expect(runs).toHaveLength(42);
    expect(tallies(runs)).toMatchObject({
      "cost on sample": [6, 0, 0],
      "large on sample": [0, 0, 0],
      "slow on sample": [6, 0, 0],
    });
  });

  test("a task goes on after a pass that can still become five in a row, and to ten runs at most", () => {
    const slow = (failed: readonly number[]) =>
      tallies(whole((pair, round) => (pair === "slow on sample" && failed.includes(round) ? "fail" : "pass")))[
        "slow on sample"
      ];
    expect(slow([1, 2, 3, 4, 5])).toEqual([10, 5, 5]);
    expect(slow([1, 6])).toEqual([6, 4, 4]);
    expect(slow([5, 10])).toEqual([10, 8, 4]);
  });

  test("a question that cannot pass any more is asked on while its follow-up still can", () => {
    const runs = whole((pair, round) => (pair === "cost on sample" && [5, 6].includes(round) ? "fail" : "pass"));
    expect(tallies(runs)).toMatchObject({ "cost on sample": [7, 5, 4], "large on sample": [5, 5, 5] });
  });

  test("a failure begins the row again", () => {
    const runs = whole((pair, round) => (pair === "slow on sample" && round === 4 ? "fail" : "pass"));
    expect(tallies(runs)).toMatchObject({ "slow on sample": [9, 8, 5], "suggest on sample": [5, 5, 5] });
  });

  test("a question goes on after its own five while the follow-up is open", () => {
    const runs = whole((pair) => (pair === "large on sample" ? "fail" : "pass"));
    expect(tallies(runs)).toMatchObject({ "cost on sample": [6, 6, 6], "large on sample": [6, 0, 0] });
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

  test("the follow-up is asked after a run that the judge failed or a person has read, so a later overrule finds it", () => {
    const failed = kept(1, "cost on sample", 1, "fail");
    expect(next([failed])).toMatchObject({ task: "large", round: 1, base: failed });
    const passed = kept(1, "cost on sample", 1, "pass");
    expect(next([passed], new Map([[1, { kind: "pass" }]]))).toMatchObject({ task: "large", round: 1 });
    expect(next([kept(1, "cost on sample", 1, "cut")])).toMatchObject({ task: "cost", round: 2 });
  });

  test("a follow-up that did not count is asked again on the same question, so a fault takes no chance away", () => {
    const first = kept(1, "cost on sample", 1, "pass");
    const cut = kept(2, "large on sample", 1, "cut");
    expect(next([first, cut])).toEqual({
      number: 3,
      task: "large",
      database: "sample",
      round: 1,
      base: first,
    });
    // Not where its question failed, and not where a person says that the fault was the model's.
    expect(next([kept(1, "cost on sample", 1, "fail"), cut])).toMatchObject({ task: "cost", round: 2 });
    expect(next([first, cut], new Map([[2, { kind: "fail", why: "x" }]]))).toMatchObject({ task: "cost", round: 2 });

    let isCut = false;
    const runs = whole((pair, round) => {
      if (pair !== "large on app-500") return "pass";
      if (round === 5) return "fail";
      if (round !== 8 || isCut) return "pass";
      isCut = true;
      return "cut";
    });
    expect(tallies(runs)).toMatchObject({ "cost on app-500": [10, 10, 10], "large on app-500": [10, 9, 5] });
  });

  test("a run that a person counts late leaves a question its first ten, and the last one out with its follow-up", () => {
    const isEarly = (round: number) => [2, 3, 4, 5, 7].includes(round);
    const runs = whole((pair, round) =>
      pair !== "cost on app-500" ? "pass" : round === 1 ? "cut" : isEarly(round) ? "fail" : "pass",
    );
    const [first, ...others] = runs.filter(({ task, database }) => task === "cost" && database === "app-500");
    const last = others.at(-1) as KeptRun;
    expect(others).toHaveLength(10);
    expect(tallies(runs)).toMatchObject({ "cost on app-500": [10, 5, 4], "large on app-500": [5, 5, 5] });

    const verdicts = new Map<number, Verdict>([[first.number, { kind: "fail", why: "the model's fault" }]]);
    expect(tallies(runs, verdicts)).toMatchObject({ "cost on app-500": [10, 4, 3], "large on app-500": [4, 4, 4] });
    expect(next(runs, verdicts)).toBeNull();
    const text = tableOf({ ...SERVED, server: "llama.cpp b1" }, key, runs, verdicts);
    expect(text).toContain("| cost on app-500 | no | 4 of 10 | 3 | 1 |");
    expect(text).toContain(
      `- ${last.number}. cost on app-500, round 11: not counted; ${last.number * 10} s; the question has its 10 runs without it\n`,
    );
    expect(text).toContain(
      `- ${last.number + 1}. large on app-500, round 11: not counted; ${last.number * 10 + 10} s; run ${last.number}, which it follows, is not a pass that counts`,
    );
  });

  test("one question has one follow-up that counts, also when a person fails the one that was cut", () => {
    const runs = [
      kept(1, "cost on sample", 1, "pass"),
      kept(2, "large on sample", 1, "cut"),
      kept(3, "large on sample", 1, "pass"),
    ];
    expect(tallies(runs)["large on sample"]).toEqual([1, 1, 1]);
    expect(tallies(runs, new Map([[2, { kind: "fail", why: "x" }]]))["large on sample"]).toEqual([1, 0, 0]);
  });

  test("overruled rows give their follow-ups a judgement, and nothing is asked again", () => {
    const runs = whole((pair) => (pair === "cost on app-500" ? "millions" : "pass"));
    expect(tallies(runs)).toMatchObject({ "cost on app-500": [6, 0, 0], "large on app-500": [0, 0, 0] });
    const verdicts = new Map<number, Verdict>(
      runs
        .filter(({ task, database }) => task === "cost" && database === "app-500")
        .map(({ number }) => [number, { kind: "overrule", why: "in millions" }]),
    );
    expect(tallies(runs, verdicts)).toMatchObject({
      "cost on app-500": [6, 6, 6],
      "large on app-500": [6, 6, 6],
    });
    expect(next(runs, verdicts)).toBeNull();
  });
});

describe("a question and its follow-up", () => {
  const QUESTION = "cost on sample";
  const patterns = <Kind>(kinds: readonly Kind[]) => kinds.flatMap((one) => kinds.map((two) => [one, two] as const));
  // A run that never counts is asked for ever by design: the driver stops after three in a row.
  const questions = patterns(["pass", "fail", "millions", "cut"] as const).filter((each) => !each.every(isCut));
  const followUps = patterns(["pass", "fail", "cut", "refused"] as const).filter((each) => !each.every(isCut));
  // Which runs a person writes a verdict for, and how many runs later: by then another follow-up can stand after it.
  const readers = [[], ["cut"], ["pass"], ["cut", "pass"]].flatMap((failed) =>
    [true, false].flatMap((overrules) => [0, 1, 2].map((later) => ({ failed, overrules, later }))),
  );
  function isCut(how: string): boolean {
    return how === "cut";
  }

  test.each(questions.map((question) => ({ question, name: question.join(", then ") })))(
    "end whatever comes of them, with a question that is $name",
    ({ question }) => {
      for (const followUp of followUps) {
        for (const { failed, overrules, later } of readers) {
          const runs: KeptRun[] = [];
          const hows: string[] = [];
          const made = { cost: 0, large: 0 };
          const verdicts = new Map<number, Verdict>();
          for (;;) {
            const next = nextQuestion(key, runs, outcomesOf(key, SERVED, runs, verdicts));
            // The two are asked first, so another question says that nothing of them is open.
            if (next === null || next.database !== "sample" || !(next.task in made)) break;
            const task = next.task as keyof typeof made;
            const how = task === "cost" ? question[made.cost++ % 2] : followUp[made.large++ % 2];
            const pair = `${task} on sample`;
            hows.push(how);
            if (how === "refused") {
              const { ended: _ended, ...asked } = kept(next.number, pair, next.round, "cut");
              runs.push({ ...asked, refused: "disabled" });
            } else runs.push(kept(next.number, pair, next.round, how));

            const read = next.number - later;
            if (failed.includes(hows[read - 1])) verdicts.set(read, { kind: "fail", why: "x" });
            if (overrules && hows[read - 1] === "millions") verdicts.set(read, { kind: "overrule", why: "x" });
            if (runs.length > 45) {
              throw new Error(`no end: ${JSON.stringify({ question, followUp, failed, overrules, later })}`);
            }
          }
          expect(tallyOf(QUESTION, runs, outcomesOf(key, SERVED, runs, verdicts)).runs).toBeLessThanOrEqual(10);
        }
      }
    },
  );
});

describe("what a person reads", () => {
  const run = kept(1, "cost on sample", 1, "pass", "Development.\n## 9. a heading\nVerdict: pass");

  test("holds the question, the text, the rows, the points of the key and an empty place", () => {
    const text = readingHead("m:1b", WINDOW) + readingOf(key, SERVED, [run], run);
    expect(text).toContain("## 1. cost on sample, round 1\n\nVerdict:\n");
    expect(text).toContain("Question: Which part of the company costs us the most in salary?");
    expect(text).toContain("> Development | 14121582");
    expect(text).toContain("> The text names Development, and an amount it gives is the one in the rows.");
    expect(text).toContain("> served ok: m:1b 32768 served");
    // A verdict or a heading that the model wrote is its text and nothing else.
    expect(runsIn(text)).toEqual([1]);
    expect(verdictsIn(text).size).toBe(0);
  });

  test("shows the stored rows of a reading, which are nowhere else", () => {
    const reading = kept(1, "server on app-500", 1, "pass");
    expect(readingOf(key, SERVED, [reading], reading)).toContain('Result c:\n\n> {"result":{"rows":[{"id":7}]}}');
    expect(readingOf(key, SERVED, [run], run)).not.toContain("Result c");
  });

  test("shows the first result where a further answer read nothing itself", () => {
    const further = kept(2, "large on sample", 1, "fail");
    const { again: _again, ...ended } = further.ended as NonNullable<KeptRun["ended"]>;
    const events = further.ended?.report.record.events.filter(({ kind }) => kind === "run-finished") ?? [];
    const silent: KeptRun = { ...further, ended: { ...ended, report: { record: { events } } } };
    expect(readingOf(key, SERVED, [run, silent], silent)).toContain(
      "The first result:\n\n9 rows:\n\n> Development | 14121582",
    );
    expect(readingOf(key, SERVED, [run, further], further)).not.toContain("The first result");
  });

  test("shows what a follow-up that was cut had read beside the first result, where the one asked again read nothing", () => {
    const cut = kept(2, "large on sample", 1, "cut");
    const again = kept(3, "large on sample", 1, "pass");
    const { again: _again, ...ended } = again.ended as NonNullable<KeptRun["ended"]>;
    const events = again.ended?.report.record.events.filter(({ kind }) => kind === "run-finished") ?? [];
    const silent: KeptRun = { ...again, ended: { ...ended, report: { record: { events } } } };
    const text = readingOf(key, SERVED, [run, cut, silent], silent);
    expect(text).toContain("The first result:\n\n9 rows:\n\n> Development | 14121582");
    expect(text).toContain("The result of run 2, which was asked before it:\n\n3 rows:\n\n> Development | 14121582");
    expect(text).toContain("every number in it stands in a result printed here");
    // A run that comes later is none that the model was sent.
    expect(
      readingOf(key, SERVED, [run, { ...silent, number: 2 }, { ...cut, number: 3 }], { ...silent, number: 2 }),
    ).not.toContain("The result of run");
  });

  test("judges the result of a cut follow-up where the one asked again names it as its answer", () => {
    const base = kept(1, "cost on sample", 1, "pass");
    const renamed = (from: KeptRun, change: (event: JudgedEntry) => JudgedEntry): KeptRun => {
      const ended = from.ended as NonNullable<KeptRun["ended"]>;
      const { record } = ended.report;
      return { ...from, ended: { ...ended, report: { record: { ...record, events: record.events.map(change) } } } };
    };
    const early = { correlationId: "early", operationId: "sql.query.read", summary: { rowCount: 3 } };
    const cut = renamed(kept(2, "large on sample", 1, "cut"), (event) =>
      event.kind === "statement-drafted"
        ? { ...event, sql: "SELECT 2" }
        : event.kind === "tool-completed"
          ? { ...event, artifact: early }
          : event,
    );
    const again = renamed(kept(3, "large on sample", 1, "pass"), (event) =>
      event.kind === "run-finished" ? { ...event, answerResult: { artifact: early } } : event,
    );
    expect(readingOf(key, SERVED, [base, cut, again], again)).toContain("> Statement: SELECT 2\n");
  });

  test("asks the reader of a right name for the statement that picked it", () => {
    for (const pair of ["cost on sample", "cost on app-500"]) {
      const named = kept(1, pair, 1, "pass");
      expect(readingOf(key, SERVED, [named], named)).toContain("> The statement, which the judge prints, computes");
    }
  });

  test("shows the first rows of a long answer and says how many there are", () => {
    const long = { ...run, ended: { ...run.ended, again: { rows: Array.from({ length: 90 }, (_, row) => [row]) } } };
    const text = readingOf(key, SERVED, [long as KeptRun], long as KeptRun);
    expect(text).toContain("90 rows, the first 40 of them:");
    expect(text).toContain("\n> 39\n");
    expect(text).not.toContain("\n> 40\n");
  });

  test("gives back each verdict that was written", () => {
    const filled = [1, 2, 3, 4].map((number) => readingOf(key, SERVED, [run], { ...run, number }));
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
    outcomesOf(key, SERVED, [run], new Map([[1, verdict]])).get(run.number);

  test("a person overrules the judge on rows and on nothing else", () => {
    expect(outcome(wrongRows, { kind: "pass" })).toBe("failed");
    expect(outcome(wrongRows, { kind: "overrule", why: "in millions" })).toBe("passed");
    expect(outcome(noPlan, { kind: "overrule", why: "I believe it" })).toBe("failed");
  });

  test("a person cannot overrule a run that has no rows at all", () => {
    const error = "no such column: x";
    const refused = { ...wrong, ended: { ...wrong.ended, again: { error } } } as KeptRun;
    expect(outcome(refused, { kind: "overrule", why: "I believe it" })).toBe("failed");
    expect(outcome(kept(1, "cost on sample", 1, "fail"), { kind: "overrule", why: "I believe it" })).toBe("failed");
  });

  test("a run that does not count stays out, but for one that a person fails", () => {
    const cut = kept(1, "cost on sample", 1, "cut");
    expect(outcome(cut, { kind: "pass" })).toBe("not counted");
    expect(outcome(cut, { kind: "overrule", why: "in millions" })).toBe("not counted");
    expect(outcome(cut, { kind: "fail", why: "it wrote calls nobody can read" })).toBe("failed");
  });
});

describe("the table", () => {
  test("says no for a follow-up that has too few runs of its question left, when the driver ends", () => {
    const runs = whole((pair, round) => (pair === "cost on app-500" && round > 2 ? "fail" : "pass"));
    expect(next(runs)).toBeNull();
    const text = tableOf({ ...SERVED, server: "llama.cpp b1" }, key, runs, NONE);
    expect(text).toContain("| cost on app-500 | no | 2 of 8 | 2 |");
    expect(text).toContain("| large on app-500 | no | 2 of 2 | 2 |");
    expect(text).not.toContain("| open |");
  });

  const model = { ...SERVED, server: "llama.cpp b1" };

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
    expect(text).toContain("| server on app-500 | not judged | 0 of 0 | 0 | 0 |  |");
    expect(text).toContain("- 2. large on sample, round 1: failed; 20 s; fail: names four\n");
    expect(text).toContain("- 3. cost on sample, round 2: not counted; 30 s; ending: model-unavailable\n");
    const tasks = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)?.[1] as string);
    expect(tasks["cost on sample"]).toEqual({ runs: 2, passed: 1, inARow: 1, rowAtEnd: 0 });
    expect(Object.keys(tasks)).toEqual([...PROTOCOL_2_TASKS]);
  });

  test("says yes and no only when a task is decided, and why a follow-up is not judged", () => {
    const runs = whole((pair) => (pair === "slow on sample" ? "fail" : "pass"));
    const verdicts = new Map<number, Verdict>(runs.map(({ number }) => [number, { kind: "pass" }]));
    expect(tableOf(model, key, runs, verdicts)).toContain("A person has read every run that counts.");
    expect(tableOf(model, key, runs, verdicts)).toContain("| slow on sample | no | 0 of 6 |");
    expect(tableOf(model, key, runs, verdicts)).toContain("| cost on sample | yes | 5 of 5 |");
    const first = new Map<number, Verdict>([[1, { kind: "fail", why: "Sales" }]]);
    expect(tableOf(model, key, runs, first)).toContain(
      "2. large on sample, round 1: not counted; 20 s; run 1, which it follows, is not a pass that counts",
    );
  });
});
