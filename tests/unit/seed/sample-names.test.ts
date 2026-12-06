/**
 * The one naming rule of a built-in sample (src/lib/seed/sample-names.ts): its seed id and the two variables that
 * switch it and override its path follow from its engine id, so neither a package nor core states them by hand.
 *
 * Fixture ids are of the `acme...` form. The sample table (`SAMPLES`) holds no row since LibreDB's sample moved into its
 * provider package's manifest, so the rule's agreement with the names a row states has no row left to hold.
 */
import { describe, expect, test } from "bun:test";
import {
  SAMPLE_PATH_VARIABLE_FORM,
  SAMPLE_SWITCH_VARIABLE_FORM,
  samplePathVariable,
  sampleSeedId,
  sampleSwitchVariable,
} from "@/lib/seed/sample-names";

describe("a sample's names", () => {
  test("a sample's seed id and its two variables follow from its engine id by one rule", () => {
    expect(sampleSeedId("acmestore")).toBe("acmestore-embedded-sample");
    expect(sampleSwitchVariable("acmestore")).toBe("ACMESTORE_EMBEDDED_SAMPLE");
    expect(samplePathVariable("acmestore")).toBe("ACMESTORE_EMBEDDED_SAMPLE_PATH");
    expect(sampleSwitchVariable("acme2")).toBe("ACME2_EMBEDDED_SAMPLE");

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
