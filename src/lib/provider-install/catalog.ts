/**
 * The provider catalog, `libredb.provider-catalog/1`: the one file `catalog.json` of `@libredb/provider-catalog`, which
 * the plugins release publishes beside the provider packages, read strictly from its bytes. It is data: the installer
 * reads it only after the catalog package passed the same verification a provider package does, and runs nothing in it.
 *
 *     { "schema": "libredb.provider-catalog/1", "sequence": 14,
 *       "packages": { "<name>": { "<version>": {
 *         "integrity", "contract", "engines", "native", "stateDirectory", "unpackedSize", "withdrawn", "review" } } } }
 *
 * - `sequence`: a positive safe integer, one higher with each catalog version, so an older catalog can be told apart.
 * - `packages`: provider package names (`@libredb/provider-` and a name, not the SDK nor the catalog), each with at
 *   least one exact version, each version a row: `integrity` `sha512-` and the base64 of 64 bytes, `contract` the
 *   envelope's `MAJOR.MINOR` form, `engines` 1 to `LOCK_ENGINE_CAP` distinct engine ids, `native` and
 *   `stateDirectory` booleans, `unpackedSize` a positive safe integer, `withdrawn` null or `{ "reason", "advisory" }`,
 *   one line each of at most 1,024 and 256 characters without a control character, and `review` null, the one value
 *   this catalog version defines.
 * - Every object is closed and every member required. Every refusal is collected and answered as `catalog-shape` with
 *   its JSON pointer and its problem, never the value; a name or version key is escaped in the pointer (RFC 6901).
 *
 * The catalog read is frozen at every level, its name and version records without a prototype, so a lookup by a name
 * reads only a key the catalog holds. Pure: it reads no file, fetches nothing and runs nothing.
 */
import { decodeJson } from "@/lib/provider-host/provider-artifact";
import { ENGINE_ID_FORM, LOCK_ENGINE_CAP } from "@/lib/provider-host/providers-lock-format";
import {
  type DocumentProblem,
  type DocumentRefusal,
  documentRefusal,
  isExactVersion,
  isJsonObject,
  isProviderPackageName,
  isSha512Integrity,
  keyRefusals,
  pointerToken,
} from "./document-forms";

/** The catalog's schema, the one value of its `schema` key. */
const CATALOG_SCHEMA = "libredb.provider-catalog/1";

const TOP_KEYS = ["schema", "sequence", "packages"] as const;
const ROW_KEYS = [
  "integrity",
  "contract",
  "engines",
  "native",
  "stateDirectory",
  "unpackedSize",
  "withdrawn",
  "review",
] as const;
const WITHDRAWN_KEYS = ["reason", "advisory"] as const;

/** A provider contract as a manifest's envelope states it, `MAJOR.MINOR` (src/lib/provider-host/admission-record.ts). */
const CONTRACT_FORM = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

/** One line of text: no C0 or C1 control character, so it prints as one line and moves no terminal cursor. */
const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f]+$/;
const REASON_MAX_LENGTH = 1024;
const ADVISORY_MAX_LENGTH = 256;

/** The rule a catalog is refused under. */
export type CatalogRule = "catalog-shape";

export type CatalogRefusal = DocumentRefusal<CatalogRule>;

/** Why a version was withdrawn, and the advisory that says so. */
export interface CatalogWithdrawal {
  readonly reason: string;
  readonly advisory: string;
}

/** What the catalog states of one version of one package. */
export interface CatalogRow {
  readonly integrity: string;
  readonly contract: string;
  readonly engines: readonly string[];
  readonly native: boolean;
  readonly stateDirectory: boolean;
  readonly unpackedSize: number;
  readonly withdrawn: CatalogWithdrawal | null;
  readonly review: null;
}

/** A catalog the reader admitted: its sequence and its rows by package name, then by version. */
export interface ProviderCatalog {
  readonly sequence: number;
  readonly packages: Readonly<Record<string, Readonly<Record<string, CatalogRow>>>>;
}

/** The refusals of one read, and the pushes of one rule into them. */
class Refusals {
  readonly list: CatalogRefusal[] = [];

  add(pointer: string, problem: DocumentProblem): undefined {
    this.list.push(documentRefusal("catalog-shape", pointer, problem));
    return undefined;
  }

  keys(value: Record<string, unknown>, required: readonly string[], pointer: string): void {
    this.list.push(...keyRefusals("catalog-shape", value, required, [], pointer));
  }
}

/** A frozen record of `entries` without a prototype. */
function frozenRecord<T>(entries: readonly (readonly [string, T])[]): Readonly<Record<string, T>> {
  const record: Record<string, T> = Object.create(null);
  for (const [key, value] of entries) record[key] = value;
  return Object.freeze(record);
}

/** The positive safe integer at `pointer`, or `undefined` with its refusal. */
function readPositiveInteger(value: unknown, pointer: string, refusals: Refusals): number | undefined {
  if (typeof value !== "number") return refusals.add(pointer, "wrong-type");
  if (!Number.isSafeInteger(value) || value < 1) return refusals.add(pointer, "out-of-range");
  return value;
}

/** The string at `pointer` that `isValid` holds for, or `undefined` with its refusal. */
function readString(
  value: unknown,
  pointer: string,
  isValid: (text: string) => boolean,
  refusals: Refusals,
): string | undefined {
  if (typeof value !== "string") return refusals.add(pointer, "wrong-type");
  if (!isValid(value)) return refusals.add(pointer, "pattern-mismatch");
  return value;
}

/** The boolean at `pointer`, or `undefined` with its refusal. */
function readBoolean(value: unknown, pointer: string, refusals: Refusals): boolean | undefined {
  return typeof value === "boolean" ? value : refusals.add(pointer, "wrong-type");
}

function isEngineId(text: string): boolean {
  return text.length <= ENGINE_ID_FORM.maxLength && ENGINE_ID_FORM.pattern.test(text);
}

/** The engine ids at `pointer`, or `undefined` with their refusals. */
function readEngines(value: unknown, pointer: string, refusals: Refusals): readonly string[] | undefined {
  if (!Array.isArray(value)) return refusals.add(pointer, "wrong-type");
  if (value.length === 0) return refusals.add(pointer, "too-few");
  if (value.length > LOCK_ENGINE_CAP) return refusals.add(pointer, "too-many");
  const before = refusals.list.length;
  const engines: string[] = [];
  value.forEach((item: unknown, index) => {
    const engine = readString(item, `${pointer}/${index}`, isEngineId, refusals);
    if (engine === undefined) return;
    if (engines.includes(engine)) refusals.add(`${pointer}/${index}`, "duplicate");
    engines.push(engine);
  });
  return refusals.list.length > before ? undefined : Object.freeze(engines);
}

function oneLine(maxLength: number): (text: string) => boolean {
  return (text) => text.length <= maxLength && ONE_LINE.test(text);
}

/** The withdrawal at `pointer`, `null`, or `undefined` with its refusals. */
function readWithdrawn(value: unknown, pointer: string, refusals: Refusals): CatalogWithdrawal | null | undefined {
  if (value === null) return null;
  if (!isJsonObject(value)) return refusals.add(pointer, "wrong-type");
  const before = refusals.list.length;
  refusals.keys(value, WITHDRAWN_KEYS, pointer);
  const reason = Object.hasOwn(value, "reason")
    ? readString(value.reason, `${pointer}/reason`, oneLine(REASON_MAX_LENGTH), refusals)
    : undefined;
  const advisory = Object.hasOwn(value, "advisory")
    ? readString(value.advisory, `${pointer}/advisory`, oneLine(ADVISORY_MAX_LENGTH), refusals)
    : undefined;
  if (reason === undefined || advisory === undefined || refusals.list.length > before) return undefined;
  return Object.freeze({ reason, advisory });
}

/** The row at `pointer`, or `undefined` with its refusals. */
function readRow(value: unknown, pointer: string, refusals: Refusals): CatalogRow | undefined {
  if (!isJsonObject(value)) return refusals.add(pointer, "wrong-type");
  const before = refusals.list.length;
  refusals.keys(value, ROW_KEYS, pointer);
  if (refusals.list.length > before) return undefined;
  const integrity = readString(value.integrity, `${pointer}/integrity`, isSha512Integrity, refusals);
  const contract = readString(value.contract, `${pointer}/contract`, (text) => CONTRACT_FORM.test(text), refusals);
  const engines = readEngines(value.engines, `${pointer}/engines`, refusals);
  const native = readBoolean(value.native, `${pointer}/native`, refusals);
  const stateDirectory = readBoolean(value.stateDirectory, `${pointer}/stateDirectory`, refusals);
  const unpackedSize = readPositiveInteger(value.unpackedSize, `${pointer}/unpackedSize`, refusals);
  const withdrawn = readWithdrawn(value.withdrawn, `${pointer}/withdrawn`, refusals);
  if (value.review !== null) refusals.add(`${pointer}/review`, "value-not-allowed");
  if (
    integrity === undefined ||
    contract === undefined ||
    engines === undefined ||
    native === undefined ||
    stateDirectory === undefined ||
    unpackedSize === undefined ||
    withdrawn === undefined ||
    refusals.list.length > before
  ) {
    return undefined;
  }
  return Object.freeze({ integrity, contract, engines, native, stateDirectory, unpackedSize, withdrawn, review: null });
}

/**
 * The refusals of one catalog row at `pointer`, none when the catalog would read it: the row reader the catalog itself
 * uses, for a document that carries a row it read (the installer's catalog report, ./report).
 */
export function catalogRowRefusals(value: unknown, pointer: string): readonly CatalogRefusal[] {
  const refusals = new Refusals();
  readRow(value, pointer, refusals);
  return refusals.list;
}

/** The versions of one package at `pointer`, or `undefined` with their refusals. */
function readVersions(
  value: unknown,
  pointer: string,
  refusals: Refusals,
): Readonly<Record<string, CatalogRow>> | undefined {
  if (!isJsonObject(value)) return refusals.add(pointer, "wrong-type");
  const versions = Object.keys(value);
  if (versions.length === 0) return refusals.add(pointer, "too-few");
  const before = refusals.list.length;
  const rows: (readonly [string, CatalogRow])[] = [];
  for (const version of versions) {
    const at = `${pointer}/${pointerToken(version)}`;
    if (!isExactVersion(version)) {
      refusals.add(at, "pattern-mismatch");
      continue;
    }
    const row = readRow(value[version], at, refusals);
    if (row !== undefined) rows.push([version, row]);
  }
  return refusals.list.length > before ? undefined : frozenRecord(rows);
}

/** The packages at `/packages`, or `undefined` with their refusals. */
function readPackages(
  value: unknown,
  refusals: Refusals,
): Readonly<Record<string, Readonly<Record<string, CatalogRow>>>> | undefined {
  if (!isJsonObject(value)) return refusals.add("/packages", "wrong-type");
  const before = refusals.list.length;
  const packages: (readonly [string, Readonly<Record<string, CatalogRow>>])[] = [];
  for (const name of Object.keys(value)) {
    const at = `/packages/${pointerToken(name)}`;
    if (!isProviderPackageName(name)) {
      refusals.add(at, "outside-scope");
      continue;
    }
    const versions = readVersions(value[name], at, refusals);
    if (versions !== undefined) packages.push([name, versions]);
  }
  return refusals.list.length > before ? undefined : frozenRecord(packages);
}

/**
 * The provider catalog in `bytes`, UTF-8 JSON without a byte order mark, frozen at every level; or every refusal of
 * it, in document order, each frozen.
 */
export function readProviderCatalog(bytes: Uint8Array): ProviderCatalog | CatalogRefusal[] {
  const refusals = new Refusals();
  const decoded = decodeJson(bytes);
  if (decoded === undefined) {
    refusals.add("", "not-json");
    return refusals.list;
  }
  const document = decoded.value;
  if (!isJsonObject(document)) {
    refusals.add("", "wrong-type");
    return refusals.list;
  }
  refusals.keys(document, TOP_KEYS, "");
  if (Object.hasOwn(document, "schema") && document.schema !== CATALOG_SCHEMA) {
    refusals.add("/schema", "value-not-allowed");
  }
  const sequence = Object.hasOwn(document, "sequence")
    ? readPositiveInteger(document.sequence, "/sequence", refusals)
    : undefined;
  const packages = Object.hasOwn(document, "packages") ? readPackages(document.packages, refusals) : undefined;
  if (sequence === undefined || packages === undefined || refusals.list.length > 0) return refusals.list;
  return Object.freeze({ sequence, packages });
}
