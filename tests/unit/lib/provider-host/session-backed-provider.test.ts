/**
 * The published library's session-backed providers (src/lib/provider-host/session-backed-provider.ts): the providers
 * entry's `createDatabaseProvider` answers an engine a provider package serves with an object of the published
 * `DatabaseProvider` shape over one session of its own, and its `getOrCreateProvider` with one over the provider
 * factory's cached session of the connection, which `removeProvider`, `clearProviderCache`, `getProviderCacheStats`
 * and the idle sweep act on; each member read through the caller facade Studio's route of that call reads through, a
 * member whose call the session does not offer absent where the shape makes it optional and refused by name, not-sent,
 * where it is required.
 *
 * This file runs under Bun, in one process: the server catalog's and the host core's slots are the process's, so each
 * case reads the state the case before it left, in order. The planted packages are the session fixture's
 * (tests/helpers/package-session-fixture.ts), written into a scratch providers directory under the system's temporary
 * directory by its real path and admitted through boot admission, whose hooks each case sets. The census reads the
 * manifest of every package `distribution/bundled/package.json` lists and pairs it with a recording implementation in
 * memory, so no engine is named here. The provider factory's caches are the process's too: each case removes what it
 * opened, and the census clears them before it installs its catalog. The SSH tunnel module is stood in for: a dial
 * answers a local end on the loopback address and records the far end, and each report to the tunnel pool is recorded,
 * so no case opens a socket. No file mode, link or line ending is relied on, and
 * nothing awaits a timer, so every platform reaches the same step.
 */
// oxlint-disable no-await-in-loop -- each member runs after the one before, so the recorded calls are read in order.
import { afterAll, beforeAll, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type Column,
  KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH,
  type OpenContext,
  PAGE_MAX_BYTES,
  type ProviderImpl,
  rowsSource,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  composeCalls,
  composeMaintenance,
  type ObjectModel,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import {
  clearProviderCache,
  createDatabaseProvider,
  getOrCreateProvider,
  getProviderCacheStats,
  isProviderPackageOpenFailure,
  readObjectProfile,
  removeProvider,
  withOneShotTunnel,
} from "@/exports/providers";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import {
  ConnectionError,
  DatabaseConfigError,
  DatabaseError,
  FacetNotOfferedError,
  PackageEngineUnsupportedError,
  QueryError,
  StudioProfileRefusal,
  StudioTimeoutRefusal,
} from "@/lib/db/errors";
import { openDeadlineSentence } from "@/lib/db/connect-budget";
import { QUERY_TIMEOUT_REFUSAL } from "@/lib/db/statement-timeout";
import { RESERVED_PROVIDERS_PATH, RESERVED_STORAGE_PATH } from "@/lib/db/provider-files";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { prepareHostPage } from "@/lib/db/host-paging";
import { evictIdleProviders } from "@/lib/db/factory";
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
import type { QueryCancelProvider } from "@/lib/db/query-cancel";
import { rowsWithNonFiniteWords } from "@/lib/api/non-finite-rows";
import type { DatabaseConnection } from "@/lib/types";
import { bundledPackages } from "../../../../scripts/bundled-set.mjs";
import {
  admittedFor,
  plantedPresentation,
  presenting,
  VALIDATOR,
  withHostPaging,
} from "../../../helpers/package-catalog";
import { CELL_BIG_DIGITS, legacyRow, TAGGED_COLUMNS, taggedRow } from "../../../helpers/package-cells";
import {
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../../helpers/package-vector-result";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { takeReservedScratch } from "../../../helpers/reserved-file-paths";
import { withStudioVersion } from "../../../helpers/studio-version";

/** Whether `provider` holds a `cancelQuery` member, as a provider that can cancel a running statement does. */
function hasCancelQuery(provider: object): provider is QueryCancelProvider {
  return typeof (provider as { cancelQuery?: unknown }).cancelQuery === "function";
}

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

/** One object kind: a relation with columns and, where `hasSource`, a source. */
function kindOf(id: string, hasSource: boolean): ObjectModel["objectKinds"][number] {
  return {
    id,
    role: "relation",
    label: id,
    labelPlural: `${id}s`,
    ...(hasSource ? { sourceLanguage: "sql" } : {}),
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
  };
}

/** A tree with one container level and a kind with source, walked by key pages too: names no engine of Studio's. */
const MODEL: ObjectModel = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [kindOf("item", true)],
  containersNameKinds: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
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
    confirmation: null,
    kinds: null,
  },
];

/** The presentation the full package declares, its labels marked at run time. */
const PRESENTATION = plantedPresentation();

/**
 * A package offering every facet, its statements on a read-only statement session too, and a declared caution. It has
 * no register row, so its grant requires read roots, and a read-only statement session of it opens only on a
 * connection that declares them (`READ_ROOTS`).
 */
const FULL = "acmesbfull";
/** The read roots a read-only statement session of FULL is opened with. */
const READ_ROOTS = { agentReadRoots: ["acme-root"] } as const;
/** The same package with its words granted. */
const WORDS = "acmesbwords";
/** A package offering nothing but its statements and its health. */
const BARE = "acmesbbare";
/** The full package with its key scan's cursor stated opaque. */
const OPAQUE = "acmesbopaque";
/** The full package with its key scan stating that its walk also answers one level at a time. */
const LEVELS = "acmesblevels";
/**
 * The full package with no container level, its key scan's level walk naming its kind `item` as the kind whose tree
 * rows are the walk's first segment.
 */
const ROOTED = "acmesbrooted";
/** The full package with its key scan walking one numbered database by a glob pattern, counting the database. */
const NUMBERED = "acmesbnumbered";
/** The full package with its performance panel offered too, granted no words; and the same granted its words. */
const PERFORMANCE = "acmesbperformance";
const PERFORMANCE_WORDS = "acmesbperformancewords";
/** A package whose engine takes an SSH tunnel, granted by its register row. */
const TUNNEL = "acmesbtunnel";
/** A package offering its Test Connection check, with a declared caution, its words granted. */
const CHECKED = "acmesbchecked";
/** A package offering its Test Connection check and declaring no caution. */
const CHECK_ONLY = "acmesbcheckonly";
/** Studio's caution in place of a package's cautions it refused (src/lib/api/test-connection.ts). */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";
/** A package whose engine states that Studio writes its pages, its grammar reviewed by its register row. */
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

/** The full package named `name`, serving `engine`, with its performance panel offered too. */
function offeringPerformance(name: string, engine: string): SessionPackage {
  return {
    name,
    engine,
    ...offeringEverything,
    edit: (declared: Record<string, Record<string, unknown>>) => {
      offeringEverything.edit(declared);
      (declared.facets.monitoring as Record<string, unknown>).performance = "offered";
    },
  };
}

/**
 * The far end of each dial of the stood-in tunnel module, each of its tunnels' closes, and each report to its pool (an
 * open that admitted its tunnel, a tunnel an open released, a connection's tunnels closed), in order.
 */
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
  tunnelProviderOpened: () => {
    tunnelEvents.push("tunnel opened");
  },
  releaseUnopenedTunnel: async () => {
    tunnelEvents.push("tunnel released");
  },
  closeSSHTunnel: async (id: string) => {
    tunnelEvents.push(`tunnels closed of ${id}`);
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
      {
        name: "@acme/provider-sb-opaque",
        engine: OPAQUE,
        ...offeringEverything,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          offeringEverything.edit(engine);
          engine.objects = { ...structuredClone(MODEL), keyScan: { ...MODEL.keyScan, cursor: "opaque" } } as never;
        },
      },
      {
        name: "@acme/provider-sb-levels",
        engine: LEVELS,
        ...offeringEverything,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          offeringEverything.edit(engine);
          engine.objects = { ...structuredClone(MODEL), keyScan: { ...MODEL.keyScan, levels: true } } as never;
        },
      },
      {
        name: "@acme/provider-sb-rooted",
        engine: ROOTED,
        ...offeringEverything,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          offeringEverything.edit(engine);
          engine.objects = {
            ...structuredClone(MODEL),
            containerLevels: [],
            keyScan: { ...MODEL.keyScan, levels: { rootKind: "item" } },
          } as never;
        },
      },
      {
        name: "@acme/provider-sb-numbered",
        engine: NUMBERED,
        ...offeringEverything,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          offeringEverything.edit(engine);
          engine.objects = {
            ...structuredClone(MODEL),
            keyScan: { ...MODEL.keyScan, pattern: "glob", totalScope: "database", database: "numbered" },
          } as never;
        },
      },
      PAGED_PACKAGE,
      offeringPerformance("@acme/provider-sb-performance", PERFORMANCE),
      offeringPerformance("@acme/provider-sb-performancewords", PERFORMANCE_WORDS),
      {
        name: "@acme/provider-sb-checked",
        engine: CHECKED,
        offered: ["testConnection.check"],
        edit: (engine: Record<string, Record<string, unknown>>) => {
          engine.cautions = [{ id: "empty-map", sentence: "No register map is declared." }] as never;
        },
      },
      { name: "@acme/provider-sb-check-only", engine: CHECK_ONLY, offered: ["testConnection.check"] },
      {
        name: "@acme/provider-sb-tunnel",
        engine: TUNNEL,
        edit: (engine: Record<string, Record<string, unknown>>) => {
          engine.connection.sshTunnel = { offered: true };
        },
      },
    ],
    // The rowed engines open no file, so their rows refuse no denied file access posture, as a network engine's row
    // states: the cached path reads an absent posture as denied, and a caller of these engines hands none.
    {
      [FULL]: { agentExecution: true, deniedFileAccessRefusal: null },
      [WORDS]: { agentExecution: true, ownWords: "scrubbed", deniedFileAccessRefusal: null },
      [PERFORMANCE]: { deniedFileAccessRefusal: null },
      [PERFORMANCE_WORDS]: { ownWords: "scrubbed", deniedFileAccessRefusal: null },
      [TUNNEL]: { sshTunnel: null, deniedFileAccessRefusal: null },
      [CHECKED]: { ownWords: "scrubbed", deniedFileAccessRefusal: null },
      [PAGED_PACKAGE.engine]: { grammarSha256: declaredGrammarSha256(PAGED_PACKAGE), deniedFileAccessRefusal: null },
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
function source(rows: unknown[][], columns: readonly Column[] = [{ name: "key" }, { name: "value", type: "text" }]) {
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
      recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session),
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

  test("a maintenance operation the engine's record does not list is refused by name, not-sent, before the package's run is called, as POST /api/db/maintenance refuses it", async () => {
    const seen = hooksFor(FULL);
    const provider = await createDatabaseProvider(connectionOf(FULL));
    await provider.connect();
    const refused = await rejection(() => provider.runMaintenance("vacuum"));
    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect((refused as FacetNotOfferedError).operation).toBe("vacuum");
    expect(notSent(refused)).toBe(true);
    // Only the open reached the package: no maintenance session was asked for and no run was called.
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

  test("a package engine's library provider hands Studio's version to its open, a member's call and its close where the build reports one, and none where it reports none", async () => {
    const version = randomUUID();
    const contexts = async (studioVersion: string | undefined) => {
      const seen = hooksFor(FULL);
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await withStudioVersion(studioVersion, async () => {
        await provider.connect();
        await provider.query("SELECT 1");
        await provider.disconnect();
      });
      expect(names(seen)).toEqual(["open", "execute", "close"]);
      return [seen.calls[0]?.args[0], seen.calls[1]?.args[2], seen.calls[2]?.args[1]] as Record<string, unknown>[];
    };

    const reported = await contexts(version);
    const unreported = await contexts(undefined);

    expect(reported.map((ctx) => ctx.studioVersion)).toEqual([version, version, version]);
    expect(unreported.map((ctx) => Object.hasOwn(ctx, "studioVersion"))).toEqual([false, false, false]);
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

  test("a package engine's open is handed the connection's statement timeout, by createDatabaseProvider's own session and getOrCreateProvider's cached one", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const budget = packageConnectBudget(servedEngineRecord(WORDS));
      for (const [holder, connect] of [
        [
          "createDatabaseProvider",
          async (connection: DatabaseConnection) => (await createDatabaseProvider(connection)).connect(),
        ],
        ["getOrCreateProvider", (connection: DatabaseConnection) => getOrCreateProvider(connection)],
      ] as const) {
        // The package's connect waited the handed bound and got nothing, so it answers in its own words naming it.
        const seen = hooksFor(WORDS, {
          open: (ctx) => Promise.reject(new Error(`no answer within ${(ctx as OpenContext).statementTimeoutMs} ms`)),
        });
        const start = Date.now();
        const refused = await rejection(() => connect(connectionOf(WORDS, { queryTimeout: 5_000 })));
        const handed = seen.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);
        expect({ holder, handed: handed.map((ctx) => ctx.statementTimeoutMs) }).toEqual({ holder, handed: [5_000] });
        // Studio still waits the engine's connect budget.
        expect(handed[0]?.deadline ?? 0).toBeGreaterThanOrEqual(start + budget - 1_000);
        expect({ holder, refused }).toEqual({ holder, refused: expect.any(ConnectionError) });
        expect(notSent(refused)).toBe(true);
        expect((refused as Error).message).toBe("no answer within 5000 ms");
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a connection whose query timeout is no whole number of milliseconds is refused by name when the provider is built, not-sent, before the package's open", async () => {
    const seen = hooksFor(FULL);
    for (const queryTimeout of [0, "5000"]) {
      for (const build of [createDatabaseProvider, getOrCreateProvider]) {
        const refused = await rejection(() => build(connectionOf(FULL, { queryTimeout })));
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect((refused as Error).message).toBe(QUERY_TIMEOUT_REFUSAL);
        expect(notSent(refused)).toBe(true);
      }
    }
    expect(names(seen)).toEqual([]);
  });

  test("a package engine granted a local file is refused a reserved path at connect, not-sent, before its package's open is called", async () => {
    // BARE has no register row, so its local file claim reads its restrictive value: granted.
    const reserved = takeReservedScratch("libredb-session-backed-reserved-", providers);
    try {
      for (const [database, sentence] of [
        [reserved.storageFile, RESERVED_STORAGE_PATH],
        [path.join(providers, LOCK_FILE_NAME), RESERVED_PROVIDERS_PATH],
      ] as const) {
        const seen = hooksFor(BARE);
        const provider = await createDatabaseProvider(connectionOf(BARE, { database }));
        const refused = await rejection(() => provider.connect());
        expect(refused).toBeInstanceOf(DatabaseConfigError);
        expect((refused as Error).message).toBe(sentence);
        expect(notSent(refused)).toBe(true);
        expect(names(seen)).toEqual([]);
        expect(provider.isConnected()).toBe(false);
      }
    } finally {
      reserved.restore();
    }
  });

  test("a connect the package's own open refuses, with its own configuration error, its own connection error or an error of no kind, is recorded as the package's own failure, its credential withheld too, and the value it threw is not", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine);
        const password = connection.password as string;
        const cases: [string, Error, new (...args: never[]) => Error][] = [
          [
            "its own configuration error",
            providerError("config", { message: "no account and no pin" }),
            DatabaseConfigError,
          ],
          ["its own connection error", providerError("connection", { message: "no route" }), ConnectionError],
          ["an error of no kind", new Error("no route"), ConnectionError],
          ["an error holding the credential", new Error(`no route to ${password}`), ConnectionError],
        ];
        for (const [shape, thrown, answered] of cases) {
          const seen = hooksFor(engine, { open: () => Promise.reject(thrown) });
          const provider = await createDatabaseProvider(connection);
          const refused = await rejection(() => provider.connect());
          expect({ engine, shape, refused }).toEqual({ engine, shape, refused: expect.any(answered) });
          expect({ engine, shape, notSent: notSent(refused) }).toEqual({ engine, shape, notSent: true });
          expect(textsOf(refused)).not.toContain(password);
          expect({ engine, shape, recorded: isProviderPackageOpenFailure(refused) }).toEqual({
            engine,
            shape,
            recorded: true,
          });
          expect(isProviderPackageOpenFailure(thrown)).toBe(false);
          expect(names(seen)).toEqual(["open"]);
          expect(provider.isConnected()).toBe(false);
        }
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a connect Studio refuses is not recorded as the package's: core's refusal of a reserved path before the package's open, the connect budget's end, an overtaken open and a caller's own wait; and a lookalike of a recorded answer is not recorded", async () => {
    // The package's module has loaded and its calls ran: a connect it answers, then core's refusal of a reserved path.
    const reserved = takeReservedScratch("libredb-session-backed-unrecorded-", providers);
    try {
      const opened = hooksFor(BARE);
      const served = await createDatabaseProvider(connectionOf(BARE));
      await served.connect();
      await served.disconnect();
      expect(names(opened)).toEqual(["open", "close"]);
      const seen = hooksFor(BARE);
      const provider = await createDatabaseProvider(connectionOf(BARE, { database: reserved.storageFile }));
      const refused = await rejection(() => provider.connect());
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect(notSent(refused)).toBe(true);
      expect(isProviderPackageOpenFailure(refused)).toBe(false);
      expect(names(seen)).toEqual([]);
    } finally {
      reserved.restore();
    }

    // The connect budget ends an open that never answers.
    jest.useFakeTimers();
    try {
      const opening = signal();
      hooksFor(FULL, {
        open: () => {
          opening.called();
          return new Promise(() => undefined);
        },
      });
      const provider = await createDatabaseProvider(connectionOf(FULL));
      const connecting = rejection(() => provider.connect());
      await opening.reached;
      jest.advanceTimersByTime(packageConnectBudget(servedEngineRecord(FULL)));
      const expired = await connecting;
      expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
      expect(isProviderPackageOpenFailure(expired)).toBe(false);
    } finally {
      jest.useRealTimers();
    }

    // A disconnect overtakes an open in flight.
    const overtaking = signal();
    const answered = held();
    hooksFor(FULL, {
      open: () => {
        overtaking.called();
        return answered.answer;
      },
    });
    const overtakenProvider = await createDatabaseProvider(connectionOf(FULL));
    const connecting = rejection(() => overtakenProvider.connect());
    await overtaking.reached;
    await overtakenProvider.disconnect();
    const overtaken = await connecting;
    expect(overtaken).toBeInstanceOf(ConnectionError);
    expect(isProviderPackageOpenFailure(overtaken)).toBe(false);
    answered.release({ handle: { session: randomUUID() } });

    // A caller's own wait ends its call with its reason, by reference.
    const waiting = signal();
    const waitedAnswer = held();
    hooksFor(FULL, {
      open: () => {
        waiting.called();
        return waitedAnswer.answer;
      },
    });
    const connection = connectionOf(FULL);
    const stop = new AbortController();
    const reason = new Error("the host stopped waiting");
    const stopped = rejection(() => getOrCreateProvider(connection, {}, {}, { signal: stop.signal }));
    await waiting.reached;
    stop.abort(reason);
    expect(await stopped).toBe(reason);
    expect(isProviderPackageOpenFailure(reason)).toBe(false);
    waitedAnswer.release({ handle: { session: randomUUID() } });
    await getOrCreateProvider(connection);
    await removeProvider(connection.id);

    // Identity, not shape: an object of the same prototype and every own property of a recorded answer is not one.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(FULL, { open: () => Promise.reject(providerError("config", { message: "no account and no pin" })) });
      const recorded = await rejection(async () => (await createDatabaseProvider(connectionOf(FULL))).connect());
      expect(isProviderPackageOpenFailure(recorded)).toBe(true);
      const lookalike = Object.create(
        Object.getPrototypeOf(recorded),
        Object.getOwnPropertyDescriptors(recorded),
      ) as Error;
      expect(lookalike).toBeInstanceOf(DatabaseConfigError);
      const { name, message, code, outcome } = recorded as DatabaseConfigError;
      expect({ name, message, code, outcome }).toEqual({
        name: lookalike.name,
        message: lookalike.message,
        code: (lookalike as DatabaseConfigError).code,
        outcome: (lookalike as DatabaseConfigError).outcome,
      });
      expect(isProviderPackageOpenFailure(lookalike)).toBe(false);
    } finally {
      error.mockRestore();
    }
    for (const value of [undefined, "a refused open", { name: "DatabaseConfigError", outcome: "not-sent" }]) {
      expect({ value, recorded: isProviderPackageOpenFailure(value) }).toEqual({ value, recorded: false });
    }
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
      const readOnly = await createDatabaseProvider(
        connectionOf(FULL, READ_ROOTS),
        {},
        {
          readOnly: true,
          sendsStatements: true,
        },
      );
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

  test("query and queryReadOnly answer a package's vector columns", async () => {
    hooksFor(FULL, {
      execute: () =>
        Promise.resolve({
          results: [source([vectorResultRow()], VECTOR_RESULT_COLUMNS)],
          warnings: [],
          executionTimeMs: 3,
          pageApplied: false,
        }),
    });
    try {
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      expect((await provider.query("SELECT 1")).vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });
      await provider.disconnect();
      const readOnly = await createDatabaseProvider(
        connectionOf(FULL, READ_ROOTS),
        {},
        {
          readOnly: true,
          sendsStatements: true,
        },
      );
      await readOnly.connect();
      const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
      expect((await readOnly.queryReadOnly?.("SELECT 1", budget))?.vectorColumns).toEqual({
        ...VECTOR_RESULT_VECTOR_COLUMNS,
      });
      await readOnly.disconnect();
    } finally {
      hooksFor(FULL);
    }
  });

  test("query and queryReadOnly answer a package's documents without the texts it lists of them, so a host that rewrites a row sends none of the cell it replaced", async () => {
    const jsonTexts = [{ row: 0, column: 0, text: '{"n": 9007199254740993}' }];
    const rows = [[{ n: "9007199254740993" }]];
    hooksFor(FULL, {
      execute: () =>
        Promise.resolve({
          results: [{ ...source(rows, [{ name: "doc" }]), jsonTexts }],
          warnings: [],
          executionTimeMs: 3,
          pageApplied: false,
        }),
    });
    try {
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      const answered = await provider.query("SELECT 1");
      expect(answered.rows).toEqual([{ doc: rows[0]?.[0] }]);
      expect(Object.hasOwn(answered, "jsonTexts")).toBe(false);
      await provider.disconnect();

      const roles = { readOnly: true, sendsStatements: true };
      const readOnly = await createDatabaseProvider(connectionOf(FULL, READ_ROOTS), {}, roles);
      await readOnly.connect();
      const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
      const read = await readOnly.queryReadOnly?.("SELECT 1", budget);
      expect(read?.rows).toEqual([{ doc: rows[0]?.[0] }]);
      expect(Object.hasOwn(read ?? {}, "jsonTexts")).toBe(false);
      await readOnly.disconnect();
    } finally {
      hooksFor(FULL);
    }
  });

  test("query answers every row of a result whose documents' texts find no room beside it, with no word on them", async () => {
    const s = "x".repeat(PAGE_MAX_BYTES / 5);
    const rows = [1, 2, 3].map((id) => [{ id, n: "9007199254740993", s }]);
    const jsonTexts = rows.map((_, row) => ({
      row,
      column: 0,
      text: `{"id": ${row + 1}, "n": 9007199254740993, "s": "${s}"}`,
    }));
    hooksFor(FULL, {
      execute: () =>
        Promise.resolve({
          results: [{ ...rowsSource([{ name: "doc" }], rows), jsonTexts }],
          warnings: [],
          executionTimeMs: 3,
          pageApplied: false,
        }),
    });
    try {
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      const answered = await provider.query("SELECT * FROM docs");
      expect(answered.rows.map((row) => (row.doc as { id: number }).id)).toEqual([1, 2, 3]);
      expect(Object.keys(answered)).not.toContain("jsonTexts");
      expect(Object.keys(answered)).not.toContain("warnings");
      await provider.disconnect();
    } finally {
      hooksFor(FULL);
    }
  });

  test("a provider built as a read-only statement session answers queryReadOnly on its own session, one built otherwise refuses it in the legacy words, and an engine that offers none has no such member", async () => {
    const seen = hooksFor(FULL);
    const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
    const readOnly = await createDatabaseProvider(
      connectionOf(FULL, READ_ROOTS),
      {},
      {
        readOnly: true,
        sendsStatements: true,
      },
    );
    await readOnly.connect();
    const answered = await readOnly.queryReadOnly?.("SELECT 1", budget);
    expect(answered?.rows).toEqual([{ key: "alpha", value: 1 }]);
    expect(requestOf(seen, "execute")).toMatchObject({
      statement: "SELECT 1",
      readOnly: { budget: { maxRows: 10, maxBytes: 1_000_000 } },
    });
    // The open's context: a read-only statement session, handed the connection's read roots.
    expect(seen.calls[0]?.args[0]).toMatchObject({
      policy: { readOnly: true, sendsStatements: true },
      agentReadRoots: READ_ROOTS.agentReadRoots,
    });
    await readOnly.disconnect();
    // An embedder's read-only statement session on a connection that declares none is refused before the open.
    const opens = seen.calls.length;
    const rootless = await createDatabaseProvider(connectionOf(FULL), {}, { readOnly: true, sendsStatements: true });
    const unrooted = await rejection(() => rootless.connect());
    expect(unrooted).toBeInstanceOf(StudioProfileRefusal);
    expect((unrooted as StudioProfileRefusal).reasonCode).toBe("READ_ROOTS_REQUIRED");
    expect((unrooted as StudioProfileRefusal).outcome).toBe("not-sent");
    expect(seen.calls.length).toBe(opens);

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

  test("testConnectionWarnings answers the open's cautions then the check's, running the check on each call, and a check that throws answers Studio's caution", async () => {
    // Present for an engine whose package offers the check and declares no caution, and not connected before connect.
    hooksFor(CHECK_ONLY, {
      open: () => Promise.resolve({ handle: { session: randomUUID() } }),
      check: () => Promise.resolve({ cautions: [] }),
    });
    const only = await createDatabaseProvider(connectionOf(CHECK_ONLY));
    expect(typeof only.testConnectionWarnings).toBe("function");
    const unconnected = await rejection(() => only.testConnectionWarnings?.());
    expect((unconnected as Error).message).toBe("Provider is not connected. Call connect() first.");
    await only.connect();
    expect(await only.testConnectionWarnings?.()).toEqual([]);
    await only.disconnect();

    // The open's named cautions, then the check's, the check run on each call.
    const text = `The broker raised a resource alarm ${randomUUID()}.`;
    const seen = hooksFor(CHECKED, { check: () => Promise.resolve({ cautions: [{ id: "resource-alarm", text }] }) });
    const provider = await createDatabaseProvider(connectionOf(CHECKED));
    await provider.connect();
    const expected = [{ message: "No register map is declared." }, { message: text }];
    expect(await provider.testConnectionWarnings?.()).toEqual(expected);
    expect(await provider.testConnectionWarnings?.()).toEqual(expected);
    expect(names(seen).filter((name) => name === "check")).toEqual(["check", "check"]);

    // A check that throws answers Studio's caution after the open's, never a rejection, logged under the member's route.
    const marker = randomUUID();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(CHECKED, { check: () => Promise.reject(new Error(marker)) });
      const failed = await provider.testConnectionWarnings?.();
      expect(failed).toEqual([{ message: "No register map is declared." }, { message: CHECKS_DID_NOT_FINISH }]);
      expect(JSON.stringify(failed)).not.toContain(marker);
      const lines = error.mock.calls.filter(
        ([line]) => line === "A provider package's Test Connection check did not finish",
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]?.[2]).toMatchObject({ route: "library/testConnectionCheck", engine: CHECKED, kind: "threw" });
    } finally {
      error.mockRestore();
    }
    await provider.disconnect();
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
    expect(hasCancelQuery(provider)).toBe(true);
    if (!hasCancelQuery(provider)) throw new Error("the provider has no cancelQuery");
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
    if (!hasCancelQuery(unconnected)) throw new Error("the provider has no cancelQuery");
    const refused = await rejection(() => unconnected.cancelQuery(randomUUID()));
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect(notSent(refused)).toBe(true);

    // A package that does not offer console.cancel: no member, and supportsQueryCancel false, as getCapabilities says.
    const bare = await createDatabaseProvider(connectionOf(BARE));
    expect(bare.getCapabilities().supportsQueryCancel).toBe(false);
    expect(hasCancelQuery(bare)).toBe(false);
    expect((bare as { cancelQuery?: unknown }).cancelQuery).toBeUndefined();
  });

  test("a connected session whose open withdraws console.cancel and runs its statements on the host's thread answers those run controls through getCapabilities, as POST /api/db/provider-meta does, and its cancelQuery is refused as not offered, not-sent, before the package is called", async () => {
    const seen = hooksFor(FULL, {
      open: () =>
        Promise.resolve({
          handle: { session: randomUUID() },
          refine: { calls: { console: { cancel: "not-offered" } }, runsStatements: "on-host-thread" },
        }),
    });
    const provider = await createDatabaseProvider(connectionOf(FULL));
    // Before the open the record's declared calls answer, as provider-meta answers them before any open.
    expect(provider.getCapabilities().supportsQueryCancel).toBe(true);
    expect(provider.getCapabilities().blocksServerWhileRunning).toBeUndefined();
    await provider.connect();
    expect(provider.getCapabilities()).toMatchObject({ supportsQueryCancel: false, blocksServerWhileRunning: true });
    // The member stays, since the provider's shape is fixed when it is built from the record, which offers the cancel.
    if (!hasCancelQuery(provider)) throw new Error("the record offers console.cancel, so the member is present");
    const refused = await rejection(() => provider.cancelQuery(randomUUID()));
    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect((refused as FacetNotOfferedError).facet).toBe("console");
    expect((refused as FacetNotOfferedError).operation).toBe("cancel");
    expect(notSent(refused)).toBe(true);
    expect(names(seen)).toEqual(["open"]);
    await provider.disconnect();
    // Closed again, the record's declared calls answer.
    expect(provider.getCapabilities().supportsQueryCancel).toBe(true);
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

  test("scanKeysPage refuses a cursor its engine's shape does not admit before any call, in the key scan route's words", async () => {
    const cases: [string, string, string][] = [
      [FULL, "x1", '"cursor" must be a decimal cursor the previous page answered with'],
      [
        OPAQUE,
        "a".repeat(KEY_SCAN_OPAQUE_CURSOR_MAX_LENGTH + 1),
        '"cursor" must be the cursor the previous page answered with',
      ],
      [OPAQUE, "k: :n", '"cursor" must be the cursor the previous page answered with'],
      [OPAQUE, "", '"cursor" must be the cursor the previous page answered with'],
    ];
    for (const [engine, cursor, sentence] of cases) {
      const seen = hooksFor(engine);
      const provider = await createDatabaseProvider(connectionOf(engine));
      await provider.connect();
      const refused = await rejection(() => provider.scanKeysPage?.({ cursor, count: 1 }) ?? Promise.resolve());
      expect(refused).toBeInstanceOf(QueryError);
      expect([engine, (refused as Error).message]).toEqual([engine, sentence]);
      expect(notSent(refused)).toBe(true);
      expect(names(seen)).toEqual(["open"]);
      await provider.disconnect();
    }
    // A cursor the opaque spelling admits reaches the package as it was sent.
    const written = `k:${Buffer.from(randomUUID()).toString("base64url")}:h`;
    const seen = hooksFor(OPAQUE);
    const provider = await createDatabaseProvider(connectionOf(OPAQUE));
    await provider.connect();
    await provider.scanKeysPage?.({ cursor: written, count: 1 });
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: written, count: 1 });
    await provider.disconnect();
  });

  test("scanKeysPage passes a level to a package whose shape states levels, and refuses it before any call, in the key scan route's words, where the shape states none", async () => {
    const page = { keys: ["a/b", "a/"], prefixes: ["a/c/"], cursor: "0", types: {}, total: 0 };
    const seen = hooksFor(LEVELS, { keyScan: () => Promise.resolve(page) });
    const provider = await createDatabaseProvider(connectionOf(LEVELS));
    // Its capabilities show the walk's levels as the key scan route and the Keys panel read them.
    expect(provider.getCapabilities().keyScan?.levels).toStrictEqual({});
    await provider.connect();
    expect(await provider.scanKeysPage?.({ cursor: "0", pattern: "a/", count: 10, level: true })).toEqual(page);
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: "0", pattern: "a/", count: 10, level: true });
    // A level other than the literal true is the caller's mistake, refused before the call.
    const notTrue = await rejection(
      () => provider.scanKeysPage?.({ cursor: "0", count: 10, level: false as unknown as true }) ?? Promise.resolve(),
    );
    expect(notTrue).toBeInstanceOf(QueryError);
    expect((notTrue as Error).message).toBe('"level" must be true, or absent for a walk of keys only');
    expect(notSent(notTrue)).toBe(true);
    expect(names(seen).filter((name) => name === "keyScan")).toHaveLength(1);
    await provider.disconnect();

    // An engine whose shape states no levels is refused the level in the route's words, not-sent, and never called.
    const plain = hooksFor(FULL);
    const walker = await createDatabaseProvider(connectionOf(FULL));
    expect(Object.hasOwn(walker.getCapabilities().keyScan ?? {}, "levels")).toBe(false);
    await walker.connect();
    const refused = await rejection(
      () => walker.scanKeysPage?.({ cursor: "0", count: 1, level: true }) ?? Promise.resolve(),
    );
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toBe(
      `${FULL} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`,
    );
    expect(notSent(refused)).toBe(true);
    // A numbered database is still one a package's key scan does not take.
    const numbered = await rejection(
      () => walker.scanKeysPage?.({ cursor: "0", count: 1, database: 1 }) ?? Promise.resolve(),
    );
    expect(numbered).toBeInstanceOf(FacetNotOfferedError);
    expect(notSent(numbered)).toBe(true);
    expect(names(plain)).toEqual(["open"]);
    await walker.disconnect();
  });

  test("scanKeysPage hands a level to a package whose shape names its level walk's root kind", async () => {
    const page = { keys: ["a/b"], prefixes: ["a/c/"], cursor: "0", types: {}, total: 0 };
    const seen = hooksFor(ROOTED, { keyScan: () => Promise.resolve(page) });
    const provider = await createDatabaseProvider(connectionOf(ROOTED));
    // Its capabilities name the root kind, as the row actions read it.
    expect(provider.getCapabilities().keyScan?.levels).toStrictEqual({ rootKind: "item" });
    await provider.connect();
    expect(await provider.scanKeysPage?.({ cursor: "0", pattern: "a/", count: 10, level: true })).toEqual(page);
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: "0", pattern: "a/", count: 10, level: true });
    await provider.disconnect();
  });

  test("scanKeysPage hands a numbered database to a package whose shape states one, and refuses it for one that states none", async () => {
    const page = { keys: ["a1"], cursor: "0", types: {}, total: 9, clustered: false };
    const seen = hooksFor(NUMBERED, { keyScan: () => Promise.resolve(page) });
    const provider = await createDatabaseProvider(connectionOf(NUMBERED));
    await provider.connect();
    // The number reaches the package on the request, and the page's total and clustered flag come back with it.
    expect(await provider.scanKeysPage?.({ cursor: "0", pattern: "a*", count: 10, database: 3 })).toEqual(page);
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: "0", pattern: "a*", count: 10, database: 3 });
    // A request that names none sends no database member.
    await provider.scanKeysPage?.({ cursor: "0", count: 10 });
    const requests = seen.calls.filter(({ name }) => name === "keyScan").map(({ args }) => args[1]);
    expect(requests[1]).toEqual({ cursor: "0", count: 10 });
    expect(Object.hasOwn(requests[1] as object, "database")).toBe(false);
    // A number that is no database is the caller's mistake, refused in the route's words before the call.
    const negative = await rejection(
      () => provider.scanKeysPage?.({ cursor: "0", count: 10, database: -1 }) ?? Promise.resolve(),
    );
    expect(negative).toBeInstanceOf(QueryError);
    expect((negative as Error).message).toBe('"database" must be a non-negative integer');
    expect(notSent(negative)).toBe(true);
    expect(requests).toHaveLength(2);
    expect(names(seen).filter((name) => name === "keyScan")).toHaveLength(2);
    await provider.disconnect();

    // A package whose shape states none is refused any number, not-sent, and never called.
    const plain = hooksFor(FULL);
    const walker = await createDatabaseProvider(connectionOf(FULL));
    await walker.connect();
    const refused = await rejection(
      () => walker.scanKeysPage?.({ cursor: "0", count: 1, database: 0 }) ?? Promise.resolve(),
    );
    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect((refused as Error).message).toBe(
      "This connection's provider package walks one key space, so Studio sends no numbered database.",
    );
    expect(notSent(refused)).toBe(true);
    expect(names(plain)).toEqual(["open"]);
    await walker.disconnect();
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
                metrics: [{ id: "nodes", label: "Nodes running", value: "1 of 2", detail: said }],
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
          (await provider.getOverview()).metrics?.[0]?.detail,
          (await provider.getMonitoringData({ includeTables: false })).overview?.tableCountSampledFrom,
          (await provider.getMonitoringData({ includeTables: false })).overview?.metrics?.[0]?.detail,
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

  test("getPerformanceMetrics answers the package's figures, and its advice for a low cache hit ratio under the record's grant of its words", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [PERFORMANCE, PERFORMANCE_WORDS]) {
        const said = `raise the cache ${randomUUID()}`;
        const answers = [
          { cacheHitRatio: 97.5, queriesPerSecond: 12 },
          { cacheHitRatio: 41, cacheHitAdvice: said },
        ];
        let asked = 0;
        hooksFor(engine, { panel: () => Promise.resolve({ performance: answers[asked++] }) });
        const provider = await createDatabaseProvider(connectionOf(engine));
        await provider.connect();
        // No advice: the figures as the package answered them.
        expect(await provider.getPerformanceMetrics()).toEqual({ cacheHitRatio: 97.5, queriesPerSecond: 12 });
        // Advice: the package's own sentence where its words are granted, Studio's where they are not.
        const advised = await provider.getPerformanceMetrics();
        await provider.disconnect();
        expect(advised.cacheHitRatio).toBe(41);
        expect(advised.cacheHitAdvice).toBe(engine === PERFORMANCE_WORDS ? said : PACKAGE_SENTENCE_WITHHELD);
      }
    } finally {
      warn.mockRestore();
    }
  });

  test("a read-only statement the package fails is answered as Studio's routes answer it, its credential withheld", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine, READ_ROOTS);
        const password = connection.password as string;
        hooksFor(engine, { execute: () => Promise.reject(new Error(`authentication failed for ${password}`)) });
        const provider = await createDatabaseProvider(connection, {}, { readOnly: true, sendsStatements: true });
        await provider.connect();
        const failed = await rejection(() => provider.queryReadOnly?.("SELECT 1", budget));
        await provider.disconnect();
        expect(failed).toBeInstanceOf(DatabaseError);
        expect(textsOf(failed)).not.toContain(password);
        if (engine === FULL) expect((failed as Error).message).toContain("the server's log holds its words");
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a session whose close fails is logged on disconnect by the close's outcome, kind and code, and the provider reads disconnected", async () => {
    const secret = randomUUID();
    hooksFor(FULL, { close: () => Promise.reject(new Error(secret)) });
    const warned: unknown[][] = [];
    const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(args);
    });
    try {
      const provider = await createDatabaseProvider(connectionOf(FULL));
      await provider.connect();
      await provider.disconnect();
      expect(provider.isConnected()).toBe(false);
      const line = "The published library's session of a provider package did not close";
      expect(warned.filter(([text]) => text === line)).toEqual([
        [line, { route: "library/disconnect", close: "failed", kind: "internal", code: "INTERNAL_ERROR" }],
      ]);
      expect(JSON.stringify(warned)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  test("a disconnect that lands after the package answered its open, before the provider holds the session, closes that session and refuses connect not-sent", async () => {
    const built: { provider?: DatabaseProvider } = {};
    const closing = signal();
    // The package's open answers a record whose prototype read runs its own code: Studio reads it after the open was
    // answered, and the disconnect it starts lands there, between the answer and the provider holding the session.
    const answer = new Proxy(
      { handle: { session: randomUUID() }, engineUser: "reader" },
      {
        getPrototypeOf: () => {
          void built.provider?.disconnect();
          return Object.prototype;
        },
      },
    );
    const seen = hooksFor(FULL, {
      open: () => Promise.resolve(answer),
      close: () => {
        closing.called();
        return Promise.resolve();
      },
    });
    const provider = await createDatabaseProvider(connectionOf(FULL));
    built.provider = provider;

    const overtaken = await rejection(() => provider.connect());

    expect(overtaken).toBeInstanceOf(ConnectionError);
    expect((overtaken as Error).message).toBe(
      "The provider was disconnected while it was opening, so the session was closed and nothing was sent to the database. Connect again.",
    );
    expect(notSent(overtaken)).toBe(true);
    await closing.reached;
    expect(names(seen)).toEqual(["open", "close"]);
    expect(provider.isConnected()).toBe(false);
  });
});

/** A signal the test resolves: `reached` settles once `called` ran. */
function signal(): { readonly reached: Promise<void>; readonly called: () => void } {
  let called!: () => void;
  const reached = new Promise<void>((resolve) => {
    called = resolve;
  });
  return { reached, called };
}

/** An answer the test releases: `answer` settles with the value handed to `release`. */
function held(): { readonly answer: Promise<unknown>; readonly release: (value: unknown) => void } {
  let release!: (value: unknown) => void;
  const answer = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}

/** Expects `refused` to be the not-connected refusal, not-sent. */
function expectNotConnected(refused: unknown): void {
  expect(refused).toBeInstanceOf(DatabaseConfigError);
  expect((refused as Error).message).toBe("Provider is not connected. Call connect() first.");
  expect(notSent(refused)).toBe(true);
}

describe("the published library's cached session-backed provider", () => {
  test("getOrCreateProvider answers a package engine a connected provider over the editor cache's one session of the connection, and each member reaches the host core call createDatabaseProvider's reaches", async () => {
    const seen = hooksFor(FULL, { cancel: () => Promise.resolve({ cancelled: false }) });
    const connection = connectionOf(FULL);
    const first = await getOrCreateProvider(connection);
    const second = await getOrCreateProvider(connection);
    expect(Object.isFrozen(first)).toBe(true);
    expect(first).not.toBe(second);
    expect(first.type).toBe(FULL as never);
    expect(first.config).toBe(connection);
    expect([first.isConnected(), second.isConnected()]).toEqual([true, true]);
    expect(names(seen)).toEqual(["open"]);
    expect(first.engineUser?.()).toBe("reader");
    const engine = servedEngineRecord(FULL);
    expect(first.getCapabilities()).toEqual(
      recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session),
    );
    expect(first.getLabels()).toEqual(PRESENTATION.labels as never);
    for (const member of [
      "readObjectSource",
      "scanKeysPage",
      "previewMaintenance",
      "queryReadOnly",
      "testConnectionWarnings",
    ] as const) {
      expect(first[member]).toBeDefined();
    }
    expect(hasCancelQuery(first)).toBe(true);
    if (!hasCancelQuery(first)) throw new Error("the provider has no cancelQuery");
    first.validate();
    await first.connect();
    expect(names(seen)).toEqual(["open"]);

    expect(await first.testConnectionWarnings?.()).toEqual([{ message: "No register map is declared." }]);
    expect((await first.query("SELECT 1", undefined, "run-1")).rows).toEqual([{ key: "alpha", value: 1 }]);
    expect(requestOf(seen, "execute")).toEqual({
      statement: "SELECT 1",
      page: { limit: 501, offset: 0 },
      runId: "run-1",
    });
    expect(await first.cancelQuery("run-2")).toBe(false);
    expect(requestOf(seen, "cancel")).toEqual({ runId: "run-2" });
    expect(await first.listContainers()).toEqual([{ path: ["s1"], name: "s1", level: 0 }]);
    expect(await first.countObjects(["s1"])).toEqual({ item: { count: 1 } });
    expect(await first.listObjects(["s1"], "item")).toEqual([{ path: ["s1", "thing"], name: "thing", kind: "item" }]);
    expect((await first.describeObject(["s1", "thing"], "item")).columns).toEqual([]);
    expect(await first.describeObjects(["s1"], "item", 5)).toEqual({ details: [] });
    expect((await first.readObjectSource?.(["s1", "thing"], "item"))?.parts[0]).toMatchObject({ text: "SELECT 1" });
    expect(await first.scanKeysPage?.({ cursor: "0", pattern: "a/", count: 10 })).toMatchObject({ keys: ["a/b"] });
    expect(requestOf(seen, "keyScan")).toEqual({ cursor: "0", pattern: "a/", count: 10 });
    expect((await first.getHealth()).activeConnections).toBe(2);
    expect((await first.getOverview()).version).toBe("1");
    expect(await first.getTableStats({ schema: "s1" })).toEqual([]);
    expect(await first.runMaintenance("analyze", "thing", "s1")).toEqual({
      success: true,
      executionTime: 5,
      message: PACKAGE_SENTENCE_WITHHELD,
    });
    expect(requestOf(seen, "run")).toEqual({ operation: "analyze", target: "thing", container: "s1" });
    expect((await first.previewMaintenance?.("analyze", ["s1", "thing"]))?.summary).toBe(PACKAGE_SENTENCE_WITHHELD);

    // The second provider reads the same session: its statement reaches the package with no second open.
    expect((await second.query("SELECT 1")).rows).toHaveLength(1);
    expect(names(seen).filter((name) => name === "open")).toEqual(["open"]);
    expect(names(seen).filter((name) => name === "execute")).toEqual(["execute", "execute"]);

    await removeProvider(connection.id);
    expect(names(seen).at(-1)).toBe("close");
    expect([first.isConnected(), second.isConnected()]).toEqual([false, false]);
  });

  test("a host-paged engine's cached provider prepares what Studio's page writer prepares, and its query sends the page the writer wrote", async () => {
    const { paging } = servedEngineRecord(PAGED_PACKAGE.engine);
    if (paging === null) throw new Error("the planted engine states no paging its register row reviewed");
    const seen = hooksFor(PAGED_PACKAGE.engine);
    const connection = connectionOf(PAGED_PACKAGE.engine);
    const provider = await getOrCreateProvider(connection);
    try {
      expect(provider.getCapabilities().supportsResultPagination).toBe(true);
      const page = { limit: 500, offset: 500 };
      const prepared = provider.prepareQuery("SELECT * FROM t", page);
      expect(prepared).toEqual(prepareHostPage(paging, "SELECT * FROM t", page));
      expect(prepared.wasLimited).toBe(true);
      expect(prepared.query).not.toBe("SELECT * FROM t");
      expect(provider.prepareQuery("SELECT * FROM t", { unlimited: true })).toEqual(
        prepareHostPage(paging, "SELECT * FROM t", { unlimited: true }),
      );
      expect(provider.prepareQuery("DELETE FROM t")).toEqual(prepareHostPage(paging, "DELETE FROM t"));

      await provider.query(prepared.query, undefined, "run-cached-paged");
      expect(requestOf(seen, "execute")).toEqual({
        statement: prepared.query,
        page: { unlimited: true },
        runId: "run-cached-paged",
      });
    } finally {
      await removeProvider(connection.id);
    }
  });

  test("a cached provider's disconnect closes the session for every holder and takes it out of the cache, a second disconnect and a disconnect after the session left close nothing, and connect acquires the cache's session again", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    const a = await getOrCreateProvider(connection);
    const b = await getOrCreateProvider(connection);
    await a.disconnect();
    expect(names(seen)).toEqual(["open", "close"]);
    expect([a.isConnected(), b.isConnected()]).toEqual([false, false]);
    expect(b.engineUser?.()).toBeUndefined();
    expectNotConnected(await rejection(() => b.query("SELECT 1")));
    expect(getProviderCacheStats().connections).not.toContain(connection.id);
    await a.disconnect();
    expect(names(seen)).toEqual(["open", "close"]);

    // The second holder acquires the cache's session again; the first stays disconnected until it connects.
    await b.connect();
    expect(names(seen)).toEqual(["open", "close", "open"]);
    expect([a.isConnected(), b.isConnected()]).toEqual([false, true]);
    expect(getProviderCacheStats().connections).toContain(connection.id);
    // The first holder's session left the cache, so its disconnect closes nothing of the session the second acquired.
    await a.disconnect();
    expect(names(seen)).toEqual(["open", "close", "open"]);
    expect((await b.query("SELECT 1")).rows).toHaveLength(1);
    // Its connect binds the cache's session, opening nothing.
    await a.connect();
    expect(a.isConnected()).toBe(true);
    expect(names(seen)).toEqual(["open", "close", "open", "execute"]);
    await b.disconnect();
    expect(names(seen)).toEqual(["open", "close", "open", "execute", "close"]);
    expect(a.isConnected()).toBe(false);
  });

  test("the idle sweep, removeProvider and clearProviderCache close a cached provider's session through the package's close, its members then answer not connected until connect or getOrCreateProvider acquires again, and the sweep keeps a session a member runs on", async () => {
    const closers: [string, (id: string) => Promise<unknown>][] = [
      ["the idle sweep", () => evictIdleProviders(0)],
      ["removeProvider", (id) => removeProvider(id)],
      ["clearProviderCache", () => clearProviderCache()],
    ];
    for (const [closer, close] of closers) {
      const seen = hooksFor(FULL);
      const connection = connectionOf(FULL);
      const provider = await getOrCreateProvider(connection);
      await close(connection.id);
      expect({ closer, calls: names(seen) }).toEqual({ closer, calls: ["open", "close"] });
      expect(provider.isConnected()).toBe(false);
      expectNotConnected(await rejection(() => provider.listContainers()));
      expect(names(seen)).toEqual(["open", "close"]);
      await provider.connect();
      expect(provider.isConnected()).toBe(true);
      const again = await getOrCreateProvider(connection);
      expect(again.isConnected()).toBe(true);
      expect(names(seen)).toEqual(["open", "close", "open"]);
      await removeProvider(connection.id);
    }

    // A session a member runs on is kept by the sweep, and swept once the member answered.
    const executing = signal();
    const released = held();
    const seen = hooksFor(FULL, {
      execute: async () => {
        executing.called();
        await released.answer;
        return { results: [source([])], warnings: [], executionTimeMs: 1, pageApplied: false };
      },
    });
    const provider = await getOrCreateProvider(connectionOf(FULL));
    const running = provider.query("SELECT 1");
    await executing.reached;
    expect(await evictIdleProviders(0)).toBe(0);
    expect(provider.isConnected()).toBe(true);
    released.release(undefined);
    expect((await running).rows).toEqual([]);
    expect(await evictIdleProviders(0)).toBe(1);
    expect(names(seen)).toEqual(["open", "execute", "close"]);
    expect(provider.isConnected()).toBe(false);
  });

  // A legacy engine's provider was counted beside it until LibreDB, the last legacy engine, moved into its provider
  // package (#3182): no legacy engine is left (backlog PP398).
  test("getProviderCacheStats counts a package engine's cached session once by its connection, however many providers read it", async () => {
    hooksFor(FULL);
    const packaged = connectionOf(FULL);
    expect(getProviderCacheStats().size).toBe(0);
    await getOrCreateProvider(packaged);
    await getOrCreateProvider(packaged);
    const stats = getProviderCacheStats();
    expect(stats.size).toBe(1);
    expect([...stats.connections]).toEqual([packaged.id]);
    await removeProvider(packaged.id);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("a disconnect while a cached provider's connect is in flight overtakes it: connect is refused not-sent as the factory refuses an overtaken open, and the session the package answers afterwards is closed", async () => {
    hooksFor(FULL);
    const connection = connectionOf(FULL);
    const provider = await getOrCreateProvider(connection);
    await provider.disconnect();

    const opening = signal();
    const answered = held();
    const closing = signal();
    const seen = hooksFor(FULL, {
      open: () => {
        opening.called();
        return answered.answer;
      },
      close: () => {
        closing.called();
        return Promise.resolve();
      },
    });
    const connecting = rejection(() => provider.connect());
    await opening.reached;
    await provider.disconnect();
    const overtaken = await connecting;
    expect(overtaken).toBeInstanceOf(ConnectionError);
    expect((overtaken as Error).message).toBe(
      "The connection was closed while it was opening: a disconnect, a removal, a change of access or a shutdown closed it before it was ready, so nothing was sent to the database. Try again.",
    );
    expect(notSent(overtaken)).toBe(true);
    expect(provider.isConnected()).toBe(false);

    // The package answers its session after the disconnect: the host closes it, and the cache holds nothing.
    answered.release({ handle: { session: randomUUID() }, engineUser: "reader" });
    await closing.reached;
    expect(names(seen)).toEqual(["open", "close"]);
    expect(provider.isConnected()).toBe(false);
    expect(getProviderCacheStats().connections).not.toContain(connection.id);

    // A later connect acquires again.
    hooksFor(FULL);
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    await provider.disconnect();
  });

  test("a disconnect called in the same tick as a cached provider's connect overtakes it before its open reached the cache: connect is refused not-sent, the session it acquired is closed with its pooled tunnel, and no session is left open", async () => {
    for (const engine of [FULL, TUNNEL]) {
      const seen = hooksFor(engine);
      const connection = connectionOf(
        engine,
        engine === TUNNEL
          ? {
              port: 7001,
              sshTunnel: { enabled: true, host: "bastion.local", port: 22, username: "u", authMethod: "password" },
            }
          : {},
      );
      const provider = await getOrCreateProvider(connection);
      await provider.disconnect();
      tunnelEvents.length = 0;

      const connecting = rejection(() => provider.connect());
      await provider.disconnect();
      const overtaken = await connecting;
      expect({ engine, overtaken }).toEqual({ engine, overtaken: expect.any(ConnectionError) });
      expect(notSent(overtaken)).toBe(true);
      expect({ engine, calls: names(seen) }).toEqual({ engine, calls: ["open", "close", "open", "close"] });
      expect(provider.isConnected()).toBe(false);
      expect(getProviderCacheStats().connections).not.toContain(connection.id);
      expect(tunnelEvents.at(-1)).toBe(`tunnels closed of ${connection.id}`);
    }
  });

  test("a disconnect called in the same tick as a cached provider's connect, while another holder's successor session is the cache's, closes the session the connect acquired and opens no other: connect is refused not-sent and neither holder is left connected", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    const a = await getOrCreateProvider(connection);
    const b = await getOrCreateProvider(connection);
    await a.disconnect();
    await b.connect();
    expect(names(seen)).toEqual(["open", "close", "open"]);

    const connecting = rejection(() => a.connect());
    await a.disconnect();
    const overtaken = await connecting;
    expect(overtaken).toBeInstanceOf(ConnectionError);
    expect(notSent(overtaken)).toBe(true);
    expect(names(seen)).toEqual(["open", "close", "open", "close"]);
    expect([a.isConnected(), b.isConnected()]).toEqual([false, false]);
    expect(getProviderCacheStats().connections).not.toContain(connection.id);
  });

  test("concurrent connect calls on one cached provider share one acquisition: both resolve, the package's open is called once, and the provider reads connected; a disconnect overtakes both", async () => {
    hooksFor(FULL);
    const connection = connectionOf(FULL);
    const provider = await getOrCreateProvider(connection);
    await provider.disconnect();

    const opening = signal();
    const answered = held();
    const seen = hooksFor(FULL, {
      open: () => {
        opening.called();
        return answered.answer;
      },
    });
    const first = provider.connect();
    const second = provider.connect();
    await opening.reached;
    answered.release({ handle: { session: randomUUID() }, engineUser: "reader" });
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    expect(names(seen)).toEqual(["open"]);
    expect(provider.isConnected()).toBe(true);
    expect((await provider.query("SELECT 1")).rows).toHaveLength(1);
    await provider.disconnect();
    expect(names(seen)).toEqual(["open", "execute", "close"]);

    // A disconnect overtakes the one acquisition both share, so neither connect binds the session it answers.
    const again = hooksFor(FULL);
    const overtaken = [rejection(() => provider.connect()), rejection(() => provider.connect())];
    await provider.disconnect();
    for (const refused of await Promise.all(overtaken)) {
      expect(refused).toBeInstanceOf(ConnectionError);
      expect(notSent(refused)).toBe(true);
    }
    expect(names(again)).toEqual(["open", "close"]);
    expect(provider.isConnected()).toBe(false);
    expect(getProviderCacheStats().connections).not.toContain(connection.id);
  });

  test("a cached provider whose connection changes a field its key frames between disconnect and connect acquires the session of the changed connection, reads it connected, and its disconnect closes that session", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    const provider = await getOrCreateProvider(connection);
    await provider.disconnect();
    // The host rotates the connection's password on its own record, which the provider holds.
    (connection as { password?: string }).password = randomUUID();
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    expect((await provider.query("SELECT 1")).rows).toHaveLength(1);
    expect(names(seen)).toEqual(["open", "close", "open", "execute"]);
    await provider.disconnect();
    expect(names(seen)).toEqual(["open", "close", "open", "execute", "close"]);
    expect(provider.isConnected()).toBe(false);
    expect(getProviderCacheStats().connections).not.toContain(connection.id);
  });

  test("readObjectProfile refuses a readOnly in its execution context in getOrCreateProvider's words, not-sent, before the package is called, since it reads on the cached writable session", async () => {
    const seen = hooksFor(FULL);
    for (const readOnly of [true, false]) {
      const refused = await rejection(() =>
        readObjectProfile(connectionOf(FULL), { path: ["s1", "thing"], columns: ["id"] }, { readOnly } as never),
      );
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as Error).message).toStartWith("getOrCreateProvider takes no readOnly in its execution context");
      expect(notSent(refused)).toBe(true);
    }
    expect(names(seen)).toEqual([]);
  });

  test("getOrCreateProvider refuses a readOnly in its execution context for a package engine in the words the factory refuses it for a legacy engine, not-sent, before the package is called; a caller's own wait ends its call with the wait's reason; and queryReadOnly answers the legacy words, since the cache holds writable sessions", async () => {
    // The factory's words for a legacy engine, which the refusal of a legacy connection answered until LibreDB, the last
    // legacy engine, moved into its provider package (#3182).
    const legacyWords =
      "getOrCreateProvider takes no readOnly in its execution context: it caches writable providers, so a read-only one would be served to every later request. Build a read-only provider with createDatabaseProvider instead.";
    const seen = hooksFor(FULL);
    for (const readOnly of [true, false]) {
      const refused = await rejection(() => getOrCreateProvider(connectionOf(FULL), {}, { readOnly } as never));
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect((refused as Error).message).toBe(legacyWords);
      expect(notSent(refused)).toBe(true);
    }
    expect(names(seen)).toEqual([]);

    // The caller's wait ends its own call with its reason, by reference; the open goes on and admits itself.
    const opening = signal();
    const answered = held();
    const waited = hooksFor(FULL, {
      open: () => {
        opening.called();
        return answered.answer;
      },
    });
    const connection = connectionOf(FULL);
    const stop = new AbortController();
    const reason = new Error("the host stopped waiting");
    const waiting = rejection(() => getOrCreateProvider(connection, {}, {}, { signal: stop.signal }));
    await opening.reached;
    stop.abort(reason);
    expect(await waiting).toBe(reason);
    answered.release({ handle: { session: randomUUID() } });
    const provider = await getOrCreateProvider(connection);
    expect(names(waited)).toEqual(["open"]);

    const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 1_000_000 };
    const refused = await rejection(() => provider.queryReadOnly?.("SELECT 1", budget));
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toBe(
      "Read-only execution requires a provider opened under the agent read-only profile",
    );
    expect(notSent(refused)).toBe(true);
    expect(names(waited)).toEqual(["open"]);
    await removeProvider(connection.id);
  });

  test("getOrCreateProvider refuses an execution context that is not plain data for a package engine, as createDatabaseProvider refuses it, not-sent, before the package's open is called", async () => {
    class Context {
      allowExternalFileAccess = false;
    }
    const contexts: [string, unknown][] = [
      ["a class instance", new Context()],
      [
        "a getter",
        {
          get allowExternalFileAccess() {
            return false;
          },
        },
      ],
      ["an inherited field", Object.create({ allowExternalFileAccess: false })],
      ["a field that is not enumerable", Object.defineProperty({}, "owner", { value: "u", enumerable: false })],
    ];
    const seen = hooksFor(FULL);
    for (const [shape, execution] of contexts) {
      const connection = connectionOf(FULL);
      const built = await rejection(() => createDatabaseProvider(connection, {}, execution as never));
      const refused = await rejection(() => getOrCreateProvider(connection, {}, execution as never));
      expect({ shape, refused }).toEqual({ shape, refused: expect.any(DatabaseConfigError) });
      expect({ shape, message: (refused as Error).message }).toEqual({
        shape,
        message: "The execution context must be a plain object of data fields; no provider was built.",
      });
      expect((refused as Error).message).toBe((built as Error).message);
      expect({ shape, notSent: notSent(refused) }).toEqual({ shape, notSent: true });
      expect(getProviderCacheStats().connections).not.toContain(connection.id);
    }
    expect(names(seen)).toEqual([]);
  });

  test("a failed acquisition of a cached provider is answered as the open's failure, not-sent, with the connection's credential withheld, at getOrCreateProvider and at connect; a connect budget's end as Studio's deadline; and a connection the open check refuses before the package's open is called", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine);
        const password = connection.password as string;
        const failing = { open: () => Promise.reject(new Error(`no route to ${password}`)) };
        hooksFor(engine, failing);
        const atBuild = await rejection(() => getOrCreateProvider(connection));
        hooksFor(engine);
        const provider = await getOrCreateProvider(connection);
        await provider.disconnect();
        hooksFor(engine, failing);
        const atConnect = await rejection(() => provider.connect());
        for (const failed of [atBuild, atConnect]) {
          expect(failed).toBeInstanceOf(ConnectionError);
          expect(notSent(failed)).toBe(true);
          expect(textsOf(failed)).not.toContain(password);
          if (engine === FULL) {
            expect((failed as Error).message).toBe(
              "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
            );
          }
        }
        expect(provider.isConnected()).toBe(false);
        expect(getProviderCacheStats().connections).not.toContain(connection.id);
      }
      const routes = error.mock.calls.map((call) => (call[2] as { route?: string } | undefined)?.route);
      expect(routes).toContain("library/getOrCreateProvider");
      expect(routes).toContain("library/connect");
      for (const call of error.mock.calls) expect(textsOf(call[1])).not.toContain("no route to");
    } finally {
      error.mockRestore();
    }

    // An open that never answers: only the engine's connect budget ends it, as Studio's own deadline.
    const opening = signal();
    hooksFor(FULL, {
      open: () => {
        opening.called();
        return new Promise(() => undefined);
      },
    });
    jest.useFakeTimers();
    try {
      const expiring = rejection(() => getOrCreateProvider(connectionOf(FULL)));
      await opening.reached;
      const budget = packageConnectBudget(servedEngineRecord(FULL));
      jest.advanceTimersByTime(budget);
      const expired = await expiring;
      expect(expired).toBeInstanceOf(StudioTimeoutRefusal);
      expect((expired as Error).message).toBe(openDeadlineSentence(budget));
      expect(notSent(expired)).toBe(true);
    } finally {
      jest.useRealTimers();
    }

    const seen = hooksFor(FULL);
    const refused = await rejection(() => getOrCreateProvider(connectionOf(FULL, { port: 70_000 })));
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect(notSent(refused)).toBe(true);
    expect(names(seen)).toEqual([]);
    expect(getProviderCacheStats().size).toBe(0);
  });

  test("a cached provider's acquisition the package's own open refuses is recorded as the package's own failure, at getOrCreateProvider and at connect", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const engine of [FULL, WORDS]) {
        const connection = connectionOf(engine);
        for (const [thrown, answered] of [
          [providerError("config", { message: "no account and no pin" }), DatabaseConfigError],
          [new Error(`no route to ${connection.password}`), ConnectionError],
        ] as const) {
          const failing = { open: () => Promise.reject(thrown) };
          hooksFor(engine, failing);
          const atBuild = await rejection(() => getOrCreateProvider(connection));
          hooksFor(engine);
          const provider = await getOrCreateProvider(connection);
          await provider.disconnect();
          hooksFor(engine, failing);
          const atConnect = await rejection(() => provider.connect());
          for (const [member, failed] of [
            ["getOrCreateProvider", atBuild],
            ["connect", atConnect],
          ] as const) {
            expect({ engine, member, failed }).toEqual({ engine, member, failed: expect.any(answered) });
            expect({ engine, member, notSent: notSent(failed) }).toEqual({ engine, member, notSent: true });
            expect({ engine, member, recorded: isProviderPackageOpenFailure(failed) }).toEqual({
              engine,
              member,
              recorded: true,
            });
          }
          expect(isProviderPackageOpenFailure(thrown)).toBe(false);
          expect(provider.isConnected()).toBe(false);
          expect(getProviderCacheStats().connections).not.toContain(connection.id);
        }
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a refused list of cautions the open answered is logged once per cached session, whichever provider of it is asked and however often", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooksFor(FULL, {
        open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions: [{ id: "no-such-caution" }] }),
      });
      const connection = connectionOf(FULL);
      const first = await getOrCreateProvider(connection);
      const second = await getOrCreateProvider(connection);
      const warnings = [
        await first.testConnectionWarnings?.(),
        await second.testConnectionWarnings?.(),
        await first.testConnectionWarnings?.(),
      ];
      expect(warnings[0]).toHaveLength(1);
      expect(warnings.slice(1)).toEqual([warnings[0], warnings[0]]);
      expect(error).toHaveBeenCalledTimes(1);
      await removeProvider(connection.id);
    } finally {
      error.mockRestore();
    }
  });

  test("getOrCreateProvider opens a package engine's SSH tunnel through the tunnel pool itself and hands the open its local end and far end, and the tunnel closes with the connection's last cached session", async () => {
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
    const provider = await getOrCreateProvider(connection);
    expect(tunnelEvents).toEqual(["dial sessions.local:7001", "tunnel opened"]);
    const [ctx] = contexts;
    expect([ctx?.connection.host, ctx?.connection.port]).toEqual(["127.0.0.1", TUNNEL_LOCAL_PORT]);
    expect(ctx?.tunnelFarEnd).toEqual({ host: "sessions.local", port: 7001 });
    // The cache opens the tunnel, so the provider's own check takes the connection's tunnel unopened.
    provider.validate();
    expect((await provider.query("SELECT 1")).rows).toHaveLength(1);

    await provider.disconnect();
    expect(tunnelEvents.slice(2)).toEqual([`tunnels closed of ${connection.id}`]);
    await provider.connect();
    expect(tunnelEvents.slice(3)).toEqual(["dial sessions.local:7001", "tunnel opened"]);
    expect(names(seen)).toEqual(["open", "execute", "close", "open"]);
    await removeProvider(connection.id);
    expect(tunnelEvents.slice(5)).toEqual([`tunnels closed of ${connection.id}`]);
  });

  test("a cached provider acquired under another query timeout reopens the cache's session handed its own statement timeout and runs its statements under it, and the provider acquired before reads not connected", async () => {
    const seen = hooksFor(FULL);
    const base = connectionOf(FULL);
    const brief = { ...base, queryTimeout: 5_000 } as DatabaseConnection;
    const patient = { ...base, queryTimeout: 600_000 } as DatabaseConnection;
    const first = await getOrCreateProvider(brief);
    const second = await getOrCreateProvider(patient);
    // As a legacy cached provider opened with another query timeout is disconnected and opened again.
    expect(names(seen)).toEqual(["open", "close", "open"]);
    const handed = seen.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);
    expect(handed.map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000, 600_000]);
    expect(first.isConnected()).toBe(false);
    expect(second.config).toBe(patient);
    const before = Date.now();
    await second.query("SELECT 1");
    const [deadline] = seen.calls
      .filter(({ name }) => name === "execute")
      .map(({ args }) => (args[2] as { deadline: number }).deadline);
    // The statement's deadline is its connection's statement timeout plus the host's slack, which this tolerance bounds.
    expect((deadline as number) - before).toBeGreaterThanOrEqual(600_000);
    expect((deadline as number) - before).toBeLessThan(615_000);
    await removeProvider(base.id);
  });

  test("the library installs the host core from its own composition root when it answers a package engine's cached provider, and refuses a core another root installed before any open", async () => {
    const seen = hooksFor(FULL);
    const connection = connectionOf(FULL);
    forgetHostCore();
    await getOrCreateProvider(connection);
    expect(installedCore()?.root).toBe("library");
    await removeProvider(connection.id);

    forgetHostCore();
    installHostCore(createHostCore(), "test");
    try {
      const refused = await rejection(() => getOrCreateProvider(connectionOf(FULL)));
      expect(refused).toBeInstanceOf(HostCoreBootOrderError);
      expect((refused as Error).message).toContain("by the test composition root");
      expect(names(seen)).toEqual(["open", "close"]);
      expect(getProviderCacheStats().size).toBe(0);
    } finally {
      forgetHostCore();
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

/** A bundled package's admitted record, its implementation the recording one. */
type BundledPackage = ReturnType<typeof admittedFor>;

/**
 * Installs the catalog of every package the distribution bundles, each paired with the recording implementation, and
 * runs `each` on every engine they serve, with the record of its package and the calls recorded so far. The caches are
 * cleared first, so no session of a catalog before is read.
 */
async function overBundledEngines(
  each: (pkg: BundledPackage, declared: ProviderManifest["engines"][number], seen: string[]) => Promise<void>,
): Promise<void> {
  const bundled = bundledPackages(REPOSITORY_ROOT);
  expect(bundled.length).toBeGreaterThan(0);
  const seen: string[] = [];
  let register = STUDIO_GRANT_REGISTER;
  const admitted = bundled.map(({ name, version, manifestFile }) => {
    const verdict = VALIDATOR.validate(JSON.parse(readFileSync(manifestFile, "utf8")));
    if (!verdict.admitted) throw new Error(`${name}'s manifest is refused`);
    // Each is a package the distribution ships, so a state directory its manifest states is granted.
    const pkg = admittedFor(name, verdict.manifest, { version, bundled: true });
    register = register.withPackageRows(manifestGrantRows(pkg, verdict.manifest));
    return Object.assign({}, pkg, {
      record: Object.assign({}, pkg.record, { impl: recordingImpl(verdict.manifest, seen) }),
    });
  });
  await clearProviderCache();
  forgetServerCatalog();
  installServerCatalog(composeServerCatalog(admitted, [], register));
  const error = spyOn(logger, "error").mockImplementation(() => undefined);
  const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
  try {
    for (const pkg of admitted) {
      for (const declared of pkg.manifest.engines) await each(pkg, declared, seen);
    }
  } finally {
    error.mockRestore();
    warn.mockRestore();
  }
}

/**
 * The address a bundled engine's connection names, on port 1 of loopback: where its manifest states that its host is
 * an endpoint URL (`connection.hostEndpoint`), that URL of the first scheme it lists, which carries the port, else
 * the bare host and the port, each where its form has one: an engine reached at one fixed address refuses a stored
 * host or port.
 * Every other field its rules declare required holds a value generated at run time, so the open check's refusal of a
 * blank required secret is never what answers.
 */
function loopbackAddress(declared: ProviderManifest["engines"][number]): Record<string, unknown> {
  const endpoint = declared.connection.hostEndpoint;
  const scheme = endpoint?.schemes[0]?.scheme;
  const { fields } = declared.connection;
  const required = Object.fromEntries(
    (declared.connection.fieldRules ?? [])
      .filter(({ field, required }) => required !== undefined && field !== "host" && field !== "port")
      .map(({ field }) => [field, randomUUID()]),
  );
  return scheme === undefined
    ? {
        ...required,
        // `connectionOf` names a host of its own, which `undefined` takes away.
        host: fields.includes("host") ? "127.0.0.1" : undefined,
        ...(fields.includes("port") ? { port: 1 } : {}),
      }
    : { ...required, host: `${scheme}://127.0.0.1:1/` };
}

/** Runs `member` and answers whether it reached the package's call `name`, refused not-sent where not. */
async function reaches(seen: string[], name: string, member: () => Promise<unknown>): Promise<boolean> {
  const before = seen.length;
  const outcome = await member().then(
    () => undefined,
    (failure: unknown) => failure,
  );
  const reached = seen.slice(before).includes(name);
  if (!reached) expect(notSent(outcome)).toBe(true);
  return reached;
}

/** Expects `provider` of `declared`, served by `pkg`, to offer the members its manifest's calls offer, and no other. */
function expectMembersOffered(
  provider: DatabaseProvider,
  pkg: BundledPackage,
  declared: ProviderManifest["engines"][number],
): void {
  const calls = composeCalls(pkg.manifest.calls);
  const engine = servedEngineRecord(declared.id);
  expect(provider.getCapabilities()).toEqual(
    recordCapabilities(engine, declaredSessionModel(engine), { ...servedPackage(engine).session, calls }),
  );
  expect(provider.readObjectSource === undefined).toBe(calls.objects.source !== "offered");
  expect(provider.scanKeysPage === undefined).toBe(calls.objects.keyScan !== "offered");
  expect(provider.previewMaintenance === undefined).toBe(calls.maintenance.preview !== "offered");
  expect(provider.queryReadOnly === undefined).toBe(!engine.offers.readOnlyStatements);
  expect(provider.testConnectionWarnings === undefined).toBe(!engine.offers.testCautions);
  expect(hasCancelQuery(provider)).toBe(calls.console.cancel === "offered");
}

/** Expects each member of connected `provider` of `declared` to reach the call its manifest offers, and only that. */
async function expectMembersReach(
  provider: DatabaseProvider,
  pkg: BundledPackage,
  declared: ProviderManifest["engines"][number],
  seen: string[],
): Promise<void> {
  const { calls } = pkg.manifest;
  expect(await reaches(seen, "execute", () => provider.query("x"))).toBe(true);
  expect(await reaches(seen, "health", () => provider.getHealth())).toBe(true);
  expect(await reaches(seen, "tree", () => provider.listContainers())).toBe(calls.objects.tree === "offered");
  const sourceKind = declared.objects?.objectKinds.find((kind) => kind.sourceLanguage !== undefined);
  if (provider.readObjectSource !== undefined && sourceKind !== undefined) {
    const levels = declared.objects?.containerLevels.length ?? 0;
    const sourcePath = [...Array.from({ length: levels }, (_, at) => `c${at}`), "o"];
    expect(await reaches(seen, "source", () => provider.readObjectSource?.(sourcePath, sourceKind.id) as never)).toBe(
      true,
    );
  }
  if (provider.scanKeysPage !== undefined) {
    expect(await reaches(seen, "keyScan", () => provider.scanKeysPage?.({ cursor: "0", count: 1 }) as never)).toBe(
      true,
    );
  }
  for (const [panel, read] of Object.entries(PANEL_MEMBERS)) {
    const offered =
      calls.monitoring.panel === "offered" &&
      declared.facets.monitoring[panel as keyof typeof PANEL_MEMBERS] === "offered";
    expect(await reaches(seen, "panel", () => read(provider))).toBe(offered);
  }
  // An operation whose spec offers only the named-object placement is run on one, as the maintenance route requires.
  const maintenance = composeMaintenance(declared.facets);
  const analyze = maintenance.maintenanceSpecs.find((spec) => spec.operation === "analyze");
  const target = analyze !== undefined && analyze.perEntity && !analyze.global ? "o" : undefined;
  expect(await reaches(seen, "run", () => provider.runMaintenance("analyze", target))).toBe(
    calls.maintenance.run === "offered" && maintenance.maintenance.includes("analyze"),
  );
}

describe("the published library's session-backed provider over the distribution's bundled packages", () => {
  test("for every package the distribution bundles, createDatabaseProvider answers its engine a provider whose members reach the calls its manifest offers, and refuses or omits the others", async () => {
    await overBundledEngines(async (pkg, declared, seen) => {
      const provider = await createDatabaseProvider(connectionOf(declared.id, loopbackAddress(declared)));
      expectMembersOffered(provider, pkg, declared);
      expect(await reaches(seen, "open", () => provider.connect())).toBe(true);
      await expectMembersReach(provider, pkg, declared, seen);
      expect(await reaches(seen, "close", () => provider.disconnect())).toBe(true);
    });
  });

  test("for every package the distribution bundles, getOrCreateProvider answers its engine a connected provider over one cached session whose members reach the calls its manifest offers, and removeProvider closes it", async () => {
    await overBundledEngines(async (pkg, declared, seen) => {
      const connection = connectionOf(declared.id, loopbackAddress(declared));
      // The full editor reach: the cached path reads an absent posture as denied, which a file engine's grant refuses.
      const trusted = { allowExternalFileAccess: true };
      let provider: DatabaseProvider | undefined;
      expect(
        await reaches(seen, "open", async () => {
          provider = await getOrCreateProvider(connection, {}, trusted);
        }),
      ).toBe(true);
      if (provider === undefined) throw new Error(`getOrCreateProvider answered no provider for ${declared.id}`);
      expect(provider.isConnected()).toBe(true);
      const before = seen.length;
      await getOrCreateProvider(connection, {}, trusted);
      expect(seen.slice(before)).not.toContain("open");
      expect(getProviderCacheStats().connections).toContain(connection.id);
      expectMembersOffered(provider, pkg, declared);
      await expectMembersReach(provider, pkg, declared, seen);
      expect(await reaches(seen, "close", () => removeProvider(connection.id))).toBe(true);
      expect(provider.isConnected()).toBe(false);
    });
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
  const [first] = bundledPackages(REPOSITORY_ROOT);
  if (first === undefined) throw new Error("the distribution bundles no package");
  const manifest = JSON.parse(readFileSync(first.manifestFile, "utf8")) as ProviderManifest;
  return manifest.engines[0]?.id ?? "";
}
