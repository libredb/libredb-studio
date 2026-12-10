/**
 * Google OAuth2 access tokens with no Google SDK: node:crypto signs the service-account assertion, the token endpoint
 * is one form POST to the fixed token URL, a refresh grant carries no scope, the metadata server hands out the
 * workload's token, and an external account's subject token is read from its URL and exchanged at Google's STS. The scope, the response cap, the clock, the deadline, the transport factory and the call's socket
 * egress lookup every lane dials through come in as GoogleTokenSourceDeps; the lane options come from authLaneOptions,
 * never from the caller.
 *
 * One cached token per source, held by the shared refreshing value (./refresh.ts): refreshed 60 seconds before it
 * expires; concurrent callers share one refresh, which runs on its own 30-second deadline so no caller's abort fails
 * the others; a failed refresh caches nothing. An answer without a usable expires_in lives Google's documented one
 * hour, except an STS answer, which is refused without one. A subject token is read again at every refresh and never
 * kept. No error carries a token, an assertion, a subject token, a key, a key id, a refresh token, a client secret or a
 * subject header's value: a reason quoted from the server passes serverText with the forms of the credential's
 * secrets, and of the subject token an STS answer may echo, before it is cut to 300 characters. Nothing the subject
 * endpoint answers is ever quoted. The subject and STS lanes dial through the call's socket egress service, as the token
 * lane does, and never through the metadata egress (ported from #2288).
 *
 * A copy of Studio's token source (src/lib/db/auth/google/token-source.ts at 99045ca7a), since the package imports
 * nothing of Studio's and bundles no dependency. Studio's signed with jose; this signs the same compact JWS with
 * node:crypto (`signedAssertion`), and admits the keys jose admitted for RS256: a PKCS #8 PEM whose text starts with
 * its label, whose body is base64, and whose key is RSA of at least 2048 bits. jose refused a shorter RSA key only when
 * it signed, with its own TypeError; this refuses it before any request with the key-unreadable sentence. The
 * metadata lane dials through the open's metadata egress service (`OpenContext.metadataEgress`), the one service
 * Studio's host answers the metadata server's link-local address with, and only where the open holds one: it is
 * handed only to an operator-seeded connection whose operator set BIGQUERY_SERVER_CREDENTIALS=true, and answers the
 * one metadata host the manifest declares. Where the open holds none, the metadata step is refused by name before any
 * lane is built. Every other lane dials through the call's socket egress service.
 */
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import {
  endpointUrl,
  httpOrigin,
  type LookupSource,
  type TextResponse,
  type TextTransport,
  type TextTransportOptions,
} from "@libredb/provider-sdk/net";
import { type AuthLaneSpec, authLaneOptions } from "./auth-lanes";
import { AuthenticationError, DatabaseConfigError } from "./errors";
import { GOOGLE_STS_URL, type GoogleSubjectSource } from "./external-account";
import {
  type GoogleCredentials,
  type GoogleCredentialsOf,
  googleCredentialSecrets,
  parseMetadataHost,
} from "./google-credentials";
import { createRefreshingValue, type Expiring, type RefreshRun } from "./refresh";
import { secretForms, serverText } from "./server-text";

/** The only token URL; a credential's own `token_uri` is never read. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/**
 * Which credential endpoint a transport serves: Google's token endpoint, the metadata server, Google's STS, or the
 * URL an external account reads its subject token from.
 */
export type GoogleAuthLane = "token" | "metadata" | "sts" | "subject";

export interface GoogleTokenSource {
  token(signal: AbortSignal): Promise<string>;
  close(): void;
}

export interface GoogleTokenSourceDeps {
  readonly scope: string;
  /** The cap on a token or metadata answer, in bytes. */
  readonly maxResponseBytes: number;
  now(): number;
  timeoutSignal(ms: number): AbortSignal;
  /** createTextTransport in production; called at most once per lane kind, with options from authLaneOptions. */
  createTransport(options: TextTransportOptions, lane: GoogleAuthLane): TextTransport;
  /**
   * The call's socket egress lookup, which every socket of the token lane dials through: built from the call's egress
   * service, so a refusal of the service reaches the caller as the very object.
   */
  readonly lookup: LookupSource;
  /**
   * The open's metadata egress lookup, which every socket of the metadata lane dials through, built from the open's
   * metadata egress service as `lookup` is from its socket egress service; null where the open holds no metadata egress
   * service, and the metadata step is then refused by name.
   */
  readonly metadataLookup: LookupSource | null;
}

export const GOOGLE_TOKEN_SOURCE_SENTENCES = Object.freeze({
  refused: (reason: string) => `Google token request failed: ${reason}`,
  keyUnreadable:
    "The service-account key's private_key could not be read as an RSA PKCS #8 key, so Studio cannot sign with it",
  closed: "The Google token source is closed",
  subjectRefused: (reason: string) => `Subject token request failed: ${reason}`,
  subjectMissing: "the answer holds no subject token",
  stsWithoutExpiry: "Google STS answered with no usable expires_in, so Studio cannot tell when the token ends",
  noMetadataEgress:
    "Studio handed this connection no metadata egress service, so the BigQuery provider does not dial the metadata server, the last step of the server's own identity; name a credential file with GOOGLE_APPLICATION_CREDENTIALS instead",
});

const S = GOOGLE_TOKEN_SOURCE_SENTENCES;
const REFRESH_EARLY_MS = 60_000;
const ASSERTION_LIFETIME_S = 3600;
/** Google's documented lifetime of an access token, used when an answer carries no usable expires_in. */
const DEFAULT_TTL_S = 3600;
const REASON_CHARACTERS = 300;
const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const METADATA_TOKEN_PATH = "/computeMetadata/v1/instance/service-accounts/default/token";
const EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const REQUESTED_TYPE = "urn:ietf:params:oauth:token-type:access_token";
/** A subject token is one unbroken run of visible ASCII: a JWT, or an opaque token of the same alphabet. */
const SUBJECT_TOKEN = /^[\x21-\x7e]{1,16384}$/;
/** The label of a PKCS #8 PEM text's two frame lines. */
const PKCS8_LABEL = "PRIVATE KEY";
/** The line a PKCS #8 PEM text starts with, as jose's importPKCS8 required. */
const PKCS8_BEGIN = `-----BEGIN ${PKCS8_LABEL}-----`;
/** What jose removed from a PKCS #8 PEM before it decoded the body: both frame lines and every whitespace character. */
const PKCS8_FRAME = new RegExp(`-----(?:BEGIN|END) ${PKCS8_LABEL}-----|\\s`, "g");
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** RS256's shortest modulus, as jose required of an RSA key it signed with. */
const MIN_MODULUS_BITS = 2048;

/** The kinds that refresh: every kind but a pasted access token. */
type RefreshingKind = Exclude<GoogleCredentials["type"], "access_token">;

/**
 * What a strategy reaches: the deps, the refresh, the one lane of a kind, built on first use, and withhold, which adds
 * a secret made during this refresh to the forms a quoted reason is checked against.
 */
interface StrategyContext {
  readonly deps: GoogleTokenSourceDeps;
  readonly run: RefreshRun;
  lane(kind: GoogleAuthLane, spec: () => AuthLaneSpec): TextTransport;
  withhold(secret: string): void;
}

type Strategy<K extends RefreshingKind> = (
  credentials: GoogleCredentialsOf<K>,
  context: StrategyContext,
) => Promise<TextResponse>;

/** A refusal of the fixed token origin, which the SDK's host and port rules never raise for it. */
const tokenOriginRefusal = (message: string) => new DatabaseConfigError(message);

function tokenLane(context: StrategyContext): TextTransport {
  return context.lane("token", () => ({
    origin: httpOrigin("https", new URL(GOOGLE_TOKEN_URL).hostname, 443, tokenOriginRefusal),
    lookup: context.deps.lookup,
  }));
}

/** A grant to the token endpoint, once its form is built: close() may have landed while it was. */
function postGrant(form: Record<string, string>, context: StrategyContext): Promise<TextResponse> {
  context.run.throwIfClosed();
  return tokenLane(context).request({
    method: "POST",
    url: GOOGLE_TOKEN_URL,
    form,
    signal: context.run.signal,
    maxResponseBytes: context.deps.maxResponseBytes,
  });
}

/**
 * The service account's key as jose's importPKCS8 read it for RS256, or the key-unreadable refusal: a text that starts
 * with the PKCS #8 label, a base64 body once both labels and every whitespace are removed, a DER key node:crypto reads
 * as PKCS #8, of type RSA, with a modulus of at least 2048 bits. No refusal carries the key or the runtime's message.
 */
function rsaSigningKey(pem: string): KeyObject {
  const unreadable = () => new AuthenticationError(S.keyUnreadable);
  if (!pem.startsWith(PKCS8_BEGIN)) throw unreadable();
  const body = pem.replace(PKCS8_FRAME, "");
  if (!BASE64.test(body)) throw unreadable();
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: Buffer.from(body, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw unreadable();
  }
  const modulus = key.asymmetricKeyDetails?.modulusLength;
  if (key.asymmetricKeyType !== "rsa" || modulus === undefined || modulus < MIN_MODULUS_BITS) throw unreadable();
  return key;
}

/** One base64url segment of a compact JWS: the UTF-8 of the value's JSON. */
function jsonSegment(value: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/**
 * The compact JWS jose's SignJWT wrote for the grant: the protected header (alg RS256, typ JWT, kid when the key has
 * an id), the claims (scope, iss, aud, iat, exp), and the RSASSA-PKCS1-v1_5 SHA-256 signature of the two, each
 * base64url without padding.
 */
function signedAssertion(
  credentials: GoogleCredentialsOf<"service_account">,
  key: KeyObject,
  deps: GoogleTokenSourceDeps,
): string {
  const iat = Math.floor(deps.now() / 1000);
  const header = jsonSegment({
    alg: "RS256",
    typ: "JWT",
    ...(credentials.privateKeyId === undefined ? {} : { kid: credentials.privateKeyId }),
  });
  const claims = jsonSegment({
    scope: deps.scope,
    iss: credentials.clientEmail,
    aud: GOOGLE_TOKEN_URL,
    iat,
    exp: iat + ASSERTION_LIFETIME_S,
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`, "utf8"), key).toString("base64url");
  return `${header}.${claims}.${signature}`;
}

/**
 * The JWT-bearer grant's form: an RS256 assertion signed with the service account's key. Async, as jose's import was,
 * so the grant is posted on a later turn than the one that asked for the token, and a close() made in that turn is read
 * by postGrant's throwIfClosed before any lane is built.
 */
async function assertionForm(
  credentials: GoogleCredentialsOf<"service_account">,
  deps: GoogleTokenSourceDeps,
): Promise<Record<string, string>> {
  const key = rsaSigningKey(credentials.privateKey);
  return { grant_type: JWT_BEARER, assertion: signedAssertion(credentials, key, deps) };
}

/** The refresh-token grant's form: no scope, which the user's consent fixed. */
async function refreshTokenForm(credentials: GoogleCredentialsOf<"authorized_user">): Promise<Record<string, string>> {
  return {
    grant_type: "refresh_token",
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    refresh_token: credentials.refreshToken,
  };
}

const jwtBearerGrant: Strategy<"service_account"> = async (credentials, context) =>
  postGrant(await assertionForm(credentials, context.deps), context);

const refreshTokenGrant: Strategy<"authorized_user"> = async (credentials, context) =>
  postGrant(await refreshTokenForm(credentials), context);

/**
 * The metadata server: a GET for the scope, on a lane that carries the flavor header the server requires and dials
 * through the open's metadata egress lookup; refused by name where the open holds none, before any lane is built.
 */
const metadataToken: Strategy<"metadata"> = async (credentials, context) => {
  const { metadataLookup } = context.deps;
  if (metadataLookup === null) throw new DatabaseConfigError(S.noMetadataEgress);
  const origin = parseMetadataHost(credentials.host);
  const url = endpointUrl(
    origin,
    METADATA_TOKEN_PATH,
    tokenOriginRefusal,
    new URLSearchParams({ scopes: context.deps.scope }),
  );
  const lane = context.lane("metadata", () => ({
    origin,
    headers: { "metadata-flavor": "Google" },
    lookup: metadataLookup,
  }));
  return lane.request({
    method: "GET",
    url,
    signal: context.run.signal,
    maxResponseBytes: context.deps.maxResponseBytes,
  });
};

/**
 * The subject token of an external account: one GET to its URL, on a lane of its own origin carrying its headers and
 * dialling through the call's socket egress lookup. Only a 200 is read, as the whole body or as one string field of a
 * JSON body. A refusal names the status or that the token was missing and never the answer, which may be the token.
 */
async function subjectToken(source: GoogleSubjectSource, context: StrategyContext): Promise<string> {
  const lane = context.lane("subject", () => ({
    origin: source.origin,
    headers: source.headers,
    lookup: context.deps.lookup,
  }));
  const response = await lane.request({
    method: "GET",
    url: source.url,
    signal: context.run.signal,
    maxResponseBytes: context.deps.maxResponseBytes,
  });
  const failed = (reason: string) => new AuthenticationError(S.subjectRefused(reason));
  if (response.status !== 200) throw failed(`HTTP ${response.status}`);
  const token =
    source.format.type === "text" ? response.text.trim() : ownMember(tokenBody(response.text), source.format.field);
  if (typeof token !== "string" || !SUBJECT_TOKEN.test(token)) throw failed(S.subjectMissing);
  return token;
}

/** The token exchange: a fresh subject token, then one form POST to the fixed STS URL for the scope. */
const tokenExchange: Strategy<"external_account"> = async (credentials, context) => {
  const subject = await subjectToken(credentials.source, context);
  context.withhold(subject);
  context.run.throwIfClosed();
  const lane = context.lane("sts", () => ({
    origin: httpOrigin("https", new URL(GOOGLE_STS_URL).hostname, 443, tokenOriginRefusal),
    lookup: context.deps.lookup,
  }));
  return lane.request({
    method: "POST",
    url: GOOGLE_STS_URL,
    form: {
      grant_type: EXCHANGE_GRANT,
      audience: credentials.audience,
      scope: context.deps.scope,
      requested_token_type: REQUESTED_TYPE,
      subject_token_type: credentials.subjectTokenType,
      subject_token: subject,
    },
    signal: context.run.signal,
    maxResponseBytes: context.deps.maxResponseBytes,
  });
};

/** One strategy per refreshing kind: a kind without one does not compile. */
const STRATEGIES: { readonly [K in RefreshingKind]: Strategy<K> } = Object.freeze({
  service_account: jwtBearerGrant,
  authorized_user: refreshTokenGrant,
  external_account: tokenExchange,
  metadata: metadataToken,
});

function exchange<K extends RefreshingKind>(
  kind: K,
  credentials: GoogleCredentialsOf<K>,
  context: StrategyContext,
): Promise<TextResponse> {
  return STRATEGIES[kind](credentials, context);
}

/** The member `name` of a JSON object when it is the object's own, never one inherited from Object.prototype. */
function ownMember(body: Readonly<Record<string, unknown>>, name: string): unknown {
  return Object.hasOwn(body, name) ? body[name] : undefined;
}

function tokenBody(text: string): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** error_description, then error, each withheld whole when it holds a form of the credential; else the status. */
function reasonOf(body: Readonly<Record<string, unknown>>, status: number, forms: readonly string[]): string {
  const reason = [body.error_description, body.error].find((value) => typeof value === "string" && value !== "");
  return typeof reason === "string" ? serverText(reason, forms).slice(0, REASON_CHARACTERS) : `HTTP ${status}`;
}

export function createGoogleTokenSource(
  credentials: GoogleCredentials,
  deps: GoogleTokenSourceDeps,
): GoogleTokenSource {
  if (credentials.type === "access_token") {
    const { token } = credentials;
    return { token: async () => token, close() {} };
  }

  const secrets = googleCredentialSecrets(credentials);
  const forms = secretForms(secrets);
  const lanes = new Map<GoogleAuthLane, TextTransport>();

  const lane = (kind: GoogleAuthLane, spec: () => AuthLaneSpec): TextTransport => {
    let transport = lanes.get(kind);
    if (transport === undefined) {
      transport = deps.createTransport(authLaneOptions(spec()), kind);
      lanes.set(kind, transport);
    }
    return transport;
  };

  const refresh = async (run: RefreshRun): Promise<Expiring<string>> => {
    const made: string[] = [];
    const withhold = (secret: string) => void made.push(secret);
    const response = await exchange(credentials.type, credentials, { deps, run, lane, withhold });
    const body = tokenBody(response.text);
    const token = body.access_token;
    if (response.status !== 200 || typeof token !== "string" || token === "") {
      const withheld = made.length === 0 ? forms : secretForms([...secrets, ...made]);
      throw new AuthenticationError(S.refused(reasonOf(body, response.status, withheld)));
    }
    const expiresIn = body.expires_in;
    const usable = typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0;
    // The other kinds have Google's documented hour to fall back on; an exchanged token ends with its subject.
    if (!usable && credentials.type === "external_account") {
      throw new AuthenticationError(S.refused(S.stsWithoutExpiry));
    }
    const ttl = usable ? expiresIn : DEFAULT_TTL_S;
    return { value: token, expiresAt: deps.now() + ttl * 1000 };
  };

  const cached = createRefreshingValue({
    refresh,
    earlyMs: REFRESH_EARLY_MS,
    now: () => deps.now(),
    timeoutSignal: (ms) => deps.timeoutSignal(ms),
    sentences: { closed: S.closed },
  });

  return {
    token: (signal) => cached.get(signal),
    close() {
      cached.close();
      for (const transport of lanes.values()) transport.close();
      lanes.clear();
    },
  };
}
