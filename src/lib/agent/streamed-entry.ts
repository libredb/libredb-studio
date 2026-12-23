/**
 * A ledger entry as the run's stream route and its report route send it to the browser (#3878, #3882).
 *
 * A capture's entry carries the whole inventory so a resumed run can reason over it without reading a catalog again,
 * and the inventory of a schema of 1,173 tables is over a megabyte. No surface of the browser reads an object of it:
 * the timeline reads what the kinds are, which parts were not read and whether anything was listed. So both routes send
 * the number of the objects (`InventoryReading.objectCount`) and an empty list in their place; the ledger is
 * unchanged.
 *
 * The list is sent empty and not left out, because a page opened before this server was upgraded still runs the
 * timeline of its own release, which reads the list's length and would throw without one.
 *
 * Types only are imported, so the route takes nothing of the run with it.
 */
import type { InventoryReading } from "./inventory-objects";
import type { AgentFollowedEntry } from "./run-follow";
import type { AgentLedgerEntry } from "./run-store";
import type { AgentContextSnapshot, AgentRunEvent, AgentRunRecord } from "./types";

/**
 * `event` as the browser is sent it: itself, except a capture that carries its inventory.
 *
 * The inventory of a release before the object model lists tables and holds no objects. It says nothing of parts that
 * were not read, so all a reader learns of it is the count, which the event itself carries.
 */
export function streamedEvent(event: AgentRunEvent): AgentRunEvent {
  if (event.kind !== "context-captured" || event.snapshot === undefined) return event;
  if (!("objects" in event.snapshot)) {
    const { snapshot: _, ...counted } = event;
    return counted;
  }
  const snapshot: AgentContextSnapshot & InventoryReading = {
    ...event.snapshot,
    objects: [],
    objectCount: event.snapshot.objects.length,
  };
  return { ...event, snapshot };
}

/** `entry` as the stream sends it. */
export function streamedLedgerEntry(entry: AgentLedgerEntry): AgentLedgerEntry;
export function streamedLedgerEntry(entry: AgentFollowedEntry): AgentFollowedEntry;
export function streamedLedgerEntry(entry: AgentFollowedEntry): AgentFollowedEntry {
  return entry.kind === "event" ? { ...entry, event: streamedEvent(entry.event) } : entry;
}

/**
 * `event` as this reader may see it. What the model's server said is for an administrator: it can name the operator's
 * server or account, and nobody else can act on it. For anyone else the field is not there, as if none was recorded.
 */
export function readerEvent(event: AgentRunEvent, role: string): AgentRunEvent {
  if (role === "admin" || event.kind !== "run-finished" || event.modelError === undefined) return event;
  const { modelError: _, ...others } = event;
  return others;
}

/** `record` with each of its events as this reader may see it. */
export const readerRecord = (record: AgentRunRecord, role: string): AgentRunRecord => ({
  ...record,
  events: record.events.map((event) => readerEvent(event, role)),
});

/** `entry` as this reader may see it. */
export const readerEntry = (entry: AgentFollowedEntry, role: string): AgentFollowedEntry =>
  entry.kind === "event" ? { ...entry, event: readerEvent(entry.event, role) } : entry;
