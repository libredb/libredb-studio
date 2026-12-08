/**
 * The SQL grammar facts: the `SqlGrammar` type and its member types, the compatibility default
 * `DEFAULT_SQL_GRAMMAR`, and `hashRunIsAmbiguous` (docs/providers/CONTRACT.md, "SQL grammar"); the vocabulary of
 * Studio's shared SQL writing functions, `SHARED_SQL_WRITING_FUNCTIONS`, with its slot and name types (clause S-16);
 * and the functions themselves, one under each name the vocabulary lists, with `binaryText`; and the vocabulary of
 * Studio's shared migration DDL functions, `SHARED_MIGRATION_DDL_FUNCTIONS`, with the fills of a declined change,
 * `MIGRATION_DECLINE_FILLS`, and their slot and name types (clause S-19), and the fills of a dropped default a column
 * restatement does not remove, `MIGRATION_REMOVAL_FILLS`; and the slots of each at which a package's engine may name a
 * function of its own, `PACKAGE_SQL_WRITING_SLOTS` and `PACKAGE_MIGRATION_DDL_SLOTS`, with the parts a migration
 * function is handed, `MigrationColumn` and `MigrationIndex`.
 * The declared column types collector, `declaredColumnTypes`, with its answer type `DeclaredColumnTypes`.
 * Studio's SQL span reader, `readSqlSpan` with the readings over it (`hasUnterminatedSpan`,
 * `hasLoneCarriageReturnInLineComment`, `hasCodeCharacter`, `spanGrammarOf`), and its word readers, `readSqlWord`,
 * `findCodeWord` and `indexCodeWords`; the grammar compiler, `grammarFromFacts`, which turns declared grammar facts into
 * a `SqlGrammar`, and the canonical JSON text it compares a fact by, `canonicalJsonText`.
 * Studio's statement splitter, `splitStatements` with `splitExecutionUnits`, `unitIsModuleBody`, `splitCursorTargets`,
 * `isMultiStatement` and `countCodeStatements`; its leading keyword reader, `readLeadingKeyword`; its operative keyword
 * readers, `readOperativeKeyword`, `readOperativeKeywordAt`, `cteListRuns` and `readCteBodyWrite`; the reader of
 * the statement a grammar's executing keyword runs, `readExecutedStatement`; and the parenthesised run reader they
 * cross a run with, `ParenthesisedRuns`.
 * The query prefix reader, `classifySelectPrefix` with its answer type `SelectPrefix`, which of SELECT and WITH a
 * statement leads with before a plan reader wraps it, and `hasDataModifyingStatement`, the write screen of a plan
 * statement that executes what it plans.
 * The confirmation forms reader: `compileConfirmForms`, which compiles a grammar's confirmation forms into one record,
 * `ConfirmForms`, with the readers over it, `formOperates`, `formInCode` and `hasConfirmCodeForm`, and the tree type
 * `FormTree`; Studio's confirmation gate and a package's plan statement function read one grammar's forms with them.
 * Studio's SQL readers, every engine's grammar row and Studio's SQL writing import them from
 * `@libredb/provider-sdk/sql` by name, and a provider package writes the literals its declaration names with them.
 */
export { canonicalJsonText } from "./canonical-json";
export { type DeclaredColumnTypes, declaredColumnTypes } from "./column-types";
export {
  type ConfirmForms,
  compileConfirmForms,
  type FormTree,
  formInCode,
  formOperates,
  hasConfirmCodeForm,
} from "./confirm-forms";
export {
  type BlockCommentGrammar,
  type BracketGrammar,
  type ConfirmCodeForm,
  type ConfirmFormWhen,
  DEFAULT_SQL_GRAMMAR,
  type HashGrammar,
  hashRunIsAmbiguous,
  type ProceduralBlockGrammar,
  type ProceduralBodyOpeners,
  type ScriptGrammar,
  type SqlGrammar,
} from "./grammar";
export { grammarFromFacts } from "./grammar-facts";
export { type LeadingKeyword, readLeadingKeyword } from "./leading-keyword";
export {
  MIGRATION_DECLINE_FILLS,
  MIGRATION_REMOVAL_FILLS,
  type MigrationColumn,
  type MigrationDdlSlot,
  type MigrationDeclineFill,
  type MigrationDeclineSlot,
  type MigrationIndex,
  type MigrationRemovalFill,
  PACKAGE_MIGRATION_DDL_SLOTS,
  type PackageMigrationDdlSlot,
  SHARED_MIGRATION_DDL_FUNCTIONS,
  type SharedMigrationDdlFunction,
} from "./migration-ddl";
export {
  type CteListRuns,
  cteListRuns,
  readCteBodyWrite,
  readExecutedStatement,
  readOperativeKeyword,
  readOperativeKeywordAt,
} from "./operative-keyword";
export { ParenthesisedRuns, type RunWalk } from "./parenthesised";
export { classifySelectPrefix, hasDataModifyingStatement, type SelectPrefix } from "./select-prefix";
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
  PACKAGE_SQL_WRITING_SLOTS,
  type PackageSqlWritingSlot,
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
} from "./spans";
export {
  countCodeStatements,
  type ExecutionUnit,
  isMultiStatement,
  type SplitStatement,
  splitCursorTargets,
  splitExecutionUnits,
  splitStatements,
  unitIsModuleBody,
} from "./statement-splitter";
export {
  type CodeWord,
  type CodeWordIndex,
  type CodeWordQuery,
  findCodeWord,
  indexCodeWords,
  readSqlWord,
  type SqlWord,
} from "./words";
