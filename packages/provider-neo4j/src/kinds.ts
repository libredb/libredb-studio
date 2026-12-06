/**
 * The Neo4j provider's failures by contract kind, and the boundary every failure of the package's modules leaves
 * through.
 *
 * WHY THE CLASSES CARRY STUDIO'S NAMES. The legacy provider threw Studio's error classes, and every refusal it made
 * exists for its sentence: a host it cannot address, a sign-in the server refused, a statement the read policy or the
 * server's classification refused, an agent principal that may write. The classes here are the package's own, one per
 * contract kind the package raises, named as the Studio class the legacy module threw (the Redis package's precedent),
 * so each ported module reads as it did and only its import path changed: a connection that cannot be used as
 * configured is a `DatabaseConfigError` (kind `config`), a server that could not be reached `ConnectionError`
 * (`connection`), a credential the server refused `AuthenticationError` (`authentication`), a statement the server or
 * the package refused `QueryError` (`query`), with the server's status code as its engine code where it gave one, a
 * refusal made before anything is sent `RefusedBeforeSendError` (`refused-before-send`, outcome not-sent), an agent
 * read past its row or byte budget the budget's own refusal kind, a statement that ran out of time or that its caller
 * stopped the `timeout` or the `cancelled` kind, and the agent read-only profile refused `ExecutionProfileError`
 * (`execution-profile`, with its reason). The two budget refusals extend `QueryError`, as Studio's classes of those
 * kinds extend Studio's query error.
 *
 * WHY IT IS SELECTIVE. Anything that is not one of these classes is not the package's declared refusal: a `TypeError`
 * from a programming mistake rises as itself.
 *
 * The record turns each package failure into the SDK's `providerError` of its kind at the contract's edge (`toThrown`).
 */
import {
  ENGINE_CODE_PATTERN,
  type ProviderErrorKind,
  type ProviderProfileDenyCode,
  providerError,
} from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type Neo4jErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "timeout"
  | "cancelled"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class Neo4jFailure extends Error {
  constructor(
    message: string,
    readonly kind: Neo4jErrorKind,
  ) {
    super(message);
    this.name = "Neo4jFailure";
  }
}

/** A connection the package cannot use as it is configured: the `config` kind. Nothing was sent. */
export class DatabaseConfigError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A server that could not be reached, or whose connection failed before it answered: the `connection` kind. */
export class ConnectionError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A user name or password the server refused: the `authentication` kind. */
export class AuthenticationError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/**
 * A statement the server or the package refused: the `query` kind, or the kind of a subclass below. `engineCode` is
 * the server's status code (`Neo.ClientError.Statement.SyntaxError`), where the server gave one.
 */
export class QueryError extends Neo4jFailure {
  // Declared, never defined as a field, so an absent code is an absent property (Bun defines declared fields as
  // undefined otherwise), as the Bolt client's error declares its code.
  declare readonly engineCode?: string;
  constructor(message: string, engineCode?: string, kind: Neo4jErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
    if (engineCode !== undefined) this.engineCode = engineCode;
  }
}

/** A refusal made before anything is sent: `refused-before-send`, thrown with outcome not-sent. */
export class RefusedBeforeSendError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** An agent read's answer past its row budget, refused rather than cut. */
export class RowBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, undefined, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read's answer past its byte budget, refused rather than cut. */
export class ByteBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, undefined, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** A statement that did not finish in time: the `timeout` kind. */
export class TimeoutError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** A statement its caller stopped before it was done: the `cancelled` kind. */
export class QueryCancelledError extends Neo4jFailure {
  constructor(message: string) {
    super(message, "cancelled");
    this.name = "QueryCancelledError";
  }
}

/**
 * Why the agent read-only profile was refused, each one of the SDK's `PROVIDER_PROFILE_DENY_CODES`: the server is not
 * one whose answers are measured or its answer proves nothing (`PROFILE_UNSUPPORTED_TARGET`), the user may write, load
 * or run an extension (`PROFILE_PRIVILEGES_TOO_BROAD`), or the server refuses the user ACCESS on the connection's
 * database (`PROFILE_PRIVILEGES_TOO_NARROW`).
 */
export type Neo4jProfileReason = Extract<
  ProviderProfileDenyCode,
  "PROFILE_UNSUPPORTED_TARGET" | "PROFILE_PRIVILEGES_TOO_BROAD" | "PROFILE_PRIVILEGES_TOO_NARROW"
>;

/** The agent read-only profile refused: the `execution-profile` kind, with its reason. */
export class ExecutionProfileError extends Neo4jFailure {
  constructor(
    message: string,
    readonly reasonCode: Neo4jProfileReason,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * A failure as the record throws it: a package failure as `providerError`'s value of its kind and words, with its
 * reason code on the profile's refusal, its engine code on a query error whose code the contract's pattern admits, and
 * outcome not-sent on a refusal before anything was sent, carrying the package failure as its `cause` (installed as the
 * `Error` constructor's `cause` option installs it: writable, configurable and not enumerable), and anything else as
 * itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof Neo4jFailure)) return error;
  const engineCode = error instanceof QueryError ? error.engineCode : undefined;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(engineCode !== undefined && ENGINE_CODE_PATTERN.test(engineCode) ? { engineCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
