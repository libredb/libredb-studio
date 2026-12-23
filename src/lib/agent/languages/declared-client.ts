/**
 * The client facet of a statement language an engine declares as data (`statementLanguageData.agent` of its
 * declaration), composed from the language's declared text, so the language needs no module of its own under
 * `languages/<id>/`. Its server facet is `declared-server.ts`'s and its MCP facet `declared-mcp.ts`'s; the registries
 * in `server.ts` and `index.ts` hold the first two, and `mcp.ts` the third, beside the module languages.
 *
 * Client-safe: it imports the SDK's types, never its validator, the leaf `workflow-tool-sets.ts`, `declared-words.ts`
 * and types. A registry with declared languages is composed on the server (`declared-registry.ts`), and a declared
 * language's words reach the browser in its engine's catalog entry (`agentRail`); no browser module loads this one:
 * the timeline (src/components/agent/timeline.ts) fills the declared reading words of that entry with `fillAgentText`
 * of `declared-words.ts`, the one filler of declared texts, and reads a stored card with its `readDeclaredCardEvent`.
 *
 * Studio fixes everything a declared request language's client facet holds besides its words and three members its
 * text may state, each composed here and nowhere else: the investigation's plan deliverable (`planDeliverable`, prose
 * or, absent, the SQL variant's), a plan arm of the posture (`posture.plan`, its words filled with no value, or,
 * where the SDK composes it as null since the text leaves it out, none, so the shared plan posture holds), and the data analysis group (`dataAnalysis`), which offers
 * the `data-analysis` variant, or, absent, no such variant at all. The rest is fixed: its argument is `statement`; it
 * has no advice keys; its variants are `investigation`, offered `run_read_query` and `compose_report`, with no narrowed
 * extras, no auto-execute, no requirement and the verifier `agent-investigation.1`, `operations`
 * (`OPERATIONS_VARIANT`), and, where the group is stated, `data-analysis`, offered `run_read_query`, `present_answer`
 * and `compose_report`, keeping `present_answer` when narrowed, with no auto-execute, no requirement, the verifier
 * `agent-data-analysis.1` and the plan deliverable the group's `planStatement` names, or, absent, the SQL variant's;
 * it has no plan estimate, evidence event spec, shortfall sentence, reading refusal headline or requirement in the
 * module languages' members, the words of the curated readings it states being `readingWords`, data the server carries
 * to the browser in the engine's catalog entry; and its posture has the reads arm and the hand-over terms, and no widened
 * arm.
 *
 * Each curated reading the language offers (`offeredDeclaredReadings`: every reading it states) adds the variant of its
 * workflow (`workflow.type`), offered `run_read_query`, the reading's own tool and `compose_report`, keeping the
 * reading's tool when narrowed, with its declared classifier description and objective, the plan deliverable its
 * `workflow.planStatement` names, or, absent, the SQL variant's, no auto-execute, no requirement, and its declared goal
 * rule's verifier, which the declared goal rules judge (`./declared-verifiers.ts`). The variant of the reading the
 * language's recommendation card names is also offered `recommend_change`, before `compose_report`, and keeps it when
 * narrowed, so the card is offered in that workflow and in no other (`./declared-card.ts` composes it). The reading's
 * tool is executed by `./declared-execution.ts`, never by a language's arm.
 *
 * Each text is written as declared: a string as it stands, and a list of parts joined with nothing between them, each
 * fill replaced by the value Studio hands for that text. The values each text takes are the SDK's `AGENT_TEXT_FILLS`,
 * which the types below read, so a text the SDK fills and this module does not hand a value for does not compile:
 * rows, the most rows a read answers; seconds, the most seconds a read runs; noun, the inventory's word for one of its
 * objects; allowed, the most rows a refused read may ask for.
 */
import type {
  AGENT_TEXT_FILLS,
  ComposedAgentCuratedReading,
  ComposedAgentLanguageText,
  ComposedAgentTextPosture,
  AgentReadingTimeline,
  AgentRecommendationCard,
  AgentText,
  AgentTextDataAnalysis,
  ComposedStatementLanguageAgent,
  ComposedStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import type {
  ClientAgentCardWords,
  ClientAgentEventWords,
  ClientAgentReadingWords,
} from "@/lib/catalog/client-catalog";
import type { AgentDeclaredLanguageId, AgentVariantRequirement, AgentWorkflowVariant } from "../agent-manifest";
import type { AgentDeclaredVerifierId } from "../goal-verifier";
import type { AgentCoreToolName, AgentDeclaredToolName, AgentToolName } from "../tools";
import { OPERATIONS_VARIANT } from "../workflow-tool-sets";
import { fillAgentText } from "./declared-words";
import type { AgentLanguageClientPack, AgentPostureCopy, StatementBudgets } from "./pack";

/** The texts of an agent text, by group and name, with the names of the values Studio fills into each. */
type AgentTextFills = typeof AGENT_TEXT_FILLS;

/** The values text `Name` of group `Group` is filled with: exactly the names the SDK lists for it, each a string. */
type AgentTextFillValues<Group extends keyof AgentTextFills, Name extends keyof AgentTextFills[Group]> = {
  readonly [Fill in AgentTextFills[Group][Name] extends readonly (infer Each extends string)[] ? Each : never]: string;
};

/** A statement language an engine's declaration states agent data for: its branded name and its agent part. */
export interface DeclaredAgentLanguage {
  readonly id: AgentDeclaredLanguageId;
  readonly agent: ComposedStatementLanguageAgent;
}

/**
 * The statement languages `declared` states an agent part for, in its order, each with its name branded as a declared
 * language: data with no agent part is no agent language and is left out. Read through `composeDeclaredLanguages` in
 * `declared-registry.ts`, by the server's registries once per installed catalog, on the data that catalog grants its
 * served engines.
 *
 * @throws {Error} Naming the language, where a declared name is one of `modules`, the module languages this build
 * holds (a language whose module was not deleted when its data was written), or where two data state one name. Each is
 * a host defect, never a precedence.
 */
export function declaredAgentLanguages(
  declared: readonly ComposedStatementLanguageData[],
  modules: readonly string[],
): readonly DeclaredAgentLanguage[] {
  const languages: DeclaredAgentLanguage[] = [];
  for (const { name, agent } of declared) {
    if (agent === null) continue;
    const named = JSON.stringify(name);
    if (modules.includes(name)) {
      throw new Error(
        `The statement language ${named} is declared as data and is also a module language of this build.`,
      );
    }
    if (languages.some(({ id }) => id === name))
      throw new Error(`The statement language ${named} is declared as data twice.`);
    languages.push(Object.freeze({ id: name as AgentDeclaredLanguageId, agent }));
  }
  return Object.freeze(languages);
}

/** The groups of an agent text that every text states: each group of the SDK's table but the optional `dataAnalysis`. */
type RequiredTextGroup = Exclude<keyof AgentTextFills, "dataAnalysis">;

/** Text `name` of group `group` of `text`, filled with `values`, the values the SDK lists for that text. */
export function filledText<Group extends RequiredTextGroup, Name extends keyof AgentTextFills[Group]>(
  text: ComposedAgentLanguageText,
  group: Group,
  name: Name,
  values: AgentTextFillValues<Group, Name>,
): string {
  const texts = text[group] as unknown as Readonly<Record<Name, AgentText>>;
  return fillAgentText(texts[name], values);
}

/**
 * Text `name` of the data analysis group `group`, one a text states, filled with `values`, the values the SDK lists for
 * that text: none, so a text of the group that names a fill throws as `fillAgentText` does.
 */
export function filledAnalysisText<Name extends keyof AgentTextFills["dataAnalysis"]>(
  group: AgentTextDataAnalysis,
  name: Name,
  values: AgentTextFillValues<"dataAnalysis", Name>,
): string {
  return fillAgentText(group[name], values);
}

/** The values the posture's texts are filled with: the run's rows and seconds per read. */
function budgetValues(bounds: StatementBudgets): AgentTextFillValues<"posture", "body"> {
  return { rows: String(bounds.maxResultRows), seconds: String(bounds.statementTimeoutMs / 1000) };
}

/** The plan posture `plan` states, written with no value to fill, or null where it states none. */
function declaredPlanPosture(plan: ComposedAgentTextPosture["plan"]): AgentPostureCopy | null {
  if (plan === null) return null;
  return Object.freeze({
    qualifier: fillAgentText(plan.qualifier, {}),
    title: fillAgentText(plan.title, {}),
    body: fillAgentText(plan.body, {}),
  });
}

/**
 * The tools a declared language's `investigation` offers, in their order: its client variant's `tools` and its server
 * facet's list (`declared-server.ts`), the same array.
 */
export const DECLARED_INVESTIGATION_TOOLS: readonly AgentCoreToolName[] = Object.freeze<AgentCoreToolName[]>([
  "run_read_query",
  "compose_report",
]);

/** The tools a declared language's `data-analysis` offers, in their order, read as `DECLARED_INVESTIGATION_TOOLS` is. */
export const DECLARED_ANALYSIS_TOOLS: readonly AgentCoreToolName[] = Object.freeze<AgentCoreToolName[]>([
  "run_read_query",
  "present_answer",
  "compose_report",
]);

/**
 * The tools the workflow of a curated reading a declared language offers, in their order, frozen: `run_read_query`,
 * the reading's own `tool`, `recommend_change` where `carded`, the reading the language's recommendation card names,
 * and `compose_report`. One rule for both facets: the client variant hands the tool's name, the server facet its
 * definition.
 */
export function declaredReadingTools<Tool>(tool: Tool, carded: boolean): readonly (AgentCoreToolName | Tool)[] {
  const card: AgentCoreToolName[] = carded ? ["recommend_change"] : [];
  return Object.freeze<(AgentCoreToolName | Tool)[]>(["run_read_query", tool, ...card, "compose_report"]);
}

/** The `data-analysis` variant of a declared language whose text states the data analysis group `group`, frozen. */
function declaredAnalysisVariant(group: AgentTextDataAnalysis): AgentWorkflowVariant {
  return Object.freeze({
    tools: DECLARED_ANALYSIS_TOOLS,
    narrowedExtras: Object.freeze<AgentToolName[]>(["present_answer"]),
    classifierDescription: filledAnalysisText(group, "classifierDescription", {}),
    objective: filledAnalysisText(group, "objective", {}),
    planDeliverable:
      group.planStatement === undefined
        ? "inherits"
        : Object.freeze({ kind: "statement" as const, noun: group.planStatement }),
    canAutoExecute: false,
    requires: Object.freeze<AgentVariantRequirement[]>([]),
    verifier: "agent-data-analysis.1",
  });
}

/**
 * The curated readings agent mode offers on a declared language whose agent part is `agent`, in their order: every
 * reading it states, none where it states none, the one its recommendation card names offered with the card. The one
 * rule of which readings are offered, read by the client facet's variants (`composeDeclaredClientPack`), the server
 * facet's tool definitions and rules (`declared-server.ts`) and the run loop's reading tools (`declared-execution.ts`)
 * alike.
 */
export function offeredDeclaredReadings(agent: ComposedStatementLanguageAgent): readonly ComposedAgentCuratedReading[] {
  return Object.freeze([...(agent.readings ?? [])]);
}

/**
 * The variant of the workflow of `reading`, a curated reading a declared language offers, frozen; offered
 * `recommend_change` too where `carded`, the reading the language's recommendation card names.
 */
function declaredReadingVariant(reading: ComposedAgentCuratedReading, carded: boolean): AgentWorkflowVariant {
  const tool = reading.tool.name as AgentDeclaredToolName;
  const { workflow } = reading;
  const card: AgentToolName[] = carded ? ["recommend_change"] : [];
  return Object.freeze({
    tools: declaredReadingTools(tool, carded),
    narrowedExtras: Object.freeze<AgentToolName[]>([tool, ...card]),
    classifierDescription: fillAgentText(workflow.classifierDescription, {}),
    objective: fillAgentText(workflow.objective, {}),
    planDeliverable:
      workflow.planStatement === undefined
        ? "inherits"
        : Object.freeze({ kind: "statement" as const, noun: workflow.planStatement }),
    canAutoExecute: false,
    requires: Object.freeze<AgentVariantRequirement[]>([]),
    verifier: reading.goal.verifier as AgentDeclaredVerifierId,
  });
}

/** The words of one event a curated reading writes, by its timeline texts and the reading's input fields. */
function eventWords(reading: ComposedAgentCuratedReading, timeline: AgentReadingTimeline): ClientAgentEventWords {
  return Object.freeze({
    fields: Object.freeze(reading.input.map(({ name }) => name)),
    headline: timeline.headline,
    detail: timeline.detail,
  });
}

/** The words of `card`, a recommendation card a declared language states, frozen. */
function declaredCardWords(card: AgentRecommendationCard): ClientAgentCardWords {
  return Object.freeze({
    change: card.change,
    fields: card.fields,
    headline: card.timeline.headline,
    caveat: card.timeline.caveat,
    quoted: card.timeline.quoted,
  });
}

/**
 * The words of `stated`, the curated readings a declared language states, frozen, by their stored spellings: each
 * reading's evidence event and the events of its refusals with their timeline texts, its refusals' headlines and its
 * shortfalls' sentences, each as declared; and the words of `card`, its recommendation card, where it states one.
 */
function declaredReadingWords(
  stated: readonly ComposedAgentCuratedReading[],
  card: AgentRecommendationCard | undefined,
): ClientAgentReadingWords {
  const evidence: [string, ClientAgentEventWords][] = [];
  const refusalEvents: [string, ClientAgentEventWords][] = [];
  const refusalHeadlines: [string, AgentText][] = [];
  const shortfalls: [string, AgentText][] = [];
  for (const reading of stated) {
    evidence.push([reading.evidence.event, eventWords(reading, reading.evidence.timeline)]);
    for (const { code, headline, event } of reading.refusals) {
      refusalHeadlines.push([code, headline]);
      if (event !== undefined) refusalEvents.push([event.kind, eventWords(reading, event.timeline)]);
    }
    for (const shortfall of Object.values(reading.goal.shortfalls)) {
      if (shortfall !== undefined) shortfalls.push([shortfall.id, shortfall.sentence]);
    }
  }
  return Object.freeze({
    evidence: Object.freeze(Object.fromEntries(evidence)),
    refusalEvents: Object.freeze(Object.fromEntries(refusalEvents)),
    refusalHeadlines: Object.freeze(Object.fromEntries(refusalHeadlines)),
    shortfalls: Object.freeze(Object.fromEntries(shortfalls)),
    ...(card === undefined ? {} : { card: declaredCardWords(card) }),
  });
}

/**
 * The client facet of a declared language whose text is `text`, frozen, with a variant of the workflow of each of
 * `readings`, the curated readings it offers (`offeredDeclaredReadings`), none where absent, the one `card`, its
 * recommendation card, names offered `recommend_change` too; and the words of `stated`, the curated readings it states,
 * and of the card (`readingWords`), present exactly where it states a reading.
 */
export function composeDeclaredClientPack(
  text: ComposedAgentLanguageText,
  readings: readonly ComposedAgentCuratedReading[] = [],
  stated: readonly ComposedAgentCuratedReading[] = readings,
  card?: AgentRecommendationCard,
): AgentLanguageClientPack {
  const plan = declaredPlanPosture(text.posture.plan);
  const reads = (bounds: StatementBudgets): AgentPostureCopy => {
    const values = budgetValues(bounds);
    return {
      qualifier: filledText(text, "posture", "qualifier", values),
      title: filledText(text, "posture", "title", values),
      body: filledText(text, "posture", "body", values),
    };
  };
  return Object.freeze({
    copy: Object.freeze({
      subject: filledText(text, "copy", "subject", {}),
      noun: filledText(text, "copy", "noun", {}),
      // A language declared as data names its unit and no word for the text of one, so the unit stands for both.
      written: filledText(text, "copy", "noun", {}),
      argument: "statement",
      writes: filledText(text, "copy", "writes", {}),
      reached: filledText(text, "copy", "reached", {}),
      defect: filledText(text, "copy", "defect", {}),
      adviceKeys: Object.freeze([]),
    }),
    variants: Object.freeze({
      investigation: Object.freeze({
        tools: DECLARED_INVESTIGATION_TOOLS,
        narrowedExtras: Object.freeze<AgentToolName[]>([]),
        classifierDescription: filledText(text, "investigation", "classifierDescription", {}),
        objective: filledText(text, "investigation", "objective", {}),
        planDeliverable:
          text.investigation.planDeliverable === "prose" ? Object.freeze({ kind: "prose" as const }) : "inherits",
        canAutoExecute: false,
        requires: Object.freeze<AgentVariantRequirement[]>([]),
        verifier: "agent-investigation.1",
      }),
      operations: OPERATIONS_VARIANT,
      ...(text.dataAnalysis === undefined ? {} : { "data-analysis": declaredAnalysisVariant(text.dataAnalysis) }),
      ...Object.fromEntries(
        readings.map((reading) => [
          reading.workflow.type,
          declaredReadingVariant(reading, reading.id === card?.reading),
        ]),
      ),
    }),
    planEstimateOperation: null,
    shortfallSentences: Object.freeze({}),
    readingRefusalHeadlines: Object.freeze({}),
    ...(stated.length === 0 ? {} : { readingWords: declaredReadingWords(stated, card) }),
    posture: Object.freeze({
      reads,
      handoverTerms: (bounds: StatementBudgets) => filledText(text, "posture", "handover", budgetValues(bounds)),
      ...(plan === null ? {} : { plan: () => plan }),
    }),
  } satisfies AgentLanguageClientPack);
}
