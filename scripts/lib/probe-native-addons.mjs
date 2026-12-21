/**
 * The load probe: proves that a bundled providers directory holds the native files its channel ships and that each
 * addon of the running platform loads, reading every fact from the packages' own manifests, so no caller names a
 * package, a native package or a native file.
 *
 * Run: node scripts/lib/probe-native-addons.mjs <providers directory> [--native-target <os>-<cpu>[-<libc>] ...]
 *
 * It reads the `libredb-provider.json` of every package of the directory, each at `<name>/<version>/` or
 * `@<scope>/<name>/<version>/` as the bundled step (scripts/bundled-providers.ts) and the pack step place it, and for
 * each target its `runtime.native` declares, in the manifest's order:
 * 1. when the target's name, `<os>-<cpu>` with `-<libc>` where the target states one (`targetName`, the bundled step's
 *    `nativeTargetName`), is stated, its `file` and each of its `libraries` must be in the directory, each missing one a
 *    failure naming the package, the file and the target;
 * 2. when the target is the running platform's (`hostTarget`: `process.platform`, `process.arch` and, on Linux, glibc
 *    where the process report names a glibc runtime, else musl; a target that states no libc matches either) and its
 *    `file` is present, the file is loaded with `process.dlopen` in a child of its own (`process.execPath`, a 60 second
 *    timeout), so an addon that crashes or hangs its loader fails the probe and not its caller, and a file that does not
 *    load is a failure naming it with the loader's first line. A library is loaded by its addon from beside it, never
 *    on its own.
 * It prints `loaded <name> <version> <file>` for each addon it loaded and `present <name> <version> <file>` for each
 * other declared file the directory holds, on standard output, and each failure on standard error. A manifest that is
 * missing, is not JSON or declares a target the probe cannot read is a failure naming its package. A stated target no
 * package declares is no failure, as in the bundled step: a package without native code has none to hold.
 *
 * The exit code is 0 when nothing failed, 1 when anything did, and 2, with the usage, for any other command line: the
 * directory once, then `--native-target` repeated without a repeat, each part in the manifest schema's vocabulary.
 * A caller that probes an archive states the targets the archive must hold; a caller that probes a directory the
 * bundled step wrote one stage earlier states none, since that step already required them there.
 *
 * It runs under plain Node.js and imports nothing but Node.js's builtins, since an image's runner stage mounts this one
 * file and nothing beside it. So it holds its own copy of the manifest schema's target vocabulary
 * (`TARGET_VOCABULARY`, `$defs.targetOs`, `targetCpu`, `targetLibc`) and of the form of a native file and library
 * (`NATIVE_PATH_PATTERNS`, `$defs.nativeTarget`), and tests/unit/scripts/probe-native-addons.test.ts holds both, and
 * each target name, equal to the schema's and the bundled step's.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PREFIX = "probe-native-addons";
const MANIFEST_FILE_NAME = "libredb-provider.json";
const USAGE =
  "Usage: node scripts/lib/probe-native-addons.mjs <providers directory> [--native-target <os>-<cpu>[-<libc>] ...]";
const LOAD_TIMEOUT_MS = 60_000;

/** The manifest schema's vocabulary of each part of a native target's name. */
export const TARGET_VOCABULARY = {
  os: ["aix", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"],
  cpu: ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64"],
  libc: ["glibc", "musl"],
};

/** The manifest schema's form of a target's `file` and of each of its `libraries`: package-relative, no dot segment. */
export const NATIVE_PATH_PATTERNS = {
  file: "^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\\.node$",
  library: "^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$",
};

const NATIVE_FILE = new RegExp(NATIVE_PATH_PATTERNS.file);
const NATIVE_LIBRARY = new RegExp(NATIVE_PATH_PATTERNS.library);

/** A declared target's name: `<os>-<cpu>`, with `-<libc>` where it states one. */
export function targetName(target) {
  return target.libc === undefined ? `${target.os}-${target.cpu}` : `${target.os}-${target.cpu}-${target.libc}`;
}

/** The running platform's target name; on Linux, glibc where the process report names a glibc runtime, else musl. */
export function hostTarget() {
  if (process.platform !== "linux") return `${process.platform}-${process.arch}`;
  const glibc = process.report.getReport().header.glibcVersionRuntime;
  return `linux-${process.arch}-${glibc === undefined ? "musl" : "glibc"}`;
}

/** Whether a declared target is the running platform's: its os and cpu are, and its libc where it states one. */
function isHostTarget(target, host) {
  const [os, cpu, libc] = host.split("-");
  return target.os === os && target.cpu === cpu && (target.libc === undefined || target.libc === libc);
}

/** Whether `name` is `<os>-<cpu>` or `<os>-<cpu>-<libc>` in the schema's vocabulary. */
function isTargetName(name) {
  const [os, cpu, libc, ...rest] = name.split("-");
  return (
    rest.length === 0 &&
    TARGET_VOCABULARY.os.includes(os) &&
    TARGET_VOCABULARY.cpu.includes(cpu) &&
    (libc === undefined || TARGET_VOCABULARY.libc.includes(libc))
  );
}

/** The directory and the stated targets, or undefined when the command line is not the usage. */
export function probeArguments(argv) {
  const [directory, ...rest] = argv;
  if (directory === undefined || directory === "" || directory.startsWith("--")) return undefined;
  const targets = [];
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index], rest[index + 1]];
    if (flag !== "--native-target" || value === undefined || !isTargetName(value) || targets.includes(value)) {
      return undefined;
    }
    targets.push(value);
  }
  return { directory, targets };
}

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The names of the directories directly under `directory`, in code unit order. */
function subdirectories(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Each package of the providers directory: its name, its version and its directory, in code unit order. */
function packagesOf(directory) {
  const found = [];
  for (const entry of subdirectories(directory)) {
    const names = entry.startsWith("@")
      ? subdirectories(path.join(directory, entry)).map((name) => `${entry}/${name}`)
      : [entry];
    for (const name of names) {
      const at = path.join(directory, ...name.split("/"));
      for (const version of subdirectories(at)) found.push({ name, version, directory: path.join(at, version) });
    }
  }
  return found;
}

/** The targets the package's manifest declares, `{ name, file, libraries }` in its order, or the failure's reason. */
function declaredTargets(directory) {
  let text;
  try {
    text = readFileSync(path.join(directory, MANIFEST_FILE_NAME), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return `its ${MANIFEST_FILE_NAME} is missing`;
    throw error;
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return `its ${MANIFEST_FILE_NAME} is not JSON`;
  }
  const runtime = isObject(manifest) ? manifest.runtime : undefined;
  const native = isObject(runtime) ? runtime.native : undefined;
  if (native === undefined) return [];
  const unread =
    "its manifest's runtime.native is not a list of packages whose targets each state a string os and cpu, a package-relative file and, where they state libraries, a list of package-relative libraries";
  if (!Array.isArray(native)) return unread;
  const declared = [];
  for (const nativePackage of native) {
    const targets = isObject(nativePackage) ? nativePackage.targets : undefined;
    if (!Array.isArray(targets)) return unread;
    for (const target of targets) {
      if (!isObject(target)) return unread;
      const { os, cpu, libc, file, libraries = [] } = target;
      if (typeof os !== "string" || typeof cpu !== "string") return unread;
      if (libc !== undefined && typeof libc !== "string") return unread;
      if (typeof file !== "string" || !NATIVE_FILE.test(file)) return unread;
      if (!Array.isArray(libraries)) return unread;
      if (!libraries.every((library) => typeof library === "string" && NATIVE_LIBRARY.test(library))) return unread;
      declared.push({ target: { os, cpu, libc }, name: targetName({ os, cpu, libc }), file, libraries });
    }
  }
  return declared;
}

/** Whether the package-relative `file` is a regular file of the package at `directory`. */
function holds(directory, file) {
  return lstatSync(path.join(directory, ...file.split("/")), { throwIfNoEntry: false })?.isFile() === true;
}

/** The loader's first line where `file` does not load in a child of its own, or undefined where it loads. */
function loadFailure(file) {
  const run = spawnSync(
    process.execPath,
    [
      "-e",
      "try { process.dlopen({ exports: {} }, process.argv[1]); } catch (error) { process.stderr.write(String(error?.message ?? error)); process.exit(1); }",
      file,
    ],
    { encoding: "utf8", timeout: LOAD_TIMEOUT_MS },
  );
  if (run.error !== undefined) {
    if (run.error.code === "ETIMEDOUT") return `its loader did not finish within ${LOAD_TIMEOUT_MS / 1000} s`;
    throw run.error;
  }
  if (run.status === 0) return undefined;
  const [first] = run.stderr.split(/\r?\n/).filter((line) => line.trim() !== "");
  return first ?? (run.signal === null ? `its loader exited with ${run.status}` : `its loader ended on ${run.signal}`);
}

/** Probes the providers directory for the stated targets; see the module's docblock. Answers the exit code. */
export function main(argv) {
  const stated = probeArguments(argv);
  if (stated === undefined) {
    console.error(USAGE);
    return 2;
  }
  if (statSync(stated.directory, { throwIfNoEntry: false })?.isDirectory() !== true) {
    console.error(`${PREFIX}: ${stated.directory}: the providers directory does not exist or is not a directory`);
    return 1;
  }
  const host = hostTarget();
  let failed = false;
  const fail = (sentence) => {
    failed = true;
    console.error(sentence);
  };
  for (const pkg of packagesOf(stated.directory)) {
    const label = `${pkg.name} ${pkg.version}`;
    const declared = declaredTargets(pkg.directory);
    if (typeof declared === "string") {
      fail(`${PREFIX}: ${label}: ${declared}`);
      continue;
    }
    for (const { target, name, file, libraries } of declared) {
      for (const each of [file, ...libraries]) {
        if (holds(pkg.directory, each)) continue;
        if (stated.targets.includes(name)) {
          fail(
            `${PREFIX}: ${label}: ${each}, which its manifest declares for the stated target ${name}, is not in the directory`,
          );
        }
      }
      if (holds(pkg.directory, file)) {
        if (isHostTarget(target, host)) {
          const failure = loadFailure(path.resolve(pkg.directory, ...file.split("/")));
          if (failure === undefined) console.log(`loaded ${label} ${file}`);
          else fail(`${PREFIX}: ${label}: ${file} does not load on ${host}: ${failure}`);
        } else {
          console.log(`present ${label} ${file}`);
        }
      }
      for (const library of libraries) {
        if (holds(pkg.directory, library)) console.log(`present ${label} ${library}`);
      }
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
