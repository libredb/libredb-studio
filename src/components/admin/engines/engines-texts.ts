/**
 * Every sentence of Admin, Engines that counts or lists, written so that it is right for none, one and many. Each is in
 * the words of a person who runs the server: an engine is in use or not, comes into use or goes out of use.
 */
import { canBeUsed, engineNames, enginesInUse, engineTotal, enginesWhere } from "@/lib/provider-install/engine-counts";
import type {
  EngineChange,
  EngineCopy,
  EngineOfRow,
  EngineRow,
  EnginesAnswer,
  EngineVersion,
} from "@/lib/provider-install/engines-answer-types";
import type { SeedSource } from "@/lib/seed/seed-engines";
import {
  changeAtRestart,
  closedEngines,
  connectionCounts,
  type GroupKind,
  type TickCounts,
  type UnreadLists,
  unreadLists,
  waitingCopies,
} from "./engines-model";

/** How many names a sentence lists before it counts. */
const NAMES_LISTED = 5;

const engines = (count: number) => `${count} ${count === 1 ? "engine" : "engines"}`;
export const connectionsText = (count: number) => `${count} ${count === 1 ? "connection" : "connections"}`;

/** `names` one after the other, and how many more there are. */
function listed(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_LISTED).join(", ");
  const more = names.length - NAMES_LISTED;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

/** The same as a sentence says them: "a, b and c". */
export function joined(names: readonly string[]): string {
  const more = names.length - NAMES_LISTED;
  return new Intl.ListFormat("en-GB").format(more > 0 ? [...names.slice(0, NAMES_LISTED), `${more} more`] : [...names]);
}

/** "1 of 95 engines is in use." */
function inUseSentence({ rows }: EnginesAnswer): string {
  const used = enginesInUse(rows);
  return `${used} of ${engines(engineTotal(rows))} ${used === 1 ? "is" : "are"} in use.`;
}

const hasConnections = ({ connections }: EnginesAnswer) => connections.stored.length + connections.seeded.length > 0;
const hasUnread = ({ connections }: EnginesAnswer) =>
  connections.unreadable.length + connections.unreadableSources.length > 0;

/** The line under the heading. */
export function headingText(answer: EnginesAnswer): string {
  const { rows, saved, access } = answer;
  const now = enginesInUse(rows) === engineTotal(rows) ? "Every engine is in use." : inUseSentence(answer);
  if (!access.writable) return now;
  if (saved !== null) return `${inUseSentence(answer)} A change applies when Studio restarts.`;
  if (!rows.some(({ proposed }) => proposed) && !hasConnections(answer) && !hasUnread(answer)) {
    return `${now} There is no connection on this server yet: tick the engines you need and save.`;
  }
  return `${now} Tick the ones you need and save: after the next restart Studio starts faster and offers only these.`;
}

export const GROUP_TITLES: Readonly<Record<GroupKind, string>> = {
  proposed: "Ticked for you",
  others: "Every other engine",
  "in-use": "In use",
  "not-in-use": "Not in use",
  "in-use-later": "In use after the restart",
  "not-in-use-later": "Not in use after the restart",
};

/** Why the first group is ticked before anybody chose: what it was worked out from, and what it cannot know. */
export function proposalText(answer: EnginesAnswer): string {
  const { rows } = answer;
  const counts = connectionCounts(answer);
  const isConnected = rows.some(({ engines: held }) => held.some(({ id }) => counts.has(id)));
  const others = [
    ...(rows.some(({ samples }) => samples) ? ["the samples"] : []),
    ...(rows.some(({ origin }) => origin === "operator") ? ["the packages Studio does not ship"] : []),
  ];
  const sources = isConnected ? ["the connections on this server", ...others] : others;
  const first =
    hasConnections(answer) || hasUnread(answer)
      ? `The engines of ${joined(sources.map((source, index) => (index === 0 ? source : `of ${source}`)))}.`
      : `There is no connection on this server yet, so only the engines of ${joined(others.map((source, index) => (index === 0 ? source : `of ${source}`)))} are ticked.`;
  return `${first} ${BROWSERS_NOT_COUNTED}`;
}

export const BROWSERS_NOT_COUNTED = "Connections kept in a browser are not counted.";

/** What a server that nobody chose for says on the other sections of Admin, or null where there is nothing to say. */
export function noticeText(answer: EnginesAnswer): string | null {
  const { access, running, saved, rows } = answer;
  if (running.source !== "none" || !access.writable || saved !== null) return null;
  const only = "Every engine is in use on this server. You can keep only the ones you need";
  const count = enginesWhere(rows, ({ proposed }) => proposed).length;
  if (!hasConnections(answer) || count === 0) return `${only}.`;
  const sources = rows.some(({ samples }) => samples) ? "connections and samples" : "connections";
  return `${only}: ${count} ${count === 1 ? "is" : "are"} proposed from its ${sources}.`;
}

const SOURCES: Readonly<Record<SeedSource, string>> = {
  seeds: "The operator's connections",
  "caprover-discovery": "The connections found by CapRover discovery",
  "kubernetes-discovery": "The connections found by Kubernetes discovery",
};

/** A sentence for the owners whose list could not be read, and one for each source. */
export function unreadTexts({ owners, sources }: UnreadLists): string[] {
  return [
    ...(owners.length === 0 ? [] : [`The connections of ${joined(owners)} could not be read.`]),
    ...sources.map((source) => `${SOURCES[source]} could not be read.`),
  ];
}

/** The same with what it leaves open on the page, which proposes engines by them before the first choice and counts them later. */
export function missingTexts(answer: EnginesAnswer): string[] {
  const effect = answer.saved === null ? "their engines may be missing here" : "they are not counted here";
  return unreadTexts(unreadLists(answer)).map((text) => `${text.slice(0, -1)}, so ${effect}.`);
}

const comesText = (count: number) => `${count} ${count === 1 ? "comes" : "come"} into use`;
const goesText = (count: number) => `${count} ${count === 1 ? "goes" : "go"} out of use`;

/** What the bar says of the ticks. `isFirst` is a save before which nobody chose. */
export function barText({ total, ticked, change: { comes, goes }, hasUsable }: TickCounts, isFirst: boolean): string {
  if (!hasUsable) return "Tick at least one engine.";
  const changes = [
    ...(comes.length > 0 ? [comesText(comes.length)] : []),
    ...(goes.length > 0 ? [goesText(goes.length)] : []),
  ];
  if (changes.length > 0) return `${ticked} of ${engines(total)} ticked. ${changes.join(", ")}.`;
  return isFirst ? `${ticked} of ${engines(total)} ticked. None goes out of use.` : "No change.";
}

/** "Comes into use: A. Goes out of use: B, C.", counted above five on a side, or nothing where nothing changes. */
export function changeText({ comes, goes }: EngineChange, nameOf: (engine: string) => string): string {
  const side = (label: string, verb: readonly [string, string], changed: readonly string[]) => {
    if (changed.length === 0) return [];
    if (changed.length > NAMES_LISTED) return [`${engines(changed.length)} ${verb[1]}.`];
    return [`${label}: ${changed.map(nameOf).join(", ")}.`];
  };
  return [
    ...side("Comes into use", ["comes into use", "come into use"], comes),
    ...side("Goes out of use", ["goes out of use", "go out of use"], goes),
  ].join(" ");
}

const runningText = ({ version }: EngineCopy) =>
  version === null ? "every engine is in use" : `version ${version} is in use`;

/** That the newest version is saved and which copies use it. Nothing waits where every copy has its engines in use. */
export function savedText(answer: EnginesAnswer): string {
  const { newest, copies } = answer;
  const waiting = waitingCopies(answer);
  const [own] = waiting;
  const saved = `Version ${newest} is saved.`;
  if (own === undefined) return `${saved} Nothing changes at the next restart.`;
  if (copies.length === 1) return `${saved} Restart Studio to apply it; until then ${runningText(own)}.`;
  const using = copies.length - waiting.length;
  return using === 0
    ? `${saved} It applies to each running copy of Studio when that copy restarts; none of ${copies.length} uses it yet.`
    : `${saved} ${using} of ${copies.length} running copies of Studio ${using === 1 ? "uses" : "use"} it.`;
}

const SECONDS = [
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
] as const;

/** "Seen 20 seconds ago." The newest report is the clock, since this server's own copy reports at the answer. */
function seenText({ seenAt }: EngineCopy, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(seenAt)) / 1000));
  const [unit, length] = SECONDS.find(([, size]) => seconds >= size) ?? ["second", 1];
  const count = Math.floor(seconds / length);
  return count === 0 ? "Seen just now." : `Seen ${count} ${unit}${count === 1 ? "" : "s"} ago.`;
}

/** One line for each copy that waits, five at most, where there are several copies. */
export function copyTexts(answer: EnginesAnswer): string[] {
  const { copies } = answer;
  if (copies.length === 1) return [];
  const waiting = waitingCopies(answer);
  const now = Math.max(...copies.map(({ seenAt }) => Date.parse(seenAt)));
  const lines = waiting.slice(0, NAMES_LISTED).map((copy) => {
    const { name, version, problem } = copy;
    if (problem === "store" || problem === "choice") {
      return `${name} could not read the saved choice when it started and has every engine in use until it restarts.`;
    }
    const uses = version === null ? "has every engine in use" : `uses version ${version}`;
    return `${name} ${uses} until it restarts. ${seenText(copy, now)}`;
  });
  const more = waiting.length - NAMES_LISTED;
  return more > 0 ? [...lines, `and ${more} more`] : lines;
}

/** What waits for a restart, a line each, or none. */
export function waitingTexts(answer: EnginesAnswer): string[] {
  if (waitingCopies(answer).length === 0) return [];
  const { running, copies, rows, generatedSecrets } = answer;
  const isUnread = copies.length === 1 && running.source === "store-unreadable";
  const first = isUnread
    ? "The saved choice could not be read when this server started, because its store did not answer for 35 seconds. Every engine is in use until Studio restarts."
    : savedText(answer);
  const change = changeText(changeAtRestart(answer), engineNames(rows));
  return [
    first,
    ...(change === "" ? [] : [change]),
    ...copyTexts(answer),
    ...(generatedSecrets === null ? [] : [generatedSecrets]),
  ];
}

/** A line about the engines in use and how it reads: as something to correct, or as a server nobody can use. */
export interface TonedText {
  readonly tone: "warning" | "danger";
  readonly text: string;
}

/**
 * What is wrong with the list of `LIBREDB_ENABLED_PROVIDERS`: entries no package of this server names, and named engines
 * whose package was refused. Where no engine is left that can be opened, the one line that says so.
 */
export function variableTexts(answer: EnginesAnswer): TonedText[] {
  const { access, rows, unknownNames, refusedNames } = answer;
  if (access.writable || access.reason !== "variable") return [];
  const used = enginesInUse(rows);
  const entries = unknownNames.join(", ");
  const refused = refusedNames.join(", ");
  if (used === 0) {
    if (refused !== "") {
      const absent = entries === "" ? "" : ` Not on this server: ${entries}.`;
      const text = `LIBREDB_ENABLED_PROVIDERS names no engine that can be opened. Refused at start: ${refused}.${absent}`;
      return [{ tone: "danger", text }];
    }
    const text =
      entries === ""
        ? "LIBREDB_ENABLED_PROVIDERS is set and names no engine, so no connection can be opened. Correct it or unset it, and restart Studio."
        : `LIBREDB_ENABLED_PROVIDERS names no engine this server has (${entries}), so no connection can be opened. Correct it and restart Studio.`;
    return [{ tone: "danger", text }];
  }
  const named = unknownNames.length === 1 ? "an engine" : "engines";
  const others = used === 1 ? "The other one is in use." : `The other ${used} are in use.`;
  return [
    ...(entries === ""
      ? []
      : [`LIBREDB_ENABLED_PROVIDERS names ${named} this server does not have: ${entries}. ${others}`]),
    ...(refused === "" ? [] : [`Refused at start: ${refused}.`]),
  ].map((text) => ({ tone: "warning", text }));
}

/** What is worth knowing and asks for nothing: engines a later Studio brought, connections without one, packages gone. */
export function neutralTexts(answer: EnginesAnswer): string[] {
  const { access, saved, rows, absent } = answer;
  const isNew = (row: EngineRow) => saved !== null && access.writable && isNewRow(row);
  const arrived = rows
    .filter((row) => isNew(row) && row.engines.every(({ inUse }) => !inUse))
    .flatMap((row) => row.engines.map(({ name }) => name));
  const closed = closedEngines(answer);
  const count = closed.reduce((sum, engine) => sum + engine.count, 0);
  const texts: string[] = [];
  if (arrived.length > NAMES_LISTED) {
    texts.push(`${engines(arrived.length)} came with this version of Studio and are not in use.`);
  } else if (arrived.length > 0) {
    texts.push(`Came with this version of Studio and not in use: ${arrived.join(", ")}.`);
  }
  if (count > 0) {
    const why = count === 1 ? "its engine is" : closed.length === 1 ? "their engine is" : "their engines are";
    const names = listed(closed.map((engine) => `${engine.name} (${engine.count})`));
    texts.push(`${connectionsText(count)} cannot be opened, because ${why} not in use: ${names}.`);
  }
  if (absent.length > 0) texts.push(`In the saved choice and not on this server: ${listed(absent)}.`);
  return texts;
}

/** Whether a package came with a later Studio than the saved choice, which says nothing of it. */
const isNewRow = (row: EngineRow) => row.saved === null && row.origin === "studio" && canBeUsed(row);

/** The engines of `row` whose connections stand beside it: one that a refused package names too is at the other. */
function countedAt(row: EngineRow, rows: readonly EngineRow[]): readonly EngineOfRow[] {
  if (canBeUsed(row)) return row.engines;
  const usable = new Set(rows.filter(canBeUsed).flatMap(({ engines: held }) => held.map(({ id }) => id)));
  return row.engines.filter(({ id }) => !usable.has(id));
}

/** What stands beside the names of a row, in the order a person asks: who needs it, what it is, why it cannot be used. */
export function rowTexts(answer: EnginesAnswer, row: EngineRow, counts: ReadonlyMap<string, number>): string[] {
  const needed = new Set(countedAt(row, answer.rows).map(({ id }) => id));
  const count = [...needed].reduce((sum, id) => sum + (counts.get(id) ?? 0), 0);
  const isPartly = row.engines.some(({ inUse }) => inUse);
  return [
    ...(count > 0 ? [connectionsText(count)] : row.samples && needed.size > 0 ? ["sample"] : []),
    ...(answer.saved !== null && isNewRow(row) ? ["new"] : []),
    ...(row.origin === "operator" ? ["not shipped with Studio"] : []),
    ...(canBeUsed(row) ? [] : ["cannot be used, see Provider packages below"]),
    ...(isPartly ? row.engines.filter(({ inUse }) => !inUse).map(({ name }) => `${name} is not in use`) : []),
  ];
}

/** How many engines are shown: all, or those a search found. */
export function shownText(rows: readonly EngineRow[], found: readonly EngineRow[], isSearch: boolean): string {
  const total = engines(engineTotal(rows));
  return isSearch ? `${engineTotal(found)} of ${total}` : total;
}

/** The title of the confirmation for `count` connections, 0 where a list that could not be read may hold some. */
export const stopTitle = (count: number) =>
  count === 0
    ? "Some connections may stop opening"
    : `${connectionsText(count)} ${count === 1 ? "stops" : "stop"} opening`;

/** What becomes of them. */
export function stopText(count: number): string {
  if (count === 0) {
    return "A connection of an engine that goes out of use no longer opens after the next restart. It stays saved, and opens again when its engine is back in use.";
  }
  return count === 1
    ? "After the next restart it no longer opens. It stays saved, and opens again when its engine is back in use."
    : "After the next restart they no longer open. They stay saved, and open again when their engine is back in use.";
}

type ReadableVersion = Exclude<EngineVersion, { readonly unreadable: true }>;

/** What a version has in use: "7 engines. 8 added." */
export function versionText({ action, engines: count, added, removed, from }: ReadableVersion, total: number): string {
  const has = count === total ? "Every engine" : engines(count);
  if (action === "begin") return `${has}, the list a new server begins with.`;
  if (from !== null && from > 0) return `${has}, as in version ${from}.`;
  const side = (names: readonly string[], verb: string) => {
    if (names.length === 0) return [];
    return [names.length > NAMES_LISTED ? `${names.length} ${verb}.` : `${names.join(", ")} ${verb}.`];
  };
  return [`${has}.`, ...side(added, "added"), ...side(removed, "removed")].join(" ");
}
