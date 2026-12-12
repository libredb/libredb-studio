import { describe, test, expect, setSystemTime } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { diffSchemas } from "@/lib/schema-diff/diff-engine";
import { MIGRATION_DDL_NOT_STATED_REFUSAL, migrationWrittenOnServer } from "@/lib/db/migration-ddl";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { writeEngineSql } from "@/lib/provider-host/server-sql-writing";
import {
  generateMigrationSQL as generateFromEngine,
  type MigrationEngine,
} from "@/lib/schema-diff/migration-generator";
import { generateMigrationSQL } from "../../helpers/bundled-migration";
import { committedPackageEngine, servingCommittedPackagesWithFunctions } from "../../helpers/committed-package-catalog";
import { plantedEngineId } from "../../helpers/generator-engine";
import { plantedClientCatalog, publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { FROZEN_NOW, FULL_DIFF } from "../db/migration-ddl/fixtures";
import type { StoredObject } from "@/lib/db/detailed-object";
import type { ColumnDiff, SchemaDiff } from "@/lib/schema-diff/types";
import { shippedEngines } from "../../helpers/shipped-engines";
import { makeAddedTableDiff, makeModifiedTableDiff } from "../../helpers/schema-diff-fixtures";
import { withSqlWritingFacts } from "../../helpers/package-catalog";

// ============================================================================
// Helpers
// ============================================================================

/**
 * The published catalog's entry of a shipped package engine, the entry the schema diff panel writes its migration
 * through once the package is installed.
 *
 * @throws {Error} Naming `id`, where the published catalog serves no such engine.
 */
function publishedEngine(id: string) {
  const engine = publishedClientCatalog().engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the published catalog serves no ${id}`);
  return engine;
}

/** DuckDB as its provider package's catalog entry serves it (@libredb/provider-duckdb), and its migration of `diff`. */
const DUCKDB = committedPackageEngine("provider-duckdb", "duckdb").engine;
const duckdbMigration = (diff: SchemaDiff): string => generateFromEngine(diff, DUCKDB);
/**
 * The CREATE TABLE statements DuckDB's migration writes for the two diffs its live cases run, pinned here and sent to
 * the engine by libredb-studio-plugins/providers/duckdb/tests/integration/migration-ddl.test.ts.
 */
const PINNED_FOREIGN_KEY_TABLE = [
  'CREATE TABLE "users" (',
  '  "id" integer NOT NULL,',
  '  "name" varchar(255) NOT NULL,',
  '  "email" varchar(255),',
  '  "dept_id" integer',
  ',  PRIMARY KEY ("id")',
  ',  FOREIGN KEY ("dept_id") REFERENCES "departments"("id")',
  ");",
].join("\n");
const PINNED_PLAIN_TABLE = [
  'CREATE TABLE "users" (',
  '  "id" integer NOT NULL,',
  '  "name" varchar(255) NOT NULL,',
  '  "email" varchar(255)',
  ',  PRIMARY KEY ("id")',
  ");",
].join("\n");

const noChangesDiff: SchemaDiff = {
  tables: [],
  summary: { added: 0, removed: 0, modified: 0 },
  hasChanges: false,
};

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

  test("Studio's server answers the same comment for a diff with no changes of an engine whose package writes its migration", async () => {
    const mssql = (await servingCommittedPackagesWithFunctions("provider-mssql")).engines.get("mssql") as EngineRecord;
    expect(migrationWrittenOnServer(mssql)).toBe(true);
    expect(serverMigration(noChangesDiff, mssql)).toBe("-- No schema changes detected.");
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

  test("duckdb uses double-quoted identifiers", () => {
    const sql = duckdbMigration(makeAddedTableDiff());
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

  // Oracle's MODIFY() form left with Oracle's move into its provider package, whose migration DDL declines it.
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

  // Db2 has neither `DROP CONSTRAINT IF EXISTS` nor `DROP INDEX IF EXISTS`: measured on Db2 LUW
  // 12.1.0.0, both are SQL0104N at `EXISTS`, while the bare `ALTER TABLE "C" DROP CONSTRAINT
  // "fk_c"` and `DROP INDEX "ix_c"` run (#786). Its provider package names the bare drop forms.
  test("Db2's migration drops an index and a foreign key with the bare statements Db2 runs", () => {
    const table = (indexes: StoredObject["indexes"], foreignKeys: StoredObject["foreignKeys"]) =>
      ({
        name: "C",
        path: ["S", "C"],
        kind: "table",
        columns: [{ name: "P_ID", type: "INTEGER", nullable: true, isPrimary: false }],
        indexes,
        foreignKeys,
      }) as StoredObject;
    const source = [
      table(
        [{ name: "ix_c", columns: ["P_ID"], unique: false }],
        [{ columnName: "P_ID", referencedTable: "P", referencedColumn: "ID" }],
      ),
    ];
    const db2 = committedPackageEngine("provider-db2", "db2").engine;

    const sql = generateFromEngine(diffSchemas(source, [table([], [])]), db2);

    expect(sql).toContain('DROP INDEX "S"."ix_c";');
    expect(sql).toContain('ALTER TABLE "S"."C" DROP CONSTRAINT "fk_C_P_ID";');
    expect(sql).not.toContain("IF EXISTS");
    expect(sql).not.toContain("Cannot drop");
  });
});

describe("generateMigrationSQL: a refused CREATE TABLE", () => {
  test("a declined CREATE TABLE line may name the quoted table", async () => {
    // Cassandra's package refuses a new table, since a schema diff records no partition key, in the line its legacy
    // writer wrote, naming the table as the migration quotes it. Its package writes its column statements, so Studio's
    // server writes its migration.
    const cassandra = (await servingCommittedPackagesWithFunctions("provider-cassandra")).engines.get("cassandra");
    if (cassandra === undefined) throw new Error("the provider-cassandra catalog serves no cassandra");
    const created = {
      name: "events",
      path: ["shop", "events"],
      kind: "table",
      columns: [{ name: "id", type: "uuid", nullable: false, isPrimary: true }],
      indexes: [],
      foreignKeys: [],
    } as StoredObject;

    const sql = serverMigration(diffSchemas([], [created]), cassandra);

    expect(sql).toContain(
      '-- Apache Cassandra: Cannot generate CREATE TABLE for "events". A CQL primary key splits into a partition key and clustering columns, and a schema diff records neither role, so the partitioning cannot be derived; write the CREATE TABLE by hand.',
    );
    expect(sql).not.toContain('CREATE TABLE "');
    // A table name holding a line break stays inside the one comment line.
    const broken = serverMigration(diffSchemas([], [{ ...created, name: "a\nb", path: ["a\nb"] }]), cassandra);
    expect(broken).toContain('-- Apache Cassandra: Cannot generate CREATE TABLE for "a b". A CQL');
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

  test("DuckDB's package keeps the key inside CREATE TABLE and PostgreSQL's follows it with an ALTER, so both arms are read", () => {
    // Both packages' manifests state the forms as data, read here and in "generateMigrationSQL: duckdb".
    expect(duckdbMigration(addedTableWithForeignKey())).not.toContain("ADD CONSTRAINT");
    expect(generateMigrationSQL(addedTableWithForeignKey(), "postgres")).toContain("ADD CONSTRAINT");
  });
});

/**
 * DuckDB is the one id that reaches the PostgreSQL arm on purpose and is refused on the
 * two foreign-key ones. Every expectation below is a statement measured on v1.5.5
 * through `@duckdb/node-api` 1.5.5-r.4, so this block is where the measurement is
 * pinned rather than only described in a comment.
 */
describe("generateMigrationSQL: duckdb", () => {
  test("a modified column emits the real ALTER COLUMN DDL, not a limitation comment", () => {
    const sql = duckdbMigration(makeModifiedTableDiff());

    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(255);');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL;');
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "name" SET DEFAULT \'unknown\';');
    expect(sql).not.toContain("Cannot alter column");
  });

  test("added and dropped columns take the standard spelling, which DuckDB accepts", () => {
    const sql = duckdbMigration(makeModifiedTableDiff());

    expect(sql).toContain('ALTER TABLE "users" ADD COLUMN "phone" varchar(20);');
    expect(sql).toContain('ALTER TABLE "users" DROP COLUMN "legacy_col";');
  });

  test("an added foreign key is declined in words, because ADD CONSTRAINT ... FOREIGN KEY is not implemented", () => {
    const sql = duckdbMigration(makeModifiedTableDiff());

    expect(sql).toContain('-- DuckDB: Cannot add a foreign key on "dept_id".');
    expect(sql).toContain("recreate the table and copy the rows");
    // The words `ADD CONSTRAINT` appear in the comment itself, so the assertion is that
    // no STATEMENT carries them - not that the text does not.
    expect(sql).not.toMatch(/^ALTER TABLE .*ADD CONSTRAINT/m);
  });

  test("a removed foreign key is declined too, since DROP CONSTRAINT is not an IF EXISTS no-op here", () => {
    const sql = duckdbMigration(makeModifiedTableDiff());

    expect(sql).toContain("-- DuckDB: Cannot drop a foreign key directly. Requires table recreation.");
    expect(sql).not.toContain("DROP CONSTRAINT");
  });

  test("the migration is still wrapped in a transaction, because DuckDB DDL is transactional", () => {
    const sql = duckdbMigration(makeModifiedTableDiff());

    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
  });

  /*
    The created-table half of the same measurement, and the reason DuckDB's migration DDL keeps the key inside CREATE
    TABLE: an `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` is what this engine answers with "Not implemented Error",
    one screen away from the modified-table path that declines to emit it. And the wrapper's half: accepting `BEGIN;`
    and running a transaction are two different things.

    Both statements are not merely asserted, they are EXECUTED against a real embedded DuckDB by
    libredb-studio-plugins/providers/duckdb/tests/integration/migration-ddl.test.ts, which sends the very text pinned here: the key
    read back out of `duckdb_constraints()`, and the table forgotten after a ROLLBACK and kept after the COMMIT.
  */
  test("an added table declares its foreign key inside CREATE TABLE, in the text DuckDB accepts", () => {
    const diff = makeAddedTableDiff();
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
    const sql = duckdbMigration(diff);

    expect(sql).not.toContain("ADD CONSTRAINT");
    expect(sql.slice(sql.indexOf('CREATE TABLE "users"'), sql.indexOf("\n);") + 3)).toBe(PINNED_FOREIGN_KEY_TABLE);
  });

  test("the emitted BEGIN;/COMMIT; bracket the CREATE TABLE DuckDB runs in a transaction", () => {
    const sql = duckdbMigration(makeAddedTableDiff());

    expect(sql.split("\n").filter((line) => line === "BEGIN;" || line === "COMMIT;")).toEqual(["BEGIN;", "COMMIT;"]);
    expect(sql.slice(sql.indexOf('CREATE TABLE "users"'), sql.indexOf("\n);") + 3)).toBe(PINNED_PLAIN_TABLE);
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
    const sql = generateMigrationSQL(
      makeAddedColumnDiff({ targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "postgres",
    );
    expect(sql).toContain(`ADD COLUMN "note" varchar(20) DEFAULT 'abc';`);
    expect(sql).not.toContain("DEFAULT abc");
  });

  test("an empty-string default survives, where the value alone would be falsy", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "", targetDefaultSql: "''" }), "postgres");
    expect(sql).toContain(`ADD COLUMN "note" varchar(20) DEFAULT '';`);
  });

  test("a BIT default keeps its b'' literal", () => {
    const sql = generateMigrationSQL(
      makeAddedColumnDiff({ targetType: "bit(1)", targetDefault: "b'1'", targetDefaultSql: "b'1'" }),
      "postgres",
    );
    expect(sql).toContain(`ADD COLUMN "note" bit(1) DEFAULT b'1';`);
  });

  test("a column with no default at all emits no DEFAULT clause", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({}), "postgres");
    expect(sql).toContain(`ADD COLUMN "note" varchar(20);`);
    expect(sql).not.toContain("DEFAULT");
  });

  // The same pre-existing defect from the other side, and the reason the emission gates test
  // PRESENCE and not truthiness. `diffColumns` reports a column whose default changed TO the
  // empty string, so a truthiness gate drops the clause and the migration silently does not
  // carry the change the panel promised. Presence keeps the two halves saying one thing. What
  // is emitted for a default with no SQL text is still not SQL, for the reason above, and a
  // statement the server rejects is the honest form of that defect rather than one that
  // quietly does nothing.
  test("an empty-string default with no SQL text still emits a clause rather than vanishing from the migration", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "" }), "postgres");
    expect(sql).toContain(`ADD COLUMN "note" varchar(20) DEFAULT ;`);
  });

  test("a changed column carries an empty-string default the same way", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "varchar(20)", targetDefault: "", targetDefaultSql: "''" }),
      "postgres",
    );
    expect(sql).toContain(`SET DEFAULT '';`);
  });

  test("PostgreSQL SET DEFAULT prefers the SQL text", () => {
    const sql = generateMigrationSQL(
      makeModifiedColumnDiff({ targetType: "varchar(20)", targetDefault: "abc", targetDefaultSql: "'abc'" }),
      "postgres",
    );
    expect(sql).toContain(`SET DEFAULT 'abc';`);
  });

  test("a dialect whose provider declares no SQL text is unchanged", () => {
    const sql = generateMigrationSQL(makeAddedColumnDiff({ targetDefault: "42" }), "postgres");
    expect(sql).toContain(`ADD COLUMN "note" varchar(20) DEFAULT 42;`);
  });
});

// An Oracle column's declared type reaching the DDL (#1139) and an Oracle MODIFY stating the nullability only when it
// changes (#1240) left with Oracle's move into its provider package, whose migration DDL declines the added and modified
// column forms (the parity ledger's migrationDdl gap).

// ============================================================================
// Qualified names and objects that are not tables (SF-047, backlog D150)
// ============================================================================

describe("generateMigrationSQL: a column is written with its declared type", () => {
  // PostgreSQL's object detail answers the base name as `type` and the declaration as `declaredType`. A table re-created
  // from the base name alone lost every length and precision: `character varying(50)` became `character varying` and
  // `numeric(12,2)` became `numeric`.
  const column = (name: string, type: string, declaredType?: string, nullable = true) => ({
    name,
    type,
    ...(declaredType === undefined ? {} : { declaredType }),
    nullable,
    isPrimary: false,
  });
  const customers = (columns: ReturnType<typeof column>[]): StoredObject =>
    ({
      name: "customers",
      path: ["app", "customers"],
      kind: "table",
      columns,
      indexes: [],
      foreignKeys: [],
    }) as StoredObject;

  test("a new table's columns keep their length, precision and scale", () => {
    const target = [
      customers([
        column("name", "character varying", "character varying(50)", false),
        column("balance", "numeric", "numeric(12,2)"),
        column("seen", "timestamp without time zone", "timestamp(3) without time zone"),
        column("note", "text", "text"),
        column("tags", "text[]"),
      ]),
    ];

    const sql = generateMigrationSQL(diffSchemas([], target), "postgres");

    expect(sql).toContain(
      [
        'CREATE TABLE "customers" (',
        '  "name" character varying(50) NOT NULL,',
        '  "balance" numeric(12,2),',
        '  "seen" timestamp(3) without time zone,',
        '  "note" text,',
        '  "tags" text[]',
        ");",
      ].join("\n"),
    );
  });

  test("an added column and a changed modifier are written with the declaration", () => {
    const source = [customers([column("name", "character varying", "character varying(30)")])];
    const target = [
      customers([
        column("name", "character varying", "character varying(50)"),
        column("balance", "numeric", "numeric(12,2)"),
      ]),
    ];

    const sql = generateMigrationSQL(diffSchemas(source, target), "postgres");

    expect(sql).toContain('ALTER TABLE "app"."customers" ADD COLUMN "balance" numeric(12,2);');
    expect(sql).toContain('ALTER TABLE "app"."customers" ALTER COLUMN "name" TYPE character varying(50);');
  });

  test("a snapshot without declarations writes no type statement for a column whose base name did not change", () => {
    const source = [customers([column("name", "character varying")])];
    const target = [customers([column("name", "character varying", "character varying(50)", false)])];

    const sql = generateMigrationSQL(diffSchemas(source, target), "postgres");

    expect(sql).toContain('ALTER TABLE "app"."customers" ALTER COLUMN "name" SET NOT NULL;');
    expect(sql).not.toContain("TYPE");
  });
});

describe("generateMigrationSQL: SQL Server's migration keeps a column's length, precision and scale", () => {
  // SQL Server's object detail answers the bare word as `type` and the declaration beside it. Written from the bare
  // word, `name varchar(50)` was re-created as `varchar`, which the server reads as one character.
  test("a new table and a changed length are written with the declaration", async () => {
    const mssql = (await servingCommittedPackagesWithFunctions("provider-mssql")).engines.get("mssql") as EngineRecord;
    const column = (name: string, type: string, declaredType: string) => ({
      name,
      type,
      declaredType,
      nullable: true,
      isPrimary: false,
    });
    const table = (name: string, columns: ReturnType<typeof column>[]): StoredObject =>
      ({ name, path: ["shop", "dbo", name], kind: "table", columns, indexes: [], foreignKeys: [] }) as StoredObject;
    const source = [table("customers", [column("name", "varchar", "varchar(30)")])];
    const target = [
      table("customers", [column("name", "varchar", "varchar(50)")]),
      table("notes", [
        column("title", "nvarchar", "nvarchar(40)"),
        column("body", "nvarchar", "nvarchar(max)"),
        column("amount", "decimal", "decimal(12,2)"),
      ]),
    ];

    const sql = serverMigration(diffSchemas(source, target), mssql);

    expect(sql).toContain("[title] nvarchar(40)");
    expect(sql).toContain("[body] nvarchar(max)");
    expect(sql).toContain("[amount] decimal(12,2)");
    expect(sql).toContain("ALTER TABLE [shop].[dbo].[customers] ALTER COLUMN [name] varchar(50)");
  });
});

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

  test("a view is left out of the DDL and named in a comment, and the table is qualified", () => {
    const source = [
      object(["app", "t1"], [col("name", "varchar(50)", false)]),
      object(["app", "v1"], [col("name", "varchar(50)", false)], "view"),
    ];
    const target = [
      object(["app", "t1"], [col("name", "varchar(80)")]),
      object(["app", "v1"], [col("name", "varchar(80)")], "view"),
      object(["app", "v2"], [col("x", "int")], "view"),
    ];

    const sql = generateMigrationSQL(diffSchemas(source, target), "postgres");

    expect(sql).toContain('ALTER TABLE "app"."t1" ALTER COLUMN "name" TYPE varchar(80);');
    expect(sql).not.toContain('"v1" ALTER');
    expect(sql).not.toContain('CREATE TABLE "app"."v2"');
    expect(sql).toContain(
      "-- Skipped v1 (view): only tables are created, altered or dropped here; change it by hand. If it reads a table changed below, drop it before this script and recreate it after.",
    );
    expect(sql).toContain(
      "-- Skipped v2 (view): only tables are created, altered or dropped here; change it by hand. If it reads a table changed below, drop it before this script and recreate it after.",
    );
  });

  test("DuckDB keeps APP.T and REPORTING.T apart and leaves a materialized query table out of the DDL (D150)", () => {
    const source = [object(["APP", "T"], [col("A", "INTEGER")]), object(["REPORTING", "T"], [col("A", "INTEGER")])];
    const target = [
      object(["APP", "T"], [col("A", "INTEGER")]),
      object(["REPORTING", "T"], [col("A", "INTEGER"), col("B", "INTEGER")]),
      object(["REPORTING", "SUMMARY"], [col("A", "INTEGER")], "materialized_query_table"),
    ];

    const diff = diffSchemas(source, target);
    const sql = generateFromEngine(diff, publishedEngine("duckdb"));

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
      "postgres",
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

// ============================================================================
// A provider package's engine, written from its served entry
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

/** The migration Studio's server writes of `diff` for `record`, an engine whose package writes migration statements. */
function serverMigration(diff: SchemaDiff, record: EngineRecord): string {
  const answer = writeEngineSql(record, { form: "migration", diff });
  if (!("text" in answer)) throw new Error("Studio's server answered a migration with no text.");
  return answer.text;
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

/** The migration Studio's server writes of `diff` for `record`, with the clock frozen as the golden fixture freezes it. */
function frozenServerMigration(diff: SchemaDiff, record: EngineRecord): string {
  setSystemTime(new Date(FROZEN_NOW));
  try {
    return serverMigration(diff, record);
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
    expect(golden).toContain("-- Dialect: none (no connection open)\n");
    expect(frozenMigration(FULL_DIFF, engine)).toBe(
      golden.replace("-- Dialect: none (no connection open)\n", `-- Dialect: ${id}\n`),
    );
    // No connection is unchanged: the same text under a header that names no engine.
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
      withSqlWritingFacts(engine).quoteIdentifier = "identifierBacktickDoubled";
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
      members.migrationDdl = { tableDdl: "refused", refusal };
    });
    expect(frozenMigration(FULL_DIFF, engine)).toBe(
      `-- Migration generated at ${FROZEN_NOW}\n-- Dialect: ${id}\n-- Changes: 1 added, 1 removed, 2 modified\n\n${refusal}`,
    );
    const none = plantedMigrationEngine((_ddl, members) => {
      delete members.migrationDdl;
    });
    expect(frozenMigration(FULL_DIFF, none.engine)).toBe(
      `-- Migration generated at ${FROZEN_NOW}\n-- Dialect: ${none.id}\n-- Changes: 1 added, 1 removed, 2 modified\n\n${MIGRATION_DDL_NOT_STATED_REFUSAL}`,
    );
    expect(MIGRATION_DDL_NOT_STATED_REFUSAL.startsWith("-- ")).toBe(true);
    expect(/[\r\n\u2028\u2029]/.test(MIGRATION_DDL_NOT_STATED_REFUSAL)).toBe(false);
  });

  test("every shipped package engine's migration is written from its served entry as its manifest declares it", async () => {
    const packaged = shippedEngines();
    // Vacuity: Studio ships package engines, some of them refuse table DDL, and some name migration functions of their
    // own, whose migration Studio's server writes over the package's record with its function table.
    expect(packaged.length).toBeGreaterThan(0);
    expect(packaged.some(({ declaration }) => declaration.migrationDdl?.tableDdl === "refused")).toBe(true);
    const { engines } = publishedClientCatalog();
    const onServer = packaged.filter(({ id }) => {
      const engine = engines.find((candidate) => candidate.id === id);
      return engine !== undefined && migrationWrittenOnServer(engine);
    });
    expect(onServer.length).toBeGreaterThan(0);
    const directories = [...new Set(onServer.map(({ packageDirectory }) => path.basename(packageDirectory)))];
    const records = (await servingCommittedPackagesWithFunctions(...directories)).engines;
    for (const { id, declaration } of packaged) {
      const engine = engines.find((candidate) => candidate.id === id);
      if (engine === undefined) throw new Error(`the published catalog serves no ${id}`);
      expect([id, engine.client.migrationDdl]).toEqual([id, declaration.migrationDdl ?? null]);
      const record = migrationWrittenOnServer(engine) ? records.get(id) : undefined;
      if (migrationWrittenOnServer(engine) && record === undefined) throw new Error(`no served record writes ${id}`);
      const sql = record === undefined ? frozenMigration(FULL_DIFF, engine) : frozenServerMigration(FULL_DIFF, record);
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
