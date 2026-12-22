/**
 * Row count formatting for the object explorers.
 */

import type { ProviderLabels } from "@/lib/db/types";

const ROW_COUNT_FORMATTER = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Compact catalog figures consistently across the desktop and mobile explorers (#702). */
export function formatRowCount(rows: number): string {
  if (!Number.isFinite(rows) || rows < 0) return "N/A";
  return ROW_COUNT_FORMATTER.format(rows);
}

/**
 * The full reported figure, which is not an exact COUNT on most engines, in the noun the provider's labels state for
 * what an object holds; "rows" while no label is loaded.
 */
export function formatRowCountTitle(rows: number, labels?: Pick<ProviderLabels, "rowName" | "rowNamePlural">): string {
  if (!Number.isFinite(rows) || rows < 0) return "Row count unavailable";
  const noun = labels === undefined ? "rows" : (rows === 1 ? labels.rowName : labels.rowNamePlural).toLowerCase();
  return `${rows.toLocaleString("en-US")} ${noun}, as the engine reported them, which is an estimate on most engines`;
}
