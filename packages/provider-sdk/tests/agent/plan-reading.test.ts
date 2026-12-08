/**
 * The pieces every reader of an estimating plan shares (`@libredb/provider-sdk/agent`): the access a tally of a plan's
 * steps reads as, and a number the engine reported, or nothing.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentPlanAccess,
  type PlanAccessTally,
  planAccessOf,
  reportedPlanNumber,
} from "@libredb/provider-sdk/agent";

describe("the plan reading", () => {
  test("a tally of a scan and an index is mixed, of an index alone index, of a scan alone a full scan, of neither unknown", () => {
    const tallies: [PlanAccessTally, AgentPlanAccess][] = [
      [{ scanned: true, indexed: true, uninterpreted: false }, "mixed"],
      [{ scanned: false, indexed: true, uninterpreted: false }, "index"],
      [{ scanned: true, indexed: false, uninterpreted: false }, "full-scan"],
      [{ scanned: false, indexed: false, uninterpreted: false }, "unknown"],
      [{ scanned: false, indexed: false, uninterpreted: true }, "unknown"],
      [{ scanned: true, indexed: true, uninterpreted: true }, "mixed"],
    ];

    expect(tallies.map(([tally]) => planAccessOf(tally))).toEqual(tallies.map(([, access]) => access));
  });

  test("a number that is not finite is not reported", () => {
    expect([0, 12.5, -3].map(reportedPlanNumber)).toEqual([0, 12.5, -3]);
    expect(
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "12", null, undefined].map(reportedPlanNumber),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});
