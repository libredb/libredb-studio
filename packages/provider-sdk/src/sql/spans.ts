/**
 * Where the non-code runs of a SQL statement are: trivia and literals.
 *
 * Studio's SQL readers in its src/lib/sql/ read every statement through this module, which lived there until it
 * moved into the SDK whole, so a provider package reads a statement with the same code; a reader this prose names by
 * file name alone is one of those, or one that moved from there into this directory beside this module.
 *
 * Every one of those readers that has to answer a question about a statement's
 * STRUCTURE - where its CTE list ends, where its text ends, where it splits -
 * first has to know which characters are code. A paren written inside a comment,
 * a semicolon inside a string and a keyword inside a quoted identifier all look
 * like code to a reader that only sees characters, and each one has already cost
 * this project a bug (#275, #280, #287).
 *
 * This is deliberately a character scanner rather than a regex. The regex shape
 * for the same job backtracks catastrophically over parenthesised bodies and
 * comment runs: `leading-keyword.ts` records three measured failures in its
 * predecessors (quadratic 958ms, quadratic 852ms, and exponential 634ms on a
 * FORTY-NINE character input, the last found by CodeQL), and
 * `src/lib/db/utils/query-limiter.ts` hand-writes its semicolon strip for the same
 * reason. A scanner that advances one span at a time cannot backtrack at all.
 *
 * `statement-splitter.ts` used to inline the same scan - wound together with the
 * line counting it needs, and knowing none of the dialect facts below - and the
 * argument for leaving it alone was that the divergences only ever cost a fragment
 * its row bound. That argument was wrong about the direction: `/api/db/multi-query`
 * RUNS each fragment the splitter returns, so a boundary this module does not see is
 * a statement the operator never wrote. It reads through here now, with the caller's
 * grammar (S1), which is why the list of readers deliberately left alone is down to
 * one:
 *
 * - `preprocessSql` in `alias-extractor.ts` blanks literals with a regex that honours
 *   BACKSLASH escapes, which this module reports as undeterminable instead unless
 *   the grammar declares `backslashAlwaysEscapes` (see `readQuoted`). Its comment strip knows `--` and the block form
 *   and no dialect at all, so it does not know `//` either. Its job is autocomplete,
 *   where a wrong alias costs a suggestion; here a wrong literal boundary costs a
 *   bound on a write - or, at the splitter, a fragment that gets executed.
 *
 * This module is what every reader builds on now, new or not, so the count does not
 * grow - and a dialect fact added here reaches all of them at once. `//` is the
 * worked example: it was missing, so on Cassandra, ScyllaDB and ClickHouse the
 * splitter cut `SELECT … // note; DROP …` into a read and a bare DROP out of text
 * every one of those servers reads as ONE statement (measured 2026-08-25). One field
 * on the grammar record fixed the splitter, the confirmation gate, the row limiter
 * and the statement-end reader together.
 *
 * Where the dialects genuinely disagree about a character, the reading comes from
 * the caller's grammar record (`grammar.ts`) rather than from this file taking one
 * engine's side. A call that names no dialect keeps the reading this module had
 * before the record existed.
 */

import { DEFAULT_SQL_GRAMMAR, type SqlGrammar } from "./grammar";

/**
 * What kind of non-code run a span is.
 *
 * Callers care about the distinction in two ways: trivia (`whitespace`,
 * `line-comment`, `block-comment`) can be skipped between tokens, while the rest
 * are the statement's own text - a quoted identifier can BE a name, so a reader
 * that skipped it as trivia would misread `WITH "my cte" AS (…)`, and a
 * `subscript` sits in the middle of an expression, so a reader that took it for
 * trivia would place the statement's end before it.
 */
export type SqlSpanKind =
  | "whitespace"
  | "line-comment"
  | "block-comment"
  | "string"
  | "quoted-identifier"
  | "dollar-string"
  | "subscript";

export interface SqlSpan {
  kind: SqlSpanKind;
  /** Index one past the span's last character, so `sql.slice(index, end)` is the span. */
  end: number;
  /**
   * Whether the span reached its closing delimiter.
   *
   * `false` means the input ended inside the span, and a caller that needs to
   * know what follows it cannot: there is no "what follows". Callers deciding
   * whether to REWRITE a statement must treat that as undeterminable rather than
   * guessing - see `operative-keyword.ts`, where the guess would be a bound
   * appended to a write.
   *
   * A line comment closed by the end of the input is `true`: nothing follows it for
   * a reader over this module to be wrong about, which is the question this flag
   * answers. It is not a claim that every SERVER accepts such a statement - CQL does
   * not, measured (`… LIMIT 3 -- note` with nothing after it is "line 1:45 mismatched
   * character '<EOF>' expecting set null", and the same text plus a newline returns
   * the rows). That is a fact about where a statement may END rather than about what
   * the run is, so a caller that appends to a statement holds it itself. The one
   * caller it cost, the legacy Cassandra provider's row-limit rewrite, is gone: the
   * Cassandra package sends each statement as written (`CassandraSession.query`).
   */
  terminated: boolean;
}

/**
 * The grammar facts the span reader reads, in `SqlGrammar`'s member order: the six every grammar states and the nine
 * it may leave out, whose absence is a reading of its own. `readSqlSpan` is typed over exactly these
 * (`SqlSpanGrammar`), so a fact it read outside the list would fail the typecheck.
 *
 * They are also the record a reader in another process is handed as data, since every one is a boolean or a string
 * and a whole grammar is not JSON (its trailing limit clauses are regular expressions): the VS Code Results webview
 * reads a result's order under them (`hasResultOrder` in src/lib/sql/result-order.ts) from the open answer of the connection
 * whose rows it shows.
 */
export const SPAN_GRAMMAR_FACTS = Object.freeze([
  "hash",
  "bracket",
  "blockComment",
  "alternateQuoting",
  "doubleSlashComment",
  "backslashAlwaysEscapes",
  "tripleQuotedStrings",
  "backtickBackslashEscapes",
  "dollarTags",
  "doubleQuoteBackslashEscapes",
  "singleQuoteBackslashEscapes",
  "rawStrings",
  "hintsAreCode",
  "lineCommentBackslashContinues",
  "lineCommentEndsAtCarriageReturn",
] as const satisfies readonly (keyof SqlGrammar)[]);

/** The facts of a grammar the span reader reads (`SPAN_GRAMMAR_FACTS`). */
export type SqlSpanGrammar = Pick<SqlGrammar, (typeof SPAN_GRAMMAR_FACTS)[number]>;

/**
 * The span facts `grammar` states, in `SPAN_GRAMMAR_FACTS`' order, each as stated, frozen: a fact `grammar` leaves out
 * stays out, since its absence is the reading the span reader gives it. The record survives JSON unchanged.
 */
export function spanGrammarOf(grammar: SqlGrammar): SqlSpanGrammar {
  const span: Record<string, unknown> = {};
  for (const fact of SPAN_GRAMMAR_FACTS) {
    if (Object.hasOwn(grammar, fact)) span[fact] = grammar[fact];
  }
  return Object.freeze(span) as unknown as SqlSpanGrammar;
}

/** Whitespace as SQL counts it - the same set `String.prototype.trim` removes. */
function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
}

/** The characters that turn a `#` into a PostgreSQL operator rather than a comment. */
function isHashOperatorTail(ch: string | undefined): boolean {
  return ch === ">" || ch === "-" || ch === "#";
}

/**
 * Whether a line comment opens at `index`.
 *
 * `--` opens one in every dialect here and needs no grammar. The other two forms
 * are the grammar record's answers, and they are asked in different shapes because
 * the questions differ:
 *
 * - `#` is a DISAGREEMENT about one character. MySQL and ClickHouse open a comment
 *   on any `#`, PostgreSQL, Oracle, SQL Server and SQLite open none, and a caller
 *   that named no dialect keeps the hybrid reading this module used to apply to
 *   everyone (see `DEFAULT_SQL_GRAMMAR`).
 * - `//` is a form only CQL and ClickHouse HAVE. The other six engines refuse the
 *   characters where they stand, and PostgreSQL reads them as an operator name
 *   (`SELECT 1 // 2` is "operator does not exist: integer // integer", measured), so
 *   reading the run there would hide the rest of a line the server does not.
 *
 * A single `/` is never a run under any grammar: it is division everywhere, and the
 * `/*` opener is read after this by the block-comment branch, which is what keeps
 * the two slash forms from taking each other's text.
 */
function opensLineComment(sql: string, index: number, grammar: SqlSpanGrammar): boolean {
  const ch = sql[index];
  if (ch === "-") return sql[index + 1] === "-";
  if (ch === "/") return grammar.doubleSlashComment && sql[index + 1] === "/";
  if (ch !== "#") return false;
  if (grammar.hash === "code") return false;
  if (grammar.hash === "comment") return true;
  return !isHashOperatorTail(sql[index + 1]);
}

/**
 * The identifier alphabet, shared with `operative-keyword.ts` so the two readers
 * in one walk cannot disagree about what a name is.
 *
 * Deliberately not `\w`: an ASCII-only alphabet fails on ordinary localized names
 * (`WITH müşteri AS (SELECT 1) SELECT * FROM müşteri` is a plain read-only CTE),
 * and every name a reader cannot read costs its statement a bound. `$` is legal
 * inside identifiers in MySQL and after the first character in PostgreSQL, but it
 * is left OUT of these classes because it also closes a dollar-quote tag; the
 * caller that wants it adds it.
 */
export const IDENTIFIER_START = /[\p{L}\p{Nl}_]/u;
export const IDENTIFIER_PART = /[\p{L}\p{N}\p{Mn}\p{Pc}]/u;

/** Whether the delimiter at `at` is preceded by an odd number of backslashes. */
function hasOddBackslashRunBefore(sql: string, from: number, at: number): boolean {
  let backslashes = 0;
  let i = at - 1;
  while (i > from && sql[i] === "\\") {
    backslashes++;
    i--;
  }
  return backslashes % 2 === 1;
}

/**
 * A quoted run (`'…'`, `"…"`, `` `…` ``) where the delimiter is escaped by
 * doubling it.
 *
 * For `'` and `"`, a preceding backslash MIGHT also escape the delimiter.
 * Whether it does is a dialect setting rather than a property of the
 * text - MySQL escapes with backslashes by default, PostgreSQL does not unless the
 * literal is written `E'…'` - and the two readings put the end of the string in
 * different places, which then moves the end of every construct around it. So a
 * delimiter behind an odd backslash run is reported as UNDETERMINABLE instead of
 * guessed: `WITH t AS (SELECT '\') SELECT ') DELETE FROM users` reads as a SELECT
 * under one dialect and a DELETE under the other, and guessing the first would
 * append a bound to a DELETE. The callers that REWRITE a statement decline to,
 * so the cost there is at most an unbounded read.
 *
 * Since #297 it costs one thing more, and this rule is where the cost is largest:
 * the confirmation gate asks about text it cannot resolve rather than staying
 * silent, and `\'` is MySQL's own escape for an apostrophe, so an everyday read
 * (`… WHERE name = 'O\'Brien'`) prompts on every execute. Naming one of the shipped
 * dialects does not narrow it: `grammar.ts` carries the fact as
 * `backslashAlwaysEscapes`, and every row declares it false, MySQL included because
 * `NO_BACKSLASH_ESCAPES` in `sql_mode` changes its reading per session.
 *
 * `backslash` says which of three readings applies: `"never"` (a backslash is an
 * ordinary character), `"ambiguous"` (the undeterminable rule above) and
 * `"escapes"`, for a dialect that declares the fact, where a backslash and the
 * character after it are one escaped pair. That last reading leaves no second one
 * to disagree with, so `'it\'s'` ends where the server ends it, and a lone
 * backslash at the end of the text leaves the run unterminated. So does a
 * backslash immediately before a line feed: Databend's string token is
 * `'([^'\\]|\\.|'')*'` (`token.rs`), whose `.` excludes a line feed, so the server
 * rejects that text, and the guard refuses it first. A backslash before a
 * carriage return is still a pair, since `.` matches one.
 */
/**
 * A `[…]` quoted identifier, whose closing bracket is escaped by doubling.
 *
 * Separate from `readQuoted` because that reader's delimiter opens and closes the
 * span, and reusing it would read `[` as the closer too. No dialect gives a
 * backslash meaning inside these, so one before the closing bracket is part of the
 * name.
 */
function readBracketed(sql: string, index: number): SqlSpan {
  let i = index + 1;

  while (i < sql.length) {
    if (sql[i] === "]") {
      // A doubled closing bracket is how SQL Server writes a `]` inside a name.
      if (sql[i + 1] === "]") {
        i += 2;
        continue;
      }
      return { kind: "quoted-identifier", end: i + 1, terminated: true };
    }
    i++;
  }

  return { kind: "quoted-identifier", end: sql.length, terminated: false };
}

/**
 * A `[…]` array literal or subscript, which NESTS and escapes nothing.
 *
 * The other reading of these characters (`readBracketed`) is a name, and the two
 * disagree about the same text in both directions, which is why the grammar record
 * picks between them rather than one scan trying to serve both: a `]` written
 * inside a string ends a NAME (that is the whole point of `[a--b]`) and does not
 * end a subscript, and a doubled `]` escapes inside a name and closes a nested
 * array. Reaching into `readSqlSpan` for what a run CONTAINS is safe here for the
 * same reason it would be wrong there - a subscript's contents are code, a name's
 * are characters of the name.
 *
 * Depth is counted rather than matched, and both brackets are consumed before the
 * span reader is asked, so the recursion is exactly one level deep and the scan
 * still advances one span or one character at a time - it cannot backtrack.
 */
function readSubscripted(sql: string, index: number, grammar: SqlSpanGrammar): SqlSpan {
  let depth = 0;
  let i = index;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "[") {
      depth++;
      i++;
      continue;
    }
    if (ch === "]") {
      depth--;
      i++;
      if (depth === 0) return { kind: "subscript", end: i, terminated: true };
      continue;
    }

    const inner = readSqlSpan(sql, i, grammar);
    if (inner !== null) {
      // A run cannot be more certain than what it contains: an unterminated literal
      // inside means the closing bracket cannot be found, only guessed at, and a
      // guess here puts the statement's end inside a literal. Every span kind in
      // this module currently ends an unterminated run at the input's end, so
      // falling through the loop would reach the same record - this says the reason
      // locally rather than resting on that coincidence, and it is what keeps the
      // answer right if a future span kind ever ends BEFORE the input does.
      if (!inner.terminated) return { kind: "subscript", end: sql.length, terminated: false };
      i = inner.end;
      continue;
    }
    i++;
  }

  return { kind: "subscript", end: sql.length, terminated: false };
}

/**
 * A block comment under a grammar that NESTS: `/* a /* b *\/ c *\/` is one run.
 *
 * Depth is counted rather than matched, and both characters of every delimiter are
 * consumed before the next look, so `/*\/` is one opener and no closer (the shared
 * slash belongs to the opener) and the scan cannot see a delimiter twice. It is a
 * single forward pass over the comment, so it stays linear on an adversarial nest -
 * the property `leading-keyword.ts` records three measured regex failures for.
 *
 * Nothing inside a comment is a literal, here or in the engines this reads for: a
 * `/*` written inside quotes in comment text is still an opener and a `*\/` inside
 * them still closes. Looking for literals in there is the plausible wrong fix - it
 * would make `/* it's /* deep *\/ still *\/` unterminated - so a fixture pins it.
 *
 * A run whose depth never returns to zero is reported undeterminable rather than
 * closed at the last delimiter it saw. That is the fail-safe direction this module
 * keeps everywhere: it costs the statement its bound (an over-large read) and, since
 * #297, a confirmation prompt - where the guess would hide a write behind text the
 * reader claimed to have read.
 *
 * Where `hintsAreCode` holds, a `/*+` inside the run opens no level: Spark refuses a nested comment that starts with
 * `/*+`, so those characters are comment text and the first `*\/` after them closes the level it is in.
 */
function readNestedBlockComment(sql: string, index: number, hintsAreCode = false): SqlSpan {
  let depth = 0;
  let i = index;

  while (i + 1 < sql.length) {
    if (sql[i] === "/" && sql[i + 1] === "*") {
      if (hintsAreCode && sql[i + 2] === "+") {
        i += 3;
        continue;
      }
      depth++;
      i += 2;
      continue;
    }
    if (sql[i] === "*" && sql[i + 1] === "/") {
      depth--;
      i += 2;
      if (depth === 0) return { kind: "block-comment", end: i, terminated: true };
      continue;
    }
    i++;
  }

  return { kind: "block-comment", end: sql.length, terminated: false };
}

/**
 * The closer Oracle pairs with an alternate-quote opener, or the opener itself.
 *
 * From node-oracledb's own SQL tokenizer (`lib/thin/statement.js`,
 * `_parseQstring`): the four bracket forms close with their partner, and every
 * other delimiter closes with itself.
 */
const ALTERNATE_QUOTE_CLOSERS: Record<string, string> = { "[": "]", "{": "}", "(": ")", "<": ">" };

/**
 * The length of an alternate-quote tag at `index`, or 0 when none opens there.
 *
 * `q'` and `Q'` open one, and the same form spelled `nq'` / `NQ'` (any case
 * mixture) is the national-character-set literal - Oracle's SQL Language
 * Reference gives `nq'#…#'` as the NCHAR/NVARCHAR2 spelling. Both are read,
 * because the body rules are identical and reading only one of them would leave
 * the other's body walked as code, which is the defect this branch exists to fix.
 */
function measureAlternateQuoteTag(sql: string, index: number): number {
  let i = index;
  if (sql[i] === "n" || sql[i] === "N") i++;
  if (sql[i] !== "q" && sql[i] !== "Q") return 0;
  if (sql[i + 1] !== "'") return 0;
  return i + 2 - index;
}

/**
 * An Oracle alternate-quoted literal: `q'{it's}'`, `Q'<body>'`, `nq'!body!'`.
 *
 * The delimiter after the tag opens the body and the matching one FOLLOWED BY a
 * quote closes it, which is what lets the body carry apostrophes - and the
 * delimiter character itself (`q'{a}b}'` is one literal) - with nothing escaped.
 * So there is no doubling rule and no backslash question here: the search is for
 * the two characters that end it.
 *
 * Any character may be the delimiter, which needs no check of its own: Oracle
 * refuses a whitespace delimiter where this reads a literal - and an opaque span
 * moves the reading around it, so such a body can also swallow a `)` or a write
 * keyword - but only in text Oracle rejects outright, so nothing that reaches a
 * server depends on it. Half of a surrogate pair can never match its own closer, so
 * that body reads as unterminated: the answer that costs a bound rather than
 * misplacing one.
 */
function readAlternateQuoted(sql: string, index: number, tagLength: number): SqlSpan {
  const body = index + tagLength + 1;
  const opener = sql[index + tagLength];
  // The tag at the very end of the input: no delimiter, so nothing can close it.
  if (opener === undefined) return { kind: "string", end: sql.length, terminated: false };

  const close = sql.indexOf(`${ALTERNATE_QUOTE_CLOSERS[opener] ?? opener}'`, body);
  if (close === -1) return { kind: "string", end: sql.length, terminated: false };
  return { kind: "string", end: close + 2, terminated: true };
}

/**
 * Whether the character before `index` continues a word, i.e. `index` is inside
 * one.
 *
 * Only the alternate-quote tag and the raw-string prefix need this: they are the
 * spans that open on an identifier character. Oracle's lexer reads a name greedily,
 * so `freq'x'` there is a name followed by an ordinary string, and without the
 * check the two kinds of SQL reader would disagree about such text as
 * well - the ones that read whole words step over the name and never ask here,
 * while the ones that walk character by character would ask at its last letter.
 * Two readings of one construct is what these readers exist to stop.
 *
 * For the alternate-quote tag, node-oracledb's tokenizer has no equivalent check
 * (it parses a q-string at any `'` preceded by `q`/`Q`), so this is deliberately
 * stricter than the driver and closer to the server. What it excludes there is
 * text no dialect here accepts, and it excludes it in the safe direction: an
 * ordinary string reading, as today. For the raw-string prefix, Spark's lexer
 * takes the longest token, so an `r` inside a name belongs to the name and the
 * quote after it opens an ordinary escaping literal.
 *
 * `wholeCodePoint` reads the code point before `index` instead of one UTF-16
 * unit, so a letter outside the Basic Multilingual Plane counts as the letter it
 * is; the raw-string prefix passes it, and the alternate-quote tag keeps the
 * one-unit read.
 */
function continuesWord(sql: string, index: number, wholeCodePoint = false): boolean {
  const before = wholeCodePoint ? codePointBefore(sql, index) : sql[index - 1];
  return before !== undefined && (IDENTIFIER_PART.test(before) || before === "$");
}

/**
 * The code point that ends at `index`: a surrogate pair whole, any other code unit alone, `undefined` at the start.
 * Read off the two code units rather than by splitting the text before `index` into code points, which allocated an
 * array at every `r` of a Spark text and was most of the cost of reading one.
 */
function codePointBefore(sql: string, index: number): string | undefined {
  const last = sql.charCodeAt(index - 1);
  if (index >= 2 && last >= 0xdc00 && last <= 0xdfff) {
    const first = sql.charCodeAt(index - 2);
    if (first >= 0xd800 && first <= 0xdbff) return sql.slice(index - 2, index);
  }
  return sql[index - 1];
}

/**
 * A triple-quoted literal (`'''…'''`, `"""…"""`), which runs to the next unescaped triple of the same quote. A backslash
 * escapes the character after it, a line feed inside is ordinary text, and a lone or doubled quote does not close it.
 */
function readTripleQuoted(sql: string, index: number, quote: string, kind: SqlSpanKind): SqlSpan {
  const closer = quote.repeat(3);
  let i = index + 3;

  while (i < sql.length) {
    if (sql[i] === "\\") {
      i += 2;
      continue;
    }
    if (sql.startsWith(closer, i)) return { kind, end: i + 3, terminated: true };
    i++;
  }

  return { kind, end: sql.length, terminated: false };
}

function readQuoted(
  sql: string,
  index: number,
  quote: string,
  kind: SqlSpanKind,
  backslash: "never" | "ambiguous" | "escapes",
): SqlSpan {
  let i = index + 1;

  while (i < sql.length) {
    if (backslash === "escapes" && sql[i] === "\\") {
      if (sql[i + 1] === "\n") break;
      i += 2;
      continue;
    }
    if (sql[i] === quote) {
      // The backslash question is asked BEFORE the doubling rule, because the two
      // meet: `\''` is how a MySQL string ending in an apostrophe is written, and
      // testing the doubling first consumes both quotes and never reaches the
      // ambiguity. Asking first also makes the invariant provable - the two
      // readings can diverge ONLY at a delimiter behind an odd backslash run,
      // since everywhere else both consume identically and both honour doubling -
      // so `terminated: true` here is a dialect-independent answer.
      if (backslash === "ambiguous" && hasOddBackslashRunBefore(sql, index, i)) {
        return { kind, end: sql.length, terminated: false };
      }
      // A doubled delimiter is an escape, not the end. Reading it as the end is
      // how "find the next quote" scanners lose track of the rest of the
      // statement - and a run of quotes is ALL escapes, so it never closes.
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return { kind, end: i + 1, terminated: true };
    }
    i++;
  }

  return { kind, end: sql.length, terminated: false };
}

/**
 * The length of a PostgreSQL dollar-quote tag at `index` (`$$`, `$fn$`), or 0
 * when this `$` opens no tag.
 *
 * The tag body follows identifier rules - the same ones names follow, non-ASCII
 * included - which is what keeps a positional parameter (`$1`) and a bare `$` out
 * of it. A dialect that opts out of the tagged form (`dollarTags: false`) still
 * measures here, and `readSqlSpan` reads a tag longer than `$$` as code.
 */
function measureDollarTag(sql: string, index: number): number {
  let i = index + 1;

  if (sql[i] !== "$") {
    if (i >= sql.length || !IDENTIFIER_START.test(sql[i])) return 0;
    i++;
    while (i < sql.length && IDENTIFIER_PART.test(sql[i])) i++;
    if (sql[i] !== "$") return 0;
  }

  return i + 1 - index;
}

/**
 * The trivia or literal run starting at `index`, or `null` when code starts there
 * (including when `index` is past the end of the input).
 *
 * Callers walk a statement by asking at every position: is this a span? If yes,
 * jump to `end`; if no, this character is the statement's own code.
 *
 * `grammar` is the dialect's reading of the characters the engines disagree about.
 * Omitting it is a real answer, not a missing one: it means "no dialect was
 * named", and the compatibility default applies.
 *
 * Pass the whole statement, not a suffix of it: the alternate-quote, raw-string and hint
 * branches look at the character BEFORE `index` to tell an opener from the tail of a name
 * or of a code `*\/`, so a slice that cuts a name in half can answer differently than the
 * same text in place. A PREFIX slice is safe, which is what the callers here take (`sql.slice(0, end)`).
 */
export function readSqlSpan(sql: string, index: number, grammar: SqlSpanGrammar = DEFAULT_SQL_GRAMMAR): SqlSpan | null {
  const ch = sql[index];
  if (ch === undefined) return null;

  if (isWhitespace(ch)) {
    let end = index + 1;
    while (end < sql.length && isWhitespace(sql[end])) end++;
    return { kind: "whitespace", end, terminated: true };
  }

  // `#` is MySQL's, MariaDB's and ClickHouse's second line-comment marker, and it
  // is ordinary code in PostgreSQL, Oracle, SQL Server and SQLite - a jsonb or
  // geometric operator (`#>`, `#>>`, `#-`, `##`), an identifier character, a temp
  // table, a bind-variable prefix. Unlike `leading-keyword.ts`, which only ever
  // looks at a statement's LEADING trivia, this reader is asked about every
  // position, so mid-statement `#` is exactly where the disagreement bites.
  //
  // This used to be resolved here, by taking PostgreSQL's side: a `#` that opens
  // one of those operators is code. That kept `SELECT meta #> '{a}'` bounded and
  // cost the other direction - a MySQL comment written `#- note` read as SQL, so a
  // `)` inside it ended a CTE body early and `WITH t AS (\n #- note )\n SELECT 1)
  // DELETE FROM users` was typed a read and handed a bound, which MySQL applies to
  // the rows the DELETE removes. The grammar record answers it now (#292), and the
  // hybrid survives only as what a caller that named no dialect gets.
  // The third form, `//`, is a line comment only on a row that declares
  // `doubleSlashComment`, and it is the fact this module was missing rather than one
  // it resolved wrongly. Read as code, the `;` a `// note` hides is a statement
  // BOUNDARY to `statement-splitter.ts`, and
  // `/api/db/multi-query` runs what that returns - so on three shipped engines
  // `SELECT … // note; DROP …` was cut into a read and a bare DROP out of text every
  // one of those servers reads as ONE statement (measured 2026-08-25 on Cassandra
  // 5.0.9, ScyllaDB 2026.2.4 and ClickHouse 26.7.1). The grammar record answers it
  // now, and it is deliberately NOT widened: PostgreSQL reads `//` as an operator
  // NAME and the other five refuse the characters where they stand.
  if (opensLineComment(sql, index, grammar)) {
    // A line feed ends the comment, and under `lineCommentEndsAtCarriageReturn` a carriage return does too,
    // taking the line feed right after it, so a CR LF pair ends it once.
    const lineEnd = grammar.lineCommentEndsAtCarriageReturn ? /\r\n?|\n/g : /\n/g;
    lineEnd.lastIndex = index;
    let found = lineEnd.exec(sql);
    // Under `lineCommentBackslashContinues` (Spark), a backslash right before a lone line feed continues the comment
    // onto the next line, as often as the lines end so; a line end that holds a carriage return continues nothing.
    while (
      grammar.lineCommentBackslashContinues &&
      found !== null &&
      found[0] === "\n" &&
      sql[found.index - 1] === "\\"
    ) {
      found = lineEnd.exec(sql);
    }
    // The line end belongs to the comment: it is what closes it.
    return { kind: "line-comment", end: found === null ? sql.length : found.index + found[0].length, terminated: true };
  }

  // A `/*` written INSIDE a block comment opens a second one in PostgreSQL, SQL
  // Server and ClickHouse and means nothing at all in MySQL, SQLite and Oracle, so
  // the two readings put the comment's end in different places - and everything
  // between the first `*\/` and the real end is either comment text or the
  // statement's own code depending on which one applies. Read flat where the
  // dialect nests, a `)` written in that region closed a CTE body that was still
  // open, so the statement was typed by a keyword the operator had commented out:
  // `WITH t AS (\n /* a /* b *\/ ) SELECT 1 *\/\n SELECT id FROM logs\n) INSERT …`
  // was typed a read and handed a bound, which on PostgreSQL commits part of the
  // insert. The grammar record answers it now (#300), and the flat reading survives
  // as MySQL's, SQLite's, Oracle's and what a caller that named no dialect gets.
  if (ch === "/" && sql[index + 1] === "*") {
    // Under `hintsAreCode` the lexer takes `/*+` as the opener of an optimizer hint, which is code, and every `*/` in
    // code as one token, the hint's closer, so a `/` right after a code `*` opens nothing either: `*/*` is the closer
    // and a `*`. Read as an opener there, any later `*/` would close it and turn the code between into comment text. No
    // span ends with `*`, so the `*` before an index a walker asks about is code.
    if (grammar.hintsAreCode && (sql[index + 2] === "+" || sql[index - 1] === "*")) return null;
    if (grammar.blockComment === "nesting") return readNestedBlockComment(sql, index, grammar.hintsAreCode === true);

    const close = sql.indexOf("*/", index + 2);
    if (close === -1) return { kind: "block-comment", end: sql.length, terminated: false };
    return { kind: "block-comment", end: close + 2, terminated: true };
  }

  // Oracle writes a literal that carries apostrophes as `q'{it's}'` (`nq'…'` for
  // the national character set), and it is the only dialect here with the form.
  // Read as code - all any reader here could do before it was told the dialect -
  // the first apostrophe INSIDE the body opens a string and everything after it is
  // read one construct out of step, which costs in both of the SQL readers'
  // directions: a `)` in the body ended a CTE body early, so the statement was
  // typed by a keyword written inside the literal and lost its bound, and a `--` in
  // the body made the rest of the literal look like trailing trivia, so the bound
  // was inserted INSIDE the literal and the statement Oracle received was corrupt
  // while the caller was told it was limited (#292).
  if (grammar.alternateQuoting) {
    const tagLength = measureAlternateQuoteTag(sql, index);
    if (tagLength > 0 && !continuesWord(sql, index)) return readAlternateQuoted(sql, index, tagLength);
  }

  // Spark writes a literal that takes no escapes as `r'C:\'` (also `R` and `"`), and it ends at the first quote of its
  // own kind. Read as an escaping literal, `r'C:\'` never closes, so a `;` and a write after it would hide inside one
  // run; the grammar record answers it (`rawStrings`), and only where the `r` starts a token.
  if (grammar.rawStrings && (ch === "r" || ch === "R") && !continuesWord(sql, index, true)) {
    const quote = sql[index + 1];
    if (quote === "'" || quote === '"') {
      const close = sql.indexOf(quote, index + 2);
      if (close === -1) return { kind: "string", end: sql.length, terminated: false };
      return { kind: "string", end: close + 1, terminated: true };
    }
  }

  const literalBackslash = grammar.backslashAlwaysEscapes ? "escapes" : "ambiguous";
  // Before the single-quote readers: `'''` is a triple opener, never an empty string followed by a quote.
  if (grammar.tripleQuotedStrings && (ch === "'" || ch === '"') && sql.startsWith(ch.repeat(3), index)) {
    return readTripleQuoted(sql, index, ch, ch === "'" ? "string" : "quoted-identifier");
  }
  // `singleQuoteBackslashEscapes` overrides the backslash reading of `'…'` alone, as its double-quote twin does below.
  if (ch === "'") {
    const stringBackslash =
      grammar.singleQuoteBackslashEscapes === undefined
        ? literalBackslash
        : grammar.singleQuoteBackslashEscapes
          ? "escapes"
          : "never";
    return readQuoted(sql, index, "'", "string", stringBackslash);
  }
  // `"` is a quoted identifier in every dialect this project supports except
  // MySQL with its default settings, where it is a string - and therefore takes
  // backslash escapes. Either way it is an opaque literal and the doubling rule is
  // the same, so one reading serves both. A dialect that declares
  // `doubleQuoteBackslashEscapes` overrides the backslash reading here alone.
  if (ch === '"') {
    let quoteBackslash: "never" | "ambiguous" | "escapes" = literalBackslash;
    if (grammar.doubleQuoteBackslashEscapes !== undefined) {
      quoteBackslash = grammar.doubleQuoteBackslashEscapes ? "escapes" : "never";
    }
    return readQuoted(sql, index, '"', "quoted-identifier", quoteBackslash);
  }
  // Backticks are MySQL's identifier quotes. Without them a backtick-quoted CTE
  // name would read as undeterminable input and cost that statement its bound. No
  // dialect but GoogleSQL gives a backslash meaning inside them, so one before the
  // closing delimiter is simply part of the name.
  if (ch === "`") {
    return readQuoted(sql, index, "`", "quoted-identifier", grammar.backtickBackslashEscapes ? "escapes" : "never");
  }

  // `[…]` quotes an identifier in SQL Server and SQLite, and everything between the
  // brackets is the NAME - `SELECT [a--b] FROM t` selects a column called `a--b`.
  // Leaving it as code let `statement-end.ts` read that `--` as trailing trivia, and
  // the insert-before-trivia rewrite then spliced the bound INTO the name:
  // `SELECT [a LIMIT 500--b] FROM t`, reported as limited. Emitting a corrupted
  // statement is worse than any missed bound, which is why this is a span even
  // though it is the one delimiter pair here that opens and closes with different
  // characters. SQL Server's escape is a doubled closing bracket.
  //
  // ClickHouse spells an array with the same characters and nests them, and there
  // the name reading is wrong in both of its rules at once: `m['a]b']` is a
  // subscript whose key carries a close bracket (the name reading ends the run at
  // that bracket, and the CTE element around it can then not be crossed), and
  // `[[1,2],[3,4]]` ends with a doubled bracket that the name reading takes for an
  // escape, so the run never closes at all. Both cost the statement its bound. The
  // grammar record answers it (#295): the two readings are mutually exclusive, so
  // the dialect picks, and a caller that named none keeps the name reading - which
  // is where the corrupted-statement shape `SELECT [a LIMIT 500--b] FROM t` lives,
  // and it is the more expensive mistake of the two.
  if (ch === "[") {
    return grammar.bracket === "subscript" ? readSubscripted(sql, index, grammar) : readBracketed(sql, index);
  }

  if (ch === "$") {
    const tagLength = measureDollarTag(sql, index);
    if (tagLength === 0) return null;
    // A dialect whose only dollar-quoted form is the untagged `$$` reads a tagged opener as code.
    if (grammar.dollarTags === false && tagLength > 2) return null;

    const tag = sql.slice(index, index + tagLength);
    const close = sql.indexOf(tag, index + tagLength);
    if (close === -1) return { kind: "dollar-string", end: sql.length, terminated: false };
    return { kind: "dollar-string", end: close + tagLength, terminated: true };
  }

  return null;
}

/**
 * Whether this text carries a run that never closes - i.e. whether part of it is
 * text no reader over this module can resolve.
 *
 * Every OTHER reader here consumes `terminated: false` and then throws it away:
 * `statement-end.ts` refuses the cut, `words.ts` reports the word it could not see
 * as absent, `readSubscripted` above gives up on the bracket. Each is answering a
 * question where declining to act is the safe direction, because their mistake
 * would be a row bound appended to a write.
 *
 * The confirmation gate's costs run the other way - silence there is an
 * unconfirmed destructive statement, while asking costs a click - so it needs the
 * signal itself rather than a reader's response to it (#297). Hence a predicate
 * over spans rather than a fourth reader that re-derives it: an unterminated run
 * hides whatever is written INSIDE it, and the whole answer is whether one exists.
 *
 * A scanner for the same reason as the rest of this module: it advances one span
 * or one character at a time and cannot backtrack, so it stays linear on the
 * pasted-script sizes the execute path sees.
 */
export function hasUnterminatedSpan(sql: string, grammar: SqlGrammar = DEFAULT_SQL_GRAMMAR): boolean {
  let i = 0;

  while (i < sql.length) {
    const span = readSqlSpan(sql, i, grammar);
    if (span === null) {
      i++;
      continue;
    }
    if (!span.terminated) return true;
    i = span.end;
  }

  return false;
}

/**
 * Whether this text carries a line comment that holds a lone carriage return with code after it: a carriage return the
 * line feed right after it does not pair with, followed before the comment's line feed by anything but ASCII
 * whitespace. Only ASCII whitespace counts as nothing: measured, SQL Server 2022 runs what follows a U+00A0 or U+2028.
 *
 * Engines disagree about where such a comment ENDS. Some end it at the carriage return, so what follows is code they
 * run; others run it on to the line feed, so what follows is comment text. One connection type can reach servers from
 * both groups (PostgreSQL ends it there and CockroachDB, which Studio reaches through the same PostgreSQL connection
 * type, does not), so no grammar row can settle it, and the caller whose mistake would be a write run unconfirmed or a bound written into a comment treats
 * the text as ambiguous instead (docs/editor/query-optimization.md has the measured engines).
 *
 * The comment is read as running on to the line feed whatever `grammar` declares, which is the reading under which it
 * can hold the carriage return at all. That makes the answer the same in both directions: where the grammar ends the
 * comment at the carriage return, the two readings part at this same character. Every other span is read
 * under `grammar`, so a carriage return inside a literal or a block comment is not counted.
 */
export function hasLoneCarriageReturnInLineComment(sql: string, grammar: SqlGrammar = DEFAULT_SQL_GRAMMAR): boolean {
  const toLineFeed: SqlGrammar = { ...grammar, lineCommentEndsAtCarriageReturn: false };
  let i = 0;

  while (i < sql.length) {
    const span = readSqlSpan(sql, i, toLineFeed);
    if (span === null) {
      i++;
      continue;
    }
    if (span.kind === "line-comment" && /\r(?!\n)[ \t\r\f\v]*[^ \t\r\n\f\v]/.test(sql.slice(i, span.end))) return true;
    i = span.end;
  }

  return false;
}

/**
 * Whether a character of `characters` stands at a code position of this text under `grammar`: outside every span
 * `readSqlSpan` reads there, with the contents of a subscript read as code. ASCII white space is itself a span, so it
 * is never such a character. `characters` is tested against one UTF-16 code unit at a time, and a global or sticky
 * class is refused, since its `test` would carry `lastIndex` from one character to the next.
 *
 * It is the question behind the provider refusals of a character the engine reads differently from Studio's readers,
 * such as a Unicode space the engine reads as a space where every reader here sees a code character: the Spark and
 * DuckDB providers each name the characters they measured and ask this.
 *
 * Under a row whose `[` opens a subscript, a `[` reads as code without a call to `readSqlSpan`, the one character the
 * walk does not hand it: `readSqlSpan` reads a subscript to the matching `]`, or to the end of the text when none
 * closes it, and stepping over that span would skip code, while stepping one character into it would read the rest of
 * the text again at each nested or unclosed `[`, quadratic in them. Under a row whose `[` opens a name, the name is a
 * span like any other quoted name.
 *
 * @throws {Error} When `characters` is global or sticky.
 */
export function hasCodeCharacter(sql: string, grammar: SqlGrammar, characters: RegExp): boolean {
  if (characters.global || characters.sticky) {
    throw new Error(`hasCodeCharacter takes a class that is neither global nor sticky, not ${String(characters)}`);
  }
  const subscripts = grammar.bracket === "subscript";
  let i = 0;

  while (i < sql.length) {
    const span = subscripts && sql[i] === "[" ? null : readSqlSpan(sql, i, grammar);
    if (span !== null) {
      i = span.end;
      continue;
    }
    if (characters.test(sql[i])) return true;
    i++;
  }

  return false;
}
