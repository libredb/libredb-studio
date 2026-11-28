/**
 * The process's slot of the server's engine catalog and of the boot that installs it (./server-catalog), apart from the
 * catalog module so a reader that must load no engine code reads it: the enabled-provider list
 * (./enabled-providers), which the built-in samples read at boot (src/lib/seed/samples.ts), and which
 * tests/unit/seed/no-engine-imports.test.ts holds to reach no provider file. The catalog module imports the legacy
 * adapter's records, and through them every legacy engine's facets; this module imports nothing at run time.
 *
 * The slot is a global under registered symbols, as the host core's is (src/lib/provider-host/instance.ts), so every
 * module instance of one process reads one catalog. Only ./server-catalog writes it, through `setServerCatalogSlot`
 * and `setServerCatalogBoot`, after the checks its own install and boot functions make.
 */
import type { ServerCatalog } from "./server-catalog";

const CATALOG_KEY = Symbol.for("libredb-studio.server-engine-catalog");

/**
 * The key of the boot that has not installed its catalog, beside the catalog's: `begun` while it runs, `unfinished` once
 * it ended by an error.
 */
const BOOT_KEY = Symbol.for("libredb-studio.server-engine-catalog-boot");

/** The state of a boot that has not installed its catalog. */
export type ServerCatalogBoot = "begun" | "unfinished";

type CatalogHolder = { [CATALOG_KEY]?: ServerCatalog; [BOOT_KEY]?: ServerCatalogBoot };

function holder(): CatalogHolder {
  return globalThis as CatalogHolder;
}

/** The installed catalog, or undefined. */
export function installedServerCatalog(): ServerCatalog | undefined {
  return holder()[CATALOG_KEY];
}

/** The state of a boot that has not installed its catalog, or undefined where none has begun or one installed it. */
export function serverCatalogBoot(): ServerCatalogBoot | undefined {
  return holder()[BOOT_KEY];
}

/** Whether a boot has begun and not yet installed the server's catalog, nor ended by an error. */
export function serverCatalogBooting(): boolean {
  return serverCatalogBoot() === "begun";
}

/** Whether a boot began and ended by an error before it installed the server's catalog. */
export function serverCatalogBootUnfinished(): boolean {
  return serverCatalogBoot() === "unfinished";
}

/** Sets the installed catalog, or forgets it for undefined: ./server-catalog's install and its test seam only. */
export function setServerCatalogSlot(catalog: ServerCatalog | undefined): void {
  if (catalog === undefined) delete holder()[CATALOG_KEY];
  else holder()[CATALOG_KEY] = catalog;
}

/** Sets the boot's state, or forgets it for undefined: ./server-catalog's boot functions and its test seam only. */
export function setServerCatalogBoot(boot: ServerCatalogBoot | undefined): void {
  if (boot === undefined) delete holder()[BOOT_KEY];
  else holder()[BOOT_KEY] = boot;
}
