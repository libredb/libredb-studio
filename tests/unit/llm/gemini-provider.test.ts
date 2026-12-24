import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { GeminiProvider } from "@/lib/llm/providers/gemini";
import {
  LLMAuthError,
  LLMConfigError,
  type LLMConfig,
  LLMRateLimitError,
  LLMSafetyError,
  type LLMStreamOptions,
  LLMStreamError,
} from "@/lib/llm/types";
import { NO_BACKOFF } from "../../helpers/llm-no-backoff";

type Candidate = { content?: { parts?: unknown[] }; finishReason?: string };

const textCandidate = (text: string, finishReason?: string): Candidate => ({
  content: { parts: [{ text }] },
  finishReason,
});
const event = (body: unknown, end = "\r\n\r\n") => `data: ${JSON.stringify(body)}${end}`;
const answer = (...events: string[]) => new Response(events.join(""));
const saying = (...texts: string[]) => answer(...texts.map((text) => event({ candidates: [textCandidate(text)] })));
const refusal = (status: number, statusText: string, message: string, details?: unknown) =>
  new Response(JSON.stringify({ error: { message, details } }), { status, statusText });

function makeConfig(overrides?: Partial<LLMConfig>): LLMConfig {
  return { provider: "gemini", apiKey: "test-gemini-api-key", model: "gemini-2.0-flash", ...overrides };
}

function makeStreamOptions(overrides?: Partial<LLMStreamOptions>): LLMStreamOptions {
  return { messages: [{ role: "user", content: "Hello" }], ...overrides };
}

let fetchSpy: ReturnType<typeof spyOn>;
beforeEach(() => {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => saying("Hello", " World")) as never);
});
afterEach(() => {
  fetchSpy.mockRestore();
});

const requested = () => {
  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  return { url, init, body: JSON.parse(init.body as string) };
};
const failureOf = (options = makeStreamOptions()) =>
  new GeminiProvider(makeConfig(), NO_BACKOFF).stream(options).catch((error: unknown) => error);
const textOf = async (options = makeStreamOptions(), config = makeConfig()) =>
  new Response(await new GeminiProvider(config, NO_BACKOFF).stream(options)).text();

describe("GeminiProvider", () => {
  describe("constructor", () => {
    test("creates instance with valid config", () => {
      const provider = new GeminiProvider(makeConfig(), NO_BACKOFF);
      expect(provider.name).toBe("gemini");
      expect(provider.config.model).toBe("gemini-2.0-flash");
    });

    test("throws LLMConfigError without apiKey", () => {
      expect(() => new GeminiProvider(makeConfig({ apiKey: undefined }), NO_BACKOFF)).toThrow(LLMConfigError);
    });
  });

  describe("the request", () => {
    test("asks Google's own server when no address is configured", async () => {
      await textOf();
      const { url, init } = requested();
      expect(url).toBe(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse",
      );
      expect(init.method).toBe("POST");
      expect(init.headers).toEqual({ "Content-Type": "application/json", "x-goog-api-key": "test-gemini-api-key" });
    });

    test.each([
      ["https://proxy.example.com/v1beta", "https://proxy.example.com/v1beta"],
      ["https://proxy.example.com/v1", "https://proxy.example.com/v1beta"],
      ["https://gw.example.com/google/", "https://gw.example.com/google/v1beta"],
    ])("a configured %s is asked at %s", async (apiUrl, base) => {
      await textOf(makeStreamOptions(), makeConfig({ apiUrl }));
      expect(requested().url).toBe(`${base}/models/gemini-2.0-flash:streamGenerateContent?alt=sse`);
    });

    test("the model of the options wins, and one that names its collection keeps it", async () => {
      await textOf(makeStreamOptions({ model: "tunedModels/mine" }));
      expect(requested().url).toContain("/v1beta/tunedModels/mine:streamGenerateContent");
    });

    test("sends the system message as the instruction and the others as one prompt", async () => {
      await textOf({
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "a" },
          { role: "assistant", content: "b" },
        ],
      });
      expect(requested().body).toEqual({
        systemInstruction: { role: "system", parts: [{ text: "You are helpful." }] },
        contents: [{ role: "user", parts: [{ text: "a\n\nb" }] }],
      });
    });

    test("sends no instruction without a system message", async () => {
      await textOf();
      expect(requested().body).toEqual({ contents: [{ role: "user", parts: [{ text: "Hello" }] }] });
    });
  });

  describe("the answer", () => {
    test("is the text of its events", async () => {
      expect(await textOf()).toBe("Hello World");
    });

    test.each([["\n\n"], ["\r\r"], ["\r\n\r\n"]])("an event may end in %j", async (end) => {
      const events = ["a", "b"].map((text) => event({ candidates: [textCandidate(text)] }, end));
      fetchSpy.mockResolvedValue(answer(...events));
      expect(await textOf()).toBe("ab");
    });

    test("an event and a character may arrive in pieces", async () => {
      const bytes = new TextEncoder().encode(event({ candidates: [textCandidate("sipariş")] }));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      });
      fetchSpy.mockResolvedValue(new Response(body));
      expect(await textOf()).toBe("sipariş");
    });

    test("joins the texts of one event and passes over what has none", async () => {
      const candidates = [{ content: { parts: [{ text: "a" }, { inlineData: {} }, { text: "b" }] } }];
      fetchSpy.mockResolvedValue(
        answer(
          event({ candidates }),
          event({ usageMetadata: {} }),
          event({ candidates: [{ finishReason: "STOP" }] }),
          event({ candidates: [] }),
        ),
      );
      expect(await textOf()).toBe("ab");
    });

    test("is the text of the first candidate", async () => {
      fetchSpy.mockResolvedValue(answer(event({ candidates: [textCandidate("first"), textCandidate("second")] })));
      expect(await textOf()).toBe("first");
    });

    test("a candidate that ended for another reason keeps its text", async () => {
      fetchSpy.mockResolvedValue(answer(event({ candidates: [textCandidate("cut", "OTHER")] })));
      expect(await textOf()).toBe("cut");
    });

    test("a line separator inside a text does not end its event", async () => {
      fetchSpy.mockResolvedValue(saying("a\u2028b\u2029c"));
      expect(await textOf()).toBe("a\u2028b\u2029c");
    });

    test.each([
      ["text in front of an event", `: ping\n\n${event({ candidates: [textCandidate("lost")] })}`, "Failed to parse"],
      ["an event that is null", event(null), "The answer has a shape Gemini does not have"],
    ])("%s ends the answer with an error", async (_, body, sentence) => {
      fetchSpy.mockResolvedValue(answer(body));
      const failure = (await textOf().catch((error: unknown) => error)) as Error;
      expect(failure).toBeInstanceOf(LLMStreamError);
      expect(failure.message).toContain(sentence);
    });

    test("an answer without events is empty", async () => {
      fetchSpy.mockResolvedValue(answer());
      expect(await textOf()).toBe("");
    });

    test.each([["SAFETY"], ["RECITATION"], ["LANGUAGE"]])(
      "skips a chunk blocked for %s and keeps the rest",
      async (reason) => {
        const candidates = [textCandidate("Hello"), textCandidate("hidden", reason), textCandidate(" World")];
        fetchSpy.mockResolvedValue(answer(...candidates.map((candidate) => event({ candidates: [candidate] }))));
        expect(await textOf()).toBe("Hello World");
      },
    );

    test("a response without a body is an error", async () => {
      fetchSpy.mockImplementation((async () => new Response(null)) as never);
      const failure = await failureOf();
      expect(failure).toBeInstanceOf(LLMStreamError);
      expect((failure as Error).message).toBe("Response body is empty");
    });
  });

  describe("error mapping", () => {
    test.each([
      [400, "Bad Request", "API key not valid. Please pass a valid API key.", LLMAuthError],
      [401, "Unauthorized", "no", LLMAuthError],
      [403, "Forbidden", "Permission denied on resource", LLMAuthError],
      [429, "Too Many Requests", "Slow down", LLMRateLimitError],
      [400, "Bad Request", "Quota exceeded for this project", LLMRateLimitError],
      [400, "Bad Request", "Rate limit reached", LLMRateLimitError],
      [400, "Bad Request", "Content blocked by safety filters", LLMSafetyError],
      [400, "Bad Request", "Response was blocked", LLMSafetyError],
      [400, "Bad Request", "This is an invalid key", LLMAuthError],
      [400, "Bad Request", "Resource exhausted", LLMRateLimitError],
      [400, "Bad Request", "The prompt could cause harm", LLMSafetyError],
    ])("%i %s: %s", async (status, statusText, message, errorClass) => {
      fetchSpy.mockImplementation((async () => refusal(status, statusText, message)) as never);
      expect(await failureOf()).toBeInstanceOf(errorClass);
    });

    test("any other refusal keeps its sentence, its details and its status", async () => {
      const sentence = "The input token count (1142900) exceeds the maximum number of tokens allowed (1048576).";
      fetchSpy.mockImplementation((async () =>
        refusal(400, "Bad Request", sentence, [{ reason: "TOO_LONG" }])) as never);
      const failure = (await failureOf()) as LLMStreamError;
      expect(failure).toBeInstanceOf(LLMStreamError);
      expect(failure).not.toBeInstanceOf(LLMRateLimitError);
      expect(failure.message).toEndWith(`: [400 Bad Request] ${sentence} [{"reason":"TOO_LONG"}]`);
      expect(failure.stated?.status).toBe(400);
    });

    test("a refusal that is not Google's keeps its status", async () => {
      fetchSpy.mockImplementation(
        (async () => new Response("<html>", { status: 502, statusText: "Bad Gateway" })) as never,
      );
      const failure = (await failureOf()) as LLMStreamError;
      expect(failure.message).toEndWith(": [502 Bad Gateway] ");
      expect(failure.stated?.status).toBe(502);
    });

    test("a server that is not reached is an LLMStreamError with the reason", async () => {
      fetchSpy.mockRejectedValue(new TypeError("fetch failed"));
      const failure = (await failureOf()) as LLMStreamError;
      expect(failure).toBeInstanceOf(LLMStreamError);
      expect(failure.message).toEndWith(":streamGenerateContent?alt=sse: fetch failed");
    });
  });
});

// The query safety route relies on the signal to stop a model that does not answer.
describe("GeminiProvider abort signal", () => {
  test("hands the caller's signal to fetch", async () => {
    const { signal } = new AbortController();
    await textOf(makeStreamOptions({ signal }));
    expect(requested().init.signal).toBe(signal);
  });

  test("a request whose signal already aborted is never sent", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      new GeminiProvider(makeConfig(), NO_BACKOFF).stream(makeStreamOptions({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("an abort during the retry backoff sends no second request", async () => {
    // The one case here that keeps the real backoff, because the abort has to land inside the wait.
    const controller = new AbortController();
    fetchSpy.mockImplementation((async () => {
      setTimeout(() => controller.abort(), 10);
      throw new Error("upstream connection reset");
    }) as never);
    const started = Date.now();
    await expect(
      new GeminiProvider(makeConfig()).stream(makeStreamOptions({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(900);
  });
});
