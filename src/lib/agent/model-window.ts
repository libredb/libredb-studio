/**
 * The window of the configured model, for the two places that ask for it (#3883): a drive, before its first turn, and
 * the panel's model line.
 *
 * It joins the settings (`LLM_CONTEXT_WINDOW` among them) to the reader of the provider kind, and it decides what is
 * kept. A served window is read again for every question, because an Ollama model can be unloaded and loaded with
 * another size between two of them. A declared one describes the model and is kept for the life of the process. A server
 * that did not answer is always asked again.
 */

import type { LLMConfig } from "@/lib/llm/types";
import { pathHoldsKey, resolveConfig, shownAddress, validContextWindow } from "@/lib/llm/utils/config";
import { decideWindow, type ModelWindow } from "./context/window/model-window";
import type { WindowReading, WindowReadOptions } from "./context/window/readers";
import type { ModelServerProduct } from "./context/window/source";
import { resolveAgentProviderAdapter } from "./provider-registry";

/** How long the panel's answer is reused, so a page that is reloaded in a loop does not become a load on the server. */
export const WINDOW_ANSWER_TTL_MS = 5_000;

interface KeptAnswer {
  readonly key: string;
  readonly expiresAt: number;
  readonly answer: Promise<ModelWindowAnswer>;
}

/** The panel's last answer, until it expires or a question reads the window itself. */
let keptAnswer: KeptAnswer | null = null;

const declaredReadings = new Map<string, WindowReading>();

async function readConfiguredWindow(config: LLMConfig, options: WindowReadOptions): Promise<WindowReading> {
  const key = JSON.stringify([config.provider, config.apiUrl, config.model]);
  const kept = declaredReadings.get(key);
  if (kept !== undefined) return kept;

  const reading = await resolveAgentProviderAdapter(config.provider).readWindow(config, options);
  if (typeof reading.outcome === "object" && reading.outcome.basis === "declared") declaredReadings.set(key, reading);
  return reading;
}

function windowOf(reading: WindowReading, setting: number | undefined): ModelWindow {
  return decideWindow(typeof reading.outcome === "object" ? reading.outcome : undefined, reading.overflow, setting);
}

/**
 * The window a question starts with. A model that is not in its server's memory is loaded first, for at most
 * `loadTimeoutMs`: the server decides the size only then, and the question's first turn would load it anyway.
 *
 * @param config - the configuration the question's model was built from
 * @throws LLMConfigError when `LLM_CONTEXT_WINDOW` is no number of tokens
 */
export async function windowForQuestion(config: LLMConfig, loadTimeoutMs: number): Promise<ModelWindow> {
  const setting = validContextWindow(config);
  const reading = await readConfiguredWindow(config, { loadTimeoutMs });
  // The panel's kept answer is older than this reading, and may say "not in memory" of the model it just loaded.
  keptAnswer = null;
  return windowOf(reading, setting);
}

/** What the panel is told: the model with its window, or that the model is not in memory and so has none yet. */
export type ModelWindowAnswer = {
  readonly model: string;
  /** Where the window was asked for. For an administrator: it names the model server. */
  readonly asked: { readonly address: string; readonly paths: readonly string[] };
  /** Which server answered, where its answer tells: it decides how the window is raised. */
  readonly server?: ModelServerProduct;
} & ({ readonly window: ModelWindow } | { readonly notLoaded: true });

/**
 * The answer of `GET /api/agent/window`, which never loads a model.
 *
 * Callers at the same moment share one reading, and it is kept for `WINDOW_ANSWER_TTL_MS` from when it arrived, as the
 * ledger check in `config.ts` is and for its reason: the route is outside the rate limit.
 *
 * @throws LLMConfigError when `LLM_CONTEXT_WINDOW` is no number of tokens
 */
export async function modelWindowAnswer(): Promise<ModelWindowAnswer> {
  const config = resolveConfig();
  const setting = validContextWindow(config);
  const key = JSON.stringify([config.provider, config.apiUrl, config.apiKey, config.model, setting]);
  if (keptAnswer?.key === key && keptAnswer.expiresAt > Date.now()) return keptAnswer.answer;

  const answer = readConfiguredWindow(config, {}).then((reading): ModelWindowAnswer => {
    const about = {
      model: config.model,
      asked: {
        address: shownAddress(reading.address, config.apiKey),
        paths: reading.asked.map((path) => (pathHoldsKey(path, config.apiKey) ? "***" : path)),
      },
      ...(reading.server === undefined ? {} : { server: reading.server }),
    };
    return reading.outcome === "not-loaded"
      ? { ...about, notLoaded: true }
      : { ...about, window: windowOf(reading, setting) };
  });
  keptAnswer = { key, expiresAt: Number.POSITIVE_INFINITY, answer };
  try {
    await answer;
  } catch (error) {
    if (keptAnswer?.answer === answer) keptAnswer = null;
    throw error;
  }
  // Only while this answer still holds the place: another configuration may have taken it meanwhile.
  if (keptAnswer?.answer === answer) keptAnswer = { key, expiresAt: Date.now() + WINDOW_ANSWER_TTL_MS, answer };
  return answer;
}
