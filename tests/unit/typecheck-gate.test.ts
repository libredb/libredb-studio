/**
 * The typecheck gate refuses a type error and leaves no build-info file behind.
 *
 * Each case runs the checker step of package.json's own `typecheck` script, with the Bun that runs this test, in a
 * throwaway root that carries the repository's tsconfig.json, so a change to the script or a Bun upgrade that stops
 * reporting an error, or starts writing `tsconfig.bun-check.tsbuildinfo` (tsconfig.json sets `incremental`), fails here
 * by name.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../helpers/planted-package";

const roots: string[] = [];

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

const TYPECHECK = (
  JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }
).scripts.typecheck;

/** The script's steps: the Bun version check (scripts/check-bun-version.ts), then the checker. */
const STEPS = TYPECHECK.split(" && ");
const CHECKER = STEPS.at(-1) as string;

/**
 * Runs the typecheck script in the root with this process's Bun, bounded by `timeoutMs` because a blocking spawn
 * cannot be pre-empted by bun's own per-test timeout; a run that outlives the bound throws.
 */
function runTypecheck(root: string, timeoutMs: number): { exitCode: number | null; output: string } {
  const [command, ...args] = CHECKER.split(" ");
  expect(command).toBe("bun");
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", timeout: timeoutMs });
  if (result.error) {
    if ((result.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      throw new Error(`${CHECKER} did not finish within ${timeoutMs} ms`, { cause: result.error });
    }
    throw result.error;
  }
  return { exitCode: result.status, output: `${result.stdout}${result.stderr}` };
}

function rootWith(source: string): string {
  const made = plantedRoot({ copy: ["tsconfig.json"], files: { "src/planted.ts": source }, linkNodeModules: true });
  roots.push(made);
  return made;
}

describe("the typecheck gate", () => {
  test("holds the running Bun to the pin before it checks", () => {
    expect(STEPS).toEqual(["bun scripts/check-bun-version.ts", CHECKER]);
  });

  test("refuses a type error and writes no build-info file", () => {
    const made = rootWith('export const n: number = "text";\n');

    const run = runTypecheck(made, 50_000);

    expect(run.exitCode).toBe(1);
    expect(run.output).toContain("TS2322");
    expect(readdirSync(made).filter((entry) => entry.endsWith(".tsbuildinfo"))).toEqual([]);
  }, 60_000);

  test("passes a clean tree and writes no build-info file", () => {
    const made = rootWith("export const n: number = 1;\n");

    const run = runTypecheck(made, 50_000);

    // The whole run is compared so that a failure prints what the checker reported.
    expect(run).toEqual({ exitCode: 0, output: expect.any(String) });
    expect(readdirSync(made).filter((entry) => entry.endsWith(".tsbuildinfo"))).toEqual([]);
  }, 60_000);
});
