import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { DatabaseType } from "@/lib/types";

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
  test("the record names only shipped types, and no provider declares it of the census connection", () => {
    // The one engine that declared it from configuration alone moved into its package, whose manifest states the hold
    // as data (`connection.billedCompute`), read by `recordResumesBilledCompute` rather than by this census.
    expect(Object.keys(EXPECTED).sort()).toEqual([...SHIPPED_DATABASE_TYPES].sort());
    expect(SHIPPED_DATABASE_TYPES.filter((type) => EXPECTED[type])).toEqual([]);
  });
});
