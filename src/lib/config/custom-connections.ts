import { switchValue } from "@/lib/config/switch-value";
import { governanceEnabled } from "@/lib/governance/config";
import { logger } from "@/lib/logger";

/**
 * Whether a signed-in session may open a database connection it supplies itself
 * (`ALLOW_CUSTOM_CONNECTIONS`), rather than only the connections the operator seeded.
 *
 * WHY A SWITCH. Studio connects from wherever it runs, so a connection a user types in reaches
 * every host that network reaches. On a laptop that is the user's own business. In a container
 * that shares an overlay network with other services, a platform's or a cluster namespace's, it
 * is a pivot: any account that can sign in can open a connection to the platform's own database
 * or its control plane by service name. An operator who seeds every database the users need
 * switches custom connections off and closes that path on the server.
 *
 * Read on every call, never cached, so a test or a supervisor that changes the environment is
 * answered at once. Spellings follow the product's other flags: unset or empty is the default
 * (on); "false", "0", "off" and "no", trimmed and in any letter case, switch it off; "true", "1",
 * "on" and "yes" keep it on. One pair of matching surrounding quotes, single or double, is
 * stripped first, because an env file can keep them; `switchValue` (`src/lib/config/switch-value.ts`)
 * reads these spellings for every on/off switch. Anything else FAILS CLOSED: it switches
 * custom connections off and logs an error once per process naming the accepted values, so an
 * operator who meant to switch them off never leaves them open by a typo or a stray quote.
 *
 * Governance mode (`GOVERNANCE_SOURCE`, docs/GOVERNANCE.md) serves the connections of the
 * governance source only, so custom connections are off under it whatever the variable says. The
 * boot preflight refuses a value that keeps them on; answering off here as well holds the refusal
 * on a server whose preflight was bypassed.
 *
 * The rule is enforced in `resolveServedConnection`
 * (`src/lib/seed/resolve-connection.ts`), the one place an inline connection becomes a provider's
 * input; `GET /api/connections/policy` reports it
 * to the editor so the editor stops offering what the server would refuse. The agent runtime and the MCP endpoint
 * never take a connection from the request; with the switch off they also lose each user's own stored
 * connections (`ownConnectionsAvailability`, `src/lib/own-connections/availability.ts`).
 */

/** The sentence every refusal carries, on every route that builds a provider. */
export const CUSTOM_CONNECTIONS_DISABLED_MESSAGE = "Custom connections are disabled on this server";

// The resolve runs on every request that carries an inline connection, so an unrecognised
// value must log at most once per process rather than once per request.
let unrecognizedValueLogged = false;

/** Test seam: clears the log-once latch so each case observes a fresh process. */
export function resetCustomConnectionsWarning(): void {
  unrecognizedValueLogged = false;
}

// One template literal, never a concatenation across lines: bun's line coverage under-counts
// the continuation lines of a message built that way.
const unrecognizedValueMessage = (raw: string): string =>
  `Unrecognized ALLOW_CUSTOM_CONNECTIONS value "${raw}"; custom connections are switched off. Accepted values: "false", "0", "off" or "no" to switch them off, "true", "1", "on" or "yes" to keep them on`;

export function customConnectionsAllowed(): boolean {
  if (governanceEnabled()) return false;
  const raw = process.env.ALLOW_CUSTOM_CONNECTIONS ?? "";
  const value = switchValue(raw);
  if (value === "unset" || value === "on") return true;
  if (value === "off") return false;
  if (!unrecognizedValueLogged) {
    unrecognizedValueLogged = true;
    logger.error(unrecognizedValueMessage(raw), undefined, { route: "custom-connections" });
  }
  return false;
}
