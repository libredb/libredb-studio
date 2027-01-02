/**
 * The record of the provider packages boot admitted or refused (src/lib/provider-host/package-states.ts): the admin
 * route reads it, and a process whose boot recorded none answers that by name rather than with an empty list.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  forgetProviderPackageStates,
  type ProviderPackageState,
  providerPackageStates,
  recordProviderPackageStates,
} from "@/lib/provider-host/package-states";

const ADMITTED: ProviderPackageState = {
  directory: "bundled",
  name: "acme-states",
  version: "1.0.0",
  engines: ["acmestates"],
  digest: `sha256-${"0".repeat(64)}`,
  state: "admitted",
  refusal: null,
  source: "local",
  grantSource: "manifest",
  loosenedClaims: [{ engine: "acmestates", claims: ["agentExecution"] }],
  reservedWithoutLine: [{ engine: "acmestates", reservedFor: ["acme-other"] }],
  nativeAddon: false,
};

afterEach(() => {
  forgetProviderPackageStates();
});

describe("provider package states", () => {
  test("a process whose boot recorded no package states throws by name", () => {
    expect(() => providerPackageStates()).toThrow(
      "No boot admission recorded the provider packages' states in this process",
    );
  });

  test("the record answers each state frozen, and a later record replaces it", () => {
    recordProviderPackageStates([ADMITTED]);
    const states = providerPackageStates();
    expect(states).toEqual([ADMITTED]);
    expect(Object.isFrozen(states)).toBe(true);
    expect(Object.isFrozen(states[0])).toBe(true);
    expect(Object.isFrozen(states[0]?.loosenedClaims[0])).toBe(true);
    expect(Object.isFrozen(states[0]?.reservedWithoutLine)).toBe(true);
    expect(Object.isFrozen(states[0]?.reservedWithoutLine[0]?.reservedFor)).toBe(true);
    recordProviderPackageStates([]);
    expect(providerPackageStates()).toEqual([]);
  });
});
