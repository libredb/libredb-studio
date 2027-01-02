#!/usr/bin/env bun
/**
 * The provider installer (#3538): installs a provider set, `libredb.provider-set/1` (src/lib/provider-install/set.ts),
 * from the public npm registry into a new providers directory, `--out`, that a server then reads as its operator
 * providers directory (`LIBREDB_PROVIDERS_DIR`). It writes the whole directory or nothing.
 *
 * The order of work, so no package code runs before the child admission:
 * 1. reads the command line, the Sigstore trusted root of `--sigstore-trusted-root` when given, the set, the grants
 *    file of `--grants` when given (the lock's own reader, so a file the lock would refuse is refused before anything
 *    is fetched), the bundled lock (static parse of `providers.lock.json` in `LIBREDB_BUNDLED_PROVIDERS_DIR`, the
 *    bundled providers directory each channel names), the lock of `--previous` when given, removes an earlier run's
 *    `--out` and staging leftovers of it when `--owned-out` is given, and checks `--out` and its parent. A package of
 *    the set whose name the bundled lock holds is part of this Studio, so Studio's own is used: one line names it with
 *    both versions, the report states it as `bundled`, and no later step sees it. A row of the grants file for a name
 *    the bundled lock holds is not used, and one line names it. With no package left to install steps 2 and 3 are left
 *    out, so nothing is read from the registry, and the directory written holds a lock of no entries;
 * 2. fetches the catalog package `@libredb/provider-catalog` at the version the set pins and at the registry's newest
 *    (`dist-tags.latest`), verifies each exactly as a provider package, and reads each `catalog.json` strictly
 *    (src/lib/provider-install/catalog.ts); a pinned catalog whose sequence is above the newest one's is a rollback;
 * 3. for each package to install: its packument, its tarball into memory under the size cap and, when the packument lists one,
 *    its attestations document; the four checks of src/lib/provider-install/verify.ts; its catalog row in the pinned
 *    catalog and its withdrawal in either; then, once the four checks passed, its own files read by the strict tar
 *    reader and judged by the package rules (src/lib/provider-install/package-rules.ts), against its catalog row, the
 *    bundled lock and the replaced directory's lock;
 * 4. prints every refusal, `<rule-id>: <subject>: <sentence>` with the subject a package version or a path (a grants
 *    file the lock would refuse is `install-grants`), and exits 1 when there is any;
 * 5. extracts every package into a staging directory beside `--out` (src/lib/provider-install/staging.ts);
 * 6. writes its lock through the lock command's `writeLockWithSources`, each package a `registry` entry with the
 *    integrity it verified, with the operator's `--grants` when given, less its rows for bundled names (no grant
 *    otherwise, so every claim reads at its restrictive value): a static parse, nothing runs; a lock it refuses is
 *    `install-lock`, with the lock command's line;
 * 7. admits the staging directory in a throwaway child (`providers-admit`, scripts/providers-admit.ts) beside the
 *    bundled directory, the server's own boot admission; a refusal of the operator directory is `install-admission`, a
 *    child still running after `ADMISSION_TIMEOUT_MS` is killed and is `install-admission-timeout`, and a staging tree
 *    the child changed (any file's bytes, a file or directory added or removed, the lock included) is
 *    `install-admission-tampered`, since the child runs package code;
 * 8. syncs every file and directory and renames the staging directory to `--out`.
 *
 * `--trial` runs steps 1 to 7 alike, the child admission and its tamper check included, and then removes the staging
 * directory instead of step 8, so it writes nothing; `--out` names where the set would go and is checked as for an
 * install, and `--owned-out` clears it as for an install.
 *
 * Exit codes: 0 written, or for a trial every step passed, printing the set's digest (`providerSetDigest`: sha256 over
 * the set's JSON, its bundled packages included, with its keys sorted at every level and no whitespace), `--out` and
 * one line per package installed; 1 refused, nothing written; 2 a
 * command line that is not the usage, a report file that exists or whose parent is not a directory, a bundled providers
 * directory not named, or a set or trusted root file that cannot be read; 3 a registry read failed, naming the URL,
 * with no retry and nothing written. Any other error is raised with its stack.
 *
 * `--report <file>` writes the install report, `libredb.provider-install-report/1`
 * (src/lib/provider-install/report.ts), for every run past the command line and the report file's own check, whatever
 * its exit code: the set's digest, the catalog versions read, each package with what its files state and its outcome,
 * every refusal as printed, and the run's timing. The file must not exist and its parent must be a directory, checked
 * before anything else is read; the report is read back by the server's own reader and written whole into a new file
 * (a temporary file linked to it), and a report that cannot be written is raised, never ignored.
 *
 * The catalog command, `catalog`, fetches the registry's newest catalog and verifies it with the install's own
 * functions, then writes the catalog report, `libredb.provider-catalog-report/1`, each row with the install rules that
 * would refuse it here: exit 0 read, 1 refused, 2 usage, 3 a registry read failed.
 *
 * Fetching goes through one function of the channel (`InstallChannel.fetch`), `registryFetch` on every channel, so the
 * tests run offline on recorded responses. Each package is read at three fixed URLs of https://registry.npmjs.org,
 * never at a URL a document names. The Sigstore trust material is the pinned trusted root unless
 * `--sigstore-trusted-root` names another (lead decision Q3 of the plan); the downgrade rule is judged only against
 * `--previous` (Q5); the newest catalog is read on every run (Q4), so a registry outage fails the run, which is honest.
 *
 * The command ships on three channels, one source, as the lock command does: the npm launcher (bin/studio.js) and each
 * image's `libredb-studio` wrapper (docker/libredb-studio.mjs) import the Node.js module scripts/build-install-module.mjs
 * builds and run its `main`, the child admission being `providers-admit.mjs` beside it; a checkout of Studio runs this
 * file under Bun, the child admission being scripts/providers-admit.ts.
 *
 * Run: libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>]
 * [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out] [--trial] [--report
 * <absolute file>], or libredb-studio providers catalog --report <absolute file> [--sigstore-trusted-root <absolute
 * file>] (npx @libredb/studio providers ... from npm), or bun run providers:install -- and bun run providers:catalog --
 * with the same arguments in a checkout, with LIBREDB_BUNDLED_PROVIDERS_DIR set to a bundled providers directory.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { type TrustMaterial, toTrustMaterial } from "@sigstore/verify";
import { lockRefusal } from "../src/lib/provider-host/lock-refusals";
import {
  artifactDigest,
  decodeJson,
  MANIFEST_FILE_NAME,
  readBoundedFile,
  walkArtifact,
} from "../src/lib/provider-host/provider-artifact";
import type { LockRefusal } from "../src/lib/provider-host/provider-refusals";
import {
  checkProvidersLock,
  INTEGRITY_FORM,
  LOCK_BYTE_CAP,
  LOCK_FILE_NAME,
  type LockEntry,
} from "../src/lib/provider-host/providers-lock-format";
import { type CatalogRow, type ProviderCatalog, readProviderCatalog } from "../src/lib/provider-install/catalog";
import {
  bundledRefusals,
  CATALOG_PACKAGE,
  catalogRefusals,
  downgradeRefusal,
  type InstallRefusal,
  type LockedPackage,
  type PackageFacts,
  packageFacts,
  rowRefusals,
  type VersionedCatalog,
} from "../src/lib/provider-install/package-rules";
import {
  CATALOG_REPORT_SCHEMA,
  type CatalogOutcome,
  type CatalogPin,
  type CatalogReport,
  type CatalogReportRow,
  type CatalogVersionRead,
  INSTALL_REPORT_SCHEMA,
  type InstallOutcome,
  type InstallReport,
  type InstallReportPackage,
  type PackageOutcome,
  type ReportRefusal,
  type RunRefusal,
  readCatalogReport,
  readInstallReport,
} from "../src/lib/provider-install/report";
import { type ProviderSetPackage, providerSetDigest, readProviderSet } from "../src/lib/provider-install/set";
import {
  clearOwnedOutput,
  type OwnedRemoval,
  outputRefusal,
  type OutputRefusal,
  type StagedPackage,
  writeProviderDirectory,
} from "../src/lib/provider-install/staging";
import { readProviderTarball, TARBALL_BYTE_CAP, type TarEntry } from "../src/lib/provider-install/tarball";
import {
  type NpmRegistryKey,
  type PackageVersion,
  PINNED_NPM_KEYS,
  pinnedTrustMaterial,
  verifyIntegrity,
  verifyProvenance,
  verifyRegistrySignature,
  verifyTrustedPublisher,
} from "../src/lib/provider-install/verify";
import { readGrantsFile, type RegistrySource, USAGE, writeLockWithSources } from "./providers-lock";

export { USAGE };

const PREFIX = "providers:install";
const CATALOG_PREFIX = "providers:catalog";

/** The one registry the installer reads. */
export const REGISTRY = "https://registry.npmjs.org";

/** The most bytes a packument or an attestations document may have: 32 MiB, far above any provider's. */
export const DOCUMENT_BYTE_CAP = 32 * 1024 * 1024;

/** The variable that names Studio's bundled providers directory (src/lib/provider-host/providers-dir.ts). */
const BUNDLED_VARIABLE = "LIBREDB_BUNDLED_PROVIDERS_DIR";

const BUNDLED_PURPOSE =
  "it names Studio's bundled providers directory, which the installed packages are checked against";

const FLAGS = ["--set", "--out", "--grants", "--previous", "--sigstore-trusted-root", "--report"] as const;

/**
 * The flag that states `--out` and its staging directories belong to this installer alone, such as the chart's init
 * container on its pod's emptyDir: whatever is found there is an earlier run's, so it is removed, each removal printed,
 * before the run, and a restarted run installs again. Without it an existing `--out` and a leftover are refused.
 */
const OWNED_OUT = "--owned-out";

/**
 * The flag of a trial: every step up to and including the child admission and its tamper check runs into the staging
 * directory, which is then removed, so nothing is written but the report; `--out` names where the set would go and is
 * checked as for an install.
 */
const TRIAL = "--trial";

/** The flag that keeps the run from the registry: what `--from` does not hold or does not prove is refused. */
const OFFLINE = "--offline";

/** The flag that bounds all registry reads of the run together, in whole seconds. */
const REGISTRY_SECONDS = "--registry-seconds";
const REGISTRY_SECONDS_FORM = /^[1-9][0-9]{0,2}$/;
const REGISTRY_SECONDS_MAX = 600;

/** The flags of both commands that say where packages come from and where they are kept, `OFFLINE` beside them. */
const SOURCE_FLAGS = ["--from", "--keep", REGISTRY_SECONDS] as const;

/** Where a run takes packages from, and where it keeps them. */
interface SourceArguments {
  /** The pack file of `--from`, used before the registry, or null. */
  readonly from: string | null;
  /** Whether the registry is never asked. */
  readonly offline: boolean;
  /** The pack file of `--keep`, written with what the run used, or null. */
  readonly keep: string | null;
  /** How long all registry reads of the run may take together, in seconds, or null for no bound. */
  readonly registrySeconds: number | null;
}

/** What the arguments name. */
export interface InstallArguments extends SourceArguments {
  readonly set: string;
  readonly out: string;
  readonly grants: string | null;
  readonly previous: string | null;
  readonly trustedRoot: string | null;
  readonly ownedOut: boolean;
  readonly trial: boolean;
  /** The report file of `--report`, written once the run ends, or null. */
  readonly report: string | null;
}

/** The flags a command line names with their values, and its switches. */
interface FlagValues {
  readonly values: ReadonlyMap<string, string>;
  readonly switched: ReadonlySet<string>;
}

/** Whether `value` is one `flag` takes: whole seconds within the bound for `REGISTRY_SECONDS`, else an absolute path. */
function takesValue(flag: string, value: string): boolean {
  if (flag !== REGISTRY_SECONDS) return path.isAbsolute(value);
  return REGISTRY_SECONDS_FORM.test(value) && Number(value) <= REGISTRY_SECONDS_MAX;
}

/**
 * The values of `flags` and the switches of `switches` the arguments name, or null when they name a flag of neither,
 * one twice, or a flag without a value it takes, as `--flag <value>` or `--flag=<value>`, in any order; a switch takes
 * no value.
 */
function flagValues(argv: readonly string[], flags: readonly string[], switches: readonly string[]): FlagValues | null {
  const values = new Map<string, string>();
  const switched = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string;
    if (switches.includes(argument)) {
      if (switched.has(argument)) return null;
      switched.add(argument);
      continue;
    }
    const flag = flags.find((name) => argument === name || argument.startsWith(`${name}=`));
    if (flag === undefined || values.has(flag)) return null;
    let value: string | undefined;
    if (argument === flag) {
      index += 1;
      value = argv[index];
    } else {
      value = argument.slice(flag.length + 1);
    }
    if (value === undefined || !takesValue(flag, value)) return null;
    values.set(flag, value);
  }
  return { values, switched };
}

/** The source arguments of a command line, or null for an `--offline` without a `--from`, which could install nothing. */
function sourceArguments({ values, switched }: FlagValues): SourceArguments | null {
  const from = values.get("--from") ?? null;
  const offline = switched.has(OFFLINE);
  if (offline && from === null) return null;
  const seconds = values.get(REGISTRY_SECONDS);
  return {
    from,
    offline,
    keep: values.get("--keep") ?? null,
    registrySeconds: seconds === undefined ? null : Number(seconds),
  };
}

/**
 * What the arguments name, or null when they are not one `--set` and one `--out` and at most one of each other flag,
 * each with an absolute value but `--registry-seconds`, as `--flag <value>` or `--flag=<value>`, in any order, and at
 * most one each of `--owned-out`, `--trial` and `--offline`, which take no value, the last only beside `--from`.
 */
export function installArguments(argv: readonly string[]): InstallArguments | null {
  const read = flagValues(argv, [...FLAGS, ...SOURCE_FLAGS], [OWNED_OUT, TRIAL, OFFLINE]);
  const source = read === null ? null : sourceArguments(read);
  if (read === null || source === null) return null;
  const [set, out, grants, previous, trustedRoot, report] = FLAGS.map((flag) => read.values.get(flag) ?? null);
  if (set === null || out === null) return null;
  const ownedOut = read.switched.has(OWNED_OUT);
  const trial = read.switched.has(TRIAL);
  return { set, out, grants, previous, trustedRoot, ownedOut, trial, report, ...source } as InstallArguments;
}

/** What the catalog command's arguments name. */
export interface CatalogArguments extends SourceArguments {
  readonly report: string;
  readonly trustedRoot: string | null;
}

/**
 * What the catalog command's arguments name, or null when they are not one absolute `--report`, at most one absolute
 * `--sigstore-trusted-root` and the source arguments of an install, in any order, each as `--flag <value>` or
 * `--flag=<value>`.
 */
export function catalogArguments(argv: readonly string[]): CatalogArguments | null {
  const read = flagValues(argv, ["--report", "--sigstore-trusted-root", ...SOURCE_FLAGS], [OFFLINE]);
  const source = read === null ? null : sourceArguments(read);
  const report = read?.values.get("--report");
  if (read === null || source === null || report === undefined) return null;
  return { report, trustedRoot: read.values.get("--sigstore-trusted-root") ?? null, ...source };
}

/** A registry read that failed: the URL and what went wrong. The run exits 3 on it, writing nothing. */
export class RegistryReadError extends Error {
  constructor(
    readonly url: string,
    readonly reason: string,
  ) {
    super(`${url}: ${reason}`);
  }
}

/** Fetches `url` and answers at most `byteLimit + 1` bytes of its body, so a caller can tell a body over its limit. */
export type RegistryFetch = (url: string, byteLimit: number) => Promise<Uint8Array>;

/**
 * The fetch of every channel: one GET of `url`, its body read up to one byte past `byteLimit`; any answer but HTTP
 * 200, and any failure to connect or to read, is a `RegistryReadError` naming the URL. It never retries.
 */
export async function registryFetch(url: string, byteLimit: number): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, { redirect: "error" });
  } catch (error) {
    throw new RegistryReadError(url, readFailure(error));
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new RegistryReadError(url, `the registry answered HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  try {
    while (length <= byteLimit) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read one chunk after the other.
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.length;
    }
  } catch (error) {
    throw new RegistryReadError(url, readFailure(error));
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).subarray(0, byteLimit + 1);
}

/** The message of a failed fetch, with its cause's where the runtime nests one. */
function readFailure(error: unknown): string {
  const cause = (error as { cause?: unknown }).cause;
  const detail = cause instanceof Error ? `: ${cause.message}` : "";
  return `${(error as Error).message}${detail}`;
}

/** The provenance check, `verifyProvenance`'s shape: the channel's own, so a test can stand in for one package. */
export type ProvenanceCheck = typeof verifyProvenance;

/** What a channel gives the installer. */
export interface InstallChannel {
  /** `LIBREDB_BUNDLED_PROVIDERS_DIR` as the channel's environment holds it. */
  readonly bundled: string | undefined;
  /** The absolute path of the child admission program, run with this process's runtime. */
  readonly admitProgram: string;
  /** How long the child admission may run before it is killed, in milliseconds. */
  readonly admissionTimeoutMs: number;
  readonly fetch: RegistryFetch;
  readonly keys: readonly NpmRegistryKey[];
  readonly provenance: ProvenanceCheck;
}

/** The channel of a real run: the environment's bundled directory, the registry and the pinned keys. */
export function defaultChannel(admitProgram: string): InstallChannel {
  return {
    bundled: process.env[BUNDLED_VARIABLE],
    admitProgram,
    admissionTimeoutMs: ADMISSION_TIMEOUT_MS,
    fetch: registryFetch,
    keys: PINNED_NPM_KEYS,
    provenance: verifyProvenance,
  };
}

/**
 * How long the child admission may run before it is killed, in milliseconds: 30 s. Measured on 2026-12-14, the child
 * admitted the 38 bundled packages the installer can admit (every one but the three native packages and the one with a
 * state directory) in 0.63 s to 0.70 s under Node.js and 0.69 s under Bun, so the bound is about 40 times that, for a
 * slower machine or a container given a fraction of a CPU. It is what ends a package top level that never yields, which
 * the admission's own per-import deadline cannot interrupt.
 */
export const ADMISSION_TIMEOUT_MS = 30_000;

/**
 * A usage-level stop, exit 2: its subject, the file or variable it is about, and one sentence. It prints as
 * `<command>: <subject>: <sentence>` unless `printed` gives the text after `<command>: `.
 */
class InvocationError extends Error {
  constructor(
    readonly subject: string,
    readonly sentence: string,
    private readonly printed: string = `${subject}: ${sentence}`,
  ) {
    super(`${subject}: ${sentence}`);
  }

  printedLine(prefix: string): string {
    return `${prefix}: ${this.printed}`;
  }
}

function errnoOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code !== "string") throw error;
  return code;
}

/** The channel's bundled providers directory, or an `InvocationError` when it names no absolute directory. */
function namedBundledDirectory(channel: InstallChannel): string {
  const directory = channel.bundled;
  if (directory === undefined || !path.isAbsolute(directory)) {
    throw new InvocationError(
      BUNDLED_VARIABLE,
      `it does not name an absolute directory; ${BUNDLED_PURPOSE}`,
      `${BUNDLED_VARIABLE} does not name an absolute directory; ${BUNDLED_PURPOSE}`,
    );
  }
  return directory;
}

/** The bytes of a file the command line names, or an `InvocationError` naming it. */
function readNamedFile(file: string, what: string): Buffer {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    throw new InvocationError(file, `${what} cannot be read (${errnoOf(error)})`);
  }
}

/** The media type of the Sigstore trusted root document the verifier reads. */
const TRUSTED_ROOT_MEDIA_TYPE = "application/vnd.dev.sigstore.trustedroot+json;version=0.1";

/** The trusted root's lists a verification needs, each with at least one authority. */
const TRUSTED_ROOT_AUTHORITIES = ["tlogs", "certificateAuthorities", "ctlogs"] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectList(value: unknown): boolean {
  return Array.isArray(value) && value.every(isObject);
}

/**
 * Why `value` is not a Sigstore trusted root document, or null when it is one: a JSON object of the trusted root media
 * type, its Rekor logs, certificate authorities and certificate transparency logs each a list of at least one object,
 * and its timestamp authorities, when stated, a list of objects. The protobuf reader reads anything else as an empty
 * root, under which every provenance would fail as if the packages were at fault.
 */
function trustedRootProblem(value: unknown): string | null {
  if (!isObject(value)) return "it is not a JSON object";
  if (value.mediaType !== TRUSTED_ROOT_MEDIA_TYPE) return `its mediaType is not ${TRUSTED_ROOT_MEDIA_TYPE}`;
  for (const key of TRUSTED_ROOT_AUTHORITIES) {
    const list = value[key];
    if (!isObjectList(list) || (list as unknown[]).length === 0)
      return `its ${key} is not a list of at least one object`;
  }
  if (value.timestampAuthorities !== undefined && !isObjectList(value.timestampAuthorities)) {
    return "its timestampAuthorities is not a list of objects";
  }
  return null;
}

/** The Sigstore trust material of `--sigstore-trusted-root`, or the pinned one. */
function trustMaterial(file: string | null): TrustMaterial {
  if (file === null) return pinnedTrustMaterial();
  const decoded = decodeJson(readNamedFile(file, "the Sigstore trusted root"));
  if (decoded === undefined) throw new InvocationError(file, "the Sigstore trusted root is not JSON");
  const problem = trustedRootProblem(decoded.value);
  if (problem !== null) throw new InvocationError(file, `the Sigstore trusted root is refused: ${problem}`);
  return toTrustMaterial(TrustedRoot.fromJSON(decoded.value));
}

/** The entries of the lock in `directory`, read and parsed statically, or the lock's refusal. */
function lockEntries(directory: string): readonly LockEntry[] | LockRefusal {
  const file = path.join(directory, LOCK_FILE_NAME);
  const read = readBoundedFile(file, LOCK_BYTE_CAP);
  if (!read.ok) {
    if (read.failure === "missing") return lockRefusal(file, "lock-missing");
    if (read.failure === "not-a-file") return lockRefusal(file, "lock-not-a-file");
    if (read.failure === "over-cap") return lockRefusal(file, "lock-over-cap");
    return lockRefusal(file, "lock-unreadable", { errno: read.errno });
  }
  const decoded = decodeJson(read.bytes);
  if (decoded === undefined) return lockRefusal(file, "lock-not-json");
  const checked = checkProvidersLock(decoded.value, file);
  return checked.ok ? checked.entries : checked.refusal;
}

const OUTPUT_SENTENCES: Record<OutputRefusal["problem"], string> = {
  "out-exists": "--out exists, and the installer writes only a directory that does not",
  "parent-missing": "the parent of --out does not exist",
  "parent-not-a-directory": "the parent of --out is not a directory",
  "parent-unwritable": "this user may not write the parent of --out",
  "leftover-staging":
    "an earlier run left this staging directory of --out; remove it once no install is writing the parent",
};

function outputRefusalOf(refusal: OutputRefusal): RunRefusal {
  return { rule: refusal.rule, subject: refusal.path, sentence: OUTPUT_SENTENCES[refusal.problem] };
}

/** `<rule>: <subject>: <sentence>`, the line the installer prints for a refusal. */
function refusalLine(refusal: RunRefusal): string {
  return `${refusal.rule}: ${refusal.subject}: ${refusal.sentence}`;
}

/** A refusal of a package version, its subject `<name>@<version>`. */
function packageRefusal(refusal: InstallRefusal): RunRefusal {
  return { rule: refusal.rule, subject: `${refusal.name}@${refusal.version}`, sentence: refusal.reason };
}

/** The line of one removal `--owned-out` made. */
function removalLine(removal: OwnedRemoval): string {
  const was = removal.was === "out" ? "the --out of an earlier run" : "a staging directory an earlier run left";
  return `${PREFIX}: ${OWNED_OUT} removed ${removal.path}, ${was} (${removal.kind})`;
}

function encoded(name: string): string {
  return name.replace("/", "%2f");
}

/** The registry's documents and tarballs of one run, each packument read once. */
class Registry {
  private readonly packuments = new Map<string, unknown>();

  constructor(private readonly fetch: RegistryFetch) {}

  /** The JSON document at `url`, or a `RegistryReadError` when it is over its cap or not JSON. */
  private async document(url: string): Promise<unknown> {
    const bytes = await this.fetch(url, DOCUMENT_BYTE_CAP);
    if (bytes.length > DOCUMENT_BYTE_CAP) {
      throw new RegistryReadError(url, `the registry answered more than ${DOCUMENT_BYTE_CAP} bytes`);
    }
    const decoded = decodeJson(bytes);
    if (decoded === undefined) throw new RegistryReadError(url, "the registry answered a body that is not JSON");
    return decoded.value;
  }

  async packument(name: string): Promise<unknown> {
    if (!this.packuments.has(name)) this.packuments.set(name, await this.document(`${REGISTRY}/${encoded(name)}`));
    return this.packuments.get(name);
  }

  /** The tarball, at most one byte past the cap. */
  tarball(id: PackageVersion): Promise<Uint8Array> {
    const base = id.name.slice(id.name.indexOf("/") + 1);
    return this.fetch(`${REGISTRY}/${id.name}/-/${base}-${id.version}.tgz`, TARBALL_BYTE_CAP);
  }

  /** The attestations document, or null when the packument lists none for the version. */
  async attestations(id: PackageVersion, packument: unknown): Promise<unknown> {
    if (versionDist(packument, id.version)?.attestations === undefined) return null;
    return this.document(`${REGISTRY}/-/npm/v1/attestations/${encoded(id.name)}@${id.version}`);
  }
}

/** The `dist` of a version in a packument, or undefined. */
function versionDist(packument: unknown, version: string): Record<string, unknown> | undefined {
  const versions = (packument as { versions?: unknown } | null)?.versions;
  const manifest = typeof versions === "object" && versions !== null ? Reflect.get(versions, version) : undefined;
  const dist = typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "dist") : undefined;
  return typeof dist === "object" && dist !== null ? (dist as Record<string, unknown>) : undefined;
}

/** A verified version's tarball entries, or its refusals. */
type Fetched = { readonly entries: readonly TarEntry[] } | { readonly refusals: InstallRefusal[] };

/** Fetches and verifies one version: its size, then the four checks, then its tarball read by the strict reader. */
async function fetchVerified(
  registry: Registry,
  id: PackageVersion,
  integrity: string,
  channel: InstallChannel,
  trust: TrustMaterial,
): Promise<Fetched> {
  const packument = await registry.packument(id.name);
  const tarball = await registry.tarball(id);
  if (tarball.length > TARBALL_BYTE_CAP) {
    const reason = `its tarball is over the ${TARBALL_BYTE_CAP} bytes an installed package may have`;
    return { refusals: [{ rule: "install-size", ...id, reason }] };
  }
  const attestations = await registry.attestations(id, packument);
  const refusals = [
    verifyIntegrity(id, tarball, integrity, packument),
    verifyRegistrySignature(id, integrity, packument, channel.keys),
    channel.provenance(id, integrity, attestations, trust),
    verifyTrustedPublisher(id, packument),
  ].filter((refusal) => refusal !== null);
  if (refusals.length > 0) return { refusals };
  const read = readProviderTarball(tarball);
  if (!read.ok) {
    const at = read.refusal.entry === null ? "" : ` at entry ${read.refusal.entry}`;
    return {
      refusals: [{ rule: read.refusal.rule, ...id, reason: `its tarball is refused as ${read.refusal.problem}${at}` }],
    };
  }
  return { entries: read.entries };
}

/** The catalog of one verified catalog package version, or its refusals. */
async function fetchCatalog(
  registry: Registry,
  id: PackageVersion,
  integrity: string,
  channel: InstallChannel,
  trust: TrustMaterial,
): Promise<{ readonly catalog: VersionedCatalog } | { readonly refusals: InstallRefusal[] }> {
  const fetched = await fetchVerified(registry, id, integrity, channel, trust);
  if ("refusals" in fetched) return fetched;
  const file = fetched.entries.find((entry) => entry.kind === "file" && entry.path === "catalog.json");
  if (file === undefined || file.kind !== "file") {
    return { refusals: [{ rule: "catalog-shape", ...id, reason: "the catalog package holds no catalog.json" }] };
  }
  const read = readProviderCatalog(file.bytes);
  if (Array.isArray(read)) {
    return {
      refusals: read.map(({ rule, pointer, problem }) => ({ rule, ...id, reason: `${pointer} is ${problem}` })),
    };
  }
  return { catalog: { version: id.version, catalog: read as ProviderCatalog } };
}

/** The sentence of a catalog packument that names no latest version. */
const NO_LATEST_SENTENCE =
  "the registry names no latest version of the catalog, so its newest withdrawals cannot be read";

/**
 * The registry's newest catalog version, `dist-tags.latest` of the catalog's packument, and the integrity its packument
 * states for it (empty when it states none of the sha512 form, which the integrity check then refuses); or null when
 * the packument names no latest version.
 */
async function latestCatalog(
  registry: Registry,
): Promise<{ readonly version: string; readonly integrity: string } | null> {
  const packument = await registry.packument(CATALOG_PACKAGE);
  const latest = (packument as { "dist-tags"?: { latest?: unknown } } | null)?.["dist-tags"]?.latest;
  if (typeof latest !== "string") return null;
  const stated = versionDist(packument, latest)?.integrity;
  const integrity = typeof stated === "string" && INTEGRITY_FORM.pattern.test(stated) ? stated : "";
  return { version: latest, integrity };
}

/** The pinned catalog and the registry's newest, each verified, or the refusals that keep either from being read. */
async function readCatalogs(
  registry: Registry,
  pin: { readonly version: string; readonly integrity: string },
  channel: InstallChannel,
  trust: TrustMaterial,
): Promise<{
  readonly pinned: VersionedCatalog | null;
  readonly newest: VersionedCatalog | null;
  readonly refusals: InstallRefusal[];
}> {
  const pinnedId = { name: CATALOG_PACKAGE, version: pin.version };
  const pinned = await fetchCatalog(registry, pinnedId, pin.integrity, channel, trust);
  if ("refusals" in pinned) return { pinned: null, newest: null, refusals: pinned.refusals };
  const latest = await latestCatalog(registry);
  if (latest === null) {
    return {
      pinned: pinned.catalog,
      newest: null,
      refusals: [{ rule: "install-catalog-rollback", ...pinnedId, reason: NO_LATEST_SENTENCE }],
    };
  }
  if (latest.version === pin.version) return { pinned: pinned.catalog, newest: pinned.catalog, refusals: [] };
  const latestId = { name: CATALOG_PACKAGE, version: latest.version };
  const newest = await fetchCatalog(registry, latestId, latest.integrity, channel, trust);
  if ("refusals" in newest) return { pinned: pinned.catalog, newest: null, refusals: newest.refusals };
  const above = pinned.catalog.catalog.sequence > newest.catalog.catalog.sequence;
  const reason = `its sequence ${pinned.catalog.catalog.sequence} is above the sequence ${newest.catalog.catalog.sequence} of the registry's newest catalog ${latest.version}`;
  return {
    pinned: pinned.catalog,
    newest: newest.catalog,
    refusals: above ? [{ rule: "install-catalog-rollback", ...pinnedId, reason }] : [],
  };
}

/** What judging one set package found: its refusals, its staged files when it has none, and what its files state. */
interface JudgedPackage {
  readonly refusals: InstallRefusal[];
  readonly staged: StagedPackage | null;
  /** What its own files state, null when they were not read or its manifest could not be. */
  readonly facts: PackageFacts | null;
  /** The bytes of its files, null when they were not read. */
  readonly unpackedSize: number | null;
  /** The bytes of its `libredb-provider.json` as its verified tarball holds them, null when not read or there is none. */
  readonly manifest: Uint8Array | null;
}

/** Every refusal of one set package, its entries when it has none, and what its files state. */
async function judgePackage(
  registry: Registry,
  pkg: ProviderSetPackage,
  context: {
    readonly channel: InstallChannel;
    readonly trust: TrustMaterial;
    readonly catalogs: { readonly pinned: VersionedCatalog | null; readonly newest: VersionedCatalog | null };
    readonly bundled: readonly LockEntry[];
    readonly previous: readonly LockedPackage[];
  },
): Promise<JudgedPackage> {
  const refusals: InstallRefusal[] = [];
  const downgrade = downgradeRefusal(pkg, context.previous);
  if (downgrade !== null) refusals.push(downgrade);
  const { pinned, newest } = context.catalogs;
  const judged = pinned === null || newest === null ? null : catalogRefusals(pkg, pinned, newest);
  if (judged !== null) refusals.push(...judged.refusals);
  const fetched = await fetchVerified(registry, pkg, pkg.integrity, context.channel, context.trust);
  if ("refusals" in fetched) {
    return {
      refusals: [...refusals, ...fetched.refusals],
      staged: null,
      facts: null,
      unpackedSize: null,
      manifest: null,
    };
  }
  const manifestEntry = fetched.entries.find((entry) => entry.kind === "file" && entry.path === MANIFEST_FILE_NAME);
  const manifest = manifestEntry?.kind === "file" ? manifestEntry.bytes : null;
  const unpackedSize = fetched.entries.reduce(
    (total, entry) => total + (entry.kind === "file" ? entry.bytes.length : 0),
    0,
  );
  const { refusals: own, facts } = packageFacts(pkg, fetched.entries);
  refusals.push(...own);
  if (facts !== null && judged !== null && judged.row !== null && pinned !== null) {
    refusals.push(...rowRefusals(pkg, facts, judged.row, pinned.version));
  }
  refusals.push(...bundledRefusals(pkg, facts?.engines ?? null, context.bundled));
  if (refusals.length > 0 || judged === null) return { refusals, staged: null, facts, unpackedSize, manifest };
  const staged = { name: pkg.name, version: pkg.version, entries: fetched.entries };
  return { refusals, staged, facts, unpackedSize, manifest };
}

/** The child admission's result document (scripts/providers-admit.ts, `AdmissionResult`). */
interface AdmissionResult {
  readonly admitted: boolean;
  readonly lock: { readonly directory: string; readonly code: string; readonly rule: string } | null;
  readonly refusals: readonly {
    readonly directory: string;
    readonly name: string;
    readonly version: string;
    readonly code: string;
    readonly rule: string;
  }[];
}

/** The exit code of each answer of the child admission (scripts/providers-admit.ts). */
const ADMITTED_EXIT = 0;
const REFUSED_EXIT = 3;

/**
 * Runs `program` with `args` under this process's runtime; answers its exit code, or "timeout" when it ran longer than
 * `timeoutMs` and was killed (SIGKILL, so a top level that never yields ends too), answered only once it has exited.
 */
function runChild(program: string, args: readonly string[], timeoutMs: number): Promise<number | null | "timeout"> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [program, ...args], { stdio: "inherit" });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(timedOut ? "timeout" : exitCode);
    });
  });
}

/**
 * Runs the child admission over `bundled` and `operator`; answers the refusals of the operator directory, none when
 * it is admitted, and an `install-admission-timeout` refusal when it ran past `timeoutMs`. A spawn failure, an exit
 * other than 0 or 3, and an exit that does not agree with its result (0 with a result that refuses, 3 with one that
 * admits) are raised.
 */
async function admit(program: string, bundled: string, operator: string, timeoutMs: number): Promise<RunRefusal[]> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-providers-install-"));
  try {
    const result = path.join(scratch, "admission.json");
    const code = await runChild(program, ["--bundled", bundled, "--operator", operator, "--result", result], timeoutMs);
    if (code === "timeout") {
      return [
        {
          rule: "install-admission-timeout",
          subject: program,
          sentence: `the child admission did not end within ${timeoutMs} ms, so it was killed`,
        },
      ];
    }
    if (code !== ADMITTED_EXIT && code !== REFUSED_EXIT) {
      throw new Error(`the child admission ${program} ended with exit code ${code}`);
    }
    const read = JSON.parse(fs.readFileSync(result, "utf8")) as AdmissionResult;
    if (read.admitted !== (code === ADMITTED_EXIT)) {
      const says = read.admitted ? "admits" : "refuses";
      throw new Error(
        `the child admission ${program} ended with exit code ${code} and a result that ${says} the operator directory`,
      );
    }
    if (read.admitted) return [];
    if (read.lock !== null) {
      const directory = read.lock.directory === "bundled" ? bundled : operator;
      return [
        {
          rule: "install-admission",
          subject: directory,
          sentence: `the child admission refused the ${read.lock.directory} lock as ${read.lock.code} (${read.lock.rule})`,
        },
      ];
    }
    return read.refusals
      .filter((refusal) => refusal.directory === "operator")
      .map((refusal) => ({
        rule: "install-admission",
        subject: `${refusal.name}@${refusal.version}`,
        sentence: `the child admission refused it as ${refusal.code} (${refusal.rule})`,
      }));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** One package of the set, as the run finds it. */
interface PackageRecord {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  /** The version the bundled lock holds of this name, so the package is not installed; null for one to install. */
  bundledVersion: string | null;
  judged: boolean;
  facts: PackageFacts | null;
  unpackedSize: number | null;
  ungrantedEngines: readonly string[] | null;
  lockDigest: string | null;
  manifest: Uint8Array | null;
}

/** What a run has found so far: the report's members, filled as each step runs. */
interface RunRecord {
  setDigest: string | null;
  pinned: CatalogVersionRead | null;
  newest: CatalogVersionRead | null;
  packages: PackageRecord[];
  /** The refusals of the catalogs, the packages, the lock and the admission, in the order found. */
  readonly refusals: RunRefusal[];
  /** The refusals of `--previous` and `--out`, printed after the others. */
  readonly early: RunRefusal[];
  admissionMs: number | null;
}

/** Every refusal of the run, in the order the installer prints them. */
function runRefusals(record: RunRecord): RunRefusal[] {
  return [...record.refusals, ...record.early];
}

/** Prints `refusals` and `<command> <last>` on standard error. */
function printRefusals(refusals: readonly RunRefusal[], last: string): void {
  for (const refusal of refusals) console.error(refusalLine(refusal));
  console.error(last);
}

/** The set's digest: `sha256:` and the hex SHA-256 of its JSON with its keys sorted at every level and no whitespace. */
function setDigest(bytes: Uint8Array): string {
  return `sha256:${providerSetDigest((decodeJson(bytes) as { value: unknown }).value)}`;
}

function versionRead(catalog: VersionedCatalog | null): CatalogVersionRead | null {
  return catalog === null ? null : { version: catalog.version, sequence: catalog.catalog.sequence };
}

/** What steps 1 to 4 hand on: the packages to stage, their sources, and the names the bundled lock holds. */
interface JudgedSet {
  readonly staged: StagedPackage[];
  readonly sources: RegistrySource[];
  readonly bundledNames: ReadonlySet<string>;
}

/** Steps 1 to 4: fills `record` with every refusal of the set; answers the packages to stage, or null when refused. */
async function judgeSet(
  parsed: InstallArguments,
  channel: InstallChannel,
  bundledDirectory: string,
  trust: TrustMaterial,
  record: RunRecord,
): Promise<JudgedSet | null> {
  const bytes = readNamedFile(parsed.set, "the set file");
  const set = readProviderSet(bytes);
  if (Array.isArray(set)) {
    for (const { rule, pointer, problem } of set) {
      record.refusals.push({ rule, subject: parsed.set, sentence: `${pointer} is ${problem}` });
    }
    return null;
  }
  record.setDigest = setDigest(bytes);
  record.packages = set.packages.map(({ name, version, integrity }) => ({
    name,
    version,
    integrity,
    bundledVersion: null,
    judged: false,
    facts: null,
    unpackedSize: null,
    ungrantedEngines: null,
    lockDigest: null,
    manifest: null,
  }));
  const grants = parsed.grants === null ? { rows: [] } : readGrantsFile(parsed.grants);
  if ("sentences" in grants) {
    const file = parsed.grants as string;
    for (const sentence of grants.sentences) record.refusals.push({ rule: "install-grants", subject: file, sentence });
    return null;
  }
  const bundled = lockEntries(bundledDirectory);
  if (!Array.isArray(bundled))
    throw new Error(`the bundled providers directory's lock is refused: ${(bundled as LockRefusal).sentence}`);
  const shipped = new Map((bundled as readonly LockEntry[]).map(({ name, version }) => [name, version]));
  for (const found of record.packages) {
    found.bundledVersion = shipped.get(found.name) ?? null;
    if (found.bundledVersion === null) continue;
    console.log(
      `${PREFIX}: ${found.name}: the set pins ${found.version} and Studio ships ${found.bundledVersion}, so Studio's own package is used and the set's is not installed`,
    );
  }
  grants.rows.forEach(({ engine, package: { name, version } }, index) => {
    if (!shipped.has(name)) return;
    console.log(
      `${PREFIX}: ${parsed.grants}: row ${index} grants ${engine} of ${name} ${version}, a package Studio ships, so the row is not used`,
    );
  });
  let previous: readonly LockedPackage[] = [];
  if (parsed.previous !== null) {
    const read = lockEntries(parsed.previous);
    if (Array.isArray(read)) previous = read;
    else {
      const sentence = `the lock of the directory it replaces cannot be read: ${(read as LockRefusal).sentence}`;
      record.early.push({ rule: "install-downgrade", subject: parsed.previous, sentence });
    }
  }
  if (parsed.ownedOut) {
    for (const removal of clearOwnedOutput(parsed.out)) console.log(removalLine(removal));
  }
  const output = outputRefusal(parsed.out);
  if (output !== null) record.early.push(outputRefusalOf(output));
  const staged: StagedPackage[] = [];
  const sources: RegistrySource[] = [];
  const judgedSet = () =>
    runRefusals(record).length > 0 ? null : { staged, sources, bundledNames: new Set(shipped.keys()) };
  const toInstall = set.packages.filter((pkg) => !shipped.has(pkg.name));
  if (toInstall.length === 0) return judgedSet();
  const registry = new Registry(channel.fetch);
  const catalogs = await readCatalogs(registry, set.catalog, channel, trust);
  record.pinned = versionRead(catalogs.pinned);
  record.newest = versionRead(catalogs.newest);
  record.refusals.push(...catalogs.refusals.map(packageRefusal));
  for (const pkg of toInstall) {
    // oxlint-disable-next-line no-await-in-loop -- one package at a time, so only one tarball is read at once.
    const judged = await judgePackage(registry, pkg, {
      channel,
      trust,
      catalogs,
      bundled: bundled as readonly LockEntry[],
      previous,
    });
    const found = record.packages.find((candidate) => candidate.name === pkg.name) as PackageRecord;
    found.judged = true;
    found.facts = judged.facts;
    found.unpackedSize = judged.unpackedSize;
    found.manifest = judged.manifest;
    record.refusals.push(...judged.refusals.map(packageRefusal));
    if (judged.staged !== null) {
      staged.push(judged.staged);
      sources.push({ name: pkg.name, version: pkg.version, integrity: pkg.integrity });
    }
  }
  return judgedSet();
}

/**
 * The state of the staging tree: the artifact digest (src/lib/provider-host/provider-artifact.ts) of every regular file
 * below it, the lock and each package's files alike, by path and SHA-256 of its bytes, and the path of every directory;
 * or null when the walk refuses the tree (a link, a special file, a name outside the artifact form, a file it cannot
 * read).
 */
function stagingState(staging: string): string | null {
  const walked = walkArtifact(staging);
  if (!walked.ok) return null;
  const directories = fs
    .readdirSync(staging, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.relative(staging, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
  return `${artifactDigest(walked.files, [])}\n${directories.join("\n")}`;
}

/**
 * Each installed package's engine ids the lock of `staging` holds no grant for, in `record`: every claim of each is
 * read at its restrictive value. The installer wrote that lock, so a lock it cannot read is raised.
 */
function recordUngrantedEngines(staging: string, record: RunRecord): void {
  const entries = lockEntries(staging);
  if (!Array.isArray(entries)) {
    throw new Error(`the lock the installer wrote cannot be read: ${(entries as LockRefusal).sentence}`);
  }
  for (const found of record.packages) {
    if (found.bundledVersion !== null) continue;
    const entry = (entries as readonly LockEntry[]).find((candidate) => candidate.name === found.name);
    if (entry === undefined) throw new Error(`the lock the installer wrote holds no entry for ${found.name}`);
    found.ungrantedEngines = entry.engines.filter((engine) => !entry.grants?.some((grant) => grant.engine === engine));
    found.lockDigest = entry.digest;
  }
}

/**
 * Steps 5 to 8: extract, lock, admit and, unless a trial, rename; every refusal in `record`. A trial discards the
 * staging directory that passed every step. The exit code.
 */
async function writeSet(
  parsed: InstallArguments,
  channel: InstallChannel,
  bundledDirectory: string,
  { staged, sources, bundledNames }: JudgedSet,
  record: RunRecord,
): Promise<number> {
  const result = await writeProviderDirectory(parsed.out, staged, async (staging) => {
    const lockLines: string[] = [];
    const refused = (lines: readonly string[]) => lockLines.push(...lines);
    if (writeLockWithSources(staging, parsed.grants, sources, refused, bundledNames) !== 0) {
      for (const sentence of lockLines) record.refusals.push({ rule: "install-lock", subject: staging, sentence });
      return "discard";
    }
    recordUngrantedEngines(staging, record);
    // The child runs package code, which could write the tree it is admitting: it is renamed into --out only when it is
    // still exactly what the installer wrote.
    const written = stagingState(staging);
    if (written === null) throw new Error(`the staging directory ${staging} the installer wrote cannot be walked`);
    const admissionStarted = performance.now();
    const refusals = await admit(channel.admitProgram, bundledDirectory, staging, channel.admissionTimeoutMs);
    record.admissionMs = Math.round(performance.now() - admissionStarted);
    if (stagingState(staging) !== written) {
      refusals.push({
        rule: "install-admission-tampered",
        subject: staging,
        sentence:
          "the child admission changed the staging directory, which holds only what the installer wrote before it ran",
      });
    }
    record.refusals.push(...refusals);
    return refusals.length === 0 && !parsed.trial ? "commit" : "discard";
  });
  if (result.outcome === "refused") record.refusals.push(outputRefusalOf(result.refusal));
  return runRefusals(record).length === 0 ? 0 : 1;
}

/** The package records of `record` as the report states them. */
function reportPackages(record: RunRecord): InstallReportPackage[] {
  const refused = new Set(runRefusals(record).map((refusal) => refusal.subject));
  const outcomeOf = (found: PackageRecord): PackageOutcome => {
    if (found.bundledVersion !== null) return "bundled";
    if (refused.has(`${found.name}@${found.version}`)) return "refused";
    return found.judged ? "passed" : "not-judged";
  };
  return record.packages.map((found) => ({
    name: found.name,
    version: found.version,
    integrity: found.integrity,
    outcome: outcomeOf(found),
    ...(found.bundledVersion === null ? {} : { bundledVersion: found.bundledVersion }),
    engines: found.facts?.engines ?? null,
    unpackedSize: found.unpackedSize,
    native: found.facts?.native ?? null,
    stateDirectory: found.facts?.stateDirectory ?? null,
    ungrantedEngines: found.ungrantedEngines,
    lockDigest: found.lockDigest,
    manifest: found.manifest === null ? null : Buffer.from(found.manifest).toString("base64"),
  }));
}

/**
 * Why `file` cannot take a report, or null: it must not exist (a dangling link exists), and its parent must be a
 * directory. Any error but an absence is raised.
 */
function reportFileProblem(file: string): string | null {
  try {
    fs.lstatSync(file);
    return "the report file exists, and the installer writes only a report that does not";
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") throw error;
  }
  try {
    if (fs.statSync(path.dirname(file)).isDirectory()) return null;
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") throw error;
  }
  return "the parent of the report file is not a directory";
}

/**
 * Writes `document` to the new file `file` whole or not at all: into a temporary file beside it, opened to create it
 * (`wx`), synced, then linked to `file`, which fails on a file that exists, and the temporary file removed. The
 * document is first read back by `read`, the server's own reader, and one it refuses is raised, as is any failure to
 * write, so a report is never lost silently.
 */
function writeReportFile(
  file: string,
  document: InstallReport | CatalogReport,
  read: (bytes: Uint8Array) => unknown,
): void {
  const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`);
  const refusals = read(bytes);
  if (Array.isArray(refusals)) {
    throw new Error(
      `the report the installer built is refused by its reader: ${JSON.stringify(refusals as ReportRefusal[])}`,
    );
  }
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  const descriptor = fs.openSync(temporary, "wx", 0o644);
  try {
    try {
      let written = 0;
      while (written < bytes.length) written += fs.writeSync(descriptor, bytes, written);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.linkSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** The run's length in milliseconds since `started`, a `performance.now()` reading. */
function since(started: number): number {
  return Math.round(performance.now() - started);
}

/** Installs, or with `--trial` tries, the set the arguments name over `channel`; the exit code. */
export async function install(argv: readonly string[], channel: InstallChannel): Promise<number> {
  const parsed = installArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const reportProblem = parsed.report === null ? null : reportFileProblem(parsed.report);
  if (reportProblem !== null) {
    console.error(`${PREFIX}: ${parsed.report}: ${reportProblem}`);
    return 2;
  }
  const record: RunRecord = {
    setDigest: null,
    pinned: null,
    newest: null,
    packages: [],
    refusals: [],
    early: [],
    admissionMs: null,
  };
  let outcome: InstallOutcome;
  let code: number;
  try {
    const bundledDirectory = namedBundledDirectory(channel);
    const trust = trustMaterial(parsed.trustedRoot);
    const judged = await judgeSet(parsed, channel, bundledDirectory, trust, record);
    code = judged === null ? 1 : await writeSet(parsed, channel, bundledDirectory, judged, record);
    outcome = code === 1 ? "refused" : parsed.trial ? "would-write" : "written";
  } catch (error) {
    if (error instanceof InvocationError) {
      console.error(error.printedLine(PREFIX));
      record.refusals.push({ rule: "install-invocation", subject: error.subject, sentence: error.sentence });
      outcome = "invocation-failed";
      code = 2;
    } else if (error instanceof RegistryReadError) {
      console.error(`${PREFIX}: ${error.message}`);
      console.error(`${PREFIX} wrote nothing`);
      record.refusals.push({ rule: "install-registry", subject: error.url, sentence: error.reason });
      outcome = "registry-failed";
      code = 3;
    } else {
      throw error;
    }
  }
  if (parsed.report !== null) {
    const report: InstallReport = {
      schema: INSTALL_REPORT_SCHEMA,
      mode: parsed.trial ? "trial" : "install",
      outcome,
      set: parsed.set,
      out: parsed.out,
      setDigest: record.setDigest,
      catalog: { pinned: record.pinned, newest: record.newest },
      packages: reportPackages(record),
      refusals: runRefusals(record),
      timing: { startedAt, durationMs: since(started), admissionMs: record.admissionMs },
    };
    writeReportFile(parsed.report, report, readInstallReport);
  }
  if (code === 1) printRefusals(runRefusals(record), `${PREFIX} wrote nothing`);
  if (code !== 0) return code;
  console.log(`Set digest ${record.setDigest}`);
  console.log(parsed.trial ? `Trial passed: --out ${parsed.out} would be written` : `Wrote ${parsed.out}`);
  for (const found of record.packages) {
    if (found.bundledVersion === null) console.log(`${found.name} ${found.version} ${found.integrity}`);
  }
  return 0;
}

/**
 * The reasons a catalog row is not installable here, each the installer's rule that would refuse that version: its
 * contract and its withdrawal (`catalogRefusals`, the newest catalog standing for the pinned one), its native addon and
 * its state directory (`rowRefusals`, the row's engines standing for the manifest's, which only an install reads), and
 * a name or engine id the bundled lock holds (`bundledRefusals`).
 */
function rowReasons(
  name: string,
  version: string,
  newest: VersionedCatalog,
  bundled: readonly LockEntry[],
): { readonly rule: string; readonly sentence: string }[] {
  const row = newest.catalog.packages[name]?.[version] as CatalogRow;
  const pkg = { name, version, integrity: row.integrity, downgrade: false };
  const facts = { engines: row.engines, native: false, stateDirectory: false };
  return [
    ...catalogRefusals(pkg, newest, newest).refusals,
    ...rowRefusals(pkg, facts, row, newest.version),
    ...bundledRefusals(pkg, row.engines, bundled),
  ].map(({ rule, reason }) => ({ rule, sentence: reason }));
}

/** Reads the newest catalog over `channel`, every check an install makes on it, into `found`; the exit code. */
async function readNewestCatalog(
  parsed: CatalogArguments,
  channel: InstallChannel,
  found: { catalog: CatalogPin | null; rows: CatalogReportRow[]; refusals: RunRefusal[] },
): Promise<number> {
  const bundledDirectory = namedBundledDirectory(channel);
  const trust = trustMaterial(parsed.trustedRoot);
  const bundled = lockEntries(bundledDirectory);
  if (!Array.isArray(bundled))
    throw new Error(`the bundled providers directory's lock is refused: ${(bundled as LockRefusal).sentence}`);
  const registry = new Registry(channel.fetch);
  const latest = await latestCatalog(registry);
  if (latest === null) {
    found.refusals.push({ rule: "install-catalog-rollback", subject: CATALOG_PACKAGE, sentence: NO_LATEST_SENTENCE });
    return 1;
  }
  const id = { name: CATALOG_PACKAGE, version: latest.version };
  const read = await fetchCatalog(registry, id, latest.integrity, channel, trust);
  if ("refusals" in read) {
    found.refusals.push(...read.refusals.map(packageRefusal));
    return 1;
  }
  found.catalog = { version: latest.version, sequence: read.catalog.catalog.sequence, integrity: latest.integrity };
  for (const [name, versions] of Object.entries(read.catalog.catalog.packages)) {
    for (const [version, row] of Object.entries(versions)) {
      const reasons = rowReasons(name, version, read.catalog, bundled as readonly LockEntry[]);
      found.rows.push({ name, version, row, installable: reasons.length === 0, reasons });
    }
  }
  return 0;
}

/**
 * The catalog command, `providers catalog --report <file>`: fetches the registry's newest catalog and verifies it as an
 * install does, then writes the catalog report (src/lib/provider-install/report.ts), each row with whether this Studio
 * could install it and, if not, the rules that would refuse it. Exit codes: 0 read, 1 the catalog refused, 2 a command
 * line it cannot read or no bundled providers directory named, 3 a registry read failed; the report is written for each
 * but a command line it cannot read.
 */
export async function catalog(argv: readonly string[], channel: InstallChannel): Promise<number> {
  const parsed = catalogArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const reportProblem = reportFileProblem(parsed.report);
  if (reportProblem !== null) {
    console.error(`${CATALOG_PREFIX}: ${parsed.report}: ${reportProblem}`);
    return 2;
  }
  const found: { catalog: CatalogPin | null; rows: CatalogReportRow[]; refusals: RunRefusal[] } = {
    catalog: null,
    rows: [],
    refusals: [],
  };
  let outcome: CatalogOutcome;
  let code: number;
  try {
    code = await readNewestCatalog(parsed, channel, found);
    outcome = code === 0 ? "read" : "refused";
  } catch (error) {
    if (error instanceof InvocationError) {
      console.error(error.printedLine(CATALOG_PREFIX));
      found.refusals.push({ rule: "install-invocation", subject: error.subject, sentence: error.sentence });
      outcome = "invocation-failed";
      code = 2;
    } else if (error instanceof RegistryReadError) {
      console.error(`${CATALOG_PREFIX}: ${error.message}`);
      console.error(`${CATALOG_PREFIX} read no catalog`);
      found.refusals.push({ rule: "install-registry", subject: error.url, sentence: error.reason });
      outcome = "registry-failed";
      code = 3;
    } else {
      throw error;
    }
  }
  const report: CatalogReport = {
    schema: CATALOG_REPORT_SCHEMA,
    outcome,
    catalog: found.catalog,
    rows: found.rows,
    refusals: found.refusals,
    timing: { startedAt, durationMs: since(started) },
  };
  writeReportFile(parsed.report, report, readCatalogReport);
  if (code === 1) printRefusals(found.refusals, `${CATALOG_PREFIX} read no catalog`);
  if (code !== 0) return code;
  console.log(`Catalog ${CATALOG_PACKAGE}@${found.catalog?.version} sequence ${found.catalog?.sequence}`);
  for (const row of found.rows) {
    const reasons = row.reasons.map((reason) => reason.rule).join(", ");
    console.log(`${row.name} ${row.version} ${row.installable ? "installable" : `not installable: ${reasons}`}`);
  }
  console.log(`Wrote ${parsed.report}`);
  return 0;
}

/** Runs the installer with the environment's channel, the child admission being `admitProgram`; the exit code. */
export function main(
  argv: readonly string[],
  admitProgram: string = fileURLToPath(new URL("./providers-admit.ts", import.meta.url)),
): Promise<number> {
  return install(argv, defaultChannel(admitProgram));
}

/** Runs the catalog command with the environment's channel, which admits nothing; the exit code. */
export function catalogMain(argv: readonly string[]): Promise<number> {
  return catalog(argv, defaultChannel(fileURLToPath(new URL("./providers-admit.ts", import.meta.url))));
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  process.exit(await (argv[0] === "catalog" ? catalogMain(argv.slice(1)) : main(argv)));
}
