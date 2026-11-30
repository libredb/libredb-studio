/**
 * The SQL grammar facts: the `SqlGrammar` type and its member types, the compatibility default
 * `DEFAULT_SQL_GRAMMAR`, and `hashRunIsAmbiguous` (docs/providers/CONTRACT.md, "SQL grammar"); the vocabulary of
 * Studio's shared SQL writing functions, `SHARED_SQL_WRITING_FUNCTIONS`, with its slot and name types (clause S-16);
 * and the functions themselves, one under each name the vocabulary lists, with `binaryText`.
 * Studio's SQL readers, every engine's grammar row and Studio's SQL writing import them from
 * `@libredb/provider-sdk/sql` by name, and a provider package writes the literals its declaration names with them.
 */
export {
  type BlockCommentGrammar,
  type BracketGrammar,
  type ConfirmCodeForm,
  type ConfirmFormWhen,
  DEFAULT_SQL_GRAMMAR,
  type HashGrammar,
  hashRunIsAmbiguous,
  type ProceduralBlockGrammar,
  type ScriptGrammar,
  type SqlGrammar,
} from "./grammar";
export {
  binaryBinaryHex,
  binaryHexToRaw,
  binaryPgBytea,
  binaryStandardHex,
  binaryText,
  binaryTextBackslash,
  binaryUnhex,
  binaryZeroX,
  identifierBacktickBackslash,
  identifierBacktickDoubled,
  identifierBracket,
  identifierDoubleQuoted,
  literalBackslash,
  literalDoubleAndBackslash,
  literalStandard,
  literalUnicode,
  placeholderAtP,
  placeholderColon,
  placeholderDollar,
  placeholderQuestion,
  SHARED_SQL_WRITING_FUNCTIONS,
  type SharedSqlWritingFunction,
  type SqlWritingSlot,
  unquoteBackslash,
  unquoteDoubleAndBackslash,
  unquoteStandard,
  unquoteUnicode,
} from "./sql-writing";
