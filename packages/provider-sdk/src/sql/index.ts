/**
 * The SQL grammar facts: the `SqlGrammar` type and its member types, the compatibility default
 * `DEFAULT_SQL_GRAMMAR`, and `hashRunIsAmbiguous` (docs/providers/CONTRACT.md, "SQL grammar"); and the vocabulary of
 * Studio's shared SQL writing functions, `SHARED_SQL_WRITING_FUNCTIONS`, with its slot and name types (clause S-16).
 * Studio's SQL readers, every engine's grammar row and Studio's SQL writing import them from
 * `@libredb/provider-sdk/sql` by name.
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
export { SHARED_SQL_WRITING_FUNCTIONS, type SharedSqlWritingFunction, type SqlWritingSlot } from "./sql-writing";
