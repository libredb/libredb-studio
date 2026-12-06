/**
 * Snowflake's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it
 * on its server with a pasted text its manifest's claims claim, `jdbc:snowflake://`, `snowflake://` or `https://`,
 * trimmed and with its scheme lower-cased, and it answers the connection fields it read.
 *
 * It ports Studio's legacy reader of Snowflake's pastes (`isSnowflakePaste` and `parseSnowflakeURL` in
 * src/lib/db/providers/sql/snowflake/paste.ts at fd6431523): a JDBC URL's host, a SQLAlchemy URL's host or account
 * identifier, user, database and schema, an account URL's or a Snowsight URL's account, and the query's user,
 * warehouse, database, schema, role, sign-in method, access token and key passphrase, each read through the Account
 * field's own reading (`readSnowflakeAccount`) into the one host Studio connects to. The text itself is never kept: no
 * connection string, and no value but an applied one leaves the reader. An inline key, a path parameter, an account the
 * field refuses or a host outside Snowflake refuses the whole paste, clearing the box, since the text may hold a token
 * or a key. A parameter it does not apply is named in its own spelling, or counted, in the reading's notice, never
 * valued.
 *
 * An `https://` URL whose host is neither a Snowflake host nor Snowsight is not read (`unclaimed`), so Studio offers it
 * to the next reader that claims it, a catch-all's among them. A bare Snowflake host, which the legacy reader also
 * claimed, starts with no prefix a claim can name, so it reaches no reader: it is typed into Account, whose reading
 * takes it.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";
import { isAccountIdentifier, isSnowflakeHost, readSnowflakeAccount, SNOWFLAKE_FIELD_SENTENCES } from "./account-host";

/** The sentences of a Snowflake paste: two refusals, each naming the parameter in this list's own spelling. */
export const SNOWFLAKE_PASTE_SENTENCES = Object.freeze({
  inlineKey: (name: string) =>
    `Studio does not take ${name} from a pasted URL. Paste the key itself into Private key, not inside a URL.`,
  path: (name: string) =>
    `Studio does not take ${name} from a pasted URL. Studio reads no file: paste the key's contents into Private key.`,
  tls: "Studio checks TLS whatever insecureMode or disableOCSPChecks say.",
  foreignHost:
    "This URL names a host outside Snowflake. A jdbc:snowflake:// URL carries the account's host, ending in .snowflakecomputing.com or .snowflakecomputing.cn, and a snowflake:// URL that host or the account identifier, such as myorg-myaccount. Nothing was applied.",
});

const SNOWFLAKE_SCHEMES = ["jdbc:snowflake://", "snowflake://"] as const;
const HTTPS = "https://";
const SNOWSIGHT_HOST = "app.snowflake.com";

/** The connection fields a query parameter is applied to, value percent-decoded once. */
type QueryField = "user" | "warehouse" | "database" | "schema" | "role";

/** Applied to their own fields, value percent-decoded once. */
const SNOWFLAKE_FIELD_PARAMETERS: Readonly<Record<string, QueryField>> = {
  user: "user",
  warehouse: "warehouse",
  db: "database",
  database: "database",
  schema: "schema",
  role: "role",
};
const SNOWFLAKE_PASSPHRASE_PARAMETERS = new Set(["private_key_pwd", "private_key_file_pwd", "private_key_passphrase"]);
const SNOWFLAKE_AUTHENTICATORS: Readonly<Record<string, "keypair" | "pat">> = {
  snowflake_jwt: "keypair",
  programmatic_access_token: "pat",
};
/** An inline key, refused by name; each spelled as the refusal names it. */
const SNOWFLAKE_INLINE_KEYS = ["private_key", "private_key_raw", "privatekey", "private_key_base64"];
/** A parameter naming a file or a directory on the machine, refused by name; each spelled as the refusal names it. */
const SNOWFLAKE_PATH_PARAMETERS = [
  "private_key_file",
  "private_key_path",
  "token_file_path",
  "client_config_file",
  "DIAGNOSTICS_ALLOWLIST_FILE",
  "CRL_RESPONSE_CACHE_DIR",
  "ocsp_response_cache_filename",
  "crl_cache_dir",
];
const SNOWFLAKE_DIAG_PATH = /^connection_diag_.*_path$/;
/** Named as not applied, value never applied; each spelled as the notice names it. */
const SNOWFLAKE_NAMED_PARAMETERS = [
  "password",
  "passcode",
  "oauthClientSecret",
  "oauth_client_secret",
  "proxyPassword",
  "insecureMode",
  "disableOCSPChecks",
];
const SNOWFLAKE_TLS_PARAMETERS = new Set(["insecureMode", "disableOCSPChecks"]);

/** `value` percent-decoded, or as written where it holds a broken escape (a URIError, the one decoding failure). */
function decodedOrAsWritten(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return value;
    throw error;
  }
}

/** The Snowflake scheme `text` starts with, in any case (`JDBC:SNOWFLAKE://` too, SF-024), or undefined. */
function snowflakeScheme(text: string): (typeof SNOWFLAKE_SCHEMES)[number] | undefined {
  const lower = text.toLowerCase();
  return SNOWFLAKE_SCHEMES.find((scheme) => lower.startsWith(scheme));
}

/** Whether an `https://` text names a Snowflake host or Snowsight, lower-cased; false when it is no URL. */
function isSnowflakeHttps(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const host = new URL(text).hostname.toLowerCase();
  return host === SNOWSIGHT_HOST || isSnowflakeHost(host);
}

/** The list entry `name` (lower-cased) matches, in the list's own spelling, or undefined. */
function listed(list: readonly string[], name: string): string | undefined {
  return list.find((entry) => entry.toLowerCase() === name);
}

/** The refusal of a parameter that is refused by name, or undefined. */
function snowflakeParameterRefusal(name: string): string | undefined {
  const inline = listed(SNOWFLAKE_INLINE_KEYS, name);
  if (inline !== undefined) return SNOWFLAKE_PASTE_SENTENCES.inlineKey(inline);
  const path = listed(SNOWFLAKE_PATH_PARAMETERS, name);
  if (path !== undefined) return SNOWFLAKE_PASTE_SENTENCES.path(path);
  if (SNOWFLAKE_DIAG_PATH.test(name)) return SNOWFLAKE_PASTE_SENTENCES.path("connection_diag_*_path");
  return undefined;
}

/** `Not applied: <names>, and <k> other parameters.`, with the TLS sentence when a TLS name is among them. */
function snowflakeNotice(names: readonly string[], others: number): string | undefined {
  if (names.length === 0 && others === 0) return undefined;
  const counted = `${others} other parameter${others === 1 ? "" : "s"}`;
  let text: string;
  if (names.length === 0) text = `Not applied: ${counted}.`;
  else text = `Not applied: ${names.join(", ")}${others > 0 ? `, and ${counted}` : ""}.`;
  return names.some((name) => SNOWFLAKE_TLS_PARAMETERS.has(name)) ? `${text} ${SNOWFLAKE_PASTE_SENTENCES.tls}` : text;
}

/** The address, userinfo and query of a Snowflake paste, split by hand so no URL parser reinterprets the account. */
interface SnowflakePasteParts {
  readonly scheme: (typeof SNOWFLAKE_SCHEMES)[number] | undefined;
  readonly account: string;
  readonly user?: string;
  readonly hasPassword: boolean;
  readonly segments: readonly string[];
  readonly query: string;
}

function splitSnowflakePaste(text: string): SnowflakePasteParts {
  const scheme = snowflakeScheme(text);
  const rest = text.slice(scheme === undefined ? HTTPS.length : scheme.length).split("#")[0] ?? "";
  const queryAt = rest.indexOf("?");
  const address = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const query = queryAt === -1 ? "" : rest.slice(queryAt + 1);
  const slash = address.indexOf("/");
  const authority = slash === -1 ? address : address.slice(0, slash);
  const segments = (slash === -1 ? "" : address.slice(slash + 1))
    .split("/")
    .filter((segment) => segment !== "")
    .map(decodedOrAsWritten);
  const at = authority.lastIndexOf("@");
  const userinfo = at === -1 ? undefined : authority.slice(0, at);
  const host = (at === -1 ? authority : authority.slice(at + 1)).replace(/:443$/, "");
  const colon = userinfo?.indexOf(":") ?? -1;
  const user =
    userinfo === undefined ? undefined : decodedOrAsWritten(colon === -1 ? userinfo : userinfo.slice(0, colon));
  const hasPassword = colon !== -1;
  if (scheme === undefined) {
    // An https:// account URL is read by the Account field's own reader; a Snowsight URL carries the account in its
    // first two segments, and every other segment of either is the page's own.
    const snowsight = host.toLowerCase() === SNOWSIGHT_HOST;
    return {
      scheme,
      account: snowsight ? `${HTTPS}${host}/${segments.slice(0, 2).join("/")}` : `${HTTPS}${host}`,
      user,
      hasPassword,
      segments: [],
      query,
    };
  }
  return { scheme, account: decodedOrAsWritten(host), user, hasPassword, segments, query };
}

/** A refusal of the whole paste, clearing the box, since the text may hold a token or a key. */
function refused(sentence: string): PasteReading {
  return { outcome: "refused", sentence, discardPaste: true };
}

/**
 * A Snowflake paste decomposed into the form's fields. A refused account, an inline key or a path parameter refuses
 * the whole paste.
 */
function readSnowflakePaste(text: string): PasteReading {
  const parts = splitSnowflakePaste(text);
  const reading = readSnowflakeAccount(parts.account);
  if (!reading.ok) return refused(reading.refusal);
  // Snowflake serves its API on 443 only, so an account URL naming another port is refused as the Account field does.
  if (reading.url !== null && reading.url.port !== "") return refused(SNOWFLAKE_FIELD_SENTENCES.accountFormat);
  // A JDBC URL carries the whole host, so one outside Snowflake's domains is refused, never read as a locator and a
  // region under it; a snowflake:// URL may carry the host or the bare account identifier.
  const foreign =
    parts.scheme === "jdbc:snowflake://"
      ? !isSnowflakeHost(parts.account)
      : parts.scheme === "snowflake://" && !isSnowflakeHost(parts.account) && !isAccountIdentifier(parts.account);
  if (foreign) return refused(SNOWFLAKE_PASTE_SENTENCES.foreignHost);

  const applied: Partial<Record<QueryField, string>> = {};
  if (parts.user) applied.user = parts.user;
  if (parts.segments[0]) applied.database = parts.segments[0];
  if (parts.segments[1]) applied.schema = parts.segments[1];
  const named: string[] = parts.hasPassword ? ["the password in the URL"] : [];
  let others = 0;
  let authMethod: "keypair" | "pat" | undefined;
  let token: string | undefined;
  let privateKeyPassphrase: string | undefined;

  for (const piece of parts.query.split("&")) {
    if (piece === "") continue;
    const equals = piece.indexOf("=");
    const name = decodedOrAsWritten(equals === -1 ? piece : piece.slice(0, equals)).toLowerCase();
    const value = equals === -1 ? "" : decodedOrAsWritten(piece.slice(equals + 1));
    const refusal = snowflakeParameterRefusal(name);
    if (refusal !== undefined) return refused(refusal);
    if (Object.hasOwn(SNOWFLAKE_FIELD_PARAMETERS, name)) {
      const field = SNOWFLAKE_FIELD_PARAMETERS[name] as QueryField;
      if (value !== "") applied[field] = value;
    } else if (SNOWFLAKE_PASSPHRASE_PARAMETERS.has(name)) {
      if (value !== "") privateKeyPassphrase = value;
    } else if (name === "token") {
      if (value !== "") token = value;
    } else if (name === "authenticator") {
      const method = value.toLowerCase();
      if (Object.hasOwn(SNOWFLAKE_AUTHENTICATORS, method)) authMethod = SNOWFLAKE_AUTHENTICATORS[method];
      else if (!named.includes("authenticator")) named.push("authenticator");
    } else {
      const spelled = listed(SNOWFLAKE_NAMED_PARAMETERS, name);
      if (spelled === undefined) others++;
      else if (!named.includes(spelled)) named.push(spelled);
    }
  }

  if (token !== undefined && authMethod === undefined) authMethod = "pat";
  const notice = snowflakeNotice(named, others);
  return {
    outcome: "read",
    fields: {
      ...(authMethod !== undefined ? { authMethod } : {}),
      host: reading.host,
      ...applied,
      ...(token !== undefined ? { password: token } : {}),
      ...(privateKeyPassphrase !== undefined ? { privateKeyPassphrase } : {}),
    },
    notices: notice === undefined ? [] : [notice],
    cautions: [],
  };
}

/**
 * Snowflake's paste reader, of `jdbc:snowflake://`, `snowflake://` and a Snowflake or Snowsight `https://` URL; any
 * other `https://` text is `unclaimed`.
 */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading => {
  if (snowflakeScheme(text) === undefined && !isSnowflakeHttps(text)) return { outcome: "unclaimed" };
  return readSnowflakePaste(text);
};
