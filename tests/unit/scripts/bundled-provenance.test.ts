/**
 * The provenance check of the bundled set (scripts/bundled-provenance.ts, `bun scripts/bundled-provenance.ts`): it
 * installs the bundled list as the bundled step does, runs `npm audit signatures --prefer-online --json
 * --include-attestations` beside the install, and refuses, each by one sentence naming the package, a non-zero audit,
 * every `invalid` and `missing` entry, and every listed provider package without exactly one SLSA provenance statement
 * built by the plugins repository's release workflow over the bytes `bun.lock` locks. A package that is no provider
 * package needs a registry signature alone, as oracledb has no attestation. Every package `bun.lock` locks must come
 * from the default registry at the integrity the registry serves, and the audit's own counts must equal the number of
 * packages installed, so no package goes unaudited.
 *
 * Every audit answer here is planted, in the shapes npm 11 and npm 12 both write (measured on npm 11.19.1 and 12.2.3
 * over the installed set), every registry answer is planted, and every install writes a planted tree, so no case
 * reaches the registry; the real audit is the command's own run in CI's `Engine Smoke - Build Payload` job.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { plantedBundledList } from "../../helpers/planted-bundled-list";
import { installedTree, type PlantedProvider, plantedInstall, writeTree } from "../../helpers/planted-install";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  AUDIT_ARGUMENTS,
  auditRefusals,
  bundledProvenance,
  COUNT_ARGUMENTS,
  countRefusals,
  DEFAULT_REGISTRY,
  type Finished,
  type LockedPackage,
  lockedPackages,
  main,
  NPM_SETTINGS,
  type NpmRun,
  npmEnvironment,
  npmOfVersion,
  PLUGINS_REPOSITORY,
  PLUGINS_WORKFLOW,
  type RegistryRead,
  registryRefusals,
  registryUrl,
} from "../../../scripts/bundled-provenance";
import { BUNDLED_LOCKFILE } from "../../../scripts/bundled-set.mjs";

const PREFIX = "bundled-provenance";
const SLSA = "https://slsa.dev/provenance/v1";
const PUBLISH = "https://github.com/npm/attestation/tree/main/specs/publish/v0.1";
const WORKFLOW_BUILD = "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";

const scratch = scratchDirectory("libredb-bundled-provenance-test-");
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** A new empty directory under the scratch root. */
function fresh(label: string): string {
  counter += 1;
  const directory = path.join(scratch, `${label}-${counter}`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

/** The package URL an attestation's subject names `name@version` by: a scope's `@` written `%40`. */
function purl(name: string, version: string): string {
  return `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;
}

/** What a planted statement states; each member left out takes the plugins repository's release value. */
interface Statement {
  readonly repository?: string;
  readonly path?: string;
  readonly buildType?: string;
  readonly subject?: string;
  readonly statementType?: string;
  /** The subject's `digest.sha512`, hex; the planted lock integrity's where left out. */
  readonly digest?: string;
  /** More subjects after the package's own. */
  readonly moreSubjects?: number;
}

/** The sha512 a planted lock records for `name@version`, as bun writes it: `sha512-` and base64. */
function integrityOf(name: string, version: string): string {
  return `sha512-${createHash("sha512").update(`${name}@${version}`).digest("base64")}`;
}

/** The hex of the sha512 `integrityOf` answers, as an SLSA subject digest states it. */
function hexOf(name: string, version: string): string {
  return createHash("sha512").update(`${name}@${version}`).digest("hex");
}

/** One attestation bundle of `name@version` with the in-toto statement of `predicateType`, encoded as npm answers it. */
function bundle(name: string, version: string, predicateType: string, statement: Statement = {}) {
  const payload = {
    _type: statement.statementType ?? "https://in-toto.io/Statement/v1",
    subject: [
      { name: statement.subject ?? purl(name, version), digest: { sha512: statement.digest ?? hexOf(name, version) } },
      ...Array.from({ length: statement.moreSubjects ?? 0 }, () => ({ name: purl(name, version), digest: {} })),
    ],
    predicateType,
    predicate: {
      buildDefinition: {
        buildType: statement.buildType ?? WORKFLOW_BUILD,
        externalParameters: {
          workflow: {
            ref: "refs/heads/main",
            repository: statement.repository ?? PLUGINS_REPOSITORY,
            path: statement.path ?? PLUGINS_WORKFLOW,
          },
        },
      },
      runDetails: { builder: { id: "https://github.com/actions/runner/github-hosted" } },
    },
  };
  return {
    predicateType,
    bundle: {
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(payload)).toString("base64"),
        payloadType: "application/vnd.in-toto+json",
        signatures: [{ keyid: "", sig: "00" }],
      },
    },
  };
}

/** A `verified` entry of `name@version` whose attestations are `bundles`. */
function verified(name: string, version: string, bundles: readonly unknown[]) {
  return {
    name,
    version,
    location: `node_modules/${name}`,
    registry: "https://registry.npmjs.org/",
    attestations: {
      url: `https://registry.npmjs.org/-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`,
      provenance: { predicateType: SLSA },
    },
    attestationBundles: bundles,
  };
}

/** A provider package's `verified` entry as the plugins repository's release publishes it: publish and SLSA. */
function released(name: string, version: string, statement: Statement = {}) {
  return verified(name, version, [bundle(name, version, PUBLISH), bundle(name, version, SLSA, statement)]);
}

const ETCD = { name: "@libredb/provider-etcd", version: "0.1.1" };
const MYSQL = { name: "@libredb/provider-mysql", version: "0.1.1" };
const LISTED = [ETCD, MYSQL] as const;

/** The lock entry bun writes for `name@version` from the default registry, at its planted integrity. */
function locked(name: string, version: string): LockedPackage {
  return { key: name, name, version, integrity: integrityOf(name, version) };
}
const LOCKED = [locked(ETCD.name, ETCD.version), locked(MYSQL.name, MYSQL.version)];

/** A `bun.lock` text whose `packages` are `entries`, by key, written as bun writes it, trailing commas included. */
function lockText(entries: Readonly<Record<string, unknown>>, lockfileVersion: unknown = 2): string {
  const lines = Object.entries(entries).map(([key, entry]) => `    ${JSON.stringify(key)}: ${JSON.stringify(entry)},`);
  return `{\n  "lockfileVersion": ${JSON.stringify(lockfileVersion)},\n  "configVersion": 1,\n  "workspaces": {\n    "": {},\n  },\n  "packages": {\n${lines.join("\n\n")}\n  }\n}\n`;
}

/** The lock entries of `packages` in bun's default-registry form. */
function registryEntries(packages: readonly { name: string; version: string }[]): Record<string, unknown> {
  return Object.fromEntries(
    packages.map(({ name, version }) => [name, [`${name}@${version}`, "", {}, integrityOf(name, version)]]),
  );
}

/** A registry that serves each package at its planted integrity, but `served`'s answers, by `name@version`. */
function registry(served: Readonly<Record<string, { status: number; body: unknown }>> = {}): RegistryRead {
  return async (name, version) =>
    served[`${name}@${version}`] ?? {
      status: 200,
      body: { name, version, dist: { integrity: integrityOf(name, version), tarball: "https://x.test/t.tgz" } },
    };
}

/** The human audit's answer counting `audited` packages and `signed` registry signatures, as npm 11 and 12 write it. */
function counted(audited: number, signed: number = audited): Finished {
  const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);
  const noun = (count: number) => `package${count === 1 ? "" : "s"}`;
  return {
    exitCode: 0,
    stdout: `audited ${audited} ${noun(audited)} in 1s\n\n${signed} ${plural(signed, "package has a verified registry signature", "packages have verified registry signatures")}\n\n${signed} packages have verified attestations\n(use --json --include-attestations to view attestation details)\n`,
  };
}

/** An audit that exited `exitCode` answering the object `answer`, as npm writes it. */
function audit(answer: unknown, exitCode: number | null = 0): Finished {
  return { exitCode, stdout: `${JSON.stringify(answer, null, 2)}\n` };
}

/** The audit of the listed set as the registry answers it: both providers released, no invalid or missing entry. */
function clean(...extra: unknown[]) {
  return {
    invalid: [],
    missing: [],
    verified: [released(ETCD.name, ETCD.version), released(MYSQL.name, MYSQL.version), ...extra],
  };
}

describe("npmOfVersion", () => {
  test("reads npm 11 and npm 12, whose audit answers were measured", () => {
    expect(npmOfVersion("11.19.1\n")).toEqual({ version: "11.19.1", major: 11 });
    expect(npmOfVersion("12.2.3")).toEqual({ version: "12.2.3", major: 12 });
  });

  test("refuses any other major by name, and an answer that is no version", () => {
    expect(npmOfVersion("10.9.2")).toBe(
      `${PREFIX}: npm 10.9.2 is not a version the check reads; it reads the answers of npm 11 and npm 12`,
    );
    expect(npmOfVersion("13.0.0")).toBe(
      `${PREFIX}: npm 13.0.0 is not a version the check reads; it reads the answers of npm 11 and npm 12`,
    );
    expect(npmOfVersion("not a version")).toBe(`${PREFIX}: npm --version answered "not a version"`);
  });
});

describe("auditRefusals", () => {
  test("passes the listed providers released by the plugins repository's release workflow", () => {
    expect(auditRefusals(LISTED, LOCKED, audit(clean()))).toEqual([]);
  });

  test("passes a package that is no provider package and has no attestation, as oracledb", () => {
    // oracledb carries a registry signature and no attestation, so npm writes no entry of it: no invalid, no missing
    // and no verified one. An attested package that is no provider package is read by its signature alone too.
    const oracledb = verified("oracledb", "6.10.0", [bundle("oracledb", "6.10.0", PUBLISH)]);
    expect(auditRefusals(LISTED, LOCKED, audit(clean()))).toEqual([]);
    expect(auditRefusals(LISTED, LOCKED, audit(clean(oracledb)))).toEqual([]);
  });

  test("passes a package that is no provider package and is attested by another repository, as db2-node", () => {
    const db2 = verified("db2-node", "1.0.0", [bundle("db2-node", "1.0.0", SLSA, { repository: "https://x.test/y" })]);
    expect(auditRefusals(LISTED, LOCKED, audit(clean(db2)))).toEqual([]);
  });

  test("refuses a provider statement from another repository, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, ETCD.version, { repository: "https://github.com/someone/fork" });
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement names the workflow repository "https://github.com/someone/fork", not ${PLUGINS_REPOSITORY}`,
    ]);
  });

  test("refuses a provider statement from another workflow path, by name", () => {
    const answer = clean();
    answer.verified[1] = released(MYSQL.name, MYSQL.version, { path: ".github/workflows/other.yml" });
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-mysql@0.1.1: its SLSA provenance statement names the workflow path ".github/workflows/other.yml", not ${PLUGINS_WORKFLOW}`,
    ]);
  });

  test("refuses a provider package with no attestation, by name", () => {
    const answer = clean();
    answer.verified.splice(0, 1);
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures verified no attestation of it`,
    ]);
  });

  test("refuses a provider package attested at another version only, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, "0.1.0");
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures verified no attestation of it`,
    ]);
  });

  test("refuses a provider package whose attestations hold no SLSA statement, or two, by name", () => {
    const none = clean();
    none.verified[0] = verified(ETCD.name, ETCD.version, [bundle(ETCD.name, ETCD.version, PUBLISH)]);
    expect(auditRefusals(LISTED, LOCKED, audit(none))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its attestations hold no SLSA provenance statement`,
    ]);
    const two = clean();
    two.verified[0] = verified(ETCD.name, ETCD.version, [
      bundle(ETCD.name, ETCD.version, SLSA),
      bundle(ETCD.name, ETCD.version, SLSA),
    ]);
    expect(auditRefusals(LISTED, LOCKED, audit(two))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its attestations hold 2 SLSA provenance statements`,
    ]);
  });

  test("refuses a statement of another subject, another statement type or another build type, by name", () => {
    const subject = clean();
    subject.verified[0] = released(ETCD.name, ETCD.version, { subject: purl("@libredb/provider-other", "0.1.1") });
    expect(auditRefusals(LISTED, LOCKED, audit(subject))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${purl(ETCD.name, ETCD.version)}`,
    ]);
    const statementType = clean();
    statementType.verified[0] = released(ETCD.name, ETCD.version, {
      statementType: "https://in-toto.io/Statement/v0.1",
    });
    expect(auditRefusals(LISTED, LOCKED, audit(statementType))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${purl(ETCD.name, ETCD.version)}`,
    ]);
    const buildType = clean();
    buildType.verified[0] = released(ETCD.name, ETCD.version, { buildType: "https://example.test/build" });
    expect(auditRefusals(LISTED, LOCKED, audit(buildType))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement's build type is "https://example.test/build", not ${WORKFLOW_BUILD}`,
    ]);
  });

  test("refuses a statement whose payload is not base64 JSON, by name", () => {
    const answer = clean();
    const entry = released(ETCD.name, ETCD.version);
    (entry.attestationBundles[1] as ReturnType<typeof bundle>).bundle.dsseEnvelope.payload = "not json";
    answer.verified[0] = entry;
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement's payload is not base64 of a JSON object`,
    ]);
  });

  test("refuses a provider statement whose subject digest is not the sha512 bun.lock records, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, ETCD.version, { digest: hexOf("tampered", "0.0.0") });
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement's subject digest sha512 ${hexOf("tampered", "0.0.0")} is not the sha512 bun.lock records, ${integrityOf(ETCD.name, ETCD.version)}`,
    ]);
    expect(auditRefusals(LISTED, [LOCKED[1] as LockedPackage], audit(clean()))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: bun.lock locks no package of that name and version`,
    ]);
  });

  test("refuses two verified entries of a provider package, by name", () => {
    const answer = clean(released(ETCD.name, ETCD.version));
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures answered 2 verified entries of it`,
    ]);
  });

  test("refuses a provider entry with no attestationBundles list, or a statement outside a DSSE envelope of in-toto, by name", () => {
    const list = clean();
    list.verified[0] = { ...released(ETCD.name, ETCD.version), attestationBundles: "none" as unknown as [] };
    expect(auditRefusals(LISTED, LOCKED, audit(list))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its verified entry holds no attestationBundles list`,
    ]);
    const envelope = clean();
    const entry = released(ETCD.name, ETCD.version);
    (entry.attestationBundles[1] as ReturnType<typeof bundle>).bundle.dsseEnvelope.payloadType = "application/json";
    envelope.verified[0] = entry;
    expect(auditRefusals(LISTED, LOCKED, audit(envelope))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not a DSSE envelope of application/vnd.in-toto+json`,
    ]);
  });

  test("refuses a provider statement of more than one subject, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, ETCD.version, { moreSubjects: 1 });
    expect(auditRefusals(LISTED, LOCKED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${purl(ETCD.name, ETCD.version)}`,
    ]);
  });

  test("refuses every invalid and every missing entry by name", () => {
    const answer = {
      ...clean(),
      invalid: [
        {
          code: "EINTEGRITYSIGNATURE",
          message: "@libredb/provider-etcd@0.1.1 has an invalid registry signature",
          name: ETCD.name,
          version: ETCD.version,
          location: `node_modules/${ETCD.name}`,
        },
      ],
      missing: [{ name: "oracledb", version: "6.10.0", location: "node_modules/oracledb" }],
    };
    expect(auditRefusals(LISTED, LOCKED, audit(answer, 1))).toEqual([
      `${PREFIX}: npm audit signatures exited with 1`,
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures finds it invalid (EINTEGRITYSIGNATURE): @libredb/provider-etcd@0.1.1 has an invalid registry signature`,
      `${PREFIX}: oracledb@6.10.0: npm audit signatures finds its registry signature missing`,
    ]);
  });

  test("refuses a non-zero audit exit even when its answer holds no entry to refuse", () => {
    expect(auditRefusals(LISTED, LOCKED, audit(clean(), 1))).toEqual([`${PREFIX}: npm audit signatures exited with 1`]);
    expect(auditRefusals(LISTED, LOCKED, audit(clean(), null))).toEqual([
      `${PREFIX}: npm audit signatures exited with null`,
    ]);
  });

  test("refuses an answer of any other shape by name", () => {
    expect(auditRefusals(LISTED, LOCKED, { exitCode: 0, stdout: "audited 45 packages" })).toEqual([
      `${PREFIX}: npm audit signatures answered no JSON object: audited 45 packages`,
    ]);
    expect(auditRefusals(LISTED, LOCKED, audit({ invalid: [], missing: [] }))).toEqual([
      `${PREFIX}: npm audit signatures answered an object whose keys are not invalid, missing and verified: {"invalid":[],"missing":[]}`,
    ]);
    expect(auditRefusals(LISTED, LOCKED, audit({ ...clean(), missing: [{ location: "node_modules/x" }] }))).toEqual([
      `${PREFIX}: npm audit signatures answered a missing entry with no string name and version: {"location":"node_modules/x"}`,
    ]);
    const error = { error: { code: "ETARGET", summary: "No matching version" } };
    expect(auditRefusals(LISTED, LOCKED, audit(error, 1))).toEqual([
      `${PREFIX}: npm audit signatures exited with 1`,
      `${PREFIX}: npm audit signatures answered an object whose keys are not invalid, missing and verified: {"error":{"code":"ETARGET","summary":"No matching version"}}`,
    ]);
  });
});

describe("lockedPackages", () => {
  test("reads every package bun.lock locks from the default registry, nested keys included", () => {
    const text = lockText({
      ...registryEntries(LISTED),
      "@libredb/provider-etcd/left-pad": ["left-pad@1.3.0", "", {}, integrityOf("left-pad", "1.3.0")],
    });
    expect(lockedPackages(text)).toEqual({
      ok: true,
      packages: [...LOCKED, { ...locked("left-pad", "1.3.0"), key: "@libredb/provider-etcd/left-pad" }],
    });
  });

  test("refuses, by its key, a package locked from a URL, a path, git, an alias or a registry of its own", () => {
    // Each entry in the form bun 1.4.4 writes it (measured): a tarball URL or a path in the resolution with no registry
    // element, git with its commit, and an alias whose key is not the package's name.
    const text = lockText({
      ...registryEntries(LISTED),
      "is-odd": ["is-odd@https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz", {}, integrityOf("is-odd", "3.0.1")],
      "is-number": ["is-number@../is-number-7.0.0.tgz", {}, integrityOf("is-number", "7.0.0")],
      "is-even": ["is-even@github:jonschlinkert/is-even#0990c36", {}, "is-even-0990c36", integrityOf("is-even", "1")],
      "kind-of": ["left-pad@1.3.0", "", {}, integrityOf("left-pad", "1.3.0")],
      "left-pad": ["left-pad@1.3.0", "https://registry.example.test/", {}, integrityOf("left-pad", "1.3.0")],
      "is-buffer": ["is-buffer@1.1.6", "", {}, "sha1-abc"],
    });
    const why = "is not locked as a version of the default registry at a sha512 integrity";
    expect(lockedPackages(text)).toEqual({
      ok: false,
      refusals: [
        `${PREFIX}: ${BUNDLED_LOCKFILE}: is-odd ${why}: ["is-odd@https://registry.npmjs.org/is-odd/-/is-odd-3.0.1.tgz",{},"${integrityOf("is-odd", "3.0.1")}"]`,
        `${PREFIX}: ${BUNDLED_LOCKFILE}: is-number ${why}: ["is-number@../is-number-7.0.0.tgz",{},"${integrityOf("is-number", "7.0.0")}"]`,
        `${PREFIX}: ${BUNDLED_LOCKFILE}: is-even ${why}: ["is-even@github:jonschlinkert/is-even#0990c36",{},"is-even-0990c36","${integrityOf("is-even", "1")}"]`,
        `${PREFIX}: ${BUNDLED_LOCKFILE}: kind-of ${why}: ["left-pad@1.3.0","",{},"${integrityOf("left-pad", "1.3.0")}"]`,
        `${PREFIX}: ${BUNDLED_LOCKFILE}: left-pad ${why}: ["left-pad@1.3.0","https://registry.example.test/",{},"${integrityOf("left-pad", "1.3.0")}"]`,
        `${PREFIX}: ${BUNDLED_LOCKFILE}: is-buffer ${why}: ["is-buffer@1.1.6","",{},"sha1-abc"]`,
      ],
    });
  });

  test("refuses a lockfile of another version or shape by name", () => {
    expect(lockedPackages(lockText(registryEntries(LISTED), 1))).toEqual({
      ok: false,
      refusals: [`${PREFIX}: ${BUNDLED_LOCKFILE}: its lockfileVersion is 1, not 2, the version the check reads`],
    });
    expect(lockedPackages("not a lockfile")).toEqual({
      ok: false,
      refusals: [`${PREFIX}: ${BUNDLED_LOCKFILE}: is not a JSONC object with a packages object`],
    });
  });
});

describe("registryRefusals", () => {
  test("passes every package the default registry serves at the integrity bun.lock records", async () => {
    const asked: string[] = [];
    const read: RegistryRead = async (name, version) => {
      asked.push(`${name}@${version}`);
      return registry()(name, version);
    };
    expect(await registryRefusals(LOCKED, read)).toEqual([]);
    expect(asked).toEqual(["@libredb/provider-etcd@0.1.1", "@libredb/provider-mysql@0.1.1"]);
  });

  test("refuses, by name, a lock integrity the registry does not serve, a status other than 200 and another answer", async () => {
    const tampered = `sha512-${createHash("sha512").update("tampered").digest("base64")}`;
    const read = registry({
      "@libredb/provider-etcd@0.1.1": {
        status: 200,
        body: { name: ETCD.name, version: ETCD.version, dist: { integrity: tampered } },
      },
      "@libredb/provider-mysql@0.1.1": { status: 404, body: { error: "Not found" } },
      "left-pad@1.3.0": { status: 200, body: { name: "left-pad", version: "1.3.0" } },
    });
    expect(await registryRefusals([...LOCKED, locked("left-pad", "1.3.0")], read)).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: bun.lock records the integrity ${integrityOf(ETCD.name, ETCD.version)}, and ${DEFAULT_REGISTRY} serves ${tampered}`,
      `${PREFIX}: @libredb/provider-mysql@0.1.1: ${DEFAULT_REGISTRY} answered 404 for it`,
      `${PREFIX}: left-pad@1.3.0: ${DEFAULT_REGISTRY} answered no manifest of it with a string dist.integrity: {"name":"left-pad","version":"1.3.0"}`,
    ]);
  });
  test("refuses, by name, URL and error, a read that fails, and still reads every other package", async () => {
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    const read: RegistryRead = async (name, version) => {
      if (name === ETCD.name) throw reset;
      return registry()(name, version);
    };
    expect(await registryRefusals(LOCKED, read)).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: reading ${DEFAULT_REGISTRY}@libredb%2fprovider-etcd/0.1.1 failed: read ECONNRESET`,
    ]);
    expect(registryUrl("left-pad", "1.3.0")).toBe(`${DEFAULT_REGISTRY}left-pad/1.3.0`);
  });
});

describe("countRefusals", () => {
  test("passes an audit that audited and verified the signature of every installed package", () => {
    expect(countRefusals(52, counted(52))).toEqual([]);
    expect(countRefusals(1, counted(1))).toEqual([]);
  });

  test("refuses, by name, a count other than the installed packages', an absent count line and a non-zero exit", () => {
    expect(countRefusals(52, counted(42))).toEqual([
      `${PREFIX}: npm audit signatures audited 42 packages, and the install holds 52`,
      `${PREFIX}: npm audit signatures verified 42 registry signatures, and the install holds 52 packages`,
    ]);
    expect(countRefusals(52, counted(52, 51))).toEqual([
      `${PREFIX}: npm audit signatures verified 51 registry signatures, and the install holds 52 packages`,
    ]);
    expect(countRefusals(52, { exitCode: 0, stdout: "audited 52 packages in 1s\n" })).toEqual([
      `${PREFIX}: npm audit signatures wrote no line counting the verified registry signatures`,
    ]);
    expect(countRefusals(52, { exitCode: 1, stdout: "" })).toEqual([
      `${PREFIX}: npm audit signatures, run to count, exited with 1`,
      `${PREFIX}: npm audit signatures wrote no line counting the audited packages`,
      `${PREFIX}: npm audit signatures wrote no line counting the verified registry signatures`,
    ]);
  });
});

describe("npmEnvironment", () => {
  test("removes every npm config variable, in any letter case, and keeps the rest", () => {
    expect(
      npmEnvironment({
        PATH: "/bin",
        HOME: "/home/x",
        NPM_CONFIG_OMIT: "optional",
        npm_config_registry: "https://x.test/",
        Npm_Config_Userconfig: "/x",
        EDITOR: undefined,
      }),
    ).toEqual({ PATH: "/bin", HOME: "/home/x" });
  });
});

describe("bundledProvenance", () => {
  const providers: PlantedProvider[] = [
    { name: ETCD.name, engine: "acmeetcd", version: ETCD.version },
    { name: MYSQL.name, engine: "acmemysql", version: MYSQL.version },
  ];

  /** A planted root whose list names the two providers, locked from the default registry. */
  function root(): string {
    const planted = fresh("root");
    writeTree(planted, { ...plantedBundledList(LISTED), [BUNDLED_LOCKFILE]: lockText(registryEntries(LISTED)) });
    return planted;
  }

  interface Call {
    readonly args: readonly string[];
    readonly cwd: string;
    readonly environment: Readonly<Record<string, string | undefined>>;
  }

  /** An npm that answers `version`, the JSON audit `answer` and the counting audit `count`, recording each call. */
  function npm(version: string, answer: Finished, calls: Call[] = [], count: Finished = counted(2)): NpmRun {
    return (args, cwd, environment) => {
      calls.push({ args, cwd, environment });
      if (args[0] === "--version") return { exitCode: 0, stdout: `${version}\n` };
      expect(fs.existsSync(path.join(cwd, "node_modules", ...ETCD.name.split("/"), "package.json"))).toBe(true);
      expect(fs.existsSync(path.join(cwd, "package.json"))).toBe(true);
      return args.includes("--json") ? answer : count;
    };
  }

  /** The options of a run over the planted root with the planted tree of both providers. */
  function options(run: NpmRun, read: RegistryRead = registry(), temporaryRoot = fresh("temporary")) {
    return {
      repositoryRoot: root(),
      temporaryRoot,
      environment: { ...process.env, NPM_CONFIG_OMIT: "optional", npm_config_userconfig: "/x" },
      install: plantedInstall(installedTree(...providers)),
      npm: run,
      registry: read,
    };
  }

  test("installs every target's packages, audits and counts beside the install with no caller npm config, and removes it", async () => {
    const installs: (readonly string[])[] = [];
    const calls: Call[] = [];
    const temporaryRoot = fresh("temporary");
    const refusals = await bundledProvenance({
      ...options(npm("11.21.3", audit(clean()), calls), registry(), temporaryRoot),
      install: plantedInstall(installedTree(...providers), installs),
    });
    expect(refusals).toEqual([]);
    expect(installs).toEqual([["--os=*", "--cpu=*", "--libc=*"]]);
    const settings = calls[1]?.args.slice(AUDIT_ARGUMENTS.length) ?? [];
    expect(calls.map(({ args }) => args)).toEqual([
      ["--version", ...settings],
      [...AUDIT_ARGUMENTS, ...settings],
      [...COUNT_ARGUMENTS, ...settings],
    ]);
    expect(settings.slice(0, NPM_SETTINGS.length)).toEqual([...NPM_SETTINGS]);
    expect(NPM_SETTINGS).toEqual([`--registry=${DEFAULT_REGISTRY}`, "--include=optional"]);
    const files = settings.slice(NPM_SETTINGS.length);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/^--userconfig=/);
    expect(files[1]).toMatch(/^--globalconfig=/);
    for (const call of calls) {
      expect(Object.keys(call.environment).filter((key) => /^npm_config_/i.test(key))).toEqual([]);
    }
    expect(fs.readdirSync(temporaryRoot)).toEqual([]);
  });

  test("hands npm empty user and global config files", async () => {
    const contents: string[] = [];
    const run: NpmRun = (args, cwd, environment) => {
      for (const arg of args.filter((candidate) => /^--(user|global)config=/.test(candidate))) {
        contents.push(fs.readFileSync(arg.slice(arg.indexOf("=") + 1), "utf8"));
      }
      return npm("12.2.3", audit(clean()))(args, cwd, environment);
    };
    expect(await bundledProvenance(options(run))).toEqual([]);
    expect(contents.length).toBeGreaterThan(0);
    expect(contents.every((content) => content === "")).toBe(true);
  });

  test("refuses the planted foreign identity the audit answers, and an npm of an unread major, by name", async () => {
    const foreign = clean();
    foreign.verified[0] = released(ETCD.name, ETCD.version, { repository: "https://github.com/someone/fork" });
    expect(await bundledProvenance(options(npm("12.2.3", audit(foreign))))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement names the workflow repository "https://github.com/someone/fork", not ${PLUGINS_REPOSITORY}`,
    ]);
    expect(await bundledProvenance(options(npm("10.9.2", audit(clean()))))).toEqual([
      `${PREFIX}: npm 10.9.2 is not a version the check reads; it reads the answers of npm 11 and npm 12`,
    ]);
  });

  test("refuses an audit that skipped installed packages, by its counts", async () => {
    expect(await bundledProvenance(options(npm("11.21.3", audit(clean()), [], counted(1))))).toEqual([
      `${PREFIX}: npm audit signatures audited 1 package, and the install holds 2`,
      `${PREFIX}: npm audit signatures verified 1 registry signature, and the install holds 2 packages`,
    ]);
  });

  test("refuses a lock integrity the registry does not serve, and runs no audit", async () => {
    const calls: Call[] = [];
    const tampered = `sha512-${createHash("sha512").update("tampered").digest("base64")}`;
    const read = registry({
      "@libredb/provider-mysql@0.1.1": {
        status: 200,
        body: { name: MYSQL.name, version: MYSQL.version, dist: { integrity: tampered } },
      },
    });
    expect(await bundledProvenance(options(npm("11.21.3", audit(clean()), calls), read))).toEqual([
      `${PREFIX}: @libredb/provider-mysql@0.1.1: bun.lock records the integrity ${integrityOf(MYSQL.name, MYSQL.version)}, and ${DEFAULT_REGISTRY} serves ${tampered}`,
    ]);
    expect(calls).toEqual([]);
  });

  test("refuses a failed install and an installed tree the bundled step refuses, and runs no audit", async () => {
    const calls: Call[] = [];
    const failed = await bundledProvenance({
      ...options(npm("11.21.3", audit(clean()), calls)),
      install: plantedInstall({}, [], 1),
    });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      new RegExp(`^${PREFIX}: .+: the frozen install of distribution/bundled/bun\\.lock exited with 1`),
    );
    const partial = await bundledProvenance({
      ...options(npm("11.21.3", audit(clean()), calls)),
      install: plantedInstall(installedTree(providers[0] as PlantedProvider)),
    });
    expect(partial).toHaveLength(1);
    expect(partial[0]).toContain(MYSQL.name);
    expect(calls).toEqual([]);
  });

  test("refuses an install whose package count is not the lock's, a nested package counted", async () => {
    const nested = "node_modules/@libredb/provider-etcd/node_modules/left-pad/package.json";
    const extra = { ...installedTree(...providers), [nested]: '{"name":"left-pad","version":"1.3.0"}' };
    const calls: Call[] = [];
    const refusals = await bundledProvenance({
      ...options(npm("11.21.3", audit(clean()), calls)),
      install: plantedInstall(extra),
    });
    expect(refusals).toEqual([`${PREFIX}: the install holds 3 packages, and ${BUNDLED_LOCKFILE} locks 2`]);
    expect(calls).toEqual([]);
  });
});

describe("CI", () => {
  test("the required Engine Smoke - Build Payload job runs the check before it builds the payload", () => {
    const ci = parse(
      fs.readFileSync(path.resolve(import.meta.dir, "..", "..", "..", ".github", "workflows", "ci.yml"), "utf8"),
    ) as { jobs: Record<string, { name: string; if?: string; steps: { name?: string; run?: string }[] }> };
    const job = Object.values(ci.jobs).find((candidate) => candidate.name === "Engine Smoke - Build Payload");
    expect(job?.if).toBeUndefined();
    const runs = (job?.steps ?? []).map((step) => step.run?.trim());
    const check = runs.indexOf("bun scripts/bundled-provenance.ts");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(runs.indexOf("bash scripts/build-standalone-payload.sh dist-payload"));
  });
});

describe("main", () => {
  test("refuses any argument with the usage and exit 2", async () => {
    const errors: string[] = [];
    const error = spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
    try {
      expect(await main(["--out", "/x"])).toBe(2);
    } finally {
      error.mockRestore();
    }
    expect(errors).toEqual(["Usage: bun scripts/bundled-provenance.ts"]);
  });
});
