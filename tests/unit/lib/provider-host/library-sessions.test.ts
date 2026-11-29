/**
 * The published library's sessions (src/lib/provider-host/library-sessions.ts): a host of `@libredb/studio/providers`
 * opens any served engine's session with `openSession`, a bundled provider package's included, through the library's
 * admission and the provider factory's metadata session opener, and reads its object tree through the host core the
 * library installs from its own composition root, every failure answered as Studio's routes answer it; and it catches
 * the admission's refused bundled lock by the class the entry exports.
 *
 * This file runs under Bun, in one process: the loader's registry keeps every package the process admitted, and the
 * server catalog's and the host core's slots are the process's, so each case reads the state the case before it left,
 * in order. In a checkout the entry's own bundled providers directory (src/lib/provider-host/library-providers-directory.cjs)
 * names a directory that does not exist, so the entry's own admission is refused as a whole; the session cases use a
 * library instance over a scratch providers directory under the system's temporary directory, by its real path, holding
 * one package written by the session fixture (tests/helpers/package-session-fixture.ts), whose hooks each case sets.
 * No file mode, link or line ending is relied on, and nothing awaits a timer, so every platform reaches the same step.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { TreeRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { admitted } from "@libredb/provider-loader";
import { LibraryProvidersLockError as EntryLockError, admitBundledProviders } from "@/exports/providers";
import { ConnectionError, ProviderTextWithheldError } from "@/lib/db/errors";
import { clearProviderCache } from "@/lib/db/factory";
import {
  forgetServerCatalog,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, HOST_CORE_KEY, HostCoreBootOrderError, installHostCore } from "@/lib/provider-host/instance";
import { libraryAdmission } from "@/lib/provider-host/library-admission";
import { LibrarySessionClosedError, librarySessions } from "@/lib/provider-host/library-sessions";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import type { DatabaseConnection } from "@/lib/types";
import { type SessionPackage, sessionPackageFiles, setHooks } from "../../../helpers/package-session-fixture";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../../helpers/provider-artifacts";

/** A tree with one container level and one kind of objects: names no engine of Studio's. */
const TREE_MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      hasSource: false,
      sourceLanguage: null,
      hasColumns: true,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    },
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
};

const ENGINE = "acmelibrarysessions";
const PACKAGE: SessionPackage = {
  name: "@acme/provider-library-sessions",
  engine: ENGINE,
  offered: ["objects.tree"],
  edit: (engine) => {
    (engine as Record<string, unknown>).objects = structuredClone(TREE_MODEL);
  },
};
const scratch = scratchDirectory("libredb-library-sessions-test-");
const providers = path.join(scratch, "providers");
const fixture = { name: PACKAGE.name, version: "1.0.0", engines: [ENGINE], files: sessionPackageFiles(PACKAGE) };
writeArtifact(providers, fixture);
writeLock(providers, [lockEntryOf(providers, fixture)]);
const sessions = librarySessions(libraryAdmission(providers));

afterAll(async () => {
  await clearProviderCache();
  forgetHostCore();
  forgetServerCatalog();
  forgetProvidersDirectory();
  removeScratch(scratch);
});

/** What `run` rejected with; fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("the call resolved");
}

/** The process's host core slot: the core and the composition root that installed it. */
function installedCore(): { readonly root: string; readonly core: unknown } | undefined {
  return (globalThis as Record<symbol, { root: string; core: unknown } | undefined>)[HOST_CORE_KEY];
}

/** What the package's hooks saw, by call name. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
}

/** Hooks for the package that open a fresh handle, close, and answer each tree request with `tree`'s answer. */
function hooks(
  options: { open?: () => Promise<unknown>; tree?: (request: TreeRequest) => Promise<unknown> } = {},
): Seen {
  const seen: Seen = { calls: [] };
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return answer(...args);
    };
  const listed = () => Promise.resolve({ objects: [{ path: ["s1", "thing"], name: "thing", kind: "item" }] });
  setHooks(ENGINE, {
    open: push("open", options.open ?? (() => Promise.resolve({ handle: { session: randomUUID() } }))),
    close: push("close", () => Promise.resolve()),
    tree: push("tree", (_handle, request) => (options.tree ?? listed)(request as TreeRequest)),
  });
  return seen;
}

/** The names of the calls `seen` recorded. */
const names = (seen: Seen) => seen.calls.map(({ name }) => name);

/** A connection of `type` with its own id and a password generated at run time. */
function connectionOf(type: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection {
  return {
    id: `library-session-${randomUUID()}`,
    name: type,
    type,
    host: "sessions.local",
    password: randomUUID(),
    createdAt: new Date(0),
    ...extra,
  } as DatabaseConnection;
}

/** Every text a host reads from a thrown value. */
function textsOf(error: unknown): string {
  return error instanceof Error ? `${error.name} ${error.message} ${error.stack ?? ""}` : String(error);
}

describe("the published library's sessions", () => {
  test("a host catches the library's refused bundled lock by the class the providers entry exports", async () => {
    const refused = await rejection(() => admitBundledProviders());
    expect(refused).toBeInstanceOf(EntryLockError);
    expect((refused as InstanceType<typeof EntryLockError>).refusal.rule).toBe("directory-missing");
    // The refusal is the instance's own answer: no boot is left begun or unfinished.
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
  });

  test("a bundled engine's session reads through the same opener and imports no package", async () => {
    expect(installedCore()).toBeUndefined();
    const session = await sessions.openSession(connectionOf("duckdb", { database: ":memory:" }));
    expect(session.engine).toBe("duckdb");
    expect(session.objectModel?.objectKinds.length).toBeGreaterThan(0);
    expect(Object.isFrozen(session)).toBe(true);
    const containers = await session.listContainers();
    expect(containers.length).toBeGreaterThan(0);
    // A bundled open admits nothing, and the core is the library's own.
    expect(admitted()).toEqual([]);
    expect(serverCatalogInstalled()).toBe(false);
    expect(installedCore()?.root).toBe("library");
    await session.close();
  });

  test("a failure whose text holds the connection's credential leaves a library session withheld", async () => {
    // The database path runs through a regular file named by the password, so no platform can open it.
    const password = randomUUID();
    writeFileSync(path.join(scratch, password), "");
    const database = path.join(scratch, password, "x.duckdb");
    const failed = await rejection(async () => {
      const session = await sessions.openSession(connectionOf("duckdb", { database, password }), {
        allowExternalFileAccess: true,
      });
      await session.listContainers();
    });
    expect(failed).toBeInstanceOf(ProviderTextWithheldError);
    expect(textsOf(failed)).not.toContain(password);
  });

  test("a library host opens a bundled package engine's session and lists its objects through the library's host core", async () => {
    const seen = hooks();
    const core = installedCore();
    const session = await sessions.openSession(connectionOf(ENGINE));
    expect(admitted().map(({ name }) => name)).toEqual([PACKAGE.name]);
    expect(session.engine).toBe(ENGINE);
    expect(session.objectModel).toEqual(TREE_MODEL);
    expect(await session.listObjects(["s1"], "item")).toEqual([{ path: ["s1", "thing"], name: "thing", kind: "item" }]);
    expect(names(seen)).toEqual(["open", "tree"]);
    expect(seen.calls[1]?.args[1]).toMatchObject({ action: "list", container: ["s1"], kind: "item" });
    // A second session of another connection reuses the installed core and admits nothing more.
    const second = await sessions.openSession(connectionOf(ENGINE));
    expect(installedCore()).toBe(core);
    expect(admitted()).toHaveLength(1);
    await Promise.all([session.close(), second.close()]);
  });

  test("a package's failure in a library session is answered as Studio's routes answer it, never in the server's words", async () => {
    const connection = connectionOf(ENGINE);
    const password = connection.password as string;
    hooks({ tree: () => Promise.reject(new Error(`authentication failed for ${password}`)) });
    const session = await sessions.openSession(connection);
    const failed = await rejection(() => session.listObjects(["s1"], "item"));
    // A package with no register row is granted no words: Studio's sentence naming the read, a plain Error.
    expect((failed as Error).constructor).toBe(Error);
    expect((failed as Error).message).toBe(
      "The provider package's tree read failed (INTERNAL_ERROR); the server's log holds its words.",
    );
    expect(textsOf(failed)).not.toContain(password);
    await session.close();
  });

  test("a package's open failure is answered by openSession, not-sent", async () => {
    const connection = connectionOf(ENGINE);
    const password = connection.password as string;
    const seen = hooks({ open: () => Promise.reject(new Error(`no route to ${password}`)) });
    const failed = await rejection(() => sessions.openSession(connection));
    expect(failed).toBeInstanceOf(ConnectionError);
    expect((failed as ConnectionError).outcome).toBe("not-sent");
    expect(textsOf(failed)).not.toContain(password);
    expect(names(seen)).toEqual(["open"]);
  });

  test("a closed library session closes its connection and refuses reads by name", async () => {
    const seen = hooks();
    const connection = connectionOf(ENGINE);
    const session = await sessions.openSession(connection);
    await session.close();
    expect(names(seen)).toEqual(["open", "close"]);
    for (const read of [() => session.listContainers(), () => session.listObjects(["s1"], "item")]) {
      const refused = await rejection(read);
      expect(refused).toBeInstanceOf(LibrarySessionClosedError);
      expect((refused as Error).message).toContain(connection.id);
    }
    // A second close does nothing more, and the connection's cache entry is gone: a new session opens it again.
    await session.close();
    expect(names(seen)).toEqual(["open", "close"]);
    const reopened = await sessions.openSession(connection);
    expect(names(seen)).toEqual(["open", "close", "open"]);
    await reopened.close();
  });

  test("the library installs the host core from its own composition root and refuses a core another root installed", async () => {
    forgetHostCore();
    installHostCore(createHostCore(), "test");
    const seen = hooks();
    const refused = await rejection(() => sessions.openSession(connectionOf(ENGINE)));
    expect(refused).toBeInstanceOf(HostCoreBootOrderError);
    expect((refused as Error).message).toContain("by the test composition root");
    expect((refused as Error).message).toContain("the library composition root");
    expect(names(seen)).toEqual([]);
    expect(installedCore()?.root).toBe("test");
  });
});
