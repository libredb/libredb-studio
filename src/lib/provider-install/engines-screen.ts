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
import type { EngineConnections, EnginesAccess, EnginesAnswer, EngineRow } from "./engines-answer-types";
import {
  type EngineNames,
  engineCopies,
  engineHistory,
  engineRows,
  enginesOf,
  everyEngine,
  HISTORY_LINES,
  type ReadVersion,
  readVersion,
} from "./engines-view";
import type { ScreenAnswer } from "./screen";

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

/** Everything one answer is worked out from, read at one time. */
export interface EnginesReading {
  readonly choice: EngineChoice;
  readonly packages: readonly ProviderPackageState[];
  /** The newest versions, one more than the history shows. */
  readonly versions: readonly ReadVersion[];
  readonly rows: readonly EngineRow[];
  readonly connections: EngineConnections;
}

const NO_CONNECTIONS: StoredConnectionEngines = { connections: [], unreadable: [] };
const NO_SEEDS = { engines: [], unreadable: [] };

/** Reads the packages, the newest versions and the connections, and works out the rows of the page. */
export async function readEngines(store: ProviderSetStore | null, deps: EnginesDependencies): Promise<EnginesReading> {
  const [history, stored] = await ofStore(() =>
    store === null
      ? Promise.all([[], NO_CONNECTIONS])
      : Promise.all([store.readProviderSetHistory(HISTORY_LINES + 1), store.listConnectionEngines()]),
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
  const versions = history.map(readVersion);
  const packages = deps.packageStates();
  const rows = engineRows({
    states: packages,
    served: deps.served(),
    unused: deps.unused(),
    choice: versions[0]?.content?.choice ?? null,
    connected: new Set([...connections.stored, ...connections.seeded].map(({ engine }) => engine)),
    sampled: new Set(deps.sampled()),
  });
  return { choice: deps.choice(), packages, versions, rows, connections };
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
  const { choice, packages, versions, rows, connections } = await readEngines(store, deps);
  const [newest] = versions;
  const access = accessOf(choice, newest);
  const isDecided = !access.writable && access.reason !== "choice-unreadable";
  const isListed = store !== null && !isDecided;
  const replicas = isListed ? await ofStore(() => store.listReplicas()) : [];
  const older = isListed ? await ofStore(() => followedVersions(store, replicas, versions)) : [];
  const names = new Map(rows.flatMap(({ engines }) => engines.map(({ id, name }) => [id, name] as const)));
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
    history: engineHistory({
      versions,
      packages,
      nameOf: (id) => names.get(id) ?? id,
      running: "types" in choice ? choice.types : everyEngine(packages),
    }),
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
