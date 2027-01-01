/**
 * The provider installer's reports (src/lib/provider-install/report.ts): the install report,
 * `libredb.provider-install-report/1`, and the catalog report, `libredb.provider-catalog-report/1`, are read strictly
 * from their bytes, every object closed, and every value refused is named by its JSON pointer and problem under
 * `report-shape`, never by the value. The server reads them from the installer child it spawns, so a report the reader
 * admits is the only shape it acts on.
 */
import { describe, expect, test } from "bun:test";
import {
  CATALOG_REPORT_SCHEMA,
  type CatalogReport,
  INSTALL_REPORT_SCHEMA,
  type InstallReport,
  type ReportRefusal,
  readCatalogReport,
  readInstallReport,
} from "@/lib/provider-install/report";
import { MANIFEST_BYTE_CAP } from "@/lib/provider-host/provider-artifact";

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const DIGEST = `sha256:${"0".repeat(64)}`;
const MANIFEST = Buffer.from('{"contract":"0.1","engines":[]}').toString("base64");

// oxlint-disable-next-line typescript/no-explicit-any -- a fixture is changed one member at a time, at any depth
type Mutable = Record<string, any>;

function installReport(): Mutable {
  return {
    schema: INSTALL_REPORT_SCHEMA,
    mode: "trial",
    outcome: "would-write",
    set: "/srv/set.json",
    out: "/srv/providers/set-a",
    setDigest: DIGEST,
    catalog: { pinned: { version: "1.3.0", sequence: 14 }, newest: { version: "1.3.1", sequence: 15 } },
    packages: [
      {
        name: "@libredb/provider-redis",
        version: "0.1.4",
        integrity: INTEGRITY,
        outcome: "passed",
        engines: ["redis"],
        unpackedSize: 477909,
        native: false,
        stateDirectory: false,
        ungrantedEngines: ["redis"],
        lockDigest: DIGEST,
        manifest: MANIFEST,
      },
    ],
    refusals: [],
    timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 1200, admissionMs: 640 },
  };
}

function catalogReport(): Mutable {
  return {
    schema: CATALOG_REPORT_SCHEMA,
    outcome: "read",
    catalog: { version: "1.3.1", sequence: 15, integrity: INTEGRITY },
    rows: [
      {
        name: "@libredb/provider-db2",
        version: "0.1.4",
        row: {
          integrity: INTEGRITY,
          contract: "0.1",
          engines: ["db2"],
          native: true,
          stateDirectory: false,
          unpackedSize: 334923,
          withdrawn: null,
          review: null,
        },
        installable: false,
        reasons: [
          { rule: "install-native", sentence: "the catalog @libredb/provider-catalog@1.3.1 states a native addon" },
        ],
      },
    ],
    refusals: [],
    timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 300 },
  };
}

function bytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function installRefusals(value: unknown): ReportRefusal[] {
  const read = readInstallReport(bytes(value));
  if (!Array.isArray(read)) throw new Error("the reader admitted the report");
  return read;
}

function catalogRefusals(value: unknown): ReportRefusal[] {
  const read = readCatalogReport(bytes(value));
  if (!Array.isArray(read)) throw new Error("the reader admitted the report");
  return read;
}

function refusal(pointer: string, problem: ReportRefusal["problem"]): ReportRefusal {
  return { rule: "report-shape", pointer, problem };
}

describe("the install report", () => {
  test("a trial that would write is read whole, frozen at every level", () => {
    const read = readInstallReport(bytes(installReport())) as InstallReport;
    expect(read).toEqual(installReport() as InstallReport);
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(read.packages[0])).toBe(true);
    expect(Object.isFrozen(read.timing)).toBe(true);
  });

  test("a refused install, a registry failure and an invocation failure are read with their refusals and unknown values as null", () => {
    const refused = installReport();
    refused.mode = "install";
    refused.outcome = "refused";
    refused.packages[0] = {
      ...refused.packages[0],
      outcome: "refused",
      engines: null,
      unpackedSize: null,
      native: null,
      stateDirectory: null,
      ungrantedEngines: null,
      lockDigest: null,
      manifest: null,
    };
    refused.refusals = [
      { rule: "install-native", subject: "@libredb/provider-redis@0.1.4", sentence: "it holds a native addon" },
    ];
    refused.timing.admissionMs = null;
    expect(Array.isArray(readInstallReport(bytes(refused)))).toBe(false);
    const registry = installReport();
    registry.mode = "install";
    registry.outcome = "registry-failed";
    registry.setDigest = null;
    registry.catalog = { pinned: null, newest: null };
    registry.packages[0].outcome = "not-judged";
    registry.refusals = [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 500" }];
    expect(Array.isArray(readInstallReport(bytes(registry)))).toBe(false);
    const invocation = { ...registry, outcome: "invocation-failed", packages: [] };
    expect(Array.isArray(readInstallReport(bytes(invocation)))).toBe(false);
  });

  test("a bundled package states the version Studio ships, and no other outcome does", () => {
    const value = installReport();
    value.packages.push({
      name: "@libredb/provider-acme",
      version: "0.1.7",
      integrity: INTEGRITY,
      outcome: "bundled",
      bundledVersion: "0.1.6",
      engines: null,
      unpackedSize: null,
      native: null,
      stateDirectory: null,
      ungrantedEngines: null,
      lockDigest: null,
      manifest: null,
    });
    expect(readInstallReport(bytes(value))).toEqual(value as InstallReport);
    const [passed, bundled] = value.packages;
    const { bundledVersion: _bundledVersion, ...unstated } = bundled;
    expect(installRefusals({ ...value, packages: [passed, unstated] })).toEqual([
      refusal("/packages/1/bundledVersion", "missing-key"),
    ]);
    expect(installRefusals({ ...value, packages: [{ ...passed, bundledVersion: "0.1.6" }, bundled] })).toEqual([
      refusal("/packages/0/bundledVersion", "value-not-allowed"),
    ]);
    expect(installRefusals({ ...value, packages: [passed, { ...bundled, bundledVersion: "^0.1" }] })).toEqual([
      refusal("/packages/1/bundledVersion", "pattern-mismatch"),
    ]);
  });

  test("bytes that are not JSON or not an object are refused at the top", () => {
    expect(readInstallReport(new TextEncoder().encode("{"))).toEqual([refusal("", "not-json")]);
    expect(installRefusals([])).toEqual([refusal("", "wrong-type")]);
  });

  test("every object is closed: an unknown member is refused at its pointer, a missing one too", () => {
    const value = installReport();
    value.extra = 1;
    value.packages[0].claims = [];
    value.timing.endedAt = "x";
    delete value.catalog.newest;
    expect(installRefusals(value)).toEqual([
      refusal("/extra", "unknown-key"),
      refusal("/catalog/newest", "missing-key"),
      refusal("/packages/0/claims", "unknown-key"),
      refusal("/timing/endedAt", "unknown-key"),
    ]);
  });

  test("each value outside its form is refused by pointer and problem, never by the value", () => {
    const value = installReport();
    value.schema = "libredb.provider-install-report/2";
    value.mode = "dry-run";
    value.setDigest = "sha256:abc";
    value.catalog.pinned.sequence = 0;
    value.packages[0].name = "left-pad";
    value.packages[0].version = "^1.0.0";
    value.packages[0].integrity = "sha1-x";
    value.packages[0].engines = ["Redis"];
    value.packages[0].unpackedSize = -1;
    value.packages[0].native = "no";
    value.refusals = [{ rule: "Install Native", subject: "a\nb", sentence: "" }];
    value.timing.startedAt = "yesterday";
    value.timing.durationMs = 1.5;
    expect(installRefusals(value)).toEqual([
      refusal("/schema", "value-not-allowed"),
      refusal("/mode", "value-not-allowed"),
      refusal("/setDigest", "pattern-mismatch"),
      refusal("/catalog/pinned/sequence", "out-of-range"),
      refusal("/packages/0/name", "outside-scope"),
      refusal("/packages/0/version", "pattern-mismatch"),
      refusal("/packages/0/integrity", "pattern-mismatch"),
      refusal("/packages/0/engines/0", "pattern-mismatch"),
      refusal("/packages/0/unpackedSize", "out-of-range"),
      refusal("/packages/0/native", "wrong-type"),
      refusal("/refusals/0/rule", "pattern-mismatch"),
      refusal("/refusals/0/subject", "pattern-mismatch"),
      refusal("/refusals/0/sentence", "pattern-mismatch"),
      refusal("/timing/startedAt", "pattern-mismatch"),
      refusal("/timing/durationMs", "out-of-range"),
    ]);
  });

  test("a timestamp of the right form that is no date is refused", () => {
    const value = installReport();
    value.timing.startedAt = "2026-13-45T10:00:00.000Z";
    expect(installRefusals(value)).toEqual([refusal("/timing/startedAt", "pattern-mismatch")]);
  });

  test("an outcome that contradicts the mode, its refusals or its digest is refused at /outcome", () => {
    const written = installReport();
    written.outcome = "written";
    expect(installRefusals(written)).toEqual([refusal("/outcome", "value-not-allowed")]);
    const wouldWrite = installReport();
    wouldWrite.mode = "install";
    expect(installRefusals(wouldWrite)).toEqual([refusal("/outcome", "value-not-allowed")]);
    const withRefusals = installReport();
    withRefusals.refusals = [{ rule: "install-native", subject: "s", sentence: "t" }];
    expect(installRefusals(withRefusals)).toEqual([refusal("/outcome", "value-not-allowed")]);
    const noDigest = installReport();
    noDigest.setDigest = null;
    expect(installRefusals(noDigest)).toEqual([refusal("/outcome", "value-not-allowed")]);
    const refusedClean = installReport();
    refusedClean.outcome = "refused";
    expect(installRefusals(refusedClean)).toEqual([refusal("/outcome", "value-not-allowed")]);
  });

  test("a package's lock digest and manifest are held to their forms: an artifact digest, and base64 within the manifest's byte cap", () => {
    const value = installReport();
    value.packages[0].lockDigest = "sha256:ABC";
    value.packages[0].manifest = "not base64!";
    expect(installRefusals(value)).toEqual([
      refusal("/packages/0/lockDigest", "pattern-mismatch"),
      refusal("/packages/0/manifest", "pattern-mismatch"),
    ]);
    const long = installReport();
    long.packages[0].manifest = "A".repeat(Math.ceil((MANIFEST_BYTE_CAP + 3) / 3) * 4);
    expect(installRefusals(long)).toEqual([refusal("/packages/0/manifest", "pattern-mismatch")]);
    const empty = installReport();
    empty.packages[0].manifest = "";
    expect(installRefusals(empty)).toEqual([refusal("/packages/0/manifest", "pattern-mismatch")]);
  });

  test("a package's lock digest goes with its ungranted engines, both stated once a lock was written, and needs its manifest", () => {
    const noDigest = installReport();
    noDigest.packages[0].lockDigest = null;
    expect(installRefusals(noDigest)).toEqual([refusal("/packages/0/lockDigest", "value-not-allowed")]);
    const noEngines = installReport();
    noEngines.packages[0].ungrantedEngines = null;
    expect(installRefusals(noEngines)).toEqual([refusal("/packages/0/lockDigest", "value-not-allowed")]);
    const noManifest = installReport();
    noManifest.packages[0].manifest = null;
    expect(installRefusals(noManifest)).toEqual([refusal("/packages/0/manifest", "value-not-allowed")]);
  });

  test("lists and objects of the wrong type are refused at their pointer", () => {
    const value = installReport();
    value.packages = {};
    value.refusals = [5];
    value.catalog = [];
    expect(installRefusals(value)).toEqual([
      refusal("/catalog", "wrong-type"),
      refusal("/packages", "wrong-type"),
      refusal("/refusals/0", "wrong-type"),
    ]);
  });
});

describe("the catalog report", () => {
  test("a catalog read is read whole, each row by the catalog's own row reader, frozen", () => {
    const read = readCatalogReport(bytes(catalogReport())) as CatalogReport;
    expect(read).toEqual(catalogReport() as CatalogReport);
    expect(Object.isFrozen(read.rows[0]?.row)).toBe(true);
  });

  test("the catalog read states the integrity the installer verified it under, held to the sha512 form", () => {
    const value = catalogReport();
    value.catalog.integrity = "sha1-x";
    expect(catalogRefusals(value)).toEqual([refusal("/catalog/integrity", "pattern-mismatch")]);
    delete value.catalog.integrity;
    expect(catalogRefusals(value)).toEqual([refusal("/catalog/integrity", "missing-key")]);
  });

  test("a row the catalog's row reader refuses is refused at its pointer below the row", () => {
    const value = catalogReport();
    value.rows[0].row.native = "yes";
    value.rows[0].row.review = "ok";
    value.rows[0].row.extra = 1;
    expect(catalogRefusals(value)).toEqual([refusal("/rows/0/row/extra", "unknown-key")]);
    delete value.rows[0].row.extra;
    expect(catalogRefusals(value)).toEqual([
      refusal("/rows/0/row/native", "wrong-type"),
      refusal("/rows/0/row/review", "value-not-allowed"),
    ]);
  });

  test("installable must be exactly a row with no reason, and the outcome must agree with the catalog and refusals", () => {
    const installable = catalogReport();
    installable.rows[0].installable = true;
    expect(catalogRefusals(installable)).toEqual([refusal("/rows/0/installable", "value-not-allowed")]);
    const reasonless = catalogReport();
    reasonless.rows[0].reasons = [];
    expect(catalogRefusals(reasonless)).toEqual([refusal("/rows/0/installable", "value-not-allowed")]);
    const noCatalog = catalogReport();
    noCatalog.catalog = null;
    expect(catalogRefusals(noCatalog)).toEqual([refusal("/outcome", "value-not-allowed")]);
    const refusedClean = catalogReport();
    refusedClean.outcome = "refused";
    refusedClean.catalog = null;
    refusedClean.rows = [];
    expect(catalogRefusals(refusedClean)).toEqual([refusal("/outcome", "value-not-allowed")]);
    refusedClean.refusals = [{ rule: "install-integrity", subject: "@libredb/provider-catalog@1.3.1", sentence: "x" }];
    expect(Array.isArray(readCatalogReport(bytes(refusedClean)))).toBe(false);
  });

  test("a row's name, version and reasons are held to their forms, and unknown members refused", () => {
    const value = catalogReport();
    value.schema = INSTALL_REPORT_SCHEMA;
    value.outcome = "maybe";
    value.rows[0].name = "@libredb/provider-catalog";
    value.rows[0].version = "latest";
    value.rows[0].reasons = [{ rule: "install-native", sentence: "x", extra: true }];
    value.rows[0].row = 5;
    expect(catalogRefusals(value)).toEqual([
      refusal("/schema", "value-not-allowed"),
      refusal("/outcome", "value-not-allowed"),
      refusal("/rows/0/name", "outside-scope"),
      refusal("/rows/0/version", "pattern-mismatch"),
      refusal("/rows/0/row", "wrong-type"),
      refusal("/rows/0/reasons/0/extra", "unknown-key"),
    ]);
  });
});
