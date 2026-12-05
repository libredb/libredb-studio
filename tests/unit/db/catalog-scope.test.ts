import { describe, test, expect, mock } from "bun:test";
import { randomUUID } from "node:crypto";
import { providerTreeTarget } from "@/lib/api/session-target";
import { assertNotWholeServer, catalogChoice, catalogSessionConnection, scopeToCatalog } from "@/lib/db/catalog-scope";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { DatabaseConfigError, UnknownProviderError } from "@/lib/db/errors";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection } from "@/lib/types";
import { plantedEngineId } from "../../helpers/generator-engine";
import { admittedFor, admittedManifest, craftedCatalog, withCatalog } from "../../helpers/package-catalog";

/** Running a request in one catalog of a server-level connection (#1530). */
describe("catalog scope", () => {
  test("a connection that declares no catalog sessions refuses a catalog, whatever it implements", async () => {
    const pinned = { type: "libredb", getCapabilities: () => ({}), forCatalog: async () => undefined };
    await expect(scopeToCatalog(pinned as unknown as DatabaseProvider, "shop")).rejects.toThrow(DatabaseConfigError);
  });

  test("a session's connection is the same connection in the named database", () => {
    const connection = { id: "c", name: "c", type: "libredb", host: "h", database: "" } as DatabaseConnection;
    expect(catalogSessionConnection(connection, "shop")).toEqual({ ...connection, database: "shop" });
  });
});

/** The catalog sessions a provider declares, honoured only where Studio's record bounds them (M-57). */
describe("catalog choice bounded by Studio's record (M-57)", () => {
  // The embedded store, the legacy stand-in since PostgreSQL's move into its provider package (#3177), on a record
  // crafted to hold catalog sessions, as PostgreSQL's legacy row did: no legacy engine left holds them.
  const store = { id: "c", name: "c", type: "libredb", host: "h", database: "" } as DatabaseConnection;
  const holding = craftedCatalog({ libredb: { serverLevelAtCatalogChoice: true } });
  // A package engine Studio's record does not hold for catalog sessions: its record grants none, and it is served only
  // from the catalog composed here, which the cases that read it install.
  const plantedId = plantedEngineId();
  const plantedCatalog = composeServerCatalog(
    [admittedFor(`acme-${randomUUID()}`, admittedManifest(plantedId))],
    [],
    STUDIO_GRANT_REGISTER,
  );
  const planted = { id: "c", name: "c", type: plantedId, host: "h", database: "" } as unknown as DatabaseConnection;
  const declared: ProviderCapabilities = { catalogSessions: true } as ProviderCapabilities;
  const absent = {} as ProviderCapabilities;

  function provider(connection: DatabaseConnection, capabilities: ProviderCapabilities) {
    const session = { type: connection.type } as unknown as DatabaseProvider;
    const forCatalog = mock(async () => session);
    const built = {
      type: connection.type,
      config: connection,
      getCapabilities: () => capabilities,
      forCatalog,
    } as unknown as DatabaseProvider;
    return { built, forCatalog, session };
  }

  test("catalogChoice honours catalog sessions only where the provider declares them, Studio's record holds the engine, and the connection names no database", async () => {
    await withCatalog(holding, () => {
      expect(catalogChoice(store, declared)).toBe("honoured");
      expect(catalogChoice({ ...store, database: undefined }, absent)).toBe("not-declared");
      expect(catalogChoice({ ...store, database: "app" }, declared)).toBe("names-database");
      expect(catalogChoice({ ...store, database: undefined, connectionString: "acme://h/app" }, declared)).toBe(
        "names-database",
      );
    });
    await withCatalog(plantedCatalog, () => {
      expect(catalogChoice(planted, declared)).toBe("engine-not-recorded");
      expect(catalogChoice({ ...planted, database: "app" }, absent)).toBe("not-declared");
      expect(catalogChoice({ ...planted, database: "app" }, declared)).toBe("engine-not-recorded");
    });
  });

  test("catalogChoice refuses a type that names no provider, by name", () => {
    const unknown = { ...store, type: "not-a-type" } as unknown as DatabaseConnection;
    expect(() => catalogChoice(unknown, declared)).toThrow(UnknownProviderError);
  });

  test("a provider that declares catalog sessions on a connection naming a database is refused a catalog by name, and no session opens", async () => {
    const { built, forCatalog } = provider({ ...store, database: "app" }, declared);
    const refusal = await withCatalog(holding, () => scopeToCatalog(built, "shop").catch((error: unknown) => error));
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe(
      'This libredb connection runs every request in its own database and cannot run one in "shop": it names its own database, so Studio honours no session per database its provider declares',
    );
    expect(forCatalog).not.toHaveBeenCalled();
  });

  test("a provider that declares catalog sessions on an engine Studio's record does not hold is refused a catalog by name, and no session opens", async () => {
    const { built, forCatalog } = provider(planted, declared);
    const refusal = await withCatalog(plantedCatalog, () =>
      scopeToCatalog(built, "shop").catch((error: unknown) => error),
    );
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as Error).message).toBe(
      `This ${plantedId} connection runs every request in its own database and cannot run one in "shop": its provider declares a session per database, which Studio grants no ${plantedId} connection`,
    );
    expect(forCatalog).not.toHaveBeenCalled();
  });

  test("a server-level connection of an engine Studio's record holds runs a request in the catalog's session", async () => {
    const { built, forCatalog, session } = provider(store, declared);
    expect(await withCatalog(holding, () => scopeToCatalog(built, "shop"))).toBe(session);
    expect(forCatalog).toHaveBeenCalledWith("shop");
  });

  test("assertNotWholeServer refuses a provider that declares catalog sessions, whatever Studio's record and the connection say", async () => {
    // The target is built over a bridged legacy console, so a legacy engine carries the case: the embedded store on a
    // record crafted to hold catalog sessions, and on its own record, which holds none.
    const naming = { ...store, database: "app" };
    const assertBoth = () => {
      expect(() => assertNotWholeServer(providerTreeTarget(provider(naming, declared).built))).toThrow(
        DatabaseConfigError,
      );
      expect(() => assertNotWholeServer(providerTreeTarget(provider(naming, absent).built))).not.toThrow();
    };
    assertBoth();
    await withCatalog(holding, assertBoth);
  });
});
