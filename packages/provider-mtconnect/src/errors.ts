/**
 * The MTConnect provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * Each class is named as the Studio class the legacy provider raised for the same failure, so the ported modules keep
 * their sentences and their branches unchanged: a configuration refused before any request is `DatabaseConfigError`,
 * an agent that could not be reached `ConnectionError`, a request the agent or the package refused `QueryError`, and
 * so on. None of them is Studio's class: the package imports nothing of Studio's core, and Studio reads only the kind
 * each one carries, which `toThrown` turns every one into at the record's edge.
 *
 * The guard's `MtcRefusal` and the client's `MtcClientError` keep their own classes, so the tests address them by
 * name; the record converts each to a `QueryError` on the way out, as the legacy provider did.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type MtconnectErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "connection"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
  | "timeout"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class MtconnectFailure extends Error {
  constructor(
    message: string,
    readonly kind: MtconnectErrorKind,
  ) {
    super(message);
    this.name = "MtconnectFailure";
  }
}

/** A configuration the package refuses before any request is sent: the contract's `config` kind. */
export class DatabaseConfigError extends MtconnectFailure {
  constructor(message: string) {
    super(message, "config");
    this.name = "DatabaseConfigError";
  }
}

/** An agent the package could not reach, or whose answer never arrived whole: the contract's `connection` kind. */
export class ConnectionError extends MtconnectFailure {
  constructor(message: string) {
    super(message, "connection");
    this.name = "ConnectionError";
  }
}

/**
 * A request the agent refused, or one the package refuses: the contract's `query` kind. The refusals below that are a
 * kind of their own extend it, as Studio's classes of those kinds extend Studio's query error.
 */
export class QueryError extends MtconnectFailure {
  constructor(message: string, kind: MtconnectErrorKind = "query") {
    super(message, kind);
    this.name = "QueryError";
  }
}

/** A request refused before anything is sent: the contract's `refused-before-send` kind. */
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

/** Whether `error` is one of the three budget refusals, which an agent read passes on as they are. */
export function isBudgetRefusal(error: unknown): error is RowBudgetRefusal | ByteBudgetRefusal | TimeBudgetRefusal {
  return error instanceof RowBudgetRefusal || error instanceof ByteBudgetRefusal || error instanceof TimeBudgetRefusal;
}

/**
 * A failure as the record throws it: one of the package's own failures as the SDK's `providerError` of its kind and
 * words, with outcome not-sent on a refusal before anything was sent, carrying the own failure as its `cause`
 * (installed as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable);
 * anything else as itself: a refusal of the call's egress service, which is Studio's own answer and never the agent's,
 * and a defect of the package.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof MtconnectFailure)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
