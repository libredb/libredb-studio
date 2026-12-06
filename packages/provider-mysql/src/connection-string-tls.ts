/**
 * The TLS a MySQL connection string asks for that the mysql2 driver would not read, which the session refuses by name
 * before any socket opens: a copy of `mysqlStringTLSTheDriverIgnores` with the TLS reading it calls
 * (src/lib/db/providers/sql/mysql-connection-string.ts at a3e79b594) and of the three shared readers it takes from
 * Studio's connection string module (`queryParamsOf`, `mapTLSValue` and `readBooleanTLS` in
 * src/lib/db/connection-string/shared.ts at a3e79b594), which the package holds since it imports nothing from Studio.
 * The package's paste reader (`paste.ts`) reads a pasted mysql:// URL's TLS through the same reading.
 */

/** The TLS modes a connection may be opened under, as Studio's connection form names them. */
type TLSMode = "disable" | "require" | "verify-ca" | "verify-full" | "verify-system";

/** One query parameter as written: its name in the spelling it was given, and its value. */
interface RawParam {
  readonly name: string;
  readonly value: string;
}

/** What a TLS parameter resolved to: a mode, or the parameter itself when no table maps its value. */
interface TLSIntent {
  sslMode?: TLSMode;
  unmappedTLSParam?: string;
}

/** A URL's query parameters, keyed by the lower-cased name, each kept in the spelling it was written in. */
type QueryParams = ReadonlyMap<string, RawParam>;

/** A URL's query parameters, keyed by their lowercased names, each kept as written. */
export function queryParamsOf(url: URL): QueryParams {
  const params = new Map<string, RawParam>();
  for (const [name, value] of url.searchParams) params.set(name.toLowerCase(), { name, value });
  return params;
}

/**
 * Map a documented value case-insensitively, or hand back the parameter verbatim. `Object.hasOwn` rather than a bare
 * lookup: the table is an object literal, so an all-lowercase Object.prototype key (`constructor`) would reach it.
 */
function mapTLSValue(param: RawParam, table: Readonly<Record<string, TLSMode>>): TLSIntent {
  const key = param.value.toLowerCase();
  return Object.hasOwn(table, key) ? { sslMode: table[key] } : { unmappedTLSParam: `${param.name}=${param.value}` };
}

/**
 * A boolean TLS spelling, mapped onto the mode that matches what the driver does with it and never onto a weaker one:
 * `true` is `verify-system`, since mysql2 given `ssl: {}` connects with Node's default `rejectUnauthorized: true`, and
 * `false` is `disable`.
 */
function readBooleanTLS(param: RawParam): TLSIntent {
  const flag = param.value.toLowerCase();
  if (flag === "true" || flag === "1") return { sslMode: "verify-system" };
  if (flag === "false" || flag === "0") return { sslMode: "disable" };
  return { unmappedTLSParam: `${param.name}=${param.value}` };
}

/**
 * MySQL's --ssl-mode, minus PREFERRED: it means "encrypt if the server offers it", which no mode of the connection form
 * describes. VERIFY_IDENTITY checks the hostname as well as the chain, which is what verify-full means here.
 */
const MYSQL_SSL_MODE: Readonly<Record<string, TLSMode>> = {
  disabled: "disable",
  required: "require",
  verify_ca: "verify-ca",
  verify_identity: "verify-full",
};

/** The parameter a mysql URL states its TLS in, a mode before a boolean flag, or null when it states none. */
export function mysqlTLSParam(params: QueryParams): { readonly param: RawParam; readonly isMode: boolean } | null {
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
export function readMysqlTLS(params: QueryParams): TLSIntent {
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
 * in plaintext, or null when it asks for none that way: the parameter the TLS reading above reads, when it maps onto a
 * mode that encrypts and is not the one mysql2 reads. A string `new URL` rejects is left to the driver's own parse.
 */
export function mysqlStringTLSTheDriverIgnores(connectionString: string): string | null {
  if (!URL.canParse(connectionString)) return null;
  const params = queryParamsOf(new URL(connectionString));
  const stated = mysqlTLSParam(params);
  if (!stated || stated.param.name === MYSQL2_URL_TLS_OPTION) return null;
  const { sslMode } = readMysqlTLS(params);
  return sslMode && sslMode !== "disable" ? `${stated.param.name}=${stated.param.value}` : null;
}
