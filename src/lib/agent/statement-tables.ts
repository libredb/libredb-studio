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

/** The words that end a FROM clause: each begins another clause or another query, whose commas separate no tables. */
const ENDS_FROM: ReadonlySet<string> = new Set([
  "WHERE",
  "PREWHERE",
  "GROUP",
  "HAVING",
  "ORDER",
  "BY",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "FOR",
  "WINDOW",
  "QUALIFY",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "MINUS",
  "CONNECT",
  "START",
  "SELECT",
  "VALUES",
  "SET",
  "INTO",
  "UPDATE",
  "OUTPUT",
  "RETURNING",
  "SETTINGS",
  "FORMAT",
  "OPTION",
]);

/** The keywords a write names its table after. */
const WRITES: ReadonlySet<string> = new Set(["INTO", "UPDATE", "TABLE"]);

/** Words after which UPDATE is no write: `FOR UPDATE`, `FOR NO KEY UPDATE`, `ON DUPLICATE KEY UPDATE`, `ON UPDATE CASCADE`. */
const NO_WRITE_AFTER: ReadonlySet<string> = new Set(["FOR", "KEY", "ON"]);

/** Words that stand before a table and are none. */
const BEFORE_A_TABLE: ReadonlySet<string> = new Set(["ONLY", "LATERAL"]);

/** Names that take the place of a table without being one this database has. */
const NOT_A_TABLE_NAME: ReadonlySet<string> = new Set(["UNNEST", "DUAL"]);

/** Words that are no table where the word beside them and parentheses follow: `ROWS FROM (`, `FINAL TABLE (`. */
const BEFORE_A_KEYWORD: ReadonlyMap<string, string> = new Map([
  ["ROWS", "FROM"],
  ["FINAL", "TABLE"],
  ["OLD", "TABLE"],
  ["NEW", "TABLE"],
]);

/**
 * Words that are no table without quotes even where one is expected: what stood there could not be read, so the
 * statement has gone on. Any other word of `ENDS_FROM` is a name there, as in `FROM settings s, format f`.
 */
const NEVER_A_NAME: ReadonlySet<string> = new Set([
  "SELECT",
  "VALUES",
  "WITH",
  "FROM",
  "WHERE",
  "GROUP",
  "HAVING",
  "ORDER",
  "UNION",
  "SET",
  "ON",
  "OF",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "CROSS",
  "NATURAL",
]);

/** Words that begin a query in parentheses, where a name could stand too. */
const BEGINS_A_QUERY: ReadonlySet<string> = new Set([
  "TABLE",
  "PIVOT",
  "UNPIVOT",
  "DESCRIBE",
  "SHOW",
  "SUMMARIZE",
  "EXPLAIN",
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
]);

/** What stands behind a name in parentheses and never behind the first word of a query there. */
const ENDS_A_NAME = /^[(),.]?$/;

/** An operator, which stands behind a value and never behind a table. */
const OPERATOR = /[=<>!+\-*/%|&^~:]/;

/** `NTH_VALUE(x, 2) FROM FIRST OVER (…)`: the end of the window to count from. */
const FROM_AN_END = /\s+(?:FIRST|LAST)\s+(?:RESPECT|IGNORE|OVER)\b/iy;

/** The functions of the SQL standard that take a FROM between their arguments, as in `EXTRACT(YEAR FROM o.placed_at)`. */
const TAKES_FROM: ReadonlySet<string> = new Set(["EXTRACT", "TRIM", "SUBSTRING", "OVERLAY"]);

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

/** The word that comes next, past whitespace and comments. */
function readNextWord(sql: string, index: number): ReturnType<typeof readSqlWord> {
  return readSqlWord(sql, skipTrivia(sql, index));
}

/** Where the `EXISTS` of `IF EXISTS` or `IF NOT EXISTS` ends, for the `IF` that ends at `end`, or `null` without one. */
function readExistenceTest(sql: string, end: number): number | null {
  const next = readNextWord(sql, end);
  const exists = next?.text === "NOT" ? readNextWord(sql, next.end) : next;
  return exists?.text === "EXISTS" ? exists.end : null;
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
 * A possibly qualified name at `index` in its parts, or `null` when one does not start there.
 *
 * A trailing dot with nothing readable after it yields what was read so far rather
 * than nothing: `film.` is a malformed statement, and losing `film` from the reading
 * would report the whole statement as naming no table at all. A part left out between
 * two dots is an empty one, as in `sales..invoice`.
 */
function readQualifiedName(
  sql: string,
  index: number,
): { readonly parts: readonly string[]; readonly end: number } | null {
  const first = readNamePart(sql, index);
  if (first === null) return null;
  const parts = [first.text];
  let end = first.end;

  while (true) {
    let next = skipTrivia(sql, end);
    if (sql[next] !== ".") return { parts, end };
    next = skipTrivia(sql, next + 1);
    let leftOut = 0;
    while (sql[next] === ".") {
      leftOut += 1;
      next = skipTrivia(sql, next + 1);
    }
    const part = readNamePart(sql, next);
    if (part === null) return { parts, end };
    for (; leftOut > 0; leftOut -= 1) parts.push("");
    parts.push(part.text);
    end = part.end;
  }
}

/** A number with the dot that may end it, so that the word behind `1. FROM` is no part of a name. */
const NUMBER = /\d+\.?/y;

/** What the walk knows at one depth of parentheses. */
interface Level {
  /** Whether a FROM clause is open here, so that a comma expects a table again. */
  inFrom: boolean;
  /**
   * The table expected next: of a FROM clause (`relation`), of parentheses that stand in its place and may hold a query
   * instead (`relation-or-query`), or of a write (`target`), whose name keeps the column list behind it.
   */
  expects: "relation" | "relation-or-query" | "target" | null;
  /** Whether the parentheses hold the arguments of one of the functions of `TAKES_FROM`. */
  readonly takesFrom: boolean;
  /** Whether the parentheses, or some around them, hold the hints of `OPTION (…)`, whose words name no tables. */
  readonly isHint: boolean;
  /** Whether a join opened the clause, so that `USING` names columns and no table. */
  isJoined?: boolean;
  /** The last name read here, for the `name AS (` shape. */
  name?: string;
}

/** Whether the name that ends at `end`, read where a table is expected, is one. */
function isTable(sql: string, name: { readonly parts: readonly string[]; readonly end: number }, isTarget: boolean) {
  if (name.parts.length === 1) {
    const only = name.parts[0].toUpperCase();
    if (NOT_A_TABLE_NAME.has(only)) return false;
    const follows = readNextWord(sql, name.end);
    if (follows !== null && BEFORE_A_KEYWORD.get(only) === follows.text && sql[skipTrivia(sql, follows.end)] === "(") {
      return false;
    }
  }
  // A bracket right at the name is a subscript; one after a space quotes an alias.
  if (sql[name.end] === "[") return false;
  const next = skipTrivia(sql, name.end);
  // `generate_series(1, 10)` in a FROM position is a function call, and there is no
  // such table to be missing from an inventory.
  if (sql[next] === "(") return isTarget;
  if (!isTarget && sql.startsWith("//", next)) return true;
  if (!OPERATOR.test(sql.charAt(next))) return true;
  // `|>` hands the table to the next step of the query, and a slash with nothing behind it ends the statement.
  return sql.startsWith("|>", next) || skipTrivia(sql, next + 1) === sql.length;
}

/**
 * The tables a statement names, each in its parts, in the order it names them, as it wrote them.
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
 * This is a READER, not a parser: where it cannot tell, it misses a name rather than
 * reporting a table that is not there. So a name it did not recognise is not evidence
 * that the statement named no table, which is exactly why the caller reports "tables
 * named that the inventory does not hold" rather than "the statement is valid".
 * Among the misses are the table after `USING` in `MERGE INTO a USING b` and `DELETE
 * FROM a USING b`, and the second table of `UPDATE a, b SET` and `DROP TABLE a, b`,
 * because the word before each means other things too.
 */
export function readStatementNames(sql: string): readonly (readonly string[])[] {
  const referenced: (readonly string[])[] = [];
  const defined = new Set<string>();
  const levels: Level[] = [{ inFrom: false, expects: null, takesFrom: false, isHint: false }];
  /** The word directly before the one being read, and the one before that; empty where something else stands between. */
  let last = "";
  let beforeLast = "";
  let i = 0;

  while (i < sql.length) {
    const span = readSqlSpan(sql, i, DEFAULT_SQL_GRAMMAR);
    if (span !== null && TRIVIA_SPANS.has(span.kind)) {
      i = span.end;
      continue;
    }

    const level = levels[levels.length - 1];
    // Some engines write a line comment so, and none has an operator there.
    if (level.inFrom && sql.startsWith("//", i)) {
      const lineEnd = sql.indexOf("\n", i);
      i = lineEnd === -1 ? sql.length : lineEnd;
      continue;
    }
    const word = span === null ? readSqlWord(sql, i) : null;
    if (level.isHint && word !== null) {
      i = word.end;
      continue;
    }
    const { expects } = level;

    if (expects !== null && word !== null && BEFORE_A_TABLE.has(word.text)) {
      i = word.end;
      continue;
    }
    const afterTest = expects !== null && word?.text === "IF" ? readExistenceTest(sql, word.end) : null;
    if (afterTest !== null) {
      i = afterTest;
      continue;
    }
    // Whatever stands where a table is expected takes its place, a name or not.
    level.expects = null;

    if (expects !== null) {
      const beginsAQuery =
        expects === "relation-or-query" &&
        word !== null &&
        BEGINS_A_QUERY.has(word.text) &&
        !ENDS_A_NAME.test(sql.charAt(skipTrivia(sql, word.end)));
      if (beginsAQuery || (word !== null && NEVER_A_NAME.has(word.text))) {
        if (expects === "relation-or-query") level.inFrom = false;
      } else {
        const name = readQualifiedName(sql, i);
        if (name !== null) {
          if (isTable(sql, name, expects === "target")) referenced.push(name.parts);
          last = "";
          i = name.end;
          continue;
        }
      }
    }

    if (word === null) {
      const quoted = readNamePart(sql, i);
      if (quoted !== null) level.name = quoted.text;
      if (sql[i] === "(") {
        const inTheirPlace = expects === "relation" || expects === "relation-or-query";
        levels.push({
          inFrom: inTheirPlace,
          expects: inTheirPlace ? "relation-or-query" : null,
          takesFrom: TAKES_FROM.has(last),
          isHint: level.isHint || last === "OPTION",
        });
      } else if (sql[i] === ")") {
        if (levels.length > 1) levels.pop();
      } else if (sql[i] === ",") {
        if (level.inFrom) level.expects = "relation";
      } else if (sql[i] === ";" || sql.startsWith("|>", i)) {
        level.inFrom = false;
      }
      last = "";
      if (sql[i] === ".") {
        // The word after a dot is a part of a name, whatever it means elsewhere, and a qualified name defines nothing.
        level.name = undefined;
        const next = skipTrivia(sql, i + 1);
        const part = readSqlWord(sql, next);
        // A FROM that stands apart from the dot is none: the name before it was left unfinished, as in `SELECT u. FROM`.
        const isUnfinished = part?.text === "FROM" && next > i + 1;
        if (part !== null && TAKES_FROM.has(part.text)) last = part.text;
        i = (isUnfinished ? null : readNamePart(sql, next)?.end) ?? i + 1;
        continue;
      }
      NUMBER.lastIndex = i;
      i = NUMBER.test(sql) ? NUMBER.lastIndex : (span?.end ?? i + 1);
      continue;
    }

    const before = last;
    const beforeThat = beforeLast;
    beforeLast = last;
    last = word.text;
    const start = i;
    i = word.end;

    if (word.text === "FROM") {
      // What follows may be no table: an argument of such a function, what `IS [NOT] DISTINCT FROM` compares with, or
      // the end of a window.
      FROM_AN_END.lastIndex = word.end;
      const isNoClause =
        level.takesFrom ||
        (before === "DISTINCT" && (beforeThat === "IS" || beforeThat === "NOT")) ||
        FROM_AN_END.test(sql);
      if (!isNoClause) {
        level.inFrom = true;
        level.isJoined = false;
        level.expects = "relation";
      }
      continue;
    }
    // `ARRAY JOIN` and `LATERAL VIEW` name columns, and `FOR JOIN` says what a hint is for.
    if ((word.text === "JOIN" && before === "ARRAY") || (word.text === "VIEW" && before === "LATERAL")) {
      level.inFrom = false;
      continue;
    }
    if (
      (word.text === "JOIN" && before !== "FOR") ||
      // Before the FROM clause it is an option of the query.
      (word.text === "STRAIGHT_JOIN" && level.inFrom) ||
      (word.text === "APPLY" && (before === "CROSS" || before === "OUTER"))
    ) {
      level.inFrom = true;
      level.isJoined = true;
      level.expects = "relation";
      continue;
    }
    // The columns of a join, which some engines take without parentheses.
    if (word.text === "USING" && level.isJoined && sql[skipTrivia(sql, word.end)] !== "(") level.inFrom = false;
    // Directly before a comma such a word is an alias or a column.
    if (ENDS_FROM.has(word.text) && sql[skipTrivia(sql, word.end)] !== ",") level.inFrom = false;
    if (WRITES.has(word.text) && !(word.text === "UPDATE" && NO_WRITE_AFTER.has(before))) {
      level.expects = "target";
      continue;
    }

    if (word.text === "AS" && level.name !== undefined && sql[skipTrivia(sql, word.end)] === "(") {
      defined.add(level.name.toLowerCase());
    }
    level.name = sql.slice(start, word.end);
  }

  const seen = new Set<string>();
  return referenced.filter((parts) => {
    const key = JSON.stringify(parts).toLowerCase();
    if (seen.has(key) || (parts.length === 1 && defined.has(parts[0].toLowerCase()))) return false;
    seen.add(key);
    return true;
  });
}

/** The names of `readStatementNames`, each as one text: its parts joined with a dot. */
export function readStatementTables(sql: string): readonly string[] {
  return readStatementNames(sql).map((parts) => parts.join("."));
}
