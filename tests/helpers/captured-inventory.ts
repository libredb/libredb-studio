/** Reads the inventory back out of a run's record, which holds it packed, or listed where an earlier release wrote it. */
import { unpackSnapshot } from "@/lib/agent/packed-snapshot";
import type { AgentContextSnapshot, AgentRunEvent } from "@/lib/agent/types";

/** The inventory a capture's entry carries, in either form. Undefined for any other entry, and for one without any. */
export async function capturedInventory(event: AgentRunEvent | undefined): Promise<AgentContextSnapshot | undefined> {
  if (event?.kind !== "context-captured") return undefined;
  return event.packedSnapshot === undefined ? event.snapshot : unpackSnapshot(event.packedSnapshot);
}
