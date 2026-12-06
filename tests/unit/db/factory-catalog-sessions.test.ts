/**
 * The server and catalog sessions of a server-level connection in the provider factory's editor cache
 * (src/lib/db/factory.ts, `getOrCreateCatalogSession`): a catalog's session is opened once per record and catalog,
 * with a pool of its own, admitted only where the server session lists the catalog, held to five per record with the
 * idle one used least recently closed for a sixth, and closed with every removal that names the record.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/server-level-package.ts); each function calls the hook a case sets. The idle clock and the running
 * count are the entry's own fields, set by a case, so nothing awaits a timer and every platform reaches the same step.
 */
// oxlint-disable no-await-in-loop -- each catalog opens after the one before, so the order of the cache is the case's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { admitSessionPackages } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  isServerOpen,
  openedDatabase,
  type PlantedOpen,
  SERVER_LEVEL_ROW,
  serverConnection,
  serverLevelHooks,
  serverLevelPackage,
} from "../../helpers/server-level-package";

const factory = await import("@/lib/db/factory");
const { DatabaseConfigError, PoolExhaustedError } = await import("@/lib/db/errors");
const { errorOutcome } = await import("@/lib/db/error-record");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { installHostCore } = await import("@/lib/provider-host/instance");
const { claimTransaction, releaseTransaction, transactionKey } = await import("@/lib/api/transaction-ownership");
type EngineRecord = import("@/lib/db/server-catalog").EngineRecord;
type EngineConnection = import("@/lib/db/server-catalog").EngineConnection;
type CachedSession = import("@/lib/db/factory").CachedSession;

const ENGINE = "acmecatalogs";
const DATABASES = ["db1", "db2", "db3", "db4", "db5", "db6"];
const providers = scratchDirectory("studio-factory-catalog-sessions-");
let engine: EngineRecord;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const engines = await admitSessionPackages(providers, [serverLevelPackage("acme-catalogs", ENGINE)], {
    [ENGINE]: SERVER_LEVEL_ROW,
  });
  engine = engines.get(ENGINE) as EngineRecord;
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

/**
 * The execution context of an administrator, whose file access is allowed: the planted engine's row grants no confined
 * file access, so the open check admits it for an administrator alone.
 */
const ADMIN = Object.freeze({ allowExternalFileAccess: true });

/** A connection of the planted engine that names no database. */
const serverLevel = () => serverConnection(ENGINE) as unknown as EngineConnection;

/** The catalog session of `catalog` on `connection`, opened for an administrator and no owner. */
const catalogSession = (connection: EngineConnection, catalog: string) =>
  factory.getOrCreateCatalogSession(connection, engine, ADMIN, catalog);

/** The databases the catalog sessions among `opens` were opened in, in order. */
const catalogOpens = (opens: readonly PlantedOpen[]) => opens.filter((open) => !isServerOpen(open)).map(openedDatabase);

/** The databases whose catalog sessions among `opens` were closed, in order of their opens. */
const closedCatalogs = (opens: readonly PlantedOpen[]) =>
  opens.filter((open) => !isServerOpen(open) && open.closed).map(openedDatabase);

/** The five catalog sessions `db1` to `db5` of `connection`, opened in that order. */
async function fiveOpen(connection: EngineConnection): Promise<CachedSession[]> {
  const entries: CachedSession[] = [];
  for (const catalog of DATABASES.slice(0, 5)) entries.push(await catalogSession(connection, catalog));
  return entries;
}

/** How long ago, in milliseconds, past the lease grace, an idle entry was last used. */
const longAgo = (ms: number) => Date.now() - 30_000 - ms;

describe("the catalog sessions of a server-level connection", () => {
  test("a catalog session is opened once and reused, also when two requests ask for it at once", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    const [first, second] = await Promise.all([catalogSession(connection, "db1"), catalogSession(connection, "db1")]);
    expect(second).toBe(first);
    expect(await catalogSession(connection, "db1")).toBe(first);
    expect(catalogOpens(opens)).toEqual(["db1"]);
    // One server session lists the databases for every admission.
    expect(opens.filter(isServerOpen)).toHaveLength(1);
  });

  test("each catalog session opens with a pool of at most three", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    await catalogSession(connection, "db1");
    await catalogSession(connection, "db2");
    const pools = opens.map((open) => [isServerOpen(open) ? "server" : openedDatabase(open), open.ctx.pool]);
    expect(pools).toEqual([
      ["server", expect.objectContaining({ min: 0, max: 1 })],
      ["db1", expect.objectContaining({ min: 0, max: 3 })],
      ["db2", expect.objectContaining({ min: 0, max: 3 })],
    ]);
  });

  test("a catalog the server session does not list is refused before any session opens in it", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    const refused = await catalogSession(connection, "template1").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as Error).message).toBe('"template1" is not a database this connection can open');
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(catalogOpens(opens)).toEqual([]);
  });

  test("a catalog on a connection that names its own database is refused before anything opens", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverConnection(ENGINE, { database: "db1" }) as unknown as EngineConnection;
    const refused = await catalogSession(connection, "db2").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as Error).message).toBe(
      `This ${ENGINE} connection runs every request in its own database and cannot run one in "db2": it names its own database`,
    );
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(opens).toEqual([]);
  });

  test("a sixth database closes the idle session used least recently", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    const entries = await fiveOpen(connection);
    entries.forEach((entry, index) => (entry.lastUsed = longAgo(index === 1 ? 5000 : 1000 - index)));
    await catalogSession(connection, "db6");
    expect(closedCatalogs(opens)).toEqual(["db2"]);
    // The closed one opens again when it is asked for, closing the next idle one used least recently.
    await catalogSession(connection, "db2");
    expect(catalogOpens(opens)).toEqual(["db1", "db2", "db3", "db4", "db5", "db6", "db2"]);
    expect(closedCatalogs(opens)).toEqual(["db1", "db2"]);
  });

  test("a session just handed out, one still at work, or one holding a transaction is never the one closed", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    const [db1, db2, db3, db4, db5] = (await fiveOpen(connection)) as [
      CachedSession,
      CachedSession,
      CachedSession,
      CachedSession,
      CachedSession,
    ];
    // db1 was handed out within the grace; db2 and db3 are the least recently used, one at work and one holding a
    // transaction; db4 is the idle one used least recently after them.
    db1.lastUsed = Date.now() - 1000;
    db2.lastUsed = longAgo(9000);
    db2.running = 1;
    db3.lastUsed = longAgo(8000);
    db4.lastUsed = longAgo(7000);
    db5.lastUsed = longAgo(6000);
    const held = transactionKey(connection.id as string, "db3");
    claimTransaction(held, "admin");
    try {
      await catalogSession(connection, "db6");
      expect(closedCatalogs(opens)).toEqual(["db4"]);
      // With db5 at work too, only db1 and db6, both handed out within the grace, are idle: neither is closed for db4.
      db5.running = 1;
      const refused = await catalogSession(connection, "db4").then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(PoolExhaustedError);
    } finally {
      releaseTransaction(held);
    }
    expect(closedCatalogs(opens)).toEqual(["db4"]);
  });

  test("five busy databases refuse a sixth with the pool sentence", async () => {
    const opens = serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    for (const entry of await fiveOpen(connection)) entry.running = 1;
    const refused = await catalogSession(connection, "db6").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(PoolExhaustedError);
    expect((refused as Error).message).toBe(
      "This connection already has 5 databases open and every one is in use (db1, db2, db3, db4, db5); finish or cancel the work in one of them first",
    );
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(catalogOpens(opens)).toEqual(["db1", "db2", "db3", "db4", "db5"]);
    expect(closedCatalogs(opens)).toEqual([]);
  });

  test("a disconnect by the record's key, by owner or by connection closes the server and catalog sessions", async () => {
    const removals: [string, (connection: EngineConnection) => Promise<void>, Record<string, unknown>][] = [
      [
        "key",
        async (connection) =>
          factory.removeProvider(connection.id as string, { key: await factory.editorCacheKey(connection, ADMIN) }),
        {},
      ],
      [
        "owner",
        (connection) => factory.removeProvider(connection.id as string, { owner: "alice" }),
        { owner: "alice" },
      ],
      ["connection", (connection) => factory.removeProvider(connection.id as string), {}],
    ];
    for (const [scope, remove, execution] of removals) {
      const opens = serverLevelHooks(ENGINE, DATABASES);
      const connection = serverLevel();
      const owned = { ...ADMIN, ...execution, ...(execution.owner === undefined ? {} : { ownerPoolMax: 2 }) };
      await factory.getOrCreateCatalogSession(connection, engine, owned, "db1");
      await factory.getOrCreateCatalogSession(connection, engine, owned, "db2");
      await remove(connection);
      expect([scope, opens.map((open) => [isServerOpen(open), open.closed])]).toEqual([
        scope,
        [
          [true, true],
          [false, true],
          [false, true],
        ],
      ]);
      expect(factory.getProviderCacheStats().connections).not.toContain(connection.id);
    }
  });

  test("findCachedEditorEntry answers the connection's own editor entry beside its catalog sessions", async () => {
    serverLevelHooks(ENGINE, DATABASES);
    const connection = serverLevel();
    await catalogSession(connection, "db1");
    const editor = await factory.getOrCreateEditorSession(connection, engine, ADMIN);
    const frame = await factory.editorCacheKey(connection, ADMIN);
    expect(factory.findCachedEditorEntry(connection.id as string, frame)).toBe(editor);
  });
});
