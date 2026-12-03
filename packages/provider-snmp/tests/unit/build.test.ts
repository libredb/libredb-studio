/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the valve and the guarded socket facade always among its inputs, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does
 * not hold.
 *
 * The checks the build runs over esbuild's metafile are called here on planted metafiles; the CLI's argument refusals
 * run `node build.mjs` itself in a child, since they end its process.
 */
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { refuseDependencies, requireReadOnlyModules, USAGE } from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

describe("the build", () => {
  test("a dependency in the metafile fails the build, naming it", () => {
    expect(() =>
      refuseDependencies({
        inputs: { "src/index.ts": {}, "../../node_modules/left-pad/index.js": {} },
      }),
    ).toThrow(
      "The bundle would carry a dependency, which this package has none of: ../../node_modules/left-pad/index.js.",
    );
    // The SDK is the workspace's own, so a bundle of it passes.
    expect(() =>
      refuseDependencies({
        inputs: { "src/index.ts": {}, "../../node_modules/@libredb/provider-sdk/src/calls/index.ts": {} },
      }),
    ).not.toThrow();
  });

  test("a bundle without the valve or the guarded socket fails the build, naming the module", () => {
    expect(() =>
      requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/valve.ts": {}, "src/transport.ts": {} } }),
    ).not.toThrow();
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/valve.ts": {} } })).toThrow(
      "The bundle would not carry src/transport.ts, the valve and the guarded socket that keep every datagram a read: the entry must reach both.",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/transport.ts": {} } })).toThrow(
      "The bundle would not carry src/valve.ts,",
    );
    expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
      "The bundle would not carry src/valve.ts and src/transport.ts,",
    );
  });

  test("the notices name no third-party package", () => {
    // The workspace's SDK is read from its own directory, outside any `node_modules`, as a real build's metafile
    // names it.
    const notices = renderNotices(
      { inputs: { "src/index.ts": {}, "src/valve.ts": {}, "../provider-sdk/src/calls/index.ts": {} } },
      PACKAGE,
      { name: "@libredb/provider-snmp", license: "MIT" },
    );
    expect(notices).toStartWith("Third-party notices for @libredb/provider-snmp\n");
    expect(notices).toContain("@libredb/provider-sdk");
    expect(notices).not.toContain("-".repeat(80));
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "snmp-build-unused"), "--metafile", "meta.json"]],
    ["an argument outside --outdir and --metafile", ["--outdir", path.join(tmpdir(), "snmp-build-unused"), "--minify"]],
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
