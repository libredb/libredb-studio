/**
 * A Gemini answer that fails after it started reaches the caller once, as the body's error, and nowhere else.
 *
 * The provider talks to an in-process stand-in for `streamGenerateContent` over a real socket. bun's test runner fails
 * the case during which a rejection is left unhandled, so each case waits one turn after the body's error, which is
 * when such a rejection is reported.
 *
 * Each case answers one chunk, waits until the caller has read it, then fails the answer its own way: a reset
 * connection, a line cut short, a line that is not JSON, bytes that are not UTF-8, a caller that aborts the request,
 * and an event that is JSON and not an answer.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { GeminiProvider } from "@/lib/llm/providers/gemini";
import { LLMStreamError } from "@/lib/llm/types";
import { NO_BACKOFF } from "../../helpers/llm-no-backoff";

const KEY = "SEED-CANARY-gemini-7f3a";

type Failure = "reset" | "truncated" | "malformed" | "invalid-utf8" | "held" | "not-an-answer";

function sseLine(text: string): string {
  return `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }], role: "model" }, index: 0 }] })}\r\n\r\n`;
}

let failure: Failure = "reset";
let releaseFailure: () => void = () => undefined;
let server: http.Server;
let apiUrl = "";

beforeAll(async () => {
  server = http.createServer((request, response) => {
    request.resume();
    const mode = failure;
    const released = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(sseLine("Hello"));
    void released.then(() => {
      if (mode === "reset") response.socket?.resetAndDestroy();
      else if (mode === "truncated") response.end('data: {"candidates": [');
      else if (mode === "malformed") response.end("data: {not json\r\n\r\n");
      else if (mode === "invalid-utf8") response.end(Buffer.from([0x64, 0x61, 0xff, 0xfe, 0x0a]));
      else if (mode === "not-an-answer") response.end('data: {"candidates":5}\r\n\r\n');
      // "held" never ends: the caller aborts the request instead.
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * Reads the provider's body as the AI routes hand it to Next.js, releases the stand-in's failure
 * once the first chunk is in, and returns what the caller saw.
 */
async function answerThatFails(mode: Failure): Promise<{ text: string; error: unknown }> {
  failure = mode;
  const controller = new AbortController();
  const provider = new GeminiProvider(
    { provider: "gemini", apiKey: KEY, model: "gemini-2.0-flash", apiUrl },
    NO_BACKOFF,
  );
  const body = await provider.stream({ messages: [{ role: "user", content: "Hello" }], signal: controller.signal });
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let error: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
      if (mode === "held") controller.abort();
      else releaseFailure();
    }
  } catch (caught) {
    error = caught;
  }
  // An unhandled rejection is reported once this turn's microtasks have run, so one more turn is enough.
  await new Promise<void>((resolve) => setImmediate(resolve));
  return { text, error };
}

describe("GeminiProvider: an answer that fails after it started", () => {
  test.each([
    ["the connection is reset", "reset", "Error reading from the stream"],
    ["the last line is cut short", "truncated", "Failed to parse stream"],
    ["a line is not JSON", "malformed", 'Error parsing JSON response: "{not json"'],
    ["the bytes are not UTF-8", "invalid-utf8", "Error reading from the stream"],
    ["an event is not an answer", "not-an-answer", "The answer has a shape Gemini does not have"],
    ["the caller aborts the request", "held", "Error reading from the stream"],
  ] as const)(
    "%s: the body errors with the failure and no rejection is left unhandled",
    async (_name, mode, message) => {
      const { text, error } = await answerThatFails(mode);

      expect(text).toBe("Hello");
      expect(error).toBeInstanceOf(LLMStreamError);
      expect((error as Error).message).toContain(message);
    },
  );
});
