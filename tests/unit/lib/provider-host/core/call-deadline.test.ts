/**
 * A provider call's deadline that its caller releases once the call settled (#3531).
 *
 * The SDK's `deadlineSignal` builds the deadline from `AbortSignal.timeout`, a timer no one can clear, which on Node.js
 * keeps the async context it was made in, the whole request under Next.js, until it fires: every answered request stayed
 * live for its call's budget, 70 s for an open. `callDeadline` answers the same signal from a timer its `release` clears,
 * and `cleanupCallContext` the same for the SDK's `cleanupContext`, so no source file may use either SDK function.
 */
import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { CLEANUP_DEADLINE_MS, envReader, type SocketEgress } from "@libredb/provider-sdk/calls";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { callDeadline, cleanupCallContext, withCleanupContext } from "@/lib/provider-host/core/call-deadline";

const ROOT = join(import.meta.dir, "..", "..", "..", "..", "..");

afterEach(() => {
  jest.useRealTimers();
});

describe("callDeadline", () => {
  test("aborts at its deadline with a DOMException named TimeoutError, and not before", () => {
    jest.useFakeTimers();
    const deadline = callDeadline(Date.now() + 1000);
    jest.advanceTimersByTime(999);
    expect(deadline.signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toBeInstanceOf(DOMException);
    expect((deadline.signal.reason as DOMException).name).toBe("TimeoutError");
  });

  test("aborts with the caller's own reason, by reference, when the caller aborts first, and leaves no timer", () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const deadline = callDeadline(Date.now() + 1000, caller.signal);
    const reason = new DOMException("The request went away.", "AbortError");
    caller.abort(reason);
    expect(deadline.signal.reason).toBe(reason);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a deadline already past answers a signal already aborted with TimeoutError, and arms no timer", () => {
    jest.useFakeTimers();
    const deadline = callDeadline(Date.now());
    expect(deadline.signal.aborted).toBe(true);
    expect((deadline.signal.reason as DOMException).name).toBe("TimeoutError");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a caller already aborted answers its reason, even with the deadline past, and arms no timer", () => {
    jest.useFakeTimers();
    const reason = new Error("gone");
    const deadline = callDeadline(Date.now() - 1, AbortSignal.abort(reason));
    expect(deadline.signal.reason).toBe(reason);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a caller already aborted is the call's signal itself, so its reason is read when the call reads it, never when the deadline is made", () => {
    // Bun can answer a request's signal aborted while its reason still reads undefined, and the reason the request
    // aborted with a moment later (measured under load, #3546): a copy of the reason made then would be a default
    // AbortError, which no caller's own reason equals.
    const caller = new AbortController();
    const reason = new DOMException("The request went away.", "AbortError");
    caller.abort(reason);
    let readable = false;
    Object.defineProperty(caller.signal, "reason", { get: () => (readable ? reason : undefined) });

    const deadline = callDeadline(Date.now() + 1000, caller.signal);
    readable = true;

    expect(deadline.signal).toBe(caller.signal);
    expect(deadline.signal.reason).toBe(reason);
  });

  test("release leaves no timer, and the signal then aborts neither at the deadline nor when the caller aborts", () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const deadline = callDeadline(Date.now() + 70_000, caller.signal);
    expect(jest.getTimerCount()).toBe(1);
    deadline.release();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(70_000);
    caller.abort(new Error("gone"));
    expect(deadline.signal.aborted).toBe(false);
  });

  test("release after the signal aborted, or a second release, changes nothing", () => {
    jest.useFakeTimers();
    const deadline = callDeadline(Date.now() + 10);
    jest.advanceTimersByTime(10);
    const reason = deadline.signal.reason;
    deadline.release();
    deadline.release();
    expect(deadline.signal.reason).toBe(reason);
  });

  test("the deadline's timer never holds the process open, as AbortSignal.timeout's does not", () => {
    const made = spyOn(globalThis, "setTimeout");
    try {
      const deadline = callDeadline(Date.now() + 70_000);
      const timer = made.mock.results[0]?.value as ReturnType<typeof setTimeout>;
      expect(timer.hasRef()).toBe(false);
      deadline.release();
    } finally {
      made.mockRestore();
    }
  });

  test("a deadline that is not a finite number, or further ahead than a timer waits, is a host defect", () => {
    expect(() => callDeadline(Number.NaN)).toThrow(
      new RangeError("The call deadline must be a finite number of epoch milliseconds."),
    );
    expect(() => callDeadline(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => callDeadline(Date.now() + 2_147_483_647 + 1000)).toThrow(
      new RangeError("The call deadline must be at most 2147483647 milliseconds ahead, the longest a timer waits."),
    );
  });

  test("answers the deadline it was built for", () => {
    const at = Date.now() + 5000;
    const deadline = callDeadline(at);
    expect(deadline.deadline).toBe(at);
    deadline.release();
  });
});

describe("cleanupCallContext", () => {
  test("a context CLEANUP_DEADLINE_MS from now whose signal aborts only at it, released with no timer left", () => {
    jest.useFakeTimers();
    const env = envReader([], () => undefined);
    const before = Date.now();
    const cleanup = cleanupCallContext(env);
    expect(cleanup.context.deadline).toBe(before + CLEANUP_DEADLINE_MS);
    expect(cleanup.context.env).toBe(env);
    expect(cleanup.context).not.toHaveProperty("socketEgress");
    expect(cleanup.context).not.toHaveProperty("studioVersion");
    jest.advanceTimersByTime(CLEANUP_DEADLINE_MS - 1);
    expect(cleanup.context.signal.aborted).toBe(false);
    cleanup.release();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("carries the socket egress service by reference and Studio's version where they are given", () => {
    const env = envReader([], () => undefined);
    const socketEgress = {} as SocketEgress;
    const cleanup = cleanupCallContext(env, socketEgress, "2.0.0");
    expect(cleanup.context.socketEgress).toBe(socketEgress);
    expect(cleanup.context.studioVersion).toBe("2.0.0");
    cleanup.release();
  });
});

describe("withCleanupContext", () => {
  test("hands its cleanup a cleanup context and answers the cleanup's answer, with no timer left once it settled", async () => {
    jest.useFakeTimers();
    const env = envReader([], () => undefined);
    const answer = { closed: true };
    let handed: { deadline: number; aborted: boolean } | undefined;
    const before = Date.now();
    const settled = await withCleanupContext(env, undefined, "2.0.0", async (ctx) => {
      handed = { deadline: ctx.deadline, aborted: ctx.signal.aborted };
      expect(ctx.env).toBe(env);
      expect(ctx.studioVersion).toBe("2.0.0");
      return answer;
    });
    expect(settled).toBe(answer);
    expect(handed).toEqual({ deadline: before + CLEANUP_DEADLINE_MS, aborted: false });
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a cleanup that throws, before or after it answers a promise, rejects with its error and leaves no timer", async () => {
    jest.useFakeTimers();
    const env = envReader([], () => undefined);
    const error = new Error("close failed");
    await expect(
      withCleanupContext(env, undefined, undefined, () => {
        throw error;
      }),
    ).rejects.toBe(error);
    await expect(withCleanupContext(env, undefined, undefined, () => Promise.reject(error))).rejects.toBe(error);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a cleanup still running keeps its deadline, which aborts its signal at CLEANUP_DEADLINE_MS", async () => {
    jest.useFakeTimers();
    const env = envReader([], () => undefined);
    let signal: AbortSignal | undefined;
    let finish: () => void = () => {};
    const running = withCleanupContext(env, undefined, undefined, (ctx) => {
      signal = ctx.signal;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    jest.advanceTimersByTime(CLEANUP_DEADLINE_MS);
    expect((signal as AbortSignal).reason).toBeInstanceOf(DOMException);
    expect(((signal as AbortSignal).reason as DOMException).name).toBe("TimeoutError");
    finish();
    await running;
  });
});

describe("the SDK's uncleared deadline", () => {
  test("no source file builds a call's deadline with the SDK's deadlineSignal or cleanupContext", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--", "src"], { cwd: ROOT, encoding: "utf8" })
      .split("\0")
      .filter((path) => /\.(ts|tsx)$/.test(path));
    const reached = files.filter((path) => {
      const text = readFileSync(join(ROOT, path), "utf8");
      return [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@libredb\/provider-sdk(?:\/[\w-]+)?"/g)].some(
        ([, names]) => /\b(deadlineSignal|cleanupContext)\b/.test(names ?? ""),
      );
    });
    expect(reached).toEqual([]);
  });
});
