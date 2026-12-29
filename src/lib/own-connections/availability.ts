import { authProviderSetting } from "@/lib/config/auth-provider";
import { customConnectionsAllowed } from "@/lib/config/custom-connections";
import { aiOnUserConnectionsEnabled, USER_CONNECTIONS_AI_ENV } from "@/lib/config/user-connections-ai";
import { governanceEnabled } from "@/lib/governance/config";
import { accessReviewSwitch } from "@/lib/kubernetes-access/config";
import type { OwnConnectionsAvailability, OwnConnectionsUnmet } from "@/lib/own-connections/vocabulary";
import { readSetting } from "@/lib/settings/values";
import { getStorageProviderType } from "@/lib/storage/provider-type";

/**
 * Whether Agent, Plan and MCP may use a connection a signed-in user keeps in Studio's server
 * storage on this server, and every condition that keeps them off (#3632).
 *
 * The conditions are listed in the order of `OWN_CONNECTIONS_UNMET`: the agent's holds as the
 * agent decides them (governance, the cluster access review, a sign-in mode other than local or
 * oidc), custom connections switched off, storage kept only in the browser, and the
 * `LIBREDB_AI_ON_USER_CONNECTIONS` switch off, or its stored value not known. Under governance custom
 * connections are off too, and the governance hold already names that cause, so they are not listed again.
 *
 * Read on every call, so a changed setting is answered at once. `GET /api/connections/policy`
 * reports the answer.
 */
export function ownConnectionsAvailability(): OwnConnectionsAvailability {
  const governed = governanceEnabled();
  const signInMode = authProviderSetting();
  const unmet: OwnConnectionsUnmet[] = [];
  if (governed) unmet.push("GOVERNANCE_HOLD");
  if (accessReviewSwitch() !== "off") unmet.push("ACCESS_REVIEW_HOLD");
  if (signInMode !== "local" && signInMode !== "oidc") unmet.push("SIGN_IN_MODE_HOLD");
  if (!governed && !customConnectionsAllowed()) unmet.push("CUSTOM_CONNECTIONS_OFF");
  if (getStorageProviderType() === "local") unmet.push("STORAGE_LOCAL");
  if (!aiOnUserConnectionsEnabled()) {
    unmet.push(readSetting(USER_CONNECTIONS_AI_ENV).from === "unknown" ? "SETTINGS_UNKNOWN" : "SWITCH_OFF");
  }
  return { available: unmet.length === 0, unmet };
}
