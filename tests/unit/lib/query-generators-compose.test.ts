/**
 * Studio's SQL engine generator forms are composed from an engine's catalog entry (docs/providers/CONTRACT.md, clause
 * M-81): each SQL engine's row from the generator forms its declaration authors, which a bundled engine's entry holds as
 * projected into src/lib/db/engine-catalog/sql-generators.generated.ts, and Studio's SQL generator function table,
 * `SQL_GENERATOR_FUNCTIONS`, which binds each function name the declaration gives. `sqlFormsOf` composes each row once
 * per entry.
 *
 * tests/isolated/query-generator-parity.test.ts holds what every reader answers from the rows; this file holds the
 * composition itself: no row for an engine whose declaration states no forms, a form stated null left out, the count
 * expression as declared, each name bound at its own slot or refused by name, and every row frozen.
 */
import { describe, expect, test } from "bun:test";
import { BUNDLED_SQL_GENERATORS } from "@/lib/db/engine-catalog/sql-generators.generated";
import { slotFunctionTable } from "@/lib/db/function-table";
import type { SqlGeneratorsEntry } from "@/lib/db/engine-catalog/projection";
import {
  composeSqlEngineGenerators,
  SQL_GENERATOR_FUNCTIONS,
  type SqlGeneratorFunctions,
  sqlFormsOf,
} from "@/lib/db/query-generators";
import type { SqlEngineGenerators } from "@/lib/db/query-generators/types";
import type { DatabaseType } from "@/lib/types";
import { generatorEngine } from "../../helpers/generator-engine";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";

const IDS = Object.keys(BUNDLED_SQL_GENERATORS) as BundledEngineId[];

/** The engines whose declaration states generator forms of their own, in id order. */
const STATED = IDS.filter((id) => BUNDLED_SQL_GENERATORS[id] !== null);

/** Engine `id`'s SQL forms, read from its entry in the browser's copy of the bundled catalog. */
const rowOf = (id: DatabaseType): SqlEngineGenerators | undefined => sqlFormsOf(generatorEngine(id));

/** Whether `value` is frozen with every object under it, a function left as it is. */
function frozenThrough(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(frozenThrough);
}

/** The stated entry of `id`, or a thrown error where its declaration states no forms. */
function stated(id: BundledEngineId): NonNullable<SqlGeneratorsEntry> {
  const entry = BUNDLED_SQL_GENERATORS[id];
  if (entry === null) throw new Error(`${id}'s declaration states no SQL generator forms`);
  return entry;
}

/**
 * A crafted entry stating a quote and a count expression, standing in under db2 for the forms no legacy declaration
 * states since MySQL's and Oracle's moves into their provider packages (backlog PP395).
 */
const CRAFTED: NonNullable<SqlGeneratorsEntry> = Object.freeze({
  quote: "generatorQuote",
  table: null,
  select: null,
  selectList: null,
  countExpression: "COUNT(*)",
});

/** Studio's function table with the crafted entry's quote bound under db2. */
const CRAFTED_FUNCTIONS: SqlGeneratorFunctions = {
  ...SQL_GENERATOR_FUNCTIONS,
  quotes: slotFunctionTable<SqlEngineGenerators["quote"]>("generatorQuote", { db2: (name: string) => `"${name}"` }),
};

/** Each slot kind of the table, with the name an entry gives at that slot, or null where it fills none. */
const SLOT_NAMES: Readonly<Record<keyof SqlGeneratorFunctions, (entry: SqlGeneratorsEntry) => string | null>> = {
  quotes: (entry) => entry?.quote ?? null,
  tables: (entry) => entry?.table ?? null,
  selects: (entry) => entry?.select ?? null,
  selectLists: (entry) => entry?.selectList ?? null,
};

/** Each slot kind of the table, with the function a composed row holds at that slot. */
const ROW_FUNCTIONS: Readonly<Record<keyof SqlGeneratorFunctions, (id: DatabaseType) => unknown>> = {
  quotes: (id) => rowOf(id)?.quote,
  tables: (id) => rowOf(id)?.table,
  selects: (id) => rowOf(id)?.select,
  selectLists: (id) => rowOf(id)?.selectList,
};

describe("Studio's SQL engine generator forms, composed from the declarations", () => {
  test("each SQL engine's generator row is its declaration's forms composed with Studio's SQL generator function table", () => {
    expect(IDS.filter((id) => rowOf(id) !== undefined)).toEqual(STATED);
    // No legacy declaration states SQL generator forms since MySQL's and Oracle's moves into their provider packages,
    // so no row is composed here (backlog PP395).
    expect(STATED).toEqual([]);
    for (const id of STATED) {
      const row = rowOf(id);
      expect({ id, row }).toEqual({ id, row: composeSqlEngineGenerators(id, stated(id), SQL_GENERATOR_FUNCTIONS) });
      expect(rowOf(id)).toBe(row as SqlEngineGenerators);
    }
  });

  test("an engine whose declaration states no generator forms has no row", () => {
    const none = IDS.filter((id) => BUNDLED_SQL_GENERATORS[id] === null);
    // The share of bundled engines stating no generator forms held until LibreDB, the last bundled engine, moved into its
    // provider package (#3182): no declaration is committed since, so the floor left with it (backlog PP398).
    expect(none.filter((id) => rowOf(id) !== undefined)).toEqual([]);
  });

  test("a form the declaration states as null is left out, and the count expression is the declared one", () => {
    for (const id of STATED) {
      expect({ id, count: rowOf(id)?.countExpression }).toEqual({
        id,
        count: stated(id).countExpression,
      });
    }
    // A composition of an entry stating every form but its quote null leaves those forms out, and takes its count as
    // stated.
    const bare = composeSqlEngineGenerators("db2", { ...CRAFTED, countExpression: "COUNT_BIG(*)" }, CRAFTED_FUNCTIONS);
    expect(Object.keys(bare)).toEqual(["quote", "countExpression"]);
    expect(bare.countExpression).toBe("COUNT_BIG(*)");
  });

  test("a table and a select form are each bound at their own slot of the function table handed in", () => {
    // No committed declaration states either form, so the test's own table holds one function at each slot.
    const table = (name: string) => `table form of ${name}`;
    const select = (name: string) => `select form of ${name}`;
    const functions: SqlGeneratorFunctions = {
      ...CRAFTED_FUNCTIONS,
      tables: slotFunctionTable("generatorTable", { db2: table }),
      selects: slotFunctionTable("generatorSelect", { db2: select }),
    };
    const row = composeSqlEngineGenerators(
      "db2",
      { ...CRAFTED, table: "generatorTable", select: "generatorSelect" },
      functions,
    );
    expect(Object.keys(row)).toEqual(["quote", "table", "select", "countExpression"]);
    expect(row.table).toBe(table);
    expect(row.select).toBe(select);
    expect(frozenThrough(row)).toBe(true);
    // A name is bound only at its own slot.
    expect(() => composeSqlEngineGenerators("db2", { ...CRAFTED, table: "generatorSelect" }, functions)).toThrow(
      'db2 names the function "generatorSelect", which Studio holds no function for.',
    );
  });

  test("the rows are frozen", () => {
    for (const id of STATED) {
      expect({ id, frozen: frozenThrough(rowOf(id)) }).toEqual({ id, frozen: true });
    }
  });

  test("a function name Studio holds none for is refused by name at its slot, a name it holds only at another slot included", () => {
    expect(() =>
      composeSqlEngineGenerators("db2", { ...CRAFTED, selectList: "generatorQuote" }, CRAFTED_FUNCTIONS),
    ).toThrow('db2 names the function "generatorQuote", which Studio holds no function for.');
    expect(() => composeSqlEngineGenerators("db2", { ...CRAFTED, table: "generatorTable" }, CRAFTED_FUNCTIONS)).toThrow(
      'db2 names the function "generatorTable", which Studio holds no function for.',
    );
    expect(() => composeSqlEngineGenerators("db2", { ...CRAFTED, quote: "toString" }, CRAFTED_FUNCTIONS)).toThrow(
      'db2 names the function "toString", which Studio holds no function for.',
    );
    // An engine whose declaration states no forms holds no function at any slot.
    expect(() =>
      composeSqlEngineGenerators(
        "postgres",
        { quote: "generatorQuote", table: null, select: null, selectList: null, countExpression: "COUNT(*)" },
        SQL_GENERATOR_FUNCTIONS,
      ),
    ).toThrow('postgres names the function "generatorQuote", which Studio holds no function for.');
  });

  test("Studio's SQL generator function table holds exactly the functions the committed declarations name, each at its own slot", () => {
    const tableNames = (table: Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>) =>
      Object.fromEntries(Object.entries(table).map(([id, slots]) => [id, Object.keys(slots ?? {})]));
    expect(Object.keys(SQL_GENERATOR_FUNCTIONS)).toEqual(Object.keys(SLOT_NAMES));
    for (const kind of Object.keys(SLOT_NAMES) as (keyof SqlGeneratorFunctions)[]) {
      const named = Object.fromEntries(
        IDS.flatMap((id) => {
          const name = SLOT_NAMES[kind](BUNDLED_SQL_GENERATORS[id]);
          return name === null ? [] : [[id, [name]]];
        }),
      );
      expect({ kind, names: tableNames(SQL_GENERATOR_FUNCTIONS[kind]) }).toEqual({ kind, names: named });
      // Each row runs, at the slot, the very function the table binds there.
      for (const [id, slots] of Object.entries(SQL_GENERATOR_FUNCTIONS[kind]) as [DatabaseType, object][]) {
        expect({ kind, id, bound: ROW_FUNCTIONS[kind](id) === Object.values(slots)[0] }).toEqual({
          kind,
          id,
          bound: true,
        });
      }
    }
    const bindings = Object.values(SQL_GENERATOR_FUNCTIONS).flatMap((table) => Object.keys(table));
    // No binding: MySQL's and Oracle's generator functions left with their moves into their provider packages (backlog
    // PP395).
    expect(bindings.length).toBe(0);
    expect(frozenThrough(SQL_GENERATOR_FUNCTIONS)).toBe(true);
  });
});
