/**
 * Tests for scripts/next-with-seed-assets.mjs, the launcher `bun dev` and `bun start` run the Next.js CLI through.
 *
 * The launcher writes Studio's bundled providers directory for each run, through scripts/bundled-providers.ts, and
 * names it to the server with LIBREDB_BUNDLED_PROVIDERS_DIR (docs/DISTRIBUTION.md, "Bundled providers directory"); a
 * value the caller or a .env file Next.js loads sets is refused by name, which is how the cases below see which .env
 * files the launcher's loader reads. The launcher is
 * outside the line coverage gate, which counts src/ only, so these spawned tests are its proof. Every fixture case runs
 * a copy of the launcher in a checkout-shaped temp directory that holds a copy of this checkout's @next/env, a `next`
 * package whose CLI is a stub that reports what it was given, or obeys its arguments, and a stub bundled step, run by
 * the real `bun` on PATH as the launcher runs it on every platform, that records its arguments and writes a lock; the
 * stub's every mode ends by itself within seconds, so nothing outlives a failing case. The temporary directory is
 * compared by real path, since macOS reaches it through `/var` and Windows may name it by an 8.3 short name.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { type SpawnProbeOptions, spawnProbe, untilPrinted } from "../helpers/launcher-spawn-probe";
import { testIf } from "../helpers/posix-tools";

const ROOT = path.resolve(import.meta.dir, "../..");
const LAUNCHER = path.join("scripts", "next-with-seed-assets.mjs");
// At its real path, so the fixture paths, a child's working directory and the paths Node.js reports share one
// spelling: on Windows os.tmpdir() answers the 8.3 form of the user profile, and on macOS a path under /var.
const tempDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "next-with-seed-assets-")));
afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

/**
 * The stub Next.js CLI. With no mode it prints `{ manualSignalHandling, mallocTunables, nodeOptions, bundledProviders,
 * bundledLock, bundledStamp, runtime, argv, cwd, keys }`, where
 * runtime is `bun` or `node` and keys are its environment's names. `exit <code>` exits with that code;
 * `die <signal>` ends itself with that signal; `wait` prints `ready` once its SIGINT and SIGTERM handlers are
 * installed and exits 130 or 143 on them; `sleep` installs no handler, so either signal ends it. Each mode that waits
 * exits 99 by itself after five seconds.
 */
const STUB = `
const [mode, value] = process.argv.slice(2);
if (mode === "exit") {
  process.exit(Number(value));
} else if (mode === "die") {
  setTimeout(() => process.exit(99), 5000);
  process.kill(process.pid, value);
} else if (mode === "wait") {
  process.on("SIGINT", () => process.exit(130));
  process.on("SIGTERM", () => process.exit(143));
  setTimeout(() => process.exit(99), 5000);
  console.log("ready");
} else if (mode === "sleep") {
  setTimeout(() => process.exit(99), 5000);
} else {
  const bundledProviders = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR ?? null;
  const bundledLock = bundledProviders !== null && require("node:fs").existsSync(require("node:path").join(bundledProviders, "providers.lock.json"));
  const stampFile = bundledProviders === null ? null : require("node:path").join(bundledProviders, "stamp");
  const bundledStamp = stampFile !== null && require("node:fs").existsSync(stampFile) ? require("node:fs").readFileSync(stampFile, "utf8") : null;
  console.log(JSON.stringify({ manualSignalHandling: process.env.NEXT_MANUAL_SIG_HANDLE ?? null, mallocTunables: process.env.GLIBC_TUNABLES ?? null, nodeOptions: process.env.NODE_OPTIONS ?? null, bundledProviders, bundledLock, bundledStamp, installer: process.env.LIBREDB_PROVIDER_INSTALLER ?? null, runtime: typeof process.versions.bun === "string" ? "bun" : "node", argv: process.argv.slice(2), cwd: process.cwd(), keys: Object.keys(process.env) }));
}
`;

/**
 * The stub bundled step, run as `bun scripts/bundled-providers.ts --out <directory>`: it appends its arguments to
 * `bundled-step.log` at the fixture checkout's root and writes an empty lock and a `stamp` of its own into the
 * directory. STUB_STEP_MODE picks a mode: `hang` writes nothing more and exits by itself after three seconds, so a case
 * can end the launcher while the step runs; `barrier` waits, for at most five seconds, until two runs have logged, so
 * two launchers' steps overlap.
 */
const STEP_STUB = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
const log = path.join(import.meta.dir, "..", "bundled-step.log");
appendFileSync(log, JSON.stringify(argv) + "\\n");
if (process.env.STUB_STEP_MODE === "hang") {
  await Bun.sleep(3000);
  process.exit(0);
}
if (process.env.STUB_STEP_MODE === "barrier") {
  const until = Date.now() + 5000;
  while (readFileSync(log, "utf8").trim().split("\\n").length < 2 && Date.now() < until) await Bun.sleep(20);
}
writeFileSync(path.join(argv[1], "providers.lock.json"), '{ "lockVersion": 1, "entries": [] }\\n');
writeFileSync(path.join(argv[1], "stamp"), crypto.randomUUID());
`;

/** A stub bundled step that records its arguments, prints a refusal on each stream and exits 3. */
const FAILING_STEP_STUB = `
import { appendFileSync } from "node:fs";
import path from "node:path";
appendFileSync(path.join(import.meta.dir, "..", "bundled-step.log"), JSON.stringify(process.argv.slice(2)) + "\\n");
console.log("stub step output");
console.error("stub step refusal");
process.exit(3);
`;

/**
 * The repository files the launcher's input digest reads as the bundled step's source, from its BUNDLED_STEP_SOURCES
 * constant, which is a list of double-quoted strings.
 */
function launcherStepSources(): string[] {
  const text = fs.readFileSync(path.join(ROOT, LAUNCHER), "utf8");
  const found = /const BUNDLED_STEP_SOURCES = (\[[^\]]*\]);/.exec(text);
  if (found?.[1] === undefined) throw new Error(`${LAUNCHER} declares no BUNDLED_STEP_SOURCES list`);
  return JSON.parse(found[1].replace(/,\s*\]$/, "]")) as string[];
}

/** The bundled step's data inputs the launcher's digest reads besides its source. */
const BUNDLED_DATA_INPUTS = [
  "distribution/bundled/package.json",
  "distribution/bundled/bun.lock",
  "distribution/bundled-providers.json",
];

/** The directory under a fixture checkout `root` that holds its staged bundled providers directories. */
function stagingRoot(root: string): string {
  return path.join(root, "node_modules", ".cache", "libredb-studio", "bundled-providers");
}

/** The entries of a fixture checkout's staging directory, sorted; none when it does not exist. */
function staged(root: string): string[] {
  const directory = stagingRoot(root);
  return fs.existsSync(directory) ? fs.readdirSync(directory).sort() : [];
}

/** The arguments each bundled step run of the fixture checkout `root` was given, in order. */
function stepRuns(root: string): string[][] {
  const log = path.join(root, "bundled-step.log");
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, "utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as string[]);
}

/**
 * This checkout's @next/env, the package Next.js loads .env files with, as next's own package finds it from its real
 * directory, which is not node_modules/next under an isolated install.
 */
const NEXT_ENV = path.dirname(
  path.dirname(
    createRequire(fs.realpathSync(path.join(ROOT, "node_modules", "next", "package.json"))).resolve("@next/env"),
  ),
);

/** Copies this checkout's @next/env, its manifest and its one bundled file, to `directory`. */
function copyNextEnv(directory: string): void {
  fs.mkdirSync(path.join(directory, "dist"), { recursive: true });
  for (const file of ["package.json", path.join("dist", "index.js")]) {
    fs.copyFileSync(path.join(NEXT_ENV, file), path.join(directory, file));
  }
}

/**
 * A checkout-shaped fixture: the launcher and its helper copied in at the same relative paths, a stub next package,
 * and a copy of this checkout's @next/env at the top of node_modules.
 */
function checkout({
  withNext = true,
  withNextEnv = true,
  parent = tempDir,
  bundledStep = STEP_STUB,
}: {
  withNext?: boolean;
  withNextEnv?: boolean;
  parent?: string;
  bundledStep?: string;
} = {}): string {
  const root = fs.mkdtempSync(path.join(parent, "checkout-"));
  fs.mkdirSync(path.join(root, "scripts"));
  fs.mkdirSync(path.join(root, "bin", "lib"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, LAUNCHER), path.join(root, LAUNCHER));
  // Every file the launcher's input digest reads; the step's own source is the stub, the others placeholders.
  for (const file of [...BUNDLED_DATA_INPUTS, ...launcherStepSources()]) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `placeholder ${file}\n`);
  }
  fs.writeFileSync(path.join(root, "scripts", "bundled-providers.ts"), bundledStep);
  fs.copyFileSync(
    path.join(ROOT, "bin", "lib", "launcher-utils.mjs"),
    path.join(root, "bin", "lib", "launcher-utils.mjs"),
  );
  if (withNext) {
    const next = path.join(root, "node_modules", "next");
    fs.mkdirSync(path.join(next, "dist", "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(next, "package.json"),
      JSON.stringify({ name: "next", bin: { next: "./dist/bin/next" } }),
    );
    fs.writeFileSync(path.join(next, "dist", "bin", "next"), STUB);
  }
  if (withNextEnv) copyNextEnv(path.join(root, "node_modules", "@next", "env"));
  return root;
}

/**
 * The test's environment, plus the case's own values. Seven keys are left out: NEXT_MANUAL_SIG_HANDLE, GLIBC_TUNABLES,
 * NODE_OPTIONS, LIBREDB_BUNDLED_PROVIDERS_DIR and LIBREDB_PROVIDER_INSTALLER, which the cases set themselves; NODE_PATH, a further place Node.js looks for
 * packages; and NODE_ENV, which bun test sets to test and which picks the .env files Next.js reads.
 */
const LEFT_OUT = new Set([
  "NEXT_MANUAL_SIG_HANDLE",
  "GLIBC_TUNABLES",
  "NODE_OPTIONS",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDER_INSTALLER",
  "NODE_PATH",
  "NODE_ENV",
]);
function envWith(overrides: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !LEFT_OUT.has(key)) env[key] = value;
  }
  return { ...env, ...overrides };
}

/**
 * A next package at `directory`/next whose binary writes `ran` to `marker`: one the launcher must never run. Returns
 * its package.json path.
 */
function strayNext(directory: string, marker: string): string {
  const next = path.join(directory, "next");
  fs.mkdirSync(path.join(next, "bin"), { recursive: true });
  fs.writeFileSync(path.join(next, "package.json"), JSON.stringify({ name: "next", bin: { next: "./bin/next" } }));
  fs.writeFileSync(
    path.join(next, "bin", "next"),
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`,
  );
  return path.join(next, "package.json");
}

/**
 * An @next/env package at `directory`/@next/env whose loadEnvConfig writes `ran` to `marker`: one the launcher must
 * never load.
 */
function strayNextEnv(directory: string, marker: string): void {
  const env = path.join(directory, "@next", "env");
  fs.mkdirSync(env, { recursive: true });
  fs.writeFileSync(path.join(env, "package.json"), JSON.stringify({ name: "@next/env", main: "index.js" }));
  fs.writeFileSync(
    path.join(env, "index.js"),
    `exports.loadEnvConfig = () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); return { combinedEnv: {} }; };`,
  );
}

function node(): string {
  const found = Bun.which("node");
  if (found === null) throw new Error("node is not on PATH: bun dev and bun start run the launcher with node");
  return found;
}

function run(root: string, args: string[], overrides: Record<string, string> = {}, cwd = tempDir, runtime = node()) {
  const proc = Bun.spawnSync([runtime, path.join(root, LAUNCHER), ...args], {
    cwd,
    env: envWith(overrides),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    signalCode: proc.signalCode ?? null,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

/** What the stub reported, from a run that printed its report. */
function report(result: ReturnType<typeof run>): {
  manualSignalHandling: string | null;
  mallocTunables: string | null;
  nodeOptions: string | null;
  bundledProviders: string | null;
  bundledLock: boolean;
  bundledStamp: string | null;
  installer: string | null;
  runtime: "bun" | "node";
  argv: string[];
  cwd: string;
  keys: string[];
} {
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.trim());
}

const real = (p: string) => fs.realpathSync.native(p);

describe("bun dev and bun start run Next.js through scripts/next-with-seed-assets.mjs", () => {
  test("package.json's dev and start scripts run the Next.js CLI only through the launcher", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.dev).toBe("node scripts/copy-monaco.mjs && node scripts/next-with-seed-assets.mjs dev");
    expect(scripts.start).toBe("node scripts/next-with-seed-assets.mjs start");
    const direct = Object.entries(scripts).filter(([, command]) => /(^|&&|;|\s)next (dev|start)\b/.test(command));
    expect(direct).toEqual([]);
  });

  // The launcher packs the repository's own list: about 2.3 s per listed package on CI (run 47429514601, 2026-12-05),
  // so 150 s holds the bundled-providers test's 45-package bound with about a third to spare.
  test("the launcher runs the Next.js CLI this checkout installs", () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "next", "package.json"), "utf8"));
    const proc = Bun.spawnSync([node(), path.join(ROOT, LAUNCHER), "--version"], {
      cwd: ROOT,
      env: envWith(),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString().trim()).toBe(`Next.js v${version}`);
  }, 150_000);
});

describe("scripts/next-with-seed-assets.mjs on a checkout fixture with a stub Next.js CLI", () => {
  test("a checkout run stages the listed packages under the checkout's node_modules/.cache by input digest and names them to the server", () => {
    for (const command of ["dev", "start"]) {
      const root = checkout();
      const reported = report(run(root, [command]));
      const bundled = reported.bundledProviders as string;
      expect([command, path.isAbsolute(bundled ?? "")]).toEqual([command, true]);
      // The directory named by its input digest in the checkout's own staging directory.
      expect(path.dirname(bundled)).toBe(stagingRoot(root));
      expect(path.basename(bundled)).toMatch(/^[0-9a-f]{64}$/);
      // The step wrote a temporary sibling, renamed into place; its lock was there while the server ran.
      const [[flag, out] = []] = stepRuns(root);
      expect([stepRuns(root).length, flag]).toEqual([1, "--out"]);
      expect(path.dirname(out as string)).toBe(stagingRoot(root));
      expect(path.basename(out as string)).toMatch(new RegExp(`^${path.basename(bundled)}\\.tmp-\\d+-[0-9a-f]+$`));
      expect(reported.bundledLock).toBe(true);
      // The checkout's built installer module, which `node scripts/build-install-module.mjs` writes.
      expect(reported.installer).toBe(path.join(root, "dist", "providers-install.mjs"));
      // It is kept once the server exits, and the step's output file beside the temporary one is removed.
      expect(staged(root)).toEqual([path.basename(bundled)]);
    }
  });

  test("a second start with unchanged inputs names the same directory and does not run the step", () => {
    const root = checkout();
    const first = report(run(root, ["start"]));
    const second = report(run(root, ["dev"]));
    expect(second.bundledProviders).toBe(first.bundledProviders);
    expect(second.bundledStamp).toBe(first.bundledStamp);
    expect(stepRuns(root).length).toBe(1);
  });

  test.each([...BUNDLED_DATA_INPUTS, "scripts/bundled-providers.ts", "src/lib/provider-host/provider-artifact.ts"])(
    "a changed %s stages a new directory and removes the older one",
    (input) => {
      const root = checkout();
      const first = report(run(root, ["dev"])).bundledProviders as string;
      fs.appendFileSync(path.join(root, input), "\n// changed\n");
      const second = report(run(root, ["dev"])).bundledProviders as string;
      expect(second).not.toBe(first);
      expect(stepRuns(root).length).toBe(2);
      expect(staged(root)).toEqual([path.basename(second)]);
    },
  );

  test("a missing digest input stops the launcher with exit 1 by name and runs no step", () => {
    const root = checkout();
    fs.rmSync(path.join(root, "distribution", "bundled", "bun.lock"));
    const result = run(root, ["dev"]);
    expect([result.exitCode, result.stdout]).toEqual([1, ""]);
    expect(result.stderr).toContain(path.join(root, "distribution", "bundled", "bun.lock"));
    expect(stepRuns(root)).toEqual([]);
    expect(staged(root)).toEqual([]);
  });

  test("the step's source list in the launcher is the static import closure of scripts/bundled-providers.ts", () => {
    const transpiler = new Bun.Transpiler({ loader: "tsx" });
    const closure = new Set<string>();
    const queue = ["scripts/bundled-providers.ts"];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (closure.has(file)) continue;
      closure.add(file);
      if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) continue;
      const source = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/^#!.*/, "");
      for (const { path: specifier } of transpiler.scanImports(source)) {
        // A repository file: a relative path, or the tsconfig alias @/ for src/; a package or a builtin is not.
        const base = specifier.startsWith(".")
          ? path.resolve(ROOT, path.dirname(file), specifier)
          : specifier.startsWith("@/")
            ? path.join(ROOT, "src", specifier.slice(2))
            : undefined;
        if (base === undefined) continue;
        const candidates = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"].map((suffix) => base + suffix);
        const found = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (found === undefined) throw new Error(`${file} imports ${specifier}, which resolves to no file`);
        queue.push(path.relative(ROOT, found).split(path.sep).join("/"));
      }
    }
    expect(launcherStepSources()).toEqual([...closure].sort());
  });

  testIf(
    process.platform === "win32" ? "POSIX signals: SIGKILL of a spawned process" : null,
    "a launcher killed with SIGKILL while the step runs leaves a temporary directory the next start removes",
    async () => {
      const root = checkout();
      const proc = Bun.spawn([node(), path.join(root, LAUNCHER), "dev"], {
        cwd: tempDir,
        env: envWith({ STUB_STEP_MODE: "hang" }),
        stdout: "pipe",
        stderr: "pipe",
      });
      const until = Date.now() + 10_000;
      while (stepRuns(root).length === 0 && Date.now() < until) await Bun.sleep(20);
      proc.kill("SIGKILL");
      await proc.exited;
      const [[, out] = []] = stepRuns(root);
      expect(staged(root)).toEqual([path.basename(out as string), `${path.basename(out as string)}.log`].sort());

      const reported = report(run(root, ["dev"]));
      expect(staged(root)).toEqual([path.basename(reported.bundledProviders as string)]);
    },
  );

  test("two launchers of one checkout started together both start, and one step's output is renamed into place", async () => {
    const root = checkout();
    const start = () =>
      Bun.spawn([node(), path.join(root, LAUNCHER), "dev"], {
        cwd: tempDir,
        env: envWith({ STUB_STEP_MODE: "barrier" }),
        stdout: "pipe",
        stderr: "pipe",
      });
    const launched = [start(), start()];
    const results = await Promise.all(
      launched.map(async (proc) => ({
        exitCode: await proc.exited,
        signalCode: proc.signalCode ?? null,
        stdout: await new Response(proc.stdout).text(),
        stderr: await new Response(proc.stderr).text(),
      })),
    );
    const [one, two] = results.map(report);
    // Both steps ran together, and both servers read the one directory the first rename placed.
    expect(stepRuns(root).length).toBe(2);
    expect(two?.bundledProviders).toBe(one?.bundledProviders as string);
    expect(two?.bundledStamp).toBe(one?.bundledStamp as string);
    expect(staged(root)).toEqual([path.basename(one?.bundledProviders as string)]);
  });

  test("a bundled step that fails stops the launcher with exit 1 and starts no server", () => {
    const root = checkout({ bundledStep: FAILING_STEP_STUB });
    const result = run(root, ["dev"]);
    expect([result.exitCode, result.signalCode]).toEqual([1, null]);
    // The stub CLI prints its report on standard output; nothing there means no server was started.
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("stub step output");
    expect(result.stderr).toContain("stub step refusal");
    expect(result.stderr).toContain(
      "The bundled providers step (bun scripts/bundled-providers.ts) exited with 3, so no server is started",
    );
    const [[flag, out] = []] = stepRuns(root);
    expect(flag).toBe("--out");
    expect(fs.existsSync(out as string)).toBe(false);
    expect(fs.existsSync(`${out}.log`)).toBe(false);
  });

  test("a bundled step that prints more than 1 MiB is read whole: a passing one starts the server, a failing one is named by its exit", () => {
    // 2 MiB on standard output, over the 1 MiB a spawnSync pipe holds by default, then the step's own last line.
    const loud = (exit: string) => `
import { writeFileSync } from "node:fs";
import path from "node:path";
process.stdout.write("x".repeat(2 * 1024 * 1024) + "\\n");
console.error("stub step last line");
${exit}
`;
    const passing = checkout({
      bundledStep: loud(
        `writeFileSync(path.join(process.argv[3], "providers.lock.json"), '{ "lockVersion": 1, "entries": [] }\\\\n');`,
      ),
    });
    expect(report(run(passing, ["dev"])).bundledLock).toBe(true);

    const failing = checkout({ bundledStep: loud("process.exit(3);") });
    const result = run(failing, ["dev"]);
    expect([result.exitCode, result.stdout]).toEqual([1, ""]);
    expect(result.stderr).toContain("stub step last line");
    expect(result.stderr).toContain(
      "The bundled providers step (bun scripts/bundled-providers.ts) exited with 3, so no server is started",
    );
    expect(result.stderr).not.toContain("Bun on PATH");
  });

  test("a launcher that finds no bun on PATH says so, and starts no server", () => {
    const root = checkout();
    // PATH is an empty directory, so no bun is found on any platform; the launcher itself runs with an absolute node.
    // Windows spells the variable Path, and environment names there are compared without letter case.
    const env = Object.fromEntries(Object.entries(envWith()).filter(([key]) => key.toUpperCase() !== "PATH"));
    const proc = Bun.spawnSync([node(), path.join(root, LAUNCHER), "dev"], {
      cwd: tempDir,
      env: { ...env, PATH: fs.mkdtempSync(path.join(tempDir, "no-bun-")) },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect([proc.exitCode, proc.stdout.toString()]).toEqual([1, ""]);
    expect(proc.stderr.toString()).toContain(
      "Could not find bun on PATH to run the bundled providers step (bun scripts/bundled-providers.ts): bun dev and bun start need Bun on PATH.",
    );
    expect(stepRuns(root)).toEqual([]);
  });

  test("a LIBREDB_BUNDLED_PROVIDERS_DIR the caller or a .env file sets stops the launcher by name", () => {
    const fromCaller = checkout();
    const refused = run(fromCaller, ["start"], { LIBREDB_BUNDLED_PROVIDERS_DIR: path.join(tempDir, "mine") });
    expect([refused.exitCode, refused.stdout]).toEqual([1, ""]);
    expect(refused.stderr).toContain(
      "LIBREDB_BUNDLED_PROVIDERS_DIR is set in the environment this launcher runs in, and it is Studio's own",
    );
    expect(refused.stderr).toContain("docs/DISTRIBUTION.md#bundled-providers-directory");
    expect(stepRuns(fromCaller)).toEqual([]);

    const fromFile = checkout();
    const cwd = fs.mkdtempSync(path.join(tempDir, "env-"));
    fs.writeFileSync(path.join(cwd, ".env.local"), `LIBREDB_BUNDLED_PROVIDERS_DIR=${path.join(tempDir, "mine")}\n`);
    fs.writeFileSync(path.join(cwd, ".env"), "OTHER_SETTING=1\n");
    const fileRefused = run(fromFile, ["dev"], {}, cwd);
    expect([fileRefused.exitCode, fileRefused.stdout]).toEqual([1, ""]);
    expect(fileRefused.stderr).toContain(
      "LIBREDB_BUNDLED_PROVIDERS_DIR is set in a .env file Next.js loads (.env.local), and it is Studio's own",
    );
    expect(stepRuns(fromFile)).toEqual([]);
  });

  test("a LIBREDB_PROVIDER_INSTALLER the caller or a .env file sets stops the launcher by name", () => {
    const fromCaller = checkout();
    const refused = run(fromCaller, ["start"], { LIBREDB_PROVIDER_INSTALLER: path.join(tempDir, "mine.mjs") });
    expect([refused.exitCode, refused.stdout]).toEqual([1, ""]);
    expect(refused.stderr).toContain(
      "LIBREDB_PROVIDER_INSTALLER is set in the environment this launcher runs in, and it is Studio's own",
    );
    expect(refused.stderr).toContain("docs/DISTRIBUTION.md#provider-installer");
    expect(stepRuns(fromCaller)).toEqual([]);

    const fromFile = checkout();
    const cwd = fs.mkdtempSync(path.join(tempDir, "env-"));
    fs.writeFileSync(path.join(cwd, ".env.local"), `LIBREDB_PROVIDER_INSTALLER=${path.join(tempDir, "mine.mjs")}\n`);
    const fileRefused = run(fromFile, ["dev"], {}, cwd);
    expect([fileRefused.exitCode, fileRefused.stdout]).toEqual([1, ""]);
    expect(fileRefused.stderr).toContain(
      "LIBREDB_PROVIDER_INSTALLER is set in a .env file Next.js loads (.env.local), and it is Studio's own",
    );
    expect(stepRuns(fromFile)).toEqual([]);
  });

  test("passes every argument to the Next.js CLI unchanged, and runs it in the launcher's working directory", () => {
    const root = checkout();
    const cwd = fs.mkdtempSync(path.join(tempDir, "cwd-"));
    const args = ["dev", "--port", "3001", "-H", "127.0.0.1", "a b", "--", "--x"];
    const reported = report(run(root, args, {}, cwd));
    expect(reported.argv).toEqual(args);
    expect(real(reported.cwd)).toBe(real(cwd));
  });

  test.each([0, 3, 70])("exits with the Next.js CLI's exit code %d", (code) => {
    const result = run(checkout(), ["exit", String(code)]);
    expect(result.stderr).toBe("");
    expect([result.exitCode, result.signalCode]).toEqual([code, null]);
  });

  test("fails with exit code 1 and names the Next.js CLI when next is not installed", () => {
    const root = checkout({ withNext: false });
    const result = run(root, ["dev"], {}, root);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot find this checkout's Next.js CLI (run bun install)");
  });

  test("fails with exit code 1 on a next installed only in a parent directory's node_modules, names the checkout's own, and never runs the other", () => {
    const outer = fs.mkdtempSync(path.join(tempDir, "outer-"));
    const marker = path.join(outer, "ran");
    strayNext(path.join(outer, "node_modules"), marker);
    const root = checkout({ withNext: false, parent: outer });
    const result = run(root, ["dev"], {}, root);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot find this checkout's Next.js CLI (run bun install)");
    expect(result.stderr).toContain(path.join(root, "node_modules", "next", "package.json"));
    expect(fs.existsSync(marker)).toBe(false);
  });

  test("runs the Next.js CLI of a checkout whose node_modules/next is a link to a build outside the checkout, as bun link makes", () => {
    const root = checkout();
    const moved = fs.mkdtempSync(path.join(tempDir, "next-build-"));
    fs.renameSync(path.join(root, "node_modules", "next"), path.join(moved, "next"));
    fs.symlinkSync(path.join(moved, "next"), path.join(root, "node_modules", "next"), "junction");
    expect(report(run(root, ["dev"])).argv).toEqual(["dev"]);
  });

  test("runs the Next.js CLI of a checkout whose node_modules is a link to another directory", () => {
    const root = checkout();
    const moved = fs.mkdtempSync(path.join(tempDir, "modules-"));
    fs.renameSync(path.join(root, "node_modules"), path.join(moved, "node_modules"));
    fs.symlinkSync(path.join(moved, "node_modules"), path.join(root, "node_modules"), "junction");
    expect(report(run(root, ["dev"])).argv).toEqual(["dev"]);
  });

  test("refuses, with exit code 1, a Next.js CLI that Node.js finds through NODE_PATH, and never runs it", () => {
    const elsewhere = fs.mkdtempSync(path.join(tempDir, "node-path-"));
    const marker = path.join(elsewhere, "ran");
    strayNext(elsewhere, marker);
    const root = checkout({ withNext: false });
    const result = run(root, ["dev"], { NODE_PATH: elsewhere }, root);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot find this checkout's Next.js CLI (run bun install)");
    expect(fs.existsSync(marker)).toBe(false);
  });

  /** A working directory holding one .env file with `content`. */
  function withEnvFile(name: string, content: string): string {
    const cwd = fs.mkdtempSync(path.join(tempDir, "env-"));
    fs.writeFileSync(path.join(cwd, name), content);
    return cwd;
  }

  /** A .env file line that sets the bundled providers directory, which the launcher refuses by the file's name. */
  const BUNDLED_LINE = `LIBREDB_BUNDLED_PROVIDERS_DIR=${path.join(tempDir, "from-the-file")}\n`;

  /** Holds that `result` is the launcher's refusal of the bundled providers directory the .env file `name` sets. */
  function expectFileRefusal(result: ReturnType<typeof run>, name: string): void {
    expect([result.exitCode, result.stdout]).toEqual([1, ""]);
    expect(result.stderr).toContain(`LIBREDB_BUNDLED_PROVIDERS_DIR is set in a .env file Next.js loads (${name})`);
  }

  /** The names in the stub's environment that the launcher was not given; on Windows names ignore letter case. */
  function added(keys: string[], given: Record<string, string>): string[] {
    const fold = (key: string) => (process.platform === "win32" ? key.toUpperCase() : key);
    const known = new Set(Object.keys(given).map(fold));
    return keys.filter((key) => !known.has(fold(key)));
  }

  test.each([
    ["dev", ".env.development.local", {}],
    ["dev", ".env.local", {}],
    ["dev", ".env.development", {}],
    ["dev", ".env", {}],
    ["start", ".env.production.local", {}],
    ["start", ".env.local", {}],
    ["start", ".env.production", {}],
    ["start", ".env", {}],
    ["dev", ".env.test.local", { NODE_ENV: "test" }],
    ["dev", ".env.test", { NODE_ENV: "test" }],
    ["dev", ".env", { NODE_ENV: "test" }],
    ["start", ".env.test", { NODE_ENV: "test" }],
  ] as const)(
    "%s reads %s (%o) as Next.js does, so a bundled providers directory it sets is refused by its name",
    (command, name, overrides) => {
      const root = checkout();
      const cwd = withEnvFile(name, `OTHER_SETTING=1\n${BUNDLED_LINE}`);
      expectFileRefusal(run(root, [command], overrides, cwd), name);
      expect(stepRuns(root)).toEqual([]);
    },
  );

  test.each([
    ["dev", ".env.production", {}],
    ["start", ".env.development", {}],
    ["start", ".env.development.local", {}],
    ["dev", ".env.local", { NODE_ENV: "test" }],
    ["dev", ".env.development", { NODE_ENV: "test" }],
    ["start", ".env.production", { NODE_ENV: "test" }],
  ] as const)(
    "%s does not read %s (%o), which Next.js does not load for it, and names its own bundled providers directory",
    (command, name, overrides) => {
      const cwd = withEnvFile(name, BUNDLED_LINE);
      const reported = report(run(checkout(), [command], overrides, cwd));
      expect(reported.bundledLock).toBe(true);
      expect(reported.bundledProviders).not.toBe(path.join(tempDir, "from-the-file"));
    },
  );

  test("loads the production .env files for a command other than dev", () => {
    const cwd = withEnvFile(".env.production", BUNDLED_LINE);
    expectFileRefusal(run(checkout(), ["build"], {}, cwd), ".env.production");
  });

  test("sets its bundled providers directory, and passes nothing it loaded, under dev and under start", () => {
    for (const command of ["dev", "start"]) {
      const cwd = withEnvFile(".env.local", "OTHER_SETTING=1\n");
      const reported = report(run(checkout(), [command], {}, cwd));
      // Under start on Node.js the launcher adds its own keys (docs/DISTRIBUTION.md, "Stopping the server"), and on
      // Linux, where glibc reads it, the fixed mmap threshold; on every platform the young generation's cap.
      expect(added(reported.keys, envWith()).sort()).toEqual(
        command === "start"
          ? [
              ...(process.platform === "linux" ? ["GLIBC_TUNABLES"] : []),
              "LIBREDB_BUNDLED_PROVIDERS_DIR",
              "LIBREDB_PROVIDER_INSTALLER",
              "NEXT_MANUAL_SIG_HANDLE",
              "NODE_OPTIONS",
            ]
          : ["LIBREDB_BUNDLED_PROVIDERS_DIR", "LIBREDB_PROVIDER_INSTALLER"],
      );
    }
  });

  test("skips a .env that is a directory, as Next.js does, such as the one python -m venv .env makes", () => {
    const root = checkout();
    const cwd = fs.mkdtempSync(path.join(tempDir, "env-"));
    fs.mkdirSync(path.join(cwd, ".env"));
    expect(report(run(root, ["dev"], {}, cwd)).bundledLock).toBe(true);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves a .env file it cannot read to Next.js, which reports it, and names its own bundled providers directory",
    () => {
      const root = checkout();
      const cwd = withEnvFile(".env.local", BUNDLED_LINE);
      const file = path.join(cwd, ".env.local");
      fs.chmodSync(file, 0o000);
      try {
        const reported = report(run(root, ["dev"], {}, cwd));
        expect(reported.bundledLock).toBe(true);
        expect(reported.bundledProviders).not.toBe(path.join(tempDir, "from-the-file"));
      } finally {
        fs.chmodSync(file, 0o600);
      }
    },
  );

  test("fails with exit code 1 and names both places when this checkout has no @next/env", () => {
    const root = checkout({ withNextEnv: false });
    const result = run(root, ["dev"], {}, root);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot find this checkout's @next/env (run bun install)");
    expect(result.stderr).toContain(path.join(root, "node_modules", "next", "node_modules", "@next", "env"));
    expect(result.stderr).toContain(path.join(root, "node_modules", "@next", "env"));
  });

  test("loads next's own nested @next/env before the one at the top of node_modules", () => {
    const root = checkout({ withNextEnv: false });
    const marker = path.join(root, "ran");
    copyNextEnv(path.join(root, "node_modules", "next", "node_modules", "@next", "env"));
    strayNextEnv(path.join(root, "node_modules"), marker);
    const cwd = withEnvFile(".env.local", BUNDLED_LINE);
    expectFileRefusal(run(root, ["dev"], {}, cwd), ".env.local");
    expect(fs.existsSync(marker)).toBe(false);
  });

  test.each([
    ["", false],
    [", node_modules itself being a link to another directory", true],
  ])(
    "loads the @next/env beside next's real directory in the checkout's node_modules, as bun's isolated install lays it out%s",
    (_, linkedModules) => {
      const root = checkout({ withNextEnv: false });
      let modules = path.join(root, "node_modules");
      if (linkedModules) {
        const moved = fs.mkdtempSync(path.join(tempDir, "modules-"));
        fs.renameSync(modules, path.join(moved, "node_modules"));
        fs.symlinkSync(path.join(moved, "node_modules"), modules, "junction");
        modules = path.join(moved, "node_modules");
      }
      const store = path.join(modules, ".bun", "next@0.0.0", "node_modules");
      fs.mkdirSync(store, { recursive: true });
      fs.renameSync(path.join(modules, "next"), path.join(store, "next"));
      fs.symlinkSync(path.join(store, "next"), path.join(modules, "next"), "junction");
      const envPackage = path.join(modules, ".bun", "@next+env@0.0.0", "node_modules", "@next", "env");
      copyNextEnv(envPackage);
      fs.mkdirSync(path.join(store, "@next"));
      fs.symlinkSync(envPackage, path.join(store, "@next", "env"), "junction");
      const cwd = withEnvFile(".env.local", BUNDLED_LINE);
      expectFileRefusal(run(root, ["dev"], {}, cwd), ".env.local");
    },
  );

  test("never loads the @next/env beside a linked next's real directory outside the checkout", () => {
    const root = checkout();
    const moved = fs.mkdtempSync(path.join(tempDir, "next-build-"));
    const marker = path.join(moved, "ran");
    fs.renameSync(path.join(root, "node_modules", "next"), path.join(moved, "next"));
    fs.symlinkSync(path.join(moved, "next"), path.join(root, "node_modules", "next"), "junction");
    strayNextEnv(moved, marker);
    const cwd = withEnvFile(".env.local", BUNDLED_LINE);
    expectFileRefusal(run(root, ["dev"], {}, cwd), ".env.local");
    expect(fs.existsSync(marker)).toBe(false);
  });

  test("never loads an @next/env from a parent directory's node_modules or from NODE_PATH", () => {
    const outer = fs.mkdtempSync(path.join(tempDir, "outer-"));
    const marker = path.join(outer, "ran");
    strayNextEnv(path.join(outer, "node_modules"), marker);
    const elsewhere = fs.mkdtempSync(path.join(tempDir, "node-path-"));
    strayNextEnv(elsewhere, marker);
    const root = checkout({ withNextEnv: false, parent: outer });
    const result = run(root, ["dev"], { NODE_PATH: elsewhere }, root);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Cannot find this checkout's @next/env (run bun install)");
    expect(fs.existsSync(marker)).toBe(false);
  });

  const NO_POSIX_SIGNALS =
    process.platform === "win32"
      ? "POSIX signals: Windows has no SIGINT or SIGTERM to forward, and kill() there ends a process at once"
      : null;

  /** Runs the launcher on Node.js with the spawn probe preloaded, `node --import`, from a new checkout fixture. */
  function probed(args: string[], options: SpawnProbeOptions = {}) {
    const probe = spawnProbe(fs.mkdtempSync(path.join(tempDir, "probe-")), options);
    const command = [node(), "--import", probe.importUrl, path.join(checkout(), LAUNCHER), ...args];
    return { probe, command };
  }

  test("installs its SIGINT and SIGTERM forwarding before it spawns the Next.js CLI", () => {
    const { probe, command } = probed([]);
    const proc = Bun.spawnSync(command, { cwd: tempDir, env: envWith(), stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode, `launcher stderr: ${proc.stderr.toString()}`).toBe(0);
    expect(probe.listenersAtSpawn()).toEqual({ SIGINT: 1, SIGTERM: 1 });
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `forwards a ${signal} that reaches it as it spawns the Next.js CLI to the CLI once it exists, and ends itself with it`,
      () => {
        // The probe sends the signal before the real spawn runs; the stub's sleep mode has no handler, so the
        // forwarded signal ends it, and only a forwarded one does: it would otherwise exit 99 after five seconds.
        const { probe, command } = probed(["sleep"], { signal });
        const proc = Bun.spawnSync(command, { cwd: tempDir, env: envWith(), stdout: "pipe", stderr: "pipe" });
        expect(probe.childEnd()).toEqual([null, signal]);
        expect([proc.exitCode, proc.signalCode ?? null]).toEqual([null, signal]);
      },
    );
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `ends with a ${signal} that reaches it while it reads the .env files, and starts no Next.js CLI`,
      () => {
        // The probe sends the signal at the launcher's first read of the .env in its working directory, inside
        // loadEnvConfig, before the spawn step; the forwarding is not installed yet, so the signal ends the launcher.
        const cwd = fs.mkdtempSync(path.join(tempDir, "cwd-"));
        fs.writeFileSync(path.join(cwd, ".env"), "SOME_SETTING=1\n");
        const { probe, command } = probed(["start"], { signal, before: ".env" });
        const proc = Bun.spawnSync(command, { cwd, env: envWith(), stdout: "pipe", stderr: "pipe" });
        expect(probe.listenersAtSpawn()).toBeNull();
        expect([proc.exitCode, proc.signalCode ?? null]).toEqual([null, signal]);
      },
    );
  }

  /**
   * Starts the launcher on the stub's `wait` mode and resolves once the stub has its handlers installed. The launcher
   * has its own by then because it installs them before it spawns the stub, which each case asserts from the probe:
   * `ready` only says the stub is waiting.
   */
  async function startWaiting() {
    const { probe, command } = probed(["wait"]);
    const proc = Bun.spawn(command, { cwd: tempDir, env: envWith(), stdout: "pipe", stderr: "pipe" });
    await untilPrinted(proc.stdout, "ready");
    return { proc, probe };
  }

  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const) {
    testIf(
      NO_POSIX_SIGNALS,
      `forwards ${signal} to the Next.js CLI and exits with the code it then exits with`,
      async () => {
        const { proc, probe } = await startWaiting();
        expect(probe.listenersAtSpawn()).toEqual({ SIGINT: 1, SIGTERM: 1 });
        proc.kill(signal);
        await proc.exited;
        expect([proc.exitCode, proc.signalCode ?? null]).toEqual([code, null]);
      },
    );
  }

  testIf(NO_POSIX_SIGNALS, "ends itself with the signal that ended the Next.js CLI", () => {
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      const result = run(checkout(), ["die", signal]);
      expect([signal, result.exitCode, result.signalCode]).toEqual([signal, null, signal]);
    }
  });
});

/**
 * The exit owner `bun start` hands the server (docs/DISTRIBUTION.md, "Stopping the server"): the launcher runs the
 * Next.js CLI with process.execPath, so the server runs on the launcher's own runtime, and `true` is added only on
 * Node.js, where Studio's shutdown handler accepts it.
 */
describe("bun start and NEXT_MANUAL_SIG_HANDLE", () => {
  /** A working directory holding one .env file with `content`. */
  function withEnvFile(name: string, content: string): string {
    const cwd = fs.mkdtempSync(path.join(tempDir, "env-"));
    fs.writeFileSync(path.join(cwd, name), content);
    return cwd;
  }

  test("start on Node.js hands the Next.js CLI NEXT_MANUAL_SIG_HANDLE=true when the caller set none", () => {
    const reported = report(run(checkout(), ["start"]));
    expect(reported.runtime).toBe("node");
    expect(reported.manualSignalHandling).toBe("true");
  });

  test.each(["", "true", "1"])(
    "start keeps the caller's NEXT_MANUAL_SIG_HANDLE %p, the empty one included",
    (value) => {
      expect(report(run(checkout(), ["start"], { NEXT_MANUAL_SIG_HANDLE: value })).manualSignalHandling).toBe(value);
    },
  );

  // The launcher reads process.platform, so the expected value follows the platform the test runs on.
  test("the server it starts gets the fixed mmap threshold on Linux", () => {
    expect(report(run(checkout(), ["start"])).mallocTunables).toBe(
      process.platform === "linux" ? "glibc.malloc.mmap_threshold=131072" : null,
    );
  });

  test("start keeps the caller's GLIBC_TUNABLES, and dev and build add none", () => {
    expect(report(run(checkout(), ["start"], { GLIBC_TUNABLES: "" })).mallocTunables).toBe("");
    expect(report(run(checkout(), ["dev"])).mallocTunables).toBeNull();
    expect(report(run(checkout(), ["build"])).mallocTunables).toBeNull();
  });

  test("the server it starts gets V8's young generation capped at 8 MB semi-spaces", () => {
    expect(report(run(checkout(), ["start"])).nodeOptions).toBe("--max-semi-space-size=8");
  });

  test("start puts the flag before the caller's NODE_OPTIONS, so theirs win, and dev and build pass theirs as given", () => {
    const own = "--max-semi-space-size=16 --no-warnings";
    expect(report(run(checkout(), ["start"], { NODE_OPTIONS: own })).nodeOptions).toBe(
      `--max-semi-space-size=8 ${own}`,
    );
    expect(report(run(checkout(), ["start"], { NODE_OPTIONS: "" })).nodeOptions).toBe("--max-semi-space-size=8");
    expect(report(run(checkout(), ["dev"], { NODE_OPTIONS: own })).nodeOptions).toBe(own);
    expect(report(run(checkout(), ["dev"])).nodeOptions).toBeNull();
    expect(report(run(checkout(), ["build"])).nodeOptions).toBeNull();
  });

  test.each(["dev", "build"])("%s hands the Next.js CLI no NEXT_MANUAL_SIG_HANDLE", (command) => {
    expect(report(run(checkout(), [command])).manualSignalHandling).toBeNull();
  });

  test("start on Bun runs the Next.js CLI on Bun without NEXT_MANUAL_SIG_HANDLE", () => {
    const reported = report(run(checkout(), ["start"], {}, tempDir, process.execPath));
    expect(reported.runtime).toBe("bun");
    expect(reported.manualSignalHandling).toBeNull();
  });

  const START_FILES = [".env.production.local", ".env.local", ".env.production", ".env"];
  test.each(START_FILES.flatMap((name) => ["true", ""].map((value) => [name, value] as const)))(
    "start stops with exit code 1 and runs nothing when only %s sets NEXT_MANUAL_SIG_HANDLE to %p",
    (name, value) => {
      const result = run(checkout(), ["start"], {}, withEnvFile(name, `NEXT_MANUAL_SIG_HANDLE=${value}\n`));
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("NEXT_MANUAL_SIG_HANDLE");
      expect(result.stderr).toContain(`a .env file Next.js loads for start (${name})`);
      expect(result.stderr).toContain("docs/DISTRIBUTION.md#stopping-the-server");
    },
  );

  test("start names every .env file that sets NEXT_MANUAL_SIG_HANDLE in its refusal, and only those", () => {
    const cwd = withEnvFile(".env.local", "NEXT_MANUAL_SIG_HANDLE=true\n");
    fs.writeFileSync(path.join(cwd, ".env.production"), "OTHER_SETTING=1\n");
    fs.writeFileSync(path.join(cwd, ".env"), "NEXT_MANUAL_SIG_HANDLE=\n");
    const result = run(checkout(), ["start"], {}, cwd);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("a .env file Next.js loads for start (.env.local, .env),");
  });

  // Only Windows reads environment names without letter case: there the loader's process.env takes a lower-case key
  // as NEXT_MANUAL_SIG_HANDLE, so the refusal fires, and it has to find the file by the same rule to name it.
  testIf(
    process.platform === "win32" ? null : "letter case in environment names: only Windows ignores it",
    "start names a .env file that sets NEXT_MANUAL_SIG_HANDLE in another letter case in its refusal",
    () => {
      const result = run(checkout(), ["start"], {}, withEnvFile(".env.local", "next_manual_sig_handle=true\n"));
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("a .env file Next.js loads for start (.env.local),");
    },
  );

  /**
   * `bun --bun run start` in the fixture `root`, which holds package.json's own start script and is the working
   * directory, as in a checkout: Bun runs the script's `node` as Bun, so the launcher and the Next.js CLI run on Bun.
   */
  function bunRunStart(root: string) {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { start: scripts.start } }));
    const proc = Bun.spawnSync([process.execPath, "--bun", "run", "start"], {
      cwd: root,
      env: envWith(),
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
  }

  test("bun --bun run start runs the launcher and the Next.js CLI on Bun without NEXT_MANUAL_SIG_HANDLE", () => {
    const result = bunRunStart(checkout());
    expect(result.exitCode).toBe(0);
    const reported = JSON.parse(result.stdout.trim()) as { runtime: string; manualSignalHandling: string | null };
    expect(reported.runtime).toBe("bun");
    expect(reported.manualSignalHandling).toBeNull();
  });

  // Bun loads no .env file into the environment of a package.json script it runs, so the launcher refuses a value
  // that only a .env file sets on Bun as on Node.js.
  test.each(["true", ""])(
    "bun --bun run start stops with exit code 1 and runs nothing when only .env.local sets NEXT_MANUAL_SIG_HANDLE to %p",
    (value) => {
      const root = checkout();
      fs.writeFileSync(path.join(root, ".env.local"), `NEXT_MANUAL_SIG_HANDLE=${value}\n`);
      const result = bunRunStart(root);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        "NEXT_MANUAL_SIG_HANDLE is set in a .env file Next.js loads for start (.env.local)",
      );
      expect(result.stderr).toContain("docs/DISTRIBUTION.md#stopping-the-server");
    },
  );

  test("start keeps a NEXT_MANUAL_SIG_HANDLE the caller exported over one in a .env file, as Next.js does", () => {
    const cwd = withEnvFile(".env.local", "NEXT_MANUAL_SIG_HANDLE=true\n");
    expect(report(run(checkout(), ["start"], { NEXT_MANUAL_SIG_HANDLE: "" }, cwd)).manualSignalHandling).toBe("");
  });

  test("dev leaves a NEXT_MANUAL_SIG_HANDLE in a .env file to Next.js and adds none", () => {
    const cwd = withEnvFile(".env.local", "NEXT_MANUAL_SIG_HANDLE=true\n");
    expect(report(run(checkout(), ["dev"], {}, cwd)).manualSignalHandling).toBeNull();
  });
});
