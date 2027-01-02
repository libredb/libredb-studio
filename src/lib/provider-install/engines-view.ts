/**
 * What Admin, Engines shows of the packages on this server, the versions of the store and the running copies, and what a
 * save of it writes (docs/PROVIDER_HOST.md, "Choosing the engines"). Pure.
 *
 * The engines of a version are worked out over the packages of this server, as the start works them out
 * (`enginesOfEntries` in src/lib/provider-host/engine-choice.ts); a version without a choice has every engine in use.
 * What a restart or a way back changes leaves the refused packages out, whose engines nothing brings into use.
 * Everything is counted in engines, never in packages, and an engine two packages name is one.
 */
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { type EngineChoice, enginesOfEntries, inUse, type PackageOnServer } from "@/lib/provider-host/engine-choice";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import type { ProviderSetHistoryRow, ProviderSetVersion, StoredReplica } from "@/lib/storage/types";
import type { EngineCopy, EngineRow, EngineVersion } from "./engines-answer-types";
import { replicaFailure } from "./replica-report";
import { RECENT_REPLICA_MS } from "./restart-cost";
import type { EngineEntry, SetVersionContent } from "./set";
import { readStoredSet } from "./stored-set";

/** A version of the store as read: what it holds, or that it cannot be read. */
export type ReadVersion =
  | { readonly version: number; readonly row: ProviderSetVersion; readonly content: SetVersionContent }
  | { readonly version: number; readonly content: null };

/** `line` of the history, its document read strictly. */
export function readVersion(line: ProviderSetHistoryRow): ReadVersion {
  if ("unreadable" in line) return { version: line.version, content: null };
  const read = readStoredSet(line.row);
  return Array.isArray(read)
    ? { version: line.version, content: null }
    : { version: line.version, row: line.row, content: read.set };
}

/** What the newest of `versions` that can be read holds, null where none can. */
export const newestContent = (versions: readonly ReadVersion[]): SetVersionContent | null =>
  versions.find(({ content }) => content !== null)?.content ?? null;

/** The engines a version puts in use here, and the packages it puts in use that are not here. */
interface VersionEngines {
  readonly types: readonly string[];
  readonly absent: readonly string[];
}

/** The ids of every engine the packages name, each once. */
function everyEngine(packages: readonly PackageOnServer[]): string[] {
  return [...new Set(packages.flatMap(({ engines }) => engines))];
}

/** The engines `entries` put in use among `packages`; every engine where there is no choice. */
export function enginesOf(
  entries: readonly EngineEntry[] | null,
  packages: readonly PackageOnServer[],
): VersionEngines {
  return entries === null ? { types: everyEngine(packages), absent: [] } : enginesOfEntries(entries, packages);
}

const canBeUsed = ({ state }: ProviderPackageState) => state !== "refused";

/** The engines `choice` has in use, of the packages that can be used. */
export const enginesRunning = (choice: EngineChoice, packages: readonly ProviderPackageState[]): string[] =>
  everyEngine(packages.filter(canBeUsed)).filter((engine) => inUse(choice, engine));

/** Whether `a` and `b` hold the same ids. */
function areSame(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** What an engine is called and compatible with, in use or not. */
export interface EngineNames {
  readonly name: string;
  readonly products: readonly string[];
}

/** The facts the rows are drawn from. */
export interface RowFacts {
  readonly states: readonly ProviderPackageState[];
  /** The engines this process serves. */
  readonly served: ReadonlyMap<string, EngineNames>;
  /** The engines on this server that are not in use. */
  readonly unused: ReadonlyMap<string, EngineNames>;
  /** The newest version's choice, null where it holds none. */
  readonly choice: readonly EngineEntry[] | null;
  /** The engines of the connections this server knows. */
  readonly connected: ReadonlySet<string>;
  /** The engines whose sample is listed. */
  readonly sampled: ReadonlySet<string>;
}

/**
 * One row for each package name, by the display names of its engines. A package of the operator's directory with the name
 * of a bundled one is never served, so the bundled one's row stands for the name. An engine of a refused package has no
 * name here but its id, and is not in use, also where another package serves that id.
 */
export function engineRows({ states, served, unused, choice, connected, sampled }: RowFacts): EngineRow[] {
  const saved = new Map(choice?.map((entry) => [entry.package, entry.inUse]));
  const shipped = new Set(states.filter(({ directory }) => directory === "bundled").map(({ name }) => name));
  const rows = states
    .filter(({ directory, name }) => directory === "bundled" || !shipped.has(name))
    .map((pkg): EngineRow => {
      const isRefused = pkg.state === "refused";
      const engines = pkg.engines.map((id) => {
        const { name, products } = (isRefused ? undefined : (served.get(id) ?? unused.get(id))) ?? {
          name: id,
          products: [],
        };
        return { id, name, products, inUse: !isRefused && served.has(id) };
      });
      const isOperators = pkg.directory === "operator";
      const samples = pkg.engines.some((id) => sampled.has(id));
      return {
        package: pkg.name,
        engines,
        origin: isOperators ? "operator" : "studio",
        state: pkg.state,
        saved: saved.get(pkg.name) ?? null,
        proposed: isOperators || samples || pkg.engines.some((id) => connected.has(id)),
        samples,
      };
    });
  // The picker's order of names; its two places for engines are not told apart here.
  const location = "external" as const;
  return inPickerOrder(
    rows.map((row) => ({
      id: row.package,
      client: { displayName: row.engines.map(({ name }) => name).join(", "), location },
      row,
    })),
  ).map(({ row }) => row);
}

/** What the copies are compared with and read from. */
export interface CopyFacts {
  readonly replicas: readonly StoredReplica[];
  /** The versions read, newest first. */
  readonly versions: readonly ReadVersion[];
  readonly packages: readonly ProviderPackageState[];
  /** This process: its name in the store, what it decided at start and whether its boot install failed. */
  readonly own: { readonly name: string; readonly choice: EngineChoice; readonly installFailed: boolean };
  readonly now: Date;
}

const STORE_RULE = "install-store-unreadable";
/** The rules of a version that was read and refused: the strict reader's, and the row's own. */
const CHOICE_RULE = /^(?:set-|install-scope$)/;

/** What kept `replica` from the newest version when it started, as its row says. */
function problemOf(replica: StoredReplica): { problem: EngineCopy["problem"]; failedDigest: string | null } {
  const failure = replicaFailure(replica);
  if (failure === null) return { problem: null, failedDigest: null };
  const has = (isRule: (rule: string) => boolean) => failure.refusals.some(({ rule }) => isRule(rule));
  const problem = has((rule) => rule === STORE_RULE)
    ? "store"
    : has((rule) => CHOICE_RULE.test(rule))
      ? "choice"
      : "install";
  return { problem, failedDigest: failure.failedDigest };
}

/** What kept this process from the newest version when it started. */
function ownProblem({ source }: EngineChoice, installFailed: boolean): EngineCopy["problem"] {
  if (source === "store-unreadable") return "store";
  if (source === "choice-unreadable") return "choice";
  return installFailed ? "install" : null;
}

/**
 * The running copies: each seen in the last ten minutes and not stopped, this process always among them. A copy follows
 * the version of its digest, or, where an install failed over a choice, the version that failed, since the choice
 * applies all the same. Of this process the engines are known from its start. A newest version that cannot be read is
 * no version a copy can wait for.
 */
export function engineCopies({ replicas, versions, packages, own, now }: CopyFacts): EngineCopy[] {
  const [newest] = versions;
  const usable = packages.filter(canBeUsed);
  const wanted =
    newest === undefined ? everyEngine(usable) : newest.content && enginesOf(newest.content.choice, usable).types;
  const isOther = (types: readonly string[]) => wanted !== null && !areSame(types, wanted);
  const copies = replicas
    .filter(({ state, seenAt }) => state !== "stopped" && now.getTime() - Date.parse(seenAt) <= RECENT_REPLICA_MS)
    .filter(({ replica }) => replica !== own.name)
    .map((replica): EngineCopy => {
      const { problem, failedDigest } = problemOf(replica);
      const digest = replica.runningDigest ?? failedDigest;
      const followed = versions.find((line) => line.content !== null && line.row.digest === digest);
      const { types } = enginesOf(followed?.content?.choice ?? null, usable);
      const version = replica.runningVersion ?? (followed?.content?.choice ? followed.version : null);
      // What a version this server cannot read has in use is not known, only that it is another one.
      const isUnknown = followed === undefined && version !== null;
      const waits = isUnknown ? wanted !== null && version !== newest?.version : isOther(types);
      return { name: replica.replica, version, waits, problem, seenAt: replica.seenAt };
    });
  const { choice, installFailed } = own;
  const mine: EngineCopy = {
    name: own.name,
    version: choice.source === "stored" ? choice.version : null,
    waits: isOther(enginesRunning(choice, packages)),
    problem: ownProblem(choice, installFailed),
    seenAt: now.toISOString(),
  };
  return [...copies, mine].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The subject a way back is stored with. */
export function backSubject(version: number): string {
  return version === 0 ? "from before version 1" : `from version ${version}`;
}

/** The version the subject of a `choose` row went back to, or null. */
function wentBackTo({ action, subject }: ProviderSetVersion): number | null {
  if (action !== "choose") return null;
  if (subject === backSubject(0)) return 0;
  const version = /^from version ([1-9]\d*)$/.exec(subject)?.[1];
  return version === undefined ? null : Number(version);
}

/** What the history is drawn from. */
export interface HistoryFacts {
  /** The newest versions. */
  readonly versions: readonly ReadVersion[];
  /** Whether no version is below them; otherwise the last of them is no line and only compared with. */
  readonly areAll: boolean;
  readonly packages: readonly ProviderPackageState[];
  readonly nameOf: (engine: string) => string;
  /** The engines this process has in use, which a way back is compared with where the newest version cannot be read. */
  readonly running: readonly string[];
}

/**
 * The lines of the history, newest first. Each is compared with the version below it, and the first version with every
 * engine; over a version that cannot be read nothing was added or removed that anybody can say. A package that is not
 * here is named only between two choices, since without one it was in use as every other. A version the install screen
 * wrote is a line only where the engines in use changed.
 */
export function engineHistory({ versions, areAll, packages, nameOf, running }: HistoryFacts): EngineVersion[] {
  const [newest] = versions;
  const usable = packages.filter(canBeUsed);
  const base = newestContent(versions);
  const now = newest?.content ? enginesOf(newest.content.choice, usable).types : running;
  return versions.slice(0, areAll ? undefined : -1).flatMap((line, index): EngineVersion[] => {
    if (line.content === null) return [{ version: line.version, unreadable: true }];
    const { row, content, version } = line;
    const below = versions[index + 1];
    const mine = enginesOf(content.choice, packages);
    const before =
      below === undefined ? enginesOf(null, packages) : below.content && enginesOf(below.content.choice, packages);
    const areChoices = content.choice !== null && (below?.content?.choice ?? null) !== null;
    const beyond = (a: VersionEngines, b: VersionEngines) => [
      ...a.types.filter((id) => !b.types.includes(id)).map(nameOf),
      ...(areChoices ? a.absent.filter((name) => !b.absent.includes(name)) : []),
    ];
    const added = before === null ? [] : beyond(mine, before);
    const removed = before === null ? [] : beyond(before, mine);
    const isChoice = row.action === "choose" || row.action === "begin";
    if (!isChoice && added.length + removed.length === 0) return [];
    const back = enginesOf(wayBack(version, content, base, packages).choice, usable).types;
    return [
      {
        version,
        action: row.action,
        author: row.author,
        createdAt: row.createdAt,
        engines: mine.types.length,
        added,
        removed,
        from: wentBackTo(row),
        back: {
          comes: back.filter((id) => !now.includes(id)),
          goes: now.filter((id) => !back.includes(id)),
        },
      },
    ];
  });
}

/** What a version that holds a choice is written from. */
export type ChoiceContent = SetVersionContent & { readonly choice: readonly EngineEntry[] };

/**
 * `entries` with the packages and the catalog of `base`, the version they are written over. What `base` installs without
 * saying whether it is used is in use, as it was.
 */
function choiceOver(base: SetVersionContent | null, entries: ReadonlyMap<string, boolean>): ChoiceContent {
  const packages = base?.packages ?? [];
  const all = new Map([...packages.map(({ name }) => [name, true] as const), ...entries]);
  return {
    catalog: packages.length === 0 ? null : (base?.catalog ?? null),
    packages,
    choice: [...all].map(([name, inUse]) => ({ package: name, inUse })),
  };
}

const entriesOf = (content: SetVersionContent | null) =>
  new Map(content?.choice?.map((entry) => [entry.package, entry.inUse]));

/**
 * What a save writes over `newest`: an entry for each row, ticked or not, and the entries of packages that are not on
 * this server as they are. The row of a refused package is nobody's to change: it keeps the entry it has, and gets what
 * the page proposes for it where it has none.
 */
export function savedChoice(
  ticked: ReadonlySet<string>,
  rows: readonly EngineRow[],
  newest: SetVersionContent | null,
): ChoiceContent {
  const entries = entriesOf(newest);
  for (const row of rows) {
    entries.set(row.package, row.state === "refused" ? (row.saved ?? row.proposed) : ticked.has(row.package));
  }
  return choiceOver(newest, entries);
}

/**
 * What adding `name` writes over `newest`, a version with a choice: its entries as they are, and `name` in use. A package
 * the choice does not name keeps having no entry.
 */
export const addedChoice = (name: string, newest: SetVersionContent): ChoiceContent =>
  choiceOver(newest, entriesOf(newest).set(name, true));

/**
 * What going back to `version` writes, 0 for the time before the first. A version with a choice brings its entries, and a
 * package it does not name keeps its newest one. Any other brings every package on the server into use. The packages to
 * install stay those of `newest`, what the newest version that can be read holds (`newestContent`); where none can, null,
 * they are those of the version gone back to.
 */
export function wayBack(
  version: number,
  content: SetVersionContent | null,
  newest: SetVersionContent | null,
  packages: readonly PackageOnServer[],
): ChoiceContent {
  const entries = entriesOf(newest);
  const brought = content?.choice ? entriesOf(content) : new Map(packages.map(({ name }) => [name, true] as const));
  for (const [name, inUse] of brought) entries.set(name, inUse);
  return choiceOver(newest ?? (version === 0 ? null : content), entries);
}
