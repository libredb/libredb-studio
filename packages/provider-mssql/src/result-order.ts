/**
 * Whether a statement's OWN result is ordered: a copy of Studio's reader (src/lib/sql/result-order.ts at 99045ca7a),
 * which the package holds since it imports nothing from Studio, over the SDK's span and word readers.
 *
 * The grid asks this to decide whether to state, once, that order across pages is not
 * guaranteed (#816). Studio will not inject, require or suggest an `ORDER BY` to make
 * pagination work - on a table of millions of rows a sort can be fatal and paying for it
 * is the user's call - so an unordered query paginates like any other, and the only thing
 * owed to the reader is that it does not pretend to be the ordered case.
 *
 * A regex is the wrong instrument here for the reason this folder has now recorded five
 * times over (#275, #280, #287, #292, #294): `/\bORDER\s+BY\b/i` matches text the
 * statement merely CONTAINS. Every one of these is a false positive, and each would
 * silence a notice that ought to show:
 *
 *   SELECT * FROM t WHERE note = 'ORDER BY id'     -- inside a literal
 *   SELECT * FROM t -- ORDER BY id                 -- inside a comment
 *   SELECT * FROM "ORDER BY id"                    -- a quoted identifier
 *   SELECT * FROM (SELECT id FROM t ORDER BY id) s -- an inner sort, discarded above it
 *   SELECT row_number() OVER (ORDER BY a) FROM t   -- a window's sort, not the result's
 *
 * So this walks the statement the way the limiter (./limiter) and the SDK's `operative-keyword.ts` do:
 * `readSqlSpan` for the runs that are not code, `readSqlWord` for the words that are, and
 * a paren depth so only an ordering at the OUTER level counts. The caller hands the
 * connection's dialect's grammar, as `readSqlSpan`'s callers do, because which runs are
 * not code is the dialect's answer for `#` and for `[…]` (#292); only its span facts
 * (`SqlSpanGrammar`) are read, so a reader handed them as data reads as one handed the
 * whole grammar. No grammar is the compatibility default.
 */

import { DEFAULT_SQL_GRAMMAR, readSqlSpan, readSqlWord, type SqlSpanGrammar } from "@libredb/provider-sdk/sql";

export function hasResultOrder(sql: string, grammar: SqlSpanGrammar = DEFAULT_SQL_GRAMMAR): boolean {
  let depth = 0;
  /**
   * True when the previous CODE word was an outer-level `ORDER`.
   *
   * The depth is checked when this is SET, not when `BY` is read, and that is the only
   * place it can be checked: the two words are only a pair when nothing but trivia sits
   * between them, and a paren between them clears the flag on its own.
   */
  let sawOrder = false;
  let i = 0;

  while (i < sql.length) {
    const span = readSqlSpan(sql, i, grammar);
    if (span !== null) {
      // Trivia may sit between `ORDER` and `BY` - a newline, or a comment written
      // between the two words - so only a span that is part of the statement's own text
      // breaks the pair.
      if (span.kind !== "whitespace" && span.kind !== "line-comment" && span.kind !== "block-comment") {
        sawOrder = false;
      }
      i = span.end;
      continue;
    }

    const word = readSqlWord(sql, i);
    if (word !== null) {
      if (sawOrder && word.text === "BY") return true;
      sawOrder = depth === 0 && word.text === "ORDER";
      i = word.end;
      continue;
    }

    if (sql[i] === "(") depth++;
    // Clamped at zero: an unbalanced `)` in a statement the user is still typing would
    // otherwise drive the depth negative and read the next subquery's ordering as the
    // result's own, which is the one direction that puts a false reassurance on screen.
    if (sql[i] === ")" && depth > 0) depth--;
    sawOrder = false;
    i++;
  }

  return false;
}
