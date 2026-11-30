/**
 * The client catalog of a set of engine records: what the browser reads of each served engine and of each engine only
 * refused packages name (`ClientCatalog` in ./client-catalog). Pure, with type imports only, so it loads nothing: the
 * server composes `GET /api/engines` with it from the served records (./served-client-catalog), and the published
 * library composes the catalog it serves with it from the legacy records its bundle carries when the bundle loads
 * (src/workspace/library-catalog.ts) and from its packages' records at build time (scripts/library-providers.ts). Each
 * caller hands it the browser's confirmation gate's held-grammar test (`gateHoldsGrammar` in
 * src/lib/sql/dangerous-query.ts), which would load the grammar table here, and the composer of an engine's agent rail
 * words over the caller's registry of client facets (`agentRailOf` in src/lib/agent/posture.ts), which would load the
 * language facets here.
 */
import type {
  ClientAgentRail,
  ClientCatalog,
  ClientEngine,
  ClientEngineGrants,
  UnavailableEngine,
} from "@/lib/catalog/client-catalog";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * The grants of `record` the browser reads, member by member. The granted exempt forms are served only where the
 * browser's confirmation gate reads them, an engine for which `gateHoldsGrammar` holds; every other engine is served
 * none, since no browser module reads them for it.
 */
function clientGrantsOf(record: EngineRecord, gateHoldsGrammar: (id: string) => boolean): ClientEngineGrants {
  const { grants } = record;
  return Object.freeze({
    writeReach: grants.writeReach,
    sshTunnel: grants.sshTunnel,
    maskingExemptColumns: grants.maskingExemptColumns,
    agentExecution: grants.agentExecution,
    agentReadings: grants.agentReadings,
    statementLanguage: grants.statementLanguage,
    decidesAlone: grants.decidesAlone,
    readsSqlText: grants.readsSqlText,
    reviewedGrammar: grants.reviewedGrammar,
    confirmExemptForms: gateHoldsGrammar(record.id) ? grants.confirmExemptForms : Object.freeze([]),
  });
}

/**
 * The client catalog of `engines` and `unavailable`, in their order: each record's id, its client facts by reference
 * and its grants the browser reads, its agent rail words, and its declared relatives and presentation by reference,
 * then each unavailable id with its codes.
 * `gateHoldsGrammar` is the browser's confirmation gate's test of whether Studio's grammar table holds a grammar for an
 * id (`gateHoldsGrammar` in src/lib/sql/dangerous-query.ts), which every caller passes, so the served exempt forms
 * follow the gate's reading. `agentRailOf` answers a record's agent rail words, each caller's `agentRailOf` of
 * src/lib/agent/posture.ts over its registry of client facets. Pure.
 */
export function clientCatalogOf(
  engines: ReadonlyMap<string, EngineRecord>,
  unavailable: ReadonlyMap<string, readonly string[]>,
  gateHoldsGrammar: (id: string) => boolean,
  agentRailOf: (record: EngineRecord) => ClientAgentRail | null,
): ClientCatalog {
  return Object.freeze({
    engines: Object.freeze(
      [...engines.values()].map(
        (record): ClientEngine =>
          Object.freeze({
            id: record.id as string,
            client: record.client,
            grants: clientGrantsOf(record, gateHoldsGrammar),
            agentRail: agentRailOf(record),
            relatives: record.relatives,
            presentation: record.presentation,
          }),
      ),
    ),
    unavailable: Object.freeze([...unavailable].map(([id, codes]): UnavailableEngine => Object.freeze({ id, codes }))),
  });
}
