import { describe, test, expect } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import { declaredKinds, offersTestDataGeneration } from "@/lib/db/object-kinds";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import type { DatabaseType } from "@/lib/types";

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

  test("the offered set is the census modules' offered engines, some but not all of the legacy engines", async () => {
    const offered: DatabaseType[] = [];
    for (const type of TYPES) if (await offeredOn(type)) offered.push(type);
    const expected = TYPES.filter((type) => censusOf(type).testDataOffered);
    expect(offered).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(TYPES.length);
  });
});
