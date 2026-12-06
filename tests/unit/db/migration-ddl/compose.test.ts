/**
 * Studio's migration DDL is composed when its module loads (docs/providers/CONTRACT.md, clause M-80): each engine's row
 * from the migration DDL its declaration authors, projected into src/lib/db/engine-catalog/migration-ddl.generated.ts,
 * and Studio's migration DDL function table, `MIGRATION_DDL_FUNCTIONS`, which binds each function name the declaration
 * gives.
 *
 * The golden files hold what the schema diff writes from the rows; this file holds the composition itself: a refused
 * form as its line, no wrapper and its reasons, naming no function; a written form with its wrapper, its CREATE TABLE
 * form and its nine writers, each bound at its own slot or refused by name; and every row and record frozen. A package
 * engine's form, under an id generated at run time, binds Studio's shared functions by their vocabulary names and
 * writes each declined change's line (docs/providers/CONTRACT.md, clause S-19).
 */
import { describe, expect, test } from "bun:test";
import { SHARED_MIGRATION_DDL_FUNCTIONS } from "@libredb/provider-sdk/sql";
import { BUNDLED_MIGRATION_DDL } from "@/lib/db/engine-catalog/migration-ddl.generated";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import {
  composeMigrationDdl,
  MIGRATION_DDL,
  MIGRATION_DDL_FUNCTIONS,
  type MigrationDdlFunctions,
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
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { plantedEngineId } from "../../../helpers/generator-engine";
import { shippedEngines } from "../../../helpers/shipped-engines";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import { legacyRows } from "../../../helpers/legacy-rows";

const IDS = Object.keys(BUNDLED_MIGRATION_DDL) as BundledEngineId[];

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
    transactionWrapper: null,
    reasons: ["The planted engine writes no DDL."],
  },
};

/** Whether `value` is frozen with every object under it, a function left as it is. */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

/** The entry's written form, or null where it refuses table DDL. */
const written = (entry: MigrationDdlEntry) => (entry.tableDdl === "written" ? entry : null);

/** An engine's own slot kinds of the table, every member but the shared functions. */
type OwnKind = Exclude<keyof MigrationDdlFunctions, "shared">;

/**
 * The name a committed declaration gives at a slot: each names a function there, never a declined change or the data
 * of a column statement.
 */
function nameAt(value: string | object | undefined): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error(`a committed declaration states no name: ${JSON.stringify(value)}`);
  return value;
}

/** Each slot kind of the table, with the name an entry gives at that slot, or null where it fills none. */
const SLOT_NAMES: Readonly<Record<OwnKind, (entry: MigrationDdlEntry) => string | null>> = {
  createTablePrimaryKeys: (entry) => {
    const createTable = written(entry)?.createTable;
    return createTable?.kind === "written" ? nameAt(createTable.primaryKey) : null;
  },
  createTableForeignKeys: (entry) => {
    const createTable = written(entry)?.createTable;
    return createTable?.kind === "written" ? nameAt(createTable.foreignKey) : null;
  },
  createTableRefusals: (entry) => {
    const createTable = written(entry)?.createTable;
    return createTable?.kind === "refused" ? nameAt(createTable.createTableRefusal) : null;
  },
  columnDefs: (entry) => nameAt(written(entry)?.columnDef),
  createIndexes: (entry) => nameAt(written(entry)?.createIndex),
  dropIndexes: (entry) => nameAt(written(entry)?.dropIndex),
  addForeignKeys: (entry) => nameAt(written(entry)?.addForeignKey),
  dropForeignKeys: (entry) => nameAt(written(entry)?.dropForeignKey),
  addColumns: (entry) => nameAt(written(entry)?.addColumn),
  dropColumns: (entry) => nameAt(written(entry)?.dropColumn),
  modifyColumns: (entry) => nameAt(written(entry)?.modifyColumn),
  dropTables: (entry) => nameAt(written(entry)?.dropTable),
};

/** Each slot kind of the table, with the function a composed row holds at that slot. */
const ROW_FUNCTIONS: Readonly<Record<OwnKind, (id: BundledEngineId) => unknown>> = {
  createTablePrimaryKeys: (id) => {
    const row = legacyRows(MIGRATION_DDL)[id];
    return row.tableDdl === "written" && row.createTable.kind === "written" ? row.createTable.primaryKey : undefined;
  },
  createTableForeignKeys: (id) => {
    const row = legacyRows(MIGRATION_DDL)[id];
    return row.tableDdl === "written" && row.createTable.kind === "written" ? row.createTable.foreignKey : undefined;
  },
  createTableRefusals: (id) => {
    const row = legacyRows(MIGRATION_DDL)[id];
    return row.tableDdl === "written" && row.createTable.kind === "refused"
      ? row.createTable.createTableRefusal
      : undefined;
  },
  columnDefs: (id) => writtenRow(id)?.columnDef,
  createIndexes: (id) => writtenRow(id)?.createIndex,
  dropIndexes: (id) => writtenRow(id)?.dropIndex,
  addForeignKeys: (id) => writtenRow(id)?.addForeignKey,
  dropForeignKeys: (id) => writtenRow(id)?.dropForeignKey,
  addColumns: (id) => writtenRow(id)?.addColumn,
  dropColumns: (id) => writtenRow(id)?.dropColumn,
  modifyColumns: (id) => writtenRow(id)?.modifyColumn,
  dropTables: (id) => writtenRow(id)?.dropTable,
};

function writtenRow(id: BundledEngineId) {
  const row = legacyRows(MIGRATION_DDL)[id];
  return row.tableDdl === "written" ? row : undefined;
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

/** PostgreSQL's row, composed from {@link POSTGRES_ENTRY} with Studio's migration DDL function table. */
const POSTGRES_ROW = composeMigrationDdl("postgres", POSTGRES_ENTRY, MIGRATION_DDL_FUNCTIONS);

describe("Studio's migration DDL, composed from the declarations", () => {
  test("each row is its declaration's migration DDL composed with Studio's migration DDL function table", () => {
    expect(Object.keys(MIGRATION_DDL)).toEqual(IDS);
    for (const id of IDS) {
      const entry = legacyRows(BUNDLED_MIGRATION_DDL)[id];
      const row = legacyRows(MIGRATION_DDL)[id];
      expect({ id, row }).toEqual({ id, row: composeMigrationDdl(id, entry, MIGRATION_DDL_FUNCTIONS) });
      expect(row.tableDdl).toBe(entry.tableDdl);
      expect(row.reasons).toEqual(entry.reasons);
      expect(row.transactionWrapper).toEqual(entry.transactionWrapper);
      if (row.tableDdl === "written" && entry.tableDdl === "written") {
        expect(row.createTable.kind).toBe(entry.createTable.kind);
      }
    }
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
      "modifyColumn",
      "dropTable",
      "reasons",
    ]);
    expect(POSTGRES_ROW.transactionWrapper).toEqual({ begin: "BEGIN;", commit: "COMMIT;" });
  });

  test("a refused declaration composes to its refusal line, no wrapper and its reasons, naming no function", () => {
    const { id, entry } = REFUSED;
    // A refused entry composes with no function table at all: it names no function.
    const empty = {
      ...Object.fromEntries(Object.keys(MIGRATION_DDL_FUNCTIONS).map((kind) => [kind, {}])),
      shared: Object.fromEntries(Object.keys(MIGRATION_DDL_FUNCTIONS.shared).map((slot) => [slot, {}])),
    } as unknown as MigrationDdlFunctions;
    const composed = composeMigrationDdl(id, entry, empty);
    expect(composed).toEqual({
      tableDdl: "refused",
      refusal: entry.refusal,
      transactionWrapper: null,
      reasons: [...entry.reasons],
    });
    expect(Object.keys(composed)).toEqual(["tableDdl", "refusal", "transactionWrapper", "reasons"]);
    // A written entry does not, even one naming only shared functions by their vocabulary names.
    expect(() => composeMigrationDdl("postgres", POSTGRES_ENTRY, empty)).toThrow(
      'postgres names the function "createTablePrimaryKeyStandard", which Studio holds no function for.',
    );
  });

  test("a written declaration's CREATE TABLE is written with its key writers or refused with its line writer", () => {
    // No bundled declaration refuses its CREATE TABLE, so a written entry stating the refused form with a declined line.
    const refused = composeMigrationDdl(
      "postgres",
      {
        ...POSTGRES_ENTRY,
        createTable: { kind: "refused", createTableRefusal: { decline: "-- No table." } },
      },
      MIGRATION_DDL_FUNCTIONS,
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
    expect(Object.isFrozen(MIGRATION_DDL)).toBe(true);
    for (const id of IDS) {
      expect({ id, frozen: frozenThrough(legacyRows(MIGRATION_DDL)[id]) }).toEqual({ id, frozen: true });
    }
    // A composition answers a copy: the reasons and the wrapper are its own, not the entry's.
    const entry = POSTGRES_ENTRY;
    const composed = composeMigrationDdl("postgres", entry, MIGRATION_DDL_FUNCTIONS);
    expect(composed.reasons).not.toBe(entry.reasons);
    expect(composed.tableDdl === "written" && composed.transactionWrapper).not.toBe(entry.transactionWrapper);
    expect(frozenThrough(composed)).toBe(true);
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    const postgres = POSTGRES_ENTRY;
    expect(() =>
      composeMigrationDdl("postgres", { ...postgres, dropIndex: "createIndex" }, MIGRATION_DDL_FUNCTIONS),
    ).toThrow('postgres names the function "createIndex", which Studio holds no function for.');
    expect(() =>
      composeMigrationDdl("postgres", { ...postgres, columnDef: "dropTable" }, MIGRATION_DDL_FUNCTIONS),
    ).toThrow('postgres names the function "dropTable", which Studio holds no function for.');
    expect(() =>
      composeMigrationDdl("postgres", { ...postgres, dropTable: "toString" }, MIGRATION_DDL_FUNCTIONS),
    ).toThrow('postgres names the function "toString", which Studio holds no function for.');
    // A CREATE TABLE form an engine does not hold: postgres writes its CREATE TABLE, so it holds no refusal writer.
    expect(() =>
      composeMigrationDdl(
        "postgres",
        { ...postgres, createTable: { kind: "refused", createTableRefusal: "createTableRefusal" } },
        MIGRATION_DDL_FUNCTIONS,
      ),
    ).toThrow('postgres names the function "createTableRefusal", which Studio holds no function for.');
    expect(() =>
      composeMigrationDdl(
        "postgres",
        {
          ...postgres,
          createTable: { kind: "written", primaryKey: "createTablePrimaryKey", foreignKey: "createTableForeignKey" },
        },
        MIGRATION_DDL_FUNCTIONS,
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
      reasons: REFUSED.entry.reasons,
    } as const;
    expect(() => composeMigrationDdl(REFUSED.id, ownForeignKey, MIGRATION_DDL_FUNCTIONS)).toThrow(
      `${REFUSED.id} names the function "createTableForeignKey", which Studio holds no function for.`,
    );
  });

  test("Studio's migration DDL function table holds exactly the functions the committed declarations name, each at its own slot", () => {
    const tableNames = (table: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>) =>
      Object.fromEntries(Object.entries(table).map(([id, slots]) => [id, Object.keys(slots ?? {})]));
    expect(Object.keys(MIGRATION_DDL_FUNCTIONS)).toEqual(["shared", ...Object.keys(SLOT_NAMES)]);
    // A declaration names a shared function by its vocabulary name, which binds in `shared`, and its own by the slot's.
    const vocabulary = new Set<string>(Object.values(SHARED_MIGRATION_DDL_FUNCTIONS).flat());
    for (const kind of Object.keys(SLOT_NAMES) as OwnKind[]) {
      const named = Object.fromEntries(
        IDS.flatMap((id) => {
          const name = SLOT_NAMES[kind](legacyRows(BUNDLED_MIGRATION_DDL)[id]);
          return name === null || vocabulary.has(name) ? [] : [[id, [name]]];
        }),
      );
      expect({ kind, names: tableNames(MIGRATION_DDL_FUNCTIONS[kind]) }).toEqual({ kind, names: named });
      // Each row runs, at the slot, the very function the table binds there.
      for (const [id, slots] of Object.entries(MIGRATION_DDL_FUNCTIONS[kind]) as [BundledEngineId, object][]) {
        expect({ kind, id, bound: ROW_FUNCTIONS[kind](id) === Object.values(slots)[0] }).toEqual({
          kind,
          id,
          bound: true,
        });
      }
    }
    // The bindings are over exactly the legacy engines whose committed declaration names a function of its own.
    const bindings = (Object.keys(SLOT_NAMES) as OwnKind[]).flatMap((kind) =>
      Object.keys(MIGRATION_DDL_FUNCTIONS[kind]),
    );
    const writing = shippedEngines()
      .filter(
        ({ layout, declaration }) =>
          layout === "legacy" &&
          (Object.keys(SLOT_NAMES) as OwnKind[]).some((kind) => {
            const ddl = declaration.migrationDdl;
            const name = ddl === null ? null : SLOT_NAMES[kind](ddl);
            return name !== null && !vocabulary.has(name);
          }),
      )
      .map(({ id }) => id);
    // No legacy declaration names a function of its own since DuckDB's move into its provider package, so the table
    // binds none (backlog PP398).
    expect(writing).toEqual([]);
    expect([...new Set(bindings)].sort()).toEqual(writing.sort());
    // An engine naming only shared functions has no row: its row binds them by their vocabulary names.
    expect(Object.hasOwn(MIGRATION_DDL_FUNCTIONS.dropTables, "postgres")).toBe(false);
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
    reasons: [],
  };
}

/** The written row composed for planted engine `id` from `entry`. */
function writtenComposed(id: string, entry: MigrationDdlEntry) {
  const row = composeMigrationDdl(id, entry, MIGRATION_DDL_FUNCTIONS);
  if (row.tableDdl !== "written") throw new Error(`${id}'s composed row writes no table DDL`);
  return row;
}

describe("a package engine's migration DDL, composed from shared names and declined changes", () => {
  test("a shared function is bound by its vocabulary name, never by an engine", () => {
    // The shared table holds exactly the SDK's vocabulary, slot by slot.
    expect(
      Object.fromEntries(
        Object.entries(MIGRATION_DDL_FUNCTIONS.shared).map(([slot, table]) => [slot, Object.keys(table)]),
      ),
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
    expect(() =>
      composeMigrationDdl(plantedEngineId(), { ...sharedEntry(), dropTable: "dropIndexBare" }, MIGRATION_DDL_FUNCTIONS),
    ).toThrow('names the function "dropIndexBare", which Studio holds no function for.');
  });

  test("a name that is neither shared at its slot nor the engine's own is refused by name", () => {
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
      expect(() =>
        composeMigrationDdl(id, { ...sharedEntry(), ...change } as MigrationDdlEntry, MIGRATION_DDL_FUNCTIONS),
      ).toThrow(`${id} names the function ${JSON.stringify(name)}, which Studio holds no function for.`);
    }
  });
});
