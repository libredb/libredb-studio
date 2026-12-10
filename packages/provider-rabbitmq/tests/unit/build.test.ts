/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the AMQP encoder table and the management route table always among its inputs, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does
 * not hold.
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
import { buildPackage, refuseDependencies, requireReadOnlyModules, USAGE } from "../../build-steps.mjs";
import { isSdkInput } from "../../notices.mjs";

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
  scratch = mkdtempSync(path.join(tmpdir(), "rabbitmq-build-"));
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
    "the build writes the entry and the notices and nothing else",
    () => {
      expect(filesUnder(path.join(scratch, "out"))).toEqual(["THIRD_PARTY_NOTICES.txt", "dist/index.mjs"]);
      expect(bundle).not.toContain("createRequire");
      expect(bundle).not.toContain("import.meta.url");
      expect(bundle).not.toContain("typeof require");
      // No module name computed at run time: every require() and import() the bundle calls names a string.
      expect(bundle.match(/\brequire\(\s*[^"'`\s)]/g)).toBeNull();
      expect(bundle.match(/\bimport\(\s*[^"'`\s)]/g)).toBeNull();
      // Every import is one of Node's built-ins: AMQP over node:net and node:tls, HTTP through the SDK's transport.
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      expect(imported).toContain("node:net");
      expect(imported).toContain("node:tls");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the notices name no third-party package",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-rabbitmq\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).not.toContain("-".repeat(80));
    },
    BUILD_BOUND_MS,
  );

  test(
    "a dependency in the metafile fails the build, naming it",
    () => {
      expect(inputs.filter((input) => input.includes("node_modules/") && !isSdkInput(input))).toEqual([]);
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
    "a bundle without the encoder table or the route table fails the build, naming the module",
    () => {
      // The real bundle carries both, which is what the build checked before it wrote.
      expect(inputs).toContain("src/amqp/codec.ts");
      expect(inputs).toContain("src/management/routes.ts");
      expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {}, "src/amqp/codec.ts": {} } })).toThrow(
        "The bundle would not carry src/management/routes.ts, the AMQP encoder table and the management route table that keep every frame and request a read: the entry must reach both.",
      );
      expect(() => requireReadOnlyModules({ inputs: { "src/index.ts": {} } })).toThrow(
        "The bundle would not carry src/amqp/codec.ts and src/management/routes.ts,",
      );
    },
    BUILD_BOUND_MS,
  );

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "rabbitmq-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "rabbitmq-build-unused"), "--minify"],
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
