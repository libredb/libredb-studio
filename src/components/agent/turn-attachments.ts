/** What the panel attaches to a question (#3890). Its shapes and the name of its place are `lib/agent/attachments.ts`. */
import type { AgentAttachment } from "@/lib/agent/attachments";
import { sha256Hex } from "@/lib/sha256";

/** Whether both were taken from the same tab, so that the newer one takes the older one's place. */
export const isSameSource = (one: AgentAttachment, other: AgentAttachment): boolean =>
  one.kind === other.kind && "tab" in one && "tab" in other && one.tab.id === other.tab.id;

/** The whole text of a tab, as a question carries it. */
export function wholeTab(tab: { readonly id: string; readonly name: string }, text: string): AgentAttachment {
  const lines = text.split(/\r\n|\r|\n/);
  const range = { startLine: 1, startColumn: 1, endLine: lines.length, endColumn: (lines.at(-1) ?? "").length + 1 };
  return { kind: "editor-text", tab: { ...tab, textHash: sha256Hex(text) }, range, whole: true, text };
}
