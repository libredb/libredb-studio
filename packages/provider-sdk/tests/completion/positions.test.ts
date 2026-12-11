/**
 * The completion entry's positions, read through the planted statement language's own tokenizer
 * (tests/helpers/planted-completions.ts): a stated position's words, names and columns are offered where the
 * tokenizer's state at the typed text's start is one the position lists, and nothing is offered anywhere else.
 *
 * Lines are split as Monaco splits them, at CRLF, CR and LF, so a text written with CRLF on Windows answers as on Linux
 * and macOS. Object names are generated at run time. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import {
  COMPLETION_MAX_TEXT,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
  completionRefusals,
  composeCompletionData,
} from "@libredb/provider-sdk/completion";
import {
  commandCompletion,
  generatedName,
  statementCompletion,
  statementTokenizer,
} from "../helpers/planted-completions";

const compiled = compileCompletions(statementCompletion(), statementTokenizer());

const KEYWORDS = ["BOTH", "OF", "OUT", "TAKE", "WHEN"].map(
  (word): CompletionItem => ({
    label: word,
    insertText: word,
    kind: "keyword",
    detail: "Keyword",
  }),
);

const db = generatedName("db");
const first = generatedName("m");
const second = generatedName("m");
const tag = generatedName("t");
const OBJECTS: readonly CompletionSchemaObject[] = [
  {
    name: first,
    kind: "shelf",
    path: [db, first],
    columns: [
      { name: "stamp", type: "stamp" },
      { name: tag, type: "tag" },
      { name: "shared", type: "number" },
    ],
  },
  { name: second, kind: "shelf", path: [db, `${second}]x`], columns: [{ name: "shared", type: "number" }] },
  { name: generatedName("o"), kind: "other", path: [generatedName("o")] },
];

const COLUMNS = (typed: string): CompletionItem[] => [
  {
    label: tag,
    insertText: `[${tag}]`,
    kind: "field",
    detail: "Tag",
    filterText: typed.startsWith("[") ? `[${tag}]` : tag,
  },
  {
    label: "shared",
    insertText: "[shared]",
    kind: "field",
    detail: "Column",
    filterText: typed.startsWith("[") ? "[shared]" : "shared",
  },
];

const SHELVES = (typed: string): CompletionItem[] =>
  [
    [`[${db}]::[${first}]`, `${db}::${first}`],
    [`[${db}]::[${second}]]x]`, `${db}::${second}]x`],
  ].map(
    ([insertText, plain]): CompletionItem => ({
      label: insertText,
      insertText,
      kind: "class",
      detail: "Shelf",
      filterText: typed.startsWith("[") ? insertText : plain,
    }),
  );

const at = (text: string, objects: readonly CompletionSchemaObject[] = OBJECTS) =>
  completionItemsAt(compiled, text, text.length, objects);

describe("a statement language's completion positions", () => {
  test("an empty text offers the word position's words", () => {
    expect(at("")).toEqual({ start: 0, items: [...COLUMNS(""), ...KEYWORDS] });
    expect(at("", [])).toEqual({ start: 0, items: KEYWORDS });
  });

  test("a typed word in the word position is replaced from its start", () => {
    expect(at("TAKE x OF a WH")).toEqual({ start: 12, items: [...COLUMNS("WH"), ...KEYWORDS] });
    expect(at("TAKE x OF")).toEqual({ start: 7, items: [...COLUMNS("OF"), ...KEYWORDS] });
  });

  test("after the source keyword and a space, the names, each written quoted and joined", () => {
    expect(at("TAKE x OF ")).toEqual({ start: 10, items: SHELVES("") });
    expect(at("TAKE x OF a, ")).toEqual({ start: 13, items: SHELVES("") });
  });

  test("a touching run of a name, a separator and a half-typed name is replaced whole", () => {
    expect(at("TAKE x OF a::b")).toEqual({ start: 10, items: SHELVES("a::b") });
    expect(at("TAKE x OF a::")).toEqual({ start: 10, items: SHELVES("a::") });
  });

  // The probe of `engines[].editor.language.completionData.positions[].typed.run` in the isolation ratchet's
  // STAMPED_MEMBERS: at its none, false, only the last match is read as typed, so the run's start state is not the
  // position's and the position that offers the names is passed over.
  test("a position that reads no run is passed over inside a run, and the names it offers there are not offered", () => {
    const table = statementCompletion();
    const [source, ...rest] = table.positions ?? [];
    if (source === undefined) throw new Error("the planted statement table states no position");
    const runless = compileCompletions(
      { ...table, positions: [{ ...source, typed: { ...source.typed, run: false } }, ...rest] },
      statementTokenizer(),
    );
    const text = "TAKE x OF a::b";
    expect(at(text)).toEqual({ start: 10, items: SHELVES("a::b") });
    expect(completionItemsAt(runless, text, text.length, OBJECTS)).toEqual({ start: text.length, items: [] });
  });

  test("a completion table that leaves a list out offers nothing from it, and an offer that names one is refused", () => {
    // A table with no word list, or no name list, leaves the member out, its only spelling of none (#3252).
    const table = statementCompletion();
    const [source] = table.positions ?? [];
    if (source === undefined) throw new Error("the planted statement table states no position");
    const { wordLists: _words, ...nameOnly } = table;
    const names = compileCompletions({ ...nameOnly, positions: [source] }, statementTokenizer());
    expect(completionItemsAt(names, "TAKE x OF ", 10, OBJECTS)).toEqual({ start: 10, items: SHELVES("") });
    expect(completionItemsAt(names, "", 0, OBJECTS)).toEqual({ start: 0, items: [] });
    const { nameLists: _names, ...wordOnly } = table;
    const wordPosition = {
      states: ["root"],
      typed: { tokens: ["identifier" as const], run: false },
      offers: [{ words: "keywords" }],
    };
    const words = compileCompletions({ ...wordOnly, positions: [wordPosition] }, statementTokenizer());
    expect(completionItemsAt(words, "", 0, OBJECTS)).toEqual({ start: 0, items: KEYWORDS });

    expect(completionRefusals(nameOnly, statementTokenizer())).toEqual([
      { rule: "completion-list-undeclared", pointer: "/positions/1/offers/1/words" },
    ]);
    expect(completionRefusals(wordOnly, statementTokenizer())).toEqual([
      { rule: "completion-list-undeclared", pointer: "/positions/0/offers/0/names" },
      { rule: "completion-list-undeclared", pointer: "/positions/1/offers/0/columns/of" },
    ]);
  });

  test("a position that leaves its typed tokens, texts and open states out reads no match as typed text", () => {
    // Each member of a typed text a position leaves out reads as none (#3252): with none of them, the typed text is
    // always empty, so the position matches only where the cursor's own state is one it lists.
    const table = statementCompletion();
    const position = { states: ["root", "afterSource"], typed: { run: false }, offers: [{ words: "keywords" }] };
    const bare = compileCompletions({ ...table, positions: [position] }, statementTokenizer());
    expect(completionItemsAt(bare, "TAKE ", 5, OBJECTS)).toEqual({ start: 5, items: KEYWORDS });
    expect(completionItemsAt(bare, "TA", 2, OBJECTS)).toEqual({ start: 2, items: KEYWORDS });
    expect(completionItemsAt(bare, "TAKE x OF [a", 12, OBJECTS)).toEqual({ start: 12, items: [] });
  });

  test("a completion table composed reads each member it leaves out at its none and keeps each it states", () => {
    const position = { states: ["root"], typed: { run: false }, offers: [{ words: "keywords" }] };
    expect(composeCompletionData({ triggerCharacters: [], positions: [position] })).toEqual({
      triggerCharacters: [],
      wordLists: [],
      nameLists: [],
      arguments: [],
      positions: [{ ...position, typed: { tokens: [], texts: [], run: false, open: [] } }],
    });
    const statement = statementCompletion();
    expect<unknown>(composeCompletionData(statement)).toEqual({
      ...statement,
      arguments: [],
      positions: (statement.positions ?? []).map((stated) => ({
        ...stated,
        typed: { tokens: [], texts: [], open: [], ...stated.typed },
      })),
    });

    const command = commandCompletion();
    const line = command.commandLine;
    if (line?.lead === undefined) throw new Error("the planted command line states no lead");
    const { prompts: _prompts, ...lead } = line.lead;
    const globalFlags = line.globalFlags.map(({ offered: _offered, ...flag }) => flag);
    const composed = composeCompletionData({ ...command, commandLine: { ...line, lead, globalFlags } });
    expect<unknown>(composed.commandLine).toEqual({
      ...line,
      lead: { ...lead, prompts: [] },
      globalFlags: globalFlags.map((flag) => ({ ...flag, offered: false })),
    });
    expect<unknown>(composeCompletionData(command).commandLine).toEqual({
      ...line,
      globalFlags: line.globalFlags.map((flag) => ({ offered: false, ...flag })),
    });
  });

  test("an open quoted name is the typed text and its filterText is the insert text", () => {
    expect(at(`TAKE x OF [${db}]::[m`)).toEqual({ start: 10, items: SHELVES("[") });
    expect(at("TAKE x OF [")).toEqual({ start: 10, items: SHELVES("[") });
  });

  test("a name holding a tab is not offered", () => {
    const tabbed = { name: generatedName("s"), kind: "shelf", path: [db, "a\tb"] };
    const delete_ = { name: generatedName("s"), kind: "shelf", path: [db, "a\u007fb"] };
    const lone = { name: generatedName("s"), kind: "shelf", path: [db, "a\ud800b"] };
    expect(at("TAKE x OF ", [...OBJECTS, tabbed, delete_, lone])).toEqual({ start: 10, items: SHELVES("") });
  });

  test("a segment holding the close character with no escape of it is not offered, name or column", () => {
    // The planted table with its bracket quotes stating no escape, which completionRefusals allows.
    const unescaped = { open: "[", close: "]", escapes: [] };
    const data = statementCompletion();
    const bare = compileCompletions(
      {
        ...data,
        nameLists: data.nameLists?.map((list) => ({ ...list, quote: unescaped })),
        positions: data.positions?.map((position) => ({
          ...position,
          offers: position.offers.map((offer) =>
            "columns" in offer ? { columns: { ...offer.columns, quote: unescaped } } : offer,
          ),
        })),
      },
      statementTokenizer(),
    );
    const plain = { name: first, kind: "shelf", path: [db, first], columns: [{ name: tag, type: "tag" }] };
    const closing = {
      name: second,
      kind: "shelf",
      path: [db, `${second}]; DROP y`],
      columns: [{ name: "a]b", type: "number" }],
    };
    const objects = [plain, closing];
    expect(completionItemsAt(bare, "TAKE x OF ", 10, objects).items.map((item) => item.insertText)).toEqual([
      `[${db}]::[${first}]`,
    ]);
    const columns = completionItemsAt(bare, "TAKE ", 5, objects).items.filter((item) => item.kind === "field");
    expect(columns.map((item) => item.insertText)).toEqual([`[${tag}]`]);
  });

  test("inside a block comment, a string and a line comment nothing is offered", () => {
    for (const text of ["TAKE /* x", "TAKE 'x", "TAKE x %% y", "TAKE x %%", "TAKE x OF /* a"]) {
      expect({ text, answer: at(text) }).toEqual({ text, answer: { start: text.length, items: [] } });
    }
    // A closed comment or string ends where it closes, and a line comment at its line's end.
    expect(at("TAKE /* x */ ")).toEqual({ start: 13, items: [...COLUMNS(""), ...KEYWORDS] });
    expect(at("TAKE %% x\n")).toEqual({ start: 10, items: [...COLUMNS(""), ...KEYWORDS] });
  });

  test("two objects writing one name are offered once", () => {
    const again = { name: generatedName("s"), kind: "shelf", path: [db, first] };
    expect(at("TAKE x OF ", [...OBJECTS, again])).toEqual({ start: 10, items: SHELVES("") });
  });

  test("a columns offer writes each column once", () => {
    const items = at("TAKE ").items.filter((item) => item.kind === "field");
    expect(items.map((item) => item.label)).toEqual([tag, "shared"]);
  });

  test("an object with no path is written from its name, and one of a kind no list names is not offered", () => {
    const bare = { name: generatedName("s"), kind: "shelf" };
    expect(at("TAKE x OF ", [bare]).items.map((item) => item.insertText)).toEqual([`[${bare.name}]`]);
    expect(at("TAKE x OF ", [{ name: generatedName("o"), kind: "other" }, { name: "nokind" }])).toEqual({
      start: 10,
      items: [],
    });
  });

  test("lines split at CRLF, CR and LF as Monaco splits them, and a state carries from line to line", () => {
    for (const lineBreak of ["\r\n", "\r", "\n"]) {
      const text = `TAKE x${lineBreak}OF a,${lineBreak}`;
      expect({ lineBreak, answer: at(text) }).toEqual({
        lineBreak,
        answer: { start: text.length, items: SHELVES("") },
      });
    }
    // A bracket opened on an earlier line makes the typed text hold a line break, so nothing is offered.
    expect(at("TAKE x OF [a\nb")).toEqual({ start: 14, items: [] });
  });

  test("the cursor inside the text reads only the text before it", () => {
    const text = "TAKE x OF a WHEN y";
    expect(completionItemsAt(compiled, text, 10, OBJECTS)).toEqual({ start: 10, items: SHELVES("") });
  });

  test("a text of 262,145 code units before the cursor offers nothing", () => {
    expect(COMPLETION_MAX_TEXT).toBe(262_144);
    const longest = `TAKE${" ".repeat(COMPLETION_MAX_TEXT - 4)}`;
    expect(at(longest)).toEqual({ start: COMPLETION_MAX_TEXT, items: [...COLUMNS(""), ...KEYWORDS] });
    expect(at(`${longest} `)).toEqual({ start: COMPLETION_MAX_TEXT + 1, items: [] });
  });
});
