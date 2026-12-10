/**
 * The header rules of a request: the connection's headers, a request's own, a signer's and a text body's content type,
 * each read once and checked before any socket; and the response headers a text transport answers, named when it is
 * built.
 *
 * A name a transport sets for each request (Host, the framing headers, accept-encoding) is never a caller's; a
 * per-request name is one of a closed list checked when the transport is built; a value is visible ASCII or space of
 * at most 1024 bytes, or 8192 for a signer's, so no CR or LF splits a header. A response header is answered only when
 * named, never one the transport reads or one that carries a credential or a cookie, and its value is visible ASCII or
 * space of at most 8192 bytes or the response is refused unread, never cut. A refusal names a lower-case token at most,
 * never a value.
 */
import { responseHeaderOutsideAscii, responseHeaderTooLarge, type TransportFailures } from "./failures";

const INVALID_HEADER_NAMES = "Invalid requestHeaderNames: expected lower-case header names";
const UNLISTED_HEADER = "Invalid request headers: a header this transport does not list was given";
const NOT_A_RECORD = "Invalid request headers: expected a plain record of header names and values";
const INVALID_SIGNER = "Invalid signer: expected at least one lower-case header name";
const UNLISTED_SIGNATURE_HEADER =
  "Invalid signature headers: the signer returned a header this transport does not list";
const SIGNATURE_NOT_A_RECORD = "Invalid signature headers: expected a plain record of header names and values";
/** What a request is rejected with when its signer throws something that is not an Error. */
export const SIGNER_FAILED = "The request signer failed, so the request was not sent";

/**
 * What the signer is given: the method, Host, target, every header the transport sets, before the signer's own, and the
 * body. The runtime also appends `Connection: keep-alive` after these, and `Content-Length: 0` on a POST with no
 * payload; neither is in `headers` and neither must be signed.
 */
export interface SigningInput {
  /** GET or HEAD on the byte transport, GET, POST or DELETE on the text transport. */
  readonly method: "GET" | "HEAD" | "POST" | "DELETE";
  /** The Host header value the transport sends, from originHost(origin). */
  readonly host: string;
  /**
   * The request-target path, byte for byte as sent. On the byte transport it is the checked target's path, so for SigV4
   * it is the canonical URI unchanged; on the text transport it is the path of the request URL as the URL parser wrote it.
   */
  readonly path: string;
  /**
   * The query without "?", byte for byte as sent, in the caller's order; "" when there is none.
   * It is NOT a SigV4 canonical query: that is the same encoded pairs sorted by encoded name, which the signer builds.
   * The transport never reorders a query.
   */
  readonly query: string;
  /**
   * Every header the transport sets, except the signer's: connection headers, per-request headers, `host` and
   * `accept-encoding`, and on a text request with a payload `content-type` and `content-length`, with lower-case names.
   * A frozen copy: a signer cannot add to what is sent through it.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The exact payload text written, a JSON body, a text body or the serialised form; "" for none, and always "" on the
   * byte transport.
   */
  readonly body: string;
}

export interface RequestSigner {
  /** The lower-case names `sign` may return, a closed list; "authorization" is the one owned name it may hold. */
  readonly headerNames: readonly string[];
  /**
   * Called once per request, synchronously, when a socket is free and just before the request is written. Each value it
   * returns is visible ASCII or space of at most 8192 bytes, so a session token fits; a request's own values keep 1024.
   */
  sign(input: SigningInput): Readonly<Record<string, string>>;
}

/**
 * Headers that frame or address a request, which node:http sets from the body and the URL. Set once per connection
 * they would apply to every request: a content-length on a GET with no body makes the server wait for bytes that never
 * come, and a host sends the request to another virtual host than the origin names.
 */
const TRANSPORT_HEADERS: readonly string[] = Object.freeze(["content-length", "transfer-encoding", "host"]);

/**
 * Header names in lower case, so the transport's own headers below replace a caller's whatever its spelling; a header
 * the transport sets for each request is refused by name, never its value. Two spellings of one name are refused with
 * the byte transport's sentence, so a signer sees one unambiguous set and none is dropped silently.
 */
export function lowerCased(
  failures: TransportFailures,
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  // No prototype, so a header named __proto__ is an own entry like any other rather than a setter that drops it.
  const lowered: Record<string, string> = Object.create(null);
  for (const [written, value] of Object.entries(headers)) {
    const name = written.toLowerCase();
    if (Object.hasOwn(lowered, name)) throw failures.refusal(`Invalid headers: ${name} is named twice`);
    if (TRANSPORT_HEADERS.includes(name)) {
      throw failures.refusal(`Invalid headers: ${name} is set by the transport for each request`);
    }
    lowered[name] = value;
  }
  return lowered;
}

/**
 * Names a per-request header may never take: those node:http or this transport set for each request, those that frame
 * or govern the connection rather than one request, and the Authorization credential, which belongs to the text
 * transport's connection headers and to the byte transport's signer. Every `content-` and `proxy-` name is refused by
 * its prefix.
 */
const OWNED_HEADERS: readonly string[] = Object.freeze([
  "host",
  "transfer-encoding",
  "accept-encoding",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "authorization",
]);
const OWNED_HEADER_PREFIXES: readonly string[] = ["content-", "proxy-"];

function isOwnedHeader(name: string): boolean {
  return OWNED_HEADERS.includes(name) || OWNED_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** An HTTP field name (RFC 9110 token) in lower case. */
export const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
/** Visible ASCII and space: no CR or LF to split a header, no control and nothing node:http would re-encode. */
const HEADER_VALUE = /^[\x20-\x7e]*$/;
const MAX_HEADER_VALUE_BYTES = 1024;
/**
 * A signer's values may be longer than a request's own: an AWS session token from STS is longer than 1024 bytes
 * (backlog D262). Visible ASCII is one byte a character, so the length is the byte count.
 */
const MAX_SIGNATURE_VALUE_BYTES = 8192;

/**
 * A header value a request, a signer or a byte transport's connection may send: a string of visible ASCII or space of
 * at most `limit` bytes, MAX_HEADER_VALUE_BYTES unless a signer's.
 */
function isHeaderValue(value: unknown, limit = MAX_HEADER_VALUE_BYTES): value is string {
  return typeof value === "string" && value.length <= limit && HEADER_VALUE.test(value);
}

const CONNECTION_NOT_A_RECORD = "Invalid headers: expected a plain record of header names and values";
const INVALID_CONNECTION_HEADER_NAME = "Invalid headers: expected lower-case header names";
/** A header name as a connection may write it: a token in either case, lower-cased only once it has passed. */
const WRITTEN_HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/**
 * The byte transport's connection headers, held to the rule a request's own headers meet: one read of a plain record,
 * each name a token, never a name the transport owns, and each value a string of visible ASCII or space of at most
 * 1024 bytes. Authorization is an owned name, so on the byte transport a signer is the only way to set it. A name is
 * held to the token rule as written and then lower-cased, as lowerCased does for the text transport, and two spellings
 * of one name are refused; a header node:http sets for each request keeps lowerCased's sentence. A refusal names a
 * lower-case token at most, never a value.
 */
export function checkedConnectionHeaders(
  failures: TransportFailures,
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const record: unknown = headers;
  if (typeof record !== "object" || record === null) throw failures.refusal(CONNECTION_NOT_A_RECORD);
  // One read, checked and then sent, as checkedHeaderRecord reads a request's own headers.
  const entries = Object.entries(record);
  const prototype: unknown = Object.getPrototypeOf(record);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(record).length !== entries.length) {
    throw failures.refusal(CONNECTION_NOT_A_RECORD);
  }
  // No prototype, so a header named __proto__ is an own entry like any other rather than a setter that drops it.
  const checked: Record<string, string> = Object.create(null);
  for (const [written, value] of entries) {
    // The token rule holds for the name as written: lower-casing first would turn a name that is not a token,
    // such as one spelled with the Kelvin sign, into one that is.
    if (!WRITTEN_HEADER_NAME.test(written)) throw failures.refusal(INVALID_CONNECTION_HEADER_NAME);
    const name = written.toLowerCase();
    // Two spellings of one name would leave whichever came last, silently.
    if (Object.hasOwn(checked, name)) throw failures.refusal(`Invalid headers: ${name} is named twice`);
    if (TRANSPORT_HEADERS.includes(name)) {
      throw failures.refusal(`Invalid headers: ${name} is set by the transport for each request`);
    }
    if (isOwnedHeader(name)) {
      throw failures.refusal(`Invalid headers: ${name} is set by the transport or the signer, never by the connection`);
    }
    if (!isHeaderValue(value)) {
      throw failures.refusal(
        `Invalid headers: the value of ${name} must be visible ASCII or space, at most ${MAX_HEADER_VALUE_BYTES} bytes`,
      );
    }
    checked[name] = value;
  }
  return checked;
}

/**
 * The closed list of per-request header names, checked once when the transport is built: a name that is not a
 * lower-case token is refused without being repeated, and one the transport or the connection owns is refused by name,
 * so a request can never replace a credential, a framing header or a header every request of the connection carries.
 */
export function requestHeaderNamesOf(
  failures: TransportFailures,
  names: readonly string[] | undefined,
  connection: Readonly<Record<string, string>>,
): ReadonlySet<string> {
  // A string would list its characters and a hole or a number would reach the name check as something else.
  if (names !== undefined && (!Array.isArray(names) || !Array.from(names).every((name) => typeof name === "string"))) {
    throw failures.refusal(INVALID_HEADER_NAMES);
  }
  const listed = new Set(names);
  for (const name of listed) {
    if (!HEADER_NAME.test(name)) throw failures.refusal(INVALID_HEADER_NAMES);
    if (
      OWNED_HEADERS.includes(name) ||
      OWNED_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
      Object.hasOwn(connection, name)
    ) {
      throw failures.refusal(`Invalid requestHeaderNames: ${name} is set by the transport or the connection`);
    }
  }
  return listed;
}

/** The refusals of one kind of header record: a request's own headers or a signer's. */
interface HeaderRecordRefusals {
  readonly notARecord: string;
  readonly unlisted: string;
  /** Names the record in the value refusal, as in "Invalid request headers: the value of ...". */
  readonly label: string;
  /** The longest value the record may hold. */
  readonly maxValueBytes: number;
}

const REQUEST_HEADER_REFUSALS: HeaderRecordRefusals = {
  notARecord: NOT_A_RECORD,
  unlisted: UNLISTED_HEADER,
  label: "request headers",
  maxValueBytes: MAX_HEADER_VALUE_BYTES,
};
const SIGNATURE_HEADER_REFUSALS: HeaderRecordRefusals = {
  notARecord: SIGNATURE_NOT_A_RECORD,
  unlisted: UNLISTED_SIGNATURE_HEADER,
  label: "signature headers",
  maxValueBytes: MAX_SIGNATURE_VALUE_BYTES,
};

/**
 * A request's own headers, checked before any socket: an unlisted name is refused without being repeated, and a value
 * of the wrong kind is refused by its listed name, never its value.
 */
export function perRequestHeaders(
  failures: TransportFailures,
  headers: Readonly<Record<string, string>> | undefined,
  listed: ReadonlySet<string>,
): Readonly<Record<string, string>> {
  return checkedHeaderRecord(failures, headers ?? {}, listed, REQUEST_HEADER_REFUSALS);
}

/**
 * The rule every header record meets, a request's own and a signer's: one read of a plain record, only listed names,
 * each value visible ASCII or space and at most the record's cap, 1024 bytes for a request's own and 8192 for a
 * signer's. A refusal names a listed name, never a value.
 */
function checkedHeaderRecord(
  failures: TransportFailures,
  record: object,
  listed: ReadonlySet<string>,
  refusals: HeaderRecordRefusals,
): Readonly<Record<string, string>> {
  // One read, checked and then sent, so a record whose keys or values change between reads cannot pass one set.
  const entries = Object.entries(record);
  // What that read cannot see, a Map's entries, a Symbol or a non-enumerable key, is refused rather than dropped; the
  // second key read only ever refuses, it never adds to what is sent.
  const prototype: unknown = Object.getPrototypeOf(record);
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(record).length !== entries.length) {
    throw failures.refusal(refusals.notARecord);
  }
  for (const [name, value] of entries) {
    if (!listed.has(name)) throw failures.refusal(refusals.unlisted);
    if (!isHeaderValue(value, refusals.maxValueBytes)) {
      throw failures.refusal(
        `Invalid ${refusals.label}: the value of ${name} must be visible ASCII or space, at most ${refusals.maxValueBytes} bytes`,
      );
    }
  }
  return Object.fromEntries(entries);
}

/** A signer with its closed list of names, checked once when the transport is built (byte transport design 3.3). */
export interface CheckedSigner {
  readonly names: ReadonlySet<string>;
  readonly signer: RequestSigner;
}

/**
 * The signer's names: at least one lower-case token, never a name the transport owns except `authorization`, never a
 * `content-` or `proxy-` name, never a connection header and never a per-request name, so a signer can neither
 * replace a credential nor a request's own header. A refused name is a listed token, so naming it repeats no value.
 */
export function checkedSigner(
  failures: TransportFailures,
  signer: RequestSigner,
  connection: Readonly<Record<string, string>>,
  requestNames: ReadonlySet<string>,
): CheckedSigner {
  const given: unknown = signer.headerNames;
  // One read of the list, checked and then kept, so a list whose entries change between reads cannot pass one set.
  const names: unknown[] | undefined = Array.isArray(given) ? Array.from(given as unknown[]) : undefined;
  if (
    names === undefined ||
    names.length === 0 ||
    !names.every((name) => typeof name === "string" && HEADER_NAME.test(name))
  ) {
    throw failures.refusal(INVALID_SIGNER);
  }
  const listed = names as string[];
  for (const name of listed) {
    if (
      (OWNED_HEADERS.includes(name) && name !== "authorization") ||
      OWNED_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
      Object.hasOwn(connection, name) ||
      requestNames.has(name)
    ) {
      throw failures.refusal(`Invalid signer: ${name} is set by the transport, the connection or the request`);
    }
  }
  return { names: new Set(listed), signer };
}

/** Calls the signer once and checks what it returned with the rule a request's own headers meet. */
export function signedHeaders(
  failures: TransportFailures,
  checked: CheckedSigner,
  input: SigningInput,
): Readonly<Record<string, string>> {
  const record: unknown = checked.signer.sign(input);
  if (typeof record !== "object" || record === null) throw failures.refusal(SIGNATURE_NOT_A_RECORD);
  return checkedHeaderRecord(failures, record, checked.names, SIGNATURE_HEADER_REFUSALS);
}

/**
 * A text body's content type: `text/` and a token subtype as written, optionally spaces, then `;` and parameters, every
 * character visible ASCII or space, so no CR or LF splits the header and no control reaches a parameter.
 */
const TEXT_CONTENT_TYPE = /^text\/[A-Za-z0-9!#$%&'*+.^_`|~-]+ *(?:;[\x20-\x7e]*)?$/;

/**
 * Whether `value` is a content type a text body may be sent under: a string of at most 1024 bytes, the cap of a
 * request's own header values, that TEXT_CONTENT_TYPE matches. Visible ASCII is one byte a character, so the length is
 * the byte count.
 */
export function isTextContentType(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_HEADER_VALUE_BYTES && TEXT_CONTENT_TYPE.test(value);
}

const INVALID_RESPONSE_HEADER_NAMES =
  "Invalid responseHeaderNames: expected an array of at most 8 lower-case header names";
/** The most response headers one transport may name: a client reads a few, never the whole head. */
const MAX_RESPONSE_HEADER_NAMES = 8;
/**
 * Response headers that carry a credential or a cookie, never answered to a caller; every `proxy-` name is refused by
 * its prefix, as Proxy-Authenticate and Proxy-Authentication-Info are of this kind.
 */
const CREDENTIAL_RESPONSE_HEADERS: readonly string[] = Object.freeze([
  "authorization",
  "authentication-info",
  "cookie",
  "set-cookie",
  "set-cookie2",
  "www-authenticate",
]);
/**
 * Response headers the text transport reads itself or frames with, beside the names a request may never set: the
 * content type and Retry-After it answers, and Location, whose 3xx it refuses.
 */
const READ_RESPONSE_HEADERS: readonly string[] = Object.freeze(["retry-after", "location"]);

/**
 * The response headers a text transport answers, checked once when it is built: an array of at most eight lower-case
 * tokens, counted as given, a repeat kept once. A list that is not that is refused without being repeated; a name that
 * carries a credential or a cookie, or one the transport reads or sets, is refused by name, since it is a token.
 * Undefined when none was named, so such a transport never reads a response header beyond its own.
 */
export function responseHeaderNamesOf(failures: TransportFailures, value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  // One read of the list, checked and then kept, so a list changed after the build changes nothing.
  const names: unknown[] | undefined = Array.isArray(value) ? Array.from(value as unknown[]) : undefined;
  if (
    names === undefined ||
    names.length > MAX_RESPONSE_HEADER_NAMES ||
    !names.every((name) => typeof name === "string" && HEADER_NAME.test(name))
  ) {
    throw failures.refusal(INVALID_RESPONSE_HEADER_NAMES);
  }
  const listed = [...new Set(names as string[])];
  for (const name of listed) {
    if (CREDENTIAL_RESPONSE_HEADERS.includes(name) || name.startsWith("proxy-")) {
      throw failures.refusal(`Invalid responseHeaderNames: ${name} carries a credential or a cookie`);
    }
    if (isOwnedHeader(name) || READ_RESPONSE_HEADERS.includes(name)) {
      throw failures.refusal(`Invalid responseHeaderNames: ${name} is read or set by the transport`);
    }
  }
  return Object.freeze(listed);
}

/**
 * The longest response header value answered, after a repeated header's values are joined: twice the 4 KiB a server
 * summary of a few counters needs, the signer's value cap, and below the 16 KiB head both runtimes accept by default.
 * The value is read as the runtime decoded it, latin1, one character a byte, so the length is the byte count.
 */
const MAX_RESPONSE_HEADER_VALUE_BYTES = 8192;

/**
 * The named response headers of one answer, read from `rawHeaders`, which keeps every line as received where
 * `headers` joins or drops repeats, with names lower-cased. Every named header is an own key: null when the answer did
 * not carry it, "" when it carried an empty value, and a repeated one its values joined with ", " in the order
 * received (RFC 9110 section 5.3); an unnamed header is never a key. A value over MAX_RESPONSE_HEADER_VALUE_BYTES or
 * outside visible ASCII and space is the failure returned instead, naming the header and never its value.
 */
export function answeredHeaders(
  failures: TransportFailures,
  rawHeaders: readonly string[],
  names: readonly string[],
): Readonly<Record<string, string | null>> | Error {
  const values = new Map<string, string[]>(names.map((name) => [name, []]));
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    values.get(rawHeaders[index].toLowerCase())?.push(rawHeaders[index + 1]);
  }
  const entries: Array<[string, string | null]> = [];
  for (const [name, received] of values) {
    const value = received.length === 0 ? null : received.join(", ");
    if (value !== null && value.length > MAX_RESPONSE_HEADER_VALUE_BYTES) {
      return responseHeaderTooLarge(failures, name, MAX_RESPONSE_HEADER_VALUE_BYTES);
    }
    if (value !== null && !HEADER_VALUE.test(value)) return responseHeaderOutsideAscii(failures, name);
    entries.push([name, value]);
  }
  // Own data properties, so a name such as __proto__ is an entry rather than a setter.
  return Object.freeze(Object.fromEntries(entries));
}
