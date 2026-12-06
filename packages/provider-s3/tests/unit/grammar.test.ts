/**
 * The S3 command line's editor tokenizer stated as data: the s3 engine's `editor.language.tokenizerData`, read by the
 * SDK's tokenizer and compared code unit by code unit with the package's lexer (`tokenizeS3Line`), drawn as Studio's
 * legacy tokens provider drew it, through its `TOKEN_TYPES` map (tests/helpers/lexer-tokens.ts). The lexer is the
 * package's own, so the legacy drawing needs no frozen capture: etcd's and InfluxDB's method.
 *
 * The data reads the command line as the lexer names its roles on the line a command begins on: a prompt (`$` or `%`)
 * and `aws` drawn as a comment, the service and, after s3 or s3api, the operation drawn as keywords, a value-taking
 * global option's value skipped, and every later word by its kind (an option word a function, an s3:// path a string,
 * any other word an identifier). A line a backslash-newline continues is read on with no role, a quote left open reads
 * on as a string, and a line past the command line is drawn invalid but for blanks and comments, as the shell reader's
 * one-command rule reads it. Oxia's declared tokenizer is the shape, as the lexer is Oxia's CLI lexer with S3's lead.
 *
 * Every difference over the corpus is of a class below, counted rather than listed run by run (m13-09's Q5 form, the
 * A8 answer change rows). No class touches what runs or what asks: the parser, the confirmation reader and the agent
 * reader read the text through the lexer, and the tokenizer only colours the editor's text.
 *
 * The corpus is every seed of the package's reader corpus (tests/fixtures/reader-seeds.json: every statement of the
 * agent boundary and scope kits and every string of seven package tests, the console's lexer and commands tests among
 * them), the request functions' texts over the generators' path corpus (tests/fixtures/legacy-generators.json), the
 * statement language's two examples, the texts of Studio's legacy S3 language test, and the edge texts below, one or
 * more for each rule of the data and each class.
 */
import { describe, expect, test } from "bun:test";
import { tokenizeShellLine, type ShellToken } from "@libredb/provider-sdk/console";
import type { EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  traceEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { S3_VALUE_GLOBAL_OPTIONS } from "../../src/console/lexer";
import { S3_STATEMENT_EXAMPLES } from "../../src/console/statement-language";
import generators from "../fixtures/legacy-generators.json" with { type: "json" };
import seeds from "../fixtures/reader-seeds.json" with { type: "json" };
import {
  type DifferenceClass,
  type DifferenceRow,
  differenceClassRefusals,
  type LineStart,
  lineStarts,
  tokenDifferences,
} from "../helpers/grammar-differences";
import { exhaustedLines, grammarLineTokens, lexerLineTokens } from "../helpers/lexer-tokens";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const stated = engine?.editor.language.tokenizerData;
if (stated === undefined) throw new Error("The s3 engine states no editor.language.tokenizerData.");
const GRAMMAR: EditorTokenizer = stated;

/** The token names a declared tokenizer may draw, the schema's closed list. */
const TOKEN_NAMES = (JSON.parse(MANIFEST_SCHEMA_TEXT) as { $defs: { editorTokenName: { enum: string[] } } }).$defs
  .editorTokenName.enum;

/** The texts of Studio's legacy S3 language test (tests/unit/editor/s3-language.test.ts at the branch's base). */
const LEGACY_LANGUAGE_TEXTS: readonly string[] = [
  "$ aws s3api head-object --bucket b 'a b' s3://x $y # note",
  "preview s3://b/k",
  "aws --endpoint-url http://h:9000 --region r --output json --no-cli-pager s3api head-object",
  "aws s3api head-object --key 'a\nb'",
];

/** One text or more for each rule of the data and each class, every invisible character written as an escape. */
const EDGE_TEXTS: readonly string[] = [
  "aws s3api head-object --key 'a",
  "b'",
  "% aws s3 ls",
  "%",
  "$",
  "$ $ aws s3 ls",
  "%x s3 ls",
  "aws",
  "aws\naws s3 ls",
  "aws s3",
  "aws s3api",
  "s3api head-bucket --bucket b",
  "s3 ls s3://b --recursive",
  "aws s3apix head",
  "aws s3x ls",
  "aws awsx s3 ls",
  "aws --region us-east-1 s3 ls",
  "aws --region=us-east-1 s3 ls",
  "aws --regions s3 ls",
  "aws s3 --region us-east-1 ls s3://b",
  "aws s3 --output=json ls",
  "aws --endpoint-url s3://x s3 ls",
  "aws --region -x s3 ls",
  "aws --region 'eu west' s3 ls",
  'aws --region "eu" s3 ls',
  "aws --region 'eu\nwest' s3 ls",
  "aws --debug s3 ls",
  "aws - s3 ls",
  "aws s3 ls \\\n  --recursive s3://b",
  "aws s3 ls \\\n--recursive",
  "aws \\\ns3 ls",
  "\\\naws s3 ls",
  "aws s3 l\\\ns s3://b",
  "aws s3 ls s3://b/a\\\nb",
  "aws s3 ls --page-si\\\nze 5",
  "aws s3 ls 'a\\\nb'",
  'aws s3 ls "a\\\nb"',
  'aws s3 ls "a $ b $"',
  'aws s3 ls "a$b"',
  'aws s3 ls "open\nstill" s3://b',
  "aws s3 ls\naws s3 ls",
  "aws s3 ls\n# a comment\n\n  ",
  "# first\n\naws s3 ls",
  "aws s3 ls; rm x",
  "aws s3 ls | head",
  "aws s3 ls `x`",
  "aws s3 ls a$b $ c$",
  "aws s3 ls ab$",
  "ab$ cd",
  "ab$",
  "aws s3 ls$",
  "aws s3api head-object --bucket b --key a#b # c",
  "aws s3api head-object --bucket=b --key=a",
  "aws s3api head-object --key \\-x",
  "aws s3 ls s3://b'x y'",
  "aws s3 ls x's3://y'",
  "aws s3 'ls'",
  "aws 's3' ls",
  'aws s3"api" head-bucket',
  "aws s3 ls\r\naws s3 ls",
  "aws s3 ls\rnext",
  "aws\ts3\tls",
  "$aws s3 ls",
  "aws s3 ls \u0007 \u202e x",
  "aws s3 ls --x\u2028y",
  "",
  "\n\n",
  "aws s3api list-objects-v2 --bucket b --prefix 2026/ --max-items 5",
  "$x s3 ls",
  "$s3api head-bucket",
  "aws $x s3 ls",
  "aws s3 $x ls",
  "aws --region $x s3 ls",
  "aws s3 ls - x",
];

/** The request functions' texts over the generators' path corpus. */
const GENERATED: readonly string[] = generators.answers.flatMap((answer) =>
  Object.values(answer as Record<string, { readonly text?: string } | null>).flatMap((written) =>
    typeof written?.text === "string" ? [written.text] : [],
  ),
);

const CORPUS: readonly string[] = [
  ...new Set([
    ...seeds.boundary,
    ...seeds.consoleTests,
    ...GENERATED,
    ...S3_STATEMENT_EXAMPLES,
    ...LEGACY_LANGUAGE_TEXTS,
    ...EDGE_TEXTS,
  ]),
];

/** The text of a row's run. */
function runText(row: DifferenceRow, starts: readonly LineStart[]): string {
  return (starts[row.line] as LineStart).line.slice(row.offset, row.offset + row.length);
}

/** The shell reader's tokens of a row's line, read from the state the lexer starts the line in, and its end state. */
function shellLine(row: DifferenceRow, starts: readonly LineStart[]) {
  const start = starts[row.line] as LineStart;
  return tokenizeShellLine(start.line, start.lexer);
}

/** The shell token of a row's line that covers `offset`. */
function shellTokenAt(tokens: readonly ShellToken[], offset: number): ShellToken | undefined {
  return tokens.find((token) => token.start <= offset && offset < token.end);
}

/** A class with the rule that says whether a run is its own. */
interface Classified extends DifferenceClass {
  readonly owns: (row: DifferenceRow, starts: readonly LineStart[]) => boolean;
}

const CLASSES: readonly Classified[] = [
  {
    id: "blank-with-word",
    legacy: "plain",
    declared: "any",
    why: "A prompt, aws, s3 or s3api is the lead or the service, and a $ is data, only where a blank or the line's end follows it, and a rule's token is fixed when it matches, so the rule matches the word together with the blank after it and draws the blank in the word's token. A blank draws no glyph.",
    removedBy: "lookahead",
    runs: 1_021,
    owns: (row, starts) =>
      row.legacy === "plain" &&
      ["comment", "keyword", "identifier"].includes(row.declared) &&
      /^[ \t]+$/.test(runText(row, starts)) &&
      /(?:^|[ \t])(?:\$|%|aws|s3|s3api|[^ \t]*\$)$/.test((starts[row.line] as LineStart).line.slice(0, row.offset)),
  },
  {
    id: "word-left-open",
    legacy: "identifier",
    declared: "keyword",
    why: "A word a quote leaves open at the line's end decides nothing on its line, so the lexer draws its bare part an identifier where it stands as the service or the operation; that the quote stays open is known only at the line's end, so the data draws the bare part as the service or the operation. The parser refuses an unclosed quote.",
    removedBy: "lookahead",
    runs: 6,
    owns: (row, starts) => {
      const read = shellLine(row, starts);
      const token = shellTokenAt(read.tokens, row.offset);
      return read.state.inWord && token?.kind === "word" && token.wordIndex === read.state.wordsBefore;
    },
  },
  {
    id: "past-eighth-word",
    legacy: "identifier",
    declared: "keyword",
    why: "The lexer names roles only below the shell reader's word count cap of eight, so a service or an operation after eight words is drawn an identifier; the data draws it a keyword wherever it stands, as the parser reads it.",
    removedBy: "the lexer's word cap",
    runs: 3,
    owns: (row, starts) => {
      const token = shellTokenAt(shellLine(row, starts).tokens, row.offset);
      return token?.kind === "word" && token.wordIndex === undefined;
    },
  },
  {
    id: "lone-dash",
    legacy: "identifier",
    declared: "keyword",
    why: "A lone - is no option word, so the lexer reads it as the service or the operation, and the words after it by their kind; the data draws it a function as every word opening with -, so the service or the operation is the next word. A rule for it in each role state would pass the 24 rules a state may hold. The parser refuses the command.",
    removedBy: "rules per state",
    runs: 3,
    owns: (row, starts) => /(?:^|[ \t])-[ \t]/.test((starts[row.line] as LineStart).line.slice(0, row.offset)),
  },
  {
    id: "option-quoted-tail",
    legacy: "any",
    declared: "any",
    why: "An option word whose later part is quoted (--prefix='-x y', --region'') is one word to the lexer, which takes the value of a value-taking one from the next word; the data ends the option at the quote and reads the quoted part as the next word, so the words after it shift by one. Knowing the quoted part continues the option needs a state for each role inside a word, more than the twelve a tokenizer may hold.",
    removedBy: "states",
    runs: 5,
    owns: (row, starts) =>
      /(?:^|[ \t])-[^ \t'"]*['"]/.test((starts[row.line] as LineStart).line.slice(0, row.offset)) &&
      ["identifier", "keyword"].includes(row.legacy),
  },
  {
    id: "in-word-tail",
    legacy: "keyword",
    declared: "identifier",
    why: "The part of the service word after a quoted part keeps the word's role in the lexer; the data reads the quoted part as the whole service and its tail in args, as an identifier. Knowing the tail continues the service needs a state for each role inside a word, more than the twelve a tokenizer may hold. The parser refuses the command.",
    removedBy: "states",
    runs: 2,
    owns: (row, starts) => {
      const read = shellLine(row, starts);
      const token = shellTokenAt(read.tokens, row.offset);
      const before = read.tokens.filter((other) => other.wordIndex === token?.wordIndex && other.end <= row.offset);
      return token?.wordIndex !== undefined && before.some((other) => other.kind === "string");
    },
  },
];

/** Every difference over the corpus, each with the first class that owns it, or none. */
const CLASSIFIED: readonly { row: DifferenceRow; owner: string | undefined }[] = CORPUS.flatMap((text) => {
  const starts = lineStarts(GRAMMAR, text);
  return tokenDifferences([text], lexerLineTokens, (one) => grammarLineTokens(GRAMMAR, one)).map((row) => ({
    row,
    owner: CLASSES.find((entry) => entry.owns(row, starts))?.id,
  }));
});

/** Every token name a rule of `tokenizer` states. */
function statedTokens(tokenizer: EditorTokenizer): string[] {
  const tokens = new Set<string>();
  for (const state of tokenizer.states) {
    for (const rule of state.rules) {
      tokens.add(rule.token);
      for (const word of rule.words ?? []) tokens.add(word.token);
    }
  }
  return [...tokens].sort();
}

describe("the S3 command line's tokenizer stated as data", () => {
  test("the S3 command line's tokenizer draws its corpus as the package's lexer does, but for the listed classes", () => {
    const unowned = CLASSIFIED.filter(({ owner }) => owner === undefined);
    expect(unowned.map(({ row }) => row)).toEqual([]);
  });

  test("every class is named, explained and counted, and the corpus holds a run of each", () => {
    expect(differenceClassRefusals(CLASSES, TOKEN_NAMES)).toEqual([]);
    const counted = CLASSES.map(({ id }) => ({ id, runs: CLASSIFIED.filter(({ owner }) => owner === id).length }));
    expect(counted).toEqual(CLASSES.map(({ id, runs }) => ({ id, runs })));
  });

  test("the corpus draws every token and state the tokenizer states, and no line exhausts its step budget", () => {
    expect(exhaustedLines(GRAMMAR, CORPUS)).toEqual([]);
    const tokens = new Set<string>();
    const states = new Set<string>();
    const compiled = compileTokenizer(GRAMMAR);
    for (const text of CORPUS) {
      let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
      for (const line of text.split(/\r\n|\r|\n/)) {
        states.add(GRAMMAR.states[state.main]?.name as string);
        const read = traceEditorLine(compiled, line, state);
        for (const match of read.matches) {
          tokens.add(match.token);
          for (const { main, nested } of [match.before, match.after]) {
            states.add(GRAMMAR.states[main]?.name as string);
            if (nested !== null) states.add(GRAMMAR.states[nested]?.name as string);
          }
        }
        state = read.state;
      }
    }
    expect([...tokens].sort()).toEqual(statedTokens(GRAMMAR));
    expect([...states].sort()).toEqual(GRAMMAR.states.map((state) => state.name).sort());
  });

  test("each value-taking global option takes the next word as the lexer's set does, and no other option takes one", () => {
    for (const option of [...S3_VALUE_GLOBAL_OPTIONS, "--debug", "--no-cli-pager", "--regions", "--region=eu"]) {
      for (const text of [`aws ${option} v s3api head-bucket`, `aws s3api ${option} v head-bucket`]) {
        // The blanks aside, which the blank-with-word class draws in the word before them.
        const inked = (drawn: string[][]) =>
          (drawn[0] as string[]).filter((_, at) => !/[ \t]/.test(text[at] as string));
        expect({ text, drawn: inked(grammarLineTokens(GRAMMAR, text)) }).toEqual({
          text,
          drawn: inked(lexerLineTokens(text)),
        });
      }
    }
  });
});
