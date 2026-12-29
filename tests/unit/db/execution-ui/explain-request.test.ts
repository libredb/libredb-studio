import { describe, expect, test } from "bun:test";
import { explainRequestEngine } from "@/lib/db/execution-ui/explain-request";

describe("explain request engine", () => {
  test("no connection type names no engine, so the request carries none", () => {
    expect(explainRequestEngine(undefined)).toBeUndefined();
    expect(explainRequestEngine("")).toBeUndefined();
  });

  test("any other string is passed through unchanged", () => {
    for (const type of ["mysql", "constructor", "__proto__", "not-an-engine"]) {
      expect(explainRequestEngine(type)).toBe(type);
    }
  });
});
