/**
 * The seed config reader parses YAML through src/lib/yaml/parse.ts, the parser entry Studio has reviewed, which reads
 * no environment switch and writes to no stream. This test runs the reader in a child process
 * (tests/fixtures/seed-yaml-output/parse-probe.ts) under an environment that holds nothing but PATH, HOME, SystemRoot
 * where the platform sets it, and the case: no switch, each environment switch the installed parser package reads
 * alone, and all of them together. In every case the child must write nothing to stdout or stderr, a valid text must
 * answer the value it was given (the control that the parse answers as before) and a refused text must be refused as
 * unparseable.
 *
 * The switches are read at run time from the installed package's Node entry (every `env.<NAME>` read in its
 * `dist/**\/*.js`, its command line files aside), so a switch a later version adds is covered and no name is written
 * here. The test fails with its reason when it finds none, since then it would prove nothing.
 *
 * Platforms: the assertions are on empty output, so line endings do not matter; the child is the test's own runtime
 * (process.execPath) and is run synchronously with a timeout.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..", "..");
const PROBE = join(ROOT, "tests", "fixtures", "seed-yaml-output", "parse-probe.ts");

/** Every environment name the installed package's Node entry reads, in sorted order. */
function switchesOfInstalledParser(): string[] {
  const dist = join(dirname(createRequire(join(ROOT, "package.json")).resolve("yaml/package.json")), "dist");
  const names = new Set<string>();
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.name.endsWith(".js") && !entry.name.startsWith("cli")) {
        for (const match of readFileSync(file, "utf8").matchAll(/\benv\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
          names.add(match[1] as string);
        }
      }
    }
  };
  visit(dist);
  return [...names].sort();
}

const SWITCHES = switchesOfInstalledParser();

function baseEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "SystemRoot"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function runProbe(kind: string, value: string, set: readonly string[]) {
  const env = baseEnvironment();
  for (const name of set) env[name] = "1";
  const run = Bun.spawnSync([process.execPath, PROBE, kind, value], {
    cwd: ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  return { exitCode: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

const CASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["no switch set", []],
  ...SWITCHES.map((name, index) => [`switch ${index + 1} of ${SWITCHES.length} set alone`, [name]] as const),
  ["every switch set", SWITCHES],
];

describe("a seed YAML parse writes nothing to stdout or stderr under any environment switch its parser package reads", () => {
  test("the installed parser package's Node entry reads at least one environment switch, so the cases below test one", () => {
    expect(SWITCHES.length).toBeGreaterThan(0);
  });

  for (const [title, set] of CASES) {
    test(`${title}: a valid text answers its value, a refused text is refused, and nothing is written`, () => {
      const value = randomUUID();
      expect(runProbe("valid", value, set)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(runProbe("warning", value, set)).toEqual({ exitCode: 3, stdout: "", stderr: "" });
      expect(runProbe("unterminated", value, set)).toEqual({ exitCode: 3, stdout: "", stderr: "" });
    }, 120_000);
  }
});
