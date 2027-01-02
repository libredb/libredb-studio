/**
 * What GET and POST /api/admin/engines answer (./engines-screen.ts): everything Admin, Engines draws. Types alone, so
 * the browser bundle holds no server module.
 */
import type { EngineChoice } from "@/lib/provider-host/engine-choice";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import type { SeedSource } from "@/lib/seed/seed-engines";
import type { ProviderSetAction } from "@/lib/storage/types";

/** Whether an administrator can save a choice of engines now, and why not. */
export type EnginesAccess =
  | { readonly writable: true }
  | {
      readonly writable: false;
      readonly reason: "variable";
      /** Whether the page saves a choice once the variable is removed: neither governance nor browser storage does. */
      readonly savesWithout: boolean;
    }
  | { readonly writable: false; readonly reason: "governance" | "browser-storage" | "choice-unreadable" };

/** One engine of a row. */
export interface EngineOfRow {
  readonly id: string;
  /** Its display name, or its id where its package was refused. */
  readonly name: string;
  /** The compatible products its package declares. */
  readonly products: readonly string[];
  /** Whether this process loaded it and offers it. */
  readonly inUse: boolean;
}

/** One tick of the page: a package on this server with the engines it holds. */
export interface EngineRow {
  readonly package: string;
  readonly engines: readonly EngineOfRow[];
  readonly origin: "studio" | "operator";
  readonly state: ProviderPackageState["state"];
  /** Its entry of the newest version, null where that holds no choice or no entry of it. */
  readonly saved: boolean | null;
  /** Whether the page ticks it before anybody chose. */
  readonly proposed: boolean;
  /** Whether a sample of one of its engines is listed. */
  readonly samples: boolean;
}

/** A stored connection, by these four fields and no other. */
export interface StoredConnectionOfEngine {
  readonly owner: string;
  readonly id: string | null;
  readonly name: string | null;
  readonly engine: string;
}

/** A connection the operator set up or discovery found. */
export interface SeededConnectionOfEngine {
  readonly id: string;
  readonly name: string;
  readonly engine: string;
}

export interface EngineConnections {
  readonly stored: readonly StoredConnectionOfEngine[];
  /** The owners whose stored list cannot be read. */
  readonly unreadable: readonly string[];
  readonly seeded: readonly SeededConnectionOfEngine[];
  readonly unreadableSources: readonly SeedSource[];
}

/** One running copy of Studio over this store, seen in the last ten minutes and not stopped. */
export interface EngineCopy {
  readonly name: string;
  /** The version it follows, null for none. */
  readonly version: number | null;
  /** Whether the engines it has in use are others than those of the newest version. */
  readonly waits: boolean;
  /** What kept it from the newest version at its start. */
  readonly problem: "store" | "choice" | "install" | null;
  readonly seenAt: string;
}

/** What going back to a version changes, by engine id. */
export interface EngineChange {
  readonly comes: readonly string[];
  readonly goes: readonly string[];
}

/** One line of the history. */
export type EngineVersion =
  | {
      readonly version: number;
      readonly action: ProviderSetAction;
      readonly author: string;
      readonly createdAt: string;
      /** How many engines of this server it has in use. */
      readonly engines: number;
      /** By display name, or by package where it is not on this server. */
      readonly added: readonly string[];
      readonly removed: readonly string[];
      /** The version it went back to, 0 for the time before the first. */
      readonly from: number | null;
      readonly back: EngineChange;
    }
  | { readonly version: number; readonly unreadable: true };

/** The body of a 200. */
export interface EnginesAnswer {
  readonly access: EnginesAccess;
  /** What this process decided its engines by at start. */
  readonly running: { readonly source: EngineChoice["source"]; readonly version: number | null };
  /** The number of the newest version, whatever it holds, 0 for none: what a save states as `from`. */
  readonly newest: number;
  /** The newest version where it holds a choice that can be read. */
  readonly saved: { readonly version: number; readonly author: string; readonly createdAt: string } | null;
  readonly rows: readonly EngineRow[];
  /** The packages the saved choice puts in use that are not on this server. */
  readonly absent: readonly string[];
  /** The entries of `LIBREDB_ENABLED_PROVIDERS` no package on this server names. */
  readonly unknownNames: readonly string[];
  /** The engines that variable names and this process could not load. */
  readonly refusedNames: readonly string[];
  readonly connections: EngineConnections;
  readonly copies: readonly EngineCopy[];
  readonly history: readonly EngineVersion[];
  /** What a new container does to generated sign-in secrets here, or null. */
  readonly generatedSecrets: string | null;
}

/** The newest version a refused save names. `author` and `createdAt` are null for a row that cannot be read. */
export interface NewestVersion {
  readonly version: number;
  readonly author: string | null;
  readonly createdAt: string | null;
}
