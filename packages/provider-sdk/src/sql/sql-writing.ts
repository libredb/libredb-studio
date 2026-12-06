/**
 * Studio's shared SQL writing functions: their vocabulary, `SHARED_SQL_WRITING_FUNCTIONS`, and below it one function
 * under each name the vocabulary lists, with `binaryText`, the byte text the binary literal forms cut their hex from.
 * Studio's SQL writing function table binds each by its name for every engine whose declaration names it, and a
 * provider package imports the same functions from `@libredb/provider-sdk/sql`, so the two write one text for one SDK
 * version: a package bundles its own copy of the SDK.
 * The module imports nothing.
 */

/**
 * The vocabulary of Studio's shared SQL writing functions (docs/providers/CONTRACT.md, clause S-16): for each function
 * slot of an engine declaration's `sqlWriting`, the names of the functions Studio holds for every engine alike, which
 * a declaration names at that slot and Studio binds with no engine. A package's engine names only these, but at the
 * slots of `PACKAGE_SQL_WRITING_SLOTS`, where it may also name a function of its own; admission refuses any other name
 * by its slot.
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

/**
 * The SQL writing slots at which a package's engine may name a function of its own besides a shared one: the typed
 * literal and the type read from a sample of the result export's SQL forms, the bound edit of the inline edit, and the
 * key clause of the result export's CREATE TABLE (`export.createTableKey.clause`).
 * Studio calls such a function on its server only, through the package's function table (its slots under
 * `/sqlWriting` in the SDK's `FUNCTION_TABLE_SLOTS`), since the browser never runs package code: the result export's
 * SQL forms and the inline edit's bound values of such an engine are written by Studio's server. A name at one of these
 * slots that is a shared name at it binds the shared function; any other name is the package's own, which its function
 * table exports, and may not equal a shared name of another slot. Frozen.
 */
export const PACKAGE_SQL_WRITING_SLOTS = Object.freeze([
  "typedLiteral",
  "declareFromSample",
  "boundEdit",
  "createTableKeyClause",
] as const);

/** A slot of `sqlWriting` at which a package's engine may name a function of its own. */
export type PackageSqlWritingSlot = (typeof PACKAGE_SQL_WRITING_SLOTS)[number];

/** The names of Studio's shared SQL writing functions at slot `S`; `never` for a slot that lists none. */
export type SharedSqlWritingFunction<S extends SqlWritingSlot> = (typeof SHARED_SQL_WRITING_FUNCTIONS)[S][number];

// The quote is doubled and a backslash is ordinary data.
export const literalStandard = (text: string): string => `'${text.replace(/'/g, "''")}'`;

// Same escaping as `literalStandard`, plus the `N` prefix that decides which character set
// the server reads the escaped text in: without it the characters are not Unicode at all.
export const literalUnicode = (text: string): string => `N${literalStandard(text)}`;

// The backslash goes first in both remaining forms: doubling it afterwards would also
// double the one just added in front of a quote. A value ending in `\` would otherwise
// escape the closing quote and everything after it would be read as SQL (issue #290).

// The quote is doubled, and a backslash escapes, so it has to be doubled too.
export const literalDoubleAndBackslash = (text: string): string =>
  `'${text.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

// Every escape is spelled with a backslash, including the quote; doubling is not part of the grammar.
export const literalBackslash = (text: string): string => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/**
 * What a backslash escape decodes to in the dialects that have them.
 *
 * `\%` and `\_` are the documented exceptions: MySQL keeps BOTH characters, because the
 * pair exists for `LIKE` and not for the string. Anything not named here decodes to the
 * escaped character itself.
 */
const BACKSLASH_ESCAPES: Readonly<Record<string, string>> = {
  "0": "\u0000",
  b: "\b",
  n: "\n",
  r: "\r",
  t: "\t",
  Z: "\u001a",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "%": "\\%",
  _: "\\_",
};

interface QuotedGrammar {
  /** The literal may carry an `N` prefix, which is part of what is read. */
  readonly nPrefix: boolean;
  /** A doubled quote is one quote. */
  readonly doubles: boolean;
  /** A backslash escapes the next character. */
  readonly backslashes: boolean;
}

/**
 * The value inside a single-quoted literal, or `undefined` when `literal` is not exactly one.
 *
 * The `undefined` answer is half the contract, not an error path. A catalog that reports a
 * default as the expression AS WRITTEN hands its reader string literals and bare
 * expressions through the same column, so "is this one literal" is the question the caller
 * needs answered, and the answer has to come from the grammar. A literal that CLOSES before
 * the end of the text is not one literal: `'a' = 'b'` is an expression, and stripping its
 * outer quotes would produce `a' = 'b`, a value nobody wrote.
 *
 * One left-to-right scan rather than a chain of replaces. The writers have to order their
 * two escapes, for the reason written above them; a scanner has no second pass to order.
 */
function readQuoted(literal: string, grammar: QuotedGrammar): string | undefined {
  const body = grammar.nPrefix && literal.startsWith("N") ? literal.slice(1) : literal;
  if (body.length < 2 || !body.startsWith("'")) return undefined;

  let value = "";
  let at = 1;
  while (at < body.length) {
    const char = body[at];
    if (char === "'") {
      if (grammar.doubles && body[at + 1] === "'") {
        value += "'";
        at += 2;
        continue;
      }
      // The literal closed. It is the WHOLE text only if nothing follows the closing quote.
      return at === body.length - 1 ? value : undefined;
    }
    if (grammar.backslashes && char === "\\" && at + 1 < body.length) {
      const escaped = body[at + 1] as string;
      value += BACKSLASH_ESCAPES[escaped] ?? escaped;
      at += 2;
      continue;
    }
    value += char;
    at += 1;
  }
  // Ran off the end without closing, which a trailing backslash is one way to do.
  return undefined;
}

export const unquoteStandard = (literal: string): string | undefined =>
  readQuoted(literal, { nPrefix: false, doubles: true, backslashes: false });

export const unquoteUnicode = (literal: string): string | undefined =>
  readQuoted(literal, { nPrefix: true, doubles: true, backslashes: false });

export const unquoteDoubleAndBackslash = (literal: string): string | undefined =>
  readQuoted(literal, { nPrefix: false, doubles: true, backslashes: true });

export const unquoteBackslash = (literal: string): string | undefined =>
  readQuoted(literal, { nPrefix: false, doubles: false, backslashes: true });

// Each identifier form doubles (or escapes) its own closing quote character, so a name
// holding it cannot end the quoted span and leave the rest to be parsed as statement text.

// The SQL standard form.
export const identifierDoubleQuoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;

// A backtick name, a doubled backtick inside it, and a backslash as data.
export const identifierBacktickDoubled = (name: string): string => `\`${name.replace(/`/g, "``")}\``;

// A backtick name escaped inside with a backslash; a doubled backtick is not an escape there, it ends the name.
export const identifierBacktickBackslash = (name: string): string =>
  `\`${name.replace(/\\/g, "\\\\").replace(/`/g, "\\`")}\``;

export const identifierBracket = (name: string): string => `[${name.replace(/]/g, "]]")}]`;

export const placeholderDollar = (position: number): string => `$${position}`;

export const placeholderQuestion = (): string => "?";

export const placeholderColon = (position: number): string => `:${position}`;

export const placeholderAtP = (position: number): string => `@p${position}`;

/**
 * Every byte of `bytes` as hex. What the detail sheet and the exported file write.
 *
 * The text is lowercase hex behind `\x`: the escape form a `bytea` column's own
 * output uses, so it is recognisable on sight and can be pasted back into a
 * statement. Base64 is shorter and neither.
 */
export function binaryText(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `\\x${hex}`;
}

// The binary literal forms, one per spelling an engine reads a binary value in. There is
// no portable spelling, so each engine names its form. The hex comes from `binaryText`,
// minus the `\x` prefix that is Postgres's own spelling rather than every dialect's;
// sharing that function is what keeps the file and the screen showing the same bytes. It
// is `[0-9a-f]*` by construction, so interpolating it needs no quoting: there is no
// character in it that could end the literal it sits in (#290).

/** The hex digits of `bytes`, without the `\x` prefix. */
function hexDigits(bytes: Uint8Array): string {
  return binaryText(bytes).slice(2);
}

/** `X'0102'`, the SQL standard's binary string literal. */
export const binaryStandardHex = (bytes: Uint8Array): string => `X'${hexDigits(bytes)}'`;

/** `0x0102`, for the dialects that reject `X'...'`. */
export const binaryZeroX = (bytes: Uint8Array): string => `0x${hexDigits(bytes)}`;

/**
 * `BX'0102'`, Db2's binary string literal. Db2 parses `X'...'` too, but as a CHARACTER
 * string (FOR BIT DATA), which a `BLOB` or a `VARBINARY` column refuses.
 */
export const binaryBinaryHex = (bytes: Uint8Array): string => `BX'${hexDigits(bytes)}'`;

/**
 * `'\x0102'::bytea`. Postgres's `X'...'` is a BIT STRING, not bytea, and there is no cast
 * between the two: measured on 18.4, `SELECT pg_typeof(X'0102')` answers `bit` and `SELECT
 * X'0102'::bytea` is `ERROR: cannot cast type bit to bytea`. The hex-input form is what
 * remains, and it is written as a PLAIN literal rather than `E'\\x...'` because it survives
 * `standard_conforming_strings` in both positions: with the setting `off`, `SELECT
 * length('\x0102deadbeef'::bytea)` still answers 6.
 */
export const binaryPgBytea = (bytes: Uint8Array): string => `'${binaryText(bytes)}'::bytea`;

/**
 * `HEXTORAW('0102')`. Oracle parses neither of the two literal forms (`SELECT
 * rawtohex(x'0102') FROM dual` is `ORA-00907`), so the conversion function is the literal.
 * `HEXTORAW('')` is NULL, which is also what Oracle stores for a zero-length RAW, so the
 * empty case needs no special spelling.
 */
export const binaryHexToRaw = (bytes: Uint8Array): string => `HEXTORAW('${hexDigits(bytes)}')`;

/** `unhex('0102')`, for the same reason as `binaryHexToRaw`, for ClickHouse, whose byte container is `String`. */
export const binaryUnhex = (bytes: Uint8Array): string => `unhex('${hexDigits(bytes)}')`;

/**
 * The `\x...` text quoted as a string, for a dialect with no binary value at all. SQL++ is
 * JSON, and JSON has no byte type; the least-wrong option is the same `\x...` text every
 * other surface shows, so a reader can at least decode it by hand. Quoted with
 * `literalBackslash`, the escape both engines on this form use.
 */
export const binaryTextBackslash = (bytes: Uint8Array): string => literalBackslash(binaryText(bytes));
