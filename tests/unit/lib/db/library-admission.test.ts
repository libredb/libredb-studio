/**
 * The published library's admission (src/lib/provider-host/library-admission.ts): the providers entry's
 * `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` admit the library's bundled providers
 * directory once, through the server's own boot admission and composition, before they open an engine the bundled
 * records do not serve, and `admitBundledProviders` admits it on an explicit call; an open of a bundled engine never
 * admits, so a host that opens only bundled engines imports no package (the loader's registry stays empty).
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
import { PackageEngineUnsupportedError, UnknownProviderError } from "@/lib/db/errors";
import { clearProviderCache } from "@/lib/db/factory";
import {
  forgetServerCatalog,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { LibraryProvidersLockError, libraryAdmission } from "@/lib/provider-host/library-admission";
import type { DatabaseConnection } from "@/lib/types";
import { type SessionPackage, sessionPackageFiles } from "../../../helpers/package-session-fixture";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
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

    // The package's engine is served now, and every factory entry point answers its precise refusal.
    for (const open of [
      () => library.createDatabaseProvider(connection("acmeopened")),
      () => library.getOrCreateProvider(connection("acmeopened")),
      () => library.withOneShotTunnel(connection("acmeopened"), async () => "ran"),
    ]) {
      expect(await rejection(open)).toBeInstanceOf(PackageEngineUnsupportedError);
    }
    // An explicit call admits nothing more and answers the same summary.
    expect(await library.admitBundledProviders()).toEqual(summary);
    expect(Object.isFrozen(await library.admitBundledProviders())).toBe(true);
    expect(admitted()).toHaveLength(1);
  });

  test("a library bundled providers lock refused as a whole is thrown by name, and the library's admission stays unfinished", async () => {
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
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(true);
    // Every later call answers the same error, an explicit one included; a bundled engine still opens.
    expect(await rejection(() => library.admitBundledProviders())).toBe(error);
    expect(await rejection(() => library.getOrCreateProvider(connection("acmeabsent")))).toBe(error);
    const duckdb = await library.createDatabaseProvider(connection("duckdb", { database: ":memory:" }));
    expect(duckdb.getCapabilities()).toBeDefined();
  });
});
