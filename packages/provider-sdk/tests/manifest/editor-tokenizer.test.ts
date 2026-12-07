/**
 * An engine's editor tokenizer stated as data (editor.language.tokenizerData): each bound the manifest schema states,
 * and each rule the validator adds from the tokenizer entry, refused by its rule at its own pointer.
 *
 * Each case starts from the minimal fixture stating the command-words tokenizer, which the validator admits, changes
 * one thing, and asserts the exact refusal list. No file but the fixtures is read, so every platform reaches the same
 * step.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  compileManifestValidator,
  type ManifestRefusal,
  refusalSentence,
  type SchemaRefusal,
  type SchemaRefusalRule,
} from "@libredb/provider-sdk/manifest";
import { compileTokenizer, INITIAL_TOKENIZER_STATE, tokenizeEditorLine } from "@libredb/provider-sdk/tokenizer";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const validator = compileManifestValidator(SCHEMA_BYTES);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest each case bends into a shape the schema refuses.
type Json = Record<string, any>;

const DATA = "/engines/0/editor/language/tokenizerData";

function refusal(rule: SchemaRefusalRule, pointer: string): SchemaRefusal {
  return { code: "PROVIDER_SCHEMA_INVALID", rule, pointer };
}

function refusalsFor(value: unknown): readonly ManifestRefusal[] {
  const verdict = validator.validate(value);
  return verdict.admitted ? [] : verdict.refusals;
}

function tokenizerFixture(): Json {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/tokenizer/command-words.json"), "utf8"));
}

/** The minimal fixture whose one engine states the command-words tokenizer, after `change`. */
function manifest(change: (data: Json, draft: Json) => void = () => {}): Json {
  const draft = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/minimal-manifest.json"), "utf8"));
  const language = draft.engines[0].editor.language;
  Object.assign(language, { queryLanguage: "json", monacoId: "examplewords", tokenizerData: tokenizerFixture() });
  change(language.tokenizerData, draft);
  return draft;
}

const rule = (state: number, index: number): string => `${DATA}/states/${state}/rules/${index}`;

describe("an editor tokenizer stated as data", () => {
  test("a tokenizer of the subset is admitted, and compiles", () => {
    expect(refusalsFor(manifest())).toEqual([]);
    const tokenizer = compileTokenizer(manifest().engines[0].editor.language.tokenizerData);
    expect(tokenizeEditorLine(tokenizer, "GET k", INITIAL_TOKENIZER_STATE).tokens).toEqual([
      { start: 0, token: "keyword" },
      { start: 3, token: "plain" },
      { start: 4, token: "identifier" },
    ]);
  });

  test("a tokenizer outside the bounded subset is refused by pointer", () => {
    const cases: [string, (data: Json, draft: Json) => void, SchemaRefusal][] = [
      [
        // A language is a console exactly where it states console data (#3252).
        "beside a console",
        (_data, draft) =>
          (draft.engines[0].editor.language.consoleData = {
            dialect: {
              methods: ["GET"],
              pathPrefix: "/",
              shortForm: false,
              commentMarkers: ["#"],
              bodyComments: false,
              maxTextBytes: 4096,
              maxDepth: 32,
              maxNodes: 4096,
              maxNumericLeaves: 262_144,
              maxScalarLeaves: 32_768,
            },
            routes: [
              { method: "GET", template: "items", op: "read", class: "read", params: [], query: [], body: "none" },
            ],
          }),
        refusal("tokenizer-with-console", DATA),
      ],
      [
        "a lookahead",
        (data) => (data.states[0].rules[3].pattern = "(?=\\d)\\d+"),
        refusal("tokenizer-pattern-outside-subset", `${rule(0, 3)}/pattern`),
      ],
      [
        "a backreference",
        (data) => (data.states[0].rules[3].pattern = "(\\d)\\1"),
        refusal("tokenizer-pattern-outside-subset", `${rule(0, 3)}/pattern`),
      ],
      [
        "an empty match",
        (data) => (data.states[0].rules[3].pattern = "\\d*"),
        refusal("tokenizer-pattern-matches-empty", `${rule(0, 3)}/pattern`),
      ],
      [
        "a program over the instruction bound",
        (data) => (data.states[0].rules[3].pattern = "(\\d{64}){17}"),
        refusal("tokenizer-pattern-too-large", `${rule(0, 3)}/pattern`),
      ],
      [
        "a state named twice",
        (data) => data.states.push({ name: "doubleQuoted", rules: [{ pattern: "x", token: "plain" }] }),
        refusal("tokenizer-state-duplicate", `${DATA}/states/3/name`),
      ],
      [
        "a push to no state",
        (data) => (data.states[0].rules[4].push = "tripleQuoted"),
        refusal("tokenizer-state-undeclared", `${rule(0, 4)}/push`),
      ],
      [
        "a switch to no state",
        (data) => (data.states[0].rules[5].switchTo = "nowhere"),
        refusal("tokenizer-state-undeclared", `${rule(0, 5)}/switchTo`),
      ],
      [
        "a line end in no state",
        (data) => (data.states[0].lineEnd = "nowhere"),
        refusal("tokenizer-state-undeclared", `${DATA}/states/0/lineEnd`),
      ],
      [
        "a pop from a main state",
        (data) => (data.states[0].rules[5].pop = true),
        refusal("tokenizer-state-shape", `${rule(0, 5)}/pop`),
      ],
      [
        "a push from a nested state",
        (data) => (data.states[1].rules[1].push = "singleQuoted"),
        refusal("tokenizer-state-shape", `${rule(1, 1)}/push`),
      ],
      [
        "a switch to a nested state",
        (data) => (data.states[0].rules[5].switchTo = "singleQuoted"),
        refusal("tokenizer-state-shape", `${rule(0, 5)}/switchTo`),
      ],
      [
        "a switch from a nested state",
        (data) => (data.states[1].rules[1].switchTo = "root"),
        refusal("tokenizer-state-shape", `${rule(1, 1)}/switchTo`),
      ],
      [
        "a line end on a nested state",
        (data) => (data.states[1].lineEnd = "root"),
        refusal("tokenizer-state-shape", `${DATA}/states/1/lineEnd`),
      ],
      [
        "a text that starts in a nested state",
        (data) => data.states.reverse(),
        refusal("tokenizer-state-shape", `${DATA}/states/0/name`),
      ],
      [
        "a push and a pop on one rule",
        (data) => (data.states[1].rules[2].push = "singleQuoted"),
        refusal("tokenizer-transition-twice", rule(1, 2)),
      ],
      [
        "a word list named twice",
        (data) => data.wordLists.push({ name: "keywords", words: ["PING"] }),
        refusal("tokenizer-word-list-duplicate", `${DATA}/wordLists/2/name`),
      ],
      [
        "a case of no list",
        (data) => (data.states[0].rules[4].words[1].list = "flags"),
        refusal("tokenizer-word-list-undeclared", `${rule(0, 4)}/words/1/list`),
      ],
      [
        "a word in two lists, compared case-blind under ignoreCase",
        (data) => data.wordLists[1].words.push("get"),
        refusal("tokenizer-word-twice", `${DATA}/wordLists/1/words/7`),
      ],
    ];
    expect(cases.map(([name, change]) => [name, refusalsFor(manifest(change))])).toEqual(
      cases.map(([name, , expected]) => [name, [expected]]),
    );
  });

  test("a word repeated only in another case is admitted where the tokenizer is case-sensitive", () => {
    expect(
      refusalsFor(
        manifest((data) => {
          data.ignoreCase = false;
          data.wordLists[1].words.push("get");
        }),
      ),
    ).toEqual([]);
  });

  test("each bound of the schema, one past its limit, is refused by the schema's own rule at its pointer, or as default-stated where it is the member's absent reading", () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => `w${index}`);
    const cases: [string, (data: Json) => void, SchemaRefusal][] = [
      ["no state", (data) => (data.states = []), refusal("too-few", `${DATA}/states`)],
      [
        "13 states",
        (data) => {
          for (let index = 3; index < 13; index++)
            data.states.push({ name: `s${index}`, rules: [{ pattern: "x", token: "plain" }] });
        },
        refusal("too-many", `${DATA}/states`),
      ],
      ["no rule", (data) => (data.states[2].rules = []), refusal("too-few", `${DATA}/states/2/rules`)],
      [
        "25 rules",
        (data) => (data.states[2].rules = Array.from({ length: 25 }, () => ({ pattern: "x", token: "plain" }))),
        refusal("too-many", `${DATA}/states/2/rules`),
      ],
      [
        "an empty pattern",
        (data) => (data.states[0].rules[1].pattern = ""),
        refusal("out-of-range", `${rule(0, 1)}/pattern`),
      ],
      [
        "a 161 character pattern",
        (data) => (data.states[0].rules[1].pattern = "a".repeat(161)),
        refusal("out-of-range", `${rule(0, 1)}/pattern`),
      ],
      [
        "a token outside the theme's",
        (data) => (data.states[0].rules[1].token = "type"),
        refusal("value-not-allowed", `${rule(0, 1)}/token`),
      ],
      [
        "five word lists",
        (data) => (data.wordLists = ["a", "b", "c", "d", "e"].map((name) => ({ name, words: [name] }))),
        refusal("too-many", `${DATA}/wordLists`),
      ],
      ["an empty word list", (data) => (data.wordLists[1].words = []), refusal("too-few", `${DATA}/wordLists/1/words`)],
      ["257 words", (data) => (data.wordLists[1].words = words(257)), refusal("too-many", `${DATA}/wordLists/1/words`)],
      [
        "a 65 character word",
        (data) => (data.wordLists[1].words[0] = "w".repeat(65)),
        refusal("pattern-mismatch", `${DATA}/wordLists/1/words/0`),
      ],
      [
        "a word with a space",
        (data) => (data.wordLists[1].words[0] = "two words"),
        refusal("pattern-mismatch", `${DATA}/wordLists/1/words/0`),
      ],
      [
        "five cases",
        (data) =>
          (data.states[0].rules[4].words = Array.from({ length: 5 }, () => ({ list: "keywords", token: "keyword" }))),
        refusal("too-many", `${rule(0, 4)}/words`),
      ],
      // A rule's word lists and its pop stated at what leaving them out already means.
      ["no case", (data) => (data.states[0].rules[4].words = []), refusal("default-stated", `${rule(0, 4)}/words`)],
      [
        "a five character line comment",
        (data) => (data.lineComment = "#####"),
        refusal("pattern-mismatch", `${DATA}/lineComment`),
      ],
      [
        "nine auto-closing pairs",
        (data) => (data.autoClosingPairs = Array.from({ length: 9 }, () => ({ open: "(", close: ")" }))),
        refusal("too-many", `${DATA}/autoClosingPairs`),
      ],
      [
        "a three character pair side",
        (data) => (data.autoClosingPairs[0].open = '"""'),
        refusal("pattern-mismatch", `${DATA}/autoClosingPairs/0/open`),
      ],
      [
        "a state name outside the form",
        (data) => (data.states[2].name = "Single"),
        refusal("pattern-mismatch", `${DATA}/states/2/name`),
      ],
      ["pop false", (data) => (data.states[1].rules[2].pop = false), refusal("default-stated", `${rule(1, 2)}/pop`)],
      [
        "an unknown member",
        (data) => (data.states[0].rules[0].next = "root"),
        { ...refusal("unknown-key", rule(0, 0)), key: "next" },
      ],
    ];
    expect(cases.map(([name, change]) => [name, refusalsFor(manifest((data) => change(data)))])).toEqual(
      cases.map(([name, , expected]) => [name, [expected]]),
    );
  });

  test("a tokenizer refusal's sentence names its pointer and quotes no value", () => {
    const refused = refusalsFor(
      manifest((data) => {
        data.states[0].rules[3].pattern = "(?=SECRETWORD)x";
        data.wordLists[1].words.push("get");
      }),
    );
    expect(refused.map((item) => (item.code === "PROVIDER_SCHEMA_INVALID" ? item.rule : item.code))).toEqual([
      "tokenizer-pattern-outside-subset",
      "tokenizer-word-twice",
    ]);
    for (const item of refused) {
      const sentence = refusalSentence(item);
      expect(sentence).toContain(item.code === "PROVIDER_SCHEMA_INVALID" ? item.pointer : "");
      expect(sentence).not.toContain("SECRETWORD");
      expect(sentence).not.toContain('"get"');
    }
  });
});
