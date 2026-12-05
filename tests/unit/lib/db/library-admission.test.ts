/**
 * The published library's admission (src/lib/provider-host/library-admission.ts): the providers entry's
 * `createDatabaseProvider`, `getOrCreateProvider` and `withOneShotTunnel` admit the packages the library's build
 * composed once, through the composed admission (src/lib/provider-host/composed-admission.ts) and the server's own
 * composition, before they open an engine the bundled records do not serve, and `admitBundledProviders` admits them on
 * an explicit call; an open of a bundled engine never admits, so a host that opens only bundled engines reads no
 * composed list and imports no package. A legacy engine's `createDatabaseProvider` and `getOrCreateProvider` answer the
 * factory's own providers, and a package engine's the session-backed ones
 * (src/lib/provider-host/session-backed-provider.ts): a provider over a session of its own, and a provider over the
 * factory's cached session of the connection.
 *
 * This file runs under Bun, in one process: the server catalog's slot is the process's, so each case reads the state
 * the case before it left, in order. Each package is the session fixture's (tests/helpers/package-session-fixture.ts),
 * its entry written under the system's temporary directory by its real path and handed to the admission as a composed
 * row whose `load` imports it; no file mode or line ending is relied on. The packed library's admission under Node, in
 * both formats and by a bundling host, is scripts/check-lib-load.mjs's admission step.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { DIALECT_REQUEST_MAX_BYTES } from "@libredb/provider-sdk/calls";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { DatabaseError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { BaseDatabaseProvider } from "@/lib/db/base-provider";
import { UNGRANTED_DENIED_FILE_ACCESS_SENTENCE } from "@/lib/db/claim-grants";
import { clearProviderCache, getProviderCacheStats, removeProvider } from "@/lib/db/factory";
import {
  forgetServerCatalog,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  serverEngine,
} from "@/lib/db/server-catalog";
import { GeneratorRefusedError } from "@/lib/db/query-generators";
import type { ObjectRequestInput } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import type { ComposedPackage } from "@/lib/provider-host/composed-admission";
import {
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  PACKAGE_REQUEST_DECLINED_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
} from "@/lib/provider-host/dialect-requests";
import { libraryAdmission } from "@/lib/provider-host/library-admission";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { DatabaseConnection } from "@/lib/types";
import { type EditableEngine, packageRow } from "../../../helpers/package-catalog";
import { composedSessionPackage, type SessionPackage, setHooks } from "../../../helpers/package-session-fixture";
import { PLANTED_ROW_ACTION_MODEL } from "../../../helpers/planted-editor-engine";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { valueImportClosure } from "../../../helpers/value-import-closure";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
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

/**
 * A connection of a bundled engine the factory builds with no server: LibreDB's, on a file under the scratch directory,
 * which an open creates.
 */
function bundledConnection(): DatabaseConnection {
  return connection("libredb", { database: path.join(scratch, "library.libredb") });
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

/** A composed list answering `rows`, and how many times the admission read it. */
function composedList(rows: readonly ComposedPackage[]): {
  read: () => Promise<readonly ComposedPackage[]>;
  reads: () => number;
} {
  let reads = 0;
  return {
    read: async () => {
      reads += 1;
      return rows;
    },
    reads: () => reads,
  };
}

describe("the published library's admission", () => {
  test("the library admits the packages its build composed on the first open of one of their engines, and never before", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-opened", engine: "acmeopened" };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);

    // A bundled engine opens through the factory and admits nothing: no list is read, no package is imported.
    const bundledProvider = await library.createDatabaseProvider(bundledConnection());
    expect(bundledProvider.getCapabilities()).toBeDefined();
    expect(await library.withOneShotTunnel(bundledConnection(), async () => "ran")).toBe("ran");
    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverEngine("acmeopened").kind).toBe("refused");

    // A type the bundled records do not serve reads the list once and admits, then is refused as the factory refuses it.
    expect(await rejection(() => library.createDatabaseProvider(connection("acmeunknown")))).toBeInstanceOf(
      UnknownProviderError,
    );
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(serverCatalogInstalled()).toBe(true);
    expect(serverEngine("acmeopened").kind).toBe("served");

    // The package's engine is served now: its provider is the session-backed one, built and not connected, and its
    // tunnel scope runs.
    const opened = await library.createDatabaseProvider(connection("acmeopened"));
    expect([opened.type, opened.isConnected()]).toEqual(["acmeopened" as never, false]);
    expect(await library.withOneShotTunnel(connection("acmeopened"), async () => "ran")).toBe("ran");
    // An explicit call admits nothing more and answers the same frozen summary.
    const summary = await library.admitBundledProviders();
    expect(summary).toEqual({
      admitted: [
        { name: "@acme/provider-opened", version: "1.0.0", digest: composed.row.digest, engines: ["acmeopened"] },
      ],
      refused: [],
    });
    expect(Object.isFrozen(summary)).toBe(true);
    expect(await library.admitBundledProviders()).toBe(summary);
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
  });

  test("an admission that cannot read its composed list is answered as it is thrown, and leaves no boot begun or unfinished", async () => {
    forgetServerCatalog();
    const thrown = new Error("the composed list could not be read");
    const library = libraryAdmission(() => Promise.reject(thrown));
    const error = await rejection(() => library.createDatabaseProvider(connection("acmeabsent")));
    expect(error).toBe(thrown);
    // The failure is the instance's own answer: the process's catalog boot is left as no boot had begun.
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
    // Every later call answers the same error, an explicit one included; a bundled engine still opens, with the enabled
    // set read from LIBREDB_ENABLED_PROVIDERS as in a process that never admitted.
    expect(await rejection(() => library.admitBundledProviders())).toBe(error);
    expect(await rejection(() => library.getOrCreateProvider(connection("acmeabsent")))).toBe(error);
    const bundledProvider = await withEnabledProviders("libredb", () =>
      library.createDatabaseProvider(bundledConnection()),
    );
    expect(bundledProvider.getCapabilities()).toBeDefined();
  });

  test("a bundled engine's open beside an admission in flight reads the enabled set the admission leaves, never a pending boot", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-raced", engine: "acmeraced" };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    // The enabled set names the package's engine, which only the admission's catalog knows: the bundled open waits for
    // the admission it races, and the package's open answers its session-backed provider.
    const [raced, bundledOpen] = await withEnabledProviders("libredb,acmeraced", () =>
      Promise.allSettled([
        library.createDatabaseProvider(connection("acmeraced")),
        library.createDatabaseProvider(bundledConnection()),
      ]),
    );
    expect(raced.status === "fulfilled" && raced.value.type).toBe("acmeraced" as never);
    expect(bundledOpen.status === "rejected" ? bundledOpen.reason : undefined).toBeUndefined();
    expect(serverCatalogInstalled()).toBe(true);
    expect(serverEngine("acmeraced").kind).toBe("served");
  });

  test("a bundled engine's first open admits the library's packages when the enabled set names an engine only they serve", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-listed", engine: "acmelisted" };
    const composed = composedSessionPackage(scratch, pkg);
    const library = libraryAdmission(composedList([composed.row]).read);

    // The enabled set naming only bundled engines admits nothing on a bundled open.
    await withEnabledProviders("libredb", () => library.createDatabaseProvider(bundledConnection()));
    expect(composed.loads()).toBe(0);
    expect(serverCatalogInstalled()).toBe(false);

    // Naming the package's engine, the bundled open admits first, so the set is read against the catalog that knows it.
    const bundledProvider = await withEnabledProviders("libredb,acmelisted", () =>
      library.createDatabaseProvider(bundledConnection()),
    );
    expect(bundledProvider.getCapabilities()).toBeDefined();
    expect(composed.loads()).toBe(1);
    expect(serverCatalogInstalled()).toBe(true);
    const listed = await withEnabledProviders("libredb,acmelisted", () =>
      library.createDatabaseProvider(connection("acmelisted")),
    );
    expect(listed.type).toBe("acmelisted" as never);
  });

  test("a legacy engine's createDatabaseProvider and getOrCreateProvider answer the factory's own providers, and a package engine's getOrCreateProvider answers a cached session-backed provider", async () => {
    // The catalog the case before installed serves the package's engine beside every legacy engine.
    const library = libraryAdmission(composedList([]).read);
    const bundledProvider = await library.createDatabaseProvider(bundledConnection());
    expect(bundledProvider).toBeInstanceOf(BaseDatabaseProvider);
    const cachedBundled = await library.getOrCreateProvider(bundledConnection());
    expect(cachedBundled).toBeInstanceOf(BaseDatabaseProvider);
    await removeProvider("library-libredb");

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
    const cached = await library.getOrCreateProvider(connection("acmelisted"), {}, { allowExternalFileAccess: true });
    expect(cached).not.toBeInstanceOf(BaseDatabaseProvider);
    expect(cached.type).toBe("acmelisted" as never);
    expect(cached.isConnected()).toBe(true);
    expect(getProviderCacheStats().connections).toEqual(["library-acmelisted"]);
    await removeProvider("library-acmelisted");
    expect(calls).toEqual(["open", "close"]);
    expect(cached.isConnected()).toBe(false);
  });

  test("a package engine's getOrCreateProvider reads an absent file access posture as denied, as a legacy engine's cached provider does", async () => {
    // The catalog the cases before installed serves the package's engine with no register row, so its grant refuses a
    // denied posture with core's own sentence.
    const library = libraryAdmission(composedList([]).read);
    expect(serverEngine("acmelisted").kind).toBe("served");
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

    for (const execution of [undefined, {}, { allowExternalFileAccess: false }]) {
      const refused = await rejection(() => library.getOrCreateProvider(connection("acmelisted"), {}, execution));
      expect(refused).toBeInstanceOf(DatabaseError);
      expect((refused as Error).message).toBe(UNGRANTED_DENIED_FILE_ACCESS_SENTENCE);
      expect((refused as DatabaseError).outcome).toBe("not-sent");
    }
    expect(calls).toEqual([]);
    expect(getProviderCacheStats().size).toBe(0);

    const opened = await library.getOrCreateProvider(connection("acmelisted"), {}, { allowExternalFileAccess: true });
    expect(opened.isConnected()).toBe(true);
    await removeProvider("library-acmelisted");
    expect(calls).toEqual(["open", "close"]);
  });

  test("a composed package's manifest grant is its engine's grant, keyed by its composed digest", async () => {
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
    const composed = composedSessionPackage(scratch, pkg);
    await libraryAdmission(composedList([composed.row]).read).admitBundledProviders();
    const answer = serverEngine("acmegranted");
    if (answer.kind !== "served") throw new Error(`acmegranted answered ${answer.kind}`);
    expect(answer.engine.grants.agentExecution).toBe(true);
    expect(answer.engine.source.digest).toBe(composed.row.digest);
    expect(answer.engine.source.package?.directory).toBeNull();
  });

  test("a composed package stating a grant the register refuses rejects the admission by name", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-overgranted",
      engine: "acmeovergranted",
      edit: (engine) => {
        const { grants } = packageRow(
          { name: "@acme/provider-overgranted", version: "1.0.0", digest: "" },
          "acmeovergranted",
          { statementLanguage: "acmeql" },
        );
        (engine as Record<string, unknown>).grants = { grants };
      },
    };
    const library = libraryAdmission(composedList([composedSessionPackage(scratch, pkg).row]).read);
    const error = await rejection(() => library.admitBundledProviders());
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.split("\n")[0]).toBe(
      "The bundled provider package @acme/provider-overgranted 1.0.0 states a grant the grant register refuses:",
    );
    expect(serverCatalogInstalled()).toBe(false);
    expect(serverCatalogBooting()).toBe(false);
    expect(serverCatalogBootUnfinished()).toBe(false);
  });

  test("createDatabaseProvider refuses a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, as a build sends nothing", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched", engine: "acmemismatched" };
    // A composed manifest other than its entry's: the package is refused at admission, and its engine is unavailable.
    const composed = composedSessionPackage(scratch, pkg, (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Mismatched";
    });
    const library = libraryAdmission(composedList([composed.row]).read);

    const unknown = await rejection(() => library.createDatabaseProvider(connection("acmenamesnone")));
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect((await library.admitBundledProviders()).refused).toEqual([
      { name: pkg.name, version: "1.0.0", code: "PROVIDER_RECORD_INVALID" },
    ]);
    const unavailable = await rejection(() => library.createDatabaseProvider(connection(pkg.engine)));
    expect(unavailable).toBeInstanceOf(ProviderUnavailableError);
    expect((unavailable as DatabaseError).outcome).toBe("not-sent");
  });

  test("getOrCreateProvider refuses a type that names no engine, and an engine whose package was refused at admission, by name and not-sent, before any open", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-mismatched-cached", engine: "acmemismatchedcached" };
    // A composed manifest other than its entry's: the package is refused at admission, and its engine is unavailable.
    const composed = composedSessionPackage(scratch, pkg, (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Mismatched";
    });
    const library = libraryAdmission(composedList([composed.row]).read);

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

/** The names the request-writing fixture's dialect row states for its two request functions. */
const REQUEST_FUNCTIONS = Object.freeze({ table: "treeClickRequest", select: "generateQueryRequest" });

/**
 * Gives a session fixture engine a query dialect of its own whose row names request functions in place of request
 * templates, so the package's entry exports the two functions, each calling the hook of its own name.
 */
function writesRequests(engine: EditableEngine): void {
  engine.editor = {
    ...engine.editor,
    dialect: {
      name: `x${randomUUID().replaceAll("-", "").slice(0, 24)}`,
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
      requestFunctions: { ...REQUEST_FUNCTIONS },
    },
  };
}

describe("the library's object requests", () => {
  test("the library writes the request a package's function wrote for an object, admitting its packages first", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-requested", engine: "acmerequested", edit: writesRequests };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const last = (args: unknown[]) => (args[0] as readonly string[]).at(-1);
    setHooks(pkg.engine, {
      [REQUEST_FUNCTIONS.table]: (...args) => {
        handed.push(args);
        return `walk ${last(args)}`;
      },
      [REQUEST_FUNCTIONS.select]: (...args) => {
        handed.push(args);
        return `read ${last(args)}`;
      },
    });
    const path = ["u1", marker];

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(await library.writeObjectRequest(connection(pkg.engine), { form: "table", path, columns: [] })).toBe(
      `walk ${marker}`,
    );
    // The first request for the package's type admitted the composed list, once.
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(await library.writeObjectRequest(connection(pkg.engine), { form: "select", path, columns: [] })).toBe(
      `read ${marker}`,
    );
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    // Each function was handed the path, as a frozen copy, and the input's no columns.
    expect(handed).toHaveLength(2);
    for (const args of handed) {
      expect(args).toEqual([path, [], { namesKey: false, readOnly: false }]);
      expect(args[0]).not.toBe(path);
      expect(Object.isFrozen(args[0])).toBe(true);
    }
  });

  test("writeObjectRequest hands the function the input's columns, and refuses a column of another form by name", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[][] = [];
    const written = (...args: unknown[]) => {
      handed.push(args);
      const [objectPath, columns] = args as [readonly string[], readonly { name: string; type: string }[]];
      return [objectPath.at(-1), ...columns.map(({ name, type }) => `${name} ${type}`)].join("\n");
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const columns = [
      { name: `v${marker}`, type: "Vector(3)" },
      { name: "id", type: "text" },
    ];

    expect(
      await library.writeObjectRequest(connection(engine), { form: "select", path: ["u1", marker], columns }),
    ).toBe(`${marker}\nv${marker} Vector(3)\nid text`);
    expect(handed).toEqual([[["u1", marker], columns, { namesKey: false, readOnly: false }]]);
    const [, handedColumns] = handed[0] as [unknown, readonly object[]];
    expect(handedColumns).not.toBe(columns);
    expect([handedColumns, ...handedColumns].every((value) => Object.isFrozen(value))).toBe(true);

    for (const malformed of [
      [{ name: "id", type: 7 }],
      [{ name: "id", type: "text", isPrimary: true }],
      { name: "id", type: "text" },
    ]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), {
          form: "select",
          path: ["u1", marker],
          columns: malformed,
        } as unknown as ObjectRequestInput),
      );
      expect({ malformed, type: error instanceof TypeError }).toEqual({ malformed, type: true });
      expect((error as Error).message).toContain('"columns"');
    }
    expect(handed).toHaveLength(1);
  });

  test("the library's writer admits namesKey true in its closed record, hands the function the scope, and refuses any other value", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[] = [];
    const written = (...args: unknown[]) => {
      handed.push(args[2]);
      const [objectPath, , scope] = args as [readonly string[], unknown, { namesKey: boolean }];
      return `${scope.namesKey ? "read" : "walk"} ${objectPath.at(-1)}`;
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const asked = { form: "table", path: ["u1", `${marker}:*`], columns: [] } as const;

    expect(await library.writeObjectRequest(connection(engine), { ...asked, namesKey: true })).toBe(`read ${marker}:*`);
    expect(await library.writeObjectRequest(connection(engine), asked)).toBe(`walk ${marker}:*`);
    expect(handed).toEqual([
      { namesKey: true, readOnly: false },
      { namesKey: false, readOnly: false },
    ]);

    for (const namesKey of [false, "true", 1, null, undefined]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, namesKey } as unknown as ObjectRequestInput),
      );
      expect({ namesKey, type: error instanceof TypeError }).toEqual({ namesKey, type: true });
      expect((error as Error).message).toBe(`The object request input's ${NAMES_KEY_SENTENCE}.`);
    }
    expect(handed).toHaveLength(2);
  });

  test("the library's writer hands the function the input's readable pieces and its own connection's read-only mode, and refuses an input that states the mode", async () => {
    // The catalog the first case installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const handed: unknown[] = [];
    const written = (...args: unknown[]) => {
      handed.push(args[2]);
      return `walk ${marker}`;
    };
    setHooks(engine, { [REQUEST_FUNCTIONS.table]: written, [REQUEST_FUNCTIONS.select]: written });
    const asked = { form: "table", path: ["u1", marker], columns: [] } as const;
    const readRanges = [
      { key: `${marker}/a` },
      { prefix: `${marker}/b/` },
      { start: `${marker}/c`, end: `${marker}/d` },
    ];

    await library.writeObjectRequest(connection(engine, { readOnly: true }), { ...asked, readRanges });
    await library.writeObjectRequest(connection(engine), { ...asked, form: "select", readRanges: [] });
    await library.writeObjectRequest(connection(engine, { readOnly: true }), asked);
    expect(handed).toEqual([
      { namesKey: false, readRanges, readOnly: true },
      { namesKey: false, readRanges: [], readOnly: false },
      { namesKey: false, readOnly: true },
    ]);
    const [stated] = handed as { readRanges: readonly object[] }[];
    expect(stated.readRanges).not.toBe(readRanges);
    expect([stated.readRanges, ...stated.readRanges].every((value) => Object.isFrozen(value))).toBe(true);
    expect(Object.hasOwn(handed[2] as object, "readRanges")).toBe(false);

    // The mode is the connection's: an input that states it is refused by name, before any call.
    for (const readOnly of [true, false]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own input's.
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, readOnly } as unknown as ObjectRequestInput),
      );
      expect({ readOnly, type: error instanceof TypeError }).toEqual({ readOnly, type: true });
      expect((error as Error).message).toBe(
        'The object request input holds "readOnly", a member Studio does not read.',
      );
    }
    for (const malformed of [
      undefined,
      { key: marker },
      [{ key: marker, note: "x" }],
      [{ start: marker }],
      [{ key: 1 }],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, so each refusal is its own input's.
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), {
          ...asked,
          readRanges: malformed,
        } as unknown as ObjectRequestInput),
      );
      expect({ malformed, type: error instanceof TypeError }).toEqual({ malformed, type: true });
      expect((error as Error).message).toBe(`The object request input's ${REQUEST_READ_RANGES_SENTENCE}.`);
    }
    expect(handed).toHaveLength(3);
  });

  test("a declined or refused request rejects in Studio's sentence, quoting nothing the function wrote", async () => {
    // The catalog the case before installed serves the request-writing package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerequested";
    const marker = randomUUID();
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      setHooks(engine, { [REQUEST_FUNCTIONS.table]: () => null, [REQUEST_FUNCTIONS.select]: () => null });
      const declined = await rejection(() =>
        library.writeObjectRequest(connection(engine), { form: "table", path: ["u1", marker], columns: [] }),
      );
      expect(declined).toBeInstanceOf(GeneratorRefusedError);
      expect((declined as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);

      const refused: [string, () => unknown][] = [
        ["over its bound", () => `${marker}${"x".repeat(DIALECT_REQUEST_MAX_BYTES)}`],
        ["holding a tab", () => `walk\u0009${marker}`],
        [
          "a throw",
          () => {
            throw new Error(`no such object ${marker}`);
          },
        ],
      ];
      for (const [name, answer] of refused) {
        setHooks(engine, { [REQUEST_FUNCTIONS.table]: answer, [REQUEST_FUNCTIONS.select]: answer });
        const error = await rejection(() =>
          library.writeObjectRequest(connection(engine), { form: "select", path: ["u1", marker], columns: [] }),
        );
        expect({ name, refused: error instanceof PackageFunctionError }).toEqual({ name, refused: true });
        expect((error as Error).message).not.toContain(marker);
      }
    } finally {
      logged.mockRestore();
    }
  });

  test("the library refuses a request for an engine whose package writes none, a malformed input and an unknown type, each by name", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = { name: "@acme/provider-unasked", engine: "acmeunasked", edit: writesRequests };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    let calls = 0;
    const counted = () => {
      calls += 1;
      return "walk";
    };
    setHooks(pkg.engine, { [REQUEST_FUNCTIONS.table]: counted, [REQUEST_FUNCTIONS.select]: counted });

    // A malformed input is refused by the member it holds wrong, before anything is admitted or called.
    const malformed: [unknown, string][] = [
      [{ form: "count", path: ["a"], columns: [] }, '"form"'],
      [{ form: "table", path: [], columns: [] }, '"path"'],
      [{ form: "table", path: ["a", 1], columns: [] }, '"path"'],
      [{ form: "table", columns: [] }, '"path"'],
      [{ form: "table", path: ["a"] }, '"columns"'],
      [{ form: "table", path: ["a"], columns: [{ name: "id", type: "text", nullable: true }] }, '"columns"'],
      [null, "input"],
      [[], "input"],
      [{ form: "table", path: ["a"], columns: [], scope: [] }, '"scope"'],
    ];
    for (const [input, member] of malformed) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(pkg.engine), input as ObjectRequestInput),
      );
      expect({ input, type: error instanceof TypeError }).toEqual({ input, type: true });
      expect((error as Error).message).toContain(member);
    }
    expect([list.reads(), composed.loads(), calls]).toEqual([0, 0, 0]);

    // A bundled engine writes its requests in the browser: refused in the route's sentence, admitting nothing.
    const bundled = await rejection(() =>
      library.writeObjectRequest(bundledConnection(), {
        form: "table",
        path: ["main", "t"],
        columns: [],
      }),
    );
    expect(bundled).toBeInstanceOf(Error);
    expect((bundled as Error).message).toBe(NOT_WRITTEN_ON_SERVER_SENTENCE);
    expect([list.reads(), composed.loads()]).toEqual([0, 0]);

    // A type that names no engine admits first, then is refused by name and not-sent, as the factory refuses it.
    const unknown = await rejection(() =>
      library.writeObjectRequest(connection("acmenamesnone"), { form: "table", path: ["a"], columns: [] }),
    );
    expect(unknown).toBeInstanceOf(UnknownProviderError);
    expect((unknown as DatabaseError).outcome).toBe("not-sent");
    expect([list.reads(), composed.loads(), calls]).toEqual([1, 1, 0]);
  });

  test("the library writes the request a package's row action function wrote, handed the action, the kind and its own connection's read-only mode", async () => {
    forgetServerCatalog();
    const pkg: SessionPackage = {
      name: "@acme/provider-rowacts",
      engine: "acmerowacts",
      offered: ["objects.tree"],
      edit: writesRowActions,
    };
    const composed = composedSessionPackage(scratch, pkg);
    const list = composedList([composed.row]);
    const library = libraryAdmission(list.read);
    const marker = randomUUID();
    const handed: unknown[][] = [];
    setHooks(pkg.engine, {
      [ROW_ACTION_FUNCTION]: (...args) => {
        handed.push(args);
        const [objectPath, actionId, scope] = args as [readonly string[], string, { kind: string; readOnly: boolean }];
        return `${actionId} ${objectPath.at(-1)} ${scope.kind} ${scope.readOnly}`;
      },
    });
    const path = ["u1", marker];
    const asked = { form: "rowAction", path, action: "inspect", kind: "widgets" } as const;

    expect([list.reads(), composed.loads()]).toEqual([0, 0]);
    expect(await library.writeObjectRequest(connection(pkg.engine), asked)).toBe(`inspect ${marker} widgets false`);
    // The first request for the package's type admitted the composed list, once.
    expect([list.reads(), composed.loads()]).toEqual([1, 1]);
    expect(
      await library.writeObjectRequest(connection(pkg.engine, { readOnly: true }), { ...asked, action: "trace" }),
    ).toBe(`trace ${marker} widgets true`);
    expect(handed).toEqual([
      [path, "inspect", { kind: "widgets", readOnly: false }],
      [path, "trace", { kind: "widgets", readOnly: true }],
    ]);
    const [first] = handed as [readonly string[], string, object][];
    expect(first?.[0]).not.toBe(path);
    expect([first?.[0], first?.[2]].every((value) => Object.isFrozen(value))).toBe(true);

    // A declined row action rejects in Studio's sentence; a throw quotes nothing the function wrote.
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      setHooks(pkg.engine, { [ROW_ACTION_FUNCTION]: () => null });
      const declined = await rejection(() => library.writeObjectRequest(connection(pkg.engine), asked));
      expect(declined).toBeInstanceOf(GeneratorRefusedError);
      expect((declined as Error).message).toBe(PACKAGE_REQUEST_DECLINED_SENTENCE);
      setHooks(pkg.engine, {
        [ROW_ACTION_FUNCTION]: () => {
          throw new Error(`no such widget ${marker}`);
        },
      });
      const thrown = await rejection(() => library.writeObjectRequest(connection(pkg.engine), asked));
      expect(thrown).toBeInstanceOf(PackageFunctionError);
      expect((thrown as Error).message).not.toContain(marker);
    } finally {
      logged.mockRestore();
    }
  });

  test("the library refuses a row action its engine does not declare for the kind, and a row action input holding any member of another form, before any call", async () => {
    // The catalog the case before installed serves the row action package's engine.
    const library = libraryAdmission(composedList([]).read);
    const engine = "acmerowacts";
    let calls = 0;
    setHooks(engine, {
      [ROW_ACTION_FUNCTION]: () => {
        calls += 1;
        return "inspect";
      },
    });
    const asked = { form: "rowAction", path: ["u1", "w1"], action: "inspect", kind: "widgets" } as const;

    // An action the model does not declare, a kind that declares it not, and a kind of no action: refused in the
    // route's sentence, the package never called.
    for (const [action, kind] of [
      ["undeclared", "widgets"],
      ["inspect", "gadgets"],
      ["inspect", "nowhere"],
    ]) {
      const error = await rejection(() =>
        library.writeObjectRequest(connection(engine), { ...asked, action: action as string, kind: kind as string }),
      );
      expect({ action, kind, type: error instanceof Error && !(error instanceof TypeError) }).toEqual({
        action,
        kind,
        type: true,
      });
      expect((error as Error).message).toBe(UNDECLARED_ROW_ACTION_SENTENCE);
    }

    // A malformed row action input is refused by the member it holds wrong; a member of the other form, or the
    // read-only mode, is not one Studio reads for a row action.
    const malformed: [unknown, string][] = [
      [{ form: "rowAction", path: ["u1", "w1"], kind: "widgets" }, '"action"'],
      [{ ...asked, action: "" }, '"action"'],
      [{ ...asked, action: 7 }, '"action"'],
      [{ form: "rowAction", path: ["u1", "w1"], action: "inspect" }, '"kind"'],
      [{ ...asked, kind: ["widgets"] }, '"kind"'],
      [{ ...asked, path: [] }, '"path"'],
      [{ ...asked, columns: [] }, '"columns"'],
      [{ ...asked, namesKey: true }, '"namesKey"'],
      [{ ...asked, readRanges: [] }, '"readRanges"'],
      [{ ...asked, readOnly: false }, '"readOnly"'],
      // And a request of the two other forms holds no row action member.
      [{ form: "table", path: ["u1", "w1"], columns: [], action: "inspect" }, '"action"'],
      [{ form: "select", path: ["u1", "w1"], columns: [], kind: "widgets" }, '"kind"'],
    ];
    for (const [input, member] of malformed) {
      const error = await rejection(() => library.writeObjectRequest(connection(engine), input as ObjectRequestInput));
      expect({ input, type: error instanceof TypeError }).toEqual({ input, type: true });
      expect((error as Error).message).toContain(member);
    }
    const form = await rejection(() =>
      library.writeObjectRequest(connection(engine), { ...asked, form: "count" } as unknown as ObjectRequestInput),
    );
    expect((form as Error).message).toBe(
      'The object request input\'s "form" must be "table", "select" or "rowAction".',
    );
    expect(calls).toBe(0);

    // A bundled engine writes its row actions in the browser: refused in the route's sentence.
    const bundled = await rejection(() => library.writeObjectRequest(bundledConnection(), asked));
    expect((bundled as Error).message).toBe(NOT_WRITTEN_ON_SERVER_SENTENCE);
    expect(calls).toBe(0);
  });
});

/** The name the row action fixture's dialect row states for its row action function. */
const ROW_ACTION_FUNCTION = "rowActionRequest";

/**
 * Gives a session fixture engine `PLANTED_ROW_ACTION_MODEL`, whose kind `widgets` declares the row actions `inspect`
 * and `trace` and whose kind `gadgets` declares none, and a query dialect of its own whose row names the two request
 * functions and the row action function, so the package's entry exports the three, each calling the hook of its name.
 */
function writesRowActions(engine: EditableEngine): void {
  writesRequests(engine);
  (engine as Record<string, unknown>).objects = structuredClone(PLANTED_ROW_ACTION_MODEL);
  const dialect = engine.editor?.dialect as Record<string, unknown>;
  dialect.requestFunctions = { ...REQUEST_FUNCTIONS, rowAction: ROW_ACTION_FUNCTION };
}

describe("the providers entry's reach", () => {
  test("the providers entry reaches no provider loader, lock reader, artifact reader, anchor file or boot admission", () => {
    const { modules, packages } = valueImportClosure("src/exports/providers.ts");
    const reached = (name: string): boolean => [...modules, ...packages].some((module) => module.includes(name));
    expect(
      [
        "src/lib/provider-host/boot.ts",
        "src/lib/provider-host/admission.ts",
        "src/lib/provider-host/providers-lock.ts",
        "src/lib/provider-host/provider-artifact.ts",
        "src/lib/provider-host/provider-closure.ts",
        "src/lib/provider-host/package-directories.ts",
        "src/lib/provider-host/library-providers-directory",
        "@libredb/provider-loader",
      ].filter(reached),
    ).toEqual([]);
    // Controls on the walk: the entry reaches the composed admission and the record half it shares with boot, and
    // boot's own closure holds the loader and the lock reader.
    expect(modules).toContain("src/lib/provider-host/composed-admission.ts");
    expect(modules).toContain("src/lib/provider-host/admission-record.ts");
    const boot = valueImportClosure("src/lib/provider-host/boot.ts");
    expect(boot.modules).toContain("src/lib/provider-host/providers-lock.ts");
    expect(boot.packages).toContain("@libredb/provider-loader");
  });

  test("the providers entry exports exactly its published names", () => {
    const file = path.join(REPOSITORY_ROOT, "src", "exports", "providers.ts");
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const names = source.statements
      .filter(ts.isExportDeclaration)
      .flatMap((declaration) => {
        const clause = declaration.exportClause;
        if (clause === undefined || !ts.isNamedExports(clause)) throw new Error("an export * names no published name");
        return clause.elements.map((element) => element.name.text);
      })
      .sort();
    expect(source.statements.filter((statement) => !ts.isExportDeclaration(statement))).toEqual([]);
    expect(names).toEqual(
      [
        "admitBundledProviders",
        "createDatabaseProvider",
        "getOrCreateProvider",
        "isProviderPackageOpenFailure",
        "LibraryAdmissionSummary",
        "withOneShotTunnel",
        "writeObjectRequest",
        "removeProvider",
        "clearProviderCache",
        "getProviderCacheStats",
        "createLLMProvider",
        "getDefaultProvider",
        "resetDefaultProvider",
      ].sort(),
    );
  });
});
