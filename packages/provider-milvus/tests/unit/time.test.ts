/**
 * The time a call gives its requests (`time.ts`): whole seconds floored from what the call has left, capped by the
 * request's own bound, and no time at all below a second. The clock is fixed in every case, so each figure is one the
 * test chose, never one read from the wall clock.
 */
import { describe, expect, test } from "bun:test";
import { callBudget, callTimeMs } from "../../src/time";

const at = (ms: number) => () => ms;
const open = () => new AbortController().signal;

describe("the call's time", () => {
  test("the call's time is whole seconds and never more than it has left", () => {
    expect(callTimeMs(10_900, at(0))).toBe(10_000);
    expect(callTimeMs(11_000, at(0))).toBe(11_000);
    expect(callTimeMs(60_000, at(29_999))).toBe(30_000);
    // Capped by the request's own bound: 10 s for a surface call, the call's time for a console request and the agent
    // read.
    expect(callBudget({ deadline: 60_000, signal: open() }, 10_000, at(0)).ms).toBe(10_000);
    expect(callBudget({ deadline: 60_000, signal: open() }, 30_000, at(0)).ms).toBe(30_000);
    // D ends that many milliseconds after the clock's reading, which the requests' deadlines are read against.
    expect(callBudget({ deadline: 60_000, signal: open() }, 10_000, at(5_000)).end).toBe(15_000);
    expect(callBudget({ deadline: 10_900, signal: open() }, 30_000, at(200)).end).toBe(10_200);
    expect(callBudget({ deadline: 10_900, signal: open() }, 30_000, at(0)).ms).toBe(10_000);
    expect(callBudget({ deadline: 45_500, signal: open() }, Number.POSITIVE_INFINITY, at(0)).ms).toBe(45_000);
  });

  test("under a second left is no time, and nothing is sent", () => {
    for (const left of [999, 1, 0, -5_000]) {
      expect(callTimeMs(left, at(0))).toBe(0);
      const budget = callBudget({ deadline: left, signal: open() }, 10_000, at(0));
      expect(budget.ms).toBe(0);
      // The request's signal is already stopped, as the deadline, so a transport handed it sends nothing.
      expect(budget.signal.aborted).toBe(true);
      expect(budget.stoppedAtDeadline()).toBe(true);
    }
  });

  test("a caller's stop before the deadline is a cancel, and one at the deadline the timeout", () => {
    // Each call starts at 0 with a deadline at 20 s; its signal stops when the clock reads `stoppedAt`.
    const stopAt = (stoppedAt: number) => {
      let clock = 0;
      const call = new AbortController();
      const budget = callBudget({ deadline: 20_000, signal: call.signal }, 30_000, () => clock);
      expect(budget.signal.aborted).toBe(false);
      clock = stoppedAt;
      call.abort(new Error("the call's signal stopped"));
      expect(budget.signal.aborted).toBe(true);
      return budget.stoppedAtDeadline();
    };
    expect(stopAt(5_000)).toBe(false);
    expect(stopAt(19_999)).toBe(false);
    expect(stopAt(20_000)).toBe(true);
    expect(stopAt(25_000)).toBe(true);
  });
});
