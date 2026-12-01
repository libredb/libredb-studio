/**
 * How a request that did not complete is told apart and worded: the caller's failure factory, the failure kinds, the
 * mapping of whatever the runtime raised onto a kind and a sentence, and the runtime error codes of a TLS failure.
 *
 * Every refusal and every failure is built by the caller's factory from the SDK's kind and sentence, so an error is
 * born as its caller's class and nothing is translated in a catch: Studio's factory builds its configuration and
 * transport errors, and a provider package's builds its own. A sentence names a kind, a runtime code, an origin or a
 * number, never a header, a key, a query string or a body. A failure read from a runtime error carries that error as
 * `detail.cause`, beside the sentence and never in it.
 */
/** How a request that did not complete failed. */
export type TransportFailureKind =
  | "timeout"
  | "unreachable"
  | "aborted"
  | "too-large"
  | "redirect"
  | "encoding"
  | "tls"
  | "network";

/** One response header as received: the name lower-cased by the transport, the value as the runtime decoded it (latin1). */
export type ResponseHeader = readonly [name: string, value: string];

/** A refused 3xx as a byte transport saw it: its status and its selected headers, never Location or Set-Cookie. */
export interface RedirectDetail {
  readonly status: number;
  readonly headers: readonly ResponseHeader[];
  readonly headersTruncated: boolean;
}

/** What a failure carries beside its kind and sentence. */
export interface TransportFailureDetail {
  /** True only with kind "network": the answer had begun and its body had not ended when the request failed. */
  readonly truncated?: boolean;
  /** On kind "redirect" from a byte transport: the refused status and the selected headers. */
  readonly redirect?: RedirectDetail;
  /** What the runtime raised, on kinds "tls" and "network" when read from it; never part of the sentence. */
  readonly cause?: unknown;
}

/**
 * The caller's own errors. Every refusal and every failure of a transport is built by one of these, with no default:
 * a transport built without all three is refused with a TypeError naming the member it lacks.
 */
export interface TransportFailures {
  /** A refused option or request, raised before any socket. */
  refusal(message: string): Error;
  /** A request that did not complete, of any kind but "unreachable". */
  failure(kind: TransportFailureKind, message: string, detail?: TransportFailureDetail): Error;
  /**
   * A deadline that fired while the socket was still connecting, on a transport built with `reportsUnreachable`: no
   * server was reached. `endpoint` is host:port as the connection names it, the port always written, and `waitedMs`
   * the wait this request made, never a limit; the caller words it, since a wait is worded as its own messages are.
   */
  unreachable(endpoint: string, waitedMs: number): Error;
}

const FAILURE_MEMBERS = Object.freeze(["refusal", "failure", "unreachable"] as const);

/**
 * The caller's failure factory, checked when a transport is built: a TypeError names the first member that is not a
 * function, since there is no factory yet to refuse through.
 */
export function failuresOf(value: unknown): TransportFailures {
  for (const member of FAILURE_MEMBERS) {
    const found: unknown =
      typeof value === "object" && value !== null ? (value as Record<string, unknown>)[member] : undefined;
    if (typeof found !== "function") throw new TypeError(`Invalid failures: expected a function under ${member}`);
  }
  return value as TransportFailures;
}

/** The longest Retry-After value kept: an HTTP date is 29 characters, and a longer value is no wait a client can read. */
const MAX_RETRY_AFTER_LENGTH = 64;
const NETWORK_FAILURE = "The request failed before a complete response arrived";
const TRUNCATED = "The server ended the response before it was complete";

/** A runtime error code named in a failure; any other value is left out of the message. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * The names both runtimes give OpenSSL's certificate verification results, X509_V_ERR_* without the prefix, measured
 * on Node and on Bun 1.4.2.
 */
const CERTIFICATE_VERIFICATION_CODES: readonly string[] = Object.freeze([
  "CERT_CHAIN_TOO_LONG",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REJECTED",
  "CERT_REVOKED",
  "CERT_SIGNATURE_FAILURE",
  "CERT_UNTRUSTED",
  "CRL_HAS_EXPIRED",
  "CRL_NOT_YET_VALID",
  "CRL_SIGNATURE_FAILURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CRL_LAST_UPDATE_FIELD",
  "ERROR_IN_CRL_NEXT_UPDATE_FIELD",
  "HOSTNAME_MISMATCH",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECRYPT_CRL_SIGNATURE",
  "UNABLE_TO_GET_CRL",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/**
 * Handshake, identity and key-material failures: OpenSSL's reasons (ERR_SSL_), Node's TLS layer (ERR_TLS_), OpenSSL 3's
 * decoders (ERR_OSSL_), and BoringSSL on Bun (ERR_BORINGSSL).
 */
const TLS_CODE_PREFIXES: readonly string[] = Object.freeze(["ERR_SSL_", "ERR_TLS_", "ERR_OSSL_", "ERR_BORINGSSL"]);

/**
 * Node names an OpenSSL record-layer failure, such as a TLS request answered by a plaintext server ("wrong version
 * number"), with the errno EPROTO and no TLS code, where Bun says ERR_SSL_WRONG_VERSION_NUMBER. Only a TLS socket
 * raises it, so it is a TLS failure on a TLS connection and a network failure on any other.
 */
function isTlsCode(code: string, overTls: boolean): boolean {
  return (
    (overTls && code === "EPROTO") ||
    CERTIFICATE_VERIFICATION_CODES.includes(code) ||
    TLS_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
  );
}

/** Whether a runtime error code is a TLS failure on a TLS connection; shared with `describeFetchFailure` (#1431). */
export function isTlsFailureCode(code: string): boolean {
  return isTlsCode(code, true);
}

function ownCode(value: unknown): string | undefined {
  const code = typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
  return typeof code === "string" && ERROR_CODE.test(code) ? code : undefined;
}

/** A code on the error itself, or on its cause. */
function errorCode(error: unknown): string | undefined {
  return ownCode(error) ?? (error instanceof Error ? ownCode(error.cause) : undefined);
}

/** Whether the signal stopped on its deadline, an AbortSignal.timeout(), rather than on a cancel. */
export function deadlineFired(signal: AbortSignal): boolean {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError";
}

/** A deadline when an AbortSignal.timeout() fired, a cancellation for any other reason. */
export function abortFailure(failures: TransportFailures, signal: AbortSignal): Error {
  return deadlineFired(signal)
    ? failures.failure("timeout", "The request did not finish within its time limit")
    : failures.failure("aborted", "The request was cancelled");
}

/**
 * Whatever the runtime raised, as a failure whose message holds a code at most. `responded` is true once the response
 * callback has run and until the body ends: a network failure then is the server ending the answer early, by a FIN or
 * an RST, whichever object emits it (R20), and is never read as the answer it cut short. A TLS code stays kind "tls".
 */
export function failureFrom(
  failures: TransportFailures,
  error: unknown,
  signal: AbortSignal,
  stopped: () => Error,
  overTls: boolean,
  responded: boolean,
  refused: (error: unknown) => boolean,
): Error {
  // The refusal the connection's lookup called back with: already worded, and passed on as the very object.
  if (refused(error)) return error as Error;
  // Whatever the runtime threw once the signal fired, the signal says which kind of stop it was.
  if (signal.aborted) return stopped();
  const code = errorCode(error);
  // A TLS failure stays a failure: nothing is retried over plain HTTP or with weaker verification.
  if (code !== undefined && isTlsCode(code, overTls)) {
    return failures.failure("tls", `The TLS connection failed (${code})`, { cause: error });
  }
  // A cut body never emits `end` on either runtime, so the network branch is the only place a truncation shows.
  if (responded) return failures.failure("network", TRUNCATED, { truncated: true });
  return failures.failure("network", code === undefined ? NETWORK_FAILURE : `${NETWORK_FAILURE} (${code})`, {
    cause: error,
  });
}

/** A body that passed its cap: the socket is destroyed, and the body is never read to the end. */
export function tooLarge(failures: TransportFailures, limit: number): Error {
  return failures.failure(
    "too-large",
    `The response exceeded the ${limit}-byte limit for one response, so it was not read to the end`,
  );
}

/**
 * A named response header whose value, joined, passed its cap: the answer is destroyed and its body never read. The
 * header is named, as a listed token, and its value never is.
 */
export function responseHeaderTooLarge(failures: TransportFailures, name: string, limit: number): Error {
  return failures.failure(
    "too-large",
    `The response header ${name} exceeded the ${limit}-byte limit for one header value, so the response was not read`,
  );
}

/** A named response header holding a character outside visible ASCII and space: refused unread, its value never named. */
export function responseHeaderOutsideAscii(failures: TransportFailures, name: string): Error {
  return failures.failure(
    "encoding",
    `The response header ${name} held a character outside visible ASCII and space, so the response was not read`,
  );
}

/** A content-encoding token named in a refusal; anything else is described, never echoed. */
const ENCODING_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/;

export function encodingRefusal(failures: TransportFailures, encoding: string): Error {
  const name = encoding.trim();
  const named = ENCODING_TOKEN.test(name) ? name : "that is not a single token";
  return failures.failure(
    "encoding",
    `The server answered with content-encoding ${named}, and this transport reads identity only, so the response was not read`,
  );
}

/**
 * A text transport opt-in as checked when the transport is built: absent or false is off, true is on, and anything
 * else is refused by name, never read as either.
 */
export function optedIn(failures: TransportFailures, value: unknown, name: string): boolean {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  throw failures.refusal(`Invalid ${name}: expected true or false`);
}

/** Whether `value` is a safe integer of at least 1: a socket bound, a byte cap, a cut. */
export function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/** The Retry-After header as received, cut to MAX_RETRY_AFTER_LENGTH characters; null when absent. */
export function retryAfterOf(value: string | undefined): string | null {
  return value === undefined ? null : value.slice(0, MAX_RETRY_AFTER_LENGTH);
}
