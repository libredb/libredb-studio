import { canBeUsed, engineTotal, enginesWhere } from "@/lib/provider-install/engine-counts";
import type {
  EngineChange,
  EngineCopy,
  EngineOfRow,
  EngineRow,
  EnginesAnswer,
  StoredConnectionOfEngine,
} from "@/lib/provider-install/engines-answer-types";
import { searchEngines } from "@/lib/catalog/engine-search";
import type { SeedSource } from "@/lib/seed/seed-engines";

/** What was ticked or unticked and is not saved, by package. */
export type Ticks = Readonly<Record<string, boolean>>;

/** Whether the newest version can be read. Where it cannot nobody can say what is chosen, and the page draws no tick. */
export const isReadable = ({ access }: EnginesAnswer) => access.writable || access.reason !== "choice-unreadable";

/** Whether `row` is ticked before anybody touched it: as saved, as proposed before the first save, or as it runs. */
function isTickedAtFirst({ access, saved }: EnginesAnswer, row: EngineRow): boolean {
  if (!access.writable) return row.engines.some(({ inUse }) => inUse);
  if (saved === null) return row.proposed;
  // Without an entry a package of Studio came later and waits for a tick, and one of the operator's is in use.
  return row.saved ?? row.origin === "operator";
}

export const isTicked = (answer: EnginesAnswer, ticks: Ticks, row: EngineRow) =>
  ticks[row.package] ?? isTickedAtFirst(answer, row);

/** Whether `row` is in use in the newest version: every one before the first choice. */
export const isInSaved = (answer: EnginesAnswer, row: EngineRow) =>
  answer.saved === null || isTickedAtFirst({ ...answer, access: { writable: true } }, row);

const ids = (engines: readonly EngineOfRow[]) => engines.map(({ id }) => id);

/** The ticks as one save would leave them, in engines. */
export interface TickCounts {
  readonly total: number;
  readonly ticked: number;
  /** Against the newest version, without the refused ones, which no tick changes. */
  readonly change: EngineChange;
  /** Whether a ticked engine can be used. */
  readonly hasUsable: boolean;
}

export function countTicks(answer: EnginesAnswer, ticks: Ticks): TickCounts {
  const { rows } = answer;
  const isOn = (row: EngineRow) => isTicked(answer, ticks, row);
  return {
    total: engineTotal(rows),
    ticked: enginesWhere(rows, isOn).length,
    change: {
      comes: ids(enginesWhere(rows, (row) => canBeUsed(row) && isOn(row) && !isInSaved(answer, row))),
      goes: ids(enginesWhere(rows, (row) => canBeUsed(row) && !isOn(row) && isInSaved(answer, row))),
    },
    hasUsable: rows.some((row) => canBeUsed(row) && isOn(row)),
  };
}

/** Whether the ticks are something to save: the first choice whatever it changes, later a change, never without an engine. */
export function isSomethingToSave(answer: EnginesAnswer, ticks: Ticks): boolean {
  const { change, hasUsable } = countTicks(answer, ticks);
  return hasUsable && (answer.saved === null || change.comes.length + change.goes.length > 0);
}

/** The packages a save sends: those that are ticked and that a person can change. */
export function tickedPackages(answer: EnginesAnswer, ticks: Ticks): string[] {
  return answer.rows.filter((row) => canBeUsed(row) && isTicked(answer, ticks, row)).map((row) => row.package);
}

/** What a restart of this server changes, its engines against those of the newest version. */
export function changeAtRestart(answer: EnginesAnswer): EngineChange {
  const { rows } = answer;
  return {
    comes: ids(enginesWhere(rows, (row, { inUse }) => canBeUsed(row) && !inUse && isInSaved(answer, row))),
    goes: ids(enginesWhere(rows, (row, { inUse }) => inUse && !isInSaved(answer, row))),
  };
}

/** The copies whose engines in use are others than those of the newest version. */
export const waitingCopies = ({ copies }: EnginesAnswer): EngineCopy[] => copies.filter(({ waits }) => waits);

export type GroupKind = "proposed" | "others" | "in-use" | "not-in-use" | "in-use-later" | "not-in-use-later";

export interface RowGroup {
  readonly kind: GroupKind;
  readonly rows: readonly EngineRow[];
}

/**
 * The two groups of the rows, by the answer alone: a tick moves no row. An engine whose package was refused is not in
 * use, whatever was chosen.
 */
export function groupRows(answer: EnginesAnswer): RowGroup[] {
  const { access, saved, rows } = answer;
  const split = (first: GroupKind, second: GroupKind, isFirst: (row: EngineRow) => boolean): RowGroup[] => [
    { kind: first, rows: rows.filter(isFirst) },
    { kind: second, rows: rows.filter((row) => !isFirst(row)) },
  ];
  if (access.writable && saved === null) return split("proposed", "others", ({ proposed }) => proposed);
  const isFirst = access.writable
    ? (row: EngineRow) => canBeUsed(row) && isInSaved(answer, row)
    : (row: EngineRow) => row.engines.some(({ inUse }) => inUse);
  return access.writable && waitingCopies(answer).length > 0
    ? split("in-use-later", "not-in-use-later", isFirst)
    : split("in-use", "not-in-use", isFirst);
}

/** What a search finds: the packages by name, each with the compatible product that found it, if one did. */
export function searchRows(rows: readonly EngineRow[], query: string): ReadonlyMap<string, string | null> {
  const entries = rows.flatMap((row) =>
    row.engines.map(({ id, name, products }) => ({ value: id, label: name, products, package: row.package })),
  );
  const found = new Map<string, string | null>();
  for (const { engine, product } of searchEngines(entries, query)) {
    // Found by its own name one engine of a pair needs no product named.
    if (product === undefined || !found.has(engine.package)) found.set(engine.package, product ?? null);
  }
  return found;
}

/** How many connections need an engine of each kind, stored and seeded ones together. */
export function connectionCounts({ connections }: EnginesAnswer): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { engine } of [...connections.stored, ...connections.seeded]) {
    counts.set(engine, (counts.get(engine) ?? 0) + 1);
  }
  return counts;
}

/** The engines on this server that have a connection and are not in use, with how many. */
export function closedEngines(answer: EnginesAnswer): { readonly name: string; readonly count: number }[] {
  const counts = connectionCounts(answer);
  const closed = enginesWhere(answer.rows, (row, { inUse }) => canBeUsed(row) && !inUse);
  return closed.flatMap(({ id, name }) => {
    const count = counts.get(id);
    return count === undefined ? [] : [{ name, count }];
  });
}

/** The connections of one owner, or of the operator, as the confirmation lists them. */
export interface StoppedConnections {
  /** Null for the operator's. */
  readonly owner: string | null;
  readonly connections: readonly string[];
}

/**
 * The connections that open today and stop with `goes`, by owner. One of an engine that is not in use today stops
 * nothing, since it cannot be opened as it is.
 */
export function stoppedConnections(answer: EnginesAnswer, goes: readonly string[]): StoppedConnections[] {
  const stopping = new Map(
    enginesWhere(answer.rows, (_row, { id, inUse }) => inUse && goes.includes(id)).map(({ id, name }) => [id, name]),
  );
  const lineOf = ({ engine, name, id }: { engine: string; name: string | null; id: string | null }) =>
    `${name ?? id ?? "Without a name"} (${stopping.get(engine)})`;
  const byOwner = new Map<string, StoredConnectionOfEngine[]>();
  for (const connection of answer.connections.stored) {
    if (!stopping.has(connection.engine)) continue;
    byOwner.set(connection.owner, [...(byOwner.get(connection.owner) ?? []), connection]);
  }
  const seeded = answer.connections.seeded.filter(({ engine }) => stopping.has(engine));
  return [
    ...[...byOwner].map(([owner, connections]) => ({ owner, connections: connections.map(lineOf) })),
    ...(seeded.length === 0 ? [] : [{ owner: null, connections: seeded.map(lineOf) }]),
  ];
}

/** The lists of connections that could not be read. */
export interface UnreadLists {
  readonly owners: readonly string[];
  readonly sources: readonly SeedSource[];
}

export const unreadLists = ({ connections }: EnginesAnswer): UnreadLists => ({
  owners: connections.unreadable,
  sources: connections.unreadableSources,
});

/**
 * Whether a save that takes the engines `goes` out of use is asked about first: connections stop, or a list that could
 * not be read may hold some.
 */
export function needsConfirmation(answer: EnginesAnswer, goes: readonly string[]): boolean {
  const { owners, sources } = unreadLists(answer);
  const isUnknown = owners.length + sources.length > 0;
  return isUnknown
    ? enginesWhere(answer.rows, (_row, { id, inUse }) => inUse && goes.includes(id)).length > 0
    : stoppedConnections(answer, goes).length > 0;
}

/** What a person ticked over one version and did not save. */
export interface HeldTicks {
  readonly ticks: Ticks;
  /** The newest version when the first of them was made. */
  readonly version: number;
  /** What was ticked before it, by package. */
  readonly baseline: Ticks;
}

const ticksOf = (answer: EnginesAnswer, isOn: (row: EngineRow) => boolean): Ticks =>
  Object.fromEntries(answer.rows.filter(canBeUsed).map((row) => [row.package, isOn(row)]));

/** Every tick as it is drawn, by package. */
const shownTicks = (answer: EnginesAnswer, ticks: Ticks) => ticksOf(answer, (row) => isTicked(answer, ticks, row));

/** Every tick before anybody touched one, by package. */
const firstTicks = (answer: EnginesAnswer) => ticksOf(answer, (row) => isTickedAtFirst(answer, row));

/** `held` with every tick as it is drawn over `answer`: what Save was pressed for, whatever is proposed a moment later. */
export const drawnTicks = (answer: EnginesAnswer, held: HeldTicks | null): HeldTicks => ({
  ticks: shownTicks(answer, held?.ticks ?? {}),
  version: held?.version ?? answer.newest,
  baseline: held?.baseline ?? firstTicks(answer),
});

/** `ticks` held over `answer` from `version` on, or null where they change nothing of it. */
function heldOver(answer: EnginesAnswer, ticks: Ticks, version: number): HeldTicks | null {
  const baseline = firstTicks(answer);
  const changed = Object.entries(ticks).filter(([name, isOn]) => name in baseline && baseline[name] !== isOn);
  return changed.length === 0 ? null : { ticks: Object.fromEntries(changed), version, baseline };
}

/** `held` after `row` was ticked or unticked; a tick that is as it was before counts for nothing. */
export function withTick(
  answer: EnginesAnswer,
  held: HeldTicks | null,
  row: EngineRow,
  isOn: boolean,
): HeldTicks | null {
  return heldOver(answer, { ...held?.ticks, [row.package]: isOn }, held?.version ?? answer.newest);
}

/** What is left of the ticks once `after` is their save: those made while it ran. */
export const ticksAfterSave = (before: EnginesAnswer, ticks: Ticks, after: EnginesAnswer) =>
  heldOver(after, shownTicks(before, ticks), after.newest);

/**
 * `held` once `answer` was read. A newer version that changed no tick, such as an install, is the one they stand over
 * now. Over one that did they stay as they are drawn, under the version they were made over: `hasMoved` says so.
 */
export function ticksAfterRead(held: HeldTicks | null, answer: EnginesAnswer): HeldTicks | null {
  if (held === null || !answer.access.writable) return null;
  const isSameVersion = answer.newest === held.version;
  const isUnchanged = answer.rows.every(
    (row) => (held.baseline[row.package] ?? isTickedAtFirst(answer, row)) === isTickedAtFirst(answer, row),
  );
  if (isSameVersion || isUnchanged) return heldOver(answer, held.ticks, answer.newest);
  return heldOver(answer, { ...held.baseline, ...held.ticks }, held.version);
}

/** Whether somebody saved another choice after `held` was ticked. */
export const hasMoved = (held: HeldTicks | null, answer: EnginesAnswer) =>
  held !== null && held.version !== answer.newest;

/** What a change asks for: the packages to have in use, or the version to go back to. */
export type EnginesAsk = { readonly inUse: readonly string[] } | { readonly restore: number };

/** Whether the newest version of `answer` is what `ask` over the version `from` writes. */
export function isSavedAs(answer: EnginesAnswer, from: number, ask: EnginesAsk): boolean {
  const { newest, saved, rows, history } = answer;
  if (newest !== from + 1 || saved?.version !== newest) return false;
  if ("inUse" in ask) return rows.filter(canBeUsed).every((row) => row.saved === ask.inUse.includes(row.package));
  const [line] = history;
  return line !== undefined && !("unreadable" in line) && line.from === ask.restore;
}

/**
 * What going back to `version` changes, 0 being the time before the first, with every engine: against the newest
 * version, or against what runs where that cannot be read.
 */
export function changeOfGoingBack(answer: EnginesAnswer, version: number): EngineChange {
  if (version === 0) {
    const isOn = (row: EngineRow, { inUse }: EngineOfRow) => (isReadable(answer) ? isInSaved(answer, row) : inUse);
    return { comes: ids(enginesWhere(answer.rows, (row, engine) => canBeUsed(row) && !isOn(row, engine))), goes: [] };
  }
  const line = answer.history.find((candidate) => candidate.version === version);
  return line === undefined || "unreadable" in line ? { comes: [], goes: [] } : line.back;
}

/** Whether the page offers the way back to `version`: one that can be read and would change the engines in use. */
export function canGoBackTo(answer: EnginesAnswer, version: number): boolean {
  const { access, newest } = answer;
  if (version === newest) return false;
  const line = answer.history.find((candidate) => candidate.version === version);
  if (version !== 0 && (line === undefined || "unreadable" in line)) return false;
  // Nobody can say what an unreadable version has in use, so any way out of it is one.
  if (!access.writable) return access.reason === "choice-unreadable";
  const { comes, goes } = changeOfGoingBack(answer, version);
  return comes.length + goes.length > 0;
}
