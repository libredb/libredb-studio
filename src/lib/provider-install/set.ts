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
 * - The set's digest (`providerSetDigest`) is the lowercase hex sha256 over the document's JSON with its keys sorted at
 *   every level and no whitespace: the one digest the installer prints and the store records with each set version.
 * Pure: it reads no file, fetches nothing and runs nothing.
 */
import { createHash } from "node:crypto";
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { LOCK_ENTRY_CAP } from "@/lib/provider-host/providers-lock-format";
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

const TOP_KEYS = ["schema", "catalog", "packages"] as const;
const PIN_KEYS = ["version", "integrity"] as const;
const PACKAGE_KEYS = ["name", "version", "integrity"] as const;
const PACKAGE_OPTIONAL_KEYS = ["downgrade"] as const;

/** The rules a set is refused under. */
export type SetRule = "set-shape" | "set-order" | "set-duplicate" | "install-scope";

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
    const above = packages.at(-1);
    if (above !== undefined && read.name === above.name) {
      refusals.push(documentRefusal("set-duplicate", `/packages/${index}/name`, "duplicate"));
    } else if (above !== undefined && read.name < above.name) {
      refusals.push(documentRefusal("set-order", `/packages/${index}/name`, "out-of-order"));
    }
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
  const document = decoded.value;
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
