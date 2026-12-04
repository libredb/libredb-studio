/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the request table and the transport always among its inputs, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does not
 * hold.
 *
 * The build's two metafile checks and the notices are held here on planted metafiles, shaped as esbuild writes its
 * inputs, so a check that stops refusing what it refuses fails a test. The CLI's argument refusals run `node build.mjs`
 * itself in a child, since they end its process.
 */
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { refuseDependencies, requireReadOnlyModules, USAGE } from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

/** A planted metafile's inputs, each with esbuild's empty input record. */
function planted(...inputs: string[]): { inputs: Record<string, object> } {
  return { inputs: Object.fromEntries(inputs.map((input) => [input, {}])) };
}

/** The inputs every bundle of the package carries, the SDK's text transport among them, as the workspace links it. */
const BUNDLE = ["src/index.ts", "src/requests.ts", "src/transport.ts", "../provider-sdk/src/net/text-transport.ts"];

describe("the build's checks", () => {
  test("a bundle carrying a dependency other than the SDK fails the build, naming it", () => {
    expect(() => refuseDependencies(planted(...BUNDLE))).not.toThrow();
    // The SDK reached through an installed copy is the SDK still.
    expect(() =>
      refuseDependencies(planted(...BUNDLE, "../../node_modules/@libredb/provider-sdk/src/calls/index.ts")),
    ).not.toThrow();
    // jose, which Studio's own Google sign-in signs with, is a dependency like any other.
    expect(() => refuseDependencies(planted(...BUNDLE, "../../node_modules/jose/dist/webapi/index.js"))).toThrow(
      "The bundle would carry a dependency, which this package has none of: ../../node_modules/jose/dist/webapi/index.js. A dependency is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    // A scoped package is named by its own path, as is every one of several.
    expect(() =>
      refuseDependencies(
        planted(...BUNDLE, "../../node_modules/@scope/codec/index.js", "../../node_modules/undici/index.js"),
      ),
    ).toThrow(
      "which this package has none of: ../../node_modules/@scope/codec/index.js, ../../node_modules/undici/index.js.",
    );
  });

  test("a bundle without the request table or the transport fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted(...BUNDLE))).not.toThrow();
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/requests.ts"))).toThrow(
      "The bundle would not carry src/transport.ts, the request table and the transport that keep every request a read: the entry must reach both.",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/transport.ts"))).toThrow(
      "The bundle would not carry src/requests.ts, the request table and the transport",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts"))).toThrow(
      "The bundle would not carry src/requests.ts and src/transport.ts,",
    );
  });

  test("the notices name no package", () => {
    const notices = renderNotices(planted(...BUNDLE), PACKAGE, {
      name: "@libredb/provider-firestore",
      license: "MIT",
    });
    expect(notices).toStartWith("Third-party notices for @libredb/provider-firestore\n");
    expect(notices).toContain(
      "The code of @libredb/provider-firestore and of @libredb/provider-sdk, which its bundle includes, is LibreDB's, under the MIT licence.",
    );
    // No entry follows the header: the SDK is LibreDB's own, and the bundle carries no other package.
    expect(notices).not.toContain("-".repeat(80));
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "firestore-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "firestore-build-unused"), "--minify"],
    ],
  ])(
    "a relative output directory prints the usage and exits 2: %s",
    (_label, args) => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const run = Bun.spawnSync([node, "build.mjs", ...args], { cwd: PACKAGE, stdout: "pipe", stderr: "pipe" });
      expect(run.exitCode).toBe(2);
      expect(run.stderr.toString().trim()).toBe(USAGE);
      expect(run.stdout.toString()).toBe("");
    },
    30_000,
  );
});
