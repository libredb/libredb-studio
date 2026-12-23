/**
 * What the model calls a stored result: `r1`, `r2` and so on (#3886).
 *
 * Every completed call that stored rows has one: a data read, a plan, a profile, a reading. The number goes on from the
 * highest one of the runs the run continues, so a name means one result in a whole conversation. It is given out before
 * the model's text is written and recorded on `tool-completed` as `resultId`.
 *
 * A ledger written before that field has the same numbers by the order of its events. `numberedEvents` is the one place
 * that counts them, and `AgentRunService` answers every record through it, so whoever reads a run reads the field.
 *
 * The ledger's own key for a result stays its correlation id: evidence, answers and comparisons are recorded with that,
 * and `withCorrelationIds` turns the names in a model's arguments into it.
 */
import { nameForPrompt } from "@/lib/ai/untrusted-content";
import { cutAtCharacter } from "./context/estimate";
import type { AgentResultSummary, AgentRunEvent } from "./types";

type CompletedStep = Extract<AgentRunEvent, { kind: "tool-completed" }>;

const RESULT_ID = /^r([1-9]\d*)$/;

export const resultId = (number: number): string => `r${number}`;

const isUnnumbered = (event: AgentRunEvent): event is CompletedStep =>
  event.kind === "tool-completed" && event.resultId === undefined;

/** Whether a ledger holds a completed step that was recorded without its result's name. */
export const holdsUnnumbered = (events: readonly AgentRunEvent[]): boolean => events.some(isUnnumbered);

/**
 * The events with every completed step named: by the name it was recorded with, or by its place after the step before.
 * `before` is the highest number in the runs this one continues, 0 where it continues none.
 */
export function numberedEvents(events: readonly AgentRunEvent[], before: number): readonly AgentRunEvent[] {
  let number = before;
  return events.map((event) => {
    if (event.kind !== "tool-completed") return event;
    number = event.resultId === undefined ? number + 1 : numberOf(event.resultId);
    return { ...event, resultId: resultId(number) };
  });
}

function numberOf(id: string): number {
  const match = RESULT_ID.exec(id);
  if (match === null) throw new Error(`agent run ledger: "${id}" is not the name of a result`);
  return Number(match[1]);
}

/** The highest number in a run's numbered events, null where the run stored no result. */
export function lastResultNumber(events: readonly AgentRunEvent[]): number | null {
  const last = events.findLast((event) => event.kind === "tool-completed");
  return last?.kind === "tool-completed" && last.resultId !== undefined ? numberOf(last.resultId) : null;
}

/** Whether `name` is the name of a result stored before this run's first one: a result of an earlier question. */
export function isEarlierResult(events: readonly AgentRunEvent[], name: string): boolean {
  const first = events.find((event) => event.kind === "tool-completed");
  if (first?.kind !== "tool-completed" || first.resultId === undefined || !RESULT_ID.test(name)) return false;
  return numberOf(name) < numberOf(first.resultId);
}

/**
 * What the model is told to call the result `correlationId` names. A ledger that does not say, which only a record that
 * was not read through `AgentRunService` is, leaves it its correlation id, and every tool takes that too.
 */
export function resultNameOf(events: readonly AgentRunEvent[], correlationId: string): string {
  for (const event of events) {
    if (event.kind === "tool-completed" && event.artifact.correlationId === correlationId) {
      return event.resultId ?? correlationId;
    }
  }
  return correlationId;
}

/** The arguments in which a tool of Studio's takes a result, in a call or inside its evidence. */
const RESULT_ARGUMENTS: ReadonlySet<string> = new Set(["artifact", "before", "after", "correlationId", "fingerprint"]);

/**
 * A model's arguments with every result it named by its short name named by the correlation id the ledger holds.
 * A name this run did not give stays as it was written, and the tool that reads it refuses it.
 */
export function withCorrelationIds(events: readonly AgentRunEvent[], input: unknown): unknown {
  const ids = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "tool-completed" && event.resultId !== undefined) {
      ids.set(event.resultId, event.artifact.correlationId);
    }
  }
  const read = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(read);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        typeof entry === "string" && RESULT_ARGUMENTS.has(key) ? (ids.get(entry.trim()) ?? entry) : read(entry),
      ]),
    );
  };
  return read(input);
}

/** A stored result, as a request names it where its rows are not shown. */
export interface StoredResult {
  readonly name: string;
  readonly correlationId: string;
  /** The tool that stored it. */
  readonly tool: string;
  readonly summary: AgentResultSummary;
}

/** The most columns a result is told by where its rows are not shown. */
export const COLUMNS_NAMED = 12;
const COLUMN_CHARS = 64;

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A stored result in Studio's own words: `r2: 200 rows, 3 columns.` The columns' names are data, see `columnNames`. */
export const resultLine = (name: string, { rowCount, columnNames }: AgentResultSummary): string =>
  `${name}: ${counted(rowCount, "row")}, ${counted(columnNames.length, "column")}.`;

/**
 * The names of a result's first columns. They were read from the database, so they go inside the fence of untrusted
 * content and never into a sentence of Studio's.
 */
export const columnNames = ({ columnNames: names }: AgentResultSummary): string =>
  names
    .slice(0, COLUMNS_NAMED)
    .map((name) => nameForPrompt(cutAtCharacter(name, COLUMN_CHARS)))
    .join(", ");

/**
 * How the rows of a result that are not shown can be had, or an empty string where the run can do nothing about it.
 *
 * The one rule for it: a run is told to call only what it may call at that moment, and to read only what is still held.
 */
export function rowsAgain(can: { readonly held: boolean; readonly read: boolean; readonly repeat: boolean }): string {
  if (can.held) return can.read ? "read_result shows its rows again." : "";
  return `Its rows are no longer held.${can.repeat ? " Its statement can be run again." : ""}`;
}
