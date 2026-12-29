#!/usr/bin/env bun
/**
 * The provenance check of Studio's bundled set: whether the packages the bundled list installs
 * (`distribution/bundled/package.json`, scripts/bundled-set.mjs) carry the registry's signatures, and whether each
 * provider package was built by the plugins repository's release workflow. CI's `Engine Smoke - Build Payload` job runs
 * it; it needs the network and the npm registry, and it ships nothing.
 *
 * npm reads each package's name and version from the installed tree and verifies the registry's own manifest of it; it
 * never reads `bun.lock`'s source or integrity. So the check ties the two itself: every package the lockfile locks must
 * come from the default registry at the integrity that registry serves, and every provider package's SLSA statement
 * must name the bytes the lockfile locks.
 *
 * `bundledProvenance(options)`:
 * 1. reads the list (`bundledList`); a refused list is its one sentence;
 * 2. reads `bun.lock` (`lockedPackages`), version 2 as bun 1.4.4 writes it, and refuses, by its key, every package not
 *    locked in the form bun writes for the default registry, `["<name>@<version>", "", {...}, "sha512-..."]` under the
 *    key `<name>` or `<parent>/<name>`: a tarball URL, a path, git, an alias, or any second element but the empty
 *    string. bun records no registry URL there (measured: a scope's own registry and a changed default registry both
 *    write `""`), so the registry an install reached is proven by the integrity alone, which comes next;
 * 3. asks `DEFAULT_REGISTRY` for each locked `name@version` (`registryRefusals`, `GET <registry>/<name>/<version>`, the
 *    registry's own manifest API, so no npm answer shape is read) and refuses, by name, a read that fails (naming the
 *    URL and the error, with no retry), an answer other than 200, a manifest of another package or without a string
 *    `dist.integrity`, and an integrity other than the lock's;
 * 4. installs it into a new directory under `options.temporaryRoot` with the bundled step's own install
 *    (`installBundledList` in scripts/bundled-providers.ts) for every target, `--os=* --cpu=* --libc=*`, so the audit
 *    covers every native package any channel ships, and checks the installed tree with the step's own
 *    `installedRefusals` and its package count, nested packages included, against the lock's; the directory is
 *    removed when the check ends, whatever it answers;
 * 5. runs npm with the caller's npm configuration removed: no `npm_config_*` variable in any letter case
 *    (`npmEnvironment`), empty user and global config files of its own, `--registry=<DEFAULT_REGISTRY>` and
 *    `--include=optional` (`NPM_SETTINGS`), so neither the environment nor an npmrc can change what is audited
 *    (measured: `NPM_CONFIG_OMIT=optional` alone made the audit skip the 9 native packages and oracledb);
 * 6. asks `npm --version` and reads the audit by its major: npm 11 and npm 12 write the same answer (measured on
 *    11.19.1 and 12.2.3, whose `lib/utils/verify-signatures.js` are byte-equal), and any other major is refused by
 *    name, since its answer's shape is unknown;
 * 7. runs `npm audit signatures --prefer-online --json --include-attestations` beside the install, the list being its
 *    `package.json` (`--prefer-online`, since a cached packument minutes older than a release fails the audit), and
 *    refuses (`auditRefusals`), each by one sentence: a non-zero exit; an answer that is not an object of exactly the
 *    arrays `invalid`, `missing` and `verified`; every `invalid` entry (a registry signature or an attestation that
 *    does not verify) and every `missing` entry (no registry signature where the registry serves signing keys), by its
 *    package; and every listed provider package that has no `verified` entry at its listed version, or whose entry
 *    does not hold exactly one SLSA provenance statement (`predicateType` `https://slsa.dev/provenance/v1`) that is an
 *    in-toto v1 statement whose one subject is the package's `pkg:npm/` URL with the `digest.sha512` the lock's
 *    integrity holds, whose build type is GitHub Actions' workflow build type, and whose
 *    `predicate.buildDefinition.externalParameters.workflow` names `repository` `PLUGINS_REPOSITORY` and `path`
 *    `PLUGINS_WORKFLOW`;
 * 8. runs the same audit once more in npm's human form (`COUNT_ARGUMENTS`), since the JSON form writes no count and no
 *    entry of a package with a signature and no attestation, and refuses (`countRefusals`) unless both its
 *    `audited <n> packages` and its `<n> packages have verified registry signatures` lines state the installed package
 *    count, so every installed package was audited and signed.
 * A package that is no provider package needs its registry signature alone: oracledb carries no attestation, and
 * npm's answer then holds no entry of it; the provenance of a driver is its upstream's. npm verifies each signature and
 * each attestation against the registry's keys and Sigstore; the check reads only what npm verified, and hashes no
 * installed file, which the frozen install's integrity check does where it downloads (docs/DISTRIBUTION.md, "Bundled
 * providers directory").
 *
 * The command answers 0 when nothing was refused and 1 when anything was, every refusal printed on standard error; 2,
 * with the usage, for any argument.
 *
 * Run: bun scripts/bundled-provenance.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import {
  type BundledInstall,
  bunInstall,
  bundledProviderPackages,
  childEnvironment,
  installBundledList,
  installedRefusals,
} from "./bundled-providers";
import { BUNDLED_LOCKFILE, type ListedPackage } from "./bundled-set.mjs";

const USAGE = "Usage: bun scripts/bundled-provenance.ts";
const PREFIX = "bundled-provenance";

/** The repository whose release workflow builds every provider package. */
export const PLUGINS_REPOSITORY = "https://github.com/libredb/libredb-studio-plugins";
/** The workflow of `PLUGINS_REPOSITORY` that builds and publishes them. */
export const PLUGINS_WORKFLOW = ".github/workflows/release.yml";
/** The audit npm runs beside the install. */
export const AUDIT_ARGUMENTS: readonly string[] = [
  "audit",
  "signatures",
  "--prefer-online",
  "--json",
  "--include-attestations",
];
/** The registry every locked package must come from, and the one npm and the check ask. */
export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
/** The audit once more in npm's human form, whose counts the JSON form does not write. */
export const COUNT_ARGUMENTS: readonly string[] = ["audit", "signatures", "--prefer-online", "--color=false"];
/** The settings every npm call states, so no caller configuration changes the registry or what is audited. */
export const NPM_SETTINGS: readonly string[] = [`--registry=${DEFAULT_REGISTRY}`, "--include=optional"];
/** The `bun.lock` version the check reads. */
const LOCKFILE_VERSION = 2;
/** How long one registry answer may take. */
const REGISTRY_TIMEOUT_MS = 60_000;
/** The install's flags: every target, so every native package the lockfile holds is installed and audited. */
const EVERY_TARGET: readonly string[] = ["--os=*", "--cpu=*", "--libc=*"];
/** How long one npm call may take. */
const NPM_TIMEOUT_MS = 300_000;

const PROVIDER_PREFIX = "@libredb/provider-";
const SLSA_PROVENANCE = "https://slsa.dev/provenance/v1";
const IN_TOTO_STATEMENT = "https://in-toto.io/Statement/v1";
const IN_TOTO_PAYLOAD = "application/vnd.in-toto+json";
const WORKFLOW_BUILD_TYPE = "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";

/** A finished npm call: its exit status, null when a signal ended it, and its standard output. */
export interface Finished {
  readonly exitCode: number | null;
  readonly stdout: string;
}

/** Runs npm with `args` in `cwd` under `environment`. */
export type NpmRun = (
  args: readonly string[],
  cwd: string,
  environment: Readonly<Record<string, string | undefined>>,
) => Finished;

/** The npm a check reads: its version, and its major, one whose audit answer was measured. */
export interface Npm {
  readonly version: string;
  readonly major: 11 | 12;
}

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` as JSON, cut to its first 300 characters when longer. */
function excerpt(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : JSON.stringify(value);
  return text.length > 300 ? `${text.slice(0, 300)}...` : text;
}

/** Reads `npm --version`: npm 11 or npm 12, or the one sentence refusing any other answer. */
export function npmOfVersion(answer: string): Npm | string {
  const version = answer.trim();
  const match = /^(\d+)\.\d+\.\d+(?:[-+].*)?$/.exec(version);
  if (match === null) return `${PREFIX}: npm --version answered ${JSON.stringify(version)}`;
  const major = Number(match[1]);
  if (major !== 11 && major !== 12) {
    return `${PREFIX}: npm ${version} is not a version the check reads; it reads the answers of npm 11 and npm 12`;
  }
  return { version, major };
}

/** An entry of the audit's answer that names a package: its `name` and `version`, both strings, or undefined. */
function packageOf(entry: unknown): { readonly name: string; readonly version: string } | undefined {
  if (!isObject(entry) || typeof entry.name !== "string" || typeof entry.version !== "string") return undefined;
  return { name: entry.name, version: entry.version };
}

/** The package URL an attestation's subject names `name@version` by: a scope's `@` written `%40`. */
function packageUrl(name: string, version: string): string {
  return `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;
}

/**
 * Why the `verified` entry `entry` of the provider package `label` (`name@version`) is not the plugins repository's
 * release, or undefined when it is; see step 4 of the module's docblock.
 */
function identityRefusal(
  entry: Record<string, unknown>,
  name: string,
  version: string,
  integrity: string,
): string | undefined {
  const label = `${PREFIX}: ${name}@${version}`;
  const bundles = entry.attestationBundles;
  if (!Array.isArray(bundles)) return `${label}: its verified entry holds no attestationBundles list`;
  const provenance = bundles.filter((bundle) => isObject(bundle) && bundle.predicateType === SLSA_PROVENANCE);
  if (provenance.length === 0) return `${label}: its attestations hold no SLSA provenance statement`;
  if (provenance.length > 1) return `${label}: its attestations hold ${provenance.length} SLSA provenance statements`;
  const envelope = (provenance[0] as { bundle?: { dsseEnvelope?: unknown } }).bundle?.dsseEnvelope;
  if (!isObject(envelope) || envelope.payloadType !== IN_TOTO_PAYLOAD || typeof envelope.payload !== "string") {
    return `${label}: its SLSA provenance statement is not a DSSE envelope of ${IN_TOTO_PAYLOAD}`;
  }
  let statement: unknown;
  try {
    statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
  } catch {
    statement = undefined;
  }
  if (!isObject(statement)) return `${label}: its SLSA provenance statement's payload is not base64 of a JSON object`;
  const subject = packageUrl(name, version);
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  if (
    statement._type !== IN_TOTO_STATEMENT ||
    statement.predicateType !== SLSA_PROVENANCE ||
    subjects.length !== 1 ||
    !isObject(subjects[0]) ||
    subjects[0].name !== subject
  ) {
    return `${label}: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${subject}`;
  }
  const digest = isObject(subjects[0].digest) ? subjects[0].digest.sha512 : undefined;
  if (digest !== Buffer.from(integrity.slice("sha512-".length), "base64").toString("hex")) {
    return `${label}: its SLSA provenance statement's subject digest sha512 ${String(digest)} is not the sha512 bun.lock records, ${integrity}`;
  }
  const definition = isObject(statement.predicate) ? statement.predicate.buildDefinition : undefined;
  const buildType = isObject(definition) ? definition.buildType : undefined;
  if (buildType !== WORKFLOW_BUILD_TYPE) {
    return `${label}: its SLSA provenance statement's build type is ${JSON.stringify(buildType)}, not ${WORKFLOW_BUILD_TYPE}`;
  }
  const parameters = isObject(definition) ? definition.externalParameters : undefined;
  const workflow = isObject(parameters) ? parameters.workflow : undefined;
  const repository = isObject(workflow) ? workflow.repository : undefined;
  if (repository !== PLUGINS_REPOSITORY) {
    return `${label}: its SLSA provenance statement names the workflow repository ${JSON.stringify(repository)}, not ${PLUGINS_REPOSITORY}`;
  }
  const workflowPath = isObject(workflow) ? workflow.path : undefined;
  if (workflowPath !== PLUGINS_WORKFLOW) {
    return `${label}: its SLSA provenance statement names the workflow path ${JSON.stringify(workflowPath)}, not ${PLUGINS_WORKFLOW}`;
  }
  return undefined;
}

/**
 * Every refusal of the audit `finished` of the install of `packages`, the listed packages, whose integrities `locked`
 * records, each one sentence; see step 7 of the module's docblock. Its answer is read in the one shape npm 11 and npm
 * 12 write.
 */
export function auditRefusals(
  packages: readonly ListedPackage[],
  locked: readonly LockedPackage[],
  finished: Finished,
): readonly string[] {
  const refusals: string[] = [];
  if (finished.exitCode !== 0) refusals.push(`${PREFIX}: npm audit signatures exited with ${finished.exitCode}`);
  let answer: unknown;
  try {
    answer = JSON.parse(finished.stdout);
  } catch {
    answer = undefined;
  }
  if (!isObject(answer)) {
    return [...refusals, `${PREFIX}: npm audit signatures answered no JSON object: ${excerpt(finished.stdout)}`];
  }
  const keys = Object.keys(answer).sort();
  if (
    keys.join() !== "invalid,missing,verified" ||
    !Array.isArray(answer.invalid) ||
    !Array.isArray(answer.missing) ||
    !Array.isArray(answer.verified)
  ) {
    return [
      ...refusals,
      `${PREFIX}: npm audit signatures answered an object whose keys are not invalid, missing and verified: ${excerpt(answer)}`,
    ];
  }
  const lists = { invalid: answer.invalid, missing: answer.missing, verified: answer.verified };
  const unnamed = Object.entries(lists).flatMap(([list, entries]) =>
    entries
      .filter((entry) => packageOf(entry) === undefined)
      .map(
        (entry) =>
          `${PREFIX}: npm audit signatures answered a ${list} entry with no string name and version: ${excerpt(entry)}`,
      ),
  );
  if (unnamed.length > 0) return [...refusals, ...unnamed];
  for (const entry of lists.invalid as Record<string, unknown>[]) {
    refusals.push(
      `${PREFIX}: ${entry.name}@${entry.version}: npm audit signatures finds it invalid (${String(entry.code)}): ${String(entry.message)}`,
    );
  }
  for (const entry of lists.missing as Record<string, unknown>[]) {
    refusals.push(
      `${PREFIX}: ${entry.name}@${entry.version}: npm audit signatures finds its registry signature missing`,
    );
  }
  const verified = lists.verified as Record<string, unknown>[];
  for (const { name, version } of packages.filter((pkg) => pkg.name.startsWith(PROVIDER_PREFIX))) {
    const lock = locked.find((candidate) => candidate.name === name && candidate.version === version);
    if (lock === undefined) {
      refusals.push(`${PREFIX}: ${name}@${version}: bun.lock locks no package of that name and version`);
      continue;
    }
    const entries = verified.filter((entry) => entry.name === name && entry.version === version);
    if (entries.length !== 1) {
      refusals.push(
        entries.length === 0
          ? `${PREFIX}: ${name}@${version}: npm audit signatures verified no attestation of it`
          : `${PREFIX}: ${name}@${version}: npm audit signatures answered ${entries.length} verified entries of it`,
      );
      continue;
    }
    const why = identityRefusal(entries[0] as Record<string, unknown>, name, version, lock.integrity);
    if (why !== undefined) refusals.push(why);
  }
  return refusals;
}

/** A package `bun.lock` locks: its key, its name and version, and its `sha512-` integrity. */
export interface LockedPackage {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

/** A locked package's resolution as bun writes it for the default registry: a scoped or plain name at a semver. */
const REGISTRY_RESOLUTION = /^((?:@[^@/\s]+\/)?[^@/\s]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
/** A sha512 integrity as bun writes it. */
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** Reads `bun.lock`'s text; see step 2 of the module's docblock. */
export function lockedPackages(
  text: string,
):
  | { readonly ok: true; readonly packages: readonly LockedPackage[] }
  | { readonly ok: false; readonly refusals: readonly string[] } {
  const label = `${PREFIX}: ${BUNDLED_LOCKFILE}`;
  let lock: unknown;
  try {
    lock = Bun.JSONC.parse(text);
  } catch {
    lock = undefined;
  }
  if (!isObject(lock) || !isObject(lock.packages)) {
    return { ok: false, refusals: [`${label}: is not a JSONC object with a packages object`] };
  }
  if (lock.lockfileVersion !== LOCKFILE_VERSION) {
    return {
      ok: false,
      refusals: [
        `${label}: its lockfileVersion is ${JSON.stringify(lock.lockfileVersion)}, not ${LOCKFILE_VERSION}, the version the check reads`,
      ],
    };
  }
  const packages: LockedPackage[] = [];
  const refusals: string[] = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    const resolution = Array.isArray(entry) && typeof entry[0] === "string" ? REGISTRY_RESOLUTION.exec(entry[0]) : null;
    const name = resolution?.[1];
    const version = resolution?.[2];
    if (
      !Array.isArray(entry) ||
      entry.length !== 4 ||
      name === undefined ||
      version === undefined ||
      entry[1] !== "" ||
      !isObject(entry[2]) ||
      typeof entry[3] !== "string" ||
      !SHA512_INTEGRITY.test(entry[3]) ||
      (key !== name && !key.endsWith(`/${name}`))
    ) {
      refusals.push(
        `${label}: ${key} is not locked as a version of the default registry at a sha512 integrity: ${JSON.stringify(entry)}`,
      );
      continue;
    }
    packages.push({ key, name, version, integrity: entry[3] });
  }
  return refusals.length > 0 ? { ok: false, refusals } : { ok: true, packages };
}

/** The default registry's answer for `name@version`: its HTTP status and its body, JSON where it parses. */
export type RegistryRead = (
  name: string,
  version: string,
) => Promise<{ readonly status: number; readonly body: unknown }>;

/** `<DEFAULT_REGISTRY><name>/<version>`, the registry's manifest of one version, a scope's slash written `%2f`. */
export function registryUrl(name: string, version: string): string {
  return `${DEFAULT_REGISTRY}${name.replace("/", "%2f")}/${version}`;
}

/** `GET registryUrl(name, version)`, the registry's manifest of one version. */
export const registryRead: RegistryRead = async (name, version) => {
  const response = await fetch(registryUrl(name, version), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
};

/**
 * Every refusal of the registry's answers for `locked`, each one sentence naming the package; see step 3. A read that
 * fails (a network error, a timeout) is its package's refusal, naming the URL and the error; it is not retried.
 */
export async function registryRefusals(
  locked: readonly LockedPackage[],
  read: RegistryRead,
): Promise<readonly string[]> {
  const answers = await Promise.allSettled(locked.map(({ name, version }) => read(name, version)));
  return locked.flatMap(({ name, version, integrity }, index) => {
    const label = `${PREFIX}: ${name}@${version}`;
    const answer = answers[index] as PromiseSettledResult<{ readonly status: number; readonly body: unknown }>;
    if (answer.status === "rejected") {
      const error = answer.reason instanceof Error ? answer.reason.message : String(answer.reason);
      return [`${label}: reading ${registryUrl(name, version)} failed: ${error}`];
    }
    const { status, body } = answer.value;
    if (status !== 200) return [`${label}: ${DEFAULT_REGISTRY} answered ${status} for it`];
    const served = isObject(body) && isObject(body.dist) ? body.dist.integrity : undefined;
    if (!isObject(body) || body.name !== name || body.version !== version || typeof served !== "string") {
      return [
        `${label}: ${DEFAULT_REGISTRY} answered no manifest of it with a string dist.integrity: ${excerpt(body)}`,
      ];
    }
    if (served !== integrity) {
      return [`${label}: bun.lock records the integrity ${integrity}, and ${DEFAULT_REGISTRY} serves ${served}`];
    }
    return [];
  });
}

/** `count` and `noun`, an `s` added unless `count` is 1. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Every refusal of the counting audit `finished` over an install of `installed` packages; see step 8. Its two count
 * lines are read in the one form npm 11 and npm 12 write (`lib/utils/verify-signatures.js`).
 */
export function countRefusals(installed: number, finished: Finished): readonly string[] {
  const refusals: string[] = [];
  if (finished.exitCode !== 0) {
    refusals.push(`${PREFIX}: npm audit signatures, run to count, exited with ${finished.exitCode}`);
  }
  const lines = finished.stdout.split("\n");
  const read = (pattern: RegExp, what: string): number | undefined => {
    const counts = lines.flatMap((line) => {
      const match = pattern.exec(line);
      return match === null ? [] : [Number(match[1])];
    });
    if (counts.length !== 1) {
      refusals.push(
        counts.length === 0
          ? `${PREFIX}: npm audit signatures wrote no line counting ${what}`
          : `${PREFIX}: npm audit signatures wrote ${counts.length} lines counting ${what}`,
      );
      return undefined;
    }
    return counts[0];
  };
  const audited = read(/^audited (\d+) packages? in \d+s$/, "the audited packages");
  const signed = read(
    /^(\d+) (?:package has a verified registry signature|packages have verified registry signatures)$/,
    "the verified registry signatures",
  );
  if (audited !== undefined && audited !== installed) {
    refusals.push(
      `${PREFIX}: npm audit signatures audited ${counted(audited, "package")}, and the install holds ${installed}`,
    );
  }
  if (signed !== undefined && signed !== installed) {
    refusals.push(
      `${PREFIX}: npm audit signatures verified ${counted(signed, "registry signature")}, and the install holds ${counted(installed, "package")}`,
    );
  }
  return refusals;
}

/** `environment` without any npm config variable, `npm_config_*` in any letter case, and without unset variables. */
export function npmEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(childEnvironment(environment)).filter(([key]) => !/^npm_config_/i.test(key)),
  );
}

/** The packages installed under `nodeModules`, nested `node_modules` included: each directory with a package.json. */
function installedPackageCount(nodeModules: string): number {
  if (!fs.existsSync(nodeModules)) return 0;
  let count = 0;
  const visit = (directory: string): void => {
    if (!fs.existsSync(path.join(directory, "package.json"))) return;
    count += 1;
    count += installedPackageCount(path.join(directory, "node_modules"));
  };
  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const directory = path.join(nodeModules, entry.name);
    if (entry.name.startsWith("@")) {
      for (const scoped of fs.readdirSync(directory, { withFileTypes: true })) {
        if (scoped.isDirectory()) visit(path.join(directory, scoped.name));
      }
    } else {
      visit(directory);
    }
  }
  return count;
}

/** What the check needs. */
export interface ProvenanceOptions {
  /** The repository's real path: its list names the packages. */
  readonly repositoryRoot: string;
  /** An existing directory outside the repository, where the check makes its install directory. */
  readonly temporaryRoot: string;
  /** The caller's environment, handed to the install and to npm. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The install; `bunInstall` but in a test. */
  readonly install: BundledInstall;
  /** npm; `npmRun` but in a test, which answers planted audits. */
  readonly npm: NpmRun;
  /** The default registry's manifests; `registryRead` but in a test, which answers planted ones. */
  readonly registry: RegistryRead;
}

/** Checks the lock against the registry, installs the bundled list and audits it; answers every refusal. */
export async function bundledProvenance(options: ProvenanceOptions): Promise<readonly string[]> {
  const listed = bundledProviderPackages(options.repositoryRoot);
  if (!listed.ok) return [listed.refusal];
  const lockfile = path.join(options.repositoryRoot, ...BUNDLED_LOCKFILE.split("/"));
  if (!fs.existsSync(lockfile)) return [`${PREFIX}: ${lockfile}: the list's lockfile is missing`];
  const lock = lockedPackages(fs.readFileSync(lockfile, "utf8"));
  if (!lock.ok) return lock.refusals;
  const unserved = await registryRefusals(lock.packages, options.registry);
  if (unserved.length > 0) return unserved;
  const work = fs.mkdtempSync(path.join(options.temporaryRoot, "libredb-bundled-provenance-"));
  try {
    const install = path.join(work, "install");
    fs.mkdirSync(install);
    const uninstalled = installBundledList(
      options.repositoryRoot,
      install,
      options.install,
      EVERY_TARGET,
      options.environment,
    );
    if (uninstalled !== undefined) return [`${PREFIX}: ${uninstalled}`];
    const nodeModules = path.join(install, "node_modules");
    const unfit = installedRefusals(nodeModules, listed.packages);
    if (unfit.length > 0) return unfit;
    const installed = installedPackageCount(nodeModules);
    if (installed !== lock.packages.length) {
      return [
        `${PREFIX}: the install holds ${installed} packages, and ${BUNDLED_LOCKFILE} locks ${lock.packages.length}`,
      ];
    }
    const userConfig = path.join(work, "npm-user-config");
    const globalConfig = path.join(work, "npm-global-config");
    fs.writeFileSync(userConfig, "");
    fs.writeFileSync(globalConfig, "");
    const settings = [...NPM_SETTINGS, `--userconfig=${userConfig}`, `--globalconfig=${globalConfig}`];
    const environment = npmEnvironment(options.environment);
    const npm = (args: readonly string[]): Finished => options.npm([...args, ...settings], install, environment);
    const asked = npm(["--version"]);
    if (asked.exitCode !== 0) return [`${PREFIX}: npm --version exited with ${asked.exitCode}`];
    const version = npmOfVersion(asked.stdout);
    if (typeof version === "string") return [version];
    return [
      ...auditRefusals(listed.packages, lock.packages, npm(AUDIT_ARGUMENTS)),
      ...countRefusals(installed, npm(COUNT_ARGUMENTS)),
    ];
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** npm on PATH, its standard error written through, so the log shows npm's own reason beside a refusal. */
export const npmRun: NpmRun = (args, cwd, environment) => {
  const finished = Bun.spawnSync({
    cmd: ["npm", ...args],
    cwd,
    env: childEnvironment(environment),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    timeout: NPM_TIMEOUT_MS,
  });
  return { exitCode: finished.exitCode, stdout: finished.stdout.toString() };
};

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const refusals = await bundledProvenance({
    repositoryRoot: fs.realpathSync.native(path.resolve(import.meta.dir, "..")),
    temporaryRoot: fs.realpathSync.native(os.tmpdir()),
    environment: process.env,
    install: bunInstall,
    npm: npmRun,
    registry: registryRead,
  });
  for (const refusal of refusals) console.error(refusal);
  if (refusals.length === 0)
    console.log(`${PREFIX}: every listed provider package is the plugins repository's release`);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
