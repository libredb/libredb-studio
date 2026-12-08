/**
 * The error record's contract (docs/providers/CONTRACT.md, Errors): the closed fields a failed call answers beside its
 * words, the vocabulary and pattern of each, the kinds a provider may raise, and the driver error row contract.
 *
 * Studio's core reads its error classes into a record (src/lib/db/error-record.ts); this module states what a record
 * may hold, so a provider, a host and a reader of an answer share one vocabulary, and gives a provider package the one
 * way it raises a kind, `providerError`, whose record core reads in that module (`packageErrorKind`).
 */
export type {
  AccessRefusal,
  DriverErrorClassifier,
  DriverErrorFields,
  LateDriverClassification,
} from "./driver-rows";

/**
 * Every kind, in the order of Studio's error classes (src/lib/db/errors.ts), and `internal` for any other thrown
 * value.
 */
export const ERROR_KINDS = [
  "database",
  "config",
  "unknown-provider",
  "provider-unavailable",
  "package-engine-unsupported",
  "not-offered",
  "connection",
  "transaction-lost",
  "authentication",
  "permission",
  "pool-exhausted",
  "query",
  "offset-unsupported",
  "studio-offset-refusal",
  "studio-object-model-refusal",
  "refused-before-send",
  "read-allowance-exceeded",
  "row-budget-refusal",
  "byte-budget-refusal",
  "time-budget-refusal",
  "cut-value-refusal",
  "serialised-result-refusal",
  "studio-row-budget-refusal",
  "studio-byte-budget-refusal",
  "studio-time-budget-refusal",
  "timeout",
  "studio-timeout-refusal",
  "cancelled",
  "execution-profile",
  "studio-profile-refusal",
  "provider-text-withheld",
  "internal",
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

/**
 * The kinds a provider raises, in `ERROR_KINDS` order: each is the kind of an error class provider code constructs.
 * A provider's own class takes the kind of its nearest contract class.
 */
export const PROVIDER_ERROR_KINDS = [
  "database",
  "config",
  "connection",
  "transaction-lost",
  "authentication",
  "permission",
  "pool-exhausted",
  "query",
  "offset-unsupported",
  "refused-before-send",
  "row-budget-refusal",
  "byte-budget-refusal",
  "time-budget-refusal",
  "cut-value-refusal",
  "serialised-result-refusal",
  "timeout",
  "cancelled",
  "execution-profile",
] as const satisfies readonly ErrorKind[];

export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

/** The kinds only Studio's core raises, in `ERROR_KINDS` order, each with the reason no provider raises it. */
export const CORE_ERROR_KINDS = [
  /** Raised from a connection's type before any provider is built, so no provider exists to raise it. */
  "unknown-provider",
  /** Raised from a connection's type whose provider package was refused at boot, so no provider exists to raise it. */
  "provider-unavailable",
  /**
   * Raised from a connection's type an admitted provider package serves, on a request the host does not serve for such
   * an engine yet, before the package's provider is called.
   */
  "package-engine-unsupported",
  /**
   * Core refuses a facet member from the engine's declaration before build and from the provider's declared
   * capabilities after connect: a provider declares what it offers, and never discovers a feature by being called.
   */
  "not-offered",
  /**
   * Studio's refusal, raised by the legacy bridge before the provider's read path is called, of an offset the
   * provider's prepare did not apply; a provider raises `offset-unsupported`.
   */
  "studio-offset-refusal",
  /**
   * Studio's refusal, before any call, of a tree request naming a level or a kind the session's object model does not
   * state; a provider is never sent such a request.
   */
  "studio-object-model-refusal",
  /**
   * The read allowance is core's budget across an agent run, and core's allowance object raises this refusal: a
   * provider charges the allowance it is handed and lets the refusal pass unchanged, but never constructs one.
   */
  "read-allowance-exceeded",
  /** Core's refusal of a provider's answer, in Studio's voice; a provider raises `row-budget-refusal`. */
  "studio-row-budget-refusal",
  /** Core's refusal of a provider's answer, in Studio's voice; a provider raises `byte-budget-refusal`. */
  "studio-byte-budget-refusal",
  /** Core's refusal of a provider's answer, in Studio's voice; a provider raises `time-budget-refusal`. */
  "studio-time-budget-refusal",
  /** A time limit Studio's own read set; a provider raises `timeout`. */
  "studio-timeout-refusal",
  /** An execution profile refusal Studio's own code wrote; a provider raises `execution-profile`. */
  "studio-profile-refusal",
  /** Core's replacement for an error whose text held a credential of the connection, built only by core's scrub. */
  "provider-text-withheld",
  /** No class: core's reading of a thrown value that is no contract error, so a provider never raises it on purpose. */
  "internal",
] as const satisfies readonly ErrorKind[];

export type CoreErrorKind = (typeof CORE_ERROR_KINDS)[number];

/** Whether the statement may have reached the database: `not-sent` when it cannot have, `unknown` otherwise. */
export const EXECUTE_OUTCOMES = ["not-sent", "unknown"] as const;

export type ExecuteOutcome = (typeof EXECUTE_OUTCOMES)[number];

/** Whether the session is in a transaction, an aborted one included, not in one, or unknown. */
export const SESSION_STATES = ["in-transaction", "not-in-transaction", "unknown"] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/**
 * The record: `kind` and `code` always, and the optional `sqlState`, `engineCode`, `outcome` and `sessionState`, each
 * in its vocabulary or pattern. It holds no text of the error. `Code` is the host's code vocabulary.
 */
export interface ErrorRecord<Code extends string = string> {
  readonly kind: ErrorKind;
  readonly code: Code;
  readonly sqlState?: string;
  readonly engineCode?: string;
  readonly outcome?: ExecuteOutcome;
  readonly sessionState?: SessionState;
}

/** A SQLSTATE: five digits or upper-case letters, with a digit, so a system code such as `EPIPE` is not read as one. */
export const SQLSTATE_PATTERN = /^(?=[A-Z]*\d)[0-9A-Z]{5}$/;

/**
 * An engine's own code: a number, a signed number, a prefixed or a named code (`1146`, `-204`, `ORA-00942`,
 * `NamespaceNotFound`).
 */
export const ENGINE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

/*
 * How a provider package raises an error kind (docs/providers/CONTRACT.md, clause E-9): as data, never as a class.
 *
 * A package bundles its own copy of this SDK into its artifact, so a class declared here would be a different class in
 * the package than in Studio, and no `instanceof` could read it. `providerError` instead brands a plain `Error` with a
 * frozen record under a key from the runtime's global symbol registry (`Symbol.for`), which every copy of this module
 * looks up to the same symbol; Studio's core reads the record from that key alone and answers the failure as the
 * error of that kind.
 */

/** The key of a provider error's record: one symbol in the global registry, whichever copy of the SDK asks for it. */
export const PROVIDER_ERROR_KEY: unique symbol = Symbol.for("libredb.provider-error");

/**
 * The provider kinds a package may claim not-sent for (clause E-5): a statement it refused before sending it, and a
 * call on a held transaction whose session it found ended before it sent anything.
 */
export const PROVIDER_NOT_SENT_KINDS = [
  "transaction-lost",
  "refused-before-send",
] as const satisfies readonly ProviderErrorKind[];

/**
 * Why a provider refused an execution profile, as a package states it on an `execution-profile` error's record: the
 * provider-facing subset of Studio's deny codes, in the order Studio's own type states them. Studio answers a stated
 * code as its execution profile refusal of that code, so an agent run's reason and repair sentence follow it, and a
 * refusal that states none as one whose provider implements no read-only statement path. The codes only Studio's own
 * code writes (an engine not on Studio's review record, a provider with no read-only path, a credential or seed
 * check) are not in the set.
 */
export const PROVIDER_PROFILE_DENY_CODES = Object.freeze([
  /** The target, a database or a mode the connection names, cannot be held read-only by the provider. */
  "PROFILE_UNSUPPORTED_TARGET",
  /** The principal the profile would run as holds privileges no read-only boundary can contain, such as a write. */
  "PROFILE_PRIVILEGES_TOO_BROAD",
  /** The principal the profile would run as lacks a privilege the read-only boundary itself needs. */
  "PROFILE_PRIVILEGES_TOO_NARROW",
  /** The server does not enforce authorization, so no principal on it is held read-only. */
  "PROFILE_SERVER_UNENFORCED",
] as const);

export type ProviderProfileDenyCode = (typeof PROVIDER_PROFILE_DENY_CODES)[number];

/** The longest fix statement a package may state, in UTF-16 code units. */
export const FIX_STATEMENT_MAX_CHARS = 4096;

/**
 * A character a fix statement may not hold: a control character other than a line feed, a format character (a
 * bidirectional override among them) and a line or paragraph separator, so the statement drawn for the person to copy
 * is the statement they read.
 */
const FIX_STATEMENT_REFUSED_CHARACTER = /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * Whether `value` is a fix statement a package may state on an `authentication` error: a string of 1 to
 * `FIX_STATEMENT_MAX_CHARS` code units holding no control character but a line feed, no format character and no line
 * or paragraph separator. Studio's core reads a package's record with the same rule.
 */
export function isFixStatement(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= FIX_STATEMENT_MAX_CHARS &&
    !FIX_STATEMENT_REFUSED_CHARACTER.test(value)
  );
}

/** What a package states of its error beside the kind: its words, and the members the record may carry. */
export interface ProviderErrorDetails {
  /** The error's message, which Studio's client receives only as the engine's register row grants (clause C-112). */
  readonly message: string;
  /** `not-sent`, only on a kind of `PROVIDER_NOT_SENT_KINDS`, when the statement cannot have reached the database. */
  readonly outcome?: "not-sent";
  /** The engine's own code for the error, matching `ENGINE_CODE_PATTERN`. */
  readonly engineCode?: string;
  /** The SQLSTATE the engine reported, matching `SQLSTATE_PATTERN`. */
  readonly sqlState?: string;
  /**
   * Why the provider refused an execution profile, one of `PROVIDER_PROFILE_DENY_CODES`, stated only on kind
   * `execution-profile`. Where it is absent, Studio answers the refusal as `PROFILE_UNSUPPORTED_BY_PROVIDER`.
   */
  readonly reasonCode?: ProviderProfileDenyCode;
  /**
   * A statement the person can copy and run to fix the refusal, such as the one that registers a refused key, stated
   * only on kind `authentication` and matching `isFixStatement`. Studio answers it beside the message where the
   * engine's register row grants the package's words, through core's scrub, and Test Connection draws it to copy.
   */
  readonly fixStatement?: string;
}

/** The record a provider error carries under `PROVIDER_ERROR_KEY`, frozen, each absent member left out. */
export interface ProviderErrorRecord {
  readonly kind: ProviderErrorKind;
  readonly outcome?: "not-sent";
  readonly engineCode?: string;
  readonly sqlState?: string;
  /** The stated deny code, only on kind `execution-profile`. */
  readonly reasonCode?: ProviderProfileDenyCode;
  /** The stated fix statement, only on kind `authentication`. */
  readonly fixStatement?: string;
}

const DETAIL_MEMBERS: readonly string[] = [
  "message",
  "outcome",
  "engineCode",
  "sqlState",
  "reasonCode",
  "fixStatement",
];

/** A refusal of `providerError`'s input naming `member`, never its value. */
function refused(member: string, rule: string): TypeError {
  return new TypeError(`providerError's ${member} ${rule}.`);
}

/** Whether `value` is a plain object: its prototype `Object.prototype` or null, and no array. */
function isPlainObject(value: unknown): value is Record<PropertyKey, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * An `Error` of `details.message` carrying the frozen record of `kind` and the members `details` states, under
 * `PROVIDER_ERROR_KEY` as an own property that is not enumerable, writable or configurable.
 *
 * @throws {TypeError} Naming the member, never its value or a key the caller chose, for a kind outside
 * `PROVIDER_ERROR_KINDS`, details that are not a plain object or hold a member the record does not define, a message
 * that is no string, an outcome other than `not-sent` or on a kind outside `PROVIDER_NOT_SENT_KINDS`, an engine code
 * outside `ENGINE_CODE_PATTERN`, a SQLSTATE outside `SQLSTATE_PATTERN`, a reason code outside
 * `PROVIDER_PROFILE_DENY_CODES` or on a kind other than `execution-profile`, and a fix statement `isFixStatement` refuses
 * or on a kind other than `authentication`.
 */
export function providerError(kind: ProviderErrorKind, details: ProviderErrorDetails): Error {
  if (!(PROVIDER_ERROR_KINDS as readonly unknown[]).includes(kind)) {
    throw refused("kind", "is not one of PROVIDER_ERROR_KINDS");
  }
  if (!isPlainObject(details)) throw refused("details", "is not a plain object");
  if (Reflect.ownKeys(details).some((key) => typeof key !== "string" || !DETAIL_MEMBERS.includes(key))) {
    throw refused(
      "details",
      "hold a member other than message, outcome, engineCode, sqlState, reasonCode and fixStatement",
    );
  }
  const { message, outcome, engineCode, sqlState, reasonCode, fixStatement } = details;
  if (typeof message !== "string") throw refused("message", "is not a string");
  if (outcome !== undefined) {
    if (outcome !== "not-sent") throw refused("outcome", "is not not-sent");
    if (!(PROVIDER_NOT_SENT_KINDS as readonly string[]).includes(kind)) {
      throw refused("outcome", "is not-sent on a kind outside PROVIDER_NOT_SENT_KINDS");
    }
  }
  if (engineCode !== undefined && !(typeof engineCode === "string" && ENGINE_CODE_PATTERN.test(engineCode))) {
    throw refused("engineCode", "does not match ENGINE_CODE_PATTERN");
  }
  if (sqlState !== undefined && !(typeof sqlState === "string" && SQLSTATE_PATTERN.test(sqlState))) {
    throw refused("sqlState", "does not match SQLSTATE_PATTERN");
  }
  if (reasonCode !== undefined) {
    if (!(PROVIDER_PROFILE_DENY_CODES as readonly unknown[]).includes(reasonCode)) {
      throw refused("reasonCode", "is not one of PROVIDER_PROFILE_DENY_CODES");
    }
    if (kind !== "execution-profile") throw refused("reasonCode", "is stated on a kind other than execution-profile");
  }
  if (fixStatement !== undefined) {
    if (!isFixStatement(fixStatement)) {
      throw refused(
        "fixStatement",
        `is not a string of 1 to ${FIX_STATEMENT_MAX_CHARS} characters free of control characters but a line feed, format characters and line or paragraph separators`,
      );
    }
    if (kind !== "authentication") throw refused("fixStatement", "is stated on a kind other than authentication");
  }
  const record: ProviderErrorRecord = Object.freeze({
    kind,
    ...(outcome === undefined ? {} : { outcome }),
    ...(engineCode === undefined ? {} : { engineCode }),
    ...(sqlState === undefined ? {} : { sqlState }),
    ...(reasonCode === undefined ? {} : { reasonCode }),
    ...(fixStatement === undefined ? {} : { fixStatement }),
  });
  const error = new Error(message);
  Object.defineProperty(error, PROVIDER_ERROR_KEY, {
    value: record,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return error;
}
