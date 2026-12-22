/**
 * The child admission's module (scripts/build-admit-module.mjs): the child admission (scripts/providers-admit.ts) built
 * into one Node.js ES module that imports only `node:` built-ins, bundles only the packages its allowlist names, carries
 * each bundled third-party package's license text in its leading comment, and, run under Node.js, admits a bundled and an
 * operator providers directory and writes the result file with the exit code the command states.
 *
 * Each case builds into its own temporary directory with the function the build runs, never into the repository's
 * dist/. The Node.js cases spawn the node on PATH synchronously, with a bounded heap and a timeout, as the lock module's
 * test does (tests/unit/scripts/build-lock-module.test.ts): the module is a program whose exit code is its answer, so
 * it is spawned itself rather than through a case function (tests/helpers/bounded-node-child.ts).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { computedImportFailures, moduleSpecifiers } from "../../../scripts/check-lib-load.mjs";
import { ADMIT_BUNDLED_PACKAGES, ADMIT_MODULE_FILE, buildAdmitModule } from "../../../scripts/build-admit-module.mjs";
import { USAGE } from "../../../scripts/providers-admit";
import { main as lockMain } from "../../../scripts/providers-lock";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const scratch = fs.realpathSync.native(scratchDirectory("libredb-build-admit-module-"));
let counter = 0;

let built: { outfile: string; inputs: string[]; imports: string[]; packages: string[] };

beforeAll(async () => {
  built = await buildAdmitModule({
    root: REPOSITORY_ROOT,
    outfile: path.join(scratch, "module", "providers-admit.mjs"),
  });
});

afterAll(() => {
  removeScratch(scratch);
});

/** A providers directory holding `packages` at 1.0.0, locked by the lock command. */
function directory(label: string, packages: readonly (SessionPackage & { extra?: Record<string, string> })[]): string {
  counter += 1;
  const providers = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(providers);
  for (const pkg of packages) {
    const files = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles(pkg),
      ...pkg.extra,
    };
    for (const [file, text] of Object.entries(files)) {
      const into = path.join(providers, ...pkg.name.split("/"), "1.0.0", ...file.split("/"));
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.writeFileSync(into, text);
    }
  }
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(lockMain(["--dir", providers])).toBe(0);
  } finally {
    log.mockRestore();
  }
  return providers;
}

/** Runs the built module under Node.js with `args`, a bounded heap and a timeout; answers how it ended. */
function runModule(args: readonly string[]): { status: number | null; err: string } {
  const run = spawnSync("node", ["--max-old-space-size=256", built.outfile, ...args], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (run.error) throw run.error;
  return { status: run.status, err: run.stderr };
}

/** A path for a new result file under the scratch root. */
function resultPath(): string {
  counter += 1;
  return path.join(scratch, `result-${counter}.json`);
}

/** A root holding only `node_modules/<name>/` with `files`, for a build of a planted entry. */
function plantedRoot(label: string, name: string, files: Record<string, string>): string {
  const root = path.join(scratch, label);
  const into = path.join(root, "node_modules", ...name.split("/"));
  fs.mkdirSync(into, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(into, file), text);
  return root;
}

describe("the child admission's module", () => {
  test("the built module imports only node: built-ins, bundles only its allowlist's packages and holds the child admission", async () => {
    const text = fs.readFileSync(built.outfile, "utf8");
    const { specifiers, computed } = await moduleSpecifiers(text, ADMIT_MODULE_FILE);
    // The loader imports a package's entry by its file URL, a computed specifier, the one lib:load names.
    expect(computed).toHaveLength(1);
    expect(computedImportFailures(ADMIT_MODULE_FILE, computed)).toEqual([]);
    expect(specifiers.every((specifier) => specifier.startsWith("node:"))).toBe(true);
    expect(built.imports.every((specifier) => specifier.startsWith("node:"))).toBe(true);
    expect(built.packages.length).toBeGreaterThan(0);
    expect(built.packages.filter((name) => !ADMIT_BUNDLED_PACKAGES.includes(name))).toEqual([]);
    expect(built.inputs).toContain("scripts/providers-admit.ts");
    expect(built.inputs).toContain("src/lib/provider-host/boot.ts");
    expect(text.startsWith("#!")).toBe(false);
  });

  test("the built module begins with each bundled third-party package's license text, as the installed package states it", () => {
    const text = fs.readFileSync(built.outfile, "utf8");
    const comment = text.slice(0, text.indexOf("*/") + 2);
    for (const name of built.packages.filter((pkg) => pkg !== "@libredb/provider-loader")) {
      const directory = path.join(REPOSITORY_ROOT, "node_modules", ...name.split("/"));
      const license = fs.readdirSync(directory).find((file) => /^licen[cs]e(\.(md|txt))?$/i.test(file));
      if (license === undefined) throw new Error(`${name} holds no license file`);
      const { version } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      expect([
        name,
        comment.includes(
          `${name} ${version}:\n\n${fs.readFileSync(path.join(directory, license), "utf8").trimEnd()}\n`,
        ),
      ]).toEqual([name, true]);
    }
    // Studio's own loader package carries no notice of its own: it is Studio's code under Studio's license.
    expect(comment.includes("@libredb/provider-loader")).toBe(false);
  });

  test("the build refuses a package outside its allowlist and an import that is not a node: built-in by name, and writes nothing", async () => {
    const outfile = path.join(scratch, "refused", "yaml.mjs");
    await expect(
      buildAdmitModule({ root: REPOSITORY_ROOT, outfile, entry: 'import { parse } from "yaml";\nexport { parse };\n' }),
    ).rejects.toThrow("it bundles the package yaml, which the child admission's allowlist does not name");
    await expect(
      buildAdmitModule({ root: REPOSITORY_ROOT, outfile, entry: 'import fs from "fs";\nexport { fs };\n' }),
    ).rejects.toThrow("it imports fs, and the child admission's module may import node: built-ins alone");
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("the build refuses by name a bundled package without a license file, or one whose text ends a comment", async () => {
    const entry = 'import equal from "fast-deep-equal";\nexport { equal };\n';
    const source = "module.exports = function equal(a, b) { return a === b; };\n";
    const manifest = JSON.stringify({ name: "fast-deep-equal", version: "3.1.3", main: "index.js" });
    const bare = plantedRoot("no-license", "fast-deep-equal", { "package.json": manifest, "index.js": source });
    const outfile = path.join(scratch, "licenses", "out.mjs");
    await expect(buildAdmitModule({ root: bare, outfile, entry })).rejects.toThrow(
      `${path.join(bare, "node_modules", "fast-deep-equal")} holds no license file`,
    );
    const ending = plantedRoot("comment-end", "fast-deep-equal", {
      "package.json": manifest,
      "index.js": source,
      LICENSE: "MIT License\n\nA line that ends a comment */ early.\n",
    });
    await expect(buildAdmitModule({ root: ending, outfile, entry })).rejects.toThrow(
      `${path.join(ending, "node_modules", "fast-deep-equal", "LICENSE")} holds "*/", so it cannot be written inside a comment.`,
    );
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("run under Node.js, the module admits two directories with exit 0, refuses an operator package with exit 3, and prints the usage with exit 2", () => {
    const bundled = directory("bundled", [{ name: "@libredb/provider-node-shipped", engine: "acmenodeshipped" }]);
    const operator = directory("operator", [
      { name: "@libredb/provider-node-own", engine: "acmenodeown" },
      { name: "@libredb/provider-node-typed", engine: "acmenodetyped", extra: { "dist/types.d.ts": "export {};\n" } },
    ]);
    const admitted = directory("admitted", [{ name: "@libredb/provider-node-other", engine: "acmenodeother" }]);

    const first = resultPath();
    expect(runModule(["--bundled", bundled, "--operator", admitted, "--result", first]).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(first, "utf8"))).toEqual({
      schema: "libredb.provider-admission/1",
      admitted: true,
      lock: null,
      refusals: [],
    });

    const second = resultPath();
    expect(runModule(["--bundled", bundled, "--operator", operator, "--result", second]).status).toBe(3);
    expect(JSON.parse(fs.readFileSync(second, "utf8")).refusals).toEqual([
      {
        directory: "operator",
        name: "@libredb/provider-node-typed",
        version: "1.0.0",
        code: "PROVIDER_MODULE_FORMAT",
        rule: "typescript-module",
      },
    ]);

    const third = resultPath();
    expect(runModule(["--bundled", bundled, "--result", third])).toEqual({ status: 2, err: `${USAGE}\n` });
    expect(fs.existsSync(third)).toBe(false);
  }, 60_000);
});
