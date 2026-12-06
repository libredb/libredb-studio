/**
 * The package's build, `node build.mjs`: one ES module with the driver bundled, and beside it Thick mode's loader and
 * the driver's Thick mode addon of each target the manifest's `runtime.native` declares, which the pack step, the lock
 * and admission take with no exception to the rule that an artifact loads nothing it does not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. Every load of an addon runs in a
 * Node.js child bounded in memory and time, so no native addon is ever loaded into this test process. The real build
 * takes seconds, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import {
  addonsToCopy,
  buildPackage,
  installedDriver,
  loadThickModeFromPackage,
  THICK_ADDON_SPECIFIER,
  USAGE,
} from "../../build-steps.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;
const NATIVE = manifest.runtime.native;
const TARGETS = NATIVE.flatMap((entry) => entry.targets.map((target) => ({ ...target, package: entry.package })));
/** The loader's sentence for a platform the package carries no addon for, as native/thick-addon.cjs words it. */
const NO_TARGET = "The Oracle provider package carries no Thick mode addon for ";

let scratch = "";
let bundle = "";
let inputs: string[] = [];
/** The bundle's static imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: string[] = [];
let notices = "";
/** Thick mode's loader as the build wrote it beside the bundle. */
let loader = "";

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "oracle-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  bundle = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
  const written = JSON.parse(readFileSync(metafile, "utf8")) as {
    inputs: Record<string, unknown>;
    outputs: Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
  };
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports
      .filter((edge) => edge.external === true && edge.kind === "import-statement")
      .map((edge) => edge.path),
  );
  notices = readFileSync(path.join(scratch, "out", "THIRD_PARTY_NOTICES.txt"), "utf8");
  loader = readFileSync(path.join(scratch, "out", "dist", "oracledb", "thick-addon.cjs"), "utf8");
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

/** The declared target of this host's platform, by the loader's own reading of its libc, or undefined. */
function hostTarget(): (typeof TARGETS)[number] | undefined {
  const glibc = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
    ?.glibcVersionRuntime;
  const libc = process.platform === "linux" ? (glibc ? "glibc" : "musl") : undefined;
  return TARGETS.find(
    (target) =>
      target.os === process.platform &&
      target.cpu === process.arch &&
      ("libc" in target ? target.libc : undefined) === libc,
  );
}

/** Runs `probe`, an ES module text, under Node.js in `cwd`, bounded in memory and time. */
function runNode(probe: string, cwd: string) {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is not on PATH: the package's build runs under Node.js");
  const run = Bun.spawnSync([node, "--max-old-space-size=256", "--input-type=module", "-e", probe], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString().trim(), stderr: run.stderr.toString() };
}

/** The directory of node-oracledb as the install holds it, which the bundle's inputs come from. */
function driverDirectory(): string {
  const input = inputs.find((name) => /(^|\/)node_modules\/oracledb\/lib\/oracledb\.js$/.test(name));
  if (input === undefined) throw new Error("the bundle holds no node_modules/oracledb/lib/oracledb.js");
  return path.resolve(PACKAGE, input, "../..");
}

describe("the build", () => {
  test(
    "the build writes one ES module with no createRequire, whose every static import is a Node built-in or Thick mode's loader beside it",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(
        [
          "THIRD_PARTY_NOTICES.txt",
          "dist/index.mjs",
          "dist/oracledb/thick-addon.cjs",
          ...TARGETS.map((target) => target.file),
        ].sort(),
      );
      expect(bundle).not.toContain("createRequire");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([THICK_ADDON_SPECIFIER]);
      // The driver is in the bundle, never loaded beside it.
      expect(inputs.some((input) => /(^|\/)node_modules\/oracledb\/lib\/thin\//.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle loads Thick mode's addon from the package's declared native files",
    async () => {
      // `_initCLib` loaded the native binary through `require` or webpack's `__non_webpack_require__` from paths beside
      // `__dirname`; its body calls Thick mode's loader now, which the bundle imports from beside it. The minified
      // bundle renames esbuild's `__require` shim, so the shim's own `typeof require` test is its mark (measured: with
      // the replacement left out, the bundle holds that test, `__dirname` and the webpack probe).
      expect(bundle).not.toContain("__require");
      expect(bundle).not.toContain("typeof require");
      expect(bundle).not.toContain("__dirname");
      expect(bundle).not.toContain("__webpack_require__");
      expect(bundle).not.toContain("__non_webpack_require__");
      expect(imported).toContain(THICK_ADDON_SPECIFIER);
      expect(THICK_ADDON_SPECIFIER).toBe(`./${path.posix.relative("dist", "dist/oracledb/thick-addon.cjs")}`);
      // The loader's literals are the manifest's addon files, relative to the loader in dist/oracledb/.
      const calls = await requireCalls(loader);
      expect(calls.shim).toBe(false);
      expect(loader).not.toContain("createRequire");
      expect([...calls.calls].sort()).toEqual(
        TARGETS.map((target) => `./${path.posix.relative("dist/oracledb", target.file)}`).sort(),
      );
      // The declared package is the installed driver, at its version, and each copy is the driver's own file.
      const driver = installedDriver(PACKAGE);
      expect(NATIVE.map((entry) => [entry.package, entry.version])).toEqual([["oracledb", driver.version]]);
      for (const target of TARGETS) {
        const copied = readFileSync(path.join(scratch, "out", ...target.file.split("/")));
        const source = readFileSync(path.join(driver.directory, "build", "Release", path.posix.basename(target.file)));
        expect(copied.equals(source)).toBe(true);
      }
      // On this host's target the loader answers the addon's exports, Thick mode's client init among them.
      const host = hostTarget();
      const probe = [
        `const load = (await import("./dist/oracledb/thick-addon.cjs")).default;`,
        "try { console.log(typeof load().initOracleClient); } catch (error) { console.log(error.message); }",
      ].join("\n");
      const run = runNode(probe, path.join(scratch, "out"));
      expect([run.exitCode, run.stderr]).toEqual([0, ""]);
      expect(run.stdout).toEqual(host === undefined ? expect.stringContaining(NO_TARGET) : "function");
    },
    BUILD_BOUND_MS,
  );

  test(
    "on a platform the manifest declares no target for, the loader refuses in its own sentence, naming the platform",
    () => {
      const probe = [
        'Object.defineProperty(process, "platform", { value: "aix" });',
        `const load = (await import("./dist/oracledb/thick-addon.cjs")).default;`,
        'try { load(); console.log("loaded"); } catch (error) { console.log(error.message); }',
      ].join("\n");
      const run = runNode(probe, path.join(scratch, "out"));
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toBe(
        `${NO_TARGET}aix-${process.arch}: it ships addons for ${TARGETS.map((target) => [target.os, target.cpu, ...("libc" in target ? [target.libc] : [])].join("-")).join(", ")}.`,
      );
    },
    BUILD_BOUND_MS,
  );

  test("the driver's addons are copied only when the manifest declares each, at the installed version", () => {
    const files = TARGETS.map((target) => path.posix.basename(target.file));
    expect(addonsToCopy(files, "26.0.0", NATIVE).map((copy: { to: string }) => copy.to)).toEqual(
      TARGETS.map((target) => target.file),
    );
    expect(() => addonsToCopy(files, "26.1.0", NATIVE)).toThrow(
      "oracledb@26.1.0 is installed, and the manifest's runtime.native declares 26.0.0.",
    );
    expect(() => addonsToCopy([...files, "oracledb-26.0.0-linux-s390x.node"], "26.0.0", NATIVE)).toThrow(
      "oracledb-26.0.0-linux-s390x.node is an addon of the installed driver, and the manifest's runtime.native does not declare it.",
    );
    expect(() => addonsToCopy(files.slice(1), "26.0.0", NATIVE)).toThrow(
      `${files[0]} is declared in the manifest's runtime.native, and the installed driver holds no such addon.`,
    );
  });

  test(
    "the driver's source carries the repository's patch into the bundle: a packet refused is refused on the stream it came from",
    () => {
      // patches/oracledb@26.0.0.patch gives `rejectInvalidPacket` the stream as its first parameter and destroys that
      // stream, where the unpatched driver destroyed `this.stream`, which a graceful disconnect has already cleared.
      // The plain text `rejectInvalidPacket(stream, ` is the install's (lib/thin/sqlnet/ntTcp.js); the minified bundle
      // renames the parameters, so it holds the same method as two parameters with the first destroyed.
      const ntTcp = readFileSync(path.join(driverDirectory(), "lib/thin/sqlnet/ntTcp.js"), "utf8");
      expect(ntTcp).toContain("rejectInvalidPacket(stream, ");
      expect(bundle).toMatch(/rejectInvalidPacket\(([\w$]+),[\w$]+\)\{[^}]*\b\1\.destroy\(\)/);
      expect(bundle).not.toMatch(/rejectInvalidPacket\([\w$]+\)\{/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle reads require only as the callee of a call with a string naming a built-in",
    async () => {
      // esbuild's `__require` shim is the arrow that tests `typeof require`; the bundle holds none.
      expect(bundle).not.toContain("typeof require");
      // The scan: esbuild parses the bundle again as an entry point, each require call with a string resolved to an
      // empty module. Any other read of `require` (a computed argument, `require.resolve`, `require` passed as a
      // value) is one esbuild can only meet with its shim, so the shim's text in that output is the finding.
      const calls: string[] = [];
      const reread = await build({
        stdin: { contents: bundle, loader: "js", sourcefile: "index.mjs" },
        bundle: true,
        format: "esm",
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
      expect(reread.outputFiles?.[0]?.text).not.toContain("typeof require");
      expect(calls.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // OracleError declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out. Minified with names
      // kept, the class body ends with its field declarations and then the block keepNames writes.
      expect(bundle).toMatch(/kind;static\{[\w$]+\(this,"OracleError"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the bundle and THIRD_PARTY_NOTICES.txt, which names every package the bundle includes with its licence and the text of its licence files",
    () => {
      // The package set is the metafile's own: each input under node_modules belongs to the package its last
      // node_modules segment names, so a driver bump that bundles one more package is held here too.
      const directories = new Set<string>();
      for (const input of inputs) {
        const segments = input.split("/");
        const at = segments.lastIndexOf("node_modules");
        if (at === -1) continue;
        const scoped = (segments[at + 1] as string).startsWith("@");
        directories.add(path.resolve(PACKAGE, ...segments.slice(0, at + (scoped ? 3 : 2))));
      }
      expect([...directories].map((directory) => path.basename(directory))).toEqual(["oracledb"]);
      for (const directory of directories) {
        const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as {
          name: string;
          version: string;
          license: string;
        };
        expect(notices).toContain(`\n${manifest.name}@${manifest.version} (${manifest.license})\n`);
        const licenceFiles = readdirSync(directory).filter((file) =>
          /^(LICENSE|LICENCE|NOTICE|COPYING|THIRD_PARTY_LICENSES)/i.test(file),
        );
        // node-oracledb's three: its own licence, its notice and the licences of the code it includes.
        expect(licenceFiles.sort()).toEqual(["LICENSE.txt", "NOTICE.txt", "THIRD_PARTY_LICENSES.txt"]);
        for (const file of licenceFiles) {
          expect(notices).toContain(`\n${file}:\n`);
          expect(notices).toContain(readFileSync(path.join(directory, file), "utf8").trimEnd());
        }
      }
      expect(notices).toStartWith("Third-party notices for @libredb/provider-oracle\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).toContain("\noracledb@26.0.0 ((Apache-2.0 OR UPL-1.0))\n");
    },
    BUILD_BOUND_MS,
  );

  test("a bundled package under a licence off the list, or with no licence file, fails the build naming it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "oracle-notices-"));
    try {
      const plant = (name: string, license: string, licenceFile: string | undefined) => {
        const directory = path.join(planted, "node_modules", ...name.split("/"));
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0", license }));
        writeFileSync(path.join(directory, "index.js"), "module.exports = 1;\n");
        if (licenceFile !== undefined) writeFileSync(path.join(directory, licenceFile), `${name} licence text\n`);
      };
      const metafileOf = (...names: string[]) => ({
        inputs: Object.fromEntries([
          ["src/index.ts", {}],
          ...names.map((name) => [`node_modules/${name}/index.js`, {}]),
        ]),
      });
      const owner = { name: "@libredb/provider-oracle", license: "MIT" };
      plant("allowed", "Apache-2.0", "THIRD_PARTY_LICENSES.txt");
      plant("@scope/either", "(UPL-1.0 OR Apache-2.0)", "LICENCE.md");
      plant("@scope/copyleft", "GPL-3.0-only", "LICENSE");
      plant("unlicensed-file", "Apache-2.0", undefined);
      const rendered = renderNotices(metafileOf("allowed", "@scope/either"), planted, owner);
      expect(rendered).toContain("\n@scope/either@1.0.0 ((UPL-1.0 OR Apache-2.0))\n");
      expect(rendered).toContain("allowed licence text");
      expect(() => renderNotices(metafileOf("allowed", "@scope/copyleft"), planted, owner)).toThrow(
        '@scope/copyleft@1.0.0 is licensed "GPL-3.0-only"',
      );
      expect(() => renderNotices(metafileOf("unlicensed-file"), planted, owner)).toThrow(
        path.join(planted, "node_modules", "unlicensed-file"),
      );
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  test("a driver whose _initCLib or the comment line after it moved fails the build naming the file", () => {
    const file = "node_modules/oracledb/lib/oracledb.js";
    const text = "function _initCLib(options) {\n  return load();\n}\n\n// top-level functions\n";
    const replaced = loadThickModeFromPackage(text, file);
    expect(replaced).toStartWith("function _initCLib(options) {\n");
    expect(replaced).toContain("errors.throwErr(errors.ERR_CANNOT_LOAD_BINARY");
    expect(replaced).toEndWith("}\n\n// top-level functions\n");
    expect(replaced).not.toContain("return load();");
    expect(() => loadThickModeFromPackage("function _initCLib(opts) {}\n// top-level functions\n", file)).toThrow(
      `${file}: expected exactly one "function _initCLib(options) {", found 0`,
    );
    expect(() => loadThickModeFromPackage(`${text}${text}`, file)).toThrow(`${file}: expected exactly one`);
    expect(() => loadThickModeFromPackage("\n// top-level functions\nfunction _initCLib(options) {}\n", file)).toThrow(
      "precedes _initCLib",
    );
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "oracle-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "oracle-build-unused"), "--minify"],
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
