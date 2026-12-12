/**
 * Where a SQL statement's parenthesised runs are: Studio's parenthesised run reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/parenthesised.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a
 * provider package read one statement with one implementation. This module re-exports every name it held before the
 * move, so Studio's readers import it here unchanged.
 */
export { ParenthesisedRuns, type RunWalk } from "@libredb/provider-sdk/sql";
