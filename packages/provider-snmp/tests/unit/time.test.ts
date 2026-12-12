/**
 * The time a call has, read on the clock the record is handed: what is left of the call's deadline, a request's
 * silence deadline within it, and the refusal of a call that has stopped.
 */
import { describe, expect, test } from "bun:test";
import { envReader } from "@libredb/provider-sdk/calls";
import { CancelledError, TimeoutError } from "../../src/kinds";
import { requestDeadlineMs, SILENCE_DEADLINE_MS, stoppedError, timeLeftMs } from "../../src/time";

const AT = 1_000_000;
const clock = () => AT;
const context = (deadline: number, signal: AbortSignal = new AbortController().signal) => ({
  deadline,
  signal,
  env: envReader([], () => undefined),
});

describe("the call's time", () => {
  test("what is left is the deadline less the clock the record is handed, never the wall clock", () => {
    expect(timeLeftMs(context(AT + 1234), clock)).toBe(1234);
    expect(timeLeftMs(context(AT - 5), clock)).toBe(-5);
  });

  test("a request's silence deadline is the shorter of five seconds and what the call has left", () => {
    expect(SILENCE_DEADLINE_MS).toBe(5000);
    expect(requestDeadlineMs(context(AT + 60_000), clock)).toBe(5000);
    expect(requestDeadlineMs(context(AT + 5000), clock)).toBe(5000);
    expect(requestDeadlineMs(context(AT + 1200), clock)).toBe(1200);
  });

  test("a request waits the query timeout an operator set in place of five seconds, within what the call has left", () => {
    expect(requestDeadlineMs(context(AT + 60_000), clock, 20_000)).toBe(20_000);
    expect(requestDeadlineMs(context(AT + 9_000), clock, 20_000)).toBe(9_000);
    expect(requestDeadlineMs(context(AT + 60_000), clock, 2_000)).toBe(2_000);
  });

  test("a request's deadline is read from one reading of the clock, so the millisecond the deadline passes is the timeout and never a wait of nothing", () => {
    // A clock one millisecond on at each reading: the call has 1 ms left at the first and none at the second.
    let reading = AT;
    const ticking = () => {
      const value = reading;
      reading += 1;
      return value;
    };
    expect(requestDeadlineMs(context(AT + 1), ticking)).toBe(1);
    expect(reading).toBe(AT + 1);
    // Once nothing is left, it is the call's stop before anything is sent.
    expect(() => requestDeadlineMs(context(AT), clock)).toThrow(TimeoutError);
  });

  test("a call past its deadline is the timeout, and one its caller left is cancelled, each sending nothing more", () => {
    const late = stoppedError(context(AT), clock);
    expect(late).toBeInstanceOf(TimeoutError);
    expect(late.kind).toBe("timeout");
    expect(late.message).toBe(
      "The call reached its deadline, so the SNMP read stopped there and nothing more was sent.",
    );
    // A signal aborted at the deadline is the timeout too, whatever the clock reads a moment before it.
    const atDeadline = AbortSignal.abort(new DOMException("The call's deadline has passed.", "TimeoutError"));
    expect(stoppedError(context(AT + 1, atDeadline), clock)).toBeInstanceOf(TimeoutError);
    const left = new AbortController();
    left.abort();
    const cancelled = stoppedError(context(AT + 10_000, left.signal), clock);
    expect(cancelled).toBeInstanceOf(CancelledError);
    expect(cancelled.kind).toBe("cancelled");
    expect(cancelled.message).toBe(
      "The caller stopped the call, so the SNMP read stopped there and nothing more was sent.",
    );
  });
});
