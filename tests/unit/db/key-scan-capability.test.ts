import { describe, expect, test } from "bun:test";
import { createDatabaseProvider } from "@/lib/db/factory";
import { censusConnection } from "../../helpers/census-connection";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";

/**
 * The key-space walk (`keyScan` in `ProviderCapabilities`) against each legacy provider's own declaration.
 *
 * A key-space walk is declared by the providers whose keyspace is unbounded, and an engine whose namespace is a bounded
 * tree or a table list declares none. Which engines those are is an argument about each keyspace, so the census key
 * `keyScan` of each legacy engine's census module (tests/helpers/engine-census/) names it, and this file builds every
 * legacy provider through the real factory and compares the providers that declare a walk with the engines whose
 * census says so, by name. Nothing here connects: building reads `censusConnection`'s unconnected configuration.
 */
describe("the key-space walk is declared by the providers with an unbounded keyspace", () => {
  test("the providers that declare a key-space walk are exactly the engines whose census says so", async () => {
    const declaring: string[] = [];
    for (const type of legacyEngineIds()) {
      const provider = await createDatabaseProvider(censusConnection(type));
      if (provider.getCapabilities().keyScan !== undefined) declaring.push(type);
    }
    // Named rather than counted: a count alone would hold while one engine replaced another.
    const expected = legacyEngineIds().filter((type) => censusOf(type).keyScan);
    // None since the last key-space engine moved into its provider package; the equality refuses a legacy provider that
    // declares a walk its census does not name.
    expect(declaring.sort()).toEqual([...expected].sort());
  });
});
