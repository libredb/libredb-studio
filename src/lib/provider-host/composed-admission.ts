/**
 * The composed admission: how the published library admits the provider packages its build composed, with no
 * providers directory, no lock and no loader at run time.
 *
 * The library's stage step (scripts/library-providers.ts) packs, locks and admits each bundled package through boot's
 * own admission of a providers directory, on the bytes the place step then copies into the library's dist, and writes
 * a module of the build listing each package it admitted as a `ComposedPackage`: its name, version, the digest its lock
 * entry pins and the engine ids it names, its manifest's JSON value, and `load`, a literal `import()` of its staged
 * entry the library's build carries (src/lib/provider-host/library-bundled-packages.ts). The lock's read, the per-file
 * digests, the import closure and the native and TypeScript file checks are the build's; this admission reads no file.
 *
 * `composedAdmission(packages, options)` admits each package in the order given, one at a time:
 * 1. its manifest value, its served names and its record, by ./admission-record, the same rules and refusals boot's
 *    admission applies (`admitManifestValue`, `checkServedNames`, `admitRecord`);
 * 2. between them, `load()` under `options.deadlineMs`, a call deadline (`callDeadline` and the SDK's `awaitWithin`),
 *    whose timer does not keep a process alive: a load that rejects is `PROVIDER_LOAD_FAILED`, `import-threw`, its
 *    thrown value answered as `cause` for the host's log and never in the sentence; one that settles after its deadline
 *    is `deadline-passed`, and its late settle reaches `options.onLateSettle` once, without a fulfilled value, its
 *    rejection handled;
 * 3. the namespace's `default`, read as the provider loader reads it (`default-missing`, `not-a-record`,
 *    `interop-wrapper`), a Proxy refused before any trap could run;
 * 4. each admitted package's manifest grants added to `options.register` as its package rows, keyed by its composed
 *    name, version and digest (`withManifestGrants`, ./manifest-grants), so a row the register refuses is thrown, as
 *    boot throws for a bundled package; then the catalog's set rules (`catalogConflicts`) over every admitted package,
 *    each package they refuse answered once as `PROVIDER_CATALOG_CONFLICT` by the first rule it breaks.
 * The answer holds the packages admitted, each with `directory: null` since none has one, the packages refused, each
 * with the engine ids its composed row names, and the register with the admitted packages' grants, the one to compose
 * with. Each refused package is logged by its sentence and each admitted one by its engines, under the route
 * `library-admission` (./admission-log). Nothing is registered in the loader's registry, which only boot's admission
 * uses.
 *
 * The composed digest keys the grant rows and is answered with the package; it is data, and verifies nothing at run
 * time. A record's manifest equal to the composed one is a consistency check between two values the library's build
 * wrote.
 */
import type { GrantRegister } from "@/lib/grant-register";
import { awaitWithin } from "@libredb/provider-sdk/calls";
import { callDeadline } from "@/lib/provider-host/core/call-deadline";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { types } from "node:util";
import {
  type AdmittedForCatalog,
  catalogConflicts,
  conflictHolders,
  type GrantedPackage,
  type RefusedForCatalog,
  sortedConflicts,
} from "@/lib/db/server-catalog-compose";
import { STUDIO_HELD_NAMES } from "@/lib/db/studio-held-names";
import { logAdmitted, logRefusal } from "./admission-log";
import {
  type AdmittedProviderRecord,
  admitManifestValue,
  admitRecord,
  checkServedNames,
  hostManifestValidator,
  Refused,
} from "./admission-record";
import { withManifestGrants } from "./manifest-grants";
import {
  admissionRefusal,
  catalogConflictRefusal,
  LOADER_REFUSAL_REASONS,
  type PackageName,
  type PackageRefusal,
} from "./provider-refusals";

/** The route every log line of the composed admission names. */
const ROUTE = "library-admission";

/** A package the library's build composed: what its stage step admitted, as data and a literal import of its entry. */
export interface ComposedPackage {
  readonly name: string;
  readonly version: string;
  /** The digest its lock entry pins, which the stage step's admission verified against the bytes the build ships. */
  readonly digest: string;
  /** The engine ids its lock entry names, which a refused package's engines are answered unavailable by. */
  readonly engines: readonly string[];
  /** The JSON value of its `libredb-provider.json`. */
  readonly manifest: unknown;
  /** Imports its entry and answers the module's namespace. */
  readonly load: () => Promise<unknown>;
}

/** What a load that settled after its deadline came to: never the fulfilled value; the thrown value on a rejection. */
export interface ComposedLateSettle {
  readonly outcome: "fulfilled" | "rejected";
  readonly cause?: unknown;
}

/** What the composed admission needs besides the packages. */
export interface ComposedAdmissionOptions {
  /** How long one package's `load` may take, a whole number of milliseconds. */
  readonly deadlineMs: number;
  /** The grant register the admitted packages' manifest grants are added to. */
  readonly register: GrantRegister;
  /** The port a load that settled after its deadline reaches, once. */
  readonly onLateSettle: (pkg: PackageName, settle: ComposedLateSettle) => void;
}

/** A package the composed admission refused, as the composer reads it, with its refusal and any thrown value. */
export interface ComposedRefusal extends RefusedForCatalog {
  readonly refusal: PackageRefusal;
  /** The value its load threw, on `import-threw` only, for the host's log; never in the sentence. */
  readonly cause?: unknown;
}

/** What the composed admission answers. */
export interface ComposedAdmission {
  readonly admitted: readonly AdmittedForCatalog[];
  readonly refused: readonly ComposedRefusal[];
  /** `options.register` with each admitted package's manifest grants: the one to compose with. */
  readonly register: GrantRegister;
}

/** The provider loader's reason for a namespace whose `default` is no plain record (src/lib/provider-loader). */
type NamespaceReason = (typeof LOADER_REFUSAL_REASONS)[number];

/**
 * The loader's refusal reason for `namespace`, or undefined when its `default` is a plain record: no own `default` is
 * `default-missing`; a `default` that is no object, a Proxy, an array or an object whose prototype is neither
 * `Object.prototype` nor null is `not-a-record`; one with an own `__esModule` is `interop-wrapper`. A Proxy is refused
 * before its prototype is read, so none of its traps runs.
 */
function namespaceReason(namespace: unknown): NamespaceReason | undefined {
  if (typeof namespace !== "object" || namespace === null || !Object.hasOwn(namespace, "default")) {
    return "default-missing";
  }
  const value = (namespace as { readonly default: unknown }).default;
  if (typeof value !== "object" || value === null || types.isProxy(value) || Array.isArray(value)) {
    return "not-a-record";
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return "not-a-record";
  if (Object.hasOwn(value, "__esModule")) return "interop-wrapper";
  return undefined;
}

/**
 * The namespace `pkg.load()` answers within `deadlineMs`.
 *
 * @throws {Refused} `import-threw` with the thrown value as its cause, or `deadline-passed`.
 */
async function loadWithin(
  pkg: ComposedPackage,
  deadlineMs: number,
  onLateSettle: ComposedAdmissionOptions["onLateSettle"],
): Promise<unknown> {
  const named: PackageName = { name: pkg.name, version: pkg.version };
  const { signal, release } = callDeadline(Date.now() + deadlineMs);
  // A load that throws before it answers a promise rejects the same way as one that rejects.
  const answer = new Promise<unknown>((resolve) => resolve(pkg.load()));
  try {
    return await awaitWithin(answer, signal, (late) =>
      onLateSettle(
        named,
        late.kind === "answered"
          ? Object.freeze({ outcome: "fulfilled" })
          : Object.freeze({ outcome: "rejected", cause: late.error }),
      ),
    );
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      throw new Refused(admissionRefusal(named, { code: "PROVIDER_LOAD_FAILED", rule: "deadline-passed" }));
    }
    throw new Refused(admissionRefusal(named, { code: "PROVIDER_LOAD_FAILED", rule: "import-threw" }), error);
  } finally {
    release();
  }
}

/** Studio's record of `pkg`, admitted by every step of the module's docblock but the set rules. */
async function admitComposed(
  pkg: ComposedPackage,
  validator: ReturnType<typeof hostManifestValidator>,
  options: ComposedAdmissionOptions,
): Promise<AdmittedProviderRecord> {
  const named: PackageName = { name: pkg.name, version: pkg.version };
  const manifest = admitManifestValue(named, pkg.manifest, validator, STUDIO_HELD_NAMES);
  checkServedNames(named, manifest);
  const namespace = await loadWithin(pkg, options.deadlineMs, options.onLateSettle);
  const reason = namespaceReason(namespace);
  if (reason !== undefined) {
    throw new Refused(admissionRefusal(named, { code: "PROVIDER_LOAD_FAILED", rule: reason }));
  }
  return admitRecord(named, manifest, (namespace as { readonly default: object }).default);
}

/** The package `refusal` names, as the composer reads it, with `engines`, its composed engine ids. */
function refusedOf(refusal: PackageRefusal, engines: readonly string[], cause?: unknown): ComposedRefusal {
  return Object.freeze({
    name: refusal.name,
    version: refusal.version,
    engines,
    code: refusal.code,
    refusal,
    ...(cause === undefined ? {} : { cause }),
  });
}

/**
 * Admits each of `packages`, the ones the library's build composed, and runs the catalog's set rules over those
 * admitted; see the module's docblock.
 *
 * @throws {Error} Naming the package and its version, where the register's code rules refuse a row of its manifest
 * grants.
 */
export async function composedAdmission(
  packages: readonly ComposedPackage[],
  options: ComposedAdmissionOptions,
): Promise<ComposedAdmission> {
  const validator = hostManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
  let register = options.register;
  const refused: ComposedRefusal[] = [];
  const admitted: { readonly pkg: ComposedPackage; readonly serving: AdmittedForCatalog }[] = [];
  for (const pkg of packages) {
    let record: AdmittedProviderRecord;
    try {
      // One at a time, in the order composed: each deadline is its own package's, and the log follows that order.
      // oxlint-disable-next-line no-await-in-loop -- each load runs after the one before, on purpose.
      record = await admitComposed(pkg, validator, options);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      logRefusal(ROUTE, error.refusal, error.cause);
      refused.push(refusedOf(error.refusal, pkg.engines, error.cause));
      continue;
    }
    register = withManifestGrants(
      register,
      { name: pkg.name, version: pkg.version, digest: pkg.digest },
      record.manifest,
    );
    admitted.push({
      pkg,
      serving: Object.freeze({
        name: pkg.name,
        version: pkg.version,
        digest: pkg.digest,
        directory: null,
        bundled: true,
        manifest: record.manifest,
        record,
      }),
    });
  }
  const claimants = admitted.map(({ serving }) => serving);
  const conflictsOf = (packages: readonly GrantedPackage[]) => catalogConflicts(packages, register);
  const conflicts = sortedConflicts(conflictsOf(claimants));
  const kept: AdmittedForCatalog[] = [];
  for (const { pkg, serving } of admitted) {
    // The first rule a package breaks names its refusal; conflicts are sorted by name, then by rule.
    const conflict = conflicts.find(({ name }) => name === pkg.name);
    if (conflict !== undefined) {
      const refusal = catalogConflictRefusal(pkg, conflict.rule, conflictHolders(conflict, claimants, conflictsOf));
      logRefusal(ROUTE, refusal);
      refused.push(refusedOf(refusal, pkg.engines));
      continue;
    }
    logAdmitted(
      ROUTE,
      pkg,
      serving.manifest.engines.map(({ id }) => id),
    );
    kept.push(serving);
  }
  return Object.freeze({ admitted: Object.freeze(kept), refused: Object.freeze(refused), register });
}
