/**
 * The client catalog of a set of engine records: what the browser reads of each served engine, of each engine only
 * refused packages name and of each one not in use (`ClientCatalog` in ./client-catalog). Pure, and it loads only the
 * picker's order (./engine-order) and two pure readers of a record,
 * of its granted dialect (src/lib/db/granted-dialect.ts) and of what a question can be limited to
 * (src/lib/db/question-limit.ts), none of which loads a module of the agent: the server composes
 * `GET /api/engines` with it from the served records (./served-client-catalog), and the published library composes the
 * catalog it serves with it from its packages' records at build time (scripts/library-providers.ts). Each caller hands
 * it the composer of an engine's agent rail words over the caller's registry of client facets
 * (`agentRailOf` in src/lib/agent/posture.ts), which would load the language facets here.
 */
import type {
  ClientAgentContainers,
  ClientAgentRail,
  ClientCatalog,
  ClientEngine,
  ClientEngineGrants,
  ClientSqlText,
  EngineNotInUse,
  UnavailableEngine,
} from "@/lib/catalog/client-catalog";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { grantedDialect } from "@/lib/db/granted-dialect";
import { questionLimitOf } from "@/lib/db/question-limit";
import type { EngineRecord, UnusedEngine } from "@/lib/db/server-catalog";

/**
 * The grants of `record` the browser reads, member by member, as the record grants them. The exempt forms are granted
 * only for a grammar a register row reviewed, so an engine whose grammar no row reviewed is granted, and served, none
 * (`grantSqlText` in src/lib/db/claim-grants.ts).
 */
function clientGrantsOf(record: EngineRecord): ClientEngineGrants {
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
    confirmExemptForms: grants.confirmExemptForms,
    connectionFieldClasses: grants.connectionFieldClasses,
    agentCredential: grants.agentCredential,
    agentCredentialRequired: grants.agentCredentialRequired,
    readRootsRequired: grants.readRootsRequired,
    exposable: grants.exposable,
    serverLevelAtCatalogChoice: grants.serverLevelAtCatalogChoice,
  });
}

/**
 * Whether the browser is served `record`'s SQL text: the record states SQL text and its grant says a register row
 * reviewed the grammar it declares. The one reading of it: the client
 * catalog serves the text exactly here (`clientSqlTextOf`), and a record's capabilities withhold Format from an SQL
 * engine exactly where it does not hold (`recordCapabilities` in src/lib/db/client-capabilities.ts), since the browser
 * names the formatter's language from that text.
 */
export function servesSqlText(record: Pick<EngineRecord, "grants" | "sqlText">): boolean {
  return record.grants.reviewedGrammar && record.sqlText !== null;
}

/**
 * The SQL text of `record` the browser reads: its declared SQL text, by reference, and the explain reading the gate
 * reads its grammar's explain claim with, where the browser is served it (`servesSqlText`); null where no row reviewed
 * it or the record states none, so the browser never reads a statement under a grammar no row reviewed.
 */
function clientSqlTextOf(record: EngineRecord): ClientSqlText | null {
  if (!servesSqlText(record) || record.sqlText === null) return null;
  return Object.freeze({ declared: record.sqlText, explainReading: record.explainReading });
}

/**
 * What a question to the agent can be limited to on `record`'s engine: what the route takes a choice by
 * (`questionLimitOf`), so that nothing is offered which it refuses. The database of a connection that reaches a whole
 * server is no level of it.
 */
function agentContainersOf(record: EngineRecord): ClientAgentContainers | null {
  const limit = questionLimitOf(record);
  if (limit.kind === "none") return null;
  return Object.freeze({
    levels: Object.freeze(limit.levels.map(({ label, labelPlural }) => Object.freeze({ label, labelPlural }))),
    reads: limit.reads,
  });
}

/** `notInUse` as the browser reads it, in the picker's order, which lists them where it lists the served ones. */
function enginesNotInUse(notInUse: Iterable<UnusedEngine>): readonly EngineNotInUse[] {
  const ordered = inPickerOrder(
    [...notInUse].map((engine) => ({
      id: engine.id,
      client: { displayName: engine.name, location: engine.location },
      engine,
    })),
  );
  return Object.freeze(
    ordered.map(({ engine: { id, name, products, pastePrefixes } }) =>
      Object.freeze({ id, name, products, pastePrefixes }),
    ),
  );
}

/**
 * The client catalog of `engines` and `unavailable`, in their order: each record's id, its client facts by reference
 * and its grants the browser reads, its SQL text where a register row reviewed its grammar, its agent rail words, its
 * declared relatives and presentation by reference, and whether the dialect its register row grants declares a catalog
 * capture and a reading of its columns' values (`grantedDialect`), whether its package offers the object tree, and what a
 * question to the agent can be limited to, then each unavailable id with its codes, and then the engines not in use,
 * the member left out where there is none, so a server using every engine answers the two lists alone.
 * `agentRailOf` answers a record's agent rail words, each caller's `agentRailOf` of src/lib/agent/posture.ts over its
 * registry of client facets. Pure.
 */
export function clientCatalogOf(
  engines: ReadonlyMap<string, EngineRecord>,
  unavailable: ReadonlyMap<string, readonly string[]>,
  agentRailOf: (record: EngineRecord) => ClientAgentRail | null,
  notInUse: Iterable<UnusedEngine> = [],
): ClientCatalog {
  const unused = enginesNotInUse(notInUse);
  return Object.freeze({
    engines: Object.freeze(
      [...engines.values()].map((record): ClientEngine =>
        Object.freeze({
          id: record.id as string,
          client: record.client,
          grants: clientGrantsOf(record),
          sqlText: clientSqlTextOf(record),
          agentRail: agentRailOf(record),
          relatives: record.relatives,
          presentation: record.presentation,
          declaredCatalogCapture: (grantedDialect(record)?.catalogCapture ?? null) !== null,
          declaredColumnValues: grantedDialect(record)?.columnValues !== undefined,
          declaredObjectTree: record.source.package.session.calls.objects.tree === "offered",
          agentContainers: agentContainersOf(record),
        }),
      ),
    ),
    unavailable: Object.freeze([...unavailable].map(([id, codes]): UnavailableEngine => Object.freeze({ id, codes }))),
    ...(unused.length > 0 && { notInUse: unused }),
  });
}
