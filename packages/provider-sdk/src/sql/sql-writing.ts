/**
 * The vocabulary of Studio's shared SQL writing functions (docs/providers/CONTRACT.md, clause S-16): for each function
 * slot of an engine declaration's `sqlWriting`, the names of the functions Studio holds for every engine alike, which
 * a declaration names at that slot and Studio binds with no engine. A package's engine names only these; admission
 * refuses any other name by its slot.
 *
 * Each slot is keyed by the slot's own name, a slot under `inlineEdit` or `export` by its member's name and
 * `export.createTableKey.clause` as `createTableKeyClause`. A slot Studio holds no shared function for lists none, so
 * the vocabulary is total over the slots. What each name writes:
 *
 * - `escapeLiteral`: `literalStandard`, the text in single quotes, a quote doubled and a backslash ordinary;
 *   `literalUnicode`, the same with an `N` prefix; `literalDoubleAndBackslash`, a quote doubled and a backslash
 *   doubled; `literalBackslash`, a quote and a backslash each escaped with a backslash.
 * - `unescapeLiteral`: `unquoteStandard`, `unquoteUnicode`, `unquoteDoubleAndBackslash` and `unquoteBackslash`, each
 *   reading back the literal its `escapeLiteral` counterpart writes, or none where the text is not exactly one literal.
 * - `quoteIdentifier`: `identifierDoubleQuoted`, the SQL standard's double quotes, a quote doubled;
 *   `identifierBacktickDoubled`, backticks, a backtick doubled; `identifierBacktickBackslash`, backticks, a backtick
 *   and a backslash each escaped with a backslash; `identifierBracket`, square brackets, a closing bracket doubled.
 * - `placeholder`: `placeholderDollar` (`$1`), `placeholderQuestion` (`?`), `placeholderColon` (`:1`) and
 *   `placeholderAtP` (`@p1`).
 * - `binaryLiteral`: `binaryStandardHex` (`X'0102'`), `binaryZeroX` (`0x0102`), `binaryBinaryHex` (`BX'0102'`),
 *   `binaryPgBytea` (`'\x0102'::bytea`), `binaryHexToRaw` (`HEXTORAW('0102')`), `binaryUnhex` (`unhex('0102')`) and
 *   `binaryTextBackslash`, the `\x0102` text as a literal quoted as `literalBackslash` quotes it.
 *
 * A frozen record of frozen lists, so no importer changes it for another and `includes` never answers an inherited
 * member such as `toString`.
 */
export const SHARED_SQL_WRITING_FUNCTIONS = Object.freeze({
  escapeLiteral: Object.freeze([
    "literalBackslash",
    "literalDoubleAndBackslash",
    "literalStandard",
    "literalUnicode",
  ] as const),
  unescapeLiteral: Object.freeze([
    "unquoteBackslash",
    "unquoteDoubleAndBackslash",
    "unquoteStandard",
    "unquoteUnicode",
  ] as const),
  quoteIdentifier: Object.freeze([
    "identifierBacktickBackslash",
    "identifierBacktickDoubled",
    "identifierBracket",
    "identifierDoubleQuoted",
  ] as const),
  placeholder: Object.freeze([
    "placeholderAtP",
    "placeholderColon",
    "placeholderDollar",
    "placeholderQuestion",
  ] as const),
  temporalLiteral: Object.freeze([] as const),
  insertDocuments: Object.freeze([] as const),
  boundEdit: Object.freeze([] as const),
  binaryLiteral: Object.freeze([
    "binaryBinaryHex",
    "binaryHexToRaw",
    "binaryPgBytea",
    "binaryStandardHex",
    "binaryTextBackslash",
    "binaryUnhex",
    "binaryZeroX",
  ] as const),
  rewriteDeclared: Object.freeze([] as const),
  declareFromSample: Object.freeze([] as const),
  typedLiteral: Object.freeze([] as const),
  columnWriters: Object.freeze([] as const),
  createTableKeyClause: Object.freeze([] as const),
});

/** A function slot of `sqlWriting`, by the key `SHARED_SQL_WRITING_FUNCTIONS` states it under. */
export type SqlWritingSlot = keyof typeof SHARED_SQL_WRITING_FUNCTIONS;

/** The names of Studio's shared SQL writing functions at slot `S`; `never` for a slot that lists none. */
export type SharedSqlWritingFunction<S extends SqlWritingSlot> = (typeof SHARED_SQL_WRITING_FUNCTIONS)[S][number];
