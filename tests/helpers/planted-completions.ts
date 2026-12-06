/**
 * Two planted editor languages Studio's tests of a declared completion table read, neither an engine's, each with its
 * tokenizer and its completion table stated as data, small enough to read and wide enough to drive every rule of
 * Studio's binding (src/lib/editor/declared-completions.ts): the range from the answer's start to the cursor, every
 * item kind of the SDK's vocabulary across the two, a detail and a filter text, the trigger characters, and object
 * names from the planted object model.
 *
 * The statement language: the words PICK, FROM and WHERE; after FROM a list of sources separated by commas, each
 * source a chain of segments joined by `.`, a segment bare or between `[` and `]` with `]]` for a `]` inside; a line
 * comment from `--` and a string between single quotes with `''` inside. Its table offers the names of every `shelf`
 * object in a source position and, elsewhere, the columns of every shelf and then the words.
 *
 * The command line: an optional prompt `$`, the lead word `acme`, then `box ls`, which takes `--recursive` and a
 * `box://name/` path, or `get`, which takes `--box` with a box's name and `--order` with a closed value set, and the
 * global flag `--format` with a closed value set.
 *
 * Beside them: the object model a planted engine declares so the tables' object kinds are its own, the planted schema
 * objects, the corpus seeds, a reference completion provider, and a recording Monaco and a text model to drive both
 * through. The reference provider answers with the SDK's interpreter (`@libredb/provider-sdk/completion`, whose own
 * tests hold it equal to legacy completion functions written by hand) and writes its answer as Monaco's suggestions
 * with code of its own, sharing none with Studio's binding: the equality a test asserts between them holds the
 * binding's own rules. Object names are generated at run time. Text only, so every platform reaches the same step;
 * the text model splits lines at CRLF, CR and LF, as Monaco splits them.
 */
import { randomUUID } from "node:crypto";
import type * as Monaco from "monaco-editor";
import { type CompletionSchemaObject, compileCompletions, completionItemsAt } from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer, ObjectModel } from "@libredb/provider-sdk/manifest";

/** One object kind of the planted model, every member at the value its absence reads as but `members`. */
function kindOf(id: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    role: "relation",
    label: `Acme ${id}`,
    labelPlural: `Acme ${id}s`,
    hasSource: false,
    sourceLanguage: null,
    hasColumns: false,
    acceptsSourceEdits: false,
    childKinds: [],
    attachedTo: null,
    acceptsRowWrites: false,
    enumeratedBy: null,
    countIsListing: false,
    machineNames: null,
    group: null,
    ...members,
  };
}

/**
 * The object model a planted engine stating a completion table declares: the kinds the planted tables name (`shelf`,
 * with columns, and `box`) and `other`, which no list names.
 */
export const PLANTED_COMPLETION_MODEL: ObjectModel = {
  containerLevels: [],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("shelf", { hasColumns: true }), kindOf("box"), kindOf("other")],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
} as unknown as ObjectModel;

const KEYWORDS = ["FROM", "PICK", "WHERE"] as const;
const IDENTIFIER = "[A-Za-z_][A-Za-z0-9_]*";
const CLOSED_SEGMENT = "\\[([^\\]]|\\]\\])*\\]";

/** The statement language's tokenizer. */
export function statementTokenizer(): EditorTokenizer {
  const comment = { pattern: "--", token: "comment" as const, switchTo: "lineComment" };
  return {
    ignoreCase: true,
    wordLists: [{ name: "keywords", words: [...KEYWORDS] }],
    states: [
      {
        name: "root",
        rules: [
          comment,
          { pattern: "'", token: "string", push: "text" },
          { pattern: "FROM\\b", token: "keyword", switchTo: "sources" },
          { pattern: IDENTIFIER, token: "identifier", words: [{ list: "keywords", token: "keyword" }] },
          { pattern: "\\s+", token: "plain" },
          { pattern: ",", token: "operator" },
        ],
      },
      {
        name: "sources",
        rules: [
          comment,
          { pattern: CLOSED_SEGMENT, token: "identifier", switchTo: "inSource" },
          { pattern: "\\[", token: "identifier", push: "quoted" },
          { pattern: IDENTIFIER, token: "identifier", switchTo: "inSource" },
          { pattern: "\\s+", token: "plain" },
        ],
      },
      {
        name: "inSource",
        rules: [
          comment,
          { pattern: "\\.", token: "operator" },
          { pattern: CLOSED_SEGMENT, token: "identifier" },
          { pattern: "\\[", token: "identifier", push: "quoted" },
          { pattern: IDENTIFIER, token: "identifier" },
          { pattern: ",", token: "operator", switchTo: "sources" },
          { pattern: "\\s+", token: "plain", switchTo: "root" },
        ],
      },
      { name: "lineComment", lineEnd: "root", rules: [{ pattern: ".+", token: "comment" }] },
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
    lineComment: "--",
    autoClosingPairs: [
      { open: "[", close: "]" },
      { open: "'", close: "'" },
    ],
  };
}

/** The bracket quote both the statement table's name list and its columns write a segment with. */
const brackets = () => ({ open: "[", close: "]", escapes: [{ of: "]", as: "]]" }] });

/** The statement language's completion table: shelves of kind class, columns of kind field, words of kind keyword. */
export function statementCompletion(): EditorCompletion {
  return {
    triggerCharacters: [".", "["],
    wordLists: [{ name: "keywords", kind: "keyword", detail: "Keyword", words: [...KEYWORDS] }],
    nameLists: [
      {
        name: "shelves",
        objectKinds: ["shelf"],
        segments: "all",
        join: ".",
        quote: brackets(),
        label: "inserted",
        kind: "class",
        detail: "Shelf",
      },
    ],
    positions: [
      {
        states: ["sources"],
        typed: { tokens: ["identifier"], texts: ["."], run: true, open: ["quoted"] },
        offers: [{ names: "shelves" }],
      },
      {
        states: ["root"],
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

/**
 * The command line's completion table: starts and path words of kind keyword, flags of kind property, closed values
 * of kind value, box names and paths of kind folder.
 */
export function commandCompletion(): EditorCompletion {
  return {
    triggerCharacters: ["-", "/"],
    wordLists: [{ name: "starts", kind: "keyword", words: ["acme box ls", "acme get"] }],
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
      lead: { prompts: ["$"], word: "acme" },
      starts: "starts",
      commands: [
        { path: ["box", "ls"], flags: [{ name: "--recursive", takesValue: false }], positional: "boxPaths" },
        {
          path: ["get"],
          flags: [
            { name: "--box", takesValue: true, names: "boxes" },
            { name: "--order", takesValue: true, values: ["asc", "desc"] },
          ],
        },
      ],
      globalFlags: [{ name: "--format", takesValue: true, values: ["json", "text"], offered: true }],
    },
  };
}

/** A name generated at run time, with `stem` before it so a reader of a failure can tell the names apart. */
const generatedName = (stem: string): string => `${stem}${randomUUID().slice(0, 8)}`;

/**
 * The planted schema objects, their names generated at run time: two shelves under one database, the second holding
 * a `]` in its name and sharing a column with the first, one shelf whose path holds a tab (a control character no
 * escape names), two boxes, one with a space in its name, and an object of a kind no list names.
 */
export function plantedCompletionObjects(): CompletionSchemaObject[] {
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
    { name: generatedName("s"), kind: "shelf", path: [db, "a\tb"], columns: [] },
    { name: generatedName("b"), kind: "box", path: [generatedName("b")] },
    { name: `${generatedName("b")} two`, kind: "box" },
    { name: generatedName("o"), kind: "other", path: [generatedName("o")] },
  ];
}

/** Statement texts of the planted statement language: sources, quoted segments, comments, strings, line breaks. */
export const STATEMENT_SEEDS: readonly string[] = [
  "",
  "PICK x FROM a.b, [c]]d].e WHERE y",
  "pick n -- note\r\nFROM [db].[m\nWHERE 'it''s' FROM x",
  "PICK x FROM [open.\r\nFROM [a].b,c d",
  "FROM\r\rPICK , x FROM a.b . c",
];

/** Command lines of the planted command line: prompts, path words, flags, values, positionals, quotes. */
export const COMMAND_SEEDS: readonly string[] = [
  "",
  "$ acme box ls --recursive box://b/ --format json",
  "acme get --order=asc --box b --format text -",
  "acme --format json get --box 'x y' --order",
  "acme box \\\nls 'unclosed",
  "acme box ls box://",
];

/** The trigger characters the reference provider of the statement language registers with. */
export const STATEMENT_TRIGGERS: readonly string[] = [".", "["];
/** The trigger characters the reference provider of the command line registers with. */
export const COMMAND_TRIGGERS: readonly string[] = ["-", "/"];

/** A completion item kind of the SDK's vocabulary, as the reference provider names Monaco's. */
const REFERENCE_KINDS = {
  keyword: "Keyword",
  property: "Property",
  value: "EnumMember",
  class: "Class",
  field: "Field",
  folder: "Folder",
} as const;

/**
 * Registers a reference completion provider for `monacoId`: the SDK's interpreter over `completion` compiled with
 * `tokenizer`, answering at the text before the cursor read from the model, its items written in Monaco's kinds, the
 * range from the answer's start to the cursor, with `triggerCharacters` as given.
 */
export function registerReferenceCompletions(
  monaco: typeof Monaco,
  monacoId: string,
  tokenizer: EditorTokenizer,
  completion: EditorCompletion,
  triggerCharacters: readonly string[],
  objects: readonly CompletionSchemaObject[],
): Monaco.IDisposable {
  const compiled = compileCompletions(completion, tokenizer);
  return monaco.languages.registerCompletionItemProvider(monacoId, {
    triggerCharacters: [...triggerCharacters],
    provideCompletionItems: (model, position) => {
      const answer = completionItemsAt(compiled, model.getValue(), model.getOffsetAt(position), objects);
      const from = model.getPositionAt(answer.start);
      const range = {
        startLineNumber: from.lineNumber,
        startColumn: from.column,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      };
      return {
        suggestions: answer.items.map((item) => {
          const suggestion: Monaco.languages.CompletionItem = {
            label: item.label,
            insertText: item.insertText,
            kind: monaco.languages.CompletionItemKind[REFERENCE_KINDS[item.kind]],
            range,
          };
          if (item.detail !== undefined) suggestion.detail = item.detail;
          if (item.filterText !== undefined) suggestion.filterText = item.filterText;
          return suggestion;
        }),
      };
    },
  });
}

/** One registered completion provider, as the recording Monaco holds it. */
export interface RecordedProvider {
  readonly monacoId: string;
  readonly provider: Monaco.languages.CompletionItemProvider;
}

/**
 * A Monaco that holds each registered completion provider until its disposable is disposed, with Monaco's numeric
 * completion item kinds.
 */
export function completionRecordingMonaco(): { monaco: typeof Monaco; providers: RecordedProvider[] } {
  const providers: RecordedProvider[] = [];
  const languages = {
    CompletionItemKind: { Keyword: 17, Property: 9, EnumMember: 16, Class: 5, Field: 3, Folder: 23 },
    registerCompletionItemProvider: (monacoId: string, provider: Monaco.languages.CompletionItemProvider) => {
      const recorded = { monacoId, provider };
      providers.push(recorded);
      return {
        dispose: () => {
          const at = providers.indexOf(recorded);
          if (at >= 0) providers.splice(at, 1);
        },
      };
    },
  };
  return { monaco: { languages } as unknown as typeof Monaco, providers };
}

/** The line breaks of a text, as Monaco splits it. */
const LINE_BREAKS = /\r\n|\r|\n/g;

/** A text model of `text` with the members a completion provider reads, its lines split at CRLF, CR and LF. */
export function plantedTextModel(text: string): Monaco.editor.ITextModel {
  const starts = [0];
  for (const found of text.matchAll(LINE_BREAKS)) starts.push(found.index + found[0].length);
  const lineAt = (offset: number) => {
    let line = 0;
    while (line + 1 < starts.length && (starts[line + 1] as number) <= offset) line += 1;
    return line;
  };
  return {
    getValue: () => text,
    getOffsetAt: (position: Monaco.IPosition) => (starts[position.lineNumber - 1] as number) + position.column - 1,
    getPositionAt: (offset: number) => {
      const line = lineAt(offset);
      return { lineNumber: line + 1, column: offset - (starts[line] as number) + 1 };
    },
  } as unknown as Monaco.editor.ITextModel;
}

/** Every cursor position of `text` Monaco can hold: each column of each line, its end included. */
export function plantedPositions(text: string): Monaco.IPosition[] {
  const lines = text.split(LINE_BREAKS);
  return lines.flatMap((line, index) =>
    Array.from({ length: line.length + 1 }, (_, column) => ({ lineNumber: index + 1, column: column + 1 })),
  );
}
