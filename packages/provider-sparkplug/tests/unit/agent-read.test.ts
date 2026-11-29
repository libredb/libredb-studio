/**
 * The agent read's own clock and its own filters: a read is raced against the time the call has left, its late answer
 * dropped and its late rejection observed, and every filter it subscribes to is Studio's own.
 *
 * Driven through `runSparkplugAgentRead` with a reader that answers on cue, and a time left of a few milliseconds, so
 * the deadline is the case and not the wait. Each outcome is settled with a plain await before it is asserted.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { runSparkplugAgentRead, sparkplugAgentFailure, sparkplugAgentFilters } from "../../src/agent-read";
import type { SparkplugReadOutcome, SparkplugReadRequest, SparkplugReader } from "../../src/read";
import { ReadState } from "../../src/state";

const BASE: SparkplugReadRequest = {
  host: "broker.invalid",
  port: 1883,
  groupId: "",
  filters: ["spBv1.0/#"],
  windowSeconds: 3,
  tls: null,
};

/** What a read settled as: the failure the agent path words it as, or the answer. */
async function settled(reader: SparkplugReader, timeLeftMs: number): Promise<unknown> {
  try {
    return await runSparkplugAgentRead(BASE, { op: "window" }, timeLeftMs, reader);
  } catch (error) {
    return sparkplugAgentFailure(error, timeLeftMs) ?? error;
  }
}

describe("the agent read's deadline", () => {
  test("a read past the deadline is the time budget, and its late answer is dropped", async () => {
    const never: SparkplugReader = () => new Promise<SparkplugReadOutcome>(() => undefined);
    const failure = await settled(never, 20);
    expect((failure as Error).message).toBe("Read-only execution exceeded the time budget: no answer within 20ms");
    expect(Object.getOwnPropertyDescriptor(failure, PROVIDER_ERROR_KEY)?.value).toEqual({
      kind: "time-budget-refusal",
    });
  });

  test("a late rejection after the deadline is observed, not unhandled", async () => {
    let rejectLate: (error: Error) => void = () => undefined;
    const late: SparkplugReader = () =>
      new Promise<SparkplugReadOutcome>((_resolve, reject) => {
        rejectLate = reject;
      });
    const failure = await settled(late, 20);
    expect((failure as Error).message).toContain("no answer within 20ms");
    // The read rejects after the deadline won; the agent path observed it, so nothing is left unhandled.
    rejectLate(new Error("late"));
    await Promise.resolve();
  });

  test("the read is handed the plan's filters and Studio's window, and nothing of the base's own filters", async () => {
    const handed: SparkplugReadRequest[] = [];
    const reader: SparkplugReader = async (request) => {
      handed.push(request);
      return { state: new ReadState(), endReason: "time-budget", messagesSeen: 0, bytesSeen: 0 };
    };
    await runSparkplugAgentRead({ ...BASE, groupId: "G", windowSeconds: 42 }, { op: "window" }, 5_000, reader);
    expect(handed[0]).toMatchObject({ filters: ["spBv1.0/G/#"], windowSeconds: 3 });
  });
});

describe("the filters are Studio's own", () => {
  test("no plan's filter subscribes to $sparkplug, STATE or a shared subscription", () => {
    for (const filters of [
      sparkplugAgentFilters({ op: "window" }, ""),
      sparkplugAgentFilters({ op: "window" }, "G"),
      sparkplugAgentFilters({ op: "group", group: "G" }, ""),
      sparkplugAgentFilters({ op: "edgeNode", group: "G", edgeNode: "E" }, ""),
      sparkplugAgentFilters({ op: "device", group: "G", edgeNode: "E", device: "D" }, ""),
    ]) {
      for (const filter of filters) {
        expect(filter.startsWith("spBv1.0/")).toBe(true);
        expect(filter).not.toContain("STATE");
        expect(filter).not.toContain("$");
      }
    }
  });
});
