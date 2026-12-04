/**
 * The package's build, `node build.mjs`: one ES module holding the package and the SDK and nothing from under
 * `node_modules`, the request table and the transport always among its inputs, which the pack step, the lock and
 * admission take with no exception to the rule that an artifact reads no file at run time and loads nothing it does not
 * hold.
 *
 * The build's two metafile checks and the notices are held here on planted metafiles, shaped as esbuild writes its
 * inputs, so a check that stops refusing what it refuses fails a test, and on the real build: the bundle is built once,
 * into a temporary directory, by the same function the CLI runs. The CLI's argument refusals run `node build.mjs`
 * itself in a child, since they end its process. The real build takes a second or two, so each test that waits on it
 * carries an explicit bound.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPackage, refuseDependencies, requireReadOnlyModules, USAGE } from "../../build-steps.mjs";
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
  scratch = mkdtempSync(path.join(tmpdir(), "firestore-build-"));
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

/** A planted metafile's inputs, each with esbuild's empty input record. */
function planted(...inputs: string[]): { inputs: Record<string, object> } {
  return { inputs: Object.fromEntries(inputs.map((input) => [input, {}])) };
}

/** The inputs every bundle of the package carries, the SDK's text transport among them, as the workspace links it. */
const BUNDLE = ["src/index.ts", "src/requests.ts", "src/transport.ts", "../provider-sdk/src/net/text-transport.ts"];

describe("the build's checks", () => {
  test("a bundle carrying a dependency other than the SDK fails the build, naming it", () => {
    expect(() => refuseDependencies(planted(...BUNDLE))).not.toThrow();
    // The SDK reached through an installed copy is the SDK still.
    expect(() =>
      refuseDependencies(planted(...BUNDLE, "../../node_modules/@libredb/provider-sdk/src/calls/index.ts")),
    ).not.toThrow();
    // jose, which Studio's own Google sign-in signs with, is a dependency like any other.
    expect(() => refuseDependencies(planted(...BUNDLE, "../../node_modules/jose/dist/webapi/index.js"))).toThrow(
      "The bundle would carry a dependency, which this package has none of: ../../node_modules/jose/dist/webapi/index.js. A dependency is a reviewed change to build-steps.mjs and notices.mjs.",
    );
    // A scoped package is named by its own path, as is every one of several.
    expect(() =>
      refuseDependencies(
        planted(...BUNDLE, "../../node_modules/@scope/codec/index.js", "../../node_modules/undici/index.js"),
      ),
    ).toThrow(
      "which this package has none of: ../../node_modules/@scope/codec/index.js, ../../node_modules/undici/index.js.",
    );
  });

  test("a bundle without the request table or the transport fails the build, naming the module", () => {
    expect(() => requireReadOnlyModules(planted(...BUNDLE))).not.toThrow();
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/requests.ts"))).toThrow(
      "The bundle would not carry src/transport.ts, the request table and the transport that keep every request a read: the entry must reach both.",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts", "src/transport.ts"))).toThrow(
      "The bundle would not carry src/requests.ts, the request table and the transport",
    );
    expect(() => requireReadOnlyModules(planted("src/index.ts"))).toThrow(
      "The bundle would not carry src/requests.ts and src/transport.ts,",
    );
  });

  test("the notices name no package", () => {
    const notices = renderNotices(planted(...BUNDLE), PACKAGE, {
      name: "@libredb/provider-firestore",
      license: "MIT",
    });
    expect(notices).toStartWith("Third-party notices for @libredb/provider-firestore\n");
    expect(notices).toContain(
      "The code of @libredb/provider-firestore and of @libredb/provider-sdk, which its bundle includes, is LibreDB's, under the MIT licence.",
    );
    // No entry follows the header: the SDK is LibreDB's own, and the bundle carries no other package.
    expect(notices).not.toContain("-".repeat(80));
  });

  test.each([
    ["no argument", []],
    ["a relative --outdir", ["--outdir", "out"]],
    ["a relative --metafile", ["--outdir", path.join(tmpdir(), "firestore-build-unused"), "--metafile", "meta.json"]],
    [
      "an argument outside --outdir and --metafile",
      ["--outdir", path.join(tmpdir(), "firestore-build-unused"), "--minify"],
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

describe("the real build", () => {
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
      // Every import is one of Node's built-ins: the REST API through the SDK's text transport over node:http and
      // node:https, and the service-account assertion signed with node:crypto.
      expect(imported.length).toBeGreaterThan(0);
      expect(imported.filter((name) => !BUILTINS.has(name.replace(/^node:/, "")))).toEqual([]);
      expect(imported).toContain("node:http");
      expect(imported).toContain("node:https");
      expect(imported).toContain("node:crypto");
    },
    BUILD_BOUND_MS,
  );

  test(
    "the notices of the real build name no third-party package",
    () => {
      expect(notices).toStartWith("Third-party notices for @libredb/provider-firestore\n");
      expect(notices).toContain("@libredb/provider-sdk");
      expect(notices).not.toContain("-".repeat(80));
    },
    BUILD_BOUND_MS,
  );

  test(
    "the real bundle carries no dependency, and carries the request table and the transport",
    () => {
      expect(
        inputs.filter((input) => input.includes("node_modules/") && !input.includes("@libredb/provider-sdk")),
      ).toEqual([]);
      // The two checks the build ran before it wrote, over the real metafile.
      expect(inputs).toContain("src/requests.ts");
      expect(inputs).toContain("src/transport.ts");
      expect(inputs).toContain("src/index.ts");
    },
    BUILD_BOUND_MS,
  );
});
