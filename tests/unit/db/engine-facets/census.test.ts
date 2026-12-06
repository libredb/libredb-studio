import { describe, expect, test } from "bun:test";
import { MONITORING_PANELS, type MonitoringPanel } from "@/lib/db/engine-facets/types";
import type { MonitoringData } from "@/lib/db/types";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";

/** A provider package engine's id, which no declaration bundles. */
const PLANTED = "acmefacets";

const ALL_SEVEN: readonly MonitoringPanel[] = [
  "overview",
  "performance",
  "slowQueries",
  "activeSessions",
  "tables",
  "indexes",
  "storage",
];

/** Compile-time: every panel is a key of the payload. */
type PanelsMissingFromPayload = Exclude<MonitoringPanel, keyof MonitoringData>;
const NO_PANEL_MISSING: PanelsMissingFromPayload[] = [];

describe("engine facets", () => {
  test("a package engine's record declares no state directory where its manifest states none", () => {
    // A package engine's record declares none where its manifest states none.
    const pkg = composeServerCatalog(
      [admittedFor("acme-facets-state", admittedManifest("acmefacetsstate"))],
      [],
      STUDIO_GRANT_REGISTER,
    ).engines.get("acmefacetsstate");
    expect(pkg?.stateDirectory).toBeNull();
  });

  test("MONITORING_PANELS names the panels MonitoringData carries, in the dashboard's order", () => {
    expect(NO_PANEL_MISSING).toEqual([]);
    expect([...MONITORING_PANELS]).toEqual([...ALL_SEVEN]);
    expect(Object.isFrozen(MONITORING_PANELS)).toBe(true);
  });
});

describe("the engine facets of a served engine", () => {
  test("a package engine's facets are read from its record", () => {
    // A package engine whose manifest offers the tables panel beside the overview, an edit the test applies.
    const { server } = plantedClientCatalog([PLANTED], [], {
      [PLANTED]: (engine) => {
        (engine.facets.monitoring as Record<string, unknown>).tables = "offered";
      },
    });
    const record = server.engines.get(PLANTED);
    if (record === undefined) throw new Error(`the planted catalog serves no ${PLANTED}`);

    expect(MONITORING_PANELS.filter((panel) => record.client.monitoring[panel] === "offered")).toEqual([
      "overview",
      "tables",
    ]);
    expect(record.maintenance).toEqual([]);
  });
});
