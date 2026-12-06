/**
 * Apache Cassandra's own migration DDL functions (src/migration-ddl.ts), the functions its manifest names at
 * `migrationDdl.columnDef`, `migrationDdl.addColumn` and `migrationDdl.dropColumn`, called as Studio's server calls them, with names quoted as Cassandra's `identifierDoubleQuoted` quotes them. Each text is the one the legacy writers
 * wrote for the golden diff (tests/unit/db/migration-ddl/golden/cassandra.txt at a3e79b594).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { MigrationColumn } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { cassandraAddColumn, cassandraColumnDef, cassandraDropColumn } from "../../src/migration-ddl";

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

describe("Apache Cassandra's migration DDL", () => {
  test("adds a column with no COLUMN keyword, defined by its name and type alone", () => {
    // A CQL column definition is a name and a type: no NOT NULL and no DEFAULT, which CQL's grammar refuses.
    for (const [column, quoted, definition] of [
      [COLUMNS.extra, '"extra"', '"extra" integer'],
      [COLUMNS.bare2, '"bare2"', '"bare2" TEXT'],
      [COLUMNS.status, '"status"', '"status" varchar(20)'],
    ] as const) {
      expect(cassandraColumnDef(column, quoted)).toBe(definition);
      held("/migrationDdl/columnDef", cassandraColumnDef(column, quoted), [column, quoted]);
    }
    expect(cassandraAddColumn('"extra" integer', TABLE)).toBe('ALTER TABLE "app"."orders" ADD "extra" integer;');
    held("/migrationDdl/addColumn", cassandraAddColumn('"bare2" TEXT', TABLE), ['"bare2" TEXT', TABLE]);
  });

  test("drops a column with no COLUMN keyword, as the legacy writer did", () => {
    // Measured on 5.0.9 by the legacy writer: `DROP COLUMN extra` is "mismatched input 'extra' expecting EOF", while
    // `DROP extra` succeeds.
    const args = [COLUMNS.old, '"old"', TABLE] as const;
    expect(cassandraDropColumn(...args)).toBe('ALTER TABLE "app"."orders" DROP "old";');
    held("/migrationDdl/dropColumn", cassandraDropColumn(...args), args);
  });

  test("the manifest names the three functions, keeps its other declines, and the function table serves them", () => {
    expect(engine.migrationDdl).toMatchObject({
      columnDef: "cassandraColumnDef",
      addColumn: "cassandraAddColumn",
      dropColumn: "cassandraDropColumn",
    });
    const names = readFunctionSlots(engine).names;
    expect(names).toContainEqual({ slot: "/migrationDdl/columnDef", name: "cassandraColumnDef" });
    expect(names).toContainEqual({ slot: "/migrationDdl/addColumn", name: "cassandraAddColumn" });
    expect(names).toContainEqual({ slot: "/migrationDdl/dropColumn", name: "cassandraDropColumn" });
    expect(record.functions?.cassandra?.cassandraColumnDef).toBe(cassandraColumnDef);
    expect(record.functions?.cassandra?.cassandraAddColumn).toBe(cassandraAddColumn);
    expect(record.functions?.cassandra?.cassandraDropColumn).toBe(cassandraDropColumn);
  });
});
