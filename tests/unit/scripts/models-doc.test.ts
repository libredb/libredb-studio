/**
 * The model roster generator: `scripts/models-doc.ts` writes the marked block of `docs/llms/README.md` from
 * `src/lib/agent/model-tuning/measured-profiles.json`, and its check mode fails when the block differs from what it
 * would write.
 *
 * The command is a pure function over a planted `Io`, so every case plants a profiles document and a README in memory.
 * The last case measures the working tree.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { PROTOCOL_2_TASKS } from "@/lib/agent/model-tuning/schema";
import { BLOCK_END, BLOCK_START, type Io, main, MODELS_DOC, PROFILES, realIo } from "../../../scripts/models-doc";

const ROOT = path.resolve(import.meta.dir, "../../..");

type Files = Record<string, string>;

const DEFAULTS = {
  sampling: { temperature: 0, topP: 1 },
  unreportedCallCeiling: 12,
  reportReminderLimit: 1,
  planStatementRetries: 0,
  presentReminderLimit: 1,
  verdictHoldLimit: 2,
  compareHoldLimit: 1,
  retryEmptyTurn: false,
  retryUnreadStop: false,
  suppressPlanReasoning: false,
  refusalExamples: false,
};

/** The settings every planted entry states: the recorded defaults that an entry must state. */
const STATED = {
  sampling: { temperature: 0, topP: 1 },
  unreportedCallCeiling: 12,
  reportReminderLimit: 1,
  planStatementRetries: 0,
  presentReminderLimit: 1,
  retryEmptyTurn: false,
  retryUnreadStop: false,
  suppressPlanReasoning: false,
  refusalExamples: false,
};

const SECOND_HEADING = "## Measured with protocol 2, at 32K";
const FIRST_HEADING = "## Measured before it";

/** A planted entry: the stated defaults with `changes` over them. */
function entry(id: string, changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, measured: `${id} measured.`, settings: { ...STATED, ...changes } };
}

/** What an entry of the second protocol states beside its settings. */
const TASKS = Object.fromEntries(
  PROTOCOL_2_TASKS.map((task) => [task, { runs: 5, passed: 5, inARow: 5, rowAtEnd: 5 }]),
);
const SECOND = {
  protocol: 2,
  contextWindow: 32768,
  server: { name: "llama.cpp", version: "b9100" },
  tasks: TASKS as Record<string, unknown>,
};
const ALL_PASSED = `${" yes, 5 of 5 |".repeat(7)}`;

/** A profiles document holding `models`. */
function profiles(models: readonly Record<string, unknown>[]): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    protocols: [
      { id: 1, text: "six surfaces, five consecutive passing runs each" },
      { id: 2, text: "five tasks, five passes in a row for each" },
    ],
    measuredAgainst: { turnTimeoutMs: 90000, defaults: DEFAULTS },
    models,
  })}\n`;
}

/** A README with an empty marked block between two paragraphs. */
const README = `# Models\n\nBefore the roster.\n\n${BLOCK_START}\n${BLOCK_END}\n\nAfter the roster.\n`;

const MODELS = [
  entry("zeta:7b"),
  entry("alpha:4b", { sampling: { temperature: 0.3, topP: 1 }, verdictHoldLimit: 5, suppressAgentReasoning: false }),
  entry("mid:30b", {
    turnTimeoutMs: 150000,
    suppressAgentReasoning: true,
    perWorkflow: { "query-optimization": { temperature: 0.8, topP: 0.9 } },
  }),
];

/** A planted Io over `files`, recording every write, log and error. */
function planted(files: Files) {
  const written: Files = {};
  const errors: string[] = [];
  const logs: string[] = [];
  const io: Io = {
    read: (file) => files[file] ?? null,
    write: (file, text) => {
      written[file] = text;
    },
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  };
  return { io, written, errors, logs };
}

/** The README a write over `files` produces. */
function generated(files: Files): string {
  const run = planted(files);
  expect(main(["--write"], run.io)).toBe(0);
  expect(run.errors).toEqual([]);
  return run.written[MODELS_DOC];
}

/** The table rows of a written README, header excluded. */
function rows(text: string): string[] {
  return text.split("\n").filter((line) => line.startsWith("| `"));
}

describe("the generated model roster", () => {
  test("opens with how many models each protocol measured and keeps the text around the block", () => {
    const text = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    expect(text).toContain("\n3 models were measured, all with protocol 1.\n");
    expect(text).toContain("six surfaces, five consecutive passing runs each");
    expect(text.startsWith("# Models\n\nBefore the roster.\n\n")).toBe(true);
    expect(text.endsWith("\n\nAfter the roster.\n")).toBe(true);
  });

  test("lists one row per model in id order, each with only the settings that differ from the recorded defaults, in the order the entry states them", () => {
    const text = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    expect(rows(text)).toEqual([
      "| `alpha:4b` | `sampling.temperature: 0.3`, `verdictHoldLimit: 5` |",
      "| `mid:30b` | `turnTimeoutMs: 150000`, `suppressAgentReasoning: true`, `perWorkflow.query-optimization.temperature: 0.8`, `perWorkflow.query-optimization.topP: 0.9` |",
      "| `zeta:7b` | none |",
    ]);
  });

  test("names a recorded default that the entry's stated object leaves out as not sent", () => {
    const text = generated({
      [PROFILES]: profiles([
        entry("partial:8b", { sampling: { temperature: 0 } }),
        entry("raised:8b", { sampling: { temperature: 0.3 }, verdictHoldLimit: 5 }),
        entry("bare:8b", { sampling: {} }),
      ]),
      [MODELS_DOC]: README,
    });
    expect(rows(text)).toEqual([
      "| `bare:8b` | `sampling.temperature: not sent`, `sampling.topP: not sent` |",
      "| `partial:8b` | `sampling.topP: not sent` |",
      "| `raised:8b` | `sampling.temperature: 0.3`, `sampling.topP: not sent`, `verdictHoldLimit: 5` |",
    ]);
  });

  test("opens the block with the generated note and links the profiles document from the README", () => {
    const text = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    expect(text).toContain(
      `${BLOCK_START}\n<!-- Generated by \`bun run models:docs\` from ${PROFILES}: edit that file, never this text. -->\n`,
    );
    expect(text).toContain("](../../src/lib/agent/model-tuning/measured-profiles.json)");
  });

  test("states the recorded defaults and the turn limit the rows differ from", () => {
    const text = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    expect(text).toContain("`sampling.temperature: 0`, `sampling.topP: 1`, `unreportedCallCeiling: 12`");
    expect(text).toContain("90 seconds");
  });

  test("has one table and no heading for a protocol while no model was measured with protocol 2, and says so", () => {
    const text = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    expect(text).not.toContain(SECOND_HEADING);
    expect(text).not.toContain(FIRST_HEADING);
    expect(text).toContain(
      "\n\nThese models were measured with protocol 1: six surfaces, five consecutive passing runs each.\nEach model below passed all six surfaces.\n",
    );
    expect(text).toContain(
      "\nNo model has been measured with protocol 2 yet: five tasks, five passes in a row for each.\n\n| Model |",
    );
    expect(rows(text)).toHaveLength(3);
  });

  test("lists a model of protocol 2 under its own heading, with its window and its server, and no longer under the other", () => {
    const text = generated({
      [PROFILES]: profiles([...MODELS, { ...entry("beta:9b", { retryEmptyTurn: true }), ...SECOND }]),
      [MODELS_DOC]: README,
    });
    const [second, first] = text.split(`${FIRST_HEADING}\n`);
    expect(text).toContain(
      "\n4 models were measured: 1 with protocol 2, the current one, and 3 with protocol 1, the one before it.\nThe two protocols ask different questions, so their results do not compare: a model that passed protocol 1 is not shown to be better than one that missed a task of protocol 2.\nOnly the model of protocol 2 was asked with a known context window.\n",
    );
    expect(text).not.toContain("supported");
    expect(text).not.toContain("No model has been measured");
    expect(rows(second)).toEqual([
      "| `beta:9b` | 32,768 | llama.cpp b9100 | `retryEmptyTurn: true` |",
      `| \`beta:9b\` | 32,768 |${ALL_PASSED}`,
    ]);
    expect(rows(first)).toHaveLength(3);
  });

  test("writes the same model at a larger window as one more row of it, smallest window first, and counts it once", () => {
    const larger = (contextWindow: number) => ({
      contextWindow,
      server: { name: "vLLM", version: "0.9" },
      measured: "m",
      tasks: TASKS,
    });
    const text = generated({
      [PROFILES]: profiles([{ ...entry("beta:9b"), ...SECOND, largerWindows: [larger(262144), larger(131072)] }]),
      [MODELS_DOC]: README,
    });
    expect(text).toContain("\n1 model was measured, with protocol 2.\n");
    expect(rows(text)).toEqual([
      "| `beta:9b` | 32,768 | llama.cpp b9100 | none |",
      "| `beta:9b` | 131,072 | vLLM 0.9 | none |",
      "| `beta:9b` | 262,144 | vLLM 0.9 | none |",
      `| \`beta:9b\` | 32,768 |${ALL_PASSED}`,
      `| \`beta:9b\` | 131,072 |${ALL_PASSED}`,
      `| \`beta:9b\` | 262,144 |${ALL_PASSED}`,
    ]);
    expect(text).toContain("\nWith a window of 131,072 tokens `beta:9b` passed the same tasks as with 32,768.\n");
    // Every model was measured again, so the second heading has nothing left to say.
    expect(text).not.toContain(FIRST_HEADING);
  });

  test("compares a larger window with the smallest one of the same model, task by task", () => {
    const passed = (runs: number, right: number) => ({ runs, passed: right, inARow: right, rowAtEnd: right });
    const missed = (runs: number, right: number) => ({ runs, passed: right, inARow: Math.min(right, 2), rowAtEnd: 0 });
    const at = (contextWindow: number, tasks: Record<string, unknown>) => ({
      contextWindow,
      server: SECOND.server,
      measured: "m",
      tasks: { ...TASKS, ...tasks },
    });
    const text = generated({
      [PROFILES]: profiles([
        {
          ...entry("beta:9b"),
          ...SECOND,
          tasks: {
            ...TASKS,
            "cost on app-500": missed(10, 5),
            "slow on sample": missed(6, 0),
            "suggest on sample": missed(6, 0),
          },
          largerWindows: [
            // The follow-up was not judged here, so there is nothing of it to compare.
            at(131072, {
              "cost on app-500": missed(6, 0),
              "large on app-500": missed(0, 0),
              "slow on sample": missed(8, 0),
              "suggest on sample": missed(6, 0),
            }),
            at(262144, { "slow on sample": passed(5, 5), "suggest on sample": missed(6, 0) }),
          ],
        },
      ]),
      [MODELS_DOC]: README,
    });
    expect(text.split("\n").filter((line) => line.startsWith("With a window of"))).toEqual([
      "With a window of 131,072 tokens `beta:9b` passed 3 of 7 tasks, against 4 with 32,768; the question on 500 tables was right less often, in 0 of 6 runs against 5 of 10.",
      "With a window of 262,144 tokens `beta:9b` passed 6 of 7 tasks, against 4 with 32,768; the question on 500 tables was right more often, in 5 of 5 runs against 5 of 10; the slow query was right more often, in 5 of 5 runs against 0 of 6.",
    ]);
  });

  test("says how many runs of a task passed, so four of five in a row does not look like none", () => {
    const tasks = {
      ...TASKS,
      "cost on sample": {
        runs: 10,
        passed: 7,
        inARow: 4,
        rowAtEnd: 0,
        note: "names the right department with a wrong amount.",
      },
      "large on sample": { runs: 7, passed: 7, inARow: 7, rowAtEnd: 7 },
      "slow on sample": { runs: 6, passed: 1, inARow: 1, rowAtEnd: 0 },
      "large on app-500": { runs: 0, passed: 0, inARow: 0, rowAtEnd: 0 },
      "server on app-500": { runs: 4, passed: 4, inARow: 4, rowAtEnd: 4 },
    };
    const text = generated({
      [PROFILES]: profiles([{ ...entry("beta:9b"), ...SECOND, tasks }]),
      [MODELS_DOC]: README,
    });
    expect(rows(text)[1]).toBe(
      "| `beta:9b` | 32,768 | no, 7 of 10 | yes, 5 of 5 | yes, 7 of 7 | not judged | no, 1 of 6 | yes, 5 of 5 | not finished, 4 of 4 |",
    );
    expect(text).toContain(
      "- `beta:9b` at 32,768 tokens, question on the sample: names the right department with a wrong amount.\n",
    );
  });

  test("says no for a further question that has too few runs of its question left", () => {
    const tasks = {
      ...TASKS,
      "cost on app-500": { runs: 8, passed: 2, inARow: 2, rowAtEnd: 0 },
      "large on app-500": { runs: 2, passed: 2, inARow: 2, rowAtEnd: 2 },
    };
    const text = generated({
      [PROFILES]: profiles([{ ...entry("beta:9b"), ...SECOND, tasks }]),
      [MODELS_DOC]: README,
    });
    expect(rows(text)[1]).toContain("| no, 2 of 8 |");
    expect(rows(text)[1]).toContain("| no, 2 of 2 |");
    expect(text).not.toContain("not finished");
  });

  test("puts a model of which a task did not pass under the known limits with the reason", () => {
    const cost = { runs: 6, passed: 0, inARow: 0, rowAtEnd: 0, note: "names no department." };
    const failed = { ...entry("gamma:1b"), ...SECOND, tasks: { ...TASKS, "cost on sample": cost } };
    const text = generated({
      [PROFILES]: profiles([...MODELS, { ...entry("beta:9b"), ...SECOND }, failed]),
      [MODELS_DOC]: README,
    });
    expect(text).toContain(
      "\n5 models were measured: 2 with protocol 2, the current one, and 3 with protocol 1, the one before it.\n",
    );
    const [second, limits] = text.split("\n## Known limits\n");
    expect(second).toContain("`beta:9b`");
    expect(second).not.toContain("gamma:1b");
    const [known] = limits.split(FIRST_HEADING);
    expect(rows(known)).toHaveLength(2);
    expect(known).toContain("- `gamma:1b` at 32,768 tokens, question on the sample: names no department.\n");

    const alone = generated({ [PROFILES]: profiles([failed]), [MODELS_DOC]: README });
    expect(alone).toContain("\n1 model was measured, with protocol 2.\n");
    expect(alone).toContain(
      "No model has passed every task yet; the known limits say which tasks each one passed.\n\n## Known limits\n",
    );
  });

  test("says why the first question is hard while no model of the table passed it once, and stops when one did", () => {
    const hard =
      "leave out past salaries and past departments by itself, or say that it counted all years: none of these";
    const page = (passed: number) => {
      const cost = { runs: 7, passed, inARow: passed, rowAtEnd: 0 };
      return generated({
        [PROFILES]: profiles([{ ...entry("beta:9b"), ...SECOND, tasks: { ...TASKS, "cost on sample": cost } }]),
        [MODELS_DOC]: README,
      });
    };
    expect(page(0)).toContain(hard);
    expect(page(1)).not.toContain(hard);
  });

  test("states the turn limit of protocol 2 as the one Studio runs with, since its runs had another", () => {
    const text = generated({
      [PROFILES]: profiles([...MODELS, { ...entry("beta:9b"), ...SECOND }]),
      [MODELS_DOC]: README,
    });
    const [second, first] = text.split(`${FIRST_HEADING}\n`);
    expect(second).toContain("Studio's turn limit is 90 seconds unless a row sets `turnTimeoutMs`.");
    expect(first).toContain("The turn limit was 90 seconds unless a row sets `turnTimeoutMs`.");
  });

  test("a write over a current README writes nothing", () => {
    const current = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    const run = planted({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: current });
    expect(main(["--write"], run.io)).toBe(0);
    expect(run.written).toEqual({});
  });
});

describe("the drift check", () => {
  test("fails on a README whose block differs from what the write produces, and writes nothing", () => {
    const stale = generated({ [PROFILES]: profiles(MODELS.slice(0, 2)), [MODELS_DOC]: README });
    const run = planted({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: stale });
    expect(main(["--check"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toEqual([
      `${MODELS_DOC}: differs from what bun run models:docs writes; run it and commit the result.`,
    ]);
  });

  test("passes on a README the write produced", () => {
    const current = generated({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: README });
    const run = planted({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: current });
    expect(main(["--check"], run.io)).toBe(0);
    expect(run.errors).toEqual([]);
  });
});

describe("what the generator refuses", () => {
  test("a profiles document the tuning contract refuses, and nothing is written", () => {
    const run = planted({ [PROFILES]: profiles([{ id: "broken:1b", settings: STATED }]), [MODELS_DOC]: README });
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toHaveLength(1);
    expect(run.errors[0]).toContain(PROFILES);
  });

  test("a profiles document that is not JSON, in one line naming the file, and nothing is written", () => {
    const run = planted({ [PROFILES]: "{ not json", [MODELS_DOC]: README });
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toHaveLength(1);
    expect(run.errors[0]).toStartWith(`${PROFILES}: `);
    expect(run.errors[0]).not.toContain("\n");
  });

  test("a missing profiles document or README, by name", () => {
    const run = planted({});
    expect(main(["--check"], run.io)).toBe(1);
    expect(run.errors).toEqual([`${PROFILES}: the file is missing.`, `${MODELS_DOC}: the file is missing.`]);
  });

  test.each([
    ["no markers", "# Models\n"],
    ["two start markers", `${BLOCK_START}\n${BLOCK_START}\n${BLOCK_END}\n`],
    ["two end markers", `${BLOCK_START}\n${BLOCK_END}\n${BLOCK_END}\n`],
    ["the end before the start", `${BLOCK_END}\n${BLOCK_START}\n`],
  ])("a README with %s, and nothing is written", (_case, text) => {
    const run = planted({ [PROFILES]: profiles(MODELS), [MODELS_DOC]: text });
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toEqual([
      `${MODELS_DOC}: must hold the lines ${BLOCK_START} and ${BLOCK_END} once each, start before end.`,
    ]);
  });

  test.each([[[]], [["--both"]], [["--write", "--check"]]])("the command line %j, with the usage", (argv) => {
    const run = planted({});
    expect(main(argv, run.io)).toBe(2);
    expect(run.errors).toEqual(["Usage: bun scripts/models-doc.ts --write | --check"]);
  });
});

describe("the working tree", () => {
  test("the roster block of docs/llms/README.md is current", () => {
    const errors: string[] = [];
    const code = main(["--check"], {
      ...realIo(ROOT),
      write: (file) => {
        throw new Error(`check mode wrote ${file}`);
      },
      log: () => {},
      error: (line) => errors.push(line),
    });
    expect(errors).toEqual([]);
    expect(code).toBe(0);
  });
});
