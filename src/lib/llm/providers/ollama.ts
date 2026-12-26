/**
 * Ollama LLM Provider
 * Local LLM integration via OpenAI-compatible API
 */

import { BaseLLMProvider } from "../base-provider";
import type { RetryOptions } from "../utils/retry";
import {
  type LLMConfig,
  type LLMStreamOptions,
  LLMStreamError,
  LLMConfigError,
  LLMOwnStreamError,
  refusedStream,
} from "../types";
import { createStreamFromSSEResponse } from "../utils/streaming";
import { DEFAULT_API_URLS, shownAddress, validModelEffort } from "../utils/config";
import { logger } from "@/lib/logger";

// ============================================================================
// Ollama Provider
// ============================================================================

export class OllamaProvider extends BaseLLMProvider {
  private baseUrl: string;

  constructor(config: LLMConfig, retryOptions?: RetryOptions) {
    super(config, retryOptions);
    this.baseUrl = config.apiUrl ?? DEFAULT_API_URLS.ollama;
    // Here as well as in validate(), because nothing on the chat surface calls validate() for this
    // provider: a reasoning effort it never sends must not be accepted in silence.
    validModelEffort(config);
  }

  /**
   * Override validation - Ollama doesn't require API key
   */
  public validate(): void {
    if (!this.config.model || this.config.model.trim() === "") {
      throw new LLMConfigError("Model name is required for Ollama provider.", "ollama");
    }
    validModelEffort(this.config);
  }

  /**
   * Stream completion from Ollama
   */
  public async stream(options: LLMStreamOptions): Promise<ReadableStream<Uint8Array>> {
    return this.streamWithRetry(
      async () => {
        const model = this.getModel(options);
        const messages = this.buildMessages(options);

        try {
          const response = await this.fetchStream(model, messages, options);
          await this.validateResponse(response);

          return createStreamFromSSEResponse(response, "ollama");
        } catch (error) {
          throw this.mapError(error);
        }
      },
      { signal: options.signal },
    );
  }

  /**
   * Build messages array in OpenAI format
   */
  private buildMessages(options: LLMStreamOptions): Array<{ role: string; content: string }> {
    return options.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
  }

  /**
   * Fetch streaming response from Ollama API
   */
  private async fetchStream(
    model: string,
    messages: Array<{ role: string; content: string }>,
    options: LLMStreamOptions,
  ): Promise<Response> {
    const response = await this.send(this.chatCompletionsUrl(this.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Ollama itself asks for no key and accepts any; a proxy in front of it may ask for the configured one
        Authorization: `Bearer ${this.config.apiKey || "ollama"}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(options.temperature !== undefined && { temperature: options.temperature }),
        ...(options.maxTokens !== undefined && { max_tokens: options.maxTokens }),
      }),
      signal: options.signal,
    });

    return response;
  }

  /**
   * Validate response status
   */
  private async validateResponse(response: Response): Promise<void> {
    if (response.ok) {
      return;
    }

    let errorMessage = `HTTP ${response.status}`;

    try {
      const errorBody = await response.text();
      const errorJson = JSON.parse(errorBody);
      errorMessage = errorJson.error?.message ?? errorBody;
    } catch {
      logger.debug("Could not parse error response body as JSON", { provider: "ollama" });
    }

    // Ollama-specific errors
    if (response.status === 404) {
      throw new LLMConfigError(`Model not found. Make sure "${this.config.model}" is pulled in Ollama.`, "ollama");
    }

    throw refusedStream(`Ollama API error: ${errorMessage}`, "ollama", response.status);
  }

  /**
   * Map errors to LLM error types
   */
  private mapError(error: unknown): Error {
    if (error instanceof LLMConfigError || error instanceof LLMStreamError) {
      return error;
    }

    if (!(error instanceof Error)) {
      return new LLMStreamError(String(error), "ollama");
    }

    const message = error.message.toLowerCase();

    // Connection errors - Ollama not running
    if (message.includes("econnrefused") || message.includes("fetch failed") || message.includes("network")) {
      return new LLMOwnStreamError(
        `Cannot connect to Ollama at ${shownAddress(this.baseUrl, this.config.apiKey)}. Make sure Ollama is running.`,
        "ollama",
      );
    }

    return new LLMStreamError(error.message, "ollama");
  }
}
