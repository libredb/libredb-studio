/**
 * The SDK's call refusal read by its record, never by its class or its name. A provider package inlines its own copy
 * of the SDK code it imports, so a `CallRefusalError` its result source throws is an instance of the package's copy
 * of the class, never of the copy Studio imports; every copy puts the same record on its instance under
 * `CALL_REFUSAL_KEY`, and the SDK's `callRefusalRecord` reads it, own data only, whatever the value's name.
 *
 * A proxy is refused here before that read, since the SDK's reader would run its traps. A value without the record
 * is no call refusal: it is answered as any other value a package throws. A malformed record is thrown as the SDK's
 * `TypeError` naming the member, never read as a refusal nor as a plain package error. The cause is read from the
 * value's own data property `cause`, so no getter runs.
 */
import { types } from "node:util";
import { type CallRefusal, callRefusalRecord as sdkCallRefusalRecord } from "@libredb/provider-sdk/calls";

/** A call refusal read by its record: its refusals, fresh and frozen, and its cause where it has one. */
export interface CallRefusalRecord {
  readonly refusals: readonly CallRefusal[];
  readonly cause?: unknown;
}

/**
 * The record of `error` where it carries a call refusal record of any copy of the SDK (see the module's docblock), or
 * undefined where it carries none.
 *
 * @throws {TypeError} The SDK's, naming the member, for a record that is malformed.
 */
export function callRefusalRecord(error: unknown): CallRefusalRecord | undefined {
  if (types.isProxy(error)) return undefined;
  const record = sdkCallRefusalRecord(error);
  if (record === null) return undefined;
  // The SDK answered a record, so `error` is an object or a function.
  const cause = Object.getOwnPropertyDescriptor(error, "cause");
  return {
    refusals: record.refusals,
    ...(cause === undefined || !("value" in cause) || cause.value === undefined ? {} : { cause: cause.value }),
  };
}
