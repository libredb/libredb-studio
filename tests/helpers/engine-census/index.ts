/**
 * Each legacy engine's census expectations, one module per engine: tests/helpers/engine-census/<type-id>.ts exports
 * `census`, an `EngineCensus`, and this loader answers `censusOf(id)` for every legacy engine.
 *
 * A census test iterates the legacy engines (`legacyEngineIds()`, tests/helpers/shipped-engines.ts) and reads each
 * engine's expectation here, so the per-engine tables that used to sit in the census test files, each a
 * `Record` over the bundled ids, live with their engine instead. An engine that moves into its provider package takes
 * its module with it (or the switch deletes it), and no census test file changes.
 *
 * Every key's value is the expectation its census test holds the provider or the record to, transcribed when the table
 * was written and never derived from the build; each value keeps the rationale comment its table row carried.
 * tests/unit/engine-census-modules.test.ts holds the module set equal to the legacy engines and every module to every
 * key (`ENGINE_CENSUS_KEYS`), the runtime half of the exhaustiveness the compiler held over the tables.
 *
 * The loader reads its directory once, at module load, with a top-level `await import()` of every module, so
 * `censusOf` answers synchronously and adding or deleting a module edits no list. A module imports only types from
 * this file and values from leaf modules outside this directory (tests/helpers/unconnected-connection.ts): a value
 * import from a file that imports this loader would be an import cycle through the top-level await, which fails at
 * load with a ReferenceError.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DatabaseConnection, ProviderCapabilities } from "@/lib/db/types";
import { legacyEngineIds } from "../shipped-engines";

/** What every per-row maintenance surface offers, as tests/unit/db/maintenance-surface-census.test.ts reads it. */
export interface MaintenanceSurface {
  /** The per-row controls of the Operations tab and of the Tables tab, which ask the same candidates. */
  readonly tabs: string;
  /** The maintenance items of both row menus. */
  readonly tree: string;
  /** Declared operations outside `MaintenanceType` that a per-row control could offer. */
  readonly outsideMaintenanceType: string;
}

/** One legacy engine's census expectations; each key names the census test that reads it. */
export interface EngineCensus {
  /**
   * The unconnected connection every census builds the engine's provider with (tests/helpers/census-connection.ts):
   * no field of it is ever dialled.
   */
  readonly connection: DatabaseConnection;
  /**
   * The kind ids whose spec declares columns, on an unconnected provider (tests/isolated/object-column-declarations.test.ts).
   * Compared sorted; everything not named declares no columns.
   */
  readonly columnKinds: readonly string[];
  /**
   * The source-bearing kinds, each `<kind id>/<sourceLanguage>`, on an unconnected provider
   * (tests/isolated/object-source-declarations.test.ts). An empty array is a declaration, not an omission.
   */
  readonly sourceDeclarations: readonly string[];
  /**
   * Whether the provider implements `readObjectSource` (tests/isolated/object-source-declarations.test.ts), committed
   * beside `sourceDeclarations` rather than derived from it, so the pairing census compares two independent halves.
   */
  readonly implementsReadObjectSource: boolean;
  /** How many object kinds an unconnected provider declares, source-bearing or not (object-source-declarations). */
  readonly declaredKindCount: number;
  /**
   * The one kind the Keys panel enumerates (`enumeratedBy: "key-browser"`), or null where no kind is
   * (tests/isolated/object-source-declarations.test.ts, #1089 3.4).
   */
  readonly keyBrowserKind: string | null;
  /**
   * `containerPathShapes` as the provider declares it, read directly so an absent field is told from `exact`
   * (tests/unit/db/container-path-shapes-capability.test.ts).
   */
  readonly containerPathShapes: NonNullable<ProviderCapabilities["containerPathShapes"]> | "absent";
  /** What the per-row maintenance controls offer (tests/unit/db/maintenance-surface-census.test.ts, R46 C3). */
  readonly maintenanceSurface: MaintenanceSurface;
  /**
   * `supportsResultPagination` as the provider must declare it, measured against its own `prepareQuery`
   * (tests/unit/db/result-pagination-capability.test.ts).
   */
  readonly resultPagination: boolean;
  /** Whether Generate Test Data is offered on any kind (tests/unit/db/test-data-generation-capability.test.ts). */
  readonly testDataOffered: boolean;
  /**
   * The read-only map Studio held before `readOnlyEnforced` was derived from the grant register
   * (tests/unit/db/write-reach-capability.test.ts), with the entries flipped since.
   */
  readonly readOnlyEnforcedBefore: boolean;
  /**
   * Why the register row gives no agent credential although the provider declares no form, or null where the row
   * follows the derivation (tests/unit/db/agent-credential-capability.test.ts).
   */
  readonly agentCredentialRefusal: string | null;
  /**
   * Whether the engine's statements are posted to the AI safety analysis: false exactly where its destructive
   * vocabulary row declares `safetyAnalysis: false` (tests/unit/db/destructive-commands.test.ts, #1089 E10).
   */
  readonly sendsStatementsToModel: boolean;
}

/** Every `EngineCensus` key, held equal to the interface by the compiler. */
const KEYS = {
  connection: true,
  columnKinds: true,
  sourceDeclarations: true,
  implementsReadObjectSource: true,
  declaredKindCount: true,
  keyBrowserKind: true,
  containerPathShapes: true,
  maintenanceSurface: true,
  resultPagination: true,
  testDataOffered: true,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: true,
  sendsStatementsToModel: true,
} as const satisfies Record<keyof EngineCensus, true>;

/** The census keys every module states, the runtime list tests/unit/engine-census-modules.test.ts reads. */
export const ENGINE_CENSUS_KEYS: readonly (keyof EngineCensus)[] = Object.freeze(
  Object.keys(KEYS) as (keyof EngineCensus)[],
);

/**
 * Every census module under `directory`, keyed by the engine id its file name states.
 *
 * Every file's id is checked before any module is imported.
 *
 * @throws {Error} Naming the file, for a module whose id is not one of `legacyIds` or that exports no `census`.
 */
export async function loadEngineCensus(
  directory: string,
  legacyIds: readonly string[],
): Promise<ReadonlyMap<string, EngineCensus>> {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .map((name) => ({ id: name.slice(0, -".ts".length), file: path.join(directory, name) }));
  for (const { id, file } of files) {
    if (!legacyIds.includes(id)) {
      throw new Error(`${file} is a census module for ${id}, which is not a legacy engine: delete it with its engine`);
    }
  }
  const census = new Map<string, EngineCensus>();
  for (const { id, file } of files) {
    const loaded = (await import(pathToFileURL(file).href)) as { census?: EngineCensus };
    if (loaded.census === undefined) throw new Error(`${file} exports no census`);
    census.set(id, loaded.census);
  }
  return census;
}

const CENSUS = await loadEngineCensus(import.meta.dir, legacyEngineIds());

/**
 * The census expectations of the legacy engine `id`.
 *
 * @throws {Error} Naming `id`, where no module under tests/helpers/engine-census/ states it.
 */
export function censusOf(id: string): EngineCensus {
  const census = CENSUS.get(id);
  if (census === undefined) {
    throw new Error(`${id} has no census module: tests/helpers/engine-census/${id}.ts states a legacy engine's census`);
  }
  return census;
}
