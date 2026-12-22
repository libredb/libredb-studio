/**
 * The recommendation card a statement language declares as data (`statementLanguageData.agent.card`), composed into
 * the `recommend_change` definition its server facet offers in the workflow of the reading the card names
 * (`declared-server.ts`) and the card `recommendChangeTool` in `../tools.ts` reads a call with; and the one resolver
 * of what a stored recommendation of a declared language is.
 *
 * Studio fixes everything a declared card holds besides its words, its fields and its check, the same for every card:
 * the tool is `recommend_change`, described by the card's `tool.description`, a space, and Studio's evidence contract;
 * a call is a strict object of `change`, the card's word, the card's fields as it states them (a leaf a text, a DNS
 * label leaf shown as the SDK's pattern, an optional leaf optional, a group a strict object of its fields, always
 * written), `rationale`, a text held to the rule of a curated reading's input field (`declaredFieldSchema` in
 * src/lib/db/operations/declared-reading.ts) of at most `DECLARED_CARD_RATIONALE_MAX` code units, and `evidence`,
 * Studio's evidence schema, at least one reference.
 * A call is refused in this order, each refusal `INVALID_TOOL_INPUT` unless named otherwise, so the package is never
 * called for a call any of them refuses: outside the input, naming the field and never the value, a label that is no
 * DNS label among them, refused by the SDK's rule (`fieldValueFault`) in the SDK's sentence (`agentCardValueSentence`),
 * since the leaf that shows the model the pattern checks it, so a label is read twice, there and by the SDK's reader,
 * which keeps the pattern in what the model sees; then evidence that names nothing the run produced,
 * `UNVERIFIABLE_EVIDENCE` (`recommendChangeTool`); then the card's values as the SDK's reader of a card's values reads
 * them (`readAgentCardValues`), the one reader of a text leaf's value, a leaf blank, past its length or holding a
 * refused character answered one line per refusal in the SDK's sentence; then the package's check
 * (`readPackageCardCheck` in src/lib/provider-host/package-functions.ts), handed the values the reader read, whose
 * refusal is one line per refusal, the field's path, a colon and the declared sentence, or the sentence alone. A card
 * the check accepts is recorded flat: the event is `change`, the card's values as own members in the card's order,
 * `rationale` and `evidence`, and nothing is applied or handed to an editor; the model is told the card's
 * `text.recorded` filled with its values (`declaredCardFills` in `./declared-words.ts`).
 *
 * A stored recommendation is resolved by the run's language (`declaredCardPriorProgress`), by the one rule of a stored card's
 * reading (`readDeclaredCardEvent` in `./declared-words.ts`, which the browser's timeline reads too): the declared card
 * where the language states a card of the event's word and the card reads its members; a card the language no longer
 * declares, by its word or by a member the card no longer reads, where the word is no word of Studio's own cards, told
 * in Studio's sentence naming the word; and otherwise one of Studio's own cards, read by its own arm.
 *
 * Server only: it reaches the provider host's function call and the installed server catalog. `./server.ts` composes the
 * card for each served declared language that states one and hands it to the server facet, and re-exports the
 * resolver's prior progress for the run loop.
 */
import {
  AGENT_DNS_LABEL_PATTERN,
  agentCardValueSentence,
  fieldValueFault,
  readAgentCardValues,
} from "@libredb/provider-sdk/calls";
import type {
  AgentCardField,
  AgentCardLeaf,
  AgentRecommendationCard as DeclaredCard,
  ComposedStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import { declaredFieldSchema } from "@/lib/db/operations/declared-reading";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { readPackageCardCheck } from "@/lib/provider-host/package-functions";
import { AGENT_EVIDENCE_CONTRACT, evidenceSchema, unavailable } from "../tool-contracts";
import type { AgentRecommendationOutcome, AgentRecommendChangeDefinition } from "../tools";
import type {
  AgentDeclaredCardChange,
  AgentDeclaredRecommendation,
  AgentEvidenceReference,
  AgentRunEvent,
} from "../types";
import { nameForPrompt } from "@/lib/ai/untrusted-content";
import { declaredCardFills, fillAgentText, readDeclaredCardWord } from "./declared-words";
import { composeDeclaredLanguages } from "./declared-registry";
import type { AgentRecommendationCard } from "./pack";

/** The longest rationale a declared card takes, in UTF-16 code units: it is stored and shown. */
const DECLARED_CARD_RATIONALE_MAX = 2048;

/** A call of a declared card as its input parses it. */
type DeclaredCardCall = {
  readonly change: string;
  readonly rationale: string;
  readonly evidence: readonly AgentEvidenceReference[];
} & Readonly<Record<string, unknown>>;

/** The declared card's `recommend_change` definition, carrying the card that reads a call of it. */
export interface DeclaredCardComposition {
  readonly definition: AgentRecommendChangeDefinition;
}

/**
 * The schema of one leaf of a card's call, `field` at `path`: a text, its value read by the SDK's reader of a card's
 * values once the evidence is verified; and a DNS label, shown to the model as the SDK's pattern
 * (`AGENT_DNS_LABEL_PATTERN`) and checked here by the SDK's rule of the value (`fieldValueFault`), refused in the SDK's
 * sentence, since the node that shows the model a pattern checks it.
 */
function leafSchema(owner: string, path: string, field: AgentCardLeaf): z.ZodType<string> {
  const text = z.string({ error: `${JSON.stringify(field.name)} must be text.` });
  if (field.kind !== "dnsLabel") return text;
  return text
    .superRefine((value, context) => {
      if (fieldValueFault(owner, field, value) !== undefined) {
        context.addIssue({ code: "custom", message: agentCardValueSentence({ rule: "card-field-not-value", path }) });
      }
    })
    .meta({ pattern: AGENT_DNS_LABEL_PATTERN });
}

/** The members of one level of a card's call at `prefix`: each field it states, a group a strict object of its fields. */
function levelShape(owner: string, prefix: string, fields: readonly AgentCardField[]): Record<string, z.ZodType> {
  return Object.fromEntries(
    fields.map((field) => {
      const path = `${prefix}${field.name}`;
      if (field.kind === "group") {
        return [field.name, z.strictObject(levelShape(owner, `${path}.`, field.fields as readonly AgentCardField[]))];
      }
      const schema = leafSchema(owner, path, field);
      return [field.name, field.required ? schema : schema.optional()];
    }),
  );
}

/** The input of a call of `card`, the module's comment says what it admits. */
function declaredCardInput(card: DeclaredCard): z.ZodType<DeclaredCardCall> {
  const owner = `the recommendation card ${JSON.stringify(card.change)}`;
  return z.strictObject({
    change: z.literal(card.change),
    ...levelShape(owner, "", card.fields),
    rationale: declaredFieldSchema(owner, {
      name: "rationale",
      kind: "text",
      maxLength: DECLARED_CARD_RATIONALE_MAX,
    }),
    evidence: z.array(evidenceSchema).min(1),
  }) as unknown as z.ZodType<DeclaredCardCall>;
}

/** Studio's members of a call of a declared card, beside the card's own fields. */
const CALL_MEMBERS: ReadonlySet<string> = new Set(["change", "rationale", "evidence"]);

/** The record of a call of `card` whose evidence `recommendChangeTool` verified, the module's comment says how. */
function recordDeclaredCard(
  card: DeclaredCard,
  call: DeclaredCardCall,
  engine: EngineRecord,
): AgentRecommendationOutcome {
  const { rationale, evidence } = call;
  const fields = Object.fromEntries(Object.entries(call).filter(([member]) => !CALL_MEMBERS.has(member)));
  const read = readAgentCardValues(card, fields);
  if (read.kind === "refused") {
    return unavailable(
      "INVALID_TOOL_INPUT",
      read.refusals.map((refusal) => agentCardValueSentence(refusal)).join("\n"),
    );
  }
  const check = readPackageCardCheck(engine, read.values);
  if (!check.accepted) {
    return unavailable(
      "INVALID_TOOL_INPUT",
      check.refusals
        .map(({ refusal, field }) => (field === undefined ? refusal.sentence : `${field}: ${refusal.sentence}`))
        .join("\n"),
    );
  }
  const recommendation = {
    change: card.change as AgentDeclaredCardChange,
    ...read.values,
    rationale,
    // Carried by the input's `.min(1)`, as on every card.
    evidence: evidence as [AgentEvidenceReference, ...AgentEvidenceReference[]],
  };
  return {
    kind: "recommended",
    recommendation,
    modelText: fillAgentText(card.text.recorded, declaredCardFills(card.fields, read.values)),
  };
}

/** Each composition, by the declared card it was composed from. */
const COMPOSED = new WeakMap<DeclaredCard, DeclaredCardComposition>();

/**
 * The `recommend_change` definition `card` is offered as and the card that reads a call of it, composed once per card
 * object, frozen. The engine a call is recorded for is the run's (`recommendChangeTool` hands it), whose granted
 * language states `card`.
 */
export function composeDeclaredCard(card: DeclaredCard): DeclaredCardComposition {
  let composed = COMPOSED.get(card);
  if (composed === undefined) {
    const inputSchema = declaredCardInput(card);
    const reader: AgentRecommendationCard<DeclaredCardCall> = Object.freeze({
      inputSchema,
      record: (_events: readonly AgentRunEvent[], call: DeclaredCardCall, _relayedBy: string, engine: EngineRecord) =>
        recordDeclaredCard(card, call, engine),
    });
    composed = Object.freeze({
      definition: Object.freeze({
        name: "recommend_change",
        description: `${fillAgentText(card.tool.description, {})} ${AGENT_EVIDENCE_CONTRACT}`,
        inputSchema,
        card: reader,
      }),
    });
    COMPOSED.set(card, composed);
  }
  return composed;
}

/**
 * The card the served declared language `language` states, or undefined: a module language, a run recorded before
 * languages, and a declared language that states none.
 *
 * @throws The installed catalog's named errors (`servedLanguageData`) and the composition's (`composeDeclaredLanguages`).
 */
function servedDeclaredCard(language: string | undefined): DeclaredCard | undefined {
  if (language === undefined) return undefined;
  const data: readonly ComposedStatementLanguageData[] = servedLanguageData();
  return composeDeclaredLanguages(data).find(({ id }) => id === language)?.agent.card;
}

/**
 * What a resumed run of language `language` is told of `event`, a stored recommendation of a word none of Studio's own
 * cards records, read by the card the installed catalog's language states (`readDeclaredCardWord`): the card's
 * `text.priorProgress` filled with its values, or Studio's sentence naming the stored word, as a plain name or quoted
 * (`nameForPrompt`), for a card its provider package no longer declares.
 *
 * @throws The errors of `servedDeclaredCard`.
 */
export function declaredCardPriorProgress(language: string | undefined, event: AgentDeclaredRecommendation): string {
  const card = servedDeclaredCard(language);
  const read = readDeclaredCardWord(card, event);
  if (read.kind === "declared") return fillAgentText((card as DeclaredCard).text.priorProgress, read.fills);
  return `A change was already recommended under the card ${nameForPrompt(event.change)}, which its provider package no longer declares; it is recorded, so do not propose it a second time.`;
}
