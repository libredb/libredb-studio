/**
 * The governance boot check against the installed catalog (`verifyGovernanceCatalogAtBoot`).
 *
 * It runs after boot admission installed the server's engine catalog, so it reads what the environment names against
 * the provider packages this Studio admitted: each `GOVERNANCE_ALLOWED_ENGINES` entry must be an engine the catalog
 * serves or knows as unavailable, and no served package's metadata endpoint opt-in may read exactly `true`, since the
 * server's own identity would then stand in for the credential a grant selects. It checks nothing while governance is
 * off.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { forgetServerCatalog, installServerCatalog, type ServerCatalog } from "@/lib/db/server-catalog";
import { verifyGovernanceCatalogAtBoot } from "@/lib/governance/preflight";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { GOVERNED_ENGINE, governedCatalog } from "../../../helpers/governance/planted-engine";
import { leavingOut, withMetadataEndpoint } from "../../../helpers/package-catalog";

/** The planted package's metadata endpoint opt-in: a name of the operator package, not of any committed one. */
const PLANTED_OPT_IN = "ACMEGOV_SERVER_IDENTITY";
const COMMITTED_OPT_INS = ["BIGQUERY_SERVER_CREDENTIALS", "FIRESTORE_SERVER_CREDENTIALS"] as const;
const KEYS = ["GOVERNANCE_SOURCE", "GOVERNANCE_ALLOWED_ENGINES", PLANTED_OPT_IN, ...COMMITTED_OPT_INS];

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.GOVERNANCE_SOURCE = "postgres";
  process.env.GOVERNANCE_ALLOWED_ENGINES = GOVERNED_ENGINE;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

interface Run {
  readonly passed: boolean;
  readonly exitCalls: Array<number | undefined>;
  readonly banner: string;
  /** The banner's problem lines, without their bullet. */
  readonly problems: string[];
}

/** Runs the check over `catalog` installed, with process.exit stubbed, so a refusal cannot take the test runner down. */
function runCheck(catalog: ServerCatalog): Run {
  const originalExit = process.exit;
  const exitCalls: Array<number | undefined> = [];
  process.exit = ((code?: number) => {
    exitCalls.push(code);
  }) as unknown as typeof process.exit;
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  installServerCatalog(catalog);
  try {
    const passed = verifyGovernanceCatalogAtBoot();
    // Read before mockRestore(): bun clears the recorded calls on restore.
    const banner = errorSpy.mock.calls.flat().join("\n");
    const problems = banner
      .split("\n")
      .filter((line) => line.startsWith("   - "))
      .map((line) => line.slice("   - ".length));
    return { passed, exitCalls, banner, problems };
  } finally {
    forgetServerCatalog();
    process.exit = originalExit;
    errorSpy.mockRestore();
  }
}

/** `acmegov` served, beside a refused package naming `acmegone`. */
const SERVED_AND_REFUSED = governedCatalog([{ id: GOVERNED_ENGINE }], ["acmegone"]);

/** `acmegov` served from a package that states a metadata endpoint opted into by `PLANTED_OPT_IN`. */
const WITH_METADATA_ENDPOINT = governedCatalog([
  { id: GOVERNED_ENGINE, editManifest: withMetadataEndpoint(PLANTED_OPT_IN, null, "metadata.acme.internal") },
]);

const optInSentence = (name: string, packageNames: string): string =>
  `${name} is "true": the provider package ${packageNames} would hand its sessions the server's own identity from its metadata endpoint in place of the credential a grant selects, so unset it`;

describe("control 3.40: governance/preflight verifyGovernanceCatalogAtBoot", () => {
  test("an allowed engine the installed catalog serves passes, silently", () => {
    process.env.GOVERNANCE_ALLOWED_ENGINES = GOVERNED_ENGINE;
    const run = runCheck(SERVED_AND_REFUSED);
    expect(run).toEqual({ passed: true, exitCalls: [], banner: "", problems: [] });
  });

  test("an allowed engine the installed catalog does not know stops the boot, naming it", () => {
    process.env.GOVERNANCE_ALLOWED_ENGINES = `${GOVERNED_ENGINE},acmetypo,constructor`;
    const run = runCheck(SERVED_AND_REFUSED);
    expect(run.passed).toBe(false);
    expect(run.exitCalls).toEqual([1]);
    expect(run.banner).toContain("LibreDB Studio cannot start");
    expect(run.problems).toEqual([
      `GOVERNANCE_ALLOWED_ENGINES must name engines of the installed provider packages: ${unknownTypeSentence("acmetypo")} ${unknownTypeSentence("constructor")}`,
    ]);
  });

  test("an allowed engine only a refused package names passes", () => {
    // Its rows are skipped as PROVIDER_UNKNOWN while the package stays refused, as LIBREDB_ENABLED_PROVIDERS keeps such
    // an id: the operator fixes the package, not the list.
    process.env.GOVERNANCE_ALLOWED_ENGINES = `${GOVERNED_ENGINE},acmegone`;
    const run = runCheck(SERVED_AND_REFUSED);
    expect(run).toEqual({ passed: true, exitCalls: [], banner: "", problems: [] });
  });

  test("an allowed engine that is on the server and not in use passes, and an unknown one beside it is still named", () => {
    const catalog = leavingOut(governedCatalog([{ id: GOVERNED_ENGINE }, { id: "acmeidle" }]), "acmeidle");
    process.env.GOVERNANCE_ALLOWED_ENGINES = `${GOVERNED_ENGINE},acmeidle`;
    expect(runCheck(catalog)).toEqual({ passed: true, exitCalls: [], banner: "", problems: [] });
    process.env.GOVERNANCE_ALLOWED_ENGINES = `${GOVERNED_ENGINE},acmeidle,acmetypo`;
    expect(runCheck(catalog).problems).toEqual([
      `GOVERNANCE_ALLOWED_ENGINES must name engines of the installed provider packages: ${unknownTypeSentence("acmetypo")}`,
    ]);
  });

  test("a served package's metadata endpoint opt-in set to true stops a governance boot, naming the variable", () => {
    for (const value of ["", "false", "TRUE", "1", " true"]) {
      process.env[PLANTED_OPT_IN] = value;
      const run = runCheck(WITH_METADATA_ENDPOINT);
      expect(run.passed, JSON.stringify(value)).toBe(true);
    }
    process.env[PLANTED_OPT_IN] = "true";
    const run = runCheck(WITH_METADATA_ENDPOINT);
    expect(run.passed).toBe(false);
    expect(run.exitCalls).toEqual([1]);
    expect(run.problems).toEqual([optInSentence(PLANTED_OPT_IN, `acme-${GOVERNED_ENGINE}`)]);
  });

  test("the committed bigquery and firestore packages' metadata endpoint opt-ins set to true stop a governance boot, each named", () => {
    const committed = servingCommittedPackages("provider-bigquery", "provider-firestore");
    process.env.GOVERNANCE_ALLOWED_ENGINES = "bigquery,firestore";
    expect(runCheck(committed).passed).toBe(true);
    for (const name of COMMITTED_OPT_INS) process.env[name] = "true";
    const run = runCheck(committed);
    expect(run.passed).toBe(false);
    expect(run.exitCalls).toEqual([1]);
    expect(run.problems.map((problem) => problem.split(" ")[0])).toEqual([...COMMITTED_OPT_INS]);
    for (const problem of run.problems) expect(problem).toContain('is "true": the provider package ');
  });

  test("every problem is named in one banner", () => {
    process.env.GOVERNANCE_ALLOWED_ENGINES = `${GOVERNED_ENGINE},acmetypo`;
    process.env[PLANTED_OPT_IN] = "true";
    const run = runCheck(WITH_METADATA_ENDPOINT);
    expect(run.exitCalls).toEqual([1]);
    expect(run.problems.map((problem) => problem.split(" ")[0])).toEqual([
      "GOVERNANCE_ALLOWED_ENGINES",
      PLANTED_OPT_IN,
    ]);
  });

  test("with GOVERNANCE_SOURCE unset it checks nothing, whatever else is set", () => {
    delete process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_ALLOWED_ENGINES = "acmetypo";
    process.env[PLANTED_OPT_IN] = "true";
    const run = runCheck(WITH_METADATA_ENDPOINT);
    expect(run).toEqual({ passed: true, exitCalls: [], banner: "", problems: [] });
  });
});
