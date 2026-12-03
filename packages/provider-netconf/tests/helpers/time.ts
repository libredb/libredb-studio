/**
 * Call times for the tests: one that never limits a wait, and one whose clock and timers the test moves by hand.
 */
import { type CallTime, SYSTEM_SCHEDULE } from "../../src/time";

/**
 * A call with an hour left on the real clock and a signal nobody aborts, for the tests whose rules are the session's
 * own caps: every wait is the cap the test sets, armed on the runtime's timer as the record arms it.
 */
export function untimed(): CallTime {
  return {
    deadline: Date.now() + 3_600_000,
    signal: new AbortController().signal,
    now: Date.now,
    schedule: SYSTEM_SCHEDULE,
  };
}

/** One timer a manual call armed: its wait and whether it is still armed. */
export interface ArmedTimer {
  readonly ms: number;
  readonly fire: () => void;
  armed: boolean;
}

/** A call whose clock reads `at` and whose timers fire only when the test fires them. */
export interface ManualCall {
  readonly time: CallTime;
  /** Every timer the call armed, in the order it was armed. */
  readonly timers: ArmedTimer[];
  /** Aborts the call's signal, as its caller going does. */
  stop(): void;
  /** Moves the clock to `ms` epoch milliseconds. */
  setNow(ms: number): void;
}

/** A call at epoch `start` with `leftMs` milliseconds left, its clock and timers moved by hand. */
export function manualCall(leftMs: number, start = 1_000_000): ManualCall {
  let now = start;
  const controller = new AbortController();
  const timers: ArmedTimer[] = [];
  const time: CallTime = {
    deadline: start + leftMs,
    signal: controller.signal,
    now: () => now,
    schedule: (ms, fire) => {
      const timer: ArmedTimer = {
        ms,
        fire: () => {
          if (!timer.armed) throw new Error("a disarmed timer was fired");
          timer.armed = false;
          fire();
        },
        armed: true,
      };
      timers.push(timer);
      return () => {
        timer.armed = false;
      };
    },
  };
  return {
    time,
    timers,
    stop: () => controller.abort(new Error("the caller went")),
    setNow: (ms) => {
      now = ms;
    },
  };
}
