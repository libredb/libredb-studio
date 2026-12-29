/**
 * Gemini LLM Provider
 * Google's streamGenerateContent, asked directly: Google's chat SDK takes no transport, and every model call of Studio
 * goes through its own (`utils/model-fetch.ts`).
 */

import { isRecord } from "@/lib/is-record";
import { BaseLLMProvider } from "../base-provider";
import type { RetryOptions } from "../utils/retry";
import {
  type LLMConfig,
  type LLMStreamOptions,
  LLMAuthError,
  LLMOwnStreamError,
  LLMRateLimitError,
  LLMSafetyError,
  LLMStreamError,
  refusedStream,
} from "../types";
import { GEMINI_DEFAULT_API_VERSION, GEMINI_DEFAULT_ORIGIN, resolveGeminiChatBaseUrl } from "../utils/gemini-endpoint";
import { encodeText, streamFromAsyncIterable } from "../utils/streaming";

/** One event of the answer, up to and with the blank line that ends it. */
const EVENT = /^data: ([^\r\n]*)(?:\n\n|\r\r|\r\n\r\n)/;

/** The reasons to finish that say a candidate was stopped, so that its text is not shown. */
const BLOCKED = ["RECITATION", "SAFETY", "LANGUAGE"];

// ============================================================================
// Gemini Provider
// ============================================================================

export class GeminiProvider extends BaseLLMProvider {
  constructor(config: LLMConfig, retryOptions?: RetryOptions) {
    super(config, retryOptions);
    this.validate();
    this.ensureApiKey();
  }

  /**
   * Stream completion from Gemini
   */
  public async stream(options: LLMStreamOptions): Promise<ReadableStream<Uint8Array>> {
    return this.streamWithRetry(
      async () => {
        const response = await this.fetchStream(options);
        if (!response.body) throw new LLMOwnStreamError("Response body is empty", "gemini");
        return streamFromAsyncIterable(eventsOf(response.body), (event) => {
          const text = textOf(event);
          return text ? encodeText(text) : null;
        });
      },
      { signal: options.signal },
    );
  }

  /**
   * Fetch streaming response from the Gemini API
   */
  private async fetchStream(options: LLMStreamOptions): Promise<Response> {
    const model = this.getModel(options);
    const system = this.getSystemMessage(options);
    const prompt = this.getNonSystemMessages(options)
      .map((m) => m.content)
      .join("\n\n");

    const base = resolveGeminiChatBaseUrl(this.config.apiUrl) ?? GEMINI_DEFAULT_ORIGIN;
    // An id with a slash in it already names its collection.
    const path = model.includes("/") ? model : `models/${model}`;
    const url = `${base}/${GEMINI_DEFAULT_API_VERSION}/${path}:streamGenerateContent?alt=sse`;

    let response: Response;
    try {
      response = await this.send(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.ensureApiKey() },
        body: JSON.stringify({
          ...(system ? { systemInstruction: { role: "system", parts: [{ text: system }] } } : {}),
          contents: [{ role: "user", parts: [{ text: prompt }] }],
        }),
        signal: options.signal,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw this.failure(`Error fetching from ${url}: ${detail}`);
    }
    if (response.ok) return response;

    const said = `[${response.status} ${response.statusText}] ${await refusalIn(response)}`;
    throw this.failure(`Error fetching from ${url}: ${said}`, response.status);
  }

  /**
   * The LLM error type of a request that failed, read from its sentence
   */
  private failure(sentence: string, status?: number): Error {
    const message = sentence.toLowerCase();

    // Authentication errors
    if (
      message.includes("api key") ||
      message.includes("invalid key") ||
      message.includes("unauthorized") ||
      message.includes("permission denied")
    ) {
      return new LLMAuthError("Invalid API Key. Please check your Gemini API configuration.", "gemini");
    }

    // Rate limit errors. 429 is the status only as a number of its own: a token count can contain the same digits.
    if (
      message.includes("quota") ||
      message.includes("rate limit") ||
      message.includes("resource exhausted") ||
      /\b429\b/.test(message)
    ) {
      return new LLMRateLimitError("AI usage limit reached. Please try again later or upgrade your plan.", "gemini");
    }

    // Safety filter errors
    if (message.includes("safety") || message.includes("blocked") || message.includes("harm")) {
      return new LLMSafetyError("The prompt was blocked by safety filters. Please modify your request.", "gemini");
    }

    return refusedStream(sentence, "gemini", status);
  }
}

// ============================================================================
// Reading an answer
// ============================================================================

/** Google's sentence in a refusal, with its details, or nothing where the body has another shape. */
async function refusalIn(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!isRecord(body) || !isRecord(body.error)) return "";
  const { message, details } = body.error;
  return details ? `${message} ${JSON.stringify(details)}` : String(message);
}

/** The body as text. A connection that breaks and bytes that are not UTF-8 both end it with one sentence. */
async function* textIn(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of body) yield decoder.decode(chunk, { stream: true });
    yield decoder.decode();
  } catch {
    throw new LLMStreamError("Error reading from the stream", "gemini");
  }
}

/** The parsed events of an answer. What is not a whole event ends it with an error, so no text is dropped unsaid. */
async function* eventsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  let pending = "";
  for await (const text of textIn(body)) {
    pending += text;
    for (let event = EVENT.exec(pending); event !== null; event = EVENT.exec(pending)) {
      pending = pending.slice(event[0].length);
      yield parsed(event[1]);
    }
  }
  if (pending.trim()) throw new LLMStreamError("Failed to parse stream", "gemini");
}

function parsed(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new LLMStreamError(`Error parsing JSON response: "${data}"`, "gemini");
  }
}

/** The text of the first candidate; empty for an event without one, and for one that was blocked. */
function textOf(event: unknown): string {
  const candidates = isRecord(event) ? (event.candidates ?? []) : undefined;
  if (!Array.isArray(candidates)) throw new LLMStreamError("The answer has a shape Gemini does not have", "gemini");
  const [candidate] = candidates;
  if (!isRecord(candidate) || BLOCKED.includes(String(candidate.finishReason))) return "";
  const parts = isRecord(candidate.content) ? candidate.content.parts : undefined;
  if (!Array.isArray(parts)) return "";
  return parts.map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : "")).join("");
}
