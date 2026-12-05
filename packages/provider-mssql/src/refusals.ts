/**
 * The openings of SQL Server's own read-only refusals. A copy of the three prefixes of Studio's module
 * (src/lib/sql/mssql-read-only-refusals.ts at 99045ca7a), whose two answer texts were MCP's and stay with Studio.
 *
 * The session raises each refusal as its budget's kind (`CutValueRefusal`, `SerialisedResultRefusal`,
 * `TimeBudgetRefusal` in ./errors), and every reader in Studio decides the refusal by that kind, never by the opening.
 */

/** The opening of the refusal of a value the server cut at the byte ceiling. */
export const MSSQL_CUT_VALUE_PREFIX = "Read-only execution refused a value the server cut at the byte budget";

/** The opening of the refusal of a FOR JSON or FOR XML result, which the row budget cannot bound. */
export const MSSQL_SERIALISED_PREFIX = "Read-only execution cannot bound a serialised result";

/** The opening of the refusal of a statement cancelled at the time budget. */
export const MSSQL_TIME_BUDGET_PREFIX = "Read-only execution exceeded its time budget";
