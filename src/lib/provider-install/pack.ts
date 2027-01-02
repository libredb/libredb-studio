/**
 * The provider pack, `libredb.provider-pack/1`: one JSON file with the archive of a provider catalog and the archives of
 * provider packages, which the installer takes in place of the registry (`--from`) and writes (`--keep`).
 *
 *     { "schema": "libredb.provider-pack/1",
 *       "catalog": { "version", "integrity", "archive", "proof" },
 *       "packages": [ { "name", "version", "integrity", "archive" } ] }
 *
 * - `archive` is the canonical Base64 of the tarball as the registry serves it, at most `TARBALL_BYTE_CAP` bytes of it,
 *   all archives of a pack together at most `PACK_ARCHIVES_CAP`. `integrity` is a tarball's sha512 and `version` an exact
 *   version, both in the forms of the provider set.
 * - `proof` is the registry's attestations document of the catalog, any JSON value: the provenance check judges it.
 * - `packages`: at most `LOCK_ENTRY_CAP` packages, sorted by name in code-unit order, each name once, none of them
 *   being a pack of the catalog alone.
 * - Every object is closed. Every refusal is collected and answered as `install-pack` with its JSON pointer and its
 *   problem, never the value.
 *
 * A pack proves nothing about itself, its `integrity` members included: whoever reads one holds the sha512 computed over
 * an archive against the value it expects, and the catalog's provenance against the same bytes.
 * Pure: it reads no file, fetches nothing and runs nothing.
 */
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { LOCK_ENTRY_CAP, PACKAGE_NAME_FORM } from "@/lib/provider-host/providers-lock-format";
import {
  type DocumentRefusal,
  documentRefusal,
  isExactVersion,
  isJsonObject,
  isSha512Integrity,
  keyRefusals,
} from "./document-forms";
import { TARBALL_BYTE_CAP } from "./tarball";

/** The pack's schema, the one value of its `schema` key. */
const PACK_SCHEMA = "libredb.provider-pack/1";

/** The most bytes the archives of a pack have together: 32 MiB, three times all provider packages of 2027-01-02. */
export const PACK_ARCHIVES_CAP = 32 * 1024 * 1024;

/** The most bytes a pack file has: 48 MiB, which 32 MiB as Base64 fit with their names and the catalog's proof. */
export const PACK_FILE_CAP = 48 * 1024 * 1024;

const TOP_KEYS = ["schema", "catalog", "packages"] as const;
const CATALOG_KEYS = ["version", "integrity", "archive", "proof"] as const;
const PACKAGE_KEYS = ["name", "version", "integrity", "archive"] as const;

export type PackRefusal = DocumentRefusal<"install-pack">;

/** An archive as a pack holds it: its version, the integrity the pack states and its bytes as Base64. */
interface PackArchive {
  readonly version: string;
  readonly integrity: string;
  readonly archive: string;
}

/** The catalog of a pack, with the attestations document that proves it. */
export interface PackCatalog extends PackArchive {
  readonly proof: unknown;
}

/** One package of a pack. */
export interface PackPackage extends PackArchive {
  readonly name: string;
}

export interface ProviderPack {
  readonly catalog: PackCatalog;
  readonly packages: readonly PackPackage[];
}

/** The refusals of one read, and the pushes into them. */
class Refusals {
  readonly list: PackRefusal[] = [];

  add(pointer: string, problem: PackRefusal["problem"]): undefined {
    this.list.push(documentRefusal("install-pack", pointer, problem));
    return undefined;
  }

  /** The object at `pointer` with its keys checked, or undefined when it is none. */
  object(value: unknown, keys: readonly string[], pointer: string): Record<string, unknown> | undefined {
    if (!isJsonObject(value)) return this.add(pointer, "wrong-type");
    this.list.push(...keyRefusals("install-pack", value, keys, [], pointer));
    return value;
  }

  /** The string at `key` of the object at `pointer` when `isValid` holds. An absent key is refused by the key check. */
  string(object: Record<string, unknown>, key: string, pointer: string, isValid: (value: string) => boolean): string {
    if (!Object.hasOwn(object, key)) return "";
    const value = object[key];
    if (typeof value !== "string") this.add(`${pointer}/${key}`, "wrong-type");
    else if (isValid(value)) return value;
    else this.add(`${pointer}/${key}`, "pattern-mismatch");
    return "";
  }
}

/** The bytes a Base64 text stands for, from its length alone. */
function byteLength(archive: string): number {
  const padding = archive.endsWith("==") ? 2 : archive.endsWith("=") ? 1 : 0;
  return (archive.length / 4) * 3 - padding;
}

function isCanonicalBase64(text: string): boolean {
  return Buffer.from(text, "base64").toString("base64") === text;
}

function isPackageName(name: string): boolean {
  return name.length <= PACKAGE_NAME_FORM.maxLength && PACKAGE_NAME_FORM.pattern.test(name);
}

/** The version, integrity and archive of the object at `pointer`; whatever is refused is the empty text. */
function readArchive(object: Record<string, unknown>, pointer: string, refusals: Refusals): PackArchive {
  const version = refusals.string(object, "version", pointer, isExactVersion);
  const integrity = refusals.string(object, "integrity", pointer, isSha512Integrity);
  // The length is judged before the text is, so that no archive over its cap is decoded.
  if (typeof object.archive === "string" && byteLength(object.archive) > TARBALL_BYTE_CAP) {
    refusals.add(`${pointer}/archive`, "out-of-range");
    return { version, integrity, archive: "" };
  }
  return { version, integrity, archive: refusals.string(object, "archive", pointer, isCanonicalBase64) };
}

function readCatalog(value: unknown, refusals: Refusals): PackCatalog | undefined {
  const object = refusals.object(value, CATALOG_KEYS, "/catalog");
  return object && { ...readArchive(object, "/catalog", refusals), proof: object.proof };
}

function readPackages(value: unknown, refusals: Refusals): PackPackage[] | undefined {
  if (!Array.isArray(value)) return refusals.add("/packages", "wrong-type");
  if (value.length > LOCK_ENTRY_CAP) return refusals.add("/packages", "too-many");
  const packages: PackPackage[] = [];
  value.forEach((item: unknown, index) => {
    const pointer = `/packages/${index}`;
    const object = refusals.object(item, PACKAGE_KEYS, pointer);
    if (object === undefined) return;
    const name = refusals.string(object, "name", pointer, isPackageName);
    const above = packages.at(-1)?.name;
    if (name !== "" && above !== undefined && name <= above) {
      refusals.add(`${pointer}/name`, name === above ? "duplicate" : "out-of-order");
    }
    packages.push({ name, ...readArchive(object, pointer, refusals) });
  });
  return packages;
}

/** The bytes of all archives of `pack` together, which `PACK_ARCHIVES_CAP` bounds. */
export function packArchiveBytes(pack: ProviderPack): number {
  return [pack.catalog, ...pack.packages].reduce((total, { archive }) => total + byteLength(archive), 0);
}

/** The pack in `bytes`, UTF-8 JSON without a byte order mark; or every refusal of it, in document order. */
export function readPack(bytes: Uint8Array): ProviderPack | PackRefusal[] {
  const refusals = new Refusals();
  const decoded = decodeJson(bytes);
  if (decoded === undefined) {
    refusals.add("", "not-json");
    return refusals.list;
  }
  const document = refusals.object(decoded.value, TOP_KEYS, "");
  if (document === undefined) return refusals.list;
  if (Object.hasOwn(document, "schema") && document.schema !== PACK_SCHEMA) {
    refusals.add("/schema", "value-not-allowed");
  }
  const catalog = Object.hasOwn(document, "catalog") ? readCatalog(document.catalog, refusals) : undefined;
  const packages = Object.hasOwn(document, "packages") ? readPackages(document.packages, refusals) : undefined;
  if (catalog === undefined || packages === undefined || refusals.list.length > 0) return refusals.list;
  const pack = { catalog, packages };
  if (packArchiveBytes(pack) <= PACK_ARCHIVES_CAP) return pack;
  refusals.add("/packages", "out-of-range");
  return refusals.list;
}

/** The text of the file that holds `pack`: one line, since most of it is archives. */
export function packText(pack: ProviderPack): string {
  const { catalog, packages } = pack;
  return `${JSON.stringify({ schema: PACK_SCHEMA, catalog, packages })}\n`;
}
