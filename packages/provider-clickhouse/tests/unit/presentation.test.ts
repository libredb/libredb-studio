/**
 * ClickHouse's presentation, as its manifest states it: the labels, the icon and the identity colour Studio drew for
 * it before it moved into this package. The legacy values are copied here from Studio's tree at the parent of the move
 * (4ea90e7c0): the base provider's labels with ClickHouse's own over them (`ClickHouseProvider.getLabels`), the
 * `ClickHouseIcon` component's six stroked paths in element order (src/components/icons/db-icons.tsx) and its
 * `DB_UI_CONFIG` row's colour, `text-hue-yellow` (src/lib/db-ui-config.ts). The package imports nothing of Studio's
 * core, so the values are literals.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** `ClickHouseProvider.getLabels()` at 4ea90e7c0: the base provider's labels, ClickHouse's maintenance words over them. */
const LEGACY_LABELS = {
  entityName: "Table",
  entityNamePlural: "Tables",
  rowName: "row",
  rowNamePlural: "rows",
  selectAction: "Select Top 50",
  generateAction: "Generate Query",
  analyzeAction: "Table Statistics",
  vacuumAction: "Optimize Table",
  vacuumActionOperation: "optimize",
  searchPlaceholder: "Search tables or columns...",
  analyzeGlobalLabel: "Table Statistics",
  analyzeGlobalTitle: "Table Statistics",
  analyzeGlobalDesc:
    "ClickHouse has no ANALYZE: a MergeTree's statistics are its parts and are always current, so this reports them rather than computing anything.",
  vacuumGlobalLabel: "Optimize",
  vacuumGlobalTitle: "Merge Parts",
  vacuumGlobalDesc:
    "Runs OPTIMIZE TABLE ... FINAL, which merges a table's parts and applies pending mutations. ClickHouse reclaims space by merging, so there is no VACUUM equivalent.",
  slowQueriesEmptyState: "Query stats come from system.query_log, which records nothing while log_queries is off.",
};

/** `ClickHouseIcon` at 4ea90e7c0: a horizontal rule over five columns, the last one half height. */
const LEGACY_ICON = {
  shapes: [
    { path: { d: "M4 4h16" } },
    { path: { d: "M4 8v12" } },
    { path: { d: "M8 8v12" } },
    { path: { d: "M12 8v12" } },
    { path: { d: "M16 8v12" } },
    { path: { d: "M20 8v6" } },
  ],
};

describe("the presentation", () => {
  test("the manifest's presentation equals the legacy labels, icon and colour", () => {
    const [engine] = manifestJson.engines as { id: string; presentation?: unknown }[];
    expect(engine?.id).toBe("clickhouse");
    // The legacy row's class, `text-hue-yellow`, less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels: LEGACY_LABELS, icon: LEGACY_ICON, color: "hue-yellow" });
  });
});
