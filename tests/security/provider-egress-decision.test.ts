/**
 * Every served engine's open is handed the egress decision core took (FND-2 slice 2b, docs/SECURITY_CONTROLS.md row 0.6), never
 * a caller's.
 *
 * Core reads DB_HTTP_BLOCK_PRIVATE_HOSTS once per process (`src/lib/db/egress-decision.ts`). Every engine is served by
 * a provider package since M18a (#3204), and a package's open receives the decision in its open context
 * (`packageOpenContext`, src/lib/provider-host/open-context.ts): this census builds the open context of every engine of
 * the published server catalog and finds the very decision object the process keeps there, by identity, under either
 * setting of the variable. A provider package's socket dial and the SDK's text transport take the decision in
 * tests/security/package-egress-dial.test.ts; SNMP's name lookup asks the call's egress service, held in its package's
 * libredb-studio-plugins/providers/snmp/tests/unit/egress.test.ts; a provider handed a blocking decision refusing on the fetch path is
 * held by tests/unit/db/http/egress-policy-providers.test.ts.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { egressDecision } from "@/lib/db/egress-decision";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { packageOpenContext } from "@/lib/provider-host/open-context";
import { setEgressFlag } from "../helpers/egress-flag";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../helpers/served-subjects";

const flagBefore = process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS;
afterAll(() => {
  setEgressFlag(flagBefore);
});

/** Every engine of the published server catalog: the engines a distribution serves. */
const SERVED: readonly EngineRecord[] = nonEmptySubjects("the published server catalog's engines", [
  ...publishedServerCatalog().engines.values(),
]);

/** The open context of `engine` for a connection naming only its type. */
function openContextOf(engine: EngineRecord) {
  return packageOpenContext({
    connection: { id: `conn-${engine.id}`, name: engine.id, type: engine.id } as unknown as EngineConnection,
    engine,
    execution: {},
    deadline: Date.now() + 1000,
    signal: new AbortController().signal,
  });
}

describe("control 0.6: a served engine's open is handed the egress decision core took (FND-2 slice 2b)", () => {
  for (const flag of ["true", "false"]) {
    test(`every served engine's open context carries the process's decision by identity, DB_HTTP_BLOCK_PRIVATE_HOSTS=${flag}`, () => {
      setEgressFlag(flag);
      const decision = egressDecision();
      const handedOther = SERVED.filter((engine) => openContextOf(engine).egress !== decision).map(({ id }) => id);
      expect(handedOther).toEqual([]);
      expect(decision.blocksPrivateHosts).toBe(flag === "true");
    });
  }
});
