/** The database the agent is asked about, and why there may be none (#3891). */
import { type AgentRunConnection, hasSeedOrigin } from "@/hooks/use-connection-payload";
import { type ClientCatalog, type ClientEngine, engineOf, engineRefusal } from "@/lib/catalog/client-catalog";
import { ownConnectionsUnavailableSentence } from "@/lib/own-connections/sentences";
import { ownConnectionId } from "@/lib/own-connections/vocabulary";
import type { DatabaseConnection } from "@/lib/types";
import { notOnServer, placeName, serverSettingsUnread } from "./copy";

/** The open connection as the panel needs it. */
export interface AgentTarget {
  /** With its database where the connection reaches a whole server. */
  readonly name: string;
  /** Null where this Studio serves no engine of the connection's kind. */
  readonly engine: ClientEngine | null;
  /** Why nothing can be asked here, each reason a sentence. Empty where something can, and while that is being read. */
  readonly refusals: readonly string[];
}

export function agentTarget(
  connection: DatabaseConnection | null,
  resolved: AgentRunConnection | null,
  catalog: ClientCatalog,
  database?: string,
): AgentTarget | null {
  if (connection === null || resolved === null) return null;
  const { type } = connection;
  const name = placeName(connection.name, database);
  const refusal = engineRefusal(catalog, type);
  if (refusal !== null) return { name, engine: null, refusals: [refusal.sentence] };
  return { name, engine: engineOf(catalog, type), refusals: refusalsOf(name, resolved) };
}

function refusalsOf(name: string, resolved: AgentRunConnection): readonly string[] {
  switch (resolved.reason) {
    case undefined:
    case "own-connections-pending":
      return [];
    case "own-connections-unavailable":
      return resolved.unmet.map(ownConnectionsUnavailableSentence);
    case "seed-config-unreadable":
      return [serverSettingsUnread(name)];
    default:
      return [notOnServer(name)];
  }
}

/** The connection of this browser that the server knows by `id`, the server's own before a copy of it. */
export function connectionOfId(connections: readonly DatabaseConnection[], id: string): DatabaseConnection | null {
  const named = connections.filter(
    (connection) => (hasSeedOrigin(connection) ? `seed:${connection.seedId}` : ownConnectionId(connection.id)) === id,
  );
  return named.find(({ managed }) => managed) ?? named[0] ?? null;
}

/**
 * What the server knows the open connection by, whether or not something can be asked there. Null where it opens another
 * database under that id, or where nobody could read which one it opens.
 */
export function serverIdOf(connection: DatabaseConnection, resolved: AgentRunConnection): string | null {
  return resolved.id ?? (hasSeedOrigin(connection) ? null : ownConnectionId(connection.id));
}

/**
 * Whether `connection` names its own database, so that none of its server's can be chosen on it: the server's own
 * condition (`catalogServerLevel` in src/lib/db/catalog-scope.ts). The connection string of a connection the server
 * holds never reaches the browser, so for one that names its database there this is learned only by opening it.
 */
export function namesOwnDatabase(connection: DatabaseConnection, catalog: ClientCatalog): boolean {
  const level = engineOf(catalog, connection.type)?.grants.serverLevelAtCatalogChoice ?? null;
  if (level === null || connection.connectionString) return true;
  const fields: Readonly<Record<string, unknown>> = { ...connection };
  return Boolean(fields[level.field]);
}
