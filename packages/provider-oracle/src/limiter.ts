/**
 * The statement reading the session's row bound is decided by: a copy of the members of Studio's query limiter the
 * legacy Oracle provider read (src/lib/db/utils/query-limiter.ts at 06446c4c0: `analyzeQuery`'s reading, here
 * `analyzeUnderGrammar` with the readers it calls, `isRowBound`, `assertRowBounds`, `DEFAULT_QUERY_LIMIT` and
 * `MAX_UNLIMITED_ROWS`), equal to packages/provider-mssql/src/limiter.ts, which the package holds since it imports
 * nothing from Studio. Every reader runs under the grammar the caller hands it, the manifest's Oracle grammar, over the
 * SDK's span, word and keyword readers, the `ROWNUM <= n` probe included; the rewrite that appends a `LIMIT` is
 * Studio's alone and is not copied, since the session writes Oracle's own `FETCH FIRST` and `OFFSET ... FETCH` bound.
 *
 * The statement's type comes from the SDK's `readLeadingKeyword`, which skips comments as well as whitespace, so an
 * annotated SELECT is still a SELECT (#275); for a statement leading with `WITH` it comes from `readOperativeKeyword`,
 * since the CTE list is a preamble (#287). The probes that read the statement's whole BODY read code words through
 * `findCodeWord`, so a word the statement merely MENTIONS in a literal or a comment does not answer for it (S5), and
 * where the statement ENDS comes from `readStatementEnd` (./statement-end), the one reading both the "already bounded"
 * probes and the session's bound use (#280).
 */

import {
  findCodeWord,
  hasUnterminatedSpan,
  readCteBodyWrite,
  readLeadingKeyword,
  readOperativeKeyword,
  readSqlSpan,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import { QueryError } from "./errors";
import { readStatementEnd } from "./statement-end";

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
 * valid PostgreSQL: `… WHERE rownum[1] <= 10` reads a column named `rownum`
 * holding an array, which is not an Oracle row bound, and a reader that took the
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

/** Whether the statement's CODE carries an Oracle `ROWNUM <= n` bound at or after `from`. */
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

/** The most trailing clauses one statement's run is stripped of; a longer run is refused (Studio's `applyQueryLimit`). */
const MAX_TRAILING_CLAUSES = 64;

const anchoredClauses = new WeakMap<RegExp, RegExp>();

/**
 * A declared clause pattern anchored as a whole, behind a character that is not whitespace and at the statement's end,
 * compiled once per pattern. The whole pattern is grouped, so a source with a top-level alternative is anchored at both
 * ends too: anchoring its first alternative alone would try every later one from each position of a whitespace run, in
 * time quadratic in the run's length, and an earlier alternative that does not end in `\s*$` would match in the middle
 * of a statement and strip the text after it (docs/providers/CONTRACT.md, clause S-6).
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
 * is a table alias PostgreSQL accepts (an unreserved keyword) - so a match that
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
 * Materialize's `AS OF`, ScyllaDB's `BYPASS CACHE` and `USING TIMEOUT`, CQL's
 * `ALLOW FILTERING` - and both this module's halves need the same reading: the
 * end-anchored probes below must see an existing bound that a trailing clause
 * follows (it is not at the end they read otherwise, so `LIMIT 10 BYPASS CACHE`
 * was "unbounded" and a second bound was appended), and the rewrite must place
 * the bound BEFORE the run it re-attaches verbatim, writer's spacing included.
 *
 * The run is stripped one clause per pattern, from the end backward, so a
 * statement carrying several of them keeps them in the order they were written.
 * The passes are not capped at the declaration's length: a dialect can name
 * the same clause twice in a chain (MySQL's `FOR SHARE OF t1 FOR UPDATE OF
 * t2`, #1981), so the loop runs until a pass strips nothing, or until it has
 * stripped `MAX_TRAILING_CLAUSES` clauses: `exhausted` then says the run went on,
 * and Studio's `applyQueryLimit` refuses the statement rather than write the bound inside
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
 * end - the same reading Studio's `applyQueryLimit` gives the statement's own trailing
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

/** The statement's shape, read under `grammar`: its type, its row bound and offset, and its union, CTE and subquery. */
export function analyzeUnderGrammar(sql: string, grammar: SqlGrammar): ParsedQueryInfo {
  // The statement's own text, with its trailing trivia and terminator removed.
  // Every end-anchored probe below reads THIS rather than the raw input: the
  // anchor is what keeps them off a statement that merely mentions a bound, and
  // a trailing comment used to sit between the anchor and the bound, so a real
  // `LIMIT 10 -- note` read as unbounded while `-- LIMIT 10` read as bounded.
  //
  // Only the END is read here. Whether that end may be CUT is a separate answer
  // and belongs to Studio's `applyQueryLimit` and to the providers that append their own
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
  // the character BEFORE the position it is asked about to tell an Oracle `q'…'`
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
  // Studio's `applyQueryLimit` refuses to rewrite such a statement anyway (`readStatementEnd`
  // reports it unrewritable), so the fallback can only widen what is REPORTED and
  // can never place a bound.
  const unresolved = hasUnterminatedSpan(fromKeyword, grammar);

  // A `WITH` statement is typed by the keyword its CTE list OPERATES, not by the
  // keyword it opens with and not by a `SELECT` found in its text. Asking whether
  // the text contained `SELECT` let the `INSERT INTO ... SELECT` idiom answer for
  // the whole statement, so a data-modifying CTE was typed SELECT and a LIMIT was
  // appended to it - and in PostgreSQL that LIMIT applies to the rows the
  // statement WRITES, committing at most `limit` of them while the UI reported a
  // truncated result set (#287). The operative keyword is reported as its own type
  // rather than as a blanket OTHER: the session, its one consumer, tests
  // `=== "SELECT"` and nothing else, so the honest answer costs nothing.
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
  // A count or an offset is a digit run, or one of the values the dialect declares (Snowflake's `NULL`, `''` and
  // `$$$$`, SF-021); the MySQL `LIMIT x, y` form stays digits only.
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
    // LIMIT x, y format (MySQL style) veya LIMIT x OFFSET y
    if (limitMatch[2] !== undefined) {
      // LIMIT offset, count (MySQL style)
      existingOffset = parseInt(limitMatch[1]);
      existingLimit = parseInt(limitMatch[2]);
    } else {
      existingLimit = boundCount(limitMatch[1]);
      existingOffset = limitMatch[3] ? boundOffset(limitMatch[3]) : undefined;
    }
  }

  // OFFSET/FETCH row limiting, read as one clause: [OFFSET m [ROW|ROWS]] FETCH {FIRST|NEXT} [n] {ROW|ROWS}
  // {ONLY|WITH TIES}, an omitted count (`FETCH FIRST ROW ONLY`) meaning 1 row. That is every shape the engines
  // accept between them, not what each one accepts: PostgreSQL takes all of it, Oracle needs ROW|ROWS after
  // OFFSET, Db2 has no WITH TIES, and SQL Server takes FETCH only after `OFFSET m {ROW|ROWS}`, always with a count
  // and only with ONLY. A shape the engine rejects still reads as the statement's own bound and is kept as written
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

  // MSSQL: SELECT TOP N - anchored at the real SELECT rather than at the start of
  // the string, so an annotated `SELECT TOP 10` is still seen as bounded. Missing
  // it would inject a second TOP and hand the server invalid SQL.
  if (!hasLimit && keyword === "SELECT") {
    const topMatch = fromKeyword.match(/^SELECT\s+TOP\s+(\d+)\b/i);
    if (topMatch) {
      hasLimit = true;
      existingLimit = parseInt(topMatch[1]);
    }
  }

  // Oracle legacy: ROWNUM in WHERE clause. Read as code words, so a bound written
  // in a comment or inside a literal is not the statement's: read as characters,
  // `… WHERE note = 'ROWNUM <= 10'` said the statement was already bounded and the
  // limiter injected nothing (S5).
  if (
    !hasLimit &&
    (unresolved ? /\bROWNUM\s*<=?\s*\d+/.test(normalized) : hasCodeRownumBound(statement, bodyStart, grammar))
  ) {
    hasLimit = true;
  }

  // OFFSET without LIMIT (rare but possible in PostgreSQL). The value may also be one the dialect declares, read as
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
    // A lone declared OFFSET (Snowflake's `OFFSET NULL`, SF-021) is the statement's own bound: Snowflake takes no
    // LIMIT after an OFFSET, so appending one only turned its own "unexpected '<EOF>'" into an error about Studio's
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
 * Throws the `QueryError` a `limit` or an `offset` that is not a row bound (`isRowBound`) gets. Studio's `applyQueryLimit`
 * calls it before anything else, and so does the session's `prepareQuery`, which pages without `applyQueryLimit`.
 */
export function assertRowBounds(limit: unknown, offset: unknown): void {
  if (!isRowBound(limit)) throw new QueryError("The row limit must be a non-negative integer");
  if (!isRowBound(offset)) throw new QueryError("The row offset must be a non-negative integer");
}
