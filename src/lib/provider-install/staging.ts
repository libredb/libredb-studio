/**
 * The staging writer of the provider installer: the packages a tarball read gave are written into a staging directory
 * beside `--out`, the caller finishes it, and only then is it renamed to `--out`, so `--out` either does not exist or
 * holds the whole result.
 *
 * - The staging directory is `<parent>/.providers-install.<basename of out>.<pid>.tmp`, created by a `mkdir` that
 *   fails on an existing directory, so two runs never share one. Each package is written under
 *   `<staging>/<name>/<version>/`, the providers directory's layout, files `0644` and directories `0755` under the
 *   process umask, every file opened with `wx` so none is written twice.
 * - Then `finish(staging)` runs: the caller writes the lock and admits the directory in a throwaway child, and answers
 *   `"commit"` or `"discard"`. On commit every file and directory of the staging tree is synced, `--out` is checked
 *   absent right before the rename, the staging directory is renamed to `--out` (one file system, so atomic), and the
 *   parent is synced. A file is synced through a descriptor opened for writing, which Windows needs; a directory opens
 *   for reading alone, which Windows refuses to flush (`EPERM`), so there the files alone are synced (`directorySyncs`).
 *   An `--out` the installer owns (`--owned-out`) is not synced at all: the run that uses it makes it anew, so nothing
 *   is lost when the machine stops before its files reached their storage.
 * - `install-output` refusals, each naming the path: `out-exists` for an `--out` that exists before the run, appears
 *   while `finish` runs, or appears between the check and the rename (`EEXIST` or `ENOTEMPTY` from the rename, or
 *   Windows' `EPERM` with `--out` present, never an overwrite); `parent-missing` and `parent-not-a-directory` for the parent; `parent-unwritable` for an `EACCES`,
 *   `EPERM` or `EROFS` from the staging directory's creation; `leftover-staging` for a staging directory of this
 *   `--out` an earlier run left (killed before its cleanup), refused by name before anything is created, or one that
 *   appears between that check and the creation. A leftover is kept: this run did not create it, so the operator
 *   removes it once no install is writing the parent. With the installer's `--owned-out` (`clearOwnedOutput`), an
 *   `--out` and the leftovers of it are removed before the run instead, since no one else writes there.
 * - Any other error is raised, since it is not the operator's input. Every failure after the staging directory was
 *   created, a refusal, a discard, an error of a step or of `finish`, removes it first, and a failed removal is raised.
 *
 * A rename onto an empty directory succeeds on POSIX, so an empty `--out` created after the check and before the
 * rename is replaced; Node.js offers no rename that refuses an existing target, and the window is the two calls.
 */
import * as fs from "node:fs";
import path from "node:path";
import { PACKAGE_NAME_FORM, PACKAGE_VERSION_FORM } from "@/lib/provider-host/providers-lock-format";
import type { TarEntry } from "./tarball";

const FILE_MODE = 0o644;
const DIRECTORY_MODE = 0o755;
const STAGING_PREFIX = ".providers-install.";
const STAGING_SUFFIX = ".tmp";

/** The codes of a parent this user may not write. */
const UNWRITABLE_CODES: ReadonlySet<string | undefined> = new Set(["EACCES", "EPERM", "EROFS"]);

/** The codes of a rename whose target exists and is not an empty directory. */
const TARGET_TAKEN_CODES: ReadonlySet<string | undefined> = new Set(["EEXIST", "ENOTEMPTY"]);

/** Whether a failed rename's error says its target was taken: one of those codes, or Windows' EPERM with it present. */
function targetTaken(error: unknown, out: string): boolean {
  return TARGET_TAKEN_CODES.has(errorCode(error)) || (errorCode(error) === "EPERM" && exists(out));
}

/** One package to write: its name and exact version, and its tarball's entries. */
export interface StagedPackage {
  readonly name: string;
  readonly version: string;
  readonly entries: readonly TarEntry[];
}

export type OutputProblem =
  "out-exists" | "parent-missing" | "parent-not-a-directory" | "parent-unwritable" | "leftover-staging";

/** A refusal of the output: its problem and the path it is about. */
export interface OutputRefusal {
  readonly rule: "install-output";
  readonly problem: OutputProblem;
  readonly path: string;
}

export type StagingResult =
  | { readonly outcome: "written" }
  | { readonly outcome: "discarded" }
  | { readonly outcome: "refused"; readonly refusal: OutputRefusal };

/** What the caller answers once the staging directory holds the packages. */
export type FinishAnswer = "commit" | "discard";

/** The staging directory of `out` for this process. */
export function stagingDirectory(out: string): string {
  return path.join(path.dirname(out), `${STAGING_PREFIX}${path.basename(out)}.${process.pid}${STAGING_SUFFIX}`);
}

function outputProblem(problem: OutputProblem, at: string): OutputRefusal {
  return { rule: "install-output", problem, path: at };
}

function refused(problem: OutputProblem, at: string): StagingResult {
  return { outcome: "refused", refusal: outputProblem(problem, at) };
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function matches(form: { readonly pattern: RegExp; readonly maxLength: number }, value: string): boolean {
  return value.length <= form.maxLength && form.pattern.test(value);
}

/** Whether a path exists, by `lstat`, so a dangling link exists; any error but its absence is raised. */
function exists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return false;
  }
}

/** Whether `name` in the parent is a staging directory of an `--out` named `base`, of any process. */
function isStagingOf(name: string, base: string): boolean {
  const prefix = `${STAGING_PREFIX}${base}.`;
  if (!name.startsWith(prefix) || !name.endsWith(STAGING_SUFFIX)) return false;
  return /^[0-9]+$/.test(name.slice(prefix.length, -STAGING_SUFFIX.length));
}

/**
 * The refusal of `out`'s parent and of `out` before anything is created, or null when the run may start; the
 * installer also asks it before it fetches anything, so a run that cannot write says so with its other refusals.
 */
export function outputRefusal(out: string): OutputRefusal | null {
  const parent = path.dirname(out);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(parent);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return outputProblem("parent-missing", parent);
  }
  if (!stats.isDirectory()) return outputProblem("parent-not-a-directory", parent);
  if (exists(out)) return outputProblem("out-exists", out);
  const leftover = fs.readdirSync(parent).find((name) => isStagingOf(name, path.basename(out)));
  return leftover === undefined ? null : outputProblem("leftover-staging", path.join(parent, leftover));
}

/** What an owned `--out`'s clearing removed: the path, whether it was `--out` or a leftover, and its kind. */
export interface OwnedRemoval {
  readonly path: string;
  readonly was: "out" | "leftover-staging";
  /** `other` is anything neither a link nor a directory: a file, or a special file. */
  readonly kind: "directory" | "link" | "other";
}

/**
 * The installer's `--owned-out`: `out` and its staging directories belong to this installer alone (the chart's init
 * container on the pod's emptyDir), so whatever is at `out` and every staging leftover of `out`, of any process, is an
 * earlier run's. Each is removed, `out` first and then the leftovers in name order, a link as the link itself, and
 * named in the answer; no other entry of the parent is read or touched. A missing parent, or one that is not a
 * directory, answers no removal, so the output check refuses it as before; a failed removal is raised.
 */
export function clearOwnedOutput(out: string): readonly OwnedRemoval[] {
  const parent = path.dirname(out);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(parent);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return [];
  }
  if (!stats.isDirectory()) return [];
  const leftovers = fs
    .readdirSync(parent)
    .filter((name) => isStagingOf(name, path.basename(out)))
    .sort()
    .map((name) => ({ target: path.join(parent, name), was: "leftover-staging" as const }));
  const removals: OwnedRemoval[] = [];
  for (const { target, was } of [{ target: out, was: "out" as const }, ...leftovers]) {
    if (!exists(target)) continue;
    const found = fs.lstatSync(target);
    const kind = found.isSymbolicLink() ? "link" : found.isDirectory() ? "directory" : "other";
    fs.rmSync(target, { recursive: true });
    removals.push({ path: target, was, kind });
  }
  return removals;
}

/** Writes `bytes` to a new file at `target`, which must not exist. */
function writeNewFile(target: string, bytes: Uint8Array): void {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: DIRECTORY_MODE });
  const descriptor = fs.openSync(target, "wx", FILE_MODE);
  try {
    let written = 0;
    while (written < bytes.length) written += fs.writeSync(descriptor, bytes, written);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Writes each package under `<staging>/<name>/<version>/`. */
function writePackages(staging: string, packages: readonly StagedPackage[]): void {
  for (const pkg of packages) {
    const root = path.join(staging, ...pkg.name.split("/"), pkg.version);
    fs.mkdirSync(root, { recursive: true, mode: DIRECTORY_MODE });
    for (const entry of pkg.entries) {
      const target = path.join(root, ...entry.path.split("/"));
      if (entry.kind === "directory") fs.mkdirSync(target, { recursive: true, mode: DIRECTORY_MODE });
      else writeNewFile(target, entry.bytes);
    }
  }
}

/**
 * Syncs the file or directory at `target` to its storage, through a descriptor opened with `flags`: `r+` for a file,
 * since Windows flushes no file opened for reading alone (`EPERM`), and `r` for a directory, which opens no other way.
 */
function syncPath(target: string, flags: "r" | "r+"): void {
  const descriptor = fs.openSync(target, flags);
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

/**
 * Whether a directory is synced on `platform`: on every one but Windows, which flushes no handle opened for reading
 * alone (`EPERM`), the only way Node.js opens a directory.
 */
export function directorySyncs(platform: NodeJS.Platform): boolean {
  return platform !== "win32";
}

/**
 * Syncs every file of the staging tree, then, where `directorySyncs` holds, every directory, the deepest first, then
 * the staging directory.
 */
function syncTree(staging: string): void {
  const entries = fs.readdirSync(staging, { recursive: true, withFileTypes: true });
  const full = (entry: fs.Dirent) => path.join(entry.parentPath, entry.name);
  for (const entry of entries) if (!entry.isDirectory()) syncPath(full(entry), "r+");
  const directories = entries.filter((entry) => entry.isDirectory()).map(full);
  const synced = directorySyncs(process.platform) ? [...directories.sort((a, b) => b.length - a.length), staging] : [];
  for (const directory of synced) syncPath(directory, "r");
}

/** Fills, finishes and renames the staging directory; leaves its removal to the caller. */
async function fillAndCommit(
  out: string,
  staging: string,
  packages: readonly StagedPackage[],
  finish: (staging: string) => Promise<FinishAnswer>,
  isSynced: boolean,
): Promise<StagingResult> {
  writePackages(staging, packages);
  if ((await finish(staging)) === "discard") return { outcome: "discarded" };
  if (isSynced) syncTree(staging);
  if (exists(out)) return refused("out-exists", out);
  try {
    fs.renameSync(staging, out);
  } catch (error) {
    if (!targetTaken(error, out)) throw error;
    return refused("out-exists", out);
  }
  if (isSynced && directorySyncs(process.platform)) syncPath(path.dirname(out), "r");
  return { outcome: "written" };
}

/**
 * Writes `packages` into `out` through a staging directory beside it, renamed to `out` only once `finish` answers
 * `"commit"`; or refuses, or discards, with nothing written. Any error not the operator's input is raised, after the
 * staging directory this run created is removed. `packages` come from the set reader and the tar reader, so each name
 * and version is in its npm form and each entry's path is below the package; a name or version outside its form is
 * raised before anything is created. `isSynced` false leaves every sync out.
 */
export async function writeProviderDirectory(
  out: string,
  packages: readonly StagedPackage[],
  finish: (staging: string) => Promise<FinishAnswer>,
  isSynced = true,
): Promise<StagingResult> {
  for (const pkg of packages) {
    if (!matches(PACKAGE_NAME_FORM, pkg.name) || !matches(PACKAGE_VERSION_FORM, pkg.version)) {
      throw new Error(`${pkg.name}@${pkg.version} is not a package name and an exact version`);
    }
  }
  const refusal = outputRefusal(out);
  if (refusal !== null) return { outcome: "refused", refusal };
  const staging = stagingDirectory(out);
  try {
    fs.mkdirSync(staging, { mode: DIRECTORY_MODE });
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST") return refused("leftover-staging", staging);
    if (!UNWRITABLE_CODES.has(code)) throw error;
    return refused("parent-unwritable", path.dirname(out));
  }
  let result: StagingResult;
  try {
    result = await fillAndCommit(out, staging, packages, finish, isSynced);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  if (result.outcome !== "written") fs.rmSync(staging, { recursive: true, force: true });
  return result;
}
