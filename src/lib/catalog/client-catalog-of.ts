/**
 * The client catalog of a set of engine records: what the browser reads of each served engine and of each engine only
 * refused packages name (`ClientCatalog` in ./client-catalog). Pure, with type imports only, so it loads nothing: the
 * server composes `GET /api/engines` with it from the served records (./served-client-catalog), and the published
 * library composes the catalog it serves with it from the records its bundle carries when the bundle loads
 * (src/workspace/library-catalog.ts).
 */
import type { ClientCatalog, ClientEngine, ClientEngineGrants, UnavailableEngine } from "@/lib/catalog/client-catalog";
import type { EngineRecord } from "@/lib/db/server-catalog";

/** The grants of `grants` the browser reads, member by member. */
function clientGrantsOf(grants: EngineRecord["grants"]): ClientEngineGrants {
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
    confirmExemptForms: grants.confirmExemptForms,
  });
}

/**
 * The client catalog of `engines` and `unavailable`, in their order: each record's id, its client facts by reference
 * and its grants the browser reads, then each unavailable id with its codes. Pure.
 */
export function clientCatalogOf(
  engines: ReadonlyMap<string, EngineRecord>,
  unavailable: ReadonlyMap<string, readonly string[]>,
): ClientCatalog {
  return Object.freeze({
    engines: Object.freeze(
      [...engines.values()].map(
        (record): ClientEngine =>
          Object.freeze({ id: record.id as string, client: record.client, grants: clientGrantsOf(record.grants) }),
      ),
    ),
    unavailable: Object.freeze([...unavailable].map(([id, codes]): UnavailableEngine => Object.freeze({ id, codes }))),
  });
}
