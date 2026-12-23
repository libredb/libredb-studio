import { describe, expect, test } from "bun:test";
import { formatMetricValue } from "@/lib/monitoring-metric";

describe("formatMetricValue", () => {
  test("writes a number in the unit its engine stated", () => {
    expect(formatMetricValue(1234567, "count")).toBe("1,234,567");
    expect(formatMetricValue(0, "count")).toBe("0");
    expect(formatMetricValue(1234.567, "per-second")).toBe("1,234.57/s");
    expect(formatMetricValue(0.05, "per-second")).toBe("0.05/s");
    expect(formatMetricValue(1610612736, "bytes")).toBe("1.5 GB");
    expect(formatMetricValue(41.27, "percent")).toBe("41.3%");
    expect(formatMetricValue(12.34, "milliseconds")).toBe("12.3 ms");
  });

  test("writes a size that is no whole count of bytes to the nearest byte, and keeps its sign", () => {
    // A chart's axis divides a small size into fractions, and an engine may state any finite number.
    expect(formatMetricValue(0.5, "bytes")).toBe("1 B");
    expect(formatMetricValue(0.25, "bytes")).toBe("0 B");
    expect(formatMetricValue(-0.25, "bytes")).toBe("0 B");
    expect(formatMetricValue(-1536, "bytes")).toBe("-1.5 KB");
  });

  test("writes a number with no unit grouped, and a text as it is", () => {
    expect(formatMetricValue(12345.5, undefined)).toBe("12,345.5");
    expect(formatMetricValue("2 of 3", undefined)).toBe("2 of 3");
  });
});
