import type { OwnConnectionsUnavailableReason, OwnConnectionsUnmet } from "@/lib/own-connections/vocabulary";

/**
 * Every sentence Studio shows about Agent, Plan and MCP on a user's own connections (#3632), in one
 * place, so the connection dialog, the agent rail and the MCP settings page say the same thing.
 *
 * Import-free except the vocabulary, so the browser reads it. The three hold sentences are the
 * agent's own: `src/lib/agent/config.ts` returns these constants as the detail of its holds, so the
 * text has one home.
 */

export const GOVERNANCE_HOLD_SENTENCE =
  "GOVERNANCE_SOURCE is set: this version of Studio does not run the agent under governance, so this server runs no agent whatever else is configured";

export const ACCESS_REVIEW_HOLD_SENTENCE =
  "KUBERNETES_ACCESS_REVIEW is on: this version of Studio does not run the agent under the Kubernetes access review, so this server runs no agent whatever else is configured";

export const SIGN_IN_MODE_HOLD_SENTENCE =
  "NEXT_PUBLIC_AUTH_PROVIDER is not local or oidc: this version of Studio does not run the agent with OpenShift sign-in, so this server runs no agent whatever else is configured";

const SENTENCES: Readonly<Record<OwnConnectionsUnavailableReason, string>> = {
  GOVERNANCE_HOLD: `${GOVERNANCE_HOLD_SENTENCE}.`,
  ACCESS_REVIEW_HOLD: `${ACCESS_REVIEW_HOLD_SENTENCE}.`,
  SIGN_IN_MODE_HOLD: `${SIGN_IN_MODE_HOLD_SENTENCE}.`,
  CUSTOM_CONNECTIONS_OFF:
    "This server opens only the operator's connections (ALLOW_CUSTOM_CONNECTIONS is off), so your own connections cannot be used here.",
  STORAGE_LOCAL:
    "Your connections are kept only in this browser, so the server cannot open them for Agent, Plan or MCP. The operator who runs Studio turns this on by setting STORAGE_PROVIDER to sqlite or postgres.",
  SWITCH_OFF:
    "Agent, Plan and MCP are off for your own connections on this server. The operator who runs Studio turns them on by setting LIBREDB_AI_ON_USER_CONNECTIONS to true.",
  POLICY_UNREAD:
    "Studio could not read this server's connection policy, so it cannot tell whether Agent, Plan and MCP can use your own connections. Reload the page to read it again.",
};

export function ownConnectionsUnavailableSentence(reason: OwnConnectionsUnavailableReason): string {
  return SENTENCES[reason];
}

/** The sentences of the unmet conditions, joined by one space. */
export function ownConnectionsRefusal(unmet: readonly OwnConnectionsUnmet[]): string {
  return unmet.map(ownConnectionsUnavailableSentence).join(" ");
}
