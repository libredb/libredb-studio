/**
 * The keyword that decides what a SQL statement does, past a leading `WITH` list: Studio's operative keyword reader,
 * which lives in the provider SDK (libredb-studio-plugins/sdk/src/sql/operative-keyword.ts) and is exported from
 * `@libredb/provider-sdk/sql`, so Studio and a provider package type one statement with one implementation. This module
 * re-exports every name it held before the move, so Studio's readers import it here unchanged, and `readSelectInto`,
 * the reader of a SELECT that writes its rows.
 */
export {
  type CteListRuns,
  cteListRuns,
  readCteBodyWrite,
  readOperativeKeyword,
  readOperativeKeywordAt,
  readSelectInto,
} from "@libredb/provider-sdk/sql";
