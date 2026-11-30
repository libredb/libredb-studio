/**
 * SQLite's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for it
 * before it moved into this package. The legacy values are copied here from Studio's tree at the parent of the move
 * (f4b581dfe): the SQL base's labels with SQLite's three reindex labels over them (`SQLiteProvider.getLabels`), the
 * `SQLiteIcon` component's shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's
 * colour, `text-hue-cyan` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the values are
 * literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `SQLiteProvider.getLabels()` at f4b581dfe: the SQL base's labels, the three reindex labels SQLite's own. */
const LEGACY_LABELS = {
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "row",
  rowNamePlural: "rows",
  selectAction: "Select Top 50",
  generateAction: "Generate Query",
  analyzeAction: "Analyze Table",
  vacuumAction: "Vacuum Table",
  searchPlaceholder: "Search tables or columns...",
  analyzeGlobalLabel: "Run Analyze",
  analyzeGlobalTitle: "Update Statistics",
  analyzeGlobalDesc: "Updates the planner's statistics for all tables in the database to improve query optimization.",
  vacuumGlobalLabel: "Run Vacuum",
  vacuumGlobalTitle: "Reclaim Space",
  vacuumGlobalDesc: "Removes dead rows from tables and returns space to the operating system.",
  reindexGlobalLabel: "Run Reindex",
  reindexGlobalTitle: "Rebuild Indexes",
  reindexGlobalDesc: "Runs bare REINDEX, rebuilding every index in the database file.",
};

/**
 * `SQLiteIcon` at f4b581dfe: a page with a folded corner and two lines of text. Two of its elements are not stated: a
 * circle of radius 0, which draws nothing, and a shape filled with the mark's colour at 15% opacity, which the
 * manifest's icon form cannot state (it has no opacity member, and no other engine's mark needs one; lead decision OQ4
 * of the SQLite move, an answer change of the move).
 */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" } },
    { polyline: { points: "14 2 14 8 20 8" } },
    { path: { d: "M9 13h6" } },
    { path: { d: "M9 17h3" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon less its tint, and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("sqlite");
    // The legacy row's class, `text-hue-cyan`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-cyan" });
  });
});
