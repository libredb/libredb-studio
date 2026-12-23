import { describe, expect, test } from "bun:test";
import { INTERRUPTED_ANSWER, isWorking, stateOfEnding, stateOfRun } from "@/lib/agent/run-state";
import type { AgentRunLedgerView } from "@/lib/agent/run-store";
import type { AgentRunEvent, AgentRunStatus } from "@/lib/agent/types";

/**
 * What state a question is in, and whether it keeps the conversation busy (#3890). Both are read off the run's own
 * ledger, so a run whose process died is not called working for longer than its claim.
 */

const OPENED = 1_000_000;

function view(overrides: {
  readonly status?: AgentRunStatus;
  readonly claimUntil?: number;
  readonly stopAsked?: boolean;
  readonly events?: readonly AgentRunEvent[];
}): AgentRunLedgerView {
  const status = overrides.status ?? "running";
  return {
    record: { status, createdAtMs: OPENED, events: overrides.events ?? [] } as unknown as AgentRunLedgerView["record"],
    terminal: status === "succeeded" || status === "failed" || status === "cancelled",
    cancellationRequestedAtMs: overrides.stopAsked === true ? OPENED + 1 : null,
    driveClaim: overrides.claimUntil === undefined ? null : { driveId: "d", expiresAtMs: overrides.claimUntil },
    settledSteps: new Map(),
    unsettledStepIds: [],
  };
}

describe("a question works", () => {
  test("while its drive holds an unexpired claim, and not a moment longer", () => {
    const held = view({ claimUntil: OPENED + 500_000 });
    expect(isWorking(held, OPENED + 499_999)).toBe(true);
    expect(isWorking(held, OPENED + 500_000)).toBe(false);
  });

  test("not once a claim it had has expired, also in its first 60 seconds", () => {
    expect(isWorking(view({ claimUntil: OPENED + 10 }), OPENED + 11)).toBe(false);
  });

  test("for its first 60 seconds without a claim, and not after them", () => {
    const queued = view({ status: "queued" });
    expect(isWorking(queued, OPENED)).toBe(true);
    expect(isWorking(queued, OPENED + 59_999)).toBe(true);
    expect(isWorking(queued, OPENED + 60_000)).toBe(false);
  });

  test("for 60 seconds after it was resumed, until its drive has claimed it", () => {
    const events: AgentRunEvent[] = [{ kind: "run-resumed", atMs: OPENED + 900_000 }];
    const resumed = view({ events });
    expect(isWorking(resumed, OPENED + 900_001)).toBe(true);
    expect(isWorking(resumed, OPENED + 960_000)).toBe(false);
  });

  test("not once Stop was asked, also where the process that held the claim is gone", () => {
    expect(isWorking(view({ claimUntil: OPENED + 500_000, stopAsked: true }), OPENED + 2)).toBe(false);
  });

  test("not while it is paused, and not once it has ended", () => {
    expect(isWorking(view({ status: "paused", claimUntil: OPENED + 500_000 }), OPENED + 2)).toBe(false);
    expect(isWorking(view({ status: "succeeded", claimUntil: OPENED + 500_000 }), OPENED + 2)).toBe(false);
  });
});

describe("the state of a question without an end", () => {
  test("is working while it works", () => {
    expect(stateOfRun(view({ status: "queued" }), OPENED + 1)).toEqual({ state: "working" });
  });

  test("is stopped where Stop was asked or it is paused", () => {
    expect(stateOfRun(view({ stopAsked: true }), OPENED + 1)).toEqual({ state: "stopped" });
    expect(stateOfRun(view({ status: "paused" }), OPENED + 1)).toEqual({ state: "stopped" });
  });

  test("is failed, with the reason, once nobody drives it", () => {
    expect(stateOfRun(view({ claimUntil: OPENED + 10 }), OPENED + 10)).toEqual({
      state: "failed",
      stateReason: INTERRUPTED_ANSWER,
    });
    expect(INTERRUPTED_ANSWER).toBe("Studio stopped while this answer was being written.");
  });
});

describe("the state of a question that ended", () => {
  test("follows how it ended and whether it answered", () => {
    expect(stateOfEnding("succeeded", true)).toBe("answered");
    expect(stateOfEnding("succeeded", false)).toBe("not-answered");
    // No rule judged it, so nothing says that it answered.
    expect(stateOfEnding("succeeded", null)).toBe("not-answered");
    expect(stateOfEnding("failed", null)).toBe("failed");
    expect(stateOfEnding("failed", false)).toBe("failed");
    expect(stateOfEnding("cancelled", false)).toBe("stopped");
  });

  test("is read off the run's own ending", () => {
    const ended = (status: "succeeded" | "failed", outcome?: "answered" | "unanswered") =>
      view({
        status,
        events: [
          {
            kind: "run-finished",
            atMs: OPENED + 5,
            status,
            ...(outcome === undefined ? {} : { goalVerdict: { outcome, verifier: "agent-investigation.1" } }),
          } as AgentRunEvent,
        ],
      });
    expect(stateOfRun(ended("succeeded", "answered"), OPENED + 6)).toEqual({ state: "answered" });
    expect(stateOfRun(ended("succeeded", "unanswered"), OPENED + 6)).toEqual({ state: "not-answered" });
    expect(stateOfRun(ended("failed"), OPENED + 6)).toEqual({ state: "failed" });
  });
});
