#!/usr/bin/env bun
/**
 * The bundled step: writes Studio's bundled providers directory, the `providers/` a server payload ships beside
 * `server.js` and `seed-assets/` (docs/DISTRIBUTION.md, "Bundled providers directory"). The server reads it from
 * `LIBREDB_BUNDLED_PROVIDERS_DIR` (src/lib/provider-host/providers-dir.ts) and admits its packages before the
 * operator's.
 *
 * Which packages a distribution bundles is distribution data outside core: the list `distribution/bundled-providers.json`
 * (`BUNDLED_LIST`), a JSON object whose one key, `packages`, is an array of repository-relative POSIX paths, each a
 * provider package of the repository (`providerPackageDirectories` in scripts/workspace-packages.mjs), none twice.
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
 * 4. keeps, of each packed package whose manifest declares `runtime.native`, only the native addons of the targets
 *    `options.nativeFiles` states (`keepNativeFiles`): `"all"` keeps every one, `"none"` removes every declared target's
 *    `file`, and `{ targets }` removes the `file` of each declared target whose name, `<os>-<cpu>` with `-<libc>` where
 *    the target states one, is not stated. A stated target no package declares is no error, since a package without
 *    native code has none to keep. So a channel ships only the addons its platforms load, and admission admits a
 *    declared addon that is absent (src/lib/provider-host/admission.ts, step 8). A declared target that is not an
 *    object of a string `os` and `cpu` and a `file` in the schema's form (a package-relative POSIX path with no dot
 *    segment, so no removal reaches outside the package) is one sentence naming the package, and no lock is written;
 * 5. writes the lock with the lock command's own `main(["--dir", out])` (scripts/providers-lock.ts), so the shipped lock
 *    is written exactly as an operator's is, its digests over the addons kept; the lock command prints its own refusal,
 *    and a non-zero exit is one more sentence naming it.
 * The bundled lock carries no grant: a bundled package's grants are each engine's `grants` member in its own manifest,
 * reviewed with the manifest's change (docs/providers/CONTRACT.md, clause M-84), and boot refuses a bundled lock whose
 * entry holds one (`readBundledProvidersLock`, src/lib/provider-host/providers-lock.ts).
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2
 * for any command line but `--out <absolute directory>`, once, with either `--native-target <os>-<cpu>[-<libc>]`
 * repeated without a repeat, each part in the manifest schema's vocabulary (`$defs.targetOs`, `targetCpu`,
 * `targetLibc`), or `--no-native-files` once, or neither, which keeps every addon (`bundledArguments`). It runs under
 * Bun, since the pack step runs each package's build with Bun. Callers: scripts/build-standalone-payload.sh, into the payload's `providers/`,
 * scripts/build-desktop-appimage.sh, into the glibc-only directory the AppImage stages in place of the payload's,
 * scripts/next-with-seed-assets.mjs, into a directory of its own per checkout run, the bundled-providers stage of
 * each image's Dockerfile, which the runner stage copies to `/app/providers`, and the published library's stage step
 * (`stageLibraryProviders` in scripts/library-providers.ts), which copies it into the library's staging directory.
 *
 * Run: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { decodeJson, MANIFEST_FILE_NAME } from "../src/lib/provider-host/provider-artifact";
import { main as lockMain } from "./providers-lock";
import { packProviders } from "./providers-pack";
import { providerPackageDirectories } from "./workspace-packages.mjs";

/** The distribution list, relative to the repository's root. */
export const BUNDLED_LIST = "distribution/bundled-providers.json";

const USAGE =
  "Usage: bun scripts/bundled-providers.ts --out <absolute directory> [--native-target <os>-<cpu>[-<libc>] ... | --no-native-files]";
const PREFIX = "bundled-providers";

/** The list's answer: the listed package directories, repository-relative, in the list's order, or its refusal. */
type ListRead =
  | { readonly ok: true; readonly packages: readonly string[] }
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
  const extra = Object.keys(value).find((key) => key !== "packages");
  if (extra !== undefined)
    return refuse(`the list has the key ${JSON.stringify(extra)}, and its only key is "packages"`);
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
  return { ok: true, packages };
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
}

/**
 * Which declared native addons a bundled providers directory keeps: every one, none, or those of the stated targets,
 * each named `<os>-<cpu>` or `<os>-<cpu>-<libc>`.
 */
export type NativeFiles = "all" | "none" | { readonly targets: readonly string[] };

/** The manifest schema's `$defs`. */
const SCHEMA_DEFINITIONS = (
  JSON.parse(MANIFEST_SCHEMA_TEXT) as {
    $defs: Record<string, { enum: string[]; properties: Record<string, { pattern: string }> }>;
  }
).$defs;

/** The manifest schema's vocabulary of one part of a native target, `$defs.<name>.enum`. */
function targetVocabulary(name: "targetOs" | "targetCpu" | "targetLibc"): readonly string[] {
  return SCHEMA_DEFINITIONS[name].enum;
}

/** The manifest schema's form of a native target's `file`: a package-relative POSIX path with no dot segment. */
const NATIVE_FILE = new RegExp(SCHEMA_DEFINITIONS.nativeTarget.properties.file.pattern);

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
export function bundledArguments(argv: readonly string[]): { out: string; nativeFiles: NativeFiles } | undefined {
  let out: string | undefined;
  let none = false;
  const targets: string[] = [];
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
    } else {
      return undefined;
    }
  }
  if (out === undefined || (none && targets.length > 0)) return undefined;
  return { out, nativeFiles: none ? "none" : targets.length > 0 ? { targets } : "all" };
}

/**
 * Removes from the packed package at `directory` each declared native addon `nativeFiles` does not keep; see the
 * module's docblock, step 4. Answers the refusal of a declared target it cannot read, or undefined.
 */
function keepNativeFiles(directory: string, label: string, nativeFiles: NativeFiles): string | undefined {
  if (nativeFiles === "all") return undefined;
  const manifest = decodeJson(fs.readFileSync(path.join(directory, MANIFEST_FILE_NAME)))?.value;
  const runtime = isObject(manifest) ? manifest.runtime : undefined;
  const native = isObject(runtime) ? runtime.native : undefined;
  if (native === undefined) return undefined;
  const refusal = `${PREFIX}: ${label}: its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu and a package-relative file`;
  if (!Array.isArray(native)) return refusal;
  for (const nativePackage of native) {
    const targets = isObject(nativePackage) ? nativePackage.targets : undefined;
    if (!Array.isArray(targets)) return refusal;
    for (const target of targets) {
      if (!isObject(target)) return refusal;
      const { os: targetOs, cpu, libc, file } = target;
      if (typeof targetOs !== "string" || typeof cpu !== "string") return refusal;
      if (typeof file !== "string" || !NATIVE_FILE.test(file)) return refusal;
      if (libc !== undefined && typeof libc !== "string") return refusal;
      const name = libc === undefined ? `${targetOs}-${cpu}` : `${targetOs}-${cpu}-${libc}`;
      if (nativeFiles !== "none" && nativeFiles.targets.includes(name)) continue;
      fs.rmSync(path.join(directory, ...file.split("/")), { force: true });
    }
  }
  return undefined;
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
  const out = outputDirectory(options.out, options.repositoryRoot);
  if (typeof out === "string") return { refusals: [out] };
  if (listed.packages.length > 0) {
    const { packed, refusals } = packProviders({
      repositoryRoot: options.repositoryRoot,
      out: out.real,
      packageDirectories: listed.packages.map((directory) =>
        path.join(options.repositoryRoot, ...directory.split("/")),
      ),
      temporaryRoot: options.temporaryRoot,
      environment: options.environment,
    });
    if (refusals.length > 0) return { refusals };
    const kept = packed.flatMap(
      (pkg) => keepNativeFiles(pkg.directory, `${pkg.name} ${pkg.version}`, options.nativeFiles) ?? [],
    );
    if (kept.length > 0) return { refusals: kept };
  }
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
  });
  for (const refusal of refusals) console.error(refusal);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
