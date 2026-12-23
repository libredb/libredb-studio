/**
 * A ledger entry as the stream route sends it to the browser (#3878).
 *
 * A capture's entry carries the whole inventory so a resumed run can reason over it without reading a catalog again,
 * and the inventory of a schema of 1,173 tables is over a megabyte. No surface of the browser reads an object of it:
 * the timeline reads what the kinds are, which parts were not read and whether anything was listed. So the stream drops
 * the objects and states their number; the ledger, and the run read whole from it, are unchanged.
 *
 * Types only are imported, so the rail and the route share this module.
 */
import type { AgentLedgerEntry } from "./run-store";
import type { AgentContextSnapshot, AgentRunEvent } from "./types";

type CaptureEvent = Extract<AgentRunEvent, { kind: "context-captured" }>;
type EventEntry = Extract<AgentLedgerEntry, { kind: "event" }>;

/** A snapshot with its objects counted in place of listed. */
export type AgentStreamedSnapshot = Omit<AgentContextSnapshot, "objects"> & { readonly objectCount: number };

/** A run event as the stream sends it: only a capture's differs from the recorded one. */
export type AgentStreamedRunEvent =
  | Exclude<AgentRunEvent, CaptureEvent>
  | (Omit<CaptureEvent, "snapshot"> & { readonly snapshot?: AgentStreamedSnapshot });

/** A ledger entry as the stream sends it. */
export type AgentStreamedLedgerEntry =
  Exclude<AgentLedgerEntry, EventEntry> | (Omit<EventEntry, "event"> & { readonly event: AgentStreamedRunEvent });

/** `entry` as the stream sends it: itself, except a capture that carries its inventory. */
export function streamedLedgerEntry(entry: AgentLedgerEntry): AgentStreamedLedgerEntry {
  if (entry.kind !== "event") return entry;
  const { event } = entry;
  if (event.kind !== "context-captured") return { ...entry, event };
  const { snapshot, ...rest } = event;
  if (snapshot === undefined) return { ...entry, event: rest };
  const { objects, ...inventory } = snapshot;
  return { ...entry, event: { ...rest, snapshot: { ...inventory, objectCount: objects.length } } };
}
