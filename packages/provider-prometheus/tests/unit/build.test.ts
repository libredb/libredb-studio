/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the endpoint table and the transport builder always among its inputs, which the pack step, the lock
 * and admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does
 * not hold.
 *
 * The build's two metafile checks and the notices are held here on planted metafiles, shaped as esbuild writes its
 * inputs, so a check that stops refusing what it refuses fails a test. The CLI's argument refusals run `node build.mjs`
 * itself in a child, since they end its process. The real build's titles come with the record the entry exports.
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
const BUNDLE = ["src/index.ts", "src/http-transport.ts", "src/send.ts", "../provider-sdk/src/net/text-transport.ts"];

describe("the build's checks", () => {
  test("a bundle carrying a dependency other than the SDK fails the build, naming it", () => {
    expect(() => refuseDependencies(planted(...BUNDLE))).not.toThrow();
    // The SDK reached through an installed copy is the SDK still.
    expect(() =>
      refuseDependencies(planted(...BUNDLE, "../../node_modules/@libredb/provider-sdk/src/calls/index.ts")),
    ).not.toThrow();
    expect(() => refuseDependencies(planted(...BUNDLE, "../../node_modules/left-pad/index.js"))).toThrow(
      "The bundle would carry a dependency, which this package has none of: ../../node_modules/left-pad/index.js. A dependency is a reviewed change to build-steps.mjs and notices.mjs.",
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

  test("a bundle without the endpoint table or the transport builder fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted(...BUNDLE))).not.toThrow();
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/http-transport.ts"))).toThrow(
      "The bundle would not carry src/send.ts, the endpoint table and the transport builder that keep every request a read: the entry must reach both.",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/send.ts"))).toThrow(
      "The bundle would not carry src/http-transport.ts, the endpoint table and the transport builder",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts"))).toThrow(
      "The bundle would not carry src/http-transport.ts and src/send.ts,",
    );
  });

  test("the notices name no package", () => {
    const notices = renderNotices(planted(...BUNDLE), PACKAGE, {
      name: "@libredb/provider-prometheus",
      license: "MIT",
    });
    expect(notices).toStartWith("Third-party notices for @libredb/provider-prometheus\n");
    expect(notices).toContain(
      "The code of @libredb/provider-prometheus and of @libredb/provider-sdk, which its bundle includes, is LibreDB's, under the MIT licence.",
    );
    // No entry follows the header: the SDK is LibreDB's own, and the bundle carries no other package.
    expect(notices).not.toContain("-".repeat(80));
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "prometheus-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "prometheus-build-unused"), "--minify"],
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
