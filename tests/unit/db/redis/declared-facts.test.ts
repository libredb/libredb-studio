/**
 * Facts Redis's declaration states, read through the tables core projects from it: the Redis half of a case split out
 * of the shared test tests/components/monitoring/StorageTab.test.tsx ("still says why the overview failed where the
 * engine offers storage but not table statistics"), whose render used Redis's monitoring offer as its example of
 * storage offered without table statistics. The two identity assertions on Redis's offer are kept here under a title
 * naming Redis; the rule over every engine stays in that file, on an offer of that pair built from PostgreSQL's row.
 * Redis's switch removes tests/unit/db/redis/ whole and names this title in its case table.
 */
import { describe, expect, test } from "bun:test";
import { ENGINE_FACETS } from "@/lib/db/engine-facets";

describe("StorageTab draws only the panels the engine offers (FND-4)", () => {
  test("Redis's monitoring offers storage and not table statistics", () => {
    const redis = ENGINE_FACETS.redis.monitoring;
    expect(redis.storage).toBe("offered");
    expect(redis.tables).toBe("not-offered");
  });
});
