/**
 * Oracle's own migration DDL functions (src/migration-ddl.ts), the functions its manifest names at
 * `migrationDdl.columnDef`, `migrationDdl.addColumn` and `migrationDdl.modifyColumn`, called as Studio's server calls
 * them, with names quoted as Oracle's `identifierDoubleQuoted` quotes them. Each text is the one the legacy writers
 * wrote for the golden diff (tests/unit/db/migration-ddl/golden/oracle.txt at 06446c4c0).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { MigrationColumn } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { oracleAddColumn, oracleColumnDef, oracleModifyColumn } from "../../src/migration-ddl";

const [engine] = manifestJson.engines;

/** The columns of the golden diff's changed table and new table, as Studio hands a package one. */
const COLUMNS = {
  extra: { action: "added", columnName: "extra", targetType: "integer", targetNullable: true, changes: [] },
  bare2: { action: "added", columnName: "bare2", changes: [] },
  old: { action: "removed", columnName: "old", changes: [] },
  status: {
    action: "modified",
    columnName: "status",
    sourceType: "varchar(10)",
    targetType: "varchar(20)",
    sourceNullable: true,
    targetNullable: false,
    targetDefault: "new",
    targetDefaultSql: "'new'",
    changes: [],
  },
  amount: {
    action: "modified",
    columnName: "amount",
    sourceType: "integer",
    targetType: "integer",
    sourceNullable: false,
    targetNullable: true,
    sourceDefault: "0",
    changes: [],
  },
  calc: {
    action: "modified",
    columnName: "calc",
    sourceType: "Int32",
    targetType: "Int64",
    sourceNullable: true,
    targetNullable: true,
    sourceDefault: "EPHEMERAL 1",
    changes: [],
  },
  lineBreak: {
    action: "modified",
    columnName: "line\nbreak",
    sourceType: "text",
    targetType: "text",
    sourceDefault: "",
    targetDefault: "x",
    changes: [],
  },
  id: {
    action: "added",
    columnName: "id",
    targetType: "integer",
    targetNullable: false,
    targetIsPrimary: true,
    changes: [],
  },
  note: {
    action: "added",
    columnName: "note",
    targetType: "varchar(20)",
    targetDefault: "abc",
    targetDefaultSql: "'abc'",
    changes: [],
  },
  bare: { action: "added", columnName: "bare", changes: [] },
  empty: { action: "added", columnName: "empty", targetType: "text", targetDefault: "", changes: [] },
} as const satisfies Record<string, MigrationColumn>;

/** `answer`, given for `args`, held to the form and bound of `slot`. */
function held(
  slot: Parameters<typeof checkFunctionAnswer>[0],
  answer: string | readonly string[],
  args: readonly unknown[],
) {
  expect(checkFunctionAnswer(slot, answer, args)).toEqual({ kind: "read", answer } as const);
}

const TABLE = '"app"."orders"';

describe("Oracle's migration DDL", () => {
  test("adds and modifies a column in parentheses and writes DEFAULT before NOT NULL", () => {
    for (const [column, quoted, definition] of [
      [COLUMNS.id, '"id"', '"id" integer NOT NULL'],
      [COLUMNS.note, '"note"', `"note" varchar(20) DEFAULT 'abc'`],
      [COLUMNS.bare, '"bare"', '"bare" VARCHAR2(255)'],
      [COLUMNS.empty, '"empty"', '"empty" text DEFAULT '],
      [COLUMNS.status, '"status"', `"status" varchar(20) DEFAULT 'new' NOT NULL`],
    ] as const) {
      expect(oracleColumnDef(column, quoted)).toBe(definition);
      held("/migrationDdl/columnDef", oracleColumnDef(column, quoted), [column, quoted]);
    }
    expect(oracleAddColumn('"extra" integer', TABLE)).toBe('ALTER TABLE "app"."orders" ADD ("extra" integer);');
    expect(oracleAddColumn('"bare2" VARCHAR2(255)', TABLE)).toBe(
      'ALTER TABLE "app"."orders" ADD ("bare2" VARCHAR2(255));',
    );
    held("/migrationDdl/addColumn", oracleAddColumn('"extra" integer', TABLE), ['"extra" integer', TABLE]);
    for (const [column, quoted, statement] of [
      [COLUMNS.status, '"status"', `ALTER TABLE "app"."orders" MODIFY ("status" varchar(20) DEFAULT 'new' NOT NULL);`],
      [COLUMNS.amount, '"amount"', 'ALTER TABLE "app"."orders" MODIFY ("amount" integer NULL);'],
      // The nullability is restated only where it changes (#1240).
      [COLUMNS.calc, '"calc"', 'ALTER TABLE "app"."orders" MODIFY ("calc" Int64);'],
      [COLUMNS.lineBreak, '"line\nbreak"', 'ALTER TABLE "app"."orders" MODIFY ("line\nbreak" text DEFAULT x);'],
    ] as const) {
      const answer = oracleModifyColumn(column, quoted, TABLE);
      expect(answer).toEqual([statement]);
      held("/migrationDdl/modifyColumn", answer, [column, quoted, TABLE]);
    }
  });

  test("the manifest names the three functions, declines no change, and the function table serves them", () => {
    expect(engine.migrationDdl).toMatchObject({
      columnDef: "oracleColumnDef",
      addColumn: "oracleAddColumn",
      modifyColumn: "oracleModifyColumn",
    });
    // No slot of the migration is a declined change.
    expect(JSON.stringify(engine.migrationDdl)).not.toContain('"decline"');
    const names = readFunctionSlots(engine).names;
    expect(names).toContainEqual({ slot: "/migrationDdl/columnDef", name: "oracleColumnDef" });
    expect(names).toContainEqual({ slot: "/migrationDdl/addColumn", name: "oracleAddColumn" });
    expect(names).toContainEqual({ slot: "/migrationDdl/modifyColumn", name: "oracleModifyColumn" });
    expect(record.functions?.oracle?.oracleColumnDef).toBe(oracleColumnDef);
    expect(record.functions?.oracle?.oracleAddColumn).toBe(oracleAddColumn);
    expect(record.functions?.oracle?.oracleModifyColumn).toBe(oracleModifyColumn);
  });
});
