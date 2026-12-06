/**
 * The SDK's published form in the package's build checks and notices. In the repository a build reads the SDK from
 * the workspace, `../provider-sdk/src/...`, under no `node_modules`; a build outside it reads the SDK's published
 * package, `node_modules/@libredb/provider-sdk/dist/...`. The SDK is LibreDB's code in either form, which the notices
 * header names, so notices.mjs's `isSdkInput` admits it by that path alone: the package the input's last
 * `node_modules` segment names is `@libredb/provider-sdk`. A package beside it, or one installed in the SDK's own
 * `node_modules`, is that package, which the build's checks still refuse and the notices still list under its
 * licence. The SDK's gRPC entry stays out of the entry's static closure in either form: `src/grpc/` from the workspace,
 * `dist/grpc/` published.
 *
 * The probes are planted under a temporary working directory, and every input path is relative to it, as the paths of
 * esbuild's metafile are relative to the build's working directory, so no path crosses a drive on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DRIVER_PACKAGES, refuseDependencies, refuseEntryClosure } from "../../build-steps.mjs";
import { isSdkInput, renderNotices } from "../../notices.mjs";

/** An input of the SDK's published form, as a build outside the repository names it. */
const SDK = "node_modules/@libredb/provider-sdk/dist/calls/index.js";
/** A package installed in the SDK's own `node_modules`: that package, never the SDK. */
const UNDER_SDK = "node_modules/@libredb/provider-sdk/node_modules/libredb-probe/index.js";
/** A package beside the SDK. */
const OTHER = "node_modules/libredb-probe/index.js";
/** The entry output whose static closure refuseEntryClosure reads. */
const ENTRY = "dist/index.mjs";
const OWNER = { name: "@libredb/provider-milvus", license: "MIT" };

let working = "";

/** Writes a package's package.json and a LICENSE file at `directory`, a POSIX path relative to `working`. */
function plantPackage(directory: string, fields: Record<string, unknown>): void {
  const absolute = path.join(working, ...directory.split("/"));
  mkdirSync(absolute, { recursive: true });
  writeFileSync(path.join(absolute, "package.json"), JSON.stringify(fields));
  writeFileSync(path.join(absolute, "LICENSE"), "The probe's licence text.\n");
}

beforeAll(() => {
  working = mkdtempSync(path.join(tmpdir(), "milvus-sdk-form-"));
  // The probe package, under a licence off LICENSE_ALLOWLIST, both beside the SDK and in the SDK's own node_modules.
  // The SDK's own directory gets no package.json, so a notices step that read one would throw.
  for (const input of [UNDER_SDK, OTHER]) {
    plantPackage(path.posix.dirname(input), { name: "libredb-probe", version: "1.0.0", license: "GPL-3.0-only" });
  }
});

afterAll(() => {
  rmSync(working, { recursive: true, force: true });
});

function metafileOf(...inputs: string[]): { inputs: Record<string, object> } {
  return { inputs: Object.fromEntries(inputs.map((input) => [input, {}])) };
}

/** A metafile of one entry output, `ENTRY`, that holds `inputs` and imports nothing. */
function entryMetafileOf(...inputs: string[]): {
  inputs: Record<string, object>;
  outputs: Record<string, { inputs: Record<string, object>; imports: object[] }>;
} {
  const { inputs: held } = metafileOf(...inputs);
  return { inputs: held, outputs: { [ENTRY]: { inputs: held, imports: [] } } };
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

  test("refuseEntryClosure admits the SDK's published inputs in the entry's static closure and refuses a package beside it or in its own node_modules, naming it", () => {
    expect(() => refuseEntryClosure(entryMetafileOf("src/index.ts", SDK), ENTRY)).not.toThrow();
    for (const input of [OTHER, UNDER_SDK]) {
      expect(() => refuseEntryClosure(entryMetafileOf("src/index.ts", SDK, input), ENTRY)).toThrow(input);
    }
  });

  test("refuseEntryClosure refuses the SDK's gRPC entry in the entry's static closure in either form, naming it", () => {
    for (const input of [
      "node_modules/@libredb/provider-sdk/dist/grpc/index.js",
      "../provider-sdk/src/grpc/channel.ts",
    ]) {
      expect(() => refuseEntryClosure(entryMetafileOf("src/index.ts", input), ENTRY)).toThrow(input);
    }
  });

  test("refuseDependencies admits the SDK's published inputs beside DRIVER_PACKAGES and refuses a package beside the SDK or in its own node_modules, naming it", () => {
    const driver = DRIVER_PACKAGES.map((name) => `node_modules/${name}/index.js`);
    expect(() => refuseDependencies(metafileOf("src/index.ts", ...driver, SDK))).not.toThrow();
    for (const input of [OTHER, UNDER_SDK]) {
      expect(() => refuseDependencies(metafileOf("src/index.ts", ...driver, SDK, input))).toThrow("libredb-probe");
    }
  });
});
