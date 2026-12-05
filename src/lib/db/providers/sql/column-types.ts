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
 * read their metadata directly in their own provider packages.
 * MySQL's and PostgreSQL's tables and wrappers are in their provider packages (packages/provider-mysql/src/column-types.ts,
 * packages/provider-postgres/src/column-types.ts).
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
 * packages; SQLite and Db2 call it directly from their packages, and SQL Server's, MySQL's, Oracle's and PostgreSQL's
 * packages through their own. Each wrapper and its table move into its engine's package with that engine.
 */
export { declaredColumnTypes };
