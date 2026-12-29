/** What the agent may do on one connection, and why it may not do the rest (#3891). */
import { operationsWorkflowOpens } from "@/lib/agent/agent-manifest";
import { railLanguageOf } from "@/lib/agent/posture";
import type { AgentPermission } from "@/lib/agent/types";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import { readsUnavailable, WRITES_AND_YOU_RUN } from "./copy";
import { PERMISSIONS } from "./permission-labels";

export interface PermissionChoice {
  readonly permission: AgentPermission;
  readonly name: string;
  readonly body: string;
  readonly available: boolean;
}

const choice = (permission: AgentPermission): PermissionChoice => ({
  permission,
  ...PERMISSIONS[permission],
  available: true,
});

/**
 * The choices on `engine`, the first available one being the default. An engine that is read only through what its
 * server reports offers that; one that is not read at all says so where the reading would stand.
 */
export function permissionChoices(engine: ClientEngine, connection: string): readonly PermissionChoice[] {
  const reads = railLanguageOf(engine) !== null && engine.grants.agentExecution;
  if (reads) return [choice("read-data"), choice("suggest-only")];
  const unavailable: PermissionChoice = {
    ...choice("read-data"),
    body: `${readsUnavailable(connection)} ${WRITES_AND_YOU_RUN}`,
    available: false,
  };
  const activity = operationsWorkflowOpens(engine) ? [choice("server-activity")] : [];
  return [unavailable, ...activity, choice("suggest-only")];
}

/** The permission a question goes with: the one that was chosen where it is available here, else the default. */
export function permissionInForce(
  choices: readonly PermissionChoice[],
  ...chosen: readonly (AgentPermission | null | undefined)[]
): AgentPermission {
  const available = choices.filter((option) => option.available).map((option) => option.permission);
  return chosen.find((permission) => permission != null && available.includes(permission)) ?? available[0];
}
