/**
 * Studio's bundled provider set, in one place: which provider packages Studio bundles, at which versions, where each
 * one is and which files of it are its manifest and its entry. Every reader of the bundled packages as Studio data
 * reads them from here, so the day the packages leave this repository's workspace, this module changes and its readers
 * do not.
 *
 * Which packages are bundled is the list `distribution/bundled/package.json` (`BUNDLED_LIST`), the manifest of the
 * bundled install, whose lockfile `distribution/bundled/bun.lock` (`BUNDLED_LOCKFILE`) is written by `bun install` in
 * that directory and nothing else. The list is a JSON object whose keys are `private`, which is true, and
 * `dependencies`, an object from each bundled package's npm name to its exact version: a name starting with
 * `@libredb/provider-` (`PROVIDER_NAME`) that is not the SDK's, `@libredb/provider-sdk`, and a version that is a
 * semantic version and nothing else (`EXACT_VERSION`), so no range, tag, URL, path, `workspace:` or `file:` reaches the
 * install. No other key is allowed, so no other key can name a package the install would fetch.
 *
 * Which packages a variant ships without their native files is `distribution/bundled-providers.json`
 * (`BUNDLED_VARIANTS`), a JSON object whose one key, `variants`, is an object from a variant's name, lower-case letters,
 * digits and hyphens starting with a letter (`VARIANT_NAME`), to an object whose one key, `withoutNative`, is an array
 * of one or more of the listed packages' names, none twice. What a variant means is the bundled step's
 * (scripts/bundled-providers.ts, step 6).
 *
 * `bundledList(root)` reads both files once, a read whose ENOENT is the file's absence, and refuses them by one
 * sentence naming the file and the entry. `bundledSet(root)` answers each listed package with its `name` and `version`
 * as the list states them, its `key`, the last segment of its name (`provider-<name>` for `@libredb/provider-<name>`),
 * and its directory, manifest file and entry file as absolute paths; a listed name no provider package of the
 * workspace bears, and a workspace package.json that is not a JSON object stating a string `name`, are each one more
 * sentence naming the entry or the file. Until the packages leave the repository a package's directory is the
 * workspace package of its name under `root` and its entry file is its source entry, `src/index.ts`.
 *
 * Nothing is cached: every call reads the files again, so a planted root reads as written. The module is plain
 * JavaScript, so Bun tests and scripts, the Node scripts and the Playwright helpers can all import it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { providerPackageDirectories } from "./workspace-packages.mjs";

/** The bundled list, the bundled install's manifest, relative to the repository's root. */
export const BUNDLED_LIST = "distribution/bundled/package.json";

/** The bundled install's lockfile, relative to the repository's root. */
export const BUNDLED_LOCKFILE = "distribution/bundled/bun.lock";

/** The variants file, relative to the repository's root. */
export const BUNDLED_VARIANTS = "distribution/bundled-providers.json";

/** The form of a variant's name, in the variants file and on the bundled step's command line. */
export const VARIANT_NAME = /^[a-z][a-z0-9-]*$/;

/** The form of a bundled package's npm name. */
const PROVIDER_NAME = /^@libredb\/provider-[a-z0-9][a-z0-9-]*$/;

/** The SDK's npm name, which has the form of a provider package's and is none. */
const SDK_NAME = "@libredb/provider-sdk";

/** An exact semantic version, as semver.org states its grammar: no range, tag, URL or path. */
const EXACT_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/** The manifest's file name at a provider package's root. */
const MANIFEST_FILE = "libredb-provider.json";

/** The entry a provider package's source starts from, relative to its directory. */
const ENTRY_FILE = "src/index.ts";

/** The word each refusal starts with: the bundled step's own name. */
const PREFIX = "bundled-providers";

/**
 * A listed package: its npm name and its exact version.
 * @typedef {{ readonly name: string, readonly version: string }} ListedPackage
 */

/**
 * The list's answer: the listed packages in the list's order, and each variant's `withoutNative` package names by its
 * name, in the variants file's order, or its refusal.
 * @typedef {{ readonly ok: true, readonly packages: readonly ListedPackage[], readonly variants: ReadonlyMap<string, readonly string[]> } | { readonly ok: false, readonly refusal: string }} ListRead
 */

/**
 * One bundled package: its listed `name` and `version`, its `key`, the last segment of its name, and its directory,
 * manifest file and entry file as absolute paths.
 * @typedef {{ readonly name: string, readonly version: string, readonly key: string, readonly directory: string, readonly manifestFile: string, readonly entryFile: string }} BundledPackage
 */

/**
 * The set's answer: the bundled packages in the list's order, and each variant's `withoutNative` packages by its name,
 * in the variants file's order, or its refusal.
 * @typedef {{ readonly ok: true, readonly packages: readonly BundledPackage[], readonly variants: ReadonlyMap<string, readonly BundledPackage[]> } | { readonly ok: false, readonly refusal: string }} SetRead
 */

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The JSON value `bytes` hold, decoded as strict UTF-8 with any byte order mark kept, so a file that starts with one is
 * not JSON; undefined for bytes that are not UTF-8 JSON. It repeats `decodeJson` of
 * src/lib/provider-host/provider-artifact.ts, since that module is TypeScript and this one stays plain JavaScript, so
 * that a Node script can import it without a TypeScript loader.
 * @param {Uint8Array} bytes
 * @returns {{ readonly value: unknown } | undefined}
 */
function decodeJson(bytes) {
  let text;
  try {
    text = STRICT_UTF8.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return undefined;
  }
  try {
    return { value: JSON.parse(text) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/**
 * Whether `value` is a JSON object: not null, not an array.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The JSON value of the file `file`, `what` naming it in a refusal: its value, or the refusal of a missing file or one
 * that is not UTF-8 JSON.
 * @param {string} file
 * @param {string} what
 * @returns {{ readonly value: unknown } | { readonly refusal: string }}
 */
function readJsonFile(file, what) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return { refusal: `${what} is missing` };
    throw error;
  }
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return { refusal: `${what} is not UTF-8 JSON without a byte order mark` };
  return decoded;
}

/**
 * The listed packages of the list `file`, or the sentence refusing it; see the module's docblock.
 * @param {string} file
 * @returns {readonly ListedPackage[] | string}
 */
function listedPackages(file) {
  const read = readJsonFile(file, "the list");
  if ("refusal" in read) return read.refusal;
  const value = read.value;
  if (!isObject(value)) return "the list is not a JSON object";
  const extra = Object.keys(value).find((key) => key !== "private" && key !== "dependencies");
  if (extra !== undefined) {
    return `the list has the key ${JSON.stringify(extra)}, and its keys are "private" and "dependencies"`;
  }
  if (value.private !== true) return 'the list\'s "private" is not true';
  const dependencies = value.dependencies;
  if (!isObject(dependencies)) return 'the list\'s "dependencies" is not an object';
  /** @type {ListedPackage[]} */
  const packages = [];
  for (const [name, version] of Object.entries(dependencies)) {
    const entry = `the entry ${JSON.stringify(name)}`;
    if (name === SDK_NAME) return `${entry} is the provider SDK, which is no provider package`;
    if (!PROVIDER_NAME.test(name)) {
      return `${entry} is not a provider package's name, "@libredb/provider-" and lower-case letters, digits and hyphens`;
    }
    if (typeof version !== "string" || !EXACT_VERSION.test(version)) {
      return `${entry} states the version ${JSON.stringify(version)}, which is not an exact version`;
    }
    packages.push({ name, version });
  }
  return packages;
}

/**
 * The variants of the variants file `file`, each naming packages of `packages`, or the sentence refusing it; see the
 * module's docblock.
 * @param {string} file
 * @param {readonly ListedPackage[]} packages
 * @returns {ReadonlyMap<string, readonly string[]> | string}
 */
function listedVariants(file, packages) {
  const read = readJsonFile(file, "the variants file");
  if ("refusal" in read) return read.refusal;
  const value = read.value;
  if (!isObject(value)) return "the variants file is not a JSON object";
  if (Object.keys(value).join() !== "variants") return 'the variants file is not an object whose one key is "variants"';
  const stated = value.variants;
  if (!isObject(stated)) return 'the variants file\'s "variants" is not an object';
  const names = packages.map((pkg) => pkg.name);
  /** @type {Map<string, readonly string[]>} */
  const variants = new Map();
  for (const [name, variant] of Object.entries(stated)) {
    if (!VARIANT_NAME.test(name)) {
      return `the variant name ${JSON.stringify(name)} is not lower-case letters, digits and hyphens, starting with a letter`;
    }
    const quoted = JSON.stringify(name);
    if (!isObject(variant) || Object.keys(variant).join() !== "withoutNative") {
      return `the variant ${quoted} is not an object whose one key is "withoutNative"`;
    }
    const without = variant.withoutNative;
    if (!Array.isArray(without) || without.length === 0) {
      return `the variant ${quoted}'s "withoutNative" is not an array of one entry or more`;
    }
    /** @type {string[]} */
    const entries = [];
    for (const [index, entry] of without.entries()) {
      if (typeof entry !== "string") return `the entry variants.${name}.withoutNative[${index}] is not a string`;
      const named = `the entry ${JSON.stringify(entry)} of the variant ${quoted}`;
      if (!names.includes(entry)) return `${named} is not a package the list names`;
      if (entries.includes(entry)) return `${named} is listed twice`;
      entries.push(entry);
    }
    variants.set(name, entries);
  }
  return variants;
}

/**
 * The provider packages the list under `root` names, at their versions, and its variants; see the module's docblock.
 * @param {string} root
 * @returns {ListRead}
 */
export function bundledList(root) {
  const listFile = path.join(root, ...BUNDLED_LIST.split("/"));
  const packages = listedPackages(listFile);
  if (typeof packages === "string") return { ok: false, refusal: `${PREFIX}: ${listFile}: ${packages}` };
  const variantsFile = path.join(root, ...BUNDLED_VARIANTS.split("/"));
  const variants = listedVariants(variantsFile, packages);
  if (typeof variants === "string") return { ok: false, refusal: `${PREFIX}: ${variantsFile}: ${variants}` };
  return { ok: true, packages, variants };
}

/**
 * The workspace directory of each provider package under `root`, by its package.json name, or the sentence refusing a
 * package.json that does not state a string name.
 * @param {string} root
 * @returns {ReadonlyMap<string, string> | string}
 */
function workspaceDirectoriesByName(root) {
  /** @type {Map<string, string>} */
  const byName = new Map();
  for (const entry of providerPackageDirectories(root)) {
    const directory = path.join(root, ...entry.split("/"));
    const packageFile = path.join(directory, "package.json");
    const manifest = decodeJson(readFileSync(packageFile))?.value;
    if (!isObject(manifest) || typeof manifest.name !== "string") {
      return `${PREFIX}: ${packageFile}: the package.json is not a JSON object stating a string "name"`;
    }
    byName.set(manifest.name, directory);
  }
  return byName;
}

/**
 * The bundled packages under `root`, with their names, versions, keys and files; see the module's docblock.
 * @param {string} root
 * @returns {SetRead}
 */
export function bundledSet(root) {
  const listed = bundledList(root);
  if (!listed.ok) return listed;
  const directories = workspaceDirectoriesByName(root);
  if (typeof directories === "string") return { ok: false, refusal: directories };
  /** @type {Map<string, BundledPackage>} */
  const byName = new Map();
  for (const { name, version } of listed.packages) {
    const directory = directories.get(name);
    if (directory === undefined) {
      return {
        ok: false,
        refusal: `${PREFIX}: ${path.join(root, ...BUNDLED_LIST.split("/"))}: the entry ${JSON.stringify(name)} is no provider package of the repository's workspace`,
      };
    }
    byName.set(name, {
      name,
      version,
      key: /** @type {string} */ (name.split("/").at(-1)),
      directory,
      manifestFile: path.join(directory, MANIFEST_FILE),
      entryFile: path.join(directory, ...ENTRY_FILE.split("/")),
    });
  }
  /** @param {string} name @returns {BundledPackage} */
  const packageOf = (name) => /** @type {BundledPackage} */ (byName.get(name));
  return {
    ok: true,
    packages: listed.packages.map(({ name }) => packageOf(name)),
    variants: new Map([...listed.variants].map(([name, names]) => [name, names.map(packageOf)])),
  };
}

/**
 * The bundled packages under `root`, as {@link bundledSet} answers them, its refusal thrown: for a reader to which a
 * refused list is a defect to name, never a set to read around.
 * @param {string} root
 * @returns {readonly BundledPackage[]}
 */
export function bundledPackages(root) {
  const read = bundledSet(root);
  if (!read.ok) throw new Error(read.refusal);
  return read.packages;
}

/**
 * The bundled package under `root` whose key is `key`.
 * @param {string} root
 * @param {string} key
 * @returns {BundledPackage}
 * @throws {Error} With the set's refusal, or naming `key` where no bundled package has it.
 */
export function bundledPackage(root, key) {
  const found = bundledPackages(root).find((candidate) => candidate.key === key);
  if (found === undefined) throw new Error(`no bundled package of ${root} has the key ${JSON.stringify(key)}`);
  return found;
}
