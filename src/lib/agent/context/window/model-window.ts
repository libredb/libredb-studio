/**
 * How many tokens the configured model is served with, and what decided that number (#3883).
 *
 * Plain functions with no input or output: what a server or a catalogue stated comes in, the record and its sentence go
 * out. Asking the servers is `readers.ts` beside this file. The browser imports this module for the sentence.
 *
 * The length a model was TRAINED for is not one of the numbers here. It says what the model could do and not what its
 * server gives it: Ollama serves 4,096 tokens of a model trained for 40,960 when nothing is configured. Only Ollama
 * Cloud's is used, because it serves a model with all of it.
 */

import { AGENT_TESTED_WINDOW } from "./ranges";

/** Who stated a window: the running server that serves the model, or a catalogue that describes it. */
export type WindowStatementBasis = "served" | "declared";

/** A window as one source states it, before `LLM_CONTEXT_WINDOW` is considered. */
export interface StatedWindow {
  readonly tokens: number;
  readonly basis: WindowStatementBasis;
  /** A separate limit for input, where the source states one. */
  readonly input?: number;
}

/**
 * What the server does with a request that does not fit: it refuses it (`error`), or it drops a part and answers as if
 * nothing happened (`silent`).
 */
export type WindowOverflow = "error" | "silent";

/** The window Studio works with, as a run records it and the panel shows it. */
export interface ModelWindow {
  /** The tokens Studio works with. */
  readonly total: number;
  /**
   * What decided `total`: the running server (`served`), a catalogue (`declared`), `LLM_CONTEXT_WINDOW` (`setting`), or
   * nothing at all (`assumed`).
   */
  readonly basis: WindowStatementBasis | "setting" | "assumed";
  /** What the server or the catalogue states, when the setting decided instead. */
  readonly stated?: number;
  /** Who stated `stated`; present exactly when it is, because only a server's number is one it "serves". */
  readonly statedBasis?: WindowStatementBasis;
  /** `LLM_CONTEXT_WINDOW`, when it is larger than what the server serves and was not used. */
  readonly setting?: number;
  /** The provider's separate limit for input, whatever decided `total`. */
  readonly input?: number;
  readonly overflow: WindowOverflow;
}

/** What Studio works with when nothing states the window: the smallest window the agent is tested with. */
export const ASSUMED_WINDOW_TOKENS = AGENT_TESTED_WINDOW;

/**
 * The window that follows from what was stated and from `LLM_CONTEXT_WINDOW`.
 *
 * The setting can lower a served window and cannot raise it, because the server would refuse or drop what goes past the
 * number it runs with. A declared window is a catalogue's word about the model, so there the setting decides.
 */
export function decideWindow(
  stated: StatedWindow | undefined,
  overflow: WindowOverflow,
  setting?: number,
): ModelWindow {
  if (stated === undefined) {
    return setting === undefined
      ? { total: ASSUMED_WINDOW_TOKENS, basis: "assumed", overflow }
      : { total: setting, basis: "setting", overflow };
  }

  const input = stated.input === undefined ? {} : { input: stated.input };
  if (setting !== undefined && (stated.basis === "declared" || setting < stated.tokens)) {
    return {
      total: setting,
      basis: "setting",
      stated: stated.tokens,
      statedBasis: stated.basis,
      ...input,
      overflow,
    };
  }
  const unused = setting !== undefined && setting > stated.tokens ? { setting } : {};
  return { total: stated.tokens, basis: stated.basis, ...unused, ...input, overflow };
}

const tokens = (count: number): string => count.toLocaleString("en-US");

/** The sentence the panel shows for a window. */
export function windowSentence(window: ModelWindow): string {
  const total = tokens(window.total);
  switch (window.basis) {
    case "served":
      return window.setting === undefined
        ? `Context window: ${total} tokens, read from the model server.`
        : `LLM_CONTEXT_WINDOW is ${tokens(window.setting)} but the server serves ${total}. Using ${total}.`;
    case "declared":
      return `Context window: ${total} tokens, as stated for this model.`;
    case "setting": {
      const set = `Context window: ${total} tokens, set by LLM_CONTEXT_WINDOW.`;
      return window.stated !== undefined && window.statedBasis === "served"
        ? `${set} The server serves ${tokens(window.stated)}.`
        : set;
    }
    case "assumed":
      return `The model server does not state its window. Studio works with ${total} tokens.`;
  }
}

/** Said in place of a window while the model is not in its server's memory, which is where its size is decided. */
export const WINDOW_NOT_LOADED_SENTENCE = "The window is read when the first question starts.";
