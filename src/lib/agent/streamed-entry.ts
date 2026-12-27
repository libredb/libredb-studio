/**
 * A ledger entry as the run's stream route and its report route send it to the browser (#3878, #3882).
 *
 * A capture's entry carries the whole inventory, packed by every release after 2.7.0, so a resumed run can reason over
 * it without reading a catalog again. No surface of the browser reads an object of it:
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
import type { AgentChosenContainers, AgentContextSnapshot, AgentRunEvent, AgentRunRecord } from "./types";

/** A reading as the browser is sent it: with an empty list, and how many objects it lists. */
const countedReading = (
  snapshot: Omit<AgentContextSnapshot, "objects">,
  objectCount: number,
): AgentContextSnapshot & InventoryReading => ({ ...snapshot, objects: [], objectCount });

/**
 * `event` as the browser is sent it: itself, except a capture that carries its inventory. One whose objects are packed
 * is sent as the same reading with its objects listed is, `snapshot` in the place of `packedSnapshot`.
 *
 * The inventory of a release before the object model lists tables and holds no objects. It says nothing of parts that
 * were not read, so all a reader learns of it is the count, which the event itself carries.
 */
export function streamedEvent(event: AgentRunEvent): AgentRunEvent {
  if (event.kind !== "context-captured") return event;
  const { snapshot, packedSnapshot } = event;
  if (packedSnapshot !== undefined) {
    const sent = countedReading(packedSnapshot, packedSnapshot.objects.count);
    return Object.fromEntries(
      Object.entries(event).map(([key, value]) => (key === "packedSnapshot" ? ["snapshot", sent] : [key, value])),
    ) as unknown as AgentRunEvent;
  }
  if (snapshot === undefined) return event;
  if (!("objects" in snapshot)) {
    const { snapshot: _, ...counted } = event;
    return counted;
  }
  return { ...event, snapshot: countedReading(snapshot, snapshot.objects.length) };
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

/**
 * What a question was limited to, as a browser is told it: the chosen containers alone. The names of the others stay on
 * the server, an administrator's too, because the agent's user can see a container the person's own connection does not.
 */
const readerChosen = ({
  chosen,
}: {
  readonly chosen?: AgentChosenContainers;
}): { readonly chosen?: AgentChosenContainers } =>
  chosen === undefined ? {} : { chosen: { containers: chosen.containers } };

/** `record` as this reader may see it, with each of its events. */
export const readerRecord = (record: AgentRunRecord, role: string): AgentRunRecord => ({
  ...record,
  ...readerChosen(record),
  events: record.events.map((event) => readerEvent(event, role)),
});

/** `entry` as this reader may see it. */
export function readerEntry(entry: AgentFollowedEntry, role: string): AgentFollowedEntry {
  if (entry.kind === "event") return { ...entry, event: readerEvent(entry.event, role) };
  return entry.kind === "run-opened" ? { ...entry, ...readerChosen(entry) } : entry;
}
