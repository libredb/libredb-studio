/**
 * Whether a configured model may drive an agent run (#340).
 *
 * `capability-probe.ts` has always been able to answer "can this model call tools",
 * and its docblock has always said "the run service asks this module first" — which
 * was aspiration, not description. Nothing called it, so a model that answers in prose
 * was discovered at its first tool call: the run opened, spent a drive and ended having
 * established nothing. This module is the caller, and it sits on the start path so a
 * refusal arrives before a run exists rather than as a run that failed.
 *
 * Four decisions, stated because B18 asks for them to be recorded rather than implied:
 *
 * **Planning mode is not probed.** It is toolless by contract (`types.ts`), so tool
 * calling is not among the capabilities it needs, and probing would spend a model round
 * trip answering a question the mode does not ask. The probe's own docblock leaves this
 * choice to the caller; this is the caller making it. Its model is still built, which
 * costs no round trip, because building is where a refused reasoning effort is caught.
 *
 * **Only an ESTABLISHED incapability refuses.** The probe throws — in this
 * repository's `LLMError` vocabulary — for a bad key, a quota, an unpaid account, a
 * 5xx or a dropped socket, none of which say anything about what the model can do.
 * Those are let through. B18's own reservation was that a mandatory probe "adds a
 * failure mode to the start path", and this is the answer to it: the start path gains
 * no new way to fail, because the only new refusal is one the probe positively
 * established. What happens to those runs is no longer a mystery either — since Phase A
 * a drive reports `model-rate-limited`, `model-unauthorized` or `model-unavailable`
 * rather than sitting at `queued`. The one throw that is passed on is an
 * `LLMConfigError`, a configuration the model refused (a reasoning effort it does not
 * take), raised when the model is built or, failing that, by the probe: the run's first
 * turn would raise the same error, so the start answers it as the configuration error
 * it is.
 *
 * **Positive verdicts are cached, and nothing else is.** A model that called a tool
 * will keep calling tools, so that round trip is worth paying once — the alternative is
 * a preflight on every run, which is the sort of cost that gets features turned off. A
 * refusal is deliberately NOT cached: an operator can fix the server without changing
 * the model id (an `ollama` endpoint serving something else under the same name is the
 * case the probe's docblock already warns about), so a cached refusal would outlive the
 * problem. Re-probing costs a round trip to someone whose runs are already failing.
 *
 * **The cache key is the model's identity**, its address and its reasoning effort included, so a
 * configuration change misses by construction. There is no invalidation hook to
 * forget to call, and no TTL to tune:
 * the thing that would change the answer also changes the key. The one case it cannot
 * see is a server swapped behind an unchanged id, which is exactly why refusals are not
 * cached.
 */

import type { AgentRunMode, AgentToolProtocol } from "./types";
import type { AgentCapabilityRefusal } from "./capability-probe";
import { probeAgentModel } from "./capability-probe";
import { type AgentModel, createAgentModel } from "./model-adapter";
import { LLMConfigError } from "@/lib/llm/types";
import { resolveConfig } from "@/lib/llm/utils/config";
import { logger } from "@/lib/logger";

export type AgentCapabilityGateVerdict =
  | { readonly kind: "allowed"; readonly protocol: AgentToolProtocol }
  | { readonly kind: "refused"; readonly refusal: AgentCapabilityRefusal };

/**
 * Whether a refusal describes a model that could still be driven in prose.
 *
 * Exactly one shortfall qualifies, and it must have been WATCHED rather than merely
 * unobserved: the model was handed a tool and answered without calling it. Anything
 * else — an endpoint that never streamed, arguments that did not validate — is a model
 * the prose path cannot rescue either, because it needs the same stream and the same
 * schema. Measured on three sizes of one reasoning family, which land here and then produce
 * the correct action 15 times out of 15 when asked for one.
 */
export function onlyLacksToolCalling(refusal: AgentCapabilityRefusal): boolean {
  // Read off `disproved`, not `missing`, and the difference is the whole judgement.
  // `missing` is what the run needed and did not get, so a model that never called a
  // tool is missing schema-valid arguments too — there were no arguments to validate.
  // `disproved` is the half the probe WATCHED fail, and it already excludes
  // `structuredOutput` when tool calling was never established (`capability-probe.ts`).
  // Requiring one entry in `missing` therefore rejected exactly the models this exists
  // for: every size of that family arrives with two missing and one disproved.
  const watched = refusal.disproved;
  return refusal.capabilities.streaming && watched.length === 1 && watched[0] === "toolCalling";
}

/**
 * Model identities established as able to drive a run. Process-scoped on purpose: a
 * restarted server re-establishes it, which costs one round trip and is the honest
 * answer to "was that still true after the restart".
 */
const established = new Set<string>();

// The reasoning effort is part of the identity because the probe sends it and a model can refuse
// one effort while taking another (GPT-6.1 Sol has no "none"). The address is, because two servers can
// serve different models under one name.
const identityOf = ({ provider, apiUrl, modelId, effort }: AgentModel): string =>
  JSON.stringify([provider, apiUrl, modelId, effort]);

/** Test seam. A process-wide cache is exactly the state a suite must be able to clear. */
export function resetAgentCapabilityCache(): void {
  established.clear();
}

/**
 * The model is built here rather than taken as an argument, and a construction failure
 * is swallowed for the same reason a probe failure is: an unconfigured provider is not
 * a statement about a model's capabilities, and the start path must not gain a new way
 * to fail. The drive builds its own model moments later and reports that honestly.
 *
 * Two construction failures are passed on, in every mode, planning included, and the route
 * answers them with their sentence (503 `LLM_CONFIG`). One is an `LLM_MODEL_EFFORT` the model
 * does not take (`effort_refused`). Building sends nothing: `createAgentModel` asks the SDK's
 * own request preparation, offline. Every mode sends that effort, so a plan run would otherwise
 * open, pay for a first turn the SDK sent at another effort, and fail as `model-unavailable`.
 * The other is a stored setting whose value is not known (`settings_unknown`): the run could
 * only open and fail.
 */
export async function admitAgentModel(mode: AgentRunMode): Promise<AgentCapabilityGateVerdict> {
  const config = resolveConfig();
  let model: AgentModel;
  try {
    model = await createAgentModel({ resolved: config });
  } catch (error) {
    if (error instanceof LLMConfigError && (error.reason === "effort_refused" || error.reason === "settings_unknown")) {
      throw error;
    }
    logger.warn("Model could not be built for the capability gate; starting the run anyway", {
      route: "agent/capability-gate",
      error: error instanceof Error ? error.name : "unknown",
    });
    return { kind: "allowed", protocol: "native" };
  }

  // Planning is offered no tools, so there is nothing to probe for.
  if (mode === "planning") return { kind: "allowed", protocol: "native" };

  const identity = identityOf(model);
  if (established.has(identity)) return { kind: "allowed", protocol: "native" };

  let result: Awaited<ReturnType<typeof probeAgentModel>>;
  try {
    result = await probeAgentModel(model, { config });
  } catch (error) {
    // A configuration error is not inconclusive: the model refused what the configuration
    // sends (an `LLM_MODEL_EFFORT` it does not take), and the run's first turn would raise the
    // same error. It goes to the route, which answers it as a configuration error; a capability
    // refusal would blame the model and offer plan mode, which sends the same configuration.
    if (error instanceof LLMConfigError) throw error;
    // Not a verdict about the model. Logged rather than surfaced, because the run is
    // about to be started and its own failure will carry the reason.
    logger.warn("Model capability probe was inconclusive; starting the run anyway", {
      route: "agent/capability-gate",
      provider: model.provider,
      modelId: model.modelId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return { kind: "allowed", protocol: "native" };
  }

  if (result.supported) {
    established.add(identity);
    return { kind: "allowed", protocol: "native" };
  }

  if (onlyLacksToolCalling(result.refusal)) {
    // Not cached: this is a fallback, and a model that starts calling tools should be
    // asked natively again rather than held to a decision made once.
    logger.warn("Model cannot call tools; the run will ask for them in prose instead", {
      route: "agent/capability-gate",
      provider: result.refusal.provider,
      modelId: result.refusal.modelId,
    });
    return { kind: "allowed", protocol: "prompted" };
  }

  logger.warn("Model refused an agent run: its capabilities were established as absent", {
    route: "agent/capability-gate",
    provider: result.refusal.provider,
    modelId: result.refusal.modelId,
    missing: result.refusal.missing.join(","),
  });
  return { kind: "refused", refusal: result.refusal };
}
