import { beforeAll, describe, test, expect } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { CreateTableSpec } from "@/lib/db/types";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";

/**
 * Every provider's `createTable` declaration, and every declared grammar against its own invariants (#1822).
 *
 * `createTable` is what puts the Create Table form, the object-tree "Create <kind>" item and the import into a new
 * table in front of an engine, and its value is the grammar the form writes. A provider that declares none offers
 * none of the three, so the set of declaring ids is a product decision each legacy engine's census module states
 * (`createTable`, tests/helpers/engine-census/): the driver-free constant its provider returns, imported from the
 * provider's own module, or null.
 *
 * Nothing here connects: `createDatabaseProvider` is a switch over dynamic imports and a constructor, and
 * `getCapabilities()` is plain data, so the census runs against the census modules' unconnected configurations.
 */

const ALL_TYPES = legacyEngineIds();
const DECLARING_TYPES = ALL_TYPES.filter((type) => censusOf(type).createTable !== null);

/** The grammar `type`'s census module states; only called for a declaring engine. */
function declaredGrammar(type: string): CreateTableSpec {
  const spec = censusOf(type).createTable;
  if (spec === null) throw new Error(`${type}'s census module declares no createTable grammar`);
  return spec;
}

describe("createTable census (#1822)", () => {
  describe("over every type-id", () => {
    let providers: Awaited<ReturnType<typeof createDatabaseProvider>>[] = [];

    // Setup with its own budget: the first build of every type-id imports every provider module, 380 ms here and 2.8 s
    // on one busy core, which the census test below paid inside its 5000 ms default (D377). It sits in this describe
    // so a failed build stops only the test that reads it.
    beforeAll(async () => {
      providers = await Promise.all(ALL_TYPES.map((type) => createDatabaseProvider(censusConnection(type))));
    }, 60_000);

    test("exactly the ids whose census module states a measured grammar declare one", () => {
      const declaring = ALL_TYPES.filter((_, index) => providers[index].getCapabilities().createTable !== undefined);
      expect(declaring.sort()).toEqual([...DECLARING_TYPES].sort());
    });
  });

  test("no legacy engine declares a grammar, so the census reads the side that does not", () => {
    // PostgreSQL's and DuckDB's grammars left with their moves into their provider packages (#3177) (backlog PP398).
    expect(DECLARING_TYPES).toEqual([]);
    expect(ALL_TYPES.length).toBeGreaterThan(0);
  });

  test.each(DECLARING_TYPES)("%s returns its own module's constant, the same object", async (type) => {
    const provider = await createDatabaseProvider(censusConnection(type));
    expect(provider.getCapabilities().createTable).toBe(declaredGrammar(type));
  });
});

describe.each(DECLARING_TYPES.map((type) => [type, declaredGrammar(type)] as const))("the %s grammar", (_, spec) => {
  test("lists at least one type and no type twice", () => {
    expect(spec.types.length).toBeGreaterThan(0);
    expect(new Set(spec.types).size).toBe(spec.types.length);
  });

  test("keyType is one of its types, or the dropdown trigger renders empty", () => {
    expect(spec.types).toContain(spec.keyType);
  });

  test("an auto-increment clause carries PRIMARY KEY and needs the constraints it implies", () => {
    if (spec.autoIncrement === undefined) return;
    expect(spec.autoIncrement.clause).toContain("PRIMARY KEY");
    expect(spec.columnConstraints).toBe(true);
  });

  test("is plain data that survives the JSON trip to the browser", () => {
    expect(JSON.parse(JSON.stringify(spec))).toEqual(spec);
  });
});
