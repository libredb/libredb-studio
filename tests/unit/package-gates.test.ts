/**
 * Each tool gate sees a workspace package (packages/README.md, "Gates"), and the lint gate holds
 * the one rule that guards an XSS sink.
 *
 * Every case plants one violation in `packages/planted/` of a throwaway root that carries
 * the repository's own configuration file for that gate, and asserts the gate reports it.
 * Each pins a tool behaviour the repository relies on: bun's linker choice for a workspace
 * root, Biome's `files.includes`, the type-aware oxlint configuration's file scope, and knip's
 * reading of the root package.json `workspaces`. A tool upgrade that changes one of them
 * fails here by name, instead of letting a package fall silently out of the gate.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, statSync } from "node:fs";
import path from "node:path";
import { plantedRoot, removePlantedRoot, runTool } from "../helpers/planted-package";

const PLANTED_MANIFEST = `${JSON.stringify(
  { name: "@libredb/planted", version: "0.0.0", private: true, type: "module", exports: { ".": "./src/index.ts" } },
  null,
  2,
)}\n`;

const roots: string[] = [];

function root(options: Parameters<typeof plantedRoot>[0]): string {
  const made = plantedRoot(options);
  roots.push(made);
  return made;
}

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

describe("the gates see a workspace package", () => {
  test("a workspace package installs hoisted under the repository's bunfig.toml", () => {
    // bun picks the isolated linker for a workspace root by default, which puts every
    // package under node_modules/.bun and changes the layout Studio builds and tests with.
    const made = root({
      copy: ["bunfig.toml"],
      workspaces: true,
      files: { "packages/planted/package.json": PLANTED_MANIFEST, "packages/planted/src/index.ts": "" },
      linkNodeModules: false,
    });

    const install = spawnSync(process.execPath, ["install"], { cwd: made, encoding: "utf8", timeout: 25_000 });

    expect(install.error).toBeUndefined();
    expect({ status: install.status, stderr: install.stderr }).toEqual({ status: 0, stderr: expect.any(String) });
    const link = path.join(made, "node_modules/@libredb/planted");
    expect({
      isolatedStore: existsSync(path.join(made, "node_modules/.bun")),
      hoistedLink: existsSync(link) && lstatSync(link).isSymbolicLink(),
    }).toEqual({ isolatedStore: false, hoistedLink: true });
    // The same directory by identity, not by spelling: a temporary directory on Windows can be
    // spelled with an 8.3 short name that realpath keeps on one path and expands through a link.
    const linked = statSync(link, { bigint: true });
    const planted = statSync(path.join(made, "packages/planted"), { bigint: true });
    expect({ dev: linked.dev, ino: linked.ino }).toEqual({ dev: planted.dev, ino: planted.ino });
  }, 30_000);

  test("Biome formats a workspace package's files", () => {
    const made = root({
      copy: ["biome.json"],
      workspaces: true,
      files: {
        "packages/planted/package.json": PLANTED_MANIFEST,
        "packages/planted/src/fmt.ts": "export   const x=1\n",
      },
      linkNodeModules: true,
    });

    const run = runTool(made, "@biomejs/biome/bin/biome", ["format", "."], { timeoutMs: 25_000 });

    expect(run.exitCode).toBe(1);
    expect(run.output).toContain(path.join("packages", "planted", "src", "fmt.ts"));
  }, 30_000);

  test("the type-aware oxlint configuration reports a floating promise in a workspace package", () => {
    const made = root({
      copy: [".oxlintrc.type-aware.json", "tsconfig.json"],
      workspaces: true,
      files: {
        "packages/planted/package.json": PLANTED_MANIFEST,
        "packages/planted/src/float.ts":
          "export async function work(): Promise<number> {\n  return 1;\n}\nexport function caller(): void {\n  work();\n}\n",
      },
      linkNodeModules: true,
    });

    const run = runTool(made, "oxlint/bin/oxlint", ["-c", ".oxlintrc.type-aware.json", "--format", "json"], {
      timeoutMs: 50_000,
    });

    expect(run.exitCode).toBe(1);
    const report: { diagnostics: { code: string; filename: string; labels: { span: { line: number } }[] }[] } =
      JSON.parse(run.stdout);
    expect(
      report.diagnostics.map((diagnostic) => [
        diagnostic.filename.replaceAll("\\", "/"),
        diagnostic.code,
        diagnostic.labels[0].span.line,
      ]),
    ).toEqual([["packages/planted/src/float.ts", "typescript(no-floating-promises)", 5]]);
  }, 60_000);

  test("knip reports an unused file in a workspace package", () => {
    const made = root({
      copy: ["knip.json"],
      workspaces: true,
      files: {
        "packages/planted/package.json": PLANTED_MANIFEST,
        "packages/planted/src/index.ts": "export const planted = 1;\n",
        "packages/planted/src/unused.ts": "export const unusedPlanted = 2;\n",
      },
      linkNodeModules: true,
    });

    const run = runTool(made, "knip/bin/knip.js", ["--include", "files", "--no-progress"], { timeoutMs: 50_000 });

    expect(run.exitCode).toBe(1);
    expect(run.output).toContain("packages/planted/src/unused.ts");
    expect(run.output).not.toContain("packages/planted/src/index.ts");
  }, 60_000);
});

describe("the lint gate", () => {
  test("oxlint refuses dangerouslySetInnerHTML in application code", () => {
    // react/no-danger sits in a category .oxlintrc.json leaves off, so the file names it; without
    // that line a new use of the attribute, an XSS sink, would pass the gate unreported.
    const made = root({
      copy: [".oxlintrc.json"],
      workspaces: false,
      files: {
        "src/components/Planted.tsx":
          "export function Planted({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n",
      },
      linkNodeModules: true,
    });

    const run = runTool(made, "oxlint/bin/oxlint", ["--format", "json"], { timeoutMs: 50_000 });

    expect(run.exitCode).toBe(1);
    const report: { diagnostics: { code: string; severity: string; labels: { span: { line: number } }[] }[] } =
      JSON.parse(run.stdout);
    expect(
      report.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity, diagnostic.labels[0].span.line]),
    ).toEqual([["react(no-danger)", "error", 2]]);
  }, 60_000);
});

describe("the planted-package helper", () => {
  test("a tool run that outlives its timeout fails naming the tool", () => {
    // The planted tool idles 3 s and then exits 0 on its own, so without a bound the run
    // returns after 3 s instead of hanging, and with one it ends at the limit.
    const made = root({
      copy: [],
      workspaces: false,
      files: { "node_modules/planted-idle.js": "setTimeout(() => process.exit(0), 3000);\n" },
      linkNodeModules: false,
    });

    let thrown: unknown;
    try {
      runTool(made, "planted-idle.js", [], { timeoutMs: 500 });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("planted-idle.js did not finish within 500 ms");
    expect(((thrown as Error).cause as NodeJS.ErrnoException).code).toBe("ETIMEDOUT");
  }, 10_000);
});
