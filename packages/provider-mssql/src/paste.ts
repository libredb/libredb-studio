/**
 * SQL Server's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it
 * on its server with a pasted text its manifest's claims claim, `mssql://`, `sqlserver://` or the ADO.NET keyword form
 * `Server=...;`, trimmed and with a URL's scheme lower-cased, and it answers the connection fields it read.
 *
 * It ports Studio's legacy reader of SQL Server's pastes (`MSSQL_PASTE_READER` and `MSSQL_URL_TLS` in
 * src/lib/db/providers/sql/mssql-connection-string.ts at 99045ca7a, with `parseGenericURL` and `readADONetTLS` from
 * src/lib/db/connection-string/shared.ts): a URL's host, port (1433 where none is written), user, password and
 * database; an ADO.NET string's `Server` (or `Data Source`) with its `,port`, `Database` (or `Initial Catalog`),
 * `User Id` (or `UID`) and `Password` (or `PWD`); and, for both, the `Encrypt` and `TrustServerCertificate` pair read
 * onto the TLS mode. What the legacy dialog said through its own members (`unsupportedServerProtocol`,
 * `unmappedTLSParam`) is the reading's caution, in its words, naming the keyword but no value of the text.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";

/** A TLS mode of the connection form. */
type TlsMode = "disable" | "require" | "verify-full";

/** What the Encrypt pair says: a mode, the keyword whose value maps onto none, or nothing. */
type TlsReading = { readonly mode: TlsMode } | { readonly unmapped: string } | null;

/** The port a pasted text that writes none connects to, SQL Server's default. */
const DEFAULT_PORT = "1433";

/** The ADO.NET keyword form, whose `Server` keyword is matched case-insensitively, as the manifest's claims match it. */
const ADO_NET = /^Server\s*=/i;

/** The caution of a TLS keyword whose value maps onto no mode of the form, which keeps the mode it had. */
export function tlsNotAppliedCaution(name: string): string {
  return `TLS setting not applied: the value of ${name} has no equivalent among disable, require, verify-system, verify-ca and verify-full. The other fields were filled in, but SSL Mode keeps the mode it had: open SSL / TLS and choose one before connecting.`;
}

/**
 * The caution of a `Server` written with a protocol prefix the driver cannot use (`np:` named pipes, `lpc:` shared
 * memory): tedious reaches SQL Server over TCP only, so the server is not written into Host, which keeps its host.
 */
export function serverProtocolCaution(protocol: "np" | "lpc"): string {
  return `Server not applied: "${protocol}:" is a SQL Server protocol this connection cannot use, because it connects over TCP only. The other fields were filled in. Enter the server's host name and TCP port in Host / Port.`;
}

/**
 * The ADO.NET `Encrypt` and `TrustServerCertificate` pair, read by lower-cased keyword: `False` or `No` is plaintext,
 * `Strict` verifies the chain and the name, `True` or `Yes` verifies both unless `TrustServerCertificate` is `True` or
 * `Yes`, which is `require`. An absent `Encrypt` says nothing, since the two .NET drivers default it differently; any
 * other value maps onto no mode.
 */
function encryptPair(get: (keyword: string) => string | undefined): TlsReading {
  const encrypt = get("encrypt");
  if (encrypt === undefined) return null;
  const value = encrypt.toLowerCase();
  if (value === "false" || value === "no") return { mode: "disable" };
  if (value === "strict") return { mode: "verify-full" };
  if (value !== "true" && value !== "yes") return { unmapped: "Encrypt" };
  const trust = get("trustservercertificate");
  if (trust === undefined) return { mode: "verify-full" };
  const trusted = trust.toLowerCase();
  if (trusted === "true" || trusted === "yes") return { mode: "require" };
  if (trusted === "false" || trusted === "no") return { mode: "verify-full" };
  return { unmapped: "TrustServerCertificate" };
}

/** `fields` with the Encrypt pair's mode written in, and the pair's caution, if any. */
function withTls(fields: Record<string, string>, tls: TlsReading, cautions: string[]): PasteReading {
  if (tls !== null && "mode" in tls) fields.sslMode = tls.mode;
  if (tls !== null && "unmapped" in tls) cautions.push(tlsNotAppliedCaution(tls.unmapped));
  return { outcome: "read", fields, notices: [], cautions };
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

/**
 * An ADO.NET string, `Server=host;Database=db;User Id=user;Password=pass;`: split on `;`, each part on its first `=`,
 * keyword trimmed and lower-cased, value trimmed, a later keyword replacing an earlier one. SqlClient accepts a protocol
 * prefix on the server, and the Azure portal always writes one (`tcp:<server>.database.windows.net,1433`); tedious
 * resolves the value as a host name, so `tcp:` is dropped, and `np:` and `lpc:` are named in a caution, the host left
 * unfilled, rather than guessed at.
 */
function readAdoNet(text: string): PasteReading {
  const params = new Map<string, string>();
  for (const part of text.split(";")) {
    const equals = part.indexOf("=");
    if (equals > 0) params.set(part.slice(0, equals).trim().toLowerCase(), part.slice(equals + 1).trim());
  }
  const fields: Record<string, string> = {};
  const user = params.get("user id") || params.get("uid");
  const password = params.get("password") || params.get("pwd");
  const database = params.get("database") || params.get("initial catalog");
  if (user) fields.user = user;
  if (password) fields.password = password;
  if (database) fields.database = database;
  const tls = encryptPair((keyword) => params.get(keyword));
  const server = params.get("server") || params.get("data source") || "localhost";
  const protocol = /^(tcp|np|lpc):/i.exec(server);
  const named = protocol?.[1]?.toLowerCase();
  if (named === "np" || named === "lpc") return withTls(fields, tls, [serverProtocolCaution(named)]);
  const [host, port] = server.slice(protocol ? protocol[0].length : 0).split(",");
  return withTls({ host: host || "localhost", port: port || DEFAULT_PORT, ...fields }, tls, []);
}

/**
 * A `mssql://` or `sqlserver://` URL, whose query carries the same Encrypt pair. A text the URL parser rejects, or
 * whose user or password holds a broken escape, is not read (`unclaimed`), as the legacy reader read it as nothing; a
 * database with a broken escape is kept as written, and an empty path is no database.
 */
function readUrl(text: string): PasteReading {
  if (!URL.canParse(text)) return { outcome: "unclaimed" };
  const url = new URL(text);
  const user = url.username ? decoded(url.username) : undefined;
  const password = url.password ? decoded(url.password) : undefined;
  if (user === null || password === null) return { outcome: "unclaimed" };
  const fields: Record<string, string> = { host: url.hostname || "localhost", port: url.port || DEFAULT_PORT };
  if (user !== undefined) fields.user = user;
  if (password !== undefined) fields.password = password;
  if (url.pathname.length > 1) fields.database = decoded(url.pathname.slice(1)) ?? url.pathname.slice(1);
  const query = new Map<string, string>();
  for (const [name, value] of url.searchParams) query.set(name.toLowerCase(), value);
  return withTls(
    fields,
    encryptPair((keyword) => query.get(keyword)),
    [],
  );
}

/** SQL Server's paste reader, of `mssql://`, `sqlserver://` and the ADO.NET keyword form. */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading =>
  ADO_NET.test(text) ? readAdoNet(text) : readUrl(text);
