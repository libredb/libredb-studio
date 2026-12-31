/**
 * LLM Provider Types & Interfaces
 * Strategy Pattern implementation for multi-provider LLM support
 */

import { type ContextOverflowTokens, type EndpointStatement, readContextOverflow } from "./context-overflow";

// ============================================================================
// Provider Types
// ============================================================================

export type LLMProviderType = "gemini" | "openai" | "ollama" | "custom";

/**
 * The reasoning efforts `LLM_MODEL_EFFORT` may name: exactly the values the installed
 * `@ai-sdk/openai` declares for `reasoningEffort` on its chat options, which
 * `tests/unit/llm/config.test.ts` pins at compile time so an SDK upgrade cannot widen or narrow
 * the set behind this list's back. The SDK's Responses options take any string, so the chat enum
 * is the stricter of its two declarations and the one an operator's typo is caught against.
 *
 * Which of these a given model accepts is the model's fact, not this list's: GPT-6.1 Sol, for
 * one, has no `none`. Studio keeps no model table for that; the SDK's own refusal is raised as an
 * error where the agent reads it (`src/lib/agent/model-adapter.ts`).
 */
export const LLM_MODEL_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type LLMModelEffort = (typeof LLM_MODEL_EFFORTS)[number];

// ============================================================================
// Configuration
// ============================================================================

export interface LLMConfig {
  provider: LLMProviderType;
  apiKey?: string;
  model: string;
  apiUrl?: string;
  /**
   * True when the provider was named rather than defaulted. Naming one is a statement of intent to
   * use AI, so missing credentials are then an unfinished setup to report, not an absence to pass
   * over. Absent means implicit, which keeps a hand-built config on the quiet path.
   */
  providerExplicit?: boolean;
  /**
   * The reasoning effort `LLM_MODEL_EFFORT` names, trimmed and lower-cased, or absent for the
   * provider's own default. Held as configured rather than as an `LLMModelEffort`, because a
   * typo has to survive resolution to be refused by `validateConfig`; read it through
   * `validModelEffort`, which narrows it.
   */
  modelEffort?: string;
  /**
   * `LLM_CONTEXT_WINDOW`, trimmed, or absent when it is not set. Held as configured for the reason
   * `modelEffort` is; read it through `validContextWindow`, which answers the number of tokens.
   */
  contextWindow?: string;
}

// ============================================================================
// Messages
// ============================================================================

export type LLMMessageRole = "system" | "user" | "assistant";

export interface LLMMessage {
  role: LLMMessageRole;
  content: string;
}

// ============================================================================
// Stream Options
// ============================================================================

export interface LLMStreamOptions {
  messages: LLMMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /**
   * Ends the request when it aborts: the wait for the first byte, the stream after it, and any retry
   * not yet sent. A caller that bounds how long it waits for a model passes one, because a request
   * the caller has stopped waiting for would otherwise keep running against the endpoint.
   */
  signal?: AbortSignal;
}

// ============================================================================
// Provider Interface (Strategy Pattern)
// ============================================================================

export interface LLMProvider {
  /** Provider identifier */
  readonly name: LLMProviderType;

  /** Current configuration */
  readonly config: LLMConfig;

  /**
   * Stream a completion response
   * @param options - Stream configuration including messages
   * @returns ReadableStream of UTF-8 encoded chunks
   */
  stream(options: LLMStreamOptions): Promise<ReadableStream<Uint8Array>>;

  /**
   * Validate provider configuration
   * @throws LLMConfigError if configuration is invalid
   */
  validate(): void;
}

// ============================================================================
// Error Classes
// ============================================================================

/**
 * Base error class for LLM-related errors
 */
export class LLMError extends Error {
  /** What the endpoint itself answered, where the agent's adapter or a chat provider could read it. Never the request or a header. */
  public stated?: EndpointStatement;
  /** The endpoint's words repeat what a person asked or what was read for them, so they are kept nowhere. */
  public repeatsSent?: true;

  constructor(
    message: string,
    public readonly provider?: LLMProviderType,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = "LLMError";
    Object.setPrototypeOf(this, LLMError.prototype);
  }
}

/**
 * Configuration error - missing or invalid config.
 *
 * `reason` marks the cases a caller treats apart: `missing_credentials`, an AI setup that may be
 * absent on purpose; `effort_refused`, an `LLM_MODEL_EFFORT` the configured model does not take;
 * and `settings_unknown`, a stored setting whose value Studio does not know. The agent's start path
 * refuses the last two in every mode rather than letting a run reach them.
 */
export class LLMConfigError extends LLMError {
  constructor(
    message: string,
    provider?: LLMProviderType,
    public readonly reason?: "missing_credentials" | "effort_refused" | "settings_unknown",
    /** What is missing or not known, without the way to Admin, Settings: for that page itself. */
    public readonly missing?: string,
  ) {
    super(message, provider);
    this.name = "LLMConfigError";
    Object.setPrototypeOf(this, LLMConfigError.prototype);
  }
}

/**
 * Authentication error - invalid API key (401, 403, or a body that names the key)
 */
export class LLMAuthError extends LLMError {
  constructor(message: string, provider?: LLMProviderType) {
    super(message, provider, 401);
    this.name = "LLMAuthError";
    Object.setPrototypeOf(this, LLMAuthError.prototype);
  }
}

/**
 * Rate limit error - quota exceeded (429)
 */
export class LLMRateLimitError extends LLMError {
  constructor(message: string, provider?: LLMProviderType) {
    super(message, provider, 429);
    this.name = "LLMRateLimitError";
    Object.setPrototypeOf(this, LLMRateLimitError.prototype);
  }
}

/**
 * Safety filter error - content blocked
 */
export class LLMSafetyError extends LLMError {
  constructor(message: string, provider?: LLMProviderType) {
    super(message, provider, 400);
    this.name = "LLMSafetyError";
    Object.setPrototypeOf(this, LLMSafetyError.prototype);
  }
}

/**
 * Streaming error - connection or parsing failure
 */
export class LLMStreamError extends LLMError {
  constructor(message: string, provider?: LLMProviderType) {
    super(message, provider);
    this.name = "LLMStreamError";
    Object.setPrototypeOf(this, LLMStreamError.prototype);
  }
}

/**
 * A stream error whose sentence is Studio's own and holds no word of the server or of the runtime, as "Cannot connect
 * to Ollama at ...". It is shown as it is, also where the key is one of its words (`utils/model-secrets.ts`).
 * It keeps the `name` of its parent, which is what a program that uses the package can read of it.
 */
export class LLMOwnStreamError extends LLMStreamError {
  constructor(message: string, provider?: LLMProviderType) {
    super(message, provider);
    Object.setPrototypeOf(this, LLMOwnStreamError.prototype);
  }
}

/** A stream error with the server's words, and the status it answered them with. */
export function refusedStream(message: string, provider: LLMProviderType, status: number | undefined): LLMStreamError {
  const refused = new LLMStreamError(message, provider);
  if (status !== undefined) refused.stated = { status };
  return refused;
}

/**
 * The request was larger than the model's context window, and the endpoint said so.
 *
 * A stream error, so every caller that answers one keeps doing so, and never retryable: the same bytes cannot fit the
 * second time. `limit` and `requested` are token counts, each present only where the endpoint stated it.
 */
export class LLMContextLengthError extends LLMStreamError {
  public readonly limit?: number;
  public readonly requested?: number;

  constructor(message: string, provider?: LLMProviderType, stated: ContextOverflowTokens = {}) {
    super(message, provider);
    this.name = "LLMContextLengthError";
    this.limit = stated.limit;
    this.requested = stated.requested;
    Object.setPrototypeOf(this, LLMContextLengthError.prototype);
  }
}

// ============================================================================
// Type Guards
// ============================================================================

function isLLMError(error: unknown): error is LLMError {
  return error instanceof LLMError;
}

export function isRetryableError(error: unknown): boolean {
  if (!isLLMError(error)) {
    // Network errors are retryable
    if (error instanceof TypeError && error.message.includes("fetch")) {
      return true;
    }
    return false;
  }

  // Auth and safety errors are not retryable
  if (error instanceof LLMAuthError || error instanceof LLMSafetyError) {
    return false;
  }

  // Config errors are not retryable
  if (error instanceof LLMConfigError) {
    return false;
  }

  // Context length exceeded errors are not retryable
  if (isContextLengthError(error)) {
    return false;
  }

  // Rate limit and stream errors may be retryable
  return true;
}

/** Maximum character budget for schema context in AI documentation */
export const MAX_SCHEMA_CONTEXT_CHARS = 30_000;

/**
 * Whether an error says the request was larger than the model's context window.
 *
 * The class says it on its own. Any other error is read by its sentence (`readContextOverflow`), because the chat
 * providers hand on the endpoint's sentence and no class.
 */
export function isContextLengthError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof LLMContextLengthError) return true;
  const status = isLLMError(error) ? error.statusCode : undefined;
  return readContextOverflow({ status, message: error instanceof Error ? error.message : String(error) }) !== null;
}

/**
 * Whether the endpoint refused the model's TOOL CALL because it could not parse it.
 *
 * A distinction `isRetryableError` cannot draw and must not: both arrive as `LLMStreamError`, and
 * a broken frame genuinely is worth sending the same bytes again. This one is not. The endpoint
 * read the model's arguments, failed on them, and hands the raw text back — so re-sending the
 * identical request asks the model to make the identical mistake, which is what it does.
 *
 * Measured on `gpt-oss:20b`, database-assessment: three runs, each re-asked the full two allowed
 * times, six attempts, six identical failures, the run ending seventeen seconds into a
 * 630-second budget with four tools already called. The endpoint's own message is
 * `error parsing tool call: raw='<the model's text>', err=<why>` — a reasoning model writing its
 * thinking into the argument field with valid JSON after it.
 *
 * Matched on the endpoint's wording, which is narrow on purpose. The alternative — treating every
 * stream error as a model fault — would stop re-asking the broken frames that the re-ask above
 * was measured to rescue.
 */
export function isToolCallParseError(error: unknown): boolean {
  return error instanceof LLMStreamError && /parsing tool call/i.test(error.message);
}
