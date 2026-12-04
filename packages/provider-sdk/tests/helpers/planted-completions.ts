/**
 * Two planted editor languages, neither an engine's, each with a completion table stated as data and a legacy
 * completion function written by hand the way a provider's own completion code is written: the oracle the
 * completion entry's interpreter and the testing kit's equality check are held to.
 *
 * The statement language: the words TAKE, OUT, OF, WHEN and BOTH; after OF a list of sources separated by commas,
 * each source a chain of segments joined by `::`, a segment bare or between `[` and `]` with `]]` for a `]` inside; a
 * line comment from `%%`, a block comment between `/*` and `*\/`, and a string between single quotes with `''` inside.
 * Its tokenizer has five main states (root, sourceList, inSource, afterSource, lineComment) and three nested ones
 * (blockComment, text, quoted). Its table offers the names of every `shelf` object in a source position and, elsewhere
 * in a statement, the columns of every shelf and then the words.
 *
 * The command line: an optional prompt `%`, the lead word `acme`, then a command among `box ls`, `boxctl list-items`,
 * `boxctl head-item` and `peek`, with flags of its own, value-taking global flags (some offered, one not), a closed
 * value set on two flags, box names after `--box`, and a `box://name/` path as the positional of `box ls` and `peek`.
 *
 * The legacy functions share no code with the SDK's interpreter but the shell word reader and quoting a provider's own
 * command line code reads through: the statement one walks the text with JavaScript regular expressions in place of
 * the tokenizer entry's matcher, and both read the position with code of their own. Object names are generated at run
 * time. Text only, so every platform reaches the same step.
 */
import { randomUUID } from "node:crypto";
import type { CompletionAnswer, CompletionItem, CompletionSchemaObject } from "@libredb/provider-sdk/completion";
import { quoteShellWord, readShellCommand, type ShellWord } from "@libredb/provider-sdk/console";
import type { EditorCompletion, EditorTokenizer } from "@libredb/provider-sdk/manifest";

const KEYWORDS = ["BOTH", "OF", "OUT", "TAKE", "WHEN"] as const;

const IDENTIFIER = "[A-Za-z_][A-Za-z0-9_]*";
const CLOSED_SEGMENT = "\\[([^\\]]|\\]\\])*\\]";

/** The statement language's tokenizer. */
export function statementTokenizer(): EditorTokenizer {
  const comments = [
    { pattern: "%%", token: "comment" as const, switchTo: "lineComment" },
    { pattern: "/\\*", token: "comment" as const, push: "blockComment" },
  ];
  return {
    ignoreCase: true,
    wordLists: [{ name: "keywords", words: [...KEYWORDS] }],
    states: [
      {
        name: "root",
        rules: [
          ...comments,
          { pattern: "'", token: "string", push: "text" },
          { pattern: "OF\\b", token: "keyword", switchTo: "sourceList" },
          { pattern: IDENTIFIER, token: "identifier", words: [{ list: "keywords", token: "keyword" }] },
          { pattern: "\\s+", token: "plain" },
          { pattern: ",", token: "operator" },
        ],
      },
      {
        name: "sourceList",
        rules: [
          ...comments,
          { pattern: CLOSED_SEGMENT, token: "identifier", switchTo: "inSource" },
          { pattern: "\\[", token: "identifier", push: "quoted" },
          { pattern: IDENTIFIER, token: "identifier", switchTo: "inSource" },
          { pattern: "\\s+", token: "plain" },
        ],
      },
      {
        name: "inSource",
        rules: [
          ...comments,
          { pattern: "::", token: "operator" },
          { pattern: CLOSED_SEGMENT, token: "identifier" },
          { pattern: "\\[", token: "identifier", push: "quoted" },
          { pattern: IDENTIFIER, token: "identifier" },
          { pattern: ",", token: "operator", switchTo: "sourceList" },
          { pattern: "\\s+", token: "plain", switchTo: "afterSource" },
        ],
      },
      {
        name: "afterSource",
        rules: [
          ...comments,
          { pattern: "'", token: "string", push: "text" },
          { pattern: ",", token: "operator", switchTo: "sourceList" },
          { pattern: IDENTIFIER, token: "identifier", words: [{ list: "keywords", token: "keyword" }] },
          { pattern: "\\s+", token: "plain" },
        ],
      },
      { name: "lineComment", lineEnd: "root", rules: [{ pattern: ".+", token: "comment" }] },
      {
        name: "blockComment",
        rules: [
          { pattern: "\\*/", token: "comment", pop: true },
          { pattern: "[^*]+", token: "comment" },
          { pattern: "\\*", token: "comment" },
        ],
      },
      {
        name: "text",
        rules: [
          { pattern: "''", token: "string" },
          { pattern: "[^']+", token: "string" },
          { pattern: "'", token: "string", pop: true },
        ],
      },
      {
        name: "quoted",
        rules: [
          { pattern: "\\]\\]", token: "identifier" },
          { pattern: "[^\\]]+", token: "identifier" },
          { pattern: "\\]", token: "identifier", pop: true },
        ],
      },
    ],
    lineComment: "%%",
    autoClosingPairs: [
      { open: "[", close: "]" },
      { open: "'", close: "'" },
    ],
  };
}

/** The bracket quote both the statement table's name list and its columns write a segment with. */
const brackets = () => ({ open: "[", close: "]", escapes: [{ of: "]", as: "]]" }] });

/** The statement language's completion table. */
export function statementCompletion(): EditorCompletion {
  return {
    triggerCharacters: [":", "["],
    wordLists: [{ name: "keywords", kind: "keyword", detail: "Keyword", words: [...KEYWORDS] }],
    nameLists: [
      {
        name: "shelves",
        objectKinds: ["shelf"],
        segments: "all",
        join: "::",
        quote: brackets(),
        label: "inserted",
        kind: "class",
        detail: "Shelf",
      },
    ],
    positions: [
      {
        states: ["sourceList"],
        typed: { tokens: ["identifier", "keyword"], texts: ["::"], run: true, open: ["quoted"] },
        offers: [{ names: "shelves" }],
      },
      {
        states: ["root", "afterSource"],
        typed: { tokens: ["identifier", "keyword"], run: false },
        offers: [
          {
            columns: {
              of: "shelves",
              quote: brackets(),
              label: "plain",
              kind: "field",
              detail: "Column",
              typeDetails: [{ type: "tag", detail: "Tag" }],
              omitTypes: ["stamp"],
            },
          },
          { words: "keywords" },
        ],
      },
    ],
  };
}

/** The command line's tokenizer: words and the blanks between them, enough to state a command line beside. */
export function commandTokenizer(): EditorTokenizer {
  return {
    ignoreCase: false,
    wordLists: [],
    states: [
      {
        name: "root",
        rules: [
          { pattern: "\\S+", token: "identifier" },
          { pattern: "\\s+", token: "plain" },
        ],
      },
    ],
    lineComment: null,
    autoClosingPairs: [],
  };
}

/** The command line's completion table. */
export function commandCompletion(): EditorCompletion {
  return {
    triggerCharacters: ["-", "/"],
    wordLists: [{ name: "starts", kind: "keyword", words: ["acme box ls", "acme boxctl", "peek"] }],
    nameLists: [
      { name: "boxes", objectKinds: ["box"], segments: "first", quote: "shell-word", label: "plain", kind: "folder" },
      {
        name: "boxPaths",
        objectKinds: ["box"],
        segments: "first",
        prefix: "box://",
        suffix: "/",
        quote: "shell-word",
        label: "plain",
        kind: "folder",
      },
    ],
    commandLine: {
      lead: { prompts: ["%"], word: "acme" },
      starts: "starts",
      commands: [
        { path: ["box", "ls"], flags: [{ name: "--recursive", takesValue: false }], positional: "boxPaths" },
        {
          path: ["boxctl", "list-items"],
          flags: [
            { name: "--box", takesValue: true, names: "boxes" },
            { name: "--order", takesValue: true, values: ["asc", "desc"] },
            { name: "--max", takesValue: true },
          ],
        },
        {
          path: ["boxctl", "head-item"],
          flags: [
            { name: "--box", takesValue: true, names: "boxes" },
            { name: "--item", takesValue: true },
          ],
        },
        { path: ["peek"], flags: [{ name: "--lines", takesValue: true }], positional: "boxPaths" },
      ],
      globalFlags: [
        { name: "--format", takesValue: true, values: ["json", "text"], offered: true },
        { name: "--zone", takesValue: true, offered: true },
        { name: "--trace", takesValue: false, offered: true },
        { name: "--endpoint", takesValue: true, offered: false },
      ],
    },
  };
}

/** A name generated at run time, with `stem` before it so a reader of a failure can tell the names apart. */
export const generatedName = (stem: string): string => `${stem}${randomUUID().slice(0, 8)}`;

/**
 * The planted schema context: two shelves under two databases, the second holding a `]` in its name and sharing a
 * column with the first, one shelf whose path holds a tab (a control character no escape names), two boxes, and an
 * object of a kind no list names.
 */
export function plantedObjects(): CompletionSchemaObject[] {
  const db = generatedName("db");
  return [
    {
      name: generatedName("s"),
      kind: "shelf",
      path: [db, generatedName("s")],
      columns: [
        { name: "stamp", type: "stamp" },
        { name: generatedName("t"), type: "tag" },
        { name: "shared", type: "number" },
      ],
    },
    {
      name: generatedName("s"),
      kind: "shelf",
      path: [db, `${generatedName("s")}]x`],
      columns: [{ name: "shared", type: "number" }],
    },
    { name: generatedName("s"), kind: "shelf", path: [db, `a\tb`], columns: [] },
    { name: generatedName("b"), kind: "box", path: [generatedName("b")] },
    { name: `${generatedName("b")} two`, kind: "box" },
    { name: generatedName("o"), kind: "other", path: [generatedName("o")] },
  ];
}

// ----------------------------------------------------------------------------
// The statement language's legacy completion, written by hand
// ----------------------------------------------------------------------------

type Main = "root" | "sourceList" | "inSource" | "afterSource" | "lineComment";
type Nested = "blockComment" | "text" | "quoted";
type LexKind = "identifier" | "keyword" | "separator" | "other";

interface Mode {
  readonly main: Main;
  readonly nested: Nested | null;
}

interface Lexeme {
  readonly start: number;
  readonly end: number;
  readonly kind: LexKind;
  readonly before: Mode;
  readonly after: Mode;
}

interface Rule {
  readonly re: RegExp;
  readonly kind: LexKind | "word";
  readonly to?: Main;
  readonly push?: Nested;
  readonly pop?: true;
}

const at = (source: string, flags = "y") => new RegExp(source, flags);
const COMMENT_RULES: readonly Rule[] = [
  { re: at("%%"), kind: "other", to: "lineComment" },
  { re: at("/\\*"), kind: "other", push: "blockComment" },
];

/** The rules of each mode, as RegExps matched at a position, in the order the language reads them. */
function rulesOf(mode: Mode): readonly Rule[] {
  switch (mode.nested) {
    case "blockComment":
      return [
        { re: at("\\*/"), kind: "other", pop: true },
        { re: at("[^*]+"), kind: "other" },
        { re: at("\\*"), kind: "other" },
      ];
    case "text":
      return [
        { re: at("''"), kind: "other" },
        { re: at("[^']+"), kind: "other" },
        { re: at("'"), kind: "other", pop: true },
      ];
    case "quoted":
      return [
        { re: at("\\]\\]"), kind: "identifier" },
        { re: at("[^\\]]+"), kind: "identifier" },
        { re: at("\\]"), kind: "identifier", pop: true },
      ];
    case null:
      break;
  }
  switch (mode.main) {
    case "root":
      return [
        ...COMMENT_RULES,
        { re: at("'"), kind: "other", push: "text" },
        { re: at("OF\\b", "yi"), kind: "keyword", to: "sourceList" },
        { re: at(IDENTIFIER), kind: "word" },
        { re: at("\\s+"), kind: "other" },
      ];
    case "sourceList":
      return [
        ...COMMENT_RULES,
        { re: at(CLOSED_SEGMENT), kind: "identifier", to: "inSource" },
        { re: at("\\["), kind: "identifier", push: "quoted" },
        { re: at(IDENTIFIER), kind: "identifier", to: "inSource" },
      ];
    case "inSource":
      return [
        ...COMMENT_RULES,
        { re: at("::"), kind: "separator" },
        { re: at(CLOSED_SEGMENT), kind: "identifier" },
        { re: at("\\["), kind: "identifier", push: "quoted" },
        { re: at(IDENTIFIER), kind: "identifier" },
        { re: at(","), kind: "other", to: "sourceList" },
        { re: at("\\s+"), kind: "other", to: "afterSource" },
      ];
    case "afterSource":
      return [
        ...COMMENT_RULES,
        { re: at("'"), kind: "other", push: "text" },
        { re: at(","), kind: "other", to: "sourceList" },
        { re: at(IDENTIFIER), kind: "word" },
      ];
    case "lineComment":
      return [{ re: at(".+"), kind: "other" }];
  }
}

/** One line read into lexemes from `mode`; a character no rule reads is one lexeme of its own. */
function lexLine(line: string, mode: Mode): { lexemes: Lexeme[]; mode: Mode } {
  const lexemes: Lexeme[] = [];
  let current = mode;
  let position = 0;
  while (position < line.length) {
    let matched: { rule: Rule; length: number } | undefined;
    for (const rule of rulesOf(current)) {
      rule.re.lastIndex = position;
      const found = rule.re.exec(line);
      if (found !== null) {
        matched = { rule, length: found[0].length };
        break;
      }
    }
    if (matched === undefined) {
      lexemes.push({ start: position, end: position + 1, kind: "other", before: current, after: current });
      position += 1;
      continue;
    }
    const { rule, length } = matched;
    const text = line.slice(position, position + length);
    const kind =
      rule.kind === "word"
        ? KEYWORDS.some((word) => word === text.toUpperCase())
          ? "keyword"
          : "identifier"
        : rule.kind;
    const after: Mode =
      rule.push !== undefined
        ? { main: current.main, nested: rule.push }
        : rule.pop
          ? { main: current.main, nested: null }
          : rule.to !== undefined
            ? { main: rule.to, nested: null }
            : current;
    lexemes.push({ start: position, end: position + length, kind, before: current, after });
    current = after;
    position += length;
  }
  return { lexemes, mode: current };
}

/** A segment written between brackets, or undefined where it holds a control character or a lone surrogate. */
function bracketed(segment: string): string | undefined {
  for (let index = 0; index < segment.length; index++) {
    const code = segment.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return undefined;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = segment.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
      else return undefined;
    } else if (code >= 0xdc00 && code <= 0xdfff) return undefined;
  }
  return `[${segment.split("]").join("]]")}]`;
}

function shelfItems(objects: readonly CompletionSchemaObject[], typed: string): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const object of objects) {
    if (object.kind !== "shelf") continue;
    const segments = object.path !== undefined && object.path.length > 0 ? object.path : [object.name];
    const written = segments.map(bracketed);
    if (written.some((segment) => segment === undefined)) continue;
    const insertText = written.join("::");
    if (seen.has(insertText)) continue;
    seen.add(insertText);
    const plain = segments.join("::");
    items.push({
      label: insertText,
      insertText,
      kind: "class",
      detail: "Shelf",
      filterText: typed.startsWith("[") ? insertText : plain,
    });
  }
  return items;
}

function columnAndWordItems(objects: readonly CompletionSchemaObject[], typed: string): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const object of objects) {
    if (object.kind !== "shelf") continue;
    for (const column of object.columns ?? []) {
      if (column.type === "stamp" || seen.has(column.name)) continue;
      seen.add(column.name);
      const insertText = bracketed(column.name);
      if (insertText === undefined) continue;
      items.push({
        label: column.name,
        insertText,
        kind: "field",
        detail: column.type === "tag" ? "Tag" : "Column",
        filterText: typed.startsWith("[") ? insertText : column.name,
      });
    }
  }
  for (const word of KEYWORDS) items.push({ label: word, insertText: word, kind: "keyword", detail: "Keyword" });
  return items;
}

const NOTHING = (offset: number): CompletionAnswer => ({ start: offset, items: [] });
const isRunPart = (lexeme: Lexeme): boolean => lexeme.kind !== "other";

/** The statement language's legacy completion at `offset` of `text`. */
export function legacyStatementCompletion(
  text: string,
  offset: number,
  objects: readonly CompletionSchemaObject[],
): CompletionAnswer {
  const before = text.slice(0, offset);
  const lines = before.split(/\r\n|\r|\n/);
  let mode: Mode = { main: "root", nested: null };
  for (const line of lines.slice(0, -1)) {
    mode = lexLine(line, mode).mode;
    if (mode.nested === null && mode.main === "lineComment") mode = { main: "root", nested: null };
  }
  const last = lines[lines.length - 1] as string;
  const lineStart = before.length - last.length;
  const { lexemes, mode: cursor } = lexLine(last, mode);

  // The run of a source being typed: an open bracket segment and what touches it, or the touching run of segments.
  let runFrom = lexemes.length;
  if (cursor.nested !== null) {
    if (cursor.nested !== "quoted") return NOTHING(offset);
    const opened = lexemes.findLastIndex((lexeme) => lexeme.before.nested === null && lexeme.after.nested !== null);
    if (opened < 0) return NOTHING(offset);
    runFrom = opened;
  }
  while (runFrom > 0 && isRunPart(lexemes[runFrom - 1] as Lexeme)) runFrom -= 1;
  const runState = runFrom < lexemes.length ? (lexemes[runFrom] as Lexeme).before : cursor;
  if (runState.nested === null && runState.main === "sourceList") {
    const start = runFrom < lexemes.length ? (lexemes[runFrom] as Lexeme).start : last.length;
    return { start: lineStart + start, items: shelfItems(objects, last.slice(start)) };
  }
  if (cursor.nested !== null) return NOTHING(offset);

  // A word being typed, or none, in a statement.
  const lastLexeme = lexemes.at(-1);
  const typing = lastLexeme !== undefined && (lastLexeme.kind === "identifier" || lastLexeme.kind === "keyword");
  const wordState = typing ? lastLexeme.before : cursor;
  if (wordState.nested !== null || (wordState.main !== "root" && wordState.main !== "afterSource")) {
    return NOTHING(offset);
  }
  const start = typing ? lastLexeme.start : last.length;
  return { start: lineStart + start, items: columnAndWordItems(objects, last.slice(start)) };
}

// ----------------------------------------------------------------------------
// The command line's legacy completion, written by hand
// ----------------------------------------------------------------------------

interface LegacyFlag {
  readonly name: string;
  readonly value: boolean;
  readonly values?: readonly string[];
  readonly boxes?: true;
}

const LEGACY_COMMANDS: readonly { readonly words: readonly string[]; readonly flags: readonly LegacyFlag[] }[] = [
  { words: ["box", "ls"], flags: [{ name: "--recursive", value: false }] },
  {
    words: ["boxctl", "list-items"],
    flags: [
      { name: "--box", value: true, boxes: true },
      { name: "--order", value: true, values: ["asc", "desc"] },
      { name: "--max", value: true },
    ],
  },
  {
    words: ["boxctl", "head-item"],
    flags: [
      { name: "--box", value: true, boxes: true },
      { name: "--item", value: true },
    ],
  },
  { words: ["peek"], flags: [{ name: "--lines", value: true }] },
];
const LEGACY_GLOBALS: readonly LegacyFlag[] = [
  { name: "--format", value: true, values: ["json", "text"] },
  { name: "--zone", value: true },
  { name: "--trace", value: false },
  { name: "--endpoint", value: true },
];
const OFFERED_GLOBALS = ["--format", "--zone", "--trace"];
const BOX_SCHEME = "box://";

/** Whether `word` is an option: a leading `-`, more than `-` alone, and its name up to its `=` written unquoted. */
function isOption(word: ShellWord, head: string): boolean {
  if (word.text.length < 2 || !word.text.startsWith("-")) return false;
  const line = head.split(/\r\n|\r|\n/)[word.line - 1] ?? "";
  const equals = word.text.indexOf("=");
  const length = equals < 0 ? word.text.length : equals + 1;
  return line.slice(word.column, word.column + length) === word.text.slice(0, length);
}

function offsetOf(text: string, word: ShellWord): number {
  const breaks = /\r\n|\r|\n/g;
  let offset = 0;
  for (let line = 1; line < word.line; line++) {
    const found = breaks.exec(text);
    offset = found === null ? text.length : found.index + found[0].length;
  }
  return offset + word.column;
}

function boxNames(objects: readonly CompletionSchemaObject[]): string[] {
  const names: string[] = [];
  for (const object of objects) {
    if (object.kind !== "box") continue;
    names.push(object.path !== undefined && object.path.length > 0 ? (object.path[0] as string) : object.name);
  }
  return names;
}

function shellItems(labels: readonly string[]): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const label of labels) {
    if (
      label.includes("\r") ||
      label.includes("\u0000") ||
      /[\ud800-\udfff]/.test(label.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ""))
    ) {
      continue;
    }
    const insertText = quoteShellWord(label);
    if (seen.has(insertText)) continue;
    seen.add(insertText);
    items.push({ label, insertText, kind: "folder" });
  }
  return items;
}

/** The command line's legacy completion at `offset` of `text`. */
export function legacyCommandCompletion(
  text: string,
  offset: number,
  objects: readonly CompletionSchemaObject[],
): CompletionAnswer {
  const before = text.slice(0, offset);
  const typed = /[^ \t\r\n]*$/.exec(before)?.[0] ?? "";
  let start = before.length - typed.length;
  if (/['"\\]/.test(typed)) return NOTHING(offset);
  const head = before.slice(0, start);
  const reading = readShellCommand(head);
  if (!reading.ok) return NOTHING(offset);
  let words = reading.words;
  if (words[0] !== undefined && !words[0].quoted && words[0].text === "%") words = words.slice(1);
  const acme = words[0] !== undefined && !words[0].quoted && words[0].text === "acme" ? words[0] : undefined;
  if (acme !== undefined) words = words.slice(1);

  const plain: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index] as ShellWord;
    if (!isOption(word, head)) plain.push(word.text);
    else if (LEGACY_GLOBALS.some((flag) => flag.value && flag.name === word.text)) index += 1;
  }
  const command = LEGACY_COMMANDS.filter((entry) => entry.words.every((word, index) => plain[index] === word)).at(-1);
  const previous = words.at(-1);
  const flagOf = (name: string) =>
    LEGACY_GLOBALS.find((flag) => flag.name === name) ?? command?.flags.find((flag) => flag.name === name);
  const valueFlag =
    previous !== undefined && isOption(previous, head) && !previous.text.includes("=")
      ? flagOf(previous.text)
      : undefined;
  const afterValue = valueFlag?.value === true ? valueFlag : undefined;

  let items: CompletionItem[];
  const keyword = (label: string): CompletionItem => ({ label, insertText: label, kind: "keyword" });
  const paths = () => shellItems(boxNames(objects).map((name) => `${BOX_SCHEME}${name}/`));
  if (typed.startsWith(BOX_SCHEME)) {
    const positional = command !== undefined && (command.words[0] === "box" || command.words[0] === "peek");
    items = afterValue === undefined && positional && !typed.slice(BOX_SCHEME.length).includes("/") ? paths() : [];
  } else if (afterValue !== undefined) {
    if (afterValue.values !== undefined)
      items = afterValue.values.map((value) => ({ label: value, insertText: value, kind: "value" }));
    else items = afterValue.boxes ? shellItems(boxNames(objects)) : [];
  } else if (plain.length === 0) {
    if (typed.startsWith("-")) items = [];
    else {
      if (acme !== undefined) start = offsetOf(head, acme);
      items = ["acme box ls", "acme boxctl", "peek"].map(keyword);
    }
  } else if (command === undefined) {
    const next = LEGACY_COMMANDS.filter(
      (entry) => entry.words.length > plain.length && plain.every((word, index) => entry.words[index] === word),
    ).map((entry) => entry.words[plain.length] as string);
    items = next.length === 0 || typed.startsWith("-") ? [] : [...new Set(next)].map(keyword);
  } else if (typed.startsWith("-")) {
    const given = words.filter((word) => isOption(word, head)).map((word) => word.text.split("=")[0]);
    items = [...command.flags.map((flag) => flag.name), ...OFFERED_GLOBALS]
      .filter((name) => !given.includes(name))
      .map((name) => ({ label: name, insertText: name, kind: "property" }));
  } else if (command.words[0] === "box" || command.words[0] === "peek") items = paths();
  else items = [];
  if (items.length === 0 || /[\r\n]/.test(before.slice(start))) return NOTHING(offset);
  return { start, items };
}
