/**
 * A duration as the panels show it: milliseconds under a second, then seconds, minutes and hours to two places. A copy
 * of Studio's own formatter, which a package imports nothing of Studio to reach, as the ClickHouse and OPC UA packages
 * hold theirs; the overview's uptime is written with it (`readOverview`).
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(2)}m`;
  return `${(ms / 3600000).toFixed(2)}h`;
}
