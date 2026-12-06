/**
 * One call's time for the package's waits (`CallTime` in src/time.ts): a clock fixed at 0 unless the test names one,
 * ten seconds to the deadline, and a signal the test aborts through the controller it gets back. No timer is armed:
 * a test that stops a call aborts the controller itself.
 */
import type { CallTime, Clock } from "../../src/time";

export interface TestCall extends CallTime {
  readonly controller: AbortController;
}

/** A call with `deadline` on `now`'s clock (ten seconds after a clock fixed at 0 unless named). */
export function testCall(options: { readonly deadline?: number; readonly now?: Clock } = {}): TestCall {
  const controller = new AbortController();
  return {
    deadline: options.deadline ?? 10_000,
    signal: controller.signal,
    now: options.now ?? (() => 0),
    controller,
  };
}
