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
import type { AgentAttachment, TextRange } from "./attachments";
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

type SqlPart = { readonly kind: SqlSpanKind | "code" | "semicolon"; readonly start: number; readonly end: number };

/** `sql` in the order of its text, without its blanks. A comment ends before the line break that ends it. */
function partsOf(sql: string, grammar: SqlGrammar): SqlPart[] {
  const parts: SqlPart[] = [];
  let at = 0;
  while (at < sql.length) {
    const start = at;
    const span = readSqlSpan(sql, start, grammar);
    // What stands inside a subscript is code.
    if (span === null || span.kind === "subscript") {
      at += 1;
      parts.push({ kind: sql[start] === ";" ? "semicolon" : "code", start, end: at });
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
/** A literal, a quoted name or a comment: what has a beginning and an end of its own. */
const isRun = ({ kind }: SqlPart): boolean => kind !== "code" && kind !== "semicolon";
const isText = (part: SqlPart): boolean => !isComment(part) && part.kind !== "semicolon";

/** Where the last statement of `parts` ends, and the semicolons behind it. */
function endOf(parts: readonly SqlPart[]): { readonly end: number; readonly semicolons: readonly SqlPart[] } {
  const last = parts.findLastIndex(isText);
  return {
    end: last === -1 ? 0 : parts[last].end,
    semicolons: parts.slice(last + 1).filter(({ kind }) => kind === "semicolon"),
  };
}

const LINE_GOES_ON = /^[^\r\n]*\S/;

/**
 * `block` for the place of `old` between `before` and `after`, all of them SQL, or null where nobody can say what the
 * tab would mean then. The semicolon at the end of `old` stays, no second one is written, and the block's own does not
 * end a statement that goes on behind the place.
 */
function fittedSql(before: string, old: string, after: string, block: string, grammar: SqlGrammar): string | null {
  // Not settled is also a comment, a literal or a quoted name that never closes.
  if (!readStatementEnd(block, grammar).rewritable) return null;
  const parts = partsOf(block, grammar);
  if (!parts.some(isText)) return null;

  const oldParts = partsOf(old, grammar);
  const next = partsOf(after, grammar).find((part) => !isComment(part));
  const { end, semicolons } = endOf(parts);
  const whole = before + old + after;
  const from = before.length;
  const until = from + old.length;
  const goesOn =
    next !== undefined &&
    next.kind !== "semicolon" &&
    splitCursorTargets(whole, grammar).some((statement) => statement.start < until && statement.end > until);
  const isWithin = ({ kind, start }: SqlPart, limit: number): boolean => kind === "semicolon" && start < limit;
  if (goesOn) {
    // Several statements for a part of one: the rest of it would belong to the last of them.
    const oldEnd = endOf(oldParts).end;
    if (parts.some((part) => isWithin(part, end)) && !oldParts.some((part) => isWithin(part, oldEnd))) return null;
  }

  let text = block;
  if (endOf(oldParts).semicolons.length > 0) {
    if (semicolons.length === 0) text = `${block.slice(0, end)};${block.slice(end)}`;
  } else if (goesOn || next?.kind === "semicolon") {
    for (const { start } of semicolons.toReversed()) text = text.slice(0, start) + text.slice(start + 1);
    text = text.trimEnd();
  }
  if (parts[parts.length - 1].kind === "line-comment" && LINE_GOES_ON.test(after)) text += "\n";

  // Read once more as it would stand there: what is around the place has to be what it was.
  const runs = partsOf(whole, grammar).filter(isRun);
  const written = partsOf(before + text + after, grammar).filter(isRun);
  const isApart = (size: number, all: readonly SqlPart[]): boolean =>
    all.every((run) => run.end <= from || run.start >= from + size || (run.start >= from && run.end <= from + size));
  const around = (size: number, all: readonly SqlPart[]): string =>
    all
      .filter((run) => run.end <= from || run.start >= from + size)
      .map(({ kind, start, end: stop }) => {
        const moved = start < from ? 0 : size;
        return `${kind} ${start - moved} ${stop - moved}`;
      })
      .join();
  if (!isApart(old.length, runs) || !isApart(text.length, written)) return null;
  return around(old.length, runs) === around(text.length, written) ? text : null;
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
  const [attached, another] = attachments.filter(
    (attachment) => attachment.kind === "editor-text" || attachment.kind === "query-error",
  );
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
