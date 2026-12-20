/**
 * The words the server and the browser share about a user's own connections, the ones a signed-in
 * user keeps in Studio's server storage, when Agent, Plan or MCP would use them (#3632).
 *
 * Import-free, so the browser reads it without loading anything of the server.
 */

/**
 * Every condition that keeps Agent, Plan and MCP off a user's own connections, in the order the
 * availability answer lists them: the three agent holds, the custom connections switch, the
 * browser-only storage and the switch itself.
 */
export const OWN_CONNECTIONS_UNMET = [
  "GOVERNANCE_HOLD",
  "ACCESS_REVIEW_HOLD",
  "SIGN_IN_MODE_HOLD",
  "CUSTOM_CONNECTIONS_OFF",
  "STORAGE_LOCAL",
  "SWITCH_OFF",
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
