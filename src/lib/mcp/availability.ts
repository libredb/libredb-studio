import { editorExecutionContext } from "@/lib/api/execution-context";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { fileAccessRefusal } from "@/lib/db/open-check";
import { servedEngineRecord, servedEngineRefusal } from "@/lib/db/server-catalog";
import {
  ownMcpAdministratorFileAccessSentence,
  ownMcpCredentialRequiredSentence,
  ownMcpFileAccessSentence,
  ownMcpNotOfferedSentence,
  ownReadRootsSentence,
} from "@/lib/own-connections/sentences";
import type { ManagedConnection } from "@/lib/seed";
import type { McpCaller, OwnMcpConnection } from "./context";

/**
 * Whether any MCP open of a listed connection can succeed for its caller (#2252, part 2).
 *
 * The file-access posture is the one load-time rule decided per caller: the seed schema refuses the others (a read
 * credential where one is required, read roots) when the file loads, so a listed connection already meets them. This
 * asks `editorExecutionContext` for the posture of the caller's own listed copy, the call `McpConnectionContext.acquire`
 * makes, and Vault resolution never rewrites the id, type, roles or `sharedWithNonAdminRoles` it reads, so the listing
 * and the open agree. It builds no provider and reads no Vault reference.
 *
 * A connection whose type the server's engine catalog serves no record of has no grant to read: it answers the
 * catalog's refusal (`servedEngineRefusal` in src/lib/db/server-catalog.ts) before any grant or posture is read, the
 * type id refusal's own sentence for a type that names no provider this Studio has (FND-1), and the sentence naming the
 * refusal codes for an engine only refused provider packages name. A served record is read by its grants,
 * never by a type-id branch:
 * - its `exposable` grant first: an engine no MCP client is offered answers `MCP_ENGINE_NOT_OFFERED_TEXT`; the seed
 *   loader keeps such an engine's `mcp: true` as written (`packageSeedSchema` in src/lib/seed/types.ts), so this is
 *   where it is decided, and a provider package's engine that no register row offers to MCP is refused before any
 *   word its package wrote can reach a client;
 * - then its `deniedFileAccessRefusal` grant, so only an engine that refuses a denied handle asks for a posture.
 * Neither sentence names an engine, as `list_connections` serves every engine.
 */

/** What `list_connections` lists and `inspect_schema` answers for a connection no MCP open can serve for its caller. */
export const MCP_CONNECTION_UNAVAILABLE_TEXT =
  "This connection is not available to MCP: its engine opens only with full file access, which Studio grants only to an admin on a seed limited to the admin role, so an operator limits this seed's roles to admin.";

/** The same, for an administrator whom only the server's setting denies that access (`LIBREDB_ADMIN_FILE_ACCESS`). */
export const MCP_ADMINISTRATOR_FILE_ACCESS_TEXT =
  "This connection is not available to MCP: its engine opens only with full file access, which this server does not give an administrator, so an operator sets LIBREDB_ADMIN_FILE_ACCESS=full on the server.";

/** What `list_connections` lists and every tool answers for a connection of an engine no MCP client is offered. */
export const MCP_ENGINE_NOT_OFFERED_TEXT =
  "This connection is not available to MCP: LibreDB Studio does not offer its engine to MCP clients, so an operator removes mcp from this seed.";

/**
 * The server catalog's refusal sentence when `connection`'s type names no served record; the exposure sentence when its
 * engine record offers it to no MCP client; the sentence when its engine refuses a handle opened with file access denied
 * and `caller`'s posture on that record denies it; otherwise null. `grantsOf`, the reader of an engine's grants,
 * defaults to the engine record's (`servedEngineRecord`) and is injectable for the tests. It throws nothing: a refusal
 * is answered as its sentence.
 */
export function mcpConnectionUnavailable(
  caller: McpCaller,
  connection: ManagedConnection,
  grantsOf: (
    type: string,
  ) => Pick<EngineGrants, "exposable" | "deniedFileAccessRefusal" | "confinesDeniedFileAccess"> = (type) =>
    servedEngineRecord(type).grants,
): string | null {
  const refusal = servedEngineRefusal(connection.type);
  if (refusal !== null) return refusal.message;
  const grants = grantsOf(connection.type);
  if (!grants.exposable) return MCP_ENGINE_NOT_OFFERED_TEXT;
  if (grants.deniedFileAccessRefusal === null) return null;
  const execution = editorExecutionContext(caller, connection);
  if (fileAccessRefusal(grants, execution) === null) return null;
  return execution.confinedAdministrator === true
    ? MCP_ADMINISTRATOR_FILE_ACCESS_TEXT
    : MCP_CONNECTION_UNAVAILABLE_TEXT;
}

/**
 * Whether any MCP open of a user's own ticked connection (#3632) that passed the stored resolve's checks can succeed
 * for its owner, read from its engine record's grants as `mcpConnectionUnavailable` reads a seed's, and worded for the
 * owner, who changes the connection, never for an operator: an engine no MCP client is offered; one read only beneath
 * read roots, which only a seed declares; one read only under an agent credential, where the connection sets no agent
 * field; and one that opens only with file access the owner's role is not granted (`editorExecutionContext`). The
 * engine is named by its record's display name. Otherwise null.
 */
export function ownMcpConnectionUnavailable(caller: McpCaller, connection: OwnMcpConnection): string | null {
  const { grants, displayName } = servedEngineRecord(connection.type);
  if (!grants.exposable) return ownMcpNotOfferedSentence(displayName);
  if (grants.readRootsRequired) return ownReadRootsSentence(displayName);
  if (grants.agentCredentialRequired && connection.agentUser === undefined && connection.agentPassword === undefined)
    return ownMcpCredentialRequiredSentence(displayName);
  if (grants.deniedFileAccessRefusal === null) return null;
  const execution = editorExecutionContext(caller, connection);
  if (fileAccessRefusal(grants, execution) === null) return null;
  return execution.confinedAdministrator === true
    ? ownMcpAdministratorFileAccessSentence(displayName)
    : ownMcpFileAccessSentence(displayName);
}
