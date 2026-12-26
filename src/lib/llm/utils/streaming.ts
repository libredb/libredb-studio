/**
 * Streaming Utilities for LLM Providers
 * SSE parsing and stream transformation helpers
 */

import { LLMOwnStreamError, type LLMProviderType } from "../types";
import { logger } from "@/lib/logger";

// ============================================================================
// Text Encoding
// ============================================================================

const textEncoder = new TextEncoder();

export function encodeText(text: string): Uint8Array {
  return textEncoder.encode(text);
}

// ============================================================================
// SSE (Server-Sent Events) Parser
// ============================================================================

/**
 * Parse SSE formatted response for OpenAI-compatible APIs
 * Handles chunked responses and extracts content from delta objects
 */
export function createSSEParser(): TransformStream<Uint8Array, Uint8Array> {
  // One decoder for the whole response, so a character cut between two chunks stays whole.
  const decoder = new TextDecoder();
  let buffer = "";

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });

      // Process complete lines
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? ""; // Keep incomplete line in buffer

      for (const line of lines) {
        const trimmed = line.trim();

        // Skip empty lines and comments
        if (!trimmed || trimmed.startsWith(":")) {
          continue;
        }

        // Handle data lines
        if (trimmed.startsWith("data: ")) {
          const data = trimmed.slice(6);

          // Handle stream end marker
          if (data === "[DONE]") {
            return;
          }

          try {
            const parsed = JSON.parse(data);
            const content = extractContent(parsed);

            if (content) {
              controller.enqueue(encodeText(content));
            }
          } catch {
            logger.debug("Skipping malformed JSON chunk in SSE stream");
          }
        }
      }
    },

    flush(controller) {
      buffer += decoder.decode();

      // Process any remaining data in buffer
      if (buffer.trim()) {
        const trimmed = buffer.trim();
        if (trimmed.startsWith("data: ") && trimmed.slice(6) !== "[DONE]") {
          try {
            const parsed = JSON.parse(trimmed.slice(6));
            const content = extractContent(parsed);
            if (content) {
              controller.enqueue(encodeText(content));
            }
          } catch {
            logger.debug("Skipping malformed JSON chunk in SSE stream flush");
          }
        }
      }
    },
  });
}

/**
 * Extract content from parsed SSE data based on provider format
 */
function extractContent(data: unknown): string | null {
  if (!data || typeof data !== "object") {
    return null;
  }

  const obj = data as Record<string, unknown>;

  // OpenAI format: choices[0].delta.content
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const choice = obj.choices[0] as Record<string, unknown>;
    const delta = choice.delta as Record<string, unknown> | undefined;

    if (delta && typeof delta.content === "string") {
      return delta.content;
    }
  }

  return null;
}

// ============================================================================
// Stream Utilities
// ============================================================================

/**
 * Create a ReadableStream from an async iterable
 */
export function streamFromAsyncIterable<T>(
  iterable: AsyncIterable<T>,
  transform: (item: T) => Uint8Array | null,
): ReadableStream<Uint8Array> {
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
    async start(controller) {
      try {
        for await (const item of iterable) {
          // Null transforms never enqueue, so cancellation must stop them explicitly.
          if (cancelled) return;
          const chunk = transform(item);
          if (chunk) {
            controller.enqueue(chunk);
          }
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

/** The same bytes, with a failure of the stream replaced by what `failure` makes of it. */
export function withStreamFailure(
  stream: ReadableStream<Uint8Array>,
  failure: (error: unknown) => unknown,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          controller.error(failure(error));
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    // Reads nothing ahead of its own reader.
    { highWaterMark: 0 },
  );
}

/**
 * Create a ReadableStream from a fetch Response with SSE parsing
 */
export function createStreamFromSSEResponse(response: Response, provider: LLMProviderType): ReadableStream<Uint8Array> {
  const body = response.body;

  if (!body) {
    throw new LLMOwnStreamError("Response body is empty", provider);
  }

  return body.pipeThrough(createSSEParser());
}
