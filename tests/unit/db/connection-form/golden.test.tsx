import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withDialogFacts } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";
import { FORM_KEYS, renderFormGolden, renderPickerGolden } from "./fixtures";

/**
 * Each engine's connection form, built connection and seed foreign-field checks held to `golden/<type-id>.txt`,
 * written from the code as it stood before the engine-contract move, without the engine picker's region; the picker of
 * the bundled catalog, no engine chosen, is held once to `golden/picker.txt`; and the form of a provider package's
 * engine that declares every fact of the dialog (`withDialogFacts` in tests/helpers/package-catalog.ts), drawn from its
 * entry in a planted catalog, to `golden/planted-package.txt`, with no seed lines, since the seed schema reads Studio's
 * own engines. `UPDATE_GOLDEN=1` writes the files instead and fails, so a rewrite is never a silent pass.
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
  for (const type of FORM_KEYS) {
    test(type, async () => {
      holdsGolden(type, await renderFormGolden(type));
    });
  }

  test("picker", () => {
    holdsGolden("picker", renderPickerGolden());
  });

  test("planted package", async () => {
    const catalog = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client;
    holdsGolden("planted-package", await renderFormGolden("acmeform", { catalog }));
  });
});
