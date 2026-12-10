/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, which the pack step, the lock and admission take with no exception to the rule that an artifact
 * reads no file at run time and loads nothing it does not hold.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process. The real build takes a second or two,
 * so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage, refuseDependencies, USAGE } from "../../build-steps.mjs";
import { isSdkInput } from "../../notices.mjs";
import manifest from "../../libredb-provider.json" with { type: "json" };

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
  scratch = mkdtempSync(path.join(tmpdir(), "sqlite-build-"));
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
    "the build writes one ES module with no createRequire, no file read by URL and no import but Node's built-ins",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual([
        "THIRD_PARTY_NOTICES.txt",
        "dist/index.mjs",
        "sample/ATTRIBUTION.md",
        "sample/employee.db",
      ]);
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("typeof require");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build writes the sample's asset the manifest names, and its attribution beside it, byte for byte the package's",
    () => {
      const asset = manifest.engines[0]?.sample?.asset;
      if (asset === undefined) throw new Error("The manifest states no sample.");
      for (const file of [asset, `${path.posix.dirname(asset)}/ATTRIBUTION.md`]) {
        expect(readFileSync(path.join(scratch, "out", file)).equals(readFileSync(path.join(PACKAGE, file)))).toBe(true);
      }
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries nothing from under node_modules, and a build that would is refused naming each input",
    () => {
      expect(inputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
      // The value codec the child's answers cross is the SDK's own: its module from the workspace, or its published
      // entry in a build outside the repository.
      expect(
        inputs.some(
          (input) =>
            input.endsWith("provider-sdk/src/values/codec.ts") ||
            input.endsWith("node_modules/@libredb/provider-sdk/dist/values/index.js"),
        ),
      ).toBe(true);
      expect(() =>
        refuseDependencies({
          inputs: { "src/index.ts": {}, "../../node_modules/left-pad/index.js": {} },
        }),
      ).toThrow(
        "The bundle would carry a dependency, which this package has none of: ../../node_modules/left-pad/index.js.",
      );
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle imports node:sqlite and starts its child from node:child_process, and imports no bun: module",
    () => {
      expect(bundle).toContain('import("node:sqlite")');
      expect(imported).toContain("node:child_process");
      expect(bundle).not.toContain("bun:");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the build reads the package's own compile settings, never a tsconfig.json above it",
    () => {
      // SQLiteError declares `kind` as a parameter property: a class field under the package's own setting
      // (useDefineForClassFields), which a parent tsconfig.json's ES2017 target would leave out.
      // Minified with names kept, the class body ends with its field declarations and then the block keepNames
      // writes, `static{<helper>(this,"<Name>")}`; without the package's setting the declarations are absent.
      expect(bundle).toMatch(/\}kind;static\{[\w$]+\(this,"SQLiteError"\)\}/);
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the package and the SDK as LibreDB's and lists no other package",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-sqlite\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).not.toContain("-".repeat(80));
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the sample the artifact carries, its CC BY-SA 3.0 license and the attribution beside it",
    () => {
      const asset = manifest.engines[0]?.sample?.asset;
      if (asset === undefined) throw new Error("The manifest states no sample.");
      expect(notices).toContain(`\n${asset}\n`);
      expect(notices).toContain("Creative Commons Attribution-ShareAlike 3.0 Unported (CC BY-SA 3.0)");
      expect(notices).toContain("https://creativecommons.org/licenses/by-sa/3.0/");
      expect(notices).toContain(`${path.posix.dirname(asset)}/ATTRIBUTION.md`);
    },
    BUILD_BOUND_MS,
  );

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "sqlite-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "sqlite-build-unused"), "--minify"],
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
