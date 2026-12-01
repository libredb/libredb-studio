/**
 * The package's build, `node build.mjs`: its CLI's argument refusals, and the refusal of a bundle that would carry a
 * dependency, which this package has none of.
 *
 * The CLI's argument refusals run `node build.mjs` itself in a child, since they end its process; the dependency check
 * is read over a metafile shaped as esbuild writes one, so no bundle is built for it.
 */
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { refuseDependencies, USAGE } from "../../build-steps.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");

describe("the build", () => {
  test("a metafile holding a package from under node_modules is refused by name, the SDK's own code excepted", () => {
    const sdk = "../../node_modules/@libredb/provider-sdk/src/calls/index.ts";
    const dependency = "../../node_modules/left-pad/index.js";

    expect(() => refuseDependencies({ inputs: { "src/index.ts": {}, [sdk]: {} } })).not.toThrow();
    expect(() => refuseDependencies({ inputs: { "src/index.ts": {}, [sdk]: {}, [dependency]: {} } })).toThrow(
      `The bundle would carry a dependency, which this package has none of: ${dependency}.`,
    );
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "clickhouse-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "clickhouse-build-unused"), "--minify"],
    ],
  ])(
    "an argument outside --outdir and --metafile, or a relative directory, prints the usage and exits 2: %s",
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
