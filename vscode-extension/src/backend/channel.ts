import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { setEnabledProviders } from "@/lib/db/enabled-providers";
import { type EngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { admitBundledProvidersAtBoot } from "@/lib/provider-host/boot";
import type { DatabaseType } from "@/lib/types";

/**
 * The VS Code channel's packing policy: the external engines whose driver the VSIX does not carry yet, each with the
 * reason, a policy default held by the guard's `REGISTRIES`. Every other external engine the backend serves is enabled,
 * so a new type id joins the extension unless it is listed here, and the README test fails until the Marketplace README
 * names it. The backend's start reads it once through `channelEnabledEngines`, defined here and called by `admitChannelEngines`.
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

/**
 * The backend's admission step, which its start runs once before it answers any request (./start.ts): the server's own
 * boot admission and catalog composition over Studio's bundled providers directory alone, the directory its host names
 * in `LIBREDB_BUNDLED_PROVIDERS_DIR` (`admitBundledProvidersAtBoot` in src/lib/provider-host/boot.ts), the catalog's set
 * rules reading the module languages' MCP statement tools as the server's do, then the process's enabled set from the
 * catalog that installed (`channelEnabledEngines`). With no bundled directory set it installs the bundled catalog.
 * Answers false when the bundled lock was refused as a whole, after boot printed its banner and exited with 1; true
 * once the catalog and the enabled set are in place.
 */
export async function admitChannelEngines(): Promise<boolean> {
  if (!(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS))) return false;
  setEnabledProviders(channelEnabledEngines(servedEngines()));
  return true;
}
