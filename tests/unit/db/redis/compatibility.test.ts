/**
 * Redis's wire-compatible relatives: Redis's case moved out of the shared test tests/unit/db/compatibility.test.ts, under
 * its describe path "wire-compatibility registry", with its inputs, assertions and comments kept. The rules over every
 * registry entry (a probed version, a known tier, a compose service) stay in that file. Redis's switch removes
 * tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { compatibleEnginesFor } from "@/lib/db/compatibility";

describe("wire-compatibility registry", () => {
  test("Garnet is a full Redis relative whose own version the product now shows", () => {
    // Probed 2026-08-26 against `ghcr.io/microsoft/garnet:2.1.5` (#424 Phase 0). Every Redis
    // surface answers, so `full` by this registry's own definition - the numbers that are
    // wrong are recorded as caveats, the way Citus's are.
    //
    // Valkey, DragonflyDB and Garnet all publish a version field of their own
    // (`valkey_version`, `dragonfly_version`, `garnet_version` in INFO) beside the Redis
    // compatibility level, re-measured live 2026-09-04, and `labelServerVersion()` reads it -
    // so the overview shows "Garnet 2.1.5 (Redis 7.4.3)", not the compat level alone. KeyDB
    // alone publishes nothing of its own, so no caveat here names a version problem.
    const garnet = compatibleEnginesFor("redis").find((engine) => engine.name === "Garnet");
    expect(garnet).toBeDefined();
    expect(garnet?.tier).toBe("full");
    expect(garnet?.probedVersion).toBe("Garnet 2.1.5 (advertises Redis 7.4.3)");
    const caveats = garnet?.caveats.join(" ") ?? "";
    // The two numbers a reader must not trust, both from INFO fields Garnet does not publish
    // at all: no `used_memory` (so every size reads 0 B) and no keyspace counters (so the
    // cache hit ratio is the `: 100` fallback D14 already records).
    expect(caveats).toContain("used_memory");
    expect(caveats).toContain("cache hit ratio");
    expect(caveats).not.toContain("garnet_version");
  });
});
