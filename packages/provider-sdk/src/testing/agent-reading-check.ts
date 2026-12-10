/**
 * The author-time check of a package's curated reading, the reading an engine's statement language states at
 * `statementLanguageData.agent.readings` and the package answers with `agent.reading`. Studio's host makes that call
 * for a model-written input, so a package's tests hold the reading to what the host does with it, without Studio.
 *
 * `checkAgentReading` does what the host does, in its order, and stops where the host would: it holds the module to the
 * contract (`checkProviderModule`, thrown as the loader refuses a module) and reads its manifest with the schema and
 * its rules (`compileManifestValidator` over the SDK's own schema text, compiled once per process on the first check),
 * answering a manifest the host would refuse with its refusals; it builds the request as the host does, the reading's
 * own `rowCeiling` as its `maxRows`, and holds it to the session's calls and to the reading's fields
 * (`checkAgentFacet`, `checkAgentReadingRequest`), answering a request the host would refuse with its refusals and
 * never calling the package; it calls `agent.reading` on the handle and with the context the test passes; and it reads
 * the answer by its closed forms (`checkAgentReadingAnswer`), answering one the host would refuse with its refusals and
 * otherwise the answer Studio reads. A throw of the package's reaches the test as it is.
 *
 * The host makes the call only on the engine's read-only statement session; the handle the test passes is the test's
 * own, so opening it under that policy is the test's part.
 */
import { checkAgentReadingAnswer } from "../calls/answers";
import { checkProviderModule, ProviderDefinitionError } from "../calls/define-provider";
import type { CallRefusal } from "../calls/refusals";
import { checkAgentFacet, checkAgentReadingRequest } from "../calls/session";
import type { AgentReadingAnswer, AgentReadingRequest, CallContext, ProviderModule } from "../calls/types";
import { composeStatementLanguageData } from "../manifest/compose";
import type { ManifestRefusal } from "../manifest/validate";
import { kitManifestValidator } from "./manifest-validator";

/** What a test asks `checkAgentReading` to read. */
export interface AgentReadingCheckOptions {
  /** The id of the engine, one the module's manifest declares, whose statement language states the reading. */
  readonly engine: string;
  /** The session handle the call is made on, one the package's `open` answered for that engine. */
  readonly handle: unknown;
  /** The context the call is made with. */
  readonly ctx: CallContext;
  /** The reading's id. */
  readonly reading: string;
  /** The values the model wrote for the reading's fields, by field name. */
  readonly input: Readonly<Record<string, string>>;
  /** The most bytes of rows the run may carry, which the host hands the call. */
  readonly maxBytes: number;
}

/**
 * What the check found: the manifest the host would refuse, with its refusals; the request it would refuse before the
 * call, with its refusals; the answer it would refuse, with its refusals; or the answer it reads, with the request the
 * call was made with.
 */
export type AgentReadingCheck =
  | { readonly kind: "manifest-refused"; readonly refusals: readonly ManifestRefusal[] }
  | { readonly kind: "request-refused"; readonly refusals: readonly CallRefusal[] }
  | { readonly kind: "answer-refused"; readonly refusals: readonly CallRefusal[] }
  | { readonly kind: "read"; readonly request: AgentReadingRequest; readonly answer: AgentReadingAnswer };

/**
 * Holds `module`'s curated reading `options.reading` of the engine `options.engine` to what Studio's host does with it,
 * as the module's docblock says, and answers what the host would.
 *
 * @throws {ProviderDefinitionError} With every refusal `checkProviderModule` answers, for a module the loader refuses.
 * @throws {RangeError} When the manifest declares no engine `options.engine`, which is the test's own defect.
 */
export async function checkAgentReading(
  module: ProviderModule,
  options: AgentReadingCheckOptions,
): Promise<AgentReadingCheck> {
  const definition = checkProviderModule(module);
  if (definition.length > 0) throw new ProviderDefinitionError(definition);
  const verdict = kitManifestValidator().validate(module.manifest);
  if (!verdict.admitted) return { kind: "manifest-refused", refusals: verdict.refusals };
  const { manifest } = verdict;
  const engine = manifest.engines.find(({ id }) => id === options.engine);
  if (engine === undefined) throw new RangeError(`The manifest declares no engine ${JSON.stringify(options.engine)}.`);
  // The readings as a session holds them, composed from the engine's data (../manifest/compose.ts).
  const readings = composeStatementLanguageData(engine.statementLanguageData)?.agent?.readings;
  const stated = readings?.find(({ id }) => id === options.reading);
  // A reading the engine does not state is refused by its id before the request's maxRows is read.
  const request: AgentReadingRequest = {
    reading: options.reading,
    input: options.input,
    maxRows: stated === undefined ? 0 : stated.rowCeiling,
    maxBytes: options.maxBytes,
  };
  const refusals = [...checkAgentFacet(manifest.calls, "reading"), ...checkAgentReadingRequest(readings, request)];
  if (refusals.length > 0 || stated === undefined) return { kind: "request-refused", refusals };
  const reading = module.impl.agent?.reading;
  if (reading === undefined) {
    // Unreachable past checkProviderModule, which holds an offered call to a function of the agent segment.
    throw new Error("The module offers agent.reading and its implementation has no agent.reading function.");
  }
  const answer = await reading.call(module.impl.agent, options.handle, request, options.ctx);
  const check = checkAgentReadingAnswer(stated, request, answer);
  if (check.kind === "refused") return { kind: "answer-refused", refusals: check.refusals };
  return { kind: "read", request, answer: check.answer };
}
