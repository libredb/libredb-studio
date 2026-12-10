/**
 * The type each column of a SQL Server result was DECLARED with: a copy of Studio's `mssql` wrapper over the SDK's
 * collector (`MssqlColumnMetadata` and `mssqlColumnTypes` in src/lib/db/providers/sql/column-types.ts at 99045ca7a).
 *
 * `mssql`'s `recordset.columns` needs no table: each entry's `type` is the driver's type object, whose `declaration`
 * is T-SQL's own lowercase spelling. Measured on SQL Server 2022 CU26 over `types`: `bigint`, `decimal`, `float`,
 * `bit`, `nvarchar`, `varchar`, `datetime2`, `date`, `uniqueidentifier`, `varbinary`, the same words as
 * `INFORMATION_SCHEMA.COLUMNS.DATA_TYPE` for those columns. No value is touched: this only adds the declaration.
 *
 * Readings Studio's SQL export was shaped by, moved here from its comments: `mssql` reports 65535 as its length
 * sentinel for `varchar(MAX)`, so a length is not recovered from the wire and a declaration stays the bare base name;
 * and a generated `CREATE TABLE` with a bare `nvarchar`, `varchar`, `varbinary` and `decimal`, replayed into SQL
 * Server, parses, after which `INFORMATION_SCHEMA.COLUMNS` reports nvarchar length 1, varchar length 1, varbinary
 * length 1 and decimal precision 18 scale 0, a silent narrowing.
 */
import { type DeclaredColumnTypes, declaredColumnTypes } from "@libredb/provider-sdk/sql";

/**
 * One entry of `recordset.columns`. `type` is a factory FUNCTION for some types and an object for others, and both
 * carry `declaration`, so the reader takes the property off either without caring which.
 *
 * `scale` is the fraction digit count the value's text carries. It is on `time`, `datetime2` and `datetimeoffset` and
 * absent for `date`, `datetime` and `smalldatetime`, and the session's zoneless conversion (#1132) formats the
 * fraction by it, or, for the last two, by the digits their type fixes (#1452).
 */
export interface MssqlColumnMetadata {
  type?: { declaration?: unknown } | (() => unknown);
  scale?: number;
}

/** The declared type of each column whose type object names one. */
export function mssqlColumnTypes(columns: Record<string, MssqlColumnMetadata> | undefined): DeclaredColumnTypes {
  return declaredColumnTypes(
    Object.entries(columns ?? {}).map(([name, column]) => {
      const declaration = (column.type as { declaration?: unknown } | undefined)?.declaration;
      return [name, typeof declaration === "string" ? declaration : undefined];
    }),
  );
}
