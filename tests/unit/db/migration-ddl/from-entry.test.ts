/**
 * The schema diff reads an engine's migration DDL from its catalog entry, never its type (docs/providers/CONTRACT.md,
 * clause S-19): `migrationDdlOf` composes the entry's migration DDL once per entry from Studio's migration DDL function
 * table under the engine's id, so a bundled engine's row is its row of Studio's migration DDL, and a package engine
 * naming Studio's shared functions and declined changes composes with no package code. A name Studio holds no function
 * for under the engine's id is refused by name, and an entry stating none has none.
 *
 * Every engine is read from a browser's copy of a catalog (tests/helpers/generator-engine.ts and
 * tests/helpers/planted-client-catalog.ts), the bundled one or one serving planted package engines whose ids are
 * generated at run time.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import type { MigrationDdlEntry } from "@/lib/db/engine-catalog/projection";
import { MIGRATION_DDL, migrationDdlOf } from "@/lib/db/migration-ddl";
import { insideCreateTableForeignKey, standardColumnDef } from "@/lib/db/migration-ddl/shared";
import type { MigrationDdlSpec } from "@/lib/db/migration-ddl/types";
import { bundledGeneratorCatalog, plantedEngineId } from "../../../helpers/generator-engine";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";

/** Every function `value` holds, with its path, in member order. */
function functionsOf(value: unknown, at = "row"): [string, unknown][] {
  if (typeof value === "function") return [[at, value]];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([member, inner]) => functionsOf(inner, `${at}.${member}`));
}

/** `actual` equals `expected`, and each function it holds is the same function at the same path. */
function expectSameRow(actual: MigrationDdlSpec | null, expected: MigrationDdlSpec, id: string): void {
  expect([id, actual]).toEqual([id, expected]);
  const want = functionsOf(expected);
  const got = functionsOf(actual);
  expect([id, got.map(([at]) => at)]).toEqual([id, want.map(([at]) => at)]);
  for (const [index, [at, fn]] of want.entries()) expect([id, at, got[index][1] === fn]).toEqual([id, at, true]);
}

/** `engine` with its entry's migration DDL replaced by `migrationDdl`, a new entry object as a later catalog serves. */
function withMigrationDdl(engine: ClientEngine, migrationDdl: MigrationDdlEntry | null): ClientEngine {
  return { ...engine, client: { ...engine.client, migrationDdl } };
}

/** The engine `engines` serves under `id`. */
function servedOf(engines: readonly ClientEngine[], id: string): ClientEngine {
  const engine = engines.find((candidate) => candidate.id === id);
  if (engine === undefined) throw new Error(`the catalog serves no ${id}`);
  return engine;
}

/** The served entry's written migration DDL. */
function writtenOf(engine: ClientEngine): Extract<MigrationDdlEntry, { readonly tableDdl: "written" }> {
  const ddl = engine.client.migrationDdl;
  if (ddl?.tableDdl !== "written") throw new Error(`${engine.id} states no written migration DDL`);
  return ddl;
}

describe("an engine's migration DDL from its catalog entry", () => {
  test("every bundled engine's migration DDL from its entry is its row of Studio's migration DDL", () => {
    const { engines } = bundledGeneratorCatalog();
    expect(engines.map(({ id }) => id).sort()).toEqual(Object.keys(MIGRATION_DDL).sort());
    for (const engine of engines) {
      expectSameRow(migrationDdlOf(engine), MIGRATION_DDL[engine.id as BundledEngineId], engine.id);
    }
    // Vacuity: the census reads a written CREATE TABLE and a refused form. No bundled row refuses its CREATE TABLE since
    // Apache Cassandra's move into its provider package.
    const rows = engines.map((engine) => migrationDdlOf(engine));
    expect(rows.some((row) => row?.tableDdl === "refused")).toBe(true);
    expect(rows.some((row) => row?.tableDdl === "written" && row.createTable.kind === "refused")).toBe(false);
    expect(rows.some((row) => row?.tableDdl === "written" && row.createTable.kind === "written")).toBe(true);
  });

  test("a package engine's migration DDL in shared names and declined changes is composed from its entry", () => {
    const id = plantedEngineId();
    const line = `-- Acme: Cannot alter column "{name}". ${randomUUID()}`;
    const { client } = plantedClientCatalog([id], [], {
      [id]: (engine) => {
        const ddl = (engine as Record<string, Record<string, unknown>>).migrationDdl;
        ddl.createTable = {
          kind: "written",
          primaryKey: "createTablePrimaryKeyStandard",
          foreignKey: "createTableForeignKeyInside",
        };
        ddl.modifyColumn = { decline: line };
      },
    });
    const row = migrationDdlOf(servedOf(client.engines, id));
    if (row?.tableDdl !== "written") throw new Error(`${id}'s row writes no table DDL`);
    expect(row.createTable.kind === "written" && row.createTable.foreignKey).toBe(insideCreateTableForeignKey);
    expect(row.columnDef).toBe(standardColumnDef);
    expect(row.modifyColumn({ columnName: "c\nd", action: "modified", changes: [] }, '"c d"', '"t"')).toEqual([
      line.replace("{name}", "c d"),
    ]);
  });

  test("an entry stating no migration DDL has none", () => {
    const id = plantedEngineId();
    const { client } = plantedClientCatalog([id], [], {
      [id]: (engine) => {
        (engine as Record<string, unknown>).migrationDdl = null;
      },
    });
    const engine = servedOf(client.engines, id);
    expect(engine.client.migrationDdl).toBeNull();
    expect(migrationDdlOf(engine)).toBeNull();
  });

  test("a row is composed once per entry, and a later catalog's entry is read anew", () => {
    const id = plantedEngineId();
    const { client } = plantedClientCatalog([id]);
    const engine = servedOf(client.engines, id);
    const first = migrationDdlOf(engine);
    expect(migrationDdlOf(engine)).toBe(first);
    expect(migrationDdlOf({ ...engine })).toBe(first);
    const cloned = migrationDdlOf(withMigrationDdl(engine, structuredClone(writtenOf(engine))));
    expect(cloned).not.toBe(first);
    expect(cloned).toEqual(first);
    const declined = migrationDdlOf(
      withMigrationDdl(engine, { ...structuredClone(writtenOf(engine)), dropTable: { decline: "-- Acme: no." } }),
    );
    expect(declined?.tableDdl === "written" && declined.dropTable('"t"')).toBe("-- Acme: no.");
  });

  test("an entry naming a function Studio does not hold is refused by name", () => {
    const id = plantedEngineId();
    const { client } = plantedClientCatalog([id]);
    const engine = servedOf(client.engines, id);
    const unknownName = `acme${randomUUID().replaceAll("-", "")}`;
    const unknown = withMigrationDdl(engine, { ...structuredClone(writtenOf(engine)), dropIndex: unknownName });
    expect(() => migrationDdlOf(unknown)).toThrow(
      `${id} names the function ${JSON.stringify(unknownName)}, which Studio holds no function for.`,
    );
    const ownNamed = withMigrationDdl(engine, { ...structuredClone(writtenOf(engine)), columnDef: "columnDef" });
    expect(() => migrationDdlOf(ownNamed)).toThrow(
      `${id} names the function "columnDef", which Studio holds no function for.`,
    );
  });
});
