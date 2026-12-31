import { switchValue } from "@/lib/config/switch-value";
import { logger } from "@/lib/logger";
import { readSetting, type SettingSource } from "@/lib/settings/values";

/**
 * Whether Agent, Plan and MCP may use a connection a signed-in user keeps in Studio's server storage
 * (`LIBREDB_AI_ON_USER_CONNECTIONS`, #3632). Off by default: an operator turns it on.
 *
 * Read on every call, never cached, from the environment and then the stored settings, so a change
 * is answered at once. A stored value that is not known keeps the switch off; availability names that
 * apart from a switch that is off. The spellings are those of `ALLOW_CUSTOM_CONNECTIONS`, read by the same parser
 * (`switchValue`), with the opposite default: unset or empty is off; "true", "1", "on" and "yes"
 * turn it on; "false", "0", "off" and "no" keep it off. Anything else FAILS CLOSED: it keeps the
 * switch off and logs an error once per process naming the accepted values.
 *
 * The switch is one of the conditions `ownConnectionsAvailability`
 * (`src/lib/own-connections/availability.ts`) reads; `GET /api/connections/policy` reports them.
 */

export const USER_CONNECTIONS_AI_ENV = "LIBREDB_AI_ON_USER_CONNECTIONS";

// Read on every request that reaches a user's connection, so an unrecognised value logs at most
// once per process rather than once per request.
let unrecognizedValueLogged = false;

/** Test seam: clears the log-once latch so each case observes a fresh process. */
export function resetUserConnectionsAiWarning(): void {
  unrecognizedValueLogged = false;
}

// One template literal, never a concatenation across lines: bun's line coverage under-counts the
// continuation lines of a message built that way.
const unrecognizedValueMessage = (raw: string): string =>
  `Unrecognized LIBREDB_AI_ON_USER_CONNECTIONS value "${raw}"; Agent, Plan and MCP stay off for user connections. Accepted values: "true", "1", "on" or "yes" to turn them on, "false", "0", "off" or "no" to keep them off`;

export function aiOnUserConnectionsEnabled(source: SettingSource = readSetting): boolean {
  const reading = source(USER_CONNECTIONS_AI_ENV);
  if (!("text" in reading)) return false;
  const raw = reading.text;
  const value = switchValue(raw);
  if (value !== "unrecognized") return value === "on";
  if (!unrecognizedValueLogged) {
    unrecognizedValueLogged = true;
    logger.error(unrecognizedValueMessage(raw), undefined, { route: "user-connections-ai" });
  }
  return false;
}
