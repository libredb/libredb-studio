import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import {
  declaredEntityOperations,
  maintenanceControl,
  type MaintenanceOperation,
  type MaintenanceType,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { censusOf, type MaintenanceSurface } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";

/**
 * What every shipped provider's per-row maintenance controls offer, pinned before the maintenance extensions of spec
 * 3.11 land and held unchanged after them.
 *
 * The four per-row surfaces ask `maintenanceControl` one question each: the Operations tab (`TABLE_ACTIONS`) and the
 * monitoring Tables tab (`MAINTENANCE_ACTIONS`) over the same five candidates in the same order, and both row menus
 * over `analyze` and the provider's `vacuumActionOperation` redirect. The census modules' `maintenanceSurface` values
 * (tests/helpers/engine-census/) are the table measured over these questions at `42050550` (R46 C3): ten type-ids
 * offer per-row controls on the two tabs, nine on the row menus, and none declares a per-row operation outside
 * `MaintenanceType`. Five type-ids joined after that measurement: `neo4j`
 * (#1239) offers none, `db2` (#1238) offers analyze and optimize on both, `qdrant` (vector-family spec 6.7) and
 * `oxia` (SB3-1.3) offer none, since neither declares maintenance, and `milvus` (vector-family spec 5.8) offers
 * Load and Release per collection, the first per-row operations outside `MaintenanceType`, which the surfaces
 * offer through `declaredEntityOperations` rather than through these questions. Db2 also names the kinds its two
 * operations run on, which these questions do not pass: they ask as a table row does. Nothing here connects:
 * `CENSUS_CONNECTION` builds each provider unconnected, and `getCapabilities()` and `getLabels()` are declarations.
 */

/** The candidates of both tabs, in their display order. */
const ROW_CANDIDATES: readonly MaintenanceType[] = ["analyze", "vacuum", "optimize", "reindex", "check"];

/** The six members of `MaintenanceType`, the operations every surface already has candidates for. */
const MAINTENANCE_TYPE_MEMBERS: readonly MaintenanceOperation[] = [
  "vacuum",
  "analyze",
  "reindex",
  "kill",
  "optimize",
  "check",
];

function surfacesOf(capabilities: ProviderCapabilities, labels: ProviderLabels): MaintenanceSurface {
  const vacuumOperation = labels.vacuumActionOperation ?? "vacuum";
  return {
    tabs: ROW_CANDIDATES.filter((type) => maintenanceControl(capabilities, type, "perEntity").offered).join(","),
    tree: [
      maintenanceControl(capabilities, "analyze", "perEntity").offered ? "analyze" : null,
      maintenanceControl(capabilities, vacuumOperation, "perEntity").offered ? `vacuum(${vacuumOperation})` : null,
    ]
      .filter((item) => item !== null)
      .join("+"),
    outsideMaintenanceType: capabilities.maintenanceOperations
      .filter(
        (operation) =>
          !MAINTENANCE_TYPE_MEMBERS.includes(operation) &&
          maintenanceControl(capabilities, operation, "perEntity").offered,
      )
      .join(","),
  };
}

describe("every shipped provider's per-row maintenance controls (R46 C3)", () => {
  test.each([...legacyEngineIds()])("%s offers what the measured table pins", async (type) => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION[type]);
    expect(surfacesOf(provider.getCapabilities(), provider.getLabels())).toEqual(censusOf(type).maintenanceSurface);
  });

  test("some, not all, of the legacy engines offer per-row controls on the two tabs, on the row menus and outside MaintenanceType", () => {
    const rows = legacyEngineIds().map((type) => censusOf(type).maintenanceSurface);
    for (const offering of [
      rows.filter((row) => row.tabs !== ""),
      rows.filter((row) => row.tree !== ""),
      rows.filter((row) => row.outsideMaintenanceType !== ""),
    ]) {
      expect(offering.length).toBeGreaterThan(0);
      expect(offering.length).toBeLessThan(rows.length);
    }
  });
});

/**
 * Milvus is the one shipped provider that declares them (vector-family spec 5.8): Load and Release per collection,
 * each with a preview, Release behind the typed collection name, and the engine user named in the audit rows.
 */
const MILVUS_EXTENSIONS = {
  entityOperations: [
    { type: "load", label: "Load" },
    { type: "release", label: "Release" },
  ],
  previews: 2,
  typedTargets: 1,
  previewMaintenance: "function",
  engineUser: "function",
} as const;

describe("only milvus declares a maintenance extension of spec 3.11", () => {
  test.each([...SHIPPED_DATABASE_TYPES])("%s", async (type) => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION[type]);
    const capabilities = provider.getCapabilities();
    const specs = Object.values(capabilities.maintenanceOperationSpecs ?? {});
    expect({
      entityOperations: declaredEntityOperations(capabilities),
      previews: specs.filter((spec) => spec?.preview === true).length,
      typedTargets: specs.filter((spec) => spec?.confirmation === "typed-target").length,
      previewMaintenance: typeof provider.previewMaintenance,
      engineUser: typeof provider.engineUser,
    }).toEqual(
      type === "milvus"
        ? MILVUS_EXTENSIONS
        : {
            entityOperations: [],
            previews: 0,
            typedTargets: 0,
            previewMaintenance: "undefined",
            engineUser: "undefined",
          },
    );
  });
});
