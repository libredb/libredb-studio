/**
 * The published library's admission of the provider packages its build carries (docs/providers/CONTRACT.md, clause
 * C-106): the library's build places them in its dist as a bundled providers directory with its lock
 * (scripts/library-providers.ts), and its server entry, `@libredb/studio/providers`, admits that directory under Node
 * through the server's own boot admission and composition, then installs the server catalog they compose.
 *
 * `libraryAdmission(directory)` answers the providers entry's admission over the bundled providers directory
 * `directory`:
 * - `admitBundledProviders()` admits it once per instance and answers what it admitted and refused. It runs
 *   `bootAdmission` over the directory as a bundled one, with no operator directory and no module MCP tools, since the
 *   published package holds no agent module and the library's build already held the listed packages to the MCP set
 *   rule; throws `LibraryProvidersLockError` for a lock refused as a whole; and composes the catalog with
 *   `composeServerCatalog` and the register the admission answers, which holds each package's manifest grants. Only then, in one
 *   synchronous step, it begins the catalog's boot (`beginServerCatalogBoot`, which throws when a catalog is installed
 *   already, by another composition of the process, or a boot has begun or ended unfinished) and installs the catalog.
 *   So no reader of the process ever sees the library's boot pending, and a refused admission leaves the boot's state
 *   as it found it: the refusal is the instance's own answer, not the process's, and the readers of the enabled set and
 *   the other compositions keep answering from the bundled records. An install that throws after the boot began ends
 *   it unfinished and is thrown on, as the server's boot does. The first call's promise answers every later call, a
 *   rejection included.
 * - `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` are the provider factory's own
 *   (src/lib/db/factory.ts), but `createDatabaseProvider` and `getOrCreateProvider` for a package's engine, which answer
 *   the session-backed providers (./session-backed-provider). Each first reserves the directory against connection paths, as the server reserves its
 *   providers directories (`reserveBundledProvidersDirectory` in ./providers-dir), since no variable names it; the
 *   explicit admission reserves nothing, since it opens no connection. Each is called after the admission when no
 *   catalog is installed and the connection's type names no engine the bundled records serve, or `LIBREDB_ENABLED_PROVIDERS` names an id they serve no engine of,
 *   since only the catalog the admission installs knows a package's engine. Any other open of a bundled engine never
 *   admits, so a host that opens only bundled engines imports no package; it waits for an admission already in
 *   flight to settle, whatever its outcome, so the factory reads the enabled set against the catalog the admission leaves (one that names a package's engine
 *   is known only to that catalog), never mid-admission. After the admission a package's engine is served:
 *   `createDatabaseProvider` and `getOrCreateProvider` read the engine's record (`servedEngineRecord`, its refusals
 *   marked not-sent as the factory's build marks them) and answer a record that offers a legacy provider the factory's
 *   own provider, and a package's record a session-backed provider, an object of the same published shape:
 *   `createDatabaseProvider`'s over a session of its own, `getOrCreateProvider`'s over the factory's cached session of
 *   the connection (`cachedSessionBackedProvider`), which `removeProvider`, `clearProviderCache`,
 *   `getProviderCacheStats` and the idle sweep act on as on a legacy engine's cached provider; `withOneShotTunnel`
 *   serves any record.
 *
 * This module's own `admitBundledProviders`, `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel`,
 * which the providers entry exports (src/exports/providers.ts), are those of the instance over
 * `libraryProvidersDirectory`, the `providers/` beside the dist's anchor file (./library-providers-directory.cjs). The
 * library's admission composes no operator directory.
 *
 * A host that bundles the published package (webpack, Turbopack, a bundling server-side render) rewrites the anchor's
 * `__dirname` and the loader's `import()`, so the admission finds no directory, refused as `directory-missing`, or
 * cannot import a package, refused as `import-threw`; such a host leaves `@libredb/studio` external (Next.js
 * `serverExternalPackages`). The browser catalog lists what the build admitted (src/workspace/library-catalog.ts): a
 * package refused here, such as an install whose files no longer match its lock, is listed there and answered as
 * unavailable when opened.
 */
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { enabledProvidersListed } from "@/lib/db/enabled-providers";
import { buildPhase } from "@/lib/db/errors";
import {
  createDatabaseProvider as factoryCreateDatabaseProvider,
  getOrCreateProvider as factoryGetOrCreateProvider,
  withOneShotTunnel as factoryWithOneShotTunnel,
} from "@/lib/db/factory";
import {
  beginServerCatalogBoot,
  type EngineRecord,
  endServerCatalogBootUnfinished,
  installServerCatalog,
  offersLegacyProvider,
  servedEngineRecord,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type {
  DatabaseConnection,
  DatabaseProvider,
  EditorExecutionContext,
  ProviderExecutionContext,
  ProviderOptions,
} from "@/lib/db/types";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { bootAdmission, PROVIDER_IMPORT_DEADLINE_MS } from "./boot";
import { libraryProvidersDirectory } from "./library-providers-directory.cjs";
import type { LockRefusal } from "./provider-refusals";
import { reserveBundledProvidersDirectory } from "./providers-dir";
import { cachedSessionBackedProvider, sessionBackedProvider } from "./session-backed-provider";

/** The bundled providers directory's lock, refused as a whole: the library's build wrote it, so the install is broken. */
export class LibraryProvidersLockError extends Error {
  constructor(
    /** The lock's refusal, its rule and sentence among it. */
    readonly refusal: LockRefusal,
  ) {
    super(
      `${refusal.sentence}. The published library's bundled providers directory is written by its build: reinstall the package.`,
    );
    this.name = "LibraryProvidersLockError";
  }
}

/** What the library's admission admitted and refused, by package. */
export interface LibraryAdmissionSummary {
  readonly admitted: readonly {
    readonly name: string;
    readonly version: string;
    readonly engines: readonly string[];
  }[];
  readonly refused: readonly { readonly name: string; readonly version: string; readonly code: string }[];
}

/**
 * The providers entry's admission and the factory's entry points it guards, each with the factory's own signature
 * (src/lib/db/factory.ts); see the module's docblock.
 */
export interface LibraryAdmission {
  readonly admitBundledProviders: () => Promise<LibraryAdmissionSummary>;
  /**
   * The guard every open of the providers entry runs first: it reserves the directory, then admits or waits as the
   * module's docblock states for an open of `type`.
   */
  readonly admitFor: (type: unknown) => Promise<void>;
  readonly createDatabaseProvider: (
    connection: DatabaseConnection,
    options?: ProviderOptions,
    execution?: ProviderExecutionContext,
  ) => Promise<DatabaseProvider>;
  readonly getOrCreateProvider: (
    connection: DatabaseConnection,
    options?: ProviderOptions,
    execution?: EditorExecutionContext,
    wait?: OpenWait,
  ) => Promise<DatabaseProvider>;
  readonly withOneShotTunnel: <T>(
    connection: DatabaseConnection,
    run: (effective: DatabaseConnection) => Promise<T>,
  ) => Promise<T>;
}

/** Admits `directory` and installs the catalog it composes; see the module's docblock. */
async function admitAndInstall(directory: string): Promise<LibraryAdmissionSummary> {
  const answer = await bootAdmission(
    { bundled: directory, operator: null },
    PROVIDER_IMPORT_DEADLINE_MS,
    STUDIO_GRANT_REGISTER,
    [],
  );
  if (!answer.read) throw new LibraryProvidersLockError(answer.refusal);
  const catalog = composeServerCatalog(answer.admitted, answer.refused, answer.register);
  beginServerCatalogBoot();
  try {
    installServerCatalog(catalog);
  } catch (error) {
    endServerCatalogBootUnfinished();
    throw error;
  }
  return Object.freeze({
    admitted: Object.freeze(
      answer.admitted.map(({ name, version, manifest }) =>
        Object.freeze({ name, version, engines: Object.freeze(manifest.engines.map(({ id }) => id)) }),
      ),
    ),
    refused: Object.freeze(answer.refused.map(({ name, version, code }) => Object.freeze({ name, version, code }))),
  });
}

/**
 * The record of `connection`'s engine when a provider package serves it, or null for a record that offers a legacy
 * provider, which the factory's own entry points serve. The record is read as the factory reads it: a type that names
 * no engine, or an unavailable one, is refused by name, not-sent, since nothing was sent.
 */
async function packageEngineRecord(connection: DatabaseConnection): Promise<EngineRecord | null> {
  const engine = await buildPhase(async () => servedEngineRecord(connection.type));
  return offersLegacyProvider(engine, connection) ? null : engine;
}

/** The library's admission over the bundled providers directory `directory`; see the module's docblock. */
export function libraryAdmission(directory: string): LibraryAdmission {
  let admission: Promise<LibraryAdmissionSummary> | undefined;
  const admitBundledProviders = (): Promise<LibraryAdmissionSummary> => {
    admission ??= admitAndInstall(directory);
    return admission;
  };
  /**
   * Reserves `directory` against connection paths (`reserveBundledProvidersDirectory`), then admits before an open of
   * `type` when no catalog is installed and the bundled records serve no engine of it, or
   * `LIBREDB_ENABLED_PROVIDERS` lists an id they serve no engine of (`enabledProvidersListed`), whose open then answers
   * the admission's rejection; before any other open of a bundled engine, waits for an admission in flight to settle,
   * its outcome answered by the package opens and the explicit call, not this one.
   */
  const admitFor = async (type: unknown): Promise<void> => {
    reserveBundledProvidersDirectory(directory);
    if (serverCatalogInstalled()) return;
    const listed = enabledProvidersListed() ?? [];
    if (serverEngine(type).kind !== "served" || listed.some((id) => serverEngine(id).kind !== "served")) {
      await admitBundledProviders();
      return;
    }
    if (admission !== undefined) await Promise.allSettled([admission]);
  };
  return Object.freeze({
    admitBundledProviders,
    admitFor,
    createDatabaseProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution: ProviderExecutionContext = {},
    ): Promise<DatabaseProvider> => {
      await admitFor(connection.type);
      // The engine's record first: a record that offers a legacy provider is the factory's own; a package's is
      // session-backed.
      const engine = await packageEngineRecord(connection);
      if (engine === null) return await factoryCreateDatabaseProvider(connection, options, execution);
      return await sessionBackedProvider(connection, engine, execution);
    },
    getOrCreateProvider: async (
      connection: DatabaseConnection,
      options?: ProviderOptions,
      execution?: EditorExecutionContext,
      wait?: OpenWait,
    ): Promise<DatabaseProvider> => {
      await admitFor(connection.type);
      // The engine's record first: a record that offers a legacy provider is the factory's own; a package's is
      // session-backed over the factory's cached session.
      const engine = await packageEngineRecord(connection);
      if (engine === null) return await factoryGetOrCreateProvider(connection, options, execution, wait);
      return await cachedSessionBackedProvider(connection, engine, execution ?? {}, wait);
    },
    withOneShotTunnel: async <T>(
      connection: DatabaseConnection,
      run: (effective: DatabaseConnection) => Promise<T>,
    ): Promise<T> => {
      await admitFor(connection.type);
      return await factoryWithOneShotTunnel(connection, run);
    },
  });
}

/** The published library's admission over its bundled providers directory, the one the providers entry exports. */
const LIBRARY_ADMISSION = libraryAdmission(libraryProvidersDirectory);

/**
 * Admits the published library's bundled providers directory once and answers what it admitted and refused; the first
 * open of an engine the bundled records do not serve calls it too.
 *
 * @throws {LibraryProvidersLockError} When the directory's lock is refused as a whole.
 */
export const admitBundledProviders = LIBRARY_ADMISSION.admitBundledProviders;

/**
 * The provider factory's `createDatabaseProvider` for a legacy engine and the session-backed provider for a package's
 * engine, after the library's admission when the type asks for it.
 */
export const createDatabaseProvider = LIBRARY_ADMISSION.createDatabaseProvider;

/**
 * The provider factory's `getOrCreateProvider` for a legacy engine and the cached session-backed provider for a
 * package's engine, after the library's admission when the type asks for it.
 */
export const getOrCreateProvider = LIBRARY_ADMISSION.getOrCreateProvider;

/** The provider factory's `withOneShotTunnel`, after the library's admission when the type asks for it. */
export const withOneShotTunnel = LIBRARY_ADMISSION.withOneShotTunnel;
