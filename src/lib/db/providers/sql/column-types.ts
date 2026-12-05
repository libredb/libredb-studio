import { declaredColumnTypes } from "@libredb/provider-sdk/sql";
import type { QueryResult } from "@/lib/types";

/**
 * The type each column of a result was DECLARED with, for the four drivers that hand
 * back a wire-format code instead of a name.
 *
 * Six provider families already fill `QueryResult.columnTypes` because their wire
 * format spells the type out (ClickHouse `Nullable(String)`, Trino, Druid, Cassandra,
 * the two search engines). The four node drivers do not: `pg` reports a `pg_type` OID,
 * `mysql2` a protocol type code plus flags, and only `oracledb` (`dbTypeName`) and
 * `mssql` (`type.declaration`) hand over a name - so those two need no table here and
 * read their metadata directly in their own providers (SQL Server's in its provider package).
 * MySQL's table and wrapper are in its provider package (packages/provider-mysql/src/column-types.ts).
 *
 * Why this matters, and why nothing here looks at a VALUE: a value-shaped guess can
 * only ever recover integer, boolean and text, because `pg` returns `numeric` as a
 * string to keep its precision and a `timestamp` is a string by the time it has been
 * through JSON. Measured before this module existed, `SELECT rental_rate, last_update,
 * film_id FROM film` exported as `("rental_rate" TEXT, "last_update" TIMESTAMP,
 * "film_id" BIGINT)` - one wrong type, one lost precision, and one integer column
 * widened. Guessing from the string's SHAPE is not an option either: it would type a
 * text column holding `2026-01-01` as a timestamp.
 *
 * The spelling rule is `QueryResult.columnTypes`' own: the way the engine spells it.
 * Each of the four names its types the way that engine's OWN catalog does, so a
 * declared type reads the same as the schema tree's entry for the same column
 * (`information_schema.COLUMNS.DATA_TYPE`, or Oracle's `ALL_TAB_COLUMNS.DATA_TYPE`) -
 * lowercase for Postgres, MySQL and SQL Server, uppercase for Oracle.
 *
 * No value is touched anywhere in this module: a `numeric` stays the string the driver
 * returned. This only adds the declaration.
 */

/**
 * The collector of one result's declared types is the SDK's (`@libredb/provider-sdk/sql`), shared with the provider
 * packages; SQLite and Db2 call it directly, the Postgres and Oracle results spread it through their wrappers below,
 * and SQL Server's and MySQL's packages through their own. Each wrapper and its table move into its engine's package
 * with that engine.
 */
export { declaredColumnTypes };

/**
 * `pg` reports a column's type as a `pg_type` OID (`field.dataTypeID`), never a name.
 *
 * A STATIC table rather than a `pg_catalog` lookup, deliberately:
 *
 * - The OIDs of the built-in types are compiled into the server (`pg_type.dat`) and
 *   are never reused for a different type, so a table generated once is correct on
 *   every version - a newer server can only ever add OIDs this table does not know.
 * - A lookup would need a round trip that three of the four call sites cannot make.
 *   `query()` releases its pooled client before the result is assembled, and the
 *   agent's read-only profile (`queryReadOnly`) promises EXACTLY ONE statement inside
 *   `BEGIN READ ONLY` before it rolls back and runs `DISCARD ALL` - a catalog SELECT
 *   smuggled in beside it would break that promise for a column label.
 *
 * The table is generated, and reproducing it is the way to extend it:
 *
 *   SELECT t.oid, format_type(t.oid, NULL) FROM pg_type t
 *     JOIN pg_namespace n ON n.oid = t.typnamespace
 *    WHERE t.oid < 16384 AND n.nspname = 'pg_catalog'
 *      AND t.typtype IN ('b','r','m','e','d')
 *      AND format_type(t.oid, NULL) NOT LIKE 'pg\_%'
 *    ORDER BY t.oid;
 *
 * `format_type` is the authority on the spelling because it is what Postgres itself
 * prints: OID 20 is `bigint`, not the internal `int8` that `pg`'s own
 * `types.builtins` is keyed by. Excluded from the generated set: the pseudo-types (no
 * column can have one), the `pg_*` catalog rowtypes and their arrays (unreachable as a
 * result column's declared type), and the `information_schema` domains, whose OIDs are
 * assigned per database at initdb and so are NOT stable.
 *
 * A user-defined OID (>= 16384: an enum, a composite, an extension type such as
 * pgvector's vector/halfvec/sparsevec) is named from a per-pool map populated from
 * `pg_catalog.pg_type` (format_type). The map is populated at connect on the borrowed
 * probe client outside the read-only profile, ensuring initial queries over the API or MCP
 * get type labels before the explorer lists containers. It is refreshed in `listContainers()`
 * when the explorer navigates or refreshes containers, picking up any newly created types
 * without adding extra round trips to queries.
 *
 * Under the agent's read-only profile (`readOnlyProfile`), the catalog read is skipped
 * entirely both at connect and during queries, preserving the strict invariant that every
 * statement inside `queryReadOnly` runs inside a single `BEGIN READ ONLY` envelope; user-defined
 * types remain unnamed in that profile.
 *
 * Built-in types always resolve from the static table above and can never be overridden by
 * the map. An OID present in neither stays absent rather than guessing.
 *
 * A DOMAIN does not even reach that case: measured, `film.release_year` is the domain
 * `year` in `pg_attribute` (OID 16516) and `pg` reports it as OID 23, its base type -
 * so the result says `integer`, which is what the wire actually carries.
 */
const PG_BUILTIN_TYPE_NAMES: Record<number, string | undefined> = {
  16: "boolean",
  17: "bytea",
  18: '"char"',
  19: "name",
  20: "bigint",
  21: "smallint",
  22: "int2vector",
  23: "integer",
  24: "regproc",
  25: "text",
  26: "oid",
  27: "tid",
  28: "xid",
  29: "cid",
  30: "oidvector",
  114: "json",
  142: "xml",
  143: "xml[]",
  199: "json[]",
  271: "xid8[]",
  600: "point",
  601: "lseg",
  602: "path",
  603: "box",
  604: "polygon",
  628: "line",
  629: "line[]",
  650: "cidr",
  651: "cidr[]",
  700: "real",
  701: "double precision",
  718: "circle",
  719: "circle[]",
  774: "macaddr8",
  775: "macaddr8[]",
  790: "money",
  791: "money[]",
  829: "macaddr",
  869: "inet",
  1000: "boolean[]",
  1001: "bytea[]",
  1002: '"char"[]',
  1003: "name[]",
  1005: "smallint[]",
  1006: "int2vector[]",
  1007: "integer[]",
  1008: "regproc[]",
  1009: "text[]",
  1010: "tid[]",
  1011: "xid[]",
  1012: "cid[]",
  1013: "oidvector[]",
  1014: "character[]",
  1015: "character varying[]",
  1016: "bigint[]",
  1017: "point[]",
  1018: "lseg[]",
  1019: "path[]",
  1020: "box[]",
  1021: "real[]",
  1022: "double precision[]",
  1027: "polygon[]",
  1028: "oid[]",
  1033: "aclitem",
  1034: "aclitem[]",
  1040: "macaddr[]",
  1041: "inet[]",
  1042: "character",
  1043: "character varying",
  1082: "date",
  1083: "time without time zone",
  1114: "timestamp without time zone",
  1115: "timestamp without time zone[]",
  1182: "date[]",
  1183: "time without time zone[]",
  1184: "timestamp with time zone",
  1185: "timestamp with time zone[]",
  1186: "interval",
  1187: "interval[]",
  1231: "numeric[]",
  1263: "cstring[]",
  1266: "time with time zone",
  1270: "time with time zone[]",
  1560: "bit",
  1561: "bit[]",
  1562: "bit varying",
  1563: "bit varying[]",
  1700: "numeric",
  1790: "refcursor",
  2201: "refcursor[]",
  2202: "regprocedure",
  2203: "regoper",
  2204: "regoperator",
  2205: "regclass",
  2206: "regtype",
  2207: "regprocedure[]",
  2208: "regoper[]",
  2209: "regoperator[]",
  2210: "regclass[]",
  2211: "regtype[]",
  2949: "txid_snapshot[]",
  2950: "uuid",
  2951: "uuid[]",
  2970: "txid_snapshot",
  3614: "tsvector",
  3615: "tsquery",
  3642: "gtsvector",
  3643: "tsvector[]",
  3644: "gtsvector[]",
  3645: "tsquery[]",
  3734: "regconfig",
  3735: "regconfig[]",
  3769: "regdictionary",
  3770: "regdictionary[]",
  3802: "jsonb",
  3807: "jsonb[]",
  3904: "int4range",
  3905: "int4range[]",
  3906: "numrange",
  3907: "numrange[]",
  3908: "tsrange",
  3909: "tsrange[]",
  3910: "tstzrange",
  3911: "tstzrange[]",
  3912: "daterange",
  3913: "daterange[]",
  3926: "int8range",
  3927: "int8range[]",
  4072: "jsonpath",
  4073: "jsonpath[]",
  4089: "regnamespace",
  4090: "regnamespace[]",
  4096: "regrole",
  4097: "regrole[]",
  4191: "regcollation",
  4192: "regcollation[]",
  4451: "int4multirange",
  4532: "nummultirange",
  4533: "tsmultirange",
  4534: "tstzmultirange",
  4535: "datemultirange",
  4536: "int8multirange",
  5069: "xid8",
  6150: "int4multirange[]",
  6151: "nummultirange[]",
  6152: "tsmultirange[]",
  6153: "tstzmultirange[]",
  6155: "datemultirange[]",
  6157: "int8multirange[]",
};

export function postgresColumnType(dataTypeID: number, userTypes?: ReadonlyMap<number, string>): string | undefined {
  return PG_BUILTIN_TYPE_NAMES[dataTypeID] ?? userTypes?.get(dataTypeID);
}

/** `pg`'s `result.fields`, narrowed to what a declared type needs. */
export interface PgFieldMetadata {
  name: string;
  dataTypeID?: number;
}

/** The declared types of a `pg` result, ready to spread into a `QueryResult`. */
export function postgresColumnTypes(
  fields: readonly PgFieldMetadata[] | undefined,
  userTypes?: ReadonlyMap<number, string>,
): Pick<QueryResult, "columnTypes"> {
  return declaredColumnTypes(
    (fields ?? []).map((field) => [
      field.name,
      field.dataTypeID === undefined ? undefined : postgresColumnType(field.dataTypeID, userTypes),
    ]),
  );
}

/**
 * `oracledb`'s `metaData`, which needs no table: it carries `dbTypeName` - Oracle's
 * own spelling, uppercase as `ALL_TAB_COLUMNS.DATA_TYPE` has it. Measured on Oracle
 * Free 23ai over `r5_types`: `NUMBER`, `BINARY_DOUBLE`, `VARCHAR2`, `CLOB`,
 * `TIMESTAMP`, `DATE`, `BLOB`, and `TIMESTAMP WITH TIME ZONE` for `SYSTIMESTAMP`.
 *
 * `precision`/`scale` sit beside it (10 and 2 for `NUMBER(10,2)`) and are deliberately
 * left out, for the reason MySQL's package leaves its own out: `DATA_TYPE` is the type, and a computed column
 * reports precision 0 (`COUNT(*)`) or scale -127 (`1/3`), which no `NUMBER(p,s)` built
 * from them would mean.
 */
export interface OracleColumnMetadata {
  name: string;
  dbTypeName?: unknown;
}

export function oracleColumnTypes(
  metaData: readonly OracleColumnMetadata[] | undefined,
): Pick<QueryResult, "columnTypes"> {
  return declaredColumnTypes(
    (metaData ?? []).map((column) => [
      column.name,
      typeof column.dbTypeName === "string" ? column.dbTypeName : undefined,
    ]),
  );
}
