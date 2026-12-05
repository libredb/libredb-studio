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
