import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { isStudioFailure, packageFailureAnswer } from "@/lib/api/package-errors";
import { DatabaseConfigError, FacetNotOfferedError } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import type { ProviderTextScrub } from "@/lib/db/operations/provider-text";
import type { ServerLevel } from "@libredb/provider-sdk/manifest";
import type { CachedSession } from "@/lib/db/factory";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { MaintenanceDeclaration } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";

/** The editor cache's entries by connection id and frame, as `findCachedEditorEntry` reads them, and each lookup. */
const cachedEntries = new Map<string, CachedSession>();
const lookups: string[][] = [];
/**
 * The editor cache's catalog sessions by connection id and frame, as `findCachedCatalogEntries` answers them, each
 * with its catalog and the server level it was opened at; each lookup is recorded in `lookups` with a "catalogs" mark.
 */
const cachedCatalogs = new Map<string, { catalog: string; level: ServerLevel; entry: CachedSession }[]>();
/** Every open of an editor session, as `getOrCreateEditorSession` receives it, and the entry the case sets it to answer. */
const openedEditor: { connection: EngineConnection; engine: EngineRecord; context: unknown; rest: unknown[] }[] = [];
let editorEntry: CachedSession;
/** Every open of a metadata session of any record, as `getOrCreateMetadataSession` receives it, and its entry. */
const openedMetadataSessions: {
  connection: EngineConnection;
  engine: EngineRecord;
  context: unknown;
  rest: unknown[];
}[] = [];
let metadataEntry: CachedSession;
/** Every lookup of an open metadata session, as `findCachedMetadataEntry` receives it, and the entry it answers. */
const metadataLookups: { connection: EngineConnection; engine: EngineRecord; context: unknown }[] = [];
let foundMetadataEntry: CachedSession | null = null;
/**
 * Every open of a catalog's session, as `getOrCreateCatalogSession` receives it, answering the entry the case sets. A
 * server-level connection's tree and source targets, rooted on its server session, are read over a planted package
 * (tests/api/db/objects/server-level-catalogs.test.ts), since their model is the engine's declared one.
 */
const openedCatalogs: { connection: EngineConnection; engine: EngineRecord; context: unknown; rest: unknown[] }[] = [];
let catalogEntry: CachedSession;
/** Every open of a read-only statement session, as `getOrCreateReadOnlyStatementSession` receives it, and its entry. */
const openedReadOnly: { connection: EngineConnection; engine: EngineRecord; context: unknown; rest: unknown[] }[] = [];
let readOnlyEntry: CachedSession;
mock.module("@/lib/db/factory", () => ({
  getOrCreateReadOnlyMetadataSession: async () => {
    throw new Error("getOrCreateReadOnlyMetadataSession is not read by this suite");
  },
  getOrCreateReadOnlyStatementSession: async (
    connection: EngineConnection,
    engine: EngineRecord,
    context: unknown,
    ...rest: unknown[]
  ) => {
    openedReadOnly.push({ connection, engine, context, rest });
    return readOnlyEntry;
  },
  getOrCreateMetadataSession: async (
    connection: EngineConnection,
    engine: EngineRecord,
    context: unknown,
    ...rest: unknown[]
  ) => {
    openedMetadataSessions.push({ connection, engine, context, rest });
    return metadataEntry;
  },
  findCachedMetadataEntry: async (connection: EngineConnection, engine: EngineRecord, context: unknown) => {
    metadataLookups.push({ connection, engine, context });
    return foundMetadataEntry;
  },
  findCachedEditorEntry: (connectionId: string, frame: string) => {
    lookups.push([connectionId, frame]);
    return cachedEntries.get(`${connectionId}\u0000${frame}`) ?? null;
  },
  getOrCreateCatalogSession: async (
    connection: EngineConnection,
    engine: EngineRecord,
    context: unknown,
    ...rest: unknown[]
  ) => {
    openedCatalogs.push({ connection, engine, context, rest });
    return catalogEntry;
  },
  getOrCreateServerSession: async () => {
    throw new Error("getOrCreateServerSession is not read by this suite");
  },
  // The cancel's targets are read over a planted package (tests/api/db/objects/server-level-catalogs.test.ts).
  findCachedCatalogEntries: (connectionId: string, frame: string) => {
    lookups.push(["catalogs", connectionId, frame]);
    return cachedCatalogs.get(`${connectionId}\u0000${frame}`) ?? [];
  },
  getOrCreateEditorSession: async (
    connection: EngineConnection,
    engine: EngineRecord,
    context: unknown,
    ...rest: unknown[]
  ) => {
    openedEditor.push({ connection, engine, context, rest });
    return editorEntry;
  },
}));

const {
  assertEditorFieldsOffered,
  cachedEditorConsoleTarget,
  editorMaintenanceOpening,
  editorMonitoringTarget,
  editorSourceTarget,
  editorTarget,
  metadataMaintenanceOpening,
  metadataMonitoringTarget,
  metadataTreeTarget,
  openMetadataMonitoringTarget,
  readOnlyStatementSession,
} = await import("@/lib/api/editor-provider");

const connection = { id: "c", name: "c", type: "libredb", host: "h", database: "" } as DatabaseConnection;

// The record is the embedded store's, the legacy stand-in since PostgreSQL's move into its provider package (#3177),
// crafted to be granted a session per database, as PostgreSQL's legacy row was: no legacy engine left declares one.
const { forgetServerCatalog, installServerCatalog } = await import("@/lib/db/server-catalog");
const { craftedCatalog } = await import("../../../helpers/package-catalog");
const { DATABASE_SERVER_LEVEL } = await import("../../../helpers/server-level-package");
beforeAll(() =>
  installServerCatalog(craftedCatalog({ libredb: { serverLevelAtCatalogChoice: DATABASE_SERVER_LEVEL } })),
);
afterAll(forgetServerCatalog);
const session = (role: string) => ({ role });

/**
 * A provider package's record stand-in of `id`: no offer set, and the server level at the choice of database granted
 * where `serverLevel` says so, its databases selected by the field `database`, the one grant a catalog's routing reads.
 */
function packageRecord(id: string, serverLevel = false): EngineRecord {
  const granted = serverLevel ? DATABASE_SERVER_LEVEL : null;
  return { id, offers: {}, grants: { serverLevelAtCatalogChoice: granted } } as unknown as EngineRecord;
}

/** The refusal of `catalog` on a connection of `engine` that serves no catalog session (`assertCatalogServed`). */
const catalogRefusal = (engine: string, catalog: string) =>
  `This ${engine} connection runs every request in its own database and cannot run one in "${catalog}"`;

/** What the query route runs one statement on, for any record: the editor's session of the record, opened once. */
describe("editorTarget", () => {
  const packageEngine = packageRecord("acmeps");
  const packageConnection = { id: "p", name: "p", type: "acmeps", queryTimeout: 1234 } as unknown as EngineConnection;
  /** A provider package's session entry, its session and environment stand-ins the case reads back by reference. */
  function sessionEntry() {
    const session = { calls: {}, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = { opened: { session, env }, engine: packageEngine, running: 0 } as unknown;
    return { entry: entry as CachedSession, session, env };
  }

  test("editorTarget opens a package record's editor session under the session's editor posture: its session with its entry and the connection's statement timeout", async () => {
    // The case also read a legacy provider's console target in the request's catalog before LibreDB, the last legacy
    // engine, moved into its provider package (#3182); that path goes with the legacy machinery in M18a (backlog
    // PP398).
    openedEditor.length = 0;
    const wait = { signal: new AbortController().signal };

    // A package's: its session, its declared environment, the connection's statement timeout, each call on the entry.
    const { entry, session: packageSession, env } = sessionEntry();
    editorEntry = entry;
    const target = await editorTarget(session("user"), packageConnection, packageEngine, undefined, wait);
    expect(target.session as unknown).toBe(packageSession);
    expect(target.env as unknown).toBe(env);
    expect(target.timeout()).toBe(1234);
    target.started();
    expect(entry.running).toBe(1);
    target.ended({ kind: "page" });
    expect(entry.running).toBe(0);

    // One open per call, of the record handed, under the editor posture of the session, with the request's own wait.
    expect(openedEditor.map((open) => [open.connection, open.engine, open.context])).toEqual([
      [packageConnection, packageEngine, { allowExternalFileAccess: false }],
    ]);
    expect(openedEditor[0]?.rest[0]).toBe(wait);
  });

  test("a catalog on a connection that serves no catalog session is refused, not-sent, before any open", async () => {
    editorEntry = sessionEntry().entry;
    openedEditor.length = 0;
    openedCatalogs.length = 0;

    const raised = await editorTarget(session("user"), packageConnection, packageEngine, "shop").catch(
      (error: unknown) => error,
    );
    expect(raised).toBeInstanceOf(DatabaseConfigError);
    expect((raised as DatabaseConfigError).message).toBe(catalogRefusal("acmeps", "shop"));
    expect(errorOutcome(raised)).toBe("not-sent");
    // Studio's own refusal, so the query route's open answers it as itself, never as the package's.
    expect(isStudioFailure(raised)).toBe(true);
    expect(packageFailureAnswer(packageEngine, "open", raised, {} as ProviderTextScrub, "/api/db/query")).toBe(raised);
    expect([openedEditor, openedCatalogs]).toEqual([[], []]);
  });

  test("a catalog on a server-level connection runs on that catalog's session, opened with the request's wait", async () => {
    const served = packageRecord("acmeps", true);
    const { entry, session: catalogSession } = sessionEntry();
    catalogEntry = entry;
    openedEditor.length = 0;
    openedCatalogs.length = 0;
    const wait = { signal: new AbortController().signal };

    const target = await editorTarget(session("user"), packageConnection, served, "shop", wait);
    expect(target.session as unknown).toBe(catalogSession);
    expect(openedCatalogs.map((open) => [open.connection, open.engine, open.context, ...open.rest])).toEqual([
      [packageConnection, served, { allowExternalFileAccess: false }, "shop", wait],
    ]);
    expect(openedEditor).toEqual([]);
  });
});

/** The request fields of the editor's routes a record may not offer, refused by name before any open. */
describe("assertEditorFieldsOffered", () => {
  /** The plan offer of a record that offers a plan: asked by request. */
  const PLAN = { asked: "request", background: false, liveEstimate: false } as const;
  const offering = (offers: Partial<EngineRecord["offers"]>) =>
    ({
      id: "acmefields",
      grants: { serverLevelAtCatalogChoice: null },
      plan: offers.explain === true ? PLAN : null,
      offers: {
        explain: false,
        database: false,
        unboundedPage: false,
        editorStatements: true,
        ...offers,
      },
    }) as unknown as EngineRecord;
  const NOTHING = offering({});
  const EVERYTHING = offering({
    explain: true,
    database: true,
    unboundedPage: true,
  });
  const fieldConnection = { id: "f", name: "f", type: "acmefields" } as unknown as EngineConnection;
  const request = (fields: { explain?: boolean; database?: number; unlimited?: boolean; catalog?: unknown }) => ({
    connection: fieldConnection,
    body: fields.catalog === undefined ? {} : { catalog: fields.catalog },
    explain: fields.explain === true,
    database: fields.database,
    unlimited: fields.unlimited === true,
  });
  /** What `assertEditorFieldsOffered` raised for `engine` and `fields`, or undefined when it raised nothing. */
  const refusalOf = (engine: EngineRecord, fields: Parameters<typeof request>[0]): unknown => {
    try {
      assertEditorFieldsOffered(engine, request(fields));
      return undefined;
    } catch (error) {
      return error;
    }
  };
  const fieldSentence = (field: string) =>
    `This connection's engine does not offer the request field ${field} in this LibreDB Studio, so Studio opened nothing.`;
  const CATALOG_SENTENCE = catalogRefusal("acmefields", "shop");

  test("refuses the first field the record does not offer by name, FacetNotOfferedError not-sent, explain before database before catalog before options.unlimited, and reads a catalog before any of them", () => {
    const all = { explain: true, database: 2, catalog: "shop", unlimited: true };
    // A catalog on a connection that serves no catalog session is refused in its place, a not-sent DatabaseConfigError.
    const catalogRefused = refusalOf(NOTHING, { catalog: "shop", unlimited: true });
    expect(catalogRefused).toBeInstanceOf(DatabaseConfigError);
    expect([(catalogRefused as Error).message, errorOutcome(catalogRefused)]).toEqual([CATALOG_SENTENCE, "not-sent"]);
    for (const [fields, operation, sentence] of [
      [all, "explain", fieldSentence("explain")],
      [{ ...all, explain: false }, "database", fieldSentence("database")],
      [{ unlimited: true }, "options.unlimited", fieldSentence("options.unlimited")],
    ] as const) {
      const refused = refusalOf(NOTHING, fields);
      expect(refused).toBeInstanceOf(FacetNotOfferedError);
      const { message, facet, provider } = refused as FacetNotOfferedError;
      expect([message, facet, (refused as FacetNotOfferedError).operation, provider]).toEqual([
        sentence,
        "console",
        operation,
        undefined,
      ]);
      expect(errorOutcome(refused)).toBe("not-sent");
    }

    // A request setting none of them, and a record that offers each field it sets, are refused nothing; a catalog is
    // refused on every connection that serves no catalog session.
    expect(refusalOf(NOTHING, {})).toBeUndefined();
    expect(refusalOf(EVERYTHING, { ...all, catalog: undefined })).toBeUndefined();
    expect((refusalOf(EVERYTHING, all) as DatabaseConfigError).message).toBe(CATALOG_SENTENCE);
    // On a server-level connection a catalog is taken.
    const served = {
      ...EVERYTHING,
      grants: { serverLevelAtCatalogChoice: DATABASE_SERVER_LEVEL },
    } as unknown as EngineRecord;
    expect(refusalOf(served, all)).toBeUndefined();

    // A malformed catalog is read first, so its 400 comes before any field's refusal.
    expect(refusalOf(NOTHING, { explain: true, catalog: 7 })).toBeInstanceOf(DatabaseConfigError);
    expect(refusalOf(EVERYTHING, { catalog: 7 })).toBeInstanceOf(DatabaseConfigError);
  });

  test("hands back the record's plan offer for a request that asks a plan, and none for one that asks none", () => {
    expect(assertEditorFieldsOffered(EVERYTHING, request({ explain: true }))).toBe(PLAN);
    expect(assertEditorFieldsOffered(EVERYTHING, request({}))).toBeNull();
    expect(assertEditorFieldsOffered(NOTHING, request({}))).toBeNull();
  });

  test("refuses an editor statement on a record that offers none, before every field, by name and not-sent", () => {
    const sentence =
      "This connection's engine runs no editor statement in this LibreDB Studio: its provider package's execute serves only the read-only statement session agent mode and MCP read through, so Studio opened nothing.";
    const READ_ONLY_ONLY = offering({ editorStatements: false });
    // Whatever fields the request sets, a malformed catalog included, the statement itself is refused first.
    for (const fields of [{}, { explain: true, database: 2, catalog: "shop", unlimited: true }, { catalog: 7 }]) {
      const refused = refusalOf(READ_ONLY_ONLY, fields);
      expect(refused).toBeInstanceOf(FacetNotOfferedError);
      expect([
        (refused as FacetNotOfferedError).message,
        (refused as FacetNotOfferedError).facet,
        (refused as FacetNotOfferedError).operation,
        (refused as FacetNotOfferedError).provider,
      ]).toEqual([sentence, "console", "editorStatement", undefined]);
      expect(errorOutcome(refused)).toBe("not-sent");
    }
    // A record that offers it is refused nothing new.
    expect(refusalOf(NOTHING, {})).toBeUndefined();
  });
});

/** The object tree's session of any record: the record's metadata session by its form. */
describe("readOnlyStatementSession", () => {
  test("a provider package's read-only statement session opens under the session's editor posture with the caller's wait, and answers the statements and tree targets of its one entry", async () => {
    const packageEngine = packageRecord("acmeros");
    const password = randomUUID();
    const packageConnection = { id: "p", name: "p", type: "acmeros", password } as unknown as EngineConnection;
    const packageSession = { calls: {}, marker: randomUUID() };
    const env = { marker: randomUUID() };
    readOnlyEntry = {
      opened: { session: packageSession, env },
      engine: packageEngine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    openedReadOnly.length = 0;
    const wait = { signal: new AbortController().signal };
    const { statements, tree } = await readOnlyStatementSession(
      session("admin"),
      packageConnection,
      packageEngine,
      wait,
    );
    expect(openedReadOnly).toEqual([
      {
        connection: packageConnection,
        engine: packageEngine,
        context: { allowExternalFileAccess: false, confinedAdministrator: true },
        rest: [wait],
      },
    ]);
    expect(statements.session as unknown).toBe(packageSession);
    expect(statements.engine).toBe(packageEngine);
    expect(statements.env as unknown).toBe(env);
    expect(tree.session as unknown).toBe(packageSession);
    // Core's scrub of every field the package receives, the connection's own password among them.
    expect(JSON.stringify(statements.scrub.forms)).toContain(password);
  });
});

describe("metadataTreeTarget", () => {
  const packageEngine = packageRecord("acmeps");
  const packageConnection = { id: "p", name: "p", type: "acmeps", queryTimeout: 1234 } as unknown as EngineConnection;

  test("the metadata tree target is a package record's metadata session", async () => {
    // The case also read a legacy record's entry, one bridged session of its provider before LibreDB, the last legacy
    // engine, moved into its provider package (#3182); that path goes with the legacy machinery in M18a (backlog
    // PP398).
    openedMetadataSessions.length = 0;

    // A provider package's entry holds its session: its target is that session with its declared environment, the
    // connection's own statement timeout, no whole server, and each read counted on the entry while it runs.
    const packageSession = { calls: {}, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = {
      opened: { session: packageSession, env },
      engine: packageEngine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    metadataEntry = entry;
    const target = await metadataTreeTarget(session("user"), packageConnection, packageEngine);
    expect(target.session as unknown).toBe(packageSession);
    expect(target.env as unknown).toBe(env);
    expect([target.timeout(), target.wholeServer()]).toEqual([1234, null]);
    const untimed = await metadataTreeTarget(
      session("user"),
      { ...packageConnection, queryTimeout: undefined },
      packageEngine,
    );
    expect(untimed.timeout()).toBe(60_000);

    target.started();
    expect(entry.running).toBe(1);
    target.ended({ kind: "answered" });
    expect(entry.running).toBe(0);
    expect(entry.lastUsed).toBeGreaterThan(0);
    // A stopped read counts until the call it stopped waiting for has settled.
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    target.started();
    target.ended({ kind: "stopped", settled });
    expect(entry.running).toBe(1);
    settle();
    await settled;
    await Promise.resolve();
    expect(entry.running).toBe(0);

    // One open per call, of the record handed, under the editor posture of the session.
    expect(openedMetadataSessions.map((open) => [open.connection, open.engine, open.context, open.rest])).toEqual([
      [packageConnection, packageEngine, { allowExternalFileAccess: false }, []],
      [{ ...packageConnection, queryTimeout: undefined }, packageEngine, { allowExternalFileAccess: false }, []],
    ]);
  });
});

/** The monitoring reads' session of any record: the metadata session for the dashboard and health, the editor's for pool statistics. */
describe("the monitoring openers", () => {
  const packageEngine = packageRecord("acmemon");
  const packageConnection = { id: "p", name: "p", type: "acmemon", queryTimeout: 1234 } as unknown as EngineConnection;
  /** A provider package's session entry, its session and environment stand-ins read back by reference. */
  function sessionEntry() {
    const packageSession = { calls: { maintenance: { run: "not-offered" } }, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = { opened: { session: packageSession, env }, running: 0, lastUsed: 0 } as unknown;
    return { entry: entry as CachedSession, packageSession, env };
  }

  test("the monitoring openers open a package record's metadata or editor session, and refuse a catalog the record does not offer before any open", async () => {
    // The case also read a legacy record's sessions scoped to the request's catalog before LibreDB, the last legacy
    // engine, moved into its provider package (#3182); that path goes with the legacy machinery in M18a (backlog
    // PP398). A provider package's entry: its session with its declared environment and the connection's timeout.
    const { entry, packageSession, env } = sessionEntry();
    metadataEntry = entry;
    editorEntry = entry;
    for (const open of [metadataMonitoringTarget, editorMonitoringTarget]) {
      const target = await open(session("user"), packageConnection, packageEngine, undefined);
      expect([target.session as unknown, target.env as unknown, target.timeout()]).toEqual([packageSession, env, 1234]);
    }

    // A catalog on a connection that serves no catalog session is refused by name, not-sent, before any open.
    openedMetadataSessions.length = 0;
    openedEditor.length = 0;
    for (const open of [metadataMonitoringTarget, editorMonitoringTarget]) {
      const refused = await open(session("user"), packageConnection, packageEngine, "shop").catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect([(refused as Error).message, errorOutcome(refused)]).toEqual([
        catalogRefusal("acmemon", "shop"),
        "not-sent",
      ]);
    }
    expect([openedMetadataSessions, openedEditor]).toEqual([[], []]);

    // On a server-level connection both read that catalog's session, with the connection naming it.
    const catalog = sessionEntry();
    catalogEntry = catalog.entry;
    openedCatalogs.length = 0;
    const served = packageRecord("acmemon", true);
    for (const open of [metadataMonitoringTarget, editorMonitoringTarget]) {
      // oxlint-disable-next-line no-await-in-loop -- each opener is read after the one before, in the order asserted.
      const target = await open(session("user"), packageConnection, served, "shop");
      expect(target.session as unknown).toBe(catalog.packageSession);
    }
    expect(openedCatalogs.map((open) => [open.connection, open.rest])).toEqual([
      [packageConnection, ["shop"]],
      [packageConnection, ["shop"]],
    ]);
    expect([openedMetadataSessions, openedEditor]).toEqual([[], []]);
  });
});

describe("openMetadataMonitoringTarget (#3534)", () => {
  const packageEngine = packageRecord("acmemon");
  const packageConnection = { id: "p", name: "p", type: "acmemon", queryTimeout: 1234 } as unknown as EngineConnection;

  test("answers null where the connection's metadata session is not open, and opens none", async () => {
    metadataLookups.length = 0;
    openedMetadataSessions.length = 0;
    foundMetadataEntry = null;
    expect(await openMetadataMonitoringTarget(session("admin"), packageConnection, packageEngine)).toBe(null);
    expect(metadataLookups.map((lookup) => [lookup.connection, lookup.engine])).toEqual([
      [packageConnection, packageEngine],
    ]);
    expect(openedMetadataSessions).toEqual([]);
  });

  test("reads an open session as the metadata target does, counting its call as running and leaving its idle clock alone", async () => {
    const packageSession = { calls: { maintenance: { run: "not-offered" } }, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = { opened: { session: packageSession, env }, running: 0, lastUsed: 7 } as unknown as CachedSession;
    foundMetadataEntry = entry;
    openedMetadataSessions.length = 0;
    const target = await openMetadataMonitoringTarget(session("admin"), packageConnection, packageEngine);
    if (target === null) throw new Error("an open session answered no target");
    expect([target.session as unknown, target.env as unknown, target.timeout()]).toEqual([packageSession, env, 1234]);

    target.started();
    expect([entry.running, entry.lastUsed]).toEqual([1, 7]);
    target.ended(undefined);
    expect([entry.running, entry.lastUsed]).toEqual([0, 7]);
    expect(openedMetadataSessions).toEqual([]);
  });
});

/** What a maintenance request opens, for any record: the editor's session, or the metadata session for a kill. */
describe("the maintenance openings", () => {
  const packageEngine = packageRecord("acmemaint");
  const packageConnection = {
    id: "p",
    name: "p",
    type: "acmemaint",
    queryTimeout: 1234,
  } as unknown as EngineConnection;
  const DECLARED: MaintenanceDeclaration = {
    maintenanceOperations: ["vacuum", "kill"],
    maintenanceOperationSpecs: { vacuum: { label: "Vacuum", perEntity: false, global: true } },
  };

  test("the maintenance openings open a package record's editor or metadata session, read the accepted maintenance after the open and the target after the checks, and refuse a catalog the record does not offer before any open", async () => {
    // The case also read a legacy record's sessions scoped to the request's catalog and its declarations read for the
    // target before LibreDB, the last legacy engine, moved into its provider package (#3182); that path goes with the
    // legacy machinery in M18a (backlog PP398). A provider package's entry: its session's opening, the session's
    // narrowed maintenance accepted.
    const packageSession = {
      calls: { maintenance: { run: "offered" } },
      maintenance: { maintenance: ["vacuum"], maintenanceSpecs: [] },
      marker: randomUUID(),
    };
    const env = { marker: randomUUID() };
    const entry = { opened: { session: packageSession, env }, running: 0 } as unknown as CachedSession;
    metadataEntry = entry;
    editorEntry = entry;
    for (const open of [editorMaintenanceOpening, metadataMaintenanceOpening]) {
      const packaged = await open(session("user"), packageConnection, packageEngine, undefined);
      expect(packaged.accepted()).toEqual({
        supportsMaintenance: true,
        maintenanceOperations: ["vacuum"],
        maintenanceOperationSpecs: {},
      });
      const packageTarget = await packaged.target();
      expect([packageTarget.session as unknown, packageTarget.env as unknown, packageTarget.timeout()]).toEqual([
        packageSession,
        env,
        1234,
      ]);
      expect(packageTarget.engineUser()).toBeUndefined();
    }

    // A catalog on a connection that serves no catalog session is refused by name, not-sent, before any open.
    openedMetadataSessions.length = 0;
    openedEditor.length = 0;
    for (const open of [editorMaintenanceOpening, metadataMaintenanceOpening]) {
      const refused = await open(session("user"), packageConnection, packageEngine, "shop").catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(DatabaseConfigError);
      expect([(refused as Error).message, errorOutcome(refused)]).toEqual([
        catalogRefusal("acmemaint", "shop"),
        "not-sent",
      ]);
    }
    expect([openedMetadataSessions, openedEditor]).toEqual([[], []]);

    // On a server-level connection both open that catalog's session, its target the connection naming the catalog.
    catalogEntry = entry;
    openedCatalogs.length = 0;
    const served = packageRecord("acmemaint", true);
    for (const open of [editorMaintenanceOpening, metadataMaintenanceOpening]) {
      // oxlint-disable-next-line no-await-in-loop -- each opener is read after the one before, in the order asserted.
      const opened = await open(session("user"), packageConnection, served, "shop");
      // oxlint-disable-next-line no-await-in-loop -- the target of the opening just read.
      expect((await opened.target()).session as unknown).toBe(packageSession);
    }
    expect(openedCatalogs.map((open) => [open.connection, open.rest])).toEqual([
      [packageConnection, ["shop"]],
      [packageConnection, ["shop"]],
    ]);
    expect([openedMetadataSessions, openedEditor]).toEqual([[], []]);
  });
});

describe("editorSourceTarget", () => {
  const packageEngine = packageRecord("acmeps");
  const packageConnection = { id: "p", name: "p", type: "acmeps", queryTimeout: 1234 } as unknown as EngineConnection;

  test("the editor's source target is a package record's editor session", async () => {
    // The case also read a legacy record's entry, one bridged session of its provider before LibreDB, the last legacy
    // engine, moved into its provider package (#3182); that path goes with the legacy machinery in M18a (backlog
    // PP398).
    openedEditor.length = 0;

    // A provider package's entry holds its session: its target is that session with its declared environment, the
    // connection's own statement timeout or Studio's default, and each read counted on the entry while it runs.
    const packageSession = { calls: {}, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = {
      opened: { session: packageSession, env },
      engine: packageEngine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    editorEntry = entry;
    const target = await editorSourceTarget(session("user"), packageConnection, packageEngine);
    expect(target.session as unknown).toBe(packageSession);
    expect(target.env as unknown).toBe(env);
    expect(target.timeout()).toBe(1234);
    const untimed = await editorSourceTarget(
      session("user"),
      { ...packageConnection, queryTimeout: undefined },
      packageEngine,
    );
    expect(untimed.timeout()).toBe(60_000);

    target.started();
    expect(entry.running).toBe(1);
    target.ended({ kind: "answered" });
    expect(entry.running).toBe(0);
    expect(entry.lastUsed).toBeGreaterThan(0);
    // A stopped read counts until the call it stopped waiting for has settled.
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    target.started();
    target.ended({ kind: "stopped", settled });
    expect(entry.running).toBe(1);
    settle();
    await settled;
    await Promise.resolve();
    expect(entry.running).toBe(0);

    // One open per call, of the record handed, under the editor posture of the session, with no wait of its own.
    expect(openedEditor.map((open) => [open.connection, open.engine, open.context, open.rest])).toEqual([
      [packageConnection, packageEngine, { allowExternalFileAccess: false }, []],
      [{ ...packageConnection, queryTimeout: undefined }, packageEngine, { allowExternalFileAccess: false }, []],
    ]);
  });
});

/**
 * The console target of the editor's session an earlier request ran on, found again by the frame it resolved
 * (docs/GOVERNANCE.md#per-user-providers).
 */
describe("cachedEditorConsoleTarget", () => {
  const packageConnection = { id: "p", name: "p", type: "acmeps", queryTimeout: 1234 } as unknown as EngineConnection;
  /** The record the entries serve: a server-level engine's, since only its connections hold catalog sessions. */
  const servedEngine = packageRecord("acmeps", true);
  /**
   * A provider package's session entry of `servedEngine`, its session and environment stand-ins read back by reference.
   */
  function sessionEntry() {
    const packageSession = { calls: {}, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const entry = {
      opened: { session: packageSession, env },
      engine: servedEngine,
      running: 0,
      lastUsed: 0,
    } as unknown;
    return { entry: entry as CachedSession, packageSession, env };
  }

  test("answers the console target of the editor entry the frame names, a package's session counting each call on its entry, null where none is cached, and opens nothing", async () => {
    // The case also read a legacy provider's entry in the request's catalog before LibreDB, the last legacy engine,
    // moved into its provider package (#3182); that path went with the legacy machinery in M18a (#3204).
    cachedEntries.clear();
    lookups.length = 0;
    const { entry, packageSession, env } = sessionEntry();
    cachedEntries.set(`${packageConnection.id}\u0000package-frame`, entry);
    openedEditor.length = 0;

    const target = await cachedEditorConsoleTarget(packageConnection, "package-frame", undefined);
    expect([target?.session as unknown, target?.env as unknown, target?.timeout()]).toEqual([
      packageSession,
      env,
      1234,
    ]);
    target?.started();
    expect(entry.running).toBe(1);
    target?.ended({ kind: "page" });
    expect(entry.running).toBe(0);

    // Nothing is cached under another frame: the idle sweep or a disconnect removed it, or it was never opened.
    expect(await cachedEditorConsoleTarget(connection, "frame-of-the-read-credential", undefined)).toBeNull();
    // Each lookup names the connection's own id and the frame, and nothing was opened.
    expect(lookups).toEqual([
      [packageConnection.id, "package-frame"],
      [connection.id, "frame-of-the-read-credential"],
    ]);
    expect(openedEditor).toEqual([]);
  });

  test("a catalog names the entry of that catalog's session under the frame", async () => {
    cachedEntries.clear();
    cachedCatalogs.clear();
    lookups.length = 0;
    const own = sessionEntry();
    const catalog = sessionEntry();
    cachedEntries.set(`${packageConnection.id}\u0000package-frame`, own.entry);
    cachedCatalogs.set(`${packageConnection.id}\u0000package-frame`, [
      { catalog: "shop", level: DATABASE_SERVER_LEVEL, entry: catalog.entry },
    ]);

    const target = await cachedEditorConsoleTarget(packageConnection, "package-frame", "shop");
    expect(target?.session as unknown).toBe(catalog.packageSession);
    expect(await cachedEditorConsoleTarget(packageConnection, "package-frame", "crm")).toBeNull();
    expect(lookups).toEqual([
      ["catalogs", packageConnection.id, "package-frame"],
      ["catalogs", packageConnection.id, "package-frame"],
    ]);
  });
});
