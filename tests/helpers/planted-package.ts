/**
 * A throwaway root that mirrors the repository's configuration around planted files, so a test can run a tool or a
 * guard over a tree it controls.
 *
 * The root holds copies of the named repository files, a root package.json, the planted files and a `.gitignore` of
 * node_modules. It is not a git repository, because no tool run here needs one to read the ignore file;
 * `trackPlantedFiles` makes it one for a guard that reads the tracked files. With `linkNodeModules`, its
 * node_modules is a link to the repository's (a junction on Windows, which needs no privilege), so each tool runs from
 * the repository's install; without it the root has no node_modules, for a test that runs `bun install` there and must
 * not write into the repository's. Tools run by their JavaScript entry under node, and a command of Bun itself by the
 * running Bun's executable, so no `.bin` shim and no shell is involved.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");

export interface PlantedRootOptions {
  /** Repository-root files copied in unchanged. */
  readonly copy: readonly string[];
  /** Files written relative to the root, the planted package among them. */
  readonly files: Readonly<Record<string, string>>;
  /** Whether node_modules links to the repository's install. */
  readonly linkNodeModules: boolean;
}

export interface ToolRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  /** stdout and stderr together, for a tool that reports on either. */
  readonly output: string;
}

/** Creates the root and returns its path; the caller removes it with removePlantedRoot. */
export function plantedRoot(options: PlantedRootOptions): string {
  const root = mkdtempSync(path.join(tmpdir(), "planted-package-"));
  for (const file of options.copy) copyFileSync(path.join(REPOSITORY_ROOT, file), path.join(root, file));
  const manifest: Record<string, unknown> = { name: "planted-root", private: true };
  writeFileSync(path.join(root, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [file, content] of Object.entries(options.files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  writeFileSync(path.join(root, ".gitignore"), "node_modules\n");
  if (options.linkNodeModules) {
    symlinkSync(path.join(REPOSITORY_ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  }
  return root;
}

/** Removes a root plantedRoot made and its git configuration, without following its node_modules link. */
export function removePlantedRoot(root: string): void {
  rmSync(root, { recursive: true, force: true });
  rmSync(gitConfigurationDirectory(root), { recursive: true, force: true });
}

/** The directory of a planted root's git configuration, beside the root so that the root never tracks it. */
function gitConfigurationDirectory(root: string): string {
  return `${root}-git`;
}

/**
 * The environment for a git command in a planted root: this process's without its `GIT_` variables, which can name
 * another repository, with an empty global configuration and no global ignore file, and with no system configuration,
 * so no developer's setting or hook reaches the root. The empty configuration is a real file, because Git for Windows
 * refuses the null device by the name node:os gives it.
 */
export function plantedGitEnvironment(root: string): NodeJS.ProcessEnv {
  const home = gitConfigurationDirectory(root);
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "gitconfig"), "");
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith("GIT_")) delete env[name];
  env.GIT_CONFIG_GLOBAL = path.join(home, "gitconfig");
  env.XDG_CONFIG_HOME = home;
  env.GIT_CONFIG_NOSYSTEM = "1";
  return env;
}

/** Makes the root a git repository that tracks every file it holds, one an ignore file names included. */
export function trackPlantedFiles(root: string): void {
  const options = { cwd: root, env: plantedGitEnvironment(root) };
  execFileSync("git", ["init", "-q", "--template="], options);
  execFileSync("git", ["add", "--all", "--force"], options);
}

export interface ToolRunOptions {
  /** How long the tool may run, in milliseconds, before the run fails naming it. */
  readonly timeoutMs: number;
}

/**
 * Runs a tool's JavaScript entry (a path under node_modules) under node in the root, and
 * returns its exit code, its stdout, and its stdout and stderr together.
 *
 * The run is bounded by `timeoutMs`: a blocking spawn cannot be pre-empted by bun's own
 * per-test timeout, so without a bound a tool that hangs would hang the test file. A run
 * that outlives the bound is killed and throws, naming the entry and the bound, with the
 * spawn error as its cause; any other spawn error is thrown as it is.
 */
export function runTool(root: string, entry: string, args: readonly string[], options: ToolRunOptions): ToolRun {
  return boundedRun(root, entry, "node", [path.join(root, "node_modules", entry), ...args], options);
}

/**
 * Runs a command of Bun itself (`bun lint` and its kind) in the root with the Bun that runs
 * the test, `process.execPath`, so the command under test is the pinned Bun's and not
 * whichever `bun` a PATH lookup finds. Bounded and reported as runTool is, the failure
 * naming `bun` and the command.
 */
export function runBun(root: string, args: readonly string[], options: ToolRunOptions): ToolRun {
  return boundedRun(root, `bun ${args[0]}`, process.execPath, args, options);
}

function boundedRun(
  root: string,
  name: string,
  executable: string,
  args: readonly string[],
  options: ToolRunOptions,
): ToolRun {
  const result = spawnSync(executable, args, {
    cwd: root,
    encoding: "utf8",
    timeout: options.timeoutMs,
  });
  if (result.error) {
    if ((result.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      throw new Error(`${name} did not finish within ${options.timeoutMs} ms`, { cause: result.error });
    }
    throw result.error;
  }
  return { exitCode: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}
