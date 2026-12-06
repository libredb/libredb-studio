import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";

/**
 * `resumesBilledCompute` across every shipped provider.
 *
 * The capability withholds the connection pulse and the admin fleet health check from a connection, and labels the
 * monitoring auto-refresh toggle with the billing sentence. Declared by an engine whose suspended compute a request
 * resumes and bills, it keeps Studio from holding that compute awake; declared anywhere else it would silently drop
 * the health of a connection that costs nothing to check. So the census holds every shipped provider to the record
 * below, read from the census connection:
 *
 * - Every other provider keeps its pulse.
 *
 * Nothing here connects: `createDatabaseProvider` builds each provider over `CENSUS_CONNECTION`'s unconnected
 * configuration, and `getCapabilities()` is a declaration.
 */
const EXPECTED: Readonly<Record<DatabaseType, boolean>> = Object.fromEntries(
  SHIPPED_DATABASE_TYPES.map((type) => [type, false]),
) as Record<DatabaseType, boolean>;

describe("resumesBilledCompute across the shipped providers", () => {
  test.each([...SHIPPED_DATABASE_TYPES])("%s declares it exactly where the record says", async (type) => {
    const provider = await createDatabaseProvider(CENSUS_CONNECTION[type]);
    expect(provider.getCapabilities().resumesBilledCompute === true).toBe(EXPECTED[type]);
    // Only the literal true is declared, so a provider that does not declare it leaves the field absent.
    if (!EXPECTED[type]) expect(provider.getCapabilities().resumesBilledCompute).toBeUndefined();
  });

  test("the record names only shipped types, and no provider declares it of the census connection", () => {
    // The one engine that declared it from configuration alone moved into its package, whose manifest states the hold
    // as data (`connection.billedCompute`), read by `recordResumesBilledCompute` rather than by this census.
    expect(Object.keys(EXPECTED).sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
    expect(SHIPPED_DATABASE_TYPES.filter((type) => EXPECTED[type])).toEqual([]);
  });
});
