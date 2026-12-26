/**
 * The two switches an administrator can turn while questions are being answered: the agent's own, and the one for AI on
 * the connections people keep on the server.
 *
 * A switch that is known to be off ends the work under way too, before its next request to the model and before its
 * next statement. A stored value that is not known stops no question that began while it was known, and begins none.
 */
import { RefusedBeforeSendError } from "@/lib/db/errors";
import { USER_CONNECTIONS_AI_ENV } from "@/lib/config/user-connections-ai";
import { ownConnectionsAvailability } from "@/lib/own-connections/availability";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import type { EditableSettingName } from "@/lib/settings/definitions";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { readSetting, settingsUpToDate } from "@/lib/settings/values";
import { AGENT_ENABLED_ENV, isAgentSwitchedOff } from "./config";
import type { AgentRunStopReason } from "./types";

/** How a run ends that one of the switches ended. */
export type AgentSwitchedOff = Extract<AgentRunStopReason, "agent-switched-off" | "own-connections-switched-off">;

const SAYS: Readonly<Record<AgentSwitchedOff, string>> = {
  "agent-switched-off": "An administrator switched the agent off, so the question is not answered further.",
  "own-connections-switched-off":
    "An administrator switched AI on people's own connections off, so the question is not answered further.",
};

/** Raised in place of a request to the model or of a session on the run's connection. */
export class AgentSwitchedOffError extends RefusedBeforeSendError {
  constructor(readonly stopReason: AgentSwitchedOff) {
    super(SAYS[stopReason]);
    this.name = "AgentSwitchedOffError";
    Object.setPrototypeOf(this, AgentSwitchedOffError.prototype);
  }
}

/** The switch that ends a run on this connection, or null. */
export function switchedOff(connectionId: string): AgentSwitchedOff | null {
  if (isAgentSwitchedOff()) return "agent-switched-off";
  if (!isOwnConnectionId(connectionId)) return null;
  return ownConnectionsAvailability().unmet.includes("SWITCH_OFF") ? "own-connections-switched-off" : null;
}

/**
 * Asked before a request to the model and before a session on the run's connection. It has the stored settings checked.
 *
 * @throws AgentSwitchedOffError where one of the switches ends a run on this connection.
 */
export async function refuseSwitchedOff(connectionId: string): Promise<void> {
  await settingsUpToDate();
  const off = switchedOff(connectionId);
  if (off !== null) throw new AgentSwitchedOffError(off);
}

/** The sentence of the switch that is not known, so that no work on this connection begins, or null. */
export function unknownSwitch(connectionId: string): string | null {
  const names: readonly EditableSettingName[] = isOwnConnectionId(connectionId)
    ? [AGENT_ENABLED_ENV, USER_CONNECTIONS_AI_ENV]
    : [AGENT_ENABLED_ENV];
  for (const name of names) {
    const reading = readSetting(name);
    if (reading.from === "unknown") return unknownSettingSentence(name, reading.reason);
  }
  return null;
}
