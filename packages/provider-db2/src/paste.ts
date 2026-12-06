/**
 * Db2's paste reader, for the function table's slot `/connection/connectionString/paste/reader`: Studio calls it on its
 * server with a pasted text its manifest's claim claims, `db2://`, trimmed and with its scheme lower-cased, and it
 * answers the connection fields it read.
 *
 * It ports Studio's legacy reader of Db2's pastes (`DB2_PASTE_READER` in
 * src/lib/db/providers/sql/db2/connection-string.ts at 704cd08d5), whose reading the package already holds for a
 * stored connection string (`parseDb2Url` in connection.ts): the host, the port (50000 where none is written), the
 * user, the password and the database, and `security=SSL` and `ssl=` read onto the TLS mode, `security` first. A TLS
 * parameter whose value maps onto no mode of the form is the reading's caution, the sentence the legacy dialog's "TLS
 * setting not applied" banner said, naming the parameter but no value of the text.
 */
import type { ConnectionPasteReader, PasteReading } from "@libredb/provider-sdk/calls";
import { parseDb2Url } from "./connection";

/** The caution of a TLS parameter whose value maps onto no mode of the form, which keeps the mode it had. */
export function tlsNotAppliedCaution(name: string): string {
  return `TLS setting not applied: the value of ${name} has no equivalent among disable, require, verify-system, verify-ca and verify-full. The other fields were filled in, but SSL Mode keeps the mode it had: open SSL / TLS and choose one before connecting.`;
}

/**
 * Db2's paste reader, of `db2://`. A text the URL parser rejects, or whose user or password holds a broken escape, is
 * not read (`unclaimed`), as the legacy reader read it as nothing.
 */
export const pasteReader: ConnectionPasteReader = (text: string): PasteReading => {
  const parsed = parseDb2Url(text);
  if (parsed === null) return { outcome: "unclaimed" };
  const { unmappedTLSParam, ...read } = parsed;
  const fields: Record<string, string> = {};
  for (const [field, value] of Object.entries(read)) if (value !== undefined) fields[field] = value;
  // The parameter is kept as `name=value`; its name, `security` or `ssl` in the case it was written, holds no `=`.
  const name = unmappedTLSParam?.slice(0, unmappedTLSParam.indexOf("="));
  return { outcome: "read", fields, notices: [], cautions: name === undefined ? [] : [tlsNotAppliedCaution(name)] };
};
