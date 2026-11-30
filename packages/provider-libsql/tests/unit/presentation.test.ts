/**
 * libSQL's presentation, as its manifest states it (docs/providers/CONTRACT.md, clause M-92): the labels, the icon and
 * the identity colour Studio drew for it before it moved into this package, so the move took none of its display away.
 * The legacy values are copied here from Studio's tree at the parent of the move (5a0a33d0a): the SQL base's labels
 * with libSQL's three reindex labels over them (src/lib/db/providers/sql/libsql/index.ts, `getLabels`), the `LibSQLIcon`
 * component's shapes in element order (src/components/icons/db-icons.tsx) and its `DB_UI_CONFIG` row's colour,
 * `text-hue-emerald-alt` (src/lib/db-ui-config.ts). The package imports nothing of Studio's core, so the values are
 * literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `LibSQLProvider.getLabels()` at 5a0a33d0a: the SQL base's labels, the three reindex labels libSQL's own. */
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
  reindexGlobalDesc: "Runs bare REINDEX, rebuilding every index in the database.",
};

/**
 * `LibSQLIcon` at 5a0a33d0a: a page with a folded corner, two lines of text and an arc, and a dot filled with the
 * mark's colour and drawn without the frame's stroke (`fill="currentColor" stroke="none"`), which the manifest states
 * as an explicit unstroked fill (decision D14 of the move).
 */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M13 3H7.5A1.5 1.5 0 006 4.5v15A1.5 1.5 0 007.5 21H14" } },
    { polyline: { points: "13 3 13 8 18 8" } },
    { path: { d: "M9 12h4" } },
    { path: { d: "M9 16h2.5" } },
    { path: { d: "M17 12a4 4 0 010 8" } },
    { circle: { cx: 19.5, cy: 16, r: 1.2, fill: "currentColor", stroke: "none" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("libsql");
    // The legacy row's class, `text-hue-emerald-alt`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-emerald-alt" });
  });
});
