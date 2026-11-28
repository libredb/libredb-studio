/**
 * The package's build, `node build.mjs`: one ES module with the driver bundled, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does
 * not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. The real build takes seconds, so each
 * test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage, removeExactlyOnce, USAGE } from "../../build-steps.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

let scratch = "";
let bundle = "";
let inputs: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "kafka-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  bundle = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
  inputs = Object.keys((JSON.parse(readFileSync(metafile, "utf8")) as { inputs: Record<string, unknown> }).inputs);
}, BUILD_BOUND_MS);

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Every file under `directory`, as POSIX paths relative to it. */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

describe("the build", () => {
  test(
    "the build writes one ES module with no createRequire and no file read by URL, and throws when a removed text is not found exactly once",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("native.wasm");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      // Every static import is a Node built-in.
      const imported = [...bundle.matchAll(/^import\s[^;]*?from\s*"([^"]+)";?$/gm)].map((match) => match[1] as string);
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);

      expect(removeExactlyOnce("a-b-c", "-b-", "+", "x.js")).toBe("a+c");
      expect(() => removeExactlyOnce("a-c", "-b-", "+", "dist/protocol/crc32c.js")).toThrow(
        'dist/protocol/crc32c.js: expected exactly one "-b-", found 0',
      );
      expect(() => removeExactlyOnce("-b--b-", "-b-", "+", "dist/protocol/crc32c.js")).toThrow(
        'dist/protocol/crc32c.js: expected exactly one "-b-", found 2',
      );
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries the driver's ajv 8 and no optional run-time load of @node-rs/crc32 or protobufjs",
    () => {
      const ajv = inputs.filter((input) => /(^|\/)node_modules\/ajv\//.test(input));
      expect(ajv.length).toBeGreaterThan(0);
      const roots = [...new Set(ajv.map((input) => input.slice(0, input.indexOf("node_modules/ajv/") + 17)))];
      for (const root of roots) {
        const manifest = JSON.parse(readFileSync(path.resolve(PACKAGE, root, "package.json"), "utf8")) as {
          version: string;
        };
        expect(manifest.version).toStartWith("8.");
      }
      expect(inputs.filter((input) => /@node-rs[\\/]crc32|protobufjs/.test(input))).toEqual([]);
      expect(bundle).not.toContain("@node-rs/crc32");
      expect(bundle).not.toContain("require('protobufjs')");
      // The WebAssembly CRC32C is inlined, never read from beside the bundle.
      expect(inputs.some((input) => /@platformatic[\\/]wasm-utils[\\/]/.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "kafka-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "kafka-build-unused"), "--minify"],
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
