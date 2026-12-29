import { describe, expect, test } from "bun:test";
import { offersColumnProfiling, type ProviderCapabilities } from "@/lib/db/types";

describe("offersColumnProfiling and the opt-out", () => {
  const sql = { queryLanguage: "sql" } as ProviderCapabilities;

  test("an SQL engine declaring false is not offered the profiler", () => {
    expect(offersColumnProfiling({ ...sql, supportsColumnProfiling: false }, null)).toBe(false);
  });

  test("an SQL engine without the field keeps the SQL rule", () => {
    expect(offersColumnProfiling(sql, null)).toBe(true);
  });

  test("a non-SQL engine keeps its answer", () => {
    expect(offersColumnProfiling({ queryLanguage: "json" } as ProviderCapabilities, null)).toBe(false);
    expect(offersColumnProfiling({ queryLanguage: "promql" } as ProviderCapabilities, null)).toBe(false);
  });
});
