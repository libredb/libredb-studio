import { formatBytes } from "@libredb/provider-sdk/values";
import type { OverviewMetric } from "@libredb/provider-sdk/calls";

/** `value` with its digits grouped as every count on the monitoring page is, and at most `digits` decimals. */
function grouped(value: number, digits: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** A size to the nearest byte: `formatBytes` writes whole counts from 0 up, and a figure or an axis tick can be any number. */
function size(value: number): string {
  const bytes = Math.round(Math.abs(value));
  return `${value < 0 && bytes > 0 ? "-" : ""}${formatBytes(bytes)}`;
}

/** The value of an engine's own figure as a person reads it: a number in its unit, and a text as it is. */
export function formatMetricValue(value: OverviewMetric["value"], unit: OverviewMetric["unit"]): string {
  if (typeof value === "string") return value;
  switch (unit) {
    case "bytes":
      return size(value);
    case "percent":
      return `${grouped(value, 1)}%`;
    case "milliseconds":
      return `${grouped(value, 1)} ms`;
    case "per-second":
      return `${grouped(value, 2)}/s`;
    default:
      return grouped(value, 2);
  }
}
