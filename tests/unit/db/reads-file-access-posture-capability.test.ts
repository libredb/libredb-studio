import { describe, expect, test } from "bun:test";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { createDatabaseProvider } from "@/lib/db/factory";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { legacyRegisterTable } from "../../helpers/legacy-register";
import { legacyRows } from "../../helpers/legacy-rows";

const readsFileAccessPosture = legacyRegisterTable("readsFileAccessPosture");

/**
 * The file-access posture of every shipped engine's legacy row in the grant register, Studio's review of
 * `policy.readsFileAccessPosture`, against what each provider declares (the non-admin DuckDB file-access change).
 *
 * The grant is static because its readers decide before any provider exists: `providerCacheKey` carries
 * the deny posture as a key segment so a denied and a full-reach handle of one connection never share
 * an entry, and `findOpenSingleWriterProvider` lends a handle only to a caller of its own posture.
 * Both run while computing the key to find or open a provider, so neither can ask one, and reading
 * `connection.type` at those call sites is forbidden by `CLAUDE.md`. So the failure that matters is
 * the grant and the provider disagreeing: an engine whose provider opens under the posture that the grant
 * leaves out would share one handle across postures, handing a denied caller a full-reach handle.
 * This census builds every shipped provider and holds the two equal.
 *
 * Nothing here connects: `createDatabaseProvider` is a switch over dynamic imports and a constructor,
 * the reading `CENSUS_CONNECTION` documents.
 */
describe("the legacy rows' file-access posture against each provider's own declaration", () => {
  test.each([...SHIPPED_DATABASE_TYPES])("%s: the map answers what its provider declares", async (type) => {
    const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
    expect(legacyRows(readsFileAccessPosture)[type]).toBe(provider.getCapabilities().readsFileAccessPosture === true);
  });

  test.each([...SHIPPED_DATABASE_TYPES])("%s declares the flag as the literal true or not at all", async (type) => {
    // The comparison above reads anything but `true` as not having the posture, so only this can tell
    // a provider that declared the flag some other way from one that left it out.
    const provider = await createDatabaseProvider(legacyRows(CENSUS_CONNECTION)[type]);
    expect([undefined, true]).toContain(provider.getCapabilities().readsFileAccessPosture);
  });

  test("the engines whose census states a file-access posture read it, and no other", () => {
    // No legacy engine's census states a posture since DuckDB, the last that read one, moved into its provider
    // package, whose register row grants the read; each legacy row is then held to read none.
    const stating = legacyEngineIds().filter((id) => censusOf(id).fileAccessPosture !== null);
    expect(stating).toEqual([]);
    for (const id of legacyEngineIds()) {
      expect({ id, reads: legacyRows(readsFileAccessPosture)[id] }).toEqual({ id, reads: stating.includes(id) });
    }
  });
});
