/**
 * The YAML parser entry Studio has reviewed (scripts/generate-yaml-entry.mjs): the committed entry and its declaration
 * are what a fresh generation from the installed package writes, the entry imports nothing and names no `process`,
 * its banner states the package, the version bun.lock resolves and the package's licence text, and the generator
 * refuses a bundle that reads the environment or imports a built-in.
 *
 * A `yaml` upgrade fails the first test until `bun run yaml:entry:generate` is run: that is the pin.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DECLARATION_FILE,
  ENTRY_FILE,
  lockedVersion,
  refusals,
  renderEntry,
} from "../../scripts/generate-yaml-entry.mjs";

const ROOT = resolve(import.meta.dir, "..", "..");
const committed = (file: string): string => readFileSync(join(ROOT, file), "utf8");

/** The error `run` rejects with; a run that resolves fails the test. */
async function rejectionOf(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (err) {
    if (err instanceof Error) return err;
    throw err;
  }
  throw new Error("expected a rejection, and the run resolved");
}

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function plantedModule(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "yaml-entry-"));
  scratch.push(dir);
  const file = join(dir, "planted.mjs");
  writeFileSync(file, text);
  return file;
}

describe("the generated YAML parser entry", () => {
  test(`${ENTRY_FILE} and ${DECLARATION_FILE} match a fresh generation`, async () => {
    const { entry, declaration } = await renderEntry();
    expect(committed(ENTRY_FILE) === entry).toBe(true);
    expect(committed(DECLARATION_FILE)).toBe(declaration);
  }, 30_000);

  // The generator is run from a directory other than the repository root: its output must not depend on the cwd.
  test("a check run from another working directory finds the committed files up to date", () => {
    const cwd = mkdtempSync(join(tmpdir(), "yaml-entry-cwd-"));
    scratch.push(cwd);
    const run = Bun.spawnSync([process.execPath, join(ROOT, "scripts", "generate-yaml-entry.mjs"), "--check"], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    expect({ exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
  }, 90_000);

  test("the entry imports nothing and names no process", () => {
    const text = committed(ENTRY_FILE);
    expect(text.match(/^\s*import[\s{*]/gm)).toBeNull();
    expect(text.match(/\bimport\s*\(/g)).toBeNull();
    expect(text.includes("require(")).toBe(false);
    expect(text.match(/\bprocess\b/g)).toBeNull();
    expect(text.match(/["'`]node:/g)).toBeNull();
  });

  test("the banner states the installed package's name, the version bun.lock resolves, its licence and the licence text", () => {
    const manifest = JSON.parse(committed("node_modules/yaml/package.json")) as { version: string; license: string };
    const version = lockedVersion(committed("bun.lock"));
    expect(manifest.version).toBe(version);
    const banner = committed(ENTRY_FILE).slice(0, committed(ENTRY_FILE).indexOf("*/"));
    expect(banner.startsWith("/*!\n")).toBe(true);
    expect(banner).toContain(`yaml ${version}, licence ${manifest.license}:`);
    expect(manifest.license).toBe("ISC");
    const unwrapped = banner
      .split("\n")
      .map((line) => line.replace(/^ \* ?/, ""))
      .join("\n");
    expect(unwrapped).toContain(committed("node_modules/yaml/LICENSE").trimEnd());
  });
});

describe("the generator's refusals", () => {
  test("refuses a bundle that reads process", async () => {
    const entryPoint = plantedModule("export const home = process.env.HOME;\n");
    const error = await rejectionOf(() => renderEntry({ entryPoint }));
    expect(error.message).toBe(
      "the bundle is not an entry that reads no environment and imports nothing: its text names process",
    );
  });

  test("refuses a bundle that imports a built-in", async () => {
    const entryPoint = plantedModule('import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n');
    const error = await rejectionOf(() => renderEntry({ entryPoint }));
    expect(error.message).toBe(
      "the bundle is not an entry that reads no environment and imports nothing: it imports node:fs (import-statement); its text quotes a node: specifier",
    );
  });

  test("names every reason a text and its imports give", () => {
    expect(refusals("const a = 1;", [])).toEqual([]);
    expect(refusals('const p = process; require("x"); "node:os"', [{ path: "zod", kind: "dynamic-import" }])).toEqual([
      "it imports zod (dynamic-import)",
      "its text names process",
      "its text calls require(",
      "its text quotes a node: specifier",
    ]);
  });

  test("reads the version bun.lock resolves for yaml, and refuses a lockfile that resolves none", () => {
    expect(lockedVersion('    "yaml": ["yaml@2.9.1", "", {}],\n')).toBe("2.9.1");
    expect(() => lockedVersion('    "zod": ["zod@4.0.0", "", {}],\n')).toThrow("bun.lock resolves no version of yaml");
  });
});
