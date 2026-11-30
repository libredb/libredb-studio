/**
 * The published library's admission (src/lib/provider-host/library-admission.ts): the providers entry's
 * `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` admit the library's bundled providers
 * directory once, through the server's own boot admission and composition, before they open an engine the bundled
 * records do not serve, and `admitBundledProviders` admits it on an explicit call; an open of a bundled engine never
 * admits, so a host that opens only bundled engines imports no package (the loader's registry stays empty). A legacy
 * engine's `createDatabaseProvider` and `getOrCreateProvider` answer the factory's own providers, and a package engine's
 * the session-backed ones (src/lib/provider-host/session-backed-provider.ts): a provider over a session of its own, and
 * a provider over the factory's cached session of the connection.
 *
 * This file runs under Bun, in one process: the loader's registry keeps every package the process admitted and the
 * server catalog's slot is the process's, so each case reads the state the case before it left, in order. The package
 * is the session fixture's (tests/helpers/package-session-fixture.ts), written into a scratch providers directory
 * under the system's temporary directory by its real path; no file mode or line ending is relied on. The packed
 * library's admission under Node, in both formats, is scripts/check-lib-load.mjs's admission step.
 */
import { afterAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { admitted } from "@libredb/provider-loader";
import { DatabaseConfigError, DatabaseError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { RESERVED_PROVIDERS_PATH } from "@/lib/db/provider-files";
import { clearProviderCache, getProviderCacheStats, removeProvider } from "@/lib/db/factory";
import {
  forgetServerCatalog,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { LibraryProvidersLockError, libraryAdmission } from "@/lib/provider-host/library-admission";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import type { DatabaseConnection } from "@/lib/types";
import { packageRow } from "../../../helpers/package-catalog";
import { type SessionPackage, sessionPackageFiles, setHooks } from "../../../helpers/package-session-fixture";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  UNMATCHED_DIGEST,
  writeArtifact,
  writeLock,
} from "../../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-library-admission-test-");

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  removeScratch(scratch);
});

/** A connection of type `type`; the planted engine's and an unknown type's are typed as a host's store gives them. */
function connection(type: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return { id: `library-${type}`, name: type, type, createdAt: new Date(0), ...extra } as DatabaseConnection;
}

/** Runs `run` with LIBREDB_ENABLED_PROVIDERS set to `value`, and restores the variable as it was once `run` settles. */
async function withEnabledProviders<T>(value: string, run: () => Promise<T>): Promise<T> {
  const before = process.env.LIBREDB_ENABLED_PROVIDERS;
  process.env.LIBREDB_ENABLED_PROVIDERS = value;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
    else process.env.LIBREDB_ENABLED_PROVIDERS = before;
  }
}

/** What `run` rejected with; fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("the call resolved");
}

describe("the published library's admission", () => {
  test("the library admits its bundled packages on the first open of one of their engines, and never before", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-opened", engine: "acmeopened" };
    const providers = path.join(scratch, "providers");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    const library = libraryAdmission(providers);
    const summary = {
      admitted: [{ name: "@acme/provider-opened", version: "1.0.0", engines: ["acmeopened"] }],
      refused: [],
    };

    // A bundled engine opens through the factory and admits nothing: no package is imported, no catalog installed.
    const duckdb = await library.createDatabaseProvider(connection("duckdb", { database: ":memory:" }));
    expect(duckdb.getCapabilities()).toBeDefined();
    expect(await library.withOneShotTunnel(connection("duckdb", { database: ":memory:" }), async () => "ran")).toBe(
      "ran",
    );
    expect(admitted()).toEqual([]);
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverEngine("acmeopened").kind).toBe("refused");

    // A type the bundled records do not serve admits the directory once, then is refused as the factory refuses it.
    expect(await rejection(() => library.createDatabaseProvider(connection("acmeunknown")))).toBeInstanceOf(
      UnknownProviderError,
    );
    expect(admitted().map(({ name }) => name)).toEqual(["@acme/provider-opened"]);
    expect(serverCatalogInstalled()).toBe(true);
    expect(serverEngine("acmeopened").kind).toBe("served");

    // The package's engine is served now: its provider is the session-backed one, built and not connected, and its
    // tunnel scope runs.
    const opened = await library.createDatabaseProvider(connection("acmeopened"));
    expect([opened.type, opened.isConnected()]).toEqual(["acmeopened" as never, false]);
    expect(await library.withOneShotTunnel(connection("acmeopened"), async () => "ran")).toBe("ran");
    // An explicit call admits nothing more and answers the same summary.
    expect(await library.admitBundledProviders()).toEqual(summary);
    expect(Object.isFrozen(await library.admitBundledProviders())).toBe(true);
    expect(admitted()).toHaveLength(1);
  });

  test("a library bundled providers lock refused as a whole is thrown by name, and leaves no boot begun or unfinished", async () => {
    forgetServerCatalog();
    const directory = path.join(scratch, "absent");
    const library = libraryAdmission(directory);
    const error = await rejection(() => library.createDatabaseProvider(connection("acmeabsent")));
    expect(error).toBeInstanceOf(LibraryProvidersLockError);
    const lockError = error as LibraryProvidersLockError;
    expect(lockError.name).toBe("LibraryProvidersLockError");
    expect(lockError.refusal.rule).toBe("directory-missing");
    expect(lockError.message).toBe(
      `${lockError.refusal.sentence}. The published library's bundled providers directory is written by its build: reinstall the package.`,
    );
    expect(lockError.message).toContain(directory);
    // The failure is the instance's own answer: the process's catalog boot is left as no boot had begun.
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
    // Every later call answers the same error, an explicit one included; a bundled engine still opens, with the enabled
    // set read from LIBREDB_ENABLED_PROVIDERS as in a process that never admitted.
    expect(await rejection(() => library.admitBundledProviders())).toBe(error);
    expect(await rejection(() => library.getOrCreateProvider(connection("acmeabsent")))).toBe(error);
    const duckdb = await withEnabledProviders("duckdb", () =>
      library.createDatabaseProvider(connection("duckdb", { database: ":memory:" })),
    );
    expect(duckdb.getCapabilities()).toBeDefined();
  });

  test("a bundled engine's open beside an admission in flight reads the enabled set the admission leaves, never a pending boot", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-raced", engine: "acmeraced" };
    const providers = path.join(scratch, "raced");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    const library = libraryAdmission(providers);
    // The enabled set names the package's engine, which only the admission's catalog knows: the bundled open waits for
    // the admission it races, and the package's open answers its session-backed provider.
    const [raced, duckdb] = await withEnabledProviders("duckdb,acmeraced", () =>
      Promise.allSettled([
        library.createDatabaseProvider(connection("acmeraced")),
        library.createDatabaseProvider(connection("duckdb", { database: ":memory:" })),
      ]),
    );
    expect(raced.status === "fulfilled" && raced.value.type).toBe("acmeraced" as never);
    expect(duckdb.status === "rejected" ? duckdb.reason : undefined).toBeUndefined();
    expect(serverCatalogInstalled()).toBe(true);
    expect(serverEngine("acmeraced").kind).toBe("served");
  });

  test("a bundled engine's first open admits the library's packages when the enabled set names an engine only they serve", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-listed", engine: "acmelisted" };
    const providers = path.join(scratch, "listed");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    const library = libraryAdmission(providers);
    const before = admitted().length;

    // The enabled set naming only bundled engines admits nothing on a bundled open.
    await withEnabledProviders("duckdb", () =>
      library.createDatabaseProvider(connection("duckdb", { database: ":memory:" })),
    );
    expect(admitted()).toHaveLength(before);
    expect(serverCatalogInstalled()).toBe(false);

    // Naming the package's engine, the bundled open admits first, so the set is read against the catalog that knows it.
    const duckdb = await withEnabledProviders("duckdb,acmelisted", () =>
      library.createDatabaseProvider(connection("duckdb", { database: ":memory:" })),
    );
    expect(duckdb.getCapabilities()).toBeDefined();
    expect(admitted().map(({ name }) => name)).toContain("@acme/provider-listed");
    expect(admitted()).toHaveLength(before + 1);
    expect(serverCatalogInstalled()).toBe(true);
    const listed = await withEnabledProviders("duckdb,acmelisted", () =>
      library.createDatabaseProvider(connection("acmelisted")),
    );
    expect(listed.type).toBe("acmelisted" as never);
  });

  test("a legacy engine's createDatabaseProvider and getOrCreateProvider answer the factory's own providers, and a package engine's getOrCreateProvider answers a cached session-backed provider", async () => {
    // The catalog the case before installed serves the package's engine beside every legacy engine.
    const library = libraryAdmission(path.join(scratch, "listed"));
    const duckdb = await library.createDatabaseProvider(connection("duckdb", { database: ":memory:" }));
    expect(duckdb).toBeInstanceOf(BaseDatabaseProvider);
    const cachedDuckdb = await library.getOrCreateProvider(connection("duckdb", { database: ":memory:" }));
    expect(cachedDuckdb).toBeInstanceOf(BaseDatabaseProvider);
    await removeProvider("library-duckdb");

    const calls: string[] = [];
    setHooks("acmelisted", {
      open: () => {
        calls.push("open");
        return Promise.resolve({ handle: {} });
      },
      close: () => {
        calls.push("close");
        return Promise.resolve();
      },
    });
    const cached = await library.getOrCreateProvider(connection("acmelisted"));
    expect(cached).not.toBeInstanceOf(BaseDatabaseProvider);
    expect(cached.type).toBe("acmelisted" as never);
    expect(cached.isConnected()).toBe(true);
    expect(getProviderCacheStats().connections).toEqual(["library-acmelisted"]);
    await removeProvider("library-acmelisted");
    expect(calls).toEqual(["open", "close"]);
    expect(cached.isConnected()).toBe(false);
  });

  test("a connection path inside the library's bundled providers directory is refused as reserved", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-reserved", engine: "acmereserved" };
    const providers = path.join(scratch, "reserved");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    const library = libraryAdmission(providers);
    const before = admitted().length;

    // No variable names the library's directory, yet a bundled file engine's database named at its lock is refused.
    try {
      for (const database of [path.join(providers, LOCK_FILE_NAME), path.join(providers, "inside.duckdb")]) {
        const refused = await rejection(() =>
          library.createDatabaseProvider(connection("duckdb", { database }), {}, { allowExternalFileAccess: true }),
        );
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect((refused as Error).message).toContain(RESERVED_PROVIDERS_PATH);
      }
      // A bundled open never admits, the refused one included.
      expect(admitted()).toHaveLength(before);
      expect(serverCatalogInstalled()).toBe(false);
    } finally {
      forgetProvidersDirectory();
    }
  });

  test("a bundled package's manifest grant is its engine's grant in the library", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-granted",
      engine: "acmegranted",
      edit: (engine) => {
        const { grants } = packageRow({ name: "@acme/provider-granted", version: "1.0.0", digest: "" }, "acmegranted", {
          agentExecution: true,
        });
        (engine as Record<string, unknown>).grants = { grants };
      },
    };
    const providers = path.join(scratch, "granted");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    writeLock(providers, [lockEntryOf(providers, fixture)]);
    await libraryAdmission(providers).admitBundledProviders();
    const answer = serverEngine("acmegranted");
    if (answer.kind !== "served") throw new Error(`acmegranted answered ${answer.kind}`);
    expect(answer.engine.grants.agentExecution).toBe(true);
  });

  test("createDatabaseProvider refuses a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, as a build sends nothing", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched", engine: "acmemismatched" };
    const providers = path.join(scratch, "mismatched");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    // A lock whose digest no artifact has: the package is refused at admission, and its engine is unavailable.
    writeLock(providers, [{ ...lockEntryOf(providers, fixture), digest: UNMATCHED_DIGEST }]);
    const library = libraryAdmission(providers);

    const unknown = await rejection(() => library.createDatabaseProvider(connection("acmenamesnone")));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect((await library.admitBundledProviders()).refused.map(({ name }) => name)).toEqual([pkg.name]);
    const unavailable = await rejection(() => library.createDatabaseProvider(connection(pkg.engine)));
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as DatabaseError).outcome).toBe("not-sent");
  });

  test("getOrCreateProvider refuses a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, before any open", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched-cached", engine: "acmemismatchedcached" };
    const providers = path.join(scratch, "mismatched-cached");
    const fixture = { name: pkg.name, version: "1.0.0", engines: [pkg.engine], files: sessionPackageFiles(pkg) };
    writeArtifact(providers, fixture);
    // A lock whose digest no artifact has: the package is refused at admission, and its engine is unavailable.
    writeLock(providers, [{ ...lockEntryOf(providers, fixture), digest: UNMATCHED_DIGEST }]);
    const library = libraryAdmission(providers);

    const unknown = await rejection(() => library.getOrCreateProvider(connection("acmenamesnone")));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect((await library.admitBundledProviders()).refused.map(({ name }) => name)).toEqual([pkg.name]);
    const unavailable = await rejection(() => library.getOrCreateProvider(connection(pkg.engine)));
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as DatabaseError).outcome).toBe("not-sent");
    expect(getProviderCacheStats().size).toBe(0);
  });
});
