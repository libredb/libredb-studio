/**
 * The time a read takes (`time.ts`): the call's time left in whole seconds, floored, and none below a second; and a
 * stop of the read told apart as its deadline or its caller going. The clock is fixed in every case, so
 * each figure is one the test chose, never one read from the wall clock.
 */
import { describe, expect, test } from "bun:test";
import { callTimeMs, stoppedAtDeadline } from "../../src/time";

const at = (ms: number) => () => ms;

describe("a read's time", () => {
  test("the call's time is whole seconds, floored, so a read never asks for more time than the call has left", () => {
    expect(callTimeMs(10_400, at(0))).toBe(10_000);
    expect(callTimeMs(10_999, at(0))).toBe(10_000);
    expect(callTimeMs(60_000, at(29_999))).toBe(30_000);
    expect(callTimeMs(2_000, at(3))).toBe(1_000);
  });

  test("under a second left is no time", () => {
    for (const left of [999, 499, 1, 0, -5_000]) expect(callTimeMs(left, at(0))).toBe(0);
  });

  test("a stop is the deadline when the read's timer fired or the call's signal stopped at or past the deadline", () => {
    const fired = new AbortController();
    fired.abort();
    const quiet = new AbortController().signal;
    const stopped = new AbortController();
    stopped.abort();
    // The read's own timer.
    expect(stoppedAtDeadline(fired.signal, { deadline: 20_000, signal: quiet }, at(5_000))).toBe(true);
    // The call's signal, at and past its deadline.
    expect(stoppedAtDeadline(quiet, { deadline: 20_000, signal: stopped.signal }, at(20_000))).toBe(true);
    expect(stoppedAtDeadline(quiet, { deadline: 20_000, signal: stopped.signal }, at(25_000))).toBe(true);
    // The call's signal before its deadline: the caller went.
    expect(stoppedAtDeadline(quiet, { deadline: 20_000, signal: stopped.signal }, at(19_999))).toBe(false);
  });
});
