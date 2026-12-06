/**
 * The author-time check of a package's recommendation card, the card an engine's statement language states at
 * `statementLanguageData.agent.card` and the package checks with the function its card names
 * (`/statementLanguageData/agent/card/check`). Studio's host calls that check for a card the model wrote, so a
 * package's tests hold the card to what the host does with it, without Studio.
 *
 * `checkAgentCard` does what the host does, in its order, and stops where the host would: it holds the module to the
 * contract (`checkProviderModule`, thrown as the loader refuses a module) and reads its manifest with the schema and
 * its rules (`compileManifestValidator` over the SDK's own schema text), answering a manifest the host would refuse
 * with its refusals; it reads the candidate by the card's stated fields (`readAgentCardValues`), answering a candidate
 * the host would refuse with its refusals and never calling the check; it calls the check twice, synchronously, with
 * `this` undefined and what Studio hands it (`agentCardArguments`); and it holds each answer to the slot's form
 * (`checkFunctionAnswer`) and to the card's declared codes and leaf paths (`declaredCardCheck`). A failure the host
 * would log is answered by its kind, nothing the check wrote among it; an answer that differs between the two calls is
 * the kit's own finding, since a check is handed nothing but the card and answers one card one way. Otherwise it
 * answers the check Studio reads, each refusal with its declared sentence.
 *
 * The kit runs no bounded child: a check is handed at most sixteen leaves of at most 1,024 code units.
 */
import {
  type AgentCardValueRefusal,
  agentCardArguments,
  type DeclaredCardCheck,
  declaredCardCheck,
  readAgentCardValues,
} from "../calls/agent-card";
import { checkProviderModule, ProviderDefinitionError } from "../calls/define-provider";
import { checkFunctionAnswer, type FunctionAnswerRefusal } from "../calls/functions";
import type { ProviderModule } from "../calls/types";
import { MANIFEST_SCHEMA_TEXT } from "../manifest/manifest-schema.generated";
import { compileManifestValidator, type ManifestRefusal } from "../manifest/validate";

/** The slot of a card's check in the function table. */
const CARD_CHECK_SLOT = "/statementLanguageData/agent/card/check";

/** What a test asks `checkAgentCard` to read. */
export interface AgentCardCheckOptions {
  /** The id of the engine, one the module's manifest declares, whose statement language states the card. */
  readonly engine: string;
  /** What the model wrote for the card's fields, as the host holds it: the call less change, rationale and evidence. */
  readonly candidate: unknown;
}

/**
 * How a card's check failed, as the host would log it: it threw, its answer was refused by the slot's form, it refused
 * by a code or at a field its card does not declare; or, the kit's own finding, it answered one card two ways.
 */
export type AgentCardCheckFailure =
  | "threw"
  | FunctionAnswerRefusal
  | "undeclared-refusal"
  | "undeclared-field"
  | "answered-two-ways";

/**
 * What the check found: the manifest the host would refuse, with its refusals; the candidate it would refuse before the
 * check, with its refusals; the check's failure, by its kind; or the check Studio reads.
 */
export type AgentCardCheckResult =
  | { readonly kind: "manifest-refused"; readonly refusals: readonly ManifestRefusal[] }
  | { readonly kind: "values-refused"; readonly refusals: readonly AgentCardValueRefusal[] }
  | { readonly kind: "check-failed"; readonly failure: AgentCardCheckFailure }
  | { readonly kind: "checked"; readonly check: DeclaredCardCheck };

/**
 * Holds `module`'s recommendation card of the engine `options.engine` to what Studio's host does with it, as the
 * module's docblock says, and answers what the host would.
 *
 * @throws {ProviderDefinitionError} With every refusal `checkProviderModule` answers, for a module the loader refuses.
 * @throws {RangeError} When the manifest declares no engine `options.engine`, or its statement language states no card,
 * which is the test's own defect.
 */
export function checkAgentCard(module: ProviderModule, options: AgentCardCheckOptions): AgentCardCheckResult {
  const definition = checkProviderModule(module);
  if (definition.length > 0) throw new ProviderDefinitionError(definition);
  const verdict = compileManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT)).validate(module.manifest);
  if (!verdict.admitted) return { kind: "manifest-refused", refusals: verdict.refusals };
  const engine = verdict.manifest.engines.find(({ id }) => id === options.engine);
  if (engine === undefined) throw new RangeError(`The manifest declares no engine ${JSON.stringify(options.engine)}.`);
  const card = engine.statementLanguageData?.agent?.card;
  if (card === undefined) {
    throw new RangeError(`The statement language of the engine ${JSON.stringify(options.engine)} states no card.`);
  }
  const read = readAgentCardValues(card, options.candidate);
  if (read.kind === "refused") return { kind: "values-refused", refusals: read.refusals };
  const check = module.functions?.[options.engine]?.[card.check];
  if (check === undefined) {
    // Unreachable past checkProviderModule, which holds every name a manifest states at a slot to its table.
    throw new Error(`The function table exports no ${JSON.stringify(card.check)} for the engine's card.`);
  }
  const answers: DeclaredCardCheck[] = [];
  for (let call = 0; call < 2; call += 1) {
    const args = agentCardArguments(read.values);
    let answer: unknown;
    try {
      answer = Reflect.apply(check, undefined, args);
    } catch {
      return { kind: "check-failed", failure: "threw" };
    }
    // A native promise is refused as thenable; its rejection is handled here so it never becomes the test's own.
    if (answer instanceof Promise && Object.getPrototypeOf(answer) === Promise.prototype) {
      void Reflect.apply(Promise.prototype.then, answer, [undefined, () => undefined]);
    }
    const held = checkFunctionAnswer(CARD_CHECK_SLOT, answer, args);
    if (held.kind === "refused") return { kind: "check-failed", failure: held.refusal };
    const declared = declaredCardCheck(card, held.answer);
    if (typeof declared === "string") return { kind: "check-failed", failure: declared };
    answers.push(declared);
  }
  const [first, second] = answers;
  if (JSON.stringify(first) !== JSON.stringify(second)) return { kind: "check-failed", failure: "answered-two-ways" };
  return { kind: "checked", check: first as DeclaredCardCheck };
}
