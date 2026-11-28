import type { EngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseType } from "@/lib/types";

/**
 * The VS Code channel's packing policy: the external engines whose driver the VSIX does not carry yet, each with the
 * reason, a policy default held by the guard's `REGISTRIES`. Every other external engine the backend serves is enabled,
 * so a new type id joins the extension unless it is listed here, and the README test fails until the Marketplace README
 * names it. The backend's start reads it once through `channelEnabledEngines`, defined here and called from ./main.ts.
 */
export const HELD_BACK: Readonly<Partial<Record<DatabaseType, string>>> = Object.freeze({
  oracle: "oracledb is a child external, and the VSIX is packed without dependencies.",
  duckdb: "@duckdb/node-api is a native addon per platform, and the VSIX is packed without dependencies.",
  db2: "db2-node is a native addon per platform, and the VSIX is packed without dependencies.",
});

/**
 * The engine ids the VS Code backend enables, which its start sets as its process's enabled set: the records of
 * `engines`, the catalog the backend serves, whose location is external, less HELD_BACK, in the catalog's order. A
 * package engine the catalog serves is enabled like any other.
 */
export function channelEnabledEngines(engines: ReadonlyMap<string, EngineRecord>): readonly string[] {
  return [...engines.values()]
    .filter((record) => record.client.location === "external" && !Object.hasOwn(HELD_BACK, record.id))
    .map((record) => record.id);
}
