/**
 * InfluxQL quoting (C6, E6).
 *
 * Pure. Every InfluxQL text the package writes (tree reads, introspection, the tree click and
 * Generate Query) builds a name with `quoteInfluxqlIdentifier`, a literal with
 * `quoteInfluxqlString` and a measurement source with `influxqlSource`, so what the user clicked
 * reaches the server as one token holding exactly that value. A name is always double-quoted, even
 * when a bare word would do, so a name that happens to be a keyword needs no special case.
 *
 * The influxql scanner knows exactly four escapes inside a quoted token: `\n`, `\\`, `\"` and `\'`
 * (DECISIONS I8 C1). A backslash and the token's own quote are escaped; a newline is written as the
 * two characters `\n`, because the scanner ends a quoted token at a raw newline and reads `\n` back
 * as one. Every other C0 control (a tab and a carriage return included) and DEL has no escape in the
 * scanner, and the read policy (C2) refuses raw control characters, so a value holding one is refused:
 * a quoted value the package writes never carries a raw control character. The contract refuses a tab too,
 * although the scanner would read one back unchanged.
 * Non-ASCII characters are data inside quotes and pass unchanged.
 *
 * A name holding a character the editor cannot show (`INVISIBLE_CHARACTER`) is the one exception: the text is shown to
 * the person and run as shown, so Studio's request check refuses a request holding one. A measurement is then named by
 * an anchored regular expression whose every character outside `[A-Za-z0-9_]` is written as RE2's `\x{HEX}`
 * (`influxqlMeasurement`), which matches that one name and is drawn in visible characters; a database has no such form,
 * since InfluxQL names a database only by an identifier, so a source naming one is refused (`influxqlSource`).
 */

/** A value holding a control character the scanner has no escape for; the message names the character class, never the value. */
export class InfluxqlQuoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InfluxqlQuoteError";
    Object.setPrototypeOf(this, InfluxqlQuoteError.prototype);
  }
}

const UNESCAPABLE_CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F]/;

/**
 * A character the editor cannot show, which Studio's request check refuses in a request (the SDK's
 * `checkFunctionAnswer`): a C1 control, U+0080 to U+009F, a format character of Unicode category Cf (a soft hyphen, a
 * zero width character, a bidirectional mark, embedding, override or isolate among them), and the line and paragraph
 * separators. A C0 control and DEL are the quoter's refusal (`UNESCAPABLE_CONTROL`), and a newline its escape.
 */
const INVISIBLE_CHARACTER = /[\u0080-\u009F\p{Cf}\u2028\u2029]/u;

/** A character an RE2 pattern may hold as itself: anything else is written as `\x{HEX}`. */
const PATTERN_LITERAL = /^[A-Za-z0-9_]$/;
const IDENTIFIER_ESCAPED = /[\\"\n]/g;
const STRING_ESCAPED = /[\\'\n]/g;

function escapeQuoted(value: string, escaped: RegExp, what: string): string {
  if (UNESCAPABLE_CONTROL.test(value)) {
    throw new InfluxqlQuoteError(
      `An InfluxQL ${what} cannot hold a control character other than a newline (U+0000 to U+001F, or U+007F), because the InfluxQL scanner has no escape for it.`,
    );
  }
  return value.replace(escaped, (character) => (character === "\n" ? "\\n" : `\\${character}`));
}

/** Always double-quoted; `\` becomes `\\`, `"` becomes `\"`, a newline becomes `\n`. Throws on another C0 control or DEL. */
export function quoteInfluxqlIdentifier(name: string): string {
  return `"${escapeQuoted(name, IDENTIFIER_ESCAPED, "name")}"`;
}

/** Single-quoted; `\` becomes `\\`, `'` becomes `\'`, a newline becomes `\n`. Throws on another C0 control or DEL. */
export function quoteInfluxqlString(value: string): string {
  return `'${escapeQuoted(value, STRING_ESCAPED, "string")}'`;
}

/**
 * A measurement as a source names it: double-quoted (`quoteInfluxqlIdentifier`), or, where it holds a character the
 * editor cannot show, as `/^...$/`, an anchored RE2 pattern whose every character outside `[A-Za-z0-9_]` is
 * `\x{HEX}`, its code point in upper-case hexadecimal, so the pattern holds no `/` and no metacharacter of its own and
 * matches exactly the one name. A measurement source takes a pattern wherever it takes a name (FROM, a retention
 * policy's measurement, SHOW TAG VALUES FROM). Measured live on InfluxDB 1.11.8 and 2.7.12 (#3136): each such pattern,
 * bare or database-qualified, answers exactly its one measurement's rows, while the same pattern unanchored or with
 * an unescaped dot matches other measurements as well.
 */
export function influxqlMeasurement(measurement: string): string {
  if (!INVISIBLE_CHARACTER.test(measurement)) return quoteInfluxqlIdentifier(measurement);
  const pattern = [...measurement]
    .map((character) =>
      PATTERN_LITERAL.test(character)
        ? character
        : `\\x{${(character.codePointAt(0) as number).toString(16).toUpperCase()}}`,
    )
    .join("");
  return `/^${pattern}$/`;
}

/**
 * A database as a statement names it, double-quoted (`quoteInfluxqlIdentifier`). InfluxQL names a database by no
 * pattern, so one holding a character the editor cannot show is refused with `InfluxqlQuoteError`, as the quoter refuses
 * a name it cannot write. Measured live (#3136): 1.11.8 refuses such a database or retention policy name at creation,
 * and on 2.7.12 only a bucket's virtual DBRP mapping can carry one, which no visible form names.
 */
export function influxqlDatabase(database: string): string {
  if (INVISIBLE_CHARACTER.test(database)) {
    throw new InfluxqlQuoteError(
      "An InfluxQL database name holding a character the editor cannot show (a C1 control, a format character or a line or paragraph separator) has no visible form, since InfluxQL names a database by no pattern.",
    );
  }
  return quoteInfluxqlIdentifier(database);
}

/**
 * `"db".."m"`: the database's default retention policy (S1-measured on 1.13.1, 2.9.1 and 3.12.0,
 * SPEC 5.8), so a tree-opened tab always names its database in the text. The database is `influxqlDatabase`'s and the
 * measurement `influxqlMeasurement`'s.
 */
export function influxqlSource(database: string, measurement: string): string {
  return `${influxqlDatabase(database)}..${influxqlMeasurement(measurement)}`;
}
