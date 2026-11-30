/**
 * The half of a provider package's admission that reads no file: its manifest's value, its served names and its
 * record. Both admissions run it, each after its own first steps: boot's admission of a providers directory
 * (`admitPackage` in ./admission), after it read the manifest's bytes bound to the lock's listing and before and after
 * the loader imports the entry; and the published library's composed admission (./composed-admission), over the
 * manifest value and the namespace its build composed. So both refuse a package by the same rules, with the same codes
 * and sentences.
 *
 * - `admitManifestValue(pkg, value, validator, heldNames)`: a JSON object (`PROVIDER_SCHEMA_INVALID` at the top level
 *   otherwise); a contract of the envelope's form other than `HOST_CONTRACT` is `PROVIDER_CONTRACT_UNSUPPORTED` before
 *   the schema is applied; the SDK's validator (`PROVIDER_SCHEMA_INVALID`, the first refusal's rule and pointer and the
 *   count of the rest, never a key); then the names only Studio's tables give meaning to (`./held-names`) and each SQL
 *   writing function name held to the SDK's vocabulary of Studio's shared SQL writing functions
 *   (`./sql-writing-names`), and a name stated at a slot of the function table Studio binds no function for
 *   (`./bound-function-slots`), a name none holds and a name at such a slot `value-not-allowed` at its pointer; the
 *   manifest admitted is deep-frozen. It reads only the manifest, so each admission runs it before any package code.
 * - `checkServedNames(pkg, manifest)`: an engine id the legacy adapter serves (`LEGACY_ENGINE_IDS`), the package name
 *   the legacy adapter serves them under (`LEGACY_SOURCE_NAME`, `legacy-package`), and an engine id that is an own key
 *   of `Object.prototype` (`inherited-name`), each `PROVIDER_ID_COLLISION`. The registry's collisions are boot's own
 *   (./admission), since only boot registers in the loader's registry.
 * - `admitRecord(pkg, manifest, record)`: the record's manifest equal to `manifest` (`PROVIDER_RECORD_INVALID`,
 *   `manifest-differs`), compared by own data properties of plain objects and arrays without calling a getter or a
 *   trap; the implementation and its four segments, and the function table and each engine's table in it, none a
 *   Proxy (`record-proxy`); the SDK's `checkProviderModule` (`PROVIDER_RECORD_INVALID`, the first refusal's rule and
 *   the count of the rest), which holds the function table to the names the manifest states both ways; the
 *   implementation and its segments frozen in place, and Studio's own record of them answered:
 *   `{ contract, manifest, impl, functions }`, `functions` Studio's own frozen null-prototype copy of the function
 *   table (`functionTableCopy`), so a write to the package's own table after admission, and a name an object
 *   inherits, are never called.
 *
 * Every refusal is thrown as `Refused`, which each admission catches and answers. It imports no filesystem module and
 * no loader, so the published library's providers entry carries it without either.
 */
import { types } from "node:util";
import {
  checkProviderModule,
  PROVIDER_CONTRACT,
  type ProviderFunction,
  type ProviderFunctions,
  type ProviderImpl,
  readFunctionSlots,
} from "@libredb/provider-sdk/calls";
import {
  compileManifestValidator,
  type ManifestValidator,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import { unboundFunctionPointers } from "./bound-function-slots";
import { type HeldNames, unheldNamePointers } from "./held-names";
import { LEGACY_ENGINE_IDS, LEGACY_SOURCE_NAME } from "./legacy-adapter/identity";
import {
  admissionRefusal,
  admittedCollisionRefusal,
  bundledEngineRefusal,
  contractRefusal,
  definitionRefusal,
  type PackageName,
  type PackageRefusal,
  schemaRefusal,
} from "./provider-refusals";
import { unsharedSqlWritingPointers } from "./sql-writing-names";

/** The provider contract this Studio serves: the SDK's `PROVIDER_CONTRACT` and its schema's, held equal by a test. */
export const HOST_CONTRACT = "0.1";

/** How long the import of one package's entry may take, in milliseconds, in both admissions. */
export const PROVIDER_IMPORT_DEADLINE_MS = 10_000;

/** The envelope's form of a contract, `MAJOR.MINOR`. */
const CONTRACT_FORM = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

/** The implementation's segments, each read by its descriptor and frozen once admitted. */
const IMPL_SEGMENTS = ["console", "objects", "maintenance", "monitoring"] as const;

/**
 * The manifest validator each admission compiles once, from the bytes of the SDK's `manifest.schema.json`.
 *
 * @throws {ManifestSchemaDigestError} For any bytes but the schema the SDK was built with.
 */
export function hostManifestValidator(schemaBytes: Uint8Array): ManifestValidator {
  return compileManifestValidator(schemaBytes);
}

/** Studio's record of an admitted package, the one a session of its engines opens on. */
export interface AdmittedProviderRecord {
  readonly contract: typeof PROVIDER_CONTRACT;
  readonly manifest: ProviderManifest;
  /** The implementation `checkProviderModule` proved, the one every session of the package opens on. */
  readonly impl: ProviderImpl<unknown>;
  /**
   * Studio's own copy of the package's function table: for each engine the manifest declares, the functions its table
   * exports by the names the manifest states, an empty record for an engine that names none.
   */
  readonly functions: ProviderFunctions;
}

/** Thrown inside an admission to answer a refusal; the admission catches it and answers the refusal. */
export class Refused {
  constructor(
    readonly refusal: PackageRefusal,
    /** The value the entry threw, on `import-threw` only, for the host's log; never in the sentence. */
    readonly cause?: unknown,
  ) {}
}

/** `value` frozen with every object and array it holds, by an iterative walk, so no depth exhausts the stack. */
function deepFreeze<T>(value: T): T {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null || Object.isFrozen(next)) continue;
    Object.freeze(next);
    for (const member of Object.values(next)) pending.push(member);
  }
  return value;
}

/** Whether `value` is a JSON object: not null, not an array. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value of the own data property `key` of `target`, or undefined for an accessor or none; no getter is called. */
export function ownData(target: object, key: string): { readonly value: unknown } | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  return descriptor !== undefined && "value" in descriptor ? { value: descriptor.value } : undefined;
}

/**
 * The manifest value `value` of `pkg`, admitted by the validator, by `heldNames`, by the shared SQL writing
 * vocabulary and by the function table slots Studio binds, deep-frozen; see the module's docblock.
 *
 * @throws {Refused} With the package's first refusal.
 */
export function admitManifestValue(
  pkg: PackageName,
  value: unknown,
  validator: ManifestValidator,
  heldNames: HeldNames,
): ProviderManifest {
  if (!isObject(value)) throw new Refused(schemaRefusal(pkg, "wrong-type", "", 0));
  const contract = Object.hasOwn(value, "contract") ? value.contract : undefined;
  if (typeof contract === "string" && CONTRACT_FORM.test(contract) && contract !== HOST_CONTRACT) {
    throw new Refused(contractRefusal(pkg, HOST_CONTRACT));
  }
  const verdict = validator.validate(value);
  if (!verdict.admitted) {
    const [first] = verdict.refusals;
    if (first === undefined)
      throw new Error("admitPackage: the manifest validator refused a manifest without a refusal");
    if (first.code === "PROVIDER_CONTRACT_UNSUPPORTED") throw new Refused(contractRefusal(pkg, HOST_CONTRACT));
    throw new Refused(schemaRefusal(pkg, first.rule, first.pointer, verdict.refusals.length - 1));
  }
  // Per engine, its unheld names, its SQL writing names outside Studio's shared functions, then its names at a slot of
  // the function table Studio binds no function for.
  const unheld = verdict.manifest.engines.flatMap((engine, index) =>
    [
      ...unheldNamePointers(engine, heldNames),
      ...unsharedSqlWritingPointers(engine),
      ...unboundFunctionPointers(readFunctionSlots(engine).names),
    ].map((pointer) => `/engines/${index}${pointer}`),
  );
  const [pointer] = unheld;
  if (pointer !== undefined) throw new Refused(schemaRefusal(pkg, "value-not-allowed", pointer, unheld.length - 1));
  return deepFreeze(verdict.manifest);
}

/**
 * Refuses an engine id the legacy adapter serves, the legacy adapter's package name and an inherited engine id.
 *
 * @throws {Refused} With the package's `PROVIDER_ID_COLLISION`.
 */
export function checkServedNames(pkg: PackageName, manifest: ProviderManifest): void {
  const ids = manifest.engines.map((engine) => engine.id);
  const legacy: readonly string[] = LEGACY_ENGINE_IDS;
  if (ids.some((id) => legacy.includes(id))) throw new Refused(bundledEngineRefusal(pkg));
  if (pkg.name === LEGACY_SOURCE_NAME) throw new Refused(admittedCollisionRefusal(pkg, "legacy-package"));
  if (ids.some((id) => Object.hasOwn(Object.prototype, id))) {
    throw new Refused(admittedCollisionRefusal(pkg, "inherited-name"));
  }
}

/**
 * Whether `actual`, read from a package's record, equals `expected`, the JSON value of its manifest: for a
 * primitive by `Object.is`; for an array, an array no Proxy with `Array.prototype` as its prototype, exactly the
 * indices and `length` as own keys, and the file's `length`, so a trailing hole is a difference; for an object, no Proxy, of prototype `Object.prototype` or null, with exactly the
 * file's keys as own keys, symbols counted; every member a data property equal again. The walk follows `expected`, so
 * it ends however `actual` is built, and no getter or trap runs.
 */
function equalsFile(expected: unknown, actual: unknown): boolean {
  const pending: [unknown, unknown][] = [[expected, actual]];
  for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
    const [want, got] = pair;
    if (typeof want !== "object" || want === null) {
      if (!Object.is(want, got)) return false;
      continue;
    }
    if (typeof got !== "object" || got === null || types.isProxy(got)) return false;
    const prototype = Object.getPrototypeOf(got);
    const wantArray = Array.isArray(want);
    if (wantArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    if (Array.isArray(got) !== wantArray) return false;
    const keys = Object.keys(want);
    if (Reflect.ownKeys(got).length !== keys.length + (wantArray ? 1 : 0)) return false;
    if (wantArray && (got as unknown[]).length !== (want as unknown[]).length) return false;
    for (const key of keys) {
      const member = ownData(got, key);
      if (member === undefined) return false;
      pending.push([(want as Record<string, unknown>)[key], member.value]);
    }
  }
  return true;
}

/** Whether `value` is an object that is a Proxy. */
function isProxyObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && types.isProxy(value);
}

/**
 * The record's implementation, refused when it or a segment is a Proxy, or when the function table or an engine's
 * table in it is; undefined when it is no data object. An engine's table is read under each engine id the manifest
 * declares, the only keys under the table the SDK's check reads further.
 */
function checkRecordProxies(pkg: PackageName, record: object, manifest: ProviderManifest): object | undefined {
  const impl = ownData(record, "impl")?.value;
  const table = ownData(record, "functions")?.value;
  const proxied =
    isProxyObject(impl) ||
    (typeof impl === "object" &&
      impl !== null &&
      IMPL_SEGMENTS.some((segment) => isProxyObject(ownData(impl, segment)?.value))) ||
    isProxyObject(table) ||
    (typeof table === "object" &&
      table !== null &&
      manifest.engines.some((engine) => isProxyObject(ownData(table, engine.id)?.value)));
  if (proxied) throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_RECORD_INVALID", rule: "record-proxy" }));
  return typeof impl === "object" && impl !== null ? impl : undefined;
}

/**
 * Studio's own copy of the function table `checkProviderModule` admitted: for each engine `manifest` declares, a frozen
 * null-prototype record of each own data property of its table, every one a function the manifest names, and an empty
 * one where the record has no table or no table for the engine.
 */
function functionTableCopy(record: object, manifest: ProviderManifest): ProviderFunctions {
  const table = ownData(record, "functions")?.value;
  const copy: Record<string, ProviderFunctions[string]> = Object.create(null);
  for (const engine of manifest.engines) {
    const engineTable = typeof table === "object" && table !== null ? ownData(table, engine.id)?.value : undefined;
    const functions: Record<string, ProviderFunction> = Object.create(null);
    if (typeof engineTable === "object" && engineTable !== null) {
      for (const name of Object.keys(engineTable)) {
        // The SDK's check admitted every key of the engine's table as a name the manifest states and a function.
        functions[name] = ownData(engineTable, name)?.value as ProviderFunction;
      }
    }
    copy[engine.id] = Object.freeze(functions);
  }
  return Object.freeze(copy);
}

/**
 * Studio's record of `pkg`'s plain record `record`, checked against its admitted `manifest` and frozen; see the
 * module's docblock.
 *
 * @throws {Refused} With the package's first `PROVIDER_RECORD_INVALID`.
 */
export function admitRecord(pkg: PackageName, manifest: ProviderManifest, record: object): AdmittedProviderRecord {
  if (!equalsFile(manifest, ownData(record, "manifest")?.value)) {
    throw new Refused(admissionRefusal(pkg, { code: "PROVIDER_RECORD_INVALID", rule: "manifest-differs" }));
  }
  const impl = checkRecordProxies(pkg, record, manifest);
  const refusals = checkProviderModule(record);
  const [first] = refusals;
  if (first !== undefined) throw new Refused(definitionRefusal(pkg, first.rule, refusals.length - 1));
  // The SDK's check admitted the implementation and each segment present as data records.
  for (const segment of IMPL_SEGMENTS) {
    const value = ownData(impl as object, segment)?.value;
    if (value !== undefined) Object.freeze(value);
  }
  return Object.freeze({
    contract: PROVIDER_CONTRACT,
    manifest,
    // `checkProviderModule` proved it a `ProviderImpl` above: the one place its type is read.
    impl: Object.freeze(impl as ProviderImpl<unknown>),
    functions: functionTableCopy(record, manifest),
  });
}
