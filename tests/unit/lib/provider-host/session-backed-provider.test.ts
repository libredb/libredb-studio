/**
 * The published library's session-backed provider (src/lib/provider-host/session-backed-provider.ts): the providers
 * entry's `createDatabaseProvider` answers an engine a provider package serves with an object of the published
 * `DatabaseProvider` shape over one session of its own, each member read through the caller facade Studio's route of
 * that call reads through, a member whose call the session does not offer absent where the shape makes it optional and
 * refused by name, not-sent, where it is required.
 *
 * This file runs under Bun, in one process: the server catalog's and the host core's slots are the process's, so each
 * case reads the state the case before it left, in order. The planted packages are the session fixture's
 * (tests/helpers/package-session-fixture.ts), written into a scratch providers directory under the system's temporary
 * directory by its real path and admitted through boot admission, whose hooks each case sets. The census reads the
 * manifest of every package `distribution/bundled-providers.json` lists and pairs it with a recording implementation in
 * memory, so no engine is named here. The SSH tunnel module is stood in for: a dial answers a local end on the loopback
 * address and records the far end, so no case opens a socket. No file mode, link or line ending is relied on, and
 * nothing awaits a timer, so every platform reaches the same step.
 */
// oxlint-disable no-await-in-loop -- each member runs after the one before, so the recorded calls are read in order.
import { afterAll, beforeAll, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderImpl, TreeRequest } from "@libredb/provider-sdk/calls";
import type { ObjectModel, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { createDatabaseProvider, withOneShotTunnel } from "@/exports/providers";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import {
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  FacetNotOfferedError,
  PackageEngineUnsupportedError,
  QueryError,
  StudioTimeoutRefusal,
} from "@/lib/db/errors";
import { openDeadlineSentence } from "@/lib/db/connect-budget";
import { prepareHostPage } from "@/lib/db/host-paging";
import { clearProviderCache } from "@/lib/db/factory";
import {
  declaredSessionModel,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
  servedPackage,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseProvider, MonitoringOptions } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, HOST_CORE_KEY, HostCoreBootOrderError, installHostCore } from "@/lib/provider-host/instance";
import { PACKAGE_SENTENCE_WITHHELD } from "@/lib/db/operations/provider-text";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { supportsQueryCancel } from "@/lib/db/query-cancel";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import type { DatabaseConnection } from "@/lib/types";
import { bundledProviderPackages } from "../../../../scripts/bundled-providers";
import {
  admittedFor,
  plantedPresentation,
  presenting,
  VALIDATOR,
  withHostPaging,
} from "../../../helpers/package-catalog";
import { CELL_BIG_DIGITS, legacyRow, TAGGED_COLUMNS, taggedRow } from "../../../helpers/package-cells";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

/** One object kind: a relation with columns and, where `hasSource`, a source. */
function kindOf(id: string, hasSource: boolean): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: id,
    labelPlural: `${id}s`,
    hasSource,
    sourceLanguage: hasSource ? "sql" : null,
    hasColumns: true,
    acceptsSourceEdits: false,
    childKinds: [],
    attachedTo: null,
    acceptsRowWrites: false,
    enumeratedBy: null,
    countIsListing: false,
    machineNames: null,
    group: null,
  };
}

/** A tree with one container level and a kind with source, walked by key pages too: names no engine of Studio's. */
const MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("item", true)],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
  keyScan: {
    defaultCount: 20,
    maxCount: 50,
    separator: "/",
    cursor: "decimal",
    pattern: "prefix",
    totalScope: "none",
  },
};

/** The maintenance the full package declares: an analyze that previews, per entity or over the whole database. */
const MAINTENANCE_SPECS = [
  {
    operation: "analyze",
    label: "Analyze",
    perEntity: true,
    global: true,
    preview: true,
    title: null,
    description: null,
    confirmation: null,
    kinds: null,
  },
];

/** The presentation the full package declares, its labels marked at run time. */
const PRESENTATION = plantedPresentation();

/** A package offering every facet, its statements on a read-only statement session too, and a declared caution. */
const FULL = "acmesbfull";
/** The same package with its words granted. */
const WORDS = "acmesbwords";
/** A package offering nothing but its statements and its health. */
const BARE = "acmesbbare";
/** A package whose engine takes an SSH tunnel, granted by its register row. */
const TUNNEL = "acmesbtunnel";
/** A package whose engine states that Studio writes its pages (clause S-25), its grammar reviewed by its register row. */
const PAGED_PACKAGE: SessionPackage = {
  name: "@acme/provider-sb-paged",
  engine: "acmesbpaged",
  edit: withHostPaging(),
};
const offeringEverything = {
  offered: [
    "console.cancel",
    "objects.tree",
    "objects.source",
    "objects.keyScan",
    "monitoring.panel",
    "maintenance.run",
    "maintenance.preview",
  ],
  honours: ["readOnly"],
  edit: (engine: Record<string, Record<string, unknown>>) => {
    engine.objects = structuredClone(MODEL) as never;
    (engine.facets.monitoring as Record<string, unknown>).tables = "offered";
    engine.facets.maintenance = ["analyze"] as never;
    engine.facets.maintenanceSpecs = structuredClone(MAINTENANCE_SPECS) as never;
    engine.cautions = [{ id: "empty-map", sentence: "No register map is declared." }] as never;
    presenting(PRESENTATION)(engine as never);
  },
};

/** The far end of each dial of the stood-in tunnel module, and each of its tunnels' closes, in order. */
const tunnelEvents: string[] = [];
const TUNNEL_LOCAL_PORT = 54_321;
const realTunnel = { ...(await import("@/lib/ssh/tunnel")) };
mock.module("@/lib/ssh/tunnel", () => ({
  ...realTunnel,
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number) => {
    tunnelEvents.push(`dial ${host}:${port}`);
    return {
      localHost: "127.0.0.1",
      localPort: TUNNEL_LOCAL_PORT,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        tunnelEvents.push("tunnel close");
      },
    };
  },
}));

const providers = scratchDirectory("libredb-session-backed-provider-test-");

beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [
      { name: "@acme/provider-sb-full", engine: FULL, ...offeringEverything },
      { name: "@acme/provider-sb-words", engine: WORDS, ...offeringEverything },
      { name: "@acme/provider-sb-bare", engine: BARE },
      PAGED_PACKAGE,
      {
        name: "@acme/provider-sb-tunnel",
        engine: TUNNEL,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          engine.connection.sshTunnel = { offered: true };
        },
      },
    ],
    {
      [FULL]: { agentExecution: true },
      [WORDS]: { agentExecution: true, ownWords: "scrubbed" },
      [TUNNEL]: { sshTunnel: null },
      [PAGED_PACKAGE.engine]: { grammarSha256: declaredGrammarSha256(PAGED_PACKAGE) },
    },
  );
});

afterAll(async () => {
  await clearProviderCache();
  forgetHostCore();
  forgetServerCatalog();
  removeScratch(providers);
});

/** What `run` rejected with; fails when it resolves. */
async function rejection(run: () => unknown): Promise<unknown> {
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

/** What a package's hooks saw, by call name. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
}

/** A result source answering `rows` under `columns`, two unless given, in batches no larger than the pump asks for. */
function source(
  rows: unknown[][],
  columns: readonly { name: string; type?: string }[] = [{ name: "key" }, { name: "value", type: "text" }],
) {
  let at = 0;
  return {
    columns,
    next: (limit: { maxRows: number }) => {
      const batch = rows.slice(at, at + limit.maxRows);
      at += batch.length;
      return Promise.resolve({ rows: batch, done: at >= rows.length });
    },
    close: () => Promise.resolve(),
  };
}

/** What each tree action answers unless a case gives its own. */
function treeAnswer(request: TreeRequest): unknown {
  switch (request.action) {
    case "containers":
      return { containers: [{ path: ["s1"], name: "s1", level: 0 }] };
    case "count":
      return { counts: { item: { count: 1 } } };
    case "list":
      return { objects: [{ path: ["s1", "thing"], name: "thing", kind: "item" }] };
    case "describe":
      return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };
    case "describeMany":
      return { details: [] };
  }
}

/** The answers each hook gives unless a case gives its own. */
type Answers = Partial<Record<string, (...args: unknown[]) => unknown>>;

/** Hooks for `engine`'s package recording each call by name; `answers` replaces an answer by the hook's name. */
function hooksFor(engine: string, answers: Answers = {}): Seen {
  const seen: Seen = { calls: [] };
  const defaults: Record<string, (...args: unknown[]) => unknown> = {
    open: () =>
      Promise.resolve({ handle: { session: randomUUID() }, engineUser: "reader", cautions: [{ id: "empty-map" }] }),
    close: () => Promise.resolve(),
    health: () =>
      Promise.resolve({
        activeConnections: 2,
        databaseSize: "1 MB",
        cacheHitRatio: "99%",
        slowQueries: [],
        activeSessions: [],
      }),
    execute: () =>
      Promise.resolve({
        results: [source([["alpha", 1]])],
        warnings: [],
        executionTimeMs: 3,
        pageApplied: false,
      }),
    tree: (_handle, request) => Promise.resolve(treeAnswer(request as TreeRequest)),
    source: (_handle, request) =>
      Promise.resolve({
        path: (request as { path: string[] }).path,
        kind: (request as { kind: string }).kind,
        parts: [
          {
            id: "definition",
            label: "Definition",
            text: "SELECT 1",
            language: "sql",
            form: "complete",
            origin: "stored",
            edit: { offered: false, reason: "read only" },
          },
        ],
      }),
    keyScan: () => Promise.resolve({ keys: ["a/b"], cursor: "0", types: {}, total: 0 }),
    panel: (_handle, request) =>
      Promise.resolve(
        (request as { panel: string }).panel === "overview"
          ? {
              overview: {
                version: "1",
                uptime: "1 day",
                maxConnections: 10,
                databaseSize: "1 MB",
                tableCount: 1,
                indexCount: 0,
              },
            }
          : { tables: [] },
      ),
    run: () => Promise.resolve({ success: true, executionTime: 5, message: "analyzed" }),
    preview: () => Promise.resolve({ summary: "reads 12 pages", facts: [] }),
  };
  const hooks: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [name, answer] of Object.entries({ ...defaults, ...answers })) {
    hooks[name] = (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return (answer as (...args: unknown[]) => unknown)(...args);
    };
  }
  setHooks(engine, hooks);
  return seen;
}

/** The names of the calls `seen` recorded. */
const names = (seen: Seen) => seen.calls.map(({ name }) => name);

/** The request `seen` recorded for its call `name`, the hook's second argument. */
function requestOf(seen: Seen, name: string): unknown {
  return seen.calls.find((call) => call.name === name)?.args[1];
}

/** A connection of `type` with its own id and a password generated at run time. */
function connectionOf(type: string, extra: Record<string, unknown> = {}): DatabaseConnection {
  return {
    id: `session-backed-${randomUUID()}`,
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

/** Whether `error` is a `DatabaseError` marked not-sent. */
function notSent(error: unknown): boolean {
  return error instanceof DatabaseError && error.outcome === "not-sent";
}

describe("the published library's session-backed provider", () => {
  test("a package engine's provider reaches the host core call of each member: its statement, its tree with counts and descriptions, its source, its key scan, its health, each panel and its maintenance", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    const provider = await createDatabaseProvider(connection);
    expect(Object.isFrozen(provider)).toBe(true);
    expect(provider.type).toBe(FULL as never);
    expect(provider.config).toBe(connection);
    expect(provider.isConnected()).toBe(false);
    // Built, not connected: nothing reached the package.
    expect(names(seen)).toEqual([]);
    const engine = servedEngineRecord(FULL);
    expect(provider.getCapabilities()).toEqual(
      recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session.calls),
    );
    expect(provider.getLabels()).toEqual(PRESENTATION.labels as never);
    expect(provider.prepareQuery("SELECT 1", { limit: 10, offset: 20 })).toEqual({
      query: "SELECT 1",
      wasLimited: false,
      limit: 10,
      offset: 20,
    });
    provider.validate();

    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    expect(provider.engineUser?.()).toBe("reader");
    expect(await provider.testConnectionWarnings?.()).toEqual([{ message: "No register map is declared." }]);

    const result = await provider.query("SELECT 1", undefined, "run-1");
    expect(result.rows).toEqual([{ key: "alpha", value: 1 }]);
    expect(result.fields).toEqual(["key", "value"]);
    // The host's page: one row past the default page, as the query route asks it.
    expect(requestOf(seen, "execute")).toEqual({
      statement: "SELECT 1",
      page: { limit: 501, offset: 0 },
      runId: "run-1",
    });

    expect(await provider.listContainers()).toEqual([{ path: ["s1"], name: "s1", level: 0 }]);
    expect(await provider.countObjects(["s1"])).toEqual({ item: { count: 1 } });
    expect(await provider.listObjects(["s1"], "item")).toEqual([
      { path: ["s1", "thing"], name: "thing", kind: "item" },
    ]);
    expect((await provider.describeObject(["s1", "thing"], "item")).columns).toEqual([]);
    expect(await provider.describeObjects(["s1"], "item", 5)).toEqual({ details: [] });
    // A description of every object with no limit sends none.
    expect(await provider.describeObjects(["s1"], "item")).toEqual({ details: [] });
    const treeRequests = seen.calls.filter(({ name }) => name === "tree").map(({ args }) => args[1] as TreeRequest);
    expect(treeRequests.map(({ action }) => action)).toEqual([
      "containers",
      "count",
      "list",
      "describe",
      "describeMany",
      "describeMany",
    ]);
    expect(treeRequests.slice(4)).toEqual([
      { action: "describeMany", container: ["s1"], kind: "item", limit: 5 },
      { action: "describeMany", container: ["s1"], kind: "item" },
    ]);

    expect((await provider.readObjectSource?.(["s1", "thing"], "item"))?.parts[0]).toMatchObject({ text: "SELECT 1" });
    expect(requestOf(seen, "source")).toEqual({ path: ["s1", "thing"], kind: "item" });
    expect(await provider.scanKeysPage?.({ cursor: "0", pattern: "a/", count: 10 })).toMatchObject({
      keys: ["a/b"],
      cursor: "0",
    });
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: "0", pattern: "a/", count: 10 });

    expect((await provider.getHealth()).activeConnections).toBe(2);
    expect((await provider.getOverview()).version).toBe("1");
    expect(await provider.getTableStats({ schema: "s1" })).toEqual([]);
    const dashboard = await provider.getMonitoringData({} as MonitoringOptions);
    expect(dashboard.overview?.version).toBe("1");
    expect(dashboard.tables).toEqual([]);
    const panels = seen.calls.filter(({ name }) => name === "panel").map(({ args }) => args[1]);
    expect(panels.slice(0, 2)).toEqual([{ panel: "overview" }, { panel: "tables", schema: "s1" }]);

    // The package is granted no words, so the run's sentence is Studio's.
    expect(await provider.runMaintenance("analyze", "thing", "s1")).toEqual({
      success: true,
      executionTime: 5,
      message: PACKAGE_SENTENCE_WITHHELD,
    });
    expect(requestOf(seen, "run")).toEqual({ operation: "analyze", target: "thing", container: "s1" });
    expect((await provider.previewMaintenance?.("analyze", ["s1", "thing"]))?.summary).toBe(PACKAGE_SENTENCE_WITHHELD);
    expect(requestOf(seen, "preview")).toEqual({ operation: "analyze", path: ["s1", "thing"] });

    await provider.disconnect();
    expect(provider.isConnected()).toBe(false);
    expect(names(seen).filter((name) => name === "open" || name === "close")).toEqual(["open", "close"]);
  });

  test("a host-paged engine's library provider prepares what Studio's page writer prepares", async () => {
    const { paging } = servedEngineRecord(PAGED_PACKAGE.engine);
    if (paging === null) throw new Error("the planted engine states no paging its register row reviewed");
    const provider = await createDatabaseProvider(connectionOf(PAGED_PACKAGE.engine));
    expect(provider.getCapabilities().supportsResultPagination).toBe(true);
    const page = { limit: 500, offset: 500 };
    const prepared = provider.prepareQuery("SELECT * FROM t", page);
    expect(prepared).toEqual(prepareHostPage(paging, "SELECT * FROM t", page));
    expect(prepared.wasLimited).toBe(true);
    expect(prepared.query).not.toBe("SELECT * FROM t");
    // Every row, and a statement the writer does not bound, are prepared as the writer prepares them too.
    expect(provider.prepareQuery("SELECT * FROM t", { unlimited: true })).toEqual(
      prepareHostPage(paging, "SELECT * FROM t", { unlimited: true }),
    );
    expect(provider.prepareQuery("DELETE FROM t")).toEqual(prepareHostPage(paging, "DELETE FROM t"));

    // A host that pages as the published shape pages, prepare then query, sends the page the writer wrote.
    const seen = hooksFor(PAGED_PACKAGE.engine);
    await provider.connect();
    try {
      await provider.query(prepared.query, undefined, "run-paged");
      expect(requestOf(seen, "execute")).toEqual({
        statement: prepared.query,
        page: { unlimited: true },
        runId: "run-paged",
      });
    } finally {
      await provider.disconnect();
    }
  });

  test("a member whose call the package does not offer is absent where the published shape makes it optional, and refused as not offered and not-sent where it is required", async () => {
    const seen = hooksFor(BARE);
    const provider = await createDatabaseProvider(connectionOf(BARE));
    for (const member of [
      "readObjectSource",
      "scanKeysPage",
      "previewMaintenance",
      "queryReadOnly",
      "testConnectionWarnings",
    ] as const) {
      expect(provider[member]).toBeUndefined();
    }
    // An engine that declares no labels is refused by name.
    expect(await rejection(() => provider.getLabels())).toBeInstanceOf(PackageEngineUnsupportedError);
    await provider.connect();
    const required: (() => Promise<unknown>)[] = [
      () => provider.listContainers(),
      () => provider.countObjects(["s1"]),
      () => provider.listObjects(["s1"], "item"),
      () => provider.describeObject(["s1", "thing"], "item"),
      () => provider.describeObjects(["s1"], "item"),
      () => provider.getOverview(),
      () => provider.getPerformanceMetrics(),
      () => provider.getSlowQueries(),
      () => provider.getActiveSessions(),
      () => provider.getTableStats(),
      () => provider.getIndexStats(),
      () => provider.getStorageStats(),
      () => provider.getMonitoringData({}),
      () => provider.runMaintenance("analyze"),
    ];
    for (const read of required) {
      const refused = await rejection(read);
      expect(refused).toBeInstanceOf(FacetNotOfferedError);
      expect(notSent(refused)).toBe(true);
    }
    // Only the open reached the package.
    expect(names(seen)).toEqual(["open"]);
    await provider.disconnect();
  });

  test("a member called before connect is refused as not connected, and each provider opens and closes a session of its own", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    const first = await createDatabaseProvider(connection);
    for (const read of [() => first.query("SELECT 1"), () => first.listContainers(), () => first.getHealth()]) {
      const refused = await rejection(read);
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as Error).message).toBe("Provider is not connected. Call connect() first.");
      expect(notSent(refused)).toBe(true);
    }
    expect(names(seen)).toEqual([]);

    // Two providers of one connection id each open a session of their own.
    const second = await createDatabaseProvider(connection);
    await first.connect();
    await first.connect();
    await second.connect();
    expect(names(seen)).toEqual(["open", "open"]);
    await first.disconnect();
    await first.disconnect();
    expect(names(seen)).toEqual(["open", "open", "close"]);
    expect(first.isConnected()).toBe(false);
    expect((await second.query("SELECT 1")).rows).toHaveLength(1);
    await second.disconnect();
    expect(names(seen)).toEqual(["open", "open", "close", "execute", "close"]);

    // A failed open is answered as the open's failure, not-sent, and the provider stays unconnected.
    const failing = connectionOf(FULL);
    hooksFor(FULL, { open: () => Promise.reject(new Error(`no route to ${failing.password}`)) });
    const unopened = await createDatabaseProvider(failing);
    const failed = await rejection(() => unopened.connect());
    expect(failed).toBeInstanceOf(ConnectionError);
    expect(notSent(failed)).toBe(true);
    expect(textsOf(failed)).not.toContain(failing.password as string);
    expect(unopened.isConnected()).toBe(false);
  });

  test("a connect its engine's connect budget ends is answered as Studio's deadline, not-sent, and logged as no failure of the package's", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    jest.useFakeTimers();
    try {
      for (const engine of [FULL, WORDS]) {
        let called!: () => void;
        const reached = new Promise<void>((resolve) => {
          called = resolve;
        });
        // An open that never answers: only the open's deadline ends it.
        hooksFor(engine, {
          open: () => {
            called();
            return new Promise(() => undefined);
          },
        });
        const provider = await createDatabaseProvider(connectionOf(engine));
        const connecting = rejection(() => provider.connect());
        await reached;
        const budget = packageConnectBudget(servedEngineRecord(engine));
        jest.advanceTimersByTime(budget);
        const expired = await connecting;
        expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
        expect((expired as Error).message).toBe(openDeadlineSentence(budget));
        expect(notSent(expired)).toBe(true);
        expect(provider.isConnected()).toBe(false);
      }
      expect(error).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      error.mockRestore();
    }
  });

  test("a disconnect while the open is in flight overtakes it: the session the package answers afterwards is closed, and connect is refused not-sent", async () => {
    let called!: () => void;
    const reached = new Promise<void>((resolve) => {
      called = resolve;
    });
    let release!: (answer: unknown) => void;
    const answered = new Promise((resolve) => {
      release = resolve;
    });
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const seen = hooksFor(FULL, {
      open: () => {
        called();
        return answered;
      },
      close: () => {
        closed();
        return Promise.resolve();
      },
    });
    const provider = await createDatabaseProvider(connectionOf(FULL));
    const connecting = rejection(() => provider.connect());
    await reached;
    await provider.disconnect();
    expect(provider.isConnected()).toBe(false);
    const overtaken = await connecting;
    expect(overtaken).toBeInstanceOf(ConnectionError);
    expect(notSent(overtaken)).toBe(true);

    // The package answers its session after the disconnect: the host closes it, and the provider stays unconnected.
    release({ handle: { session: randomUUID() }, engineUser: "reader" });
    await closing;
    expect(names(seen)).toEqual(["open", "close"]);
    expect(provider.isConnected()).toBe(false);
  });

  test("a connection the open check refuses is refused not-sent before the package's open is called", async () => {
    const seen = hooksFor(FULL);
    const refused = await rejection(() => createDatabaseProvider(connectionOf(FULL, { port: 70_000 })));
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect(notSent(refused)).toBe(true);
    expect(names(seen)).toEqual([]);
  });

  test("query() answers a package engine's blob as a Buffer and its 64-bit integer as its digits, as the query route does, and queryReadOnly as a legacy provider's result", async () => {
    hooksFor(FULL, {
      execute: () =>
        Promise.resolve({
          results: [source([taggedRow()], TAGGED_COLUMNS)],
          warnings: [],
          executionTimeMs: 3,
          pageApplied: false,
        }),
    });
    try {
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      const result = await provider.query("SELECT 1");
      const [row] = result.rows as Record<string, unknown>[];
      expect(Buffer.isBuffer(row?.blob)).toBe(true);
      expect(row?.big).toBe(CELL_BIG_DIGITS);
      // The query route's body: a legacy provider's row of the same data, a non-finite number written as its word.
      expect(result.rows).toEqual(rowsWithNonFiniteWords([legacyRow()]));
      expect(result.fields).toEqual(TAGGED_COLUMNS.map((column) => column.name));
      await provider.disconnect();

      // A read-only statement session answers a legacy provider's row itself, its non-finite numbers left numbers.
      const readOnly = await createDatabaseProvider(connectionOf(FULL), {}, { readOnly: true, sendsStatements: true });
      await readOnly.connect();
      const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
      const answered = await readOnly.queryReadOnly?.("SELECT 1", budget);
      const [readOnlyRow] = (answered?.rows ?? []) as Record<string, unknown>[];
      expect(Buffer.isBuffer(readOnlyRow?.blob)).toBe(true);
      expect(answered?.rows).toEqual([legacyRow()]);
      await readOnly.disconnect();
    } finally {
      hooksFor(FULL);
    }
  });

  test("a provider built as a read-only statement session answers queryReadOnly on its own session, one built otherwise refuses it in the legacy words, and an engine that offers none has no such member", async () => {
    const seen = hooksFor(FULL);
    const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
    const readOnly = await createDatabaseProvider(connectionOf(FULL), {}, { readOnly: true, sendsStatements: true });
    await readOnly.connect();
    const answered = await readOnly.queryReadOnly?.("SELECT 1", budget);
    expect(answered?.rows).toEqual([{ key: "alpha", value: 1 }]);
    expect(requestOf(seen, "execute")).toMatchObject({
      statement: "SELECT 1",
      readOnly: { budget: { maxRows: 10, maxBytes: 1_000_000 } },
    });
    // The open's context: a read-only statement session.
    expect(seen.calls[0]?.args[0]).toMatchObject({ policy: { readOnly: true, sendsStatements: true } });
    await readOnly.disconnect();

    const writable = await createDatabaseProvider(connectionOf(FULL));
    await writable.connect();
    const refused = await rejection(() => writable.queryReadOnly?.("SELECT 1", budget));
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toBe(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(notSent(refused)).toBe(true);
    await writable.disconnect();

    // An engine that offers no read-only statements is refused a read-only statement session by name at the build,
    // not-sent, before its package is called; read-only alone builds a provider with no such member.
    const bareSeen = hooksFor(BARE);
    const notOffered = await rejection(() =>
      createDatabaseProvider(connectionOf(BARE), {}, { readOnly: true, sendsStatements: true }),
    );
    expect(notOffered).toBeInstanceOf(FacetNotOfferedError);
    expect((notOffered as FacetNotOfferedError).facet).toBe("console");
    expect((notOffered as FacetNotOfferedError).operation).toBe("execute");
    expect((notOffered as Error).message).toBe(
      "This connection's provider package takes no read-only execute (its console.execute does not honour readOnly), so Studio builds no provider that sends statements on a read-only session of it.",
    );
    expect(notSent(notOffered)).toBe(true);
    const bare = await createDatabaseProvider(connectionOf(BARE), {}, { readOnly: true });
    expect(bare.queryReadOnly).toBeUndefined();
    expect(names(bareSeen)).toEqual([]);
  });

  test("a refused list of cautions the open answered is logged once per open session, however often testConnectionWarnings is called", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(FULL, {
        open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions: [{ id: "no-such-caution" }] }),
      });
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      const first = await provider.testConnectionWarnings?.();
      const second = await provider.testConnectionWarnings?.();
      expect(first).toHaveLength(1);
      expect(second).toEqual(first);
      expect(error).toHaveBeenCalledTimes(1);
      await provider.disconnect();
    } finally {
      error.mockRestore();
    }
  });

  test("a package offering console.cancel is cancelled from the library: cancelQuery sends its cancel the run id query sent, and supportsQueryCancel answers as getCapabilities does", async () => {
    let executing: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      executing = resolve;
    });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen = hooksFor(FULL, {
      execute: async () => {
        executing();
        await released;
        return { results: [source([])], warnings: [], executionTimeMs: 3, pageApplied: false };
      },
      cancel: () => {
        release();
        return Promise.resolve({ cancelled: true });
      },
    });
    const connection = connectionOf(FULL);
    const provider = await createDatabaseProvider(connection);
    expect(provider.getCapabilities().supportsQueryCancel).toBe(true);
    expect(supportsQueryCancel(provider)).toBe(true);
    if (!supportsQueryCancel(provider)) throw new Error("the provider has no cancelQuery");
    await provider.connect();

    // The query blocks in the package's execute until the cancel reaches the package with the run id it was sent.
    const queryId = randomUUID();
    const running = provider.query("SELECT 1", undefined, queryId);
    await started;
    expect(await provider.cancelQuery(queryId)).toBe(true);
    expect((await running).rows).toEqual([]);
    expect(requestOf(seen, "execute")).toMatchObject({ runId: queryId });
    expect(requestOf(seen, "cancel")).toEqual({ runId: queryId });
    expect(names(seen)).toEqual(["open", "execute", "cancel"]);

    // A run the engine did not stop answers false; a failure of the cancel is answered as the cancel route answers it,
    // the connection's credential withheld.
    hooksFor(FULL, { cancel: () => Promise.resolve({ cancelled: false }) });
    expect(await provider.cancelQuery(randomUUID())).toBe(false);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(FULL, { cancel: () => Promise.reject(new Error(`lost ${connection.password}`)) });
      const failed = await rejection(() => provider.cancelQuery(randomUUID()));
      expect((failed as Error).message).toBe(
        "The provider package's cancel failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(textsOf(failed)).not.toContain(connection.password as string);
      expect(error.mock.calls.map(([message]) => message)).toEqual(["A provider package's cancel failed"]);
    } finally {
      error.mockRestore();
    }
    await provider.disconnect();

    // Before connect the cancel is refused as not connected, not-sent.
    const unconnected = await createDatabaseProvider(connectionOf(FULL));
    if (!supportsQueryCancel(unconnected)) throw new Error("the provider has no cancelQuery");
    const refused = await rejection(() => unconnected.cancelQuery(randomUUID()));
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect(notSent(refused)).toBe(true);

    // A package that does not offer console.cancel: no member, and supportsQueryCancel false, as getCapabilities says.
    const bare = await createDatabaseProvider(connectionOf(BARE));
    expect(bare.getCapabilities().supportsQueryCancel).toBe(false);
    expect(supportsQueryCancel(bare)).toBe(false);
    expect((bare as { cancelQuery?: unknown }).cancelQuery).toBeUndefined();
  });

  test("an out-of-range describeObjects limit or scanKeysPage count is refused in the routes' words, not-sent, before the package is called", async () => {
    const seen = hooksFor(FULL);
    const provider = await createDatabaseProvider(connectionOf(FULL));
    await provider.connect();
    const refusals: [() => Promise<unknown>, string][] = [
      ...[0, -1, 1.5, Number.NaN].map((limit): [() => Promise<unknown>, string] => [
        () => provider.describeObjects(["s1"], "item", limit),
        '"limit" must be a positive integer',
      ]),
      ...[0, -1, 1.5, Number.NaN].map((count): [() => Promise<unknown>, string] => [
        () => provider.scanKeysPage?.({ cursor: "0", count }) ?? Promise.resolve(),
        '"count" must be a positive integer',
      ]),
      [
        () => provider.scanKeysPage?.({ cursor: "0", count: 51 }) ?? Promise.resolve(),
        '"count" must be at most 50, which is the batch size this engine declares',
      ],
    ];
    for (const [read, sentence] of refusals) {
      const refused = await rejection(read);
      expect(refused).toBeInstanceOf(QueryError);
      expect((refused as Error).message).toBe(sentence);
      expect(notSent(refused)).toBe(true);
    }
    expect(names(seen)).toEqual(["open"]);
    // The bounds themselves pass.
    await provider.describeObjects(["s1"], "item", 1);
    await provider.scanKeysPage?.({ cursor: "0", count: 50 });
    expect(names(seen)).toEqual(["open", "tree", "keyScan"]);
    await provider.disconnect();
  });

  test("the library's provider is built and connected inside the library's own withOneShotTunnel, its open handed the tunnel's local end and far end, and closed before the tunnel", async () => {
    const contexts: { connection: { host?: string; port?: number }; tunnelFarEnd?: unknown }[] = [];
    const seen = hooksFor(TUNNEL, {
      open: (ctx) => {
        contexts.push(ctx as (typeof contexts)[number]);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
    });
    tunnelEvents.length = 0;
    const connection = connectionOf(TUNNEL, {
      port: 7001,
      sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
    });
    const rows = await withOneShotTunnel(connection, async (effective) => {
      const provider = await createDatabaseProvider(effective);
      await provider.connect();
      try {
        return (await provider.query("SELECT 1")).rows;
      } finally {
        await provider.disconnect();
      }
    });
    expect(rows).toHaveLength(1);
    expect(names(seen)).toEqual(["open", "execute", "close"]);
    expect(tunnelEvents).toEqual(["dial sessions.local:7001", "tunnel close"]);
    const [ctx] = contexts;
    expect([ctx?.connection.host, ctx?.connection.port]).toEqual(["127.0.0.1", TUNNEL_LOCAL_PORT]);
    expect(ctx?.tunnelFarEnd).toEqual({ host: "sessions.local", port: 7001 });
  });

  test("a package's failure in a member is answered as Studio's routes answer it, and a text that holds the connection's credential is withheld", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine);
        const password = connection.password as string;
        const leak = () => Promise.reject(new Error(`authentication failed for ${password}`));
        hooksFor(engine, { execute: leak, tree: leak, panel: leak, run: leak, health: leak, source: leak });
        const provider = await createDatabaseProvider(connection);
        await provider.connect();
        for (const member of [
          () => provider.query("SELECT 1"),
          () => provider.listContainers(),
          () => provider.readObjectSource?.(["s1", "thing"], "item"),
          () => provider.getHealth(),
          () => provider.getOverview(),
          () => provider.runMaintenance("analyze"),
        ]) {
          const failed = await rejection(member);
          expect(textsOf(failed)).not.toContain(password);
          if (engine === FULL) {
            // A package granted no words: Studio's sentence naming the call, never the package's.
            expect((failed as Error).message).toContain("the server's log holds its words");
          }
        }
        await provider.disconnect();
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a sentence a package writes in an answer reaches the host as Studio's routes answer it, under the record's grant of its words", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine);
        const password = connection.password as string;
        // A sentence of the package's own words, and one that holds the connection's credential.
        const said = `the server said ${randomUUID()}`;
        const leaked = `the server named ${password}`;
        hooksFor(engine, {
          tree: (_handle, request) =>
            Promise.resolve(
              (request as TreeRequest).action === "count"
                ? { counts: { item: { unavailable: leaked } } }
                : (request as TreeRequest).action === "describeMany"
                  ? { details: [], truncated: { limit: 1, reason: said } }
                  : { detail: { path: ["s1", "thing"], columns: [], indexes: { unavailable: said }, foreignKeys: [] } },
            ),
          source: () =>
            Promise.resolve({
              path: ["s1", "thing"],
              kind: "item",
              parts: [{ id: "definition", label: "Definition", unavailable: said }],
            }),
          keyScan: () =>
            Promise.resolve({ keys: [], cursor: "0", types: {}, total: 0, skipped: { count: 1, reason: said } }),
          run: () => Promise.resolve({ success: true, executionTime: 1, message: said }),
          preview: () => Promise.resolve({ summary: said, facts: [] }),
          panel: () =>
            Promise.resolve({
              overview: {
                version: "1",
                uptime: "1 day",
                maxConnections: 10,
                databaseSize: "1 MB",
                tableCount: 1,
                indexCount: 0,
                tableCountSampledFrom: said,
              },
            }),
        });
        const provider = await createDatabaseProvider(connection);
        await provider.connect();
        const sentences = [
          (await provider.countObjects(["s1"])).item,
          (await provider.describeObject(["s1", "thing"], "item")).indexes,
          (await provider.describeObjects(["s1"], "item")).truncated?.reason,
          (await provider.readObjectSource?.(["s1", "thing"], "item"))?.parts[0],
          (await provider.scanKeysPage?.({ cursor: "0", count: 1 }))?.skipped?.reason,
          (await provider.runMaintenance("analyze")).message,
          (await provider.previewMaintenance?.("analyze", ["s1", "thing"]))?.summary,
          (await provider.getOverview()).tableCountSampledFrom,
          (await provider.getMonitoringData({ includeTables: false })).overview?.tableCountSampledFrom,
        ];
        await provider.disconnect();
        const answered = JSON.stringify(sentences);
        expect(answered).not.toContain(password);
        // Granted its words, the package's sentence reaches the host through core's scrub; granted none, Studio's.
        expect(answered.includes(said)).toBe(engine === WORDS);
      }
    } finally {
      warn.mockRestore();
    }
  });
});

/** The recording implementation of a bundled package: each call records its name and answers nothing it would admit. */
function recordingImpl(manifest: ProviderManifest, seen: string[]): ProviderImpl<unknown> {
  const call =
    (name: string, answer: () => Promise<unknown> = () => Promise.reject(new Error("recorded"))) =>
    () => {
      seen.push(name);
      return answer();
    };
  const offered = (group: object, names: readonly string[]) =>
    Object.fromEntries(
      names.filter((name) => (group as Record<string, unknown>)[name] === "offered").map((name) => [name, call(name)]),
    );
  const { calls } = manifest;
  return {
    open: call("open", () => Promise.resolve({ handle: { session: randomUUID() } })),
    close: call("close", () => Promise.resolve()),
    health: call("health"),
    console: { execute: call("execute"), ...offered(calls.console, ["cancel", "endScope", "transaction"]) },
    objects: offered(calls.objects, ["tree", "source", "keyScan"]),
    maintenance: offered(calls.maintenance, ["run", "preview"]),
    monitoring: offered(calls.monitoring, ["panel", "poolStats"]),
  } as unknown as ProviderImpl<unknown>;
}

/** The member of the published shape that reads each monitoring panel. */
const PANEL_MEMBERS = {
  overview: (provider: DatabaseProvider) => provider.getOverview(),
  performance: (provider: DatabaseProvider) => provider.getPerformanceMetrics(),
  slowQueries: (provider: DatabaseProvider) => provider.getSlowQueries(),
  activeSessions: (provider: DatabaseProvider) => provider.getActiveSessions(),
  tables: (provider: DatabaseProvider) => provider.getTableStats(),
  indexes: (provider: DatabaseProvider) => provider.getIndexStats(),
  storage: (provider: DatabaseProvider) => provider.getStorageStats(),
} as const;

describe("the published library's session-backed provider over the distribution's bundled packages", () => {
  test("for every package the distribution bundles, createDatabaseProvider answers its engine a provider whose members reach the calls its manifest offers, and refuses or omits the others", async () => {
    const listed = bundledProviderPackages(REPOSITORY_ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    expect(listed.packages.length).toBeGreaterThan(0);
    const seen: string[] = [];
    let register = STUDIO_GRANT_REGISTER;
    const admitted = listed.packages.map((directory) => {
      const base = path.join(REPOSITORY_ROOT, ...directory.split("/"));
      const { name, version } = JSON.parse(readFileSync(path.join(base, "package.json"), "utf8")) as {
        name: string;
        version: string;
      };
      const verdict = VALIDATOR.validate(JSON.parse(readFileSync(path.join(base, "libredb-provider.json"), "utf8")));
      if (!verdict.admitted) throw new Error(`${name}'s manifest is refused`);
      const pkg = admittedFor(name, verdict.manifest, { version });
      register = register.withPackageRows(manifestGrantRows(pkg, verdict.manifest));
      return Object.assign({}, pkg, {
        record: Object.assign({}, pkg.record, { impl: recordingImpl(verdict.manifest, seen) }),
      });
    });
    forgetServerCatalog();
    installServerCatalog(composeServerCatalog(admitted, [], register));
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const { manifest } of admitted) {
        const { calls } = manifest;
        for (const declared of manifest.engines) {
          const engine = servedEngineRecord(declared.id);
          const provider = await createDatabaseProvider(connectionOf(declared.id, { host: "127.0.0.1", port: 1 }));
          expect(provider.getCapabilities()).toEqual(recordCapabilities(engine, declaredSessionModel(engine), calls));
          expect(provider.readObjectSource === undefined).toBe(calls.objects.source !== "offered");
          expect(provider.scanKeysPage === undefined).toBe(calls.objects.keyScan !== "offered");
          expect(provider.previewMaintenance === undefined).toBe(calls.maintenance.preview !== "offered");
          expect(provider.queryReadOnly === undefined).toBe(!engine.offers.readOnlyStatements);
          expect(provider.testConnectionWarnings === undefined).toBe(!engine.offers.testCautions);
          expect(supportsQueryCancel(provider)).toBe(calls.console.cancel === "offered");

          /** Runs `member` and answers whether it reached the package's call `name`, refused not-sent where not. */
          const reaches = async (name: string, member: () => Promise<unknown>): Promise<boolean> => {
            const before = seen.length;
            const outcome = await member().then(
              () => undefined,
              (failure: unknown) => failure,
            );
            const reached = seen.slice(before).includes(name);
            if (!reached) expect(notSent(outcome)).toBe(true);
            return reached;
          };

          expect(await reaches("open", () => provider.connect())).toBe(true);
          expect(await reaches("execute", () => provider.query("x"))).toBe(true);
          expect(await reaches("health", () => provider.getHealth())).toBe(true);
          expect(await reaches("tree", () => provider.listContainers())).toBe(calls.objects.tree === "offered");
          const sourceKind = declared.objects?.objectKinds.find((kind) => kind.hasSource);
          if (provider.readObjectSource !== undefined && sourceKind !== undefined) {
            const levels = declared.objects?.containerLevels.length ?? 0;
            const sourcePath = [...Array.from({ length: levels }, (_, at) => `c${at}`), "o"];
            expect(await reaches("source", () => provider.readObjectSource?.(sourcePath, sourceKind.id) as never)).toBe(
              true,
            );
          }
          if (provider.scanKeysPage !== undefined) {
            expect(await reaches("keyScan", () => provider.scanKeysPage?.({ cursor: "0", count: 1 }) as never)).toBe(
              true,
            );
          }
          for (const [panel, read] of Object.entries(PANEL_MEMBERS)) {
            const offered =
              calls.monitoring.panel === "offered" &&
              declared.facets.monitoring[panel as keyof typeof PANEL_MEMBERS] === "offered";
            expect(await reaches("panel", () => read(provider))).toBe(offered);
          }
          expect(await reaches("run", () => provider.runMaintenance("analyze"))).toBe(
            calls.maintenance.run === "offered" && declared.facets.maintenance.includes("analyze"),
          );
          expect(await reaches("close", () => provider.disconnect())).toBe(true);
        }
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });
});

describe("the published library's host core", () => {
  test("the library installs the host core from its own composition root when it builds a package engine's provider, and refuses a core another root installed", async () => {
    const engine = bundledEngineId();
    forgetHostCore();
    await createDatabaseProvider(connectionOf(engine, { host: "127.0.0.1", port: 1 }));
    expect(installedCore()?.root).toBe("library");

    forgetHostCore();
    installHostCore(createHostCore(), "test");
    const refused = await rejection(() => createDatabaseProvider(connectionOf(engine, { host: "127.0.0.1", port: 1 })));
    expect(refused).toBeInstanceOf(HostCoreBootOrderError);
    expect((refused as Error).message).toContain("by the test composition root");
    expect((refused as Error).message).toContain("the library composition root");
    expect(installedCore()?.root).toBe("test");
  });
});

/** The first engine of the first package the distribution bundles, which the census left installed. */
function bundledEngineId(): string {
  const listed = bundledProviderPackages(REPOSITORY_ROOT);
  if (!listed.ok) throw new Error(listed.refusal);
  const [first] = listed.packages;
  if (first === undefined) throw new Error("the distribution bundles no package");
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, ...first.split("/"), "libredb-provider.json"), "utf8"),
  ) as ProviderManifest;
  return manifest.engines[0]?.id ?? "";
}
