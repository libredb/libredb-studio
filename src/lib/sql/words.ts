/**
 * Where a SQL statement's own code words are: Studio's word reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/words.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a provider
 * package read one statement with one implementation. This module re-exports every name it held before the move, so
 * Studio's readers import it here unchanged.
 */
export {
  type CodeWord,
  type CodeWordIndex,
  type CodeWordQuery,
  findCodeWord,
  indexCodeWords,
  readSqlWord,
  type SqlWord,
} from "@libredb/provider-sdk/sql";
