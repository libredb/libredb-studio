/**
 * What a run notes beside its ledger for the person who waits (#3890): a look into the schema, words before a tool,
 * that earlier messages were shortened, and that the values of columns could not be read again. A note comes on the stream of the answer's text, or as `notes` with a turn that
 * is read again, and its time says where it stands.
 */
import type { AgentConversationTurn } from "@/lib/agent/conversations";
import type { AgentFollowedEntry } from "@/lib/agent/run-follow";
import type { AgentRunNote } from "@/lib/agent/types";

/** One line of a run as the panel reads it. */
export type TurnEntry = AgentFollowedEntry;

export const isNote = (entry: TurnEntry): entry is AgentRunNote =>
  entry.kind === "schema-looked-up" ||
  entry.kind === "text-before-call" ||
  entry.kind === "request-shortened" ||
  entry.kind === "column-values-unread";

/** Whether a line of the stream is a note with what the panel reads of it. */
export function isNoteLine(line: Readonly<Record<string, unknown>>): boolean {
  if (typeof line.atMs !== "number") return false;
  if (line.kind === "schema-looked-up") return Array.isArray(line.tables);
  if (line.kind === "text-before-call") return typeof line.text === "string";
  return line.kind === "request-shortened" || line.kind === "column-values-unread";
}

type EventEntry = Extract<TurnEntry, { readonly kind: "event" }>;

const endsAStep = ({ event }: EventEntry): boolean => event.kind === "tool-completed" || event.kind === "tool-refused";

/** Whether `entry` belongs behind a note of `noteMs`: it is of a later time, or of that time and ends no step. */
const isBehindNote = (entry: EventEntry, noteMs: number): boolean =>
  entry.event.atMs > noteMs || (entry.event.atMs === noteMs && !endsAStep(entry));

/** The place of a note: after the last step that ended at its time, else before the first event behind it. */
function placeOfNote(placed: readonly TurnEntry[], noteMs: number): number {
  const ended = placed.findLastIndex(
    (other) => other.kind === "event" && other.event.atMs === noteMs && endsAStep(other),
  );
  return placed.findIndex((other, index) => index > ended && other.kind === "event" && isBehindNote(other, noteMs));
}

/**
 * The entries with each note at the place its time gives it. The two streams are not in step, so a note can arrive
 * after the event it stands before, or ahead of earlier ones. Everything that is no note keeps its order.
 */
export function inTheirPlace(entries: readonly TurnEntry[]): readonly TurnEntry[] {
  let placed: TurnEntry[] = [];
  for (const entry of entries) {
    let at = -1;
    let behind: TurnEntry[] = [];
    if (isNote(entry)) {
      at = placeOfNote(placed, entry.atMs);
    } else if (entry.kind === "event") {
      const { atMs } = entry.event;
      if (endsAStep(entry)) {
        const ofItsTime = (other: TurnEntry) => isNote(other) && other.atMs === atMs;
        behind = placed.filter(ofItsTime);
        placed = placed.filter((other) => !ofItsTime(other));
      }
      const lastEvent = placed.findLastIndex(({ kind }) => kind === "event");
      at = placed.findIndex((other, index) => index > lastEvent && isNote(other) && other.atMs > atMs);
    }
    placed.splice(at === -1 ? placed.length : at, 0, entry, ...behind);
  }
  return placed;
}

/** The entries of a turn as the server serves it with its conversation. */
export function servedEntries({ events, notes }: AgentConversationTurn): readonly TurnEntry[] {
  return inTheirPlace([...events.map((event): TurnEntry => ({ kind: "event", event })), ...notes]);
}
