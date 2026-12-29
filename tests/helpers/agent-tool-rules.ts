import { agentToolsNamedIn } from "@libredb/provider-sdk/manifest";
import { STUDIO_OFFERED_TOOL_NAMES, type StudioOfferedToolName } from "@/lib/agent/schema-tools";
import type { AgentToolName } from "@/lib/agent/tools";

/**
 * The tools a rule text tells the model to use: every tool name it contains, except one written as an absence
 * ("there is no inspect_schema", or "No inspect_schema" at a sentence start), which is a rule saying what the run does
 * not hold.
 *
 * The SDK's reading (`agentToolsNamedIn`), the one its validator refuses a declared tool rule, tool description,
 * omission advice or ungrounded planning sentence by, so a rule is read the same way here and at admission; tests/unit/lib/agent/tool-offer-census.test.ts holds the SDK's tool names equal to
 * `AGENT_TOOL_DEFINITIONS`' names, which makes each answer an `AgentToolName`.
 *
 * The names Studio offers beside a workflow's own list (`STUDIO_OFFERED_TOOL_NAMES`) are read by the same rule, because
 * the SDK's reading knows only its own list: without them a rule that names `search_schema` in a run that does not hold
 * it would stay green.
 *
 * Shared by the per-language census in `tests/unit/lib/agent/tool-offer-census.test.ts` and the per-engine contract in
 * `tests/unit/lib/agent/engine-pack-contract.test.ts`, so the two read a rule text the same way.
 */
export const toolsNamedIn = (rules: string): (AgentToolName | StudioOfferedToolName)[] => [
  ...agentToolsNamedIn(rules),
  ...STUDIO_OFFERED_TOOL_NAMES.filter((name) => new RegExp(`(?<!\\b[Nn][Oo] )\\b${name}\\b`).test(rules)),
];
