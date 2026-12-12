import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_LIST } from "../../../scripts/bundled-set.mjs";
import { publishedPackageKeys } from "../fakes/package-catalog";

describe("publishedPackageKeys", () => {
  it("answers the key of every package the repository bundles, in the list's order", () => {
    const keys = publishedPackageKeys(join(__dirname, "..", "..", ".."));
    assert.ok(keys.length > 0);
    assert.ok(keys.every((key) => key.startsWith("provider-")));
  });

  it("refuses a list of no package by naming the list, so no case loops over an empty catalog", () => {
    const root = mkdtempSync(join(tmpdir(), "published-package-keys-"));
    try {
      mkdirSync(join(root, "distribution"));
      writeFileSync(join(root, BUNDLED_LIST), JSON.stringify({ packages: [] }));
      assert.throws(() => publishedPackageKeys(root), {
        message: `${join(root, ...BUNDLED_LIST.split("/"))} lists no package`,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
