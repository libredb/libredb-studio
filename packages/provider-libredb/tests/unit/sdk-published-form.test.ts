/**
 * The SDK's published form in the package's dependency check and notices. In the repository a build reads the SDK
 * from the workspace, `../provider-sdk/src/...`, under no `node_modules`; a build outside it reads the SDK's published
 * package, `node_modules/@libredb/provider-sdk/dist/...`. The SDK is LibreDB's code in either form, which the notices
 * header names, so notices.mjs's `isSdkInput` admits it by that path alone: the package the input's last
 * `node_modules` segment names is `@libredb/provider-sdk`. A package beside it, or one installed in the SDK's own
 * `node_modules`, is that package, which the dependency check still refuses and the notices still list under its
 * licence.
 *
 * The probes are planted under a temporary working directory, and every input path is relative to it, as the paths of
 * esbuild's metafile are relative to the build's working directory, so no path crosses a drive on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DRIVER_PACKAGE, refuseDependencies } from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";
import owner from "../../package.json" with { type: "json" };

/** An input of the SDK's published form, as a build outside the repository names it. */
const SDK = "node_modules/@libredb/provider-sdk/dist/calls/index.js";
/** A package installed in the SDK's own `node_modules`: that package, never the SDK. */
const UNDER_SDK = "node_modules/@libredb/provider-sdk/node_modules/libredb-probe/index.js";
/** A package beside the SDK. */
const OTHER = "node_modules/libredb-probe/index.js";
const OWNER = { name: "@libredb/provider-libredb", license: "MIT" };

let working = "";

/** Writes a package's package.json and a LICENSE file at `directory`, a POSIX path relative to `working`. */
function plantPackage(directory: string, fields: Record<string, unknown>): void {
  const absolute = path.join(working, ...directory.split("/"));
  mkdirSync(absolute, { recursive: true });
  writeFileSync(path.join(absolute, "package.json"), JSON.stringify(fields));
  writeFileSync(path.join(absolute, "LICENSE"), "The probe's licence text.\n");
}

beforeAll(() => {
  working = mkdtempSync(path.join(tmpdir(), "libredb-sdk-form-"));
  // The probe package, under a licence off LICENSE_ALLOWLIST, both beside the SDK and in the SDK's own node_modules.
  // The SDK's own directory gets no package.json, so a notices step that read one would throw.
  for (const input of [UNDER_SDK, OTHER]) {
    plantPackage(path.posix.dirname(input), { name: "libredb-probe", version: "1.0.0", license: "GPL-3.0-only" });
  }
  // The driver at the version the package pins, which refuseDependencies reads from the working directory.
  plantPackage(`node_modules/${DRIVER_PACKAGE}`, {
    name: DRIVER_PACKAGE,
    version: owner.dependencies[DRIVER_PACKAGE],
    license: "MIT",
  });
});

afterAll(() => {
  rmSync(working, { recursive: true, force: true });
});

function metafileOf(...inputs: string[]): { inputs: Record<string, object> } {
  return { inputs: Object.fromEntries(inputs.map((input) => [input, {}])) };
}

describe("the SDK's published form", () => {
  test("isSdkInput holds for the SDK's published path alone", () => {
    expect(isSdkInput(SDK)).toBe(true);
    expect(isSdkInput("../provider-sdk/src/calls/index.ts")).toBe(false);
    expect(isSdkInput(UNDER_SDK)).toBe(false);
    expect(isSdkInput(OTHER)).toBe(false);
    expect(isSdkInput("node_modules/@libredb/provider-sdk-extra/index.js")).toBe(false);
  });

  test("the notices take nothing from the SDK's published inputs and never read its package.json", () => {
    expect(renderNotices(metafileOf("src/index.ts", SDK), working, OWNER)).toBe(
      renderNotices(metafileOf("src/index.ts"), working, OWNER),
    );
  });

  test("the notices refuse a package beside the SDK or in its own node_modules under a licence off LICENSE_ALLOWLIST", () => {
    for (const input of [OTHER, UNDER_SDK]) {
      expect(() => renderNotices(metafileOf("src/index.ts", SDK, input), working, OWNER)).toThrow(
        'libredb-probe@1.0.0 is licensed "GPL-3.0-only"',
      );
    }
  });

  test("refuseDependencies admits the SDK's published inputs beside the driver and refuses a package beside the SDK or in its own node_modules, naming it", () => {
    const driver = [DRIVER_PACKAGE].map((name) => `node_modules/${name}/index.js`);
    expect(() => refuseDependencies(metafileOf("src/index.ts", ...driver, SDK), working)).not.toThrow();
    for (const input of [OTHER, UNDER_SDK]) {
      expect(() => refuseDependencies(metafileOf("src/index.ts", ...driver, SDK, input), working)).toThrow(
        "libredb-probe",
      );
    }
  });
});
