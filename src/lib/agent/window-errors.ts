/**
 * The two ways a model's window ends a run before the model server says anything (#3884). A refusal of the server
 * itself is `LLMContextLengthError`.
 *
 * Neither is an `LLMError`, so no turn is asked again after one: the same window would give the same end.
 */

/** The model is served with fewer tokens than the agent starts with. */
export class ModelWindowTooSmallError extends Error {
  constructor(readonly windowTokens: number) {
    super(`The model is served with a window of ${windowTokens} tokens, and the agent needs more to start.`);
    this.name = "ModelWindowTooSmallError";
  }
}

/** The server read a part of a request, dropped the rest and answered as if nothing had happened. */
export class SilentContextCutError extends Error {
  constructor(
    /** The estimated size of the request. */
    readonly sentTokens: number,
    /** The size the server reported. */
    readonly readTokens: number,
  ) {
    super(`The model server read ${readTokens} of about ${sentTokens} tokens and reported no error.`);
    this.name = "SilentContextCutError";
  }
}
