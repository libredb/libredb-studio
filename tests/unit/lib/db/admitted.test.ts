import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { admitted } from "@/lib/db/admitted";

describe("admitted", () => {
  test("a value the admission rule guarantees is answered as it is", () => {
    const value = { shape: randomUUID() };
    expect(admitted(value, "object-key-scan-missing", "the engine acme")).toBe(value);
    expect(admitted(0, "discovery-without-default-port", "the engine acme")).toBe(0);
    expect(admitted("", "agent-dialect-without-sql-writing", "the engine acme")).toBe("");
    expect(admitted(false, "mcp-read-past-not-one", "the engine acme")).toBe(false);
  });

  test("handed nothing, it raises a host defect naming the rule and the subject", () => {
    const subject = `the engine ${randomUUID()}`;
    const defect = `${subject} reached Studio without what the admission rule object-key-scan-missing guarantees: a host defect.`;
    expect(() => admitted(undefined, "object-key-scan-missing", subject)).toThrow(defect);
    expect(() => admitted(null, "object-key-scan-missing", subject)).toThrow(defect);
  });
});
