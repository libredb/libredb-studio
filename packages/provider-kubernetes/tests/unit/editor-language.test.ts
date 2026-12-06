/**
 * The kubectl editor language as the manifest states it (`editor.language`): its editor id, its line comment and its
 * self-closing quotes, and the token each role is drawn as, read through the SDK's tokenizer as Studio's editor reads
 * it.
 *
 * Ported from Studio's legacy kubectl language test (tests/unit/editor/kubectl-language.test.ts at 6ca9c0593) with its
 * titles where the body is the same fact: legacy registered a tokens provider over the console's lexer, and the
 * package states the tokenizer as data (grammar.test.ts holds it to the lexer over a corpus). How Studio registers a
 * stated language once under its editor id is Studio's to hold, and the tokens provider's state class has no
 * counterpart: the SDK's tokenizer carries its own state.
 */
import { describe, expect, test } from "bun:test";
import { INITIAL_SHELL_LINE_STATE } from "@libredb/provider-sdk/console";
import type { EditorTokenizer } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INITIAL_KUBECTL_LEX_STATE } from "../../src/lexer";

const language = manifestJson.engines[0]?.editor.language as {
  readonly monacoId: string;
  readonly tokenizerData?: EditorTokenizer;
};

/** The manifest's tokenizer, compiled as Studio's editor compiles it. */
function tokenizer() {
  if (language.tokenizerData === undefined) throw new Error("The manifest states no editor.language.tokenizerData.");
  return compileTokenizer(language.tokenizerData);
}

/**
 * One line's tokens as `token:text`, read from `state`, with the state it leaves. Neighbouring matches of one token are
 * one token, as the editor shows them, and a blank's token is written empty, as the legacy test wrote it.
 */
function draw(
  line: string,
  state: TokenizerLineState = INITIAL_TOKENIZER_STATE,
): { readonly tokens: string[]; readonly after: TokenizerLineState } {
  const read = tokenizeEditorLine(tokenizer(), line, state);
  const runs: { token: string; start: number }[] = [];
  for (const token of read.tokens) {
    if (runs[runs.length - 1]?.token !== token.token) runs.push({ token: token.token, start: token.start });
  }
  const tokens = runs.map((run, index) => {
    const end = runs[index + 1]?.start ?? line.length;
    return `${run.token === "plain" ? "" : run.token}:${line.slice(run.start, end)}`;
  });
  return { tokens, after: read.state };
}

describe("the kubectl editor language", () => {
  test("comments start with #, and single and double quotes close themselves", () => {
    expect(language.monacoId).toBe("kubectl");
    expect(language.tokenizerData?.lineComment).toBe("#");
    expect(language.tokenizerData?.autoClosingPairs).toEqual([
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ]);
  });
});

describe("the token type of each role", () => {
  test("lead as a comment, command as a keyword, flag as a function, word, string, comment, invalid", () => {
    // The blank after the prompt is drawn with the prompt (the difference list's dollar-blank class), so the prompt,
    // its blank and `kubectl` show as one comment.
    expect(draw("$ kubectl get pods -l 'app=web' $x # note").tokens).toEqual([
      "comment:$ kubectl",
      ": ",
      "keyword:get",
      ": ",
      "identifier:pods",
      ": ",
      "function:-l",
      ": ",
      "string:'app=web'",
      ": ",
      "invalid:$",
      "identifier:x",
      ": ",
      "comment:# note",
    ]);
  });

  test("starts from the shared reader's initial state", () => {
    // The lexer starts from the shared reader's initial state, and the tokenizer from its first state, where a text's
    // first word is its command.
    expect(INITIAL_KUBECTL_LEX_STATE).toBe(INITIAL_SHELL_LINE_STATE);
    expect(language.tokenizerData?.states[0]?.name).toBe("before");
    expect(draw("get pods").tokens).toEqual(["keyword:get", ": ", "identifier:pods"]);
  });

  test("a quote open at the end of a line carries into the next as a string", () => {
    const first = draw("get pods -l 'a");
    expect(first.tokens).toEqual(["keyword:get", ": ", "identifier:pods", ": ", "function:-l", ": ", "string:'a"]);
    expect(draw("b'", first.after).tokens).toEqual(["string:b'"]);
  });
});
