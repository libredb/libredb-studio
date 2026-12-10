/**
 * The Apache Cassandra provider's failures by contract kind, and the boundary every failure of the package's modules
 * leaves through.
 *
 * WHY THE CLASSES CARRY STUDIO'S NAMES. The legacy provider threw Studio's error classes (src/lib/db/errors.ts at
 * a3e79b594), and its every refusal exists for its sentence. The classes here are the package's own, one per contract
 * kind the package raises, named as the Studio class the legacy module threw, so each ported module reads as it did and
 * only its import path changed. Their hierarchy is Studio's too: every class but the profile refusal is a
 * `DatabaseError`, and a `QueryError` (kind `query`) is the parent of the refusal made before anything is sent and of
 * the three budget refusals, so a branch that asks whether a failure is a query error reads them as the legacy branch
 * did; the agent read-only profile's refusal, `ExecutionProfileError`, is no database error, as Studio's is not.
 *
 * The kinds are the legacy mapping's class choices (`mapCassandraError` of the legacy provider): a transport fault
 * the cluster answered as an authentication refusal is `authentication`, an unreachable cluster `connection`, a
 * configuration the driver refused `config`, a client or a server timeout `timeout`, and every statement the cluster
 * read and refused `query`.
 *
 * WHY IT IS SELECTIVE. Anything that is not one of these classes is not the package's declared refusal: a `TypeError`
 * from a programming mistake, or the transport's own `CassandraTransportError` a caller forgot to map, rises as itself.
 *
 * The record turns each package failure into the SDK's `providerError` of its kind at the contract's edge (`toThrown`).
 */
import { type ProviderErrorKind, type ProviderProfileDenyCode, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
type CassandraErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "authentication"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "timeout"
  | "execution-profile"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
class CassandraFailure extends Error {
  constructor(
    message: string,
    readonly kind: CassandraErrorKind,
  ) {
    super(message);
    this.name = "CassandraFailure";
  }
}

/** A database failure no narrower kind names: the `database` kind, and the parent of every kind below but the profile's. */
class DatabaseError extends CassandraFailure {
  constructor(message: string, kind: CassandraErrorKind = "database") {
    super(message, kind);
    this.name = "DatabaseError";
  }
}

/** A connection the package cannot use as it is configured: the `config` kind. Nothing was sent. */
export class DatabaseConfigError extends DatabaseError {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** A cluster that could not be reached: the `connection` kind. */
export class ConnectionError extends DatabaseError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/** A credential the cluster refused: the `authentication` kind. */
export class AuthenticationError extends DatabaseError {
  constructor(message: string) {
    super(message, "authentication");
    this.name = "AuthenticationError";
  }
}

/** A statement the cluster or the package refused: the `query` kind, or the kind of a subclass below. */
export class QueryError extends DatabaseError {
  constructor(message: string, kind: CassandraErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A refusal made before any session is opened: `refused-before-send`, thrown with outcome not-sent. */
export class RefusedBeforeSendError extends QueryError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "RefusedBeforeSendError";
  }
}

/** An agent read's answer past its row budget, refused rather than cut. */
export class RowBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "row-budget-refusal");
    this.name = "RowBudgetRefusal";
  }
}

/** An agent read's answer past its byte budget, refused rather than cut. */
export class ByteBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "byte-budget-refusal");
    this.name = "ByteBudgetRefusal";
  }
}

/** An agent read that did not finish within its time budget. */
export class TimeBudgetRefusal extends QueryError {
  constructor(message: string) {
    super(message, "time-budget-refusal");
    this.name = "TimeBudgetRefusal";
  }
}

/** A statement the driver's client timeout or the cluster's own timeout ended: the `timeout` kind. */
export class TimeoutError extends DatabaseError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "TimeoutError";
  }
}

/** The agent read-only profile refused: the `execution-profile` kind, with its reason. No database error, as Studio's. */
export class ExecutionProfileError extends CassandraFailure {
  constructor(
    message: string,
    readonly reasonCode: ProviderProfileDenyCode,
  ) {
    super(message, "execution-profile");
    this.name = "ExecutionProfileError";
  }
}

/**
 * A failure as the record throws it: a package failure as `providerError`'s value of its kind and words, with its
 * reason code on the profile's refusal and outcome not-sent on a refusal before anything was sent, carrying the package
 * failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and
 * not enumerable, since `providerError`'s details hold no cause), and anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof CassandraFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error instanceof ExecutionProfileError ? { reasonCode: error.reasonCode } : {}),
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
