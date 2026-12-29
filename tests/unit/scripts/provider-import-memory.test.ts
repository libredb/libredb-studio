/**
 * Unit tests for scripts/provider-import-memory.mjs, the report of what importing each bundled provider package's entry
 * adds to a Node process, and for the engine-payload job's use of it.
 *
 * Each case writes a providers directory of its own (a providers lock and one package directory per entry, at
 * `<name>/<version>/`) into a temporary directory and spawns the node on PATH over it, under `--max-old-space-size` and
 * a spawn timeout, since the script runs each planted entry's top level and a regression there must fail within
 * seconds, never grow inside the test process. The script reaches each entry through `pathToFileURL`, and the output is
 * split on `\r?\n`, so Linux, macOS and Windows reach the same step.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { assertOwnExit } from "../../helpers/spawn-outcome";

const ROOT = join(import.meta.dir, "../../..");
const SCRIPT = join(ROOT, "scripts/provider-import-memory.mjs");
const HEADER = "package\tversion\trss KiB\theap KiB\texternal KiB";
const roots: string[] = [];

/** Most tests of this file run the script in a child that may run for 30 s, so the file's bound is above that. */
setDefaultTimeout(60_000);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The node on PATH; no node fails by name. */
function nodeBinary(): string {
  const onPath = Bun.which("node");
  if (onPath === null)
    throw new Error("No node on PATH: scripts/provider-import-memory.mjs runs under Node; install Node 24");
  return onPath;
}

interface Planted {
  readonly name: string;
  readonly version: string;
  /** The entry module's source, written at `dist/index.js` of the package. */
  readonly source: string;
}

/** A providers directory holding a lock of `packages`, in the order given, and each package's entry; null writes no lock. */
function providersDirectory(packages: readonly Planted[] | null): string {
  const root = mkdtempSync(join(tmpdir(), "provider-import-memory-"));
  roots.push(root);
  if (packages === null) return root;
  for (const planted of packages) {
    const directory = join(root, ...planted.name.split("/"), planted.version);
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ name: planted.name, version: planted.version, type: "module" }),
    );
    writeFileSync(join(directory, "dist/index.js"), planted.source);
  }
  const entries = packages.map((planted) => ({ name: planted.name, version: planted.version, entry: "dist/index.js" }));
  writeFileSync(join(root, "providers.lock.json"), JSON.stringify({ lockVersion: 2, entries }));
  return root;
}

function run(flags: readonly string[], args: readonly string[]) {
  const child = Bun.spawnSync([nodeBinary(), ...flags, "--max-old-space-size=256", SCRIPT, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  assertOwnExit(child, "provider-import-memory");
  return {
    exitCode: child.exitCode,
    signal: child.signalCode ?? null,
    stdout: child.stdout.toString().split(/\r?\n/),
    stderr: child.stderr.toString(),
  };
}

/** The rows of the report under its header, each split on tabs. */
function rows(stdout: readonly string[]): string[][] {
  const at = stdout.indexOf(HEADER);
  expect(at).toBeGreaterThanOrEqual(0);
  return stdout
    .slice(at + 1)
    .filter((line) => line !== "")
    .map((line) => line.split("\t"));
}

const EMPTY_RECORD = "export default {};\n";
const LARGE_VALUE =
  "export const held = Array.from({ length: 200_000 }, (_, index) => ({ index, text: `value-${index}` }));\nexport default {};\n";

describe("scripts/provider-import-memory.mjs", () => {
  test("reports one row per lock entry, in the lock's order, with the resident, heap and external KiB its import added", () => {
    const directory = providersDirectory([
      { name: "@example/provider-zeta", version: "2.0.0", source: EMPTY_RECORD },
      { name: "@example/provider-alpha", version: "1.0.0", source: EMPTY_RECORD },
    ]);
    const result = run(["--expose-gc"], [directory]);
    expect(result.stderr).not.toContain("FAIL");
    expect(result.signal).toBeNull();
    expect(result.exitCode).toBe(0);
    const table = rows(result.stdout);
    expect(table.map((row) => row.slice(0, 2))).toEqual([
      ["@example/provider-zeta", "2.0.0"],
      ["@example/provider-alpha", "1.0.0"],
      ["total", ""],
      ["before", ""],
      ["after", ""],
    ]);
    for (const row of table) {
      expect(row).toHaveLength(5);
      for (const figure of row.slice(2)) expect(figure).toMatch(/^-?[0-9]+$/);
    }
    for (const column of [2, 3, 4]) {
      expect(Number(table[2][column])).toBe(Number(table[0][column]) + Number(table[1][column]));
    }
  });

  test("an entry that builds a large value at import reports more heap than one that builds none", () => {
    const directory = providersDirectory([
      { name: "@example/provider-large", version: "1.0.0", source: LARGE_VALUE },
      { name: "@example/provider-empty", version: "1.0.0", source: EMPTY_RECORD },
    ]);
    const result = run(["--expose-gc"], [directory]);
    expect(result.exitCode).toBe(0);
    const [large, empty] = rows(result.stdout);
    expect(large[0]).toBe("@example/provider-large");
    expect(empty[0]).toBe("@example/provider-empty");
    expect(Number(large[3]) - Number(empty[3])).toBeGreaterThanOrEqual(2_048);
  });

  test("refuses to run without --expose-gc, naming the flag", () => {
    const directory = providersDirectory([{ name: "@example/provider-alpha", version: "1.0.0", source: EMPTY_RECORD }]);
    const result = run([], [directory]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--expose-gc");
    expect(result.stdout.join("")).toBe("");
  });

  test("refuses a command line without exactly one providers directory, printing the usage", () => {
    for (const args of [[], ["one", "two"]]) {
      const result = run(["--expose-gc"], args);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(
        "Usage: node --expose-gc scripts/provider-import-memory.mjs <providers directory>",
      );
    }
  });

  test("a providers directory without a providers lock fails naming the file", () => {
    const directory = providersDirectory(null);
    const result = run(["--expose-gc"], [directory]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(join(directory, "providers.lock.json"));
  });

  test("an entry whose import throws fails naming the package and its version", () => {
    const directory = providersDirectory([
      { name: "@example/provider-alpha", version: "1.0.0", source: EMPTY_RECORD },
      { name: "@example/provider-broken", version: "3.1.4", source: 'throw new Error("planted at import");\n' },
    ]);
    const result = run(["--expose-gc"], [directory]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("@example/provider-broken 3.1.4");
    expect(result.stderr).toContain("planted at import");
  });
});

describe("the engine-payload job", () => {
  test("the engine-payload job reports the import memory of the payload's bundled providers", () => {
    const workflow = parseYaml(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"));
    const steps = workflow.jobs["engine-payload"].steps as { name?: string; run?: string }[];
    const extract = steps.findIndex((step) => step.name === "Extract the payload for the build output check");
    expect(extract).toBeGreaterThanOrEqual(0);
    const reports = steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => step.run?.includes("scripts/provider-import-memory.mjs"));
    expect(reports).toHaveLength(1);
    expect(reports[0].step.run?.trim()).toBe(
      'node --expose-gc scripts/provider-import-memory.mjs "$RUNNER_TEMP/standalone/providers"',
    );
    // It reads the payload the extract step wrote, and the build output check stays the first step to read it.
    expect(reports[0].index).toBeGreaterThan(extract + 1);
    expect(steps[extract + 1].run).toContain("scripts/check-build-output.ts");
  });
});
