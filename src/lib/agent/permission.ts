/**
 * What a permission opens (#3890): the mode and the workflow a question is recorded under. The run's own record is what
 * every later decision reads, so a permission is turned into the two here, once, when the run is opened.
 */
import type { AgentPermission, AgentRunMode, AgentRunWorkflowType } from "./types";

export const AGENT_PERMISSIONS: Readonly<
  Record<AgentPermission, { readonly mode: AgentRunMode; readonly workflowType: AgentRunWorkflowType }>
> = Object.freeze({
  "read-data": Object.freeze({ mode: "agent", workflowType: "investigation" }),
  "suggest-only": Object.freeze({ mode: "planning", workflowType: "investigation" }),
  "server-activity": Object.freeze({ mode: "agent", workflowType: "operations" }),
});

export const isAgentPermission = (value: unknown): value is AgentPermission =>
  typeof value === "string" && Object.hasOwn(AGENT_PERMISSIONS, value);
