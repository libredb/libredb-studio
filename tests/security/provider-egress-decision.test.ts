/**
 * Every guarded provider the factory built with a context was handed the egress decision core took (FND-2 slice 2b,
 * docs/SECURITY.md row 0.6), never a caller's.
 *
 * Core reads DB_HTTP_BLOCK_PRIVATE_HOSTS once per process (`src/lib/db/egress-decision.ts`). This census built each
 * legacy engine whose guard calls took the decision through the provider factory's `createDatabaseProvider` and found
 * the very decision object the process keeps inside the provider, by identity; the factory's build went in M18a
 * (#3204), so what is left is the statement that no legacy engine is left to guard. A provider package's socket dial
 * and the SDK's text transport take the decision in tests/security/package-egress-dial.test.ts; SNMP's name lookup asks
 * the call's egress service, held in its package's packages/provider-snmp/tests/unit/egress.test.ts; a provider handed
 * a blocking decision refusing on the fetch path is held by tests/unit/db/http/egress-policy-providers.test.ts.
 */
import { describe, expect, test } from "bun:test";
import type { DatabaseType } from "@/lib/types";
import { censusOf } from "../helpers/engine-census";
import { legacyEngineIds } from "../helpers/shipped-engines";

/**
 * The engines whose guard calls took the decision as an argument since slices 2b-1, 2b-2, 2b-3a, 2b-3b and 2b-4: each
 * legacy engine whose census module states `egressGuarded` (tests/helpers/engine-census/).
 */
const GUARDED_ENGINES: readonly DatabaseType[] = legacyEngineIds().filter((type) => censusOf(type).egressGuarded);

describe("a guarded provider is built with the egress decision core took (FND-2 slice 2b)", () => {
  test("no legacy engine is left to guard", () => {
    // No legacy engine is guarded since Snowflake, the last that built its origins by name, moved (backlog PP392), and
    // none is left since LibreDB moved into its provider package (#3182). A package's dial takes the decision in
    // tests/security/package-egress-dial.test.ts.
    expect(legacyEngineIds()).toEqual([]);
    expect(GUARDED_ENGINES).toEqual([]);
  });
});
