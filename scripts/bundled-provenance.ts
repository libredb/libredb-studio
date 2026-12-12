#!/usr/bin/env bun
/**
 * The provenance check of Studio's bundled set: whether the packages the bundled list installs
 * (`distribution/bundled/package.json`, scripts/bundled-set.mjs) carry the registry's signatures, and whether each
 * provider package was built by the plugins repository's release workflow. CI's `Engine Smoke - Build Payload` job runs
 * it; it needs the network and the npm registry, and it ships nothing.
 *
 * `bundledProvenance(options)`:
 * 1. reads the list (`bundledList`); a refused list is its one sentence;
 * 2. installs it into a new directory under `options.temporaryRoot` with the bundled step's own install
 *    (`installBundledList` in scripts/bundled-providers.ts) for every target, `--os=* --cpu=* --libc=*`, so the audit
 *    covers every native package any channel ships, and checks the installed tree with the step's own
 *    `installedRefusals`; the directory is removed when the check ends, whatever it answers;
 * 3. asks `npm --version` and reads the audit by its major: npm 11 and npm 12 write the same answer (measured on
 *    11.19.1 and 12.2.3, whose `lib/utils/verify-signatures.js` are byte-equal), and any other major is refused by
 *    name, since its answer's shape is unknown;
 * 4. runs `npm audit signatures --prefer-online --json --include-attestations` beside the install, the list being its
 *    `package.json` (`--prefer-online`, since a cached packument minutes older than a release fails the audit), and
 *    refuses (`auditRefusals`), each by one sentence: a non-zero exit; an answer that is not an object of exactly the
 *    arrays `invalid`, `missing` and `verified`; every `invalid` entry (a registry signature or an attestation that
 *    does not verify) and every `missing` entry (no registry signature where the registry serves signing keys), by its
 *    package; and every listed provider package that has no `verified` entry at its listed version, or whose entry
 *    does not hold exactly one SLSA provenance statement (`predicateType` `https://slsa.dev/provenance/v1`) that is an
 *    in-toto v1 statement whose subject is the package's `pkg:npm/` URL, whose build type is GitHub Actions' workflow
 *    build type, and whose `predicate.buildDefinition.externalParameters.workflow` names `repository`
 *    `PLUGINS_REPOSITORY` and `path` `PLUGINS_WORKFLOW`.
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
import type { ListedPackage } from "./bundled-set.mjs";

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
function identityRefusal(entry: Record<string, unknown>, name: string, version: string): string | undefined {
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
 * Every refusal of the audit `finished` of the install of `packages`, the listed packages, each one sentence; see step
 * 4 of the module's docblock. Its answer is read in the one shape npm 11 and npm 12 write.
 */
export function auditRefusals(packages: readonly ListedPackage[], finished: Finished): readonly string[] {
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
    const entries = verified.filter((entry) => entry.name === name && entry.version === version);
    if (entries.length !== 1) {
      refusals.push(
        entries.length === 0
          ? `${PREFIX}: ${name}@${version}: npm audit signatures verified no attestation of it`
          : `${PREFIX}: ${name}@${version}: npm audit signatures answered ${entries.length} verified entries of it`,
      );
      continue;
    }
    const why = identityRefusal(entries[0] as Record<string, unknown>, name, version);
    if (why !== undefined) refusals.push(why);
  }
  return refusals;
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
}

/** Installs the bundled list and audits it; answers every refusal. See the module's docblock. */
export function bundledProvenance(options: ProvenanceOptions): readonly string[] {
  const listed = bundledProviderPackages(options.repositoryRoot);
  if (!listed.ok) return [listed.refusal];
  const install = fs.mkdtempSync(path.join(options.temporaryRoot, "libredb-bundled-provenance-"));
  try {
    const uninstalled = installBundledList(
      options.repositoryRoot,
      install,
      options.install,
      EVERY_TARGET,
      options.environment,
    );
    if (uninstalled !== undefined) return [`${PREFIX}: ${uninstalled}`];
    const unfit = installedRefusals(path.join(install, "node_modules"), listed.packages);
    if (unfit.length > 0) return unfit;
    const asked = options.npm(["--version"], install, options.environment);
    if (asked.exitCode !== 0) return [`${PREFIX}: npm --version exited with ${asked.exitCode}`];
    const npm = npmOfVersion(asked.stdout);
    if (typeof npm === "string") return [npm];
    return auditRefusals(listed.packages, options.npm(AUDIT_ARGUMENTS, install, options.environment));
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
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

export function main(argv: readonly string[]): number {
  if (argv.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const refusals = bundledProvenance({
    repositoryRoot: fs.realpathSync.native(path.resolve(import.meta.dir, "..")),
    temporaryRoot: fs.realpathSync.native(os.tmpdir()),
    environment: process.env,
    install: bunInstall,
    npm: npmRun,
  });
  for (const refusal of refusals) console.error(refusal);
  if (refusals.length === 0)
    console.log(`${PREFIX}: every listed provider package is the plugins repository's release`);
  return refusals.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
