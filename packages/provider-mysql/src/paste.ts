/**
 * MySQL's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it on
 * its server with a pasted text its manifest's claim claims, `mysql://`, trimmed and with its scheme lower-cased, and
 * it answers the connection fields it read.
 *
 * It ports Studio's legacy reader of MySQL's pastes (`MYSQL_PASTE_READER` in
 * src/lib/db/providers/sql/mysql-connection-string.ts at a3e79b594, with the URL reading it took from
 * src/lib/db/connection-string/shared.ts, `parseGenericURL`): the host, the port (3306 where none is written), the
 * user, the password and the database, and the TLS its query states through `ssl-mode`, `sslmode`, `ssl` or `useSSL`,
 * read as the connection string check reads it (`readMysqlTLS` in connection-string-tls.ts). A TLS parameter whose
 * value maps onto no mode of the form is the reading's caution, the sentence the legacy dialog's "TLS setting not
 * applied" banner said, naming the parameter but no value of the text.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";
import { mysqlTLSParam, queryParamsOf, readMysqlTLS } from "./connection-string-tls";

/** The port a pasted URL that writes none connects to, MySQL's default. */
const DEFAULT_PORT = "3306";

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

/**
 * MySQL's paste reader, of `mysql://`. A text the URL parser rejects, or whose user or password holds a broken
 * escape, is not read (`unclaimed`), as the legacy reader read it as nothing; a database with a broken escape is kept
 * as written, and an empty path is no database.
 */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading => {
  if (!URL.canParse(text)) return { outcome: "unclaimed" };
  const url = new URL(text);
  const user = url.username ? decoded(url.username) : undefined;
  const password = url.password ? decoded(url.password) : undefined;
  if (user === null || password === null) return { outcome: "unclaimed" };
  const fields: Record<string, string> = { host: url.hostname || "localhost", port: url.port || DEFAULT_PORT };
  if (user !== undefined) fields.user = user;
  if (password !== undefined) fields.password = password;
  if (url.pathname.length > 1) fields.database = decoded(url.pathname.slice(1)) ?? url.pathname.slice(1);
  const params = queryParamsOf(url);
  const tls = readMysqlTLS(params);
  if (tls.sslMode !== undefined) fields.sslMode = tls.sslMode;
  const unmapped = tls.unmappedTLSParam === undefined ? null : mysqlTLSParam(params);
  return {
    outcome: "read",
    fields,
    notices: [],
    cautions: unmapped === null ? [] : [tlsNotAppliedCaution(unmapped.param.name)],
  };
};
