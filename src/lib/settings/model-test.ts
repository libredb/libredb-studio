/**
 * Asks the configured model once whether the agent can work with it, and names what it found.
 *
 * It builds the model as a run does and asks it with the probe a run's start uses, so a test passes where a run would
 * work. The settings come through a source, so what an administrator typed is tested before it is saved. It writes
 * nothing, retries nothing, and leaves the models the start of a run knows to work (../agent/capability-gate.ts) alone.
 *
 * What the server sent is read by class and status alone. The messages of the probe and of the errors quote the server,
 * and no sentence is built from one, except for a configuration error, which is raised before anything is sent.
 */
import { onlyLacksToolCalling } from "@/lib/agent/capability-gate";
import { type AgentCapabilityProbeResult, probeAgentModel } from "@/lib/agent/capability-probe";
import { agentModelTurnTimeoutMs } from "@/lib/agent/config";
import { type AgentModel, createAgentModel } from "@/lib/agent/model-adapter";
import type { AgentFetch } from "@/lib/agent/provider-registry";
import { addressIdentity } from "@/lib/llm/model-defaults";
import { type LLMConfig, LLMAuthError, LLMConfigError, LLMError, LLMRateLimitError } from "@/lib/llm/types";
import { resolveConfig, validContextWindow } from "@/lib/llm/utils/config";
import type { ModelTestAnswer } from "./answer";
import type { ChangedSettings } from "./change";
import { MODEL_KEY } from "./model-key";
import {
  MODEL_TEST_NO_TOOLS,
  MODEL_TEST_NOT_STREAMED,
  MODEL_TEST_READY,
  MODEL_TEST_WRONG_ARGUMENTS,
  modelTestRefusal,
  modelTestTimeout,
  type RefusalResult,
} from "./model-test-sentences";
import { storedSource } from "./stored-source";
import { settingSource, type SettingSource } from "./values";

/** Above any answer to the one short question. Nested JSON takes many times its bytes once it is parsed, so not more. */
const ANSWER_MAX_BYTES = 1024 * 1024;

/**
 * The settings as they would be in force once the change was saved. The environment and its locks come first, as for the
 * saved ones, and a stored key opens for the provider and the address of the change alone (./model-key.ts).
 */
export function draftSource({ record, typedKey }: Pick<ChangedSettings, "record" | "typedKey">): SettingSource {
  const stored = storedSource(record);
  return settingSource((name) =>
    name === MODEL_KEY && typedKey !== undefined ? { from: "store", text: typedKey } : stored(name),
  );
}

/** The `fetch` of one test, and what it saw on the way. */
export interface ModelTestTransport {
  readonly fetch: AgentFetch;
  /** Whether a redirect led to another origin than the one asked first, which does not get the key. */
  leftOrigin(): boolean;
}

/** A transport whose answers hold at most `bytes` together, over every request sent through it, redirects included. */
export function modelTestTransport(
  bytes: number,
  send: AgentFetch = (input, init) => fetch(input, init),
): ModelTestTransport {
  let left = bytes;
  const origins = new Set<string>();
  const counting: AgentFetch = async (input, init) => {
    origins.add(new URL(input instanceof Request ? input.url : input).origin);
    const response = await send(input, init);
    // Another address than the one just asked where `send` follows a redirect itself.
    if (response.url !== "") origins.add(new URL(response.url).origin);
    if (response.body === null) return response;
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          left -= chunk.byteLength;
          // An error here also closes the connection to the server.
          if (left < 0) throw new Error("The answer is longer than a model test reads.");
          controller.enqueue(chunk);
        },
      }),
    );
    const { status, statusText, headers } = response;
    return new Response(counted, { status, statusText, headers });
  };
  return { fetch: counting, leftOrigin: () => origins.size > 1 };
}

function answerOfVerdict(
  verdict: AgentCapabilityProbeResult,
  refused: RefusedWith,
  leftOrigin: boolean,
): ModelTestAnswer {
  if (verdict.supported) return { result: "ready", sentence: MODEL_TEST_READY };
  const { refusal } = verdict;
  if (refusal.status !== undefined) return refused("request-refused", refusal.status);
  if (onlyLacksToolCalling(refusal)) return { result: "no-tools", sentence: MODEL_TEST_NO_TOOLS };
  if (refusal.disproved.includes("structuredOutput")) {
    return { result: "unsuitable", sentence: MODEL_TEST_WRONG_ARGUMENTS };
  }
  // A page to sign in at is what many servers send a request without a key on to.
  return leftOrigin ? refused("redirected", undefined) : { result: "unsuitable", sentence: MODEL_TEST_NOT_STREAMED };
}

type RefusedWith = (result: RefusalResult, status: number | undefined) => ModelTestAnswer;

const refusedWith =
  ({ provider, apiKey, apiUrl = "" }: LLMConfig): RefusedWith =>
  (result, stated) =>
    modelTestRefusal(result, {
      // A stream that was cut states the 200 it began with, which is no refusal.
      ...(stated === undefined || stated < 400 ? {} : { status: stated }),
      keySent: apiKey !== undefined,
      openaiElsewhere: provider === "openai" && addressIdentity(apiUrl, provider) !== "",
    });

function resultOfFailure(error: LLMError, leftOrigin: boolean): RefusalResult {
  // Before the status, because Google refuses a key with 400.
  if (error instanceof LLMAuthError) return leftOrigin ? "redirected" : "key-refused";
  if (error instanceof LLMRateLimitError) return "rate-limited";
  return error.stated?.status === 404 ? "not-found" : "unreachable";
}

/** A missing part that Admin, Settings can set is only named, because that is where the answer is read. */
const configurationAnswer = ({ message, missing }: LLMConfigError): ModelTestAnswer => ({
  result: "configuration",
  sentence: missing ?? message,
});

/** The configuration and its model, or the sentence of the reader that refuses it. Nothing is sent for it. */
async function modelOf(
  source: SettingSource,
  fetch: AgentFetch,
): Promise<{ config: LLMConfig; model: AgentModel } | ModelTestAnswer> {
  try {
    const config = resolveConfig(undefined, source);
    validContextWindow(config);
    return { config, model: await createAgentModel({ resolved: config, fetch }) };
  } catch (error) {
    if (error instanceof LLMConfigError) return configurationAnswer(error);
    throw error;
  }
}

/**
 * The result of one question to the model `source` names, or null when `signal` ended it.
 *
 * @throws only what is no failure of the model, its server or its configuration
 */
export async function testModel(
  source: SettingSource,
  { signal, timeoutMs = agentModelTurnTimeoutMs() }: { readonly signal: AbortSignal; readonly timeoutMs?: number },
): Promise<ModelTestAnswer | null> {
  const transport = modelTestTransport(ANSWER_MAX_BYTES);
  const built = await modelOf(source, transport.fetch);
  if ("result" in built) return built;
  const { config, model } = built;
  const refused = refusedWith(config);
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const verdict = await probeAgentModel(model, { config, abortSignal: AbortSignal.any([signal, timeout]) });
    return answerOfVerdict(verdict, refused, transport.leftOrigin());
  } catch (error) {
    if (error instanceof LLMConfigError) return configurationAnswer(error);
    if (signal.aborted) return null;
    if (timeout.aborted) return { result: "timeout", sentence: modelTestTimeout(timeoutMs) };
    if (!(error instanceof LLMError)) throw error;
    return refused(resultOfFailure(error, transport.leftOrigin()), error.stated?.status);
  }
}
