#!/usr/bin/env bun
/**
 * The bundled step: writes Studio's bundled providers directory, the `providers/` a server payload ships beside
 * `server.js` (docs/DISTRIBUTION.md, "Bundled providers directory"). The server reads it from
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` (src/lib/provider-host/providers-dir.ts) and admits its packages before the
 * operator's.
 *
 * Which packages a distribution bundles is distribution data outside core: the list `distribution/bundled-providers.json`
 * (`BUNDLED_LIST`), a JSON object whose key `packages` is an array of repository-relative POSIX paths, each a provider
 * package of the repository (`providerPackageDirectories` in scripts/workspace-packages.mjs), none twice. Its one other
 * key, `variants`, which it may leave out, is the packing policy of a distribution that bundles the same packages with
 * less native code: an object from a variant's name, lower-case letters, digits and hyphens starting with a letter, to
 * an object whose one key, `withoutNative`, is an array of one or more of the listed `packages`, none twice, each of
 * which that variant ships without its native files (step 4). So a build file names a variant, never a package.
 * `bundledProviderPackages(root)` reads it once, a read whose ENOENT is the list's absence, and refuses it by one
 * sentence naming the file and the entry.
 *
 * `buildBundledProviders(options)`:
 * 1. reads the list; a refused list writes nothing;
 * 2. holds the output directory to exist, be a directory, be empty and lie outside the repository's real path, each
 *    failure one sentence, and nothing written;
 * 3. packs the listed packages into it with the pack step (`packProviders`, scripts/providers-pack.ts), which places
 *    each as `<name>/<version>/`; an empty list packs nothing and never calls the pack step, which packs every provider
 *    package of the repository when handed none. Any pack refusal answers every sentence and writes no lock;
 * 4. keeps, of each packed package whose manifest declares `runtime.native`, only the native files of the targets
 *    `options.nativeFiles` states (`keepNativeFiles`), a target's native files being its addon, `file`, and the shared
 *    libraries the addon loads from beside it, `libraries`, which go with it since a library no addon loads is dead
 *    weight: `"all"` keeps every one, `"none"` removes every declared target's files, and `{ targets }` removes the files
 *    of each declared target whose name, `<os>-<cpu>` with `-<libc>` where the target states one, is not stated. A
 *    stated target no package declares is no error, since a package without native code has none to keep. So a channel
 *    ships only the addons its platforms load, and admission admits a declared addon that is absent
 *    (src/lib/provider-host/admission.ts, step 8). A declared target that is not an object of a string `os` and `cpu`, a
 *    `file` in the schema's form (a package-relative POSIX path with no dot segment, so no removal reaches outside the
 *    package) and, where it states `libraries`, a list of paths in the same form, is one sentence naming the package,
 *    and no lock is written. Each package `options.withoutNative` names, by its package.json name, loses every declared
 *    target's files whatever `options.nativeFiles` states, so a channel that serves one package's engine without its
 *    native code still ships another package's addons; a name no packed package bears, or one whose package declares
 *    no `runtime.native`, is one sentence naming it, so a stale name in a channel's command line fails its build, and
 *    no lock is written. `options.variant` names a variant of the list, whose `withoutNative` packages join the names
 *    `options.withoutNative` gives, each by its package.json name; a name the list holds no variant of is one sentence
 *    naming it, before anything is packed, and a variant package that declares no `runtime.native` is refused as a
 *    `--without-native` name is, so a channel whose policy is data (the alpine-slim image's, whose musl runtime lacks
 *    what one package's addons link) states it by the variant's name alone;
 * 5. requires, where `options.nativeFiles` states targets, every declared target whose name is stated, of a package
 *    `options.withoutNative` does not name, to hold its `file` and each of its `libraries` as a regular file
 *    (`requireNativeFiles`); each missing one is one sentence naming the package, the file and the target, since the
 *    install then holds no native package for that target, and no lock is written. Under `"all"` and `"none"` nothing
 *    is required, since a checkout's install holds its own platform's native packages alone. Each kept file of a stated
 *    target is printed on standard output as `native <name> <version> <target> <file>`, the lines in code unit order,
 *    so a build log shows what a channel ships. With the pack step's refusal of a native file no target declares
 *    (scripts/providers-pack.ts, step 7) and the removal of step 4, a channel that states its targets ships exactly
 *    their declared files, and a caller needs no native file check of its own;
 * 6. writes the lock with the lock command's own `main(["--dir", out])` (scripts/providers-lock.ts), so the shipped lock
 *    is written exactly as an operator's is, its digests over the addons kept; the lock command prints its own refusal,
 *    and a non-zero exit is one more sentence naming it.
 * The bundled lock carries no grant: a bundled package's grants are each engine's `grants` member in its own manifest,
 * reviewed with the manifest's change (docs/providers/CONTRACT.md, clause M-84), and boot refuses a bundled lock whose
 * entry holds one (`readBundledProvidersLock`, src/lib/provider-host/providers-lock.ts).
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `--out <absolute directory>`, once, with either `--native-target <os>-<cpu>[-<libc>]`
 * repeated without a repeat, each part in the manifest schema's vocabulary (`$defs.targetOs`, `targetCpu`,
 * `targetLibc`), or `--no-native-files` once, or neither, which keeps every addon, and, but beside `--no-native-files`,
 * which already removes every one, `--without-native <package name>` repeated without a repeat and `--variant <name>`
 * at most once, the name in the list's form of a variant's name (`bundledArguments`).
 * It runs under
 * Bun, since the pack step runs each package's build with Bun. Callers: scripts/build-standalone-payload.sh, into the payload's `providers/`,
 * scripts/build-desktop-appimage.sh, into the glibc-only directory the AppImage stages in place of the payload's,
 * scripts/next-with-seed-assets.mjs, into a directory of its own per checkout run, the bundled-providers stage of
 * each image's Dockerfile, which the runner stage copies to `/app/providers`, and the published library's stage step
 * (`stageLibraryProviders` in scripts/library-providers.ts), which copies it into the library's staging directory.
 * The payload, AppImage and image callers state their targets, so step 5 requires their files; the checkout run and
 * the library's stage step keep every addon, and nothing is required of them.
 *
 * Run: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { decodeJson, MANIFEST_FILE_NAME } from "../src/lib/provider-host/provider-artifact";
import { main as lockMain } from "./providers-lock";
import { type PackedPackage, packProviders } from "./providers-pack";
import { providerPackageDirectories } from "./workspace-packages.mjs";

/** The distribution list, relative to the repository's root. */
export const BUNDLED_LIST = "distribution/bundled-providers.json";

const USAGE =
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files] [--without-native <package name> ...] [--variant <name>]";
const PREFIX = "bundled-providers";

/** The form of a variant's name, in the list and on the command line; see the module's docblock. */
const VARIANT_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The list's answer: the listed package directories, repository-relative, in the list's order, and each variant's
 * `withoutNative` directories by its name, in the list's order, or its refusal.
 */
type ListRead =
  | {
      readonly ok: true;
      readonly packages: readonly string[];
      readonly variants: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly ok: false; readonly refusal: string };

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The provider packages `distribution/bundled-providers.json` under `root` lists; see the module's docblock. */
export function bundledProviderPackages(root: string): ListRead {
  const file = path.join(root, ...BUNDLED_LIST.split("/"));
  const refuse = (why: string): ListRead => ({ ok: false, refusal: `${PREFIX}: ${file}: ${why}` });
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return refuse("the list is missing");
    throw error;
  }
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return refuse("the list is not UTF-8 JSON without a byte order mark");
  const value = decoded.value;
  if (!isObject(value)) return refuse("the list is not a JSON object");
  const extra = Object.keys(value).find((key) => key !== "packages" && key !== "variants");
  if (extra !== undefined) {
    return refuse(`the list has the key ${JSON.stringify(extra)}, and its keys are "packages" and "variants"`);
  }
  const entries = value.packages;
  if (!Array.isArray(entries)) return refuse('the list\'s "packages" is not an array');
  const providers = new Set<string>(providerPackageDirectories(root));
  const packages: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "string") return refuse(`the entry packages[${index}] is not a string`);
    if (!providers.has(entry)) {
      return refuse(`the entry ${JSON.stringify(entry)} is not a provider package of the repository`);
    }
    if (packages.includes(entry)) return refuse(`the entry ${JSON.stringify(entry)} is listed twice`);
    packages.push(entry);
  }
  const stated = value.variants ?? {};
  if (!isObject(stated)) return refuse('the list\'s "variants" is not an object');
  const variants = new Map<string, readonly string[]>();
  for (const [name, variant] of Object.entries(stated)) {
    if (!VARIANT_NAME.test(name)) {
      return refuse(
        `the variant name ${JSON.stringify(name)} is not lower-case letters, digits and hyphens, starting with a letter`,
      );
    }
    const quoted = JSON.stringify(name);
    if (!isObject(variant) || Object.keys(variant).join() !== "withoutNative") {
      return refuse(`the variant ${quoted} is not an object whose one key is "withoutNative"`);
    }
    const without = variant.withoutNative;
    if (!Array.isArray(without) || without.length === 0) {
      return refuse(`the variant ${quoted}'s "withoutNative" is not an array of one entry or more`);
    }
    const directories: string[] = [];
    for (const [index, entry] of without.entries()) {
      if (typeof entry !== "string")
        return refuse(`the entry variants.${name}.withoutNative[${index}] is not a string`);
      const named = `the entry ${JSON.stringify(entry)} of the variant ${quoted}`;
      if (!packages.includes(entry)) return refuse(`${named} is not a package the list names`);
      if (directories.includes(entry)) return refuse(`${named} is listed twice`);
      directories.push(entry);
    }
    variants.set(name, directories);
  }
  return { ok: true, packages, variants };
}

/** What the bundled step needs: the pack step's own options but the package directories, which the list names. */
export interface BundledOptions {
  /** The repository's real path: its list names the packages, and nothing is written inside it. */
  readonly repositoryRoot: string;
  /** An existing empty directory outside the repository: the bundled providers directory to write. */
  readonly out: string;
  /** An existing directory outside the repository, where the pack step makes each package's temporary directory. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the pack step. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Which declared native addons the directory keeps; see the module's docblock, step 4. */
  readonly nativeFiles: NativeFiles;
  /** The package names whose every declared native file the directory leaves out; see the module's docblock, step 4. */
  readonly withoutNative: readonly string[];
  /** The list's variant whose packages also leave out every declared native file, or none; see step 4. */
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

/** The `runtime.native` the manifest of the packed package at `directory` states, undefined where it states none. */
function declaredNative(directory: string): unknown {
  const manifest = decodeJson(fs.readFileSync(path.join(directory, MANIFEST_FILE_NAME)))?.value;
  const runtime = isObject(manifest) ? manifest.runtime : undefined;
  return isObject(runtime) ? runtime.native : undefined;
}

/** A declared native target's name: `<os>-<cpu>`, with `-<libc>` where it states one; see the module's docblock, step 4. */
export function nativeTargetName(target: {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: string;
}): string {
  return target.libc === undefined ? `${target.os}-${target.cpu}` : `${target.os}-${target.cpu}-${target.libc}`;
}

/** A declared native target of a packed package: its name, `<os>-<cpu>[-<libc>]`, and its addon and libraries. */
interface DeclaredTarget {
  readonly name: string;
  readonly files: readonly string[];
}

/**
 * The native targets the manifest of the packed package at `directory` declares, in its order, or the refusal of a
 * declaration the step cannot read; see the module's docblock, step 4.
 */
function declaredTargets(directory: string, label: string): readonly DeclaredTarget[] | string {
  const native = declaredNative(directory);
  if (native === undefined) return [];
  const refusal = `${PREFIX}: ${label}: its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries`;
  if (!Array.isArray(native)) return refusal;
  const declared: DeclaredTarget[] = [];
  for (const nativePackage of native) {
    const targets = isObject(nativePackage) ? nativePackage.targets : undefined;
    if (!Array.isArray(targets)) return refusal;
    for (const target of targets) {
      if (!isObject(target)) return refusal;
      const { os: targetOs, cpu, libc, file, libraries = [] } = target;
      if (typeof targetOs !== "string" || typeof cpu !== "string") return refusal;
      if (typeof file !== "string" || !NATIVE_FILE.test(file)) return refusal;
      if (libc !== undefined && typeof libc !== "string") return refusal;
      if (!Array.isArray(libraries)) return refusal;
      if (!libraries.every((library) => typeof library === "string" && NATIVE_LIBRARY.test(library))) return refusal;
      declared.push({ name: nativeTargetName({ os: targetOs, cpu, libc }), files: [file, ...(libraries as string[])] });
    }
  }
  return declared;
}

/**
 * Removes from the packed package at `directory` each declared native file `nativeFiles` does not keep, a target's
 * addon and its libraries together; see the module's docblock, step 4. Answers the refusal of a declared target it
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
 * The native files the packed package at `directory` keeps for the targets `nativeFiles` states, each of which must be
 * a regular file there, or the refusal of each that is not; see the module's docblock, step 5. Under `"all"` and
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
          `${PREFIX}: ${label}: its build wrote no ${file}, which its manifest declares for the target ${target.name}; the install holds no native package for that target, so reinstall with bun install --frozen-lockfile`,
        );
      }
    }
  }
  return { kept, refusals };
}

/**
 * Why the package name `name` cannot leave out its native files, that no package of `packed` bears it or that its package
 * declares no `runtime.native`, or undefined; see the module's docblock, step 4.
 */
function withoutNativeRefusal(packed: readonly PackedPackage[], name: string): string | undefined {
  const pkg = packed.find((candidate) => candidate.name === name);
  if (pkg === undefined) return "the bundled list packs no package of that name";
  if (declaredNative(pkg.directory) === undefined) {
    return `the package ${pkg.name} ${pkg.version} declares no runtime.native`;
  }
  return undefined;
}

/** The package.json name of the repository's package at the repository-relative `directory`, which the pack step read. */
function packageName(repositoryRoot: string, directory: string): string {
  return (
    JSON.parse(fs.readFileSync(path.join(repositoryRoot, ...directory.split("/"), "package.json"), "utf8")) as {
      name: string;
    }
  ).name;
}

/** Whether `inner` is `outer` or lies inside it; both are real paths. */
function liesInside(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The real path of the output directory `out`, which must exist, be an empty directory and lie outside the repository. */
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
  if (liesInside(real, repositoryRoot)) return refuse(`lies inside the repository ${repositoryRoot}`);
  return { real };
}

/** Packs and locks the listed packages into `options.out`; see the module's docblock. */
export function buildBundledProviders(options: BundledOptions): { readonly refusals: readonly string[] } {
  const listed = bundledProviderPackages(options.repositoryRoot);
  if (!listed.ok) return { refusals: [listed.refusal] };
  const variantDirectories = options.variant === undefined ? [] : listed.variants.get(options.variant);
  if (variantDirectories === undefined) {
    return { refusals: [`${PREFIX}: --variant ${options.variant}: the bundled list holds no variant of that name`] };
  }
  const out = outputDirectory(options.out, options.repositoryRoot);
  if (typeof out === "string") return { refusals: [out] };
  let packed: readonly PackedPackage[] = [];
  if (listed.packages.length > 0) {
    const pack = packProviders({
      repositoryRoot: options.repositoryRoot,
      out: out.real,
      packageDirectories: listed.packages.map((directory) =>
        path.join(options.repositoryRoot, ...directory.split("/")),
      ),
      temporaryRoot: options.temporaryRoot,
      environment: options.environment,
    });
    if (pack.refusals.length > 0) return { refusals: pack.refusals };
    packed = pack.packed;
  }
  const variantNames = variantDirectories.map((directory) => packageName(options.repositoryRoot, directory));
  const unnamed = [
    ...options.withoutNative.flatMap((name) => {
      const why = withoutNativeRefusal(packed, name);
      return why === undefined ? [] : [`${PREFIX}: --without-native ${name}: ${why}`];
    }),
    ...variantNames.flatMap((name) => {
      const why = withoutNativeRefusal(packed, name);
      return why === undefined ? [] : [`${PREFIX}: --variant ${options.variant}: ${why}`];
    }),
  ];
  if (unnamed.length > 0) return { refusals: unnamed };
  const withoutNative = new Set([...options.withoutNative, ...variantNames]);
  const nativeFilesOf = (pkg: PackedPackage): NativeFiles =>
    withoutNative.has(pkg.name) ? "none" : options.nativeFiles;
  const unread = packed.flatMap(
    (pkg) => keepNativeFiles(pkg.directory, `${pkg.name} ${pkg.version}`, nativeFilesOf(pkg)) ?? [],
  );
  if (unread.length > 0) return { refusals: unread };
  const lines: string[] = [];
  const missing: string[] = [];
  for (const pkg of packed) {
    const label = `${pkg.name} ${pkg.version}`;
    const required = requireNativeFiles(pkg.directory, label, nativeFilesOf(pkg));
    missing.push(...required.refusals);
    lines.push(...required.kept.map(({ target, file }) => `native ${label} ${target} ${file}`));
  }
  if (missing.length > 0) return { refusals: missing };
  for (const line of lines.sort()) console.log(line);
  const locked = lockMain(["--dir", out.real]);
  if (locked !== 0) return { refusals: [`${PREFIX}: ${out.real}: the lock command exited with ${locked}`] };
  return { refusals: [] };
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
    nativeFiles: stated.nativeFiles,
    withoutNative: stated.withoutNative,
    variant: stated.variant,
  });
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
