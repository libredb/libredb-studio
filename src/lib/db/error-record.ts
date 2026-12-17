/**
 * The error record: what a failed call answers beside its words, as closed fields a reader can branch on.
 *
 * - `kind`: which class of failure it is, one per error class of `./errors`. A class declared elsewhere, such as a
 *   provider's own `QueryError` subclass, takes the kind of its nearest class here, so a kind decides exactly what
 *   `instanceof` decides. Any other thrown value is `internal`.
 * - `code`: the `ApiErrorCode` for every database kind, and `INTERNAL_ERROR` for `internal`; for the two execution
 *   profile kinds, the refusal's `ExecutionProfileDenyCode`, the closed code every reader of those errors branches on.
 * - `sqlState`: the five-character SQLSTATE the driver reported, when it reported one (`DatabaseError.sqlstate`).
 * - `engineCode`: an engine's own error code, which only a provider package's error carries, through its record below.
 * - `outcome`: `not-sent` when the statement never reached the database, because Studio refused it before sending
 *   it, the provider's connect failed, or the provider found a held transaction's session already ended before sending
 *   (`TransactionLostError` raised with `beforeSend`); `unknown` otherwise, since the statement may have run.
 * - `sessionState`: whether the session is in a transaction. Defined and read here; no error carries one yet.
 *
 * The record holds no text of the error: no message, detail, statement or identifier. The full record is built only
 * by `errorRecord` in src/lib/db/operations/provider-text.ts, which applies the core scrub first, so its string
 * fields are never a credential of the connection; a withheld error's record keeps its kind, code and outcome and
 * leaves out its SQLSTATE and engine code. `readErrorRecord` reads one from the wire and refuses anything
 * else by naming the field, never its value.
 *
 * A provider package raises a kind as data: the `Error` that the SDK's
 * `providerError` returns, carrying a record under `PROVIDER_ERROR_KEY`. `errorKind` reads Studio's classes only, so
 * such a value is `internal` to it; `packageErrorKind` reads the record, and only the one answer of a package's failure
 * (`packageFailureAnswer` in src/lib/api/package-errors.ts) calls it.
 *
 * The record's fields, their vocabularies and patterns are the provider contract's (`@libredb/provider-sdk/errors`,
 * the contract's section "9. Errors", https://github.com/libredb/libredb-studio-plugins/blob/@libredb/provider-sdk@0.5.0/sdk/CONTRACT.md); this module is core's reading of Studio's error classes into a
 * record, with Studio's own code vocabulary.
 *
 * Free of Node-only globals and of server-only imports, so every bundle that carries `./errors` can carry it.
 */
import {
  type ErrorRecord as ContractErrorRecord,
  ENGINE_CODE_PATTERN,
  ERROR_KINDS,
  type ErrorKind,
  EXECUTE_OUTCOMES,
  type ExecuteOutcome,
  isFixStatement,
  PROVIDER_ERROR_KEY,
  PROVIDER_ERROR_KINDS,
  PROVIDER_NOT_SENT_KINDS,
  PROVIDER_PROFILE_DENY_CODES,
  type ProviderErrorKind,
  type ProviderProfileDenyCode,
  SESSION_STATES,
  SQLSTATE_PATTERN,
} from "@libredb/provider-sdk/errors";
import { ApiErrorCode } from "@/lib/api/error-codes";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  CutValueRefusal,
  DatabaseConfigError,
  DatabaseError,
  type ExecutionProfileDenyCode,
  ExecutionProfileError,
  FacetNotOfferedError,
  OffsetUnsupportedError,
  PackageEngineUnsupportedError,
  PermissionDeniedError,
  PoolExhaustedError,
  ProviderTextWithheldError,
  ProviderUnavailableError,
  QueryCancelledError,
  QueryError,
  ReadAllowanceExceededError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioByteBudgetRefusal,
  StudioObjectModelRefusal,
  StudioOffsetRefusal,
  StudioProfileRefusal,
  StudioRowBudgetRefusal,
  StudioTimeBudgetRefusal,
  StudioTimeoutRefusal,
  TimeBudgetRefusal,
  TimeoutError,
  TransactionLostError,
  UnknownProviderError,
} from "./errors";

/** The record's code: an API code, or a deny code for the two execution profile kinds. */
export type ErrorRecordCode = ApiErrorCode | ExecutionProfileDenyCode;

/** The contract's record with Studio's code vocabulary. */
export type ErrorRecord = ContractErrorRecord<ErrorRecordCode>;

/** Every deny code, held complete by its type: a code added to `ExecutionProfileDenyCode` fails typecheck here. */
const DENY_CODES: Readonly<Record<ExecutionProfileDenyCode, true>> = {
  UNSUPPORTED_PROFILE: true,
  PROFILE_UNSUPPORTED_BY_PROVIDER: true,
  PROFILE_ENGINE_NOT_REVIEWED: true,
  PROFILE_UNSUPPORTED_TARGET: true,
  PROFILE_PRIVILEGES_TOO_BROAD: true,
  PROFILE_PRIVILEGES_TOO_NARROW: true,
  PROFILE_SERVER_UNENFORCED: true,
  AGENT_CREDENTIAL_UNRESOLVABLE: true,
  AGENT_CREDENTIAL_WITH_CONNECTION_STRING: true,
  CONNECTION_SECRET_UNRESOLVABLE: true,
  AGENT_CREDENTIAL_REQUIRED: true,
  READ_ROOTS_REQUIRED: true,
};

export const EXECUTION_PROFILE_DENY_CODES = Object.keys(DENY_CODES) as readonly ExecutionProfileDenyCode[];

const API_CODES: ReadonlySet<string> = new Set(Object.values(ApiErrorCode));

/**
 * Each class's prototype and its kind. A kind is found by walking the thrown value's prototype chain to the first
 * prototype here, so the order of the entries does not matter, and no property of the error is read: a provider class
 * may have an own field of the same name and another meaning, as `TransportError`'s `kind` has.
 */
const KIND_OF_PROTOTYPE: ReadonlyMap<object, ErrorKind> = new Map<object, ErrorKind>([
  [DatabaseError.prototype, "database"],
  [DatabaseConfigError.prototype, "config"],
  [UnknownProviderError.prototype, "unknown-provider"],
  [ProviderUnavailableError.prototype, "provider-unavailable"],
  [PackageEngineUnsupportedError.prototype, "package-engine-unsupported"],
  [FacetNotOfferedError.prototype, "not-offered"],
  [ConnectionError.prototype, "connection"],
  [TransactionLostError.prototype, "transaction-lost"],
  [AuthenticationError.prototype, "authentication"],
  [PermissionDeniedError.prototype, "permission"],
  [PoolExhaustedError.prototype, "pool-exhausted"],
  [QueryError.prototype, "query"],
  [OffsetUnsupportedError.prototype, "offset-unsupported"],
  [StudioOffsetRefusal.prototype, "studio-offset-refusal"],
  [StudioObjectModelRefusal.prototype, "studio-object-model-refusal"],
  [RefusedBeforeSendError.prototype, "refused-before-send"],
  [ReadAllowanceExceededError.prototype, "read-allowance-exceeded"],
  [RowBudgetRefusal.prototype, "row-budget-refusal"],
  [ByteBudgetRefusal.prototype, "byte-budget-refusal"],
  [TimeBudgetRefusal.prototype, "time-budget-refusal"],
  [CutValueRefusal.prototype, "cut-value-refusal"],
  [SerialisedResultRefusal.prototype, "serialised-result-refusal"],
  [StudioRowBudgetRefusal.prototype, "studio-row-budget-refusal"],
  [StudioByteBudgetRefusal.prototype, "studio-byte-budget-refusal"],
  [StudioTimeBudgetRefusal.prototype, "studio-time-budget-refusal"],
  [TimeoutError.prototype, "timeout"],
  [StudioTimeoutRefusal.prototype, "studio-timeout-refusal"],
  [QueryCancelledError.prototype, "cancelled"],
  [ExecutionProfileError.prototype, "execution-profile"],
  [StudioProfileRefusal.prototype, "studio-profile-refusal"],
  [ProviderTextWithheldError.prototype, "provider-text-withheld"],
]);

const PROFILE_KINDS: ReadonlySet<ErrorKind> = new Set(["execution-profile", "studio-profile-refusal"]);

/** The kind of a thrown value: its nearest class's, or `internal` when it is no error class of `./errors`. */
export function errorKind(error: unknown): ErrorKind {
  if (typeof error !== "object" || error === null) return "internal";
  for (let prototype = Object.getPrototypeOf(error); prototype !== null; prototype = Object.getPrototypeOf(prototype)) {
    const kind = KIND_OF_PROTOTYPE.get(prototype);
    if (kind !== undefined) return kind;
  }
  return "internal";
}

/** The record's code for a thrown value: its deny code, its API code or `DATABASE_ERROR`, or `INTERNAL_ERROR`. */
export function errorCode(error: unknown): ErrorRecordCode {
  const kind = errorKind(error);
  if (kind === "internal") return ApiErrorCode.INTERNAL_ERROR;
  if (PROFILE_KINDS.has(kind)) return (error as ExecutionProfileError).reasonCode;
  return (error as DatabaseError).code ?? ApiErrorCode.DATABASE_ERROR;
}

/** `not-sent` when the error says the statement never reached the database, `unknown` otherwise. */
export function errorOutcome(error: unknown): ExecuteOutcome {
  if (error instanceof DatabaseError || error instanceof ExecutionProfileError) return error.outcome ?? "unknown";
  return "unknown";
}

/** A value `readErrorRecord` refused. `field` names the field at fault; neither it nor the message holds its value. */
export class ErrorRecordError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "ErrorRecordError";
    Object.setPrototypeOf(this, ErrorRecordError.prototype);
  }
}

const RECORD_KEYS: ReadonlySet<string> = new Set(["kind", "code", "sqlState", "engineCode", "outcome", "sessionState"]);

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

/** The optional string field `key` of `value`, refused when it is present and does not hold. */
function optional<T extends string>(
  value: Record<string, unknown>,
  key: string,
  holds: (field: unknown) => field is T,
  what: string,
): T | undefined {
  if (!(key in value)) return undefined;
  if (!holds(value[key])) throw new ErrorRecordError(key, `The error record's ${key} is not ${what}.`);
  return value[key];
}

/**
 * The record a JSON value holds, read strictly: a value that is not an object, a missing `kind` or `code`, a field
 * outside its vocabulary or pattern, a code of the wrong family for its kind, or a key the record does not define is
 * refused with an `ErrorRecordError` naming the field.
 */
export function readErrorRecord(value: unknown): ErrorRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ErrorRecordError("record", "An error record is a JSON object.");
  }
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (!RECORD_KEYS.has(key)) throw new ErrorRecordError(key, "The error record has a field it does not define.");
  }
  const kind = fields.kind;
  if (!isOneOf(ERROR_KINDS, kind)) throw new ErrorRecordError("kind", "The error record's kind is not an error kind.");
  const code = fields.code;
  const profile = PROFILE_KINDS.has(kind);
  if (profile ? !isOneOf(EXECUTION_PROFILE_DENY_CODES, code) : !(typeof code === "string" && API_CODES.has(code))) {
    throw new ErrorRecordError(
      "code",
      profile
        ? "The error record's code is not an execution profile deny code, which its kind takes."
        : "The error record's code is not an API error code, which its kind takes.",
    );
  }
  const sqlState = optional(
    fields,
    "sqlState",
    (field): field is string => typeof field === "string" && SQLSTATE_PATTERN.test(field),
    "a SQLSTATE",
  );
  const engineCode = optional(
    fields,
    "engineCode",
    (field): field is string => typeof field === "string" && ENGINE_CODE_PATTERN.test(field),
    "an engine code",
  );
  const outcome = optional(fields, "outcome", (field) => isOneOf(EXECUTE_OUTCOMES, field), "an execute outcome");
  const sessionState = optional(fields, "sessionState", (field) => isOneOf(SESSION_STATES, field), "a session state");
  return {
    kind,
    code: code as ErrorRecordCode,
    ...(sqlState === undefined ? {} : { sqlState }),
    ...(engineCode === undefined ? {} : { engineCode }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(sessionState === undefined ? {} : { sessionState }),
  };
}

/** What `packageErrorKind` reads from a provider package's thrown record: its kind and the members it carries. */
export type PackageErrorKind =
  | {
      readonly kind: ProviderErrorKind;
      readonly outcome?: "not-sent";
      readonly engineCode?: string;
      readonly sqlState?: string;
      readonly reasonCode?: ProviderProfileDenyCode;
      readonly fixStatement?: string;
    }
  | { readonly kind: "internal" };

const PACKAGE_RECORD_KEYS = ["kind", "outcome", "engineCode", "sqlState", "reasonCode", "fixStatement"] as const;

const PACKAGE_RECORD_MEMBERS: ReadonlySet<PropertyKey> = new Set(PACKAGE_RECORD_KEYS);

const INTERNAL: PackageErrorKind = Object.freeze({ kind: "internal" });

/** The value of `object`'s own data property `key`, or `undefined` when it has none; a getter is never run. */
function ownData(object: object, key: PropertyKey): { readonly value: unknown } | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor ? { value: descriptor.value } : undefined;
}

/**
 * The kind a provider package's thrown value raises as data: the record the
 * SDK's `providerError` put under `PROVIDER_ERROR_KEY`, read from own data properties only, so no getter of the package
 * runs. The value must be an `Error`, the brand an own data property, and the record a plain object whose own keys,
 * symbols included, are among `kind`, `outcome`, `engineCode`, `sqlState`, `reasonCode` and `fixStatement`, each an
 * own data property: `kind` one of `PROVIDER_ERROR_KINDS`, `outcome` absent or `not-sent` on a kind of
 * `PROVIDER_NOT_SENT_KINDS`, the engine code and the SQLSTATE matching their patterns, `reasonCode` absent or one of
 * `PROVIDER_PROFILE_DENY_CODES` on kind `execution-profile`, so a deny code the SDK would refuse is never passed
 * through, and `fixStatement` absent or one the SDK's `isFixStatement` admits on kind `authentication`. Anything else is
 * `internal`, the reading of any value a package throws that is no such record. The record need not be frozen, since it
 * is read once here; a value whose reading throws, such as a revoked proxy, throws here as it does in `errorKind`.
 */
export function packageErrorKind(error: unknown): PackageErrorKind {
  if (!(error instanceof Error)) return INTERNAL;
  const brand = ownData(error, PROVIDER_ERROR_KEY);
  const record = brand?.value;
  if (typeof record !== "object" || record === null) return INTERNAL;
  const prototype = Object.getPrototypeOf(record);
  if (prototype !== Object.prototype && prototype !== null) return INTERNAL;
  if (Reflect.ownKeys(record).some((key) => !PACKAGE_RECORD_MEMBERS.has(key))) return INTERNAL;
  const members = PACKAGE_RECORD_KEYS.map((key) =>
    Object.hasOwn(record, key) ? ownData(record, key) : { value: undefined },
  );
  if (members.some((member) => member === undefined)) return INTERNAL;
  const [kind, outcome, engineCode, sqlState, reasonCode, fixStatement] = members.map((member) => member?.value);
  if (!isOneOf(PROVIDER_ERROR_KINDS, kind)) return INTERNAL;
  if (outcome !== undefined && !(outcome === "not-sent" && isOneOf(PROVIDER_NOT_SENT_KINDS, kind))) return INTERNAL;
  if (engineCode !== undefined && !(typeof engineCode === "string" && ENGINE_CODE_PATTERN.test(engineCode))) {
    return INTERNAL;
  }
  if (sqlState !== undefined && !(typeof sqlState === "string" && SQLSTATE_PATTERN.test(sqlState))) return INTERNAL;
  if (reasonCode !== undefined && !(kind === "execution-profile" && isOneOf(PROVIDER_PROFILE_DENY_CODES, reasonCode))) {
    return INTERNAL;
  }
  if (fixStatement !== undefined && !(kind === "authentication" && isFixStatement(fixStatement))) return INTERNAL;
  return {
    kind,
    ...(outcome === undefined ? {} : { outcome: "not-sent" as const }),
    ...(engineCode === undefined ? {} : { engineCode: engineCode as string }),
    ...(sqlState === undefined ? {} : { sqlState: sqlState as string }),
    ...(reasonCode === undefined ? {} : { reasonCode: reasonCode as ProviderProfileDenyCode }),
    ...(fixStatement === undefined ? {} : { fixStatement }),
  };
}

/**
 * The registered key under which a provider package's `query` error states its position, beside the record: the
 * `PROVIDER_ERROR_POSITION_KEY` of libredb/libredb-studio-plugins#89, written out here because SDK 0.5.0 does not
 * export it.
 */
const PROVIDER_ERROR_POSITION_KEY = Symbol.for("libredb.provider-error-position");

/**
 * Where a provider package's `error` says the fault lies in the statement it was sent, from 1 in UTF-16 code units: the
 * position it states under `PROVIDER_ERROR_POSITION_KEY`, read as `packageErrorKind` reads the record, from an own data
 * property only. Undefined where it states none, or a value that is no whole number from 1, which costs the failure its
 * position and never its kind. It counts in the statement as sent, so only the reader that holds the request's own text
 * may answer it (`notePackageBound` in src/lib/api/package-errors.ts).
 */
export function packageErrorPosition(error: Error): number | undefined {
  const position = ownData(error, PROVIDER_ERROR_POSITION_KEY)?.value;
  return typeof position === "number" && Number.isSafeInteger(position) && position >= 1 ? position : undefined;
}
