/** Reads the schema of a run back out of its record, which holds it packed, or listed where an earlier release wrote it. */
import { unpackSnapshot } from "@/lib/agent/packed-snapshot";
import type { AgentContextSnapshot, AgentRunEvent } from "@/lib/agent/types";

type Captured = Extract<AgentRunEvent, { kind: "context-captured" }>;

/** The first capture of `events` with its inventory listed under `snapshot`, in whichever form the entry holds it. */
export async function listedCapture(
  events: readonly AgentRunEvent[],
): Promise<(Omit<Captured, "packedSnapshot"> & { readonly snapshot?: AgentContextSnapshot }) | undefined> {
  const captured = events.find((event) => event.kind === "context-captured");
  if (captured?.packedSnapshot === undefined) return captured;
  const { packedSnapshot, ...entry } = captured;
  return { ...entry, snapshot: await unpackSnapshot(packedSnapshot) };
}
