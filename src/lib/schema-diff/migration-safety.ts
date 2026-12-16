/**
 * The safety summary shown above a generated migration (#3593).
 *
 * The object names come from the diff, never from reading the generated SQL again. The confirmation
 * verdicts come from the statement analysis the editor already uses: a statement the engine would
 * confirm counts toward `confirmationCount`, and a statement the editor refuses leaves no summary.
 * No engine id is read here; the engine's catalog entry and its grammar decide everything.
 */
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { statementVerdict } from "@/lib/editor/statement-analysis";
import { readingOfEngine } from "@/lib/sql/dangerous-query";
import { countCodeStatements, splitStatements } from "@/lib/sql/statement-splitter";
import type { ConnectionEnvironment } from "@/lib/types";
import type { SchemaDiff, TableDiff } from "./types";

/** One destructive change the diff records in the migration. */
export type MigrationSafetyWarning =
  | { readonly kind: "dropped-table"; readonly table: string }
  | { readonly kind: "dropped-column"; readonly table: string; readonly column: string }
  | {
      readonly kind: "type-change";
      readonly table: string;
      readonly column: string;
      readonly fromType: string;
      readonly toType: string;
    };

/** What the migration view says above its SQL. */
export interface MigrationSafetySummary {
  /** Executable statements in the migration, comments-only fragments excluded. */
  readonly statementCount: number;
  /** Statements the engine's confirmation gate asks about. */
  readonly confirmationCount: number;
  readonly createdTables: readonly string[];
  readonly alteredTables: readonly string[];
  readonly droppedTables: readonly string[];
  readonly warnings: readonly MigrationSafetyWarning[];
}

/**
 * - `summary`: the migration has executable statements and was analysed; the summary describes them.
 * - `unavailable`: the engine's statements cannot be split or analysed, so no risk is claimed.
 * - `none`: the migration text holds no executable statement (it is pending, refused or empty), or a
 *   statement is refused by the editor's analysis. No summary is shown for it.
 */
export type MigrationSafety =
  | { readonly status: "summary"; readonly summary: MigrationSafetySummary }
  | { readonly status: "unavailable" }
  | { readonly status: "none" };

/** The object as the panel shows it: its dotted path when the reading carries one, else its name. */
function tableLabel(table: TableDiff): string {
  return table.label ?? table.tableName;
}

/**
 * Whether the migration writes table DDL for `table`. A view, materialized view or stream is skipped
 * by the generator, so it is not reported among the tables the migration creates, alters or drops.
 */
function isTableDdlTarget(table: TableDiff): boolean {
  return table.kind === undefined || table.kind === "table";
}

/**
 * The destructive changes in `tables`: dropped tables, dropped columns of retained tables, and type
 * changes. Columns of a dropped table belong to that table's one warning. A type difference is read
 * case-insensitively, as the diff engine compares declared types.
 */
function warningsOf(tables: readonly TableDiff[]): MigrationSafetyWarning[] {
  const warnings: MigrationSafetyWarning[] = [];
  for (const table of tables) {
    if (table.action === "removed") {
      warnings.push({ kind: "dropped-table", table: tableLabel(table) });
      continue;
    }
    if (table.action !== "modified") continue;
    for (const column of table.columns) {
      if (column.action === "removed") {
        warnings.push({ kind: "dropped-column", table: tableLabel(table), column: column.columnName });
      } else if (
        column.action === "modified" &&
        column.sourceType !== undefined &&
        column.targetType !== undefined &&
        column.sourceType.toLowerCase() !== column.targetType.toLowerCase()
      ) {
        warnings.push({
          kind: "type-change",
          table: tableLabel(table),
          column: column.columnName,
          fromType: column.sourceType,
          toType: column.targetType,
        });
      }
    }
  }
  return warnings;
}

function analyse(
  diff: SchemaDiff,
  migrationSQL: string,
  engine: ClientEngine | undefined,
  connectionName: string | undefined,
  connectionEnvironment: ConnectionEnvironment | undefined,
): MigrationSafety {
  const reading = readingOfEngine(engine);
  const grammar = reading.grammar;
  if (grammar === null) {
    // No grammar means no splitter and no verdict. The default grammar only tells an executable
    // migration from a pending or refused one, which is a comment and has no summary.
    return countCodeStatements(migrationSQL) === 0 ? { status: "none" } : { status: "unavailable" };
  }

  const statements = splitStatements(migrationSQL, grammar).filter(
    (statement) => countCodeStatements(statement.sql, grammar) > 0,
  );
  if (statements.length === 0) return { status: "none" };

  let confirmationCount = 0;
  for (const statement of statements) {
    const verdict = statementVerdict(statement.sql, reading, connectionName, connectionEnvironment);
    if (verdict.decision === "refuse") return { status: "none" };
    if (verdict.decision === "confirm") confirmationCount += 1;
  }

  const tables = diff.tables.filter(isTableDdlTarget);
  return {
    status: "summary",
    summary: {
      statementCount: statements.length,
      confirmationCount,
      createdTables: tables.filter((table) => table.action === "added").map(tableLabel),
      alteredTables: tables.filter((table) => table.action === "modified").map(tableLabel),
      droppedTables: tables.filter((table) => table.action === "removed").map(tableLabel),
      warnings: warningsOf(tables),
    },
  };
}

/**
 * The safety summary of `migrationSQL`, the generated migration of `diff` for `engine` (or no
 * connection when undefined), read under the engine's own statement analysis.
 *
 * An unreadable migration, one the editor refuses, or an engine whose statements Studio cannot
 * analyse never yields `summary` with no warnings: the first is `none` and the last is
 * `unavailable`, so the view cannot present a lack of analysis as a lack of risk.
 */
export function migrationSafety(
  diff: SchemaDiff,
  migrationSQL: string,
  engine: ClientEngine | undefined,
  connectionName: string | undefined,
  connectionEnvironment?: ConnectionEnvironment,
): MigrationSafety {
  try {
    return analyse(diff, migrationSQL, engine, connectionName, connectionEnvironment);
  } catch {
    // A catalog entry whose declaration contradicts itself or whose language reader throws is an
    // engine Studio cannot analyse, not an all-clear.
    return { status: "unavailable" };
  }
}
