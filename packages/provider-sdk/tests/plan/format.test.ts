/**
 * The formatters of a plan's amounts (`@libredb/provider-sdk/plan`): the plan view's figures and the sentences of a
 * plan's findings word one amount one way.
 */
import { describe, expect, test } from "bun:test";
import { formatPlanNumber, formatPlanTime } from "@libredb/provider-sdk/plan";

describe("the formatters of a plan's amounts", () => {
  test("a count is shortened past a thousand and a million", () => {
    expect([0, 999, 999.4, 1000, 1500, 999_999, 1_000_000, 2_500_000].map(formatPlanNumber)).toEqual([
      "0",
      "999",
      "999",
      "1.0K",
      "1.5K",
      "1000.0K",
      "1.0M",
      "2.5M",
    ]);
  });

  test("a time reads as seconds, milliseconds or microseconds", () => {
    expect([2500, 1000, 12.5, 1, 0.5, 0].map(formatPlanTime)).toEqual([
      "2.50s",
      "1.00s",
      "12.50ms",
      "1.00ms",
      "500μs",
      "0μs",
    ]);
  });
});
