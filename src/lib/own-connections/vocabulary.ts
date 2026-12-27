/**
 * The words the server and the browser share about a user's own connections, the ones a signed-in
 * user keeps in Studio's server storage, when Agent, Plan or MCP would use them (#3632).
 *
 * Import-free, so the browser reads it without loading anything of the server.
 */

/**
 * Every condition that keeps Agent, Plan and MCP off a user's own connections, in the order the
 * availability answer lists them: the three agent holds, the custom connections switch, the
 * browser-only storage, the switch itself, and a stored value of the switch that Studio does not know.
 */
export const OWN_CONNECTIONS_UNMET = [
  "GOVERNANCE_HOLD",
  "ACCESS_REVIEW_HOLD",
  "SIGN_IN_MODE_HOLD",
  "CUSTOM_CONNECTIONS_OFF",
  "STORAGE_LOCAL",
  "SWITCH_OFF",
  "SETTINGS_UNKNOWN",
] as const;

export type OwnConnectionsUnmet = (typeof OWN_CONNECTIONS_UNMET)[number];

/** A condition the server reports, or `POLICY_UNREAD`, which only the browser says: it could not read the answer. */
export type OwnConnectionsUnavailableReason = OwnConnectionsUnmet | "POLICY_UNREAD";

/** The server's answer: available when no condition is unmet, which `unmet` lists in the order above. */
export interface OwnConnectionsAvailability {
  readonly available: boolean;
  readonly unmet: readonly OwnConnectionsUnmet[];
}

export function isOwnConnectionsUnmet(value: unknown): value is OwnConnectionsUnmet {
  return (OWN_CONNECTIONS_UNMET as readonly unknown[]).includes(value);
}

/** The prefix of the namespace a user's own stored connections are named in, beside the operator's `seed:`. */
const OWN_PREFIX = "own:";

/** The id a user's own stored connection is named by on the server: `own:` and the stored record's `id`. */
export type OwnConnectionId = `own:${string}`;

export function ownConnectionId(storedId: string): OwnConnectionId {
  return `${OWN_PREFIX}${storedId}`;
}

export function isOwnConnectionId(id: string): id is OwnConnectionId {
  return id.startsWith(OWN_PREFIX);
}

/**
 * Whether an inline record's `id` is in a namespace the server resolves from its own store, whatever else the record
 * says: the operator's `seed:` or the user's `own:`.
 */
export function claimsStoredConnection(id: unknown): id is string {
  return typeof id === "string" && (id.startsWith("seed:") || isOwnConnectionId(id));
}

/** The stored record's `id` an `own:` id names. */
export function storedIdOf(id: OwnConnectionId): string {
  return id.slice(OWN_PREFIX.length);
}
