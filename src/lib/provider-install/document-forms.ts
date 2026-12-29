/**
 * The forms the provider installer's documents share, the provider set (`./set`), the provider catalog (`./catalog`)
 * and the installer's reports (`./report`): a refusal named by its rule, the JSON pointer of the value and a problem from one closed list, never
 * by the value; the key check of an object; and the forms of a provider
 * package name, an exact version and a sha512 integrity.
 *
 * Pure: it reads no file and runs nothing.
 */
import { INTEGRITY_FORM, PACKAGE_VERSION_FORM } from "@/lib/provider-host/providers-lock-format";

/** What a refusal says of the value at its pointer, in the shape vocabulary of the lock reader with four more. */
export type DocumentProblem =
  | "not-json"
  | "wrong-type"
  | "unknown-key"
  | "missing-key"
  | "value-not-allowed"
  | "pattern-mismatch"
  | "out-of-range"
  | "too-few"
  | "too-many"
  | "duplicate"
  | "out-of-order"
  | "outside-scope";

/** One refusal of a document: its rule, the JSON pointer of the value refused and what is wrong with it. */
export interface DocumentRefusal<Rule extends string> {
  readonly rule: Rule;
  readonly pointer: string;
  readonly problem: DocumentProblem;
}

/** A frozen refusal. */
export function documentRefusal<Rule extends string>(
  rule: Rule,
  pointer: string,
  problem: DocumentProblem,
): DocumentRefusal<Rule> {
  return Object.freeze({ rule, pointer, problem });
}

/** `key` as one reference token of a JSON pointer (RFC 6901): `~` as `~0`, then `/` as `~1`. */
export function pointerToken(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

/** A JSON object: not null, not a list. */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The refusals of `value`'s keys under `rule`: each key outside `required` and `optional` as `unknown-key`, in the
 * object's order, then each of `required` it does not hold as `missing-key`, in `required`'s order.
 */
export function keyRefusals<Rule extends string>(
  rule: Rule,
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  pointer: string,
): DocumentRefusal<Rule>[] {
  const unknown = Object.keys(value)
    .filter((key) => !required.includes(key) && !optional.includes(key))
    .map((key) => documentRefusal(rule, `${pointer}/${pointerToken(key)}`, "unknown-key"));
  const missing = required
    .filter((key) => !Object.hasOwn(value, key))
    .map((key) => documentRefusal(rule, `${pointer}/${pointerToken(key)}`, "missing-key"));
  return [...unknown, ...missing];
}

/**
 * A provider package name: `@libredb/provider-` and a name of the npm form, at most 214 characters. Two names of that
 * scope are not provider packages and are refused: the provider SDK and the provider catalog.
 */
const PROVIDER_NAME = /^@libredb\/provider-[a-z0-9][a-z0-9._-]*$/;
const PACKAGE_NAME_MAX_LENGTH = 214;
const NOT_PROVIDER_PACKAGES: readonly string[] = ["@libredb/provider-sdk", "@libredb/provider-catalog"];

export function isProviderPackageName(name: string): boolean {
  return name.length <= PACKAGE_NAME_MAX_LENGTH && PROVIDER_NAME.test(name) && !NOT_PROVIDER_PACKAGES.includes(name);
}

/** An exact version, never a range: the lock's own form (`PACKAGE_VERSION_FORM`). */
export function isExactVersion(version: string): boolean {
  return version.length <= PACKAGE_VERSION_FORM.maxLength && PACKAGE_VERSION_FORM.pattern.test(version);
}

/** `sha512-` and the canonical padded base64 of 64 bytes: the lock's own form of a registry entry (`INTEGRITY_FORM`). */
export function isSha512Integrity(integrity: string): boolean {
  return integrity.length <= INTEGRITY_FORM.maxLength && INTEGRITY_FORM.pattern.test(integrity);
}
