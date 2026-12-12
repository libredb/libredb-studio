/**
 * Where the non-code runs of a SQL statement are: Studio's span reader, which lives in the provider SDK
 * (libredb-studio-plugins/sdk/src/sql/spans.ts) and is exported from `@libredb/provider-sdk/sql`, so Studio and a provider
 * package read one statement with one implementation. This module re-exports every name it held before the move, so
 * Studio's readers import it here unchanged.
 */
export {
  hasCodeCharacter,
  hasLoneCarriageReturnInLineComment,
  hasUnterminatedSpan,
  IDENTIFIER_PART,
  IDENTIFIER_START,
  readSqlSpan,
  SPAN_GRAMMAR_FACTS,
  type SqlSpan,
  type SqlSpanGrammar,
  type SqlSpanKind,
  spanGrammarOf,
} from "@libredb/provider-sdk/sql";
