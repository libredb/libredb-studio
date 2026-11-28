import type { DatabaseType } from "@/lib/types";

/**
 * The engine a view with no connection open names: its explain request engine (`explainRequestEngine`) and its
 * migration DDL header (`migrationDialectHeader`). Named once here, in a module that imports nothing at run time, so
 * each of those readers names this constant rather than a type id. The connection dialog reads none of it: a new
 * connection names no engine until the person chooses one (docs/providers/CONTRACT.md, clause M-91).
 */
export const DEFAULT_CONNECTION_TYPE: DatabaseType = "postgres";
