/**
 * The type each column of an Oracle result was DECLARED with: a copy of Studio's `oracledb` wrapper over the SDK's
 * collector (`OracleColumnMetadata` and `oracleColumnTypes` in src/lib/db/providers/sql/column-types.ts at 06446c4c0).
 *
 * `oracledb`'s `metaData` needs no table: it carries `dbTypeName`, Oracle's own spelling, uppercase as
 * `ALL_TAB_COLUMNS.DATA_TYPE` has it. Measured on Oracle Free 23ai over `r5_types`: `NUMBER`, `BINARY_DOUBLE`,
 * `VARCHAR2`, `CLOB`, `TIMESTAMP`, `DATE`, `BLOB`, and `TIMESTAMP WITH TIME ZONE` for `SYSTIMESTAMP`.
 *
 * `precision`/`scale` sit beside it (10 and 2 for `NUMBER(10,2)`) and are deliberately left out: `DATA_TYPE` is the
 * type, and a computed column reports precision 0 (`COUNT(*)`) or scale -127 (`1/3`), which no `NUMBER(p,s)` built from
 * them would mean. No value is touched: this only adds the declaration.
 *
 * Readings Studio's row editor and object edit were shaped by, moved here from their comments: on 2026-09-19, Oracle AI
 * Database 26ai Free 23.26.3.0.0, `zz969_frac(id NUMBER(20,4) PRIMARY KEY)` holding 1234567890123456.7891 and
 * 1234567890123456.8 handed both rows over as 1234567890123456.8, and an edit of the first went out as `UPDATE ...
 * WHERE "ID" = :2` against the row nobody edited and reported "Changes Applied"; `NUMBER` with no precision holding
 * .10000000000000000001 and .1 handed both over as 0.1; `zz969_ten(id NUMBER(20,4))` holding 123456.7891 and
 * 123456.7892, which a double carries exactly, was written to its own row and is now refused with the rest;
 * `dbTypeName` spells `NUMBER`, `DECIMAL`, `NUMERIC`, `DEC` and `FLOAT` all as `NUMBER`; there is no `TEXT` and no
 * `BOOLEAN` before 23c; and on Oracle 21.3 a temp-name test create shifted `USER_ERRORS.POSITION` from 45 to 63 for the
 * same error, while a package's spec and body are independently appliable.
 */
import { type DeclaredColumnTypes, declaredColumnTypes } from "@libredb/provider-sdk/sql";

/** One entry of `metaData`, as much of it as the reader takes. */
export interface OracleColumnMetadata {
  name: string;
  dbTypeName?: unknown;
}

/** The declared type of each column whose metadata names one. */
export function oracleColumnTypes(metaData: readonly OracleColumnMetadata[] | undefined): DeclaredColumnTypes {
  return declaredColumnTypes(
    (metaData ?? []).map((column) => [
      column.name,
      typeof column.dbTypeName === "string" ? column.dbTypeName : undefined,
    ]),
  );
}
