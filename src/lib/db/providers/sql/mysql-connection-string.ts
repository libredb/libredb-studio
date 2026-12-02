import { mapTLSValue, parseGenericURL, queryParamsOf, readBooleanTLS } from "@/lib/db/connection-string/shared";
import type {
  ConnectionStringPasteReader,
  QueryParams,
  RawParam,
  TLSIntent,
  UrlTlsReader,
} from "@/lib/db/connection-string/types";
import type { SSLMode } from "@/lib/types";

/**
 * MySQL's --ssl-mode, minus PREFERRED for the same reason `prefer` is absent from postgres's
 * `POSTGRES_SSLMODE`. VERIFY_IDENTITY checks the hostname as well as the chain, which is what
 * verify-full means here.
 */
const MYSQL_SSL_MODE: Readonly<Record<string, SSLMode>> = {
  disabled: "disable",
  required: "require",
  verify_ca: "verify-ca",
  verify_identity: "verify-full",
};

/** The parameter a mysql URL states its TLS in, a mode before a boolean flag, or null when it states none. */
function mysqlTLSParam(params: QueryParams): { readonly param: RawParam; readonly isMode: boolean } | null {
  const mode = params.get("ssl-mode") ?? params.get("sslmode");
  if (mode) return { param: mode, isMode: true };
  // Reading only ssl-mode dropped `?ssl=true` and `?useSSL=true` with no mode and no
  // banner - the silent downgrade the whole TLS read exists to prevent. mysql2 also
  // accepts an OBJECT here (`ssl={"rejectUnauthorized":true}`); that is not a boolean, so
  // it falls through to the banner rather than being guessed at.
  const flag = params.get("ssl") ?? params.get("usessl");
  return flag ? { param: flag, isMode: false } : null;
}

/** The TLS a mysql URL carries in its query string. */
function readMysqlTLS(params: QueryParams): TLSIntent {
  const stated = mysqlTLSParam(params);
  if (!stated) return {};
  return stated.isMode ? mapTLSValue(stated.param, MYSQL_SSL_MODE) : readBooleanTLS(stated.param);
}

/**
 * The one TLS parameter mysql2 reads from a connection string itself, by this exact name: `parseUrl` copies every
 * query parameter into an option of the same name, and `ssl` is the only TLS option among them (`ssl=true` it refuses
 * as a profile that is not an object). `ssl-mode`, `sslmode` and `useSSL` become options it ignores.
 */
const MYSQL2_URL_TLS_OPTION = "ssl";

/**
 * The TLS parameter, as written, by which `connectionString` asks for an encrypted connection that mysql2 would open
 * in plaintext, or null when it asks for none that way: the parameter MYSQL_URL_TLS reads, when it maps onto a mode
 * that encrypts and is not the one mysql2 reads. A string `new URL` rejects is left to the driver's own parse.
 */
export function mysqlStringTLSTheDriverIgnores(connectionString: string): string | null {
  if (!URL.canParse(connectionString)) return null;
  const params = queryParamsOf(new URL(connectionString));
  const stated = mysqlTLSParam(params);
  if (!stated || stated.param.name === MYSQL2_URL_TLS_OPTION) return null;
  const { sslMode } = readMysqlTLS(params);
  return sslMode && sslMode !== "disable" ? `${stated.param.name}=${stated.param.value}` : null;
}

const claimsMysql = (text: string): boolean => text.startsWith("mysql://");

/** `mysql`'s URL TLS reader: the TLS its URL query carries. */
export const MYSQL_URL_TLS: UrlTlsReader = readMysqlTLS;

/** `mysql`'s paste reader, of `mysql://`. */
export const MYSQL_PASTE_READER: ConnectionStringPasteReader = Object.freeze({
  claims: claimsMysql,
  names: claimsMysql,
  parse: (text: string) => parseGenericURL(text, "mysql", "3306", readMysqlTLS),
});
