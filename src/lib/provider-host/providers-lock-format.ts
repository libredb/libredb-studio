/**
 * The providers lock's format, `providers.lock.json`: closed at every level,
 * capped, and read without walking any value it does not name.
 *
 *     { "lockVersion": 2,
 *       "entries": [ { "name", "version", "engines", "entry", "digest", "source", "integrity"?, "imports", "grants"?,
 *                      "reservedEngines"? } ] }
 *
 * - `name`: an npm package name, `version`: an exact version, `engines`: 1 to 64 distinct engine ids, `entry`: the
 *   package-relative path of its ES module entry, each the form the SDK's manifest schema gives it, so a lock entry
 *   says nothing a package cannot declare; `digest`: `sha256:` and 64 lower-case hex digits (`artifactDigest` in
 *   `./provider-artifact`); `source`: `"local"`, a package an operator put in the providers directory, or
 *   `"registry"`, a package the provider installer fetched from the npm registry and verified, whose entry also holds
 *   `integrity`, the npm `sha512-` integrity of the tarball it verified (`INTEGRITY_FORM`), which a local entry never
 *   holds and the digest does not cover; `imports`: the import record, each static import of each module file of the
 *   package as `{ "from", "specifier" }`, the module file's path in the package and the specifier as written, each
 *   pair once, at most `LOCK_IMPORT_CAP` pairs. The lock command records it and the entry's digest covers it, so the
 *   record is the package's as much as its files are.
 * - `grants`, optional: the package's grants, a list of 1 to `LOCK_ENGINE_CAP` grants, each
 *   `{ "engine", "grants", "reasons"? }` for one of the entry's own engine ids, at most one an engine. A grant is read
 *   as the grant register's package row of the entry's own name, version and digest and its engine
 *   (`registerRefusals` of `@/lib/grant-register/parse`, the register's schema and code rules, without the committed
 *   register's rows), so it cannot name another package, and the first refusal of that read refuses the lock under the
 *   register's rule at the pointer of the value in the lock. The entry's digest does not cover it: the grant is keyed
 *   by the digest, not part of the artifact.
 * - `reservedEngines`, optional: the reserved engine ids (./reserved-engines) the operator handed to the package, a list
 *   of 1 to `LOCK_ENGINE_CAP` distinct ids of the entry's own engines. The lock command writes it only where its file of
 *   such rows names the package, so every other lock stays readable to a reader older than the member, which refuses one
 *   that holds it as `unknown-key`. The digest does not cover it, and in the bundled directory's lock it has no effect.
 * - `lockVersion`: 2 is the version written; a version-1 lock, written before grants were, is read as well, and an
 *   entry of it holding `grants`, `integrity` or `reservedEngines` is refused as `unknown-key`, and one whose source is
 *   `registry` as `value-not-allowed`. A reader older than the registry source refuses a lock holding one the same way, and only the
 *   provider installer writes one: the lock command writes `local` entries alone.
 * - Caps, checked before any value is walked: `LOCK_BYTE_CAP` bytes (the reader's, `./providers-lock`),
 *   `LOCK_ENTRY_CAP` entries, `LOCK_ENGINE_CAP` engine ids and `LOCK_IMPORT_CAP` imports an entry, and each string's
 *   length before its pattern. The byte cap binds first: a lock of entries at their longest import records is many times
 *   over it, and the reader refuses one as `lock-over-cap`. The lock command refuses to write a lock over any of the
 *   four caps, so every lock it writes is read.
 * - The check reads only the keys of the format at their depths, with `Object.keys` on the objects it reads, a grant's
 *   members through the register schema's reader, which reads only the keys its schema defines, and answers values
 *   built from the primitives it checked, a grant a frozen copy of the value the reader admitted, so a deep value under
 *   an unknown key or in place of an engine id is refused without being walked. `JSON.parse` keeps the last of two equal keys, so a duplicate key cannot be
 *   told apart; the lock is the operator's own file.
 * - Any violation refuses the whole lock as `PROVIDER_LOCK_INVALID`, naming the rule (the SDK validator's shape
 *   vocabulary, and for a grant the register's two package code rules) and the JSON pointer of the value, never the
 *   value. One name in two entries is `duplicate`, since the loader's registry
 *   is keyed by name.
 *
 * This module is pure: it reads no file. The lock reader reads the bytes; the lock command writes the text
 * `serializeProvidersLock` gives, which is the same for the same entries in any order, under the file name
 * `LOCK_FILE_NAME` in the providers directory.
 */
import { type RegisterGrants, type RegisterReasons, registerRefusals } from "@/lib/grant-register/parse";
import registerSchema from "@/lib/grant-register/register.schema.json";
import { LOCK_SHAPE_RULES, lockRefusal } from "./lock-refusals";
import type { LockRefusal, LockShapeRule } from "./provider-refusals";

/** The lock's file name in the providers directory. */
export const LOCK_FILE_NAME = "providers.lock.json";

/** The format's version, the one the serializer writes. */
const LOCK_VERSION = 2;

/** The version written before an entry held grants, still read. */
const LOCK_VERSION_WITHOUT_GRANTS = 1;

/** The lock's byte cap: 1 MiB. */
export const LOCK_BYTE_CAP = 1024 * 1024;

/** At most 256 entries. */
export const LOCK_ENTRY_CAP = 256;

/** At most 64 engine ids an entry, the manifest's own limit (schema `/properties/engines/maxItems`). */
export const LOCK_ENGINE_CAP = 64;

/** The source of a package an operator put in the providers directory. */
export const LOCAL_SOURCE = "local";

/** The source of a package the provider installer fetched from the npm registry and verified. */
export const REGISTRY_SOURCE = "registry";

/**
 * An npm integrity of the sha512 algorithm, the one the installer verifies: `sha512-` and the padded base64 of 64
 * bytes, whose last character before the padding carries two bits and four zero bits.
 */
export const INTEGRITY_FORM: StringForm = Object.freeze({
  pattern: /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/,
  maxLength: 95,
});

/** A string's form: its longest length, checked first, then its pattern. */
export interface StringForm {
  readonly pattern: RegExp;
  readonly maxLength: number;
}

/** An npm package name (schema `/$defs/nativePackage/properties/package`). */
export const PACKAGE_NAME_FORM: StringForm = Object.freeze({
  pattern: /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/,
  maxLength: 214,
});

/** An exact version, never a range (schema `/$defs/nativePackage/properties/version`). */
export const PACKAGE_VERSION_FORM: StringForm = Object.freeze({
  pattern: /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/,
  maxLength: 64,
});

/** An engine id (the manifest schema's `/$defs/engineId`): its pattern allows at most 32 characters. */
export const ENGINE_ID_FORM: StringForm = Object.freeze({ pattern: /^[a-z][a-z0-9]{0,31}$/, maxLength: 32 });

/** The package-relative path of the entry module (schema `/$defs/runtime/properties/entry`). */
export const ENTRY_FORM: StringForm = Object.freeze({
  pattern: /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.m?js$/,
  maxLength: 256,
});

/** An artifact digest. */
export const DIGEST_FORM: StringForm = Object.freeze({ pattern: /^sha256:[0-9a-f]{64}$/, maxLength: 71 });

/** At most 4,096 imports an entry. */
export const LOCK_IMPORT_CAP = 4096;

/**
 * A module file's path in its package: names of the artifact's portable set (`ARTIFACT_NAME` in `./provider-artifact`)
 * joined by `/`, no name `.` or `..`, at most 1,024 characters.
 */
export const IMPORT_FROM_FORM: StringForm = Object.freeze({
  pattern: /^(?!\.\.?(?:\/|$))[A-Za-z0-9._@+~-]+(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._@+~-]+)*$/,
  maxLength: 1024,
});

/** A specifier as written: 1 to 1,024 printable ASCII characters and no space, so a digest line is unambiguous. */
export const IMPORT_SPECIFIER_FORM: StringForm = Object.freeze({ pattern: /^[\x21-\x7e]+$/, maxLength: 1024 });

/**
 * How a module reaches an import: `require` for a `require()` call, which Node.js's CommonJS resolver resolves, and
 * `import` for an import declaration, a re-export or an `import()`, which its ES module resolver resolves.
 */
export const IMPORT_KINDS = ["import", "require"] as const;

/** One of `IMPORT_KINDS`. */
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** One static import of a module file of a package. */
export interface ModuleImport {
  /** The module file's path in the package, `/` between names. */
  readonly from: string;
  /** The specifier as the module writes it. */
  readonly specifier: string;
  /** How the module reaches it. */
  readonly kind: ImportKind;
}

/** One grant of a lock entry: the grant register row of the entry's package for `engine`, without its key. */
export interface LockGrant {
  readonly engine: string;
  readonly grants: RegisterGrants;
  readonly reasons?: RegisterReasons;
}

/** Where an entry's package came from: put there by an operator, or fetched and verified with its integrity. */
export type LockSource =
  { readonly source: typeof LOCAL_SOURCE } | { readonly source: typeof REGISTRY_SOURCE; readonly integrity: string };

/** One entry of the lock. */
export type LockEntry = LockEntryMembers & LockSource;

/** The members of an entry beside its source. */
interface LockEntryMembers {
  readonly name: string;
  readonly version: string;
  readonly engines: readonly string[];
  readonly entry: string;
  readonly digest: string;
  /** Its import record, in any order: the serializer and the digest sort it. */
  readonly imports: readonly ModuleImport[];
  /** Its grants, in any order, absent when it holds none: the serializer sorts them by engine id. */
  readonly grants?: readonly LockGrant[];
  /**
   * The reserved engine ids the operator handed to it, in any order, absent when there is none: the serializer sorts
   * them.
   */
  readonly reservedEngines?: readonly string[];
}

/** The lock's checked entries, or its refusal. */
export type LockCheck =
  { readonly ok: true; readonly entries: readonly LockEntry[] } | { readonly ok: false; readonly refusal: LockRefusal };

const TOP_KEYS: readonly string[] = ["lockVersion", "entries"];
const ENTRY_KEYS: readonly string[] = ["name", "version", "engines", "entry", "digest", "source", "imports"];
const IMPORT_KEYS: readonly string[] = ["from", "specifier", "kind"];
const GRANT_KEYS: readonly string[] = ["engine", "grants"];

/** A shape violation found while checking. */
class ShapeViolation {
  constructor(
    readonly rule: LockShapeRule,
    readonly pointer: string,
    readonly key?: string,
  ) {}
}

/** Whether `value` is a JSON object: not null, not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Refuses an object with a key outside `keys` and `optional`, or without one of `keys`. */
function checkKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  pointer: string,
  optional: readonly string[] = [],
): void {
  const unknown = Object.keys(value).find((key) => !keys.includes(key) && !optional.includes(key));
  if (unknown !== undefined) throw new ShapeViolation("unknown-key", pointer, unknown);
  const missing = keys.find((key) => !Object.hasOwn(value, key));
  if (missing !== undefined) throw new ShapeViolation("missing-key", pointer, missing);
}

/** `value` as a string of `form`, or the violation. */
function checkString(value: unknown, form: StringForm, pointer: string): string {
  if (typeof value !== "string") throw new ShapeViolation("wrong-type", pointer);
  if (value.length > form.maxLength) throw new ShapeViolation("out-of-range", pointer);
  if (!form.pattern.test(value)) throw new ShapeViolation("pattern-mismatch", pointer);
  return value;
}

/** An entry's engine ids, in the lock's order: 1 to `LOCK_ENGINE_CAP` distinct ids, the count checked first. */
function checkEngines(value: unknown, pointer: string): string[] {
  if (!Array.isArray(value)) throw new ShapeViolation("wrong-type", pointer);
  if (value.length === 0) throw new ShapeViolation("too-few", pointer);
  if (value.length > LOCK_ENGINE_CAP) throw new ShapeViolation("too-many", pointer);
  const engines: string[] = [];
  value.forEach((item: unknown, index) => {
    const id = checkString(item, ENGINE_ID_FORM, `${pointer}/${index}`);
    if (engines.includes(id)) throw new ShapeViolation("duplicate", `${pointer}/${index}`);
    engines.push(id);
  });
  return engines;
}

/** An entry's handed over engine ids, in the lock's order: a list as `checkEngines` reads one, each of `engines`. */
function checkReservedEngines(value: unknown, pointer: string, engines: readonly string[]): string[] {
  const reserved = checkEngines(value, pointer);
  const foreign = reserved.findIndex((id) => !engines.includes(id));
  if (foreign !== -1) throw new ShapeViolation("value-not-allowed", `${pointer}/${foreign}`);
  return reserved;
}

/** An entry's import record, in the lock's order: at most `LOCK_IMPORT_CAP` distinct imports, the count checked first. */
function checkImports(value: unknown, pointer: string): ModuleImport[] {
  if (!Array.isArray(value)) throw new ShapeViolation("wrong-type", pointer);
  if (value.length > LOCK_IMPORT_CAP) throw new ShapeViolation("too-many", pointer);
  const imports: ModuleImport[] = [];
  const seen = new Set<string>();
  value.forEach((item: unknown, index) => {
    const at = `${pointer}/${index}`;
    if (!isObject(item)) throw new ShapeViolation("wrong-type", at);
    checkKeys(item, IMPORT_KEYS, at);
    const from = checkString(item.from, IMPORT_FROM_FORM, `${at}/from`);
    const specifier = checkString(item.specifier, IMPORT_SPECIFIER_FORM, `${at}/specifier`);
    const kind = checkKind(item.kind, `${at}/kind`);
    // Neither form admits a space, so the import's line is one key.
    const key = `${from} ${specifier} ${kind}`;
    if (seen.has(key)) throw new ShapeViolation("duplicate", at);
    seen.add(key);
    imports.push(Object.freeze({ from, specifier, kind }));
  });
  return imports;
}

/** `value` as one of `IMPORT_KINDS`, or the violation. */
function checkKind(value: unknown, pointer: string): ImportKind {
  if (typeof value !== "string") throw new ShapeViolation("wrong-type", pointer);
  const kind = IMPORT_KINDS.find((known) => known === value);
  if (kind === undefined) throw new ShapeViolation("value-not-allowed", pointer);
  return kind;
}

/** `value` and everything in it, frozen. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** `rule`, a rule of the grant register's reader, as the rule of the lock's shape it is. */
function shapeRule(rule: string): LockShapeRule {
  const known = LOCK_SHAPE_RULES.find((shape) => shape === rule);
  if (known === undefined) throw new Error(`The grant register's rule ${rule} is no rule of the lock's shape`);
  return known;
}

/**
 * An entry's grants, in the lock's order: 1 to `LOCK_ENGINE_CAP` grants, the count checked first, each for one of
 * `engines` and at most one an engine, each read as the register's package row of `key`.
 */
function checkGrants(
  value: unknown,
  pointer: string,
  key: { readonly name: string; readonly version: string; readonly digest: string },
  engines: readonly string[],
): LockGrant[] {
  if (!Array.isArray(value)) throw new ShapeViolation("wrong-type", pointer);
  if (value.length === 0) throw new ShapeViolation("too-few", pointer);
  if (value.length > LOCK_ENGINE_CAP) throw new ShapeViolation("too-many", pointer);
  const grants: LockGrant[] = [];
  value.forEach((item: unknown, index) => {
    const at = `${pointer}/${index}`;
    if (!isObject(item)) throw new ShapeViolation("wrong-type", at);
    checkKeys(item, GRANT_KEYS, at, ["reasons"]);
    const engine = checkString(item.engine, ENGINE_ID_FORM, `${at}/engine`);
    if (!engines.includes(engine)) throw new ShapeViolation("value-not-allowed", `${at}/engine`);
    if (grants.some((earlier) => earlier.engine === engine)) throw new ShapeViolation("duplicate", `${at}/engine`);
    const reasons = Object.hasOwn(item, "reasons") ? { reasons: item.reasons } : {};
    // The row's key members are the entry's, already in the forms the register's schema gives them, so every refusal
    // is of the grant's own members, at `/0/<member>` of the one-row register.
    const row = { package: { ...key }, engine, grants: item.grants, ...reasons };
    const [refusal] = registerRefusals([row], []);
    if (refusal !== undefined) {
      throw new ShapeViolation(shapeRule(refusal.rule), `${at}${refusal.pointer.slice("/0".length)}`, refusal.key);
    }
    grants.push(deepFreeze(structuredClone({ engine, grants: item.grants, ...reasons }) as LockGrant));
  });
  return grants;
}

/**
 * An entry's source, with its integrity for `registry`: the source is checked before the integrity's presence, so a
 * local entry holding one names the key and a registry entry without one names it missing.
 */
function checkSource(value: Record<string, unknown>, pointer: string, lockVersion: number): LockSource {
  if (typeof value.source !== "string") throw new ShapeViolation("wrong-type", `${pointer}/source`);
  const registry = lockVersion === LOCK_VERSION && value.source === REGISTRY_SOURCE;
  if (value.source !== LOCAL_SOURCE && !registry) throw new ShapeViolation("value-not-allowed", `${pointer}/source`);
  const holds = Object.hasOwn(value, "integrity");
  if (!registry) {
    if (holds) throw new ShapeViolation("unknown-key", pointer, "integrity");
    return Object.freeze({ source: LOCAL_SOURCE });
  }
  if (!holds) throw new ShapeViolation("missing-key", pointer, "integrity");
  const integrity = checkString(value.integrity, INTEGRITY_FORM, `${pointer}/integrity`);
  return Object.freeze({ source: REGISTRY_SOURCE, integrity });
}

/** One entry of a lock of `lockVersion`, built from its checked values. */
function checkEntry(value: unknown, pointer: string, lockVersion: number): LockEntry {
  if (!isObject(value)) throw new ShapeViolation("wrong-type", pointer);
  checkKeys(value, ENTRY_KEYS, pointer, lockVersion === LOCK_VERSION ? ["grants", "integrity", "reservedEngines"] : []);
  const name = checkString(value.name, PACKAGE_NAME_FORM, `${pointer}/name`);
  const version = checkString(value.version, PACKAGE_VERSION_FORM, `${pointer}/version`);
  const engines = checkEngines(value.engines, `${pointer}/engines`);
  const entry = checkString(value.entry, ENTRY_FORM, `${pointer}/entry`);
  const digest = checkString(value.digest, DIGEST_FORM, `${pointer}/digest`);
  const source = checkSource(value, pointer, lockVersion);
  const imports = checkImports(value.imports, `${pointer}/imports`);
  const grants = Object.hasOwn(value, "grants")
    ? { grants: Object.freeze(checkGrants(value.grants, `${pointer}/grants`, { name, version, digest }, engines)) }
    : {};
  const at = `${pointer}/reservedEngines`;
  const reserved = Object.hasOwn(value, "reservedEngines")
    ? { reservedEngines: Object.freeze(checkReservedEngines(value.reservedEngines, at, engines)) }
    : {};
  return Object.freeze({
    name,
    version,
    engines: Object.freeze(engines),
    entry,
    digest,
    ...source,
    imports: Object.freeze(imports),
    ...grants,
    ...reserved,
  });
}

/** The lock's entries, in the lock's order; any violation is thrown. */
function checkLock(value: unknown): LockEntry[] {
  if (!isObject(value)) throw new ShapeViolation("wrong-type", "");
  checkKeys(value, TOP_KEYS, "");
  if (typeof value.lockVersion !== "number") throw new ShapeViolation("wrong-type", "/lockVersion");
  const lockVersion = value.lockVersion;
  if (lockVersion !== LOCK_VERSION && lockVersion !== LOCK_VERSION_WITHOUT_GRANTS) {
    throw new ShapeViolation("value-not-allowed", "/lockVersion");
  }
  if (!Array.isArray(value.entries)) throw new ShapeViolation("wrong-type", "/entries");
  if (value.entries.length > LOCK_ENTRY_CAP) throw new ShapeViolation("too-many", "/entries");
  const entries: LockEntry[] = [];
  value.entries.forEach((item: unknown, index) => {
    const entry = checkEntry(item, `/entries/${index}`, lockVersion);
    if (entries.some((earlier) => earlier.name === entry.name)) {
      throw new ShapeViolation("duplicate", `/entries/${index}/name`);
    }
    entries.push(entry);
  });
  return entries;
}

/**
 * The lock's entries, checked against the format, from `value`, the lock's text as `JSON.parse` read it; or the
 * refusal of the whole lock, naming `lockFile`, the rule, the JSON pointer and, for a key rule, the key.
 */
export function checkProvidersLock(value: unknown, lockFile: string): LockCheck {
  try {
    return Object.freeze({ ok: true, entries: Object.freeze(checkLock(value)) });
  } catch (error) {
    if (!(error instanceof ShapeViolation)) throw error;
    const detail = { pointer: error.pointer, ...(error.key === undefined ? {} : { key: error.key }) };
    return Object.freeze({ ok: false, refusal: lockRefusal(lockFile, error.rule, detail) });
  }
}

/** Code-unit order: every value it sorts is ASCII by its form, so this is also the order of its bytes. */
export function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * `imports` sorted by module path, then by specifier, then by kind, in code-unit order: the order of the lock and of
 * the digest.
 */
export function sortImports(imports: readonly ModuleImport[]): ModuleImport[] {
  return [...imports].sort(
    (a, b) => byCodeUnits(a.from, b.from) || byCodeUnits(a.specifier, b.specifier) || byCodeUnits(a.kind, b.kind),
  );
}

/** A node of the grant register's schema, as the serializer reads it: its reference, properties and items. */
interface SchemaNode {
  readonly $ref?: string;
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly items?: SchemaNode;
}

const SCHEMA_DEFINITIONS = (registerSchema as { readonly $defs: Readonly<Record<string, SchemaNode>> }).$defs;

/**
 * `value`, a value the register's schema admits at `node`, with each object's members in the order of the schema's
 * `properties` there, or in code-unit order where the schema lists none (a member of an `enum` of objects), at every
 * depth, so equal values give equal text.
 */
function inSchemaOrder(node: SchemaNode, value: unknown): unknown {
  const resolved = node.$ref === undefined ? node : SCHEMA_DEFINITIONS[node.$ref.slice("#/$defs/".length)];
  if (resolved === undefined) throw new Error(`The grant register's schema defines no ${node.$ref}`);
  if (Array.isArray(value)) {
    const items = resolved.items ?? {};
    return value.map((item: unknown) => inSchemaOrder(items, item));
  }
  if (typeof value !== "object" || value === null) return value;
  const properties = resolved.properties ?? {};
  const own = Object.keys(value);
  const ordered =
    resolved.properties === undefined
      ? [...own].sort(byCodeUnits)
      : Object.keys(properties).filter((key) => own.includes(key));
  return Object.fromEntries(
    ordered.map((key) => [key, inSchemaOrder(properties[key] ?? {}, (value as Record<string, unknown>)[key])]),
  );
}

/** A lock grant as the serializer writes it: `engine`, `grants` and `reasons`, each in the register schema's order. */
function serializedGrant(grant: LockGrant): Record<string, unknown> {
  return {
    engine: grant.engine,
    grants: inSchemaOrder({ $ref: "#/$defs/grants" }, grant.grants),
    ...(grant.reasons === undefined ? {} : { reasons: inSchemaOrder({ $ref: "#/$defs/reasons" }, grant.reasons) }),
  };
}

/**
 * The lock's text for `entries`: entries by name, a registry entry's integrity after its source, each entry's engine
 * ids in ascending order, its imports by `sortImports`, its grants, when it holds any, by engine id with their members in
 * the grant register schema's order, and the reserved engine ids handed to it, when there are any, in ascending order,
 * version 2, two-space JSON and one final newline, so the same entries in any order give the same bytes.
 */
export function serializeProvidersLock(entries: readonly LockEntry[]): string {
  const sorted = [...entries]
    .sort((a, b) => byCodeUnits(a.name, b.name))
    .map((entry) => {
      const written: Record<string, unknown> = {
        name: entry.name,
        version: entry.version,
        engines: [...entry.engines].sort(byCodeUnits),
        entry: entry.entry,
        digest: entry.digest,
        source: entry.source,
      };
      if (entry.source === REGISTRY_SOURCE) written.integrity = entry.integrity;
      written.imports = sortImports(entry.imports).map((pair) => ({
        from: pair.from,
        specifier: pair.specifier,
        kind: pair.kind,
      }));
      if (entry.grants !== undefined && entry.grants.length > 0) {
        written.grants = [...entry.grants]
          .sort((a, b) => byCodeUnits(a.engine, b.engine))
          .map((grant) => serializedGrant(grant));
      }
      if (entry.reservedEngines !== undefined && entry.reservedEngines.length > 0) {
        written.reservedEngines = [...entry.reservedEngines].sort(byCodeUnits);
      }
      return written;
    });
  return `${JSON.stringify({ lockVersion: LOCK_VERSION, entries: sorted }, null, 2)}\n`;
}
