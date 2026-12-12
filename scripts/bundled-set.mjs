/**
 * Studio's bundled provider set, in one place: which provider packages Studio bundles, where each one is, and which
 * files of it are its manifest and its entry. Every reader of the bundled packages as Studio data reads them from here,
 * so the day the packages are installed from the registry instead of held in this repository's workspace, this module
 * changes and its readers do not.
 *
 * Which packages are bundled is the list `distribution/bundled-providers.json` (`BUNDLED_LIST`), a JSON object whose key
 * `packages` is an array of repository-relative POSIX paths, each a provider package of the repository
 * (`providerPackageDirectories` in scripts/workspace-packages.mjs), none twice. Its one other key, `variants`, which it
 * may leave out, is an object from a variant's name, lower-case letters, digits and hyphens starting with a letter
 * (`VARIANT_NAME`), to an object whose one key, `withoutNative`, is an array of one or more of the listed `packages`,
 * none twice. What a variant means is the bundled step's (scripts/bundled-providers.ts, step 4).
 *
 * `bundledList(root)` reads the list once, a read whose ENOENT is the list's absence, and refuses it by one sentence
 * naming the file and the entry. `bundledSet(root)` answers each listed package with its package.json's `name` and
 * `version`, its `key`, the last segment of its name (`provider-<name>` for `@libredb/provider-<name>`), and its
 * directory, manifest file and entry file as absolute paths; a package.json that is not a JSON object stating a string
 * `name` and `version`, and two packages of one key, are each one more sentence naming the file or the key. Today a
 * package's directory is its workspace directory under `root` and its entry file is its source entry, `src/index.ts`.
 *
 * Nothing is cached: every call reads the files again, so a planted root reads as written. The module is plain
 * JavaScript, so Bun tests and scripts, the Node scripts and the Playwright helpers can all import it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { providerPackageDirectories } from "./workspace-packages.mjs";

/** The distribution list, relative to the repository's root. */
export const BUNDLED_LIST = "distribution/bundled-providers.json";

/** The form of a variant's name, in the list and on the bundled step's command line. */
export const VARIANT_NAME = /^[a-z][a-z0-9-]*$/;

/** The manifest's file name at a provider package's root. */
const MANIFEST_FILE = "libredb-provider.json";

/** The entry a provider package's source starts from, relative to its directory. */
const ENTRY_FILE = "src/index.ts";

/** The word each refusal starts with: the list's own name. */
const PREFIX = "bundled-providers";

/**
 * The list's answer: the listed package directories, repository-relative, in the list's order, and each variant's
 * `withoutNative` directories by its name, in the list's order, or its refusal.
 * @typedef {{ readonly ok: true, readonly packages: readonly string[], readonly variants: ReadonlyMap<string, readonly string[]> } | { readonly ok: false, readonly refusal: string }} ListRead
 */

/**
 * One bundled package: its package.json's `name` and `version`, its `key`, the last segment of its name, and its
 * directory, manifest file and entry file as absolute paths.
 * @typedef {{ readonly name: string, readonly version: string, readonly key: string, readonly directory: string, readonly manifestFile: string, readonly entryFile: string }} BundledPackage
 */

/**
 * The set's answer: the bundled packages in the list's order, and each variant's `withoutNative` packages by its name,
 * in the list's order, or its refusal.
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
 * The provider packages the list under `root` names; see the module's docblock.
 * @param {string} root
 * @returns {ListRead}
 */
export function bundledList(root) {
  const file = path.join(root, ...BUNDLED_LIST.split("/"));
  /** @param {string} why @returns {ListRead} */
  const refuse = (why) => ({ ok: false, refusal: `${PREFIX}: ${file}: ${why}` });
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return refuse("the list is missing");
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
  const providers = new Set(providerPackageDirectories(root));
  /** @type {string[]} */
  const packages = [];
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
  /** @type {Map<string, readonly string[]>} */
  const variants = new Map();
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
    /** @type {string[]} */
    const directories = [];
    for (const [index, entry] of without.entries()) {
      if (typeof entry !== "string") {
        return refuse(`the entry variants.${name}.withoutNative[${index}] is not a string`);
      }
      const named = `the entry ${JSON.stringify(entry)} of the variant ${quoted}`;
      if (!packages.includes(entry)) return refuse(`${named} is not a package the list names`);
      if (directories.includes(entry)) return refuse(`${named} is listed twice`);
      directories.push(entry);
    }
    variants.set(name, directories);
  }
  return { ok: true, packages, variants };
}

/**
 * The bundled packages under `root`, with their names, versions, keys and files; see the module's docblock.
 * @param {string} root
 * @returns {SetRead}
 */
export function bundledSet(root) {
  const listed = bundledList(root);
  if (!listed.ok) return listed;
  /** @type {Map<string, BundledPackage>} */
  const byEntry = new Map();
  /** @type {Set<string>} */
  const keys = new Set();
  for (const entry of listed.packages) {
    const directory = path.join(root, ...entry.split("/"));
    const packageFile = path.join(directory, "package.json");
    const decoded = decodeJson(readFileSync(packageFile));
    const manifest = decoded?.value;
    if (!isObject(manifest) || typeof manifest.name !== "string" || typeof manifest.version !== "string") {
      return {
        ok: false,
        refusal: `${PREFIX}: ${packageFile}: the package.json is not a JSON object stating a string "name" and "version"`,
      };
    }
    const key = /** @type {string} */ (manifest.name.split("/").at(-1));
    if (keys.has(key)) {
      return {
        ok: false,
        refusal: `${PREFIX}: ${packageFile}: the key ${JSON.stringify(key)}, the last segment of the name, is another listed package's too`,
      };
    }
    keys.add(key);
    byEntry.set(entry, {
      name: manifest.name,
      version: manifest.version,
      key,
      directory,
      manifestFile: path.join(directory, MANIFEST_FILE),
      entryFile: path.join(directory, ...ENTRY_FILE.split("/")),
    });
  }
  /** @param {string} entry @returns {BundledPackage} */
  const packageOf = (entry) => /** @type {BundledPackage} */ (byEntry.get(entry));
  return {
    ok: true,
    packages: listed.packages.map(packageOf),
    variants: new Map([...listed.variants].map(([name, entries]) => [name, entries.map(packageOf)])),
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
