/**
 * Which connection reaches its engine's whole server (`catalogServerLevel` in src/lib/db/catalog-scope.ts), and the one
 * rule it reads for whether a connection names its database (src/lib/db/server-level.ts): the field of the engine's
 * server level, or one of the fields the level says name a database too (`alsoNamedBy`), holds more than white space.
 */
import { describe, expect, test } from "bun:test";
import type { ServerLevel } from "@libredb/provider-sdk/manifest";
import { catalogServerLevel, servesCatalogSessions } from "@/lib/db/catalog-scope";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { leavesBlank, namesDatabase } from "@/lib/db/server-level";

const LEVEL: ServerLevel = Object.freeze({ field: "database", label: "Database", labelPlural: "Databases" });
const SERVICE_TOO: ServerLevel = Object.freeze({ ...LEVEL, alsoNamedBy: Object.freeze(["serviceName"] as const) });

/** An engine whose record grants `level` at the choice of database, the one member these readers read. */
const engineAt = (level: ServerLevel | null) =>
  ({ id: "acmescope", grants: { serverLevelAtCatalogChoice: level } }) as unknown as EngineRecord;
const connection = (fields: Record<string, unknown>) =>
  ({ id: "c1", name: "C", type: "acmescope", host: "db.local", ...fields }) as unknown as EngineConnection;

describe("a connection names its database", () => {
  test("by the level's field, and by another field only where the level names it", () => {
    expect(namesDatabase(LEVEL, { database: "shop" })).toBe(true);
    expect(namesDatabase(LEVEL, { serviceName: "shop" })).toBe(false);
    expect(namesDatabase(SERVICE_TOO, { serviceName: "shop" })).toBe(true);
    expect(namesDatabase(SERVICE_TOO, { database: "shop", serviceName: "" })).toBe(true);
  });

  test("by no blank, no empty value and no inherited one", () => {
    for (const value of [undefined, null, "", " ", "\t\n"]) {
      expect([value, namesDatabase(SERVICE_TOO, { database: value, serviceName: value })]).toEqual([value, false]);
    }
    expect(namesDatabase(SERVICE_TOO, {})).toBe(false);
    expect(namesDatabase(SERVICE_TOO, Object.create({ database: "shop" }) as object)).toBe(false);
  });

  test("a field left blank is one of the level's own that names nothing", () => {
    const fields = { database: " ", serviceName: "shop", host: "" };
    expect(["database", "serviceName", "host"].map((field) => leavesBlank(SERVICE_TOO, fields, field))).toEqual([
      true,
      false,
      false,
    ]);
    expect(leavesBlank(LEVEL, { serviceName: " " }, "serviceName")).toBe(false);
  });
});

describe("the server level a connection serves catalog sessions at", () => {
  test("is the granted one where the connection names no database", () => {
    for (const fields of [{}, { database: "" }, { database: "  " }, { serviceName: " " }]) {
      expect([fields, catalogServerLevel(engineAt(SERVICE_TOO), connection(fields))]).toEqual([fields, SERVICE_TOO]);
      expect(servesCatalogSessions(engineAt(SERVICE_TOO), connection(fields))).toBe(true);
    }
  });

  test("is none where the connection names a database in either field, or a connection string", () => {
    for (const fields of [{ database: "shop" }, { serviceName: "shop" }, { connectionString: "acme://server/shop" }]) {
      expect([fields, catalogServerLevel(engineAt(SERVICE_TOO), connection(fields))]).toEqual([fields, null]);
      expect(servesCatalogSessions(engineAt(SERVICE_TOO), connection(fields))).toBe(false);
    }
  });

  test("is none where the record grants none", () => {
    expect(catalogServerLevel(engineAt(null), connection({}))).toBeNull();
  });
});
