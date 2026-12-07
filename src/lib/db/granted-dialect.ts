/**
 * Which agent overlay a provider package engine is granted, and so which SQL dialect: the one reading of them, for the
 * server's composition of the engine's agent dialect and planning grounding (`packageServerDialect` and
 * `packageServerFacet` in src/lib/agent/package-dialect.ts) and for the client catalog's entry (`clientCatalogOf`
 * in src/lib/catalog/client-catalog-of.ts), which states whether that dialect declares a catalog capture. It reads the
 * declaration's agent segment composed (`composeAgent` in ./declared-agent-compose), never as authored. Pure,
 * importing only that leaf composer and types, so the published library reaches no agent module through it.
 */
import type { SqlDialect } from "@libredb/provider-sdk/manifest";
import { type ComposedAgentOverlay, composeAgent } from "@/lib/db/declared-agent-compose";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * The agent overlay `engine`'s admitted declaration states, composed, where `engine` is a provider package's engine
 * whose register row grants the statement language its declaration requests; undefined otherwise, and for a
 * declaration that leaves its overlay out.
 */
export function grantedOverlay(engine: EngineRecord): ComposedAgentOverlay | undefined {
  const declaration = engine.source.package.record.manifest.engines.find(({ id }) => id === engine.id);
  if (declaration === undefined) return undefined;
  const agent = composeAgent(declaration.agent);
  const granted = engine.grants.statementLanguage;
  if (granted === null || granted !== agent.statementLanguage) return undefined;
  return agent.overlay ?? undefined;
}

/**
 * The dialect `engine`'s admitted declaration states, where `engine` is a provider package's engine whose register row
 * grants the statement language its declaration requests; undefined otherwise. The SDK's validator admits a dialect only
 * on an engine of the SQL family (`agent-dialect-unspoken`), so a stated dialect names that family.
 */
export function grantedDialect(engine: EngineRecord): SqlDialect | undefined {
  return grantedOverlay(engine)?.dialect ?? undefined;
}
