import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withDialogFacts } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";
import { renderFormGolden, renderPickerGolden } from "./fixtures";

/**
 * The engine picker, no engine chosen, held to `golden/picker.txt`, and the form of a provider package's engine that
 * declares every fact of the dialog (`withDialogFacts` in tests/helpers/package-catalog.ts), drawn from its entry in a
 * planted catalog, held to `golden/planted-package.txt`. `UPDATE_GOLDEN=1` writes the files instead and fails, so a rewrite is never a silent pass.
 */
const GOLDEN_DIR = join(import.meta.dir, "golden");

/** `rendered` held to `golden/<name>.txt`, or written there under `UPDATE_GOLDEN=1`, which then fails. */
function holdsGolden(name: string, rendered: string): void {
  const file = join(GOLDEN_DIR, `${name}.txt`);
  if (process.env.UPDATE_GOLDEN === "1") {
    writeFileSync(file, rendered);
    throw new Error("golden files written, commit them");
  }
  expect(rendered).toBe(readFileSync(file, "utf8"));
}

describe("connection form golden output", () => {
  test("picker", () => {
    holdsGolden("picker", renderPickerGolden());
  });

  test("planted package", async () => {
    const catalog = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client;
    holdsGolden("planted-package", await renderFormGolden("acmeform", { catalog }));
  });
});
