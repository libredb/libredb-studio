/**
 * The Firebird provider's failures, each a class of the contract kind it is raised to Studio as, the classifier that
 * reads a driver error into one, and the record's edge that turns one into the SDK's `providerError`.
 *
 * A driver error is classified by its `gdscode` alone, the main code of the status vector the server answered, never by
 * its words: the login refusal is `authentication`, a missing privilege `permission`, a server or database that could
 * not be reached (a network or I/O error, a shutdown, a connection lost, the wire encryption both sides could not agree
 * on) `connection`, a cancelled operation `cancelled`, and every other code `query`, with the code as the error's
 * engine code and the server's words kept. An error the driver raised with no `gdscode` is read by its socket error
 * code (`ECONNREFUSED` and its relatives are `connection`), and any other is `database`, its words kept. A refusal of
 * the call's socket egress service is Studio's own answer, which passes on as the very object (`isEgressRefusal`).
 *
 * The codes are the driver's own, held under the names its `GDSCode` table gives them (tests/unit/errors.test.ts holds
 * each value equal to the driver's); the package keeps its own copy so the record's entry, which reaches this module,
 * loads no driver. The wire encryption refusal is not in that table, which lists Firebird 2.1's codes, so it is named
 * here by Firebird's own name for it.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";

/** The status codes the classifier reads, by the driver's names for them. */
export const GDS_CODES = Object.freeze({
  LOGIN: 335544472,
  NO_PRIV: 335544352,
  NETWORK_ERROR: 335544721,
  IO_ERROR: 335544344,
  SHUTDOWN: 335544528,
  ATT_SHUTDOWN: 335544856,
  CONN_LOST: 335544648,
  NET_READ_ERR: 335544726,
  NET_WRITE_ERR: 335544727,
  UNAVAILABLE: 335544375,
  CANCELLED: 335544794,
  /** `isc_wirecrypt_incompatible`, "Incompatible wire encryption levels requested on client and server". */
  WIRECRYPT_INCOMPATIBLE: 335545064,
});

/** What a transaction call answers when no transaction is open: Studio's sentence, byte for byte. */
export const NO_ACTIVE_TRANSACTION = "No active transaction";

/** What a begin answers while the session already holds a transaction. */
export const TRANSACTION_ALREADY_OPEN =
  "A transaction is already open on this session; commit it or roll it back first.";

/** The kind each classified code is raised as; a code not listed is `query`. */
const KIND_OF_CODE: ReadonlyMap<number, ProviderErrorKind> = new Map([
  [GDS_CODES.LOGIN, "authentication"],
  [GDS_CODES.NO_PRIV, "permission"],
  [GDS_CODES.NETWORK_ERROR, "connection"],
  [GDS_CODES.IO_ERROR, "connection"],
  [GDS_CODES.SHUTDOWN, "connection"],
  [GDS_CODES.ATT_SHUTDOWN, "connection"],
  [GDS_CODES.CONN_LOST, "connection"],
  [GDS_CODES.NET_READ_ERR, "connection"],
  [GDS_CODES.NET_WRITE_ERR, "connection"],
  [GDS_CODES.UNAVAILABLE, "connection"],
  [GDS_CODES.WIRECRYPT_INCOMPATIBLE, "connection"],
  [GDS_CODES.CANCELLED, "cancelled"],
]);

/** The socket error codes of a server that could not be reached, as Node.js and Bun set them on a socket's error. */
const SOCKET_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

/** A failure of this package, carrying the contract kind Studio answers it as and the server's code where it had one. */
export class FirebirdError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
    readonly engineCode?: string,
  ) {
    super(message);
    this.name = "FirebirdError";
  }
}

/** A statement refused or failed: the contract's `query` kind. */
export class QueryError extends FirebirdError {
  constructor(message: string, engineCode?: string) {
    super(message, "query", engineCode);
    this.name = "QueryError";
  }
}

/** A configuration refused before anything is dialled: the contract's `config` kind. */
export class ConfigError extends FirebirdError {
  constructor(message: string) {
    super(message, "config");
    this.name = "ConfigError";
  }
}

/** The refusals of the call's egress service, each an Error, recorded so each passes on as the very object. */
const egressRefusals = new WeakSet<Error>();

/** Records `error` as a refusal of the call's egress service. */
export function recordEgressRefusal(error: unknown): void {
  if (error instanceof Error) egressRefusals.add(error);
}

/** Whether `error` is a refusal of the call's egress service, which passes on as the very object. */
export function isEgressRefusal(error: unknown): boolean {
  return error instanceof Error && egressRefusals.has(error);
}

/** The main status code of a driver error, where it carries one. */
function gdscodeOf(error: Error): number | undefined {
  const code = (error as { gdscode?: unknown }).gdscode;
  return typeof code === "number" && Number.isSafeInteger(code) && code > 0 ? code : undefined;
}

/**
 * A driver failure as this package's failure, by its `gdscode`, or by its socket error code where it carries none.
 * A failure of this package is answered as itself.
 */
export function mapDriverError(error: unknown): FirebirdError {
  if (error instanceof FirebirdError) return error;
  if (!(error instanceof Error)) return new FirebirdError(String(error), "database");
  const code = gdscodeOf(error);
  if (code !== undefined) return new FirebirdError(error.message, KIND_OF_CODE.get(code) ?? "query", String(code));
  const socketCode = (error as { code?: unknown }).code;
  if (typeof socketCode === "string" && SOCKET_CODES.has(socketCode)) {
    return new FirebirdError(error.message, "connection", socketCode);
  }
  return new FirebirdError(error.message, "database");
}

/**
 * A failure as the record throws it: a refusal of the call's egress service as the very object; a `FirebirdError` as
 * `providerError`'s value of its kind, words and engine code, carrying the failure as its `cause`; anything else as
 * itself, so a defect of ours surfaces as itself and is never dressed up as the engine's answer. The session reads
 * every driver failure into a `FirebirdError` where the driver raised it (`mapDriverError`).
 */
export function toThrown(error: unknown): unknown {
  if (isEgressRefusal(error) || !(error instanceof FirebirdError)) return error;
  const thrown = providerError(error.kind, {
    message: error.message,
    ...(error.engineCode === undefined ? {} : { engineCode: error.engineCode }),
  });
  Object.defineProperty(thrown, "cause", { value: error, writable: true, enumerable: false, configurable: true });
  return thrown;
}
