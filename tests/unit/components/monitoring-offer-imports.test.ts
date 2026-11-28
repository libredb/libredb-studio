/**
 * The admin Operations tab and the monitoring dashboard read the monitoring panels a connection's engine offers from
 * its entry in the served engine catalog (`ClientFactsEntry.monitoring`, src/lib/db/engine-catalog/projection.ts), so
 * the browser loads no engine facets module through either: not the `ENGINE_FACETS` index, and none of the per-engine
 * rows it collects.
 *
 * Each component is walked with tests/helpers/value-import-closure.ts, so a type-only import (the panel name type of
 * src/lib/db/engine-facets/types.ts) is left out and a re-export is counted.
 */
import { describe, expect, test } from "bun:test";
import { valueImportClosure } from "../../helpers/value-import-closure";

/** The two components that draw a connection's monitoring panels. */
const COMPONENTS = ["src/components/admin/tabs/OperationsTab.tsx", "src/components/monitoring/MonitoringDashboard.tsx"];

describe("monitoring offer imports", () => {
  test("the admin Operations tab and the monitoring dashboard load no engine facets module", () => {
    for (const entry of COMPONENTS) {
      const closure = valueImportClosure(entry);
      expect([entry, closure.unresolved]).toEqual([entry, []]);
      // Vacuity: the walk reached the catalog reader the component now reads the offer through.
      expect([entry, closure.modules.includes("src/lib/catalog/client-catalog.ts")]).toEqual([entry, true]);
      expect([entry, closure.modules.filter((module) => module.includes("engine-facets"))]).toEqual([entry, []]);
    }
  });
});
