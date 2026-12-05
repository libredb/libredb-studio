import { describe, test, expect } from "bun:test";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { createDatabaseProvider } from "@/lib/db/factory";
import { declaredKinds, offersTestDataGeneration } from "@/lib/db/object-kinds";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import type { DatabaseType } from "@/lib/types";
import { type EditableEngine, withWritingForms } from "../../helpers/package-catalog";
import { PLANTED_TREE_MODEL } from "../../helpers/package-engine-capabilities";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";

/**
 * Where Generate Test Data is offered, read from every provider's own declaration (#1468).
 *
 * Before `supportsTestDataGeneration` existed, both row menus offered the generator where the
 * row's kind accepts row writes AND the engine declared `supportsInlineRowEdit`, the results
 * grid's `UPDATE ... SET` flag. That set was measured 2026-10-06 by enumerating every
 * provider's `getCapabilities()`: the eight SQL engines whose table kind takes row writes and
 * whose grid edits rows. The flag kept exactly that set and added MongoDB, whose collection
 * takes the generator's `insertMany` although its grid has no `UPDATE` to emit.
 *
 * Each legacy engine's expectation is `testDataOffered` in its census module (tests/helpers/engine-census/), and every
 * legacy engine has exactly one (tests/unit/engine-census-modules.test.ts), so a new bundled engine without one fails
 * by name rather than silently gaining or losing the menu item.
 */
const TYPES = [...legacyEngineIds()];

/** Whether ANY kind the provider declares is offered the generator by the menus' own predicate. */
async function offeredOn(type: DatabaseType): Promise<boolean> {
  const capabilities = (await createDatabaseProvider(censusConnection(type))).getCapabilities();
  return declaredKinds(capabilities).some((kind) => offersTestDataGeneration(capabilities, kind.id));
}

describe("supportsTestDataGeneration (#1468)", () => {
  test.each(TYPES)("%s resolves the flag to a boolean", async (type) => {
    const provider = await createDatabaseProvider(censusConnection(type));
    // `typeof` because the menus gate on `=== true`, so an absent flag and a declared `false`
    // render the same and only this assertion tells them apart.
    expect(typeof provider.getCapabilities().supportsTestDataGeneration).toBe("boolean");
  });

  test.each(TYPES)("%s is offered Generate Test Data exactly where the census says", async (type) => {
    expect(await offeredOn(type)).toBe(censusOf(type).testDataOffered);
  });

  test("the offered set is the census modules' offered engines, none of the legacy engines", async () => {
    const offered: DatabaseType[] = [];
    for (const type of TYPES) if (await offeredOn(type)) offered.push(type);
    const expected = TYPES.filter((type) => censusOf(type).testDataOffered);
    expect(offered).toEqual(expected);
    // PostgreSQL's and DuckDB's offers left with their moves into their provider packages (#3177); the package case
    // below reads the offered side (backlog PP398).
    expect(expected).toEqual([]);
    expect(TYPES.length).toBeGreaterThan(0);
  });

  test("a package engine is offered Generate Test Data exactly where its declaration offers it and a kind of its model accepts row writes, and never where it states no SQL writing", () => {
    /** The planted engine declaring `PLANTED_TREE_MODEL`, whose `item` kind accepts row writes, and `edit`. */
    const offeredOnItem = (
      edit: (engine: EditableEngine) => void,
      model: ObjectModel = PLANTED_TREE_MODEL,
      reviewed = true,
    ) => {
      const { capabilities } = plantedSqlEngine({
        reviewed,
        edit: (engine) => {
          (engine as Record<string, unknown>).objects = structuredClone(model);
          edit(engine);
        },
      });
      return offersTestDataGeneration(capabilities, "item");
    };
    const forms = (testData: "offered" | "not-offered") =>
      withWritingForms({ createTable: null, inlineRowEdit: "not-offered", testData });

    expect(offeredOnItem(forms("offered"))).toBe(true);
    expect(offeredOnItem(forms("not-offered"))).toBe(false);
    expect(offeredOnItem(() => undefined)).toBe(false);
    // A kind that takes no row writes is offered nothing, whatever the declaration offers.
    const readOnly: ObjectModel = {
      ...PLANTED_TREE_MODEL,
      objectKinds: PLANTED_TREE_MODEL.objectKinds.map((kind) => ({ ...kind, acceptsRowWrites: false })),
    };
    expect(offeredOnItem(forms("offered"), readOnly)).toBe(false);
    // An engine stating no SQL writing has no place to offer it, so its kinds are offered nothing.
    expect(
      offeredOnItem(
        (engine) => {
          const members = engine as Record<string, unknown>;
          members.sqlText = null;
          members.sqlWriting = null;
          members.migrationDdl = null;
        },
        PLANTED_TREE_MODEL,
        false,
      ),
    ).toBe(false);
  });
});
