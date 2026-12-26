/**
 * How the SQL of a migration is read before it is applied: by the panel, to say how it will run, and by the server,
 * which runs what this answers (src/lib/api/schema-migration.ts).
 *
 * A migration may hold any statement the editor may run but one that begins or ends a transaction, since Studio decides
 * where a migration's transaction begins and ends and reports by it what was applied. This reading finds the ones that
 * are written. One that a procedure the migration calls runs is not in the text: the COMMIT or the ROLLBACK Studio
 * sends at the end then finds no transaction, and the result says so.
 */
import {
  type ExecutionUnit,
  hasLoneCarriageReturnInLineComment,
  hasUnterminatedSpan,
  indexCodeWords,
  readSqlSpan,
  readSqlWord,
  type SplitStatement,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import { leadingWords } from "@/lib/editor/sandbox-refusal";
import type { MigrationUnit } from "@/lib/schema-diff/migration-execution-types";
import { hasExecutableComment } from "@/lib/sql/executable-comment";
import {
  countCodeStatements,
  splitExecutionUnits,
  splitStatements,
  unitIsModuleBody,
} from "@/lib/sql/statement-splitter";

/** The statements the generator writes a migration between, on an engine that runs it in one transaction. */
export interface MigrationTransactionWrapper {
  readonly begin: string;
  readonly commit: string;
}

/** A migration ready to run: its statements, without the wrapper they were written in. */
export interface UnwrappedMigrationSql {
  readonly innerSql: string;
  /** What is sent to the database one by one, and what each of them is. */
  readonly units: readonly ExecutionUnit[];
  readonly unit: MigrationUnit;
}

export type MigrationSqlParseOutcome =
  { readonly ok: true; readonly migration: UnwrappedMigrationSql } | { readonly ok: false; readonly error: string };

/** The first words of every statement that begins, ends or marks a transaction, on any engine whose SQL Studio reads. */
const TRANSACTION_STATEMENTS = [
  "BEGIN",
  "START TRANSACTION",
  "COMMIT",
  "END",
  "ROLLBACK",
  "ABORT",
  "SAVEPOINT",
  "RELEASE",
  "PREPARE TRANSACTION",
  "SET TRANSACTION",
];

/**
 * The words that say the same inside a batch, whose statements need no separator between them. A batch dialect reserves
 * all four, so one outside a quoted name is always the statement: `BEGIN TRAN` is found by its second word, since
 * `BEGIN` alone opens a block.
 */
const BATCH_TRANSACTION_WORDS: ReadonlySet<string> = new Set(["COMMIT", "ROLLBACK", "TRAN", "TRANSACTION"]);

/** The transaction statement `unit` is or, sent as a batch, holds; `undefined` for none. */
function transactionStatementOf(unit: ExecutionUnit, grammar: SqlGrammar): string | undefined {
  if (grammar.script.unit === "batch") {
    // The rest of such a batch is the module's own text, which runs when the module does, or is a syntax error of it.
    if (unitIsModuleBody(unit, grammar)) return undefined;
    const query = { words: BATCH_TRANSACTION_WORDS, prefixes: [], quotedIdentifiers: false };
    const written = indexCodeWords(unit.sql, query, grammar);
    return [...BATCH_TRANSACTION_WORDS].find((word) => written.find(word) !== null);
  }
  const words = `${leadingWords(unit.sql, grammar).join(" ")} `;
  return TRANSACTION_STATEMENTS.find((statement) => words.startsWith(`${statement} `));
}

type DryRunTokenKind = "word" | "ident" | "string" | "number" | "punct" | "subscript" | "other";

interface DryRunToken {
  readonly kind: DryRunTokenKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const DRY_RUN_PUNCTUATION = new Set(["(", ")", ",", ".", "+", "-", ":"]);
const MULTI_WORD_TYPE_CONTINUATIONS = new Set([
  "PRECISION",
  "VARYING",
  "WITH",
  "WITHOUT",
  "TIME",
  "ZONE",
  "LOCAL",
  "CHAR",
  "CHARACTER",
  "UNSIGNED",
  "ZEROFILL",
  "BYTE",
  "YEAR",
  "MONTH",
  "DAY",
  "HOUR",
  "MINUTE",
  "SECOND",
  "TO",
]);
const DEFAULT_KEYWORDS = new Set([
  "NULL",
  "TRUE",
  "FALSE",
  "CURRENT_TIMESTAMP",
  "CURRENT_DATE",
  "CURRENT_TIME",
  "CURRENT_USER",
  "SESSION_USER",
  "USER",
]);
const STRING_PREFIXES = new Set(["N", "E", "X", "B"]);

/** Reads `sql` into grammar-aware tokens for Dry Run DDL validation, skipping whitespace and comments. */
function tokenizeDryRunStatement(sql: string, grammar: SqlGrammar): DryRunToken[] {
  const tokens: DryRunToken[] = [];
  let i = 0;
  while (i < sql.length) {
    const span = readSqlSpan(sql, i, grammar);
    if (span !== null) {
      if (span.kind !== "whitespace" && span.kind !== "line-comment" && span.kind !== "block-comment") {
        const kind: DryRunTokenKind =
          span.kind === "quoted-identifier" ? "ident" : span.kind === "subscript" ? "subscript" : "string";
        tokens.push({ kind, text: sql.slice(i, span.end), start: i, end: span.end });
      }
      i = span.end;
      continue;
    }
    const word = readSqlWord(sql, i);
    if (word !== null) {
      tokens.push({ kind: "word", text: word.text, start: i, end: word.end });
      i = word.end;
      continue;
    }
    const ch = sql[i];
    if (ch >= "0" && ch <= "9") {
      let end = i + 1;
      while (end < sql.length && ((sql[end] >= "0" && sql[end] <= "9") || sql[end] === ".")) end += 1;
      tokens.push({ kind: "number", text: sql.slice(i, end), start: i, end });
      i = end;
      continue;
    }
    tokens.push({ kind: DRY_RUN_PUNCTUATION.has(ch) ? "punct" : "other", text: ch, start: i, end: i + 1 });
    i += 1;
  }
  return tokens;
}

/**
 * Validates that a statement matches one complete top-level generated table or index DDL shape with no trailing
 * tokens, using the grammar's span and word readers. Batch dialects need no semicolon between statements, so checking
 * only leading words allows appended operations to slip through.
 *
 * This is a top-level structural check, not a full SQL parser: parenthesised bodies (`CREATE TABLE (...)`,
 * `DEFAULT (...)`, and function-call defaults) are checked only for balanced parentheses over grammar-aware spans, so
 * nested SQL expressions are not semantically AST-validated here, and column constraints may repeat. Structural
 * validation alone does not guarantee rollback safety; transactional DDL and implicit-commit guarantees rely on
 * provider declarations, `sandboxRefusal`, and the transactional-DDL work tracked in #3870.
 */
function isAllowedDryRunStatement(sql: string, grammar: SqlGrammar): boolean {
  const tokens = tokenizeDryRunStatement(sql, grammar);
  let pos = 0;
  const peek = (offset = 0) => tokens[pos + offset];
  const atEnd = () => pos === tokens.length;
  const takeWord = (word: string): boolean => {
    const token = peek();
    if (token?.kind !== "word" || token.text !== word) return false;
    pos += 1;
    return true;
  };
  const takePunct = (text: string): boolean => {
    const token = peek();
    if (token?.kind !== "punct" || token.text !== text) return false;
    pos += 1;
    return true;
  };
  const readIdent = (): boolean => {
    const token = peek();
    if (token?.kind !== "word" && token?.kind !== "ident") return false;
    pos += 1;
    return true;
  };
  const readQualifiedName = (): boolean => {
    if (!readIdent()) return false;
    while (takePunct(".")) {
      if (!readIdent()) return false;
    }
    return true;
  };
  const readBalancedParens = (): boolean => {
    if (!takePunct("(")) return false;
    let depth = 1;
    while (pos < tokens.length && depth > 0) {
      const token = tokens[pos++];
      if (token.kind === "punct" && token.text === "(") depth += 1;
      else if (token.kind === "punct" && token.text === ")") depth -= 1;
    }
    return depth === 0;
  };
  const readIdentList = (): boolean => {
    if (!takePunct("(") || !readIdent()) return false;
    while (takePunct(",")) {
      if (!readIdent()) return false;
    }
    return takePunct(")");
  };
  const readDataType = (): boolean => {
    if (!readQualifiedName()) return false;
    if (peek()?.kind === "punct" && peek()?.text === "(" && !readBalancedParens()) return false;
    while (peek()?.kind === "word" && MULTI_WORD_TYPE_CONTINUATIONS.has(peek()!.text)) {
      pos += 1;
      if (peek()?.kind === "punct" && peek()?.text === "(" && !readBalancedParens()) return false;
    }
    while (peek()?.kind === "subscript") pos += 1;
    return true;
  };
  const readDefaultValue = (): boolean => {
    const first = peek();
    if (first === undefined) return false;
    if (takePunct("+") || takePunct("-")) {
      if (peek()?.kind !== "number") return false;
      pos += 1;
    } else if (first.kind === "number" || first.kind === "string") {
      pos += 1;
    } else if (first.kind === "punct" && first.text === "(") {
      if (!readBalancedParens()) return false;
    } else if (
      first.kind === "word" &&
      STRING_PREFIXES.has(first.text) &&
      peek(1)?.kind === "string" &&
      first.end === peek(1)!.start
    ) {
      pos += 2;
    } else if (first.kind === "word" && DEFAULT_KEYWORDS.has(first.text)) {
      pos += 1;
      if (peek()?.kind === "punct" && peek()?.text === "(" && !readBalancedParens()) return false;
    } else {
      if (!readQualifiedName()) return false;
      if (peek()?.kind !== "punct" || peek()?.text !== "(" || !readBalancedParens()) return false;
    }
    while (
      peek()?.kind === "punct" &&
      peek()?.text === ":" &&
      peek(1)?.kind === "punct" &&
      peek(1)?.text === ":" &&
      peek()!.end === peek(1)!.start
    ) {
      pos += 2;
      if (!readDataType()) return false;
    }
    return true;
  };
  const readColumnConstraints = (): boolean => {
    for (;;) {
      if (takeWord("NOT")) {
        if (!takeWord("NULL")) return false;
      } else if (takeWord("NULL")) {
        // Nullable modifier.
      } else if (takeWord("DEFAULT")) {
        if (!readDefaultValue()) return false;
      } else {
        return true;
      }
    }
  };
  const readAlterAction = (): boolean => {
    if (takeWord("DROP")) {
      if (takeWord("COLUMN")) return readIdent();
      if (takeWord("FOREIGN") && takeWord("KEY")) return readIdent();
      if (takeWord("CONSTRAINT")) {
        if (takeWord("IF") && !takeWord("EXISTS")) return false;
        return readIdent();
      }
      return false;
    }
    if (takeWord("ADD")) {
      if (takeWord("CONSTRAINT")) {
        return (
          readIdent() &&
          takeWord("FOREIGN") &&
          takeWord("KEY") &&
          takePunct("(") &&
          readIdent() &&
          takePunct(")") &&
          takeWord("REFERENCES") &&
          readQualifiedName() &&
          takePunct("(") &&
          readIdent() &&
          takePunct(")")
        );
      }
      if (takeWord("DEFAULT")) return readDefaultValue() && takeWord("FOR") && readIdent();
      takeWord("COLUMN");
      return readIdent() && readDataType() && readColumnConstraints();
    }
    if (takeWord("MODIFY")) {
      takeWord("COLUMN");
      return readIdent() && readDataType() && readColumnConstraints();
    }
    if (takeWord("ALTER") && takeWord("COLUMN") && readIdent()) {
      if (takeWord("TYPE")) return readDataType();
      if (takeWord("SET")) {
        if (takeWord("DEFAULT")) return readDefaultValue();
        return takeWord("NOT") && takeWord("NULL");
      }
      if (takeWord("DROP")) {
        if (takeWord("DEFAULT")) return true;
        return takeWord("NOT") && takeWord("NULL");
      }
      if (!readDataType()) return false;
      if (takeWord("NOT")) return takeWord("NULL");
      takeWord("NULL");
      return true;
    }
    return false;
  };

  if (takeWord("DROP")) {
    if (takeWord("TABLE")) {
      if (takeWord("IF") && !takeWord("EXISTS")) return false;
      return readQualifiedName() && atEnd();
    }
    if (takeWord("INDEX")) {
      if (takeWord("IF") && !takeWord("EXISTS")) return false;
      if (!readQualifiedName()) return false;
      if (takeWord("ON") && !readQualifiedName()) return false;
      return atEnd();
    }
    return false;
  }
  if (takeWord("CREATE")) {
    if (takeWord("TABLE")) return readQualifiedName() && readBalancedParens() && atEnd();
    takeWord("UNIQUE");
    return takeWord("INDEX") && readIdent() && takeWord("ON") && readQualifiedName() && readIdentList() && atEnd();
  }
  if (takeWord("ALTER") && takeWord("TABLE")) return readQualifiedName() && readAlterAction() && atEnd();
  return false;
}

/** Whether `statement`, which holds code, is the wrapper's `written` line after nothing but comments. */
function isWrapperLine(statement: SplitStatement, written: string, grammar: SqlGrammar): boolean {
  const [{ sql }] = splitStatements(written, grammar);
  return statement.sql.endsWith(sql) && countCodeStatements(statement.sql.slice(0, -sql.length), grammar) === 0;
}

/** Reads `sql` under the grammar of the engine it runs on, `null` for an engine whose SQL Studio does not read. */
export function validateAndUnwrapMigrationWith(
  sql: string,
  grammar: SqlGrammar | null,
  wrapper: MigrationTransactionWrapper | null,
  dryRun = false,
): MigrationSqlParseOutcome {
  if (grammar === null) {
    return { ok: false, error: "Studio applies a migration only on an engine whose SQL it reads." };
  }
  // Each of these is a text a server may read differently from Studio, so what would run is not what was confirmed.
  if (hasUnterminatedSpan(sql, grammar)) {
    return { ok: false, error: "Migration SQL contains an unterminated string, identifier, or comment" };
  }
  if (hasLoneCarriageReturnInLineComment(sql, grammar)) {
    return { ok: false, error: "Migration SQL contains an unsafe lone carriage return inside a line comment" };
  }
  if (hasExecutableComment(sql, grammar)) {
    return { ok: false, error: "Migration SQL contains executable comments, which are not allowed" };
  }

  let statements = splitStatements(sql, grammar).filter((statement) => countCodeStatements(statement.sql, grammar) > 0);
  const first = statements.at(0);
  const last = statements.at(-1);
  if (
    wrapper !== null &&
    first !== undefined &&
    last !== undefined &&
    isWrapperLine(first, wrapper.begin, grammar) &&
    isWrapperLine(last, wrapper.commit, grammar)
  ) {
    statements = statements.slice(1, -1);
  }
  const opening = statements.at(0);
  const closing = statements.at(-1);
  if (opening === undefined || closing === undefined) {
    return { ok: false, error: "No executable SQL statements found in migration" };
  }

  const innerSql = sql.slice(opening.start, closing.end);
  const units = splitExecutionUnits(innerSql, grammar).filter((unit) => countCodeStatements(unit.sql, grammar) > 0);
  if (dryRun) {
    // Dry Run accepts only generated table and index changes. Check each non-comment statement's
    // complete top-level shape after splitting execution units so batch dialects cannot append
    // unseparated trailing operations. Nested parenthesised expressions are not AST-validated here.
    for (const unit of units) {
      for (const statement of unit.statements) {
        if (countCodeStatements(statement.sql, grammar) === 0) continue;
        if (!isAllowedDryRunStatement(statement.sql, grammar)) {
          return { ok: false, error: "Dry Run accepts only generated table and index changes." };
        }
      }
    }
  }
  for (const unit of units) {
    const found = transactionStatementOf(unit, grammar);
    if (found !== undefined) {
      const error = `A migration cannot contain ${found}, because Studio decides where its transaction begins and ends.`;
      return { ok: false, error };
    }
  }
  return { ok: true, migration: { innerSql, units, unit: grammar.script.unit } };
}
