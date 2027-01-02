/**
 * What an engine's grants let the agent do there, read for the panel and said by the start route.
 *
 *  - **For the panel:** `railLanguageOf` reads an engine's granted statement language from its catalog entry, which the
 *    permission menu and the composer's attachments read. A language declared as data has its words in that entry
 *    (`agentRail`), which the server composes with `agentRailOf`.
 *  - **For the start route:** `startRefusalSentence` words the refusal of a run the engine cannot serve.
 *
 * **Client-safe imports only**: types, the agent manifest, the module languages' client facets and the policy constants.
 * A provider module here would drag its database driver toward a bundle that must not have it, which is the rule the
 * review record's docblock in `src/lib/db/claim-grants.ts` records.
 *
 * **Every engine name and every number is DERIVED**, from the catalog and from the policy rows. Not one is typed as a
 * literal, and not one is a count (#425): each of these sentences names a set the server decides.
 */

import {
  type AgentEngine,
  type AgentModuleLanguageId,
  type AgentWorkflowAvailability,
  noStatementSessionSentence,
  notReviewedSentence,
  operationsWorkflowOpens,
} from "@/lib/agent/agent-manifest";
import { namedList } from "@/lib/agent/engine-support";
import type { ClientAgentRail, ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import {
  type AgentClientPacks,
  grantedAgentStatementLanguage,
  MODULE_CLIENT_PACKS,
} from "@/lib/agent/languages/client";
import type { AgentPostureCopy } from "@/lib/agent/languages/pack";

/**
 * The per-statement bounds the agent's queries run under, taken from one policy row: the figures a declared language's
 * words are filled with.
 *
 * One row and not a fold, because the words are composed with no workflow in hand. `workflowBudget()` writes
 * `statementTimeoutMs` and `maxResultRows` once for every row and varies only the per-run ceilings, so one row's figures
 * are every row's figures, and the test asserts exactly that: a row that ever varied them fails CI rather than quietly
 * making the words wrong for one workflow.
 */
const STATEMENT_BOUNDS = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets;

/**
 * The engines the agent can run queries on: the display names of the engines of `catalog` whose grants hold agent
 * execution, in the catalog's order. The start route reads it over the client catalog it serves (`servedClientCatalog`
 * in src/lib/catalog/served-client-catalog.ts), a served package engine's included.
 */
export function agentExecutionEngineNames(catalog: ClientCatalog): readonly string[] {
  return catalog.engines.filter((engine) => engine.grants.agentExecution).map((engine) => engine.client.displayName);
}

/**
 * How the panel reads an engine's granted statement language: a module language, whose client facet is Studio's
 * code (`MODULE_CLIENT_PACKS`), or a language declared as data, whose reads words its engine's catalog entry carries, with
 * its plan posture's words where the language states them.
 */
export type RailLanguage =
  | { readonly module: AgentModuleLanguageId }
  | {
      readonly module: null;
      readonly id: string;
      readonly reads: AgentPostureCopy;
      readonly plan?: AgentPostureCopy;
    };

/** Whether `language` names a module language, the languages whose client facets the browser holds. */
function isModuleLanguage(language: string): language is AgentModuleLanguageId {
  return Object.hasOwn(MODULE_CLIENT_PACKS, language);
}

/**
 * The panel's reading of `engine`'s granted statement language, from its catalog entry: null where it is granted none, a
 * module language by its id, and a language declared as data with the words its entry carries (`agentRail`).
 *
 * @throws {Error} Naming the engine and the language, where the grant names no module language and the entry carries
 *   no rail words: a host defect of the catalog's composition, which composes words for every such grant.
 */
export function railLanguageOf(engine: ClientEngine): RailLanguage | null {
  const granted = engine.grants.statementLanguage;
  if (granted === null) return null;
  if (isModuleLanguage(granted)) return { module: granted };
  if (engine.agentRail === null) {
    throw new Error(
      `${engine.id} is granted the statement language ${JSON.stringify(granted)}, which is no module language, and its engine catalog entry carries no agent rail words: a host defect of the catalog's composition.`,
    );
  }
  const { reads, plan } = engine.agentRail;
  return plan === undefined ? { module: null, id: granted, reads } : { module: null, id: granted, reads, plan };
}

/**
 * The agent rail's words `engine` is served for its granted statement language, composed from the registry `packs`
 * that granted it (the server's `servedClientPacks()`, as the server's client catalog hands it): null where the
 * engine is granted no language or a module language, whose words the browser holds as Studio's code; for a declared
 * language, the reads arm's words of its facet filled with `STATEMENT_BOUNDS`, its plan arm's words where its facet
 * has one (the language's data states a plan posture), and the words of the curated readings it states where it states
 * one (`readingWords`, by reference, frozen by its composer), frozen. A language that states none of the last two carries
 * no `plan` or `readings` member, so its entry is the one it was before a language could state one.
 *
 * @throws {Error} `agentLanguageOfGrant`'s, naming the engine and the language, where `packs` holds no facet for the
 *   granted language.
 */
export function agentRailOf(
  engine: { readonly id: string; readonly grants: Pick<EngineGrants, "statementLanguage"> },
  packs: AgentClientPacks,
): ClientAgentRail | null {
  const language = grantedAgentStatementLanguage(engine, packs);
  if (language === null || isModuleLanguage(language)) return null;
  const pack = packs[language];
  const reads = pack.posture.reads(STATEMENT_BOUNDS);
  const plan = pack.posture.plan?.();
  return Object.freeze({
    reads: Object.freeze({ qualifier: reads.qualifier, title: reads.title, body: reads.body }),
    ...(plan === undefined
      ? {}
      : { plan: Object.freeze({ qualifier: plan.qualifier, title: plan.title, body: plan.body }) }),
    ...(pack.readingWords === undefined ? {} : { readings: pack.readingWords }),
  });
}

/**
 * The refusal of a statement-sending run on an engine with no statement language, naming it, the engines the agent
 * runs them on, `executingEngines` (`agentExecutionEngineNames`), and the ways forward that remain on it: the operations
 * workflow only where it opens, `operationsOpens` (`operationsWorkflowOpens`), as `notReviewedSentence` names it.
 */
export function noAdapterSentence(
  engineLabel: string,
  operationsOpens: boolean,
  executingEngines: readonly string[],
): string {
  const executing =
    executingEngines.length === 0
      ? ", and no engine in use on this server has one"
      : `: ${namedList(executingEngines)}`;
  const refusal = `The agent runs queries only where the provider implements a read-only path under a boundary it declares${executing}. On ${engineLabel} a question that reads data is refused before anything is sent.`;
  return operationsOpens
    ? `${refusal} "Reads server activity" still works here, because it sends no query: it takes the operational readings this engine offers the agent. "Only suggests queries" works on every engine.`
    : `${refusal} "Only suggests queries" works on every engine.`;
}

/**
 * The sentence the start route refuses a run with where `workflowAvailability` is closed on `engine`, its engine
 * record, naming the engine by the record's display name and the operations workflow only where it opens: the
 * no-adapter sentence for an engine with no language, naming the engines `catalog` grants agent execution, the
 * not-reviewed sentence, the no-statement-session sentence, and the manifest's own sentence for a missing variant or an
 * unmet requirement.
 */
export function startRefusalSentence(
  availability: Extract<AgentWorkflowAvailability, { open: false }>,
  engine: AgentEngine & { readonly displayName: string },
  catalog: ClientCatalog,
): string {
  const operationsOpens = operationsWorkflowOpens(engine);
  switch (availability.cause) {
    case "no-adapter":
      return noAdapterSentence(engine.displayName, operationsOpens, agentExecutionEngineNames(catalog));
    case "not-reviewed":
      return notReviewedSentence(engine.displayName, operationsOpens);
    case "no-statement-session":
      return noStatementSessionSentence(engine.displayName);
    default:
      return availability.sentence;
  }
}
