import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { readsSqlText } from "@/lib/sql/grammar";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "../../../helpers/census-connection";

/**
 * The explain gates count statements only in SQL text (Firestore spec 3.2), so an engine whose text is not SQL and that
 * declares an explain format would be one whose provider enforces one statement itself. That set is pinned, from each
 * provider's own unconnected capabilities, so such an engine is a reviewed change. It is empty since Firestore moved into
 * its provider package, whose plans Studio withholds as it withholds every package plan of text it reads as not SQL
 * (`packagePlanOffer` in src/lib/db/server-catalog-compose.ts).
 */
describe("the non-SQL engines that declare an explain format", () => {
  test("are none", async () => {
    const population = SHIPPED_DATABASE_TYPES.filter((type) => !readsSqlText(type));
    // The population is empty since MongoDB's move took the last legacy engine whose text is not SQL, so this certifies nothing until one returns.
    const providers = await Promise.all(population.map((type) => createDatabaseProvider(CENSUS_CONNECTION[type])));
    const declaring: DatabaseType[] = population.filter(
      (_type, index) => providers[index].getCapabilities().explainFormat !== undefined,
    );
    expect(declaring).toEqual([]);
  });
});
