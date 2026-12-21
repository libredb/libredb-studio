#!/usr/bin/env bun
/**
 * The bundled step: writes Studio's bundled providers directory, the `providers/` a server payload ships beside
 * `server.js` (docs/DISTRIBUTION.md, "Bundled providers directory"). The server reads it from
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` (src/lib/provider-host/providers-dir.ts) and admits its packages before the
 * operator's.
 *
 * Which packages a distribution bundles is distribution data outside core, read by the bundled set
 * (scripts/bundled-set.mjs): the list `distribution/bundled/package.json` (`BUNDLED_LIST`), the manifest of the bundled
 * install, whose `dependencies` name each provider package by its npm name at an exact version, its lockfile
 * `distribution/bundled/bun.lock` (`BUNDLED_LOCKFILE`), and the variants file `distribution/bundled-providers.json`,
 * whose `variants` are the packing policy of a distribution that bundles the same packages with less native code: an
 * object from a variant's name to an object whose one key, `withoutNative`, names listed packages, each of which that
 * variant ships without its native files (step 6). So a build file names a variant, never a package.
 *
 * `buildBundledProviders(options)`:
 * 1. reads the list and the variants (`bundledList`); a refused list, and a variant `options.variant` names that the
 *    variants file does not hold, each write nothing;
 * 2. holds the output directory to exist, be a directory, be empty and lie outside the repository's real path or inside
 *    its `node_modules/.cache/`, which git ignores and where scripts/next-with-seed-assets.mjs keeps a checkout's, each
 *    failure one sentence, and nothing written;
 * 3. installs the list into a new directory under `options.temporaryRoot`: it copies the list and its lockfile there,
 *    a missing lockfile being one sentence, and runs `options.install`, the frozen install of the lockfile
 *    (`bunInstall`: `bun install --frozen-lockfile --ignore-scripts --linker=hoisted`), with the target flags
 *    `installFlags` answers for `options.installTargets`; a non-zero exit is one sentence, the install's own output
 *    naming the package. The directory is removed when the step ends, whatever it answers, so no install state is
 *    kept in the checkout or beside it. The frozen install refuses a lockfile that disagrees with the list, and checks
 *    each tarball's integrity where it downloads one, so a run from an empty cache, every image stage and CI runner,
 *    installs exactly the locked bytes;
 * 4. checks the installed tree before anything is placed (`installedRefusals`), each failure one sentence naming the
 *    package: every listed package present at its listed version; no `@libredb/provider-*` package the list does not
 *    name; every other top-level package one a listed package's manifest names as a native package
 *    (`runtime.native[].package`) at its `version`; nothing else;
 * 5. places each listed package, copying `node_modules/<name>/` to `<out>/<name>/<version>/`, never linking or
 *    moving, since the installed files are links into the package manager's cache, and then its native files
 *    (`placeNativeFiles`): for each native package its manifest declares that the install holds, each declared
 *    target's `file` and each of its `libraries` is copied from the one file of the native package whose base name is
 *    the declared path's; no such file, or more than one, is one sentence naming the package, the file and the target.
 *    A native package the install does not hold, another platform's, leaves its targets absent;
 * 6. keeps, of each placed package whose manifest declares `runtime.native`, only the native files of the targets
 *    `options.nativeFiles` states (`keepNativeFiles`), a target's native files being its addon, `file`, and the shared
 *    libraries the addon loads from beside it, `libraries`, which go with it since a library no addon loads is dead
 *    weight: `"all"` keeps every one, `"none"` removes every declared target's files, and `{ targets }` removes the files
 *    of each declared target whose name, `<os>-<cpu>` with `-<libc>` where the target states one, is not stated. A
 *    stated target no package declares is no error, since a package without native code has none to keep. So a channel
 *    ships only the addons its platforms load, and admission admits a declared addon that is absent
 *    (src/lib/provider-host/admission.ts, step 8). A declared target that is not an object of a string `os` and `cpu`, a
 *    `file` in the schema's form (a package-relative POSIX path with no dot segment, so no copy or removal reaches
 *    outside the package) and, where it states `libraries`, a list of paths in the same form, is one sentence naming
 *    the package, and no lock is written. Each package `options.withoutNative` names, by its npm name, loses every
 *    declared target's files whatever `options.nativeFiles` states, so a channel that serves one package's engine
 *    without its native code still ships another package's addons; a name the list does not name, or one whose package
 *    declares no `runtime.native`, is one sentence naming it, so a stale name in a channel's command line fails its
 *    build, and no lock is written. `options.variant` names a variant whose `withoutNative` packages join the names
 *    `options.withoutNative` gives, and a variant package that declares no `runtime.native` is refused as a
 *    `--without-native` name is, so a channel whose policy is data (the alpine-slim image's, whose musl runtime lacks
 *    what one package's addons link) states it by the variant's name alone;
 * 7. requires, where `options.nativeFiles` states targets, every declared target whose name is stated, of a package
 *    `options.withoutNative` does not name, to hold its `file` and each of its `libraries` as a regular file
 *    (`requireNativeFiles`); each missing one is one sentence naming the package, the file and the target, since the
 *    install then held no native package for that target, and no lock is written. Under `"all"` and `"none"` nothing
 *    is required. Each kept file of a stated target is printed on standard output as
 *    `native <name> <version> <target> <file>`, the lines in code unit order, so a build log shows what a channel ships;
 * 8. writes the lock with the lock command's own `main(["--dir", out])` (scripts/providers-lock.ts), so the shipped lock
 *    is written exactly as an operator's is, its digests over the addons kept; the lock command prints its own refusal,
 *    and a non-zero exit is one more sentence naming it;
 * 9. admits the directory it wrote with the server's own boot admission, in a process of its own
 *    (scripts/bundled-admission.ts), so the step judges a package exactly as the server's boot will and leaves no
 *    admitted package registered in its caller's process; every package admission refuses is one sentence naming it,
 *    and the lock is removed, so a refused directory holds no lock.
 * The bundled lock carries no grant: a bundled package's grants are each engine's `grants` member in its own manifest,
 * reviewed with the manifest's change, and boot refuses a bundled lock whose
 * entry holds one (`readBundledProvidersLock`, src/lib/provider-host/providers-lock.ts).
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `--out <absolute directory>`, once, with either `--native-target <os>-<cpu>[-<libc>]`
 * repeated without a repeat, each part in the manifest schema's vocabulary (`$defs.targetOs`, `targetCpu`,
 * `targetLibc`), or `--no-native-files` once, or neither, which keeps every addon, and, but beside `--no-native-files`,
 * which already removes every one, `--without-native <package name>` repeated without a repeat and `--variant <name>`
 * at most once, the name in the variants file's form of a variant's name (`bundledArguments`). The command installs
 * for the targets it states, and with none stated runs the plain install, the running platform's.
 * It runs under Bun, since the install is Bun's. Callers: scripts/build-standalone-payload.sh, into the payload's
 * `providers/`, scripts/build-desktop-appimage.sh, into the glibc-only directory the AppImage stages in place of the
 * payload's, scripts/next-with-seed-assets.mjs, into a directory per input digest under the checkout's
 * `node_modules/.cache/`, the bundled-providers
 * stage of each image's Dockerfile, which the runner stage copies to `/app/providers`, and the published library's
 * stage step (`stageLibraryProviders` in scripts/library-providers.ts), which copies it into the library's staging
 * directory. The payload, AppImage and image callers state their targets, so step 7 requires their files; the checkout
 * run keeps every addon its platform's install holds, and the library's stage step keeps every addon of the targets it
 * installs for (`LIBRARY_INSTALL_TARGETS`); nothing is required of either.
 *
 * Run: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { decodeJson, MANIFEST_FILE_NAME } from "../src/lib/provider-host/provider-artifact";
import { LOCK_FILE_NAME } from "../src/lib/provider-host/providers-lock-format";
import { main as lockMain } from "./providers-lock";
import {
  BUNDLED_LIST,
  BUNDLED_LOCKFILE,
  bundledList,
  type ListedPackage,
  type ListRead,
  VARIANT_NAME,
} from "./bundled-set.mjs";

export { BUNDLED_LIST };

const USAGE =
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]";
const PREFIX = "bundled-providers";

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The provider packages the list under `root` names, at their versions, and its variants, as the bundled set reads them
 * (`bundledList` in scripts/bundled-set.mjs); see the module's docblock.
 */
export function bundledProviderPackages(root: string): ListRead {
  return bundledList(root);
}

/**
 * The frozen install of the list and lockfile copied into `directory`, run with the target flags `flags` and the
 * environment `environment`; it answers the install's exit status, null when a signal ended it.
 */
export type BundledInstall = (
  directory: string,
  flags: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
) => number | null;

/** The environment `environment` as a child process takes it: each variable that has a value. */
export function childEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/**
 * The bundled install: `bun install --frozen-lockfile --ignore-scripts --linker=hoisted` and `flags` in `directory`,
 * with the Bun that runs this step. No lifecycle script runs, since a provider package and its native packages ship
 * built files; the linker is stated, since the layout the step reads is the hoisted one. Its output is written to
 * standard error, so standard output holds the step's own lines.
 */
export const bunInstall: BundledInstall = (directory, flags, environment) => {
  const installed = Bun.spawnSync({
    cmd: [process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--linker=hoisted", ...flags],
    cwd: directory,
    env: childEnvironment(environment),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  process.stderr.write(installed.stdout);
  return installed.exitCode;
};

/** What the bundled step needs. */
export interface BundledOptions {
  /** The repository's real path: its list names the packages, and nothing is written inside it. */
  readonly repositoryRoot: string;
  /**
   * An existing empty directory outside the repository, or inside its node_modules/.cache: the bundled providers
   * directory to write.
   */
  readonly out: string;
  /** An existing directory outside the repository, where the step makes its install directory. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the install and to the admission. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The install; `bunInstall` but in a test, which hands one that writes a planted tree. */
  readonly install: BundledInstall;
  /** The native targets, each `<os>-<cpu>[-<libc>]`, whose native packages the install fetches; see `installFlags`. */
  readonly installTargets: readonly string[];
  /** Which declared native addons the directory keeps; see the module's docblock, step 6. */
  readonly nativeFiles: NativeFiles;
  /** The package names whose every declared native file the directory leaves out; see the module's docblock, step 6. */
  readonly withoutNative: readonly string[];
  /** The variant whose packages also leave out every declared native file, or none; see step 6. */
  readonly variant: string | undefined;
}

/**
 * Which declared native addons a bundled providers directory keeps: every one, none, or those of the stated targets,
 * each named `<os>-<cpu>` or `<os>-<cpu>-<libc>`.
 */
export type NativeFiles = "all" | "none" | { readonly targets: readonly string[] };

/** The manifest schema's `$defs`. */
const SCHEMA_DEFINITIONS = (
  JSON.parse(MANIFEST_SCHEMA_TEXT) as {
    $defs: Record<
      string,
      { enum: string[]; properties: Record<string, { pattern: string; items: { pattern: string } }> }
    >;
  }
).$defs;

/** The manifest schema's vocabulary of one part of a native target, `$defs.<name>.enum`. */
function targetVocabulary(name: "targetOs" | "targetCpu" | "targetLibc"): readonly string[] {
  return SCHEMA_DEFINITIONS[name].enum;
}

/** The manifest schema's form of a native target's `file`: a package-relative POSIX path with no dot segment. */
const NATIVE_FILE = new RegExp(SCHEMA_DEFINITIONS.nativeTarget.properties.file.pattern);

/** The manifest schema's form of each of a native target's `libraries`: a package-relative POSIX path, no dot segment. */
const NATIVE_LIBRARY = new RegExp(SCHEMA_DEFINITIONS.nativeTarget.properties.libraries.items.pattern);

/** Whether `name` is `<os>-<cpu>` or `<os>-<cpu>-<libc>` in the manifest schema's vocabulary. */
function isTargetName(name: string): boolean {
  const [targetOs, cpu, libc, ...rest] = name.split("-");
  return (
    rest.length === 0 &&
    targetVocabulary("targetOs").includes(targetOs as string) &&
    targetVocabulary("targetCpu").includes(cpu as string) &&
    (libc === undefined || targetVocabulary("targetLibc").includes(libc))
  );
}

/**
 * The install's target flags for the native targets `targets`, each a name `isTargetName` holds: none for no target, so
 * the install selects the running platform's native packages; otherwise `--os`, `--cpu` and `--libc`, each the one
 * value every target states, or `*` where they differ, and `--libc=*` where any target states no libc. So the install
 * fetches the native packages of every stated target, and of no platform none of them needs but the ones the
 * wildcards also reach, which `keepNativeFiles` then removes.
 */
export function installFlags(targets: readonly string[]): readonly string[] {
  if (targets.length === 0) return [];
  const parts = targets.map((name) => name.split("-"));
  const shared = (index: number): string => {
    const values = new Set(parts.map((part) => part[index]));
    const [only] = values;
    return values.size === 1 && only !== undefined ? only : "*";
  };
  return [`--os=${shared(0)}`, `--cpu=${shared(1)}`, `--libc=${shared(2)}`];
}

/** The output directory and the native files the command line states, or undefined when it is not the usage. */
export function bundledArguments(
  argv: readonly string[],
):
  | { out: string; nativeFiles: NativeFiles; withoutNative: readonly string[]; variant: string | undefined }
  | undefined {
  let out: string | undefined;
  let variant: string | undefined;
  let none = false;
  const targets: string[] = [];
  const withoutNative: string[] = [];
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]];
    if (flag === "--no-native-files") {
      if (none) return undefined;
      none = true;
      index -= 1;
    } else if (flag === "--out" && value !== undefined && out === undefined && path.isAbsolute(value)) {
      out = value;
    } else if (flag === "--native-target" && value !== undefined && isTargetName(value) && !targets.includes(value)) {
      targets.push(value);
    } else if (flag === "--without-native" && value !== undefined && value !== "" && !withoutNative.includes(value)) {
      withoutNative.push(value);
    } else if (flag === "--variant" && value !== undefined && VARIANT_NAME.test(value) && variant === undefined) {
      variant = value;
    } else {
      return undefined;
    }
  }
  if (out === undefined || (none && (targets.length > 0 || withoutNative.length > 0 || variant !== undefined))) {
    return undefined;
  }
  return { out, nativeFiles: none ? "none" : targets.length > 0 ? { targets } : "all", withoutNative, variant };
}

/** The `runtime.native` the manifest of the placed package at `directory` states, undefined where it states none. */
function declaredNative(directory: string): unknown {
  const manifest = decodeJson(fs.readFileSync(path.join(directory, MANIFEST_FILE_NAME)))?.value;
  const runtime = isObject(manifest) ? manifest.runtime : undefined;
  return isObject(runtime) ? runtime.native : undefined;
}

/** A declared native target's name: `<os>-<cpu>`, with `-<libc>` where it states one; see the module's docblock, step 6. */
export function nativeTargetName(target: {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
}): string {
  return target.libc === undefined ? `${target.os}-${target.cpu}` : `${target.os}-${target.cpu}-${target.libc}`;
}

/** A declared native target of a package: its name, `<os>-<cpu>[-<libc>]`, and its addon and libraries. */
interface DeclaredTarget {
  readonly name: string;
  readonly files: readonly string[];
}

/** A native package a package's manifest declares: its npm name, its exact version and its targets, in order. */
interface DeclaredNativePackage {
  readonly name: string;
  readonly version: string;
  readonly targets: readonly DeclaredTarget[];
}

/**
 * The native packages the manifest of the package at `directory` declares, in its order, or the refusal of a
 * declaration the step cannot read; see the module's docblock, step 6.
 */
function declaredNativePackages(directory: string, label: string): readonly DeclaredNativePackage[] | string {
  const native = declaredNative(directory);
  if (native === undefined) return [];
  const refusal = `${PREFIX}: ${label}: its manifest's runtime.native is not a list of packages, each stating a string package and version, whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries`;
  if (!Array.isArray(native)) return refusal;
  const declared: DeclaredNativePackage[] = [];
  for (const nativePackage of native) {
    if (!isObject(nativePackage)) return refusal;
    const { package: name, version, targets } = nativePackage;
    if (typeof name !== "string" || typeof version !== "string" || !Array.isArray(targets)) return refusal;
    const declaredTargets: DeclaredTarget[] = [];
    for (const target of targets) {
      if (!isObject(target)) return refusal;
      const { os: targetOs, cpu, libc, file, libraries = [] } = target;
      if (typeof targetOs !== "string" || typeof cpu !== "string") return refusal;
      if (typeof file !== "string" || !NATIVE_FILE.test(file)) return refusal;
      if (libc !== undefined && typeof libc !== "string") return refusal;
      if (!Array.isArray(libraries)) return refusal;
      if (!libraries.every((library) => typeof library === "string" && NATIVE_LIBRARY.test(library))) return refusal;
      declaredTargets.push({
        name: nativeTargetName({ os: targetOs, cpu, libc }),
        files: [file, ...(libraries as string[])],
      });
    }
    declared.push({ name, version, targets: declaredTargets });
  }
  return declared;
}

/**
 * The native targets the manifest of the package at `directory` declares, in its order, or the refusal of a
 * declaration the step cannot read; see the module's docblock, step 6.
 */
function declaredTargets(directory: string, label: string): readonly DeclaredTarget[] | string {
  const declared = declaredNativePackages(directory, label);
  return typeof declared === "string" ? declared : declared.flatMap((nativePackage) => nativePackage.targets);
}

/**
 * Removes from the placed package at `directory` each declared native file `nativeFiles` does not keep, a target's
 * addon and its libraries together; see the module's docblock, step 6. Answers the refusal of a declared target it
 * cannot read, or undefined.
 */
export function keepNativeFiles(directory: string, label: string, nativeFiles: NativeFiles): string | undefined {
  if (nativeFiles === "all") return undefined;
  const declared = declaredTargets(directory, label);
  if (typeof declared === "string") return declared;
  for (const target of declared) {
    if (nativeFiles !== "none" && nativeFiles.targets.includes(target.name)) continue;
    for (const removed of target.files) fs.rmSync(path.join(directory, ...removed.split("/")), { force: true });
  }
  return undefined;
}

/** A native file a bundled package keeps: the target its manifest declares it for and its package-relative path. */
export interface KeptNativeFile {
  readonly target: string;
  readonly file: string;
}

/**
 * The native files the placed package at `directory` keeps for the targets `nativeFiles` states, each of which must be
 * a regular file there, or the refusal of each that is not; see the module's docblock, step 7. Under `"all"` and
 * `"none"` nothing is required and nothing is answered.
 */
export function requireNativeFiles(
  directory: string,
  label: string,
  nativeFiles: NativeFiles,
): { readonly kept: readonly KeptNativeFile[]; readonly refusals: readonly string[] } {
  if (nativeFiles === "all" || nativeFiles === "none") return { kept: [], refusals: [] };
  const declared = declaredTargets(directory, label);
  if (typeof declared === "string") return { kept: [], refusals: [declared] };
  const kept: KeptNativeFile[] = [];
  const refusals: string[] = [];
  for (const target of declared) {
    if (!nativeFiles.targets.includes(target.name)) continue;
    for (const file of target.files) {
      const stat = fs.lstatSync(path.join(directory, ...file.split("/")), { throwIfNoEntry: false });
      if (stat?.isFile() === true) {
        kept.push({ target: target.name, file });
      } else {
        refusals.push(
          `${PREFIX}: ${label}: it holds no ${file}, which its manifest declares for the target ${target.name}; the install held no native package for that target`,
        );
      }
    }
  }
  return { kept, refusals };
}

/** A listed package placed in the output directory: its name, its version and its directory there. */
interface PlacedPackage {
  readonly name: string;
  readonly version: string;
  readonly directory: string;
}

/**
 * Why the package name `name` cannot leave out its native files, that no placed package bears it or that its package
 * declares no `runtime.native`, or undefined; see the module's docblock, step 6.
 */
function withoutNativeRefusal(placed: readonly PlacedPackage[], name: string): string | undefined {
  const pkg = placed.find((candidate) => candidate.name === name);
  if (pkg === undefined) return "the bundled list names no package of that name";
  if (declaredNative(pkg.directory) === undefined) {
    return `the package ${pkg.name} ${pkg.version} declares no runtime.native`;
  }
  return undefined;
}

/** Whether `inner` is `outer` or lies inside it; both are real paths. */
function liesInside(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * The real path of the output directory `out`, which must exist, be an empty directory and lie outside the repository
 * or inside its `node_modules/.cache/`.
 */
function outputDirectory(out: string, repositoryRoot: string): { real: string } | string {
  const refuse = (why: string): string => `${PREFIX}: ${out}: the output directory ${why}`;
  let real: string;
  try {
    real = fs.realpathSync.native(out);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return refuse("does not exist");
  }
  if (!fs.statSync(real).isDirectory()) return refuse("is not a directory");
  if (fs.readdirSync(real).length > 0) return refuse("is not empty");
  const cache = path.join(repositoryRoot, "node_modules", ".cache");
  if (liesInside(real, repositoryRoot) && !(real !== cache && liesInside(real, cache))) {
    return refuse(`lies inside the repository ${repositoryRoot}`);
  }
  return { real };
}

/** The `version` the package.json of the installed package at `directory` states, undefined where it states none. */
function installedVersion(directory: string): string | undefined {
  const manifest = decodeJson(fs.readFileSync(path.join(directory, "package.json")))?.value;
  return isObject(manifest) && typeof manifest.version === "string" ? manifest.version : undefined;
}

/** The names of the top-level packages of the installed `node_modules`, a scoped one as `@<scope>/<name>`, sorted. */
function installedNames(nodeModules: string): readonly string[] {
  if (!fs.existsSync(nodeModules)) return [];
  return fs
    .readdirSync(nodeModules)
    .flatMap((entry) =>
      entry.startsWith("@") ? fs.readdirSync(path.join(nodeModules, entry)).map((name) => `${entry}/${name}`) : [entry],
    )
    .sort();
}

/**
 * The refusals of the installed tree under `nodeModules` against the listed `packages`, each one sentence naming the
 * package; none for the tree step 4 of the module's docblock holds.
 */
export function installedRefusals(nodeModules: string, packages: readonly ListedPackage[]): readonly string[] {
  const refusals: string[] = [];
  const names = installedNames(nodeModules);
  /** The native packages the installed listed packages declare, each name with the version its manifest pins. */
  const natives = new Map<string, string>();
  for (const { name, version } of packages) {
    const directory = path.join(nodeModules, ...name.split("/"));
    if (!names.includes(name)) {
      refusals.push(`${PREFIX}: ${name} ${version}: the install holds no package of that name`);
      continue;
    }
    const installed = installedVersion(directory);
    if (installed !== version) {
      refusals.push(
        `${PREFIX}: ${name} ${version}: the install holds it at ${installed === undefined ? "no version" : installed}, and the list states ${version}`,
      );
      continue;
    }
    const declared = declaredNativePackages(directory, `${name} ${version}`);
    if (typeof declared === "string") {
      refusals.push(declared);
      continue;
    }
    for (const nativePackage of declared) natives.set(nativePackage.name, nativePackage.version);
  }
  const listed = new Set(packages.map((pkg) => pkg.name));
  for (const name of names) {
    if (listed.has(name)) continue;
    if (name.startsWith("@libredb/provider-")) {
      refusals.push(`${PREFIX}: ${name}: the install holds this provider package, which the list does not name`);
      continue;
    }
    const pinned = natives.get(name);
    if (pinned === undefined) {
      refusals.push(
        `${PREFIX}: ${name}: the install holds this package, which no listed package's manifest declares as a native package`,
      );
      continue;
    }
    const installed = installedVersion(path.join(nodeModules, ...name.split("/")));
    if (installed !== pinned) {
      refusals.push(
        `${PREFIX}: ${name}: the install holds it at ${installed === undefined ? "no version" : installed}, and a listed package's manifest declares it at ${pinned}`,
      );
    }
  }
  return refusals;
}

/** Every regular file under `directory`, by its base name, each with its POSIX path relative to `directory`. */
function filesByBaseName(directory: string): ReadonlyMap<string, readonly string[]> {
  const byBase = new Map<string, string[]>();
  for (const entry of fs.readdirSync(directory, { recursive: true }) as string[]) {
    if (!fs.lstatSync(path.join(directory, entry)).isFile()) continue;
    const relative = entry.split(path.sep).join("/");
    const base = path.posix.basename(relative);
    byBase.set(base, [...(byBase.get(base) ?? []), relative]);
  }
  return byBase;
}

/**
 * Copies into the placed package `placed` each declared native file of each native package its manifest declares that
 * the install under `nodeModules` holds, from the one file of that native package whose base name is the declared
 * path's; answers the refusal of each file it cannot place, or of a declaration it cannot read. See the module's
 * docblock, step 5.
 */
export function placeNativeFiles(placed: PlacedPackage, nodeModules: string): readonly string[] {
  const label = `${placed.name} ${placed.version}`;
  const declared = declaredNativePackages(placed.directory, label);
  if (typeof declared === "string") return [declared];
  const refusals: string[] = [];
  for (const nativePackage of declared) {
    const source = path.join(nodeModules, ...nativePackage.name.split("/"));
    if (!fs.existsSync(source)) continue;
    const byBase = filesByBaseName(source);
    for (const target of nativePackage.targets) {
      for (const file of target.files) {
        const base = path.posix.basename(file);
        const matches = byBase.get(base) ?? [];
        const named = `${PREFIX}: ${label}: the native package ${nativePackage.name} ${nativePackage.version}`;
        const declaredAs = `which the manifest declares as ${file} for the target ${target.name}`;
        if (matches.length !== 1) {
          refusals.push(
            matches.length === 0
              ? `${named} holds no file named ${base}, ${declaredAs}`
              : `${named} holds ${matches.length} files named ${base} (${matches.join(", ")}), so none is the one ${declaredAs}`,
          );
          continue;
        }
        const into = path.join(placed.directory, ...file.split("/"));
        fs.mkdirSync(path.dirname(into), { recursive: true });
        fs.copyFileSync(path.join(source, ...(matches[0] as string).split("/")), into);
      }
    }
  }
  return refusals;
}

/** The admission's script, run in a process of its own; see the module's docblock, step 9. */
const ADMISSION_SCRIPT = path.join(import.meta.dir, "bundled-admission.ts");

/**
 * Installs the list under `repositoryRoot` into the empty directory `directory`, step 3 of the module's docblock: copies
 * the list and its lockfile there and runs `install` with `flags`. Answers undefined when the install exited 0, and
 * otherwise one sentence, without the command's prefix, naming the missing lockfile or the install's exit status. The
 * provenance check (scripts/bundled-provenance.ts) installs through it too, so it audits what the step installs.
 */
export function installBundledList(
  repositoryRoot: string,
  directory: string,
  install: BundledInstall,
  flags: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const listFile = path.join(repositoryRoot, ...BUNDLED_LIST.split("/"));
  const lockfile = path.join(repositoryRoot, ...BUNDLED_LOCKFILE.split("/"));
  if (!fs.existsSync(lockfile)) return `${lockfile}: the list's lockfile is missing`;
  fs.copyFileSync(listFile, path.join(directory, "package.json"));
  fs.copyFileSync(lockfile, path.join(directory, path.posix.basename(BUNDLED_LOCKFILE)));
  const status = install(directory, flags, environment);
  if (status !== 0) {
    return `${directory}: the frozen install of ${BUNDLED_LOCKFILE} exited with ${status}, its reason printed above`;
  }
  return undefined;
}

/**
 * Installs, checks, places, keeps, requires, locks and admits the listed packages into the output directory `out`; see
 * steps 3 to 9 of the module's docblock. Answers every refusal.
 */
function installAndPlace(
  options: BundledOptions,
  packages: readonly ListedPackage[],
  withoutNative: ReadonlySet<string>,
  out: string,
  install: string,
): readonly string[] {
  const uninstalled = installBundledList(
    options.repositoryRoot,
    install,
    options.install,
    installFlags(options.installTargets),
    options.environment,
  );
  if (uninstalled !== undefined) return [`${PREFIX}: ${uninstalled}`];
  const nodeModules = path.join(install, "node_modules");
  const unfit = installedRefusals(nodeModules, packages);
  if (unfit.length > 0) return unfit;
  const placed: PlacedPackage[] = packages.map(({ name, version }) => {
    const directory = path.join(out, ...name.split("/"), version);
    fs.cpSync(path.join(nodeModules, ...name.split("/")), directory, { recursive: true });
    return { name, version, directory };
  });
  const unplaced = placed.flatMap((pkg) => placeNativeFiles(pkg, nodeModules));
  if (unplaced.length > 0) return unplaced;
  const unnamed = [...withoutNative].flatMap((name) => {
    const why = withoutNativeRefusal(placed, name);
    if (why === undefined) return [];
    return [
      options.withoutNative.includes(name)
        ? `${PREFIX}: --without-native ${name}: ${why}`
        : `${PREFIX}: --variant ${options.variant}: ${why}`,
    ];
  });
  if (unnamed.length > 0) return unnamed;
  const nativeFilesOf = (pkg: PlacedPackage): NativeFiles =>
    withoutNative.has(pkg.name) ? "none" : options.nativeFiles;
  const unread = placed.flatMap(
    (pkg) => keepNativeFiles(pkg.directory, `${pkg.name} ${pkg.version}`, nativeFilesOf(pkg)) ?? [],
  );
  if (unread.length > 0) return unread;
  const lines: string[] = [];
  const missing: string[] = [];
  for (const pkg of placed) {
    const label = `${pkg.name} ${pkg.version}`;
    const required = requireNativeFiles(pkg.directory, label, nativeFilesOf(pkg));
    missing.push(...required.refusals);
    lines.push(...required.kept.map(({ target, file }) => `native ${label} ${target} ${file}`));
  }
  if (missing.length > 0) return missing;
  for (const line of lines.sort()) console.log(line);
  const locked = lockMain(["--dir", out]);
  if (locked !== 0) return [`${PREFIX}: ${out}: the lock command exited with ${locked}`];
  const admitted = Bun.spawnSync({
    cmd: [process.execPath, ADMISSION_SCRIPT, out],
    cwd: path.dirname(import.meta.dir),
    env: childEnvironment(options.environment),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  if (admitted.exitCode === 0) return [];
  fs.rmSync(path.join(out, LOCK_FILE_NAME), { force: true });
  const refusals = admitted.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith(`${PREFIX}: `));
  return refusals.length > 0
    ? refusals
    : [`${PREFIX}: ${out}: the admission exited with ${admitted.exitCode}, its reason printed above`];
}

/** Installs, places, locks and admits the listed packages into `options.out`; see the module's docblock. */
export function buildBundledProviders(options: BundledOptions): { readonly refusals: readonly string[] } {
  const listed = bundledProviderPackages(options.repositoryRoot);
  if (!listed.ok) return { refusals: [listed.refusal] };
  const variantNames = options.variant === undefined ? [] : listed.variants.get(options.variant);
  if (variantNames === undefined) {
    return { refusals: [`${PREFIX}: --variant ${options.variant}: the variants file holds no variant of that name`] };
  }
  const out = outputDirectory(options.out, options.repositoryRoot);
  if (typeof out === "string") return { refusals: [out] };
  const install = fs.mkdtempSync(path.join(options.temporaryRoot, "libredb-bundled-install-"));
  try {
    const withoutNative = new Set([...options.withoutNative, ...variantNames]);
    return { refusals: installAndPlace(options, listed.packages, withoutNative, out.real, install) };
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[]): number {
  const stated = bundledArguments(argv);
  if (stated === undefined) {
    console.error(USAGE);
    return 2;
  }
  const { refusals } = buildBundledProviders({
    repositoryRoot: fs.realpathSync.native(path.resolve(import.meta.dir, "..")),
    out: stated.out,
    temporaryRoot: fs.realpathSync.native(os.tmpdir()),
    environment: process.env,
    install: bunInstall,
    installTargets: typeof stated.nativeFiles === "string" ? [] : stated.nativeFiles.targets,
    nativeFiles: stated.nativeFiles,
    withoutNative: stated.withoutNative,
    variant: stated.variant,
  });
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
