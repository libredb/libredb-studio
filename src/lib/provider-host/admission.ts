/**
 * Admission: the step that decides whether a package that passed its lock (`./providers-lock`) is imported, and
 * registers Studio's record of a package boot keeps. It runs in
 * Studio's code with Studio's copy of the SDK, never in the loader, and it is the only module of Studio that calls the
 * loader's `loadPackage` and `registerAdmitted`.
 *
 * `admitPackage(pkg, options)` answers the package admitted or its first refusal, in this order:
 *
 * 1. the manifest, `libredb-provider.json`, read as bytes within its byte cap, its SHA-256 the listing's the lock read
 *    verified (`PROVIDER_DIGEST_MISMATCH` otherwise), and a JSON object (`PROVIDER_SCHEMA_INVALID` at the top level
 *    otherwise);
 * 2. its contract: one of the envelope's form other than `HOST_CONTRACT` is `PROVIDER_CONTRACT_UNSUPPORTED` before the
 *    schema is applied, and the sentence names Studio's contract, never the manifest's;
 * 3. the SDK's validator, the schema then its code rules, the same rules Studio's generator admits its own
 *    declarations by, and the rules of a whole manifest, a migration DDL function name held to the SDK's vocabulary of
 *    Studio's shared migration DDL functions among them (`PROVIDER_SCHEMA_INVALID`, the first refusal's
 *    rule and pointer and the count of the rest, never a key), then the names only Studio's tables give meaning to, each engine's query language, Monaco
 *    language and, where the engine states SQL text, formatter language held to the tables the caller hands in
 *    (`./held-names`), each SQL writing function name held to the SDK's vocabulary of Studio's shared SQL writing
 *    functions (`./sql-writing-names`): a name none holds is `PROVIDER_SCHEMA_INVALID`,
 *    `value-not-allowed` at its pointer with the count of the other such names, the answer the schema gave while it
 *    listed Studio's names, never the name; the manifest admitted is deep-frozen. A query dialect is the engine's own
 *    name, held by nothing here: the catalog's set rules refuse a dialect or tab type another package
 *    states or Studio's held editor tables hold when boot composes the catalog; an explain format is the
 *    package's own name too, admitted by its form;
 * 4. its engine ids and its name: the package name Studio itself is published under (`STUDIO_PACKAGE_NAME` in
 *    ./admission-record, `legacy-package`), an engine id that is an own key of `Object.prototype` (a table keyed by plain object would
 *    answer an inherited member for it), one a package admitted earlier in this process serves, and a package name
 *    registered earlier, each `PROVIDER_ID_COLLISION`; the last two are checked again right before registration
 *    (`registerAdmission`), since another package may register while this one imports;
 * 5. its entry, an ES module: `.mjs`, or `.js` whose nearest package.json inside the package, read and bound to the
 *    listing like the manifest, declares `"type": "module"` (`PROVIDER_MODULE_FORMAT` otherwise); the lookup stops at a
 *    directory named `node_modules`, as Node.js's package scope lookup does, so a `.js` entry below one is CommonJS
 *    unless a package.json under it says otherwise; a module's syntax is never read to decide;
 * 6. no TypeScript file: a file whose name ends in `.ts`, `.mts`, `.cts` or `.tsx` in any letter case, a declaration
 *    file (`.d.ts`, `.d.mts`, `.d.cts`) among them, judged on the listing alone (`PROVIDER_MODULE_FORMAT`,
 *    `typescript-module`), since Bun maps an extensionless, a `.d` and a `.js` specifier onto a TypeScript file and
 *    Node.js's type stripping loads an import Bun's scanner drops, so a TypeScript file could run unseen on either
 *    runtime; a package of this contract is a JavaScript bundle (`isTypeScriptFile`);
 * 7. its import closure (`./provider-closure`), over the import record its lock entry gives (`PROVIDER_LOAD_FAILED`,
 *    `closure-outside`);
 * 8. native addons (`PROVIDER_NATIVE_UNSUPPORTED`), as `options.nativeAddons` says. Under `"refused"`, which boot
 *    passes for the operator's providers directory, a `.node` file in any letter case (`isNativeAddonFile`,
 *    `native-file`) and a manifest declaring `runtime.native` (`declaresNativePackages`, `native-declared`) are refused,
 *    since a third-party package's native code is not admitted (DESIGN Q15, open). Under `"declared"`, which boot passes
 *    for Studio's bundled providers directory alone (owner, 2026-12-05: a native addon is admitted only in a package
 *    Studio itself ships, the same code that ran from Studio's own node_modules before its engine moved into a
 *    package), a package whose manifest declares `runtime.native` may hold the `.node` files its targets name as their
 *    `file` (`declaredNativeFiles`), compared as written, and no other (`native-undeclared`); a declared file may be
 *    absent, since each channel's bundled step keeps only its own targets' addons; a `.node` file in a package that
 *    declares no `runtime.native` is `native-file` as in the operator's directory;
 * 9. the import, by the loader under the caller's deadline; a loader refusal is `PROVIDER_LOAD_FAILED` with the
 *    loader's reason, and the thrown value of `import-threw` is answered as `cause`, for the host's log only;
 * 10. the record's manifest equal to the file's: compared by own data properties of plain objects and arrays, key order
 *    aside, by an iterative walk that follows the file's value, refusing a Proxy before it is read and an accessor
 *    without calling it (`PROVIDER_RECORD_INVALID`, `manifest-differs`);
 * 11. the implementation and its four segments, and the function table and each engine's table in it, none a Proxy
 *    (`record-proxy`), since the SDK's check would run a nested Proxy's traps;
 * 12. the SDK's `checkProviderModule` (`PROVIDER_RECORD_INVALID`, the first refusal's rule and the count of the rest),
 *    which holds the function table to the names the manifest states both ways;
 * 13. the implementation and its segments frozen in place, and Studio's own record of them answered:
 *    `{ contract, manifest, impl, functions }` with the manifest Studio validated and froze, and `functions` Studio's own
 *    copy of the function table, a frozen null-prototype record holding, for each engine the manifest declares, a frozen
 *    null-prototype record of the functions its table exports, read by their descriptors after the check, so a write to
 *    the package's own table after admission, and a name an object inherits, are never called.
 *
 * Admission registers nothing. Boot (`./boot`) admits every package of the lock, runs the server catalog's set rules over
 * all of them, and only then calls `registerAdmission` for each package the rules keep, which checks the registered
 * engine ids and package names again as in step 4 (`PROVIDER_ID_COLLISION`) and registers the record once under the
 * package's name, with no `await` between the check and the registration. So the loader's registry and the server's
 * engine catalog name the same packages.
 *
 * No step before the import runs any of the package's code. `admitUnloaded(pkg, options)` runs steps 1 to 8 and answers
 * the manifest, for a package none of whose engines is in use; `readVerifiedManifest(pkg, options)` runs steps 1 to 3
 * alone, for a package already refused. A package refused after its import has run its top level,
 * is never registered and serves no engine. The entry module is read by the runtime's loader, not by admission, so a
 * change to it after the lock's read is not seen; the providers directory must be writable only by the operator.
 * Admission grants no claim: every claim of its engines is read at its restrictive value where no register row
 * grants it, whatever the manifest requests, and the server catalog's composer reads that row. It reads
 * no table keyed by engine id: a function name is read for its form by the schema, a name in `sqlWriting` or
 * `migrationDdl` also against the SDK's vocabulary of Studio's shared SQL writing or migration DDL functions, and a name
 * at a slot of the function table also against the slots Studio binds; the held names are tables keyed by name that
 * boot hands in. The function table's names are bound to the package's exports by the SDK's check, and Studio calls one
 * only through `callPackageFunction` (./package-functions), by the name the manifest states at a slot it binds.
 *
 * The steps that read no file, the manifest's value in steps 1 to 3, the names of step 4 but the registry's, and steps 10
 * to 13, are ./admission-record's, which the published library's composed admission (./composed-admission) runs too,
 * so both refuse a package by the same rules.
 *
 * A host defect is thrown, never answered as a refusal: a validator for another contract than `HOST_CONTRACT`, a
 * loader option out of its range (the loader's TypeError), and a filesystem error without an errno code.
 */
import { createHash } from "node:crypto";
import * as path from "node:path";
import { admitted, type LateSettle, loadPackage, registerAdmitted } from "@libredb/provider-loader";
import type { ManifestValidator, ProviderManifest } from "@libredb/provider-sdk/manifest";
import {
  type AdmittedProviderRecord,
  admitManifestValue,
  admitRecord,
  checkServedNames,
  HOST_CONTRACT,
  isObject,
  ownData,
  Refused,
} from "./admission-record";
import type { HeldNames } from "./held-names";
import {
  type ArtifactFile,
  decodeJson,
  MANIFEST_BYTE_CAP,
  MANIFEST_FILE_NAME,
  PACKAGE_JSON_BYTE_CAP,
  readBoundedFile,
} from "./provider-artifact";
import { packageRefusal } from "./lock-refusals";
import { closureOutside } from "./provider-closure";
import { admissionRefusal, admittedCollisionRefusal, type PackageName, type PackageRefusal } from "./provider-refusals";
import type { VerifiedPackage } from "./providers-lock";

export { type AdmittedProviderRecord, hostManifestValidator } from "./admission-record";

/** A TypeScript file by its extension, in any letter case, a declaration file among them. */
const TYPESCRIPT_FILE = /\.(?:[mc]?ts|tsx)$/i;

/**
 * Whether the artifact path `file` is a TypeScript file, a declaration file among them, which admission refuses
 * (step 6). The pack step (scripts/providers-pack.ts) asks it of every file of a built package, to name each one.
 */
export function isTypeScriptFile(file: string): boolean {
  return TYPESCRIPT_FILE.test(file);
}

/** Whether the artifact path `file` is a native addon, a `.node` file in any letter case, refused at step 8. */
export function isNativeAddonFile(file: string): boolean {
  return file.toLowerCase().endsWith(".node");
}

/**
 * Whether a manifest's `runtime` declares native packages, `runtime.native`, which admission refuses in the operator's
 * providers directory (step 8).
 */
function declaresNativePackages(runtime: object): boolean {
  return Object.hasOwn(runtime, "native");
}

/**
 * The package-relative paths of the native addons a manifest's `runtime` declares, each `runtime.native[].targets[].file`
 * that is a string, as written. It reads a manifest's value before or without the schema (the pack step reads the
 * built manifest before admission does), so any other shape declares no file; admission reads it of a manifest the
 * validator admitted.
 */
export function declaredNativeFiles(runtime: object): ReadonlySet<string> {
  const files = new Set<string>();
  const native = ownData(runtime, "native")?.value;
  if (!Array.isArray(native)) return files;
  for (const nativePackage of native) {
    const targets = isObject(nativePackage) ? ownData(nativePackage, "targets")?.value : undefined;
    if (!Array.isArray(targets)) continue;
    for (const target of targets) {
      const file = isObject(target) ? ownData(target, "file")?.value : undefined;
      if (typeof file === "string") files.add(file);
    }
  }
  return files;
}

/**
 * Which native addons admission admits (step 8): `"declared"`, the `.node` files a package's manifest declares under
 * `runtime.native`, for a package of Studio's bundled providers directory; `"refused"`, none, for the operator's.
 */
type NativeAddonAdmission = "declared" | "refused";

/** What admission needs besides the package. */
export interface AdmissionOptions {
  /** From `hostManifestValidator`, compiled once per boot. */
  readonly validator: ManifestValidator;
  /** The names a package engine's languages and formatter language must be one of. */
  readonly heldNames: HeldNames;
  /** The loader's import deadline, a whole number of milliseconds. */
  readonly deadlineMs: number;
  /** The loader's port for an import that settles after its refusal. */
  readonly onLateSettle: (settle: LateSettle) => void;
  /** Which native addons step 8 admits: `"declared"` for Studio's bundled providers directory alone. */
  readonly nativeAddons: NativeAddonAdmission;
}

/** A package admitted, or refused with its first refusal. */
export type PackageAdmission =
  | {
      readonly admitted: true;
      readonly name: string;
      readonly version: string;
      readonly engines: readonly string[];
      readonly manifest: ProviderManifest;
      readonly record: AdmittedProviderRecord;
    }
  | {
      readonly admitted: false;
      readonly name: string;
      readonly version: string;
      readonly refusal: PackageRefusal;
      /** The value the entry threw, on `import-threw` only, for the host's log; never in the sentence. */
      readonly cause?: unknown;
    };

/**
 * The bytes of the listed file `file` of `pkg` within `cap`, its SHA-256 the listing's; `over-cap` when it is longer
 * than `cap`. Nothing at the path, another kind of file, or other bytes is `digest-differs`, since the file changed
 * after the lock's read; any other filesystem error is `artifact-unreadable` naming its errno.
 */
function readListed(pkg: VerifiedPackage, file: ArtifactFile, cap: number): Buffer | "over-cap" {
  const read = readBoundedFile(path.join(pkg.directory, ...file.path.split("/")), cap);
  if (!read.ok) {
    if (read.failure === "over-cap") return "over-cap";
    if (read.failure === "unreadable") {
      throw new Refused(
        packageRefusal(pkg, { code: "PROVIDER_DIGEST_MISMATCH", rule: "artifact-unreadable", errno: read.errno }),
      );
    }
    throw new Refused(packageRefusal(pkg, { code: "PROVIDER_DIGEST_MISMATCH", rule: "digest-differs" }));
  }
  if (createHash("sha256").update(read.bytes).digest("hex") !== file.sha256) {
    throw new Refused(packageRefusal(pkg, { code: "PROVIDER_DIGEST_MISMATCH", rule: "digest-differs" }));
  }
  return read.bytes;
}

/** The listed file at `relative`, or undefined. */
function listed(pkg: VerifiedPackage, relative: string): ArtifactFile | undefined {
  return pkg.files.find((file) => file.path === relative);
}

/**
 * The package's manifest, read, bound to the listing, admitted by the validator, by `heldNames`, by the shared SQL
 * writing vocabulary and by the function table slots Studio binds, deep-frozen.
 */
function admitManifest(pkg: VerifiedPackage, validator: ManifestValidator, heldNames: HeldNames): ProviderManifest {
  const file = listed(pkg, MANIFEST_FILE_NAME);
  // The lock's read read the manifest within its cap, so an unlisted or longer one changed since.
  const bytes = file === undefined ? undefined : readListed(pkg, file, MANIFEST_BYTE_CAP);
  if (bytes === undefined || bytes === "over-cap") {
    throw new Refused(packageRefusal(pkg, { code: "PROVIDER_DIGEST_MISMATCH", rule: "digest-differs" }));
  }
  return admitManifestValue(pkg, decodeJson(bytes)?.value, validator, heldNames);
}

/** The engine ids of the records admitted so far in this process; only admission registers, so each is Studio's. */
function registeredEngineIds(): Set<string> {
  const ids = new Set<string>();
  for (const { record } of admitted()) {
    for (const engine of (record as AdmittedProviderRecord).manifest.engines) ids.add(engine.id);
  }
  return ids;
}

/** Refuses an engine id or a package name already served. */
function checkServed(pkg: VerifiedPackage, manifest: ProviderManifest): void {
  checkServedNames(pkg, manifest);
  const collision = registeredCollision(pkg, manifest);
  if (collision !== undefined) throw new Refused(collision);
}

/**
 * The refusal of an engine id or a package name a package registered in this process serves, or undefined. Admission
 * reads it before the import, and `registerAdmission` again right before it registers, with no `await` between that read
 * and `registerAdmitted`, so two packages registered in one process never serve one engine id or share one name.
 */
function registeredCollision(pkg: PackageName, manifest: ProviderManifest): PackageRefusal | undefined {
  const ids = manifest.engines.map((engine) => engine.id);
  const registered = registeredEngineIds();
  if (ids.some((id) => registered.has(id))) return admittedCollisionRefusal(pkg, "registered-engine");
  if (admitted().some((record) => record.name === pkg.name)) {
    return admittedCollisionRefusal(pkg, "registered-package");
  }
  return undefined;
}

/**
 * Refuses an entry that is not an ES module: an `.mjs` is one, and a `.js` only when the nearest package.json from its
 * directory up to the package's root, or up to a directory named `node_modules`, declares `"type": "module"`.
 */
function checkEntryFormat(pkg: VerifiedPackage, entry: string): void {
  if (entry.endsWith(".mjs")) return;
  const scope = nearestPackageJson(pkg, entry);
  if (scope === undefined) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_MODULE_FORMAT", rule: "entry-commonjs" }));
  }
  const bytes = readListed(pkg, scope, PACKAGE_JSON_BYTE_CAP);
  const value = bytes === "over-cap" ? undefined : decodeJson(bytes)?.value;
  if (!isObject(value)) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_MODULE_FORMAT", rule: "package-scope-unreadable" }));
  }
  if (ownData(value, "type")?.value !== "module") {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_MODULE_FORMAT", rule: "entry-commonjs" }));
  }
}

/**
 * The listed package.json nearest the entry at `entry`, from its directory up to the package's root; none once the walk
 * reaches a directory named `node_modules`, where Node.js's package scope lookup stops without reading one.
 */
function nearestPackageJson(pkg: VerifiedPackage, entry: string): ArtifactFile | undefined {
  for (let directory = path.posix.dirname(entry); ; directory = path.posix.dirname(directory)) {
    if (path.posix.basename(directory) === "node_modules") return undefined;
    const found = listed(pkg, directory === "." ? "package.json" : `${directory}/package.json`);
    if (found !== undefined || directory === ".") return found;
  }
}

/**
 * Refuses a package whose listing holds a TypeScript file, a declaration file among them, whatever its imports: Bun
 * maps an extensionless, a `.d` and a `.js` specifier onto a TypeScript file and runs it, and Node.js's type stripping
 * loads an import Bun's scanner drops, so the record cannot hold every import a TypeScript file makes.
 */
function checkTypeScript(pkg: VerifiedPackage): void {
  if (pkg.files.some((file) => isTypeScriptFile(file.path))) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_MODULE_FORMAT", rule: "typescript-module" }));
  }
}

/** Refuses the native addons step 8 does not admit under `nativeAddons`; see the module's docblock. */
function checkNativeAddons(pkg: VerifiedPackage, manifest: ProviderManifest, nativeAddons: NativeAddonAdmission): void {
  const addons = pkg.files.filter((file) => isNativeAddonFile(file.path));
  const declares = declaresNativePackages(manifest.runtime);
  if (nativeAddons === "declared" && declares) {
    const declared = declaredNativeFiles(manifest.runtime);
    if (addons.some((file) => !declared.has(file.path))) {
      throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_NATIVE_UNSUPPORTED", rule: "native-undeclared" }));
    }
    return;
  }
  if (addons.length > 0) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_NATIVE_UNSUPPORTED", rule: "native-file" }));
  }
  if (declares) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_NATIVE_UNSUPPORTED", rule: "native-declared" }));
  }
}

/** What the steps before the import read besides the package. */
type FileOptions = Pick<AdmissionOptions, "validator" | "heldNames" | "nativeAddons">;

/** Steps 1 to 8 of the admission of `pkg`, which run none of its code; every refusal is thrown as `Refused`. */
function admitFiles(pkg: VerifiedPackage, options: FileOptions): ProviderManifest {
  const manifest = admitManifest(pkg, options.validator, options.heldNames);
  checkServed(pkg, manifest);
  checkEntryFormat(pkg, manifest.runtime.entry);
  checkTypeScript(pkg);
  if (closureOutside(pkg.imports)) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_LOAD_FAILED", rule: "closure-outside" }));
  }
  checkNativeAddons(pkg, manifest, options.nativeAddons);
  return manifest;
}

/** The admission of `pkg`, before its answer is built; every refusal is thrown as `Refused`. */
async function admit(pkg: VerifiedPackage, options: AdmissionOptions): Promise<AdmittedProviderRecord> {
  const manifest = admitFiles(pkg, options);
  const loaded = await loadPackage(pkg.entryFile, {
    deadlineMs: options.deadlineMs,
    onLateSettle: options.onLateSettle,
  });
  if (!loaded.loaded) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_LOAD_FAILED", rule: loaded.reason }), loaded.cause);
  }
  return admitRecord(pkg, manifest, loaded.record);
}

/**
 * Admits the package `pkg`, which its lock read verified, and answers Studio's record of it, unregistered; or answers
 * its first refusal, naming the package by name and version and nothing it holds.
 *
 * @throws {TypeError} When `options.validator` serves another contract than `HOST_CONTRACT`, before any file is read.
 */
export async function admitPackage(pkg: VerifiedPackage, options: AdmissionOptions): Promise<PackageAdmission> {
  if (options.validator.contract !== HOST_CONTRACT) {
    throw new TypeError(
      `admitPackage: the validator serves provider contract ${options.validator.contract}, and this Studio serves ${HOST_CONTRACT}`,
    );
  }
  const named: PackageName = { name: pkg.name, version: pkg.version };
  try {
    const record = await admit(pkg, options);
    return Object.freeze({
      admitted: true,
      ...named,
      engines: pkg.engines,
      manifest: record.manifest,
      record,
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return Object.freeze({
      admitted: false,
      ...named,
      refusal: error.refusal,
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    });
  }
}

/** The manifest of a package its lock verified, read without an import, or why it cannot be read. */
export type VerifiedManifest =
  | { readonly read: true; readonly manifest: ProviderManifest }
  | { readonly read: false; readonly refusal: PackageRefusal };

/** The manifest `read` answers, or the refusal it throws. */
function manifestOf(read: () => ProviderManifest): VerifiedManifest {
  try {
    return Object.freeze({ read: true, manifest: read() });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return Object.freeze({ read: false, refusal: error.refusal });
  }
}

/**
 * The manifest of `pkg`, which its lock read verified, by steps 1 to 3 of the admission alone, with the lock's digest
 * vouching for it and none of the package's code run; or the refusal of the first of those steps it fails. Boot reads
 * it of a package it refused, for how the connection fields of its engines are stored (./boot).
 */
export function readVerifiedManifest(
  pkg: VerifiedPackage,
  options: Pick<AdmissionOptions, "validator" | "heldNames">,
): VerifiedManifest {
  return manifestOf(() => admitManifest(pkg, options.validator, options.heldNames));
}

/**
 * The manifest of `pkg`, which its lock read verified, by every step of the admission before the import, with none of
 * the package's code run; or the refusal of the first of those steps it fails, the one `admitPackage` answers. Boot
 * reads it of a package none of whose engines is in use (./boot). What only an import shows, steps 9 to 13, is not
 * judged.
 */
export function admitUnloaded(pkg: VerifiedPackage, options: FileOptions): VerifiedManifest {
  return manifestOf(() => admitFiles(pkg, options));
}

/** A package admission admitted. */
export type AdmittedPackage = Extract<PackageAdmission, { readonly admitted: true }>;

/**
 * Registers Studio's record of `admission` in the loader's registry under the package's name, once boot's set rules
 * kept it; or answers `PROVIDER_ID_COLLISION` when a package registered in this process meanwhile serves one of its
 * engine ids (`registered-engine`) or has its name (`registered-package`), and registers nothing. The check and the
 * registration run with no `await` between them.
 */
export function registerAdmission(admission: AdmittedPackage): PackageRefusal | undefined {
  const collision = registeredCollision(admission, admission.manifest);
  if (collision !== undefined) return collision;
  registerAdmitted(admission.name, admission.record);
  return undefined;
}
