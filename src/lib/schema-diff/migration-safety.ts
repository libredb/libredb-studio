/**
 * The safety summary shown above a generated migration (#3593).
 *
 * The object names come from the diff, never from reading the generated SQL again. The confirmation
 * verdicts come from the statement analysis the editor already uses: a statement that does not run
 * unasked counts toward `confirmationCount`.
 * No engine id is read here; the engine's catalog entry and its grammar decide everything.
 */
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { statementVerdict } from "@/lib/editor/statement-analysis";
import { readingOfEngine } from "@/lib/sql/dangerous-query";
import { countCodeStatements, splitStatements } from "@/lib/sql/statement-splitter";
import type { ConnectionEnvironment } from "@/lib/types";
import { normalizedType } from "./normalized-type";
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
  /**
   * Statements the gate does not run unasked: it asks first, or refuses, as it does on a production
   * connection with no name to type. A refusal hides nothing, since the text can still be copied.
   */
  readonly confirmationCount: number;
  readonly createdTables: readonly string[];
  readonly alteredTables: readonly string[];
  readonly droppedTables: readonly string[];
  readonly warnings: readonly MigrationSafetyWarning[];
}

/**
 * - `summary`: the migration has executable statements and was analysed; the summary describes them.
 * - `unavailable`: the engine's statements cannot be split or analysed, so no risk is claimed.
 * - `none`: the migration text holds no executable statement (it is pending, refused or empty). No
 *   summary is shown for it.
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
export function isTableDdlTarget(table: TableDiff): boolean {
  return table.kind === undefined || table.kind === "table";
}

/**
 * The destructive changes in `tables`: dropped tables, dropped columns of retained tables, and type
 * changes. Columns of a dropped table belong to that table's one warning. A type difference is read
 * as the diff engine reads it (`normalizedType`). They are the diff's changes: one the engine's
 * migration declines in a comment is warned about too.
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
        normalizedType(column.sourceType) !== normalizedType(column.targetType)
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

/**
 * The safety summary of `migrationSQL`, the generated migration of `diff` for `engine` (or no
 * connection when undefined), read under the engine's own statement analysis.
 *
 * An engine whose statements Studio cannot analyse is `unavailable`, never a `summary` with no
 * warnings, so the view cannot present a lack of analysis as a lack of risk.
 */
export function migrationSafety(
  diff: SchemaDiff,
  migrationSQL: string,
  engine: ClientEngine | undefined,
  connectionName: string | undefined,
  connectionEnvironment?: ConnectionEnvironment,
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
    if (verdict.decision !== "run") confirmationCount += 1;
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

/** Formats one destructive migration safety warning for UI summaries and confirmation dialogs. */
export function migrationWarningText(warning: MigrationSafetyWarning): string {
  switch (warning.kind) {
    case "dropped-table":
      return `Dropped table ${warning.table}`;
    case "dropped-column":
      return `Dropped column ${warning.table}.${warning.column}`;
    case "type-change":
      return `Column ${warning.table}.${warning.column} changes from ${warning.fromType} to ${warning.toType}: this may lose data`;
  }
}
