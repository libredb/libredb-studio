/**
 * Whether the answer to a question can take the place of what the person attached to it from the editor (#3892), and
 * with which text. Asked in the browser from the stored attachment, each time the tab changes. It writes and runs
 * nothing.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { offsetsOf } from "@/lib/editor/text-range";
import { type FenceTags, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { readSqlSpan, type SqlSpanKind } from "@/lib/sql/spans";
import { readStatementEnd } from "@/lib/sql/statement-end";
import { splitCursorTargets } from "@/lib/sql/statement-splitter";
import type { TabText } from "./attach";
import { type AgentAttachment, isFromEditor, type TextRange } from "./attachments";
import { tabTextHash } from "./text-hash";

export interface Replacement {
  readonly button: "Replace selection" | "Replace my query";
  readonly tab: { readonly id: string; readonly name: string };
  readonly range: TextRange;
  readonly text: string;
  /** The block as the answer has it, which is a card of its own where nobody ran it. */
  readonly query: string;
}

/** What the conversation's engine says of the text an answer writes for it. */
export interface AnswerLanguage {
  readonly fenceTags: FenceTags;
  /** How its SQL is read, null for a language that is not SQL. */
  readonly grammar: SqlGrammar | null;
  /** `lineCommentMarks` of the engine. */
  readonly commentMarks: readonly [string, ...string[]];
}

/** A line that opens or closes a block, as `rich-text.tsx` draws one. */
const FENCE_LINE = /^(\s*)```([^`]*)$/;

/**
 * The text of the answer's one block, without the blank lines at its ends. Null where the answer has none, more than one
 * or one that was cut before its end, and where the block says that it is no query.
 */
function onlyQuery(answer: string, tags: FenceTags): string | null {
  const blocks: { readonly text: string; readonly tag: string }[] = [];
  let open: { readonly indent: number; readonly tag: string; readonly lines: string[] } | null = null;
  for (const line of answer.split(/\r?\n/)) {
    const fence = FENCE_LINE.exec(line);
    if (fence === null) {
      // A block inside a list is indented as its fence is, and that much belongs to the list.
      open?.lines.push(line.slice(Math.min(open.indent, line.length - line.trimStart().length)));
    } else if (open === null) {
      open = { indent: fence[1].length, tag: fence[2].trim().toLowerCase(), lines: [] };
    } else {
      const first = open.lines.findIndex((text) => text.trim() !== "");
      const last = open.lines.findLastIndex((text) => text.trim() !== "");
      if (first !== -1) blocks.push({ text: open.lines.slice(first, last + 1).join("\n"), tag: open.tag });
      open = null;
    }
  }
  if (open !== null || blocks.length !== 1) return null;
  const [{ text, tag }] = blocks;
  return isQueryFenceTag(tag === "" ? undefined : tag, tags) ? text : null;
}

interface SqlPart {
  readonly kind: SqlSpanKind | "code" | "semicolon" | "separator";
  readonly start: number;
  readonly end: number;
}

const hasOnlyBlanksBefore = (sql: string, at: number): boolean =>
  sql.slice(sql.lastIndexOf("\n", at - 1) + 1, at).trim() === "";

/** `sql` in the order of its text, without its blanks. A comment ends before the line break that ends it. */
function partsOf(sql: string, grammar: SqlGrammar): SqlPart[] {
  const parts: SqlPart[] = [];
  const { separatorLine } = grammar.script;
  // As the splitter reads one: alone on its line, but for a comment behind it.
  const separator =
    separatorLine === null ? null : new RegExp(`${separatorLine}(?=[ \\t\\r]*(?:--[^\\n]*)?(?:\\n|$))`, "iy");
  let at = 0;
  while (at < sql.length) {
    const start = at;
    const span = readSqlSpan(sql, start, grammar);
    // What stands inside a subscript is code.
    if (span === null || span.kind === "subscript") {
      if (separator !== null) separator.lastIndex = start;
      const line = separator?.exec(sql);
      const separates = line != null && hasOnlyBlanksBefore(sql, start);
      at += separates ? line[0].length : 1;
      parts.push({ kind: separates ? "separator" : sql[start] === ";" ? "semicolon" : "code", start, end: at });
    } else {
      at = span.end;
      if (span.kind !== "whitespace") {
        parts.push({ kind: span.kind, start, end: start + sql.slice(start, at).trimEnd().length });
      }
    }
  }
  return parts;
}

const isComment = ({ kind }: SqlPart): boolean => kind === "line-comment" || kind === "block-comment";
const isSemicolon = ({ kind }: SqlPart): boolean => kind === "semicolon";
const isSeparator = ({ kind }: SqlPart): boolean => kind === "separator";
/** What has a beginning and an end of its own: a literal, a quoted name, a comment or a separator. */
const isRun = ({ kind }: SqlPart): boolean => kind !== "code" && kind !== "semicolon";
const isText = (part: SqlPart): boolean => !isComment(part) && !isSemicolon(part) && !isSeparator(part);

/** Where the last statement of `parts` ends, what ends it, and how many separators stand before that. */
function endOf(parts: readonly SqlPart[]) {
  const last = parts.findLastIndex(isText);
  const behind = parts.slice(last + 1);
  return {
    end: parts[last]?.end ?? 0,
    semicolons: behind.filter(isSemicolon),
    separators: behind.filter(isSeparator),
    separatorsInside: parts.slice(0, last + 1).filter(isSeparator).length,
  };
}

/** The first and the last character of each statement of `sql`, without the comments at its ends. */
function statementsOf(sql: string, parts: readonly SqlPart[], grammar: SqlGrammar) {
  const texts = parts.filter(isText);
  const statements: { readonly start: number; readonly end: number }[] = [];
  let at = 0;
  for (const target of splitCursorTargets(sql, grammar)) {
    const first = texts[at];
    while (at < texts.length && texts[at].start < target.end) at += 1;
    if (first !== undefined && first.start < target.end)
      statements.push({ start: first.start, end: texts[at - 1].end });
  }
  return statements;
}

const LINE_GOES_ON = /^[^\r\n]*\S/;

/**
 * `block` for the place of `old` between `before` and `after`, all of them SQL, or null where nobody can say what the
 * tab would mean then. What ends the statement of `old`, a semicolon or a separator line, stays and is not written
 * twice, and the block's own does not end a statement that goes on behind the place.
 */
function fittedSql(before: string, old: string, after: string, block: string, grammar: SqlGrammar): string | null {
  // Not settled is also a comment, a literal or a quoted name that never closes.
  if (!readStatementEnd(block, grammar).rewritable) return null;
  const parts = partsOf(block, grammar);
  if (!parts.some(isText)) return null;

  const whole = before + old + after;
  const from = before.length;
  const until = from + old.length;
  const wholeParts = partsOf(whole, grammar);
  const statements = statementsOf(whole, wholeParts, grammar);
  const oldEnd = endOf(wholeParts.filter(({ start, end }) => start >= from && end <= until));
  const blockEnd = endOf(parts);
  if (oldEnd.separatorsInside !== blockEnd.separatorsInside) return null;
  // A block with fewer statements than the place would remove what nobody asked about.
  if (statementsOf(old, partsOf(old, grammar), grammar).length > statementsOf(block, parts, grammar).length)
    return null;
  const goesOn = statements.some(({ start, end }) => start < until && end > until);
  // Nothing says to which statement of the block belongs what goes on behind a place of several.
  if (goesOn && statements.some(({ start, end }) => start >= from && end <= until)) return null;
  const next = wholeParts.find((part) => part.start >= until && !isComment(part))?.kind;

  // The block's own ends are left out where the end behind the place is there or the statement goes on.
  const hadSemicolon = oldEnd.semicolons.length > 0;
  const [separator] = oldEnd.separators;
  const isEnded = goesOn || next === "semicolon";
  const semicolonsOut = isEnded && !hadSemicolon && separator === undefined ? blockEnd.semicolons : [];
  const separatorsOut = (isEnded || next === "separator") && separator === undefined ? blockEnd.separators : [];
  const isSeparated = blockEnd.separators.length > separatorsOut.length;
  let text = block;
  for (const { start, end } of [...semicolonsOut, ...separatorsOut].toSorted((one, two) => two.start - one.start)) {
    text = text.slice(0, start) + text.slice(end);
  }
  text = text.trimEnd();
  if (hadSemicolon && blockEnd.semicolons.length === 0 && !isSeparated) {
    text = `${text.slice(0, blockEnd.end)};${text.slice(blockEnd.end)}`;
  }
  if (separator !== undefined && !isSeparated) text += `\n${whole.slice(separator.start, separator.end)}`;
  const last = partsOf(text, grammar).at(-1)?.kind;
  if ((last === "line-comment" || last === "separator") && LINE_GOES_ON.test(after)) text += "\n";

  // Read once more as it would stand there: what is around the place has to be what it was.
  const result = before + text + after;
  const written = partsOf(result, grammar);
  const isApart = (size: number, runs: readonly SqlPart[]): boolean =>
    runs.every((run) => run.end <= from || run.start >= from + size || (run.start >= from && run.end <= from + size));
  const around = (
    size: number,
    all: readonly { readonly kind?: string; readonly start: number; readonly end: number }[],
  ) =>
    all
      .filter(({ start, end }) => end <= from || start >= from + size)
      .map(({ kind, start, end }) => {
        const moved = start < from ? 0 : size;
        return `${kind} ${start - moved} ${end - moved}`;
      })
      .join();
  const runs = wholeParts.filter(isRun);
  const writtenRuns = written.filter(isRun);
  if (!isApart(old.length, runs) || !isApart(text.length, writtenRuns)) return null;
  if (around(old.length, runs) !== around(text.length, writtenRuns)) return null;
  const now = statementsOf(result, written, grammar);
  if (around(old.length, statements) !== around(text.length, now)) return null;
  // One statement more, and what goes on behind the place would belong to another one than it did.
  return goesOn && now.length !== statements.length ? null : text;
}

/**
 * `block` for the place of `old`, so that what stands around the place reads as it did, or null where that cannot be
 * said (#3892). The blanks at the ends of `old` stay.
 *
 * Nothing here knows the strings of a language that is not SQL. Its text is written as it is, and not at all where one
 * of its comment marks could take what follows on the line with it.
 */
function fitted(tab: string, place: { start: number; end: number }, block: string, language: AnswerLanguage) {
  const selected = tab.slice(place.start, place.end);
  const old = selected.trim();
  const start = place.start + selected.indexOf(old);
  const after = tab.slice(start + old.length);
  const { grammar, commentMarks } = language;
  let text: string | null = block.trim();
  if (grammar !== null) {
    text = fittedSql(tab.slice(0, start), old, after, text, grammar);
  } else if (LINE_GOES_ON.test(after)) {
    const lastLine = text.slice(text.lastIndexOf("\n") + 1);
    if (commentMarks.some((mark) => lastLine.includes(mark))) return null;
  }
  return text === null ? null : tab.slice(place.start, start) + text + tab.slice(start + old.length, place.end);
}

/**
 * The statement or statements the answer's one block would be a part of once it stands in the place of the one part of a
 * tab that was attached, or null where that cannot be said. A name or a condition alone says nothing of its effect.
 */
export function statementAround(
  attachments: readonly AgentAttachment[],
  answer: string,
  language: AnswerLanguage,
): string | null {
  const [attached, another] = attachments.filter(isFromEditor);
  if (attached?.kind !== "editor-text" || another !== undefined || attached.surrounding === undefined) return null;
  const { surrounding, range } = attached;
  const { grammar } = language;
  const block = onlyQuery(answer, language.fenceTags);
  const place = offsetsOf(surrounding, range);
  if (grammar === null || block === null || place === null) return null;
  const text = fitted(surrounding, place, block, language);
  if (text === null) return null;
  const result = surrounding.slice(0, place.start) + text + surrounding.slice(place.end);
  const touched = statementsOf(result, partsOf(result, grammar), grammar).filter(
    ({ start, end }) => start < place.start + text.length && end > place.start,
  );
  return touched.length === 0 ? null : result.slice(touched[0].start, touched[touched.length - 1].end);
}

/**
 * The one edit an answered question offers, or null. `tabs` are the open query tabs of the conversation's database with
 * their texts as they are now.
 *
 * None where two texts of the editor were attached: the answer has one block, and nothing says for which of them it is.
 */
export function replacementOf(
  attachments: readonly AgentAttachment[],
  answer: string,
  tabs: readonly TabText[],
  language: AnswerLanguage,
): Replacement | null {
  const [attached, another] = attachments.filter(isFromEditor);
  if (attached === undefined || another !== undefined || attached.range === undefined) return null;
  const block = onlyQuery(answer, language.fenceTags);
  const tab = tabs.find(({ id }) => id === attached.tab.id);
  if (block === null || tab === undefined || tabTextHash(tab.text) !== attached.tab.textHash) return null;
  const place = offsetsOf(tab.text, attached.range);
  if (place === null) return null;
  const text = fitted(tab.text, place, block, language);
  if (text === null) return null;
  return {
    button: attached.kind === "editor-text" && !attached.whole ? "Replace selection" : "Replace my query",
    tab: { id: tab.id, name: tab.name },
    range: attached.range,
    query: block,
    text,
  };
}
