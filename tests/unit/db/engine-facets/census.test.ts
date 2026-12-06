import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { ENGINE_FACETS, engineFacetsFor } from "@/lib/db/engine-facets";
import { MONITORING_PANELS, type MonitoringPanel } from "@/lib/db/engine-facets/types";
import type { MonitoringData } from "@/lib/db/types";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest } from "../../../helpers/package-catalog";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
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

describe("engine facets registry census", () => {
  // The census of the legacy facet rows (one row per legacy engine, imported beside its provider; each row's members,
  // panels and state directory; the panels and the agent readings measured when the registry landed; the readings
  // panels and order; the row against its declaration's authored facets and editor binding; no maintenance operation
  // twice; engineFacetsFor answering each row) read the legacy engines, and left when LibreDB, the last of them, moved
  // into its provider package (#3182): ENGINE_FACETS holds no row, and M18a deletes it (backlog PP398). A package
  // engine's facets are its record's, held by the describe after this one, and admitted by the SDK's manifest
  // validation.

  test("a package engine's record declares no state directory where its manifest states none", () => {
    // A package engine's record declares none where its manifest states none.
    const pkg = composeServerCatalog(
      [admittedFor("acme-facets-state", admittedManifest("acmefacetsstate"))],
      [],
      STUDIO_GRANT_REGISTER,
    ).engines.get("acmefacetsstate");
    expect(pkg?.stateDirectory).toBeNull();
  });

  test.each(OUTSIDE_THE_UNION)("engineFacetsFor refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => engineFacetsFor(value))).toEqual(refusalOf(value));
  });

  test("MONITORING_PANELS names the panels MonitoringData carries, in the dashboard's order", () => {
    expect(NO_PANEL_MISSING).toEqual([]);
    expect([...MONITORING_PANELS]).toEqual([...ALL_SEVEN]);
    expect(Object.isFrozen(MONITORING_PANELS)).toBe(true);
  });
});

describe("the engine facets of a served engine", () => {
  test("an engine's facets are read by bundled id, and a package engine's from its record", () => {
    for (const id of SHIPPED_DATABASE_TYPES) expect(engineFacetsFor(id)).toBe(ENGINE_FACETS[id]);
    // A package engine whose manifest offers the tables panel beside the overview, an edit the test applies.
    const { server } = plantedClientCatalog([PLANTED], [], {
      [PLANTED]: (engine) => {
        (engine.facets.monitoring as Record<string, unknown>).tables = "offered";
      },
    });
    const record = server.engines.get(PLANTED);
    if (record === undefined) throw new Error(`the planted catalog serves no ${PLANTED}`);

    expect(Object.hasOwn(ENGINE_FACETS, PLANTED)).toBe(false);
    expect(refusalThrownBy(() => engineFacetsFor(PLANTED))).toEqual(refusalOf(PLANTED));
    expect(MONITORING_PANELS.filter((panel) => record.client.monitoring[panel] === "offered")).toEqual([
      "overview",
      "tables",
    ]);
    expect(record.maintenance).toEqual([]);
  });
});
