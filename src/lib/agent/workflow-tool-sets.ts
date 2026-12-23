/**
 * The tool sets more than one statement language's variants are built from (#1821).
 *
 * A client-safe leaf with type imports only: each language's client pack (`languages/<id>/client.ts`) reads these at
 * module evaluation, and `agent-manifest.ts` reads the client packs, so holding them in the manifest would close the
 * cycle `agent-manifest -> languages/client -> languages/<id>/client -> agent-manifest`.
 */
import type { AgentVariantRequirement, AgentWorkflowVariant } from "./agent-manifest";
import type { AgentCoreToolName, AgentToolName } from "./tools";

/** A variant every tool of which is Studio's own, as a module language's server facet lists it by name. */
type AgentCoreWorkflowVariant = AgentWorkflowVariant & { readonly tools: readonly AgentCoreToolName[] };

/**
 * The tools that read, and all a workflow holds that ends when the model answers in text (#3889): a run of such a
 * workflow under an older rule still gets `compose_report`, from `selectAgentTools`. `inspect_schema` is in the list
 * because the SDK's vocabulary names it, and `offeredTools` in `tools.ts` offers it to no run.
 */
export const READ_TOOLS: readonly AgentCoreToolName[] = Object.freeze<AgentCoreToolName[]>([
  "inspect_schema",
  "run_read_query",
  "inspect_plan",
]);

/** The read-class four every SQL statement workflow that files a report starts from. */
export const READ_CLASS_TOOLS: readonly AgentCoreToolName[] = Object.freeze<AgentCoreToolName[]>([
  ...READ_TOOLS,
  "compose_report",
]);

/**
 * The operations workflow, one variant for every language because it sends no statement at all.
 *
 * Its tools are not built on the read-class four. The two of them that reach a database, `run_read_query`
 * and `inspect_plan`, do so under the `agent-read-only` profile,
 * which the factory grants only to a provider with `queryReadOnly`, and only the engines whose grants hold agent
 * execution (each engine record's `grants.agentExecution`) implement it. Offering either here would reintroduce, tool by tool, the exact
 * engine restriction this workflow exists to escape: the run would open on an engine with no read-only statement
 * path, be offered a tool, call it, and be answered by an acquisition that refuses the engine.
 *
 * `recommend_change` is here and `compare_plans` is not: a comparison names two `inspect_plan` artifacts this run
 * cannot produce, so offering it would be offering a tool that can only ever refuse.
 */
export const OPERATIONS_VARIANT: AgentCoreWorkflowVariant = Object.freeze({
  tools: Object.freeze<AgentCoreToolName[]>(["inspect_operations", "recommend_change", "compose_report"]),
  narrowedExtras: Object.freeze<AgentToolName[]>([]),
  classifierDescription: "how the database is RUNNING right now: connections, waits, blocking, space and index usage",
  objective:
    "Your objective is how this database is RUNNING right now: what is connected to it, what it is spending its time on, what is blocked, and where its space and its indexes are going.",
  planDeliverable: Object.freeze({ kind: "prose" }),
  canAutoExecute: false,
  // An engine that offers agent mode no curated reading would hand this workflow a reading tool with nothing to offer.
  requires: Object.freeze<AgentVariantRequirement[]>(["agent-readings"]),
  verifier: "agent-operations.2",
});
