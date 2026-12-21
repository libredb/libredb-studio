import { describe, expect, test } from "bun:test";
import {
  maintenanceControl,
  type MaintenanceOperation,
  type MaintenanceType,
  type ProviderCapabilities,
  type ProviderLabels,
} from "@/lib/db/types";
import { SYNTHETIC_ENTITY_CAPABILITIES } from "../../fixtures/maintenance-entity-operations";

/**
 * What a provider's per-row maintenance controls offer, as the four per-row surfaces ask `maintenanceControl`: the
 * Operations tab (`TABLE_ACTIONS`) and the monitoring Tables tab (`MAINTENANCE_ACTIONS`) over the same five candidates
 * in the same order, and both row menus over `analyze` and the provider's `vacuumActionOperation` redirect. A provider
 * may declare per-row operations outside `MaintenanceType` (spec 3.11), which the surfaces offer through
 * `declaredEntityOperations` rather than through these questions; a planted provider holds that branch below. The
 * per-engine table measured at `42050550` (R46 C3) was read from the legacy engines' census modules, which went with
 * the last legacy engine in M18a (#3204); a package's maintenance is its manifest's.
 */

/** What every per-row maintenance surface offers. */
interface MaintenanceSurface {
  /** The per-row controls of the Operations tab and of the Tables tab, which ask the same candidates. */
  readonly tabs: string;
  /** The maintenance items of both row menus. */
  readonly tree: string;
  /** Declared operations outside `MaintenanceType` that a per-row control could offer. */
  readonly outsideMaintenanceType: string;
}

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
  test("a planted provider declaring per-row operations outside MaintenanceType is offered them outside MaintenanceType", () => {
    // `disarm` and `compact` run per row, `defragment` only on the whole database, and `analyze` is a member.
    expect(surfacesOf(SYNTHETIC_ENTITY_CAPABILITIES, {})).toEqual({
      tabs: "analyze",
      tree: "analyze",
      outsideMaintenanceType: "disarm,compact",
    });
  });
});
