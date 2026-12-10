/**
 * A provider package's engine states how the schema diff's migration writes a column definition and a column change as
 * manifest data: the default kinds that name their own clause at `migrationDdl.columnDef`, and a column restatement at
 * `migrationDdl.modifyColumn`. Studio's migration writes both from the engine's served entry.
 *
 * Two planted engines state the two measured forms: one whose own-clause kinds are MATERIALIZED, ALIAS and EPHEMERAL,
 * whose change is restated under MODIFY COLUMN with its nullability left to the type, and which removes a dropped
 * DEFAULT, MATERIALIZED or ALIAS default with REMOVE, as ClickHouse writes them; and one that restates a change with
 * NULL or NOT NULL and removes nothing, as MySQL writes one. Each expected text is the text that engine's own writer
 * gives for the same column, measured before the forms existed, except the declined line, which names a planted label.
 */
import { describe, expect, test } from "bun:test";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { migrationDdlOf } from "@/lib/db/migration-ddl";
import type { TableDdlWritten } from "@/lib/db/migration-ddl/types";
import { generateMigrationSQL } from "@/lib/schema-diff/migration-generator";
import type { ColumnDiff, SchemaDiff } from "@/lib/schema-diff/types";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

/** The planted line for a dropped default of a kind the restatement does not remove. */
const OTHER_KIND = '-- Acme: Cannot remove the {kind} property of column "{name}". Recreate the column.';

/** The planted engine whose migration DDL states `columnDef` and `modifyColumn`. */
function engineStating(columnDef: unknown, modifyColumn: unknown): ClientEngine {
  return plantedSqlEngine({
    edit: (engine) => Object.assign(engine.migrationDdl as Record<string, unknown>, { columnDef, modifyColumn }),
  }).engine;
}

/** Own-clause default kinds, and a change restated with nullability in the type that removes a dropped default. */
function ownClauseEngine(): ClientEngine {
  return engineStating(
    { ownClauseDefaultKinds: ["MATERIALIZED", "ALIAS", "EPHEMERAL"] },
    {
      restate: {
        words: "MODIFY COLUMN",
        nullability: "inType",
        removeDroppedDefault: {
          words: "REMOVE",
          kinds: ["DEFAULT", "MATERIALIZED", "ALIAS"],
          otherKind: { decline: OTHER_KIND },
        },
      },
    },
  );
}

/** The shared column definition, and a change restated with NULL or NOT NULL that removes nothing. */
function nullOrNotNullEngine(): ClientEngine {
  return engineStating("columnDefStandard", {
    restate: { words: "MODIFY COLUMN", nullability: "nullOrNotNull", removeDroppedDefault: null },
  });
}

/** `engine`'s written migration DDL row. */
function written(engine: ClientEngine): TableDdlWritten {
  const row = migrationDdlOf(engine);
  if (row?.tableDdl !== "written") throw new Error("the planted engine writes table DDL");
  return row;
}

/** A modified column `c` of type Int32 changed by `change`. */
function column(change: Partial<ColumnDiff> = {}): ColumnDiff {
  return { action: "modified", columnName: "c", sourceType: "Int32", targetType: "Int32", changes: [], ...change };
}

/** The statements `engine` writes for `col` changed in table `t`. */
function modified(engine: ClientEngine, col: ColumnDiff): readonly string[] {
  return written(engine).modifyColumn(col, '"c"', '"t"');
}

describe("a package engine's declared column statements", () => {
  test("a package engine's declared column statement restates the column and removes a dropped default of a removable kind", () => {
    const engine = ownClauseEngine();
    expect(modified(engine, column({ targetType: "Int64" }))).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" Int64;']);
    expect(modified(engine, column({ sourceDefault: "1", targetDefault: "2" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32 DEFAULT 2;',
    ]);
    for (const [sourceDefault, kind] of [
      ["1", "DEFAULT"],
      ["MATERIALIZED x", "MATERIALIZED"],
      ["ALIAS x", "ALIAS"],
      // A bare kind word is no own clause: its kind is DEFAULT.
      ["EPHEMERAL", "DEFAULT"],
    ]) {
      expect(modified(engine, column({ sourceDefault }))).toEqual([
        'ALTER TABLE "t" MODIFY COLUMN "c" Int32;',
        `ALTER TABLE "t" MODIFY COLUMN "c" REMOVE ${kind};`,
      ]);
    }
    // An empty default is no default the column had, so nothing is removed.
    expect(modified(engine, column({ sourceDefault: "" }))).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" Int32;']);
    // The default's own SQL is preferred to its value.
    expect(
      modified(
        engine,
        column({ sourceType: "INT", targetType: "BIGINT", targetDefault: "0", targetDefaultSql: "'0'" }),
      ),
    ).toEqual([`ALTER TABLE "t" MODIFY COLUMN "c" BIGINT DEFAULT '0';`]);
  });

  test("a default whose kind names its own clause is written without DEFAULT in a column definition, an added column and a restated change", () => {
    const engine = ownClauseEngine();
    const materialized = column({ action: "added", targetDefault: "MATERIALIZED toYear(d)" });
    expect(written(engine).columnDef(materialized, '"c"')).toBe('"c" Int32 MATERIALIZED toYear(d)');
    expect(written(engine).columnDef(column({ targetDefault: "2", targetNullable: false }), '"c"')).toBe(
      '"c" Int32 NOT NULL DEFAULT 2',
    );
    expect(modified(engine, column({ targetDefault: "MATERIALIZED toYear(d)" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32 MATERIALIZED toYear(d);',
    ]);
    expect(modified(engine, column({ sourceDefault: "ALIAS a + 1", targetDefault: "EPHEMERAL now()" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32 EPHEMERAL now();',
    ]);

    const diff: SchemaDiff = {
      hasChanges: true,
      summary: { added: 1, removed: 0, modified: 1 },
      tables: [
        { action: "added", tableName: "n", columns: [materialized], indexes: [], foreignKeys: [] },
        {
          action: "modified",
          tableName: "t",
          columns: [{ ...materialized, columnName: "e" }, column({ sourceDefault: "ALIAS x" })],
          indexes: [],
          foreignKeys: [],
        },
      ],
    };
    const sql = generateMigrationSQL(diff, engine);
    expect(sql).toContain('CREATE TABLE "n" (\n  "c" Int32 MATERIALIZED toYear(d)\n);');
    expect(sql).toContain('ALTER TABLE "t" ADD COLUMN "e" Int32 MATERIALIZED toYear(d);');
    expect(sql).toContain('ALTER TABLE "t" MODIFY COLUMN "c" Int32;\nALTER TABLE "t" MODIFY COLUMN "c" REMOVE ALIAS;');
  });

  test("a default's own-clause kind is read from the SQL text it is written with, not from its value", () => {
    const engine = ownClauseEngine();
    // The value names no kind; the SQL text written for it does, so the kind is read from the text.
    const computed = column({ targetDefault: "toYear(d)", targetDefaultSql: "MATERIALIZED toYear(d)" });
    expect(modified(engine, computed)).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" Int32 MATERIALIZED toYear(d);']);
    expect(written(engine).columnDef({ ...computed, action: "added" }, '"c"')).toBe('"c" Int32 MATERIALIZED toYear(d)');
    const diff: SchemaDiff = {
      hasChanges: true,
      summary: { added: 0, removed: 0, modified: 1 },
      tables: [{ action: "modified", tableName: "t", columns: [computed], indexes: [], foreignKeys: [] }],
    };
    const sql = generateMigrationSQL(diff, engine);
    expect(sql).toContain('ALTER TABLE "t" MODIFY COLUMN "c" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("a dropped default of a kind outside the removal list writes the engine's declined line with its kind and name", () => {
    expect(modified(ownClauseEngine(), column({ columnName: "c\nd", sourceDefault: "EPHEMERAL now()" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32;',
      '-- Acme: Cannot remove the EPHEMERAL property of column "c d". Recreate the column.',
    ]);
  });

  test("nullability is restated as NULL or NOT NULL, or left to the type, as the form states", () => {
    const toNullable = column({ targetType: "Nullable(Int32)", sourceNullable: false, targetNullable: true });
    const toNotNull = column({ sourceType: "INT", targetType: "INT", sourceNullable: true, targetNullable: false });
    expect(modified(ownClauseEngine(), toNullable)).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" Nullable(Int32);']);
    expect(modified(ownClauseEngine(), toNotNull)).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" INT;']);
    expect(modified(nullOrNotNullEngine(), toNullable)).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Nullable(Int32) NULL;',
    ]);
    expect(modified(nullOrNotNullEngine(), toNotNull)).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" INT NOT NULL;']);
    expect(modified(nullOrNotNullEngine(), column({ targetType: "Int64" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int64 NULL;',
    ]);
  });

  test("an engine whose restated change removes nothing writes one statement for a dropped default", () => {
    const engine = nullOrNotNullEngine();
    expect(modified(engine, column({ sourceDefault: "1" }))).toEqual(['ALTER TABLE "t" MODIFY COLUMN "c" Int32 NULL;']);
    expect(modified(engine, column({ sourceDefault: "1", targetDefault: "2" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32 NULL DEFAULT 2;',
    ]);
    // With no own-clause kinds stated, every default is written after DEFAULT.
    expect(modified(engine, column({ targetDefault: "MATERIALIZED toYear(d)" }))).toEqual([
      'ALTER TABLE "t" MODIFY COLUMN "c" Int32 NULL DEFAULT MATERIALIZED toYear(d);',
    ]);
  });
});
