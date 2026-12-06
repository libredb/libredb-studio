/**
 * The value import walk of tests/helpers/value-import-closure.ts over a module that imports a JSON file: the seed
 * samples (src/lib/seed/samples.ts) import the distribution's sample order.
 */
import { describe, expect, test } from "bun:test";
import { valueImportClosure } from "../../helpers/value-import-closure";

describe("valueImportClosure", () => {
  test("a JSON module is a leaf of the closure, listed and never scanned", () => {
    const closure = valueImportClosure("src/lib/seed/samples.ts");
    expect(closure.modules).toContain("distribution/sample-order.json");
    expect(closure.unresolved).toEqual([]);
  });

  test("a script whose first line is #! is walked from its second line", () => {
    // scripts/providers-key.ts starts with `#!/usr/bin/env bun`, which Bun's TypeScript loader refuses.
    const closure = valueImportClosure("scripts/providers-key.ts");
    expect(closure.modules).toContain("scripts/providers-lock.ts");
    expect(closure.unresolved).toEqual([]);
  });
});
