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
 * and the identity is never logged, shown or sent; it overrides only `run_read_query`, one definition for the
 * investigation and, where the text states the data analysis group, the `data-analysis` workflow, described by the
 * investigation's declared tool description, whose input is a strict object of a non-empty `statement` and an optional
 * `rationale`, and defines no tool of its own (`present_answer` is Studio's own definition); a plan or a profile is
 * answered with Studio's `ANSWER_NOT_A_DATA_READ`, which its caller hands in; its grounding draws no relation, joins
 * the reason a run is ungrounded and the declared text with a newline, and carries the declared ungrounded planning
 * sentences, a frozen copy, only where the text states them, which a statement plan with no inventory on an engine that
 * is never listed is told in place of the shared no-inventory refusal; its workflow rules are the declared
 * investigation rule, Studio's `OPERATIONS_TOOL_RULE` and, where the group is stated, the declared data analysis rule
 * followed by Studio's `AGENT_ANSWER_CONTRACT`, which its caller hands in, and `DATA_ANALYSIS_REPORT_RULE`, one space
 * apart, the close every module language's data analysis rule ends with; and it has no shortfall notice.
 */
import { createHash } from "node:crypto";
import type { StatementLanguageAgent } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { DeclaredAdmission } from "@/lib/db/operations/declared-language-read";
import type { AgentInventoryNoun } from "../inventory-noun";
import type { AgentToolDefinition } from "../tools";
import { filledAnalysisText, filledText } from "./declared-client";
import type { AgentDeclaredReadOperation, AgentLanguageServerPack } from "./pack";
import { canonicalText, DATA_ANALYSIS_REPORT_RULE, OPERATIONS_TOOL_RULE } from "./shared";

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
 * text's `writtenIn` and its grounding's `ungroundedPlanning` each only where the text states it.
 */
export function composeDeclaredServerPack(
  name: string,
  agent: NonNullable<StatementLanguageAgent>,
  answerNotADataRead: string,
  answerContract: string,
  admission: DeclaredAdmission,
): AgentLanguageServerPack {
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
    }),
    toolOverrides: Object.freeze({
      investigation: readOverride,
      ...(analysis === undefined ? {} : { "data-analysis": readOverride }),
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
    }),
    shortfallNotices: Object.freeze({}),
    ...(text.writtenIn === undefined ? {} : { writtenIn: text.writtenIn }),
  } satisfies AgentLanguageServerPack);
}
