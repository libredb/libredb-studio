/**
 * The answer of GET /api/admin/engines, which Admin, Engines draws (docs/PROVIDER_HOST.md, "Choosing the engines"), and
 * the reading it shares with a save (./engines-change.ts). Each read asks the store anew: two people can choose at once,
 * and another running copy of Studio reports there.
 *
 * A stored connection is answered by its owner, id, name and engine alone, which the store reads without opening a
 * sealed field, and one of the operator's or of discovery by id, name and engine.
 */
import { governanceEnabled } from "@/lib/governance/config";
import { logger } from "@/lib/logger";
import type { EngineChoice } from "@/lib/provider-host/engine-choice";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import type { seedEngines } from "@/lib/seed/seed-engines";
import { getStorageProviderType } from "@/lib/storage/provider-type";
import {
  ProviderSetRowError,
  type ProviderSetStore,
  type StoredConnectionEngines,
  type StoredReplica,
} from "@/lib/storage/types";
import { engineNames } from "./engine-counts";
import type { EngineConnections, EnginesAccess, EnginesAnswer, EngineRow, EngineVersion } from "./engines-answer-types";
import {
  type EngineNames,
  engineCopies,
  engineHistory,
  engineRows,
  enginesOf,
  enginesRunning,
  type HistoryFacts,
  type ReadVersion,
  readVersion,
} from "./engines-view";
import type { ScreenAnswer } from "./screen";

/** How many versions the page lists. */
const HISTORY_LINES = 20;

/** What the answers read; the route passes the server's (./engines-dependencies.ts), a test its stand-ins. */
export interface EnginesDependencies {
  /** The server store, null where each browser keeps its own data. */
  readonly store: () => Promise<ProviderSetStore | null>;
  /** What the start of this process decided. */
  readonly choice: () => EngineChoice;
  readonly packageStates: () => readonly ProviderPackageState[];
  /** Whether the start of this process installed packages and failed. */
  readonly installFailed: () => boolean;
  /** The engines this process serves, and those on this server that are not in use, by id. */
  readonly served: () => ReadonlyMap<string, EngineNames>;
  readonly unused: () => ReadonlyMap<string, EngineNames>;
  /** Not asked under governance, which reads no source of the operator. */
  readonly seeded: typeof seedEngines;
  /** The engines whose sample is listed. */
  readonly sampled: () => readonly string[];
  /** What a new container does to generated sign-in secrets here, or null. */
  readonly generatedSecrets: () => string | null;
  readonly now: () => Date;
  /** The name this process has in the store. */
  readonly replica: () => string;
}

/** A read of the store that failed, which is answered without the driver's text. */
export class EnginesStoreError extends Error {
  constructor(cause: unknown) {
    super("The server store did not answer", { cause });
    this.name = "EnginesStoreError";
  }
}

/** `read` of the store, its failure raised as an {@link EnginesStoreError}. */
export async function ofStore<Value>(read: () => Promise<Value>): Promise<Value> {
  try {
    return await read();
  } catch (error) {
    throw new EnginesStoreError(error);
  }
}

/** The 503 of a store that did not answer. What it did say goes to the log alone. */
export function storeUnavailable(route: string, failure: unknown, error: string, extra = {}): ScreenAnswer {
  logger.error("The server store did not answer for Admin, Engines", failure, { route });
  return { status: 503, body: { error, reason: "engines-store-unavailable", ...extra } };
}

/** The newest versions of the store, read at one time. */
export interface VersionsReading {
  readonly versions: readonly ReadVersion[];
  /** Whether the store holds no version below them. */
  readonly areAll: boolean;
}

/** Everything one answer is worked out from. */
export interface EnginesReading extends VersionsReading {
  readonly choice: EngineChoice;
  readonly packages: readonly ProviderPackageState[];
  readonly rows: readonly EngineRow[];
  readonly connections: EngineConnections;
}

async function readVersions(store: ProviderSetStore, count: number): Promise<VersionsReading> {
  const history = await store.readProviderSetHistory(count);
  return { versions: history.map(readVersion), areAll: history.length < count };
}

/** `read`, or as many more versions as it takes until they are `enough` or the store holds no more. */
export async function readFurther(
  store: ProviderSetStore,
  read: VersionsReading,
  isEnough: (read: VersionsReading) => boolean,
): Promise<VersionsReading> {
  if (read.areAll || isEnough(read)) return read;
  return readFurther(store, await ofStore(() => readVersions(store, read.versions.length * 4)), isEnough);
}

/**
 * The lines of the history. Most of what the install screen writes changes no engine, so versions are read until there
 * are as many lines as the page lists.
 */
async function historyLines(
  store: ProviderSetStore | null,
  { versions, areAll }: VersionsReading,
  facts: Omit<HistoryFacts, keyof VersionsReading>,
): Promise<EngineVersion[]> {
  const linesOf = (read: VersionsReading) => engineHistory({ ...facts, ...read });
  const read = { versions, areAll };
  const all = store === null ? read : await readFurther(store, read, (so) => linesOf(so).length >= HISTORY_LINES);
  return linesOf(all).slice(0, HISTORY_LINES);
}

const NO_VERSIONS: VersionsReading = { versions: [], areAll: true };
const NO_CONNECTIONS: StoredConnectionEngines = { connections: [], unreadable: [] };
const NO_SEEDS = { engines: [], unreadable: [] };

/** Reads the packages, the newest versions and the connections, and works out the rows of the page. */
export async function readEngines(store: ProviderSetStore | null, deps: EnginesDependencies): Promise<EnginesReading> {
  const [{ versions, areAll }, stored] = await ofStore(() =>
    store === null
      ? Promise.all([NO_VERSIONS, NO_CONNECTIONS])
      : Promise.all([readVersions(store, HISTORY_LINES + 1), store.listConnectionEngines()]),
  );
  const seeded = governanceEnabled() ? NO_SEEDS : await deps.seeded();
  const connections: EngineConnections = {
    stored: stored.connections.flatMap(({ owner, id, name, type }) =>
      type === null ? [] : [{ owner, id, name, engine: type }],
    ),
    unreadable: stored.unreadable.map(({ owner }) => owner),
    seeded: seeded.engines.map(({ id, name, type }) => ({ id, name, engine: type })),
    unreadableSources: seeded.unreadable,
  };
  const packages = deps.packageStates();
  const rows = engineRows({
    states: packages,
    served: deps.served(),
    unused: deps.unused(),
    choice: versions[0]?.content?.choice ?? null,
    connected: new Set([...connections.stored, ...connections.seeded].map(({ engine }) => engine)),
    sampled: new Set(deps.sampled()),
  });
  return { choice: deps.choice(), packages, versions, areAll, rows, connections };
}

/** Whether a choice can be saved now, and what keeps one from being saved. */
export function accessOf({ source }: EngineChoice, newest: ReadVersion | undefined): EnginesAccess {
  if (source === "variable") {
    const savesWithout = !governanceEnabled() && getStorageProviderType() !== "local";
    return { writable: false, reason: source, savesWithout };
  }
  if (source === "governance" || source === "browser-storage") return { writable: false, reason: source };
  return newest?.content === null ? { writable: false, reason: "choice-unreadable" } : { writable: true };
}

/** The versions `replicas` follow that are not among `versions`; one that cannot be read is left out. */
async function followedVersions(
  store: ProviderSetStore,
  replicas: readonly StoredReplica[],
  versions: readonly ReadVersion[],
): Promise<ReadVersion[]> {
  const known = new Set(versions.map(({ version }) => version));
  const asked = new Set(replicas.flatMap(({ runningVersion }) => runningVersion ?? []));
  const rows = await Promise.all(
    [...asked]
      .filter((version) => !known.has(version))
      .map((version) =>
        store.readProviderSetVersion(version).catch((error: unknown) => {
          if (error instanceof ProviderSetRowError) return null;
          throw error;
        }),
      ),
  );
  return rows.flatMap((row) => (row === null ? [] : readVersion({ version: row.version, row })));
}

/** The body of GET /api/admin/engines; an {@link EnginesStoreError} where the store does not answer. */
export async function enginesBody(deps: EnginesDependencies): Promise<EnginesAnswer> {
  const store = await ofStore(deps.store);
  const reading = await readEngines(store, deps);
  const { choice, packages, versions, rows, connections } = reading;
  const [newest] = versions;
  const access = accessOf(choice, newest);
  const isDecided = !access.writable && access.reason !== "choice-unreadable";
  const isListed = store !== null && !isDecided;
  const replicas = isListed ? await ofStore(() => store.listReplicas()) : [];
  const older = isListed ? await ofStore(() => followedVersions(store, replicas, versions)) : [];
  const history = await historyLines(store, reading, {
    packages,
    nameOf: engineNames(rows),
    running: enginesRunning(choice, packages),
  });
  const served = deps.served();
  const saved = newest?.content?.choice ? newest.row : null;
  return {
    access,
    running: { source: choice.source, version: "version" in choice ? choice.version : null },
    newest: newest?.version ?? 0,
    saved: saved && { version: saved.version, author: saved.author, createdAt: saved.createdAt },
    rows,
    absent: saved ? enginesOf(newest?.content?.choice ?? null, packages).absent : [],
    unknownNames: choice.source === "variable" ? choice.unknown : [],
    refusedNames: choice.source === "variable" ? choice.types.filter((id) => !served.has(id)) : [],
    connections,
    copies: isListed
      ? engineCopies({
          replicas,
          versions: [...versions, ...older],
          packages,
          own: { name: deps.replica(), choice, installFailed: deps.installFailed() },
          now: deps.now(),
        })
      : [],
    history,
    generatedSecrets: deps.generatedSecrets(),
  };
}

const ROUTE = "GET /api/admin/engines";

/** GET /api/admin/engines. */
export async function enginesAnswer(deps: EnginesDependencies): Promise<ScreenAnswer> {
  try {
    return { status: 200, body: await enginesBody(deps) };
  } catch (error) {
    if (!(error instanceof EnginesStoreError)) throw error;
    return storeUnavailable(ROUTE, error.cause, "The server store did not answer.");
  }
}
