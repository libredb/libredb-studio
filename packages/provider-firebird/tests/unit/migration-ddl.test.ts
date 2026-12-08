/**
 * Firebird's own migration DDL functions (src/migration-ddl.ts), the functions its manifest names at
 * `migrationDdl.columnDef`, `migrationDdl.addColumn` and `migrationDdl.dropColumn`, called as Studio's server calls
 * them, with names quoted as Firebird's `identifierDoubleQuoted` quotes them. Firebird's grammar puts DEFAULT before NOT
 * NULL in a column's definition, and adds and drops a column with `ADD` and `DROP` and no `COLUMN`; every other slot
 * names one of Studio's shared functions.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { MigrationColumn } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { firebirdAddColumn, firebirdColumnDef, firebirdDropColumn } from "../../src/migration-ddl";

const [engine] = manifestJson.engines;

const COLUMNS = {
  id: { action: "added", columnName: "id", targetType: "INTEGER", targetNullable: false, changes: [] },
  note: {
    action: "added",
    columnName: "note",
    targetType: "VARCHAR(20)",
    targetDefault: "abc",
    targetDefaultSql: "'abc'",
    changes: [],
  },
  status: {
    action: "modified",
    columnName: "status",
    sourceType: "VARCHAR(10)",
    targetType: "VARCHAR(20)",
    targetNullable: false,
    targetDefault: "new",
    targetDefaultSql: "'new'",
    changes: [],
  },
  empty: { action: "added", columnName: "empty", targetType: "VARCHAR(5)", targetDefault: "", changes: [] },
  old: { action: "removed", columnName: "old", sourceType: "SMALLINT", changes: [] },
  bare: { action: "added", columnName: "bare", changes: [] },
} as const satisfies Record<string, MigrationColumn>;

const TABLE = '"ORDERS"';

/** `answer`, given for `args`, held to the form and bound of `slot`. */
function held(slot: Parameters<typeof checkFunctionAnswer>[0], answer: string, args: readonly unknown[]) {
  expect(checkFunctionAnswer(slot, answer, args)).toEqual({ kind: "read", answer });
}

describe("Firebird's migration DDL", () => {
  test("a column's definition writes DEFAULT before NOT NULL", () => {
    for (const [column, quoted, definition] of [
      [COLUMNS.id, '"id"', '"id" INTEGER NOT NULL'],
      [COLUMNS.note, '"note"', `"note" VARCHAR(20) DEFAULT 'abc'`],
      [COLUMNS.status, '"status"', `"status" VARCHAR(20) DEFAULT 'new' NOT NULL`],
      [COLUMNS.empty, '"empty"', '"empty" VARCHAR(5) DEFAULT '],
      [COLUMNS.old, '"old"', '"old" SMALLINT'],
    ] as const) {
      expect(firebirdColumnDef(column, quoted)).toBe(definition);
      held("/migrationDdl/columnDef", definition, [column, quoted]);
    }
  });

  test("a column with no type the schema read is written as Firebird's text type, as the export writes text", () => {
    // Studio's migration contract writes such a column as the engine's text type, as every engine's writer does;
    // Firebird has no TEXT, and its text type is the one the manifest's export states.
    expect(firebirdColumnDef(COLUMNS.bare, '"bare"')).toBe('"bare" BLOB SUB_TYPE TEXT');
    expect(manifestJson.engines[0].sqlWriting.export.ddlTypes.text).toBe("BLOB SUB_TYPE TEXT");
    held("/migrationDdl/columnDef", '"bare" BLOB SUB_TYPE TEXT', [COLUMNS.bare, '"bare"']);
  });

  test("a column is added with ADD and dropped with DROP, neither with COLUMN", () => {
    expect(firebirdAddColumn('"id" INTEGER NOT NULL', TABLE)).toBe('ALTER TABLE "ORDERS" ADD "id" INTEGER NOT NULL;');
    held("/migrationDdl/addColumn", firebirdAddColumn('"id" INTEGER', TABLE), ['"id" INTEGER', TABLE]);
    expect(firebirdDropColumn(COLUMNS.old, '"old"', TABLE)).toBe('ALTER TABLE "ORDERS" DROP "old";');
    held("/migrationDdl/dropColumn", firebirdDropColumn(COLUMNS.old, '"old"', TABLE), [COLUMNS.old, '"old"', TABLE]);
  });

  test("the manifest names the three functions and the shared bare drops, and the function table serves them", () => {
    expect(engine.migrationDdl).toMatchObject({
      columnDef: "firebirdColumnDef",
      addColumn: "firebirdAddColumn",
      dropColumn: "firebirdDropColumn",
      dropIndex: "dropIndexBare",
      dropForeignKey: "dropForeignKeyBare",
      dropTable: "dropTableBare",
      modifyColumn: "modifyColumnStandard",
      transactionWrapper: null,
    });
    const names = readFunctionSlots(engine).names;
    for (const [slot, name] of [
      ["/migrationDdl/columnDef", "firebirdColumnDef"],
      ["/migrationDdl/addColumn", "firebirdAddColumn"],
      ["/migrationDdl/dropColumn", "firebirdDropColumn"],
    ] as const) {
      expect(names).toContainEqual({ slot, name });
    }
    expect(record.functions?.firebird?.firebirdColumnDef).toBe(firebirdColumnDef);
    expect(record.functions?.firebird?.firebirdAddColumn).toBe(firebirdAddColumn);
    expect(record.functions?.firebird?.firebirdDropColumn).toBe(firebirdDropColumn);
  });
});
