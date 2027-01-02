/**
 * The provider set, `libredb.provider-set/1`: the declarative list of the provider packages one deployment installs,
 * read strictly from its bytes.
 *
 *     { "schema": "libredb.provider-set/1",
 *       "catalog": { "version", "integrity" },
 *       "packages": [ { "name", "version", "integrity", "downgrade"? } ] }
 *
 * - `catalog`: the provider catalog the set is checked against, by its exact version and its sha512 integrity.
 * - `packages`: at most `LOCK_ENTRY_CAP` packages, sorted by name in code-unit order, each name once. `name` is a
 *   provider package name (`@libredb/provider-` and a name, not the SDK nor the catalog), `version` an exact version,
 *   `integrity` `sha512-` and the base64 of 64 bytes; `downgrade`, optional, is the explicit confirmation that the
 *   version may be below the one it replaces, and reads false when absent.
 * - Every object is closed. Every refusal is collected and answered by its rule and JSON pointer, never by the value:
 *   `set-shape` for the document's shape, `install-scope` for a name outside the provider scope, `set-order` for a
 *   package whose name sorts before the one above it, `set-duplicate` for a name a package above already holds. A
 *   package refused for one of its own values takes no part in the order. `JSON.parse` keeps the last of two equal
 *   keys, so a duplicate key cannot be told apart; the set is the operator's own file.
 *
 * A version of the store (`readSetVersion`) is such a set, or the second form, which also says which packages are in use:
 *
 *     { "schema": "libredb.provider-set/2",
 *       "catalog": { "version", "integrity" } | null,
 *       "packages": [ as above ],
 *       "choice": [ { "package", "inUse" } ] }
 *
 * - `packages` may be empty, and `catalog` is null exactly then: a server without the installer has no catalog to pin.
 * - `choice`: 1 to `CHOICE_CAP` entries, sorted and each name once as `packages`. `package` is an npm package name of any
 *   scope, since an operator's own package has an entry too, and `inUse` a boolean.
 * - Each of `packages` has an entry, else `set-choice-missing`, and one entry at least is in use, else
 *   `set-choice-empty`. These two and the catalog's rule compare what was read, so they are judged once every member is.
 * Only the server reads it: `readProviderSet`, the reader of the installer and of its command, refuses it.
 *
 * - The digest of either (`providerSetDigest`) is the lowercase hex sha256 over the document's JSON with its keys sorted at
 *   every level and no whitespace: the one digest the installer prints and the store records with each set version.
 * Pure: it reads no file, fetches nothing and runs nothing.
 */
import { createHash } from "node:crypto";
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { LOCK_ENTRY_CAP, PACKAGE_NAME_FORM } from "@/lib/provider-host/providers-lock-format";
import {
  type DocumentRefusal,
  documentRefusal,
  isExactVersion,
  isJsonObject,
  isProviderPackageName,
  isSha512Integrity,
  keyRefusals,
} from "./document-forms";

/** The set's schema, the one value of its `schema` key. */
const SET_SCHEMA = "libredb.provider-set/1";

/** The schema of a version that holds a choice. */
const CHOICE_SCHEMA = "libredb.provider-set/2";

/** The most entries of a choice: the packages of both providers directories, each at most `LOCK_ENTRY_CAP`. */
const CHOICE_CAP = 2 * LOCK_ENTRY_CAP;

const TOP_KEYS = ["schema", "catalog", "packages"] as const;
const PIN_KEYS = ["version", "integrity"] as const;
const PACKAGE_KEYS = ["name", "version", "integrity"] as const;
const PACKAGE_OPTIONAL_KEYS = ["downgrade"] as const;
const CHOICE_TOP_KEYS = [...TOP_KEYS, "choice"] as const;
const ENTRY_KEYS = ["package", "inUse"] as const;

/** The rules a set is refused under. */
export type SetRule =
  "set-shape" | "set-order" | "set-duplicate" | "install-scope" | "set-choice-missing" | "set-choice-empty";

export type SetRefusal = DocumentRefusal<SetRule>;

/** A package or the catalog at one exact version and its sha512 integrity. */
export interface ProviderSetPin {
  readonly version: string;
  readonly integrity: string;
}

/** One package of the set. */
export interface ProviderSetPackage extends ProviderSetPin {
  readonly name: string;
  readonly downgrade: boolean;
}

/** A set the reader admitted, frozen at every level. */
export interface ProviderSet {
  readonly catalog: ProviderSetPin;
  readonly packages: readonly ProviderSetPackage[];
}

/** Whether the engines of one package are in use. */
export interface EngineEntry {
  readonly package: string;
  readonly inUse: boolean;
}

/** What a version of the store holds, frozen at every level. `choice` is null for a set of the first form. */
export interface SetVersionContent {
  readonly catalog: ProviderSetPin | null;
  readonly packages: readonly ProviderSetPackage[];
  readonly choice: readonly EngineEntry[] | null;
}

/**
 * The string at `object[key]` when it is one and `isValid` holds; otherwise `undefined`, with a `wrong-type`
 * refusal for a value that is not a string and `invalid` for one `isValid` refuses. An absent key answers
 * `undefined` and nothing more: the key check refuses it.
 */
function readString(
  object: Record<string, unknown>,
  key: string,
  pointer: string,
  isValid: (value: string) => boolean,
  invalid: SetRefusal,
  refusals: SetRefusal[],
): string | undefined {
  if (!Object.hasOwn(object, key)) return undefined;
  const value = object[key];
  if (typeof value !== "string") {
    refusals.push(documentRefusal("set-shape", pointer, "wrong-type"));
    return undefined;
  }
  if (!isValid(value)) {
    refusals.push(invalid);
    return undefined;
  }
  return value;
}

/** The version and integrity of the object at `pointer`, or `undefined` with its refusals. */
function readPin(value: Record<string, unknown>, pointer: string, refusals: SetRefusal[]): ProviderSetPin | undefined {
  const versionAt = `${pointer}/version`;
  const integrityAt = `${pointer}/integrity`;
  const version = readString(value, "version", versionAt, isExactVersion, patternMismatch(versionAt), refusals);
  const integrity = readString(
    value,
    "integrity",
    integrityAt,
    isSha512Integrity,
    patternMismatch(integrityAt),
    refusals,
  );
  if (version === undefined || integrity === undefined) return undefined;
  return { version, integrity };
}

function patternMismatch(pointer: string): SetRefusal {
  return documentRefusal("set-shape", pointer, "pattern-mismatch");
}

/** The catalog pin at `/catalog`, or `undefined` with its refusals. */
function readCatalog(value: unknown, refusals: SetRefusal[]): ProviderSetPin | undefined {
  if (!isJsonObject(value)) {
    refusals.push(documentRefusal("set-shape", "/catalog", "wrong-type"));
    return undefined;
  }
  const before = refusals.length;
  refusals.push(...keyRefusals("set-shape", value, PIN_KEYS, [], "/catalog"));
  const pin = readPin(value, "/catalog", refusals);
  if (pin === undefined || refusals.length > before) return undefined;
  return Object.freeze(pin);
}

/** The package at `pointer`, or `undefined` with its refusals. */
function readPackage(value: unknown, pointer: string, refusals: SetRefusal[]): ProviderSetPackage | undefined {
  if (!isJsonObject(value)) {
    refusals.push(documentRefusal("set-shape", pointer, "wrong-type"));
    return undefined;
  }
  const before = refusals.length;
  refusals.push(...keyRefusals("set-shape", value, PACKAGE_KEYS, PACKAGE_OPTIONAL_KEYS, pointer));
  const nameAt = `${pointer}/name`;
  const outsideScope = documentRefusal("install-scope", nameAt, "outside-scope");
  const name = readString(value, "name", nameAt, isProviderPackageName, outsideScope, refusals);
  const pin = readPin(value, pointer, refusals);
  const downgrade = Object.hasOwn(value, "downgrade") ? value.downgrade : false;
  if (typeof downgrade !== "boolean") refusals.push(documentRefusal("set-shape", `${pointer}/downgrade`, "wrong-type"));
  if (name === undefined || pin === undefined || typeof downgrade !== "boolean" || refusals.length > before) {
    return undefined;
  }
  return Object.freeze({ name, ...pin, downgrade });
}

/** Refuses `name`, at `pointer`, when it is the name `above` it or sorts before it. */
function checkOrder(name: string, above: string | undefined, pointer: string, refusals: SetRefusal[]): void {
  if (above === undefined) return;
  if (name === above) refusals.push(documentRefusal("set-duplicate", pointer, "duplicate"));
  else if (name < above) refusals.push(documentRefusal("set-order", pointer, "out-of-order"));
}

/** The packages at `/packages`, or `undefined` with their refusals, the order's among them. */
function readPackages(value: unknown, refusals: SetRefusal[]): ProviderSetPackage[] | undefined {
  if (!Array.isArray(value)) {
    refusals.push(documentRefusal("set-shape", "/packages", "wrong-type"));
    return undefined;
  }
  if (value.length > LOCK_ENTRY_CAP) {
    refusals.push(documentRefusal("set-shape", "/packages", "too-many"));
    return undefined;
  }
  const before = refusals.length;
  const packages: ProviderSetPackage[] = [];
  value.forEach((item: unknown, index) => {
    const read = readPackage(item, `/packages/${index}`, refusals);
    if (read === undefined) return;
    checkOrder(read.name, packages.at(-1)?.name, `/packages/${index}/name`, refusals);
    packages.push(read);
  });
  return refusals.length > before ? undefined : packages;
}

/**
 * The provider set in `bytes`, UTF-8 JSON without a byte order mark, frozen at every level; or every refusal of it,
 * in document order, each frozen.
 */
export function readProviderSet(bytes: Uint8Array): ProviderSet | SetRefusal[] {
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return [documentRefusal("set-shape", "", "not-json")];
  return readSet(decoded.value);
}

/** The set of the first form in the decoded `document`, or its refusals. */
function readSet(document: unknown): ProviderSet | SetRefusal[] {
  if (!isJsonObject(document)) return [documentRefusal("set-shape", "", "wrong-type")];
  const refusals = keyRefusals("set-shape", document, TOP_KEYS, [], "");
  if (Object.hasOwn(document, "schema") && document.schema !== SET_SCHEMA) {
    refusals.push(documentRefusal("set-shape", "/schema", "value-not-allowed"));
  }
  const catalog = Object.hasOwn(document, "catalog") ? readCatalog(document.catalog, refusals) : undefined;
  const packages = Object.hasOwn(document, "packages") ? readPackages(document.packages, refusals) : undefined;
  if (catalog === undefined || packages === undefined || refusals.length > 0) return refusals;
  return Object.freeze({ catalog, packages: Object.freeze(packages) });
}

function isPackageName(name: string): boolean {
  return name.length <= PACKAGE_NAME_FORM.maxLength && PACKAGE_NAME_FORM.pattern.test(name);
}

/** The entry at `pointer`, or `undefined` with its refusals. */
function readEntry(value: unknown, pointer: string, refusals: SetRefusal[]): EngineEntry | undefined {
  if (!isJsonObject(value)) {
    refusals.push(documentRefusal("set-shape", pointer, "wrong-type"));
    return undefined;
  }
  const before = refusals.length;
  refusals.push(...keyRefusals("set-shape", value, ENTRY_KEYS, [], pointer));
  const nameAt = `${pointer}/package`;
  const name = readString(value, "package", nameAt, isPackageName, patternMismatch(nameAt), refusals);
  const { inUse } = value;
  if (Object.hasOwn(value, "inUse") && typeof inUse !== "boolean") {
    refusals.push(documentRefusal("set-shape", `${pointer}/inUse`, "wrong-type"));
  }
  if (name === undefined || typeof inUse !== "boolean" || refusals.length > before) return undefined;
  return Object.freeze({ package: name, inUse });
}

/** The entries at `/choice`, or `undefined` with their refusals, the order's among them. */
function readEntries(value: unknown, refusals: SetRefusal[]): EngineEntry[] | undefined {
  if (!Array.isArray(value)) {
    refusals.push(documentRefusal("set-shape", "/choice", "wrong-type"));
    return undefined;
  }
  if (value.length === 0 || value.length > CHOICE_CAP) {
    refusals.push(documentRefusal("set-shape", "/choice", value.length === 0 ? "too-few" : "too-many"));
    return undefined;
  }
  const before = refusals.length;
  const entries: EngineEntry[] = [];
  value.forEach((item: unknown, index) => {
    const read = readEntry(item, `/choice/${index}`, refusals);
    if (read === undefined) return;
    checkOrder(read.package, entries.at(-1)?.package, `/choice/${index}/package`, refusals);
    entries.push(read);
  });
  return refusals.length > before ? undefined : entries;
}

/** The version that holds a choice in `document`, whose schema is `CHOICE_SCHEMA`, or its refusals. */
function readChoice(document: Record<string, unknown>): SetVersionContent | SetRefusal[] {
  const refusals: SetRefusal[] = keyRefusals("set-shape", document, CHOICE_TOP_KEYS, [], "");
  const member = <T>(key: string, read: (value: unknown, refusals: SetRefusal[]) => T): T | undefined =>
    Object.hasOwn(document, key) ? read(document[key], refusals) : undefined;
  const catalog = document.catalog === null ? null : member("catalog", readCatalog);
  const packages = member("packages", readPackages);
  const choice = member("choice", readEntries);
  if (catalog === undefined || packages === undefined || choice === undefined || refusals.length > 0) return refusals;
  if ((catalog === null) !== (packages.length === 0)) {
    refusals.push(documentRefusal("set-shape", "/catalog", "value-not-allowed"));
  }
  const named = new Set(choice.map((entry) => entry.package));
  packages.forEach(({ name }, index) => {
    if (named.has(name)) return;
    refusals.push(documentRefusal("set-choice-missing", `/packages/${index}/name`, "value-not-allowed"));
  });
  if (!choice.some((entry) => entry.inUse)) refusals.push(documentRefusal("set-choice-empty", "/choice", "too-few"));
  if (refusals.length > 0) return refusals;
  return Object.freeze({ catalog, packages: Object.freeze(packages), choice: Object.freeze(choice) });
}

/**
 * What the version of the store in `bytes` holds, of either form, frozen at every level; or every refusal of it. Only
 * a document that names the second form is read as one: any other is read, and refused, as a set of the first.
 */
export function readSetVersion(bytes: Uint8Array): SetVersionContent | SetRefusal[] {
  const decoded = decodeJson(bytes);
  if (decoded === undefined) return [documentRefusal("set-shape", "", "not-json")];
  const document = decoded.value;
  if (isJsonObject(document) && document.schema === CHOICE_SCHEMA) return readChoice(document);
  const set = readSet(document);
  return Array.isArray(set) ? set : Object.freeze({ ...set, choice: null });
}

/** A document as the store keeps it, two spaces to a level and a newline at the end, and its digest. */
export interface WrittenDocument {
  readonly document: string;
  readonly digest: string;
}

function written(value: unknown): WrittenDocument {
  return { document: `${JSON.stringify(value, null, 2)}\n`, digest: providerSetDigest(value) };
}

/** The `catalog` and `packages` members as both forms have them; a package states `downgrade` only when it is true. */
function pinnedMembers(catalog: ProviderSetPin | null, packages: readonly ProviderSetPackage[]) {
  return {
    catalog: catalog === null ? null : { version: catalog.version, integrity: catalog.integrity },
    packages: packages.map(({ name, version, integrity, downgrade }) => ({
      name,
      version,
      integrity,
      ...(downgrade ? { downgrade } : {}),
    })),
  };
}

/** The set of the first form with what `content` pins: what the installer's child reads of a version with a choice. */
export function installDocument(content: SetVersionContent & { readonly catalog: ProviderSetPin }): WrittenDocument {
  return written({ schema: SET_SCHEMA, ...pinnedMembers(content.catalog, content.packages) });
}

/** The document of a choice: its entries sorted, its keys in the order of the module's docblock. */
export function choiceDocument(
  content: SetVersionContent & { readonly choice: readonly EngineEntry[] },
): WrittenDocument {
  const choice = content.choice
    .map((entry) => ({ package: entry.package, inUse: entry.inUse }))
    .toSorted((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : 0));
  return written({ schema: CHOICE_SCHEMA, ...pinnedMembers(content.catalog, content.packages), choice });
}

/** The value with its keys sorted at every level: the form the set's digest is taken over. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
}

/** The set's digest: the lowercase hex sha256 of `JSON.stringify` over the decoded document's canonical form. */
export function providerSetDigest(document: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(document)))
    .digest("hex");
}
