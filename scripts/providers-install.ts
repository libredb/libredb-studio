#!/usr/bin/env bun
/**
 * The provider installer (#3538): installs a provider set, `libredb.provider-set/1` (src/lib/provider-install/set.ts),
 * from the public npm registry into a new providers directory, `--out`, that a server then reads as its operator
 * providers directory (`LIBREDB_PROVIDERS_DIR`). It writes the whole directory or nothing.
 *
 * The order of work, so no package code runs before the child admission:
 * 1. reads the command line, the Sigstore trusted root of `--sigstore-trusted-root` when given, the set, the grants
 *    file of `--grants` when given (the lock's own reader, so a file the lock would refuse is refused before anything
 *    is fetched), the pack of `--from` when given (src/lib/provider-install/pack.ts), the bundled lock (static parse of `providers.lock.json` in `LIBREDB_BUNDLED_PROVIDERS_DIR`, the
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
 *    With `--keep` the catalog and every package that passed are then written as a pack, before any package code runs;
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
 * 8. syncs every file and directory and renames the staging directory to `--out`. With `--owned-out` nothing is synced:
 *    a run that uses such a directory makes it anew, so a power cut costs nothing.
 *
 * `--from <pack>` puts a file in the registry's place, for what it holds. Nothing in it is believed. Its catalog is
 * proven by its sha512 and by the attestations document beside it, as a fetched one is, and a package is held when the
 * sha512 of its archive is the integrity the set pins. A package needs no more: a catalog that is proven states that
 * integrity. What a pack does not hold is the registry's own signature and the trusted publisher, which are in the
 * packument; every rule of step 3 but these two is judged for a held package as for a fetched one. A pack that holds
 * every package and a proven catalog with a row of each, not older than the one the set pins, makes no request.
 * Otherwise the registry's newest catalog is read beside the pack's, the one of the higher sequence judges the whole
 * set, and only the packages the pack does not hold are fetched. Of a pack without a proven catalog the packages still
 * count, and the catalogs are read as in step 2. With `--offline` the registry is never asked, a pack's catalog older
 * than the pin is named, and what the pack does not give is refused: `install-pack-catalog` and `install-not-kept`. A
 * file that is no pack is `install-pack`.
 *
 * `--keep <file>` writes the pack of what the run used, the newest proven catalog and each package no rule refused, when
 * something of it came from the registry; otherwise it writes none and says so. It is written also when a registry read
 * failed, with what was proven before, so the next run with it as `--from` goes on from there. A pack over its caps is
 * refused as `install-pack-size`, and one that cannot be built or written as `install-pack-write`.
 *
 * `--registry-seconds <n>` bounds all registry reads of the run together; once they ran out the run prints and reports
 * as on any read that failed. The bound is on the reads and not on the process, which may end later: the runtime waits
 * at its end for a name lookup that still hangs, and for a connection that is still being made.
 *
 * `--trial` runs steps 1 to 7 alike, the child admission and its tamper check included, and then removes the staging
 * directory instead of step 8, so it writes nothing to `--out`, which names where the set would go and is checked as for
 * an install, and `--owned-out` clears it as for an install.
 *
 * Exit codes: 0 written, or for a trial every step passed, printing the set's digest (`providerSetDigest`: sha256 over
 * the set's JSON, its bundled packages included, with its keys sorted at every level and no whitespace), `--out` and
 * one line per package installed; 1 refused, nothing written to `--out`; 2 a command line that is not the usage, a
 * report or `--keep` file that exists, whose parent is not a directory this user may write, or that is at `--out`,
 * inside it or at the path of the other, a bundled providers directory not named, or a set, trusted root or `--from`
 * file that cannot be read; 3 a registry read failed, naming the URL, with no retry and nothing written to `--out`, also
 * when a pack was refused before. Any other error is raised with its stack.
 *
 * `--report <file>` writes the install report, `libredb.provider-install-report/1`
 * (src/lib/provider-install/report.ts), for every run past the command line and the report file's own check, whatever
 * its exit code: the set's digest, the catalog versions read, each package with what its files state and its outcome,
 * every refusal as printed, and the run's timing. The file must not exist and its parent must be a directory this user
 * may write, checked before anything else is read; the report is read back by the server's own reader, written whole
 * into a temporary file beside it and renamed into its place, where it replaces what came to stand there during the run,
 * and a report that cannot be written is raised, never ignored.
 *
 * The catalog command, `catalog`, fetches the registry's newest catalog and verifies it with the install's own
 * functions, then writes the catalog report, `libredb.provider-catalog-report/1`, each row with the install rules that
 * would refuse it here: exit 0 read, 1 refused, or read and its pack not written, 2 usage, 3 a registry read failed. It
 * takes `--from`, `--offline`, `--keep` and `--registry-seconds` as an install does: it reports the newer of the pack's
 * proven catalog and the registry's, and its pack holds no package.
 *
 * Fetching goes through one function of the channel (`InstallChannel.fetch`), `registryFetch` on every channel, so the
 * tests run offline on recorded responses. Each package is read at three fixed URLs of https://registry.npmjs.org,
 * never at a URL a document names. The Sigstore trust material is the pinned trusted root unless
 * `--sigstore-trusted-root` names another (lead decision Q3 of the plan); the downgrade rule is judged only against
 * `--previous` (Q5); the newest catalog is read on every run that fetches anything (Q4), so a registry outage fails that run, which is honest.
 *
 * The command ships on three channels, one source, as the lock command does: the npm launcher (bin/studio.js) and each
 * image's `libredb-studio` wrapper (docker/libredb-studio.mjs) import the Node.js module scripts/build-install-module.mjs
 * builds and run its `main`, the child admission being `providers-admit.mjs` beside it; a checkout of Studio runs this
 * file under Bun, the child admission being scripts/providers-admit.ts.
 *
 * Run: libredb-studio providers install --set <absolute file> --out <absolute directory> [--grants <absolute file>]
 * [--previous <absolute directory>] [--sigstore-trusted-root <absolute file>] [--owned-out] [--trial] [--report
 * <absolute file>], or libredb-studio providers catalog --report <absolute file> [--sigstore-trusted-root <absolute
 * file>], either with [--from <absolute file>] [--offline] [--keep <absolute file>] [--registry-seconds <seconds>] (npx @libredb/studio providers ... from npm), or bun run providers:install -- and bun run providers:catalog --
 * with the same arguments in a checkout, with LIBREDB_BUNDLED_PROVIDERS_DIR set to a bundled providers directory.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
  compareVersions,
  downgradeRefusal,
  type InstallRefusal,
  type LockedPackage,
  type PackageFacts,
  packageFacts,
  rowRefusals,
  type VersionedCatalog,
} from "../src/lib/provider-install/package-rules";
import {
  PACK_ARCHIVES_CAP,
  PACK_FILE_CAP,
  type PackCatalog,
  type PackPackage,
  type PackRefusal,
  packArchiveBytes,
  packText,
  type ProviderPack,
  readPack,
} from "../src/lib/provider-install/pack";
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
import {
  type ProviderSetPackage,
  type ProviderSetPin,
  providerSetDigest,
  readProviderSet,
} from "../src/lib/provider-install/set";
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

/** The last line of a run that wrote no `--out`. It may have written a pack and a report. */
const NOTHING_WRITTEN = `${PREFIX} wrote nothing to --out`;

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
 * directory, which is then removed, so nothing is written but the report and the pack; `--out` names where the set would
 * go and is checked as for an install.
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

/** A registry read that failed: the URL and what went wrong. The run exits 3 on it, writing nothing to `--out`. */
export class RegistryReadError extends Error {
  constructor(
    readonly url: string,
    readonly reason: string,
  ) {
    super(`${url}: ${reason}`);
  }
}

/**
 * Fetches `url` and answers at most `byteLimit + 1` bytes of its body, so a caller can tell a body over its limit. The
 * read ends as a failed one once `signal` is aborted, wherever it is.
 */
export type RegistryFetch = (url: string, byteLimit: number, signal?: AbortSignal) => Promise<Uint8Array>;

/**
 * The fetch of every channel: one GET of `url`, its body read up to one byte past `byteLimit`; any answer but HTTP
 * 200, and any failure to connect or to read, the abort of `signal` among them, is a `RegistryReadError` naming the
 * URL. It never retries.
 */
export async function registryFetch(url: string, byteLimit: number, signal?: AbortSignal): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, { redirect: "error", signal });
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
  }
  // Only a body that did not fail is cancelled: the cancel of one that did answers its error again, unnamed.
  await reader.cancel();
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

/** The pack at `file`, or why it is refused; an `InvocationError` naming a file that cannot be read. */
function readPackFile(file: string): ProviderPack | RunRefusal[] {
  const refused = (sentence: string): RunRefusal => ({ rule: "install-pack", subject: file, sentence });
  const read = readBoundedFile(file, PACK_FILE_CAP);
  if (!read.ok) {
    if (read.failure === "over-cap") {
      return [refused(`it is over the ${mebibytes(PACK_FILE_CAP)} MiB a pack file has at most`)];
    }
    throw new InvocationError(file, `the pack cannot be read (${read.errno ?? read.failure})`);
  }
  const pack = readPack(read.bytes);
  if (!Array.isArray(pack)) return pack as ProviderPack;
  return (pack as PackRefusal[]).map(({ pointer, problem }) => refused(`${pointer} is ${problem}`));
}

/** `bytes` in whole MiB, rounded up. */
function mebibytes(bytes: number): number {
  return Math.ceil(bytes / (1024 * 1024));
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

/**
 * The registry's documents and tarballs of one run, each packument read once. All reads together have `seconds`, from
 * the making of this object on, or no bound when it is null.
 */
class Registry {
  private readonly packuments = new Map<string, unknown>();
  private readonly signal: AbortSignal | undefined;

  constructor(
    private readonly fetch: RegistryFetch,
    private readonly seconds: number | null,
  ) {
    this.signal = seconds === null ? undefined : AbortSignal.timeout(seconds * 1000);
  }

  /** What the channel's fetch answers, its failure after the run's seconds ran out named as that. */
  private async bytes(url: string, byteLimit: number): Promise<Uint8Array> {
    try {
      return await this.fetch(url, byteLimit, this.signal);
    } catch (error) {
      if (!(error instanceof RegistryReadError) || !this.signal?.aborted) throw error;
      throw new RegistryReadError(url, `the ${this.seconds} s of ${REGISTRY_SECONDS} ran out`);
    }
  }

  /** The JSON document at `url`, or a `RegistryReadError` when it is over its cap or not JSON. */
  private async document(url: string): Promise<unknown> {
    const bytes = await this.bytes(url, DOCUMENT_BYTE_CAP);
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
    return this.bytes(`${REGISTRY}/${id.name}/-/${base}-${id.version}.tgz`, TARBALL_BYTE_CAP);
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

/** A verified version: its tarball with its entries, and the attestations document that came with it, null for none. */
interface VerifiedVersion {
  readonly entries: readonly TarEntry[];
  readonly tarball: Uint8Array;
  readonly proof: unknown;
}

/** A verified version, or its refusals. */
type Fetched = VerifiedVersion | { readonly refusals: InstallRefusal[] };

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
  return unpacked(id, tarball, attestations);
}

/** A version whose tarball was verified, its entries read by the strict reader, or that reader's refusal. */
function unpacked(id: PackageVersion, tarball: Uint8Array, proof: unknown): Fetched {
  const read = readProviderTarball(tarball);
  if (!read.ok) {
    const at = read.refusal.entry === null ? "" : ` at entry ${read.refusal.entry}`;
    return {
      refusals: [{ rule: read.refusal.rule, ...id, reason: `its tarball is refused as ${read.refusal.problem}${at}` }],
    };
  }
  return { entries: read.entries, tarball, proof };
}

/** A catalog that was proven, with what proves it again: its tarball, the sha512 of it and its attestations document. */
interface ProvenCatalog extends VersionedCatalog {
  readonly integrity: string;
  readonly tarball: Uint8Array;
  readonly proof: unknown;
}

/** A proven catalog, or the refusals that keep it from being read. */
type CatalogRead = { readonly catalog: ProvenCatalog } | { readonly refusals: InstallRefusal[] };

/** The catalog of one catalog package version the registry serves, or its refusals. */
async function fetchCatalog(
  registry: Registry,
  id: PackageVersion,
  integrity: string,
  channel: InstallChannel,
  trust: TrustMaterial,
): Promise<CatalogRead> {
  const fetched = await fetchVerified(registry, id, integrity, channel, trust);
  return "refusals" in fetched ? fetched : catalogOf(id, integrity, fetched);
}

/** The catalog in the files of a verified catalog package version, or the refusals of its `catalog.json`. */
function catalogOf(id: PackageVersion, integrity: string, { entries, tarball, proof }: VerifiedVersion): CatalogRead {
  const file = entries.find((entry) => entry.kind === "file" && entry.path === "catalog.json");
  if (file === undefined || file.kind !== "file") {
    return { refusals: [{ rule: "catalog-shape", ...id, reason: "the catalog package holds no catalog.json" }] };
  }
  const read = readProviderCatalog(file.bytes);
  if (Array.isArray(read)) {
    return {
      refusals: read.map(({ rule, pointer, problem }) => ({ rule, ...id, reason: `${pointer} is ${problem}` })),
    };
  }
  return { catalog: { version: id.version, catalog: read as ProviderCatalog, integrity, tarball, proof } };
}

/**
 * The catalog a pack holds, proven as the registry's is by its provenance over the bytes: the sha512 of the archive is
 * the integrity stated, and the attestations document beside it names exactly this version with that sha512. The
 * registry's own signature and trusted publisher are in its packument, which a pack does not hold.
 */
function packCatalog(held: PackCatalog, channel: InstallChannel, trust: TrustMaterial): CatalogRead {
  const { version, integrity, archive, proof } = held;
  const id = { name: CATALOG_PACKAGE, version };
  const tarball = Buffer.from(archive, "base64");
  const actual = sha512Integrity(tarball);
  if (actual !== integrity) {
    const reason = `its archive's sha512 is ${actual}, not the ${integrity} the pack states`;
    return { refusals: [{ rule: "install-integrity", ...id, reason }] };
  }
  let refusal: InstallRefusal | null;
  try {
    refusal = channel.provenance(id, integrity, proof, trust);
  } catch (error) {
    // The check raises on what no registry writes. In a file that anything may have changed it is one more changed byte.
    const reason = `its attestations document cannot be read: ${(error as Error).message}`;
    refusal = { rule: "install-provenance", ...id, reason };
  }
  if (refusal !== null) return { refusals: [refusal] };
  const read = unpacked(id, tarball, proof);
  return "refusals" in read ? read : catalogOf(id, integrity, read);
}

function sha512Integrity(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/**
 * What a run proved and uses: the newest catalog, and each package no rule refused. `--keep` writes it, and only when
 * something of it came from the registry.
 */
class UsedPackages {
  private catalog: ProvenCatalog | null = null;
  private readonly packages = new Map<string, PackPackage>();
  private isFetched = false;

  /** Begins with what a pack gave: its catalog, null when it is not proven, and the packages of the set it holds. */
  hold(catalog: ProvenCatalog | null, held: ReadonlyMap<string, PackPackage>): void {
    this.catalog = catalog;
    for (const [name, pkg] of held) this.packages.set(name, pkg);
  }

  /** A catalog read from the registry. The one of the higher sequence stays, and it is the answer. */
  newerCatalog(read: ProvenCatalog): ProvenCatalog {
    if (this.catalog !== null && this.catalog.catalog.sequence >= read.catalog.sequence) return this.catalog;
    this.catalog = read;
    this.isFetched = true;
    return read;
  }

  /** A package that no rule refused, with its tarball. A held one is here already. */
  passed({ name, version, integrity }: ProviderSetPackage, tarball: Uint8Array): void {
    if (this.packages.has(name)) return;
    this.packages.set(name, { name, version, integrity, archive: Buffer.from(tarball).toString("base64") });
    this.isFetched = true;
  }

  /** A held package that a rule refused. */
  refused(name: string): void {
    this.packages.delete(name);
  }

  /** The pack of it, or null when nothing of it came from the registry. */
  pack(): ProviderPack | null {
    if (this.catalog === null || !this.isFetched) return null;
    const { version, integrity, tarball, proof } = this.catalog;
    const catalog = { version, integrity, archive: Buffer.from(tarball).toString("base64"), proof };
    return { catalog, packages: [...this.packages.values()].sort((a, b) => (a.name < b.name ? -1 : 1)) };
  }
}

/**
 * Writes the pack of `used` to the new file `file` and prints one line that says so or that there is nothing to write.
 * Answers the refusal of a pack that is not written: it is over its caps, or it cannot be built or written.
 */
function keepPack(prefix: string, file: string, used: UsedPackages): RunRefusal | null {
  const pack = used.pack();
  if (pack === null) {
    console.log(
      `${prefix}: the run read no catalog and no package from the registry that it uses, so no pack is written to ${file}`,
    );
    return null;
  }
  const refused = (rule: string, sentence: string) => ({ rule, subject: file, sentence });
  const archives = packArchiveBytes(pack);
  if (archives > PACK_ARCHIVES_CAP) {
    return refused(
      "install-pack-size",
      `the archives of this set are ${mebibytes(archives)} MiB together, over the ${mebibytes(PACK_ARCHIVES_CAP)} MiB a pack holds`,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(packText(pack));
  } catch (error) {
    // The proof is any JSON value, and one that is nested too deep is read and cannot be written.
    return refused("install-pack-write", `the pack cannot be built (${(error as Error).message})`);
  }
  // The archives fit, so this is a catalog's attestations document of some MiB.
  if (bytes.length > PACK_FILE_CAP) {
    return refused(
      "install-pack-size",
      `the pack of this set is ${mebibytes(bytes.length)} MiB, over the ${mebibytes(PACK_FILE_CAP)} MiB a pack file has at most`,
    );
  }
  try {
    writePackFile(file, bytes);
  } catch (error) {
    return refused("install-pack-write", `the pack cannot be written (${errnoOf(error)})`);
  }
  console.log(`${prefix}: wrote the pack ${file}: catalog ${pack.catalog.version}, packages: ${pack.packages.length}`);
  return null;
}

/**
 * Writes `bytes` to the new file `file`, opened to create it (`wx`) and synced, and removes what it began when that
 * fails. A report is renamed into its place instead (`writeWholeFile`), since whoever waits for one must never read half
 * of it. Nobody waits for a pack, one cut short because the run was killed is refused by its own reader, and a rename
 * would replace a file that appeared during the run.
 */
function writePackFile(file: string, bytes: Uint8Array): void {
  const descriptor = fs.openSync(file, "wx", 0o644);
  try {
    writeSynced(descriptor, bytes);
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }
}

/** Writes `bytes` to the open file `descriptor`, syncs it to its storage and closes it, also when that fails. */
function writeSynced(descriptor: number, bytes: Uint8Array): void {
  try {
    let written = 0;
    while (written < bytes.length) written += fs.writeSync(descriptor, bytes, written);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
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

/** The catalogs a set is judged by, null where one could not be read, and the refusals that kept it from being read. */
interface Catalogs {
  readonly pinned: VersionedCatalog | null;
  readonly newest: VersionedCatalog | null;
  readonly refusals: InstallRefusal[];
}

/** One catalog for both. */
function soleCatalog(catalog: VersionedCatalog): Catalogs {
  return { pinned: catalog, newest: catalog, refusals: [] };
}

/** The pinned catalog and the registry's newest, each verified, or the refusals that keep either from being read. */
async function readCatalogs(
  registry: Registry,
  pin: ProviderSetPin,
  channel: InstallChannel,
  trust: TrustMaterial,
  used: UsedPackages,
): Promise<Catalogs> {
  const pinnedId = { name: CATALOG_PACKAGE, version: pin.version };
  const pinned = await fetchCatalog(registry, pinnedId, pin.integrity, channel, trust);
  if ("refusals" in pinned) return { pinned: null, newest: null, refusals: pinned.refusals };
  used.newerCatalog(pinned.catalog);
  const latest = await latestCatalog(registry);
  if (latest === null) {
    return {
      pinned: pinned.catalog,
      newest: null,
      refusals: [{ rule: "install-catalog-rollback", ...pinnedId, reason: NO_LATEST_SENTENCE }],
    };
  }
  if (latest.version === pin.version) return soleCatalog(pinned.catalog);
  const latestId = { name: CATALOG_PACKAGE, version: latest.version };
  const newest = await fetchCatalog(registry, latestId, latest.integrity, channel, trust);
  if ("refusals" in newest) return { pinned: pinned.catalog, newest: null, refusals: newest.refusals };
  used.newerCatalog(newest.catalog);
  const above = pinned.catalog.catalog.sequence > newest.catalog.catalog.sequence;
  const reason = `its sequence ${pinned.catalog.catalog.sequence} is above the sequence ${newest.catalog.catalog.sequence} of the registry's newest catalog ${latest.version}`;
  return {
    pinned: pinned.catalog,
    newest: newest.catalog,
    refusals: above ? [{ rule: "install-catalog-rollback", ...pinnedId, reason }] : [],
  };
}

/**
 * The newest catalog there is beside `held`, a pack's proven one or null: the registry's newest, or `held` when that is
 * as new or newer, so that no older catalog hides a withdrawal. The registry's is not read when it is `held` itself.
 * Null when the registry names no latest version.
 */
async function newestCatalog(
  registry: Registry,
  held: ProvenCatalog | null,
  channel: InstallChannel,
  trust: TrustMaterial,
  used: UsedPackages,
): Promise<CatalogRead | null> {
  const latest = await latestCatalog(registry);
  if (latest === null) return null;
  if (held !== null && latest.version === held.version && latest.integrity === held.integrity) return { catalog: held };
  const id = { name: CATALOG_PACKAGE, version: latest.version };
  const read = await fetchCatalog(registry, id, latest.integrity, channel, trust);
  return "refusals" in read ? read : { catalog: used.newerCatalog(read.catalog) };
}

/** What a pack gives a set: its catalog when it is proven, or why it is not, and the packages it holds as the set pins. */
interface PackContent {
  readonly catalog: CatalogRead;
  readonly version: string;
  readonly held: ReadonlyMap<string, PackPackage>;
}

/**
 * What `pack` gives `wanted`. A package is held when the sha512 of its archive is the integrity the set pins, whatever
 * the pack says of it; one whose stated integrity is another was changed, and is not taken either. That needs no
 * catalog, so a pack whose catalog is not proven still holds its packages.
 */
function packContent(
  pack: ProviderPack,
  wanted: readonly ProviderSetPackage[],
  channel: InstallChannel,
  trust: TrustMaterial,
): PackContent {
  const held = new Map<string, PackPackage>();
  for (const { name, version, integrity } of wanted) {
    const found = pack.packages.find((pkg) => pkg.name === name && pkg.version === version);
    if (found === undefined || found.integrity !== integrity) continue;
    if (sha512Integrity(Buffer.from(found.archive, "base64")) === integrity) held.set(name, found);
  }
  return { catalog: packCatalog(pack.catalog, channel, trust), version: pack.catalog.version, held };
}

/** The sentence, up to its consequence, of a pack's catalog that is not proven. */
function unprovenSentence(refusals: readonly InstallRefusal[]): string {
  return `the pack's catalog is not proven (${refusals.map(({ reason }) => reason).join("; ")})`;
}

const NOT_KEPT_SENTENCE = "the pack does not hold it with the sha512 the set pins";
const OFFLINE_CONSEQUENCE = `and ${OFFLINE} asks no registry`;
const ONLINE_CONSEQUENCE = "so the registry is asked for it";

/** The refusal of a pack's catalog that is not proven, in a run that asks no registry. */
function packCatalogRefusal(version: string, refusals: readonly InstallRefusal[]): InstallRefusal {
  const reason = `${unprovenSentence(refusals)}, ${OFFLINE_CONSEQUENCE}`;
  return { rule: "install-pack-catalog", name: CATALOG_PACKAGE, version, reason };
}

/** The line of a pack's catalog that is not proven, in a run that asks the registry for it. */
function packCatalogLine(prefix: string, version: string, refusals: readonly InstallRefusal[]): string {
  return `${prefix}: ${CATALOG_PACKAGE}@${version}: ${unprovenSentence(refusals)}, ${ONLINE_CONSEQUENCE}`;
}

/** Whether `catalog` is older than the one a set pins. */
function isOlder(catalog: VersionedCatalog, pin: ProviderSetPin): boolean {
  return compareVersions(catalog.version, pin.version) < 0;
}

/** The line of a pack's catalog older than the one the set pins, in a run that asks no registry. */
function olderCatalogLine(version: string, pinned: string): string {
  return `${PREFIX}: ${CATALOG_PACKAGE}@${version}: the pack's catalog is older than ${CATALOG_PACKAGE}@${pinned}, which the set was made with, so a withdrawal in between is not known`;
}

/** What judging one set package found: its refusals, its staged files when it has none, and what its files state. */
interface JudgedPackage {
  readonly refusals: InstallRefusal[];
  readonly staged: (StagedPackage & { readonly tarball: Uint8Array }) | null;
  /** What its own files state, null when they were not read or its manifest could not be. */
  readonly facts: PackageFacts | null;
  /** The bytes of its files, null when they were not read. */
  readonly unpackedSize: number | null;
  /** The bytes of its `libredb-provider.json` as its verified tarball holds them, null when not read or there is none. */
  readonly manifest: Uint8Array | null;
}

/**
 * Every refusal of one set package, its entries when it has none, and what its files state. `read` answers its verified
 * files, from the registry or from a pack: every rule here is judged alike for both.
 */
async function judgePackage(
  read: (pkg: ProviderSetPackage) => Promise<Fetched>,
  pkg: ProviderSetPackage,
  context: {
    readonly catalogs: Catalogs;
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
  const fetched = await read(pkg);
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
  const staged = { name: pkg.name, version: pkg.version, entries: fetched.entries, tarball: fetched.tarball };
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

/**
 * Where a run takes its catalogs and its packages from, in the order it asks: the pack of `--from`, then the registry,
 * which `--offline` leaves out.
 */
class PackageSource {
  private readonly registry: Registry | null;

  constructor(
    { offline, registrySeconds }: SourceArguments,
    private readonly pack: PackContent | null,
    private readonly channel: InstallChannel,
    private readonly trust: TrustMaterial,
    private readonly used: UsedPackages,
  ) {
    this.registry = offline ? null : new Registry(channel.fetch, registrySeconds);
    if (pack === null) return;
    const { catalog, version, held } = pack;
    used.hold("refusals" in catalog ? null : catalog.catalog, held);
    if (this.registry !== null && "refusals" in catalog) {
      console.log(packCatalogLine(PREFIX, version, catalog.refusals));
    }
  }

  /**
   * The catalogs `wanted` is judged by. A proven catalog of a pack stands for the set's pin, since a newer catalog has
   * every row of an older one: it is all there is offline, and all that is needed when the pack holds every package and
   * the catalog a row of each, so that a whole pack makes no request. An older catalog than the pin may lack a
   * withdrawal the set was made with, so a pack of one is not whole, and offline a line says so. Otherwise the
   * registry's newest is read too, and a set that pins a newer catalog than both is refused, since the withdrawals of
   * that one would stay unknown.
   * Without a proven one the registry gives the pinned and the newest.
   */
  async catalogs(pin: ProviderSetPin, wanted: readonly ProviderSetPackage[]): Promise<Catalogs> {
    const { registry, pack, channel, trust, used } = this;
    if (registry === null) {
      // The command line takes --offline only beside --from.
      const { version, catalog } = pack as PackContent;
      if (!("refusals" in catalog)) {
        if (isOlder(catalog.catalog, pin)) console.log(olderCatalogLine(version, pin.version));
        return soleCatalog(catalog.catalog);
      }
      return { pinned: null, newest: null, refusals: [packCatalogRefusal(version, catalog.refusals)] };
    }
    if (pack === null || "refusals" in pack.catalog) return readCatalogs(registry, pin, channel, trust, used);
    const proven = pack.catalog.catalog;
    const isWhole =
      !isOlder(proven, pin) &&
      wanted.every(
        ({ name, version }) => pack.held.has(name) && proven.catalog.packages[name]?.[version] !== undefined,
      );
    if (isWhole) return soleCatalog(proven);
    const read = await newestCatalog(registry, proven, channel, trust, used);
    if (read === null) {
      const refusal = { rule: "install-catalog-rollback", name: CATALOG_PACKAGE, version: proven.version };
      return { pinned: proven, newest: null, refusals: [{ ...refusal, reason: NO_LATEST_SENTENCE }] };
    }
    if ("refusals" in read) return { pinned: proven, newest: null, refusals: read.refusals };
    const catalogs = soleCatalog(read.catalog);
    if (!isOlder(read.catalog, pin)) return catalogs;
    const reason = `the set pins it, and the newest catalog of the registry and the pack is ${read.catalog.version}`;
    const rollback = { rule: "install-catalog-rollback", name: CATALOG_PACKAGE, version: pin.version, reason };
    return { ...catalogs, refusals: [rollback] };
  }

  /** The verified files of `pkg`, from the pack when it holds it, or its refusals. */
  readonly read = async (pkg: ProviderSetPackage): Promise<Fetched> => {
    const held = this.pack?.held.get(pkg.name);
    if (held !== undefined) return unpacked(pkg, Buffer.from(held.archive, "base64"), null);
    if (this.registry !== null) {
      if (this.pack !== null) {
        console.log(`${PREFIX}: ${pkg.name}@${pkg.version}: ${NOT_KEPT_SENTENCE}, ${ONLINE_CONSEQUENCE}`);
      }
      return fetchVerified(this.registry, pkg, pkg.integrity, this.channel, this.trust);
    }
    const { name, version } = pkg;
    const reason = `${NOT_KEPT_SENTENCE}, ${OFFLINE_CONSEQUENCE}`;
    return { refusals: [{ rule: "install-not-kept", name, version, reason }] };
  };
}

/**
 * Steps 1 to 4: fills `record` with every refusal of the set; answers the packages to stage, or null when refused. What
 * it proved and uses goes into `--keep` once every package is judged, and also when a registry read failed.
 */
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
  const pack = parsed.from === null ? null : readPackFile(parsed.from);
  if (Array.isArray(pack)) {
    record.refusals.push(...(pack as RunRefusal[]));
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
  const used = new UsedPackages();
  const judge = async () => {
    const content = pack === null ? null : packContent(pack as ProviderPack, toInstall, channel, trust);
    const source = new PackageSource(parsed, content, channel, trust, used);
    const catalogs = await source.catalogs(set.catalog, toInstall);
    record.pinned = versionRead(catalogs.pinned);
    record.newest = versionRead(catalogs.newest);
    record.refusals.push(...catalogs.refusals.map(packageRefusal));
    for (const pkg of toInstall) {
      // oxlint-disable-next-line no-await-in-loop -- one package at a time, so only one tarball is read at once.
      const judged = await judgePackage(source.read, pkg, {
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
      if (judged.staged === null) used.refused(pkg.name);
      else {
        if (parsed.keep !== null) used.passed(pkg, judged.staged.tarball);
        staged.push(judged.staged);
        sources.push({ name: pkg.name, version: pkg.version, integrity: pkg.integrity });
      }
    }
  };
  /** Writes `--keep` when it is asked for; the refusal of a pack that is not written. */
  const keep = () => {
    const refusal = parsed.keep === null ? null : keepPack(PREFIX, parsed.keep, used);
    if (refusal !== null) record.refusals.push(refusal);
    return refusal;
  };
  try {
    if (toInstall.length > 0) await judge();
  } catch (error) {
    if (error instanceof RegistryReadError) {
      const refusal = keep();
      if (refusal !== null) console.error(refusalLine(refusal));
    }
    throw error;
  }
  keep();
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
  const finish = async (staging: string) => {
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
  };
  const result = await writeProviderDirectory(parsed.out, staged, finish, !parsed.ownedOut);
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

/** The codes of a path that is not there: no entry of its name, or a parent that is a file. */
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/**
 * Why `file` cannot take a new `what`, or null: it must not exist (a dangling link exists), and its parent must be a
 * directory this user may write.
 */
function newFileProblem(file: string, what: "report" | "pack"): string | null {
  const unwritable = (code: string) => `the ${what} file cannot be written (${code})`;
  try {
    fs.lstatSync(file);
    return `the ${what} file exists, and the installer writes only a ${what} that does not`;
  } catch (error) {
    const code = errnoOf(error);
    if (!ABSENT_CODES.has(code)) return unwritable(code);
  }
  const parent = path.dirname(file);
  try {
    if (!fs.statSync(parent).isDirectory()) return `the parent of the ${what} file is not a directory`;
    fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
    return null;
  } catch (error) {
    const code = errnoOf(error);
    return ABSENT_CODES.has(code) ? `the parent of the ${what} file is not a directory` : unwritable(code);
  }
}

/**
 * Where `file` is, or would be made, with the links on the way followed. A part that is not there, or that cannot be
 * followed, stays as it is given: the check of each path that comes after says what is wrong with it.
 */
function realPlace(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realPlace(parent), path.basename(file));
  }
}

/** Whether `file` is at `directory` or inside it, wherever links lead to. */
function isWithin(directory: string, file: string): boolean {
  const relative = path.relative(realPlace(directory), realPlace(file));
  return relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
}

/**
 * Why the run cannot write its `what` to `file`, or null. Neither file may be at `--out` or inside it, which the run
 * removes or renames into place.
 */
function outputFileProblem(file: string, what: "report" | "pack", out?: string): string | null {
  if (out !== undefined && isWithin(out, file)) return `the ${what} file is at --out or inside it`;
  return newFileProblem(file, what);
}

/**
 * Stops the run when `--keep` names a file it cannot write, or the one `--report` names. It is asked inside the run,
 * once the report's own file was accepted, so that stop has its report.
 */
function checkKeepFile(files: {
  readonly report: string | null;
  readonly keep: string | null;
  readonly out?: string;
}): void {
  const { report, keep, out } = files;
  if (keep === null) return;
  const problem = outputFileProblem(keep, "pack", out);
  if (problem !== null) throw new InvocationError(keep, problem);
  if (report !== null && realPlace(report) === realPlace(keep)) {
    throw new InvocationError(report, "--report names the same file as --keep");
  }
}

/**
 * Writes `document` to `file` (`writeWholeFile`). The document is first read back by `read`, the server's
 * own reader, and one it refuses is raised, as is any failure to write, so a report is never lost silently.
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
  writeWholeFile(file, bytes);
}

/**
 * Writes `bytes` to `file` whole or not at all: into a temporary file beside it, opened to create it (`wx`), synced and
 * renamed to `file`, and removed when that fails. That `file` does not exist is checked when the run starts
 * (`newFileProblem`); what stands there by now is replaced, since a rename that refuses it needs a hard link, which not
 * every file system has.
 */
function writeWholeFile(file: string, bytes: Uint8Array): void {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  const descriptor = fs.openSync(temporary, "wx", 0o644);
  try {
    writeSynced(descriptor, bytes);
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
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
  const reportProblem = parsed.report === null ? null : outputFileProblem(parsed.report, "report", parsed.out);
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
    checkKeepFile(parsed);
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
      console.error(NOTHING_WRITTEN);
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
  if (code === 1) printRefusals(runRefusals(record), NOTHING_WRITTEN);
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

/**
 * Reads the newest catalog, every check an install makes on it, into `found`; the exit code. It is the newer of the
 * registry's and a proven one of `--from`, and the latter alone with `--offline`.
 */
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
  const pack = parsed.from === null ? null : readPackFile(parsed.from);
  if (Array.isArray(pack)) {
    found.refusals.push(...(pack as RunRefusal[]));
    return 1;
  }
  const inPack = pack === null ? null : packCatalog((pack as ProviderPack).catalog, channel, trust);
  const held = inPack === null || "refusals" in inPack ? null : inPack.catalog;
  const used = new UsedPackages();
  used.hold(held, new Map());
  let read = inPack;
  if (parsed.offline) {
    if (inPack !== null && "refusals" in inPack) {
      const { version } = (pack as ProviderPack).catalog;
      found.refusals.push(packageRefusal(packCatalogRefusal(version, inPack.refusals)));
      return 1;
    }
  } else {
    if (inPack !== null && "refusals" in inPack) {
      console.log(packCatalogLine(CATALOG_PREFIX, (pack as ProviderPack).catalog.version, inPack.refusals));
    }
    const registry = new Registry(channel.fetch, parsed.registrySeconds);
    read = await newestCatalog(registry, held, channel, trust, used);
  }
  if (read === null) {
    found.refusals.push({ rule: "install-catalog-rollback", subject: CATALOG_PACKAGE, sentence: NO_LATEST_SENTENCE });
    return 1;
  }
  if ("refusals" in read) {
    found.refusals.push(...read.refusals.map(packageRefusal));
    return 1;
  }
  const { version, integrity } = read.catalog;
  found.catalog = { version, sequence: read.catalog.catalog.sequence, integrity };
  for (const [name, versions] of Object.entries(read.catalog.catalog.packages)) {
    for (const [version, row] of Object.entries(versions)) {
      const reasons = rowReasons(name, version, read.catalog, bundled as readonly LockEntry[]);
      found.rows.push({ name, version, row, installable: reasons.length === 0, reasons });
    }
  }
  const refusal = parsed.keep === null ? null : keepPack(CATALOG_PREFIX, parsed.keep, used);
  if (refusal === null) return 0;
  found.refusals.push(refusal);
  return 1;
}

/**
 * The catalog command, `providers catalog --report <file>`: fetches the registry's newest catalog and verifies it as an
 * install does, then writes the catalog report (src/lib/provider-install/report.ts), each row with whether this Studio
 * could install it and, if not, the rules that would refuse it. Exit codes: 0 read, 1 the catalog refused, or read and
 * its pack not written, 2 a command line it cannot read, a report or `--keep` file it cannot write or no bundled
 * providers directory named, 3 a registry read failed; the report is written for each but a command line it cannot read
 * and a report file it cannot write.
 */
export async function catalog(argv: readonly string[], channel: InstallChannel): Promise<number> {
  const parsed = catalogArguments(argv);
  if (parsed === null) {
    console.error(USAGE);
    return 2;
  }
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const reportProblem = outputFileProblem(parsed.report, "report");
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
    checkKeepFile(parsed);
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
  if (code === 1) {
    const last =
      found.catalog === null
        ? "read no catalog"
        : `read and proved the catalog ${found.catalog.version}, and wrote no pack of it`;
    printRefusals(found.refusals, `${CATALOG_PREFIX} ${last}`);
  }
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
