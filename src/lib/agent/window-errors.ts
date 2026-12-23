/**
 * The way a model's window ends a run before the model server says anything (#3884). A refusal of the server itself is
 * `LLMContextLengthError`.
 *
 * It is no `LLMError`, so no turn is asked again after it: the same window would give the same end.
 */

/** The model is served with fewer tokens than the agent starts with. */
export class ModelWindowTooSmallError extends Error {
  constructor(readonly windowTokens: number) {
    super(`The model is served with a window of ${windowTokens} tokens, and the agent needs more to start.`);
    this.name = "ModelWindowTooSmallError";
  }
}
