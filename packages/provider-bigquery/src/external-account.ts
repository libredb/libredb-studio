/**
 * A Google external-account credential (Workload Identity Federation), parsed with no Google SDK: the config names a
 * workload identity pool provider and a URL that hands out a subject token, which ./google-token-source.ts exchanges at
 * Google's Security Token Service for an access token of the federated identity itself.
 *
 * The parse is a closed world. A field this module does not read is refused, never ignored, so nothing the config
 * carries can change what is sent without this file saying so: the exchange goes to the fixed STS URL, the subject
 * comes from `credential_source.url` and from no file, command or cloud metadata source, the subject is an OIDC token,
 * a workforce pool is refused, and there is no service-account impersonation. The subject URL's query is sent as
 * written. A header that frames the request or governs the connection is refused, as is a header name repeated in
 * another letter case (JSON.parse keeps the last of two keys spelled exactly alike, so that repeat is not seen here);
 * an authorization header is the subject endpoint's own credential and passes, since the subject lane carries no
 * credential of its own. The subject token is a credential, so its URL is https unless its host is this machine.
 * No refusal repeats a header value or the config's own text; a field name is quoted only when it is shaped like one.
 *
 * Ported from #2288 (src/lib/db/auth/google/external-account.ts there). The package imports nothing of Studio's and the
 * SDK keeps its header rule private, so the header rule is a copy of the SDK's (packages/provider-sdk/src/net/headers.ts:
 * its owned names but authorization, the token form of a name, the visible-ASCII value of at most 1024 bytes), the
 * connection-header rule of the SDK's text transport refusing a subset of them, and the loopback predicate
 * a copy of the InfluxDB package's (src/plaintext.ts there). Where the subject's host may be dialled is not this
 * module's: every socket goes through the call's socket egress service, which refuses a link-local address always and
 * a non-public one where Studio's private-host block is on.
 */
import { BlockList, isIP } from "node:net";
import { endpointUrl, expandIPv6, type HttpOrigin, httpOrigin } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./errors";

/** The only exchange URL; a config naming another is refused. */
export const GOOGLE_STS_URL = "https://sts.googleapis.com/v1/token";

/** How the subject token is found in the URL's answer: the whole body, or one string field of a JSON body. */
export type GoogleSubjectFormat = { readonly type: "text" } | { readonly type: "json"; readonly field: string };

/** Where the subject token is read: one URL on one origin, the headers sent with it, and the answer's format. */
export interface GoogleSubjectSource {
  /**
   * Built by endpointUrl from the origin and the path, then the query as the config wrote it (as the URL reader keeps
   * it): endpointUrl takes a query only as URLSearchParams, whose serialisation rewrites `?a=b+c&d` as `?a=b+c&d=`.
   * The transport checks the whole URL against the origin again before it sends it.
   */
  readonly url: string;
  readonly origin: HttpOrigin;
  /** Lower-case names; none that frames the request or governs the connection, and none repeated in another case. */
  readonly headers: Readonly<Record<string, string>>;
  readonly format: GoogleSubjectFormat;
}

export interface GoogleExternalAccount {
  readonly type: "external_account";
  /** `//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`. */
  readonly audience: string;
  readonly subjectTokenType: string;
  readonly source: GoogleSubjectSource;
}

const UNIVERSE = "googleapis.com";
const INTROSPECTION_URL = "https://sts.googleapis.com/v1/introspect";
const SUBJECT_TOKEN_TYPES: readonly string[] = Object.freeze([
  "urn:ietf:params:oauth:token-type:jwt",
  "urn:ietf:params:oauth:token-type:id_token",
]);
/** A workload identity pool provider, by project number. A workforce pool has no project and never matches. */
const AUDIENCE =
  /^\/\/iam\.googleapis\.com\/projects\/[0-9]{1,20}\/locations\/global\/workloadIdentityPools\/[a-z0-9-]{4,32}\/providers\/[a-z0-9-]{4,32}$/;
const WORKFORCE = "workforcePools";
/** A field name safe to quote back: shaped like a config field, never markup or a long string. */
const FIELD_NAME = /^[a-z][a-z_]{0,63}$/;
const MAX_FIELD_NAME_CHARACTERS = 128;
const MAX_URL_CHARACTERS = 2048;

const TOP_FIELDS: readonly string[] = Object.freeze([
  "type",
  "audience",
  "subject_token_type",
  "token_url",
  "credential_source",
  "universe_domain",
  "token_info_url",
]);
const SOURCE_FIELDS: readonly string[] = Object.freeze(["url", "headers", "format"]);
const FORMAT_FIELDS: readonly string[] = Object.freeze(["type", "subject_token_field_name"]);

/**
 * The SDK's owned header names but authorization: set by node:http or the transport for each request, or framing or
 * governing the connection rather than one request.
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
]);
const OWNED_HEADER_PREFIXES: readonly string[] = Object.freeze(["content-", "proxy-"]);
/** An HTTP field name (RFC 9110 token) in lower case. */
const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
/** Visible ASCII and space: no CR or LF to split a header, no control and nothing node:http would re-encode. */
const HEADER_VALUE = /^[\x20-\x7e]*$/;
const MAX_HEADER_VALUE_BYTES = 1024;

export const GOOGLE_EXTERNAL_ACCOUNT_SENTENCES = Object.freeze({
  serverWrittenOnly:
    "An external-account credential is accepted only on a connection the server wrote (a seed file not read in literal mode, a governed connection or a discovered one), never on one typed in the browser or read from a seed file in literal mode",
  serverFile:
    "An external-account credential is accepted only as a connection's own credential, never as the server's credentials file",
  unreadField: (field: string) =>
    `The external-account credential carries ${field}, which Studio does not read: remove it, because a field that is not read is refused, not ignored`,
  workforce:
    "The external-account credential names a workforce pool: only a workload identity pool provider is supported",
  audience:
    "The external-account credential's audience must be //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>",
  subjectTokenType:
    "The external-account credential's subject_token_type must be urn:ietf:params:oauth:token-type:jwt or urn:ietf:params:oauth:token-type:id_token",
  tokenUrl: `The external-account credential's token_url must be ${GOOGLE_STS_URL}`,
  universe: `The external-account credential's universe_domain must be ${UNIVERSE} when present`,
  tokenInfoUrl: `The external-account credential's token_info_url must be ${INTROSPECTION_URL} when present`,
  sourceUrlOnly:
    "The external-account credential must read its subject token from credential_source.url: file, executable and cloud metadata sources are not supported",
  sourceUrl:
    "The external-account credential's credential_source.url must be an http or https URL of at most 2048 characters, with no user, password or fragment",
  sourceUrlPlaintext:
    "The external-account credential's credential_source.url must use https unless its host is this machine, because the subject token is a credential",
  headersShape:
    "The external-account credential's credential_source.headers must be a record of header names and single-line values of at most 1024 bytes",
  headerOwned: (name: string) =>
    `The external-account credential's credential_source.headers sets ${name}, which frames the request or governs the connection, so only the transport sets it`,
  headerRepeated: (name: string) =>
    `The external-account credential's credential_source.headers names ${name} more than once, in different letter cases`,
  format:
    'The external-account credential\'s credential_source.format must be {"type":"text"}, or {"type":"json","subject_token_field_name":"<field>"}',
});

const S = GOOGLE_EXTERNAL_ACCOUNT_SENTENCES;

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addSubnet("::1", 128, "ipv6");

/**
 * Whether a host is this machine: an address in the loopback networks, bare or IPv4-mapped, or the exact name
 * `localhost` in any case, and nothing else. Brackets around an IPv6 literal are stripped first.
 */
export function isLoopbackHost(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (address.toLowerCase() === "localhost") return true;
  const family = isIP(address);
  if (family === 4) return loopback.check(address, "ipv4");
  if (family !== 6) return false;
  const groups = expandIPv6(address).split(":");
  const mapped = groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff";
  if (!mapped) return loopback.check(address, "ipv6");
  const [high, low] = [groups[6] as string, groups[7] as string];
  const octets = [high.slice(0, 2), high.slice(2), low.slice(0, 2), low.slice(2)];
  return loopback.check(octets.map((octet) => Number.parseInt(octet, 16)).join("."), "ipv4");
}

function isOwnedHeader(name: string): boolean {
  return OWNED_HEADERS.includes(name) || OWNED_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function isHeaderValue(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_HEADER_VALUE_BYTES && HEADER_VALUE.test(value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The first key of `record` that is not in `known`, worded for a refusal; undefined when every key is known. */
function unreadField(record: Readonly<Record<string, unknown>>, known: readonly string[]): string | undefined {
  const unread = Object.keys(record).find((key) => !known.includes(key));
  if (unread === undefined) return undefined;
  return FIELD_NAME.test(unread) ? unread : "a field";
}

function subjectUrl(value: unknown): Pick<GoogleSubjectSource, "url" | "origin"> {
  const invalid = () => new DatabaseConfigError(S.sourceUrl);
  if (typeof value !== "string" || value.length > MAX_URL_CHARACTERS) throw invalid();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalid();
  }
  const scheme = parsed.protocol === "https:" ? "https" : parsed.protocol === "http:" ? "http" : null;
  if (scheme === null || parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") throw invalid();
  const port = parsed.port === "" ? (scheme === "https" ? 443 : 80) : parsed.port;
  const origin = httpOrigin(scheme, parsed.hostname, port, invalid);
  if (scheme === "http" && !isLoopbackHost(origin.host)) throw new DatabaseConfigError(S.sourceUrlPlaintext);
  return { url: `${endpointUrl(origin, parsed.pathname, invalid)}${parsed.search}`, origin };
}

function subjectHeaders(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value)) throw new DatabaseConfigError(S.headersShape);
  const headers: Record<string, string> = {};
  for (const [written, text] of Object.entries(value)) {
    const name = written.toLowerCase();
    if (written.length > MAX_FIELD_NAME_CHARACTERS || !HEADER_NAME.test(name) || !isHeaderValue(text)) {
      throw new DatabaseConfigError(S.headersShape);
    }
    if (isOwnedHeader(name)) throw new DatabaseConfigError(S.headerOwned(name));
    if (Object.hasOwn(headers, name)) throw new DatabaseConfigError(S.headerRepeated(name));
    headers[name] = text;
  }
  return Object.freeze(headers);
}

function subjectFormat(value: unknown): GoogleSubjectFormat {
  if (value === undefined) return { type: "text" };
  const invalid = new DatabaseConfigError(S.format);
  if (!isRecord(value) || unreadField(value, FORMAT_FIELDS) !== undefined) throw invalid;
  // Own members only: an inherited name is not the config's.
  const own = (name: string): unknown => (Object.hasOwn(value, name) ? value[name] : undefined);
  const field = own("subject_token_field_name");
  const type = own("type");
  if (type === "text" && field === undefined) return { type: "text" };
  if (type === "json" && typeof field === "string" && field !== "" && field.length <= MAX_FIELD_NAME_CHARACTERS) {
    return { type: "json", field };
  }
  throw invalid;
}

function subjectSource(value: unknown): GoogleSubjectSource {
  if (!isRecord(value) || value.url === undefined || unreadField(value, SOURCE_FIELDS) !== undefined) {
    throw new DatabaseConfigError(S.sourceUrlOnly);
  }
  return { ...subjectUrl(value.url), headers: subjectHeaders(value.headers), format: subjectFormat(value.format) };
}

/**
 * The credential a JSON of type external_account describes, or a DatabaseConfigError. The caller has read the type,
 * admitted the kind and checked the connection is server-written; this reads every other field and makes no request.
 */
export function parseExternalAccount(json: Readonly<Record<string, unknown>>): GoogleExternalAccount {
  const unread = unreadField(json, TOP_FIELDS);
  if (unread !== undefined) throw new DatabaseConfigError(S.unreadField(unread));
  const { audience, subject_token_type: subjectTokenType } = json;
  if (typeof audience === "string" && audience.includes(WORKFORCE)) throw new DatabaseConfigError(S.workforce);
  if (typeof audience !== "string" || !AUDIENCE.test(audience)) throw new DatabaseConfigError(S.audience);
  if (typeof subjectTokenType !== "string" || !SUBJECT_TOKEN_TYPES.includes(subjectTokenType)) {
    throw new DatabaseConfigError(S.subjectTokenType);
  }
  if (json.token_url !== GOOGLE_STS_URL) throw new DatabaseConfigError(S.tokenUrl);
  if (json.universe_domain !== undefined && json.universe_domain !== UNIVERSE) {
    throw new DatabaseConfigError(S.universe);
  }
  if (json.token_info_url !== undefined && json.token_info_url !== INTROSPECTION_URL) {
    throw new DatabaseConfigError(S.tokenInfoUrl);
  }
  return { type: "external_account", audience, subjectTokenType, source: subjectSource(json.credential_source) };
}
