import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import {
  declaredEntityOperations,
  maintenanceControl,
  type MaintenanceOperation,
  type MaintenanceType,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import { SYNTHETIC_ENTITY_CAPABILITIES } from "../../fixtures/maintenance-entity-operations";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { censusOf, type MaintenanceExtension, type MaintenanceSurface } from "../../helpers/engine-census";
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
 * `MaintenanceType`. Type-ids that joined after that measurement are held by their census modules too: `db2` (#1238)
 * offers analyze and optimize on both, and a provider may declare per-row operations
 * outside `MaintenanceType` (spec 3.11), which the surfaces offer through `declaredEntityOperations` rather than
 * through these questions; a planted provider holds that branch below. Db2 also names the kinds its two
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

function surfacesOf(
  capabilities: Pick<
    ProviderCapabilities,
    "supportsMaintenance" | "maintenanceOperations" | "maintenanceOperationSpecs"
  >,
  labels: Pick<ProviderLabels, "vacuumActionOperation">,
): MaintenanceSurface {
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

  test("no legacy engine offers per-row controls on the two tabs or on the row menus", () => {
    // PostgreSQL's and DuckDB's per-row controls left with their moves into their provider packages (#3177); LibreDB
    // offers none, and the planted providers below read the offering side (backlog PP398).
    const rows = legacyEngineIds().map((type) => censusOf(type).maintenanceSurface);
    expect(rows.length).toBeGreaterThan(0);
    for (const offering of [rows.filter((row) => row.tabs !== ""), rows.filter((row) => row.tree !== "")]) {
      expect(offering).toEqual([]);
    }
  });

  test("a planted provider declaring per-row operations outside MaintenanceType is offered them outside MaintenanceType", () => {
    // `disarm` and `compact` run per row, `defragment` only on the whole database, and `analyze` is a member.
    expect(surfacesOf(SYNTHETIC_ENTITY_CAPABILITIES, {})).toEqual({
      tabs: "analyze",
      tree: "analyze",
      outsideMaintenanceType: "disarm,compact",
    });
  });
});

/** What a provider that declares no maintenance extension of spec 3.11 answers. */
const NO_EXTENSION: MaintenanceExtension = {
  entityOperations: [],
  previews: 0,
  typedTargets: 0,
  previewMaintenance: "undefined",
  engineUser: "undefined",
};

/**
 * Each legacy engine's extension is the one its census module states (`maintenanceExtension`), or none when the census
 * states none. An engine served from its package is not asked here: its extension is its own package's claim, held by
 * that package's tests.
 */
describe("each legacy engine's maintenance extension of spec 3.11 is the one its census states", () => {
  test.each([...legacyEngineIds()])("%s", async (type) => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION[type]);
    const capabilities = provider.getCapabilities();
    const specs = Object.values(capabilities.maintenanceOperationSpecs ?? {});
    expect({
      entityOperations: declaredEntityOperations(capabilities),
      previews: specs.filter((spec) => spec?.preview === true).length,
      typedTargets: specs.filter((spec) => spec?.confirmation === "typed-target").length,
      previewMaintenance: typeof provider.previewMaintenance,
      engineUser: typeof provider.engineUser,
    }).toEqual(censusOf(type).maintenanceExtension ?? NO_EXTENSION);
  });
});
