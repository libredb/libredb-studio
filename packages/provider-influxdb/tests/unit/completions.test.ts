/**
 * InfluxQL's editor completions stated as data: the influxdb engine's `editor.language.completionData`, m13-01's row
 * for InfluxQL (its plan, section 3.4), which the SDK's completion entry reads through the language's tokenizer
 * (grammar.test.ts) at every cursor, with the schema objects Studio's editor holds.
 *
 * The oracle is a frozen capture of the legacy completion provider's answers,
 * tests/fixtures/editor/influxql-legacy-completions.json (SHA-256
 * 24a37dd97bdbc24a9bd5b730198355df916fa8ff4ef8efe7d51a75f7b54f9e2e), written once by the lane's ledger tool through
 * Studio's legacy module (src/lib/db/providers/timeseries/influxdb/influxql-editor-completions.ts, unchanged since the
 * parent of the move, 177f9e83a), which the move deletes: every cursor offset of each corpus text (the legacy
 * completion and language tests' texts, edge texts for the positions and the residue, and every seed of the reader
 * corpus) with one schema (the legacy completion test's objects, each measurement given its object kind as Studio's
 * editor hands it, and three more measurements). The SDK's `checkDeclaredCompletions` compares the table's answer with
 * the capture item by item; every cursor it finds a difference at is of a class below, counted, each an A2 answer
 * change row for stage 3 or a residue m13-01 named.
 *
 * The titles of Studio's legacy completion test are ported over the SDK's completion entry with that test's schema,
 * each read through the A2 rows where the data answers otherwise. How Studio registers the completion under the
 * language's id and disposes of it is Studio's to hold (stage 3 host rows).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkDeclaredCompletions, completionCorpus } from "@libredb/provider-sdk/testing";
import {
  compileTokenizer,
  INITIAL_TOKENIZER_STATE,
  type TokenizerLineState,
  tokenizeEditorLine,
} from "@libredb/provider-sdk/tokenizer";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUXQL_KEYWORDS, type InfluxqlToken, lexInfluxql, normaliseInfluxqlNewlines } from "../../src/lexer";
import { InfluxqlQuoteError, influxqlSource, quoteInfluxqlIdentifier } from "../../src/influxql-quote";
import { evaluateInfluxql } from "../../src/policy";

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const { tokenizerData, completionData } = engine.editor.language;
if (tokenizerData === undefined || completionData === undefined) {
  throw new Error("The influxdb engine states no editor.language.tokenizerData or completionData.");
}
const TOKENIZER: EditorTokenizer = tokenizerData;
const TABLE: EditorCompletion = completionData;
const COMPILED = compileCompletions(TABLE, TOKENIZER);

const CAPTURE_PATH = path.join(import.meta.dir, "../fixtures/editor/influxql-legacy-completions.json");
const CAPTURE_TEXT = readFileSync(CAPTURE_PATH, "utf8");

/** The capture: each item once, each item list once, and per text one `[start, answer]` pair per cursor offset. */
interface Capture {
  readonly schema: readonly CompletionSchemaObject[];
  readonly items: readonly (readonly [string, string, CompletionItem["kind"], string | null, string | null])[];
  readonly answers: readonly (readonly number[])[];
  readonly texts: readonly { readonly text: string; readonly cursors: readonly (readonly [number, number])[] }[];
}
const CAPTURE = JSON.parse(CAPTURE_TEXT) as Capture;
const CURSORS = new Map(CAPTURE.texts.map((entry) => [entry.text, entry.cursors]));

/** One captured item as the SDK's completion item: a null detail or filter text is one the item has not. */
function capturedItem([label, insertText, kind, detail, filterText]: Capture["items"][number]): CompletionItem {
  return {
    label,
    insertText,
    kind,
    ...(detail === null ? {} : { detail }),
    ...(filterText === null ? {} : { filterText }),
  };
}
const ITEMS: readonly CompletionItem[] = CAPTURE.items.map(capturedItem);

/** The legacy provider's answer at `offset` of a corpus text, as the capture holds it. */
function legacyAnswer(text: string, offset: number): CompletionAnswer {
  const cursor = CURSORS.get(text)?.[offset];
  if (cursor === undefined) throw new Error(`The capture holds no cursor ${offset} of ${JSON.stringify(text)}.`);
  const [start, answer] = cursor;
  return {
    start,
    items: (CAPTURE.answers[answer] as readonly number[]).map((index) => ITEMS[index] as CompletionItem),
  };
}

const CORPUS = completionCorpus(CAPTURE.texts.map((entry) => entry.text));

/** The keywords after which the data reads a `/` as opening a regex, as the lexer does after every keyword. */
const REGEX_KEYWORDS: ReadonlySet<string> = new Set(["FROM", "SELECT", "WHERE", "AND", "OR", "BY"]);
const INSIGNIFICANT: ReadonlySet<string> = new Set(["whitespace", "line-comment", "block-comment"]);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** The significant lexer tokens of the text before a cursor, read as the legacy provider read it. */
function significant(before: string): { readonly text: string; readonly tokens: readonly InfluxqlToken[] } {
  const text = normaliseInfluxqlNewlines(before);
  return { text, tokens: lexInfluxql(text).filter((token) => !INSIGNIFICANT.has(token.kind)) };
}

const TOKENIZER_COMPILED = compileTokenizer(TOKENIZER);

/** The data's state at the start of the line the cursor is on. */
function cursorLineStart(before: string): TokenizerLineState {
  const compiled = TOKENIZER_COMPILED;
  const lines = before.split(/\r\n|\r|\n/);
  lines.pop();
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  for (const line of lines) state = tokenizeEditorLine(compiled, line, state).state;
  return state;
}

/** A class of the cursors the table answers otherwise than the legacy provider, and why. */
interface CursorClass {
  readonly id: string;
  readonly row: "A2" | "residue";
  readonly why: string;
  readonly cursors: number;
}

const CLASSES: readonly CursorClass[] = [
  {
    id: "open-quote-lines",
    row: "residue",
    why: "The cursor is on a line after one that ends inside a double-quoted name never closed: the data still reads the name (grammar.test's open-quote-lines class), so it offers nothing while the name is open and answers as with the name on one line once it closes, where the legacy provider read the line afresh and answered at a word or a source. A text holding one is refused before it is sent.",
    cursors: 25,
  },
  {
    id: "lone-surrogate-name",
    row: "A2",
    why: "A name holding a lone surrogate has no spelling under the SDK's delimited quote, so the data does not offer it, where the legacy quoter wrote it as it stands.",
    cursors: 3248,
  },
  {
    id: "keyword-slash",
    row: "residue",
    why: "The text before the cursor ends in a `/` after a keyword the data names no regex place for (grammar.test's keyword-slash class): the legacy provider read an open regex and offered nothing, the data reads a division and offers the words at the word typed after the slash. The server reads no regex there.",
    cursors: 26,
  },
  {
    id: "closed-faulty-literal",
    row: "residue",
    why: "The text before the cursor ends in a string, a regex or a quoted name that is closed but holds a fault (a control character, a bad escape): the legacy provider read it as one still open, so it offered nothing after a string or a regex and read a quoted name as typed from its quote, where the data reads a closed invalid token and offers the words after it. A text holding one is refused before it is sent.",
    cursors: 14,
  },
  {
    id: "control-in-line-comment",
    row: "residue",
    why: "The cursor is in a line comment after a control character: the lexer cuts the character out of the comment, so the legacy provider offered the words there, where the data offers nothing in a comment. A text holding one is refused before it is sent.",
    cursors: 2,
  },
  {
    id: "keys-of-every-measurement",
    row: "A2",
    why: "At a word, the data offers the tag and field keys of every measurement the schema holds, each once with the detail of the first measurement that holds it (m13-01 OQ-3 (a)), where the legacy provider offered the keys of the measurements the statement's first FROM source names, read from the whole statement: a superset of the legacy keys, the keywords after them as before.",
    cursors: 25_369,
  },
  {
    id: "source-filter",
    row: "A2",
    why: "A source typed bare with a dot is filtered on the measurement's plain spelling `db..m` (m13-01 OQ-4), where the legacy provider filtered on the typed retention policy, `rp.m` or `db.rp.m`; the insert is the same.",
    cursors: 84,
  },
  {
    id: "keyword-in-source-run",
    row: "residue",
    why: "A keyword is joined to the FROM list before the cursor by a dot or a comma: the legacy provider ended a source at a keyword and answered after it, where the data's list states read a keyword as one more name, answering as with a plain name there, so the source starts before it or a list goes on after it. The server reads no keyword there.",
    cursors: 12,
  },
];

/** The legacy provider's keyword items, in its order: what it offered at a word after the first source's keys. */
const LEGACY_KEYWORD_ITEMS: readonly CompletionItem[] = [...INFLUXQL_KEYWORDS]
  .sort((a, b) => (a < b ? -1 : 1))
  .map((label) => ({ label, insertText: label, kind: "keyword", detail: "Keyword" }));

const fields = (answer: CompletionAnswer) => answer.items.filter((item) => item.kind === "field");
const others = (answer: CompletionAnswer) => answer.items.filter((item) => item.kind !== "field");
/** The legacy provider's answer at a word: some keys, then every keyword. */
const isWordAnswer = (answer: CompletionAnswer) => same(others(answer), LEGACY_KEYWORD_ITEMS);
/** An answer at a source: measurements only. */
const isSourceAnswer = (answer: CompletionAnswer) =>
  answer.items.length > 0 && answer.items.every((item) => item.kind === "class");

/** The offset in `before` of offset `normalised` of its normalised text, where a CR LF or a lone CR is one LF. */
function originalOffset(before: string, normalised: number): number {
  let original = 0;
  for (let at = 0; at < normalised; at += 1) original += before.startsWith("\r\n", original) ? 2 : 1;
  return original;
}

/**
 * `before` with every line break inside a double-quoted name the data still reads at the next line written as blanks
 * of its length: the name on one line, every offset kept.
 */
function nameOnOneLine(before: string): string {
  const parts = before.split(/(\r\n|\r|\n)/);
  let state: TokenizerLineState = INITIAL_TOKENIZER_STATE;
  let written = "";
  for (let index = 0; index < parts.length; index += 2) {
    const line = parts[index] as string;
    written += line;
    const separator = parts[index + 1];
    if (separator === undefined) break;
    state = tokenizeEditorLine(TOKENIZER_COMPILED, line, state).state;
    const open = state.nested !== null && TOKENIZER.states[state.nested]?.name === "quoteOpen";
    written += open ? " ".repeat(separator.length) : separator;
  }
  return written;
}

/**
 * The classes a cursor's difference is of, after each class's own reading; `unexplained` where any is left.
 *
 * A class reads only its own difference: where its cause holds and each answer has the shape the class names, it
 * normalises that difference away and the next class reads what is left, so a cursor counts in a class only when
 * nothing else differs there, or another class owns the rest.
 */
function classify(
  text: string,
  offset: number,
): { readonly classes: readonly string[]; readonly unexplained: boolean } {
  const before = text.slice(0, offset);
  let legacy = legacyAnswer(text, offset);
  let declared = completionItemsAt(COMPILED, text, offset, CAPTURE.schema);
  const classes: string[] = [];
  const lone = (item: CompletionItem) => LONE_SURROGATE.test(item.label) || LONE_SURROGATE.test(item.insertText);
  if (legacy.items.some(lone)) {
    legacy = { ...legacy, items: legacy.items.filter((item) => !lone(item)) };
    classes.push("lone-surrogate-name");
  }

  // open-quote-lines: the data reads the open name on across the line break. Still open at the cursor, it offers
  // nothing; closed on the cursor's line, it answers as it does with the name written on one line. The legacy provider
  // read the line afresh and answered at a word or a source, as it does after an invalid token.
  const lineStart = cursorLineStart(before);
  if (lineStart.nested !== null && TOKENIZER.states[lineStart.nested]?.name === "quoteOpen") {
    const cursorLine = before.split(/\r\n|\r|\n/).at(-1) as string;
    const cursorState = tokenizeEditorLine(TOKENIZER_COMPILED, cursorLine, lineStart).state;
    const stillOpen = cursorState.nested !== null && TOKENIZER.states[cursorState.nested]?.name === "quoteOpen";
    const read = stillOpen
      ? same(declared, { start: offset, items: [] })
      : same(declared, completionItemsAt(COMPILED, nameOnOneLine(before) + text.slice(offset), offset, CAPTURE.schema));
    if (read && (isWordAnswer(legacy) || isSourceAnswer(legacy))) {
      legacy = declared;
      classes.push("open-quote-lines");
    }
  }

  const read = significant(before);
  const last = read.tokens.at(-1);
  const opener = last === undefined ? "" : (read.text[last.start] as string);

  // keyword-slash: the legacy provider read an open regex and offered nothing; the data reads a division and offers
  // the words at the word typed after the slash, as the legacy provider did at a word.
  const previous = read.tokens.at(-2);
  const wordStart = offset - (/\w*$/.exec(before)?.[0].length ?? 0);
  if (
    legacy.items.length === 0 &&
    opener === "/" &&
    previous?.kind === "keyword" &&
    !REGEX_KEYWORDS.has(previous.value as string) &&
    before[wordStart - 1] === "/"
  ) {
    legacy = { start: wordStart, items: LEGACY_KEYWORD_ITEMS };
    classes.push("keyword-slash");
  }

  // closed-faulty-literal: the legacy provider read the literal as still open: after a string or a regex it offered
  // nothing, a quoted name it read as typed from its quote. The data reads a closed token and offers the words after it.
  if (
    last?.kind === "invalid" &&
    ["'", '"', "/"].includes(opener) &&
    last.end === read.text.length &&
    // Closed: a blank after it leaves the token as it is, where it would run on through an open one.
    lexInfluxql(`${read.text} `).some((token) => token.start === last.start && token.end === last.end)
  ) {
    if (opener !== '"' && legacy.items.length === 0) {
      legacy = { start: offset, items: LEGACY_KEYWORD_ITEMS };
      classes.push("closed-faulty-literal");
    } else if (opener === '"' && legacy.start === originalOffset(before, last.start) && isWordAnswer(legacy)) {
      legacy = { ...legacy, start: offset };
      classes.push("closed-faulty-literal");
    }
  }

  // control-in-line-comment: the lexer cut the control character out of the comment, so the legacy provider answered
  // at a word there; the data offers nothing in a comment.
  const cursorLine = before.split(/\r\n|\r|\n/).at(-1) as string;
  const comment = cursorLine.indexOf("--");
  if (comment >= 0 && CONTROL.test(cursorLine.slice(comment)) && isWordAnswer(legacy)) {
    legacy = { start: offset, items: [] };
    classes.push("control-in-line-comment");
  }

  // keyword-in-source-run: a keyword joined to the FROM list by a dot or a comma. The data reads it as one more name,
  // answering as it does with a plain name of its length there; the legacy provider ended the source at it, answering
  // at a word or a source after it.
  const statement = read.tokens.slice(read.tokens.findLastIndex((token) => token.kind === "semicolon") + 1);
  const from = statement.findIndex((token) => token.kind === "keyword" && token.value === "FROM");
  const run = from < 0 ? [] : statement.slice(from + 1);
  const joiner = (token: InfluxqlToken | undefined) =>
    token?.kind === "punctuation" && [".", ","].includes(read.text[token.start] as string);
  const inRun = run.every(
    (token) => ["identifier", "quoted-identifier", "keyword", "regex"].includes(token.kind) || joiner(token),
  );
  const joined = run.filter(
    (token, index) => token.kind === "keyword" && (joiner(run[index - 1]) || joiner(run[index + 1])),
  );
  const lastJoined = joined.at(-1);
  if (from >= 0 && inRun && lastJoined !== undefined && !same(legacy, declared)) {
    let plain = text;
    for (const token of joined) {
      const start = originalOffset(before, token.start);
      plain =
        plain.slice(0, start) + "x".repeat(token.end - token.start) + plain.slice(start + token.end - token.start);
    }
    if (
      same(declared, completionItemsAt(COMPILED, plain, offset, CAPTURE.schema)) &&
      legacy.start >= originalOffset(before, lastJoined.end) &&
      (isWordAnswer(legacy) || isSourceAnswer(legacy))
    ) {
      legacy = declared;
      classes.push("keyword-in-source-run");
    }
  }

  if (!same(fields(legacy), fields(declared)) && legacy.start === declared.start) {
    const offered = new Set(fields(declared).map((item) => item.label));
    if (fields(legacy).every((item) => offered.has(item.label))) {
      declared = { ...declared, items: [...fields(legacy), ...others(declared)] };
      classes.push("keys-of-every-measurement");
    }
  }
  const typed = before.slice(legacy.start);
  if (!same(legacy, declared) && legacy.start === declared.start && !typed.startsWith('"') && typed.includes(".")) {
    const filtered = declared.items.map((item, index) => ({ ...item, filterText: legacy.items[index]?.filterText }));
    if (same({ ...declared, items: filtered }, legacy)) {
      declared = { ...declared, items: filtered };
      classes.push("source-filter");
    }
  }
  return { classes, unexplained: !same(legacy, declared) };
}

/** The SDK check's findings over the corpus, each with its classes, read once for the titles below. */
const FINDINGS = checkDeclaredCompletions({
  completionData: TABLE,
  tokenizerData: TOKENIZER,
  corpus: CORPUS,
  objects: CAPTURE.schema,
  legacy: legacyAnswer,
}).map((finding) => {
  const { classes, unexplained } = classify(finding.text, finding.offset);
  return { finding, classes, unexplained };
});

describe("InfluxQL's completions stated as data", () => {
  test("the capture is the legacy provider's, read whole, and the corpus is every cursor of its texts", () => {
    expect(createHash("sha256").update(CAPTURE_TEXT).digest("hex")).toBe(
      "24a37dd97bdbc24a9bd5b730198355df916fa8ff4ef8efe7d51a75f7b54f9e2e",
    );
    expect(CAPTURE.texts).toHaveLength(1013);
    expect(CORPUS).toHaveLength(29_707);
    expect(CAPTURE.texts.every((entry) => entry.cursors.length === entry.text.length + 1)).toBe(true);
  });

  test("the table answers the legacy capture at every cursor, but for the listed classes", () => {
    expect(FINDINGS.filter(({ unexplained }) => unexplained).map(({ finding }) => finding)).toEqual([]);
    // Non-vacuous: the table answers some cursors exactly as legacy did.
    expect(FINDINGS.length).toBeLessThan(CORPUS.length);
  });

  test("every class is named, explained and counted", () => {
    const counted = new Map<string, number>();
    for (const { classes } of FINDINGS) for (const id of classes) counted.set(id, (counted.get(id) ?? 0) + 1);
    expect(CLASSES.map(({ id }) => ({ id, cursors: counted.get(id) ?? 0 }))).toEqual(
      CLASSES.map(({ id, cursors }) => ({ id, cursors })),
    );
    expect([...counted.keys()].filter((id) => !CLASSES.some((entry) => entry.id === id))).toEqual([]);
    for (const entry of CLASSES) expect(entry.why.length).toBeGreaterThan(0);
  });
});

describe("InfluxQL's completion table", () => {
  test("the table states m13-01's InfluxQL row: the legacy triggers, the keywords, the measurements and two positions", () => {
    const quote = {
      open: '"',
      close: '"',
      escapes: [
        { of: "\\", as: "\\\\" },
        { of: '"', as: '\\"' },
        { of: "\n", as: "\\n" },
      ],
    };
    const typed = { tokens: ["identifier", "keyword"] as const, open: ["quoteOpen"] };
    expect(TABLE).toEqual({
      triggerCharacters: [".", '"'],
      // The legacy provider sorted the lexer's keyword table by code unit.
      wordLists: [
        {
          name: "keywords",
          kind: "keyword",
          detail: "Keyword",
          words: [...INFLUXQL_KEYWORDS].sort((a, b) => (a < b ? -1 : 1)),
        },
      ],
      nameLists: [
        {
          name: "measurements",
          objectKinds: ["measurement"],
          segments: "all",
          join: "..",
          quote,
          label: "inserted",
          kind: "class",
          detail: "Measurement",
        },
      ],
      positions: [
        { states: ["source"], typed: { ...typed, texts: ["."], run: true }, offers: [{ names: "measurements" }] },
        {
          states: ["start", "other", "sourceName", "sourceDot"],
          typed: { ...typed, run: false },
          offers: [
            {
              columns: {
                of: "measurements",
                quote,
                label: "plain",
                kind: "field",
                detail: "Field key",
                typeDetails: [{ type: "tag", detail: "Tag key" }],
                omitTypes: ["time"],
              },
            },
            { words: "keywords" },
          ],
        },
      ],
    });
    // The object kind is the one the engine's object model declares.
    expect(engine.objects?.objectKinds.map((kind) => kind.id)).toEqual(["measurement"]);
  });

  test("the table's trigger characters are the legacy provider's", () => {
    expect(TABLE.triggerCharacters).toEqual([".", '"']);
  });
});

/** The legacy completion test's schema objects, each measurement given its object kind as Studio's editor hands it. */
const SCHEMA_OBJECTS: readonly CompletionSchemaObject[] = [
  {
    name: "home",
    kind: "measurement",
    path: ["home", "home"],
    columns: [
      { name: "time", type: "time" },
      { name: "room", type: "tag" },
      { name: "temp", type: "float" },
      { name: "hum", type: "integer" },
    ],
  },
  {
    name: 'we"ird name;x',
    kind: "measurement",
    path: ["home", 'we"ird name;x'],
    columns: [
      { name: "time", type: "time" },
      { name: "a b", type: "tag" },
      { name: 'say "hi"', type: "string" },
    ],
  },
  { name: "cpu", kind: "measurement", path: ["telegraf", "cpu"], columns: [{ name: "host", type: "tag" }] },
  { name: "home", kind: "measurement", path: ["other", "home"], columns: [{ name: "site", type: "tag" }] },
  // A database row and a pathless object contribute nothing.
  { name: "home", path: ["home"] },
  { name: "pathless", columns: [{ name: "nope", type: "tag" }] },
  // A name no quoting can write is not offered rather than offered broken.
  { name: "bad", kind: "measurement", path: ["home", "bad\u0001name"], columns: [{ name: "ok", type: "tag" }] },
];

/** The table's answer at the `|` of `withCursor`, the `|` taken out. */
function suggest(withCursor: string, objects: readonly CompletionSchemaObject[] = SCHEMA_OBJECTS) {
  const cursor = withCursor.indexOf("|");
  const text = withCursor.slice(0, cursor) + withCursor.slice(cursor + 1);
  return { ...completionItemsAt(COMPILED, text, cursor, objects), cursor };
}

/** What a cursor is offered: a source (measurements), the words (keys and keywords), or nothing; and its start. */
function context(before: string, after = ""): { kind: "source" | "keyword"; start: number } | undefined {
  const answer = completionItemsAt(COMPILED, before + after, before.length, SCHEMA_OBJECTS);
  if (answer.items.length === 0) return undefined;
  return { kind: answer.items.every((item) => item.kind === "class") ? "source" : "keyword", start: answer.start };
}

const insertsOf = (items: readonly CompletionItem[]) => items.map((item) => item.insertText);
const keysOf = (items: readonly CompletionItem[]) => items.filter((item) => item.kind === "field");
const SORTED_KEYWORDS = [...INFLUXQL_KEYWORDS].sort((a, b) => (a < b ? -1 : 1));

/** Every key the schema offers, in the order the table offers them: each measurement's, each once, `time` left out. */
const EVERY_KEY = ["room", "temp", "hum", "a b", 'say "hi"', "host", "site", "ok"];

describe("the measurements and their keys", () => {
  test("the name list reads the objects of the measurement kind, and the columns offer their tag and field keys", () => {
    // The legacy schema reader took every object of a [database, measurement] path; the table takes the objects of
    // the measurement kind, writing each path, and their columns but `time`, a tag detailed Tag key.
    const { items } = suggest("SELECT * FROM |");
    expect(insertsOf(items)).toEqual([
      '"home".."home"',
      '"home".."we\\"ird name;x"',
      '"telegraf".."cpu"',
      '"other".."home"',
    ]);
    const keys = keysOf(suggest("SELECT | FROM m").items);
    expect(keys.map((item) => item.label)).toEqual(EVERY_KEY);
    expect(keys.map((item) => item.detail)).toEqual([
      "Tag key",
      "Field key",
      "Field key",
      "Tag key",
      "Field key",
      "Tag key",
      "Tag key",
      "Tag key",
    ]);
  });

  test("an empty schema completes nothing from it", () => {
    expect(suggest("SELECT * FROM |", []).items).toEqual([]);
    expect(suggest("SELECT | FROM m", []).items.map((item) => item.label)).toEqual(SORTED_KEYWORDS);
  });
});

describe("where the cursor stands", () => {
  test("after FROM, a source, replacing the whole source typed so far", () => {
    expect(context("SELECT * FROM ")).toEqual({ kind: "source", start: 14 });
    expect(context("SELECT * FROM ho")).toEqual({ kind: "source", start: 14 });
    expect(context('SELECT * FROM "home"..')).toEqual({ kind: "source", start: 14 });
    expect(context('SELECT * FROM "home".."ho')).toEqual({ kind: "source", start: 14 });
    expect(context("select * from home.autogen.c")).toEqual({ kind: "source", start: 14 });
    expect(context("SELECT *\nFROM\n  ho")).toEqual({ kind: "source", start: 16 });
  });

  test("after a comma in a FROM list, the next source", () => {
    expect(context("SELECT * FROM a, ")).toEqual({ kind: "source", start: 17 });
    expect(context("SELECT * FROM a,ho")).toEqual({ kind: "source", start: 16 });
    expect(context('SELECT * FROM "db".."a", /re/, db.autogen.c')).toEqual({ kind: "source", start: 31 });
    // A comma outside a FROM list is no source position.
    expect(context("SELECT a, ")).toEqual({ kind: "keyword", start: 10 });
    expect(context("SELECT a, ", " FROM cpu")).toEqual({ kind: "keyword", start: 10 });
    expect(context("SELECT * FROM a WHERE x = 1 GROUP BY a, ")).toEqual({ kind: "keyword", start: 40 });
    expect(context(", ")).toEqual({ kind: "keyword", start: 2 });
  });

  test("elsewhere, the keys and the keywords, replacing the word being typed", () => {
    // The keys are every measurement's (A2): the legacy provider narrowed them to the first FROM source.
    expect(context("")).toEqual({ kind: "keyword", start: 0 });
    expect(context("SEL")).toEqual({ kind: "keyword", start: 0 });
    expect(context("SELECT * FROM")).toEqual({ kind: "keyword", start: 9 });
    expect(context('SELECT * FROM "home".."home" ')).toEqual({ kind: "keyword", start: 29 });
    expect(context('SELECT * FROM "home".."home" WHERE "ro')).toEqual({ kind: "keyword", start: 35 });
  });

  test("a FROM source after the cursor changes nothing: only the text before the cursor is read", () => {
    // Only the text before the cursor is read, and the keys are every measurement's (A2), so a source after the cursor
    // changes nothing; the replaced word is the legacy provider's.
    expect(context("SELECT ", " FROM cpu")).toEqual({ kind: "keyword", start: 7 });
    expect(context("SELECT te", "mp FROM autogen.home")).toEqual({ kind: "keyword", start: 7 });
    expect(context("SELECT * FROM cpu; SELECT ", " FROM db..home; SELECT * FROM x")).toEqual({
      kind: "keyword",
      start: 26,
    });
    expect(keysOf(suggest("SELECT | FROM cpu").items).map((item) => item.label)).toEqual(EVERY_KEY);
  });

  test("a source the reader cannot name is no source: a regex, a subquery, a cut name, four segments", () => {
    for (const after of [
      " FROM /cpu/",
      " FROM (SELECT * FROM cpu)",
      ' FROM "cpu',
      " FROM a.b.c.d",
      ' FROM "cpu""mem"',
    ]) {
      expect(context("SELECT ", after)).toEqual({ kind: "keyword", start: 7 });
    }
    expect(context("SELECT ", " FROM")).toEqual({ kind: "keyword", start: 7 });
  });

  test("inside a string, a regex or a comment, nothing", () => {
    expect(context("SELECT * FROM m WHERE a = 'abc")).toBeUndefined();
    expect(context("SELECT * FROM m WHERE a =~ /ab")).toBeUndefined();
    expect(context("SELECT * FROM m -- note")).toBeUndefined();
    expect(context("SELECT * FROM m /* open")).toBeUndefined();
  });

  test("a closed comment before the cursor is skipped", () => {
    expect(context("SELECT /* c */ ")).toEqual({ kind: "keyword", start: 15 });
    expect(context("SELECT * FROM -- c\n")).toEqual({ kind: "source", start: 19 });
  });
});

describe("what is offered", () => {
  test("after FROM, every measurement of the schema as a quoted source, replacing what was typed", () => {
    const { items, start } = suggest('SELECT * FROM "home"..|');
    expect(insertsOf(items)).toEqual([
      '"home".."home"',
      '"home".."we\\"ird name;x"',
      '"telegraf".."cpu"',
      '"other".."home"',
    ]);
    expect(items.every((item) => item.kind === "class" && item.detail === "Measurement")).toBe(true);
    expect(start).toBe(14);
    // Typed with a quote, the quoted text is what the editor filters on.
    expect(items[0]?.filterText).toBe('"home".."home"');
  });

  test("a bare source typed is filtered on the bare spelling, and the insert is still quoted", () => {
    const [first] = suggest("SELECT * FROM ho|").items;
    expect(first?.insertText).toBe('"home".."home"');
    expect(first?.filterText).toBe("home..home");
    expect(first?.label).toBe('"home".."home"');
  });

  test("a bare source typed with its retention policy is filtered on the default one", () => {
    // A2 (m13-01 OQ-4): the legacy provider filtered `home.autogen.h` on `home.autogen.home` and `autogen.c` on
    // `autogen.home`; the table filters every bare source on its plain spelling, so a typed policy filters the list.
    const filters = suggest("SELECT * FROM home.autogen.h|").items.map((item) => item.filterText);
    expect(filters).toEqual(["home..home", 'home..we"ird name;x', "telegraf..cpu", "other..home"]);
    expect(suggest("SELECT * FROM home..|").items[0]?.filterText).toBe("home..home");
  });

  test("every inserted source, a hostile name included, makes a statement the read policy allows", () => {
    const { items } = suggest("SELECT * FROM |");
    expect(items).toHaveLength(4);
    for (const item of items) {
      const verdict = evaluateInfluxql(`SELECT * FROM ${item.insertText}`);
      expect({ insert: item.insertText, allowed: verdict.allowed }).toEqual({ insert: item.insertText, allowed: true });
    }
  });

  test("elsewhere, the tag and field keys of every measurement, quoted, then the keywords", () => {
    // A2 (m13-01 OQ-3 (a)): the legacy provider offered the keys of the first FROM source's measurement alone.
    const { items, start, cursor } = suggest('SELECT | FROM "home".."home"');
    const keys = keysOf(items);
    expect(keys.map((item) => item.label)).toEqual(EVERY_KEY);
    expect(insertsOf(keys.slice(0, 3))).toEqual(['"room"', '"temp"', '"hum"']);
    expect(keys.slice(0, 3).map((item) => item.filterText)).toEqual(["room", "temp", "hum"]);
    const keywords = items.filter((item) => item.kind === "keyword");
    expect(keywords.map((item) => item.label)).toEqual(SORTED_KEYWORDS);
    expect(keywords.map((item) => item.insertText)).toEqual(SORTED_KEYWORDS);
    expect(items.slice(keys.length)).toEqual(keywords);
    expect(start).toBe(cursor);
  });

  test("a source named without its database offers the keys of every database's measurement of that name", () => {
    // Every measurement's keys are offered (A2); those of both measurements named home are among them, in order.
    const labels = keysOf(suggest("SELECT | FROM home").items).map((item) => item.label);
    expect(labels.filter((label) => ["room", "temp", "hum", "site"].includes(label))).toEqual([
      "room",
      "temp",
      "hum",
      "site",
    ]);
  });

  test("a key shared by the measurement of that name in several databases is offered once", () => {
    const objects: CompletionSchemaObject[] = [
      {
        name: "m",
        kind: "measurement",
        path: ["a", "m"],
        columns: [
          { name: "host", type: "tag" },
          { name: "region", type: "tag" },
          { name: "v", type: "float" },
        ],
      },
      {
        name: "m",
        kind: "measurement",
        path: ["b", "m"],
        columns: [
          { name: "host", type: "tag" },
          { name: "v", type: "float" },
          { name: "w", type: "float" },
        ],
      },
    ];
    const keys = keysOf(suggest("SELECT | FROM m", objects).items);
    expect(keys.map((item) => item.label)).toEqual(["host", "region", "v", "w"]);
    expect(keys.map((item) => item.detail)).toEqual(["Tag key", "Tag key", "Field key", "Field key"]);
  });

  test("a hostile measurement's keys are quoted, and the statement they make is allowed", () => {
    const keys = keysOf(suggest('SELECT "a| FROM "home".."we\\"ird name;x"').items);
    const hostile = keys.filter((item) => ["a b", 'say "hi"'].includes(item.label));
    expect(insertsOf(hostile)).toEqual(['"a b"', '"say \\"hi\\""']);
    // Typed with a quote, the quoted text is what the editor filters on.
    expect(hostile.map((item) => item.filterText)).toEqual(['"a b"', '"say \\"hi\\""']);
    for (const item of keys) {
      expect(evaluateInfluxql(`SELECT ${item.insertText} FROM "home".."we\\"ird name;x"`).allowed).toBe(true);
    }
  });

  test("every name is written as the package's quoter writes it, and a name the quoter refuses is not offered", () => {
    // The legacy provider wrote each name with the quoter (influxql-quote.ts); the table's delimited quote states the
    // quoter's three escapes, so each written name is the quoter's text, and a name it refuses is not offered.
    const names = [
      "plain",
      'say "hi"',
      "back\\slash",
      "line\nfeed",
      "a;b",
      "h\u00f6me",
      "tab\there",
      "nul\u0000",
      "del\u007f",
    ];
    const quoted = (write: () => string): string | undefined => {
      try {
        return write();
      } catch (error) {
        if (!(error instanceof InfluxqlQuoteError)) throw error;
        return undefined;
      }
    };
    const objects: CompletionSchemaObject[] = names.map((name) => ({
      name,
      kind: "measurement",
      path: ["db", name],
      columns: [{ name, type: "tag" }],
    }));
    const expectedSources = names.flatMap((name) => quoted(() => influxqlSource("db", name)) ?? []);
    const expectedKeys = names.flatMap((name) => quoted(() => quoteInfluxqlIdentifier(name)) ?? []);
    expect(insertsOf(suggest("SELECT * FROM |", objects).items)).toEqual(expectedSources);
    expect(insertsOf(keysOf(suggest("SELECT | FROM m", objects).items))).toEqual(expectedKeys);
    // Non-vacuous: three names are refused, and a line feed is written as an escape.
    expect(expectedKeys).toHaveLength(names.length - 3);
    expect(expectedKeys).toContain('"line\\nfeed"');
  });

  test("a key no quoting can write is not offered", () => {
    const objects: CompletionSchemaObject[] = [
      {
        name: "m",
        kind: "measurement",
        path: ["d", "m"],
        columns: [
          { name: "bad\u0001tag", type: "tag" },
          { name: "ok", type: "tag" },
        ],
      },
    ];
    expect(insertsOf(keysOf(suggest("SELECT | FROM d..m", objects).items))).toEqual(['"ok"']);
  });

  test("without a FROM source, the keys of every measurement and the keywords; inside a comment, nothing", () => {
    // A2: the legacy provider offered only the keywords where no FROM source named a measurement.
    const { items } = suggest("SEL|");
    expect(items.map((item) => item.label)).toEqual([...EVERY_KEY, ...SORTED_KEYWORDS]);
    expect(suggest("SELECT * FROM m -- |").items).toEqual([]);
  });

  test("the replaced word is on the cursor's line when the statement spans lines", () => {
    const { start, cursor } = suggest("SELECT *\nFROM\n  te|");
    expect({ start, cursor }).toEqual({ start: "SELECT *\nFROM\n  ".length, cursor: "SELECT *\nFROM\n  te".length });
  });

  test("a model whose lines end in CR LF is read with the lexer's newline rule", () => {
    const text = "SELECT *\r\nFROM ho";
    const answer = completionItemsAt(COMPILED, text, text.length, SCHEMA_OBJECTS);
    expect(answer.items[0]?.insertText).toBe('"home".."home"');
    expect(answer.start).toBe("SELECT *\r\nFROM ".length);
  });
});
