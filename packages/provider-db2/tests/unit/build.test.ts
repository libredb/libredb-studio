/**
 * The package's build, `node build.mjs`: one ES module with the SDK bundled, and beside it the driver db2-node as its
 * npm package ships it, each of its loader's fallbacks to a per-platform package replaced by the loader's own refusal,
 * and its eight native addons each at the `file` the manifest's `runtime.native` declares.
 *
 * The package is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. The driver's real load runs in a
 * Node.js child too, bounded in memory and time, so no native addon is ever loaded into this test process; it runs
 * where this host's platform is one of the eight targets and is skipped by name elsewhere. The real build takes
 * seconds, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileFunction } from "node:vm";
import { build } from "esbuild";
import { buildPackage, DRIVER_SPECIFIER, FALLBACK_REFUSAL, FALLBACK_TRIPLES, USAGE } from "../../build-steps.mjs";
import { isSdkInput } from "../../notices.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;
const [NATIVE] = manifest.runtime.native;

let scratch = "";
let out = "";
let bundle = "";
let inputs: string[] = [];
/** The bundle's imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: { path: string; kind: string }[] = [];
let notices = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "db2-build-"));
  out = path.join(scratch, "out");
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: out, metafile });
  bundle = readFileSync(path.join(out, "dist", "index.mjs"), "utf8");
  const written = JSON.parse(readFileSync(metafile, "utf8")) as {
    inputs: Record<string, unknown>;
    outputs: Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
  };
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports.filter((edge) => edge.external === true).map(({ path, kind }) => ({ path, kind })),
  );
  notices = readFileSync(path.join(out, "THIRD_PARTY_NOTICES.txt"), "utf8");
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

/** Every `require()` call of the CommonJS text `source`, by the specifier esbuild reads, and whether one is computed. */
async function requireCalls(source: string): Promise<{ calls: string[]; shim: boolean }> {
  const calls: string[] = [];
  const reread = await build({
    stdin: { contents: source, loader: "js", sourcefile: "module.cjs" },
    bundle: true,
    format: "cjs",
    platform: "node",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "record-require-calls",
        setup(esbuild) {
          esbuild.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === "require-call") calls.push(args.path);
            return { path: args.path, namespace: "recorded" };
          });
          esbuild.onLoad({ filter: /.*/, namespace: "recorded" }, () => ({ contents: "", loader: "js" }));
        },
      },
    ],
  });
  return { calls, shim: (reread.outputFiles?.[0]?.text ?? "").includes("typeof require") };
}

/** The target of this host's platform among the manifest's, by the loader's own reading of its libc, or undefined. */
function hostTarget(): (typeof NATIVE.targets)[number] | undefined {
  const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
    ?.glibcVersionRuntime;
  const libc = process.platform === "linux" ? (glibc ? "glibc" : "musl") : undefined;
  return NATIVE.targets.find(
    (target) =>
      target.os === process.platform &&
      target.cpu === process.arch &&
      ("libc" in target ? target.libc : undefined) === libc,
  );
}

describe("the build", () => {
  test(
    "the build writes the bundle, the driver's API and loader, the eight declared addons and the notices, and nothing else",
    () => {
      expect(filesUnder(out)).toEqual(
        [
          "THIRD_PARTY_NOTICES.txt",
          "dist/index.mjs",
          "dist/db2-node/index.cjs",
          "dist/db2-node/binding.cjs",
          ...NATIVE.targets.map((target) => target.file),
        ].sort(),
      );
      expect(NATIVE.targets.length).toBe(8);
      expect(NATIVE).toMatchObject({ package: "db2-node", version: "1.0.25", nodeApi: 8 });
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle is one ES module with no createRequire, whose static imports are Node built-ins and whose one dynamic import is the driver's copy",
    () => {
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("typeof require");
      expect(bundle.match(/\brequire\(/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.filter((edge) => edge.kind !== "import-statement")).toEqual([
        { path: DRIVER_SPECIFIER, kind: "dynamic-import" },
      ]);
      const statics = imported.filter((edge) => edge.kind === "import-statement").map((edge) => edge.path);
      expect(statics.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      // The driver is copied, never bundled.
      expect(inputs.filter((input) => /(^|\/)node_modules\//.test(input) && !isSdkInput(input))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the driver's API requires its loader as binding.cjs, and the loader requires only built-ins and its own addons, every fallback to a per-platform package replaced by the loader's refusal",
    async () => {
      const api = await requireCalls(readFileSync(path.join(out, "dist", "db2-node", "index.cjs"), "utf8"));
      expect(api).toEqual({ calls: ["node:stream", "./binding.cjs"], shim: false });

      const binding = readFileSync(path.join(out, "dist", "db2-node", "binding.cjs"), "utf8");
      expect(binding).not.toContain("require('db2-node-");
      expect(binding.split(FALLBACK_REFUSAL).length - 1).toBe(FALLBACK_TRIPLES.length);
      const loader = await requireCalls(binding);
      expect(loader.shim).toBe(false);
      const outside = loader.calls.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")));
      expect(outside.every((name) => /^\.\/db2-node\.[a-z0-9-]+\.node$/.test(name))).toBe(true);
      for (const target of NATIVE.targets) expect(outside).toContain(`./${path.posix.basename(target.file)}`);
      // The loader's own list of platforms names a fallback for each, as the build's list does.
      const original = readFileSync(path.join(path.dirname(Bun.resolveSync("db2-node", PACKAGE)), "index.js"), "utf8");
      expect([...original.matchAll(/require\('db2-node-([a-z0-9-]+)'\)/g)].map((match) => match[1]).sort()).toEqual(
        [...FALLBACK_TRIPLES].sort(),
      );
    },
    BUILD_BOUND_MS,
  );

  test(
    "on every native target the manifest declares, the copied loader requires that target's own addon",
    () => {
      // The copied loader is evaluated here, in this process, as CommonJS under a fake `require` and `process`: no
      // addon is loaded, each `./db2-node.<triple>.node` answers a marker naming its file. The directory holds the
      // declared addons, as the build writes them, so the loader must reach the one of the target it is told it runs on.
      const text = readFileSync(path.join(out, "dist", "db2-node", "binding.cjs"), "utf8");
      const directory = "/package/dist/db2-node";
      const present = new Set(
        NATIVE.targets.map((target) => path.posix.join(directory, path.posix.basename(target.file))),
      );
      const exportNames = ["JsClient", "JsPool", "JsPreparedStatement", "JsTransaction"];
      const loaded = NATIVE.targets.map((target) => {
        const fakeRequire = (specifier: string): unknown => {
          if (specifier === "fs") {
            return {
              existsSync: (file: string) => present.has(file),
              readFileSync: () => {
                throw new Error("the loader reads no file when process.report answers");
              },
            };
          }
          if (specifier === "path") return path.posix;
          const addon = /^\.\/(db2-node\.[a-z0-9-]+\.node)$/.exec(specifier);
          if (addon !== null && present.has(path.posix.join(directory, addon[1]))) {
            return Object.fromEntries(exportNames.map((name) => [name, `${addon[1]}:${name}`]));
          }
          throw new Error(`Cannot find module '${specifier}'`);
        };
        const header = "libc" in target && target.libc === "glibc" ? { glibcVersionRuntime: "2.39" } : {};
        const fakeProcess = { platform: target.os, arch: target.cpu, report: { getReport: () => ({ header }) } };
        const commonjs = { exports: {} as Record<string, unknown> };
        const evaluate = compileFunction(text, ["require", "module", "exports", "process", "__dirname"]);
        try {
          evaluate(fakeRequire, commonjs, commonjs.exports, fakeProcess, directory);
        } catch (error) {
          return [target.file, (error as Error).message];
        }
        return [target.file, commonjs.exports.JsClient];
      });
      expect(loaded).toEqual(
        NATIVE.targets.map((target) => [target.file, `${path.posix.basename(target.file)}:JsClient`]),
      );
    },
    BUILD_BOUND_MS,
  );

  test.skipIf(hostTarget() === undefined)(
    "the built package imports under Node.js, and its driver loads this platform's addon and answers a Client constructor",
    () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const probe = [
        'const record = (await import("./dist/index.mjs")).default;',
        'const driver = (await import("./dist/db2-node/index.cjs")).default;',
        "console.log(JSON.stringify([record.manifest.engines[0].id, typeof driver.Client]));",
      ].join("\n");
      const run = Bun.spawnSync([node, "--max-old-space-size=256", "--input-type=module", "-e", probe], {
        cwd: out,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 60_000,
      });
      expect([run.exitCode, run.stderr.toString()]).toEqual([0, ""]);
      expect(run.stdout.toString().trim()).toBe('["db2","function"]');
    },
    BUILD_BOUND_MS,
  );

  test(
    "with this platform's addon pruned, the driver's load throws the loader's own refusal, which the session reports as the driver's absence",
    () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
      const pruned = mkdtempSync(path.join(scratch, "pruned-"));
      for (const file of ["index.cjs", "binding.cjs"]) {
        writeFileSync(path.join(pruned, file), readFileSync(path.join(out, "dist", "db2-node", file)));
      }
      const probe =
        'import("./index.cjs").then(() => console.log("loaded"), (error) => console.log(String(error.message)));';
      const run = Bun.spawnSync([node, "--max-old-space-size=256", "--input-type=module", "-e", probe], {
        cwd: pruned,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 60_000,
      });
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString().trim()).toBe("Failed to load native binding");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // Db2Error declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declaration and then the block keepNames writes.
      expect(bundle).toMatch(/\}kind;static\{[\w$]+\(this,"Db2Error"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the package, the SDK and the copied driver with its version and licence, and says its licence and its crates' notices follow",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-db2\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).toContain(
        "db2-node@1.0.25 (MIT), the Db2 driver, is copied beside the bundle into dist/db2-node/",
      );
      expect(notices).toContain(
        "Its npm package ships no licence file: its licence and the notices of the Rust crates its addons link\n" +
          "follow at the end of this file, after the entries below.\n",
      );
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt ends with the notices of the crates the driver's addons link, as native/crate-notices.txt holds them",
    () => {
      const crates = readFileSync(path.join(PACKAGE, "native", "crate-notices.txt"), "utf8");
      expect(crates).toStartWith(`${"=".repeat(80)}\n`);
      expect(notices.endsWith(`\n\n${crates}`)).toBe(true);
      expect(notices.indexOf(crates)).toBeGreaterThan(notices.indexOf("followed by the text of the package's licence"));
    },
    BUILD_BOUND_MS,
  );

  test("the crate notices name the driver version the manifest declares", () => {
    const crates = readFileSync(path.join(PACKAGE, "native", "crate-notices.txt"), "utf8");
    const [, title, license] = crates.split("\n");
    expect(title).toStartWith(`${NATIVE.package} ${NATIVE.version} (`);
    expect(license).toBe("License: MIT");
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "db2-build-unused"), "--metafile", "meta.json"]],
    ["an argument outside --outdir and --metafile", ["--outdir", path.join(tmpdir(), "db2-build-unused"), "--minify"]],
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
