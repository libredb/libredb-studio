/**
 * No line holds the tokenizer's caller longer than the line's step budget, measured only in a Node child.
 *
 * Each case is a grammar the subset admits whose pattern a backtracking engine runs in quadratic, cubic or exponential
 * time on one line of 65,536 characters, under Monaco's Monarch loop, which tries each rule at every position of the
 * line. The tokenizer's matcher never backtracks, so one attempt is linear in the rest of the line, and the line's
 * budget, `TOKENIZER_STEPS_PER_CHARACTER` steps per character, bounds the attempts together. A regression in either
 * would run for minutes, so no case runs in this process: each runs in a Node child under a 256 MiB heap and a 20 s
 * timeout (tests/helpers/node-child.ts) and fails within seconds. The child also tokenizes an honest line of commands
 * of the same length, which must not exhaust its budget, and reports its steps per character, the margin the budget
 * keeps over honest text.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { compileTokenizer, INITIAL_TOKENIZER_STATE, tokenizeEditorLine } from "@libredb/provider-sdk/tokenizer";
import { boundedChild } from "../helpers/node-child";

/** The old space each child may use. */
const HEAP_LIMIT_MIB = 256;

/** The length of the line each case tokenizes: 64 KiB. */
const LINE_LENGTH = 65_536;

/** The most a line of LINE_LENGTH may cost: its budget, and the one position the matcher finishes past it. */
const MOST_STEPS_PER_CHARACTER = 512;
const LONGEST_PROGRAM = 1024;
const STEP_BOUND = MOST_STEPS_PER_CHARACTER * (LINE_LENGTH + 1) + 2 * LONGEST_PROGRAM;

interface ChildDeps {
  readonly compileTokenizer: typeof compileTokenizer;
  readonly tokenizeEditorLine: typeof tokenizeEditorLine;
  readonly INITIAL_TOKENIZER_STATE: typeof INITIAL_TOKENIZER_STATE;
  readonly TOKENIZER_STEPS_PER_CHARACTER: number;
  readonly commandWords: unknown;
}

interface ChildReport {
  readonly name: string;
  readonly perCharacter: number;
  readonly steps: number;
  readonly exhausted: boolean;
  readonly milliseconds: number;
}

/** Runs in the child, from its text: one case's grammar over one line of 65,536 characters. */
function runCase(deps: ChildDeps, name: string): ChildReport {
  const length = 65_536;
  const one = (pattern: string) => ({
    ignoreCase: false,
    wordLists: [],
    states: [{ name: "root", rules: [{ pattern, token: "keyword" }] }],
    lineComment: null,
    autoClosingPairs: [],
  });
  const cases: Record<string, () => [unknown, string]> = {
    quadratic: () => [one("a*b"), "a".repeat(length)],
    cubic: () => [one("a*a*a*b"), "a".repeat(length)],
    exponential: () => [one("(a|a)*b"), "a".repeat(length)],
    nested: () => [one("(a+)+b"), "a".repeat(length)],
    number: () => [one("-?\\b\\d+(\\.\\d+)?\\b"), `${"1".repeat(length - 1)}x`],
    rules: () => [
      {
        ignoreCase: false,
        wordLists: [],
        states: [
          {
            name: "root",
            rules: Array.from({ length: 24 }, (_, index) => ({
              pattern: index === 23 ? "q|r|s|z" : `q${index}a|q${index}b|q${index}c|q${index}d`,
              token: "keyword",
            })),
          },
        ],
        lineComment: null,
        autoClosingPairs: [],
      },
      "z".repeat(length),
    ],
    deadClosures: () => [
      {
        ignoreCase: false,
        wordLists: [],
        states: [
          {
            name: "root",
            rules: Array.from({ length: 24 }, () => ({
              pattern: Array.from(
                { length: 32 },
                (_, index) => `\\B${"ab"[index >> 4]}${"abcdefghijklmnop"[index & 15]}`,
              ).join("|"),
              token: "keyword",
            })),
          },
        ],
        lineComment: null,
        autoClosingPairs: [],
      },
      "a".repeat(length),
    ],
    honest: () => {
      const commands = 'SET user:1 "a b" EX 60 GET user:1 SCAN 0 MATCH user:* COUNT 50 HSET h f -2.5 ';
      return [deps.commandWords, commands.repeat(Math.ceil(length / commands.length)).slice(0, length)];
    },
  };
  const [grammar, line] = (cases[name] as () => [unknown, string])();
  const tokenizer = deps.compileTokenizer(grammar as Parameters<ChildDeps["compileTokenizer"]>[0]);
  const started = performance.now();
  const answer = deps.tokenizeEditorLine(tokenizer, line, deps.INITIAL_TOKENIZER_STATE);
  return {
    name,
    perCharacter: deps.TOKENIZER_STEPS_PER_CHARACTER,
    steps: answer.steps,
    exhausted: answer.exhausted,
    milliseconds: Math.round(performance.now() - started),
  };
}

const child = boundedChild({
  label: "tokenizer-budget",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "src", "tokenizer", "index.ts"),
      names: ["compileTokenizer", "tokenizeEditorLine", "INITIAL_TOKENIZER_STATE", "TOKENIZER_STEPS_PER_CHARACTER"],
    },
    {
      from: path.join(import.meta.dir, "..", "fixtures", "tokenizer", "command-words.json"),
      defaultAs: "commandWords",
    },
  ],
  runCase,
  heapLimitMiB: HEAP_LIMIT_MIB,
  timeoutMs: 20_000,
});

beforeAll(() => child.build(), 60_000);

afterAll(() => {
  child.remove();
});

describe(`the tokenizer's line budget in a Node child under --max-old-space-size=${HEAP_LIMIT_MIB}`, () => {
  test("a 64 KiB line of a backtracking pattern stops at the step budget in a bounded child", async () => {
    const names = ["quadratic", "cubic", "exponential", "nested", "number"];
    // One child per case, each under its own heap bound and timeout.
    const reports = await Promise.all(names.map((name) => child.run<ChildReport>(name)));
    expect(
      reports.map((report) => ({
        name: report.name,
        perCharacter: report.perCharacter,
        exhausted: report.exhausted,
        withinBound: report.steps <= STEP_BOUND,
      })),
    ).toEqual(
      names.map((name) => ({ name, perCharacter: MOST_STEPS_PER_CHARACTER, exhausted: true, withinBound: true })),
    );
  }, 60_000);

  test("24 rules of four alternatives each, only the last matching, keep within the step bound", async () => {
    const report = await child.run<ChildReport>("rules");
    expect(report.steps).toBeLessThanOrEqual(STEP_BOUND);
  }, 30_000);

  test("24 rules whose every attempt dies on \\B before a character is read stop at the step budget", async () => {
    // At each position `\B` sees no character before it and a word character after it, so every option of every
    // rule dies in its opening closure, and no attempt reads a character: the budget must be checked before a closure.
    const report = await child.run<ChildReport>("deadClosures");
    expect({ exhausted: report.exhausted, withinBound: report.steps <= STEP_BOUND }).toEqual({
      exhausted: true,
      withinBound: true,
    });
  }, 30_000);

  test("a 64 KiB line of honest commands is drawn whole, within its budget", async () => {
    const report = await child.run<ChildReport>("honest");
    expect(report.exhausted).toBe(false);
    // The margin the budget keeps over honest text, recorded with the lane's implementation notes.
    console.log(`honest steps per character: ${(report.steps / LINE_LENGTH).toFixed(1)} in ${report.milliseconds} ms`);
    expect(report.steps / LINE_LENGTH).toBeLessThan(MOST_STEPS_PER_CHARACTER / 4);
  }, 30_000);
});
