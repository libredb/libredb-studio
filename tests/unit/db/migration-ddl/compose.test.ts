/**
 * Studio's migration DDL composition: an engine's row from the migration DDL its declaration authors and Studio's
 * shared migration DDL functions, `MIGRATION_DDL_FUNCTIONS`, which bind each function name the declaration gives by its
 * vocabulary name, beside the package's own functions Studio's server hands a composition at the slots a package may
 * name one at.
 *
 * The golden files hold what the schema diff writes from the rows; this file holds the composition itself: a refused
 * form as its line and no wrapper, naming no function; a written form with its wrapper, its CREATE TABLE
 * form and its nine writers, each bound at its own slot or refused by name; and every row and record frozen. A package
 * engine's form, under an id generated at run time, binds Studio's shared functions by their vocabulary names and
 * writes each declined change's line.
 */
import { describe, expect, test } from "bun:test";
import { SHARED_MIGRATION_DDL_FUNCTIONS } from "@libredb/provider-sdk/sql";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import {
  composeMigrationDdl,
  MIGRATION_DDL_FUNCTIONS,
  type PackageMigrationDdlFunctions,
} from "@/lib/db/migration-ddl";
import {
  insideCreateTableForeignKey,
  standardAddColumn,
  standardAddForeignKey,
  standardColumnDef,
  standardCreateIndex,
  standardCreateTableForeignKey,
  standardDropColumn,
  standardDropForeignKey,
  standardDropIndex,
  standardDropTable,
  standardModifyColumn,
  standardPrimaryKey,
} from "@/lib/db/migration-ddl/shared";
import type { ColumnDiff, ForeignKeyDdl, IndexDdl } from "@/lib/db/migration-ddl/types";
import { generateMigrationWith } from "@/lib/schema-diff/migration-generator";
import type { SchemaDiff } from "@/lib/schema-diff/types";
import { plantedEngineId } from "../../../helpers/generator-engine";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";

/** A refused declaration: an entry that refuses table DDL. */
type RefusedEntry = Extract<MigrationDdlEntry, { tableDdl: "refused" }>;

/**
 * A planted engine's declaration refusing table DDL, in the form a declaration states it. No bundled declaration refuses
 * it since LibreDB's, the last, moved into its provider package (#3182).
 */
const REFUSED: { readonly id: string; readonly entry: RefusedEntry } = {
  id: plantedEngineId(),
  entry: {
    tableDdl: "refused",
    refusal: "-- Acme: Cannot generate table DDL. The planted engine writes no DDL.",
  },
};

/** Whether `value` is frozen with every object under it, a function left as it is. */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

/**
 * PostgreSQL's migration DDL entry as its provider package's committed manifest states it and the browser's catalog
 * serves it: a written declaration naming only shared functions by their vocabulary names, which Studio composes under
 * the engine's id. Its declaration left core with its move into the package (#3177).
 */
const POSTGRES_ENTRY = (() => {
  const entry = publishedClientCatalog().engines.find(({ id }) => id === "postgres")?.client.migrationDdl;
  if (entry === undefined || entry === null || entry.tableDdl !== "written") {
    throw new Error("the published catalog serves no written PostgreSQL migration DDL");
  }
  return entry;
})();

/** PostgreSQL's row, composed from {@link POSTGRES_ENTRY} with Studio's shared migration DDL functions. */
const POSTGRES_ROW = composeMigrationDdl("postgres", POSTGRES_ENTRY, {});

describe("Studio's migration DDL, composed from the declarations", () => {
  test("a written row holds every member in the contract's order", () => {
    // Every member of a written row, in the contract's order, and a wrapper as its two statements: PostgreSQL's, composed
    // from its package's entry, since no legacy declaration writes table DDL (#3177).
    expect(Object.keys(POSTGRES_ROW)).toEqual([
      "tableDdl",
      "transactionWrapper",
      "createTable",
      "columnDef",
      "createIndex",
      "dropIndex",
      "addForeignKey",
      "dropForeignKey",
      "addColumn",
      "dropColumn",
      "dropConstrainedColumn",
      "modifyColumn",
      "dropTable",
    ]);
    expect(POSTGRES_ROW.tableDdl === "written" && POSTGRES_ROW.transactionWrapper).toEqual({
      begin: "BEGIN;",
      commit: "COMMIT;",
    });
  });

  test("a refused declaration composes to its refusal line and no wrapper, naming no function", () => {
    const { id, entry } = REFUSED;
    const composed = composeMigrationDdl(id, entry, {});
    expect(composed).toEqual({ tableDdl: "refused", refusal: entry.refusal });
    expect(Object.keys(composed)).toEqual(["tableDdl", "refusal"]);
  });

  test("a written declaration's CREATE TABLE is written with its key writers or refused with its line writer", () => {
    // No bundled declaration refuses its CREATE TABLE, so a written entry stating the refused form with a declined line.
    const refused = composeMigrationDdl(
      "postgres",
      {
        ...POSTGRES_ENTRY,
        createTable: { kind: "refused", createTableRefusal: { decline: "-- No table." } },
      },
      {},
    );
    if (refused.tableDdl !== "written") throw new Error("the refused form's migration DDL writes no table DDL");
    if (refused.createTable.kind !== "refused") throw new Error("the refused form wrote its CREATE TABLE");
    expect(Object.keys(refused.createTable)).toEqual(["kind", "createTableRefusal"]);
    expect(refused.createTable.createTableRefusal("t")).toBe("-- No table.");
    const postgres = POSTGRES_ROW;
    if (postgres.tableDdl !== "written") throw new Error("postgres's migration DDL writes no table DDL");
    expect(Object.keys(postgres.createTable)).toEqual(["kind", "primaryKey", "foreignKey"]);
    expect(postgres.createTable.kind === "written" && postgres.createTable.primaryKey).toBe(standardPrimaryKey);
    // The building blocks, each by identity. No legacy engine names a migration DDL function of its own since DuckDB's
    // move into its provider package, so an engine's own function has no subject here (backlog PP398).
    expect(postgres.createIndex).toBe(standardCreateIndex);
    expect(postgres.modifyColumn).toBe(standardModifyColumn);
  });

  test("the rows and their records are frozen", () => {
    // A composition answers a copy: the wrapper is its own, not the entry's.
    const entry = POSTGRES_ENTRY;
    const composed = composeMigrationDdl("postgres", entry, {});
    expect(composed.tableDdl === "written" && composed.transactionWrapper).not.toBe(entry.transactionWrapper);
    expect(frozenThrough(composed)).toBe(true);
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const postgres = POSTGRES_ENTRY;
    expect(() => composeMigrationDdl("postgres", { ...postgres, dropIndex: "createIndex" }, {})).toThrow(
      'postgres names the function "createIndex", which Studio holds no function for.',
    );
    expect(() => composeMigrationDdl("postgres", { ...postgres, columnDef: "dropTable" }, {})).toThrow(
      'postgres names the function "dropTable", which Studio holds no function for.',
    );
    expect(() => composeMigrationDdl("postgres", { ...postgres, dropTable: "toString" }, {})).toThrow(
      'postgres names the function "toString", which Studio holds no function for.',
    );
    // A CREATE TABLE form an engine does not hold: postgres writes its CREATE TABLE, so it holds no refusal writer.
    expect(() =>
      composeMigrationDdl(
        "postgres",
        { ...postgres, createTable: { kind: "refused", createTableRefusal: "createTableRefusal" } },
        {},
      ),
    ).toThrow('postgres names the function "createTableRefusal", which Studio holds no function for.');
    expect(() =>
      composeMigrationDdl(
        "postgres",
        {
          ...postgres,
          createTable: { kind: "written", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey" },
        },
        {},
      ),
    ).toThrow('postgres names the function "createTablePrimaryKey", which Studio holds no function for.');
    // A refused engine holds no function of its own at any slot: a written entry's own name, its CREATE TABLE foreign
    // key planted on PostgreSQL's shared names, is refused.
    const ownForeignKey = {
      ...postgres,
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKey",
      },
    } as const;
    expect(() => composeMigrationDdl(REFUSED.id, ownForeignKey, {})).toThrow(
      `${REFUSED.id} names the function "createTableForeignKey", which Studio holds no function for.`,
    );
  });

  test("Studio's migration DDL functions are the shared ones alone, one table per slot, keyed by no engine", () => {
    expect(Object.keys(MIGRATION_DDL_FUNCTIONS).sort()).toEqual(Object.keys(SHARED_MIGRATION_DDL_FUNCTIONS).sort());
    // An engine naming only shared functions binds them by their vocabulary names.
    expect(POSTGRES_ROW.tableDdl === "written" && POSTGRES_ROW.dropTable).toBe(standardDropTable);
    expect(frozenThrough(MIGRATION_DDL_FUNCTIONS)).toBe(true);
  });
});

/** A column of the diff named `name`, changed by the action given. */
function column(name: string, action: ColumnDiff["action"]): ColumnDiff {
  return { columnName: name, action, changes: [], sourceType: "int", targetType: "text" };
}

/** The quoted parts of one foreign key on column `quoted`. */
function foreignKey(quoted: string): ForeignKeyDdl {
  return { constraint: '"fk_t_c"', column: quoted, references: '"u"("id")' };
}

const INDEX: IndexDdl = { name: '"i"', qualifiedName: '"s"."i"', unique: false, columns: ['"c"'] };

/** A package engine's written migration DDL, every slot naming Studio's standard shared function. */
function sharedEntry(): Extract<MigrationDdlEntry, { readonly tableDdl: "written" }> {
  return {
    tableDdl: "written",
    transactionWrapper: { begin: "BEGIN;", commit: "COMMIT;" },
    createTable: {
      kind: "written",
      primaryKey: "createTablePrimaryKeyStandard",
      foreignKey: "createTableForeignKeyStandard",
    },
    columnDef: "columnDefStandard",
    createIndex: "createIndexStandard",
    dropIndex: "dropIndexStandard",
    addForeignKey: "addForeignKeyStandard",
    dropForeignKey: "dropForeignKeyStandard",
    addColumn: "addColumnStandard",
    dropColumn: "dropColumnStandard",
    modifyColumn: "modifyColumnStandard",
    dropTable: "dropTableStandard",
  };
}

/** The written row composed for planted engine `id` from `entry`, handed `own`, a package's functions. */
function writtenComposed(id: string, entry: MigrationDdlEntry, own: PackageMigrationDdlFunctions = {}) {
  const row = composeMigrationDdl(id, entry, own);
  if (row.tableDdl !== "written") throw new Error(`${id}'s composed row writes no table DDL`);
  return row;
}

describe("a package engine's migration DDL, composed from shared names and declined changes", () => {
  test("a shared function is bound by its vocabulary name, never by an engine", () => {
    // The shared table holds exactly the SDK's vocabulary, slot by slot.
    expect(
      Object.fromEntries(Object.entries(MIGRATION_DDL_FUNCTIONS).map(([slot, table]) => [slot, Object.keys(table)])),
    ).toEqual(
      Object.fromEntries(
        Object.entries(SHARED_MIGRATION_DDL_FUNCTIONS).map(([slot, names]) => [slot, [...names].sort()]),
      ),
    );
    const id = plantedEngineId();
    const row = writtenComposed(id, sharedEntry());
    expect(row.createTable).toEqual({
      kind: "written",
      primaryKey: standardPrimaryKey,
      foreignKey: standardCreateTableForeignKey,
    });
    expect(row.columnDef).toBe(standardColumnDef);
    expect(row.createIndex).toBe(standardCreateIndex);
    expect(row.dropIndex).toBe(standardDropIndex);
    expect(row.addForeignKey).toBe(standardAddForeignKey);
    expect(row.dropForeignKey).toBe(standardDropForeignKey);
    expect(row.addColumn).toBe(standardAddColumn);
    expect(row.dropColumn).toBe(standardDropColumn);
    expect(row.modifyColumn).toBe(standardModifyColumn);
    expect(row.dropTable).toBe(standardDropTable);
    const inside = writtenComposed(id, {
      ...sharedEntry(),
      createTable: {
        kind: "written",
        primaryKey: "createTablePrimaryKeyStandard",
        foreignKey: "createTableForeignKeyInside",
      },
    });
    expect(inside.createTable.kind === "written" && inside.createTable.foreignKey).toBe(insideCreateTableForeignKey);
    expect(frozenThrough(row)).toBe(true);
  });

  test("a migration is written inside the transaction wrapper the engine states, and unwrapped where it states none", () => {
    // Both readings of a written form's `transactionWrapper` on one diff that removes two tables: stated, the drops are
    // opened and closed by the engine's wrapper; at its none, null, they are written bare, so an engine whose DDL is
    // transactional is left with the first drop applied when the second fails.
    const removed = (tableName: string): SchemaDiff["tables"][number] => ({
      action: "removed",
      tableName,
      columns: [],
      indexes: [],
      foreignKeys: [],
    });
    const diff: SchemaDiff = {
      tables: [removed("a"), removed("b")],
      summary: { added: 0, removed: 2, modified: 0 },
      hasChanges: true,
    };
    /** The migration's statements, its generated header comments left out. */
    const statements = (entry: MigrationDdlEntry) =>
      generateMigrationWith(diff, undefined, writtenComposed(plantedEngineId(), entry))
        .split("\n")
        .filter((line) => line !== "" && !line.startsWith("--"));

    expect(statements(sharedEntry())).toEqual([
      "BEGIN;",
      'DROP TABLE IF EXISTS "a";',
      'DROP TABLE IF EXISTS "b";',
      "COMMIT;",
    ]);
    expect(statements({ ...sharedEntry(), transactionWrapper: null })).toEqual([
      'DROP TABLE IF EXISTS "a";',
      'DROP TABLE IF EXISTS "b";',
    ]);
  });

  test("a declined change writes its line in the statement's place, after the statement at a CREATE TABLE key and as the one line of a column change", () => {
    const id = plantedEngineId();
    const decline = (line: string) => ({ decline: line });
    const row = writtenComposed(id, {
      ...sharedEntry(),
      createTable: {
        kind: "written",
        primaryKey: decline("-- Acme: Cannot declare a primary key."),
        foreignKey: decline("-- Acme: Cannot declare a foreign key."),
      },
      createIndex: decline("-- Acme: Cannot create an index."),
      dropIndex: decline("-- Acme: Cannot drop an index."),
      addForeignKey: decline("-- Acme: Cannot add a foreign key on {column}."),
      dropForeignKey: decline("-- Acme: Cannot drop a foreign key."),
      addColumn: decline("-- Acme: Cannot add a column."),
      dropColumn: decline('-- Acme: Cannot drop column "{name}".'),
      modifyColumn: decline('-- Acme: Cannot alter column "{name}".'),
      dropTable: decline("-- Acme: Cannot drop a table."),
    });
    const created = row.createTable;
    if (created.kind !== "written") throw new Error("the planted CREATE TABLE is refused");
    expect(created.primaryKey(['"id"'])).toEqual({ after: "-- Acme: Cannot declare a primary key." });
    expect(created.foreignKey(foreignKey('"c"'), '"t"')).toEqual({ after: "-- Acme: Cannot declare a foreign key." });
    expect(row.createIndex(INDEX, '"t"')).toBe("-- Acme: Cannot create an index.");
    expect(row.dropIndex(INDEX, '"t"')).toBe("-- Acme: Cannot drop an index.");
    expect(row.addForeignKey(foreignKey('"c"'), '"t"')).toBe('-- Acme: Cannot add a foreign key on "c".');
    expect(row.dropForeignKey('"fk_t_c"', '"t"')).toBe("-- Acme: Cannot drop a foreign key.");
    expect(row.addColumn('"c" int', '"t"')).toBe("-- Acme: Cannot add a column.");
    expect(row.dropColumn(column("c", "removed"), '"c"', '"t"')).toBe('-- Acme: Cannot drop column "c".');
    expect(row.modifyColumn(column("c", "modified"), '"c"', '"t"')).toEqual(['-- Acme: Cannot alter column "c".']);
    expect(row.dropTable('"t"')).toBe("-- Acme: Cannot drop a table.");
    // The column definition is still the shared function; a declined change never stands there.
    expect(row.columnDef).toBe(standardColumnDef);

    const refused = writtenComposed(id, {
      ...sharedEntry(),
      createTable: { kind: "refused", createTableRefusal: decline("-- Acme: Cannot create a table.") },
    });
    expect(refused.createTable.kind === "refused" && refused.createTable.createTableRefusal('"t"')).toBe(
      "-- Acme: Cannot create a table.",
    );
    expect(frozenThrough(row)).toBe(true);
  });

  test("a declined drop of a constrained column writes its line, and is null where the engine declares none", () => {
    const id = plantedEngineId();
    const row = writtenComposed(id, {
      ...sharedEntry(),
      dropConstrainedColumn: { decline: '-- Acme: Cannot drop column "{name}", which a constraint covers.' },
    });
    expect(row.dropConstrainedColumn?.(column("c", "removed"))).toBe(
      '-- Acme: Cannot drop column "c", which a constraint covers.',
    );
    // The drop of any other column keeps the function the entry names for it.
    expect(row.dropColumn).toBe(writtenComposed(id, sharedEntry()).dropColumn);
    expect(writtenComposed(id, sharedEntry()).dropConstrainedColumn).toBeNull();
  });

  test("a fill is replaced once with its line breaks made spaces, whatever the name holds", () => {
    const id = plantedEngineId();
    const row = writtenComposed(id, {
      ...sharedEntry(),
      addForeignKey: { decline: "-- Acme: no key on {column}, {column}." },
      modifyColumn: { decline: '-- Acme: Cannot alter "{name}".' },
    });
    for (const [name, written] of [
      ["{name}", "{name}"],
      ["{column}", "{column}"],
      ["$&", "$&"],
      ["$1 $' $`", "$1 $' $`"],
      ["a{b}c}", "a{b}c}"],
      ["a\nb", "a b"],
      ["a\r\nb", "a  b"],
      ["a\u2028b\u2029c", "a b c"],
    ] as const) {
      expect([name, row.modifyColumn(column(name, "modified"), '"x"', '"t"')]).toEqual([
        name,
        [`-- Acme: Cannot alter "${written}".`],
      ]);
      expect([name, row.addForeignKey(foreignKey(name), '"t"')]).toEqual([
        name,
        `-- Acme: no key on ${written}, ${written}.`,
      ]);
    }
  });

  test("the bare drop forms write no IF EXISTS", () => {
    const row = writtenComposed(plantedEngineId(), {
      ...sharedEntry(),
      dropIndex: "dropIndexBare",
      dropForeignKey: "dropForeignKeyBare",
      dropTable: "dropTableBare",
    });
    expect(row.dropIndex(INDEX, '"t"')).toBe('DROP INDEX "s"."i";');
    expect(row.dropForeignKey('"fk_t_c"', '"t"')).toBe('ALTER TABLE "t" DROP CONSTRAINT "fk_t_c";');
    expect(row.dropTable('"t"')).toBe('DROP TABLE "t";');
    // The standard forms beside them keep the extension.
    const standard = writtenComposed(plantedEngineId(), sharedEntry());
    expect(standard.dropIndex(INDEX, '"t"')).toBe('DROP INDEX IF EXISTS "s"."i";');
    expect(standard.dropForeignKey('"fk_t_c"', '"t"')).toBe('ALTER TABLE "t" DROP CONSTRAINT IF EXISTS "fk_t_c";');
    expect(standard.dropTable('"t"')).toBe('DROP TABLE IF EXISTS "t";');
    // A bare form binds at its own slot only.
    expect(() => composeMigrationDdl(plantedEngineId(), { ...sharedEntry(), dropTable: "dropIndexBare" }, {})).toThrow(
      'names the function "dropIndexBare", which Studio holds no function for.',
    );
  });

  test("a name that is neither shared at its slot nor a package function handed there is refused by name", () => {
    const id = plantedEngineId();
    for (const [change, name] of [
      [{ columnDef: "columnDef" }, "columnDef"],
      [{ dropTable: "addColumnStandard" }, "addColumnStandard"],
      [{ dropIndex: "toString" }, "toString"],
      [
        {
          createTable: {
            kind: "written",
            primaryKey: "createTablePrimaryKeyStandard",
            foreignKey: "createTablePrimaryKeyStandard",
          },
        },
        "createTablePrimaryKeyStandard",
      ],
      [{ createTable: { kind: "refused", createTableRefusal: "createTableRefusal" } }, "createTableRefusal"],
    ] as const) {
      expect(() => composeMigrationDdl(id, { ...sharedEntry(), ...change } as MigrationDdlEntry, {})).toThrow(
        `${id} names the function ${JSON.stringify(name)}, which Studio holds no function for.`,
      );
    }
  });

  test("a package's own function at a slot it may name one at binds what Studio's server hands, and is refused by name with none", () => {
    const id = plantedEngineId();
    const name = `acme${crypto.randomUUID().replaceAll("-", "")}`;
    const dropIndex = (index: IndexDdl) => `-- dropped ${index.name}`;
    const entry = { ...sharedEntry(), dropIndex: name };
    expect(writtenComposed(id, entry, { dropIndex }).dropIndex).toBe(dropIndex);
    expect(() => composeMigrationDdl(id, entry, {})).toThrow(
      `${id} names the function ${JSON.stringify(name)}, which Studio holds no function for.`,
    );
    // A shared name binds the shared function, whatever the server hands at that slot.
    expect(writtenComposed(id, sharedEntry(), { dropIndex }).dropIndex).toBe(standardDropIndex);
  });
});
