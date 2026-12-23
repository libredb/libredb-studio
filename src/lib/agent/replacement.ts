/**
 * Whether the answer to a question can take the place of what the person attached to it from the editor (#3892), and
 * with which text. Asked in the browser from the stored attachment, each time the tab changes. It writes and runs
 * nothing.
 */
import { offsetsOf } from "@/lib/editor/text-range";
import type { TabText } from "./attach";
import type { AgentAttachment, TextRange } from "./attachments";
import { tabTextHash } from "./text-hash";

export interface Replacement {
  readonly button: "Replace selection" | "Replace my query";
  readonly tab: { readonly id: string; readonly name: string };
  readonly range: TextRange;
  readonly text: string;
}

/** A line that opens or closes a block, as `rich-text.tsx` draws one. */
const FENCE_LINE = /^(\s*)```[^`]*$/;

/** The text of the answer's one block, or null where it has none, more than one, or one that was cut before its end. */
function onlyBlock(answer: string): string | null {
  const blocks: string[] = [];
  let open: { readonly indent: number; readonly lines: string[] } | null = null;
  for (const line of answer.split(/\r?\n/)) {
    const fence = FENCE_LINE.exec(line);
    if (fence === null) {
      // A block inside a list is indented as its fence is, and that much belongs to the list.
      open?.lines.push(line.slice(Math.min(open.indent, line.length - line.trimStart().length)));
    } else if (open === null) {
      open = { indent: fence[1].length, lines: [] };
    } else {
      const block = open.lines.join("\n");
      if (block.trim() !== "") blocks.push(block);
      open = null;
    }
  }
  return open === null && blocks.length === 1 ? blocks[0] : null;
}

const STARTS_WITH_BREAK = /^[\r\n]/;
const ENDS_WITH_BREAK = /[\r\n]$/;

/** `block` for the place of `old`: the line breaks and the semicolon at its border stay as they were. */
function fitted(block: string, old: string, after: string): string {
  const semicolonFollows = after.trimStart().startsWith(";");
  const text = semicolonFollows ? block.replace(/;\s*$/, "") : block;
  return (
    (STARTS_WITH_BREAK.test(old) && !STARTS_WITH_BREAK.test(text) ? "\n" : "") +
    text +
    (ENDS_WITH_BREAK.test(old) && !ENDS_WITH_BREAK.test(text) ? "\n" : "")
  );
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
): Replacement | null {
  const [attached, another] = attachments.filter(
    (attachment) => attachment.kind === "editor-text" || attachment.kind === "query-error",
  );
  if (attached === undefined || another !== undefined || attached.range === undefined) return null;
  const block = onlyBlock(answer);
  const tab = tabs.find(({ id }) => id === attached.tab.id);
  if (block === null || tab === undefined || tabTextHash(tab.text) !== attached.tab.textHash) return null;
  const place = offsetsOf(tab.text, attached.range);
  if (place === null) return null;
  return {
    button: attached.kind === "editor-text" && !attached.whole ? "Replace selection" : "Replace my query",
    tab: { id: tab.id, name: tab.name },
    range: attached.range,
    text: fitted(block, tab.text.slice(place.start, place.end), tab.text.slice(place.end)),
  };
}
