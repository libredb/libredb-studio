/**
 * Which SQL dialect a provider package engine is granted: the one reading of it, for the server's composition of the
 * engine's agent dialect (`packageServerDialect` in src/lib/agent/package-dialect.ts) and for the client catalog's
 * entry (`clientCatalogOf` in src/lib/catalog/client-catalog-of.ts), which states whether that dialect declares a
 * catalog capture. Pure, with type imports only, so the published library reaches no agent module through it.
 */
import type { SqlDialect } from "@libredb/provider-sdk/manifest";
import type { EngineRecord } from "@/lib/db/server-catalog";

/**
 * The dialect `engine`'s admitted declaration states, where `engine` is a provider package's engine whose register row
 * grants the statement language its declaration requests; undefined otherwise. The SDK's validator admits a dialect only
 * on an engine of the SQL family (`agent-dialect-unspoken`), so a stated dialect names that family.
 */
export function grantedDialect(engine: EngineRecord): NonNullable<SqlDialect> | undefined {
  const agent = engine.source.package?.record.manifest.engines.find(({ id }) => id === engine.id)?.agent;
  const granted = engine.grants.statementLanguage;
  if (agent === undefined || granted === null || granted !== agent.statementLanguage) return undefined;
  return agent.overlay?.dialect ?? undefined;
}
