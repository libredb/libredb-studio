/**
 * The S3 command line's editor language as the manifest states it: the s3 engine's `editor.language`, its tokenizer
 * read by the SDK's tokenizer, which Studio registers under `monacoId` through Monaco's tokens provider. The token
 * titles are Studio's legacy S3 language test's (tests/unit/editor/s3-language.test.ts at the branch's base), each with
 * its legacy table kept and read through the A8 answer change rows grammar.test.ts counts over the corpus: a blank
 * after a prompt, aws, s3 or s3api is drawn in that word's token (blank-with-word), and a service past the shell
 * reader's eighth word is drawn as the parser reads it (past-eighth-word).
 *
 * How Studio registers the tokenizer once under its id, with no Monarch grammar, leaves a language already registered
 * under the id alone, and compares the line states the editor carries are Studio's to hold (stage 3 host rows); the
 * legacy tokens provider's state class has no counterpart in the data, whose line state is the SDK's.
 */
import { describe, expect, test } from "bun:test";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { lexerLineTokens } from "../helpers/lexer-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const stated = engine?.editor.language.tokenizerData;
if (engine === undefined || stated === undefined) throw new Error("The s3 engine states no tokenizer.");
const GRAMMAR: EditorTokenizer = stated;
const COMPILED = compileTokenizer(GRAMMAR);

/** The name of a main state of the data. */
const stateName = (index: number): string => GRAMMAR.states[index]?.name as string;

/** One line's tokens as `type:text`, read through the data from `state`, with the state it leaves. */
function draw(
  line: string,
  state: TokenizerLineState = INITIAL_TOKENIZER_STATE,
): { readonly tokens: string[]; readonly after: TokenizerLineState } {
  const read = tokenizeEditorLine(COMPILED, line, state);
  const drawn = read.tokens.map((token, index) => {
    const end = read.tokens[index + 1]?.start ?? line.length;
    return `${token.token}:${line.slice(token.start, end)}`;
  });
  return { tokens: drawn, after: read.state };
}

describe("the S3 command line's editor language", () => {
  test("the id is the one an s3 tab renders in, with no console of its own", () => {
    expect(engine.editor.language.monacoId).toBe("s3");
    // A language is a console exactly where it states console data (#3252).
    expect(Object.hasOwn(engine.editor.language, "consoleData")).toBe(false);
    expect(engine.editor.dialect?.name).toBe("s3");
  });

  test("comments start with #, and single and double quotes close themselves", () => {
    expect(GRAMMAR.lineComment).toBe("#");
    expect(GRAMMAR.autoClosingPairs).toEqual([
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ]);
  });
});

describe("the token type of each role", () => {
  test("lead as a comment, service and operation as keywords, flag as a function, path and string as strings", () => {
    // The legacy table, whitespace drawn plain where the legacy provider drew no scope; a blank after the prompt, aws
    // and the service is drawn in that word's token (blank-with-word), so the editor joins it to its neighbours.
    expect(draw("$ aws s3api head-object --bucket b 'a b' s3://x $y # note").tokens).toEqual([
      "comment:$ aws ",
      "keyword:s3api head-object",
      "plain: ",
      "function:--bucket",
      "plain: ",
      "identifier:b",
      "plain: ",
      "string:'a b'",
      "plain: ",
      "string:s3://x",
      "plain: ",
      "invalid:$",
      "identifier:y",
      "plain: ",
      "comment:# note",
    ]);
  });

  test("Studio's preview is drawn as a service, and a service past the eighth word as the parser reads it", () => {
    expect(draw("preview s3://b/k").tokens).toEqual(["keyword:preview", "plain: ", "string:s3://b/k"]);
    const late = "aws --endpoint-url http://h:9000 --region r --output json --no-cli-pager s3api head-object";
    const tokens = draw(late).tokens;
    expect(tokens.at(-1)).toBe("keyword:s3api head-object");
    // The lexer stops naming roles at the shell reader's eighth word (past-eighth-word).
    expect((lexerLineTokens(late)[0] as string[]).at(-1)).toBe("identifier");
  });

  test("starts in the state before a command, and carries an open quote to the next line", () => {
    expect(stateName(INITIAL_TOKENIZER_STATE.main)).toBe("before");
    expect(INITIAL_TOKENIZER_STATE.nested).toBeNull();
    const first = draw("aws s3api head-object --key 'a");
    expect(stateName(first.after.main)).toBe("squote");
    const second = draw("b'", first.after);
    expect(second.tokens).toEqual(["string:b'"]);
    expect(stateName(second.after.main)).toBe("after");
  });

  test("a line a backslash-newline continues is read on with no role, and a second command line is drawn invalid", () => {
    const first = draw("aws s3 ls \\");
    expect(draw("  --recursive s3://b", first.after).tokens).toEqual([
      "plain:  ",
      "function:--recursive",
      "plain: ",
      "string:s3://b",
    ]);
    const done = draw("aws s3 ls");
    expect(draw("  # a note", done.after).tokens).toEqual(["plain:  ", "comment:# a note"]);
    expect(draw("aws s3 ls", done.after).tokens).toEqual(["invalid:aws s3 ls"]);
  });
});
