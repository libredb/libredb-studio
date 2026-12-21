/**
 * The server facet of a statement language an engine declares as data, composed from the language's declared request
 * form and text, so the language needs no module of its own. Its client facet is `declared-client.ts`'s. It reaches
 * `node:crypto`, so it is server only.
 *
 * Studio fixes everything a declared request language's server facet holds besides its words and its form: its read
 * operation is `<language>.query.read`, read by the one generic descriptor
 * (`src/lib/db/operations/declared-language-read.ts`); a model's argument is its text as written (`canonicalText`); a
 * request is admitted by the language's one admission (`composeDeclaredAdmission` there), its declared form and then,
 * where the form names one, its package's reader; its repair identity is the SHA-256 of `<language>:` and the admitted
 * request's identity, the form's or the reader's, or of `<language>-raw:` and the text where the admission refuses it,
 * and the identity is never logged, shown or sent; it overrides `run_read_query`, one definition for the
 * investigation, where the text states the data analysis group the `data-analysis` workflow, and the workflow of each
 * curated reading it offers (`offeredDeclaredReadings`), described by the investigation's declared tool description,
 * whose input is a strict object of a non-empty `statement` and an optional `rationale`; the tools each workflow
 * offers are its client variant's, by the same rules (`declared-client.ts`), in its `workflowTools`; the one tool it
 * defines is each offered reading's own, carried there in that reading's workflow alone, named and described as
 * declared (the description filled with no value), its input composed from the reading's fields and the language's admission, which reads a
 * request field (`declaredReadingInput` in src/lib/db/operations/declared-reading.ts), and its operation `<language>.<reading id>.read`, the reading's generic
 * descriptor (`present_answer` is Studio's own definition); where the language states a recommendation card, the
 * workflow of the reading the card names also overrides `recommend_change` with the card's definition, which carries
 * the card that reads a call of it, composed by `./declared-card.ts` and handed in by its caller, so this composer reaches no provider host and no tool layer; where the language's text request form states
 * an inventory check, its adapter's `inventoryProblem` and `planDraftIdentifiers` are that check's, composed by
 * `./declared-inventory-check.ts` and handed in by its caller, and otherwise it has neither; a plan or a profile is
 * answered with Studio's `ANSWER_NOT_A_DATA_READ`, which its caller hands in; its grounding draws no relation, joins
 * the reason a run is ungrounded and the declared text with a newline, and carries the declared ungrounded planning
 * sentences, a frozen copy, only where the text states them, which a statement plan with no inventory on an engine that
 * is never listed is told in place of the shared no-inventory refusal; its workflow rules are the declared
 * investigation rule, Studio's `OPERATIONS_TOOL_RULE`, where the group is stated, the declared data analysis rule
 * followed by Studio's `AGENT_ANSWER_CONTRACT`, which its caller hands in, and `DATA_ANALYSIS_REPORT_RULE`, one space
 * apart, the close every module language's data analysis rule ends with, and each offered reading's declared workflow
 * rule (`workflow.toolRule`), filled with no value; and it has no shortfall notice of its own: the run loop tells a
 * report held for a reading's declared shortfall that shortfall's declared notice (`declaredShortfallNotice` in
 * `./declared-readings.ts`).
 */
import { createHash } from "node:crypto";
import type { ComposedStatementLanguageAgent } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { DeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import { declaredReadingInput } from "@/lib/db/operations/declared-reading";
import type { AgentInventoryNoun } from "../inventory-noun";
import type { AgentDeclaredReadingOperation, AgentDeclaredToolName, AgentToolDefinition } from "../tools";
import {
  DECLARED_ANALYSIS_TOOLS,
  DECLARED_INVESTIGATION_TOOLS,
  declaredReadingTools,
  filledAnalysisText,
  filledText,
  offeredDeclaredReadings,
} from "./declared-client";
import { fillAgentText } from "./declared-words";
import type { DeclaredCardComposition } from "./declared-card";
import type { DeclaredInventoryCheck } from "./declared-inventory-check";
import type { AgentDeclaredReadOperation, AgentLanguageServerPack, AgentOfferedReading } from "./pack";
import { canonicalText, DATA_ANALYSIS_REPORT_RULE, OPERATIONS_TOOL_RULE } from "./shared";
import { OPERATIONS_VARIANT } from "../workflow-tool-sets";

/** The investigation's statement: one request, and why the model wrote it, accepted and not recorded. */
const DECLARED_STATEMENT_INPUT = z.strictObject({
  statement: z.string().min(1),
  rationale: z.string().optional(),
});

/**
 * The server facet of the declared language `name` whose agent part is `agent`, its requests admitted by `admission`,
 * frozen, answering a plan or a profile with `answerNotADataRead`, closing a stated data analysis rule with
 * `answerContract` (Studio's `AGENT_ANSWER_CONTRACT`, which its caller hands in, so this composer imports nothing of
 * the tool layer, whose closure reaches module languages' refusals) and `DATA_ANALYSIS_REPORT_RULE`, and carrying the
 * text's `writtenIn` and its grounding's `ungroundedPlanning` each only where the text states it; `card` is the
 * composition of the language's recommendation card (`composeDeclaredCard`), handed in exactly where it states one;
 * `inventoryCheck` is the composition of its inventory check (`composeDeclaredInventoryCheck`), handed in exactly where
 * its request form states one.
 *
 * @throws {Error} Naming the language, where `card` is handed in and the language states no card, or is left out and
 *   it states one; or where `inventoryCheck` is handed in and its request form states no check, or is left out and it
 *   states one: a host defect.
 */
export function composeDeclaredServerPack(
  name: string,
  agent: ComposedStatementLanguageAgent,
  answerNotADataRead: string,
  answerContract: string,
  admission: DeclaredAdmission,
  card?: DeclaredCardComposition,
  inventoryCheck?: DeclaredInventoryCheck,
): AgentLanguageServerPack {
  if ((agent.card === undefined) !== (card === undefined)) {
    throw new Error(
      `The statement language ${JSON.stringify(name)} ${agent.card === undefined ? "states no recommendation card and was handed one" : "states a recommendation card and was handed none"}: a host defect.`,
    );
  }
  const statesCheck = agent.request.kind === "text" && agent.request.inventoryCheck !== undefined;
  if (statesCheck !== (inventoryCheck !== undefined)) {
    throw new Error(
      `The statement language ${JSON.stringify(name)} ${statesCheck ? "states an inventory check and was handed none" : "states no inventory check and was handed one"}: a host defect.`,
    );
  }
  const { text } = agent;
  const analysis = text.dataAnalysis;
  const readOperation = `${name}.query.read` as AgentDeclaredReadOperation;
  const runReadQuery: AgentToolDefinition = Object.freeze({
    name: "run_read_query",
    description: filledText(text, "investigation", "toolDescription", {}),
    inputSchema: DECLARED_STATEMENT_INPUT,
    operationId: readOperation,
  });
  const readOverride = Object.freeze({ run_read_query: runReadQuery });
  const readings = offeredDeclaredReadings(agent);
  const readingOffers = readings.map((reading) => {
    const offered: AgentOfferedReading = Object.freeze({
      reading,
      definition: Object.freeze({
        name: reading.tool.name as AgentDeclaredToolName,
        description: fillAgentText(reading.tool.description, {}),
        inputSchema: declaredReadingInput(reading, admission),
        operationId: `${name}.${reading.id}.read` as AgentDeclaredReadingOperation,
      }),
    });
    const carded = card !== undefined && reading.id === agent.card?.reading;
    return {
      workflow: reading.workflow.type,
      overrides: Object.freeze({
        run_read_query: runReadQuery,
        ...(carded ? { recommend_change: card.definition } : {}),
      }),
      tools: declaredReadingTools(offered, carded),
    };
  });
  return Object.freeze({
    adapter: Object.freeze({
      readOperation,
      canonicalize: canonicalText,
      fingerprint: (statement: string) => {
        const identity = admission.identity(statement);
        const canonical = identity === null ? `${name}-raw:${statement}` : `${name}:${identity}`;
        return createHash("sha256").update(canonical).digest("hex");
      },
      rowCapAdvice: (_statement: string, allowed: string) => filledText(text, "advice", "rowCap", { allowed }),
      admit: (statement: string) => admission.admit(statement),
      shapeAdvice: filledText(text, "advice", "shape", {}),
      ...(inventoryCheck === undefined
        ? {}
        : {
            inventoryProblem: inventoryCheck.inventoryProblem,
            planDraftIdentifiers: inventoryCheck.planDraftIdentifiers,
          }),
    }),
    toolOverrides: Object.freeze({
      investigation: readOverride,
      ...(analysis === undefined ? {} : { "data-analysis": readOverride }),
      ...Object.fromEntries(readingOffers.map(({ workflow, overrides }) => [workflow, overrides])),
    }),
    workflowTools: Object.freeze({
      investigation: DECLARED_INVESTIGATION_TOOLS,
      operations: OPERATIONS_VARIANT.tools,
      ...(analysis === undefined ? {} : { "data-analysis": DECLARED_ANALYSIS_TOOLS }),
      ...Object.fromEntries(readingOffers.map(({ workflow, tools }) => [workflow, tools])),
    }),
    baseDefinitions: Object.freeze({}),
    answerNotADataRead,
    grounding: Object.freeze({
      omissionAdvice: filledText(text, "grounding", "omissionAdvice", {}),
      relations: false,
      ungrounded: (detail: string, noun: AgentInventoryNoun) =>
        `${detail}\n${filledText(text, "grounding", "ungrounded", { noun: noun.singular })}`,
      ...(text.grounding.ungroundedPlanning === undefined
        ? {}
        : { ungroundedPlanning: Object.freeze([...text.grounding.ungroundedPlanning]) }),
    }),
    workflowToolRules: Object.freeze({
      investigation: filledText(text, "investigation", "toolRule", {}),
      operations: OPERATIONS_TOOL_RULE,
      ...(analysis === undefined
        ? {}
        : {
            "data-analysis": [
              filledAnalysisText(analysis, "toolRule", {}),
              answerContract,
              DATA_ANALYSIS_REPORT_RULE,
            ].join(" "),
          }),
      ...Object.fromEntries(
        readings.map((reading) => [reading.workflow.type, fillAgentText(reading.workflow.toolRule, {})]),
      ),
    }),
    shortfallNotices: Object.freeze({}),
    ...(text.writtenIn === undefined ? {} : { writtenIn: text.writtenIn }),
  } satisfies AgentLanguageServerPack);
}
