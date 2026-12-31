/**
 * What Studio does with a window of a given size (#3884): it works, it works and says that the size is not tested, or it
 * does not start. The browser imports this module for the sentences.
 */

import type { ModelWindow } from "./model-window";
import type { ModelServerProduct } from "./source";

/**
 * The smallest window the agent is tested with, and the length every model of the measured list can be served with.
 * No setting moves it.
 */
export const AGENT_TESTED_WINDOW = 32_768;

/**
 * The smallest window the agent starts with. With less, one query result does not fit beside the instructions, the
 * schema and the reply: at 12,288 tokens that was already so, and at 16,384 every question that was tried was answered
 * as well as at 32,768. No setting moves it.
 */
export const AGENT_MINIMUM_WINDOW = 16_384;

export type WindowRange = "tested" | "untested" | "too-small";

export function windowRange(tokens: number): WindowRange {
  if (tokens >= AGENT_TESTED_WINDOW) return "tested";
  return tokens >= AGENT_MINIMUM_WINDOW ? "untested" : "too-small";
}

const count = (tokens: number): string => tokens.toLocaleString("en-US");

/** What the panel and a refused run say about a window under the tested size; null from there on. */
export function windowRangeSentence({ total, basis }: Pick<ModelWindow, "total" | "basis">): string | null {
  const range = windowRange(total);
  if (range === "tested") return null;

  const given = count(total);
  const setting = basis === "setting" ? `LLM_CONTEXT_WINDOW is set to ${given} tokens.` : null;
  if (range === "untested") {
    return `${setting ?? `This model is served with ${given} tokens.`} We test from ${count(AGENT_TESTED_WINDOW)}.`;
  }
  return [
    setting ?? `The model server gives this model ${given} tokens.`,
    `The agent starts at ${count(AGENT_MINIMUM_WINDOW)} and is tested from ${count(AGENT_TESTED_WINDOW)}.`,
    `With ${given}, part of your question can be lost without an error.`,
  ].join(" ");
}

/** Who asks how to repair a window, and which server gave it, where its answer told. */
export interface WindowFixAudience {
  readonly isAdministrator: boolean;
  /** Whether LLM_CONTEXT_WINDOW is in the environment; a setting that is not was saved on Admin, Settings. */
  readonly settingInEnvironment: boolean;
  readonly server?: ModelServerProduct;
}

const SERVER_FIXES: Readonly<Record<ModelServerProduct, string>> = {
  ollama: `Set OLLAMA_CONTEXT_LENGTH=${AGENT_TESTED_WINDOW} on the Ollama server and restart it.`,
  "llama.cpp": `Start llama.cpp with -c ${AGENT_TESTED_WINDOW}, or with ${AGENT_TESTED_WINDOW} for each slot where you set -np.`,
};

/** What to change so that the window reaches the tested size; undefined where it does already. */
export function windowFix(
  window: ModelWindow,
  { isAdministrator, settingInEnvironment, server }: WindowFixAudience,
): string | undefined {
  if (windowRange(window.total) === "tested") return undefined;
  if (!isAdministrator) return "Ask your administrator to raise it.";
  if (window.basis === "setting") {
    return settingInEnvironment
      ? "Raise LLM_CONTEXT_WINDOW or remove it, and restart Studio."
      : "Raise the context window on Admin, Settings, or clear it there.";
  }
  if (server !== undefined) return SERVER_FIXES[server];
  return `Start the model server with a context window of at least ${count(AGENT_TESTED_WINDOW)} tokens.`;
}
