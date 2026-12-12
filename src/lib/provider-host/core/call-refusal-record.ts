/**
 * The SDK's call refusal read by its record, never by its class. A provider package inlines its own copy of the
 * SDK code it imports, so a `CallRefusalError` its result source throws is an instance of the package's copy of the
 * class, never of the copy Studio imports; Studio's own copy throws the same record. So the host reads a call refusal
 * by what the SDK's class puts on its instance, as `packageErrorKind` (src/lib/db/error-record.ts) reads a provider
 * error's record under `PROVIDER_ERROR_KEY`: an `Error` whose own data `name` is `CallRefusalError` and whose own data
 * `refusals` is an array of refusal records, each a plain object whose own keys are among `rule`, `pointer`, `name`,
 * `limit` and `size`, each an own data property: `rule` one of `CALL_REFUSAL_RULES`, `pointer` a string, `name` absent
 * or a string, `limit` and `size` absent or numbers.
 *
 * Only own data properties are read, so no getter of a package runs, and a proxy is never read. A value that states
 * the name but not the record is no such error: it is answered as any other value a package throws.
 */
import { types } from "node:util";
import { CALL_REFUSAL_RULES, type CallRefusal } from "@libredb/provider-sdk/calls";

/** The value of `object`'s own data property `key`, or `undefined` when it has none; a getter is never run. */
function ownData(object: object, key: PropertyKey): { readonly value: unknown } | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor ? { value: descriptor.value } : undefined;
}

/** Whether `value` is an `Error`, no proxy, whose own data `name` is `name`. */
function namedError(value: unknown, name: string): value is Error {
  return !types.isProxy(value) && value instanceof Error && ownData(value, "name")?.value === name;
}

/** Every member a refusal has; `satisfies` makes a member the SDK adds to `CallRefusal` a compile error here. */
const REFUSAL_MEMBERS = { rule: true, pointer: true, name: true, limit: true, size: true } as const satisfies Record<
  keyof CallRefusal,
  true
>;
const REFUSAL_KEYS: readonly PropertyKey[] = Object.freeze(Object.keys(REFUSAL_MEMBERS));
const RULES: readonly unknown[] = CALL_REFUSAL_RULES;

/** A fresh refusal of Studio's with the members of `value`, or undefined when `value` is no refusal record. */
function refusalRecord(value: unknown): CallRefusal | undefined {
  if (typeof value !== "object" || value === null || types.isProxy(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => !REFUSAL_KEYS.includes(key) || ownData(value, key) === undefined)) return undefined;
  const member = (key: string) => ownData(value, key)?.value;
  const [rule, pointer, name, limit, size] = ["rule", "pointer", "name", "limit", "size"].map((key) => member(key));
  if (!RULES.includes(rule) || typeof pointer !== "string") return undefined;
  if (name !== undefined && typeof name !== "string") return undefined;
  if ((limit !== undefined && typeof limit !== "number") || (size !== undefined && typeof size !== "number")) {
    return undefined;
  }
  return Object.freeze({
    rule: rule as CallRefusal["rule"],
    pointer,
    ...(name === undefined ? {} : { name }),
    ...(limit === undefined ? {} : { limit }),
    ...(size === undefined ? {} : { size }),
  });
}

/** A call refusal read by its record: its refusals, fresh and frozen, and its cause where it has one. */
export interface CallRefusalRecord {
  readonly refusals: readonly CallRefusal[];
  readonly cause?: unknown;
}

/**
 * The record of `error` where it is a call refusal of any copy of the SDK (see the module's docblock), or undefined
 * where it is not.
 */
export function callRefusalRecord(error: unknown): CallRefusalRecord | undefined {
  if (!namedError(error, "CallRefusalError")) return undefined;
  const list = ownData(error, "refusals")?.value;
  if (!Array.isArray(list) || types.isProxy(list)) return undefined;
  const length = ownData(list, "length")?.value as number;
  const refusals: CallRefusal[] = [];
  for (let index = 0; index < length; index += 1) {
    const refusal = refusalRecord(ownData(list, String(index))?.value);
    if (refusal === undefined) return undefined;
    refusals.push(refusal);
  }
  const cause = ownData(error, "cause");
  return {
    refusals: Object.freeze(refusals),
    ...(cause === undefined || cause.value === undefined ? {} : { cause: cause.value }),
  };
}
