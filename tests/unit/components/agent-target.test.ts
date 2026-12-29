/**
 * Whether a connection names its own database, as the browser reads it (`namesOwnDatabase` in
 * src/components/agent/agent-target.ts), held beside the server's own reading of the same connection
 * (`catalogServerLevel` in src/lib/db/catalog-scope.ts): the two never disagree.
 */
import { describe, expect, test } from "bun:test";
import type { ServerLevel } from "@libredb/provider-sdk/manifest";
import { namesOwnDatabase } from "@/components/agent/agent-target";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { catalogServerLevel } from "@/lib/db/catalog-scope";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { defaultClientCatalog } from "../../helpers/engine-catalog";

const LEVEL: ServerLevel = Object.freeze({
  field: "database",
  label: "Database",
  labelPlural: "Databases",
  alsoNamedBy: Object.freeze(["serviceName"] as const),
});
const served = defaultClientCatalog();
const [first] = served.engines;

/** The published catalog with its first engine granted `level`. */
function catalogAt(level: ServerLevel | null): ClientCatalog {
  const engine: ClientEngine = { ...first, grants: { ...first.grants, serverLevelAtCatalogChoice: level } };
  return { ...served, engines: [engine, ...served.engines.slice(1)] };
}

/** A connection of the first engine with `fields`, a field its engine declares for itself among them. */
const connection = (fields: Readonly<Record<string, unknown>>) =>
  ({ id: "c1", name: "C", type: first.id, createdAt: new Date(0), ...fields }) as unknown as DatabaseConnection;

describe("namesOwnDatabase", () => {
  test.each<[Readonly<Record<string, unknown>>, boolean]>([
    [{}, false],
    [{ database: "" }, false],
    [{ database: "  " }, false],
    [{ serviceName: " " }, false],
    [{ database: "shop" }, true],
    [{ serviceName: "shop" }, true],
    [{ database: " ", serviceName: "shop" }, true],
    [{ connectionString: "acme://server/shop" }, true],
  ])("%j is read as the server reads it", (fields, names) => {
    const opened = connection(fields);
    const record = { id: first.id, grants: { serverLevelAtCatalogChoice: LEVEL } } as unknown as EngineRecord;
    expect(namesOwnDatabase(opened, catalogAt(LEVEL))).toBe(names);
    expect(catalogServerLevel(record, opened as unknown as EngineConnection) === null).toBe(names);
  });

  test("a connection of an engine with no server level, or of none the catalog serves, has none to choose", () => {
    expect(namesOwnDatabase(connection({}), catalogAt(null))).toBe(true);
    expect(namesOwnDatabase(connection({ type: "acme-db" }), catalogAt(LEVEL))).toBe(true);
  });
});
