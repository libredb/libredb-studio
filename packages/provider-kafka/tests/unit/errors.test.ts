import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY, PROVIDER_ERROR_KINDS } from "@libredb/provider-sdk/errors";
import { KafkaError, type KafkaErrorCategory } from "../../src/client";
import { failureDecision, thrownFailure, toThrown } from "../../src/errors";

const cases: Array<[KafkaErrorCategory, string]> = [
  ["invalid-request", "query"],
  ["invalid-config", "config"],
  ["unknown-topic", "query"],
  ["unknown-object", "query"],
  ["unreadable-topic", "query"],
  ["offset-out-of-range", "query"],
  ["authorization", "authentication"],
  ["authentication", "authentication"],
  ["tls", "connection"],
  ["network", "connection"],
  ["advertised-unreachable", "connection"],
  ["timeout", "timeout"],
  ["unsupported-broker", "query"],
  ["protocol", "query"],
];

/** The record a thrown value carries under the SDK's key, read as Studio's core reads it: the own property alone. */
function recordOf(value: unknown): unknown {
  if (!(value instanceof Error)) return undefined;
  return Object.getOwnPropertyDescriptor(value, PROVIDER_ERROR_KEY)?.value;
}

describe("the thrown value", () => {
  for (const [category, kind] of cases) {
    test(`each category is thrown as providerError's value of its kind, with the failure's own sentence and no outcome: ${category} as ${kind}`, () => {
      const thrown = toThrown(new KafkaError(category, "m"));
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(KafkaError);
      expect((thrown as Error).message).toBe("m");
      expect(recordOf(thrown)).toEqual({ kind });
      expect((PROVIDER_ERROR_KINDS as readonly string[]).includes(kind)).toBe(true);
    });
  }

  test("the broker's error name is the engine code where the driver named one, and a runtime code never is", () => {
    const named = toThrown(new KafkaError("offset-out-of-range", "out", { apiId: "OFFSET_OUT_OF_RANGE" }));
    expect(recordOf(named)).toEqual({ kind: "query", engineCode: "OFFSET_OUT_OF_RANGE" });
    expect(failureDecision(new KafkaError("unknown-topic", "none"))).toEqual({ kind: "query", message: "none" });
    expect(recordOf(toThrown(new KafkaError("network", "down", { nodeCode: "ECONNREFUSED" })))).toEqual({
      kind: "connection",
    });
  });

  test("a cause is attached as the Error constructor attaches one, beside the record", () => {
    const decision = failureDecision(new KafkaError("network", "The broker could not be reached"));
    if (decision === undefined) throw new Error("a KafkaError has a decision");
    const cause = new Error("close failed");
    const thrown = thrownFailure(decision, cause);
    expect(Object.getOwnPropertyDescriptor(thrown, "cause")).toEqual(
      Object.getOwnPropertyDescriptor(new Error("x", { cause }), "cause"),
    );
    expect(thrown.cause).toBe(cause);
    expect(recordOf(thrown)).toEqual({ kind: "connection" });
    expect("cause" in thrownFailure(decision)).toBe(false);
  });

  test("anything else is thrown as itself: an internal defect must not be dressed up as an engine sentence", () => {
    const defect = new TypeError("x is undefined");
    expect(failureDecision(defect)).toBeUndefined();
    expect(toThrown(defect)).toBe(defect);
  });
});
