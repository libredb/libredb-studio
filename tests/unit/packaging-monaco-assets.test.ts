/**
 * Unit test for the Monaco asset wiring (issue #247). Self-hosting only holds if
 * EVERY path that builds the app stages `public/monaco/vs` first: the package.json
 * scripts (dev, build - the latter also feeds the standalone payload and therefore the
 * tarballs, .deb/.rpm, snap, AppImage and Flatpak) and the Dockerfile, which calls
 * `next build` directly and so does not inherit the package.json script.
 *
 * Asserted as text because a real build in a unit test is not viable; the runtime proof
 * is e2e/offline-editor.spec.ts.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { plantedRoot, removePlantedRoot } from "../helpers/planted-package";

const ROOT = join(import.meta.dir, "..", "..");
const STAGE_STEP = "scripts/copy-monaco.mjs";

function readRepoFile(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

describe("Monaco asset staging wiring", () => {
  const pkg = JSON.parse(readRepoFile("package.json")) as { scripts: Record<string, string> };

  test.each(["dev", "build"])("the %s script stages Monaco before Next runs", (scriptName) => {
    const script = pkg.scripts[scriptName];

    expect(script).toContain(STAGE_STEP);
    expect(script.indexOf(STAGE_STEP)).toBeLessThan(script.indexOf("next"));
  });

  test("the Dockerfile stages Monaco before its direct next build", () => {
    const dockerfile = readRepoFile("Dockerfile");

    expect(dockerfile).toContain(STAGE_STEP);
    expect(dockerfile.indexOf(STAGE_STEP)).toBeLessThan(dockerfile.indexOf("next build"));
  });

  test("the staged copy is generated, not committed", () => {
    expect(readRepoFile(".gitignore")).toMatch(/^\/?public\/monaco\/?$/m);
  });

  // 16 MB of minified vendor JS lands in the working tree once anything has built.
  // It is vendor code, not ours to lint, and it only appears *after* a build, which is easy to
  // miss locally.
  test(".oxlintrc.json excludes the staged assets from linting", () => {
    expect(readRepoFile(".oxlintrc.json")).toContain("public/monaco/**");
  });

  test("the formatter only scans first-party trees, never public/", () => {
    // A root with the repository's bunfig.toml and no .gitignore line for the staged copy, so only the formatter's
    // own scope keeps the vendor file out; the file under src/ shows the run lists what it formats. `--no-config`, as
    // the format scripts pass, keeps a Prettier configuration above the system's temporary directory out of the run.
    const root = plantedRoot({
      copy: ["bunfig.toml"],
      files: { "public/monaco/vs/loader.js": "var a = 1\n", "src/a.ts": "export const a = 1;\n" },
      linkNodeModules: false,
    });
    try {
      const run = spawnSync(process.execPath, ["fmt", "--no-script", "--no-config", "--list-files"], {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000,
      });
      if (run.error) throw run.error;

      expect(run.status).toBe(0);
      // bun fmt may print a Windows path with backslashes; the listing is compared with `/` as the separator.
      expect(run.stdout.replaceAll("\\", "/")).toBe("src/a.ts\n");
    } finally {
      removePlantedRoot(root);
    }
  }, 60_000);
});
