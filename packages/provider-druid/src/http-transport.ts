/**
 * Druid HTTP transport (issue #265, design spec sections 2, 3, 5, 6, 11 and 13)
 *
 * The only implementation of the DruidTransport seam, and the only file in the
 * provider allowed to know how Druid's SQL endpoint encodes a request and a
 * result: its `resultFormat`, its three header flags, the header ROWS it prepends,
 * its query context, its two error envelopes and its parameter type names.
 * `seam-guard.test.ts` fails the build the moment any of that vocabulary appears
 * elsewhere in the package's src/, which is what keeps "an Avatica JDBC client is
 * one new file" true rather than aspirational.
 *
 * Zero runtime dependency: the statement is one JSON POST, sent through the SDK's
 * text transport (`@libredb/provider-sdk/net`), the request Studio's own HTTP
 * providers dial with: one Agent per session, every socket resolved through the
 * lookup the open's egress service answers, no redirect followed, no proxy
 * variable read, the answer counted as it streams and refused past its bound, and
 * the TLS verification stated rather than defaulted.
 *
 * Four live-verified shapes drive nearly every decision below, and each is the
 * opposite of what a JSON API teaches (all on Apache Druid 37.0.0):
 *
 * - `resultFormat: "object"` LOSES data - `SELECT 1 AS c, 2 AS c` keeps only the
 *   last `c` - so the wire form is the positional `array` one, and the rows are
 *   rebuilt here from the declared names (spec section 2).
 * - A 64-bit integer arrives as an UNQUOTED JSON number, and there is no
 *   server-side setting to quote it, so the raw body is rewritten before it is
 *   parsed (spec section 3, `quoteUnsafeIntegers`).
 * - The error body's `error` field is a DISCRIMINATOR whose value is the literal
 *   string "druidException"; the message lives in `errorMessage`, and the HTTP
 *   status misclassifies - `SELECT 1/0` is a 500 for a user's typo (spec 5).
 * - Druid can fail AFTER committing a 200: a cancelled streamed query simply
 *   stops mid-value. It signals that by withholding a response TRAILER, which
 *   the request does not read, so a truncated body is the only evidence there is.
 */

import {
  createTextTransport,
  describeFetchFailure,
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  networkFailureKind,
  type TextResponseWithHeaders,
  type TextTransport,
  type TransportFailureDetail,
  type TransportFailureKind,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { uniqueFieldNames } from "@libredb/provider-sdk/rows";
// Studio's explain strategy (`lib/explain/druid-native.ts`) parses the EXPLAIN plan columns with the same pass: those
// arrive as JSON *text* inside this body, so the pass below correctly leaves their digits alone and the inner parse is
// a second chance to round the same value.
import { quoteUnsafeIntegers } from "@libredb/provider-sdk/values";
import { DruidConfigError } from "./errors";
import {
  type DruidAgentQueryOptions,
  DruidAnswerTooLargeError,
  type DruidCancelOutcome,
  DruidDeadlineError,
  type DruidEndpoint,
  DRUID_ERROR_CATEGORIES,
  DRUID_TRANSPORT_FAILURE,
  type DruidQueryOptions,
  type DruidQueryResult,
  type DruidRow,
  type DruidTransport,
  DruidTransportError,
  type OpenDruidTransport,
} from "./transport";

// ============================================================================
// Constants
// ============================================================================

/** Spec section 11: the Broker serves this same path, and so does the Router. */
const SQL_PATH = "/druid/v2/sql";

/**
 * The engine every agent statement runs on, written into its request context and never taken from the caller. The
 * native engine refuses every write on this endpoint (`agent-boundary.ts`), and a request that named `msq-task` or
 * `msq-dart` would select another (tests/fixtures/druid/37.0.0/agent-boundary/ capture 01).
 */
const AGENT_ENGINE = "native";

/**
 * The status druid-basic-security answers a statement that names a datasource the user may not read, with no error
 * envelope, only `{"Access-Check-Result":"Unauthorized"}` (capture 06).
 */
const FORBIDDEN_STATUS = 403;
const ACCESS_CHECK_FIELD = "Access-Check-Result";

/** The answers to a cancel (capture 03): the statement was told to stop, or no statement holds the id. */
const CANCEL_ACCEPTED = 202;
const CANCEL_NOT_FOUND = 404;

/**
 * The most bytes a cancel's answer may carry: Druid answers it with no body (capture 03), or an error envelope, so
 * 64 KiB holds any answer it gives and refuses anything else unread.
 */
const CANCEL_MAX_BYTES = 64 * 1024;

/**
 * The most bytes an answer may carry when its caller states no bound of its own: 256 MiB. The SDK's request names a
 * bound on every request and counts the body as it streams, so an answer past this one is refused rather than held
 * whole. Half of the longest string the runtimes decode one body into (V8's 2^29 - 24 UTF-16 code units, Node 24 and
 * Bun alike), so a body under the bound always decodes; the legacy provider's `fetch` read a body whole and failed on
 * one past that length with the runtime's own error.
 */
const ANSWER_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The most requests one session has in flight at once, each on a socket of its own; a further request waits for one.
 * The editor's, the tree's and the monitoring's calls of one connection share a session, and the overview panel reads
 * several sources at once, so eight leaves room for each without opening a socket per click.
 */
const MAX_SOCKETS = 8;

/**
 * The header the endpoint is sent a credential in. Live-verified (spec section 1): a default install loads no security
 * extension and IGNORES it entirely - a bogus Basic header still answers 200 - so credentials are optional, and sending
 * none is the normal case. When they are configured they are for the `druid-basic-security` extension.
 */
const AUTHORIZATION_HEADER = "authorization";

/**
 * Spec section 2, a correctness decision rather than a preference. Live-verified:
 * `SELECT 1 AS c, 2 AS c` with `resultFormat: "object"` answers
 * `[{"c":{...}},{"c":2}]` - the object form silently drops every duplicate column
 * but the last, and duplicate output names are legal SQL that real joins produce.
 * The array form is positional, so it keeps both, and column order becomes
 * authoritative.
 */
const RESULT_FORMAT = "array";

/**
 * Asked for on every statement. Without them the positional rows carry no names
 * and no types at all, so there would be nothing to rebuild a row object from.
 */
const HEADER_FLAGS = Object.freeze({ header: true, typesHeader: true, sqlTypesHeader: true });

/**
 * Exactly three rows precede the data when all three flags above are set - one
 * per flag, in this order. Live-verified, including for a result set with NO rows
 * (`WHERE id = -1` still answers `[["id"],["LONG"],["BIGINT"]]`), which is why a
 * shorter payload cannot be data.
 */
const NAME_ROW = 0;
const NATIVE_TYPE_ROW = 1;
const SQL_TYPE_ROW = 2;
const HEADER_ROW_COUNT = 3;

/**
 * The fields the two envelopes carry (spec section 5), read back from the live
 * cluster. Frozen and named so no call site spells one twice, and so the seam
 * guard can prove that only this file reads them.
 */
const ERROR_FIELDS = Object.freeze({
  /**
   * A DISCRIMINATOR in the modern shape, a real message in the legacy one - which
   * is why it is only ever the fallback, and never when it holds the token below.
   */
  DISCRIMINATOR: "error",
  MESSAGE: "errorMessage",
  /** The classifier: present in BOTH shapes, and a closed enum. */
  CATEGORY: "category",
  CODE: "errorCode",
  /** Druid's guess at who should read the message. Carried for display only. */
  PERSONA: "persona",
  /**
   * Legacy-shape-only and deliberately NOT surfaced: the Java exception class and
   * the data server's address. Recorded here because this file is the record of
   * what the wire contains, but a `org.apache.druid.query.QueryTimeoutException`
   * and a container IP tell the person who wrote the statement nothing.
   */
  CLASS: "errorClass",
  HOST: "host",
} as const);

/**
 * The value `error` holds in the modern envelope. Spec section 5, point 1: it is a
 * discriminator, so falling back to it would print "druidException" to the person
 * who mistyped a datasource name.
 */
const ERROR_DISCRIMINATOR = "druidException";

/** The Druid SQL type names a positional parameter may declare (spec section 13). */
const PARAMETER_TYPES = Object.freeze({
  VARCHAR: "VARCHAR",
  BIGINT: "BIGINT",
  DOUBLE: "DOUBLE",
  BOOLEAN: "BOOLEAN",
  TIMESTAMP: "TIMESTAMP",
} as const);

const UNREADABLE_PAYLOAD = "Druid ended the response before it was complete, so the result is incomplete";
const NOT_AN_ARRAY = "Druid answered a SQL result that is not the array it was asked for";

/**
 * Where the cluster reports how much of the queried data it could actually reach
 * (issue #273), and the one field of it this transport reads.
 *
 * Recorded live on 37.0.0 while #265 was built: every successful answer carries
 * this header, and its segment list is EMPTY for a complete result. A non-empty
 * list means the rows are a partial answer while the status is still 200 - the one
 * condition a client cannot infer from the body, since a short row set looks
 * exactly like a correct one.
 *
 * The request answers the response headers it is built to name, in lower case,
 * and no other; a value past the SDK's 8192-byte bound for one header refuses the
 * answer unread (`DruidAnswerTooLargeError`). Druid bounds the header well below
 * that by default.
 */
const RESPONSE_CONTEXT_HEADER = "x-druid-response-context";
const MISSING_SEGMENTS_FIELD = "missingSegments";

// ============================================================================
// Wire shapes
// ============================================================================

/** One positional parameter as the endpoint takes it. */
interface DruidParameter {
  type: string;
  /** `unknown` because a bigint reaches the body as a raw JSON literal. */
  value: unknown;
}

/** One HTTP response, already read so the body can be inspected twice. */
interface HttpOutcome {
  ok: boolean;
  status: number;
  text: string;
  /** As `unavailableSegments` on the neutral result: null when the answer said nothing. */
  unavailableSegments: number | null;
}

/**
 * Serialize the parameters array by hand, so a bigint reaches Druid as a bare
 * literal.
 *
 * `JSON.stringify` cannot help: it throws outright on a bigint, and it has no way to
 * emit an unquoted literal wider than a double. `JSON.rawJSON` can, but it is the
 * ES2025 JSON source-text proposal - V8 12.4 / Node 22.2 - and when this was written
 * the package declared `engines.node: ">=20.9.0"`, so depending on it would have thrown
 * a bare TypeError on a runtime the package claimed to support. The floor is now
 * ">=24.0.0" (#326) and `JSON.rawJSON` is available; replacing this is tracked as
 * backlog A6 rather than folded into a runtime-baseline change.
 *
 * Building the array as text is what remains, and it is deliberately STRUCTURAL rather
 * than a marker-and-substitute pass. An earlier version wrapped the digits in a
 * sentinel and unquoted it with a regex over the finished body; that is unsound,
 * because the sentinel is only as private as the values flowing through it - a caller
 * whose VARCHAR parameter happened to contain the sentinel would have had that string
 * silently unquoted into a number. Emitting the literal in the first place cannot
 * collide with anything, because no marker ever exists.
 *
 * Everything that is not a bigint still goes through `JSON.stringify`, so the escaping
 * of user strings is the runtime's, not ours.
 */
function serializeParameters(parameters: readonly DruidParameter[]): string {
  const encoded = parameters.map((parameter) =>
    typeof parameter.value === "bigint"
      ? `{"type":${JSON.stringify(parameter.type)},"value":${parameter.value.toString()}}`
      : JSON.stringify(parameter),
  );

  return `[${encoded.join(",")}]`;
}

// ============================================================================
// Pure helpers
// ============================================================================

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** A field the envelope reported as usable text, or null when it reported none. */
function textField(envelope: Record<string, unknown>, field: string): string | null {
  const value = envelope[field];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * How many segments the answer says the cluster could not reach, or null when it
 * said nothing readable about that.
 *
 * Only the LENGTH of the list is read, never an entry - the descriptors name
 * intervals, versions and partition numbers of segments this client has no other
 * business knowing, and a Druid that respells one must not change what a partial
 * answer reports.
 *
 * Anything unreadable - no header, a proxy's own text, a context without the list
 * - answers null rather than zero. A zero here would state that the cluster
 * confirmed a complete result, which is precisely the claim the source did not
 * make.
 */
function unavailableSegmentCount(header: string | null): number | null {
  const context = asRecord(parseJson(header ?? ""));
  const missing = context?.[MISSING_SEGMENTS_FIELD];

  return Array.isArray(missing) ? missing.length : null;
}

// ============================================================================
// The result (spec section 2)
// ============================================================================

/**
 * One type per column, keyed by the unique name.
 *
 * A column the header row did not reach is left OUT rather than given a
 * placeholder: an invented type name would be indistinguishable from one the
 * server sent.
 */
function typesByName(fieldNames: readonly string[], row: unknown): Record<string, string> {
  const declared = Array.isArray(row) ? (row as unknown[]) : [];

  return Object.fromEntries(
    fieldNames.flatMap((name, column) => (column < declared.length ? [[name, String(declared[column])]] : [])),
  );
}

/**
 * One positional row, rebuilt as the record the seam promises.
 *
 * A row whose value count differs from the header cannot be read by position:
 * padding it would invent nulls and cutting it would drop values, both silently.
 * Only a truncated body or a rewrite produces one, so it fails like a short header.
 */
function toRow(fieldNames: readonly string[], row: unknown): DruidRow {
  if (!Array.isArray(row) || row.length !== fieldNames.length) {
    const count = Array.isArray(row) ? row.length : 0;
    throw new DruidTransportError(
      `Druid answered a row with ${count} values for ${fieldNames.length} columns, so the result cannot be read`,
    );
  }
  const values = row as unknown[];

  return Object.fromEntries(fieldNames.map((name, column) => [name, values[column]]));
}

function toQueryResult(
  payload: unknown[],
  executionTimeMs: number,
  unavailableSegments: number | null,
): DruidQueryResult {
  const names = payload[NAME_ROW];
  // A payload shorter than the header, or one whose first row is not the name array,
  // CANNOT be a healthy answer to the request this transport sends - and it must not
  // be reported as an empty one.
  //
  // Live-verified: with all three header flags set, even a result set with no rows
  // answers exactly `[["id"],["LONG"],["BIGINT"]]`, and a bare `SET` (the only other
  // statement form Druid's grammar accepts) is rejected outright rather than answering
  // short. So there is no legitimate way to receive fewer than three rows.
  //
  // What can produce one is a truncated body, or a proxy that rewrote the response.
  // Returning `{ rows: [] }` there would render the most convincing possible lie: a
  // successful query over the right datasource that happens to have found nothing.
  // Data loss has to surface as a failure, which is the same reason the streamed
  // mid-response case above raises rather than returns.
  if (payload.length < HEADER_ROW_COUNT || !Array.isArray(names)) {
    throw new DruidTransportError(UNREADABLE_PAYLOAD);
  }

  // `SELECT 1 AS c, 2 AS c` really declares `["c","c"]` (live-verified), and a row is a
  // record, so the repeat is numbered as the row is built or the second column
  // disappears BEFORE the seam rather than after it.
  const fieldNames = uniqueFieldNames((names as unknown[]).map(String));
  return {
    rows: payload.slice(HEADER_ROW_COUNT).map((row) => toRow(fieldNames, row)),
    fieldNames,
    sqlTypes: typesByName(fieldNames, payload[SQL_TYPE_ROW]),
    nativeTypes: typesByName(fieldNames, payload[NATIVE_TYPE_ROW]),
    executionTimeMs,
    unavailableSegments,
  };
}

// ============================================================================
// Failures (spec section 5)
// ============================================================================

/**
 * The failure an envelope describes, or `fallback` when it described none.
 *
 * Nothing here reads the HTTP status except to name it in that fallback. Spec
 * section 5, point 3, live-verified: `SELECT 1/0` answers HTTP 500 with
 * `persona: "ADMIN"` and `category: "UNCATEGORIZED"` for what is an ordinary user
 * mistake, so classifying on the status would tell the user the cluster is broken
 * when they divided by zero. `category` is the classifier because it is present in
 * BOTH envelopes and is a closed enum; the stand-in below means "nothing
 * classified this", which is not the same as Druid's own `UNCATEGORIZED`.
 */
function envelopeError(payload: unknown, fallback: string): DruidTransportError {
  const envelope = asRecord(payload) ?? {};
  const discriminated = textField(envelope, ERROR_FIELDS.DISCRIMINATOR);

  return new DruidTransportError(
    textField(envelope, ERROR_FIELDS.MESSAGE) ??
      (discriminated === ERROR_DISCRIMINATOR ? null : discriminated) ??
      fallback,
    textField(envelope, ERROR_FIELDS.CATEGORY) ?? DRUID_TRANSPORT_FAILURE,
    textField(envelope, ERROR_FIELDS.CODE) ?? DRUID_TRANSPORT_FAILURE,
    textField(envelope, ERROR_FIELDS.PERSONA),
  );
}

/** The prefix of every failure of a request that got no answer, as the legacy provider worded it. */
function failed(message: string): string {
  return `Druid request failed: ${message}`;
}

/** Node's code, which Bun's TLS layer raises too, for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

function ownCode(value: unknown): unknown {
  return typeof value === "object" && value !== null ? (value as { code?: unknown }).code : undefined;
}

/** Whether what the runtime raised, or the error it wraps, is a certificate that does not name the host checked. */
function isCertificateNameMismatch(cause: unknown): boolean {
  const wrapped = typeof cause === "object" && cause !== null ? (cause as { cause?: unknown }).cause : undefined;
  return ownCode(cause) === CERTIFICATE_NAME_MISMATCH || ownCode(wrapped) === CERTIFICATE_NAME_MISMATCH;
}

/**
 * The refusal of a certificate that does not name the SSH tunnel's far end, worded as the legacy provider worded it
 * (its `TunnelCertificateNameError`): the socket dialled the tunnel's local forward, which is gone once the call ends,
 * so a sentence naming the address dialled would point at the wrong host. This one names the host the certificate was
 * checked against, and only it, since the runtime's own reason lists the names the certificate carries, which come
 * from the server.
 */
function tunnelCertificateSentence(farEnd: string): string {
  return `the server's certificate does not name ${farEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`;
}

/**
 * The SDK request's failures, built as the seam's own errors (the SDK's `TransportFailures`), so every throw out of the
 * seam is a `DruidTransportError` but a refused configuration, each in the stand-in category since the cluster named
 * nothing:
 *
 * - a refused option or request is a `DruidConfigError`, raised before any socket;
 * - a deadline is a `DruidDeadlineError`, which Studio reads as a timeout;
 * - an answer, or the response-context header's value, past its bound is a `DruidAnswerTooLargeError`, refused unread;
 * - a refused redirect is the SDK's sentence alone, naming the status and the target's origin, as a connection failure;
 * - a deadline while the socket was still connecting names the address, as a connection that never opened;
 * - a body the server cut short after the answer began is the incomplete result it is (`UNREADABLE_PAYLOAD`), as a
 *   body cut mid-value reads, since Druid cancels a streamed statement by ending the body there;
 * - through an SSH tunnel, a certificate that does not name the far end (`tunnelFarEnd`) is worded by
 *   `tunnelCertificateSentence`, naming that far end, as a TLS failure;
 * - any other TLS or network failure is worded by `describeFetchFailure` over what the runtime raised, as the legacy
 *   provider's `fetch` failures were, and carries the runtime's failure kind where it named one; a cancel and a refused
 *   encoding carry the SDK's sentence and no kind.
 */
function druidFailures(originUrl: string, tunnelFarEnd: string | undefined): TransportFailures {
  return {
    refusal: (message) => new DruidConfigError(message),
    failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) => {
      if (kind === "timeout") return new DruidDeadlineError(failed(message));
      if (kind === "too-large") return new DruidAnswerTooLargeError(failed(message));
      if (kind === "redirect") return new DruidTransportError(message, undefined, undefined, null, "redirect");
      if (kind === "network" && detail?.truncated === true) return new DruidTransportError(UNREADABLE_PAYLOAD);
      if (kind === "tls" && tunnelFarEnd !== undefined && isCertificateNameMismatch(detail?.cause)) {
        return new DruidTransportError(
          failed(tunnelCertificateSentence(tunnelFarEnd)),
          undefined,
          undefined,
          null,
          "tls",
        );
      }
      if ((kind === "tls" || kind === "network") && detail?.cause !== undefined) {
        const failure = kind === "tls" ? "tls" : networkFailureKind(detail.cause);
        return new DruidTransportError(
          failed(describeFetchFailure(detail.cause, originUrl)),
          undefined,
          undefined,
          null,
          failure,
        );
      }
      return new DruidTransportError(failed(message));
    },
    unreachable: (endpoint, waitedMs) =>
      new DruidTransportError(
        failed(`${endpoint} could not be reached within ${waitedMs}ms`),
        undefined,
        undefined,
        null,
        "timed-out",
      ),
  };
}

/** The `Authorization` header of a named user, or undefined for a connection that names none. */
function authorizationFor(user: string | undefined, password: string | undefined): string | undefined {
  if (!user) return undefined;
  return `Basic ${Buffer.from(`${user}:${password ?? ""}`, "utf8").toString("base64")}`;
}

/**
 * The rows, or the reason the body could not be read as rows.
 *
 * The unparseable case is not defensive padding: live-reproduced on 37.0.0, a
 * large streamed result cancelled through `DELETE /druid/v2/sql/{sqlQueryId}`
 * answers HTTP **200**, streams 3.6 MB and then simply stops, its body cut
 * mid-value. Druid signals that by WITHHOLDING the `X-Druid-Response-Complete`
 * trailer it otherwise sends, and the request does not read an HTTP trailer,
 * so the truncated body is the only evidence a client has. Reporting a JSON parse
 * complaint would tell the person who ran the query nothing; reporting an empty
 * success would be worse.
 *
 * Verified NOT to happen, and therefore deliberately not handled: a failure the
 * Broker learns of before it commits the status - `1/(id-1005)` after 35 MB of
 * rows had already crossed the cluster - still answers a clean 500 whose body is
 * the error envelope ALONE, with no partial result in front of it. That is the
 * opposite of ClickHouse's buffered case (#264), so there is nothing to cut off.
 */
function parseRows(text: string): unknown[] {
  let payload: unknown;
  try {
    payload = JSON.parse(quoteUnsafeIntegers(text)) as unknown;
  } catch {
    throw new DruidTransportError(UNREADABLE_PAYLOAD);
  }

  // An object where an array was promised is either an error Druid committed after
  // the status or a proxy rewriting the body; reading it as an error beats
  // reporting no rows.
  if (!Array.isArray(payload)) throw envelopeError(payload, NOT_AN_ARRAY);
  return payload;
}

// ============================================================================
// Parameters (spec section 13)
// ============================================================================

/** The most specific name available for a value the mapping refuses. */
function typeName(value: unknown): string {
  if (typeof value !== "object" || value === null) return typeof value;
  return value.constructor?.name ?? "object";
}

function unmappable(detail: string): DruidTransportError {
  return new DruidTransportError(`Druid has no parameter type for ${detail}`);
}

/**
 * `Infinity` and `NaN` have no JSON form: `JSON.stringify` turns both into `null`,
 * which the server would read as a null comparison. Refusing beats sending a value
 * it will misread.
 *
 * An integral `number` outside the safe range is refused for a subtler reason: by the
 * time it arrives here it is ALREADY wrong. A caller writing `9007199254740993`
 * as a number literal handed us `9007199254740992` - JavaScript rounded it before the
 * transport existed - and there is nothing here that can recover the digit. Sending it
 * would filter on a value the user never wrote and return a plausible wrong row set,
 * so the refusal names the fix: pass a `bigint`, which this transport binds exactly.
 * The same check catches an integral double far past Druid's own BIGINT range.
 */
function numberParameter(value: number): DruidParameter {
  if (!Number.isFinite(value)) throw unmappable(`the non-finite number ${value}`);
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw unmappable(`the integer ${value}, which JavaScript has already rounded - pass a bigint instead`);
  }

  return Number.isInteger(value) ? { type: PARAMETER_TYPES.BIGINT, value } : { type: PARAMETER_TYPES.DOUBLE, value };
}

/** Live-verified: `{"type":"TIMESTAMP","value":0}` against `__time > ?` matches every row. */
function timestampParameter(value: Date): DruidParameter {
  const millis = value.getTime();
  if (Number.isNaN(millis)) throw unmappable("an invalid Date");

  return { type: PARAMETER_TYPES.TIMESTAMP, value: millis };
}

/**
 * A bigint reaches the body as a RAW, UNQUOTED literal, because the obvious
 * encoding is refused by the server. Live-verified on 37.0.0:
 *
 *     {"type":"BIGINT","value":"9007199254740993"}   -> RUNTIME_FAILURE, "Cannot handle query"
 *     {"type":"BIGINT","value":9007199254740993}     -> matches the row exactly
 *
 * Design spec section 13 says a bigint goes over "as a string value"; that is the
 * one line of the spec the live cluster contradicts, so the unquoted form is what
 * is implemented and this is the record of why.
 *
 * The bigint is carried through as a bigint and emitted as a literal by
 * `serializeParameters`, which is where the reason `JSON.stringify` and
 * `JSON.rawJSON` are both unusable is recorded.
 */
function bigintParameter(value: bigint): DruidParameter {
  return { type: PARAMETER_TYPES.BIGINT, value };
}

function toParameter(value: unknown): DruidParameter {
  if (typeof value === "string") return { type: PARAMETER_TYPES.VARCHAR, value };
  if (typeof value === "boolean") return { type: PARAMETER_TYPES.BOOLEAN, value };
  if (typeof value === "number") return numberParameter(value);
  if (typeof value === "bigint") return bigintParameter(value);
  if (value instanceof Date) return timestampParameter(value);
  // Live-verified: a VARCHAR parameter with a null value executes and matches the
  // rows a null comparison should, which is the honest encoding for "no value".
  if (value === null || value === undefined) return { type: PARAMETER_TYPES.VARCHAR, value: null };

  throw unmappable(`a value of type ${typeName(value)}`);
}

/**
 * An agent statement's failure. A 403 whose body carries no category is the authorizer's refusal of what the statement
 * names, which it answers outside the error envelope, so it leaves as FORBIDDEN with the authorizer's own words: the
 * statement's to repair, never a failed sign-in.
 */
function agentFailure(outcome: HttpOutcome): DruidTransportError {
  const payload = parseJson(outcome.text);
  const failure = envelopeError(payload, `Druid request failed with HTTP ${outcome.status}`);
  if (outcome.status !== FORBIDDEN_STATUS || failure.isServerAnswer()) return failure;
  const accessCheck = textField(asRecord(payload) ?? {}, ACCESS_CHECK_FIELD);
  return new DruidTransportError(
    `Druid refused the statement with HTTP ${FORBIDDEN_STATUS}${accessCheck === null ? "" : `: ${accessCheck}`}`,
    DRUID_ERROR_CATEGORIES.FORBIDDEN,
    DRUID_ERROR_CATEGORIES.FORBIDDEN,
  );
}

// ============================================================================
// Transport
// ============================================================================

class DruidHttpTransport implements DruidTransport {
  public readonly kind = "http" as const;

  private readonly origin: HttpOrigin;
  private readonly endpoint: string;
  private readonly http: TextTransport<TextResponseWithHeaders<typeof RESPONSE_CONTEXT_HEADER>>;

  /**
   * Builds the session's request: the origin validated, and on HTTPS the server's certificate verified against the
   * runtime's trust store and checked against `endpoint.identity`, the connection's host or the SSH tunnel's far end,
   * never the local forward the socket dials. That is what the legacy provider's `fetch` did on every TLS mode but
   * `disable`, so the package is never weaker. The constructor opens nothing; the lookup source is asked once, here.
   */
  constructor(endpoint: DruidEndpoint, lookup: LookupSource) {
    const refusal = (message: string) => new DruidConfigError(message);
    this.origin = httpOrigin(endpoint.secure ? "https" : "http", endpoint.host, endpoint.port, refusal);
    this.endpoint = endpointUrl(this.origin, SQL_PATH, refusal);
    const authorization = authorizationFor(endpoint.user, endpoint.password);
    this.http = createTextTransport({
      origin: this.origin,
      tls: endpoint.secure ? { rejectUnauthorized: true, identity: endpoint.identity } : null,
      maxSockets: MAX_SOCKETS,
      headers: authorization === undefined ? {} : { [AUTHORIZATION_HEADER]: authorization },
      lookup,
      reportsUnreachable: true,
      responseHeaderNames: [RESPONSE_CONTEXT_HEADER],
      failures: druidFailures(this.endpoint, endpoint.tunnelled ? endpoint.identity : undefined),
    });
  }

  public async query(sql: string, opts: DruidQueryOptions): Promise<DruidQueryResult> {
    // Built before the clock starts: an unmappable parameter must be refused
    // without anything leaving the process.
    const body = this.requestBody(sql, opts);
    // Spec section 6, second half: one signal for the request AND the body read. A
    // response whose headers arrive promptly can still stall mid-body, which a
    // server-side deadline cannot help with, since it only starts counting once the
    // statement was accepted. The caller's own signal bounds it beside the deadline.
    const signal =
      opts.clientDeadlineMs === undefined
        ? opts.signal
        : AbortSignal.any([opts.signal, AbortSignal.timeout(opts.clientDeadlineMs)]);

    const startedAt = performance.now();
    const outcome = await this.send(body, signal, ANSWER_MAX_BYTES);
    // Measured, never reported: live-verified, the endpoint answers with the rows
    // and nothing else - no timing in the body and none in the response metadata,
    // only query ids - so timing the exchange here is the only honest number
    // available, and it must not pretend to have come from the server.
    const executionTimeMs = performance.now() - startedAt;

    if (!outcome.ok) throw envelopeError(parseJson(outcome.text), `Druid request failed with HTTP ${outcome.status}`);

    return toQueryResult(parseRows(outcome.text), executionTimeMs, outcome.unavailableSegments);
  }

  /**
   * One agent statement. The body is written here in full and in a fixed order: the statement, the result format and
   * its header flags, and a context holding exactly the native engine, the caller's query id and the caller's timeout.
   * No parameter is sent and no context key is taken from the caller, so nothing a statement or a previous request
   * names can select another engine. The answer is counted as it streams, and the read stops the moment it passes
   * `maxResponseBytes`.
   */
  public async agentQuery(sql: string, opts: DruidAgentQueryOptions): Promise<DruidQueryResult> {
    const body = JSON.stringify({
      query: sql,
      resultFormat: RESULT_FORMAT,
      ...HEADER_FLAGS,
      context: { engine: AGENT_ENGINE, sqlQueryId: opts.queryId, timeout: opts.timeoutMs },
    });

    const startedAt = performance.now();
    const outcome = await this.send(body, opts.signal, opts.maxResponseBytes);
    const executionTimeMs = performance.now() - startedAt;

    if (!outcome.ok) throw agentFailure(outcome);

    return toQueryResult(parseRows(outcome.text), executionTimeMs, outcome.unavailableSegments);
  }

  /**
   * `DELETE /druid/v2/sql/{id}`: asks the server to stop the statement running under `queryId`. Measured on 37.0.0
   * (capture 03): 202 when a statement held the id, 404 when none does any longer. A statement the Broker computes
   * itself, over inline data, keeps running after a 202, so a cancel ends the wait, and the work only where the data
   * servers do it.
   */
  public async cancel(queryId: string, signal: AbortSignal): Promise<DruidCancelOutcome> {
    const response = await this.http.request({
      method: "DELETE",
      url: endpointUrl(
        this.origin,
        `${SQL_PATH}/${encodeURIComponent(queryId)}`,
        (message) => new DruidConfigError(message),
      ),
      signal,
      maxResponseBytes: CANCEL_MAX_BYTES,
    });
    if (response.status === CANCEL_ACCEPTED) return "cancelled";
    if (response.status === CANCEL_NOT_FOUND) return "not-found";
    throw envelopeError(parseJson(response.text), `Druid refused the cancel with HTTP ${response.status}`);
  }

  /**
   * Destroys the session's sockets: one HTTP request per statement and no server-side session pinned, so the sockets
   * are all there is to release. A statement after it is refused unsent.
   */
  public close(): Promise<void> {
    this.http.close();
    return Promise.resolve();
  }

  private requestBody(sql: string, opts: DruidQueryOptions): string {
    const parameters = (opts.parameters ?? []).map(toParameter);
    const envelope = JSON.stringify({
      query: sql,
      resultFormat: RESULT_FORMAT,
      ...HEADER_FLAGS,
      // Spec section 6, first half: verified, a `timeout` of 1 ms answers 504 with
      // `category: TIMEOUT` on a statement that otherwise takes milliseconds.
      // Asking the server to stop is what actually frees the cluster's resources;
      // abandoning the request client-side leaves the query running.
      ...(opts.timeoutMs === undefined ? {} : { context: { timeout: opts.timeoutMs } }),
    });

    if (parameters.length === 0) return envelope;

    // Spliced structurally - at the envelope's closing brace, whose position is known
    // because `JSON.stringify` just produced it - rather than by matching anything in
    // the text. `parameters` is the only member that can contain a bigint, and
    // `serializeParameters` records why that cannot go through `JSON.stringify`.
    return `${envelope.slice(0, -1)},"parameters":${serializeParameters(parameters)}}`;
  }

  /**
   * One POST of `body` to the SQL endpoint, under the JSON content type the endpoint requires (live-verified: without
   * it the endpoint answers 400 before parsing the SQL), read to at most `maxResponseBytes`. A refused socket, a
   * deadline, a cancel and a body cut short all leave as the seam's own errors (`druidFailures`).
   */
  private async send(body: string, signal: AbortSignal, maxResponseBytes: number): Promise<HttpOutcome> {
    const response = await this.http.request({
      method: "POST",
      url: this.endpoint,
      body,
      signal,
      maxResponseBytes,
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      text: response.text,
      unavailableSegments: unavailableSegmentCount(response.headers[RESPONSE_CONTEXT_HEADER]),
    };
  }
}

/**
 * The transport of one session over Druid's SQL endpoint, every socket dialled through the lookup `lookup` answers:
 * the factory the record's open is handed.
 *
 * @throws {DruidConfigError} For a host or port that is not one, before anything is built or sent.
 */
export const openHttpTransport: OpenDruidTransport = (endpoint, lookup) => new DruidHttpTransport(endpoint, lookup);
