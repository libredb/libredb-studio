/**
 * The schema diff migration's writers of a column definition and a column change from the data an engine's declaration
 * states at its `columnDef` and `modifyColumn` slots, in place of a function's name: the default kinds that name their
 * own clause (the SDK's `ColumnDefinitionForm`) and a column restatement (`ColumnRestatement`). `writtenOf` in ./index
 * binds them where a slot states its data. Engine-neutral: every word written here that is not standard SQL is the
 * declaration's.
 */
import type { ColumnDefinitionForm, ColumnRestatement } from "@libredb/provider-sdk/manifest";
import type { MigrationRemovalFill } from "@libredb/provider-sdk/sql";
import { declinedLine, defaultSql } from "./shared";
import type { ColumnDiff, TableDdlWritten } from "./types";

/** The kind of the default `value`: the own-clause kind it starts with and a space, or `DEFAULT`. */
function defaultKind(value: string, ownClause: readonly string[]): string {
  return ownClause.find((kind) => value.startsWith(`${kind} `)) ?? "DEFAULT";
}

/** The column's default clause: none, its own clause as it is, or the value after DEFAULT. */
function defaultClause(col: ColumnDiff, ownClause: readonly string[]): string {
  const value = defaultSql(col);
  if (value === undefined) return "";
  return defaultKind(value, ownClause) === "DEFAULT" ? ` DEFAULT ${value}` : ` ${value}`;
}

/** The column's type: the target's, else the source's, else TEXT. */
function columnType(col: ColumnDiff): string {
  return col.targetType || col.sourceType || "TEXT";
}

/**
 * The column definition `form` states: `<column> <type>`, then ` NOT NULL` for a column that takes no null, then its
 * default, a default of one of the form's own-clause kinds written as it is and any other after DEFAULT.
 */
export function declaredColumnDef(form: ColumnDefinitionForm): TableDdlWritten["columnDef"] {
  const ownClause = form.ownClauseDefaultKinds;
  return (col, column) => {
    const nullable = col.targetNullable === false ? " NOT NULL" : "";
    return `${column} ${columnType(col)}${nullable}${defaultClause(col, ownClause)}`;
  };
}

/**
 * The column change `form` states, with `ownClause` the own-clause default kinds the `columnDef` slot states, or none:
 * one restated statement, `ALTER TABLE <table> <words> <column> <type>`, its nullability as the form spells it, then its
 * default clause; then, where the form removes a dropped default and the column had a default and has none, the
 * removal statement for a kind the form removes, or the form's line for any other kind with its kind and the column's
 * name filled in.
 */
export function restatedModifyColumn(
  form: ColumnRestatement,
  ownClause: readonly string[],
): TableDdlWritten["modifyColumn"] {
  const { words, nullability, removeDroppedDefault: removal } = form.restate;
  return (col, column, table) => {
    const nulls = nullability === "inType" ? "" : col.targetNullable === false ? " NOT NULL" : " NULL";
    const lines = [
      `ALTER TABLE ${table} ${words} ${column} ${columnType(col)}${nulls}${defaultClause(col, ownClause)};`,
    ];
    if (removal === null || !col.sourceDefault || defaultSql(col) !== undefined) return lines;
    const kind = defaultKind(col.sourceDefault, ownClause);
    if (removal.kinds.includes(kind)) {
      lines.push(`ALTER TABLE ${table} ${words} ${column} ${removal.words} ${kind};`);
    } else {
      const fills: Readonly<Record<MigrationRemovalFill, string>> = { kind, name: col.columnName };
      lines.push(declinedLine(removal.otherKind.decline, fills));
    }
    return lines;
  };
}
