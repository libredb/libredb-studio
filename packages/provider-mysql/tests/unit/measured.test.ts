/**
 * The monitoring readings the session publishes only when the source measured them: the cases of Studio's tests of
 * the copied helpers (tests/unit/lib/monitoring-cache-ratio.test.ts at a3e79b594, and the aggregate reader's).
 */
import { describe, expect, test } from "bun:test";
import {
  CACHE_HIT_RATIO_UNAVAILABLE,
  formatCacheHitRatio,
  measuredNullableAggregate,
  measuredNumber,
} from "../../src/measured";

describe("the cache hit ratio", () => {
  test("a measured ratio has one decimal place, a measured zero included, and an absent one is N/A", () => {
    expect(formatCacheHitRatio(99.456)).toBe("99.5");
    expect(formatCacheHitRatio(0)).toBe("0.0");
    expect(formatCacheHitRatio(undefined)).toBe(CACHE_HIT_RATIO_UNAVAILABLE);
    expect(CACHE_HIT_RATIO_UNAVAILABLE).toBe("N/A");
  });

  test("a NULL, an absent value and a non-finite text are no reading; a numeric text is one", () => {
    expect(measuredNumber(null)).toBeUndefined();
    expect(measuredNumber(undefined)).toBeUndefined();
    expect(measuredNumber("not a number")).toBeUndefined();
    expect(measuredNumber("97.5")).toBe(97.5);
    expect(measuredNumber(0)).toBe(0);
  });
});

describe("measuredNullableAggregate", () => {
  test("a NULL aggregate is a measured zero, and a missing row or column is no measurement", () => {
    expect(measuredNullableAggregate({ size_bytes: null }, "size_bytes")).toBe(0);
    expect(measuredNullableAggregate({ size_bytes: "8192" }, "size_bytes")).toBe(8192);
    expect(measuredNullableAggregate(undefined, "size_bytes")).toBeUndefined();
    expect(measuredNullableAggregate({}, "size_bytes")).toBeUndefined();
    expect(measuredNullableAggregate({ size_bytes: "x" }, "size_bytes")).toBeUndefined();
  });
});
