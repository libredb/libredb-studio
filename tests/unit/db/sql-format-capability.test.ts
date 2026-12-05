import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";

/**
 * `supportsSqlFormat` across every shipped provider.
 *
 * The opt-out withholds the editor's Format action from an engine whose valid text the shared SQL formatter rewrites.
 * Apache Spark declared it until its provider moved into a package; declared by a legacy provider now it would take
 * Format from an engine where it works. So the declaring set is held empty, read from the census connection.
 */
describe("supportsSqlFormat across the shipped providers", () => {
  test("no legacy provider declares it", async () => {
    const declarers: string[] = [];
    for (const type of SHIPPED_DATABASE_TYPES) {
      const capabilities = (await createDatabaseProvider(CENSUS_CONNECTION[type])).getCapabilities();
      if (capabilities.supportsSqlFormat !== undefined) declarers.push(type);
    }
    expect(declarers).toEqual([]);
  });
});
