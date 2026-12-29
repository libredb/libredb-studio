/**
 * The value import walk of tests/helpers/value-import-closure.ts over a module that imports a JSON file: the seed
 * samples (src/lib/seed/samples.ts) import the distribution's sample order.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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

  test("an absolute entry outside the repository is read as that file", () => {
    // A test plants its entry in the system's temporary directory, which on Windows can be on another drive than the
    // repository, where no relative path reaches it.
    const directory = mkdtempSync(path.join(tmpdir(), "value-closure-"));
    try {
      const planted = path.join(directory, "planted.ts");
      writeFileSync(planted, 'import { readFileSync } from "node:fs";\nexport const x = readFileSync;\n');
      const closure = valueImportClosure(planted);
      expect(closure.packages).toEqual(["node:fs"]);
      expect(closure.unresolved).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
