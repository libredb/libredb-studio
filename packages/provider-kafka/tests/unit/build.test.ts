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
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { buildPackage, removeExactlyOnce, USAGE } from "../../build-steps.mjs";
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
  scratch = mkdtempSync(path.join(tmpdir(), "kafka-build-"));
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

describe("the build", () => {
  test(
    "the build writes one ES module with no createRequire and no file read by URL, and throws when a removed text is not found exactly once",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("native.wasm");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      // Every static import is a Node built-in.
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

  test(
    "the bundle carries no supports-color: debug's optional load is left out, and the bundle reads require only as the callee of a call with a string",
    async () => {
      expect(inputs.filter((input) => /(^|\/)node_modules\/(supports-color|has-flag)\//.test(input))).toEqual([]);
      // esbuild's `__require` shim is the arrow that tests `typeof require`; the bundle holds none.
      expect(bundle).not.toContain("typeof require");
      // The scan: esbuild parses the bundle again as an entry point, each require call with a string resolved to an
      // empty module. Any other read of `require` (a computed argument, `require.resolve`, `require` passed as a
      // value) is one esbuild can only meet with its shim, so the shim's text in that output is the finding. A
      // `require` inside a string literal or as a property name is no read and is not met.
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
      // KafkaError declares `category` and `detail` as parameter properties: class fields under the package's own
      // setting (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out.
      // Minified with names kept, the class body ends with its field declarations and then the block keepNames
      // writes, `static{<helper>(this,"<Name>")}`; without the package's setting the declarations are absent.
      expect(bundle).toMatch(/\}category;detail;static\{[\w$]+\(this,"KafkaError"\)\}/);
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
      expect(directories.size).toBeGreaterThan(0);
      for (const directory of directories) {
        const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")) as {
          name: string;
          version: string;
          license: string;
        };
        expect(notices).toContain(`\n${manifest.name}@${manifest.version} (${manifest.license})\n`);
        const licenceFiles = readdirSync(directory).filter((file) => /^(LICENSE|LICENCE|NOTICE|COPYING)/i.test(file));
        expect(licenceFiles.length).toBeGreaterThan(0);
        for (const file of licenceFiles) {
          expect(notices).toContain(readFileSync(path.join(directory, file), "utf8").trimEnd());
        }
      }
      expect(notices).toStartWith("Third-party notices for @libredb/provider-kafka\n");
      expect(notices).toContain("@libredb/provider-sdk");
    },
    BUILD_BOUND_MS,
  );

  test("a bundled package under a licence off the list, or with no licence file, fails the build naming it", () => {
    const planted = mkdtempSync(path.join(tmpdir(), "kafka-notices-"));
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
      const owner = { name: "@libredb/provider-kafka", license: "MIT" };
      plant("allowed", "MIT", "LICENSE");
      plant("@scope/either", "(GPL-3.0-only OR Apache-2.0)", "LICENCE.md");
      plant("@scope/copyleft", "GPL-3.0-only", "LICENSE");
      plant("unlicensed-file", "ISC", undefined);
      const rendered = renderNotices(metafileOf("allowed", "@scope/either"), planted, owner);
      expect(rendered).toContain("\n@scope/either@1.0.0 ((GPL-3.0-only OR Apache-2.0))\n");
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
