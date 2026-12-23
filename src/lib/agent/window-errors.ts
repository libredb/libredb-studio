/**
 * The ways a model's window ends a run before the model server says anything (#3884). A refusal of the server
 * itself is `LLMContextLengthError`.
 *
 * None is an `LLMError`, so no turn is asked again after one: the same window would give the same end.
 */

import type { RequestPart } from "./types";

/** The model is served with fewer tokens than the agent starts with. */
export class ModelWindowTooSmallError extends Error {
  constructor(readonly windowTokens: number) {
    super(`The model is served with a window of ${windowTokens} tokens, and the agent needs more to start.`);
    this.name = "ModelWindowTooSmallError";
  }
}

/** What is left of a request after everything that may be shortened was shortened does not fit the window (#3887). */
export class RequestTooLargeError extends Error {
  constructor(
    /** The window the request had to fit, as the server or the setting states it; undefined where nobody did. */
    readonly windowTokens: number | undefined,
    /** The estimated size of the request. */
    readonly requestedTokens: number,
    /** The largest part of it. */
    readonly largest: { readonly part: RequestPart; readonly tokens: number },
  ) {
    super(
      `A request of about ${requestedTokens} tokens does not fit ${windowTokens === undefined ? "the model's window" : `a window of ${windowTokens}`}. Its largest part is "${largest.part}" with ${largest.tokens}.`,
    );
    this.name = "RequestTooLargeError";
  }
}
