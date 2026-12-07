/**
 * The line tokenizer of the tokenizer entry over two fixture grammars, neither naming an engine: command-words.json,
 * a grammar of commands with word lists, a line comment and two quote states, and command-line.json, a grammar of
 * positions (a lead word, a verb, its arguments) whose quotes are entered from every position and whose line end
 * resets the position. Each line is read as Monaco's Monarch loop reads it: the state's rules in order against the rest
 * of the line, the first match winning, one character of the editor's foreground where none matches.
 *
 * No line here is longer than 4,096 characters: the bound on a long line is measured in a Node child only
 * (backtracking-child.test.ts). Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  type CompiledTokenizer,
  compileTokenizer,
  composeTokenizerData,
  INITIAL_TOKENIZER_STATE,
  TOKENIZER_STEPS_PER_CHARACTER,
  type TokenizerLineState,
  tokenizeEditorLine,
  tokenizerRefusals,
  tokenizerStatesEqual,
  traceEditorLine,
} from "@libredb/provider-sdk/tokenizer";

function fixture(name: string): EditorTokenizer {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/tokenizer", name), "utf8")) as EditorTokenizer;
}

/** Each line's tokens as `[text, token]` pairs, the state carried from line to line from the initial one. */
function read(tokenizer: CompiledTokenizer, lines: readonly string[]): [string, string][][] {
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  return lines.map((line) => {
    const answer = tokenizeEditorLine(tokenizer, line, state);
    state = answer.state;
    return answer.tokens.map(({ start, token }, index) => [
      line.slice(start, answer.tokens[index + 1]?.start ?? line.length),
      token,
    ]);
  });
}

describe("the tokenizer entry's line tokenizer", () => {
  const words = compileTokenizer(fixture("command-words.json"));
  const positions = compileTokenizer(fixture("command-line.json"));

  test("rules are tried in order on the rest of the line, a quote's state returns to the state that pushed it, and a line end resets the position", () => {
    expect(read(words, ["SCAN 0 MATCH user:* COUNT 50"])).toEqual([
      [
        ["SCAN", "keyword"],
        [" ", "plain"],
        ["0", "number"],
        [" ", "plain"],
        ["MATCH", "function"],
        [" ", "plain"],
        ["user:*", "identifier"],
        [" ", "plain"],
        ["COUNT", "function"],
        [" ", "plain"],
        ["50", "number"],
      ],
    ]);

    // A comment only where the line starts with one, after spaces; a # later in the line is no comment.
    expect(read(words, ["  # note", "SET k v # x"])).toEqual([
      [["  # note", "comment"]],
      [
        ["SET", "keyword"],
        [" ", "plain"],
        ["k", "identifier"],
        [" ", "plain"],
        ["v", "identifier"],
        [" # ", "plain"],
        ["x", "identifier"],
      ],
    ]);

    // An open quote carries into the next line, a # first on that line included, and the closing quote returns to the
    // state that pushed it.
    expect(read(words, ['SET k "a', '# b" x'])).toEqual([
      [
        ["SET", "keyword"],
        [" ", "plain"],
        ["k", "identifier"],
        [" ", "plain"],
        ['"a', "string"],
      ],
      [
        ['# b"', "string"],
        [" ", "plain"],
        ["x", "identifier"],
      ],
    ]);

    // \b at the position sees no character before it, and a word boundary inside the match is still read.
    expect(read(words, ["1x", "-2.5 x1"])).toEqual([
      [
        ["1", "plain"],
        ["x", "identifier"],
      ],
      [
        ["-2.5", "number"],
        [" ", "plain"],
        ["x1", "identifier"],
      ],
    ]);

    // After a line of arguments the next line starts at the lead again; a quote open at the line's end is not reset.
    expect(read(positions, ["tool put --ttl 5 k", "get k", 'put "a', 'b" --x'])).toEqual([
      [
        ["tool", "comment"],
        [" ", "plain"],
        ["put", "keyword"],
        [" ", "plain"],
        ["--ttl", "operator"],
        [" ", "plain"],
        ["5", "identifier"],
        [" ", "plain"],
        ["k", "identifier"],
      ],
      [
        ["get", "keyword"],
        [" ", "plain"],
        ["k", "identifier"],
      ],
      [
        ["put", "keyword"],
        [" ", "plain"],
        ['"a', "string"],
      ],
      [
        ['b"', "string"],
        [" ", "plain"],
        ["--x", "operator"],
      ],
    ]);
  });

  test("a word list is read case-blind only under ignoreCase", () => {
    const caseSensitive = compileTokenizer({ ...fixture("command-words.json"), ignoreCase: false });
    expect([read(words, ["scan"]), read(caseSensitive, ["scan"]), read(caseSensitive, ["SCAN"])]).toEqual([
      [[["scan", "keyword"]]],
      [[["scan", "identifier"]]],
      [[["SCAN", "keyword"]]],
    ]);
  });

  test("an empty line has no token and keeps its state, and a line's steps stay within its budget", () => {
    const opened = tokenizeEditorLine(words, 'GET "a', INITIAL_TOKENIZER_STATE);
    const empty = tokenizeEditorLine(words, "", opened.state);
    expect([empty.tokens, empty.steps, empty.exhausted, tokenizerStatesEqual(empty.state, opened.state)]).toEqual([
      [],
      0,
      false,
      true,
    ]);
    const line = "SET user:1 v EX 60 ".repeat(200);
    const answer = tokenizeEditorLine(words, line, INITIAL_TOKENIZER_STATE);
    expect(answer.exhausted).toBe(false);
    expect(answer.steps).toBeLessThan(TOKENIZER_STEPS_PER_CHARACTER * (line.length + 1));
  });

  test("past its budget the rest of the line is one plain token, in the state reached", () => {
    const quadratic = compileTokenizer({
      ignoreCase: false,
      states: [
        {
          name: "root",
          rules: [
            { pattern: '"', token: "string", push: "quoted" },
            { pattern: "a*b", token: "keyword" },
          ],
        },
        {
          name: "quoted",
          rules: [
            { pattern: "a*b", token: "string" },
            { pattern: '"', token: "string", pop: true },
          ],
        },
      ],
    });
    const line = `b"${"a".repeat(4000)}`;
    const answer = tokenizeEditorLine(quadratic, line, INITIAL_TOKENIZER_STATE);
    expect(answer.exhausted).toBe(true);
    expect(answer.tokens.slice(0, 2)).toEqual([
      { start: 0, token: "keyword" },
      { start: 1, token: "string" },
    ]);
    const last = answer.tokens.at(-1);
    expect(last?.token).toBe("plain");
    expect(answer.state).toEqual({ main: 0, nested: 1 });
    expect(answer.steps).toBeLessThanOrEqual(TOKENIZER_STEPS_PER_CHARACTER * (line.length + 1) + 2 * 1024);
  });

  test("two states are equal exactly when their members are, and the initial state is frozen", () => {
    expect(Object.isFrozen(INITIAL_TOKENIZER_STATE)).toBe(true);
    expect(INITIAL_TOKENIZER_STATE).toEqual({ main: 0, nested: null });
    const pushed = tokenizeEditorLine(words, '"', INITIAL_TOKENIZER_STATE).state;
    const again = tokenizeEditorLine(words, "'x' \"", INITIAL_TOKENIZER_STATE).state;
    const single = tokenizeEditorLine(words, "'", INITIAL_TOKENIZER_STATE).state;
    expect([
      tokenizerStatesEqual(pushed, again),
      tokenizerStatesEqual(pushed, single),
      tokenizerStatesEqual(pushed, INITIAL_TOKENIZER_STATE),
      Object.isFrozen(pushed),
    ]).toEqual([true, false, false, true]);
  });

  test("a state that is not one of the tokenizer's is refused with a TypeError", () => {
    expect(() => tokenizeEditorLine(words, "x", { main: 1, nested: null })).toThrow(TypeError);
    expect(() => tokenizeEditorLine(words, "x", { main: 0, nested: 0 })).toThrow(TypeError);
    expect(() => tokenizeEditorLine(words, "x", { main: 12, nested: null })).toThrow(TypeError);
    expect(() => traceEditorLine(words, "x", { main: 0, nested: 0 })).toThrow(TypeError);
  });

  test("the trace of a line merges to its tokens", () => {
    const texts: [CompiledTokenizer, readonly string[]][] = [
      [words, ["SCAN 0 MATCH user:* COUNT 50", "  # note", "SET k v # x", 'SET k "a', '# b" x', "1x", "-2.5 x1", ""]],
      [words, ["GET 'a\\'b' \"c\\\"d\" \u00e9 ", "scan", "SET user:1 v EX 60 ".repeat(40)]],
      [positions, ["tool put --ttl 5 k", "get k", 'put "a', 'b" --x', "", "tool"]],
    ];
    for (const [tokenizer, lines] of texts) {
      let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
      for (const line of lines) {
        const tokens = tokenizeEditorLine(tokenizer, line, state);
        const trace = traceEditorLine(tokenizer, line, state);
        const merged = trace.matches.flatMap((match, index) =>
          index > 0 && trace.matches[index - 1]?.token === match.token
            ? []
            : [{ start: match.start, token: match.token }],
        );
        expect({ line, merged, state: trace.state, steps: trace.steps, exhausted: trace.exhausted }).toEqual({
          line,
          merged: [...tokens.tokens],
          state: tokens.state,
          steps: tokens.steps,
          exhausted: tokens.exhausted,
        });
        // The matches cover the line in order, each starting in the state the one before it ended in.
        expect(trace.matches.at(0)?.before ?? state).toEqual(state);
        trace.matches.forEach((match, index) => {
          const next = trace.matches[index + 1];
          expect(match.end).toBeGreaterThan(match.start);
          if (next !== undefined) expect([next.start, next.before]).toEqual([match.end, match.after]);
          else expect(match.end).toBe(line.length);
        });
        state = tokens.state;
      }
    }
  });

  test("the trace of a line past its budget ends with the rest of the line as one plain match", () => {
    const quadratic = compileTokenizer({
      ignoreCase: false,
      states: [{ name: "root", rules: [{ pattern: "a*b", token: "keyword" }] }],
    });
    const line = `b${"a".repeat(4000)}`;
    const trace = traceEditorLine(quadratic, line, INITIAL_TOKENIZER_STATE);
    const tokens = tokenizeEditorLine(quadratic, line, INITIAL_TOKENIZER_STATE);
    expect([trace.exhausted, trace.steps]).toEqual([true, tokens.steps]);
    expect(trace.matches.at(-1)).toMatchObject({ end: line.length, token: "plain" });
    expect(trace.matches[0]).toMatchObject({ start: 0, end: 1, token: "keyword" });
  });

  test("a tokenizer that leaves its word lists out draws no keyword, and a rule that names a list is refused", () => {
    // A tokenizer with no word list leaves the member out, its only spelling of none (#3252).
    const rules = [
      { pattern: "[A-Za-z]+", token: "identifier" as const },
      { pattern: "\\s+", token: "plain" as const },
    ];
    const plain = compileTokenizer({ ignoreCase: true, states: [{ name: "root", rules }] });
    expect(read(plain, ["SCAN key"])).toEqual([
      [
        ["SCAN", "identifier"],
        [" ", "plain"],
        ["key", "identifier"],
      ],
    ]);

    const naming: EditorTokenizer = {
      ignoreCase: true,
      states: [{ name: "root", rules: [{ ...rules[0], words: [{ list: "keywords", token: "keyword" }] }, rules[1]] }],
    };
    expect(tokenizerRefusals(naming)).toEqual([
      { rule: "tokenizer-word-list-undeclared", pointer: "/states/0/rules/0/words/0/list" },
    ]);
  });

  test("a tokenizer composed reads each member it leaves out at its none and keeps each it states", () => {
    const rule = { pattern: "[a-z]+", token: "identifier" as const };
    expect(composeTokenizerData({ ignoreCase: false, states: [{ name: "root", rules: [rule] }] })).toEqual({
      ignoreCase: false,
      wordLists: [],
      states: [{ name: "root", rules: [{ ...rule, words: [] }] }],
      lineComment: null,
      autoClosingPairs: [],
    });
    const stated = fixture("command-words.json");
    const composed = composeTokenizerData(stated);
    expect<unknown[]>([composed.wordLists, composed.lineComment, composed.autoClosingPairs]).toEqual([
      stated.wordLists,
      stated.lineComment,
      stated.autoClosingPairs,
    ]);
    expect(composed.states.flatMap((state) => state.rules.map((each) => each.words))).toEqual(
      stated.states.flatMap((state) => state.rules.map((each) => each.words ?? [])),
    );
  });
});
