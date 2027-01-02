/** The figures an engine reported (`QueryResult.stats`), as the results strip writes them. */
import { describe, expect, test } from "bun:test";
import { queryStatsDetail, queryStatsParts, statCompactText, statValueText } from "@/lib/results/query-stats";
import type { QueryStat } from "@/lib/types";

const STATS: QueryStat[] = [
  { key: "rowsRead", label: "Rows read", value: 2775, unit: "rows", inline: true },
  { key: "bytesRead", label: "Bytes read", value: "8 MB", inline: true },
  { key: "memoryUsage", label: "Memory usage", value: "1.06 MB", inline: true },
  { key: "rowsBeforeLimit", label: "Rows before limit", value: 250000, hint: "An estimate before LIMIT" },
];

describe("the provider's statement figures as the results surface writes them", () => {
  test("writes a number with its thousands separated and its unit, and text as the provider gave it", () => {
    expect(statValueText({ key: "a", label: "A", value: 1234567 })).toBe("1,234,567");
    expect(statValueText({ key: "a", label: "A", value: 12, unit: "rows" })).toBe("12");
    expect(statValueText({ key: "a", label: "A", value: "8 MB" })).toBe("8 MB");
    expect(statValueText({ key: "a", label: "A", value: 12, unit: "" })).toBe("12");
    expect(statCompactText({ key: "a", label: "A", value: 12, unit: "rows" })).toBe("12 rows");
    expect(statCompactText({ key: "a", label: "A", value: 12, unit: "" })).toBe("12");
    expect(statCompactText({ key: "a", label: "A", value: 12 })).toBe("12");
  });

  test("the compact readout shows the figures the provider marks inline and leaves the rest to the hover title", () => {
    expect(queryStatsParts(STATS)).toEqual(["2,775 rows", "8 MB", "1.06 MB"]);
    expect(queryStatsParts([STATS[3]!, STATS[0]!])).toEqual(["2,775 rows"]);
    expect(queryStatsParts(undefined)).toEqual([]);
    expect(queryStatsParts([])).toEqual([]);
  });

  test("the detail lists every figure, its hint in parentheses, and nothing the provider did not state", () => {
    expect(queryStatsDetail(STATS)).toBe(
      [
        "Rows read: 2,775 rows",
        "Bytes read: 8 MB",
        "Memory usage: 1.06 MB",
        "Rows before limit: 250,000 (An estimate before LIMIT)",
      ].join("\n"),
    );
    expect(queryStatsDetail(undefined)).toBe("");
    expect(queryStatsDetail([{ key: "a", label: "A", value: 1, hint: "" }])).toBe("A: 1");
    expect(queryStatsDetail([{ key: "a", label: "A", value: 42, unit: "MB" }])).toBe("A: 42 MB");
  });
});
