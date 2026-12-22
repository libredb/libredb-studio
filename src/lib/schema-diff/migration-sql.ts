import {
  type ExecutionUnit,
  hasLoneCarriageReturnInLineComment,
  hasUnterminatedSpan,
  IDENTIFIER_START,
  readSqlSpan,
  readSqlWord,
  spanGrammarOf,
  type SqlGrammar,
  type SqlSpanKind,
  splitExecutionUnits,
  splitStatements,
} from "@libredb/provider-sdk/sql";
import { hasExecutableComment } from "@/lib/sql/executable-comment";

export interface MigrationTransactionWrapper {
  readonly begin: string;
  readonly commit: string;
}

export interface UnwrappedMigrationSql {
  readonly wrapped: boolean;
  readonly innerSql: string;
  readonly units: readonly ExecutionUnit[];
}

export type MigrationSqlParseOutcome =
  { readonly ok: true; readonly migration: UnwrappedMigrationSql } | { readonly ok: false; readonly error: string };

const SINGLE_WORD_TX_CONTROLS = new Set(["BEGIN", "COMMIT", "ROLLBACK", "ABORT", "SAVEPOINT", "RELEASE", "END"]);
const TWO_WORD_TX_CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["BEGIN", "TRANSACTION"],
  ["BEGIN", "TRAN"],
  ["BEGIN", "WORK"],
  ["BEGIN", "IMMEDIATE"],
  ["BEGIN", "DEFERRED"],
  ["BEGIN", "EXCLUSIVE"],
  ["COMMIT", "TRANSACTION"],
  ["COMMIT", "TRAN"],
  ["COMMIT", "WORK"],
  ["ROLLBACK", "TRANSACTION"],
  ["ROLLBACK", "TRAN"],
  ["ROLLBACK", "WORK"],
  ["ROLLBACK", "TO"],
  ["START", "TRANSACTION"],
  ["RELEASE", "SAVEPOINT"],
  ["PREPARE", "TRANSACTION"],
  ["SET", "TRANSACTION"],
  ["END", "TRANSACTION"],
  ["END", "WORK"],
];

const ROUTINE_CREATE_MODIFIERS = new Set([
  "OR",
  "REPLACE",
  "ALTER",
  "TEMP",
  "TEMPORARY",
  "EDITIONABLE",
  "NONEDITIONABLE",
]);
const ROUTINE_KINDS = new Set(["PROC", "PROCEDURE", "FUNCTION", "TRIGGER", "PACKAGE"]);
const BEGIN_TX_SECOND_WORDS = new Set(["TRANSACTION", "TRAN", "WORK", "IMMEDIATE", "DEFERRED", "EXCLUSIVE"]);
const PROCEDURAL_END_FOLLOWERS = new Set(["IF", "LOOP"]);
const DDL_NAME_INTRODUCERS = new Set([
  "TABLE",
  "COLUMN",
  "INDEX",
  "CONSTRAINT",
  "VIEW",
  "SCHEMA",
  "DATABASE",
  "SEQUENCE",
  "TYPE",
  "DOMAIN",
  "TRIGGER",
  "FUNCTION",
  "PROCEDURE",
  "PACKAGE",
  "EXISTS",
]);

interface StatementTokens {
  readonly words: readonly string[];
  readonly onlyWords: boolean;
}

interface CodeToken {
  readonly text: string;
  readonly sawNewlineBefore: boolean;
  readonly prevPunct: string | null;
  readonly parenDepth: number;
}

function isTriviaSpan(kind: SqlSpanKind): boolean {
  return kind === "whitespace" || kind === "line-comment" || kind === "block-comment";
}

/** Whether `sql` contains any non-trivia character under `grammar`. */
function hasSqlCodeContent(sql: string, grammar: SqlGrammar): boolean {
  const spanGrammar = spanGrammarOf(grammar);
  let i = 0;
  while (i < sql.length) {
    const span = readSqlSpan(sql, i, spanGrammar);
    if (span !== null && isTriviaSpan(span.kind)) {
      i = span.end;
      continue;
    }
    return true;
  }
  return false;
}

function tokenizeStatementWords(sql: string, grammar: SqlGrammar): StatementTokens {
  const spanGrammar = spanGrammarOf(grammar);
  const words: string[] = [];
  let onlyWords = true;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === ";") {
      i += 1;
      const rest = sql.slice(i);
      if (hasSqlCodeContent(rest, grammar)) onlyWords = false;
      break;
    }
    const span = readSqlSpan(sql, i, spanGrammar);
    if (span !== null) {
      if (!isTriviaSpan(span.kind)) onlyWords = false;
      i = span.end;
      continue;
    }
    if (IDENTIFIER_START.test(ch)) {
      const word = readSqlWord(sql, i);
      if (word !== null) {
        words.push(word.text);
        i = word.end;
        continue;
      }
    }
    onlyWords = false;
    i += 1;
  }
  return { words, onlyWords };
}

function wrapperMatches(stmt: StatementTokens, expected: StatementTokens): boolean {
  return (
    stmt.onlyWords &&
    expected.onlyWords &&
    stmt.words.length > 0 &&
    stmt.words.length === expected.words.length &&
    stmt.words.every((word, idx) => word === expected.words[idx])
  );
}

/**
 * Extracts code words (skipping literals, quoted identifiers, comments, and subscripts) along with parenthesis depth
 * and newline/punctuation context for parser-aware statement analysis. Returns `null` when parentheses are unbalanced.
 */
function scanUnitCodeTokens(sql: string, grammar: SqlGrammar): readonly CodeToken[] | null {
  const spanGrammar = spanGrammarOf(grammar);
  const tokens: CodeToken[] = [];
  let parenDepth = 0;
  let sawNewline = false;
  let prevPunct: string | null = null;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "\n" || ch === "\r") {
      sawNewline = true;
      i += 1;
      continue;
    }
    const span = readSqlSpan(sql, i, spanGrammar);
    if (span !== null) {
      if (sql.slice(i, span.end).includes("\n") || sql.slice(i, span.end).includes("\r")) {
        sawNewline = true;
      }
      if (!isTriviaSpan(span.kind)) {
        // A non-trivia span (string literal, quoted identifier, subscript) is its own value/operand, not an unquoted introducer.
        tokens.push({ text: "", sawNewlineBefore: sawNewline, prevPunct, parenDepth });
        sawNewline = false;
        prevPunct = null;
      }
      i = span.end;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      prevPunct = "(";
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth < 0) return null;
      prevPunct = ")";
      sawNewline = false;
      i += 1;
      continue;
    }
    if (IDENTIFIER_START.test(ch)) {
      const word = readSqlWord(sql, i);
      if (word !== null) {
        tokens.push({
          text: word.text,
          sawNewlineBefore: sawNewline,
          prevPunct,
          parenDepth,
        });
        sawNewline = false;
        prevPunct = null;
        i = word.end;
        continue;
      }
    }
    if (!/\s/.test(ch)) {
      prevPunct = ch;
    }
    i += 1;
  }

  if (parenDepth !== 0) return null;
  return tokens;
}

/**
 * Recognizes a routine/trigger DDL header (`CREATE [OR REPLACE | OR ALTER | TEMP ...] PROC|PROCEDURE|FUNCTION|TRIGGER|PACKAGE`
 * or `ALTER PROC|PROCEDURE|FUNCTION|TRIGGER|PACKAGE`). Note that `VIEW` is deliberately excluded.
 */
function routineHeaderEnd(tokens: readonly CodeToken[]): number {
  const realWords = tokens.filter((t) => t.text !== "");
  if (realWords.length < 2) return -1;
  const first = realWords[0].text;
  if (first !== "CREATE" && first !== "ALTER") return -1;
  let idx = 1;
  if (first === "CREATE") {
    while (idx < realWords.length && ROUTINE_CREATE_MODIFIERS.has(realWords[idx].text)) {
      idx += 1;
    }
  }
  if (idx >= realWords.length || !ROUTINE_KINDS.has(realWords[idx].text)) return -1;
  const kindToken = realWords[idx];
  return tokens.indexOf(kindToken);
}

/**
 * Scans a single execution unit (or statement) and returns an error description if it contains executable transaction
 * control, unbalanced procedural blocks, or unbalanced delimiters. Preserves `CREATE PROCEDURE` / `CREATE TRIGGER`
 * bodies that have balanced procedural blocks (or body string literals) while failing closed on ambiguity or trailing
 * executable transaction control outside the body.
 */
function inspectUnitForTransactionControl(sql: string, grammar: SqlGrammar): string | undefined {
  const tokens = scanUnitCodeTokens(sql, grammar);
  if (tokens === null) {
    return "Migration SQL contains unbalanced parentheses";
  }
  if (tokens.length === 0) return undefined;

  const routineIdx = routineHeaderEnd(tokens);
  const isRoutine = routineIdx >= 0;

  const frameStack: ("body" | "case")[] = [];
  const leadingWord = tokens.find((t) => t.text !== "")?.text ?? "";

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.text === "") continue;
    const prevWord = i > 0 ? tokens[i - 1].text : "";
    const nextWord = i + 1 < tokens.length ? tokens[i + 1].text : "";

    if (tok.parenDepth > 0) continue;

    // Inside a verified routine definition (CREATE/ALTER PROCEDURE/FUNCTION/TRIGGER/PACKAGE), track BEGIN..END and
    // CASE..END nesting on a frame stack so transaction control inside the stored definition is allowed only while inside
    // the routine body frame.
    if (isRoutine && i > routineIdx) {
      if (tok.text === "BEGIN" && !BEGIN_TX_SECOND_WORDS.has(nextWord)) {
        frameStack.push("body");
        continue;
      }
      if (tok.text === "CASE") {
        frameStack.push("case");
        continue;
      }
      if (tok.text === "END") {
        if (grammar.script.blocks === "pl-sql" && PROCEDURAL_END_FOLLOWERS.has(nextWord)) {
          continue;
        }
        if (frameStack.length > 0) {
          frameStack.pop();
          continue;
        }
        // Stray top-level END outside any CASE or procedural block fails below.
      }
      if (frameStack.includes("body")) continue;
    } else {
      if (tok.text === "CASE") {
        frameStack.push("case");
        continue;
      }
      if (tok.text === "END" && frameStack.at(-1) === "case") {
        frameStack.pop();
        continue;
      }
    }

    // Qualified identifier (e.g., schema.commit) cannot be a transaction-control command.
    if (tok.prevPunct === ".") continue;

    const twoWord = TWO_WORD_TX_CONTROLS.find(([a, b]) => tok.text === a && nextWord === b);
    if (twoWord !== undefined) {
      return `Executable transaction-control command (${twoWord[0]} ${twoWord[1]}) is not allowed inside migration SQL`;
    }

    if (!SINGLE_WORD_TX_CONTROLS.has(tok.text)) continue;

    // Explicit safe DDL clauses: CREATE TEMP TABLE ... ON COMMIT PRESERVE|DELETE|DROP; ON CONFLICT ABORT|ROLLBACK
    if (
      tok.text === "COMMIT" &&
      !tok.sawNewlineBefore &&
      prevWord === "ON" &&
      leadingWord === "CREATE" &&
      (nextWord === "PRESERVE" || nextWord === "DELETE" || nextWord === "DROP")
    ) {
      continue;
    }

    // Unquoted DDL object name right after an introducer on the same line (e.g., ALTER TABLE t ADD COLUMN abort TEXT)
    if (
      tok.text !== "BEGIN" &&
      !tok.sawNewlineBefore &&
      prevWord !== "" &&
      DDL_NAME_INTRODUCERS.has(prevWord) &&
      tok.prevPunct === null
    ) {
      continue;
    }

    return `Executable transaction-control command (${tok.text}) is not allowed inside migration SQL`;
  }

  if (frameStack.length !== 0) {
    return "Migration SQL contains an unclosed procedural BEGIN/CASE block";
  }

  return undefined;
}

/**
 * Checks whether `sql` (typically already unwrapped inner SQL) contains any executable transaction-control statements,
 * unbalanced procedural blocks, or unsafe spans under `grammar`.
 */
export function findEmbeddedTransactionControl(sql: string, grammar: SqlGrammar): string | undefined {
  if (hasUnterminatedSpan(sql, grammar)) {
    return "Migration SQL contains an unterminated string, identifier, or comment";
  }
  if (hasLoneCarriageReturnInLineComment(sql, grammar)) {
    return "Migration SQL contains an unsafe lone carriage return inside a line comment";
  }
  if (hasExecutableComment(sql, grammar)) {
    return "Migration SQL contains executable comments, which are not allowed";
  }
  const units = splitExecutionUnits(sql, grammar).filter((u) => hasSqlCodeContent(u.sql, grammar));
  if (units.length === 0) {
    return "No executable SQL statements found in migration";
  }
  for (const unit of units) {
    const issue = inspectUnitForTransactionControl(unit.sql, grammar);
    if (issue !== undefined) return issue;
  }
  return undefined;
}

/**
 * Pure parser-aware migration SQL validator and provider-wrapper unwrapper shared between server route validation and
 * client confirmation strategy disclosure.
 */
export function validateAndUnwrapMigrationWith(
  sql: string,
  readsSqlText: boolean,
  grammar: SqlGrammar | null,
  wrapper: MigrationTransactionWrapper | null,
): MigrationSqlParseOutcome {
  if (!readsSqlText || grammar === null) {
    return {
      ok: false,
      error: "Direct migration application requires a SQL engine whose statement grammar Studio reads.",
    };
  }
  if (hasUnterminatedSpan(sql, grammar)) {
    return { ok: false, error: "Migration SQL contains an unterminated string, identifier, or comment" };
  }
  if (hasLoneCarriageReturnInLineComment(sql, grammar)) {
    return {
      ok: false,
      error: "Migration SQL contains an unsafe lone carriage return inside a line comment",
    };
  }
  if (hasExecutableComment(sql, grammar)) {
    return { ok: false, error: "Migration SQL contains executable comments, which are not allowed" };
  }

  let wrapped = false;
  let candidateSql = sql;

  const statements = wrapper && splitStatements(sql, grammar).filter((stmt) => hasSqlCodeContent(stmt.sql, grammar));
  if (wrapper && statements?.length) {
    const beginTokens = tokenizeStatementWords(wrapper.begin, grammar);
    const commitTokens = tokenizeStatementWords(wrapper.commit, grammar);
    const startsWrapped = wrapperMatches(tokenizeStatementWords(statements[0].sql, grammar), beginTokens);
    const endsWrapped = wrapperMatches(
      tokenizeStatementWords(statements[statements.length - 1].sql, grammar),
      commitTokens,
    );

    if (startsWrapped && endsWrapped) {
      if (statements.length < 3) {
        return { ok: false, error: "Migration transaction wrapper contains no executable statements" };
      }
      const innerStatements = statements.slice(1, -1);
      candidateSql = sql.slice(innerStatements[0].start, innerStatements[innerStatements.length - 1].end);
      wrapped = true;
    }
  }

  const units = splitExecutionUnits(candidateSql, grammar).filter((u) => hasSqlCodeContent(u.sql, grammar));
  if (units.length === 0) {
    return {
      ok: false,
      error: wrapped
        ? "Migration transaction wrapper contains no executable statements"
        : "No executable SQL statements found in migration",
    };
  }

  for (const unit of units) {
    const issue = inspectUnitForTransactionControl(unit.sql, grammar);
    if (issue !== undefined) {
      return { ok: false, error: issue };
    }
  }

  const innerSql = candidateSql.slice(units[0].start, units[units.length - 1].end);
  return { ok: true, migration: { wrapped, innerSql, units } };
}
