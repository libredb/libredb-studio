import type { AgentAttachment } from "@/lib/agent/attachments";
import { tabTextHash } from "@/lib/agent/text-hash";
import { wholeRange } from "@/lib/editor/text-range";

/** The whole text of a tab as an attachment, also one that is empty or too long to be offered. */
export const wholeTab = (tab: { readonly id: string; readonly name: string }, text: string) =>
  ({
    kind: "editor-text",
    tab: { id: tab.id, name: tab.name, textHash: tabTextHash(text) },
    range: wholeRange(text),
    whole: true,
    text,
  }) as const satisfies AgentAttachment;
