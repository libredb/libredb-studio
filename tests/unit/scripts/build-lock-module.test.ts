/**
 * The lock command's module (scripts/build-lock-module.mjs): `build:lib` and each image's builder stage build the lock
 * command into one Node.js ES module that imports only `node:` built-ins, bundles acorn alone, carries acorn's license
 * text as its leading comment, names no engine id but those of the generated reserved engines file and runs nothing when
 * it is imported.
 *
 * Each case builds into its own temporary directory with the function the build runs, never into the repository's
 * dist/. The Node.js cases spawn the node on PATH synchronously, with a bounded heap and a timeout, and split its output
 * on CRLF or LF, since a child's stdout ends its lines with CRLF on Windows.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { removeScratch, scratchDirectory, writeArtifact } from "../../helpers/provider-artifacts";
import { moduleSpecifiers } from "../../../scripts/check-lib-load.mjs";
import { namingPattern } from "../../../scripts/isolation-ratchet";
import { buildLockModule } from "../../../scripts/build-lock-module.mjs";
import { USAGE } from "../../../scripts/providers-lock";
import { RESERVED_ENGINES } from "../../../scripts/reserved-engines";

import { shippedEngineIds } from "../../helpers/shipped-engines";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const scratch = scratchDirectory("libredb-build-lock-module-");

/**
 * The engine ids a core file is judged by: every shipped engine's, a provider package's included. The committed engine
 * declarations named them until LibreDB, the last, moved into its provider package (#3182), and none is committed since.
 */
const ENGINE_IDS = [...shippedEngineIds()];

/** The engine ids `text` names by the isolation ratchet's naming rule. */
function namedEngineIds(text: string): string[] {
  return [...new Set([...text.matchAll(namingPattern(ENGINE_IDS))].map((match) => (match[2] ?? match[3]) as string))];
}

let built: { outfile: string; inputs: string[]; imports: string[] };

beforeAll(async () => {
  built = await buildLockModule({ root: REPOSITORY_ROOT, outfile: path.join(scratch, "module", "providers-lock.mjs") });
});

afterAll(() => {
  removeScratch(scratch);
});

/** Runs `source` as an ES module in a Node.js child, with a bounded heap and a timeout; answers how it ended. */
function runNode(source: string): { status: number | null; out: string[]; err: string } {
  const run = spawnSync("node", ["--max-old-space-size=256", "--input-type=module", "-e", source], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (run.error) throw run.error;
  return { status: run.status, out: run.stdout.split(/\r?\n/).filter(Boolean), err: run.stderr };
}

describe("the lock command's module", () => {
  test("the built lock module imports only node: built-ins, bundles acorn alone and names no engine id outside the reserved engines file, and a planted module naming one is named", async () => {
    const text = fs.readFileSync(built.outfile, "utf8");
    const { specifiers, computed } = await moduleSpecifiers(text, "providers-lock.mjs");
    expect(computed).toEqual([]);
    expect([...new Set(specifiers)].sort()).toEqual(["node:crypto", "node:fs", "node:path"]);
    expect(built.imports).toEqual(["node:crypto", "node:fs", "node:path"]);
    const packages = built.inputs.filter((input) => input.includes("node_modules"));
    expect(packages.length).toBeGreaterThan(0);
    expect(packages.filter((input) => !input.startsWith("node_modules/acorn/"))).toEqual([]);
    expect(built.inputs).toContain("scripts/providers-lock.ts");
    expect(text.startsWith("#!")).toBe(false);
    expect(ENGINE_IDS.length).toBeGreaterThan(0);

    // The module carries the reserved engine ids as data, so what its code names is read from the same build with that
    // one file answered without a package.
    expect(built.inputs).toContain(RESERVED_ENGINES);
    expect(namedEngineIds(text).length).toBeGreaterThan(0);
    const code = await buildLockModule({
      root: REPOSITORY_ROOT,
      outfile: path.join(scratch, "code", "providers-lock.mjs"),
      plugins: [
        {
          name: "no-reserved-engines",
          setup: (build) =>
            build.onLoad({ filter: /[\\/]distribution[\\/]reserved-engines\.json$/ }, () => ({
              contents: '{ "packages": {} }',
              loader: "json",
            })),
        },
      ],
    });
    expect(code.inputs).toEqual(built.inputs);
    expect(namedEngineIds(fs.readFileSync(code.outfile, "utf8"))).toEqual([]);

    // Control: the same build of a planted module that names a shipped engine's id names it. The type-id module, which
    // imports the engine catalog, was the control until LibreDB, the last bundled engine, moved into its provider package
    // (#3182): the generated catalog names no engine since.
    const control = await buildLockModule({
      root: REPOSITORY_ROOT,
      outfile: path.join(scratch, "control", "planted.mjs"),
      entry: `export const planted = ${JSON.stringify(ENGINE_IDS[0])};\n`,
    });
    expect(namedEngineIds(fs.readFileSync(control.outfile, "utf8")).length).toBeGreaterThan(0);
  });

  test("the lock module bundles the grant row schema and reader and never the committed register", () => {
    const register = built.inputs.filter((input) => input.startsWith("src/lib/grant-register/"));
    expect(register).toContain("src/lib/grant-register/parse.ts");
    expect(register).toContain("src/lib/grant-register/register.schema.json");
    expect(register).not.toContain("src/lib/grant-register/register.json");
    expect(register).not.toContain("src/lib/grant-register/index.ts");
  });

  test("the built lock module begins with acorn's license text as the installed package states it", () => {
    const acorn = path.join(REPOSITORY_ROOT, "node_modules", "acorn");
    const license = fs.readFileSync(path.join(acorn, "LICENSE"), "utf8");
    const { version, license: spdx } = JSON.parse(fs.readFileSync(path.join(acorn, "package.json"), "utf8"));
    expect(spdx).toBe("MIT");
    expect(license.startsWith("MIT License")).toBe(true);
    const text = fs.readFileSync(built.outfile, "utf8");
    expect(
      text.startsWith(
        `/*\nThis module bundles acorn ${version} (https://github.com/acornjs/acorn), under this license:\n\n${license.trimEnd()}\n*/\n`,
      ),
    ).toBe(true);
  });

  test("the build refuses by name when acorn's license file is missing", async () => {
    const root = path.join(scratch, "no-license");
    fs.mkdirSync(root, { recursive: true });
    const outfile = path.join(root, "out.mjs");
    await expect(buildLockModule({ root, outfile })).rejects.toThrow(
      `${path.join(root, "node_modules", "acorn", "LICENSE")} is missing`,
    );
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("the build refuses by name an acorn license text holding the end of a comment", async () => {
    const root = path.join(scratch, "comment-end");
    const acorn = path.join(root, "node_modules", "acorn");
    fs.mkdirSync(acorn, { recursive: true });
    fs.copyFileSync(
      path.join(REPOSITORY_ROOT, "node_modules", "acorn", "package.json"),
      path.join(acorn, "package.json"),
    );
    fs.writeFileSync(path.join(acorn, "LICENSE"), "MIT License\n\nA line that ends a comment */ early.\n");
    const outfile = path.join(root, "out.mjs");
    await expect(buildLockModule({ root, outfile })).rejects.toThrow(
      `${path.join(acorn, "LICENSE")} holds "*/", so it cannot be written inside a comment.`,
    );
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("the build names a scoped package it refuses whole, scope and name", async () => {
    const root = path.join(scratch, "scoped");
    const acorn = path.join(root, "node_modules", "acorn");
    fs.mkdirSync(acorn, { recursive: true });
    for (const file of ["package.json", "LICENSE"]) {
      fs.copyFileSync(path.join(REPOSITORY_ROOT, "node_modules", "acorn", file), path.join(acorn, file));
    }
    const scoped = path.join(root, "node_modules", "@acme", "probe");
    fs.mkdirSync(scoped, { recursive: true });
    fs.writeFileSync(
      path.join(scoped, "package.json"),
      JSON.stringify({ name: "@acme/probe", version: "1.0.0", type: "module", main: "index.js" }),
    );
    fs.writeFileSync(path.join(scoped, "index.js"), "export const probe = 1;\n");
    const outfile = path.join(root, "out.mjs");
    await expect(buildLockModule({ root, outfile, entry: 'export { probe } from "@acme/probe";\n' })).rejects.toThrow(
      "it bundles the package @acme/probe, and the lock module may bundle acorn alone",
    );
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("the build refuses a package other than acorn by name", async () => {
    const outfile = path.join(scratch, "refused", "yaml.mjs");
    await expect(
      buildLockModule({ root: REPOSITORY_ROOT, outfile, entry: 'import { parse } from "yaml";\nexport { parse };\n' }),
    ).rejects.toThrow("it bundles the package yaml, and the lock module may bundle acorn alone");
    await expect(
      buildLockModule({ root: REPOSITORY_ROOT, outfile, entry: 'import fs from "fs";\nexport { fs };\n' }),
    ).rejects.toThrow("it imports fs, and the lock module may import node: built-ins alone");
    expect(fs.existsSync(outfile)).toBe(false);
  });

  test("importing the built module under Node.js runs nothing, and its main writes the bytes bun run providers:lock writes", () => {
    const url = pathToFileURL(built.outfile).href;
    const imported = runNode(
      `const lock = await import(${JSON.stringify(url)}); console.log(JSON.stringify(Object.keys(lock).sort()));`,
    );
    expect(imported).toEqual({ status: 0, out: ['["USAGE","main"]'], err: "" });
    const usage = runNode(
      `const { USAGE } = await import(${JSON.stringify(url)}); console.log(JSON.stringify(USAGE));`,
    );
    expect(usage.out).toEqual([JSON.stringify(USAGE)]);

    const providers = path.join(scratch, "providers");
    writeArtifact(providers, {
      name: "acme-probe",
      version: "1.0.0",
      engines: ["acmeprobe"],
      files: { "dist/index.mjs": 'import "node:fs";\nimport "./other.mjs";\nexport default {};\n' },
    });
    writeArtifact(providers, { name: "@acme/scoped", version: "2.0.0", engines: ["acmescoped"] });
    const lockFile = path.join(fs.realpathSync.native(providers), LOCK_FILE_NAME);

    const node = runNode(
      `const { main } = await import(${JSON.stringify(url)}); process.exitCode = main(["--dir", ${JSON.stringify(providers)}]);`,
    );
    expect([node.status, node.out[0], node.err]).toEqual([0, `Wrote ${lockFile}`, ""]);
    const nodeBytes = fs.readFileSync(lockFile);
    fs.rmSync(lockFile);

    const bun = spawnSync(process.execPath, ["scripts/providers-lock.ts", "--dir", providers], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    assertOwnExit(bun, "providers-lock.ts");
    expect([bun.status, bun.stderr]).toEqual([0, ""]);
    expect(fs.readFileSync(lockFile).equals(nodeBytes)).toBe(true);
  }, 60_000);

  test("the built module refuses a package that names a runtime load under Node.js", () => {
    const providers = path.join(scratch, "refused-providers");
    writeArtifact(providers, { name: "acme-probe", version: "1.0.0", engines: ["acmeprobe"] });
    writeArtifact(providers, {
      name: "acme-create",
      version: "1.0.0",
      engines: ["acmecreate"],
      files: {
        "dist/index.mjs":
          'import { createRequire } from "node:module";\nexport default createRequire(import.meta.url);\n',
      },
    });
    const refusals = [
      "providers:lock: acme-create 1.0.0: dist/index.mjs line 1 names createRequire",
      "providers:lock: acme-create 1.0.0: dist/index.mjs line 2 names createRequire",
      "providers:lock wrote nothing",
    ];
    const lockFile = path.join(providers, LOCK_FILE_NAME);

    const url = pathToFileURL(built.outfile).href;
    const node = runNode(
      `const { main } = await import(${JSON.stringify(url)}); process.exitCode = main(["--dir", ${JSON.stringify(providers)}]);`,
    );
    expect([node.status, node.out, node.err.split(/\r?\n/).filter(Boolean)]).toEqual([1, [], refusals]);
    expect(fs.existsSync(lockFile)).toBe(false);

    const bun = spawnSync(process.execPath, ["scripts/providers-lock.ts", "--dir", providers], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    assertOwnExit(bun, "providers-lock.ts");
    expect([bun.status, bun.stdout, bun.stderr.split(/\r?\n/).filter(Boolean)]).toEqual([1, "", refusals]);
    expect(fs.existsSync(lockFile)).toBe(false);
  }, 60_000);

  test("build:lib writes the lock module after tsup, the declarations and the theme copy, then the installer's two modules", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"));
    // The library's stage step runs before tsup, and its place step last (scripts/library-providers.ts). The installer
    // runs its child admission from beside itself, so the package carries both (scripts/build-install-module.mjs).
    expect(manifest.scripts["build:lib"].split(" && ")).toEqual([
      "bun scripts/library-providers.ts stage",
      "tsup",
      "bun scripts/build-lib-declarations.ts",
      "node scripts/copy-theme.mjs",
      "node scripts/build-lock-module.mjs",
      "node scripts/build-admit-module.mjs",
      "node scripts/build-install-module.mjs",
      "bun scripts/library-providers.ts place",
    ]);
  });
});
