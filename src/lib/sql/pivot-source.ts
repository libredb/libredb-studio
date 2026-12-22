/**
 * The statement a pivot's Generate SQL reads FROM (#3748).
 *
 * The pivot is built from the rows on screen, and a statement's fields may be filtered, projected, aliased or computed,
 * so the table the statement reads is not the pivot's source: its rows are. The statement that produced them is, read
 * as a derived table. It qualifies only where the text holds exactly one statement and that statement leads with
 * SELECT or WITH: a script's other statements and a statement of another kind cannot stand inside parentheses.
 *
 * Not every engine runs the result (#3825): one was measured refusing a derived table that holds an ORDER BY with no
 * row bound, and one that leads with WITH, each with its own syntax error. No contract row states what an engine's
 * derived table takes, so the statement is written all the same and the Generate SQL button says so.
 */
import type { SqlGrammar } from "@libredb/provider-sdk/sql";
import { classifySelectPrefix } from "./select-prefix";
import { countCodeStatements, splitStatements } from "./statement-splitter";

/**
 * The one SELECT or WITH statement `text` holds, read under `grammar`, as the splitter hands it back (trimmed, its
 * terminator dropped), or null where the text holds no statement, more than one, or one of another kind. A piece that
 * holds only comments is not a statement, as the run path counts it.
 */
export function pivotSourceStatement(text: string, grammar: SqlGrammar): string | null {
  const statements = splitStatements(text, grammar).filter(
    (statement) => countCodeStatements(statement.sql, grammar) > 0,
  );
  if (statements.length !== 1) return null;
  const [statement] = statements;
  return classifySelectPrefix(statement.sql, grammar) === null ? null : statement.sql;
}
