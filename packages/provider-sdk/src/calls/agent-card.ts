/**
 * The one reading of a recommendation card's values: what the model wrote in the fields a statement language's card
 * states (`statementLanguageData.agent.card`), read the same way for a model's call, a package's own test and a stored
 * event, so what a card is has one definition.
 *
 * `readAgentCardValues` reads a candidate, the record of the card's fields as its caller holds it (a call less
 * Studio's `change`, `rationale` and `evidence`, or a stored event less its own members), by the fields the card
 * states, and answers Studio's deep-frozen copy of the stated members alone or every way it is not one, each refusal a
 * rule of `AGENT_CARD_VALUE_RULES` at a dotted path and never a value. A leaf is read by the rule of a curated
 * reading's input field (`fieldValueFault`). `agentCardArguments` is the argument list Studio hands the card's check,
 * and `declaredCardCheck` reads a check's answer against the codes and leaf paths the card declares, so the host and
 * the testing kit read one answer one way.
 *
 * These refusals are not call refusals: no call is made, and the input is the model's, so none joins
 * `CALL_REFUSAL_RULES`.
 */
import type {
  AgentCardField,
  AgentCardLeaf,
  AgentRecommendationCard,
  AgentRequestRefusal,
} from "../manifest/manifest-types.generated";
import type { AgentCardCheck, AgentCardValues } from "./functions";
import { isPlainRecord, readOwn } from "./records";
import { fieldValueFault } from "./session";

/**
 * Why a candidate is not a card's values, by its path: a key its level does not state (`card-field-unstated`, the
 * path naming the key); a required leaf or a group not written (`card-field-missing`); a leaf that is no text
 * (`card-field-not-text`); a text that is blank or past its length, or a label that is no DNS label
 * (`card-field-not-value`); a text holding a refused code unit (`card-field-character`); a group, or the card itself
 * at the empty path, that is no plain record (`card-group-not-record`); and a stated member behind an accessor, whose
 * getter is never called (`card-field-accessor`). Frozen.
 */
export const AGENT_CARD_VALUE_RULES = Object.freeze([
  "card-field-unstated",
  "card-field-missing",
  "card-field-not-text",
  "card-field-not-value",
  "card-field-character",
  "card-group-not-record",
  "card-field-accessor",
] as const);

/** A rule a candidate's value is refused by. */
export type AgentCardValueRule = (typeof AGENT_CARD_VALUE_RULES)[number];

/** One refusal of a candidate: its rule, and the path it is at, names joined by dots, empty for the card itself. */
export interface AgentCardValueRefusal {
  readonly rule: AgentCardValueRule;
  readonly path: string;
}

/** What the reader of a card's values answers: the values read, or every refusal of the candidate. */
export type AgentCardValuesRead =
  | { readonly kind: "read"; readonly values: AgentCardValues }
  | { readonly kind: "refused"; readonly refusals: readonly AgentCardValueRefusal[] };

/** A refusal of a candidate in one sentence, naming its path and never a value; the testing kit and the host say it. */
export function agentCardValueSentence(refusal: AgentCardValueRefusal): string {
  const at = refusal.path === "" ? "The card" : `The card's field ${refusal.path}`;
  switch (refusal.rule) {
    case "card-field-unstated":
      return `${at} is a field the card does not state.`;
    case "card-field-missing":
      return `${at} is required and was not written.`;
    case "card-field-not-text":
      return `${at} is not a text.`;
    case "card-field-not-value":
      return `${at} is blank, longer than the card allows, or not a DNS label where the card asks for one.`;
    case "card-field-character":
      return `${at} holds a control character, a line or paragraph separator, or a bidi format character.`;
    case "card-group-not-record":
      return `${at} is not a record of the fields it states.`;
    case "card-field-accessor":
      return `${at} is an accessor, whose getter Studio never calls.`;
  }
}

/**
 * The members of `candidate` read as `fields`, the fields of one level of a card at `prefix`, the names above it, into
 * Studio's frozen copy, each refusal pushed onto `refusals`; undefined where the level is refused at all. Every key the
 * level does not state is refused, then every stated field in its order, each member read by its own descriptor.
 */
function readLevel(
  owner: string,
  fields: readonly (AgentCardField | AgentCardLeaf)[],
  candidate: unknown,
  prefix: readonly string[],
  refusals: AgentCardValueRefusal[],
): AgentCardValues | undefined {
  const pathOf = (name: string) => [...prefix, name].join(".");
  if (!isPlainRecord(candidate)) {
    refusals.push({ rule: "card-group-not-record", path: prefix.join(".") });
    return undefined;
  }
  const before = refusals.length;
  for (const key of Object.getOwnPropertyNames(candidate)) {
    if (!fields.some(({ name }) => name === key)) refusals.push({ rule: "card-field-unstated", path: pathOf(key) });
  }
  const entries: [string, string | AgentCardValues][] = [];
  for (const field of fields) {
    const read = readOwn(candidate, field.name);
    const path = pathOf(field.name);
    if (read.kind === "accessor") {
      refusals.push({ rule: "card-field-accessor", path });
    } else if (read.kind === "absent") {
      if (field.kind === "group" || field.required) refusals.push({ rule: "card-field-missing", path });
    } else if (field.kind === "group") {
      const group = readLevel(owner, field.fields, read.value, [...prefix, field.name], refusals);
      if (group !== undefined) entries.push([field.name, group]);
    } else {
      const fault = fieldValueFault(owner, field, read.value);
      if (fault === undefined) entries.push([field.name, read.value as string]);
      else refusals.push({ rule: `card-field-${fault}`, path });
    }
  }
  return refusals.length === before ? Object.freeze(Object.fromEntries(entries)) : undefined;
}

/**
 * Reads `candidate`, what was written for the fields of `card`, by the fields the card states: answers Studio's
 * deep-frozen copy holding the stated members alone, an optional leaf not written left out and a group written empty
 * read as an empty record, or every refusal of it in the order its levels are read (`AGENT_CARD_VALUE_RULES`). Each
 * member is read as an own data property, so no getter is called, and a refusal names a path and never a value.
 *
 * @throws {Error} Where a text leaf states no `maxLength`, as `fieldValueFault` does: a host defect.
 */
export function readAgentCardValues(
  card: Pick<AgentRecommendationCard, "change" | "fields">,
  candidate: unknown,
): AgentCardValuesRead {
  const refusals: AgentCardValueRefusal[] = [];
  const owner = `the recommendation card ${JSON.stringify(card.change)}`;
  const values = readLevel(owner, card.fields, candidate, [], refusals);
  return values === undefined ? { kind: "refused", refusals: Object.freeze(refusals) } : { kind: "read", values };
}

/** A deep-frozen copy of `values`, each group copied into a new frozen record. */
function handedValues(values: AgentCardValues): AgentCardValues {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, typeof value === "string" ? value : handedValues(value)]),
    ),
  );
}

/**
 * The arguments Studio hands a card's check: one argument, a deep-frozen copy of `values`, what the reader of a card's
 * values read, so the check reads the card's own fields and nothing else and a write into what it was handed fails. A
 * package's own test calls it to hand its check what Studio hands.
 */
export function agentCardArguments(values: AgentCardValues): readonly [values: AgentCardValues] {
  return Object.freeze([handedValues(values)] as const);
}

/** The path of every leaf `card` states, its names from the top joined by dots, in the order the card states them. */
export function agentCardLeafPaths(card: Pick<AgentRecommendationCard, "fields">): readonly string[] {
  const walk = (fields: readonly (AgentCardField | AgentCardLeaf)[], prefix: string): string[] =>
    fields.flatMap((field) =>
      field.kind === "group" ? walk(field.fields, `${prefix}${field.name}.`) : [`${prefix}${field.name}`],
    );
  return Object.freeze(walk(card.fields, ""));
}

/** One refusal of a card as Studio answers it: the declared refusal of its code, and the leaf path where one is named. */
export interface DeclaredCardRefusal {
  readonly refusal: AgentRequestRefusal;
  readonly field?: string;
}

/** A card check as Studio reads it: accepted, or refused by declared refusals. */
export type DeclaredCardCheck =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly refusals: readonly DeclaredCardRefusal[] };

/**
 * Reads `check`, a card check already held to its slot's form (`checkFunctionAnswer`), against `card`: each refusal's
 * code one the card declares it answers (`checkRefusals.answered`, never the generic `failed` one) and each field the
 * path of a leaf the card states (`agentCardLeafPaths`). Answers the check with each refusal's declared row, or the
 * first way it is not one: `undeclared-refusal` or `undeclared-field`.
 */
export function declaredCardCheck(
  card: Pick<AgentRecommendationCard, "fields" | "checkRefusals">,
  check: AgentCardCheck,
): DeclaredCardCheck | "undeclared-refusal" | "undeclared-field" {
  if (check.accepted) return Object.freeze({ accepted: true });
  const leaves = agentCardLeafPaths(card);
  const refusals: DeclaredCardRefusal[] = [];
  for (const { code, field } of check.refusals) {
    const refusal = card.checkRefusals.answered.find((declared) => declared.code === code);
    if (refusal === undefined) return "undeclared-refusal";
    if (field !== undefined && !leaves.includes(field)) return "undeclared-field";
    refusals.push(Object.freeze(field === undefined ? { refusal } : { refusal, field }));
  }
  return Object.freeze({ accepted: false, refusals: Object.freeze(refusals) });
}
