/**
 * What a person attaches from each place in Studio that offers it (#3892), as the attachment that goes with the next
 * question. The text is taken here, once, and is never cut: one that is too long is not attached, and a sentence says so.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { isSameRange, rangeBetween, wholeRange } from "@/lib/editor/text-range";
import { splitCursorTargets } from "@/lib/sql/statement-splitter";
import type { StatementAtRun } from "@/lib/types";
import {
  AGENT_MAX_ATTACHED_CHARACTERS,
  type AgentAttachment,
  attachmentPlace,
  linesOf,
  type TextRange,
} from "./attachments";
import { tabTextHash } from "./text-hash";

/** An open query tab with its whole text as it is now. */
export interface TabText {
  readonly id: string;
  readonly name: string;
  readonly text: string;
}

export interface SelectedText {
  readonly text: string;
  readonly range: TextRange;
}

/** A query of a tab that failed, with the engine's sentence about it. */
export type FailedQuery = StatementAtRun & { readonly message: string };

/** The attachment, or the sentence the person reads instead of it, or null where there is nothing to attach. */
export type Attaching = { readonly attachment: AgentAttachment } | { readonly refusal: string } | null;

const isBlank = (text: string): boolean => text.trim() === "";
const figure = (value: number): string => value.toLocaleString("en-US");
const tabNow = ({ id, name, text }: TabText) => ({ id, name, textHash: tabTextHash(text) });

/** `subject` is what is too long, with its verb: "Query 1 has". `instead` is what the person can do about it. */
const within = (size: number, subject: string, attachment: AgentAttachment, instead = ""): Attaching =>
  size <= AGENT_MAX_ATTACHED_CHARACTERS
    ? { attachment }
    : {
        refusal: `${subject} ${figure(size)} characters. At most ${figure(AGENT_MAX_ATTACHED_CHARACTERS)} can be attached, so nothing was.${instead}`,
      };

/** The selection where it is a part of the tab that holds text. */
const partOf = (tab: TabText, selection: SelectedText | null): SelectedText | null =>
  selection === null || isBlank(selection.text) || selection.text === tab.text ? null : selection;

/** What `attachEditorText` would call its place, "Query 1, lines 4 to 9", or null where there is nothing to attach. */
export function editorTextPlace(tab: TabText, selection: SelectedText | null): string | null {
  if (isBlank(tab.text)) return null;
  const part = partOf(tab, selection);
  return part === null ? tab.name : `${tab.name}, ${linesOf(part.range)}`;
}

/** Whether `attachments` hold what `attachEditorText` would attach, taken from the tab as its text is now. */
export function isAttached(
  tab: TabText,
  selection: SelectedText | null,
  attachments: readonly AgentAttachment[],
): boolean {
  const range = partOf(tab, selection)?.range ?? wholeRange(tab.text);
  return attachments.some(
    (held) =>
      held.kind === "editor-text" &&
      held.tab.id === tab.id &&
      isSameRange(held.range, range) &&
      held.tab.textHash === tabTextHash(tab.text),
  );
}

/** The selected text with the tab around it, or the whole tab where nothing but blanks is selected. */
export function attachEditorText(tab: TabText, selection: SelectedText | null): Attaching {
  if (isBlank(tab.text)) return null;
  const part = partOf(tab, selection);
  const attachment: AgentAttachment = {
    kind: "editor-text",
    tab: tabNow(tab),
    range: part?.range ?? wholeRange(tab.text),
    whole: part === null,
    text: part?.text ?? tab.text,
    ...(part !== null && tab.text.length <= AGENT_MAX_ATTACHED_CHARACTERS ? { surrounding: tab.text } : {}),
  };
  const subject = `${attachmentPlace(attachment)} has`;
  return within(attachment.text.length, subject, attachment, " Select the part you want to ask about.");
}

/** Where `part` stands in `text`, where it stands there exactly once. */
function onlyPlaceOf(part: string, text: string): TextRange | undefined {
  const start = text.indexOf(part);
  return start === -1 || text.includes(part, start + 1) ? undefined : rangeBetween(text, start, start + part.length);
}

/** The place of a statement in the tab as it is now, known only while the tab holds the text it held at the run. */
const placeNow = (tab: TabText, { statement, text, range }: StatementAtRun): TextRange | undefined =>
  tabTextHash(tab.text) === tabTextHash(text) ? (range ?? onlyPlaceOf(statement, text)) : undefined;

/** A failed query with its error. Its place is known only while the tab holds the text it held when the query ran. */
export function attachFailedQuery(tab: TabText, failed: FailedQuery): Attaching {
  const { statement, message } = failed;
  if (isBlank(statement) || isBlank(message)) return null;
  const place = placeNow(tab, failed);
  return within(statement.length + message.length, "The failed query and its error have", {
    kind: "query-error",
    tab: tabNow(tab),
    statement,
    message,
    ...(place === undefined ? {} : { range: place }),
  });
}

/** Where the tab has `statement` as one of its statements, where it has it exactly once. */
function placeOfStatement(statement: string, text: string, grammar: SqlGrammar): TextRange | undefined {
  const [found, another] = splitCursorTargets(text, grammar).filter(({ sql }) => sql === statement);
  return found === undefined || another !== undefined ? undefined : rangeBetween(text, found.start, found.end);
}

/**
 * The query a plan is of, as the part of its tab that it is. A tab that was typed in since may hold it elsewhere, longer
 * than it was or not at all, and then the plan on the screen is of no text the person still has. `grammar` is null where
 * the tab is not SQL, whose queries nobody here can tell apart.
 */
export function attachPlanned(tab: TabText, planned: StatementAtRun, grammar: SqlGrammar | null): Attaching {
  if (tab.text.trim() === planned.statement.trim()) return attachEditorText(tab, null);
  const range =
    placeNow(tab, planned) ?? (grammar === null ? undefined : placeOfStatement(planned.statement, tab.text, grammar));
  return range === undefined
    ? { refusal: `${tab.name} has changed since this plan was read. Explain the query again to ask about it.` }
    : attachEditorText(tab, { text: planned.statement, range });
}

/** The query behind the rows on the screen, and not the rows. */
export const attachResult = (tab: TabText, statement: string): Attaching =>
  isBlank(statement)
    ? null
    : within(statement.length, "The query of this result has", { kind: "result", tab: tabNow(tab), statement });

/** An object of the tree by its address, and what its engine calls such an object. */
export const attachObject = (address: readonly string[], objectKind: string): Attaching => ({
  attachment: { kind: "object", address, objectKind },
});
