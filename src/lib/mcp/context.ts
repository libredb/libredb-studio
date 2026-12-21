import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Role } from "@/lib/auth";
import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import type { ReadOnlyStatementTarget, TreeTarget } from "@/lib/api/session-target";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { ProviderUnavailableError, StudioProfileRefusal, UnknownProviderError } from "@/lib/db/errors";
import { type EngineConnection, servedEngineRecord } from "@/lib/db/server-catalog";
import type { OpenWait } from "@/lib/provider-host/core/open-once";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { isRecord } from "@/lib/is-record";
import { logger } from "@/lib/logger";
import { ownConnectionsStore } from "@/lib/own-connections/store";
import { isOwnConnectionId, type OwnConnectionId } from "@/lib/own-connections/vocabulary";
import { getManagedConnections, seedRolesOf, type ManagedConnection } from "@/lib/seed";
import { resolveVaultCredentials } from "@/lib/seed/credential-resolver";
import {
  checkOwnConnection,
  ownConnectionOf,
  readOwnConnections,
  SeedConnectionError,
} from "@/lib/seed/resolve-connection";
import { VaultError } from "@/lib/seed/vault-client";
import { mcpConnectionUnavailable, ownMcpConnectionUnavailable } from "./availability";
import { redactError } from "./serializer";

/** The answer of a context whose seed file could not be loaded; the cause is logged, never sent. */
export const MCP_CONNECTIONS_UNREADABLE = "unreadable";
export const MCP_CONNECTIONS_UNREADABLE_TEXT =
  "The connection configuration could not be read, so no connection is available. The server log names the cause.";

/**
 * The read that made a listing MCP_CONNECTIONS_UNREADABLE (`unreadableSource`): the operator's seed connection file, or
 * the connections the caller keeps in Studio's storage.
 */
export type McpUnreadableSource = "seed-file" | "own-connections";

/**
 * A user's own stored connection ticked Expose to MCP clients (#3632), listed to its owner's tokens under its `own:` id,
 * with no member only the operator's seed file grants.
 */
export type OwnMcpConnection = EngineConnection & { readonly id: OwnConnectionId; readonly managed: false };

/** A connection MCP lists: an operator's seed, or a user's own ticked connection, told apart by the id namespace. */
export type McpListedConnection = ManagedConnection | OwnMcpConnection;

export function isOwnMcpConnection(connection: McpListedConnection): connection is OwnMcpConnection {
  return isOwnConnectionId(connection.id);
}

/** The name an audit event gives the connection: the seed id of a seed, the own: id of a user's connection. */
export function mcpConnectionName(connection: McpListedConnection): string {
  return isOwnMcpConnection(connection) ? connection.id : connection.seedId;
}

/** Whether `error` is one of the refusals `checkOwnConnection` documents, which a listing keeps as its sentence. */
function isOwnConnectionRefusal(
  error: unknown,
): error is SeedConnectionError | UnknownProviderError | ProviderUnavailableError {
  return (
    error instanceof SeedConnectionError ||
    error instanceof UnknownProviderError ||
    error instanceof ProviderUnavailableError
  );
}

/** Whether a stored record's optional text member is left out or text, as list_connections lists it. */
function absentOrText(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

/**
 * The MCP tools' view of the connections one caller may use (#246).
 *
 * One instance per request, built by an SDK server factory around the verified identity. The seed
 * file is read lazily, the first time a tool asks for connections or the per-token tools/list asks
 * which engines the caller reaches (`reachableTypes`), so initialize and server/discover never
 * depend on it, and within one request it is read once.
 *
 * Acquisition goes through the provider factory alone: a provider package's record's read-only sessions open through its package as the seed's agent credential where
 * the connection states one and handed the seed's read roots where its engine's grant requires them, its read-only metadata session for its schema (`metadataTarget`, `readOnlyMetadataSession` in
 * src/lib/api/editor-provider.ts) and its read-only statement session for its own language's statements
 * (`statementTarget`, `readOnlyStatementSession` there). The factory joins concurrent first opens of one connection and
 * session into one open, on its own key, and a failed one is retried by the next caller,
 * so this context keeps no table of its own. Every acquisition hands the
 * factory the caller's wait, so the open releases a call that stopped waiting (`metadataTargetWithinCall`
 * and `statementTargetWithinCall`).
 *
 * A seed file that cannot be loaded answers MCP_CONNECTIONS_UNREADABLE, which every tool turns
 * into its own explicit error; `unreadableSource` names the read that failed.
 *
 * While Agent, Plan and MCP may use a user's own connections (`ownConnectionsStore`), the caller's stored connections
 * ticked Expose to MCP clients are listed after the seeds under their `own:` ids (#3632), read once per request with the
 * stored resolve's functions (`readOwnConnections`, `checkOwnConnection` in src/lib/seed/resolve-connection.ts), so every
 * call reads the store and checks again. A stored element that is not an object, and a ticked record without a text
 * id, type or name or with an environment or database that is not text, cannot be listed as a connection, so it is
 * left out with a warning line; a ticked id in the `seed:` namespace is an editable seed copy and is left out too.
 * Every other ticked record that `checkOwnConnection` refuses with one of its documented refusals is listed with that
 * refusal kept as its `unavailable` sentence. Any other error of the check, and a store that cannot be read, answer
 * MCP_CONNECTIONS_UNREADABLE with a log line. An own connection's values are the text its owner typed, so its open
 * reads no Vault reference.
 *
 * The listing hands a `${vault:...}` reference back unresolved, as the managed list does, so it is
 * read at acquisition, after the role filter and before the cache key, exactly as resolveServedConnection
 * reads it for the editor and agent routes; a literal connection is the text it carries and is never
 * resolved. A reference that cannot be read refuses the open, with no fallback.
 */

export interface McpCaller {
  readonly username: string;
  readonly role: Role;
  readonly claimRoles?: readonly string[];
  readonly idpSubject?: string;
  readonly idpIssuer?: string;
}

/**
 * The engines of the connections one token can read and some MCP open can serve (`reachableTypes`): what its
 * tools/list registers statement tools for, and what `inspect_schema`'s hints are read from.
 */
export type McpReach = ReadonlySet<McpListedConnection["type"]>;

export interface McpToolCall {
  readonly context: McpConnectionContext;
  readonly signal: AbortSignal;
}

/** The identity the verifier put on the token, and an explicit error when it is not there. */
export function mcpCaller(authInfo: AuthInfo): McpCaller {
  const username = authInfo.extra?.username;
  const role = authInfo.extra?.role;
  const claimRoles = authInfo.extra?.claimRoles;
  // The verifier hands both over or neither (./token.ts).
  const { idpSubject, idpIssuer } = (authInfo.extra ?? {}) as Pick<McpCaller, "idpSubject" | "idpIssuer">;
  if (typeof username !== "string" || username === "" || (role !== "admin" && role !== "user")) {
    throw new Error("The verified MCP identity carries no username and role");
  }
  return {
    username,
    role,
    ...(Array.isArray(claimRoles) ? { claimRoles: claimRoles as string[] } : {}),
    ...(idpSubject === undefined ? {} : { idpSubject, idpIssuer }),
  };
}

/**
 * The connection with its `${vault:...}` references read, or a StudioProfileRefusal naming it, so both tools answer
 * the refusal in Studio's words. The VaultError's own text stays in the server log: it may quote the reference.
 */
async function resolvedSecrets(connection: ManagedConnection): Promise<McpListedConnection> {
  if (connection.literal) return connection;
  try {
    return await resolveVaultCredentials(connection, servedEngineRecord(connection.type).connection.resolvableFields);
  } catch (error) {
    if (!(error instanceof VaultError)) throw error;
    logger.error("Could not read a seed connection's Vault reference for MCP", redactError(error), {
      route: "/api/mcp",
      connectionId: connection.id,
    });
    throw new StudioProfileRefusal(
      `Connection "${connection.id}" could not be opened: a secret reference in its seed entry could not be read from Vault, so nothing was sent to the database. The server log names the cause.`,
      "CONNECTION_SECRET_UNRESOLVABLE",
    );
  }
}

/**
 * Refuses a connection of an engine MCP reads only under an agent credential of the seed's own when it carries
 * neither `agentUser` nor `agentPassword`, so it is never read under its own login: the seed schema keeps a seed's MCP
 * opt-in as written, so this check at the open is where such a connection is refused. One
 * that sets either field is the factory's to hold to the engine's form. Read from the connection's engine record, its
 * `agentCredentialRequired` grant (`grantsOf`, injectable for the tests), never a type-id branch; the sentence names no
 * engine. A type the server's engine catalog serves no record of is refused through it (`servedEngineRecord`) before
 * any grant is read; `acquire` and `metadataTarget` call this check first, so such a connection is refused before any
 * secret is read or any provider built. A provider package's read-only sessions open as the seed's agent credential,
 * held to the engine's form by the factory
 * (`agentSessionConnection` in src/lib/db/factory.ts).
 *
 * @throws {ProviderUnavailableError} For an engine only refused provider packages name.
 * @throws {UnknownProviderError} For a type that names no engine (FND-1).
 * @throws {StudioProfileRefusal} `AGENT_CREDENTIAL_REQUIRED`, for a connection with no agent credential where its
 * engine record requires one.
 */
export function assertAgentCredentialWhereRequired(
  connection: McpListedConnection,
  grantsOf: (type: string) => Pick<EngineGrants, "agentCredentialRequired"> = (type) => servedEngineRecord(type).grants,
): void {
  // Refuses a type the catalog serves no record of, before any grant is read, whatever `grantsOf` reads.
  servedEngineRecord(connection.type);
  if (!grantsOf(connection.type).agentCredentialRequired) return;
  if (connection.agentUser !== undefined || connection.agentPassword !== undefined) return;
  throw new StudioProfileRefusal(
    `Connection "${connection.id}" is read by MCP only under a read credential of its own (agentUser and agentPassword), and it has none: an operator sets agentUser and agentPassword on this seed.`,
    "AGENT_CREDENTIAL_REQUIRED",
  );
}

/**
 * Refuses a connection of an engine MCP reads only beneath read roots its seed declares when it declares none, so it is
 * never read across the whole server: the seed schema keeps a seed's MCP opt-in as written, so this check at the open
 * is where such a connection is refused. Read from the connection's engine record, its
 * `readRootsRequired` grant (`grantsOf`, injectable for the tests), never a type-id branch. A type the server's engine
 * catalog serves no record of is refused through it, as `assertAgentCredentialWhereRequired` refuses it, before any
 * grant is read. A provider package's open is handed the roots the connection declares (`handedReadRoots` in
 * src/lib/db/read-roots.ts).
 *
 * @throws {ProviderUnavailableError} For an engine only refused provider packages name.
 * @throws {UnknownProviderError} For a type that names no engine (FND-1).
 * @throws {StudioProfileRefusal} `READ_ROOTS_REQUIRED`, for a connection with no read roots where its engine record
 * requires them.
 */
export function assertReadRootsWhereRequired(
  connection: McpListedConnection,
  grantsOf: (type: string) => Pick<EngineGrants, "readRootsRequired"> = (type) => servedEngineRecord(type).grants,
): void {
  servedEngineRecord(connection.type);
  if (!grantsOf(connection.type).readRootsRequired) return;
  if (connection.agentReadRoots !== undefined) return;
  throw new StudioProfileRefusal(
    `Connection "${connection.id}" is read by MCP only beneath read roots its seed entry declares, and it declares none: an operator sets agentReadRoots on this seed.`,
    "READ_ROOTS_REQUIRED",
  );
}

/**
 * The scrub of the sessions MCP opens for `connection` (src/lib/db/operations/provider-text.ts): every secret of the
 * connection, its own password beside the agent's: its read-only sessions receive the agent credential where the seed
 * states one and the connection's own otherwise, and `"any"` is a superset of what either receives.
 */
export function mcpTextScrub(connection: McpListedConnection): ProviderTextScrub {
  return connectionTextScrub(connection, undefined, "any");
}

export class McpConnectionContext {
  private visible: Promise<readonly McpListedConnection[] | typeof MCP_CONNECTIONS_UNREADABLE> | null = null;
  private failedRead: McpUnreadableSource | null = null;
  /** The refusal each own connection that failed the stored resolve's checks was listed with, keyed by its listing. */
  private readonly refusals = new Map<OwnMcpConnection, string>();
  /**
   * The open of each listed connection this request made, keyed by the listed record itself, so two records that
   * share an id and not their credentials are never joined: the open's own checks, then its Vault
   * references read. `textScrub` and `acquire` share it, so Vault is read once per call and in the order it always
   * was, before any provider is built. An open that refused stays refused for the rest of the request.
   */
  private readonly opened = new Map<McpListedConnection, Promise<McpListedConnection>>();

  constructor(readonly caller: McpCaller) {}

  visibleConnections(): Promise<readonly McpListedConnection[] | typeof MCP_CONNECTIONS_UNREADABLE> {
    this.visible ??= this.load();
    return this.visible;
  }

  /** The read that made this caller's listing MCP_CONNECTIONS_UNREADABLE, or null when the listing was read. */
  async unreadableSource(): Promise<McpUnreadableSource | null> {
    await this.visibleConnections();
    return this.failedRead;
  }

  async resolve(connectionId: string): Promise<McpListedConnection | null | typeof MCP_CONNECTIONS_UNREADABLE> {
    const visible = await this.visibleConnections();
    if (visible === MCP_CONNECTIONS_UNREADABLE) return visible;
    return visible.find((connection) => connection.id === connectionId) ?? null;
  }

  /**
   * Why no MCP open of the listed connection can succeed for this caller, or null when one can: a seed's sentence
   * (`mcpConnectionUnavailable`); for a user's own connection the refusal its listing kept, else its owner's sentence
   * (`ownMcpConnectionUnavailable`). It builds no provider and reads no Vault reference.
   */
  unavailable(connection: McpListedConnection): string | null {
    if (!isOwnMcpConnection(connection)) return mcpConnectionUnavailable(this.caller, connection);
    return this.refusals.get(connection) ?? ownMcpConnectionUnavailable(this.caller, connection);
  }

  /**
   * The engines of the visible connections some MCP open can serve for this caller (`unavailable`): what
   * one token's tools/list registers statement tools for. It reads the listing this context holds, so it builds no
   * provider and reads no Vault reference, and answers MCP_CONNECTIONS_UNREADABLE when the seed file cannot be loaded.
   */
  async reachableTypes(): Promise<McpReach | typeof MCP_CONNECTIONS_UNREADABLE> {
    const visible = await this.visibleConnections();
    if (visible === MCP_CONNECTIONS_UNREADABLE) return visible;
    return new Set(
      visible.filter((connection) => this.unavailable(connection) === null).map((connection) => connection.type),
    );
  }

  /**
   * The scrub of the connection a call opens (src/lib/db/operations/provider-text.ts), over its secrets as resolved:
   * a Vault-backed secret is a reference on the listed connection and a value only once the open has read it, so
   * the scrub is taken from the open, which a tool asks for before it acquires, over the providers the connection's
   * engine record has MCP open (`mcpTextScrub`). It refuses as the open refuses.
   */
  async textScrub(listed: McpListedConnection): Promise<ProviderTextScrub> {
    const connection = await this.open(listed);
    return mcpTextScrub(connection);
  }

  /**
   * The tree target of the listed connection's read-only metadata session, for a provider package's record, opened
   * with the caller's `wait` (`readOnlyMetadataSession` in src/lib/api/editor-provider.ts):
   * under the caller's editor posture, through the package's own `open`
   * under the read-only policy that sends no statement, shared with agent mode's grounding walk and curated readings
   * of the same connection, owner and posture, never with the editor's tree reads, opened as the seed's agent
   * credential where the connection states one and refused by name by the opener for one the engine's grant does not
   * take.
   *
   * @throws As `getOrCreateReadOnlyMetadataSession` in src/lib/db/factory.ts throws.
   */
  async metadataTarget(listed: McpListedConnection, wait: OpenWait): Promise<TreeTarget> {
    const connection = await this.open(listed);
    const engine = servedEngineRecord(connection.type);
    return (await readOnlyMetadataSession(this.caller, connection, engine, wait)).tree;
  }

  /**
   * The read-only execute's target of the listed connection's read-only statement session, for a provider package's
   * record, opened with the caller's `wait` as `metadataTarget` opens its read-only metadata session
   * (`readOnlyStatementSession` in src/lib/api/editor-provider.ts): through the package's own
   * `open` under the read-only statement policy and the caller's editor posture, shared with agent mode's session of
   * the same connection, owner and posture, and refused by name by the opener for every engine it opens none for.
   *
   * @throws As `getOrCreateReadOnlyStatementSession` in src/lib/db/factory.ts throws.
   */
  async statementTarget(listed: McpListedConnection, wait: OpenWait): Promise<ReadOnlyStatementTarget> {
    const connection = await this.open(listed);
    const engine = servedEngineRecord(connection.type);
    return (await readOnlyStatementSession(this.caller, connection, engine, wait)).statements;
  }

  /**
   * The listed connection checked and its Vault references read, once per request (`opened`); a user's own connection
   * holds no reference, so it is checked and handed back as listed.
   */
  private open(listed: McpListedConnection): Promise<McpListedConnection> {
    let opening = this.opened.get(listed);
    if (opening === undefined) {
      opening = (async () => {
        assertAgentCredentialWhereRequired(listed);
        assertReadRootsWhereRequired(listed);
        return isOwnMcpConnection(listed) ? listed : resolvedSecrets(listed);
      })();
      this.opened.set(listed, opening);
    }
    return opening;
  }

  /**
   * Only what the operator opted in: a seed entry without mcp: true, and every built-in sample,
   * is not visible. A file that cannot be loaded is an answer of its own, never an empty list,
   * because an empty list would tell the client there is nothing to reach when the truth is that
   * the server could not tell.
   */
  private async load(): Promise<readonly McpListedConnection[] | typeof MCP_CONNECTIONS_UNREADABLE> {
    let seeds: readonly ManagedConnection[];
    try {
      const connections = await getManagedConnections(seedRolesOf(this.caller));
      seeds = connections.filter((connection) => connection.mcp === true);
    } catch (error) {
      logger.error("Could not load managed connections for MCP", redactError(error), { route: "/api/mcp" });
      this.failedRead = "seed-file";
      return MCP_CONNECTIONS_UNREADABLE;
    }
    try {
      return [...seeds, ...(await this.ownTicked())];
    } catch (error) {
      logger.error("Could not read the caller's own stored connections for MCP", redactError(error), {
        route: "/api/mcp",
      });
      this.failedRead = "own-connections";
      return MCP_CONNECTIONS_UNREADABLE;
    }
  }

  /**
   * The caller's own stored connections ticked Expose to MCP clients, in stored order, while the feature is available,
   * each as `checkOwnConnection` returns it or, when a check refuses it with one of its documented refusals, as the
   * record with the same members dropped and the refusal kept (`refusals`); any other error propagates. A stored element
   * that is not an object, and a ticked record without a text `id`, `type` or `name`, or with an `environment` or
   * `database` that is not text, cannot be listed as a connection (`listedConnectionSchema` holds those members as
   * text), so it is left out with a warning line rather than failing the whole listing; a stored id in the `seed:`
   * namespace is an editable seed copy, never a user connection. A caller with no owner key here has none.
   *
   * @throws {SeedConnectionError} When the store cannot be read (`readOwnConnections`), which `load` answers as
   * MCP_CONNECTIONS_UNREADABLE, as it answers any error of a check that is not a refusal.
   */
  private async ownTicked(): Promise<readonly OwnMcpConnection[]> {
    const opened = await ownConnectionsStore();
    if ("unmet" in opened) return [];
    const read = await readOwnConnections(this.caller, opened.store);
    if (read === null) return [];
    const listed: OwnMcpConnection[] = [];
    for (const record of read.records) {
      const element: unknown = record;
      if (isRecord(element) && element.mcp !== true) continue;
      const members: Readonly<Record<string, unknown>> = isRecord(element) ? element : {};
      const { id, type, name, environment, database } = members;
      if (
        typeof id !== "string" ||
        id === "" ||
        typeof type !== "string" ||
        typeof name !== "string" ||
        !absentOrText(environment) ||
        !absentOrText(database)
      ) {
        logger.warn(
          "A stored connection ticked for MCP is missing a text id, type or name, or holds an environment or database that is not text, so it is not listed",
          {
            route: "mcp/own-connections",
            user: this.caller.username,
            ...(typeof id === "string" ? { connectionId: id } : {}),
          },
        );
        continue;
      }
      if (id.startsWith("seed:")) continue;
      try {
        listed.push(checkOwnConnection(record, read).connection as OwnMcpConnection);
      } catch (error) {
        if (!isOwnConnectionRefusal(error)) throw error;
        const refused = ownConnectionOf(record) as OwnMcpConnection;
        this.refusals.set(refused, error.message);
        listed.push(refused);
      }
    }
    return listed;
  }
}
