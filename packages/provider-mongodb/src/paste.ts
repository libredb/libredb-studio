/**
 * MongoDB's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it on
 * its server with a pasted text its manifest's claims claim, `mongodb://` or `mongodb+srv://`, trimmed and with its
 * scheme lower-cased, and it answers the connection fields it read.
 *
 * It ports Studio's legacy reader of MongoDB's pastes (`MONGODB_PASTE_READER` in
 * src/lib/db/providers/document/mongodb/connection-string.ts at 99045ca7a): the connection string is kept whole, since
 * the dialog connects with it rather than with fields re-assembled from it; the database, the credentials and, for
 * `mongodb://`, the first host and its port are read beside it; the URI's TLS options are mapped onto the form's TLS
 * mode; and a string whose credentials hold more than one unescaped `@` is not split. What the legacy dialog said
 * about the last two through members of its own (`credentialsAmbiguous`, `tlsFileParam`, `unmappedTLSParam`) is said
 * here as the reading's cautions, the first one the legacy dialog showed, in its words, with no value of the text
 * quoted.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";

/** A TLS mode of the connection form, the modes MongoDB's manifest lists. */
type TlsMode = "disable" | "require" | "verify-system" | "verify-ca" | "verify-full";

/** A query parameter as written, keyed elsewhere by its lower-cased name. */
interface Param {
  readonly name: string;
  readonly value: string;
}

/** What the URI's TLS options say: a mode, a parameter whose value maps onto none, or nothing. */
type TlsReading = { readonly mode: TlsMode } | { readonly unmapped: string } | null;

/** The caution of a string whose credentials hold more than one unescaped `@`, the legacy dialog's sentence. */
export const AMBIGUOUS_CREDENTIALS_CAUTION =
  'Username and password could not be read: the credentials hold more than one unescaped "@", so where the host starts is ambiguous. Percent-encode it (%40) in the Connection URI field, or switch to Host / Port and fill in the fields directly.';

/**
 * The caution of a TLS parameter that names a file path (`tlsCAFile`, given out by AWS DocumentDB's console), which
 * the driver reads on the server process rather than on the machine the string was pasted on (#842).
 */
export function tlsFileCaution(name: string): string {
  return `The ${name} parameter is a file path, which the server reads when it connects, not this browser. The other fields were filled in. Unless that file is on the server, open SSL / TLS and paste the certificate's contents into the CA field: it is used instead of the file.`;
}

/** The caution of a TLS parameter whose value maps onto no mode of the form, which keeps the mode it had. */
export function tlsNotAppliedCaution(name: string): string {
  return `TLS setting not applied: the value of ${name} has no equivalent among disable, require, verify-system, verify-ca and verify-full. The other fields were filled in, but SSL Mode keeps the mode it had: open SSL / TLS and choose one before connecting.`;
}

/** The URI's query parameters by lower-cased name, the later of two of one name kept, each as written. */
function queryParams(uri: string): ReadonlyMap<string, Param> {
  const params = new Map<string, Param>();
  const queryStart = uri.indexOf("?");
  if (queryStart < 0) return params;
  for (const [name, value] of new URLSearchParams(uri.slice(queryStart + 1))) {
    params.set(name.toLowerCase(), { name, value });
  }
  return params;
}

/**
 * The boolean TLS spellings (`tls`, and the driver's deprecated `ssl` alias) onto the mode the driver applies: `true`
 * is TLS with chain verification, which `verify-system` names, and `false` plaintext; any other value maps onto none.
 */
function booleanTls(param: Param): TlsReading {
  const flag = param.value.toLowerCase();
  if (flag === "true" || flag === "1") return { mode: "verify-system" };
  if (flag === "false" || flag === "0") return { mode: "disable" };
  return { unmapped: param.name };
}

/**
 * The URI's TLS, read for both schemes. `tls=true` (or `ssl=`) goes through the boolean rule, and `mongodb+srv://`
 * with no TLS parameter carries the verifying mode, since the driver turns TLS on, with verification, for every SRV
 * connection. `tlsInsecure` or `tlsAllowInvalidCertificates` set true pulls an encrypted mode back to `require`: both
 * turn certificate verification off while leaving TLS on, which is what `require` means, and Studio's options object,
 * which the driver prefers over the URI, would otherwise break a string that connects today. `tlsCAFile` pins the
 * chain to a CA the URI names rather than the system store, which is `verify-ca`, the mode that shows the CA box the
 * caution points at. `tlsAllowInvalidHostnames` relaxes only the name check, which the options object never sets, so
 * it changes no mode.
 */
function mongoTls(uri: string, params: ReadonlyMap<string, Param>): TlsReading {
  const flag = params.get("tls") ?? params.get("ssl");
  const stated: TlsReading = flag
    ? booleanTls(flag)
    : uri.startsWith("mongodb+srv://")
      ? { mode: "verify-system" }
      : null;
  if (stated === null || !("mode" in stated) || stated.mode === "disable") return stated;
  const relax = params.get("tlsinsecure") ?? params.get("tlsallowinvalidcertificates");
  if (relax !== undefined && relax.value.toLowerCase() === "true") return { mode: "require" };
  return params.has("tlscafile") ? { mode: "verify-ca" } : stated;
}

/** `value` percent-decoded, or null where it holds a broken escape, which the reader then reads no further past. */
function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

/**
 * The database, the credentials and, for `mongodb://`, the first host with its port, written into `fields` in that
 * order. The legacy reader decoded each as it went and stopped at the first broken escape, keeping what it had read
 * before it, and so does this one: a field it could not read is left to the kept connection string.
 */
function readComponents(uri: string, fields: Record<string, string>): void {
  const isSrv = uri.startsWith("mongodb+srv://");
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, "");
  const atIndex = withoutScheme.indexOf("@");
  const afterAuth = atIndex >= 0 ? withoutScheme.slice(atIndex + 1) : withoutScheme;
  const slashIndex = afterAuth.indexOf("/");
  if (slashIndex >= 0) {
    const name = afterAuth.slice(slashIndex + 1).split("?")[0] ?? "";
    if (name) {
      const database = decoded(name);
      if (database === null) return;
      fields.database = database;
    }
  }
  if (atIndex >= 0) {
    const authPart = withoutScheme.slice(0, atIndex);
    const colonIndex = authPart.indexOf(":");
    const user = decoded(colonIndex >= 0 ? authPart.slice(0, colonIndex) : authPart);
    if (user === null) return;
    fields.user = user;
    if (colonIndex >= 0) {
      const password = decoded(authPart.slice(colonIndex + 1));
      if (password === null) return;
      fields.password = password;
    }
  }
  // A replica set names several hosts; the first fills Host. An SRV string names a DNS name, not a host and port.
  if (!isSrv && slashIndex >= 0) {
    const firstHost = afterAuth.slice(0, slashIndex).split(",")[0] ?? "";
    const [host, port] = firstHost.split(":");
    if (host) fields.host = host;
    if (port) fields.port = port;
  }
}

/**
 * MongoDB's paste reader, of `mongodb://` and `mongodb+srv://`: every pasted text it is handed it reads, keeping the
 * connection string whole.
 *
 * The authority (credentials and host) ends at the first `/` or `?`, where the driver's grammar ends it, so an `@` in
 * an option value is not counted. More than one literal `@` in it is an unescaped reserved character in the
 * credentials (`p@ss:w#rd@host`), whose split between credentials and host is ambiguous, so the reader fills only the
 * connection string and its TLS mode and says why; the driver refuses the same string as it stands. Percent-encoded
 * credentials (`p%40ss`) hold one literal `@` and are read.
 */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading => {
  const params = queryParams(text);
  const tls = mongoTls(text, params);
  const fields: Record<string, string> = { connectionString: text };
  if (tls !== null && "mode" in tls) fields.sslMode = tls.mode;

  const withoutScheme = text.replace(/^mongodb(\+srv)?:\/\//, "");
  const authorityEnd = withoutScheme.search(/[/?]/);
  const authority = authorityEnd >= 0 ? withoutScheme.slice(0, authorityEnd) : withoutScheme;
  if ((authority.match(/@/g) ?? []).length > 1) {
    return { outcome: "read", fields, notices: [], cautions: [AMBIGUOUS_CREDENTIALS_CAUTION] };
  }

  readComponents(text, fields);
  const fileParam = params.get("tlscafile");
  const cautions =
    fileParam !== undefined
      ? [tlsFileCaution(fileParam.name)]
      : tls !== null && "unmapped" in tls
        ? [tlsNotAppliedCaution(tls.unmapped)]
        : [];
  return { outcome: "read", fields, notices: [], cautions };
};
