import { describe, test, expect, setSystemTime } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ALLOWED_OPERATIONS } from "@/lib/db/providers/network/netconf/requests";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import { MIGRATION_DDL, MIGRATION_DDL_NOT_STATED_REFUSAL } from "@/lib/db/migration-ddl";
import {
  generateMigrationSQL as generateFromEngine,
  type MigrationEngine,
} from "@/lib/schema-diff/migration-generator";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import { plantedEngineId } from "../../helpers/generator-engine";
import { plantedClientCatalog, publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { FROZEN_NOW, FULL_DIFF } from "../db/migration-ddl/fixtures";
import type { StoredObject } from "@/lib/db/detailed-object";
import type { ColumnDiff, SchemaDiff } from "@/lib/schema-diff/types";
import type { DatabaseType } from "@/lib/types";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { censusOf } from "../../helpers/engine-census";
import { shippedEngines } from "../../helpers/shipped-engines";
import { makeModifiedTableDiff } from "../../helpers/schema-diff-fixtures";
import type { EngineDeclaration } from "@libredb/provider-sdk/manifest";

// ============================================================================
// Helpers
// ============================================================================

/** The one Databend refusal reason that starts with `opening`, read from the spec's `reasons`. */
function databendReason(opening: string): string {
  const matches = MIGRATION_DDL.databend.reasons.filter((reason) => reason.startsWith(opening));
  if (matches.length !== 1) throw new Error(`${matches.length} Databend reasons start with "${opening}"`);
  return matches[0];
}

/** The legacy engines with their committed declarations, which the census tables below read beside their modules. */
const LEGACY = shippedEngines().filter(({ layout }) => layout === "legacy");

/** Whether a declaration refuses table DDL, which refuses the whole table rather than one statement of it. */
const refusesTableDdl = (declaration: EngineDeclaration): boolean => declaration.migrationDdl?.tableDdl === "refused";

/** Whether a declaration writes a CREATE TABLE: it writes table DDL, and its CREATE TABLE form is not refused. */
const writesCreateTable = (declaration: EngineDeclaration): boolean =>
  declaration.migrationDdl?.tableDdl === "written" && declaration.migrationDdl.createTable.kind === "written";

const DATABEND_COLUMN_MODIFICATION_REASON = databendReason("Databend has ALTER TABLE ... MODIFY COLUMN");
const DATABEND_INDEX_REFUSAL = databendReason("Databend: Cannot generate index DDL.");
const DATABEND_PRIMARY_KEY_REASON = databendReason("Databend's CREATE TABLE has no primary-key constraint.");

const noChangesDiff: SchemaDiff = {
  tables: [],
  summary: { added: 0, removed: 0, modified: 0 },
  hasChanges: false,
};

function makeAddedTableDiff(): SchemaDiff {
  return {
    tables: [
      {
        action: "added",
        tableName: "users",
        columns: [
          {
            action: "added",
            columnName: "id",
            targetType: "integer",
            targetNullable: false,
            targetIsPrimary: true,
            changes: ['Added column "id"'],
          },
          {
            action: "added",
            columnName: "name",
            targetType: "varchar(255)",
            targetNullable: false,
            targetIsPrimary: false,
            changes: ['Added column "name"'],
          },
          {
            action: "added",
            columnName: "email",
            targetType: "varchar(255)",
            targetNullable: true,
            targetIsPrimary: false,
            changes: ['Added column "email"'],
          },
        ],
        indexes: [
          {
            action: "added",
            indexName: "idx_users_email",
            targetColumns: ["email"],
            targetUnique: true,
            changes: ["Added index"],
          },
        ],
        foreignKeys: [],
      },
    ],
    summary: { added: 1, removed: 0, modified: 0 },
    hasChanges: true,
  };
}

function makeDroppedTableDiff(): SchemaDiff {
  return {
    tables: [
      {
        action: "removed",
        tableName: "legacy",
        columns: [{ action: "removed", columnName: "id", sourceType: "integer", changes: ["Removed column"] }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 1, modified: 0 },
    hasChanges: true,
  };
}

// ============================================================================
// No changes
// ============================================================================

describe("generateMigrationSQL: no changes", () => {
  test("returns comment when no changes", () => {
    const sql = generateMigrationSQL(noChangesDiff, "postgres");
    expect(sql).toBe("-- No schema changes detected.");
  });
});

// ============================================================================
// CREATE TABLE
// ============================================================================

describe("generateMigrationSQL: CREATE TABLE", () => {
  test("postgres uses double-quoted identifiers", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "postgres");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).toContain('"id" integer NOT NULL');
    expect(sql).toContain('"name" varchar(255) NOT NULL');
    expect(sql).toContain('PRIMARY KEY ("id")');
    expect(sql).toContain('CREATE UNIQUE INDEX "idx_users_email" ON "users" ("email")');
    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
  });

  test("mysql uses backtick identifiers", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "mysql");
    expect(sql).toContain("CREATE TABLE `users`");
    expect(sql).toContain("`id` integer NOT NULL");
    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
  });

  test("sqlite uses double-quoted identifiers and no BEGIN/COMMIT", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "sqlite");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).not.toContain("BEGIN;");
    expect(sql).not.toContain("COMMIT;");
  });

  test("mssql uses bracket identifiers", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "mssql");
    expect(sql).toContain("CREATE TABLE [users]");
    expect(sql).toContain("[id] integer NOT NULL");
    expect(sql).toContain("BEGIN TRANSACTION;");
  });

  test("oracle uses double-quoted identifiers", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "oracle");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).not.toContain("BEGIN;");
    expect(sql).not.toContain("COMMIT;");
  });

  test("duckdb uses double-quoted identifiers", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "duckdb");
    expect(sql).toContain('CREATE TABLE "users"');
    expect(sql).toContain('"id" integer NOT NULL');
  });

  test("added table with foreign keys emits ADD CONSTRAINT after CREATE TABLE", () => {
    const diff = makeAddedTableDiff();
    diff.tables[0].foreignKeys = [
      {
        action: "added",
        columnName: "dept_id",
        targetReferencedTable: "departments",
        targetReferencedColumn: "id",
        changes: ["Added FK"],
      },
    ];
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain(
      'ALTER TABLE "users" ADD CONSTRAINT "fk_users_dept_id" FOREIGN KEY ("dept_id") REFERENCES "departments"("id");',
    );
  });

  // #1395: PostgreSQL 18.6 creates `ui_t_pkey` with the PRIMARY KEY line, so a second
  // `CREATE UNIQUE INDEX "ui_t_pkey"` stopped the replay with "relation already exists".
  function withKeyIndex(name: string, columns: string[], unique = true): SchemaDiff {
    const diff = makeAddedTableDiff();
    diff.tables[0].indexes.push({
      action: "added",
      indexName: name,
      targetColumns: columns,
      targetUnique: unique,
      changes: ["Added index"],
    });
    return diff;
  }

  test("the index that backs the primary key is not created a second time (#1395)", () => {
    const sql = generateMigrationSQL(withKeyIndex("users_pkey", ["id"]), "postgres");
    expect(sql).toContain('PRIMARY KEY ("id")');
    expect(sql).not.toContain("users_pkey");
    // An ordinary unique index on other columns is still created.
    expect(sql).toContain('CREATE UNIQUE INDEX "idx_users_email" ON "users" ("email")');
  });

  test("MySQL's PRIMARY index is skipped the same way (#1395)", () => {
    const sql = generateMigrationSQL(withKeyIndex("PRIMARY", ["id"]), "mysql");
    expect(sql).toContain("PRIMARY KEY (`id`)");
    expect(sql).not.toContain("INDEX `PRIMARY`");
  });

  test("a composite key's index is recognised whatever its column order (#1395)", () => {
    const diff = withKeyIndex("users_pkey", ["name", "id"]);
    diff.tables[0].columns[1].targetIsPrimary = true;
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('PRIMARY KEY ("id", "name")');
    expect(sql).not.toContain("users_pkey");
  });

  test("an index that only overlaps the key, or is not unique, is still created (#1395)", () => {
    const partial = generateMigrationSQL(withKeyIndex("idx_users_id_name", ["id", "name"]), "postgres");
    expect(partial).toContain('CREATE UNIQUE INDEX "idx_users_id_name" ON "users" ("id", "name");');
    const plain = generateMigrationSQL(withKeyIndex("idx_users_id", ["id"], false), "postgres");
    expect(plain).toContain('CREATE INDEX "idx_users_id" ON "users" ("id");');
  });

  test("a table with no key keeps every unique index (#1395)", () => {
    const diff = withKeyIndex("users_id_key", ["id"]);
    diff.tables[0].columns[0].targetIsPrimary = false;
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).not.toContain("PRIMARY KEY");
    expect(sql).toContain('CREATE UNIQUE INDEX "users_id_key" ON "users" ("id");');
  });
});

// ============================================================================
// DROP TABLE
// ============================================================================

describe("generateMigrationSQL: DROP TABLE", () => {
  test("generates DROP TABLE IF EXISTS", () => {
    const sql = generateMigrationSQL(makeDroppedTableDiff(), "postgres");
    expect(sql).toContain('DROP TABLE IF EXISTS "legacy"');
  });

  test("mysql uses backtick for DROP", () => {
    const sql = generateMigrationSQL(makeDroppedTableDiff(), "mysql");
    expect(sql).toContain("DROP TABLE IF EXISTS `legacy`");
  });
});

// ============================================================================
// ALTER TABLE
// ============================================================================

describe("generateMigrationSQL: ALTER TABLE", () => {
  test("postgres: ADD COLUMN, DROP COLUMN, ALTER COLUMN TYPE/NULL/DEFAULT", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "postgres");
    expect(sql).toContain('ALTER TABLE "users" ADD COLUMN "phone" varchar(20)');
    expect(sql).toContain('ALTER TABLE "users" DROP COLUMN "legacy_col"');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(255)');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET DEFAULT \'unknown\'');
  });

  test("mysql: MODIFY COLUMN syntax", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "mysql");
    expect(sql).toContain("ALTER TABLE `users` MODIFY COLUMN `name` varchar(255) NOT NULL");
  });

  test("sqlite: column drop produces comment", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "sqlite");
    expect(sql).toContain('-- SQLite: Cannot drop column "legacy_col" directly');
    expect(sql).toContain('-- SQLite: Cannot alter column "name" type directly');
  });

  test("mssql: ALTER COLUMN syntax", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "mssql");
    expect(sql).toContain("ALTER TABLE [users] ALTER COLUMN [name] varchar(255) NOT NULL");
    expect(sql).toContain("ALTER TABLE [users] ADD DEFAULT 'unknown' FOR [name]");
  });

  test("oracle: MODIFY() syntax", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "oracle");
    expect(sql).toContain(`ALTER TABLE "users" MODIFY ("name" varchar(255) DEFAULT 'unknown' NOT NULL);`);
  });
});

// ============================================================================
// Index operations in ALTER TABLE
// ============================================================================

describe("generateMigrationSQL: indexes in ALTER", () => {
  test("CREATE INDEX for added index", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "postgres");
    expect(sql).toContain('CREATE INDEX "idx_phone" ON "users" ("phone")');
  });

  test("CREATE UNIQUE INDEX for added unique index", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "postgres");
    expect(sql).toContain("CREATE UNIQUE INDEX");
  });

  test("DROP INDEX for removed index (postgres)", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "postgres");
    expect(sql).toContain('DROP INDEX IF EXISTS "idx_legacy"');
  });

  test("DROP INDEX ON for removed index (mysql)", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "mysql");
    expect(sql).toContain("DROP INDEX `idx_legacy` ON `users`");
  });
});

// ============================================================================
// Foreign key operations in ALTER TABLE
// ============================================================================

describe("generateMigrationSQL: foreign keys in ALTER", () => {
  test("ADD CONSTRAINT for added FK", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "postgres");
    expect(sql).toContain('ADD CONSTRAINT "fk_users_dept_id" FOREIGN KEY ("dept_id") REFERENCES "departments"("id")');
  });

  test("DROP CONSTRAINT for removed FK (postgres)", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "postgres");
    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "fk_users_old_ref"');
  });

  test("DROP FOREIGN KEY for removed FK (mysql)", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "mysql");
    expect(sql).toContain("DROP FOREIGN KEY `fk_users_old_ref`");
  });

  // Db2 has neither `DROP CONSTRAINT IF EXISTS` nor `DROP INDEX IF EXISTS`: measured on Db2 LUW
  // 12.1.0.0, both are SQL0104N at `EXISTS`, while the bare `ALTER TABLE "C" DROP CONSTRAINT
  // "fk_c"` and `DROP INDEX "ix_c"` run (#786). So it takes Oracle's spelling of both.
  test("Db2 drops a removed FK and a removed index without IF EXISTS", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "db2");
    expect(sql).toContain('ALTER TABLE "users" DROP CONSTRAINT "fk_users_old_ref";');
    expect(sql).toContain('DROP INDEX "idx_legacy";');
    expect(sql).not.toContain("IF EXISTS");
  });

  test("SQLite FK drop produces comment", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "sqlite");
    expect(sql).toContain("-- SQLite: Cannot drop foreign key directly");
  });
});

// ============================================================================
// Column def edge cases
// ============================================================================

describe("generateMigrationSQL: column def edge cases", () => {
  test("column def uses sourceType fallback when targetType undefined", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "test_table",
          columns: [
            {
              action: "added",
              columnName: "col1",
              sourceType: "integer",
              targetType: undefined as unknown as string,
              targetNullable: true,
              changes: ["Added"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('"col1" integer');
  });

  test("column def uses TEXT fallback when both types undefined", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "test_table",
          columns: [{ action: "added", columnName: "col1", targetNullable: true, changes: ["Added"] }],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('"col1" TEXT');
  });

  test("column def includes DEFAULT clause", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "test_table",
          columns: [
            {
              action: "added",
              columnName: "status",
              targetType: "varchar(20)",
              targetNullable: true,
              targetDefault: "'active'",
              changes: ["Added"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain("\"status\" varchar(20) DEFAULT 'active'");
  });

  test("CREATE TABLE without PRIMARY KEY", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "logs",
          columns: [
            {
              action: "added",
              columnName: "message",
              targetType: "text",
              targetNullable: true,
              targetIsPrimary: false,
              changes: ["Added"],
            },
            {
              action: "added",
              columnName: "level",
              targetType: "varchar(10)",
              targetNullable: true,
              targetIsPrimary: false,
              changes: ["Added"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('CREATE TABLE "logs"');
    expect(sql).not.toContain("PRIMARY KEY");
  });
});

// ============================================================================
// PostgreSQL-specific ALTER edge cases
// ============================================================================

describe("generateMigrationSQL: PostgreSQL ALTER edge cases", () => {
  test("nullable-only change (no type change) generates SET NOT NULL", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "email",
              sourceType: "varchar(255)",
              targetType: "varchar(255)",
              sourceNullable: true,
              targetNullable: false,
              changes: ["Nullable changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).not.toContain("TYPE");
    expect(sql).toContain("SET NOT NULL");
  });

  test("DROP NOT NULL (targetNullable=true)", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "email",
              sourceType: "varchar(255)",
              targetType: "varchar(255)",
              sourceNullable: false,
              targetNullable: true,
              changes: ["Nullable changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain("DROP NOT NULL");
  });

  test("DROP DEFAULT (targetDefault falsy)", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "status",
              sourceType: "varchar(20)",
              targetType: "varchar(20)",
              sourceDefault: "'active'",
              targetDefault: undefined,
              changes: ["Default changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain("DROP DEFAULT");
  });

  test("type-only change (no nullable/default changes)", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "age",
              sourceType: "smallint",
              targetType: "integer",
              sourceNullable: true,
              targetNullable: true,
              changes: ["Type changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain("TYPE integer");
    expect(sql).not.toContain("NOT NULL");
    expect(sql).not.toContain("DEFAULT");
  });
});

// ============================================================================
// MSSQL + Oracle ALTER edge cases
// ============================================================================

describe("generateMigrationSQL: MSSQL/Oracle ALTER edge cases", () => {
  test("MSSQL modified column without default change (no ADD DEFAULT)", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "name",
              sourceType: "varchar(100)",
              targetType: "varchar(255)",
              sourceDefault: undefined,
              targetDefault: undefined,
              changes: ["Type changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "mssql");
    expect(sql).toContain("ALTER COLUMN [name] varchar(255)");
    expect(sql).not.toContain("ADD DEFAULT");
  });

  test("MSSQL bracket escaping with ] in table name", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "removed",
          tableName: "table]name",
          columns: [],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 1, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "mssql");
    expect(sql).toContain("[table]]name]");
  });

  test("Oracle MODIFY with default value", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "modified",
          tableName: "users",
          columns: [
            {
              action: "modified",
              columnName: "status",
              sourceType: "VARCHAR2(10)",
              targetType: "VARCHAR2(50)",
              targetDefault: "'active'",
              changes: ["Type changed", "Default changed"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 0, removed: 0, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "oracle");
    expect(sql).toContain(`MODIFY ("status" VARCHAR2(50) DEFAULT 'active');`);
  });
});

// ============================================================================
// Dialects the modified-column path had no branch for (#269)
// ============================================================================

function makeModifiedColumnDiff(col: Partial<ColumnDiff>): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "events",
        columns: [{ action: "modified", columnName: "note", changes: ["Changed"], ...col }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}

function makeClickhouseAddedColumnDiff(col: Partial<ColumnDiff>): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "events",
        columns: [{ action: "added", columnName: "y", changes: ["Added"], ...col }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}

describe("generateMigrationSQL: ClickHouse ALTER", () => {
  test("modified column uses MODIFY COLUMN, not PostgreSQL ALTER COLUMN", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "clickhouse");
    expect(sql).toContain('ALTER TABLE "users" MODIFY COLUMN "name" varchar(255) DEFAULT \'unknown\';');
    expect(sql).not.toContain("ALTER COLUMN");
    expect(sql).not.toContain("SET NOT NULL");
  });

  test("a nullability change rides in the declared type instead of a NULL modifier", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({
        sourceType: "String",
        targetType: "Nullable(String)",
        sourceNullable: false,
        targetNullable: true,
      }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" Nullable(String);');
    expect(sql).not.toContain("DROP NOT NULL");
    expect(sql).not.toContain("NOT NULL");
  });

  test("dropping a default emits the explicit REMOVE DEFAULT form", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ sourceType: "String", targetType: "String", sourceDefault: "'n/a'" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" String;');
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE DEFAULT;');
    expect(sql).not.toContain("DROP DEFAULT");
  });

  test("modified column falls back to String when neither type is known", () => {
    const sql = generateMigrationSQL(makeModifiedColumnDiff({}), "clickhouse");
    expect(sql).toContain('MODIFY COLUMN "note" String;');
    expect(sql).not.toContain("REMOVE DEFAULT");
  });

  // `clickhouse/introspect.ts:readDefault` reports a computed column's default as
  // "<KIND> <expression>", so the DEFAULT keyword must not be prefixed onto it. Live-probed against
  // clickhouse-server 26.7.1.1315: `DEFAULT MATERIALIZED toYear(d)` is a syntax error (code 62).
  test("a MATERIALIZED default is emitted verbatim, never behind the DEFAULT keyword", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", targetDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("an added column with a MATERIALIZED default is emitted verbatim too", () => {
    const sql = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "Int32", targetDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" ADD COLUMN "y" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("an added column with an ALIAS or EPHEMERAL default names its own clause", () => {
    const alias = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "Int32", targetDefault: "ALIAS toYear(d)" }),
      "clickhouse",
    );
    expect(alias).toContain('ADD COLUMN "y" Int32 ALIAS toYear(d);');
    const ephemeral = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "String", targetDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(ephemeral).toContain("ADD COLUMN \"y\" String EPHEMERAL 'e';");
    expect(alias + ephemeral).not.toContain("DEFAULT ALIAS");
    expect(alias + ephemeral).not.toContain("DEFAULT EPHEMERAL");
  });

  test("an added column with a plain default keeps the DEFAULT keyword", () => {
    const sql = generateMigrationSQL(
      makeClickhouseAddedColumnDiff({ targetType: "String", targetDefault: "'n/a'" }),
      "clickhouse",
    );
    expect(sql).toContain("ADD COLUMN \"y\" String DEFAULT 'n/a';");
  });

  test("CREATE TABLE emits a MATERIALIZED column without the DEFAULT keyword", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "added",
          tableName: "events",
          columns: [
            { action: "added", columnName: "d", targetType: "Date", changes: ["Added"] },
            {
              action: "added",
              columnName: "y",
              targetType: "Int32",
              targetDefault: "MATERIALIZED toYear(d)",
              changes: ["Added"],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 0, modified: 0 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "clickhouse");
    expect(sql).toContain('"y" Int32 MATERIALIZED toYear(d)');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("dropping a MATERIALIZED property removes that kind, not DEFAULT", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", sourceDefault: "MATERIALIZED toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE MATERIALIZED;');
    expect(sql).not.toContain("REMOVE DEFAULT");
  });

  test("dropping an ALIAS property removes that kind", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "Int32", sourceDefault: "ALIAS toYear(d)" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" REMOVE ALIAS;');
  });

  // Introducing an ephemeral property IS valid (live-probed: accepted as long as the table keeps a
  // physical column) — it is only its removal that ClickHouse has no syntax for, see the next case.
  test("an EPHEMERAL target default is emitted as its own clause", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "String", targetDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(sql).toContain('ALTER TABLE "events" MODIFY COLUMN "note" String EPHEMERAL \'e\';');
    expect(sql).not.toContain("DEFAULT EPHEMERAL");
  });

  // REMOVE accepts DEFAULT, MATERIALIZED or ALIAS only — live-probed, EPHEMERAL is rejected with
  // code 62 — so the honest answer is a comment rather than a statement that cannot run.
  test("an EPHEMERAL property cannot be removed, so it is reported instead of emitted", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "String", sourceDefault: "EPHEMERAL 'e'" }),
      "clickhouse",
    );
    expect(sql).toContain('-- ClickHouse: Cannot remove the EPHEMERAL property of column "note".');
    expect(sql).not.toContain("REMOVE EPHEMERAL");
    expect(sql).not.toContain('MODIFY COLUMN "note" REMOVE');
  });
});

describe("generateMigrationSQL: Cassandra spells ADD and DROP without the COLUMN keyword", () => {
  // All three measured on 5.0.9. `ALTER TABLE probe.tmp_ok ADD COLUMN extra TEXT` is
  // "line 1:42 mismatched input 'TEXT' expecting EOF" and `... DROP COLUMN extra` is
  // "mismatched input 'extra' expecting EOF", while `ADD extra text` and
  // `DROP extra` both succeed. The keyword is simply not in CQL's ALTER grammar, so
  // inheriting the shared spelling would emit two statements the server refuses.
  test("an added column uses CQL's own ADD spelling", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "cassandra");

    expect(sql).toContain('ALTER TABLE "users" ADD "phone" varchar(20);');
    expect(sql).not.toContain("ADD COLUMN");
  });

  test("a removed column uses CQL's own DROP spelling", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "cassandra");

    expect(sql).toContain('ALTER TABLE "users" DROP "legacy_col";');
    expect(sql).not.toContain("DROP COLUMN");
  });

  test("an added column carries no NOT NULL and no DEFAULT, because CQL has neither", () => {
    // Measured: `CREATE TABLE probe.t (id UUID PRIMARY KEY, name TEXT NOT NULL)` is
    // "no viable alternative at input 'NOT'", and the same shape with `DEFAULT 'x'`
    // or `UNIQUE` fails the same way. A CQL column definition is a name and a type.
    // The modified-table path is where this is observable, because the created-table
    // path is declined outright (see the next describe).
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "cassandra");

    expect(sql).toContain('ALTER TABLE "users" ADD "phone" varchar(20);');
    expect(sql).not.toContain("NOT NULL");
    expect(sql).not.toContain("DEFAULT");
  });

  test("no transaction wrapper, because CQL has neither BEGIN nor COMMIT", () => {
    // Measured on 5.0.9: `BEGIN;` answers "line 1:5 mismatched input ';' expecting
    // K_BATCH" and `COMMIT;` answers "no viable alternative at input 'COMMIT'". CQL's
    // only grouping is `BEGIN BATCH ... APPLY BATCH`, which is not a transaction and
    // takes no DDL. The shared wrapper is gated on `!== "sqlite"` alone, so Cassandra
    // inherited it the moment the type id existed - putting a statement the server
    // refuses on the first line of a migration whose ALTERs otherwise run.
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "cassandra");

    expect(sql).not.toContain("BEGIN;");
    expect(sql).not.toContain("COMMIT;");
  });

  test("no foreign-key statement, because the clause is not in the grammar", () => {
    // Measured on 5.0.9: `ALTER TABLE probe.customers ADD CONSTRAINT fk_x FOREIGN KEY
    // (id) REFERENCES probe.orders (id)` is "line 1:48 mismatched input 'FOREIGN'
    // expecting EOF", and `DROP CONSTRAINT IF EXISTS fk_x` is "mismatched input 'IF'".
    //
    // Reachable even though the provider reports `declaresForeignKeys: false`, which is
    // what makes this worth a branch: `SchemaDiff.tsx` takes the dialect from the CURRENT
    // connection and the diff from a snapshot that may belong to a DIFFERENT one, so a
    // Cassandra connection compared against a PostgreSQL snapshot carries foreign keys
    // into this generator. The sqlite branch beside it declines the same way.
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "cassandra");

    expect(sql).not.toContain("FOREIGN KEY");
    expect(sql).not.toContain("ADD CONSTRAINT");
    expect(sql).not.toContain("DROP CONSTRAINT");
    expect(sql).toContain("-- Apache Cassandra: Cannot add a foreign key");
    expect(sql).toContain("-- Apache Cassandra: Cannot drop a foreign key");
  });
});

describe("generateMigrationSQL: Cassandra declines CREATE TABLE rather than guess the partitioning", () => {
  // `src/components/SchemaDiff.tsx` calls this generator with the connection's `type`
  // and never consults `createTable`, so the refusal the provider already
  // publishes (`cassandra/index.ts`) has to be repeated on this path or the two
  // contradict each other.
  //
  // Measured on 5.0.9 against two probe tables that differ only in one pair of
  // brackets - `probe.composite_pk` is `PRIMARY KEY ((tenant, day), ts)` and
  // `probe.pk_flat` is `PRIMARY KEY (tenant, day, ts)`. `SELECT * FROM probe.pk_flat
  // WHERE tenant = 'a'` is served; the same restriction on `probe.composite_pk`
  // answers code 2200, "Cannot execute this query as it might involve data filtering
  // and thus may have unpredictable performance". `system_schema.columns` reports the
  // same three columns as key columns for both, and `ColumnDiff` keeps only
  // `targetIsPrimary` - so the diff cannot say which of the two physical layouts was
  // meant, and the shared `PRIMARY KEY (a, b, c)` serializer would silently pick the
  // flat one.
  test("an added table emits a refusal naming the reason, not CREATE TABLE", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "cassandra");

    expect(sql).toContain('-- Apache Cassandra: Cannot generate CREATE TABLE for "users".');
    expect(sql).toContain("partition key and clustering columns");
    // Not the statement, and not the statement commented out either.
    expect(sql).not.toMatch(/^\s*(--\s*)?CREATE TABLE/m);
    expect(sql).not.toContain("PRIMARY KEY (");
    expect(sql).not.toContain('"id" integer');
  });

  test("the declined table takes its indexes with it, since there is no table to index", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "cassandra");

    expect(sql).not.toContain("idx_users_email");
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX/);
  });
});

/**
 * #515. Both directions, both ids, because the generator got each of the four cases from a different
 * place and only one of them was right.
 *
 * SQLite's ALTER TABLE page enumerates every schema change the engine has - "rename table", "rename
 * column", "add column", "drop column", plus SET/DROP NOT NULL since 3.53.0 - and adding a constraint
 * is not among them; the page routes such a change through its own 12-step table-recreation
 * procedure. Measured on sqlite3 3.53.3: `ALTER TABLE "users" ADD CONSTRAINT "fk_users_dept_id"
 * FOREIGN KEY ("dept_id") REFERENCES "departments"("id");` is `near "FOREIGN": syntax error` - the
 * parser has already taken `CONSTRAINT` for a column name and the quoted name for its type - and the
 * same statement over Hrana on sqld 0.24.33 is `near CONSTRAINT ... syntax error`. Two tokens, one
 * verdict.
 *
 * The two emission paths still want DIFFERENT answers. In `CREATE TABLE` the key IS expressible, as a
 * table constraint: SQLite's CREATE TABLE grammar takes "one or more column definitions, optionally
 * followed by a list of table constraints", one of which is `FOREIGN KEY ( column-name, ... )
 * REFERENCES ...`. Measured on 3.53.3: the created form below is accepted and `PRAGMA
 * foreign_key_list("users")` then reports the key, while the same constraint placed BEFORE a column
 * definition is `near "FOREIGN": syntax error` - which is what the ordering assertion pins. So the
 * created-table path emits the key and only the alter-table path declines.
 */
describe("generateMigrationSQL: SQLite's grammar declares a foreign key only inside CREATE TABLE", () => {
  function addedTableWithForeignKey(): SchemaDiff {
    const diff = makeAddedTableDiff();
    diff.tables[0].foreignKeys = [
      {
        action: "added",
        columnName: "dept_id",
        targetReferencedTable: "departments",
        targetReferencedColumn: "id",
        changes: ["Added FK"],
      },
    ];
    return diff;
  }

  /**
   * Each legacy engine's `foreignKeyGrammar` in its census module (tests/helpers/engine-census/), and every legacy
   * engine has exactly one, so a new engine is classified before it is censused. The implementation's map is a
   * `Partial<Record<DatabaseType, ...>>`, so an id added there introduces no line of its own, and a per-line coverage
   * gate structurally cannot see an arm that adds no line; this census is the mechanism that does notice. The two other
   * states are asserted too, so that moving an EXISTING id into the implementation's map is red as well:
   * `"key-follows-in-an-alter"` means the key is emitted as a trailing `ADD CONSTRAINT` statement instead, and
   * `"engine-has-no-foreign-key"` is an engine with no foreign key, such as `cassandra`, whose whole `CREATE TABLE` is
   * declined ahead of any constraint.
   *
   * `distinguishingClause` is the half of each reason that the grammar ids do NOT share: pinning only the
   * common "recreate the table and copy the rows" tail would stay green if two reasons were
   * swapped between two ids, which is exactly the confusion the wording exists to prevent. The reason's label is the
   * engine's declared `displayName`.
   */
  const GRAMMAR = LEGACY.map(({ id, declaration }) => ({
    dialect: id as DatabaseType,
    label: declaration.displayName,
    entry: censusOf(id).foreignKeyGrammar,
  }));

  test("some legacy engines keep the key inside CREATE TABLE and some follow it with an ALTER, so both arms are read", () => {
    expect(GRAMMAR.some(({ entry }) => typeof entry === "object")).toBe(true);
    expect(GRAMMAR.some(({ entry }) => entry === "key-follows-in-an-alter")).toBe(true);
  });

  for (const { dialect, label, entry } of GRAMMAR) {
    if (entry === "engine-has-no-foreign-key") continue;
    if (entry === "key-follows-in-an-alter") {
      // The counter-arm, and the reason a third id cannot be added to the implementation's map
      // unnoticed: for every id NOT under the grammar rule the key leaves the CREATE TABLE and
      // becomes a statement of its own, so classifying an id here and adding it there is a conflict
      // one of the two tests reports.
      test(`${dialect}: the key is a trailing ALTER statement, not a CREATE TABLE constraint`, () => {
        const sql = generateMigrationSQL(addedTableWithForeignKey(), dialect);

        const createEnd = sql.indexOf("\n);") + 3;
        expect(sql.slice(sql.indexOf("CREATE TABLE"), createEnd)).not.toContain("FOREIGN KEY");
        expect(sql.slice(createEnd)).toContain("ADD CONSTRAINT");
        expect(sql.slice(createEnd)).toContain("FOREIGN KEY");
      });
      continue;
    }
    const { distinguishingClause } = entry;
    test(`${dialect}: a created table carries the key as a table constraint, not a following ALTER`, () => {
      const sql = generateMigrationSQL(addedTableWithForeignKey(), dialect);

      const createStatement = sql.slice(sql.indexOf('CREATE TABLE "users" ('), sql.indexOf("\n);") + 3);
      expect(createStatement).toContain('FOREIGN KEY ("dept_id") REFERENCES "departments"("id")');
      // The grammar's ordering rule: every table constraint follows every column definition.
      expect(createStatement.indexOf('"email" varchar(255)')).toBeLessThan(createStatement.indexOf("FOREIGN KEY"));
      // Not the trailing statement the generic branch emits, in any spelling.
      expect(sql).not.toContain("ADD CONSTRAINT");
      expect(sql).not.toContain("ALTER TABLE");
      // And no synthesized constraint name: `fk_<table>_<column>` is this generator's invention
      // rather than anything the diff carried, and SQLite never reads a foreign key's name back out
      // (measured: `PRAGMA foreign_key_list` has no name column), so naming it would be write-only.
      expect(sql).not.toContain("fk_users_dept_id");
    });

    test(`${dialect}: an existing table's added key is declined, because no ALTER can carry it`, () => {
      const sql = generateMigrationSQL(makeModifiedTableDiff(), dialect);

      // The whole line, clause included, so the reason cannot be swapped onto the other id.
      expect(sql).toContain(
        `-- ${label}: Cannot add a foreign key on "dept_id". ${distinguishingClause} recreate the table and copy the rows.`,
      );
      expect(sql).not.toContain("ADD CONSTRAINT");
      expect(sql).not.toContain("FOREIGN KEY (");
      // The refusal is confined to the constraint: both ids accept ADD COLUMN, so the rest of the
      // migration is still emitted rather than the whole table being declined.
      expect(sql).toContain('ALTER TABLE "users" ADD COLUMN "phone" varchar(20);');
    });
  }
});

/**
 * Each legacy engine's `modifiedColumn` in its census module (tests/helpers/engine-census/), and every legacy engine
 * has exactly one, so a new engine is classified before it is censused and cannot silently re-inherit the generator's
 * PostgreSQL branch, which is the whole of #269. `"has-own-branch"` means the modified-column chain answers that id in
 * its own dialect.
 */
const MODIFIED_COLUMN_COVERAGE = LEGACY.map(({ id, declaration }) => ({
  dialect: id as DatabaseType,
  declaration,
  expected: censusOf(id).modifiedColumn,
}));

/**
 * DuckDB is the one id that reaches the PostgreSQL arm on purpose and is refused on the
 * two foreign-key ones. Every expectation below is a statement measured on v1.5.5
 * through `@duckdb/node-api` 1.5.5-r.4, so this block is where the measurement is
 * pinned rather than only described in a comment.
 */
describe("generateMigrationSQL: snowflake", () => {
  test("a modified column takes Snowflake's ALTER COLUMN ... SET DATA TYPE, and its nullability", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "snowflake");

    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET DATA TYPE varchar(255);');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL;');
    expect(sql).not.toMatch(/ALTER COLUMN "name" TYPE /);
  });

  test("a default other than a sequence's is declined in words, and a removed one is dropped", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "snowflake");
    expect(sql).toContain(
      `-- Snowflake: Cannot set the default of column "name". ALTER COLUMN sets a default only to a sequence's NEXTVAL; recreate the column with its default.`,
    );
    expect(sql).not.toContain("SET DEFAULT");

    const removed = makeModifiedTableDiff();
    removed.tables[0].columns[2] = {
      action: "modified",
      columnName: "name",
      sourceType: "varchar(255)",
      targetType: "varchar(255)",
      sourceNullable: false,
      targetNullable: false,
      sourceDefault: "'unknown'",
      targetDefault: undefined,
      changes: ["Default changed"],
    };
    expect(generateMigrationSQL(removed, "snowflake")).toContain(
      'ALTER TABLE "users" ALTER COLUMN "name" DROP DEFAULT;',
    );
  });

  test("index DDL is declined, a foreign key follows as ADD CONSTRAINT, and nothing is wrapped in BEGIN", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "snowflake");
    expect(sql).toContain("-- Snowflake: Cannot generate index DDL.");
    expect(sql).not.toMatch(/^CREATE INDEX/m);
    expect(sql).toMatch(/^ALTER TABLE "users" ADD CONSTRAINT .*FOREIGN KEY \("dept_id"\)/m);
    expect(sql).not.toContain("BEGIN");
  });
});

describe("generateMigrationSQL: duckdb", () => {
  test("a modified column emits the real ALTER COLUMN DDL, not a limitation comment", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "duckdb");

    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(255);');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL;');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET DEFAULT \'unknown\';');
    expect(sql).not.toContain("Cannot alter column");
  });

  test("added and dropped columns take the standard spelling, which DuckDB accepts", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "duckdb");

    expect(sql).toContain('ALTER TABLE "users" ADD COLUMN "phone" varchar(20);');
    expect(sql).toContain('ALTER TABLE "users" DROP COLUMN "legacy_col";');
  });

  test("an added foreign key is declined in words, because ADD CONSTRAINT ... FOREIGN KEY is not implemented", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "duckdb");

    expect(sql).toContain('-- DuckDB: Cannot add a foreign key on "dept_id".');
    expect(sql).toContain("recreate the table and copy the rows");
    // The words `ADD CONSTRAINT` appear in the comment itself, so the assertion is that
    // no STATEMENT carries them - not that the text does not.
    expect(sql).not.toMatch(/^ALTER TABLE .*ADD CONSTRAINT/m);
  });

  test("a removed foreign key is declined too, since DROP CONSTRAINT is not an IF EXISTS no-op here", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "duckdb");

    expect(sql).toContain("-- DuckDB: Cannot drop a foreign key directly. Requires table recreation.");
    expect(sql).not.toContain("DROP CONSTRAINT");
  });

  test("the migration is still wrapped in a transaction, because DuckDB DDL is transactional", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "duckdb");

    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
  });

  /*
    The created-table half of the same measurement, and the reason `duckdb` had to join
    FOREIGN_KEY_ONLY_IN_CREATE_TABLE: without an entry there the generator emitted the very
    `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` that this engine answers with "Not
    implemented Error", one screen away from the modified-table path that declines to emit it.

    The statement is not merely asserted, it is EXECUTED against a real embedded DuckDB - the
    only assertion that can tell a runnable migration from a plausible-looking one - and the
    key is then read back out of `duckdb_constraints()` to prove the engine kept it rather
    than parsed and dropped it.
  */
  test("an added table declares its foreign key inside CREATE TABLE, and the engine accepts it", async () => {
    const diff = makeAddedTableDiff();
    // The shared fixture declares no `dept_id`, and the two string-only tests above never
    // needed one. An executing assertion does: DuckDB answers `Binder Error: column
    // "dept_id" named in key does not exist` for a key over a column the statement omits,
    // which is itself a small proof that the engine is really reading this SQL.
    diff.tables[0].columns.push({
      action: "added",
      columnName: "dept_id",
      targetType: "integer",
      targetNullable: true,
      targetIsPrimary: false,
      changes: ['Added column "dept_id"'],
    });
    diff.tables[0].foreignKeys = [
      {
        action: "added",
        columnName: "dept_id",
        targetReferencedTable: "departments",
        targetReferencedColumn: "id",
        changes: ["Added FK"],
      },
    ];
    const sql = generateMigrationSQL(diff, "duckdb");

    expect(sql).toContain('FOREIGN KEY ("dept_id") REFERENCES "departments"("id")');
    expect(sql).not.toContain("ADD CONSTRAINT");

    const { DuckDBInstance } = await import("@duckdb/node-api");
    const instance = await DuckDBInstance.create(":memory:");
    const connection = await instance.connect();
    try {
      // The parent the generated statement references; the diff carries only the child.
      await connection.run('CREATE TABLE "departments" ("id" integer NOT NULL, PRIMARY KEY ("id"))');
      // Only the table body: the migration's own BEGIN/COMMIT and comment lines are not the
      // subject here, and `run` takes one statement.
      const createTable = sql.slice(sql.indexOf('CREATE TABLE "users"'), sql.indexOf("\n);") + 3);
      await connection.run(createTable);

      const declared = await connection.runAndReadAll(
        "SELECT table_name, constraint_column_names, referenced_table FROM duckdb_constraints() WHERE constraint_type = 'FOREIGN KEY'",
      );
      expect(declared.getRowObjectsJson()).toEqual([
        { table_name: "users", constraint_column_names: ["dept_id"], referenced_table: "departments" },
      ]);
    } finally {
      connection.disconnectSync();
      instance.closeSync();
    }
  });

  /*
    The wrapper's half of the same measurement, and the reason `duckdb`'s census module reads `"BEGIN;"` as its
    `transactionWrapper`, read by TRANSACTION_WRAPPER_COVERAGE below (#284).

    Accepting `BEGIN;` and running a transaction are two different things, and only a pair of
    arms tells them apart: the same generated `CREATE TABLE` is run twice, and the engine has
    to forget it after the ROLLBACK arm and keep it after the COMMIT one. The lines executed
    are the generator's own, sliced out of its output rather than typed again here, so a
    generator that stopped emitting them would fail this test instead of quietly passing it.
  */
  test("the emitted BEGIN;/COMMIT; bracket a transaction the engine really runs", async () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "duckdb");

    const wrapper = sql.split("\n").filter((line) => line === "BEGIN;" || line === "COMMIT;");
    expect(wrapper).toEqual(["BEGIN;", "COMMIT;"]);
    const [begin, commit] = wrapper;
    // Only the table body: `run` takes one statement, and the trailing CREATE INDEX and the
    // comment lines are not the subject here.
    const createTable = sql.slice(sql.indexOf('CREATE TABLE "users"'), sql.indexOf("\n);") + 3);

    const { DuckDBInstance } = await import("@duckdb/node-api");
    const instance = await DuckDBInstance.create(":memory:");
    const connection = await instance.connect();
    const usersTables = async () =>
      (
        await connection.runAndReadAll("SELECT count(*) AS n FROM duckdb_tables() WHERE table_name = 'users'")
      ).getRowObjectsJson();
    try {
      await connection.run(begin);
      await connection.run(createTable);
      await connection.run("ROLLBACK;");
      expect(await usersTables()).toEqual([{ n: "0" }]);

      await connection.run(begin);
      await connection.run(createTable);
      await connection.run(commit);
      expect(await usersTables()).toEqual([{ n: "1" }]);
    } finally {
      connection.disconnectSync();
      instance.closeSync();
    }
  });
});

/**
 * The primary key of an added table on an engine whose CREATE TABLE has no primary-key constraint (design 7.2).
 *
 * Trino was the first such id and was answered by a `dialect !== "trino"` test; it moved onto the
 * `NO_PRIMARY_KEY_CONSTRAINT` record, and its output is pinned here byte for byte so the move changes nothing.
 * Databend joined it: `PRIMARY KEY` in any position of a CREATE TABLE is 1005 (probe L11).
 */
describe("generateMigrationSQL: a primary key the engine cannot declare", () => {
  const body = (sql: string): string[] => sql.split("\n").slice(1);

  test("trino: an added table's output is byte-identical to the one before the record existed", () => {
    expect(body(generateMigrationSQL(makeAddedTableDiff(), "trino"))).toEqual([
      "-- Dialect: trino",
      "-- Changes: 1 added, 0 removed, 0 modified",
      "",
      "-- Create new tables",
      'CREATE TABLE "users" (',
      '  "id" integer NOT NULL,',
      '  "name" varchar(255) NOT NULL,',
      '  "email" varchar(255)',
      ");",
      "-- Trino: Cannot declare a primary key. Trino SQL has no primary-key constraint.",
      "-- Trino: Cannot generate index DDL. Indexes belong to the connector's underlying system, not Trino SQL.",
      "",
    ]);
  });

  test("databend: an added table carries no PRIMARY KEY line and declines the key in the record's comment", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "databend");

    expect(sql).not.toContain("PRIMARY KEY");
    expect(sql).toContain(`-- Databend: Cannot declare a primary key. ${DATABEND_PRIMARY_KEY_REASON}`);
    expect(sql.indexOf("\n);")).toBeLessThan(sql.indexOf("-- Databend: Cannot declare a primary key."));
    expect(sql).toContain("CREATE TABLE `users` (\n  `id` integer NOT NULL,");
  });

  test("databend: the unique index over the key columns is not skipped as the key's own, because no key was written", () => {
    const diff = makeAddedTableDiff();
    diff.tables[0].indexes = [
      { action: "added", indexName: "users_pkey", targetColumns: ["id"], targetUnique: true, changes: [] },
    ];

    expect(generateMigrationSQL(diff, "databend")).toContain(`-- ${DATABEND_INDEX_REFUSAL}`);
  });

  test("a table with no key column writes no primary-key comment on either id", () => {
    const diff = makeAddedTableDiff();
    for (const column of diff.tables[0].columns) column.targetIsPrimary = false;

    for (const dialect of ["trino", "databend"] as const) {
      expect(generateMigrationSQL(diff, dialect)).not.toContain("Cannot declare a primary key");
    }
  });
});

/**
 * Databend's record rows (design 7.2): no transaction wrapper, no foreign key, no index DDL the diff can carry, and
 * a column modification named in a comment whose reason says what L8 measured.
 */
describe("generateMigrationSQL: databend", () => {
  test("the reason says Databend HAS column modification and why the generator does not write it (I7)", () => {
    expect(DATABEND_COLUMN_MODIFICATION_REASON).toContain("MODIFY COLUMN");
    expect(DATABEND_COLUMN_MODIFICATION_REASON).toContain("NOT NULL on an empty table");
    expect(DATABEND_COLUMN_MODIFICATION_REASON).toContain("default");
    expect(DATABEND_COLUMN_MODIFICATION_REASON).not.toMatch(/no column modification/i);

    const sql = generateMigrationSQL(makeModifiedTableDiff(), "databend");
    expect(sql).toContain(`-- Databend: Cannot alter column "name". ${DATABEND_COLUMN_MODIFICATION_REASON}`);
  });

  test("added and dropped columns keep the standard spelling in backticks", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "databend");

    expect(sql).toContain("ALTER TABLE `users` ADD COLUMN `phone` varchar(20);");
    expect(sql).toContain("ALTER TABLE `users` DROP COLUMN `legacy_col`;");
  });

  test("index changes are declined in words, both added and removed", () => {
    expect(DATABEND_INDEX_REFUSAL).toStartWith("Databend: Cannot generate index DDL.");
    for (const make of [makeAddedTableDiff, makeModifiedTableDiff]) {
      const sql = generateMigrationSQL(make(), "databend");
      expect(sql).toContain(`-- ${DATABEND_INDEX_REFUSAL}`);
      expect(sql).not.toMatch(/^(CREATE (UNIQUE )?INDEX|DROP INDEX)/m);
    }
  });

  test("foreign keys are declined in words, added and removed", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "databend");

    expect(sql).toContain("-- Databend: Cannot add a foreign key. The engine has no foreign-key constraint.");
    expect(sql).not.toMatch(/^ALTER TABLE .*(ADD|DROP) CONSTRAINT/m);
  });

  test("no BEGIN; or COMMIT; brackets the migration", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "databend");

    expect(sql).not.toMatch(/^(BEGIN|COMMIT)/m);
  });
});

describe("generateMigrationSQL: dialects that cannot modify a column", () => {
  test("some legacy engines cannot modify a column, some of them write no table DDL at all, and some can", () => {
    const cannot = MODIFIED_COLUMN_COVERAGE.filter(({ expected }) => typeof expected === "object");
    expect(cannot.some(({ declaration }) => refusesTableDdl(declaration))).toBe(true);
    expect(cannot.some(({ declaration }) => !refusesTableDdl(declaration))).toBe(true);
    expect(cannot.length).toBeLessThan(MODIFIED_COLUMN_COVERAGE.length);
  });

  for (const { dialect, declaration, expected } of MODIFIED_COLUMN_COVERAGE) {
    if (typeof expected === "string") continue;
    const label = declaration.displayName;

    test(`${dialect}: modified column emits a comment naming the limitation, never PostgreSQL DDL`, () => {
      const sql = generateMigrationSQL(makeModifiedTableDiff(), dialect);
      // An engine whose declaration refuses table DDL refuses the whole table; the others refuse the column.
      if (refusesTableDdl(declaration)) {
        expect(sql).toContain(`-- ${label}: Cannot generate table DDL.`);
      } else {
        expect(sql).toContain(`-- ${label}: Cannot alter column "name".`);
      }
      expect(sql).toContain(expected.reason);
      // Statements only: Db2's reason names its own `ALTER COLUMN … SET DATA TYPE` in the comment,
      // and what matters is that no STATEMENT carries a modification.
      const statements = sql
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join("\n");
      expect(statements).not.toContain("ALTER COLUMN");
      expect(statements).not.toContain("MODIFY COLUMN");
      expect(statements).not.toContain("MODIFY (");
    });
  }
});

/**
 * Each legacy engine's `transactionWrapper` in its census module (tests/helpers/engine-census/), and every legacy
 * engine has exactly one, so a new engine cannot silently inherit the wrapper meant for PostgreSQL and MySQL (#284).
 *
 * Each wrapped dialect names its exact opening statement; false means no wrapper.
 */
const TRANSACTION_WRAPPER_COVERAGE = LEGACY.map(({ id, declaration }) => ({
  dialect: id as DatabaseType,
  declaration,
  expected: censusOf(id).transactionWrapper,
}));

// Both creation and modification paths must use the same wrapper policy.
const WRAPPER_FIXTURES = [
  { label: "a modified table", makeDiff: makeModifiedTableDiff, emitsCreateTable: false },
  { label: "an added table", makeDiff: makeAddedTableDiff, emitsCreateTable: true },
] as const;

describe("generateMigrationSQL: transaction wrapper by dialect", () => {
  test("some legacy engines take a wrapper and some do not, and some of each write a CREATE TABLE", () => {
    const creating = TRANSACTION_WRAPPER_COVERAGE.filter(({ declaration }) => writesCreateTable(declaration));
    expect(creating.some(({ expected }) => expected !== false)).toBe(true);
    expect(creating.some(({ expected }) => expected === false)).toBe(true);
  });

  for (const { dialect, declaration, expected } of TRANSACTION_WRAPPER_COVERAGE) {
    for (const fixture of WRAPPER_FIXTURES) {
      test(`${dialect}: ${expected ? `wraps DDL in ${expected}/COMMIT;` : "emits no transaction wrapper"} for ${fixture.label}`, () => {
        const sql = generateMigrationSQL(fixture.makeDiff(), dialect);
        // Non-vacuity guard: on the added-table fixture the wrapper assertion below is
        // about text that brackets a real statement, not an empty run of comments. An engine whose declaration
        // refuses table DDL, or writes table DDL but refuses CREATE TABLE, writes none.
        if (fixture.emitsCreateTable && writesCreateTable(declaration)) {
          expect(sql).toMatch(/^CREATE TABLE /m);
        }
        if (expected) {
          expect(sql).toContain(expected);
          expect(sql).toContain("COMMIT;");
        } else {
          expect(sql).not.toMatch(/^BEGIN(?: TRANSACTION)?;$/m);
          expect(sql).not.toContain("COMMIT;");
        }
      });
    }
  }
});

/*
  A declined table DDL and an absent transaction wrapper agree, which no output can show: a declined
  table DDL refuses the whole diff before a wrapper is written, so an id that kept a wrapper would
  change no text. Measured: dropping either id from the old wrapper set left every test above green.
  So the agreement is read from the registry rows, the one place it is declared.
*/
describe("the engines whose table DDL is declined take no wrapper either", () => {
  const ids = Object.keys(MIGRATION_DDL) as BundledEngineId[];

  test("every id whose table DDL is refused is one whose transaction wrapper is null", () => {
    const declined = ids.filter((id) => MIGRATION_DDL[id].tableDdl === "refused");
    const unwrapped = ids.filter((id) => MIGRATION_DDL[id].transactionWrapper === null);
    // The control that both lists were read: each names an id this file classifies above.
    expect(declined).toContain("etcd");
    expect(unwrapped).toContain("oracle");
    expect(declined.filter((id) => !unwrapped.includes(id))).toEqual([]);
  });
});

// ============================================================================
// Multi-table diff
// ============================================================================

describe("generateMigrationSQL: multi-table batch", () => {
  test("handles added + removed + modified in one batch", () => {
    const diff: SchemaDiff = {
      tables: [
        {
          action: "removed",
          tableName: "legacy",
          columns: [{ action: "removed", columnName: "id", sourceType: "int", changes: [] }],
          indexes: [],
          foreignKeys: [],
        },
        {
          action: "added",
          tableName: "new_table",
          columns: [
            {
              action: "added",
              columnName: "id",
              targetType: "integer",
              targetNullable: false,
              targetIsPrimary: true,
              changes: [],
            },
          ],
          indexes: [],
          foreignKeys: [],
        },
        {
          action: "modified",
          tableName: "users",
          columns: [
            { action: "added", columnName: "phone", targetType: "varchar(20)", targetNullable: true, changes: [] },
          ],
          indexes: [],
          foreignKeys: [],
        },
      ],
      summary: { added: 1, removed: 1, modified: 1 },
      hasChanges: true,
    };
    const sql = generateMigrationSQL(diff, "postgres");
    expect(sql).toContain('DROP TABLE IF EXISTS "legacy"');
    expect(sql).toContain('CREATE TABLE "new_table"');
    expect(sql).toContain('ALTER TABLE "users" ADD COLUMN "phone"');
  });
});

// ============================================================================
// The text that goes after DEFAULT (#795)
// ============================================================================

/**
 * `targetDefault` is the VALUE the column defaults to and `targetDefaultSql` is the SQL that
 * produces it, as the engine's own catalog spells it. Every site that emits a DEFAULT clause
 * must prefer the second: measured on MariaDB 12.3.2, `CREATE TABLE t (note varchar(20)
 * DEFAULT abc)` is ERROR 1054 (42S22) Unknown column 'abc' in 'DEFAULT', while
 * `DEFAULT 'abc'` is accepted.
 */
function makeAddedColumnDiff(col: Partial<ColumnDiff>): SchemaDiff {
  return {
    tables: [
      {
        action: "modified",
        tableName: "events",
        columns: [{ action: "added", columnName: "note", targetType: "varchar(20)", changes: ["Added"], ...col }],
        indexes: [],
        foreignKeys: [],
      },
    ],
    summary: { added: 0, removed: 0, modified: 1 },
    hasChanges: true,
  };
}

describe("generateMigrationSQL: a default is emitted as SQL, not as its value", () => {
  test("a string default is emitted quoted, the way the catalog spells it", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "abc", targetDefaultSql: "'abc'" }), "mysql");
    expect(sql).toContain("ADD COLUMN `note` varchar(20) DEFAULT 'abc';");
    expect(sql).not.toContain("DEFAULT abc");
  });

  test("an empty-string default survives, where the value alone would be falsy", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "", targetDefaultSql: "''" }), "mysql");
    expect(sql).toContain("ADD COLUMN `note` varchar(20) DEFAULT '';");
  });

  test("a BIT default keeps its b'' literal", () => {
    const sql = generateMigrationSQL(
      makeAddedColumnDiff({ targetType: "bit(1)", targetDefault: "b'1'", targetDefaultSql: "b'1'" }),
      "mysql",
    );
    expect(sql).toContain("ADD COLUMN `note` bit(1) DEFAULT b'1';");
  });

  test("a column with no default at all emits no DEFAULT clause", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({}), "mysql");
    expect(sql).toContain("ADD COLUMN `note` varchar(20);");
    expect(sql).not.toContain("DEFAULT");
  });

  // The same pre-existing defect from the other side, and the reason the emission gates test
  // PRESENCE and not truthiness. `diffColumns` reports a column whose default changed TO the
  // empty string, so a truthiness gate drops the clause and the migration silently does not
  // carry the change the panel promised. Presence keeps the two halves saying one thing. What
  // MySQL emits for it is still not SQL, for the reason above, and a statement the server
  // rejects is the honest form of that defect rather than one that quietly does nothing.
  test("a MySQL empty-string default still emits a clause rather than vanishing from the migration", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "" }), "mysql");
    expect(sql).toContain("ADD COLUMN `note` varchar(20) DEFAULT ;");
  });

  test("a MODIFY COLUMN carries an empty-string default the same way", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "varchar(20)", targetDefault: "", targetDefaultSql: "''" }),
      "mysql",
    );
    expect(sql).toContain("MODIFY COLUMN `note` varchar(20) NULL DEFAULT '';");
  });

  // Pinning a PRE-EXISTING DEFECT, deliberately left untouched by #795. MySQL's
  // COLUMN_DEFAULT is the evaluated value and its EXTRA cannot say whether that text is SQL:
  // `abc` is a value, `b'1'` and `0x616263` are SQL, and all three carry an empty EXTRA. So
  // the MySQL provider declares no `targetDefaultSql`, and a string default still emits
  // `DEFAULT abc`, which the server rejects. Fixing that needs a per-type decoding the
  // catalog does not support, and widening #795 to it is not wanted.
  test("a MySQL string default still emits unquoted, which is the known defect this change does not fix", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "abc" }), "mysql");
    expect(sql).toContain("ADD COLUMN `note` varchar(20) DEFAULT abc;");
  });

  test("MySQL MODIFY COLUMN prefers the SQL text", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "varchar(20)", targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "mysql",
    );
    expect(sql).toContain("MODIFY COLUMN `note` varchar(20) NULL DEFAULT 'abc';");
  });

  test("Oracle MODIFY prefers the SQL text", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "VARCHAR2(20)", targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "oracle",
    );
    expect(sql).toContain(`MODIFY ("note" VARCHAR2(20) DEFAULT 'abc');`);
  });

  test("SQL Server ADD DEFAULT prefers the SQL text", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "nvarchar(20)", targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "mssql",
    );
    expect(sql).toContain(`ADD DEFAULT 'abc' FOR [note];`);
  });

  test("PostgreSQL SET DEFAULT prefers the SQL text", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "varchar(20)", targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "postgres",
    );
    expect(sql).toContain(`SET DEFAULT 'abc';`);
  });

  // The ClickHouse arm reads the TEXT for its kind keyword, so it has to read the same text
  // it emits, or a MATERIALIZED property would be emitted behind a DEFAULT keyword.
  test("the ClickHouse kind is read from the SQL text it emits", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({
        targetType: "Int32",
        targetDefault: "toYear(d)",
        targetDefaultSql: "MATERIALIZED toYear(d)",
      }),
      "clickhouse",
    );
    expect(sql).toContain('MODIFY COLUMN "note" Int32 MATERIALIZED toYear(d);');
    expect(sql).not.toContain("DEFAULT MATERIALIZED");
  });

  test("a dialect whose provider declares no SQL text is unchanged", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "42" }), "postgres");
    expect(sql).toContain(`ADD COLUMN "note" varchar(20) DEFAULT 42;`);
  });
});

describe("a MySQL column's declared type reaches the DDL (#1033)", () => {
  /**
   * The table `docker/mysql-init/01-object-fixture.sql` creates, as the provider now reads it
   * back: `type` is the type AS DECLARED and `baseType` the family beside it.
   *
   * The generator interpolates `ColumnDiff.targetType` verbatim, and `diffSchemas` fills that
   * field from `ColumnSchema.type`, so this asserts the whole path the issue names - provider
   * reading, diff, generated statement - and not the generator alone.
   */
  const target: StoredObject[] = [
    {
      name: "column_types",
      columns: [
        { name: "c_varchar", type: "varchar(20)", baseType: "varchar", nullable: true, isPrimary: false },
        { name: "c_decimal", type: "decimal(12,2)", baseType: "decimal", nullable: true, isPrimary: false },
        { name: "c_char", type: "char(2)", baseType: "char", nullable: true, isPrimary: false },
        { name: "c_enum", type: "enum('x','y')", baseType: "enum", nullable: true, isPrimary: false },
        { name: "c_set", type: "set('a','b')", baseType: "set", nullable: true, isPrimary: false },
        { name: "c_unsigned", type: "int unsigned", baseType: "int", nullable: true, isPrimary: false },
        { name: "c_text", type: "text", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
  ];

  test("CREATE TABLE carries every length, precision, value list and attribute", () => {
    const sql = generateMigrationSQL(diffSchemas([], target), "mysql");

    expect(sql).toContain("`c_varchar` varchar(20)");
    expect(sql).toContain("`c_decimal` decimal(12,2)");
    expect(sql).toContain("`c_char` char(2)");
    expect(sql).toContain("`c_enum` enum('x','y')");
    expect(sql).toContain("`c_set` set('a','b')");
    expect(sql).toContain("`c_unsigned` int unsigned");
    expect(sql).toContain("`c_text` text");
    // The defect this replaces: a bare family. `CREATE TABLE t (note varchar)` is error 1064
    // on both servers, so a definition of exactly `varchar` is not DDL either engine accepts.
    expect(sql).not.toMatch(/`c_varchar` varchar[^(]/);
  });

  test("ADD COLUMN carries them too, because one column reading feeds both", () => {
    const source: StoredObject[] = [{ name: "column_types", columns: [], indexes: [] }];
    const sql = generateMigrationSQL(diffSchemas(source, target), "mysql");

    expect(sql).toContain("ADD COLUMN `c_varchar` varchar(20);");
    expect(sql).toContain("ADD COLUMN `c_decimal` decimal(12,2);");
    expect(sql).toContain("ADD COLUMN `c_enum` enum('x','y');");
    expect(sql).toContain("ADD COLUMN `c_unsigned` int unsigned;");
  });
});

describe("an Oracle column's declared type reaches the DDL (#1139)", () => {
  /**
   * Columns of the table `docker/oracle-init/01-object-fixture.sql` creates, as the provider
   * now reads them back: `type` is the declaration built from `ALL_TAB_COLUMNS` and
   * `baseType` is `DATA_TYPE` beside it.
   *
   * `diffSchemas` fills `ColumnDiff.targetType` from `ColumnSchema.type`, and the generator
   * interpolates it verbatim, so this asserts the provider reading, the diff and the statement
   * together.
   */
  const target: StoredObject[] = [
    {
      name: "COLUMN_TYPES",
      columns: [
        { name: "C_VARCHAR2", type: "VARCHAR2(20 BYTE)", baseType: "VARCHAR2", nullable: true, isPrimary: false },
        { name: "C_VARCHAR2_CHAR", type: "VARCHAR2(20 CHAR)", baseType: "VARCHAR2", nullable: true, isPrimary: false },
        { name: "C_NVARCHAR2", type: "NVARCHAR2(10)", baseType: "NVARCHAR2", nullable: true, isPrimary: false },
        { name: "C_CHAR", type: "CHAR(2 BYTE)", baseType: "CHAR", nullable: true, isPrimary: false },
        { name: "C_RAW", type: "RAW(16)", baseType: "RAW", nullable: true, isPrimary: false },
        { name: "C_NUMBER_PS", type: "NUMBER(12,2)", baseType: "NUMBER", nullable: true, isPrimary: false },
        { name: "C_NUMBER_STAR", type: "NUMBER(*,2)", baseType: "NUMBER", nullable: true, isPrimary: false },
        { name: "C_FLOAT", type: "FLOAT(10)", baseType: "FLOAT", nullable: true, isPrimary: false },
        { name: "C_TIMESTAMP", type: "TIMESTAMP(3)", nullable: true, isPrimary: false },
        { name: "C_DATE", type: "DATE", nullable: true, isPrimary: false },
        { name: "C_UROWID", type: "UROWID(100)", baseType: "UROWID", nullable: true, isPrimary: false },
        // 26ai only, so it is not in the fixture: tests/live/oracle-column-type.ts creates it.
        { name: "V_3_FLOAT32", type: "VECTOR(3,FLOAT32,DENSE)", baseType: "VECTOR", nullable: true, isPrimary: false },
      ],
      indexes: [],
    },
  ];

  test("CREATE TABLE carries every length, precision and scale", () => {
    const sql = generateMigrationSQL(diffSchemas([], target), "oracle");

    expect(sql).toContain(`"C_VARCHAR2" VARCHAR2(20 BYTE)`);
    expect(sql).toContain(`"C_VARCHAR2_CHAR" VARCHAR2(20 CHAR)`);
    expect(sql).toContain(`"C_NVARCHAR2" NVARCHAR2(10)`);
    expect(sql).toContain(`"C_CHAR" CHAR(2 BYTE)`);
    expect(sql).toContain(`"C_RAW" RAW(16)`);
    expect(sql).toContain(`"C_NUMBER_PS" NUMBER(12,2)`);
    expect(sql).toContain(`"C_NUMBER_STAR" NUMBER(*,2)`);
    expect(sql).toContain(`"C_FLOAT" FLOAT(10)`);
    expect(sql).toContain(`"C_TIMESTAMP" TIMESTAMP(3)`);
    expect(sql).toContain(`"C_DATE" DATE`);
    // #1209: a bare UROWID is accepted, and creates a UROWID(4000).
    expect(sql).toContain(`"C_UROWID" UROWID(100)`);
    // A bare VECTOR is accepted too, and creates a VECTOR(*,*,DENSE).
    expect(sql).toContain(`"V_3_FLOAT32" VECTOR(3,FLOAT32,DENSE)`);
    // The defect this replaces: a bare DATA_TYPE. `CREATE TABLE t (x VARCHAR2)` is ORA-00906.
    expect(sql).not.toMatch(/"C_VARCHAR2" VARCHAR2[^(]/);
  });

  test("ALTER TABLE ... ADD carries them too, because one column reading feeds both", () => {
    const source: StoredObject[] = [{ name: "COLUMN_TYPES", columns: [], indexes: [] }];
    const sql = generateMigrationSQL(diffSchemas(source, target), "oracle");

    expect(sql).toContain(`ADD ("C_VARCHAR2" VARCHAR2(20 BYTE));`);
    expect(sql).toContain(`ADD ("C_RAW" RAW(16));`);
    expect(sql).toContain(`ADD ("C_NUMBER_PS" NUMBER(12,2));`);
  });
});

describe("an Oracle MODIFY states the nullability only when it changes (#1240)", () => {
  /**
   * Oracle refuses a nullability the column already has. Measured on 21c XE and 26ai Free:
   * `MODIFY ("S" VARCHAR2(50) NULL)` on a nullable `S` is ORA-01451, and `S` keeps its old type.
   * `MODIFY ("U" UROWID)`, with no nullability clause, is accepted and changes the type.
   */
  const table = (columns: StoredObject["columns"]): StoredObject[] => [{ name: "T", columns, indexes: [] }];
  const column = (type: string, nullable: boolean) => ({ name: "S", type, nullable, isPrimary: false });

  test("a type change on a nullable column writes no nullability clause", () => {
    const sql = generateMigrationSQL(
      diffSchemas(table([column("VARCHAR2(20 BYTE)", true)]), table([column("VARCHAR2(50 BYTE)", true)])),
      "oracle",
    );
    expect(sql).toContain(`ALTER TABLE "T" MODIFY ("S" VARCHAR2(50 BYTE));`);
    // The defect: ORA-01451, and the column keeps VARCHAR2(20).
    expect(sql).not.toContain(" NULL);");
  });

  test("a type change on a NOT NULL column writes no nullability clause", () => {
    const sql = generateMigrationSQL(
      diffSchemas(table([column("VARCHAR2(20 BYTE)", false)]), table([column("VARCHAR2(50 BYTE)", false)])),
      "oracle",
    );
    expect(sql).toContain(`ALTER TABLE "T" MODIFY ("S" VARCHAR2(50 BYTE));`);
  });

  test("a change to NOT NULL still writes NOT NULL", () => {
    const sql = generateMigrationSQL(
      diffSchemas(table([column("VARCHAR2(20 BYTE)", true)]), table([column("VARCHAR2(20 BYTE)", false)])),
      "oracle",
    );
    expect(sql).toContain(`ALTER TABLE "T" MODIFY ("S" VARCHAR2(20 BYTE) NOT NULL);`);
  });

  test("a change to nullable still writes NULL, with the type change beside it", () => {
    const sql = generateMigrationSQL(
      diffSchemas(table([column("VARCHAR2(20 BYTE)", false)]), table([column("VARCHAR2(50 BYTE)", true)])),
      "oracle",
    );
    expect(sql).toContain(`ALTER TABLE "T" MODIFY ("S" VARCHAR2(50 BYTE) NULL);`);
  });

  test("a default change on a nullable column writes no nullability clause either", () => {
    const sql = generateMigrationSQL(
      diffSchemas(
        table([column("VARCHAR2(20 BYTE)", true)]),
        table([{ ...column("VARCHAR2(20 BYTE)", true), defaultValue: "abc", defaultExpression: "'abc'" }]),
      ),
      "oracle",
    );
    expect(sql).toContain(`ALTER TABLE "T" MODIFY ("S" VARCHAR2(20 BYTE) DEFAULT 'abc');`);
  });
});

// ============================================================================
// Qualified names and objects that are not tables (SF-047, backlog D150)
// ============================================================================

describe("generateMigrationSQL: qualified names and non-table objects", () => {
  const col = (name: string, type: string, nullable = true) => ({ name, type, nullable, isPrimary: false });
  const object = (
    path: string[],
    columns: ReturnType<typeof col>[],
    kind = "table",
    indexes: StoredObject["indexes"] = [],
  ) => ({ name: path[path.length - 1], path, kind, columns, indexes, foreignKeys: [] }) as StoredObject;

  test("PostgreSQL names each table by its schema, so b2a.t1 and b2b.t1 are each altered where they live", () => {
    const source = [
      object(["b2a", "t1"], [col("name", "varchar(50)")], "table", [
        { name: "ix_old", columns: ["name"], unique: false },
      ]),
      object(["b2b", "t1"], [col("name", "varchar(50)")]),
      object(["b2b", "gone"], [col("a", "int")]),
    ];
    const target = [
      object(["b2a", "t1"], [col("name", "varchar(80)")]),
      object(["b2b", "t1"], [col("name", "varchar(50)"), col("extra", "int")]),
      object(["b2b", "fresh"], [col("a", "int")]),
    ];

    const sql = generateMigrationSQL(diffSchemas(source, target), "postgres");

    expect(sql).toContain('ALTER TABLE "b2a"."t1" ALTER COLUMN "name" TYPE varchar(80);');
    expect(sql).toContain('DROP INDEX IF EXISTS "b2a"."ix_old";');
    expect(sql).toContain('ALTER TABLE "b2b"."t1" ADD COLUMN "extra" int;');
    expect(sql).toContain('DROP TABLE IF EXISTS "b2b"."gone";');
    expect(sql).toContain('CREATE TABLE "b2b"."fresh" (');
    expect(sql).toContain("-- Alter table: b2a.t1");
    expect(sql).not.toMatch(/ALTER TABLE "t1"/);
  });

  test("MySQL leaves a view out of the DDL and names it in a comment, and qualifies the table", () => {
    const source = [
      object(["app", "t1"], [col("name", "varchar(50)", false)]),
      object(["app", "v1"], [col("name", "varchar(50)", false)], "view"),
    ];
    const target = [
      object(["app", "t1"], [col("name", "varchar(80)")]),
      object(["app", "v1"], [col("name", "varchar(80)")], "view"),
      object(["app", "v2"], [col("x", "int")], "view"),
    ];

    const sql = generateMigrationSQL(diffSchemas(source, target), "mysql");

    expect(sql).toContain("ALTER TABLE `app`.`t1` MODIFY COLUMN `name` varchar(80) NULL;");
    expect(sql).not.toContain("`v1` MODIFY");
    expect(sql).not.toContain("CREATE TABLE `app`.`v2`");
    expect(sql).toContain(
      "-- Skipped v1 (view): only tables are created, altered or dropped here; change it by hand. If it reads a table changed below, drop it before this script and recreate it after.",
    );
    expect(sql).toContain(
      "-- Skipped v2 (view): only tables are created, altered or dropped here; change it by hand. If it reads a table changed below, drop it before this script and recreate it after.",
    );
  });

  test("Db2 keeps APP.T and REPORTING.T apart and leaves a materialized query table out of the DDL (D150)", () => {
    const source = [object(["APP", "T"], [col("A", "INTEGER")]), object(["REPORTING", "T"], [col("A", "INTEGER")])];
    const target = [
      object(["APP", "T"], [col("A", "INTEGER")]),
      object(["REPORTING", "T"], [col("A", "INTEGER"), col("B", "INTEGER")]),
      object(["REPORTING", "SUMMARY"], [col("A", "INTEGER")], "materialized_query_table"),
    ];

    const diff = diffSchemas(source, target);
    const sql = generateMigrationSQL(diff, "db2");

    expect(diff.tables.map((t) => [t.action, t.label])).toEqual([
      ["added", "REPORTING.SUMMARY"],
      ["modified", "REPORTING.T"],
    ]);
    expect(sql).toContain('ALTER TABLE "REPORTING"."T" ADD COLUMN "B" INTEGER;');
    expect(sql).not.toContain("CREATE TABLE");
    expect(sql).toContain("-- Skipped REPORTING.SUMMARY (materialized_query_table):");
  });

  test("an empty source creates each table in the session's own schema, not in the target's database", () => {
    const sql = generateMigrationSQL(
      diffSchemas([], [object(["DB2", "D_DIFF", "T1"], [col("A", "INTEGER")])]),
      "snowflake",
    );
    expect(sql).toContain('CREATE TABLE "T1" (');
    expect(sql).not.toContain('"DB2"');
  });

  test("a diff built without paths names its tables exactly as before", () => {
    const sql = generateMigrationSQL(
      diffSchemas(
        [{ name: "t1", columns: [col("a", "int")], indexes: [{ name: "ix", columns: ["a"], unique: false }] }],
        [{ name: "t1", columns: [col("a", "bigint")], indexes: [] }],
      ),
      "postgres",
    );
    expect(sql).toContain('ALTER TABLE "t1" ALTER COLUMN "a" TYPE bigint;');
    expect(sql).toContain('DROP INDEX IF EXISTS "ix";');
  });
});

/**
 * Apache Spark: a column type change, an index, a foreign key and a primary key are each declined
 * in a comment, because whether a Spark table takes them is the catalog's and the table format's answer, and no
 * transaction spans two Spark statements.
 */
describe("generateMigrationSQL: spark", () => {
  test("a modified column is declined with the catalog and table-format reason", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "spark");
    expect(sql).toContain('-- Apache Spark: Cannot alter column "name".');
    expect(sql).toContain(
      "Whether a column's type, nullability or default can change depends on the catalog and the table format; write the change by hand.",
    );
    expect(sql).not.toContain("ALTER COLUMN");
  });

  test("an added and a dropped index are declined, and no index statement is written", () => {
    const refusal =
      "-- Apache Spark: Cannot generate index DDL. Spark SQL's index statements work only in a catalog whose tables support indexes; write the index change by hand.";
    const modified = generateMigrationSQL(makeModifiedTableDiff(), "spark");
    expect(modified.split(refusal).length - 1).toBe(2);
    expect(modified).not.toContain("CREATE INDEX");
    expect(modified).not.toContain("DROP INDEX");
    expect(generateMigrationSQL(makeAddedTableDiff(), "spark")).toContain(refusal);
  });

  test("an added and a dropped foreign key are declined as informational only, and no constraint statement is written", () => {
    const reason =
      "Spark accepts a foreign key only as an informational NOT ENFORCED constraint, in a catalog that implements constraints.";
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "spark");
    expect(sql).toContain(`-- Apache Spark: Cannot add a foreign key. ${reason}`);
    expect(sql).toContain(`-- Apache Spark: Cannot drop a foreign key. ${reason}`);
    expect(sql).not.toContain("DROP CONSTRAINT");
    expect(sql).not.toContain("FOREIGN KEY");
    const added = makeAddedTableDiff();
    added.tables[0].foreignKeys = [
      {
        action: "added",
        columnName: "dept_id",
        targetReferencedTable: "departments",
        targetReferencedColumn: "id",
        changes: ["Added FK"],
      },
    ];
    expect(generateMigrationSQL(added, "spark")).toContain(`-- Apache Spark: Cannot add a foreign key. ${reason}`);
  });

  test("an added table's primary key is declined after the statement", () => {
    const sql = generateMigrationSQL(makeAddedTableDiff(), "spark");
    expect(sql).toContain(
      "-- Apache Spark: Cannot declare a primary key. Spark accepts a primary key only as an informational NOT ENFORCED constraint, in a catalog that implements constraints.",
    );
    expect(sql).toContain("CREATE TABLE `users` (");
    expect(sql).not.toContain("PRIMARY KEY (");
  });

  test("the migration is not wrapped in a transaction", () => {
    const sql = generateMigrationSQL(makeModifiedTableDiff(), "spark");
    expect(sql).not.toContain("BEGIN");
    expect(sql).not.toContain("COMMIT;");
  });
});

describe("generateMigrationSQL: the NETCONF reason counts the operations rather than quoting a number", () => {
  /*
   * THE NUMBER IS A FACT HERE TOO, and the census above pins it as a phrase.
   *
   * NETCONF's census module holds this reason as written text (`modifiedColumn`), so it answers "is this sentence
   * present" and never "is this sentence true". The sentence said "five read operations" until
   * 1723 measured the module; the gate was green throughout, because the text matched itself.
   *
   * `tests/unit/db/netconf/provider.test.ts` now derives the count from `ALLOWED_OPERATIONS`, but
   * it covers the provider's own three strings and not this one. Without the assertion below, a
   * read added to that set turns the provider's tests red and leaves THIS sentence quietly wrong.
   */
  test("the count in the emitted comment is the number of reads ALLOWED_OPERATIONS holds", () => {
    const reads = ALLOWED_OPERATIONS.filter((operation) => operation !== "close-session");
    expect(reads.length).toBe(4);
    const counted = ["zero", "one", "two", "three", "four", "five", "six"][reads.length];

    const sql = generateMigrationSQL(makeModifiedTableDiff(), "netconf");
    expect(sql).toContain(`builds ${counted} read operations and a close, and nothing else`);
    // The close is counted and is NOT called a read, which is the half of the old sentence that
    // made "and nothing else" untrue of the operation it had miscounted.
    expect(sql).not.toMatch(/five read operations/);
    expect(sql).not.toContain(`${counted} read operations and nothing else`);
  });
});

// ============================================================================
// A provider package's engine, written from its served entry (docs/providers/CONTRACT.md, clause S-19)
// ============================================================================

/** A planted package engine as the browser's catalog serves it, its minimal manifest changed by `edit`. */
function plantedMigrationEngine(edit?: (ddl: Record<string, unknown>, engine: Record<string, unknown>) => void) {
  const id = plantedEngineId();
  const { client } = plantedClientCatalog([id], [], {
    [id]: (engine) => {
      const members = engine as Record<string, unknown>;
      edit?.(members.migrationDdl as Record<string, unknown>, members);
    },
  });
  const engine = client.engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return { id, engine };
}

/** `diff`'s migration for `engine` with the clock frozen as the golden fixture freezes it. */
function frozenMigration(diff: SchemaDiff, engine: MigrationEngine | undefined): string {
  setSystemTime(new Date(FROZEN_NOW));
  try {
    return generateFromEngine(diff, engine);
  } finally {
    setSystemTime();
  }
}

/** The no-connection golden text's full fixture, the migration Studio's standard functions write. */
function noConnectionGolden(): string {
  const text = readFileSync(path.join(import.meta.dir, "../db/migration-ddl/golden/no-connection.txt"), "utf8");
  return text.slice("-- fixture: full\n".length, text.indexOf("\n-- fixture: none\n"));
}

/** A table added with a primary key on `id`, a unique index over the key and a foreign key on `dept_id`. */
const KEYED_TABLE_DIFF: SchemaDiff = {
  hasChanges: true,
  summary: { added: 1, removed: 0, modified: 0 },
  tables: [
    {
      action: "added",
      tableName: "users",
      columns: [
        { action: "added", columnName: "id", targetType: "integer", targetIsPrimary: true, changes: [] },
        { action: "added", columnName: "dept_id", targetType: "integer", changes: [] },
      ],
      indexes: [{ action: "added", indexName: "users_pkey", targetColumns: ["id"], targetUnique: true, changes: [] }],
      foreignKeys: [
        {
          action: "added",
          columnName: "dept_id",
          targetReferencedTable: "departments",
          targetReferencedColumn: "id",
          changes: [],
        },
      ],
    },
  ],
};

describe("generateMigrationSQL: a provider package's engine", () => {
  test("a package engine naming every standard function writes the standard migration under its own id", () => {
    const { id, engine } = plantedMigrationEngine();
    expect(engine.client.migrationDdl?.tableDdl === "written" && engine.client.migrationDdl.columnDef).toBe(
      "columnDefStandard",
    );
    const golden = noConnectionGolden();
    expect(golden).toContain("-- Dialect: postgres\n");
    expect(frozenMigration(FULL_DIFF, engine)).toBe(golden.replace("-- Dialect: postgres\n", `-- Dialect: ${id}\n`));
    // No connection is unchanged: the same text under the default connection type.
    expect(frozenMigration(FULL_DIFF, undefined)).toBe(golden);
  });

  test("a package engine's declared key inside CREATE TABLE and declined changes are written where its statements would stand", () => {
    const inside = plantedMigrationEngine((ddl) => {
      ddl.createTable = {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKeyInside",
      };
    }).engine;
    const insideSql = frozenMigration(KEYED_TABLE_DIFF, inside);
    expect(insideSql).toContain(
      'CREATE TABLE "users" (\n  "id" integer,\n  "dept_id" integer\n,  PRIMARY KEY ("id")\n,  FOREIGN KEY ("dept_id") REFERENCES "departments"("id")\n);',
    );
    expect(insideSql).not.toContain("ADD CONSTRAINT");
    // The unique index over the key's columns is the key's own, so it is not written again.
    expect(insideSql).not.toContain("users_pkey");

    const declining = plantedMigrationEngine((ddl) => {
      Object.assign(ddl, {
        createTable: {
          kind: "written",
          primaryKey: { decline: "-- Acme: Cannot declare a primary key." },
          foreignKey: { decline: "-- Acme: Cannot declare a foreign key." },
        },
        createIndex: { decline: "-- Acme: Cannot create an index." },
        dropIndex: { decline: "-- Acme: Cannot drop an index." },
        addForeignKey: { decline: "-- Acme: Cannot add a foreign key on {column}." },
        dropForeignKey: { decline: "-- Acme: Cannot drop a foreign key." },
        addColumn: { decline: "-- Acme: Cannot add a column." },
        dropColumn: { decline: '-- Acme: Cannot drop column "{name}".' },
        modifyColumn: { decline: '-- Acme: Cannot alter column "{name}".' },
        dropTable: { decline: "-- Acme: Cannot drop a table." },
      });
    }).engine;
    const keyed = frozenMigration(KEYED_TABLE_DIFF, declining);
    // A declined key stands after the statement, and the unique index over the key's columns is then written, as the
    // engine's own index statement writes it: here its declined line.
    expect(keyed).toContain(
      'CREATE TABLE "users" (\n  "id" integer,\n  "dept_id" integer\n);\n-- Acme: Cannot declare a primary key.\n-- Acme: Cannot create an index.\n-- Acme: Cannot declare a foreign key.',
    );
    const full = frozenMigration(FULL_DIFF, declining);
    expect(full).toContain("-- Drop removed tables\n-- Acme: Cannot drop a table.\n");
    expect(full).toContain(
      [
        "-- Alter table: orders",
        "-- Acme: Cannot drop a foreign key.",
        "-- Acme: Cannot drop an index.",
        "-- Acme: Cannot drop an index.",
        "-- Acme: Cannot add a column.",
        "-- Acme: Cannot add a column.",
        '-- Acme: Cannot drop column "old".',
        '-- Acme: Cannot alter column "status".',
        '-- Acme: Cannot alter column "amount".',
        '-- Acme: Cannot alter column "calc".',
        // The column named with a line break is written with a space, so the comment stays one line.
        '-- Acme: Cannot alter column "line break".',
        "-- Acme: Cannot create an index.",
        "-- Acme: Cannot create an index.",
        '-- Acme: Cannot add a foreign key on "region_id".',
      ].join("\n"),
    );

    const refusedCreate = plantedMigrationEngine((ddl) => {
      ddl.createTable = { kind: "refused", createTableRefusal: { decline: "-- Acme: Cannot create a table." } };
    }).engine;
    expect(frozenMigration(KEYED_TABLE_DIFF, refusedCreate)).toContain(
      "-- Create new tables\n-- Acme: Cannot create a table.\n",
    );
  });

  test("a package engine's names are quoted as its entry declares", () => {
    const backticked = plantedMigrationEngine((_ddl, engine) => {
      (engine.sqlWriting as Record<string, unknown>).quoteIdentifier = "identifierBacktickDoubled";
    }).engine;
    const sql = frozenMigration(FULL_DIFF, backticked);
    expect(sql).toContain("DROP TABLE IF EXISTS `app`.`legacy`;");
    expect(sql).toContain("CREATE TABLE `app`.`users` (\n  `id` integer NOT NULL,");
    expect(sql).toContain("CREATE INDEX `ix_users_note` ON `app`.`users` (`note`);");
    expect(sql).toContain(
      "ALTER TABLE `app`.`orders` ADD CONSTRAINT `fk_orders_region_id` FOREIGN KEY (`region_id`) REFERENCES `regions`(`id`);",
    );
    expect(sql).not.toContain('"');
  });

  test("a package engine's declared refusal, and one stating no migration DDL, are written under the header", () => {
    const refusal = `-- Acme: Cannot generate table DDL. ${randomUUID()}`;
    const { id, engine } = plantedMigrationEngine((_ddl, members) => {
      members.migrationDdl = { tableDdl: "refused", refusal, transactionWrapper: null, reasons: [] };
    });
    expect(frozenMigration(FULL_DIFF, engine)).toBe(
      `-- Migration generated at ${FROZEN_NOW}\n-- Dialect: ${id}\n-- Changes: 1 added, 1 removed, 2 modified\n\n${refusal}`,
    );
    const none = plantedMigrationEngine((_ddl, members) => {
      members.migrationDdl = null;
    });
    expect(frozenMigration(FULL_DIFF, none.engine)).toBe(
      `-- Migration generated at ${FROZEN_NOW}\n-- Dialect: ${none.id}\n-- Changes: 1 added, 1 removed, 2 modified\n\n${MIGRATION_DDL_NOT_STATED_REFUSAL}`,
    );
    expect(MIGRATION_DDL_NOT_STATED_REFUSAL.startsWith("-- ")).toBe(true);
    expect(/[\r\n\u2028\u2029]/.test(MIGRATION_DDL_NOT_STATED_REFUSAL)).toBe(false);
  });

  test("every shipped package engine's migration is written from its served entry as its manifest declares it", () => {
    const packaged = shippedEngines().filter(({ layout }) => layout === "package");
    // Vacuity: Studio ships package engines, and some of them refuse table DDL.
    expect(packaged.length).toBeGreaterThan(0);
    expect(packaged.some(({ declaration }) => declaration.migrationDdl?.tableDdl === "refused")).toBe(true);
    const { engines } = publishedClientCatalog();
    for (const { id, declaration } of packaged) {
      const engine = engines.find((candidate) => candidate.id === id);
      if (engine === undefined) throw new Error(`the published catalog serves no ${id}`);
      expect([id, engine.client.migrationDdl]).toEqual([id, declaration.migrationDdl]);
      const sql = frozenMigration(FULL_DIFF, engine);
      expect(sql.startsWith(`-- Migration generated at ${FROZEN_NOW}\n-- Dialect: ${id}\n`)).toBe(true);
      const ddl = declaration.migrationDdl;
      if (ddl?.tableDdl === "refused") expect([id, sql.endsWith(`\n\n${ddl.refusal}`)]).toEqual([id, true]);
      if (ddl === null) expect([id, sql.endsWith(MIGRATION_DDL_NOT_STATED_REFUSAL)]).toEqual([id, true]);
      expect([id, sql.includes(MIGRATION_DDL_NOT_STATED_REFUSAL)]).toEqual([id, ddl === null]);
    }
  });

  test("an engine whose entry states a written migration DDL and no SQL writing is a host defect named by its id", () => {
    const { id, engine } = plantedMigrationEngine();
    const unwritten = { ...engine, client: { ...engine.client, sqlWriting: null } };
    expect(() => generateFromEngine(FULL_DIFF, unwritten)).toThrow(
      `${id} states a written migration DDL and no SQL writing, so Studio has no identifier quoting to write its migration with.`,
    );
  });
});
