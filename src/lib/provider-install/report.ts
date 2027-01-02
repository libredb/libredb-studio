/**
 * The provider installer's two reports, each one JSON file it writes when `--report <file>` is given, read strictly from
 * their bytes. A server spawns the installer as a child and acts only on a report this reader admits.
 *
 * The install report, `libredb.provider-install-report/1`, of `providers install` in either mode:
 *
 *     { "schema", "mode": "trial" | "install",
 *       "outcome": "written" | "would-write" | "refused" | "registry-failed" | "invocation-failed",
 *       "set", "out", "setDigest": "sha256:<hex>" | null,
 *       "catalog": { "pinned": { "version", "sequence" } | null, "newest": { "version", "sequence" } | null },
 *       "packages": [ { "name", "version", "integrity", "outcome": "passed" | "refused" | "not-judged" | "bundled",
 *                       "bundledVersion" (of a bundled one alone), "engines", "unpackedSize", "native", "stateDirectory", "ungrantedEngines",
 *                       "lockDigest", "manifest" } ],
 *       "refusals": [ { "rule", "subject", "sentence" } ],
 *       "timing": { "startedAt", "durationMs", "admissionMs" } }
 *
 * - `outcome`: `written` (an install, exit 0), `would-write` (a trial that passed every step, exit 0), `refused`
 *   (exit 1), `registry-failed` (exit 3) or `invocation-failed` (exit 2 once the command line was read). The first two
 *   hold no refusal and a set digest; every other holds at least one refusal.
 * - `setDigest`: the set's digest as the installer prints it, null when the set could not be read.
 * - `catalog`: the version and sequence of the pinned catalog and of the registry's newest, each null when not read.
 *   With `--from` and a proven catalog in the pack, both name the one catalog that judged the set, the pack's or the
 *   registry's newest, which need not be the one the set pins.
 * - `packages`: each package of the set, in its order. `outcome` is `bundled` when Studio ships a package of its name,
 *   so Studio's own is used and nothing of this one is read or installed, every member below null, `version` the one the
 *   set pins and `bundledVersion` the one Studio ships; `refused` when a refusal names the package version as its
 *   subject, `passed` when it was judged with none, `not-judged` when the run stopped before it. `engines`,
 *   `native` and `stateDirectory` are what its own verified files state, `unpackedSize` the bytes of its files, each
 *   null when its files were not read; `ungrantedEngines` its engine ids the written lock holds no grant for, so every
 *   claim of each is read at its restrictive value, null when no lock was written; `lockDigest` the digest of its entry in
 *   that lock (`sha256:<hex>`), which a grant register row is keyed by, null when no lock was written; `manifest` the
 *   bytes of its `libredb-provider.json` as the verified tarball holds them, in base64 within the manifest's byte cap,
 *   null when its tarball was not verified or holds none. The server reads that manifest as data to show each engine's
 *   claims and its grant row (./grant-claims.ts), never running anything in it.
 * - `refusals`: every refusal of the run as the installer prints it, `<rule>: <subject>: <sentence>`, the subject a
 *   package version, a path or a URL.
 * - `timing`: the run's start (an ISO 8601 UTC time with milliseconds), its length and the child admission's, in
 *   milliseconds, the latter null when no admission ran.
 *
 * The catalog report, `libredb.provider-catalog-report/1`, of `providers catalog`:
 *
 *     { "schema", "outcome": "read" | "refused" | "registry-failed" | "invocation-failed",
 *       "catalog": { "version", "sequence", "integrity" } | null,
 *       "rows": [ { "name", "version", "row", "installable", "reasons": [ { "rule", "sentence" } ] } ],
 *       "refusals": [ { "rule", "subject", "sentence" } ], "timing": { "startedAt", "durationMs" } }
 *
 * - `catalog`: the newest catalog's version, its sequence and the sha512 integrity the installer verified it under, so a
 *   set can pin it (./set.ts); null when none was read and proven. A run that only could not write its pack is
 *   `refused` and states it, with its rows.
 * - `row` is the catalog's own row, read by the catalog's row reader (`catalogRowRefusals`, ./catalog); `installable` is
 *   true exactly when `reasons` is empty, each reason the installer's rule that would refuse that version here.
 * - `read` holds the catalog read and no refusal; every other outcome holds at least one refusal.
 *
 * A package's `lockDigest` and `ungrantedEngines` are null together, and one stated with a lock digest states its
 * manifest too, refused at `/packages/<i>/lockDigest` or `/packages/<i>/manifest` otherwise.
 *
 * A package states `bundledVersion` exactly when its outcome is `bundled`, refused at `/packages/<i>/bundledVersion`
 * otherwise.
 *
 * Every object is closed and every other member required. Every refusal is collected and answered as `report-shape` with its
 * JSON pointer and problem, never the value; the agreement of an outcome with its members is checked only once the
 * shape holds, and refused at `/outcome` (or at a row's `installable`). A report the reader admits is frozen at every
 * level. Pure: it reads no file and runs nothing.
 */
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { MANIFEST_BYTE_CAP } from "@/lib/provider-host/provider-artifact";
import { ENGINE_ID_FORM } from "@/lib/provider-host/providers-lock-format";
import { type CatalogRow, catalogRowRefusals } from "./catalog";
import {
  type DocumentProblem,
  type DocumentRefusal,
  documentRefusal,
  isExactVersion,
  isJsonObject,
  isProviderPackageName,
  isSha512Integrity,
  keyRefusals,
} from "./document-forms";

/** The install report's schema, the one value of its `schema` key. */
export const INSTALL_REPORT_SCHEMA = "libredb.provider-install-report/1";

/** The catalog report's schema, the one value of its `schema` key. */
export const CATALOG_REPORT_SCHEMA = "libredb.provider-catalog-report/1";

/** The rule a report is refused under. */
export type ReportRule = "report-shape";

export type ReportRefusal = DocumentRefusal<ReportRule>;

/** One refusal of a run, as the installer prints it: `<rule>: <subject>: <sentence>`. */
export interface RunRefusal {
  readonly rule: string;
  readonly subject: string;
  readonly sentence: string;
}

/** A catalog version the run read, and its sequence. */
export interface CatalogVersionRead {
  readonly version: string;
  readonly sequence: number;
}

export type InstallMode = "trial" | "install";

export type InstallOutcome = "written" | "would-write" | "refused" | "registry-failed" | "invocation-failed";

export type PackageOutcome = "passed" | "refused" | "not-judged" | "bundled";

/** One package of the set, as the run found it. */
export interface InstallReportPackage {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly outcome: PackageOutcome;
  /** The version Studio ships of this name, stated by the outcome `bundled` alone. */
  readonly bundledVersion?: string;
  readonly engines: readonly string[] | null;
  readonly unpackedSize: number | null;
  readonly native: boolean | null;
  readonly stateDirectory: boolean | null;
  readonly ungrantedEngines: readonly string[] | null;
  readonly lockDigest: string | null;
  /** The verified `libredb-provider.json` bytes, base64. */
  readonly manifest: string | null;
}

/** When a run started and how long it took, in milliseconds. */
export interface RunTiming {
  readonly startedAt: string;
  readonly durationMs: number;
}

export interface InstallReport {
  readonly schema: typeof INSTALL_REPORT_SCHEMA;
  readonly mode: InstallMode;
  readonly outcome: InstallOutcome;
  readonly set: string;
  readonly out: string;
  readonly setDigest: string | null;
  readonly catalog: { readonly pinned: CatalogVersionRead | null; readonly newest: CatalogVersionRead | null };
  readonly packages: readonly InstallReportPackage[];
  readonly refusals: readonly RunRefusal[];
  readonly timing: RunTiming & { readonly admissionMs: number | null };
}

export type CatalogOutcome = "read" | "refused" | "registry-failed" | "invocation-failed";

/** Why a catalog row is not installable here: the installer's rule that would refuse it, and its sentence. */
export interface CatalogRowReason {
  readonly rule: string;
  readonly sentence: string;
}

/** One version of one package in the catalog read. */
export interface CatalogReportRow {
  readonly name: string;
  readonly version: string;
  readonly row: CatalogRow;
  readonly installable: boolean;
  readonly reasons: readonly CatalogRowReason[];
}

/** The newest catalog the catalog command read, with the integrity it verified it under. */
export interface CatalogPin extends CatalogVersionRead {
  readonly integrity: string;
}

export interface CatalogReport {
  readonly schema: typeof CATALOG_REPORT_SCHEMA;
  readonly outcome: CatalogOutcome;
  readonly catalog: CatalogPin | null;
  readonly rows: readonly CatalogReportRow[];
  readonly refusals: readonly RunRefusal[];
  readonly timing: RunTiming;
}

/** The longest text a report holds in one value: a path, a URL or a sentence. */
const TEXT_MAX_LENGTH = 8192;

/** One line of text: no C0 or C1 control character. */
const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f]+$/;

/** A rule id: lower-case words joined by hyphens. */
const RULE_FORM = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const RULE_MAX_LENGTH = 64;

const DIGEST_FORM = /^sha256:[0-9a-f]{64}$/;

/** Canonical base64 with its padding, one or more groups. */
const BASE64_FORM = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/;

/** The longest base64 text of a manifest within `MANIFEST_BYTE_CAP` bytes. */
const MANIFEST_BASE64_MAX_LENGTH = Math.ceil(MANIFEST_BYTE_CAP / 3) * 4;

/** `Date.prototype.toISOString`'s form: UTC with milliseconds. */
const TIMESTAMP_FORM = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

/** The shape of one value, as the reader checks it. */
type Shape =
  | { readonly kind: "string"; readonly test: (text: string) => boolean; readonly problem: DocumentProblem }
  | { readonly kind: "count" }
  | { readonly kind: "positive" }
  | { readonly kind: "boolean" }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "nullable"; readonly of: Shape }
  | { readonly kind: "list"; readonly of: Shape }
  | {
      readonly kind: "object";
      readonly members: Readonly<Record<string, Shape>>;
      /** The members that may be left out. */
      readonly optional: readonly string[];
    }
  | { readonly kind: "catalog-row" };

function form(test: (text: string) => boolean, problem: DocumentProblem = "pattern-mismatch"): Shape {
  return { kind: "string", test, problem };
}

function oneOf(...values: string[]): Shape {
  return { kind: "enum", values };
}

function nullable(of: Shape): Shape {
  return { kind: "nullable", of };
}

function list(of: Shape): Shape {
  return { kind: "list", of };
}

function object(members: Record<string, Shape>, optional: readonly string[] = []): Shape {
  return { kind: "object", members, optional };
}

const TEXT = form((text) => text.length <= TEXT_MAX_LENGTH && ONE_LINE.test(text));
const RULE = form((text) => text.length <= RULE_MAX_LENGTH && RULE_FORM.test(text));
const NAME = form(isProviderPackageName, "outside-scope");
const VERSION = form(isExactVersion);
const INTEGRITY = form(isSha512Integrity);
const ENGINE = form((text) => text.length <= ENGINE_ID_FORM.maxLength && ENGINE_ID_FORM.pattern.test(text));
/** A timestamp of the form that names a real time: `Date.parse` reads it, and it is the time's own text. */
function isTimestamp(text: string): boolean {
  if (!TIMESTAMP_FORM.test(text)) return false;
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString() === text;
}

const TIMESTAMP = form(isTimestamp);
const COUNT: Shape = { kind: "count" };
const BOOLEAN: Shape = { kind: "boolean" };

const CATALOG_VERSION = object({ version: VERSION, sequence: { kind: "positive" } });
const RUN_REFUSAL = object({ rule: RULE, subject: TEXT, sentence: TEXT });

const INSTALL_REPORT = object({
  schema: oneOf(INSTALL_REPORT_SCHEMA),
  mode: oneOf("trial", "install"),
  outcome: oneOf("written", "would-write", "refused", "registry-failed", "invocation-failed"),
  set: TEXT,
  out: TEXT,
  setDigest: nullable(form((text) => DIGEST_FORM.test(text))),
  catalog: object({ pinned: nullable(CATALOG_VERSION), newest: nullable(CATALOG_VERSION) }),
  packages: list(
    object(
      {
        name: NAME,
        version: VERSION,
        integrity: INTEGRITY,
        outcome: oneOf("passed", "refused", "not-judged", "bundled"),
        bundledVersion: VERSION,
        engines: nullable(list(ENGINE)),
        unpackedSize: nullable(COUNT),
        native: nullable(BOOLEAN),
        stateDirectory: nullable(BOOLEAN),
        ungrantedEngines: nullable(list(ENGINE)),
        lockDigest: nullable(form((text) => DIGEST_FORM.test(text))),
        manifest: nullable(form((text) => text.length <= MANIFEST_BASE64_MAX_LENGTH && BASE64_FORM.test(text))),
      },
      ["bundledVersion"],
    ),
  ),
  refusals: list(RUN_REFUSAL),
  timing: object({ startedAt: TIMESTAMP, durationMs: COUNT, admissionMs: nullable(COUNT) }),
});

const CATALOG_REPORT = object({
  schema: oneOf(CATALOG_REPORT_SCHEMA),
  outcome: oneOf("read", "refused", "registry-failed", "invocation-failed"),
  catalog: nullable(object({ version: VERSION, sequence: { kind: "positive" }, integrity: INTEGRITY })),
  rows: list(
    object({
      name: NAME,
      version: VERSION,
      row: { kind: "catalog-row" },
      installable: BOOLEAN,
      reasons: list(object({ rule: RULE, sentence: TEXT })),
    }),
  ),
  refusals: list(RUN_REFUSAL),
  timing: object({ startedAt: TIMESTAMP, durationMs: COUNT }),
});

/** The refusals of `value` against `shape` at `pointer`, pushed onto `refusals` in document order. */
function check(value: unknown, shape: Shape, pointer: string, refusals: ReportRefusal[]): void {
  const refuse = (problem: DocumentProblem) => refusals.push(documentRefusal("report-shape", pointer, problem));
  switch (shape.kind) {
    case "string":
      if (typeof value !== "string") refuse("wrong-type");
      else if (!shape.test(value)) refuse(shape.problem);
      return;
    case "count":
    case "positive":
      if (typeof value !== "number") refuse("wrong-type");
      else if (!Number.isSafeInteger(value) || value < (shape.kind === "count" ? 0 : 1)) refuse("out-of-range");
      return;
    case "boolean":
      if (typeof value !== "boolean") refuse("wrong-type");
      return;
    case "enum":
      if (typeof value !== "string") refuse("wrong-type");
      else if (!shape.values.includes(value)) refuse("value-not-allowed");
      return;
    case "nullable":
      if (value !== null) check(value, shape.of, pointer, refusals);
      return;
    case "list":
      if (!Array.isArray(value)) refuse("wrong-type");
      else value.forEach((item: unknown, index) => check(item, shape.of, `${pointer}/${index}`, refusals));
      return;
    case "object": {
      if (!isJsonObject(value)) {
        refuse("wrong-type");
        return;
      }
      const members = Object.keys(shape.members);
      const required = members.filter((member) => !shape.optional.includes(member));
      refusals.push(...keyRefusals("report-shape", value, required, shape.optional, pointer));
      for (const member of members) {
        if (Object.hasOwn(value, member)) {
          check(value[member], shape.members[member] as Shape, `${pointer}/${member}`, refusals);
        }
      }
      return;
    }
    case "catalog-row":
      for (const { pointer: at, problem } of catalogRowRefusals(value, pointer)) {
        refusals.push(documentRefusal("report-shape", at, problem));
      }
  }
}

/** `value`, frozen at every level. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const member of Object.values(value)) deepFreeze(member);
    Object.freeze(value);
  }
  return value;
}

/** The document in `bytes` checked against `shape` and then by `agrees`; the document, frozen, or its refusals. */
function readReport<T>(bytes: Uint8Array, shape: Shape, agrees: (report: T) => ReportRefusal[]): T | ReportRefusal[] {
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return [documentRefusal("report-shape", "", "not-json")];
  const refusals: ReportRefusal[] = [];
  check(decoded.value, shape, "", refusals);
  if (refusals.length > 0) return refusals;
  const report = decoded.value as T;
  const disagreements = agrees(report);
  return disagreements.length > 0 ? disagreements : deepFreeze(report);
}

/** Whether an install outcome agrees with the report's mode, refusals and digest. */
function installOutcomeAgrees(report: InstallReport): boolean {
  const { outcome, mode, refusals, setDigest } = report;
  if (outcome === "written" || outcome === "would-write") {
    return mode === (outcome === "written" ? "install" : "trial") && refusals.length === 0 && setDigest !== null;
  }
  return refusals.length > 0;
}

/**
 * The install report in `bytes`, UTF-8 JSON without a byte order mark, frozen at every level; or every refusal of it,
 * in document order, each frozen.
 */
export function readInstallReport(bytes: Uint8Array): InstallReport | ReportRefusal[] {
  return readReport<InstallReport>(bytes, INSTALL_REPORT, (report) => {
    const refusals = installOutcomeAgrees(report)
      ? []
      : [documentRefusal("report-shape", "/outcome", "value-not-allowed")];
    report.packages.forEach((pkg, index) => {
      if ((pkg.outcome === "bundled") !== (pkg.bundledVersion !== undefined)) {
        const problem = pkg.outcome === "bundled" ? "missing-key" : "value-not-allowed";
        refusals.push(documentRefusal("report-shape", `/packages/${index}/bundledVersion`, problem));
      }
      // Both come from the lock the installer wrote, which it writes only once every package's tarball was verified.
      if ((pkg.lockDigest === null) !== (pkg.ungrantedEngines === null)) {
        refusals.push(documentRefusal("report-shape", `/packages/${index}/lockDigest`, "value-not-allowed"));
      } else if (pkg.lockDigest !== null && pkg.manifest === null) {
        refusals.push(documentRefusal("report-shape", `/packages/${index}/manifest`, "value-not-allowed"));
      }
    });
    return refusals;
  });
}

/**
 * The catalog report in `bytes`, UTF-8 JSON without a byte order mark, frozen at every level; or every refusal of it,
 * in document order, each frozen.
 */
export function readCatalogReport(bytes: Uint8Array): CatalogReport | ReportRefusal[] {
  return readReport<CatalogReport>(bytes, CATALOG_REPORT, (report) => {
    const refusals: ReportRefusal[] = [];
    const agrees =
      report.outcome === "read" ? report.catalog !== null && report.refusals.length === 0 : report.refusals.length > 0;
    if (!agrees) refusals.push(documentRefusal("report-shape", "/outcome", "value-not-allowed"));
    report.rows.forEach((row, index) => {
      if (row.installable !== (row.reasons.length === 0)) {
        refusals.push(documentRefusal("report-shape", `/rows/${index}/installable`, "value-not-allowed"));
      }
    });
    return refusals;
  });
}
