/**
 * The figures an engine reported about a statement (`QueryResult.stats`), written for the stats strip. The
 * provider owns each figure's meaning and order; this module only formats them. It imports only types, so a
 * client component can bundle it.
 */
import type { QueryStat } from "@/lib/types";

/** A figure's value as text: a number with its thousands separated, text as the provider gave it. */
export function statValueText(stat: QueryStat): string {
  return typeof stat.value === "number" ? stat.value.toLocaleString("en-US") : stat.value;
}

/** A figure's value with its unit after it, for the compact readout (`2 rows`, `1.16 MB`). */
export function statCompactText(stat: QueryStat): string {
  const value = statValueText(stat);
  return stat.unit === undefined || stat.unit === "" ? value : `${value} ${stat.unit}`;
}

/**
 * The compact readout of the strip: the figures the provider marks inline, as values alone (`2 rows · 2 B · 1.16 MB`),
 * the labels left to the hover title. Empty when the engine reported none.
 */
export function queryStatsParts(stats: readonly QueryStat[] | undefined): string[] {
  if (stats === undefined) return [];
  return stats.filter((stat) => stat.inline === true).map(statCompactText);
}

/**
 * Every figure the provider reported, one per line for the hover title: its label, value and, where the provider
 * gave one, its hint in parentheses.
 */
export function queryStatsDetail(stats: readonly QueryStat[] | undefined): string {
  if (stats === undefined) return "";
  return stats
    .map((stat) => {
      const line = `${stat.label}: ${statCompactText(stat)}`;
      return stat.hint === undefined || stat.hint === "" ? line : `${line} (${stat.hint})`;
    })
    .join("\n");
}
