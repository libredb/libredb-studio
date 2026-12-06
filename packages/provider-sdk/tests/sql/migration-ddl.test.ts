/**
 * The vocabulary of Studio's shared migration DDL functions and the fills of a declined change (docs/providers/CONTRACT.md,
 * clause S-19): total over the function slots of `migrationDdl`, which the schema states, each name once per slot in the
 * schema's `functionName` form and none of them a slot's own name; and the fills, by every slot but `columnDef`, each in
 * the form of a caution's slot.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import { MIGRATION_DECLINE_FILLS, SHARED_MIGRATION_DDL_FUNCTIONS } from "@libredb/provider-sdk/sql";

/** A schema member, as far as the walk below reads it. */
interface SchemaMember {
  readonly $ref?: string;
  readonly oneOf?: readonly SchemaMember[];
  readonly properties?: Readonly<Record<string, SchemaMember>>;
  readonly pattern?: string;
}

const SCHEMA = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"), "utf8"),
) as { $defs: Readonly<Record<string, SchemaMember>> };

const FUNCTION_NAME = "#/$defs/functionName";

/** The definition a member refers to, or the member itself. */
function resolved(member: SchemaMember): SchemaMember {
  return member.$ref === undefined ? member : (SCHEMA.$defs[member.$ref.replace("#/$defs/", "")] as SchemaMember);
}

/** Whether `member` names a function: a function name, or a choice one of whose branches is one. */
function namesAFunction(member: SchemaMember): boolean {
  if (member.$ref === FUNCTION_NAME) return true;
  const target = resolved(member);
  return target !== member ? namesAFunction(target) : (member.oneOf ?? []).some(namesAFunction);
}

/** The function slots of `migrationDdl`, a CREATE TABLE member by `createTable` and its name in camel case. */
function functionSlots(): string[] {
  const written = resolved(SCHEMA.$defs.migrationDdlWritten as SchemaMember);
  const top = Object.entries(written.properties ?? {})
    .filter(([, member]) => namesAFunction(member))
    .map(([key]) => key);
  const createTable = (resolved(SCHEMA.$defs.createTable as SchemaMember).oneOf ?? []).flatMap((branch) =>
    Object.entries(resolved(branch).properties ?? {})
      .filter(([, member]) => namesAFunction(member))
      .map(([key]) => (key.startsWith("createTable") ? key : `createTable${key[0]?.toUpperCase()}${key.slice(1)}`)),
  );
  return [...createTable, ...top];
}

describe("the vocabulary of Studio's shared migration DDL functions", () => {
  test("SHARED_MIGRATION_DDL_FUNCTIONS lists every function slot of migrationDdl, each name once in the functionName form and none a slot's own name", () => {
    const slots = functionSlots();
    // Vacuity: the walk reaches both CREATE TABLE forms and the statement slots.
    expect(slots).toContain("createTablePrimaryKey");
    expect(slots).toContain("createTableRefusal");
    expect(slots).toContain("modifyColumn");
    expect(slots.length).toBe(12);
    expect(Object.keys(SHARED_MIGRATION_DDL_FUNCTIONS).sort()).toEqual([...slots].sort());

    const form = new RegExp(SCHEMA.$defs.functionName?.pattern ?? "");
    const lists = Object.values(SHARED_MIGRATION_DDL_FUNCTIONS) as readonly (readonly string[])[];
    expect(Object.isFrozen(SHARED_MIGRATION_DDL_FUNCTIONS)).toBe(true);
    for (const names of lists) {
      expect(Object.isFrozen(names)).toBe(true);
      expect(names.filter((name) => !form.test(name))).toEqual([]);
      expect(names.filter((name) => slots.includes(name))).toEqual([]);
    }
    const every = lists.flat();
    expect(new Set(every).size).toBe(every.length);
    expect(SHARED_MIGRATION_DDL_FUNCTIONS).toEqual({
      createTablePrimaryKey: ["createTablePrimaryKeyStandard"],
      createTableForeignKey: ["createTableForeignKeyInside", "createTableForeignKeyStandard"],
      createTableRefusal: [],
      columnDef: ["columnDefStandard"],
      createIndex: ["createIndexStandard"],
      dropIndex: ["dropIndexStandard", "dropIndexBare"],
      addForeignKey: ["addForeignKeyStandard"],
      dropForeignKey: ["dropForeignKeyStandard", "dropForeignKeyBare"],
      addColumn: ["addColumnStandard"],
      dropColumn: ["dropColumnStandard"],
      modifyColumn: ["modifyColumnStandard"],
      dropTable: ["dropTableStandard", "dropTableBare"],
    });
    // No inherited member of a list or of the record is a name.
    expect(lists.some((names) => names.includes("toString"))).toBe(false);
    expect(Object.hasOwn(SHARED_MIGRATION_DDL_FUNCTIONS, "toString")).toBe(false);
  });

  test("MIGRATION_DECLINE_FILLS lists every slot of migrationDdl but columnDef, and each fill once in the slot form", () => {
    const slots = functionSlots().filter((slot) => slot !== "columnDef");
    expect(Object.keys(MIGRATION_DECLINE_FILLS).sort()).toEqual([...slots].sort());
    expect(Object.isFrozen(MIGRATION_DECLINE_FILLS)).toBe(true);
    const fill = /^[a-z][a-z0-9]{0,31}$/;
    for (const fills of Object.values(MIGRATION_DECLINE_FILLS) as readonly (readonly string[])[]) {
      expect(Object.isFrozen(fills)).toBe(true);
      expect(new Set(fills).size).toBe(fills.length);
      expect(fills.filter((name) => !fill.test(name))).toEqual([]);
    }
    expect(MIGRATION_DECLINE_FILLS).toEqual({
      createTablePrimaryKey: [],
      createTableForeignKey: [],
      createTableRefusal: ["table"],
      createIndex: [],
      dropIndex: [],
      addForeignKey: ["column"],
      dropForeignKey: [],
      addColumn: [],
      dropColumn: ["name"],
      modifyColumn: ["name"],
      dropTable: [],
    });
    expect(Object.hasOwn(MIGRATION_DECLINE_FILLS, "toString")).toBe(false);
  });

  test("the package root exports the vocabulary and the fills", () => {
    expect(packageRoot.SHARED_MIGRATION_DDL_FUNCTIONS).toBe(SHARED_MIGRATION_DDL_FUNCTIONS);
    expect(packageRoot.MIGRATION_DECLINE_FILLS).toBe(MIGRATION_DECLINE_FILLS);
  });
});
