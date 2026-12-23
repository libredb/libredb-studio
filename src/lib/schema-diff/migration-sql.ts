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

  // Dry Run is limited to the generator's table and index changes. General editor SQL may call
  // code whose side effects are outside the transaction. SANDBOX checks implicit commits separately.
  if (dryRun) {
    for (const statement of statements) {
      const [verb, object, kind] = leadingWords(statement.sql, grammar);
      if ((verb === "CREATE" || verb === "DROP") && (object === "TABLE" || object === "INDEX")) continue;
      if (verb === "CREATE" && object === "UNIQUE" && kind === "INDEX") continue;
      if (verb === "ALTER" && object === "TABLE") continue;
      return { ok: false, error: "Dry Run accepts only generated table and index changes." };
    }
  }

  const innerSql = sql.slice(opening.start, closing.end);
  const units = splitExecutionUnits(innerSql, grammar).filter((unit) => countCodeStatements(unit.sql, grammar) > 0);
  for (const unit of units) {
    const found = transactionStatementOf(unit, grammar);
    if (found !== undefined) {
      const error = `A migration cannot contain ${found}, because Studio decides where its transaction begins and ends.`;
      return { ok: false, error };
    }
  }
  return { ok: true, migration: { innerSql, units, unit: grammar.script.unit } };
}
