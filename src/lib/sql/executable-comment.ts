/**
 * An executable comment is read as the code it is.
 *
 * It is a comment to every reader in `src/lib/sql` and CODE to the server that runs it, so a reader that skips it as
 * trivia is reading a different statement than the one that will run. There are two spellings:
 *
 * - `/*! … *\/`, with or without a version number after the `!`, on a wire-compatible family of servers. Measured on
 *   one of them, `SELECT count(*) FROM products /*! , orders *\/` is a two-table read.
 * - `/*M! … *\/` on one wire-compatible server only, which reaches Studio through another engine's type id because
 *   that is the documented way to connect to it. Measured on one release of it, the same statement written `/*M!` is
 *   a two-table read there and an ordinary comment on the other server, and that server's dump tool emits the form
 *   itself, so a pasted dump carries it as a matter of course. Lowercase `/*m!` is a plain comment on both.
 *
 * Read for every dialect rather than only the two: a `/*!` written for another engine is a comment that happens to
 * start with an exclamation mark, and reading it as code costs a refusal or a confirmation, where reading code as a
 * comment costs a statement nobody checked. The same rule decides every span the readings disagree about: where the
 * grammar a check reads and a server of the connection's type could disagree about whether an opener is hidden, it is
 * read as not hidden (`hasExecutableComment`).
 *
 * The escaped comment delimiters above are an artifact of writing SQL comments inside a JSDoc block; the real syntax
 * has no backslash.
 */

import { readSqlSpan, type SqlSpan, type SqlSpanGrammar } from "./spans";

/** What a block comment opens with to be code to the server. Case matters: `/*m!` is a plain comment. */
const EXECUTABLE_COMMENT_OPENINGS: readonly string[] = Object.freeze(["/*!", "/*M!"]);

/** Whether `span`, read at `index` of `sql`, is an executable comment. */
export function opensExecutableComment(sql: string, index: number, span: SqlSpan): boolean {
  return span.kind === "block-comment" && EXECUTABLE_COMMENT_OPENINGS.some((opening) => sql.startsWith(opening, index));
}

/**
 * Whether the `--` at `index` of `sql` is followed by a space or a control character, or by nothing.
 *
 * Some servers open a `--` comment only there, and read `--x` as two minus signs. A space or a control character, and
 * nothing else: deliberately NOT `\s`, which is JavaScript's set and is wider than the engine's, since it also matches
 * U+00A0, U+1680, U+2000..U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF. Measured on one wire-compatible
 * server, every one of those is an IDENTIFIER character rather than whitespace, so
 * `WHERE qty <> 5--\u00A0zz UNION SELECT … FROM zord` reads both tables there.
 */
export function dashesHaveSeparator(sql: string, index: number): boolean {
  const after = sql[index + 2];
  return after === undefined || /[ \u0000-\u001f]/.test(after);
}

/**
 * Whether `sql`, read under `grammar`, carries an executable comment anywhere in its own text. One that never closes
 * counts as readily as a closed one: its opening is all this asks about.
 *
 * The characters inside a string, a quoted name or another comment open nothing, except in the two spans a server of
 * the same connection type may not read as one, which are read on past their opening instead of skipped:
 *
 * - a `--` comment with no separator after its dashes (`dashesHaveSeparator`): two minus signs on a server that needs
 *   one, whatever the grammar in hand says, so `SELECT 1 --/*! … *\/` holds an opener there;
 * - a dollar-quoted run: a literal under a grammar that has the form, and a name or code on a server of the type that
 *   does not, so `$a$ /*! … *\/ $a$` holds an opener there. The cost is that an opener inside a dollar-quoted body
 *   counts on an engine whose body it really is.
 */
export function hasExecutableComment(sql: string, grammar: SqlSpanGrammar): boolean {
  let index = 0;
  while (index < sql.length) {
    const span = readSqlSpan(sql, index, grammar);
    if (span === null) {
      index += 1;
      continue;
    }
    if (opensExecutableComment(sql, index, span)) return true;
    if (span.kind === "dollar-string") index += 1;
    else if (span.kind === "line-comment" && sql.startsWith("--", index) && !dashesHaveSeparator(sql, index))
      index += 2;
    else index = span.end;
  }
  return false;
}
