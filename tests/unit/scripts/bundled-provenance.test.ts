/**
 * The provenance check of the bundled set (scripts/bundled-provenance.ts, `bun scripts/bundled-provenance.ts`): it
 * installs the bundled list as the bundled step does, runs `npm audit signatures --prefer-online --json
 * --include-attestations` beside the install, and refuses, each by one sentence naming the package, a non-zero audit,
 * every `invalid` and `missing` entry, and every listed provider package without exactly one SLSA provenance statement
 * built by the plugins repository's release workflow. A package that is no provider package needs a registry signature
 * alone, as oracledb has no attestation.
 *
 * Every audit answer here is planted, in the shape npm 11 and npm 12 both write (measured on npm 11.19.1 and 12.2.3
 * over the installed set), and every install writes a planted tree, so no case reaches the registry; the real audit is
 * the command's own run in CI's `Engine Smoke - Build Payload` job.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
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
  type Finished,
  main,
  type NpmRun,
  npmOfVersion,
  PLUGINS_REPOSITORY,
  PLUGINS_WORKFLOW,
} from "../../../scripts/bundled-provenance";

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
}

/** One attestation bundle of `name@version` with the in-toto statement of `predicateType`, encoded as npm answers it. */
function bundle(name: string, version: string, predicateType: string, statement: Statement = {}) {
  const payload = {
    _type: statement.statementType ?? "https://in-toto.io/Statement/v1",
    subject: [{ name: statement.subject ?? purl(name, version), digest: { sha512: "00" } }],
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
    expect(auditRefusals(LISTED, audit(clean()))).toEqual([]);
  });

  test("passes a package that is no provider package and has no attestation, as oracledb", () => {
    // oracledb carries a registry signature and no attestation, so npm writes no entry of it: no invalid, no missing
    // and no verified one. An attested package that is no provider package is read by its signature alone too.
    const oracledb = verified("oracledb", "6.10.0", [bundle("oracledb", "6.10.0", PUBLISH)]);
    expect(auditRefusals(LISTED, audit(clean()))).toEqual([]);
    expect(auditRefusals(LISTED, audit(clean(oracledb)))).toEqual([]);
  });

  test("passes a package that is no provider package and is attested by another repository, as db2-node", () => {
    const db2 = verified("db2-node", "1.0.0", [bundle("db2-node", "1.0.0", SLSA, { repository: "https://x.test/y" })]);
    expect(auditRefusals(LISTED, audit(clean(db2)))).toEqual([]);
  });

  test("refuses a provider statement from another repository, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, ETCD.version, { repository: "https://github.com/someone/fork" });
    expect(auditRefusals(LISTED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement names the workflow repository "https://github.com/someone/fork", not ${PLUGINS_REPOSITORY}`,
    ]);
  });

  test("refuses a provider statement from another workflow path, by name", () => {
    const answer = clean();
    answer.verified[1] = released(MYSQL.name, MYSQL.version, { path: ".github/workflows/other.yml" });
    expect(auditRefusals(LISTED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-mysql@0.1.1: its SLSA provenance statement names the workflow path ".github/workflows/other.yml", not ${PLUGINS_WORKFLOW}`,
    ]);
  });

  test("refuses a provider package with no attestation, by name", () => {
    const answer = clean();
    answer.verified.splice(0, 1);
    expect(auditRefusals(LISTED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures verified no attestation of it`,
    ]);
  });

  test("refuses a provider package attested at another version only, by name", () => {
    const answer = clean();
    answer.verified[0] = released(ETCD.name, "0.1.0");
    expect(auditRefusals(LISTED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures verified no attestation of it`,
    ]);
  });

  test("refuses a provider package whose attestations hold no SLSA statement, or two, by name", () => {
    const none = clean();
    none.verified[0] = verified(ETCD.name, ETCD.version, [bundle(ETCD.name, ETCD.version, PUBLISH)]);
    expect(auditRefusals(LISTED, audit(none))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its attestations hold no SLSA provenance statement`,
    ]);
    const two = clean();
    two.verified[0] = verified(ETCD.name, ETCD.version, [
      bundle(ETCD.name, ETCD.version, SLSA),
      bundle(ETCD.name, ETCD.version, SLSA),
    ]);
    expect(auditRefusals(LISTED, audit(two))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its attestations hold 2 SLSA provenance statements`,
    ]);
  });

  test("refuses a statement of another subject, another statement type or another build type, by name", () => {
    const subject = clean();
    subject.verified[0] = released(ETCD.name, ETCD.version, { subject: purl("@libredb/provider-other", "0.1.1") });
    expect(auditRefusals(LISTED, audit(subject))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${purl(ETCD.name, ETCD.version)}`,
    ]);
    const statementType = clean();
    statementType.verified[0] = released(ETCD.name, ETCD.version, {
      statementType: "https://in-toto.io/Statement/v0.1",
    });
    expect(auditRefusals(LISTED, audit(statementType))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement is not an in-toto v1 statement of the SLSA v1 predicate whose subject is ${purl(ETCD.name, ETCD.version)}`,
    ]);
    const buildType = clean();
    buildType.verified[0] = released(ETCD.name, ETCD.version, { buildType: "https://example.test/build" });
    expect(auditRefusals(LISTED, audit(buildType))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement's build type is "https://example.test/build", not ${WORKFLOW_BUILD}`,
    ]);
  });

  test("refuses a statement whose payload is not base64 JSON, by name", () => {
    const answer = clean();
    const entry = released(ETCD.name, ETCD.version);
    (entry.attestationBundles[1] as ReturnType<typeof bundle>).bundle.dsseEnvelope.payload = "not json";
    answer.verified[0] = entry;
    expect(auditRefusals(LISTED, audit(answer))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement's payload is not base64 of a JSON object`,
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
    expect(auditRefusals(LISTED, audit(answer, 1))).toEqual([
      `${PREFIX}: npm audit signatures exited with 1`,
      `${PREFIX}: @libredb/provider-etcd@0.1.1: npm audit signatures finds it invalid (EINTEGRITYSIGNATURE): @libredb/provider-etcd@0.1.1 has an invalid registry signature`,
      `${PREFIX}: oracledb@6.10.0: npm audit signatures finds its registry signature missing`,
    ]);
  });

  test("refuses a non-zero audit exit even when its answer holds no entry to refuse", () => {
    expect(auditRefusals(LISTED, audit(clean(), 1))).toEqual([`${PREFIX}: npm audit signatures exited with 1`]);
    expect(auditRefusals(LISTED, audit(clean(), null))).toEqual([`${PREFIX}: npm audit signatures exited with null`]);
  });

  test("refuses an answer of any other shape by name", () => {
    expect(auditRefusals(LISTED, { exitCode: 0, stdout: "audited 45 packages" })).toEqual([
      `${PREFIX}: npm audit signatures answered no JSON object: audited 45 packages`,
    ]);
    expect(auditRefusals(LISTED, audit({ invalid: [], missing: [] }))).toEqual([
      `${PREFIX}: npm audit signatures answered an object whose keys are not invalid, missing and verified: {"invalid":[],"missing":[]}`,
    ]);
    expect(auditRefusals(LISTED, audit({ ...clean(), missing: [{ location: "node_modules/x" }] }))).toEqual([
      `${PREFIX}: npm audit signatures answered a missing entry with no string name and version: {"location":"node_modules/x"}`,
    ]);
    const error = { error: { code: "ETARGET", summary: "No matching version" } };
    expect(auditRefusals(LISTED, audit(error, 1))).toEqual([
      `${PREFIX}: npm audit signatures exited with 1`,
      `${PREFIX}: npm audit signatures answered an object whose keys are not invalid, missing and verified: {"error":{"code":"ETARGET","summary":"No matching version"}}`,
    ]);
  });
});

describe("bundledProvenance", () => {
  const providers: PlantedProvider[] = [
    { name: ETCD.name, engine: "acmeetcd", version: ETCD.version },
    { name: MYSQL.name, engine: "acmemysql", version: MYSQL.version },
  ];

  /** A planted root whose list names the two providers. */
  function root(): string {
    const planted = fresh("root");
    writeTree(planted, plantedBundledList(LISTED));
    return planted;
  }

  /** An npm that answers `version` and then `answer`, recording each call's arguments and directory. */
  function npm(version: string, answer: Finished, calls: { args: readonly string[]; cwd: string }[] = []): NpmRun {
    return (args, cwd) => {
      calls.push({ args, cwd });
      if (args[0] === "--version") return { exitCode: 0, stdout: `${version}\n` };
      expect(fs.existsSync(path.join(cwd, "node_modules", ...ETCD.name.split("/"), "package.json"))).toBe(true);
      expect(fs.existsSync(path.join(cwd, "package.json"))).toBe(true);
      return answer;
    };
  }

  test("installs every target's packages, audits beside the install and removes the install", () => {
    const installs: (readonly string[])[] = [];
    const calls: { args: readonly string[]; cwd: string }[] = [];
    const temporaryRoot = fresh("temporary");
    const refusals = bundledProvenance({
      repositoryRoot: root(),
      temporaryRoot,
      environment: process.env,
      install: plantedInstall(installedTree(...providers), installs),
      npm: npm("11.21.3", audit(clean()), calls),
    });
    expect(refusals).toEqual([]);
    expect(installs).toEqual([["--os=*", "--cpu=*", "--libc=*"]]);
    expect(calls.map(({ args }) => args)).toEqual([["--version"], AUDIT_ARGUMENTS]);
    expect(fs.readdirSync(temporaryRoot)).toEqual([]);
  });

  test("refuses the planted foreign identity the audit answers, and an npm of an unread major, by name", () => {
    const foreign = clean();
    foreign.verified[0] = released(ETCD.name, ETCD.version, { repository: "https://github.com/someone/fork" });
    const run = (version: string, answer: Finished) =>
      bundledProvenance({
        repositoryRoot: root(),
        temporaryRoot: fresh("temporary"),
        environment: process.env,
        install: plantedInstall(installedTree(...providers)),
        npm: npm(version, answer),
      });
    expect(run("12.2.3", audit(foreign))).toEqual([
      `${PREFIX}: @libredb/provider-etcd@0.1.1: its SLSA provenance statement names the workflow repository "https://github.com/someone/fork", not ${PLUGINS_REPOSITORY}`,
    ]);
    expect(run("10.9.2", audit(clean()))).toEqual([
      `${PREFIX}: npm 10.9.2 is not a version the check reads; it reads the answers of npm 11 and npm 12`,
    ]);
  });

  test("refuses a failed install and an installed tree the bundled step refuses, and runs no audit", () => {
    const calls: { args: readonly string[]; cwd: string }[] = [];
    const failed = bundledProvenance({
      repositoryRoot: root(),
      temporaryRoot: fresh("temporary"),
      environment: process.env,
      install: plantedInstall({}, [], 1),
      npm: npm("11.21.3", audit(clean()), calls),
    });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(
      new RegExp(`^${PREFIX}: .+: the frozen install of distribution/bundled/bun\\.lock exited with 1`),
    );
    const partial = bundledProvenance({
      repositoryRoot: root(),
      temporaryRoot: fresh("temporary"),
      environment: process.env,
      install: plantedInstall(installedTree(providers[0] as PlantedProvider)),
      npm: npm("11.21.3", audit(clean()), calls),
    });
    expect(partial).toHaveLength(1);
    expect(partial[0]).toContain(MYSQL.name);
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
  test("refuses any argument with the usage and exit 2", () => {
    const errors: string[] = [];
    const error = spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
    try {
      expect(main(["--out", "/x"])).toBe(2);
    } finally {
      error.mockRestore();
    }
    expect(errors).toEqual(["Usage: bun scripts/bundled-provenance.ts"]);
  });
});
