/**
 * Google OAuth2 access tokens with no Google SDK: node:crypto signs the service-account assertion, the token endpoint
 * is one form POST to the fixed token URL, a refresh grant carries no scope, and the metadata server hands out the
 * workload's token. The scope, the response cap, the clock, the deadline, the transport factory, the lookup source
 * and the failure factory come in as GoogleTokenSourceDeps; the lane options are built here, never by the caller.
 *
 * Every request to a credential endpoint goes on a lane of its own built in one place (`laneOptions`), so no caller
 * can loosen it: one socket, TLS checked against the origin's host when https, a 101 answer refused, and every socket
 * dialled through the lookup its lane is given: the token lane through the deps' `lookup`, the call's socket egress
 * service, which refuses a link-local or metadata address, and the metadata lane through the deps' `metadataLookup`,
 * the open's metadata egress service, which Studio hands only to an operator-seeded connection whose operator set
 * FIRESTORE_SERVER_CREDENTIALS=true and which answers only the one metadata host the manifest declares. Where the open
 * holds none, the metadata step is refused by name before any lane is built; a refusal of either service is the
 * lane's answer, never bypassed.
 *
 * One cached token per source, held by the shared refreshing value (./refresh.ts): refreshed 60 seconds before it
 * expires; concurrent callers share one refresh, which runs on its own 30-second deadline so no caller's abort fails
 * the others; a failed refresh caches nothing. An answer without a usable expires_in lives Google's documented one
 * hour. No error carries a token, an assertion, a key, a key id, a refresh token or a client secret: a reason quoted
 * from the server passes serverText with the forms of the credential's secrets before it is cut to 300 characters.
 *
 * A copy of Studio's shared Google token source and its auth lanes (src/lib/db/auth/google/token-source.ts and
 * src/lib/db/auth/lanes.ts at e2f35740b) over the SDK's text transport, the assertion signed with node:crypto in place
 * of jose, since a package declares no module Studio's core imports.
 */
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import {
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type LookupSource,
  type TextResponse,
  type TextTransport,
  type TextTransportOptions,
  type TransportFailures,
} from "@libredb/provider-sdk/net";
import { AuthenticationError } from "../kinds";
import { secretForms, serverText } from "../server-text";
import {
  type GoogleCredentials,
  type GoogleCredentialsOf,
  googleCredentialSecrets,
  parseMetadataHost,
} from "./credentials";
import { createRefreshingValue, type Expiring, type RefreshRun } from "./refresh";

/** The only token URL; a credential's own `token_uri` is never read. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Which credential endpoint a transport serves: Google's token endpoint or the metadata server. */
export type GoogleAuthLane = "token" | "metadata";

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
  /** createTextTransport in production; called at most once per lane kind, with the options `laneOptions` builds. */
  createTransport(options: TextTransportOptions, lane: GoogleAuthLane): TextTransport;
  /** The source of the lookup every socket of the token lane dials through: the call's socket egress service. */
  readonly lookup: LookupSource;
  /**
   * The source of the lookup every socket of the metadata lane dials through, the open's metadata egress service, or
   * null where the open holds none, and the metadata step is then refused by name.
   */
  readonly metadataLookup: LookupSource | null;
  /** The caller's failure factory, which builds every refusal and failure of the lanes and of the refresh. */
  readonly failures: TransportFailures;
}

export const GOOGLE_TOKEN_SOURCE_SENTENCES = Object.freeze({
  refused: (reason: string) => `Google token request failed: ${reason}`,
  keyUnreadable:
    "The service-account key's private_key could not be read as an RSA PKCS #8 key, so Studio cannot sign with it",
  keyTooShort:
    "The service-account key's private_key is an RSA key shorter than 2048 bits, which RS256 does not sign with",
  closed: "The Google token source is closed",
  noMetadataEgress:
    "Studio handed this connection no metadata egress service, so the Firestore provider does not dial the metadata server, the last step of the server's own identity; name a credential file with GOOGLE_APPLICATION_CREDENTIALS instead",
});

const S = GOOGLE_TOKEN_SOURCE_SENTENCES;
const REFRESH_EARLY_MS = 60_000;
const ASSERTION_LIFETIME_S = 3600;
/** RS256's least modulus, as RFC 7518 section 3.3 states it and jose enforced it for the legacy provider. */
const RS256_MIN_MODULUS_BITS = 2048;
/** Google's documented lifetime of an access token, used when an answer carries no usable expires_in. */
const DEFAULT_TTL_S = 3600;
const REASON_CHARACTERS = 300;
const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const METADATA_TOKEN_PATH = "/computeMetadata/v1/instance/service-accounts/default/token";

/** The kinds that refresh: every kind but a pasted access token. */
type RefreshingKind = Exclude<GoogleCredentials["type"], "access_token">;

/** What a lane is built from: its origin, the source of the lookup its sockets dial through, and its headers. */
interface LaneSpec {
  readonly origin: HttpOrigin;
  readonly lookup: LookupSource;
  /** Connection headers; none when absent. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** What a strategy reaches: the deps, the refresh, and the one lane of a kind, built on first use. */
interface StrategyContext {
  readonly deps: GoogleTokenSourceDeps;
  readonly run: RefreshRun;
  lane(kind: GoogleAuthLane, spec: () => LaneSpec): TextTransport;
}

type Strategy<K extends RefreshingKind> = (
  credentials: GoogleCredentialsOf<K>,
  context: StrategyContext,
) => Promise<TextResponse>;

/** maxSockets 1; TLS checked against origin.host when https, null when http; the spec's lookup, the deps' failures; refusesUpgrade true. */
function laneOptions(spec: LaneSpec, deps: GoogleTokenSourceDeps): TextTransportOptions {
  return {
    origin: spec.origin,
    tls: spec.origin.scheme === "https" ? { rejectUnauthorized: true, identity: spec.origin.host } : null,
    maxSockets: 1,
    headers: spec.headers ?? {},
    lookup: spec.lookup,
    failures: deps.failures,
    refusesUpgrade: true,
  };
}

function tokenLane(context: StrategyContext): TextTransport {
  const refusal = (message: string) => context.deps.failures.refusal(message);
  return context.lane("token", () => ({
    origin: httpOrigin("https", new URL(GOOGLE_TOKEN_URL).hostname, 443, refusal),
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
 * The service account's key as an RSA key of at least 2048 bits.
 *
 * @throws {AuthenticationError} keyUnreadable when the text is no private key or not an RSA one, keyTooShort when its
 * modulus is shorter than RS256 signs with.
 */
function signingKey(credentials: GoogleCredentialsOf<"service_account">): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: credentials.privateKey, format: "pem" });
  } catch {
    // The runtime's message can quote the key's text.
    throw new AuthenticationError(S.keyUnreadable);
  }
  if (key.asymmetricKeyType !== "rsa") throw new AuthenticationError(S.keyUnreadable);
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < RS256_MIN_MODULUS_BITS) {
    throw new AuthenticationError(S.keyTooShort);
  }
  return key;
}

/** One JWS segment: the JSON text of `value`, base64url-encoded without padding. */
function segment(value: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/**
 * The JWT-bearer grant's form: an RS256 assertion signed with the service account's key, as a compact JWS whose
 * header holds alg, typ and the key id when present, and whose claims hold scope, iss, aud, iat and exp, in that
 * order, which is the text jose's SignJWT wrote for the legacy provider. RSASSA-PKCS1-v1_5 over SHA-256 is
 * node:crypto's `sign("sha256", ...)` with an RSA key.
 */
async function assertionForm(
  credentials: GoogleCredentialsOf<"service_account">,
  deps: GoogleTokenSourceDeps,
): Promise<Record<string, string>> {
  const key = signingKey(credentials);
  const iat = Math.floor(deps.now() / 1000);
  const header = segment({
    alg: "RS256",
    typ: "JWT",
    ...(credentials.privateKeyId === undefined ? {} : { kid: credentials.privateKeyId }),
  });
  const claims = segment({
    scope: deps.scope,
    iss: credentials.clientEmail,
    aud: GOOGLE_TOKEN_URL,
    iat,
    exp: iat + ASSERTION_LIFETIME_S,
  });
  const input = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(input, "utf8"), key).toString("base64url");
  return { grant_type: JWT_BEARER, assertion: `${input}.${signature}` };
}

/** The refresh-token grant's form: no scope, which the user's consent fixed. */
function refreshTokenForm(credentials: GoogleCredentialsOf<"authorized_user">): Record<string, string> {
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
  postGrant(refreshTokenForm(credentials), context);

/**
 * The metadata server: a GET for the scope, on a lane that carries the flavor header the server requires and dials
 * through the open's metadata egress lookup; refused by name where the open holds none, before any lane is built.
 */
const metadataToken: Strategy<"metadata"> = async (credentials, context) => {
  const refusal = (message: string) => context.deps.failures.refusal(message);
  const { metadataLookup } = context.deps;
  if (metadataLookup === null) throw refusal(S.noMetadataEgress);
  const origin = parseMetadataHost(credentials.host);
  const url = endpointUrl(origin, METADATA_TOKEN_PATH, refusal, new URLSearchParams({ scopes: context.deps.scope }));
  const lane = context.lane("metadata", () => ({
    origin,
    lookup: metadataLookup,
    headers: { "metadata-flavor": "Google" },
  }));
  return lane.request({
    method: "GET",
    url,
    signal: context.run.signal,
    maxResponseBytes: context.deps.maxResponseBytes,
  });
};

/** One strategy per refreshing kind: a kind without one does not compile. */
const STRATEGIES: { readonly [K in RefreshingKind]: Strategy<K> } = Object.freeze({
  service_account: jwtBearerGrant,
  authorized_user: refreshTokenGrant,
  metadata: metadataToken,
});

function exchange<K extends RefreshingKind>(
  kind: K,
  credentials: GoogleCredentialsOf<K>,
  context: StrategyContext,
): Promise<TextResponse> {
  return STRATEGIES[kind](credentials, context);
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

  const forms = secretForms(googleCredentialSecrets(credentials));
  const lanes = new Map<GoogleAuthLane, TextTransport>();

  const lane = (kind: GoogleAuthLane, spec: () => LaneSpec): TextTransport => {
    let transport = lanes.get(kind);
    if (transport === undefined) {
      transport = deps.createTransport(laneOptions(spec(), deps), kind);
      lanes.set(kind, transport);
    }
    return transport;
  };

  const refresh = async (run: RefreshRun): Promise<Expiring<string>> => {
    const response = await exchange(credentials.type, credentials, { deps, run, lane });
    const body = tokenBody(response.text);
    const token = body.access_token;
    if (response.status !== 200 || typeof token !== "string" || token === "") {
      throw new AuthenticationError(S.refused(reasonOf(body, response.status, forms)));
    }
    const expiresIn = body.expires_in;
    const ttl =
      typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_TTL_S;
    return { value: token, expiresAt: deps.now() + ttl * 1000 };
  };

  const cached = createRefreshingValue({
    refresh,
    earlyMs: REFRESH_EARLY_MS,
    now: () => deps.now(),
    timeoutSignal: (ms) => deps.timeoutSignal(ms),
    failures: deps.failures,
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
