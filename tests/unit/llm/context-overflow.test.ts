import { describe, expect, test } from "bun:test";
import { OPENAI_RESPONSE_FAILED_FRAME, OTHER_REFUSALS, OVERFLOW_ANSWERS } from "../../fixtures/llm/context-overflow";
import { readContextOverflow } from "@/lib/llm/context-overflow";
import {
  isContextLengthError,
  isRetryableError,
  LLMContextLengthError,
  LLMRateLimitError,
  LLMStreamError,
} from "@/lib/llm/types";

/** The sentence of an answer, as the chat providers hand it on: the error's message, or the whole body. */
const sentenceOf = (body: unknown): string => {
  const { error } = body as { error?: { message?: string } };
  return error?.message ?? JSON.stringify(body);
};

/** What a reading holds: the numbers the answer states and no others, and the words they were read from. */
const stated = (answer: { limit?: number; requested?: number }) => ({
  sentence: expect.any(String),
  ...(answer.limit === undefined ? {} : { limit: answer.limit }),
  ...(answer.requested === undefined ? {} : { requested: answer.requested }),
});

describe("readContextOverflow", () => {
  test.each(OVERFLOW_ANSWERS.map((answer) => [answer.server, answer] as const))(
    "%s: read from the body, with the numbers it states and no others",
    (_server, answer) => {
      const read = readContextOverflow({
        status: answer.status,
        message: "Bad Request",
        body: JSON.stringify(answer.body),
      });
      expect(read).toEqual(stated(answer));
    },
  );

  test.each(OVERFLOW_ANSWERS.map((answer) => [answer.server, answer] as const))(
    "%s: read from the sentence alone",
    (_server, answer) => {
      expect(readContextOverflow({ message: sentenceOf(answer.body) })).toEqual(stated(answer));
    },
  );

  test.each(["context_length_exceeded", "exceed_context_size_error", "model_context_window_exceeded"])(
    "the code %s is an overflow whatever the sentence says, as a code or as a type",
    (code) => {
      expect(readContextOverflow({ message: "refused", body: { error: { message: "refused", code } } })).toEqual(
        stated({}),
      );
      expect(readContextOverflow({ message: "refused", body: { type: code, message: "refused" } })).toEqual(stated({}));
    },
  );

  test("the failure frame of a stream is read below its response", () => {
    expect(readContextOverflow({ message: "failed", body: OPENAI_RESPONSE_FAILED_FRAME })).toEqual(stated({}));
  });

  test("a body of nothing but nested arrays holds no error", () => {
    const depth = 100_000;
    expect(readContextOverflow({ message: "refused", body: "[".repeat(depth) + "]".repeat(depth) })).toBeNull();
  });

  test("the fields of a body win over its sentence, and a field that is no token count is not a number", () => {
    const body = (n_ctx: unknown) => ({
      error: { type: "exceed_context_size_error", message: "too large", n_prompt_tokens: 40_012, n_ctx },
    });
    expect(readContextOverflow({ message: "too large", body: body(16_384) })).toEqual(
      stated({ limit: 16_384, requested: 40_012 }),
    );
    for (const n_ctx of [0, -1, 1.5, 1e20, "32768", null]) {
      expect(readContextOverflow({ message: "too large", body: body(n_ctx) })).toEqual(stated({ requested: 40_012 }));
    }
  });

  test.each(OTHER_REFUSALS.map((refusal) => [refusal.name, refusal] as const))(
    "%s is not an overflow",
    (_name, refusal) => {
      expect(
        readContextOverflow({
          status: refusal.status,
          message: sentenceOf(refusal.body),
          body: JSON.stringify(refusal.body),
        }),
      ).toBeNull();
    },
  );

  test("an ordinary failure is not an overflow, with a body that is not JSON and with none", () => {
    expect(readContextOverflow({ status: 502, message: "Bad Gateway", body: "<html>bad gateway</html>" })).toBeNull();
    expect(readContextOverflow({ message: "terminated" })).toBeNull();
  });
});

describe("the overflow as an error", () => {
  test("LLMContextLengthError is a stream error that carries the numbers and is never sent again", () => {
    const error = new LLMContextLengthError("too large", "custom", { limit: 32_768, requested: 40_012 });

    expect(error).toBeInstanceOf(LLMStreamError);
    expect(error).toBeInstanceOf(LLMContextLengthError);
    expect(error.name).toBe("LLMContextLengthError");
    expect(error).toMatchObject({ provider: "custom", limit: 32_768, requested: 40_012 });
    expect(isContextLengthError(error)).toBe(true);
    expect(isRetryableError(error)).toBe(false);
  });

  test("it carries no number the server did not state", () => {
    const error = new LLMContextLengthError("too large", "openai");

    expect(error.limit).toBeUndefined();
    expect(error.requested).toBeUndefined();
  });

  test.each(OVERFLOW_ANSWERS.map((answer) => [answer.server, answer] as const))(
    "%s: a stream error with its sentence is an overflow too, and is not sent again",
    (_server, answer) => {
      const error = new LLMStreamError(`Custom API error: ${sentenceOf(answer.body)}`, "custom");
      expect(isContextLengthError(error)).toBe(true);
      expect(isRetryableError(error)).toBe(false);
    },
  );

  test("a rate limit stays a rate limit whatever its text says", () => {
    const error = new LLMRateLimitError("prompt is too long: 40012 tokens > 32768 maximum", "custom");

    expect(isContextLengthError(error)).toBe(false);
    expect(isRetryableError(error)).toBe(true);
  });

  test("a thrown text is read, and nothing thrown is not an overflow", () => {
    expect(isContextLengthError("the request exceeds the available context size")).toBe(true);
    expect(isContextLengthError(null)).toBe(false);
  });
});
