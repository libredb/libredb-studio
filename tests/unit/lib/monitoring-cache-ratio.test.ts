import { describe, test, expect } from "bun:test";
import { CACHE_HIT_RATIO_UNAVAILABLE } from "@/lib/monitoring-cache-ratio";

describe("CACHE_HIT_RATIO_UNAVAILABLE", () => {
  test('uses the spelling the repo already uses for an unavailable ratio ("N/A")', () => {
    expect(CACHE_HIT_RATIO_UNAVAILABLE).toBe("N/A");
  });
});
