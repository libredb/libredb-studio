import { describe, expect, test } from "bun:test";
import {
  maintenanceControl,
  withConnectedMaintenance,
  type MaintenanceDeclaration,
  type ProviderCapabilities,
} from "@/lib/db/types";

/**
 * The declaration a PostgreSQL-wire connection starts from, and what each measured server leaves of
 * it (#1387). The measured answers are the ones taken on 2026-10-04: CockroachDB v26.3.2 runs
 * `ANALYZE <table>` and refuses the bare `ANALYZE`, `VACUUM` and `REINDEX` in both forms.
 */
const POSTGRES_DECLARATION: Required<MaintenanceDeclaration> = {
  maintenanceOperations: ["vacuum", "analyze", "reindex", "kill"],
  maintenanceOperationSpecs: {
    vacuum: { label: "Vacuum Table", perEntity: true, global: true },
    analyze: { label: "Analyze Table", perEntity: true, global: true },
    reindex: { label: "Reindex Table", perEntity: true, global: true },
    kill: { label: "Terminate Backend", perEntity: false, global: false },
  },
};

describe("withConnectedMaintenance (#1387)", () => {
  const declared = {
    supportsMaintenance: true,
    supportsExplain: true,
    ...POSTGRES_DECLARATION,
  } as unknown as ProviderCapabilities;

  test("the connected provider's maintenance replaces the declared half and nothing else", () => {
    const merged = withConnectedMaintenance(declared, {
      maintenanceOperations: ["analyze"],
      maintenanceOperationSpecs: { analyze: { label: "Analyze Table", perEntity: true, global: false } },
    });

    expect(merged?.supportsExplain).toBe(true);
    expect(maintenanceControl(merged, "analyze", "perEntity").offered).toBe(true);
    expect(maintenanceControl(merged, "analyze", "global").offered).toBe(false);
    expect(maintenanceControl(merged, "vacuum", "perEntity").offered).toBe(false);
  });

  test("either side absent answers the declared capabilities as they are", () => {
    expect(withConnectedMaintenance(declared, undefined)).toBe(declared);
    expect(withConnectedMaintenance(undefined, POSTGRES_DECLARATION)).toBeUndefined();
  });
});
