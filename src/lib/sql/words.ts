/**
 * Where a SQL statement's own code words are: Studio's word reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/words.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a provider
 * package read one statement with one implementation. This module re-exports the names
 * Studio's readers import, so they import them here unchanged.
 */
export {
  type CodeWordIndex,
  type CodeWordQuery,
  findCodeWord,
  indexCodeWords,
  readSqlWord,
} from "@libredb/provider-sdk/sql";
