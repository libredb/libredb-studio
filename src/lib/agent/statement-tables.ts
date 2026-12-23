/**
 * The tables a SQL statement names (#396).
 *
 * A module of its own because the browser reads it too, for the line under an answer (#3891), and what checks those
 * names (`plan-statement.ts`) reaches the statement guard, which a page's content security policy does not allow.
 */
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { readSqlSpan, type SqlSpanKind } from "@/lib/sql/spans";
import { readSqlWord } from "@/lib/sql/words";

/** Spans that sit BETWEEN tokens, as opposed to spans a name can be made of. */
const TRIVIA_SPANS: ReadonlySet<SqlSpanKind> = new Set(["whitespace", "line-comment", "block-comment"]);

/**
 * The keywords a table name follows, and what may follow the name.
 *
 * `relation` is the FROM/JOIN position, where a name followed by `(` is a
 * table-valued function rather than a table; `target` is the position a write names
 * (`INSERT INTO t (…)`, `UPDATE t SET …`, `DROP TABLE t`), where the very same
 * parenthesis is a column list and dropping the name would lose the one table a write
 * touches. `list` is the comma-separated FROM list, which JOIN has no form of.
 */
const TABLE_KEYWORDS: ReadonlyMap<string, { readonly list: boolean; readonly parenMeansFunction: boolean }> = new Map([
  ["FROM", { list: true, parenMeansFunction: true }],
  ["JOIN", { list: false, parenMeansFunction: true }],
  ["INTO", { list: false, parenMeansFunction: false }],
  ["UPDATE", { list: false, parenMeansFunction: false }],
  ["TABLE", { list: false, parenMeansFunction: false }],
]);

/**
 * Words that occupy a table position without being a table name.
 *
 * Read as "there is no table here" rather than skipped over, which is the direction
 * that costs a MISS instead of a FALSE ALARM: `FROM ONLY film` reports nothing rather
 * than reporting `ONLY` as a table this database does not have. A wrong unknown-table
 * claim shown to a user about a perfectly good statement is the overstatement this
 * whole design item exists to avoid; a missed name is caught by the same reading the
 * user does.
 */
const NOT_A_TABLE_NAME: ReadonlySet<string> = new Set(["ONLY", "LATERAL", "UNNEST", "VALUES", "SELECT", "DUAL"]);

/** The words a FROM clause belongs to. */
const CLAUSE_OWNERS: ReadonlySet<string> = new Set(["SELECT", "UPDATE", "DELETE"]);

/** What the walk has read of one parenthesised group, or of the statement outside all of them. */
interface Group {
  /** The last two words read, upper-cased. */
  words: readonly [string, string];
  /** Whether nothing but trivia has been read. */
  empty: boolean;
  /** Whether a word that can have a FROM clause stands in it (`CLAUSE_OWNERS`). */
  ownsClause: boolean;
}

/**
 * Whether a FROM read in `group` begins a clause.
 *
 * SQL writes the word in two more places, and in both a value follows it: between the
 * arguments of a function, `EXTRACT(YEAR FROM o.placed_at)` or `TRIM(' ' FROM o.note)`,
 * and in the comparison `IS [NOT] DISTINCT FROM`. A group that opens with the word is a
 * query of the engines that let one start there, and outside every group only the
 * comparison is left.
 */
const beginsClause = (group: Group, depth: number): boolean =>
  !(group.words[1] === "DISTINCT" && (group.words[0] === "IS" || group.words[0] === "NOT")) &&
  (depth === 0 || group.empty || group.ownsClause);

/** Where the next token starts: past whitespace and comments, and nothing else. */
function skipTrivia(sql: string, index: number): number {
  let i = index;
  while (i < sql.length) {
    const span = readSqlSpan(sql, i, DEFAULT_SQL_GRAMMAR);
    if (span === null || !TRIVIA_SPANS.has(span.kind)) return i;
    i = span.end;
  }
  return i;
}

/** One dot-separated part of a name: a bare word, or a quoted identifier. */
function readNamePart(sql: string, index: number): { readonly text: string; readonly end: number } | null {
  const span = readSqlSpan(sql, index, DEFAULT_SQL_GRAMMAR);
  if (span !== null) {
    if (span.kind !== "quoted-identifier") return null;
    // The delimiters are one character each in every grammar this reader is given,
    // and a doubled delimiter inside is how all of them spell one literal character.
    const inner = sql.slice(index + 1, span.terminated ? span.end - 1 : span.end);
    // EVERY doubled delimiter, not the first (#396 review): `replace` with a string
    // pattern rewrites one occurrence, so `"a""b""c"` came back as `a"b""c` and the
    // name never matched the inventory, a real table reported as unknown.
    return { text: inner.replaceAll(sql[index] + sql[index], sql[index]), end: span.end };
  }
  const word = readSqlWord(sql, index);
  // Sliced rather than taken from `word.text`, which is upper-cased for keyword
  // comparison: a name is reported as the model wrote it.
  return word === null ? null : { text: sql.slice(index, word.end), end: word.end };
}

/**
 * A possibly qualified name at `index`, or `null` when one does not start there.
 *
 * A trailing dot with nothing readable after it yields what was read so far rather
 * than nothing: `film.` is a malformed statement, and losing `film` from the reading
 * would report the whole statement as naming no table at all.
 */
function readQualifiedName(sql: string, index: number): { readonly text: string; readonly end: number } | null {
  const parts: string[] = [];
  let i: number | null = index;
  let end = index;

  while (i !== null) {
    const part = readNamePart(sql, i);
    if (part === null) {
      i = null;
      continue;
    }
    parts.push(part.text);
    end = part.end;
    const dot = skipTrivia(sql, part.end);
    i = sql[dot] === "." ? skipTrivia(sql, dot + 1) : null;
  }

  return parts.length === 0 ? null : { text: parts.join("."), end };
}

/**
 * Whether a comma introduces another table after the one just read.
 *
 * A lookahead and not a cursor move: everything it steps over, an `AS`, an alias,
 * is stepped over again by the caller's own walk, so a `JOIN` mistaken for an alias
 * here costs nothing. It only ever answers "is the next thing a comma".
 */
function nextInList(sql: string, after: number): number | null {
  let i = skipTrivia(sql, after);
  const alias = readSqlWord(sql, i);
  if (alias !== null) {
    i = skipTrivia(sql, alias.end);
    // `t AS x, u`: the alias is one word further on than in `t x, u`.
    if (alias.text === "AS") {
      // Read with the NAME reader and not the word one (#396 review): an alias may be
      // quoted, `readSqlWord` sees nothing at the quote, and the cursor stopped short
      // of the comma, so `FROM film AS "f", payments` ended the list at `film` and an
      // invented `payments` escaped the unknown-table finding entirely.
      const named = readNamePart(sql, i);
      if (named !== null) i = skipTrivia(sql, named.end);
    }
  } else {
    // A bare quoted alias, `t "x", u`: not a word either, and the same walk-off.
    const quoted = readNamePart(sql, i);
    if (quoted !== null) i = skipTrivia(sql, quoted.end);
  }
  return sql[i] === "," ? i + 1 : null;
}

/**
 * Reads the table names in one keyword's position, and returns where the last name
 * ended so the caller's walk resumes inside the statement rather than past it.
 */
function readTablePosition(
  sql: string,
  after: number,
  rule: { readonly list: boolean; readonly parenMeansFunction: boolean },
  into: string[],
): number {
  let i: number | null = skipTrivia(sql, after);
  let cursor = i;

  while (i !== null) {
    const name = readQualifiedName(sql, i);
    if (name === null) {
      i = null;
      continue;
    }
    cursor = name.end;
    if (NOT_A_TABLE_NAME.has(name.text.toUpperCase())) {
      i = null;
      continue;
    }
    // `generate_series(1, 10)` in a FROM position is a function call, and there is no
    // such table to be missing from an inventory.
    if (!(rule.parenMeansFunction && sql[skipTrivia(sql, name.end)] === "(")) into.push(name.text);
    const next = rule.list ? nextInList(sql, name.end) : null;
    i = next === null ? null : skipTrivia(sql, next);
  }

  return cursor;
}

/**
 * The tables a statement names, in the order it names them, as it wrote them.
 *
 * Reads the statement's own CODE through the shared span and word readers rather than
 * matching text, for the reason `libredb-studio-plugins/sdk/src/sql/words.ts` records four defects of: a
 * keyword or a name a statement merely MENTIONS, inside a string, a comment, a
 * quoted literal, is not the statement doing it, and `SELECT 'FROM ghosts'` names no
 * table called `ghosts`.
 *
 * Names the statement DEFINES for itself are excluded: a CTE is not a table this
 * database has, and reporting one as unknown would be a false alarm on a perfectly
 * good statement. They are recognised by shape, a name at a parenthesis depth,
 * followed by `AS (` at that same depth, which is what keeps `WITH recent (id) AS
 * (…)` from recording its column list instead of its name.
 *
 * This is a READER, not a parser, and the honest limit is stated where it is spent:
 * it recognises the shapes the plan contract asks for. A name it did not recognise is
 * not evidence that the statement named no table, which is exactly why the caller
 * reports "tables named that the inventory does not hold" rather than "the statement
 * is valid".
 */
export function readStatementTables(sql: string): readonly string[] {
  const referenced: string[] = [];
  const defined = new Set<string>();
  /** The last name read at each parenthesis depth, for the `name AS (` shape. */
  const pending: (string | undefined)[] = [];
  const newGroup = (): Group => ({ words: ["", ""], empty: true, ownsClause: false });
  const groups = [newGroup()];
  let depth = 0;
  let i = 0;

  while (i < sql.length) {
    const group = groups[depth];
    const span = readSqlSpan(sql, i, DEFAULT_SQL_GRAMMAR);
    if (span !== null) {
      if (!TRIVIA_SPANS.has(span.kind)) group.empty = false;
      if (span.kind === "quoted-identifier") pending[depth] = sql.slice(i + 1, Math.max(i + 1, span.end - 1));
      i = span.end;
      continue;
    }

    if (sql[i] === "(") {
      group.empty = false;
      depth += 1;
      groups[depth] = newGroup();
      i += 1;
      continue;
    }
    if (sql[i] === ")") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }

    const word = readSqlWord(sql, i);
    if (word === null) {
      group.empty = false;
      i += 1;
      continue;
    }

    if (CLAUSE_OWNERS.has(word.text)) group.ownsClause = true;
    const rule = TABLE_KEYWORDS.get(word.text);
    if (rule !== undefined && (word.text !== "FROM" || beginsClause(group, depth))) {
      group.empty = false;
      i = readTablePosition(sql, word.end, rule, referenced);
      continue;
    }
    group.words = [group.words[1], word.text];
    group.empty = false;

    const name = pending[depth];
    if (word.text === "AS" && name !== undefined && sql[skipTrivia(sql, word.end)] === "(") {
      defined.add(name.toLowerCase());
    }
    pending[depth] = sql.slice(i, word.end);
    i = word.end;
  }

  const seen = new Set<string>();
  return referenced.filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key) || defined.has(key)) return false;
    seen.add(key);
    return true;
  });
}
