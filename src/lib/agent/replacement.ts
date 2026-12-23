/**
 * Whether the answer to a question can take the place of what the person attached to it from the editor (#3892), and
 * with which text. Asked in the browser from the stored attachment, each time the tab changes. It writes and runs
 * nothing.
 */
import { offsetsOf } from "@/lib/editor/text-range";
import { type FenceTags, isQueryFenceTag } from "@/lib/sql/fence-tags";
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

const STARTS_WITH_BREAK = /^[\r\n]/;
const ENDS_WITH_BREAK = /[\r\n]$/;

/**
 * `block` for the place of `old`, so that what stands around the place reads as it did.
 *
 * The line breaks and the semicolon at the border of `old` stay. A line comment at the end of the block ends before
 * `after` begins: otherwise a condition behind the place would become a part of the comment. Whether the last line really
 * has a comment is not decided here. A mark inside a string counts too, and costs a line break.
 */
function fitted(block: string, old: string, after: string, marks: AnswerLanguage["commentMarks"]): string {
  const mark = `(?:${marks.map((text) => text.replace(/[^\w\s]/g, "\\$&")).join("|")})`;
  // A semicolon with nothing but comments behind it.
  const lastSemicolon = new RegExp(`;((?:\\s*${mark}[^\\n]*(?:\\n|$))*\\s*)$`);
  /** The line breaks that end a comment on the last line: two where a backslash would carry it over the first. */
  const endOfComment = (text: string): string => {
    const lastLine = text.slice(text.lastIndexOf("\n") + 1);
    if (!marks.some((each) => lastLine.includes(each))) return "";
    return lastLine.endsWith("\\") ? "\n\n" : "\n";
  };

  let text = block;
  if (lastSemicolon.test(old)) {
    if (!lastSemicolon.test(text)) text += `${endOfComment(text)};`;
  } else if (after.trimStart().startsWith(";")) {
    text = text.replace(lastSemicolon, "$1");
  }
  if (STARTS_WITH_BREAK.test(old)) text = `\n${text}`;
  if (ENDS_WITH_BREAK.test(old)) return text + (endOfComment(text) || "\n");
  const lineGoesOn = /^[^\r\n]*\S/.test(after);
  return text + (lineGoesOn ? endOfComment(text) : endOfComment(text).slice(1));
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
  { fenceTags, commentMarks }: AnswerLanguage,
): Replacement | null {
  const [attached, another] = attachments.filter(
    (attachment) => attachment.kind === "editor-text" || attachment.kind === "query-error",
  );
  if (attached === undefined || another !== undefined || attached.range === undefined) return null;
  const block = onlyQuery(answer, fenceTags);
  const tab = tabs.find(({ id }) => id === attached.tab.id);
  if (block === null || tab === undefined || tabTextHash(tab.text) !== attached.tab.textHash) return null;
  const place = offsetsOf(tab.text, attached.range);
  if (place === null) return null;
  return {
    button: attached.kind === "editor-text" && !attached.whole ? "Replace selection" : "Replace my query",
    tab: { id: tab.id, name: tab.name },
    range: attached.range,
    query: block,
    text: fitted(block, tab.text.slice(place.start, place.end), tab.text.slice(place.end), commentMarks),
  };
}
