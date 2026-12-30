import { adminFileAccess } from "@/lib/config/admin-file-access";
import type { EditorExecutionContext } from "@/lib/db/types";
import { governanceEnabled } from "@/lib/governance/config";
import { runtimeSetting } from "@/lib/governance/settings";
import type { EngineConnection } from "@/lib/db/server-catalog";

/**
 * The namespace `resolveServedConnection` fills from the operator's seed configuration. A body that claims
 * an id in it is replaced by the operator's own record before any route sees it, so an id here is the
 * operator's, and so is the record: its `roles` are the operator's narrowed to those its caller holds,
 * and its `sharedWithNonAdminRoles` was read from the operator's roles before that narrowing.
 */
const SEED_NAMESPACE = "seed:";

/**
 * The pool size of each user's provider under governance (docs/GOVERNANCE.md#per-user-providers) when the control plane
 * set no valid `provider.poolMaxPerUser`: the default of that runtime setting (docs/GOVERNANCE.md#runtime-settings),
 * which `tests/unit/lib/api/execution-context.test.ts` holds equal to the registry's.
 */
const OWNER_POOL_MAX = 3;

// One template literal, never a concatenation across lines: bun's line coverage under-counts the continuation lines
// of a message built that way.
const SUBJECT_MISSING_MESSAGE =
  "Under governance every provider belongs to one user, named by the identity provider's subject, and this session carries none";

/**
 * Whether a role other than admin can resolve this record: a seed the operator's configuration offers
 * to `user`, to every role (`*`) or to a custom role. Every role it is offered to resolves its own copy
 * of the SAME seed, so whatever posture its handle opens under is the posture all of them share.
 *
 * A copy names only the roles its caller holds (`projectSeedFileConnection`), so an admin's copy of a seed
 * offered to `["admin", "user"]` reads `["admin"]`. The audience is read first from
 * `sharedWithNonAdminRoles`, which the projection sets from the operator's roles before it narrows them;
 * the roles on the record decide only a seed record built without that projection.
 *
 * An inline connection is never shared this way, whatever its body carries: it is one requester's own
 * record, so the requester decides it.
 */
function openToNonAdminRoles(connection: EngineConnection): boolean {
  if (connection.id?.startsWith(SEED_NAMESPACE) !== true) return false;
  if ((connection as { sharedWithNonAdminRoles?: unknown }).sharedWithNonAdminRoles === true) return true;
  const roles: unknown = (connection as { roles?: unknown }).roles;
  return Array.isArray(roles) && roles.some((role) => role !== "admin");
}

/**
 * The owner of a governed session's providers (docs/GOVERNANCE.md#per-user-providers): its identity provider subject,
 * the key grants name a user by, never the username, which is a display label (docs/GOVERNANCE.md#row-semantics).
 */
function governedOwner(session: { idpSubject?: string }): string {
  const subject = session.idpSubject;
  // getSession() refuses a session without a subject under governance (src/lib/local-accounts.ts), and no grant names
  // one, so one that gets here is an error, never a reason to hand it the provider every user of a connection shares.
  if (typeof subject !== "string" || subject === "") throw new Error(SUBJECT_MISSING_MESSAGE);
  return subject;
}

/**
 * The owner of the providers a session's requests run on (docs/GOVERNANCE.md#per-user-providers): under governance the
 * session's identity provider subject, and without governance none, because every caller of a connection shares its
 * provider. The one place it is decided: `editorExecutionContext` names it for the providers a request opens, and
 * `POST /api/db/disconnect` removes only this owner's providers, so the two can never disagree about whose providers
 * they are.
 */
export function sessionOwner(session: { idpSubject?: string }): string | undefined {
  return governanceEnabled() ? governedOwner(session) : undefined;
}

/**
 * The server-derived execution context for an ordinary (editor) database request (a non-admin role's file access).
 *
 * Built from the VERIFIED session role and the RESOLVED connection, never from the request body, so a
 * caller cannot widen what the provider is allowed to do. The db routes pass the result to
 * `getOrCreateProvider` (and the factory's one-shot open, `openEngineOnce`, on Test Connection and the listing of a
 * typed connection's names, each of which opens its own),
 * which hands it to the provider and folds it into the handle cache key.
 *
 * The embedded file engines read the field it sets. An engine whose drivers cannot confine statement-level file
 * access refuses a denied connection. An engine that can confine it opens the handle with external access turned
 * off when the field is `false`, so no statement reaches the network, or a file other than the
 * database's own and the handle's private temp directory, while that database stays writable; `true`
 * keeps the full editor reach. It closes statement-level reach only: the database path itself is
 * still the connection's.
 *
 * The rule, decided here and nowhere else:
 *
 * - On a connection only its requester uses (an inline connection, or a seed only admins can use),
 *   the requester decides: an admin keeps the full reach where the server grants it (`LIBREDB_ADMIN_FILE_ACCESS=full`,
 *   src/lib/config/admin-file-access.ts) and every other role is denied. An admin the setting alone denies is marked
 *   `confinedAdministrator`: an engine reviewed to open a file for an administrator alone opens for that admin, confined.
 * - On a seed a non-admin role can use, every requester, admin included, is denied. An engine whose record grants
 *   a single-writer file serves one file through one read-write handle per process: a second read-write handle
 *   beside the first opens on Linux and macOS, keeps its own copy of the catalog, and whichever closes last
 *   checkpoints over the other's committed rows, while Windows refuses it. Two postures on one record would be two
 *   cache keys and so two handles, so the record keeps one posture, the narrower one.
 *
 * It is deliberately NOT the agent read-only profile: this closes file access without making the
 * database read-only, which is the owner-scoped change.
 *
 * Under governance (`GOVERNANCE_SOURCE`, docs/GOVERNANCE.md) it also names the owner of a per-user provider
 * (docs/GOVERNANCE.md#per-user-providers): `owner`, the session's identity provider subject, and `ownerPoolMax`, the
 * pool size of that user's provider, the runtime setting `provider.poolMaxPerUser`. The size applies only when the
 * factory creates a provider: the cache key does not frame it, so a provider already open keeps its pool until it is
 * torn down. The factory keys, opens and records a provider per owner, so two users of one connection never share a
 * pool, a database session state or an interactive transaction. Without governance neither field is set, and every
 * caller of a connection shares its provider exactly as before.
 */
export function editorExecutionContext(
  session: { role: string; idpSubject?: string },
  connection: EngineConnection,
): EditorExecutionContext {
  const trusted = session.role === "admin" && !openToNonAdminRoles(connection);
  const allowExternalFileAccess = trusted && adminFileAccess() === "full";
  const access = trusted && !allowExternalFileAccess ? ({ confinedAdministrator: true } as const) : {};
  const owner = sessionOwner(session);
  if (owner === undefined) return { allowExternalFileAccess, ...access };
  return {
    allowExternalFileAccess,
    ...access,
    owner,
    ownerPoolMax: runtimeSetting("provider.poolMaxPerUser") ?? OWNER_POOL_MAX,
  };
}
