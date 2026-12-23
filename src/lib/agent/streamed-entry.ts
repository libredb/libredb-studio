/**
 * A ledger entry as the stream route sends it to the browser (#3878).
 *
 * A capture's entry carries the whole inventory so a resumed run can reason over it without reading a catalog again,
 * and the inventory of a schema of 1,173 tables is over a megabyte. No surface of the browser reads an object of it:
 * the timeline reads what the kinds are, which parts were not read and whether anything was listed. So the stream sends
 * the number of the objects (`InventoryReading.objectCount`) and an empty list in their place; the ledger, and the run
 * read whole from it, are unchanged.
 *
 * The list is sent empty and not left out, because a page opened before this server was upgraded still runs the
 * timeline of its own release, which reads the list's length and would throw without one.
 *
 * Types only are imported, so the route takes nothing of the run with it.
 */
import type { InventoryReading } from "./inventory-objects";
import type { AgentLedgerEntry } from "./run-store";
import type { AgentContextSnapshot } from "./types";

/** `entry` as the stream sends it: itself, except a capture that carries its inventory. */
export function streamedLedgerEntry(entry: AgentLedgerEntry): AgentLedgerEntry {
  if (entry.kind !== "event" || entry.event.kind !== "context-captured") return entry;
  const { event } = entry;
  if (event.snapshot === undefined) return entry;
  const snapshot: AgentContextSnapshot & InventoryReading = {
    ...event.snapshot,
    objects: [],
    objectCount: event.snapshot.objects.length,
  };
  return { ...entry, event: { ...event, snapshot } };
}
