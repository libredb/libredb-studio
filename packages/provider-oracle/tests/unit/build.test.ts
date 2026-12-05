/**
 * The package's build, `node build.mjs`: one ES module with the driver bundled, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact loads nothing it does not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. The real build takes seconds, so each
 * test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { buildPackage, leaveOutThickMode, THICK_MODE_LEFT_OUT, USAGE } from "../../build-steps.mjs";
import { renderNotices } from "../../notices.mjs";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const BUILTINS = new Set(builtinModules);
const BUILD_BOUND_MS = 120_000;

let scratch = "";
let bundle = "";
let inputs: string[] = [];
/** The bundle's static imports, as esbuild recorded them: a minified bundle puts no import on a line of its own. */
let imported: string[] = [];
let notices = "";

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

/** The directory of node-oracledb as the install holds it, which the bundle's inputs come from. */
function driverDirectory(): string {
  const input = inputs.find((name) => /(^|\/)node_modules\/oracledb\/lib\/oracledb\.js$/.test(name));
  if (input === undefined) throw new Error("the bundle holds no node_modules/oracledb/lib/oracledb.js");
  return path.resolve(PACKAGE, input, "../..");
}

describe("the build", () => {
  test(
    "the build writes one ES module with no createRequire, whose every static import is a Node built-in",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      // The driver is in the bundle, never loaded beside it.
      expect(inputs.some((input) => /(^|\/)node_modules\/oracledb\/lib\/thin\//.test(input))).toBe(true);
    },
    BUILD_BOUND_MS,
  );

  test(
    "Thick mode's binary load is left out: no __require shim, no __dirname and no webpack probe, and initOracleClient throws the build's sentence",
    () => {
      // `_initCLib` loaded the native binary through `require` or webpack's `__non_webpack_require__` from paths beside
      // `__dirname`; its body is the build's throw now, and nothing else in the driver reads any of them. The minified
      // bundle renames esbuild's `__require` shim, so the shim's own `typeof require` test is its mark (measured: with
      // the removal left out, the bundle holds that test, `__dirname` and the webpack probe).
      expect(bundle).not.toContain("__require");
      expect(bundle).not.toContain("typeof require");
      expect(bundle).not.toContain("__dirname");
      expect(bundle).not.toContain("__webpack_require__");
      expect(bundle).not.toContain("__non_webpack_require__");
      expect(bundle).toContain(JSON.stringify(THICK_MODE_LEFT_OUT));
    },
    BUILD_BOUND_MS,
  );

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
    expect(leaveOutThickMode(text, file)).toBe(
      `function _initCLib(options) {\n  throw new Error(${JSON.stringify(THICK_MODE_LEFT_OUT)});\n}\n\n// top-level functions\n`,
    );
    expect(() => leaveOutThickMode("function _initCLib(opts) {}\n// top-level functions\n", file)).toThrow(
      `${file}: expected exactly one "function _initCLib(options) {", found 0`,
    );
    expect(() => leaveOutThickMode(`${text}${text}`, file)).toThrow(`${file}: expected exactly one`);
    expect(() => leaveOutThickMode("\n// top-level functions\nfunction _initCLib(options) {}\n", file)).toThrow(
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
