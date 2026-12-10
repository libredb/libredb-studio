/**
 * The package's build, `node build.mjs`: one ES module holding the package, the SDK and the LibreDB driver
 * (`@libredb/libredb`, pure ESM, MIT), so no channel copies the driver beside Studio by hand; beside it the notices,
 * which carry the driver's licence, and the built-in sample.
 *
 * The bundle is built once, into a temporary directory, by the same function the CLI runs; the CLI's argument
 * refusals run `node build.mjs` itself in a child, since they end its process, and a `node` child imports the built
 * entry and opens a store through the record, as production runs the package under Node.js. The real build takes a
 * second or two, so each test that waits on it carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage, DRIVER_PACKAGE, refuseDependencies, USAGE } from "../../build-steps.mjs";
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
  scratch = mkdtempSync(path.join(tmpdir(), "libredb-build-"));
  const metafile = path.join(scratch, "meta.json");
  await buildPackage({ outdir: path.join(scratch, "out"), metafile });
  bundle = readFileSync(path.join(scratch, "out", "dist", "index.mjs"), "utf8");
  const written = JSON.parse(readFileSync(metafile, "utf8")) as {
    inputs: Record<string, unknown>;
    outputs: Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
  };
  inputs = Object.keys(written.inputs);
  imported = Object.values(written.outputs).flatMap((output) =>
    output.imports.filter((edge) => edge.external === true).map((edge) => edge.path),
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
        "sample/sample.libredb",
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
    "the build writes the sample's asset the manifest names, byte for byte the package's, its digest and size the manifest's",
    () => {
      const sample = manifest.engines[0]?.sample;
      if (sample === undefined) throw new Error("The manifest states no sample.");
      const built = readFileSync(path.join(scratch, "out", sample.asset));
      expect(built.equals(readFileSync(path.join(PACKAGE, sample.asset)))).toBe(true);
      expect({ sha256: createHash("sha256").update(built).digest("hex"), bytes: built.length }).toEqual({
        sha256: sample.sha256,
        bytes: sample.bytes,
      });
    },
    BUILD_BOUND_MS,
  );

  test(
    "the bundle carries the LibreDB driver and nothing else from under node_modules, and a build that would is refused naming each package",
    () => {
      const carried = new Set(
        inputs
          .filter((input) => input.includes("node_modules/") && !isSdkInput(input))
          .map((input) =>
            input
              .slice(input.lastIndexOf("node_modules/") + "node_modules/".length)
              .split("/")
              .slice(0, 2)
              .join("/"),
          ),
      );
      expect([...carried]).toEqual([DRIVER_PACKAGE]);
      // The driver's Node.js entry is bundled, never its browser build.
      expect(inputs.some((input) => input.endsWith("@libredb/libredb/dist/index.js"))).toBe(true);
      expect(inputs.some((input) => input.endsWith("@libredb/libredb/dist/browser.js"))).toBe(false);
      expect(() =>
        refuseDependencies({
          inputs: { "src/index.ts": {}, "../../node_modules/left-pad/index.js": {} },
        }),
      ).toThrow("left-pad");
      expect(() => refuseDependencies({ inputs: { "src/index.ts": {} } })).toThrow(DRIVER_PACKAGE);
      // Held out of order, the packages outside the driver are named in UTF-16 code unit order: "@" and capitals
      // before lower case and "\u00e9" after "z", where a locale-aware order would not.
      const extra = ["zod", "\u00e9lan", "JSONStream", "@scope/kit"].map(
        (name) => `../../node_modules/${name}/index.js`,
      );
      expect(() =>
        refuseDependencies({ inputs: Object.fromEntries(["src/index.ts", ...extra].map((input) => [input, {}])) }),
      ).toThrow("The bundle would carry @scope/kit, JSONStream, zod, \u00e9lan, outside the driver");
    },
    BUILD_BOUND_MS,
  );

  test(
    "THIRD_PARTY_NOTICES.txt names the package and the SDK as LibreDB's, and the driver with its version, licence and licence text",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-libredb\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).toContain("@libredb/libredb@0.2.2 (MIT)");
      expect(notices).toContain("\nLICENSE:\n");
    },
    BUILD_BOUND_MS,
  );

  test(
    "a node child imports the built entry and opens, writes and reads a temporary store through the record",
    () => {
      const node = Bun.which("node");
      if (node === null) throw new Error("node is not on PATH: production runs the package under Node.js");
      const program = path.join(scratch, "program.mjs");
      writeFileSync(
        program,
        `
import { pathToFileURL } from "node:url";
const [, , entry, file] = process.argv;
// A URL, not the path: on Windows an absolute path is not an import specifier.
const { default: record } = await import(pathToFileURL(entry).href);
const context = () => ({ deadline: Date.now() + 30000, signal: AbortSignal.timeout(30000), env: { get: () => undefined } });
const policy = { readOnly: false, sendsStatements: true, allowExternalFileAccess: true, refuseWrites: false, managed: false, literalSeedFile: false };
const { handle } = await record.impl.open({
  ...context(), engine: "libredb", connectionId: "node-runtime", connection: { database: file }, admittedFile: file,
  egress: { blocksPrivateHosts: false, source: "default" }, trust: { certificates: [] }, policy,
});
const run = async (statement) => {
  const answer = await record.impl.console.execute(handle, { statement, page: { unlimited: true } }, context());
  const [result] = answer.results;
  const batch = await result.next({ maxRows: 1000, maxBytes: 1000000, measure: () => 1 });
  return batch.rows;
};
await run("put users:1 Ada");
const rows = await run("get users:1");
await record.impl.close(handle, context());
process.stdout.write(JSON.stringify({ runtime: typeof process.versions.bun, rows }) + "\\n");
`,
      );
      const run = Bun.spawnSync(
        [node, program, path.join(scratch, "out", "dist", "index.mjs"), path.join(scratch, "node.libredb")],
        {
          stdout: "pipe",
          stderr: "pipe",
          timeout: 60_000,
        },
      );
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString().trim())).toEqual({ runtime: "undefined", rows: [["users:1", "Ada"]] });
    },
    BUILD_BOUND_MS,
  );

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "libredb-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "libredb-build-unused"), "--minify"],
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
