/**
 * PostgreSQL's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it
 * on its server with a pasted text its manifest's claims claim, `postgres://` or `postgresql://`, trimmed and with its
 * scheme lower-cased, and it answers the connection fields it read.
 *
 * It ports Studio's legacy reader of PostgreSQL's pastes (`POSTGRES_PASTE_READER` and `POSTGRES_URL_TLS` in
 * src/lib/db/providers/sql/postgres-connection-string.ts at 704cd08d5, with the URL and TLS readings it took from
 * src/lib/db/connection-string/shared.ts, `parseGenericURL`, `queryParamsOf`, `mapTLSValue` and `readBooleanTLS`):
 * the host, the port (5432 where none is written), the user, the password and the database, each replaced by libpq's
 * query keyword of the same field (`host`, `port`, `user`, `password`, `dbname`); an authority that is only a userinfo
 * (`postgresql://@/db`), which libpq reads and the URL parser refuses, read as `localhost`; and the TLS its query
 * states through `sslmode`, or the boolean `ssl`. A TLS parameter whose value maps onto no mode of the form is the
 * reading's caution, the sentence the legacy dialog's "TLS setting not applied" banner said, naming the parameter but
 * no value of the text. `sslrootcert`, `sslcert` and `sslkey` are read by nobody: they name files on the machine that
 * wrote the string, while the form holds PEM text and the process that opens the connection is Studio's server.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";

/** A TLS mode of the connection form. */
type TlsMode = "disable" | "require" | "verify-system" | "verify-ca" | "verify-full";

/** A query parameter as written. */
interface Param {
  readonly name: string;
  readonly value: string;
}

/** What the query's TLS parameters say: a mode, the name of a parameter whose value maps onto none, or nothing. */
type TlsReading = { readonly mode: TlsMode } | { readonly unmapped: string } | null;

/** The port a pasted URL that writes none connects to, PostgreSQL's default. */
const DEFAULT_PORT = "5432";

/**
 * libpq's sslmode, minus `prefer` and `allow`, which mean "encrypt if the server offers it", a connection no mode of
 * the form describes (measured on PostgreSQL 18 with no server certificate: `prefer` connects in plaintext, `require`
 * refuses). `verify-system` is the form's own mode, not a libpq one, so a string carrying it maps onto none.
 */
const POSTGRES_SSLMODE: Readonly<Record<string, TlsMode>> = {
  disable: "disable",
  require: "require",
  "verify-ca": "verify-ca",
  "verify-full": "verify-full",
};

/**
 * libpq's connection keywords that fill a field from the query (PostgreSQL's documentation, "Connection Strings": every
 * keyword is accepted in the query part), mapped onto the field each fills; `dbname` fills the database.
 */
const POSTGRES_QUERY_FIELDS: Readonly<Record<string, string>> = {
  host: "host",
  port: "port",
  user: "user",
  password: "password",
  dbname: "database",
};

/** An authority that is only a userinfo (`postgresql://@/db`): valid for libpq, refused by the URL parser. */
const EMPTY_HOST_AUTHORITY = /^(postgres(?:ql)?:\/\/[^/?#]*@)(?=[/?])/;

/** The caution of a TLS parameter whose value maps onto no mode of the form, which keeps the mode it had. */
export function tlsNotAppliedCaution(name: string): string {
  return `TLS setting not applied: the value of ${name} has no equivalent among disable, require, verify-system, verify-ca and verify-full. The other fields were filled in, but SSL Mode keeps the mode it had: open SSL / TLS and choose one before connecting.`;
}

/** `value` percent-decoded, or null where it holds a broken escape. */
function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

/** `value` percent-decoded, or as written where it holds a broken escape. */
const decodedOrWritten = (value: string): string => decoded(value) ?? value;

/**
 * The query's TLS: `sslmode` mapped through libpq's table, before the boolean `ssl` (a string carrying both said the
 * specific thing on purpose), whose `true` is the verifying mode, since pg given `ssl=true` verifies the certificate
 * with Node's default, and `false` plaintext. The parameters are read as the URL parser splits them, by lower-cased
 * name, the later of two kept; a value is looked up by its own property only, so `constructor` maps onto nothing.
 */
function postgresTls(url: URL): TlsReading {
  const params = new Map<string, Param>();
  for (const [name, value] of url.searchParams) params.set(name.toLowerCase(), { name, value });
  const sslmode = params.get("sslmode");
  if (sslmode) {
    const key = sslmode.value.toLowerCase();
    return Object.hasOwn(POSTGRES_SSLMODE, key) ? { mode: POSTGRES_SSLMODE[key] } : { unmapped: sslmode.name };
  }
  const ssl = params.get("ssl");
  if (!ssl) return null;
  const flag = ssl.value.toLowerCase();
  if (flag === "true" || flag === "1") return { mode: "verify-system" };
  if (flag === "false" || flag === "0") return { mode: "disable" };
  return { unmapped: ssl.name };
}

/**
 * The query split as libpq splits it (fe-connect.c, `conninfo_uri_parse_params`): each pair on its first `=`, one
 * percent-decode pass (a `+` is a literal plus, since libpq decodes only `%XX`), a broken escape kept as written, and a
 * later occurrence of a keyword replacing an earlier one.
 */
function libpqQuery(url: URL): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const pair of url.search.slice(1).split("&")) {
    const equals = pair.indexOf("=");
    if (equals === -1) continue;
    values.set(decodedOrWritten(pair.slice(0, equals)), decodedOrWritten(pair.slice(equals + 1)));
  }
  return values;
}

/**
 * PostgreSQL's paste reader, of `postgres://` and `postgresql://`. A text the URL parser rejects once a userinfo-only
 * authority reads as `localhost`, or whose user or password holds a broken escape, is not read (`unclaimed`), as the
 * legacy reader read it as nothing; a database with a broken escape is kept as written, and an empty path is no
 * database.
 */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading => {
  const normalized = text.replace(EMPTY_HOST_AUTHORITY, "$1localhost");
  if (!URL.canParse(normalized)) return { outcome: "unclaimed" };
  const url = new URL(normalized);
  const user = url.username ? decoded(url.username) : undefined;
  const password = url.password ? decoded(url.password) : undefined;
  if (user === null || password === null) return { outcome: "unclaimed" };
  const fields: Record<string, string> = { host: url.hostname || "localhost", port: url.port || DEFAULT_PORT };
  if (user !== undefined) fields.user = user;
  if (password !== undefined) fields.password = password;
  if (url.pathname.length > 1) fields.database = decodedOrWritten(url.pathname.slice(1));
  const tls = postgresTls(url);
  if (tls !== null && "mode" in tls) fields.sslMode = tls.mode;
  const query = libpqQuery(url);
  for (const [keyword, field] of Object.entries(POSTGRES_QUERY_FIELDS)) {
    const value = query.get(keyword);
    if (value !== undefined) fields[field] = value;
  }
  return {
    outcome: "read",
    fields,
    notices: [],
    cautions: tls !== null && "unmapped" in tls ? [tlsNotAppliedCaution(tls.unmapped)] : [],
  };
};
