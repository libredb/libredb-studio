/**
 * SQL Server's own migration DDL functions (src/migration-ddl.ts), the functions its manifest names at
 * `migrationDdl.addColumn`, `migrationDdl.dropIndex` and `migrationDdl.modifyColumn`, called as Studio's server calls
 * them, with names quoted as SQL Server's `identifierBracket` quotes them. Each statement is the line the legacy writers
 * wrote for the golden diff (tests/unit/db/migration-ddl/golden/mssql.txt at 99045ca7a).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { MigrationColumn, MigrationIndex } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { mssqlAddColumn, mssqlDropIndex, mssqlModifyColumn } from "../../src/migration-ddl";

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

const TABLE = "[app].[orders]";

describe("SQL Server's migration DDL", () => {
  test("adds a column with no COLUMN keyword, drops an index ON its table and alters a column with ADD DEFAULT ... FOR", () => {
    expect(mssqlAddColumn("[extra] integer", TABLE)).toBe("ALTER TABLE [app].[orders] ADD [extra] integer;");
    held("/migrationDdl/addColumn", mssqlAddColumn("[bare2] TEXT", TABLE), ["[bare2] TEXT", TABLE]);
    const index: MigrationIndex = {
      name: "[ix_old]",
      qualifiedName: "[app].[ix_old]",
      unique: false,
      columns: ["[old]"],
    };
    expect(mssqlDropIndex(index, TABLE)).toBe("DROP INDEX IF EXISTS [ix_old] ON [app].[orders];");
    held("/migrationDdl/dropIndex", mssqlDropIndex(index, TABLE), [index, TABLE]);
    for (const [column, quoted, statements] of [
      [
        COLUMNS.status,
        "[status]",
        [
          "ALTER TABLE [app].[orders] ALTER COLUMN [status] varchar(20) NOT NULL;",
          "ALTER TABLE [app].[orders] ADD DEFAULT 'new' FOR [status];",
        ],
      ],
      [COLUMNS.amount, "[amount]", ["ALTER TABLE [app].[orders] ALTER COLUMN [amount] integer NULL;"]],
      [COLUMNS.calc, "[calc]", ["ALTER TABLE [app].[orders] ALTER COLUMN [calc] Int64 NULL;"]],
      [
        COLUMNS.lineBreak,
        "[line\nbreak]",
        [
          "ALTER TABLE [app].[orders] ALTER COLUMN [line\nbreak] text NULL;",
          "ALTER TABLE [app].[orders] ADD DEFAULT x FOR [line\nbreak];",
        ],
      ],
    ] as const) {
      const answer = mssqlModifyColumn(column, quoted, TABLE);
      expect(answer).toEqual([...statements]);
      held("/migrationDdl/modifyColumn", answer, [column, quoted, TABLE]);
    }
  });

  test("the manifest names the three functions, declines no change, and the function table serves them", () => {
    expect(engine.migrationDdl).toMatchObject({
      addColumn: "mssqlAddColumn",
      dropIndex: "mssqlDropIndex",
      modifyColumn: "mssqlModifyColumn",
    });
    // No slot of the migration is a declined change.
    expect(JSON.stringify(engine.migrationDdl)).not.toContain('"decline"');
    const names = readFunctionSlots(engine).names;
    expect(names).toContainEqual({ slot: "/migrationDdl/addColumn", name: "mssqlAddColumn" });
    expect(names).toContainEqual({ slot: "/migrationDdl/dropIndex", name: "mssqlDropIndex" });
    expect(names).toContainEqual({ slot: "/migrationDdl/modifyColumn", name: "mssqlModifyColumn" });
    expect(record.functions?.mssql?.mssqlAddColumn).toBe(mssqlAddColumn);
    expect(record.functions?.mssql?.mssqlDropIndex).toBe(mssqlDropIndex);
    expect(record.functions?.mssql?.mssqlModifyColumn).toBe(mssqlModifyColumn);
  });
});
