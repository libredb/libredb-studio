/**
 * Google credentials with no Google SDK, as Firestore takes them: the text a user pastes into the password field, and
 * the server's own identity read in Application Default Credentials order. Policy comes in as GoogleCredentialRules
 * (the quota-project rule and the server-identity gate), and the environment and files through GoogleCredentialIo,
 * the environment being the call's declared reader.
 *
 * Three pasted kinds exist, and Firestore takes all three: a service-account key JSON, an authorized-user JSON and an
 * access token. Every URL a credential JSON carries (token_uri, auth_uri, universe_domain, credential_source and any
 * other) is dropped, so a token request can only go to Google's fixed token endpoint. No refusal repeats a key, a
 * secret, a token or the JSON parser's own message.
 *
 * A copy of Studio's shared Google credentials (src/lib/db/auth/google/credentials.ts at e2f35740b) with Firestore's
 * kinds only, so the accept list and the sentences worded from it are Firestore's three kinds written out, and every
 * refusal is the package's own `DatabaseConfigError`, since the package imports nothing of Studio's.
 */
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, validateHost, validatePort } from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "../kinds";
import { admitServerIdentity, type ServerIdentityGate, type ServerIdentityPolicy } from "./server-identity";

/** The kinds a credential text can be. */
type GooglePastedKind = "service_account" | "authorized_user" | "access_token";

export type GoogleCredentials =
  | {
      readonly type: "service_account";
      readonly clientEmail: string;
      readonly privateKey: string;
      readonly privateKeyId?: string;
    }
  | {
      readonly type: "authorized_user";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly refreshToken: string;
      /** Sent as x-goog-user-project; present only after it passed the rules' project id rule. */
      readonly quotaProjectId?: string;
    }
  /** Pasted as is (gcloud auth print-access-token): about an hour of life and no refresh. */
  | { readonly type: "access_token"; readonly token: string }
  /** GKE Workload Identity or a GCE or Cloud Run service account, through the metadata server at `host[:port]`. */
  | { readonly type: "metadata"; readonly host: string };

/** The member of the given kinds. */
export type GoogleCredentialsOf<K extends GoogleCredentials["type"]> = Extract<GoogleCredentials, { readonly type: K }>;

/** What the ADC chain reads through. */
export interface GoogleCredentialIo {
  /** The call's declared environment (`ctx.env`); every name the chain reads is in GOOGLE_ADC_ENV_NAMES. */
  readonly env: EnvReader;
  /** UTF-8; throws on any failure, with the runtime's errno `code`. */
  readFile(path: string): string;
  homeDir(): string;
  readonly platform: string;
}

/** What the caller decides: its quota-project rule and its server-identity gate. */
export interface GoogleCredentialRules {
  readonly quotaProjectRefusal: (id: string) => string | null;
  readonly serverIdentity: ServerIdentityGate;
}

const CREDENTIALS_FILE_ENV = "GOOGLE_APPLICATION_CREDENTIALS";
const METADATA_HOST_ENV = "GCE_METADATA_HOST";

/** The variables the ADC chain reads, and nothing else; each is one the manifest declares in runtime.env. */
export const GOOGLE_ADC_ENV_NAMES: readonly string[] = Object.freeze([
  CREDENTIALS_FILE_ENV,
  METADATA_HOST_ENV,
  "APPDATA",
  "HOME",
]);

const PEM_BEGIN = "-----BEGIN PRIVATE KEY-----";
const PEM_END = "-----END PRIVATE KEY-----";

/** The refusals that name no kind. */
export const GOOGLE_CREDENTIAL_SENTENCES = Object.freeze({
  serviceAccountFields: "The service-account key JSON needs client_email and private_key as non-empty strings",
  privateKeyShape: `The service-account key's private_key is not a PKCS #8 PEM private key (${PEM_BEGIN})`,
  authorizedUserFields:
    "The authorized-user JSON needs client_id, client_secret and refresh_token as non-empty strings",
  quotaProject: (reason: string) =>
    `The authorized-user JSON's quota_project_id is not a valid project id (${reason}): set one with gcloud auth application-default set-quota-project <project>, or remove the field`,
  namedFileUnreadable: `${CREDENTIALS_FILE_ENV} names a file that cannot be read`,
  wellKnownUnreadable: "The gcloud application default credentials file exists but cannot be read",
  fileNotJson: "The application default credentials file is not a credential JSON",
  metadataHost: `${METADATA_HOST_ENV} must be a host name or address with an optional :port and no scheme`,
});

/** The kinds Firestore takes, in the fixed order every list is worded in. */
const ACCEPTED = "paste a service-account key JSON, an authorized-user JSON or an access token";

/** The refusals that name the kinds Firestore takes. */
export const GOOGLE_KIND_SENTENCES = Object.freeze({
  notACredential: `The credential is neither a service-account key JSON, an authorized-user JSON nor an access token: ${ACCEPTED}`,
  notJson: `The credential starts like JSON but is not valid JSON: ${ACCEPTED}`,
  noType: `The credential JSON has no type: ${ACCEPTED}`,
  unknownType: `The credential JSON's type is not one Studio recognises: ${ACCEPTED}`,
  unsupportedType: (type: string) => `Credentials of type "${type}" are not supported: ${ACCEPTED}`,
});

const S = GOOGLE_CREDENTIAL_SENTENCES;
const K = GOOGLE_KIND_SENTENCES;

/** Google's own token rule: one unbroken run of URL-safe characters, `ya29.` and its relatives. */
const ACCESS_TOKEN = /^[\w.~+/=-]{20,}$/;
const BEARER = /^Bearer\s+/i;
/** A type value safe to quote back: a credential type name, never markup or a long string. */
const TYPE_NAME = /^[a-z][a-z_]{0,63}$/;
const DEFAULT_METADATA_HOST = "metadata.google.internal";
const POSIX_WELL_KNOWN = "/.config/gcloud/application_default_credentials.json";
const WINDOWS_WELL_KNOWN = "\\gcloud\\application_default_credentials.json";
/** The read failures that mean "there is no such file", which sends the chain on to the metadata server. */
const ABSENT: readonly string[] = Object.freeze(["ENOENT", "ENOTDIR"]);
/** `host`, `host:port` or `[ipv6]:port`, no scheme, no path, no user. */
const METADATA_HOST = /^(\[[^\]]+\]|[^:[\]/@?#\s]+)(?::(\d{1,5}))?$/;

const refuse = (sentence: string) => new DatabaseConfigError(sentence);

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function errnoOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

function serviceAccount(json: Readonly<Record<string, unknown>>): GoogleCredentialsOf<"service_account"> {
  const { client_email: clientEmail, private_key: privateKey, private_key_id: privateKeyId } = json;
  if (!nonEmpty(clientEmail) || !nonEmpty(privateKey)) throw refuse(S.serviceAccountFields);
  if (!privateKey.includes(PEM_BEGIN) || !privateKey.includes(PEM_END)) throw refuse(S.privateKeyShape);
  return { type: "service_account", clientEmail, privateKey, ...(nonEmpty(privateKeyId) ? { privateKeyId } : {}) };
}

function authorizedUser(
  json: Readonly<Record<string, unknown>>,
  rules: GoogleCredentialRules,
): GoogleCredentialsOf<"authorized_user"> {
  const {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    quota_project_id: quota,
  } = json;
  if (!nonEmpty(clientId) || !nonEmpty(clientSecret) || !nonEmpty(refreshToken)) {
    throw refuse(S.authorizedUserFields);
  }
  if (quota === undefined) return { type: "authorized_user", clientId, clientSecret, refreshToken };
  if (typeof quota !== "string") throw refuse(S.quotaProject("it is not a string"));
  const reason = rules.quotaProjectRefusal(quota);
  if (reason !== null) throw refuse(S.quotaProject(reason));
  return { type: "authorized_user", clientId, clientSecret, refreshToken, quotaProjectId: quota };
}

/** A text that starts with "{": a service-account key or an authorized user, every other field dropped. */
function parseCredentialJson(text: string, rules: GoogleCredentialRules): GoogleCredentialsOf<GooglePastedKind> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's message can quote the text around the fault, which may be part of the key.
    throw refuse(K.notJson);
  }
  const json = parsed as Readonly<Record<string, unknown>>;
  const type = json.type;
  if (!nonEmpty(type)) throw refuse(K.noType);
  if (type === "service_account") return serviceAccount(json);
  if (type === "authorized_user") return authorizedUser(json, rules);
  throw refuse(TYPE_NAME.test(type) ? K.unsupportedType(type) : K.unknownType);
}

/**
 * The password field: a credential JSON or an access token. Line feeds and carriage returns are removed from a JSON
 * text first, as the browser's password input removes them, so a pretty-printed, CRLF or terminal-wrapped key parses
 * the same whichever way it arrived; a key's own line breaks are `\n` escapes and survive. No server effect.
 *
 * @throws {DatabaseConfigError} When the text is none of the three kinds, or a kind with a field missing or malformed.
 */
export function parseGoogleCredentialText(
  text: string,
  rules: GoogleCredentialRules,
): GoogleCredentialsOf<GooglePastedKind> {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) {
    const token = trimmed.replace(BEARER, "");
    if (!ACCESS_TOKEN.test(token)) throw refuse(K.notACredential);
    return { type: "access_token", token };
  }
  return parseCredentialJson(trimmed.replace(/[\r\n]/g, ""), rules);
}

function parseCredentialFile(text: string, rules: GoogleCredentialRules): GoogleCredentialsOf<GooglePastedKind> {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) throw refuse(S.fileNotJson);
  return parseCredentialJson(trimmed, rules);
}

function wellKnownPath(io: GoogleCredentialIo): string | null {
  if (io.platform === "win32") {
    const appData = io.env.get("APPDATA")?.trim();
    return appData ? `${appData}${WINDOWS_WELL_KNOWN}` : null;
  }
  return `${io.env.get("HOME")?.trim() || io.homeDir()}${POSIX_WELL_KNOWN}`;
}

/**
 * The metadata server's address from GCE_METADATA_HOST or its default, validated; the scheme is always http.
 *
 * @throws {DatabaseConfigError} When the value is not a host name or address with an optional port.
 */
export function parseMetadataHost(value: string): HttpOrigin {
  const match = METADATA_HOST.exec(value);
  if (match === null) throw refuse(S.metadataHost);
  const refusal = () => refuse(S.metadataHost);
  return {
    scheme: "http",
    host: validateHost(match[1], refusal),
    port: match[2] === undefined ? 80 : validatePort(match[2], refusal),
  };
}

/**
 * The server's own identity, in ADC order: the file GOOGLE_APPLICATION_CREDENTIALS names (an unreadable one is an
 * error, never a fallback), gcloud's well-known file, then the metadata server. Only an absent well-known file moves
 * the chain on; one that exists and cannot be read is an error. Not exported: resolveGoogleCredential, which runs the
 * server-identity gate first, is the only way here.
 */
function readServerIdentity(
  io: GoogleCredentialIo,
  rules: GoogleCredentialRules,
): GoogleCredentialsOf<GooglePastedKind | "metadata"> {
  const named = io.env.get(CREDENTIALS_FILE_ENV)?.trim();
  if (named) {
    let text: string;
    try {
      text = io.readFile(named);
    } catch {
      throw refuse(S.namedFileUnreadable);
    }
    return parseCredentialFile(text, rules);
  }
  const wellKnown = wellKnownPath(io);
  if (wellKnown !== null) {
    let text: string | null = null;
    try {
      text = io.readFile(wellKnown);
    } catch (error) {
      if (!ABSENT.includes(errnoOf(error) ?? "")) throw refuse(S.wellKnownUnreadable);
    }
    if (text !== null) return parseCredentialFile(text, rules);
  }
  const host = io.env.get(METADATA_HOST_ENV)?.trim() || DEFAULT_METADATA_HOST;
  parseMetadataHost(host);
  return { type: "metadata", host };
}

/**
 * A non-blank password is parsed; an empty one goes through admitServerIdentity(rules.serverIdentity, policy, io.env),
 * then the ADC chain. The only way to the ADC chain: its reader is module-private. createGoogleTokenSource accepts any
 * credential, so the caller passes it only what this returns and never builds a metadata credential itself.
 *
 * @throws {DatabaseConfigError} When the text is refused, the gate refuses the server identity, or a step of the ADC
 * chain is refused.
 */
export function resolveGoogleCredential(
  password: string | undefined,
  policy: ServerIdentityPolicy,
  rules: GoogleCredentialRules,
  io: GoogleCredentialIo,
): GoogleCredentials {
  const text = password?.trim() ?? "";
  if (text !== "") return parseGoogleCredentialText(text, rules);
  admitServerIdentity(rules.serverIdentity, policy, io.env);
  return readServerIdentity(io, rules);
}

/**
 * The secrets a credential holds, for secretForms: an access token's token; a service account's private key, then its
 * key id when present; an authorized user's client secret, then its refresh token; nothing for the metadata server.
 * An exhaustive switch, so a new kind does not compile without its row.
 */
export function googleCredentialSecrets(credentials: GoogleCredentials): readonly string[] {
  switch (credentials.type) {
    case "access_token":
      return [credentials.token];
    case "service_account":
      return [credentials.privateKey, ...(credentials.privateKeyId === undefined ? [] : [credentials.privateKeyId])];
    case "authorized_user":
      return [credentials.clientSecret, credentials.refreshToken];
    case "metadata":
      return [];
  }
}

/** { "x-goog-user-project": id } for an authorized user with a quota project, else {}. */
export function quotaProjectHeaders(credentials: GoogleCredentials): Readonly<Record<string, string>> {
  return credentials.type === "authorized_user" && credentials.quotaProjectId !== undefined
    ? { "x-goog-user-project": credentials.quotaProjectId }
    : {};
}
