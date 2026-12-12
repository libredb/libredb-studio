/**
 * The execution of a curated reading a statement language declares as data (`statementLanguageData.agent.readings`),
 * the run loop's tool for it: `declaredReadingTool` answers the reading tool a served declared language states under a
 * name, read by the run's own language, so two languages may name their readings' tools alike and a module language's
 * tool is never shadowed by one.
 *
 * Execution tier: a reading runs through the audited call in `../tools.ts` (`runAuditedAgentCall`), so this module sits
 * above `tools.ts`, as `./index.ts` does, and only the run loop (`../investigation.ts`) imports it. A reading is no
 * member of a language's execution facet (`AgentLanguageExecutionPack`): its tool is resolved here from the installed
 * catalog alone.
 *
 * The readings are those the installed catalog's declared languages offer, each with its stored spellings as the one
 * resolver brands them (`servedDeclaredReadings` in `./declared-readings.ts`), composed once per installed catalog. A
 * tool's definition is the one the run is offered, which its language's server facet carries in the list of the
 * reading's workflow (`workflowTools`, composed by `./declared-server.ts`): its operation and its input, composed from
 * the reading's fields (`declaredReadingInput` in src/lib/db/operations/declared-reading.ts).
 *
 * One call, in this order: the model's input is parsed by the composed input (`parseToolInput`), so a value outside it
 * is refused `INVALID_TOOL_INPUT` in Studio's words naming the field, never the value, before anything is opened,
 * charged or sent; then the one audited call, under the reading's operation, its repair identity
 * `reading:<operation>:<the parsed values in field order, as JSON>` read with the SQL fingerprint, which keeps quoted
 * text exactly, so two values differing in case are two reads; its label the reading's declared label filled with the
 * values (a field the model left out filled as the empty string). Inside the audited call the engine's agent reading
 * target is opened (`readOnlyStatements().agent`, the engine's read-only statement session, a failed open sent nothing
 * and is answered as a statement's is, `packageFailureAnswer`), and the reading is read through the agent reading
 * facade (`runAgentReading` in src/lib/api/agent-reading.ts) with the run's budget: the package is asked for the
 * reading's own row ceiling, never the run's row budget, and the run's bytes bound its answer.
 *
 * Answered rows are the call's result, which the audited call renders inside the database content fence, column names
 * with the rows. Past the ceiling, or past the run's bytes, the call is refused `READING_OVER_BUDGET` in the reading's
 * own advice (`text.overCeiling` filled with the ceiling, `text.overBudget` with the bytes allowed), and nothing is
 * kept. A declared refusal is refused by its code, stored bare, in its declared sentence. A package failure or the time
 * refusal is the audited call's statement failure, as a statement's is.
 *
 * What the run's ledger keeps of a call, beside the step: `completed` builds the `declared-evidence` event of a reading
 * that answered rows, with its artifact and the parsed values; `refused` the event a declared refusal states, with the
 * values and no artifact, or null for a refusal that states none and for every other refusal.
 */
import type { ComposedAgentCuratedReading } from "@libredb/provider-sdk/manifest";
import type { z } from "zod";
import { runAgentReading } from "@/lib/api/agent-reading";
import { packageFailureAnswer } from "@/lib/api/package-errors";
import { driveCaller } from "@/lib/api/provider-monitoring";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import type { AgentStatementLanguageId } from "../agent-manifest";
import { unavailable } from "../tool-contracts";
import {
  AgentCuratedReadError,
  type AgentDeclaredReadingOperation,
  type AgentDeclaredToolName,
  type AgentToolContext,
  type AgentToolDefinition,
  type AgentToolOutcome,
  parseToolInput,
  readOnlyBudgetFor,
  runAuditedAgentCall,
  runEngine,
  runTextScrub,
} from "../tools";
import type {
  AgentArtifactReference,
  AgentDeclaredEvidenceKind,
  AgentDeclaredReadingDenyCode,
  AgentRunEvent,
  AgentToolRefusal,
} from "../types";
import { fillAgentText } from "./declared-words";
import { type DeclaredReading, servedDeclaredReadings } from "./declared-readings";
import { composeDeclaredLanguages } from "./declared-registry";
import { languageServerPack } from "./server";

/** A `declared-evidence` event as a tool builds it, before the ledger stamps it. */
type DeclaredEvidence = Omit<Extract<AgentRunEvent, { kind: "declared-evidence" }>, "atMs">;

/** The route a reading's late failure is logged under. */
const DECLARED_READING_ROUTE = "agent/reading";

/** The run loop's tool of one curated reading a served declared language offers. */
export interface DeclaredReadingTool {
  /** The tool's name, the reading's `tool.name`. */
  readonly name: AgentDeclaredToolName;
  /** The reading and its stored spellings. */
  readonly declared: DeclaredReading;
  /** The operation the reading is audited under, the one its offered definition names. */
  readonly operationId: AgentDeclaredReadingOperation;
  /** The input composed from the reading's fields, the one its offered definition carries. */
  readonly input: z.ZodType<Readonly<Record<string, string>>>;
  /** One call of the reading for the run, with the model's input. */
  run(context: AgentToolContext, input: unknown): Promise<AgentToolOutcome>;
  /** The event a reading that answered rows writes, with its artifact and the parsed values. */
  completed(artifact: AgentArtifactReference, values: Readonly<Record<string, string>>): DeclaredEvidence;
  /** The event `refusal` writes where it is a declared refusal that states one, with the parsed values, else null. */
  refused(refusal: AgentToolRefusal, values: Readonly<Record<string, string>>): DeclaredEvidence | null;
}

/** The values `values` holds for `reading`'s texts: each field the reading states, the empty string where left out. */
function textValues(
  reading: ComposedAgentCuratedReading,
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    reading.input.map(({ name }) => [name, Object.hasOwn(values, name) ? (values[name] as string) : ""]),
  );
}

/** The parsed values in the reading's field order, as JSON: a reading's repair identity after its operation. */
function identityOf(reading: ComposedAgentCuratedReading, values: Readonly<Record<string, string>>): string {
  return JSON.stringify(
    reading.input.flatMap(({ name }) => (Object.hasOwn(values, name) ? [[name, values[name]]] : [])),
  );
}

/** The tool of `declared`, a reading a served declared language offers, under `definition`, the one it is offered. */
function readingTool(declared: DeclaredReading, definition: AgentToolDefinition): DeclaredReadingTool {
  const { reading } = declared;
  const name = reading.tool.name as AgentDeclaredToolName;
  const operationId = definition.operationId as AgentDeclaredReadingOperation;
  const input = definition.inputSchema as z.ZodType<Readonly<Record<string, string>>>;
  const overCeiling = fillAgentText(reading.text.overCeiling, { ceiling: String(reading.rowCeiling) });

  const run = async (context: AgentToolContext, raw: unknown): Promise<AgentToolOutcome> => {
    const parsed = parseToolInput(input, raw);
    if (!parsed.ok) return unavailable("INVALID_TOOL_INPUT", parsed.problems);
    const values = parsed.value;
    return runAuditedAgentCall(context, {
      operationId,
      fingerprintSource: `reading:${operationId}:${identityOf(reading, values)}`,
      input: values,
      label: fillAgentText(reading.text.label, textValues(reading, values)),
      invoke: async (validatedInput, budget, phase, holdUntilSettled) => {
        const engine = runEngine(context);
        let target;
        try {
          target = (await context.sessions.readOnlyStatements()).agent;
        } catch (error) {
          throw packageFailureAnswer(engine, "open", error, runTextScrub(context), DECLARED_READING_ROUTE);
        }
        phase.statementSent = true;
        const outcome = await runAgentReading(target, {
          reading,
          input: validatedInput as Readonly<Record<string, string>>,
          budget: readOnlyBudgetFor(context, budget),
          caller: driveCaller(),
          route: DECLARED_READING_ROUTE,
          holdUntilSettled,
          refuseBytes: (_bytes, allowed) =>
            new AgentCuratedReadError(
              "READING_OVER_BUDGET",
              fillAgentText(reading.text.overBudget, { allowed: String(allowed) }),
            ),
        });
        if (outcome.kind === "rows") return outcome.result;
        if (outcome.kind === "over-ceiling") throw new AgentCuratedReadError("READING_OVER_BUDGET", overCeiling);
        const refusal = reading.refusals.find(({ code }) => code === outcome.code);
        if (refusal === undefined) {
          // The host core's answer check refuses a code the reading does not state before it reaches here.
          throw new Error(
            `The curated reading ${JSON.stringify(reading.id)} was answered a refusal it does not state: a host defect.`,
          );
        }
        throw new AgentCuratedReadError(outcome.code as AgentDeclaredReadingDenyCode, fillAgentText(refusal.text, {}));
      },
    });
  };

  return Object.freeze({
    name,
    declared,
    operationId,
    input,
    run,
    completed: (artifact, values) => ({ kind: "declared-evidence", event: declared.evidence, artifact, values }),
    refused: (refusal, values) => {
      if (refusal.class !== "reading-refused") return null;
      const stated = reading.refusals.find(({ code }) => code === refusal.reasonCode)?.event;
      if (stated === undefined) return null;
      return { kind: "declared-evidence", event: stated.kind as AgentDeclaredEvidenceKind, values };
    },
  } satisfies DeclaredReadingTool);
}

/** Each composition of the tools, by the composed readings they were composed from. */
const TOOLS = new WeakMap<readonly DeclaredReading[], ReadonlyMap<string, ReadonlyMap<string, DeclaredReadingTool>>>();

/** The tools of the readings the installed catalog's declared languages offer, by language and then by tool name. */
function servedReadingTools(): ReadonlyMap<string, ReadonlyMap<string, DeclaredReadingTool>> {
  const readings = servedDeclaredReadings();
  let tools = TOOLS.get(readings);
  if (tools === undefined) {
    // Each offered reading's definition, as its language's server facet carries it in its workflow's list.
    const offered = new Map<ComposedAgentCuratedReading, AgentToolDefinition>();
    for (const { id } of composeDeclaredLanguages(servedLanguageData())) {
      for (const tool of Object.values(languageServerPack(id).workflowTools).flat()) {
        if (typeof tool === "object") offered.set(tool.reading, tool.definition);
      }
    }
    const byLanguage = new Map<string, Map<string, DeclaredReadingTool>>();
    for (const declared of readings) {
      const definition = offered.get(declared.reading);
      if (definition === undefined) continue;
      const tool = readingTool(declared, definition);
      let named = byLanguage.get(declared.language);
      if (named === undefined) {
        named = new Map();
        byLanguage.set(declared.language, named);
      }
      named.set(tool.name, tool);
    }
    tools = byLanguage;
    TOOLS.set(readings, tools);
  }
  return tools;
}

/**
 * The reading tool the served declared language `language` offers under `name`, or undefined where the run's
 * language offers none by that name: a module language, a run recorded before languages, and a name no offered reading
 * of the language takes.
 *
 * @throws The installed catalog's named errors while boot composes it or after a boot that ended by an error, and the
 *   composition's errors (`servedDeclaredReadings`).
 */
export function declaredReadingTool(
  language: AgentStatementLanguageId | undefined,
  name: string,
): DeclaredReadingTool | undefined {
  if (language === undefined) return undefined;
  return servedReadingTools().get(language)?.get(name);
}
