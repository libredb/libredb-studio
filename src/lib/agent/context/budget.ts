/**
 * What each part of a request may take of the window the model is served with (#3877, "The window's shares").
 *
 * One set of shares for every window: there is no path for small models and no model profile for sizes. A share is a
 * ceiling, and what one part does not use is free for the current question. All divisions round down.
 */

/** Input and output share the window on every local server, so the reply is kept free first. */
const REPLY_PERCENT = 15;
/** A longer reply is of no use to a person. */
const REPLY_MAX = 16_384;
/** The chat template around the messages, which no estimate sees. */
const TEMPLATE_RESERVE = 512;
/** Shortening starts before the limit: the rest is room for one large step and for an estimate that was too low. */
const SHORTEN_PERCENT = 80;
/** Accuracy falls and waiting grows with the size of a prompt, so a large window is not filled. */
const SHORTEN_MAX = 128_000;
/** At 32K about the size of a schema of 1,000 columns, below which leaving tables out costs accuracy. */
const SCHEMA_PERCENT = 20;
/** Measured coverage is complete near 20,000 tokens, so more buys little. */
const SCHEMA_MAX = 24_000;
/** Names let the model look a table up and columns let it write the query, so neither takes more than half. */
const NAMES_DIVISOR = 2;
/** So that at least four results stay whole beside the rest, at every window. */
const RESULT_PERCENT = 5;
const RESULT_MAX = 8_000;
/** A short form of the earlier answers served as well as all of them, at about an eighth of the size. */
const HISTORY_PERCENT = 10;
const HISTORY_MAX = 16_000;

/** The shares of one window, in tokens. */
export interface ContextBudget {
  /** The window itself, as the model server gives it. */
  readonly window: number;
  /** Kept free for the reply. */
  readonly reply: number;
  /** The hard limit of everything that is sent. */
  readonly input: number;
  /** What is sent is shortened from here on. */
  readonly shortenAt: number;
  /** The schema block, its names and its fence included. */
  readonly schema: number;
  /** Of the schema block, the list of names. */
  readonly names: number;
  /** One result, or one answer of a schema tool. */
  readonly result: number;
  /** The earlier questions of the conversation. */
  readonly history: number;
}

const percentOf = (window: number, percent: number): number => Math.floor((window * percent) / 100);

/**
 * The shares of `window`. `inputLimit` is the provider's own limit on input, where it states one apart from the window.
 *
 * @throws {RangeError} When either number is not a positive whole number. Every limit derived from such a value would
 * compare as "fits", so a request would be sent with no bound at all.
 */
export function contextBudget(window: number, inputLimit?: number): ContextBudget {
  for (const limit of inputLimit === undefined ? [window] : [window, inputLimit]) {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new RangeError(`a limit of the model must be a positive whole number of tokens, not ${limit}`);
    }
  }
  const reply = Math.min(percentOf(window, REPLY_PERCENT), REPLY_MAX);
  const input = Math.min(window - reply, inputLimit ?? Number.POSITIVE_INFINITY) - TEMPLATE_RESERVE;
  const schema = Math.min(percentOf(window, SCHEMA_PERCENT), SCHEMA_MAX);
  return {
    window,
    reply,
    input,
    shortenAt: Math.min(percentOf(input, SHORTEN_PERCENT), SHORTEN_MAX),
    schema,
    names: Math.floor(schema / NAMES_DIVISOR),
    result: Math.min(percentOf(window, RESULT_PERCENT), RESULT_MAX),
    history: Math.min(percentOf(window, HISTORY_PERCENT), HISTORY_MAX),
  };
}
