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
 * comment costs a statement nobody checked.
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
 * Whether `sql`, read under `grammar`, carries an executable comment anywhere in its own text. The characters inside
 * a string, a quoted name or another comment open nothing. One that never closes counts as readily as a closed one:
 * its opening is all this asks about.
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
    index = span.end;
  }
  return false;
}
