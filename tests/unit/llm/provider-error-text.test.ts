/**
 * What each chat provider raises and logs when the model's server fails: the server's words, and nothing the request was
 * made with. The server is a real one on the loopback address, and it repeats the key.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import type { BaseLLMProvider } from "@/lib/llm/base-provider";
import { CustomProvider } from "@/lib/llm/providers/custom";
import { GeminiProvider } from "@/lib/llm/providers/gemini";
import { OllamaProvider } from "@/lib/llm/providers/ollama";
import { OpenAIProvider } from "@/lib/llm/providers/openai";
import { type LLMConfig, type LLMProviderType, LLMStreamError } from "@/lib/llm/types";
import { MODEL_KEY_WITHHELD } from "@/lib/llm/utils/model-secrets";
import { type AnsweringModelServer, refusal, startAnsweringModelServer } from "../../helpers/answering-model-server";
import { captureConsole } from "../../helpers/console-lines";
import { NO_BACKOFF } from "../../helpers/llm-no-backoff";

const PROVIDERS: Record<LLMProviderType, (config: LLMConfig) => BaseLLMProvider> = {
  custom: (config) => new CustomProvider(config, NO_BACKOFF),
  gemini: (config) => new GeminiProvider(config, NO_BACKOFF),
  ollama: (config) => new OllamaProvider(config, NO_BACKOFF),
  openai: (config) => new OpenAIProvider(config, NO_BACKOFF),
};
const EACH = (Object.keys(PROVIDERS) as LLMProviderType[]).map((name) => [name] as const);

let server: AnsweringModelServer;
let logged: ReturnType<typeof captureConsole>;
let key = "";

beforeAll(async () => {
  server = await startAnsweringModelServer();
});
afterAll(() => server.stop());
beforeEach(() => {
  key = `sk-${randomUUID()}`;
  logged = captureConsole();
});
afterEach(() => logged.restore());

const ask = (provider: LLMProviderType, overrides: Partial<LLMConfig> = {}) =>
  PROVIDERS[provider]({
    provider,
    model: "m",
    apiKey: key,
    apiUrl: `http://${server.host}/v1`,
    ...overrides,
  }).stream({ messages: [{ role: "user", content: "Hello" }] });

async function failureOf(answer: Promise<unknown>): Promise<Error> {
  const failure = await answer.then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(LLMStreamError);
  return failure as Error;
}

describe.each(EACH)("%s", (provider) => {
  test.each([400, 500])("a %d that repeats the key", async (status) => {
    server.answer = refusal(status, { error: { message: `Cannot serve ${key}` } });
    const failure = await failureOf(ask(provider));
    expect(failure.message).toBe(`HTTP ${status}: ${MODEL_KEY_WITHHELD}`);
    expect(inspect(failure)).not.toContain(key);
    expect(logged.text()).toContain("stream failed after 3 attempts");
    expect(logged.text()).not.toContain(key);
  });

  test("a refusal in the server's own words", async () => {
    server.answer = refusal(500, { error: { message: "The model m is not loaded." } });
    expect((await failureOf(ask(provider))).message).toContain("The model m is not loaded.");
    expect(logged.text()).toContain("The model m is not loaded.");
  });

  test("an address with a user name and a password that the runtime refuses to call", async () => {
    // Node's fetch refuses such an address with this sentence. Bun's sends the request.
    const refused = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${String(input)}`);
    }) as unknown as typeof fetch);
    const [name, password] = [randomUUID(), `p@ss${randomUUID()}`];
    try {
      const failure = await failureOf(ask(provider, { apiUrl: `http://${name}:${password}@${server.host}/v1` }));
      expect(failure.message).toContain(`that includes credentials: http://${server.host}/v1`);
      for (const secret of [name, password]) {
        expect(inspect(failure)).not.toContain(secret);
        expect(logged.text()).not.toContain(secret);
      }
    } finally {
      refused.mockRestore();
    }
  });
});

test("openai hands on the words of a server that names a network", async () => {
  server.answer = refusal(500, { error: { message: "The network of m is down." } });
  expect((await failureOf(ask("openai"))).message).toBe("OpenAI API error: The network of m is down.");
});

describe("a sentence of Studio's own stays readable, whatever word the key is", () => {
  const down: [LLMProviderType, string, string][] = ["ollama", "lm-studio", "custom", "model"].flatMap((word) => [
    ["ollama", word, `Cannot connect to Ollama at http://${word}:11434/v1. Make sure Ollama is running.`],
    ["custom", word, `Cannot connect to custom endpoint at http://${word}:11434/v1. Make sure the service is running.`],
  ]);
  test.each([...down, ["openai", "Network", "Network error. Please check your connection."]] as typeof down)(
    "%s with the key %s",
    async (provider, word, sentence) => {
      const refused = spyOn(globalThis, "fetch").mockImplementation((async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch);
      try {
        const failure = await failureOf(ask(provider, { apiKey: word, apiUrl: `http://${word}:11434/v1` }));
        expect(failure.message).toBe(sentence);
        expect(logged.text()).toContain(sentence);
      } finally {
        refused.mockRestore();
      }
    },
  );

  test("an answer without a body", async () => {
    const empty = spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response(null)) as unknown as typeof fetch,
    );
    try {
      expect((await failureOf(ask("custom", { apiKey: "body" }))).message).toBe("Response body is empty");
    } finally {
      empty.mockRestore();
    }
  });
});

test.each([
  ["custom", (path: string) => path],
  ["ollama", (path: string) => path],
  ["custom", encodeURIComponent],
  ["ollama", encodeURIComponent],
] as const)("%s names a server that is down by its origin where the path holds the key", async (provider, written) => {
  const down = spyOn(globalThis, "fetch").mockImplementation((async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch);
  const apiKey = `sk+${key}`;
  try {
    const failure = await failureOf(ask(provider, { apiKey, apiUrl: `http://gateway.test:81/${written(apiKey)}/v1` }));
    expect(failure.message).toContain(" at http://gateway.test:81. Make sure");
    expect(logged.text()).toContain(" at http://gateway.test:81. Make sure");
    expect(`${inspect(failure)}\n${logged.text()}`).not.toContain(key);
  } finally {
    down.mockRestore();
  }
});

test.each([["custom"], ["ollama"]] as const)("%s needs no key, and the server's words stay", async (provider) => {
  server.answer = refusal(500, { error: { message: "The model m is not loaded." } });
  const failure = await failureOf(ask(provider, { apiKey: undefined }));
  expect(failure.message).toContain("The model m is not loaded.");
});

test.each([["custom"], ["ollama"]] as const)(
  "%s names a server it cannot reach by its address alone",
  async (provider) => {
    const refused = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    const [name, password] = [randomUUID(), randomUUID()];
    try {
      const failure = await failureOf(ask(provider, { apiUrl: `http://${name}:${password}@gateway.test/v1?a=b` }));
      expect(failure.message).toContain(" at http://gateway.test/v1. Make sure");
    } finally {
      refused.mockRestore();
    }
  },
);

test.each(EACH)("%s: a server that repeats the path it was asked for", async (provider) => {
  const token = randomUUID();
  server.answer = (response, request) =>
    refusal(400, { error: { message: `Route ${request.method}:${request.url} not found` } })(response, request);
  for (const slashes of ["", "//"]) {
    const failure = await failureOf(
      ask(provider, { apiUrl: `http://${server.host}/v1?a=b&api_key=${token}${slashes}` }),
    );
    expect(failure.message).toContain("Route POST:/v1/");
    expect(`${inspect(failure)}\n${logged.text()}`).not.toContain(token);
  }
});

describe("an answer that breaks after it began", () => {
  test("a line of the server that repeats the key is not in the body's error", async () => {
    server.answer = (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello" }] } }] })}\r\n\r\n`);
      response.end(`data: refused ${key}\r\n\r\n`);
    };
    const reader = (await ask("gemini")).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("Hello");
    const failure = await failureOf(reader.read());
    expect(failure.message).toBe(MODEL_KEY_WITHHELD);
    expect(inspect(failure)).not.toContain(key);
  });

  test("a reader that stops ends the request", async () => {
    let closed: () => void = () => undefined;
    const hungUp = new Promise<void>((resolve) => {
      closed = resolve;
    });
    server.answer = (response) => {
      response.once("close", closed);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}\n\n`);
    };
    const reader = (await ask("custom")).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("Hello");
    await reader.cancel();
    await hungUp;
  });
});
