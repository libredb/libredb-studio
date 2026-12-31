/** Which of the things attached to a question are the same one (#3890). */
import type { AgentAttachment } from "@/lib/agent/attachments";

/** Whether both were taken from the same tab, or are the same object, so that the newer one takes the older one's place. */
export function isSameSource(one: AgentAttachment, other: AgentAttachment): boolean {
  if (one.kind === "object" || other.kind === "object") return JSON.stringify(one) === JSON.stringify(other);
  return one.kind === other.kind && one.tab.id === other.tab.id;
}
