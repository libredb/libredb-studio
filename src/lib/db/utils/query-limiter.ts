/**
 * Query Limiter Utility
 * Adds an automatic LIMIT to SELECT statements so that a large result set
 * cannot lock up the system.
 *
 * The statement's type comes from `lib/sql/leading-keyword`, which skips comments
 * as well as whitespace. It used to come from `^\s*KEYWORD\b` tests here, and a
 * leading comment is not whitespace: an annotated SELECT fell through to `OTHER`,
 * so no LIMIT was injected and the entire result set came back while the UI badge
 * reported the query as unlimited (#275). Every dialect here accepts a comment
 * before a statement, so every dialect had the defect.
 *
 * For a statement leading with `WITH` the type comes from
 * `lib/sql/operative-keyword` instead: the CTE list is a preamble, so the keyword
 * that types the statement is the one AFTER it. Testing whether the text contained
 * `SELECT` let `INSERT INTO ... SELECT` type its own statement as a read, and the
 * appended LIMIT then bounded the rows that statement WROTE (#287).
 *
 * The three probes that read the statement's whole BODY - the legacy `ROWNUM`
 * bound, the UNION test and the nested-SELECT count - read code words through
 * `lib/sql/words` for the same reason. Run over the text as characters, a word the
 * statement merely MENTIONS answered for it: `… WHERE note = 'ROWNUM <= 10'` and
 * `… /* ROWNUM <= 10 *\/ …` both read as already bounded, so no LIMIT was injected
 * and the whole result set came back, and a UNION or a SELECT written in a comment
 * mis-shaped the other two answers (S5). The leading comment was already excluded
 * by hand before that (#289 review); everything after the first keyword was not.
 *
 * Where the statement ENDS comes from `lib/sql/statement-end`, and both the
 * "already bounded" probes and the injection use that one reading. They used to
 * disagree with each other by accident - each worked on the raw text - and a
 * trailing line comment then broke the limiter in both directions: the injected
 * bound landed inside the comment while the caller was told the statement was
 * limited, and a commented-out bound was read as a real one so nothing was
 * injected at all (#280).
 */

import { QueryError } from "@/lib/db/errors";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { type SqlGrammar } from "@libredb/provider-sdk/sql";
import { readLeadingKeyword } from "@/lib/sql/leading-keyword";
import { readCteBodyWrite, readOperativeKeyword } from "@/lib/sql/operative-keyword";
import { hasUnterminatedSpan, readSqlSpan } from "@/lib/sql/spans";
import { readStatementEnd } from "@/lib/sql/statement-end";
import { findCodeWord } from "@/lib/sql/words";

// ============================================================================
// Constants
// ============================================================================

export const DEFAULT_QUERY_LIMIT = 500;
export const MAX_UNLIMITED_ROWS = 100000;

/** The four keywords this module reports as `DDL`, as `readLeadingKeyword` spells them. */
const DDL_KEYWORDS = new Set(["CREATE", "ALTER", "DROP", "TRUNCATE"]);

// ============================================================================
// Types
// ============================================================================

export interface QueryLimitOptions {
  defaultLimit: number;
  maxUnlimited: number;
  forceLimit: boolean;
}

export interface ParsedQueryInfo {
  type: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "DDL" | "OTHER";
  hasLimit: boolean;
  existingLimit?: number;
  hasOffset: boolean;
  existingOffset?: number;
  isUnion: boolean;
  hasCTE: boolean;
  hasSubquery: boolean;
}

/**
 * What the limiter wrote: the statement as written where it added no bound, or with the bound it inserted, and where in
 * `sql` that clause starts (`boundAt`), so a reader rewriting the clause need not search for it.
 */
export type LimitedQueryResult =
  | {
      sql: string;
      wasLimited: false;
      originalLimit?: number;
      appliedLimit: number;
      appliedOffset: number;
    }
  | {
      sql: string;
      wasLimited: true;
      /** The index in `sql` of the `LIMIT` clause the limiter inserted. */
      boundAt: number;
      originalLimit?: number;
      appliedLimit: number;
      appliedOffset: number;
    };

// ============================================================================
// Query Analysis
// ============================================================================

/**
 * Analyzes a SQL statement and determines its type and its LIMIT/OFFSET state.
 */

/**
 * The first position at or after `index` that is not trivia.
 *
 * Only whitespace and comments are skipped. A literal, a quoted identifier and a
 * subscript are the statement's own text, so a reader that stepped over one would
 * let the characters after it answer for the characters inside it. Measured on
 * an engine with array subscripts: `… WHERE rownum[1] <= 10` reads a column named `rownum`
 * holding an array, which is not a legacy row bound, and a reader that took the
 * subscript for trivia reported that statement already bounded - so no LIMIT was
 * injected and the whole table came back. Pinned in
 * `tests/unit/db/query-limiter.test.ts`. Skipping comments is what lets
 * `ROWNUM /* n *\/ <= 10` be read as the one bound it is.
 */
function skipTrivia(sql: string, index: number, grammar: SqlGrammar): number {
  let i = index;

  while (i < sql.length) {
    const span = readSqlSpan(sql, i, grammar);
    if (span === null) return i;
    if (span.kind !== "whitespace" && span.kind !== "line-comment" && span.kind !== "block-comment") return i;
    i = span.end;
  }

  return i;
}

/**
 * Whether a `< n` / `<= n` comparison follows the word ending at `index`.
 *
 * The shape is the one the regex this replaced accepted, deliberately: `ROWNUM`
 * on the left, `<` or `<=`, a literal count. The mirrored form (`10 >= ROWNUM`)
 * was not read as a bound before and is not read as one now - reading it would be
 * a behaviour change rather than the span fix S5 asks for.
 */
function readsRownumBound(sql: string, index: number, grammar: SqlGrammar): boolean {
  let i = skipTrivia(sql, index, grammar);
  if (sql[i] !== "<") return false;
  i++;
  if (sql[i] === "=") i++;
  i = skipTrivia(sql, i, grammar);
  return i < sql.length && sql[i] >= "0" && sql[i] <= "9";
}

/** Whether the statement's CODE carries a legacy `ROWNUM <= n` bound at or after `from`. */
function hasCodeRownumBound(sql: string, from: number, grammar: SqlGrammar): boolean {
  // Every occurrence is asked, not just the first: `SELECT ROWNUM AS rn FROM t
  // WHERE ROWNUM <= 10` is bounded by its second one, and the regex this replaced
  // found it.
  let found = findCodeWord(sql, "ROWNUM", from, grammar);

  while (found !== null) {
    if (readsRownumBound(sql, found.end, grammar)) return true;
    found = findCodeWord(sql, "ROWNUM", found.end, grammar);
  }

  return false;
}

/** Whether the statement's code contains `word` more than once at or after `from`. */
function hasRepeatedCodeWord(sql: string, word: string, from: number, grammar: SqlGrammar): boolean {
  const first = findCodeWord(sql, word, from, grammar);
  if (first === null) return false;
  return findCodeWord(sql, word, first.end, grammar) !== null;
}

/** The most trailing clauses one statement's run is stripped of; a longer run is refused (`applyQueryLimit`). */
const MAX_TRAILING_CLAUSES = 64;

const anchoredClauses = new WeakMap<RegExp, RegExp>();

/**
 * A declared clause pattern anchored as a whole, behind a character that is not whitespace and at the statement's end,
 * compiled once per pattern. The whole pattern is grouped, so a source with a top-level alternative is anchored at both
 * ends too: anchoring its first alternative alone would try every later one from each position of a whitespace run, in
 * time quadratic in the run's length, and an earlier alternative that does not end in `\s*$` would match in the middle
 * of a statement and strip the text after it.
 */
function clausePattern(clause: RegExp): RegExp {
  let anchored = anchoredClauses.get(clause);
  if (anchored === undefined) {
    anchored = new RegExp(`(?<!\\s)(?:${clause.source})$`, clause.flags);
    anchoredClauses.set(clause, anchored);
  }
  return anchored;
}

/**
 * Whether the whitespace run a clause match starts on is the statement's own code
 * rather than the inside of a comment.
 *
 * A clause pattern matches from `\\s+` over the raw text, and a comment can END in
 * the clause words - `SELECT * FROM t /* FOR UPDATE OF t*\\/ NOWAIT`, where NOWAIT
 * is a table alias some engines accept (an unreserved keyword) - so a match that
 * STARTS inside that comment strips what is not a clause, and the bound is then
 * written into the comment while `wasLimited: true` is reported: the statement runs
 * unbounded. The same shape reaches a line comment, whose text can end in the
 * clause words (`-- FOR UPDATE\\nNOWAIT`).
 *
 * The comment and literal runs of the statement are collected ONCE here, as a
 * sorted list of intervals, and each clause match is checked against it by binary
 * search: the strip walks a chain one clause per pass (#1981), and a fresh span
 * walk per pass made the chain quadratic again - the exact shape #1989 made
 * linear, and the guard must not give it back. A match covered by an interval is
 * refused and the clause is left where it stands: the bound keeps its place at
 * the end.
 *
 * One start is legitimate, though - the NEWLINE that closes a line comment. The
 * comment's interval includes that newline, and a match starting exactly there is
 * the handoff this module's own design describes: a comment the writer put between
 * the code and the clause travels with the run and lands between the bound and the
 * clause, which is why the patterns open with `\\s+` in the first place. A match
 * starting anywhere before that newline is inside the comment's text and is
 * refused.
 */
class NonCodeRuns {
  /** Sorted [start, end) intervals of comments and literals; a line comment's includes its newline. */
  private readonly intervals: ReadonlyArray<readonly [number, number, boolean]> = [];

  constructor(statement: string, grammar: SqlGrammar) {
    const intervals: Array<[number, number, boolean]> = [];
    let i = 0;

    while (i < statement.length) {
      const span = readSqlSpan(statement, i, grammar);
      if (span === null) {
        i++;
        continue;
      }
      // The newline that closes a line comment is the legitimate handoff, so the
      // interval remembers whether its last character is one.
      const endsInNewline = span.kind === "line-comment" && statement[span.end - 1] === "\n";
      if (
        span.kind === "block-comment" ||
        span.kind === "line-comment" ||
        span.kind === "string" ||
        span.kind === "dollar-string"
      ) {
        intervals.push([i, span.end, endsInNewline]);
      }
      i = span.end;
    }

    this.intervals = intervals;
  }

  /** Whether `at` sits inside a comment or a literal, the line comment's closing newline excepted. */
  covers(at: number): boolean {
    let lo = 0;
    let hi = this.intervals.length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [start, end, endsInNewline] = this.intervals[mid];
      if (at < start) hi = mid - 1;
      else if (at >= end) lo = mid + 1;
      else return !(endsInNewline && at === end - 1);
    }

    return false;
  }
}

/**
 * The statement with its trailing-clause run removed: the code, the trivia that
 * sat between the code and the clause, and the run itself (#1398).
 *
 * A dialect's grammar declares the clauses that must FOLLOW the row bound -
 * `AS OF`, `BYPASS CACHE` and `USING TIMEOUT`, `ALLOW FILTERING` - and both this
 * module's halves need the same reading: the end-anchored probes below must see
 * an existing bound that a trailing clause follows (it is not at the end they
 * read otherwise, so `LIMIT 10 BYPASS CACHE` was "unbounded" and a second bound
 * was appended), and the rewrite must place the bound BEFORE the run it
 * re-attaches verbatim, writer's spacing included.
 *
 * The run is stripped one clause per pattern, from the end backward, so a
 * statement carrying several of them keeps them in the order they were written.
 * The passes are not capped at the declaration's length: a dialect can name
 * the same clause twice in a chain (`FOR SHARE OF t1 FOR UPDATE OF
 * t2`, #1981), so the loop runs until a pass strips nothing, or until it has
 * stripped `MAX_TRAILING_CLAUSES` clauses: `exhausted` then says the run went on,
 * and `applyQueryLimit` refuses the statement rather than write the bound inside
 * it. Each pass reads the whole body, so the cap is what keeps a chain of clauses
 * linear in the statement's length.
 *
 * Each pattern opens with `\s+` and is end-anchored, and an unanchored search
 * retries it from every character of a whitespace run, which made a long run in
 * front of a clause word quadratic. `clausePattern` anchors it behind a non-space,
 * so a match can only start where a run starts.
 *
 * The clause patterns match from `\s+`, which also takes the NEWLINE that closes
 * a `--` or `//` comment, so the body left behind can end inside one: a comment
 * the writer put between the code and the clause. That body is cut at its code
 * end - the same reading `applyQueryLimit` gives the statement's own trailing
 * trivia - so the comment is returned between the code and the clause rather
 * than swallowing the bound that is about to be written into it, and the
 * end-anchored probes read code only: `-- LIMIT 5\nALLOW FILTERING` is not a
 * statement already limited to 5. A comment BETWEEN two clauses of the run is
 * part of the run the same way: after each pass the body left behind is cut at
 * its code end and the trivia joins the run, so a `FOR SHARE OF t1` and a
 * `FOR UPDATE OF t2` with a block comment between them strips both clauses and
 * the comment keeps its place between them instead of hiding the second clause
 * from the next pass.
 */
function stripTrailingClauses(
  statement: string,
  grammar: SqlGrammar,
): { code: string; midTrivia: string; clauseRun: string; exhausted: boolean } {
  let body = statement;
  let clauseRun = "";
  let clauses = 0;
  // Built lazily: a statement with no clause match at all never pays for the walk.
  let nonCode: NonCodeRuns | null = null;

  for (;;) {
    let stripped = false;
    for (const clause of grammar.trailingLimitClauses) {
      if (clauses === MAX_TRAILING_CLAUSES) break;
      const match = body.match(clausePattern(clause));
      if (match === null || match.index === undefined) continue;
      // A clause the pattern found inside a comment or a literal is not the
      // statement's tail; the words stay where they are and the bound keeps
      // its place at the end rather than being written into them.
      if (nonCode === null) nonCode = new NonCodeRuns(statement, grammar);
      if (nonCode.covers(match.index)) continue;
      clauseRun = match[0] + clauseRun;
      body = body.slice(0, match.index);
      stripped = true;
      clauses++;
    }
    if (!stripped || clauses === MAX_TRAILING_CLAUSES) break;

    // The trivia a stripped clause left behind joins the run, so the next pass
    // sees the clause behind it; a comment the writer put between the code and
    // the FIRST clause travels the same way and lands in the same place it did
    // when only `midTrivia` carried it - between the bound and the clause.
    const rest = readStatementEnd(body, grammar);
    if (rest.end < body.length) {
      clauseRun = body.slice(rest.end) + clauseRun;
      body = body.slice(0, rest.end);
    }
  }

  const exhausted =
    clauses === MAX_TRAILING_CLAUSES && grammar.trailingLimitClauses.some((clause) => clausePattern(clause).test(body));
  const end = readStatementEnd(body, grammar);
  return { code: body.slice(0, end.end), midTrivia: body.slice(end.end), clauseRun, exhausted };
}

/**
 * A row-bound value as a pattern: a digit run, or one of the dialect's declared non-numeric values (SF-021). With no
 * declaration this is `\d+`, the exact pattern every probe below used before, so no other dialect reads differently.
 */
function rowBoundValue(grammar: SqlGrammar): string {
  const declared = grammar.nonNumericRowBounds ?? [];
  return ["\\d+", ...declared.map((value) => value.replace(/[$^.*+?()[\]{}|\\]/g, "\\$&"))].join("|");
}

/** A count as a number, or undefined for a declared non-numeric value, which means no limit. */
function boundCount(text: string): number | undefined {
  return /^\d+$/.test(text) ? parseInt(text) : undefined;
}

/** An offset as a number; a declared non-numeric value skips nothing. */
function boundOffset(text: string): number {
  return /^\d+$/.test(text) ? parseInt(text) : 0;
}

/**
 * Whether the bound word the end-anchored probe matched at `index` is code. Asked only when the match carries a
 * non-numeric value, whose quotes and `$` could otherwise be the tail of a literal or a comment.
 */
function isCodeWordAt(code: string, word: string, index: number, grammar: SqlGrammar): boolean {
  let found = findCodeWord(code, word, 0, grammar);
  while (found !== null && found.start < index) found = findCodeWord(code, word, found.end, grammar);
  return found !== null && found.start === index;
}

/** The type this module reports for a statement operated by `keyword`. */
function classifyKeyword(keyword: string | undefined): ParsedQueryInfo["type"] {
  if (keyword === "SELECT") return "SELECT";
  if (keyword === "INSERT") return "INSERT";
  if (keyword === "UPDATE") return "UPDATE";
  if (keyword === "DELETE") return "DELETE";
  if (keyword !== undefined && DDL_KEYWORDS.has(keyword)) return "DDL";
  return "OTHER";
}

/**
 * The statement's shape, read under the no-connection grammar (`resolveSqlGrammar`). A reader holding an engine reads
 * the shape under that engine's grammar with `analyzeUnderGrammar`, so the characters the dialects disagree about (`#`,
 * a comment marker in some engines and ordinary code in others) are read the way that engine reads them.
 */
export function analyzeQuery(sql: string): ParsedQueryInfo {
  return analyzeUnderGrammar(sql, resolveSqlGrammar());
}

/** What `analyzeQuery` answers, read under `grammar` itself, for a reader holding an engine record's grammar. */
export function analyzeUnderGrammar(sql: string, grammar: SqlGrammar): ParsedQueryInfo {
  // The statement's own text, with its trailing trivia and terminator removed.
  // Every end-anchored probe below reads THIS rather than the raw input: the
  // anchor is what keeps them off a statement that merely mentions a bound, and
  // a trailing comment used to sit between the anchor and the bound, so a real
  // `LIMIT 10 -- note` read as unbounded while `-- LIMIT 10` read as bounded.
  //
  // Only the END is read here. Whether that end may be CUT is a separate answer
  // and belongs to `applyQueryLimit` and to the providers that append their own
  // clause. Where the cut is refused this end is the terminator strip, which is
  // what these probes read before the reader existed, so none of them answers
  // differently than it used to.
  const statement = sql.slice(0, readStatementEnd(sql, grammar).end);
  // The statement's CODE with the trailing-clause run the dialect declared removed
  // (#1398). The end-anchored probes below read THIS: on a dialect with such a
  // clause an existing bound is never the last thing in the statement, and reading
  // the raw end made `LIMIT 10 BYPASS CACHE` look unbounded - so a second bound was
  // appended and the engine refused the pair. A comment the writer put between the
  // code and the clause is cut off here too, so a commented-out bound behind one
  // cannot answer for the statement. The whole-body probes keep the full
  // statement: the clause run cannot contain the words they ask about.
  const { code: clauseStripped } = stripTrailingClauses(statement, grammar);

  // Query type detection - from the first keyword that is not whitespace or a
  // comment, and where a comment ENDS is the dialect's answer: on a dialect that
  // nests block comments, a flat reading reports a word the operator commented out
  // (#300). The grammar is already resolved here, so it costs one argument to keep
  // this reader and `readStatementEnd` above reading the same comment.
  const leading = readLeadingKeyword(statement, grammar);
  const keyword = leading?.keyword;
  // The statement from its own first keyword onward. Anything that searches the
  // statement's TEXT rather than just its leading keyword has to start here, or a
  // word written in the leading comment answers for the statement itself.
  const fromKeyword = leading === null ? statement : statement.slice(leading.start);
  // Where the statement's own code starts. The body probes below take `statement`
  // plus this offset rather than the `fromKeyword` slice: `readSqlSpan` looks at
  // the character BEFORE the position it is asked about to tell a `q'…'` quote
  // tag from the tail of a name, so a suffix slice can answer differently than the
  // same text in place.
  const bodyStart = leading === null ? 0 : leading.start;
  // Whitespace-collapsed, upper-cased body, kept for the ONE case the span reader
  // cannot serve - see `unresolved` below. Built from `fromKeyword`, NOT from
  // `statement`: a leading comment reading "switch to ROWNUM <= 10" once marked the
  // statement already bounded, which left the query unbounded - the very symptom
  // #275 removed (PR #289 review).
  const normalized = fromKeyword.replace(/\s+/g, " ").toUpperCase();
  // Whether part of this statement is text no reader over `lib/sql/spans` can
  // resolve - a run that never closes, which on the `\'` shape is a genuine
  // dialect disagreement rather than a defect. What is written inside such a run is
  // unknowable, so the three body probes keep the whole-text reading they had here
  // instead: declining to SEE a bound is the direction that costs rows, and
  // `applyQueryLimit` refuses to rewrite such a statement anyway (`readStatementEnd`
  // reports it unrewritable), so the fallback can only widen what is REPORTED and
  // can never place a bound.
  const unresolved = hasUnterminatedSpan(fromKeyword, grammar);

  // A `WITH` statement is typed by the keyword its CTE list OPERATES, not by the
  // keyword it opens with and not by a `SELECT` found in its text. Asking whether
  // the text contained `SELECT` let the `INSERT INTO ... SELECT` idiom answer for
  // the whole statement, so a data-modifying CTE was typed SELECT and a LIMIT was
  // appended to it - and in one shipped engine that LIMIT applies to the rows the
  // statement WRITES, committing at most `limit` of them while the UI reported a
  // truncated result set (#287). The operative keyword is reported as its own type
  // rather than as a blanket OTHER: the consumers of `type` outside this
  // module - `sql-base.ts` - test `=== "SELECT"` and
  // nothing else, so the honest answer costs nothing.
  // `MERGE`, which the union cannot name, falls through to OTHER.
  //
  // A SELECT over a CTE body that writes is typed by that write: the body
  // runs once and to completion whatever the SELECT reads, so a bound made the
  // statement pageable and every next page re-ran the write in full.
  let typingKeyword = keyword === "WITH" ? readOperativeKeyword(statement, grammar)?.keyword : keyword;
  if (typingKeyword === "SELECT" && keyword === "WITH") {
    typingKeyword = readCteBodyWrite(statement, grammar)?.keyword ?? typingKeyword;
  }
  const type = classifyKeyword(typingKeyword);

  // LIMIT/OFFSET detection: find the outermost query's LIMIT, the
  // LIMIT <count> [OFFSET <offset>] at the end of the statement.
  // A count or an offset is a digit run, or one of the values the dialect declares (`NULL`, `''` and `$$$$` where a
  // dialect states them, SF-021); the `LIMIT x, y` form stays digits only.
  const value = rowBoundValue(grammar);
  const declaredValue = (text: string | undefined): boolean => text !== undefined && boundCount(text) === undefined;
  let limitMatch = clauseStripped.match(
    new RegExp(`\\bLIMIT\\s+(${value})(?:\\s*,\\s*(\\d+)|\\s+OFFSET\\s+(${value}))?\\s*$`, "i"),
  );
  if (
    limitMatch !== null &&
    (declaredValue(limitMatch[1]) || declaredValue(limitMatch[3])) &&
    !isCodeWordAt(clauseStripped, "LIMIT", limitMatch.index ?? 0, grammar)
  ) {
    limitMatch = null;
  }

  let hasLimit = false;
  let existingLimit: number | undefined;
  let existingOffset: number | undefined;

  if (limitMatch) {
    hasLimit = true;
    // LIMIT x, y format or LIMIT x OFFSET y
    if (limitMatch[2] !== undefined) {
      // LIMIT offset, count
      existingOffset = parseInt(limitMatch[1]);
      existingLimit = parseInt(limitMatch[2]);
    } else {
      existingLimit = boundCount(limitMatch[1]);
      existingOffset = limitMatch[3] ? boundOffset(limitMatch[3]) : undefined;
    }
  }

  // OFFSET/FETCH row limiting, read as one clause: [OFFSET m [ROW|ROWS]] FETCH {FIRST|NEXT} [n] {ROW|ROWS}
  // {ONLY|WITH TIES}, an omitted count (`FETCH FIRST ROW ONLY`) meaning 1 row. That is every shape the engines
  // accept between them, not what each one accepts: one takes all of it, another needs ROW|ROWS after OFFSET, a
  // third has no WITH TIES, and a fourth takes FETCH only after `OFFSET m {ROW|ROWS}`, always with a count and only
  // with ONLY. A shape the engine rejects still reads as the statement's own bound and is kept as written
  // (without forceLimit), so the engine reports its own error rather than one about a clause Studio added.
  if (!hasLimit) {
    const fetchMatch = clauseStripped.match(
      new RegExp(
        `\\b(?:OFFSET\\s+(${value})\\s+(?:ROWS?\\s+)?)?FETCH\\s+(?:FIRST|NEXT)\\s+(?:(${value})\\s+)?ROWS?\\s+(?:ONLY|WITH\\s+TIES)\\s*$`,
        "i",
      ),
    );
    if (
      fetchMatch &&
      ((!declaredValue(fetchMatch[1]) && !declaredValue(fetchMatch[2])) ||
        isCodeWordAt(clauseStripped, fetchMatch[1] !== undefined ? "OFFSET" : "FETCH", fetchMatch.index ?? 0, grammar))
    ) {
      hasLimit = true;
      existingLimit = fetchMatch[2] === undefined ? 1 : boundCount(fetchMatch[2]);
      existingOffset = fetchMatch[1] !== undefined ? boundOffset(fetchMatch[1]) : undefined;
    }
  }

  // SELECT TOP N - anchored at the real SELECT rather than at the start of
  // the string, so an annotated `SELECT TOP 10` is still seen as bounded. Missing
  // it would inject a second TOP and hand the server invalid SQL.
  if (!hasLimit && keyword === "SELECT") {
    const topMatch = fromKeyword.match(/^SELECT\s+TOP\s+(\d+)\b/i);
    if (topMatch) {
      hasLimit = true;
      existingLimit = parseInt(topMatch[1]);
    }
  }

  // Legacy ROWNUM in the WHERE clause. Read as code words, so a bound written
  // in a comment or inside a literal is not the statement's: read as characters,
  // `… WHERE note = 'ROWNUM <= 10'` said the statement was already bounded and the
  // limiter injected nothing (S5).
  if (
    !hasLimit &&
    (unresolved ? /\bROWNUM\s*<=?\s*\d+/.test(normalized) : hasCodeRownumBound(statement, bodyStart, grammar))
  ) {
    hasLimit = true;
  }

  // OFFSET without LIMIT (rare but possible in some engines). The value may also be one the dialect declares, read as
  // code only, as for LIMIT above.
  const offsetOnlyMatch = hasLimit ? null : clauseStripped.match(new RegExp(`\\bOFFSET\\s+(${value})\\s*$`, "i"));
  const offsetOnly =
    offsetOnlyMatch !== null &&
    (!declaredValue(offsetOnlyMatch[1]) || isCodeWordAt(clauseStripped, "OFFSET", offsetOnlyMatch.index ?? 0, grammar))
      ? offsetOnlyMatch
      : null;
  const hasOffset = hasLimit ? existingOffset !== undefined : offsetOnly !== null;

  if (offsetOnly !== null) {
    existingOffset = boundOffset(offsetOnly[1]);
    // A lone declared OFFSET (`OFFSET NULL`, SF-021) is the statement's own bound: the engine that declares it takes
    // no LIMIT after an OFFSET, so appending one only turned its own "unexpected '<EOF>'" into an error about Studio's
    // LIMIT. Nothing is appended and the engine answers the text as written.
    if (declaredValue(offsetOnly[1])) hasLimit = true;
  }

  // UNION detection - the code word, for the same reason: a comment reading
  // "UNION ALL with archive later" is not a union.
  const isUnion = unresolved
    ? /\bUNION\b/.test(normalized)
    : findCodeWord(statement, "UNION", bodyStart, grammar) !== null;

  // CTE detection (WITH clause) - this answers what the statement LEADS with,
  // which is a different question from what it operates: `WITH t AS (...) INSERT
  // ...` has a CTE and is typed INSERT. So this deliberately stays on the leading
  // keyword and is true for every `WITH`, whatever its type turned out to be.
  const hasCTE = keyword === "WITH";

  // Subquery detection: a SECOND SELECT in the statement's code. Counting the word
  // in the text made `… WHERE note = 'SELECT 1'` a subquery.
  const hasSubquery = unresolved
    ? (normalized.match(/\bSELECT\b/g) || []).length > 1
    : hasRepeatedCodeWord(statement, "SELECT", bodyStart, grammar);

  return {
    type,
    hasLimit,
    existingLimit,
    hasOffset,
    existingOffset,
    isUnion,
    hasCTE,
    hasSubquery,
  };
}

// ============================================================================
// Query Limiting
// ============================================================================

/**
 * Whether `value` is a row bound the limiter takes: a non-negative safe integer, so at most `Number.MAX_SAFE_INTEGER`.
 * Past it, the page probe's `limit + 1` can come back equal to `limit`, and from 1e21 up a number is written in
 * exponent form. `pageOptionError` (`src/lib/api/page-probe.ts`) holds a request's `options.limit` and `options.offset`
 * to it with one to spare, so neither a bound a route accepts nor the probe's `limit + 1` past it is refused here.
 */
export function isRowBound(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Throws the `QueryError` a `limit` or an `offset` that is not a row bound (`isRowBound`) gets. `applyQueryLimit`
 * calls it before anything else, and so does every `prepareQuery` that pages without `applyQueryLimit`.
 */
export function assertRowBounds(limit: unknown, offset: unknown, type?: string): void {
  if (!isRowBound(limit)) throw new QueryError("The row limit must be a non-negative integer", type);
  if (!isRowBound(offset)) throw new QueryError("The row offset must be a non-negative integer", type);
}

/**
 * Adds a LIMIT to a SELECT statement, or updates the LIMIT it already has, under the no-connection grammar
 * (`resolveSqlGrammar`); `applyLimitUnderGrammar` writes it under an engine record's grammar.
 *
 * `limit` and `offset` must each be a row bound (`isRowBound`): any other value throws a `QueryError`
 * (`assertRowBounds`) before anything else is done. A caller holding a request's page options checks them first, as
 * the routes do with `pageOptionError`.
 */
export function applyQueryLimit(
  sql: string,
  limit: number,
  offset: number = 0,
  options: Partial<QueryLimitOptions> = {},
): LimitedQueryResult {
  return limitUnderGrammar(sql, limit, offset, resolveSqlGrammar(), options);
}

/**
 * What `applyQueryLimit` answers, written under `grammar` itself, for a reader holding an engine record's grammar: the
 * host's page writer (src/lib/db/host-paging.ts). Its `QueryError` names no engine type.
 */
export function applyLimitUnderGrammar(
  sql: string,
  limit: number,
  offset: number,
  grammar: SqlGrammar,
  options: Partial<QueryLimitOptions> = {},
): LimitedQueryResult {
  return limitUnderGrammar(sql, limit, offset, grammar, options);
}

/** The body of `applyQueryLimit` and `applyLimitUnderGrammar`; its `QueryError` names no engine type. */
function limitUnderGrammar(
  sql: string,
  limit: number,
  offset: number,
  grammar: SqlGrammar,
  options: Partial<QueryLimitOptions>,
): LimitedQueryResult {
  assertRowBounds(limit, offset);
  const { forceLimit = false } = options;
  const info = analyzeUnderGrammar(sql, grammar);

  // Not a SELECT: add no limit.
  if (info.type !== "SELECT") {
    return {
      sql,
      wasLimited: false,
      appliedLimit: 0,
      appliedOffset: 0,
    };
  }

  // Keep an existing LIMIT unless forceLimit is set.
  if (info.hasLimit && !forceLimit) {
    return {
      sql,
      wasLimited: false,
      originalLimit: info.existingLimit,
      appliedLimit: info.existingLimit || 0,
      appliedOffset: info.existingOffset || 0,
    };
  }

  // The clause goes between the statement and its trailing trivia, and the
  // trivia is re-attached verbatim. Appending after the trivia instead is what
  // let a trailing line comment swallow the bound - together with the `;`, which
  // then sat inside the comment too. Splitting here rather than normalising the
  // tail also leaves the emitted SQL byte-identical for every statement that
  // carries no trailing trivia, which is nearly all of them.
  //
  // A statement whose end may not be cut is returned untouched: there is nowhere
  // honest to put the clause, and `wasLimited: false` says so. One shape always
  // reaches that - a literal two dialects would close in different places
  // (`… WHERE name = 'O\'Brien';`, where inserting on a guess puts the bound after
  // the `;`). A trailing `#` run reaches it only when NO dialect was named, since
  // it is a comment in some dialects and a temp table, an identifier or an
  // operator in the rest, and a named dialect has already told them apart.
  const source = sql.trim();
  const { end, rewritable } = readStatementEnd(source, grammar);

  if (!rewritable) {
    return { sql, wasLimited: false, originalLimit: info.existingLimit, appliedLimit: 0, appliedOffset: 0 };
  }

  let statement = source.slice(0, end);
  const trailing = source.slice(end);

  // A dialect's trailing-clause run comes off the end first (#1398) and is
  // re-attached after the bound, so the clauses that must FOLLOW the row bound -
  // `AS OF`, `BYPASS CACHE` and `USING TIMEOUT`, `ALLOW FILTERING` - keep the
  // place their grammar demands instead of refusing the statement. A comment the
  // writer put between the code and the clause is re-attached between the bound
  // and the clause, its own closing newline kept, so the bound is written in code
  // rather than inside the comment. The analysis above read the same run off the
  // same statement, so an existing bound followed by one never reaches this
  // rewrite.
  const { code, midTrivia, clauseRun, exhausted } = stripTrailingClauses(statement, grammar);
  if (exhausted) {
    throw new QueryError(
      `The statement ends in more than ${MAX_TRAILING_CLAUSES} clauses that must follow the row limit`,
    );
  }
  statement = code;

  // Remove the existing LIMIT/OFFSET when forceLimit is set. These are anchored
  // at the end of the STATEMENT, so a trailing comment neither hides the bound
  // from them nor gets torn apart by them.
  if (info.hasLimit && forceLimit) {
    const value = rowBoundValue(grammar);
    // LIMIT offset, count
    statement = statement.replace(/\bLIMIT\s+\d+\s*,\s*\d+\s*$/i, "").trim();
    // Standard style: LIMIT count OFFSET offset, either value one the dialect declares (SF-021)
    statement = statement
      .replace(new RegExp(`\\bLIMIT\\s+(?:${value})(?:\\s+OFFSET\\s+(?:${value}))?\\s*$`, "i"), "")
      .trim();
    // A lone declared OFFSET skips nothing, so it goes too and the bound written below is the whole bound; a digit
    // OFFSET stays where it stood, as it always did.
    statement = statement
      .replace(new RegExp(`\\bOFFSET\\s+(${value})\\s*$`, "i"), (match, bound: string, index: number) =>
        boundCount(bound) === undefined && isCodeWordAt(statement, "OFFSET", index, grammar) ? "" : match,
      )
      .trim();
  }

  // Add the LIMIT/OFFSET clause.
  const limitClause = offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`;

  return {
    sql: `${statement} ${limitClause}${midTrivia}${clauseRun}${trailing}`,
    wasLimited: true,
    boundAt: statement.length + 1,
    originalLimit: info.existingLimit,
    appliedLimit: limit,
    appliedOffset: offset,
  };
}

/**
 * Quickly checks whether the statement has a LIMIT.
 */
export function hasQueryLimit(sql: string): boolean {
  const info = analyzeQuery(sql);
  return info.hasLimit;
}

/**
 * Checks whether the statement is a SELECT, read under the no-connection grammar, as `analyzeQuery` reads it.
 */
export function isSelectQuery(sql: string): boolean {
  const info = analyzeQuery(sql);
  return info.type === "SELECT";
}

// ============================================================================
// An error about the bound Studio added
// ============================================================================

/**
 * The note an engine error gets when it points into the row bound Studio added (SF-022). Plain words, no backticks:
 * the results panel, the toast and History show an error message as text, so a code span would show its backticks.
 */
export function appendedBoundNote(addition: string): string {
  return `Studio added the clause ${addition} to this statement to bound its rows, so a position or token this error names may be in that clause rather than in your text.`;
}

/**
 * The clause the limiter added to `written` in `sent`: where it starts there, from 0, and its text, opening with the
 * blank the limiter puts before it. Undefined where nothing was added, and where `sent` is not `written` with one
 * clause in it.
 *
 * The limiter drops the blank space around a statement (`limitUnderGrammar`). What follows its clause may open as the
 * clause does, with a blank or with its first letters (`LOCK IN SHARE MODE` after `LIMIT 501`), so the clause starts at
 * the last blank up to which the two texts agree, and the rest must agree too.
 */
function addedClause(written: string, sent: string): { start: number; text: string } | undefined {
  const own = written.trim();
  let same = 0;
  while (same < own.length && own[same] === sent[same]) same++;
  const start = sent.lastIndexOf(" ", same);
  const end = start + sent.length - own.length;
  if (start < 0 || end <= start || sent.slice(end) !== own.slice(start)) return undefined;
  return { start, text: sent.slice(start, end) };
}

/**
 * The place in `written` of `position`, a place in `sent`, where `sent` is `written` with one text of Studio's added:
 * before it, as a plan statement adds its `EXPLAIN`, or inside or after it, as the limiter adds its clause
 * (`addedClause`). Both count from 1, and the end of a text is the place after its last character. Undefined for a
 * place in the added text, which is none of the writer's, for one beyond the end of `sent`, and where `sent` is no such
 * text.
 */
export function writtenPosition(position: number, written: string, sent: string): number | undefined {
  if (position > sent.length + 1) return undefined;
  if (sent.endsWith(written)) {
    const own = position - (sent.length - written.length);
    return own > 0 ? own : undefined;
  }
  const clause = addedClause(written, sent);
  if (clause === undefined) return undefined;
  const leading = written.length - written.trimStart().length;
  if (position <= clause.start) return leading + position;
  return position > clause.start + clause.text.length ? leading + position - clause.text.length : undefined;
}

/**
 * Whether an engine message is a syntax error that points at `token`, one word or number of the clause Studio added,
 * in a shape an engine uses to name the token it stopped at. The token must be the quoted token itself (or the first
 * word of a quoted rest of the statement), spelt as Studio wrote it, so a message that only contains the word or the
 * number is not taken: `column "limit" does not exist` or `invalid input syntax for type integer: "foo 501"`,
 * `Unknown column 'limit'`, an "Expected one of: ... LIMIT, OFFSET" list, and a message
 * that quotes the whole statement sent. A message that points at the clause in another shape gets no note: a missing
 * note leaves the engine's own message as it was, a wrong one blames a clause that is not at fault.
 */
function pointsAt(message: string, token: string): boolean {
  const end = "(?![A-Za-z0-9_])";
  return [
    // `syntax error at or near "LIMIT"`, `... to use near 'LIMIT 501' at line 1`, `near "LIMIT": syntax error`,
    // `Incorrect syntax near 'TOP'.` or `near the keyword 'TOP'.`
    new RegExp(`\\bnear (?:the keyword )?['"]${token}${end}`),
    // `syntax error line 1 at position 35 unexpected '501'.`
    new RegExp(`\\bunexpected '${token}'`),
    // `Syntax error: failed at position 38 (501): 501.`
    new RegExp(`\\bfailed at position \\d+ \\('?${token}'?\\)`),
  ].some((shape) => shape.test(message));
}

/**
 * The note an engine error of `message` gets where it points into the bound Studio added to the user's statement
 * `written`, sent as `sent` (`appendedBoundNote`), or undefined: when nothing was added, when `message` already holds
 * the note, or when it is not a syntax error that points at one of the addition's words or numbers (`pointsAt`).
 */
export function appendedBoundNoteOf(message: string, written: string, sent: string): string | undefined {
  const addition = addedClause(written, sent.trim())?.text.trim();
  if (addition === undefined) return undefined;
  const note = appendedBoundNote(addition);
  if (message.includes(note)) return undefined;
  const tokens = addition.match(/[A-Za-z_]+|\d+/g) ?? [];
  return tokens.some((token) => pointsAt(message, token)) ? note : undefined;
}

/**
 * Adds `appendedBoundNote` to an engine error that points into the bound Studio added to the user's statement, so a
 * syntax error "at position 35 unexpected '501'" or "near LIMIT" is not read as a fault in text the user never
 * wrote. The error is the same object, its class and category kept, with the note after its message, once. It is
 * left alone when it is not an `Error`, and where `appendedBoundNoteOf` answers no note. A provider package's error
 * is never written to: its note is `notePackageBound`'s (src/lib/api/package-errors.ts).
 */
export function noteAppendedBound(error: unknown, written: string, sent: string): unknown {
  if (!(error instanceof Error)) return error;
  const note = appendedBoundNoteOf(error.message, written, sent);
  if (note !== undefined) error.message = `${error.message} ${note}`;
  return error;
}
