import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KINDS } from "@libredb/provider-sdk/errors";
import { KafkaError, type KafkaErrorCategory } from "../../src/client";
import { failureDecision, thrownFailure, toThrown } from "../../src/errors";

const B = { host: "broker-1", port: 9092 };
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

describe("failureDecision", () => {
  for (const [category, kind] of cases) {
    test(`${category} is decided as the ${kind} kind, with the failure's own sentence`, () => {
      const detail = category === "advertised-unreachable" ? { host: "kafka-2.internal", port: 29092 } : {};
      const decision = failureDecision(new KafkaError(category, "m", detail), B, 30_000);
      expect(decision?.kind as string).toBe(kind);
      expect(decision?.message).toBe("m");
      expect((PROVIDER_ERROR_KINDS as readonly string[]).includes(kind)).toBe(true);
    });
  }

  test("only a refusal of the connection's own fields is not sent: every other failure may have reached the broker", () => {
    const notSent = cases.filter(
      ([category]) =>
        failureDecision(new KafkaError(category, "m", { host: "kafka-2.internal", port: 29092 }), B, 1)?.notSent ===
        true,
    );
    expect(notSent.map(([category]) => category)).toEqual(["invalid-config"]);
  });

  test("a network error carries the bootstrap host and port beside its sentence, not in it", () => {
    const decision = failureDecision(new KafkaError("network", "unreachable"), B, 1);
    expect(decision?.address).toEqual({ host: "broker-1", port: 9092 });
    expect(decision?.message).not.toContain("broker-1");
  });

  test("a TLS failure carries the bootstrap host and port too", () => {
    expect(failureDecision(new KafkaError("tls", "handshake"), B, 1)?.address).toEqual({
      host: "broker-1",
      port: 9092,
    });
  });

  test("an advertised address Studio cannot reach is carried as the advertised host and port, not the bootstrap", () => {
    const error = new KafkaError("advertised-unreachable", "advertised", { host: "kafka-2.internal", port: 29092 });
    expect(failureDecision(error, B, 1)?.address).toEqual({ host: "kafka-2.internal", port: 29092 });
  });

  test("an advertised-unreachable failure built without its address is a defect, thrown, never given the bootstrap's", () => {
    expect(() => failureDecision(new KafkaError("advertised-unreachable", "advertised"), B, 1)).toThrow(
      "An advertised-unreachable Kafka failure was built without the address it names",
    );
  });

  test("a timeout carries the time it ran under", () => {
    expect(failureDecision(new KafkaError("timeout", "t"), B, 12_345)?.timeoutMs).toBe(12_345);
  });

  test("anything else has no decision: an internal defect must not be dressed up as an engine sentence", () => {
    expect(failureDecision(new TypeError("x is undefined"), B, 1)).toBeUndefined();
  });
});

describe("the thrown value", () => {
  test("a decision is thrown as an Error holding its sentence, with the cause it is given", () => {
    const decision = { kind: "query", message: "The topic does not exist", notSent: false } as const;
    const plain = thrownFailure(decision);
    expect(plain).toBeInstanceOf(Error);
    expect(plain.message).toBe("The topic does not exist");
    expect("cause" in plain).toBe(false);
    const cause = new Error("close failed");
    expect(thrownFailure(decision, cause).cause).toBe(cause);
  });

  test("a KafkaError is thrown as its decision's value, and anything else as itself", () => {
    const thrown = toThrown(new KafkaError("unknown-topic", "The topic does not exist"), B, 1);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(KafkaError);
    expect((thrown as Error).message).toBe("The topic does not exist");
    const defect = new TypeError("x is undefined");
    expect(toThrown(defect, B, 1)).toBe(defect);
  });
});
