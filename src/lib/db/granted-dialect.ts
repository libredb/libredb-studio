/**
 * Which agent overlay a provider package engine is granted, and so which SQL dialect: the one reading of them, for the
 * server's composition of the engine's agent dialect and planning grounding (`packageServerDialect` and
 * `packageServerFacet` in src/lib/agent/package-dialect.ts) and for the client catalog's entry (`clientCatalogOf`
 * in src/lib/catalog/client-catalog-of.ts), which states whether that dialect declares a catalog capture. Pure, with
 * type imports only, so the published library reaches no agent module through it.
 */
import type { AgentOverlay, SqlDialect } from "@libredb/provider-sdk/manifest";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * The agent overlay `engine`'s admitted declaration states, where `engine` is a provider package's engine whose register
 * row grants the statement language its declaration requests; undefined otherwise, and for an overlay stated as null.
 */
export function grantedOverlay(engine: EngineRecord): NonNullable<AgentOverlay> | undefined {
  const agent = engine.source.package?.record.manifest.engines.find(({ id }) => id === engine.id)?.agent;
  const granted = engine.grants.statementLanguage;
  if (agent === undefined || granted === null || granted !== agent.statementLanguage) return undefined;
  return agent.overlay ?? undefined;
}

/**
 * The dialect `engine`'s admitted declaration states, where `engine` is a provider package's engine whose register row
 * grants the statement language its declaration requests; undefined otherwise. The SDK's validator admits a dialect only
 * on an engine of the SQL family (`agent-dialect-unspoken`), so a stated dialect names that family.
 */
export function grantedDialect(engine: EngineRecord): NonNullable<SqlDialect> | undefined {
  return grantedOverlay(engine)?.dialect ?? undefined;
}
