#!/usr/bin/env bun
/**
 * The build output check (issue #2606): no provider package's code, nor a driver it declares, passes through Studio's
 * Next.js build. It reads a standalone build, never runs it, and fails when a file under its `.next` (the server's
 * build output) or its `node_modules` (the packages Next.js traced and the payload script copied) equals a file of a
 * provider package's source or of a driver the package declares, or holds the package's name.
 *
 * The packages are every package of the repository's bundled set, its installed copy under the bundled install
 * (`bundledSet` in scripts/bundled-set.mjs, whose refusal of a list or an install is the check's), and each package
 * directory named on the command line, each once by real path; with none at all the check is refused, since a check
 * that compares nothing asserts nothing. For each package:
 * - its package.json must be a JSON object with a string `name`, refused naming the file;
 * - its source files are every regular file of its directory outside any directory named `node_modules` (its own
 *   install is no part of its source); a symbolic link or junction in it is refused by name wherever it points, since
 *   the check would not compare its target;
 * - its drivers are the names of its package.json `dependencies`, `optionalDependencies` and `peerDependencies`, what
 *   it may load at run time, never its `devDependencies`, which are build tools. Each is found as Node.js finds a
 *   package directory from the package's directory: the nearest `node_modules/<name>/package.json` above it, its real
 *   path taken, so a workspace link reaches the package itself. A declared driver that is not installed is refused by
 *   name, except a driver the package declares only under `optionalDependencies` that the bundled install's lockfile
 *   (`BUNDLED_LOCKFILE`) locks only for another platform: every entry locking that name states an `os`, a `cpu` or a
 *   `libc` that excludes the host's (`Host`, read as npm reads the three, a `!` value excluding that value), such as
 *   another target's native binding. A package on no disk here is in no build made here, so such a driver is named on
 *   the package's pass line as not installed and not compared. An optional driver the lockfile locks for this host, or
 *   does not lock, is a failed install and is refused by name, and so is any when the lockfile is not a JSONC object
 *   with a `packages` object, which is read only once an optional driver is missing. A driver's files are every
 *   regular file of its directory outside its own nested `node_modules` (its
 *   dependencies are not the package's declaration); a link in it is judged by the rule below, its tree being that
 *   directory without its nested `node_modules`;
 * - an empty file is left out of the compared files: it equals every other empty file and identifies nothing; so is an
 *   empty module, which tsc emits for every module that declares only types, so it equals every other such file
 *   whatever package it is in: an ES module whose text is `export {};`, or a CommonJS module whose text is
 *   `"use strict";` and `Object.defineProperty(exports, "__esModule", { value: true });` on the next line, each
 *   followed by nothing but whitespace;
 * - its name, as UTF-8 bytes, is searched in every payload file, across the boundaries of the chunks it is read in, and
 *   a file that holds it fails wherever it holds it. Studio's code names no provider package: a package's grants are
 *   its own manifest's or its operator's lock entry's, never in Studio's register.
 *
 * The scanned files are every regular file under the standalone's `.next` and `node_modules`, the tree it walks. The
 * standalone must hold both directories, each refused by name when missing.
 *
 * The client chunk rule (issue #2679): no file under the standalone's `.next/static`, the client tree the browser
 * downloads, holds a server-only marker. The payload script copies that tree into the payload beside the standalone
 * output (scripts/build-standalone-payload.sh), so a standalone without it is refused by name: a rule that read no
 * client chunk would assert nothing, and so would one over a `.next/static` holding no file. Its files are the walked
 * files under `.next/static`, each read through one descriptor in chunks, a marker found across the boundaries of the
 * chunks it is read in. Every marker is read from committed data at run time, never copied by hand:
 * - the grants each checked package's manifest (`MANIFEST_FILE_NAME`) states for each of its engines, one marker per
 *   engine: the longest run, among the strings of the engine's `grants` member, holding no character a JavaScript or
 *   JSON writer may escape (the same runs as the sentences below), so a manifest or grant row imported by a client
 *   module is found whichever way its chunk quotes it. The whole JSON text is no marker: Turbopack writes a JSON module
 *   into a client chunk as a single-quoted `JSON.parse('...')` text, escaping each apostrophe and backslash, and into a
 *   server chunk as plain JSON text (both measured in Next.js 16.4.6, neither documented), and most reasons hold an
 *   apostrophe. A `grants` member with no such run of `SENTENCE_RUN_MIN_BYTES` is refused naming its engine: its row
 *   could reach a client chunk unseen. A manifest stating no grant (an operator's package) adds none. The committed
 *   grant register, src/lib/grant-register/register.json, adds none either: it must stay empty, since a row of an
 *   engine Studio does not serve is refused (src/lib/db/claim-grants.ts reads it), and today's grants are the
 *   manifests' own;
 * - the `$id` of the grant register schema and of the provider manifest schema, the one imported from Studio's source
 *   and the other through its package's exports: both are admission schemas, which only the server and the lock command read;
 * - the sentences of the members of an engine's `statementLanguageData.agent` that only a server facet reads, the
 *   closed list `SERVER_ONLY_AGENT_MEMBERS` naming the reader of each. Its other members (`text.copy`,
 *   `text.investigation`, `text.posture`, `text.dataAnalysis`, `readings`, `card`) and the language's `confirmation`
 *   are served to the browser (the agent panel of src/lib/catalog/client-catalog.ts, read by
 *   src/lib/agent/languages/declared-client.ts), so their words are no marker. Each string under a listed member
 *   yields one marker: its longest run holding no character a JavaScript or JSON writer may escape (a quote, a
 *   backslash, a backtick, a dollar sign, a control character or any character past U+007E), so the marker is found
 *   whichever way a chunk quotes the string; a run shorter than `SENTENCE_RUN_MIN_BYTES` (a code, a key, a fill name)
 *   is vocabulary rather than a sentence, and yields none.
 * A marker met twice keeps the label of its first source, in package and engine order. A manifest that is missing, is
 * not JSON, or is not an object whose `engines` are objects each with a string `id` is refused naming the file, and so
 * is an engine whose `grants`, `statementLanguageData` or `statementLanguageData.agent` member is present and of
 * another type than the manifest schema allows; the check does not otherwise validate a manifest, which admission does.
 *
 * A symbolic link or junction met in a walked tree (the standalone's, or a driver's directory) is never followed and
 * never skipped silently. Its target is read with readlink (which answers a Windows junction's target too), resolved
 * from the link's own directory, and judged by its real path, so a target reached through another link is judged by
 * where it really is. A target inside the tree is accepted, since the walk reads it where it lives; a target outside
 * the tree, or one that does not exist, is a problem naming the link and its target. Turbopack writes such a link for
 * every external package: `.next/node_modules/<package>-<hash>` to `../../node_modules/<package>` (one level deeper
 * for a scoped package), inside the standalone, so the package's files are read once, under `node_modules`.
 *
 * A driver some core module still imports, which Next.js then traces into the payload, is excepted by
 * `CORE_IMPORTED_DRIVERS`, a closed list naming the importer: a declared driver listed there is not compared. Every
 * run checks every entry: its importer must be a repository path under one of the isolation ratchet's core roots
 * (src, bin, scripts, vscode-extension/src), exist, and import a module of the driver, read from its syntax tree by
 * `importedModuleNames` of scripts/typescript-syntax.mts (static and dynamic imports, `require` and re-exports alike,
 * every importer parsed in one batch); a stale entry is
 * refused naming it, and so is an entry whose driver no checked package declares, since it would except nothing. The
 * list is empty while no core module imports a provider package's driver. The core import refusal of
 * tests/unit/package-imports.test.ts reads the same list, `DRIVER_FIELDS` and `exceptionProblem`, so a core import of a
 * declared driver fails there unless an entry here names its importer.
 *
 * Output: every problem on standard error, one per line, exit 1; or, on a pass, one line per package on standard
 * output naming its counts and its drivers, plus one line per exception used, then one line naming the client files
 * read and the markers compared, exit 0. Any command line but
 * `--standalone <absolute directory>` followed by absolute package directories prints the usage, exit 2.
 *
 * CI runs it in the "Engine Smoke - Build Payload" job of .github/workflows/ci.yml over the extracted payload, naming
 * the out-of-tree fixture (tests/fixtures/out-of-tree-provider), and the out-of-tree acceptance's build output step
 * runs it over the fixture it packed (scripts/out-of-tree-acceptance.ts). Its logic is held by
 * tests/unit/scripts/check-build-output.test.ts.
 *
 * Run: bun scripts/check-build-output.ts --standalone <absolute directory> [<absolute package directory> ...]
 */
import { createHash } from "node:crypto";
import {
  type Dirent,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import grantRegisterSchema from "@/lib/grant-register/register.schema.json";
import manifestSchema from "@libredb/provider-sdk/manifest.schema.json";
import { MANIFEST_FILE_NAME } from "../src/lib/provider-host/provider-artifact";
import { packageNameOf } from "./check-lib-load.mjs";
import { BUNDLED_LOCKFILE, bundledSet } from "./bundled-set.mjs";
import { importedModuleNames, parseSources } from "./typescript-syntax.mjs";

const USAGE =
  "Usage: bun scripts/check-build-output.ts --standalone <absolute directory> [<absolute package directory> ...]";
const PREFIX = "check-build-output";

/** The size of each read of the scan. */
const SCAN_CHUNK_BYTES = 1024 * 1024;

/** What tsc emits for a module that declares only types, before any trailing whitespace. */
/** The texts tsc emits for a module that declares only types: the ES module's and the CommonJS module's. */
const EMPTY_MODULES: readonly Buffer[] = [
  Buffer.from("export {};", "utf8"),
  Buffer.from('"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });', "utf8"),
];

/** The most bytes an empty module can take with CRLF line ends: a longer file is no empty module, and is not decoded. */
const EMPTY_MODULE_MAX_BYTES = Math.max(
  ...EMPTY_MODULES.map((empty) => empty.length + empty.filter((byte) => byte === 0x0a).length),
);

/** The bytes of ASCII whitespace: space, tab, line feed and carriage return. */
const WHITESPACE_BYTES: ReadonlySet<number> = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** The roots a core module lives under, relative to the repository: the isolation ratchet's core roots. */
const CORE_ROOTS: readonly string[] = Object.freeze(["src", "bin", "scripts", "vscode-extension/src"]);

/** The package.json members whose names are a package's drivers. */
export const DRIVER_FIELDS: readonly string[] = Object.freeze([
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
]);

/** A driver of a provider package that a core module still imports, and that module, relative to the repository. */
export interface CoreImportedDriver {
  readonly driver: string;
  readonly importer: string;
}

/** The closed exception list: empty while no core module imports a provider package's driver. */
export const CORE_IMPORTED_DRIVERS: readonly CoreImportedDriver[] = Object.freeze([]);

/** A text no client chunk may hold, and the label a failure names it by. */
export interface Marker {
  readonly text: string;
  readonly label: string;
}

/** A member of an engine's `statementLanguageData.agent` that only a server facet reads, and that reader. */
export interface ServerOnlyMember {
  /** The member's path under the agent part, `.`-separated. */
  readonly path: string;
  readonly reader: string;
}

/** The members of an engine's agent part only the server reads; every other member is served to the browser. */
export const SERVER_ONLY_AGENT_MEMBERS: readonly ServerOnlyMember[] = Object.freeze([
  { path: "request", reader: "the request form, read by src/lib/agent/languages/declared-server.ts" },
  { path: "mcp", reader: "the MCP part, read by src/lib/agent/languages/declared-mcp.ts" },
  { path: "text.advice", reader: "src/lib/agent/languages/declared-server.ts" },
  { path: "text.grounding", reader: "src/lib/agent/languages/declared-server.ts" },
  { path: "text.writtenIn", reader: "src/lib/agent/languages/declared-server.ts" },
]);

/** The fewest bytes a run of an agent or grant string must hold to be a sentence, and so a marker. */
const SENTENCE_RUN_MIN_BYTES = 32;

/** The characters a JavaScript or JSON writer may escape: a marker is a run holding none of them. */
const ESCAPABLE = /["'\\`$\u0000-\u001f\u007f-\uffff]+/;

/** The `$id` of each admission schema, which only the server and the lock command read. */
export const SCHEMA_ID_MARKERS: readonly Marker[] = Object.freeze([
  { text: grantRegisterSchema.$id, label: `the $id of the grant register schema, ${grantRegisterSchema.$id}` },
  { text: manifestSchema.$id, label: `the $id of the provider manifest schema, ${manifestSchema.$id}` },
]);

/** What the check reads. */
export interface CheckOptions {
  /** The repository's real path: its provider packages are compared, and its core modules hold the exceptions. */
  readonly repositoryRoot: string;
  /** The standalone build, holding `.next` and `node_modules`. */
  readonly standalone: string;
  /** Absolute package directories compared besides the repository's provider packages. */
  readonly packageDirectories: readonly string[];
  /** The exception list; `CORE_IMPORTED_DRIVERS` when the command runs. */
  readonly exceptions: readonly CoreImportedDriver[];
  /** The size of each read of the scan. */
  readonly chunkSize?: number;
  /** The platform an optional driver's lock entry is read against; `hostOf()` when the command runs. */
  readonly host: Host;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A platform as npm and bun read a package's `os`, `cpu` and `libc`: `process.platform`, `process.arch` and libc. */
export interface Host {
  readonly os: string;
  readonly cpu: string;
  /** `glibc` or `musl` on Linux; undefined elsewhere, where no package states a libc. */
  readonly libc?: "glibc" | "musl";
}

/** The platform this process runs on. */
export function hostOf(): Host {
  if (process.platform !== "linux") return { os: process.platform, cpu: process.arch };
  const header = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  return { os: process.platform, cpu: process.arch, libc: header.header?.glibcVersionRuntime ? "glibc" : "musl" };
}

/**
 * Whether the stated `os`, `cpu` or `libc` value `stated` excludes `value`, as npm reads it: a string or a list of
 * strings, each a value to hold or, written `!<value>`, one to refuse; absent excludes nothing. A host with no libc is
 * excluded by any stated libc.
 */
function excludes(stated: unknown, value: string | undefined): boolean {
  if (stated === undefined) return false;
  const values = (Array.isArray(stated) ? stated : [stated]).filter((item): item is string => typeof item === "string");
  if (value === undefined) return values.length > 0;
  if (values.includes(`!${value}`)) return true;
  const held = values.filter((item) => !item.startsWith("!"));
  return held.length > 0 && !held.includes(value);
}

/**
 * The targets of every entry of the bundled lockfile under `repositoryRoot`, by package name: the third element of an
 * entry `[<name>@<version>, ..., <targets>, ...]`, an object, or an empty one where it is none; or null when the
 * lockfile is not a JSONC object with a `packages` object.
 */
function lockedTargets(repositoryRoot: string): Map<string, Record<string, unknown>[]> | null {
  let lock: unknown;
  try {
    lock = Bun.JSONC.parse(readFileSync(path.join(repositoryRoot, ...BUNDLED_LOCKFILE.split("/")), "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(lock) || !isRecord(lock.packages)) return null;
  const targets = new Map<string, Record<string, unknown>[]>();
  for (const entry of Object.values(lock.packages)) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
    const name = entry[0].slice(0, entry[0].lastIndexOf("@"));
    targets.set(name, [...(targets.get(name) ?? []), isRecord(entry[2]) ? entry[2] : {}]);
  }
  return targets;
}

/** Whether every entry `locked` holds of a package excludes `host`: true only where it holds one at least. */
function lockedAway(locked: readonly Record<string, unknown>[] | undefined, host: Host): boolean {
  if (locked === undefined || locked.length === 0) return false;
  return locked.every(
    (targets) => excludes(targets.os, host.os) || excludes(targets.cpu, host.cpu) || excludes(targets.libc, host.libc),
  );
}

/** What the check found: its problems, and on a pass the lines naming what it compared. */
export interface CheckResult {
  readonly problems: string[];
  readonly lines: string[];
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A path relative to `directory`, `/`-separated. */
const relativeOf = (directory: string, file: string): string =>
  path.relative(directory, file).split(path.sep).join("/");

/**
 * A link a walk cannot accept: its path, its target resolved from the link's own directory, and why: the target lies
 * outside the walked trees, or does not exist.
 */
export interface RefusedLink {
  readonly link: string;
  readonly target: string;
  readonly exists: boolean;
}

/** What a walk reads: its trees, every directory named in `skipped` left out of each. */
interface WalkedTrees {
  readonly roots: readonly string[];
  readonly skipped: readonly string[];
}

/** The real path of `target`, or null when it does not exist. */
function realTarget(target: string): string | null {
  try {
    return realpathSync.native(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Whether real path `real` lies in one of the real `roots`, outside every directory named in `skipped`. */
function insideTrees(real: string, roots: readonly string[], skipped: readonly string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(root, real);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
    return !relative.split(path.sep).some((segment) => skipped.includes(segment));
  });
}

/**
 * Every regular file under `directory`, recursively, sorted, outside any directory named in `trees.skipped`. A symbolic
 * link or junction (Windows junctions included: lstat names them links and readlink answers their target) is never
 * followed and never skipped silently: its target, read with readlink and resolved from the link's own directory, is
 * judged by its real path, so a target reached through another link is judged by where it really is. A target inside
 * one of `trees.roots` (outside its skipped directories) is accepted, since a walk of those trees reads it where it
 * lives; every other link, its target outside them or missing, is handed to `onLink`, sorted by path. With no root,
 * every link is handed over.
 */
function walk(directory: string, trees: WalkedTrees, onLink: (refused: RefusedLink) => void): string[] {
  const roots = trees.roots.map((root) => realpathSync.native(root));
  const files: string[] = [];
  const refused: RefusedLink[] = [];
  const pending = [directory];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const name of readdirSync(next)) {
      if (trees.skipped.includes(name)) continue;
      const child = path.join(next, name);
      // lstat rather than the directory listing's type: it names a Windows junction a link as well.
      const stats = lstatSync(child);
      if (stats.isSymbolicLink()) {
        const target = path.resolve(path.dirname(child), readlinkSync(child));
        const real = realTarget(target);
        if (real === null || !insideTrees(real, roots, trees.skipped)) {
          refused.push({ link: child, target, exists: real !== null });
        }
      } else if (stats.isDirectory()) pending.push(child);
      else if (stats.isFile()) files.push(child);
    }
  }
  for (const link of refused.sort((a, b) => (a.link < b.link ? -1 : 1))) onLink(link);
  return files.sort();
}

/** Why a refused link is refused: its target and, unless it does not exist, the trees it lies outside of. */
const linkReason = (refused: RefusedLink, outside: string): string =>
  refused.exists ? `to ${refused.target}, which lies outside ${outside}` : `to ${refused.target}, which does not exist`;

/**
 * Every regular file under `directory`, recursively, sorted. A link whose target lies inside `within` (by default
 * `directory` itself) is accepted and not followed, since the walk of those trees reads its target where it lives; a
 * link whose target lies outside them or does not exist is handed to `onLink`, which by default raises an error naming
 * the link and its target.
 */
export function regularFiles(
  directory: string,
  options: { within?: readonly string[]; onLink?: (refused: RefusedLink) => void } = {},
): string[] {
  const within = options.within ?? [directory];
  const onLink =
    options.onLink ??
    ((refused: RefusedLink) => {
      const reason = linkReason(refused, within.join(" and "));
      throw new Error(
        `${refused.link} is a symbolic link or junction ${reason}${refused.exists ? ", so the scan would not read it" : ""}`,
      );
    });
  return walk(directory, { roots: within, skipped: [] }, onLink);
}

/**
 * A descriptor of `file` whose fstat confirms a regular file, so what is read is what was judged: no path is checked
 * and then read. A path that is no longer a regular file raises an error naming it.
 */
function openRegularFile(file: string): number {
  const descriptor = openSync(file, "r");
  if (!fstatSync(descriptor).isFile()) {
    closeSync(descriptor);
    throw new Error(`${file} is no longer a regular file`);
  }
  return descriptor;
}

/** The bytes of `file`, read through one descriptor that `openRegularFile` confirms. */
function readRegularFile(file: string): Buffer {
  const descriptor = openRegularFile(file);
  try {
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Whether the directory listing of `file`'s parent names it a regular file: a link is not one, and is not followed. */
function listedAsFile(file: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(path.dirname(file), { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
  return entries.find((entry) => entry.name === path.basename(file))?.isFile() === true;
}

/**
 * Whether `bytes` are an empty module, one of `EMPTY_MODULES` followed by nothing but whitespace, its line ends LF or
 * CRLF.
 */
function isEmptyModule(bytes: Buffer): boolean {
  let end = bytes.length;
  while (end > 0 && WHITESPACE_BYTES.has(bytes[end - 1] as number)) end -= 1;
  if (end > EMPTY_MODULE_MAX_BYTES) return false;
  const text = Buffer.from(bytes.subarray(0, end).toString("latin1").replaceAll("\r\n", "\n"), "latin1");
  return EMPTY_MODULES.some((empty) => text.equals(empty));
}

/** How often `pattern` occurs in `window` ending past its first `seen` bytes, which an earlier window counted. */
function occurrencesEndingPast(window: Buffer, pattern: Buffer, seen: number): number {
  let count = 0;
  for (let at = window.indexOf(pattern); at !== -1; at = window.indexOf(pattern, at + 1)) {
    if (at + pattern.length > seen) count += 1;
  }
  return count;
}

/**
 * A file's SHA-256 and how often it holds each of `patterns`, read in chunks of `chunkSize` bytes with an overlap one
 * byte shorter than the longest pattern; each occurrence is counted once, in the window its last byte arrives in.
 */
function scanFile(
  file: string,
  patterns: readonly Buffer[],
  chunkSize: number,
): { digest: string; counts: Map<Buffer, number> } {
  const overlap = Math.max(0, ...patterns.map((pattern) => pattern.length - 1));
  const hash = createHash("sha256");
  const counts = new Map<Buffer, number>(patterns.map((pattern) => [pattern, 0]));
  const descriptor = openRegularFile(file);
  try {
    const chunk = Buffer.alloc(chunkSize);
    let tail = Buffer.alloc(0);
    for (let read = readSync(descriptor, chunk); read > 0; read = readSync(descriptor, chunk)) {
      const bytes = chunk.subarray(0, read);
      hash.update(bytes);
      const window = Buffer.concat([tail, bytes]);
      for (const pattern of patterns) {
        counts.set(pattern, (counts.get(pattern) as number) + occurrencesEndingPast(window, pattern, tail.length));
      }
      tail = Buffer.from(window.subarray(Math.max(0, window.length - overlap)));
    }
  } finally {
    closeSync(descriptor);
  }
  return { digest: hash.digest("hex"), counts };
}

/**
 * The problems of a scan: each file of `files` that equals a compared file (its SHA-256 is a key of `digests`, whose
 * value labels it) or holds a text of `needles`; a scan of no file fails, since it would assert nothing.
 */
export function scanProblems(
  files: readonly string[],
  needles: readonly string[],
  digests: ReadonlyMap<string, string>,
  chunkSize: number = SCAN_CHUNK_BYTES,
): string[] {
  if (files.length === 0) return ["the build scan found no file to read"];
  const patterns = new Map<string, Buffer>();
  const patternOf = (text: string): Buffer => {
    const known = patterns.get(text);
    if (known !== undefined) return known;
    const bytes = Buffer.from(text, "utf8");
    patterns.set(text, bytes);
    return bytes;
  };
  for (const needle of needles) patternOf(needle);
  return files.flatMap((file) => {
    const { digest, counts } = scanFile(file, [...patterns.values()], chunkSize);
    const label = digests.get(digest);
    const held = needles.filter((needle) => (counts.get(patternOf(needle)) as number) > 0);
    return [
      ...(label === undefined ? [] : [`${file} equals ${label}`]),
      ...held.map((needle) => `${file} holds ${needle}`),
    ];
  });
}

/** Whether `inner` is `outer` or lies under it, both relative `/`-separated paths. */
const under = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(`${outer}/`);

/** The refusal of exception `entry`, giving `why`. */
const exceptionRefusal = (entry: CoreImportedDriver, why: string): string =>
  `${PREFIX}: the exception for ${entry.driver} imported by ${entry.importer}: ${why}`;

/** The problem with an exception, or null when its importer is a core module that imports a module of its driver. */
export async function exceptionProblem(entry: CoreImportedDriver, repositoryRoot: string): Promise<string | null> {
  return (await exceptionProblems([entry], repositoryRoot))[0] as string | null;
}

/** The problem with each of `entries`, in their order, as `exceptionProblem` reads it, every importer parsed at once. */
async function exceptionProblems(
  entries: readonly CoreImportedDriver[],
  repositoryRoot: string,
): Promise<(string | null)[]> {
  const importers = entries.map((entry) => exceptionImporter(entry, repositoryRoot));
  const read = importers.filter((importer) => typeof importer !== "string");
  const trees = await parseSources(read);
  return importers.map((importer, at) => {
    if (typeof importer === "string") return importer;
    const entry = entries[at] as CoreImportedDriver;
    const specifiers = importedModuleNames(trees[read.indexOf(importer)] as (typeof trees)[number]);
    const imports = specifiers.some(
      (specifier) => !specifier.startsWith(".") && packageNameOf(specifier) === entry.driver,
    );
    return imports ? null : exceptionRefusal(entry, `the importer imports no module of ${entry.driver}`);
  });
}

/** The importer of exception `entry` with its text, or the refusal of an importer that is no core module. */
function exceptionImporter(entry: CoreImportedDriver, repositoryRoot: string): string | { path: string; text: string } {
  const refuse = (why: string) => exceptionRefusal(entry, why);
  const normal = path.posix.normalize(entry.importer);
  if (normal !== entry.importer || !CORE_ROOTS.some((root) => under(normal, root))) {
    return refuse(
      `the importer is not under ${CORE_ROOTS.slice(0, -1)
        .map((root) => `${root}/`)
        .join(", ")} or ${CORE_ROOTS.at(-1)}/`,
    );
  }
  const file = path.join(repositoryRoot, ...normal.split("/"));
  // The importer's type comes from its parent's listing and its bytes through one descriptor (CodeQL
  // js/file-system-race): no path is checked and then read.
  if (!listedAsFile(file)) return refuse("the importer does not exist");
  return { path: normal, text: readRegularFile(file).toString("utf8") };
}

/** The directory of package `name` as Node.js finds it from `from`, its real path; null when none holds it. */
function installedPackage(name: string, from: string): string | null {
  let current = path.resolve(from);
  for (;;) {
    const candidate = path.join(current, "node_modules", ...name.split("/"));
    if (lstatSync(path.join(candidate, "package.json"), { throwIfNoEntry: false }) !== undefined) {
      return realpathSync.native(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Every regular file under `directory` outside any directory named `node_modules`. A link whose target lies inside
 * `within` (outside its `node_modules` directories) is accepted; `onLink` sees every other.
 */
const filesOutsideNodeModules = (
  directory: string,
  within: readonly string[],
  onLink: (refused: RefusedLink) => void,
): string[] => walk(directory, { roots: within, skipped: ["node_modules"] }, onLink);

/** One package as the check compares it. */
interface ComparedPackage {
  readonly name: string;
  readonly sourceFiles: number;
  readonly driverFiles: number;
  readonly drivers: readonly string[];
  /**
   * The drivers declared only under `optionalDependencies` that are not installed and that the bundled lockfile locks
   * only for another platform, so not compared.
   */
  readonly absent: readonly string[];
  readonly excepted: readonly CoreImportedDriver[];
  readonly grants: readonly Marker[];
  readonly sentences: readonly Marker[];
}

/** What a package's optional drivers are read against: the host, and the bundled lockfile's targets, read once. */
interface OptionalReading {
  readonly host: Host;
  readonly locked: () => Map<string, Record<string, unknown>[]> | null;
}

/** Reads the package at `directory` into `digests`; its summary, or its refusals. */
function comparedPackage(
  directory: string,
  exceptions: readonly CoreImportedDriver[],
  digests: Map<string, string>,
  optional: OptionalReading,
): ComparedPackage | string[] {
  const packageFile = path.join(directory, "package.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(packageFile, "utf8"));
  } catch {
    manifest = undefined;
  }
  if (!isRecord(manifest) || typeof manifest.name !== "string" || manifest.name === "") {
    return [`${PREFIX}: ${packageFile} is not a JSON object with a package name`];
  }
  const name = manifest.name;
  const refusals: string[] = [];
  const markers = packageMarkers(directory, name);
  if (Array.isArray(markers)) refusals.push(...markers);
  const record = (file: string, label: string): boolean => {
    const bytes = readRegularFile(file);
    if (bytes.length === 0 || isEmptyModule(bytes)) return false;
    const digest = sha256(bytes);
    if (!digests.has(digest)) digests.set(digest, label);
    return true;
  };
  // A package's source holds no link at all: every link there is refused, wherever it points.
  const sources = filesOutsideNodeModules(directory, [], ({ link }) =>
    refusals.push(
      `${PREFIX}: ${link} is a symbolic link or junction inside ${name}'s directory, so the check would not compare its target`,
    ),
  ).filter((file) => record(file, `${name}'s ${relativeOf(directory, file)}`));

  const declared = [
    ...new Set(DRIVER_FIELDS.flatMap((field) => Object.keys(isRecord(manifest[field]) ? manifest[field] : {}))),
  ].sort();
  const excepted = exceptions.filter((entry) => declared.includes(entry.driver));
  const required = new Set(
    ["dependencies", "peerDependencies"].flatMap((field) =>
      Object.keys(isRecord(manifest[field]) ? manifest[field] : {}),
    ),
  );
  const candidates = declared.filter((driver) => !excepted.some((entry) => entry.driver === driver));
  const drivers: string[] = [];
  const absent: string[] = [];
  // The unreadable lockfile is refused once per package, whatever number of its optional drivers it leaves unread.
  let lockUnread = false;
  let driverFiles = 0;
  for (const driver of candidates) {
    const installed = installedPackage(driver, directory);
    if (installed === null && !required.has(driver)) {
      const locked = optional.locked();
      const { host } = optional;
      if (locked === null) {
        if (lockUnread) continue;
        lockUnread = true;
        refusals.push(
          `${PREFIX}: ${BUNDLED_LOCKFILE} is not a JSONC object with a packages object, so no optional driver that is not installed can be read as locked for another host`,
        );
      } else if (lockedAway(locked.get(driver), host)) absent.push(driver);
      else {
        refusals.push(
          `${PREFIX}: ${driver}, an optional driver ${name} declares, is not installed in any node_modules above ${directory}, and ${BUNDLED_LOCKFILE} does not lock it only for another os, cpu or libc than this host's (${[host.os, host.cpu, host.libc ?? "no libc"].join(", ")})`,
        );
      }
      continue;
    }
    if (installed === null) {
      refusals.push(
        `${PREFIX}: ${driver}, a driver ${name} declares, is not installed in any node_modules above ${directory}`,
      );
      continue;
    }
    const onLink = (refused: RefusedLink) =>
      refusals.push(
        `${PREFIX}: ${refused.link} is a symbolic link or junction inside ${driver}'s directory, a driver ${name} declares, ${linkReason(refused, "that directory or in its nested node_modules")}${refused.exists ? ", so the check would not compare it" : ""}`,
      );
    drivers.push(driver);
    driverFiles += filesOutsideNodeModules(installed, [installed], onLink).filter((file) =>
      record(file, `${driver} ${relativeOf(installed, file)}, a driver ${name} declares`),
    ).length;
  }
  if (refusals.length > 0 || Array.isArray(markers)) return refusals;
  return { name, sourceFiles: sources.length, driverFiles, drivers, absent, excepted, ...markers };
}

/** Every string under `value`, in order: the value itself, or the strings of its items or member values. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (isRecord(value)) return Object.values(value).flatMap(stringsOf);
  return [];
}

/** The longest run of `text` holding no escapable character, the first of equal length; empty when none. */
const longestRun = (text: string): string =>
  text.split(ESCAPABLE).reduce((longest, run) => (run.length > longest.length ? run : longest), "");

/** The member at `dotted` under `record`, or undefined. */
const memberAt = (record: Record<string, unknown>, dotted: string): unknown =>
  dotted.split(".").reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), record);

/**
 * The server-only markers the manifest of package `name` at `directory` states: its engines' grants and the sentences
 * of their server-only agent members; or the refusals of a manifest the check cannot read.
 */
export function packageMarkers(
  directory: string,
  name: string,
): { readonly grants: Marker[]; readonly sentences: Marker[] } | string[] {
  const file = path.join(directory, MANIFEST_FILE_NAME);
  let manifest: unknown;
  try {
    manifest = JSON.parse(readRegularFile(file).toString("utf8"));
  } catch {
    manifest = undefined;
  }
  const engines = isRecord(manifest) ? manifest.engines : undefined;
  if (
    !Array.isArray(engines) ||
    !engines.every((engine): engine is Record<string, unknown> => isRecord(engine) && typeof engine.id === "string")
  ) {
    return [`${PREFIX}: ${file} is not a JSON object whose engines are objects each with a string id`];
  }
  const refusals: string[] = [];
  const grants: Marker[] = [];
  const sentences: Marker[] = [];
  for (const engine of engines) {
    const id = engine.id as string;
    if (engine.grants !== undefined) {
      if (!isRecord(engine.grants)) {
        refusals.push(`${PREFIX}: ${file}: its engine ${id} states a grants member that is not an object`);
      } else {
        const run = stringsOf(engine.grants)
          .map(longestRun)
          .reduce((longest, next) => (next.length > longest.length ? next : longest), "");
        if (Buffer.byteLength(run, "utf8") >= SENTENCE_RUN_MIN_BYTES) {
          grants.push({ text: run, label: `the grants ${name} states for its engine ${id}` });
        } else {
          refusals.push(
            `${PREFIX}: ${file}: its engine ${id} states grants holding no string with a run of ${SENTENCE_RUN_MIN_BYTES} bytes free of escapable characters, so no client chunk could be searched for them`,
          );
        }
      }
    }
    const language = engine.statementLanguageData;
    const agent = isRecord(language) ? language.agent : null;
    if (
      (language !== undefined && !isRecord(language)) ||
      (agent !== undefined && agent !== null && !isRecord(agent))
    ) {
      refusals.push(
        `${PREFIX}: ${file}: its engine ${id} states a statementLanguageData member that is not an object, or a statementLanguageData.agent member that is neither an object nor null`,
      );
      continue;
    }
    if (!isRecord(agent)) continue;
    for (const member of SERVER_ONLY_AGENT_MEMBERS) {
      for (const text of stringsOf(memberAt(agent, member.path))) {
        const run = longestRun(text);
        if (Buffer.byteLength(run, "utf8") < SENTENCE_RUN_MIN_BYTES) continue;
        sentences.push({
          text: run,
          label: `the text "${run}" of ${name}'s engine ${id}, from statementLanguageData.agent.${member.path}`,
        });
      }
    }
  }
  return refusals.length > 0 ? refusals : { grants, sentences };
}

/**
 * The client chunk rule's problems over `files`, the walked files under `<standalone>/.next/static`: one per file and
 * marker it holds, sorted by file then marker order.
 */
function clientChunkProblems(files: readonly string[], markers: readonly Marker[], chunkSize: number): string[] {
  const patterns = markers.map((marker) => Buffer.from(marker.text, "utf8"));
  return files.flatMap((file) => {
    const { counts } = scanFile(file, patterns, chunkSize);
    return markers
      .filter((_, index) => (counts.get(patterns[index] as Buffer) as number) > 0)
      .map((marker) => `${file} is a client chunk and holds ${marker.label}, which only the server reads`);
  });
}

/** `markers` with each text once, under the label of its first source. */
function distinctMarkers(markers: readonly Marker[]): Marker[] {
  const seen = new Set<string>();
  return markers.filter((marker) => {
    if (seen.has(marker.text)) return false;
    seen.add(marker.text);
    return true;
  });
}

/** The trees of a standalone the check reads: its `.next` and its `node_modules`. */
export const standaloneTrees = (standalone: string): string[] =>
  [".next", "node_modules"].map((directory) => path.join(standalone, directory));

/** The refusal of a standalone missing `directory`, or null. */
function missingDirectory(standalone: string, directory: string): string | null {
  return lstatSync(path.join(standalone, directory), { throwIfNoEntry: false })?.isDirectory() === true
    ? null
    : `${PREFIX}: ${standalone} holds no ${directory} directory`;
}

/** Checks the standalone `options` names against its packages; see the module's docblock. */
export async function checkBuildOutput(options: CheckOptions): Promise<CheckResult> {
  const { repositoryRoot, standalone } = options;
  const refusals: string[] = [];
  for (const directory of [".next", "node_modules"]) {
    const missing = missingDirectory(standalone, directory);
    if (missing !== null) refusals.push(missing);
  }
  // Only when .next is there: a standalone without .next is refused for that alone.
  if (missingDirectory(standalone, ".next") === null) {
    const missing = missingDirectory(standalone, ".next/static");
    if (missing !== null) refusals.push(missing);
  }
  for (const problem of await exceptionProblems(options.exceptions, repositoryRoot)) {
    if (problem !== null) refusals.push(problem);
  }

  const directories: string[] = [];
  const seen = new Set<string>();
  const bundled = bundledSet(repositoryRoot);
  if (!bundled.ok) refusals.push(bundled.refusal);
  const candidates = [
    ...(bundled.ok ? bundled.packages.map((pkg) => pkg.directory) : []),
    ...options.packageDirectories,
  ];
  for (const directory of candidates) {
    const stats = lstatSync(directory, { throwIfNoEntry: false });
    if (stats === undefined) {
      refusals.push(`${PREFIX}: ${directory}: the package directory does not exist`);
      continue;
    }
    if (!stats.isDirectory()) {
      refusals.push(`${PREFIX}: ${directory} is not a directory`);
      continue;
    }
    const real = realpathSync.native(directory);
    if (seen.has(real)) continue;
    seen.add(real);
    directories.push(directory);
  }
  if (bundled.ok && candidates.length === 0) {
    refusals.push(`${PREFIX}: no provider package to compare: the bundled list names none and none was named`);
  }

  const digests = new Map<string, string>();
  const packages: ComparedPackage[] = [];
  let locked: ReturnType<typeof lockedTargets> | undefined;
  const optional: OptionalReading = {
    host: options.host,
    locked: () => {
      if (locked === undefined) locked = lockedTargets(repositoryRoot);
      return locked;
    },
  };
  for (const directory of directories) {
    const compared = comparedPackage(directory, options.exceptions, digests, optional);
    if (Array.isArray(compared)) refusals.push(...compared);
    else packages.push(compared);
  }
  // Read only once every package is: a refused package's declarations are not known.
  if (packages.length === directories.length) {
    for (const entry of options.exceptions) {
      if (!packages.some((pkg) => pkg.excepted.includes(entry))) {
        refusals.push(exceptionRefusal(entry, `no checked package declares ${entry.driver}`));
      }
    }
  }
  if (refusals.length > 0) return { problems: refusals, lines: [] };

  const links: string[] = [];
  const onLink = (refused: RefusedLink) =>
    links.push(
      `${PREFIX}: ${refused.link} is a symbolic link or junction in the standalone ${linkReason(refused, "its .next and node_modules")}${refused.exists ? ", so the check would not read it" : ""}`,
    );
  const within = standaloneTrees(standalone);
  const files = within.flatMap((tree) => regularFiles(tree, { within, onLink }));
  const needles = packages.map((pkg) => pkg.name);
  const clientTree = path.join(standalone, ".next", "static");
  const clientFiles = files.filter((file) => file.startsWith(`${clientTree}${path.sep}`));
  const grants = distinctMarkers(packages.flatMap((pkg) => pkg.grants));
  const sentences = distinctMarkers(packages.flatMap((pkg) => pkg.sentences)).filter(
    (sentence) => !grants.some((grant) => grant.text === sentence.text),
  );
  const markers = [...grants, ...SCHEMA_ID_MARKERS, ...sentences];
  const problems = [
    ...links,
    ...scanProblems(files, needles, digests, options.chunkSize),
    ...(clientFiles.length === 0
      ? [`${PREFIX}: ${clientTree} holds no file, so no client chunk was read`]
      : clientChunkProblems(clientFiles, markers, options.chunkSize ?? SCAN_CHUNK_BYTES)),
  ];
  if (problems.length > 0) return { problems, lines: [] };
  return {
    problems: [],
    lines: packages
      .flatMap((pkg) =>
        [
          `${pkg.name}: none of ${files.length} files under ${path.join(standalone, ".next")} and node_modules equals one of its ${pkg.sourceFiles} source files or ${pkg.driverFiles} files of its drivers (${pkg.drivers.length === 0 ? "none" : pkg.drivers.join(", ")}), or holds its name${pkg.absent.length === 0 ? "" : `; its optional drivers ${pkg.absent.join(", ")} are locked for another os, cpu or libc and not installed, so not compared`}`,
        ].concat(
          pkg.excepted.map((entry) => `${pkg.name}: ${entry.driver} not compared, since ${entry.importer} imports it`),
        ),
      )
      .concat(
        `client chunks: none of ${clientFiles.length} files under ${clientTree} holds one of ${markers.length} server-only markers (${grants.length} grant rows, ${SCHEMA_ID_MARKERS.length} schema $ids, ${sentences.length} agent sentences)`,
      ),
  };
}

/** The standalone and package directories the arguments name, or null when the command line is not the usage. */
function commandLine(argv: readonly string[]): { standalone: string; packageDirectories: string[] } | null {
  const [flag, standalone, ...packageDirectories] = argv;
  if (flag !== "--standalone" || standalone === undefined) return null;
  if (![standalone, ...packageDirectories].every((value) => path.isAbsolute(value))) return null;
  return { standalone, packageDirectories };
}

export async function main(argv: readonly string[]): Promise<number> {
  const line = commandLine(argv);
  if (line === null) {
    console.error(USAGE);
    return 2;
  }
  const repositoryRoot = realpathSync.native(path.resolve(import.meta.dir, ".."));
  const { problems, lines } = await checkBuildOutput({
    repositoryRoot,
    standalone: line.standalone,
    packageDirectories: line.packageDirectories,
    exceptions: CORE_IMPORTED_DRIVERS,
    host: hostOf(),
  });
  for (const problem of problems) console.error(problem);
  for (const passed of lines) console.log(passed);
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
