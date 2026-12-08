/**
 * The type each column of a MySQL result was DECLARED with: a copy of Studio's `mysql2` table and wrapper over the
 * SDK's collector (`MysqlColumnMetadata`, `mysqlColumnType` and `mysqlColumnTypes` in
 * src/lib/db/providers/sql/column-types.ts at a3e79b594), unchanged but for this docblock and the wrapper's return
 * type, which is the SDK's.
 *
 * mysql2 reports a protocol type code plus flags instead of a name, so the name is read from this table. The spelling
 * is the engine's own catalog's, `information_schema.COLUMNS.DATA_TYPE`, lowercase, so a declared type reads the same
 * as the schema tree's entry for the same column. No value is touched: this only adds the declaration.
 *
 * Type readings Studio's row editor was shaped by, moved here from its comments (MySQL 8.4.11, 2026-09-18): `DOUBLE`
 * answered one row for each of 0.30000000000000004, 1.5, 0.1, 1e-7 and 1e21 sent back as a bound parameter; `FLOAT` is
 * 32 bits, so `zz40_f(k FLOAT)` holding 0.1 is handed over by mysql2's text protocol as the double 0.1 while `WHERE k
 * IN (0.1)` matches nothing, the row holding 0.100000001490116; `DECIMAL(20,4)` arrives as the exact text
 * "1234567890123456.7891" over the text and the binary protocol; a bare `NUMERIC` or `decimal` column is
 * `DECIMAL(10,0)`; and mysql2 hands a `bit` value back as a Buffer.
 *
 * A reading Studio's SQL export was shaped by, moved here from its comments: a generated `CREATE TABLE` that declares
 * a bare `varchar`, replayed into MySQL, answers `ERROR 1064` near the column after it, since a `varchar` needs its
 * length.
 */
import { type DeclaredColumnTypes, declaredColumnTypes } from "@libredb/provider-sdk/sql";

/**
 * The subset of mysql2's `FieldPacket` that describes a column's type.
 *
 * Declared here rather than imported: mysql2 types `flags` as `number | string[]`,
 * and every field below is optional in its own typings, so a provider passing a real
 * packet satisfies this shape without a cast.
 */
export interface MysqlColumnMetadata {
  columnType?: number;
  type?: number;
  characterSet?: number;
  columnLength?: number;
  decimals?: number;
  flags?: number | string[];
  extendedTypeName?: string;
}

/**
 * mysql2 reports a column's type as a protocol type code, which is NOT one type per
 * code. Measured on MySQL 26.7.0 over a 40-column probe table, three codes are shared:
 *
 *   ti    code=  1 len=         4 cs= 63 flags=    0        -> tinyint
 *   ti1   code=  1 len=         1 cs= 63 flags=    0        -> tinyint      (TINYINT(1))
 *   dec1  code=246 len=        12 cs= 63 dec=2              -> decimal
 *   ch    code=254 len=        40 cs=224 flags=    0        -> char
 *   bin   code=254 len=         8 cs= 63 flags=  128        -> binary
 *   en    code=254 len=         4 cs=224 flags=  256 [ENUM] -> enum
 *   st    code=254 len=        12 cs=224 flags= 2048 [SET]  -> set
 *   vc    code=253 len=       160 cs=224                    -> varchar
 *   vb    code=253 len=         9 cs= 63 flags=  128        -> varbinary
 *   tt    code=252 len=      1020 cs=224 flags=   16        -> tinytext
 *   tx    code=252 len=    262140 cs=224 flags=   16        -> text
 *   mt    code=252 len=  67108860 cs=224 flags=   16        -> mediumtext
 *   lt    code=252 len=4294967295 cs=224 flags=   16        -> longtext
 *   tb    code=252 len=       255 cs= 63 flags=  144        -> tinyblob
 *   bl    code=252 len=     65535 cs= 63 flags=  144        -> blob
 *   mb    code=252 len=  16777215 cs= 63 flags=  144        -> mediumblob
 *   lb    code=252 len=4294967295 cs= 63 flags=  144        -> longblob
 *
 * So: charset 63 (`binary`) is what separates a character type from a byte type - the
 * BLOB flag is set for both `tx` and `bl` and cannot do it. And all four text tiers
 * plus all four blob tiers arrive as ONE code, 252; only the length tells them apart,
 * so the tier is read from the length ceiling.
 *
 * Three things this deliberately does not do:
 *
 * - No length, precision or display width in the name. `int` reports len=11 and
 *   `decimal(10,2)` reports len=12/dec=2, and neither number is part of the declared
 *   type any more (MySQL 8.0.19 deprecated display width). `DATA_TYPE` in
 *   `information_schema` - which is what our own schema tree shows - is `decimal`, so
 *   that is what a declared type says here.
 * - No `unsigned` suffix, for the same reason: `DATA_TYPE` for `int unsigned` is
 *   plain `int`. Measured, the UNSIGNED flag is also set on `bit` and on `year`
 *   (`flags=96`), neither of which can be declared unsigned, so the flag is not even a
 *   reliable signal on its own.
 * - No distinction between `geometry` and `point`. Measured, both arrive as code 255;
 *   the protocol simply does not carry the subtype.
 */
const MYSQL_TYPE_NAMES: Record<number, string | undefined> = {
  0: "decimal",
  1: "tinyint",
  2: "smallint",
  3: "int",
  4: "float",
  5: "double",
  6: "null",
  7: "timestamp",
  8: "bigint",
  9: "mediumint",
  10: "date",
  11: "time",
  12: "datetime",
  13: "year",
  // NEWDATE, an internal-only DATE representation that no modern server sends.
  14: "date",
  15: "varchar",
  16: "bit",
  // MySQL 9's VECTOR. Kept because a server newer than the probe can send it.
  242: "vector",
  245: "json",
  // NEWDECIMAL, the only DECIMAL a server has sent since 5.0; MySQL spells it `decimal`.
  246: "decimal",
  255: "geometry",
};

/** `binary`, character set 63 - the marker that a string type is really a byte type. */
const MYSQL_BINARY_CHARSET = 63;
const MYSQL_ENUM_FLAG = 256;
const MYSQL_SET_FLAG = 2048;

/**
 * The blob/text tiers, keyed by the largest `columnLength` each can report.
 *
 * A tier's ceiling is its byte capacity times the charset's maximum bytes per
 * character (4 for utf8mb4), and the tiers are 256x apart, so a ceiling of `capacity *
 * 4` never overlaps the next tier's floor: the widest `tinytext` is 1020 and the
 * narrowest `text` (latin1) is 65535. LONGTEXT is not multiplied - 4294967295 is the
 * protocol's own maximum.
 */
const MYSQL_BLOB_TIERS: readonly (readonly [number, string, string])[] = [
  [255 * 4, "tinytext", "tinyblob"],
  [65535 * 4, "text", "blob"],
  [16777215 * 4, "mediumtext", "mediumblob"],
  [Number.POSITIVE_INFINITY, "longtext", "longblob"],
];

export function mysqlColumnType(field: MysqlColumnMetadata): string | undefined {
  // MariaDB 10.5+ sends the real name of a type the protocol has no code for (`uuid`,
  // `inet6`, `point`) in the extended metadata. When it is there it is the only
  // spelling of that column there is, so it wins.
  if (typeof field.extendedTypeName === "string" && field.extendedTypeName.length > 0) {
    return field.extendedTypeName;
  }

  const code = field.columnType ?? field.type;
  if (code === undefined) return undefined;

  // mysql2's typings allow a string[] here; measured, the driver hands a number. The
  // array form is read as no flags, which costs precision on ENUM and SET, never
  // correctness.
  const flags = typeof field.flags === "number" ? field.flags : 0;
  const isBinary = field.characterSet === MYSQL_BINARY_CHARSET;

  if (code === 254 || code === 253) {
    if ((flags & MYSQL_ENUM_FLAG) !== 0) return "enum";
    if ((flags & MYSQL_SET_FLAG) !== 0) return "set";
    if (code === 253) return isBinary ? "varbinary" : "varchar";
    return isBinary ? "binary" : "char";
  }

  // 249/250/251 are TINY_BLOB/MEDIUM_BLOB/LONG_BLOB. Measured, this server sends 252
  // for all eight tiers and never these three, but a server that does send them has
  // named the tier itself, so the code is honoured over the length.
  if (code === 249) return isBinary ? "tinyblob" : "tinytext";
  if (code === 250) return isBinary ? "mediumblob" : "mediumtext";
  if (code === 251) return isBinary ? "longblob" : "longtext";
  if (code === 252) {
    // No length at all: name the family the charset already settled rather than
    // claiming a tier. `blob`/`text` is the tier the plain type name means.
    const length = field.columnLength ?? 65535;
    const tier = MYSQL_BLOB_TIERS.find(([ceiling]) => length <= ceiling)!;
    return isBinary ? tier[2] : tier[1];
  }

  return MYSQL_TYPE_NAMES[code];
}

/** The declared types of a mysql2 result, ready to spread into a result. */
export function mysqlColumnTypes(
  fields: readonly (MysqlColumnMetadata & { name: string })[] | undefined,
): DeclaredColumnTypes {
  return declaredColumnTypes((fields ?? []).map((field) => [field.name, mysqlColumnType(field)]));
}
