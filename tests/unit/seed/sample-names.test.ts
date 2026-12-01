/**
 * The one naming rule of a built-in sample (src/lib/seed/sample-names.ts): its seed id and the two variables that
 * switch it and override its path follow from its engine id, so neither a package nor core states them by hand.
 *
 * Fixture ids are of the `acme...` form; a row of the sample table is reached only through `SAMPLES`' own keys.
 */
import { describe, expect, test } from "bun:test";
import {
  SAMPLE_PATH_VARIABLE_FORM,
  SAMPLE_SWITCH_VARIABLE_FORM,
  samplePathVariable,
  sampleSeedId,
  sampleSwitchVariable,
} from "@/lib/seed/sample-names";
import { SAMPLES } from "@/lib/seed/samples";

describe("a sample's names", () => {
  test("a sample's seed id and its two variables follow from its engine id by one rule, which yields the names the sample table states", () => {
    expect(sampleSeedId("acmestore")).toBe("acmestore-embedded-sample");
    expect(sampleSwitchVariable("acmestore")).toBe("ACMESTORE_EMBEDDED_SAMPLE");
    expect(samplePathVariable("acmestore")).toBe("ACMESTORE_EMBEDDED_SAMPLE_PATH");
    expect(sampleSwitchVariable("acme2")).toBe("ACME2_EMBEDDED_SAMPLE");

    expect(SAMPLES.size).toBeGreaterThan(0);
    for (const [engine, spec] of SAMPLES) {
      expect({
        seedId: sampleSeedId(engine),
        switchVariable: sampleSwitchVariable(engine),
        pathVariable: samplePathVariable(engine),
      }).toEqual({ seedId: spec.seedId, switchVariable: spec.switchVariable, pathVariable: spec.pathVariable });
    }

    // Each form is exactly the rule's image over every engine id.
    const shortest = "a";
    const longest = `a${"b".repeat(31)}`;
    for (const id of [shortest, longest, "acmestore", "acme2"]) {
      expect(SAMPLE_SWITCH_VARIABLE_FORM.test(sampleSwitchVariable(id))).toBe(true);
      expect(SAMPLE_PATH_VARIABLE_FORM.test(samplePathVariable(id))).toBe(true);
      expect(SAMPLE_SWITCH_VARIABLE_FORM.test(samplePathVariable(id))).toBe(false);
      expect(SAMPLE_PATH_VARIABLE_FORM.test(sampleSwitchVariable(id))).toBe(false);
    }
    for (const name of [
      "acmestore_EMBEDDED_SAMPLE",
      `A${"B".repeat(32)}_EMBEDDED_SAMPLE`,
      "ACMESTORE_EMBEDDED_SAMPLES",
      "2ACME_EMBEDDED_SAMPLE",
      "ACME_STORE_EMBEDDED_SAMPLE",
      "_EMBEDDED_SAMPLE",
    ]) {
      expect(SAMPLE_SWITCH_VARIABLE_FORM.test(name)).toBe(false);
      expect(SAMPLE_PATH_VARIABLE_FORM.test(`${name}_PATH`)).toBe(false);
    }
  });

  test("a value that is not an engine id is refused by name, never turned into a variable", () => {
    for (const value of ["", "Acme", "acme-store", "acme_store", "2acme", `a${"b".repeat(32)}`]) {
      expect(() => sampleSeedId(value)).toThrow(`${JSON.stringify(value)} is not an engine id`);
      expect(() => sampleSwitchVariable(value)).toThrow(`${JSON.stringify(value)} is not an engine id`);
      expect(() => samplePathVariable(value)).toThrow(`${JSON.stringify(value)} is not an engine id`);
    }
  });
});
