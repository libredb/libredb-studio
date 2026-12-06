/**
 * The LibreDB provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge (`toThrown`), so a module reads as the legacy provider's did: a configuration refused before any open
 * (Studio's `DatabaseConfigError`) is a configuration error, a file that could not be opened (`ConnectionError`) a
 * connection error, a command the console or the kernel refused (`QueryError`) a query error, a statement refused
 * before anything was read (`RefusedBeforeSendError`) the refusal before send, thrown with outcome not-sent, and the
 * agent read's refusals past a budget the read budget's three kinds. The words are the legacy provider's sentences unchanged.
 *
 * What a kernel failure is (`kernelFailure`) is the legacy provider's reading of it: a `LibreDbError` carries `code`,
 * and `INVALID_ARGUMENT` (a key or value the kernel's lenses reject, a lone surrogate for one) is bad input, so the
 * statement's own fault; every other code (`CLOSED`, `FAILED`, ...) is a storage or durability condition, kept as the
 * `database` kind with the kernel's words.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
type LibreDBErrorKind = Extract<
  ProviderErrorKind,
  | "database"
  | "config"
  | "connection"
  | "query"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class LibreDBError extends Error {
  constructor(
    message: string,
    readonly kind: LibreDBErrorKind,
  ) {
    super(message);
    this.name = "LibreDBError";
  }
}

/** A configuration the package refuses before any open: the contract's `config` kind. */
export class LibreDBConfigError extends LibreDBError {
  constructor(message: string) {
    super(message, "config");
    this.name = "LibreDBConfigError";
  }
}

/** A store file that could not be opened: the contract's `connection` kind. */
export class LibreDBConnectionError extends LibreDBError {
  constructor(message: string) {
    super(message, "connection");
    this.name = "LibreDBConnectionError";
  }
}

/** A command the console or the kernel refused, or a request the package refuses: the contract's `query` kind. */
export class LibreDBQueryError extends LibreDBError {
  constructor(message: string) {
    super(message, "query");
    this.name = "LibreDBQueryError";
  }
}

/** A statement refused before the file was read: the contract's `refused-before-send` kind, thrown with outcome not-sent. */
export class LibreDBRefusedBeforeSend extends LibreDBError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "LibreDBRefusedBeforeSend";
  }
}

/** A read-only answer past one of its budgets, refused and never cut: the read budget's three kinds. */
export class LibreDBBudgetRefusal extends LibreDBError {
  constructor(message: string, kind: Extract<LibreDBErrorKind, `${string}-budget-refusal`>) {
    super(message, kind);
    this.name = "LibreDBBudgetRefusal";
  }
}

/**
 * A failure of a call that reached the kernel, as the package's own error: the package's errors pass as they are, a
 * kernel `INVALID_ARGUMENT` as `query`, and every other `Error` as `database`, the kernel's words kept. A value that is
 * not an `Error` is a defect and passes as itself.
 */
export function kernelFailure(error: unknown): unknown {
  if (error instanceof LibreDBError || !(error instanceof Error)) return error;
  if ((error as { readonly code?: unknown }).code === "INVALID_ARGUMENT") return new LibreDBQueryError(error.message);
  return new LibreDBError(error.message, "database");
}

/**
 * A failure as the record throws it: a `LibreDBError` as `providerError`'s value of its kind and words, with outcome
 * not-sent on a refusal before anything was sent, carrying the
 * failure as its `cause` (installed as the `Error` constructor's `cause` option installs it: writable, configurable and
 * not enumerable, since `providerError`'s details hold no cause), and anything else as itself, so a defect of ours
 * surfaces as itself and is never dressed up as the engine's answer.
 */
export function toThrown(error: unknown): unknown {
  if (!(error instanceof LibreDBError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
