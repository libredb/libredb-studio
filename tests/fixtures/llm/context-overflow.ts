/**
 * What model servers answer when a request is larger than the model's window.
 *
 * Each body has the shape and the sentence of its server. The numbers alone are changed, to 40,012 tokens sent to a
 * window of 32,768, so one expectation serves every row that states both. The comment above a row says where its text
 * was read; "a real server" is one started for this fixture on 2026-12-23 with a window of 32,768.
 */

export interface OverflowAnswer {
  readonly server: string;
  readonly status: number;
  readonly body: unknown;
  /** The window, only where the body states it. */
  readonly limit?: number;
  /** The size of the request, only where the body states it. */
  readonly requested?: number;
}

const LIMIT = 32_768;
const REQUESTED = 40_012;
const BOTH = { limit: LIMIT, requested: REQUESTED };

/** codex-rs/codex-api/src/sse/responses.rs and codex-rs/core/tests of openai/codex at faed13f33c. */
const OPENAI_SENTENCE = "Your input exceeds the context window of this model. Please adjust your input and try again.";

export const OVERFLOW_ANSWERS: readonly OverflowAnswer[] = [
  {
    server: "OpenAI",
    status: 400,
    body: {
      error: {
        message: OPENAI_SENTENCE,
        type: "invalid_request_error",
        param: "input",
        code: "context_length_exceeded",
      },
    },
  },
  {
    // vllm/renderers/params.py of vllm-project/vllm v0.33.0.
    server: "vLLM",
    status: 400,
    body: {
      error: {
        message:
          "This model's maximum context length is 32768 tokens. However, your prompt contains 40012 input tokens, which exceeds this limit even without any output tokens. Please reduce the length of the input prompt.",
        type: "BadRequestError",
        param: "input_tokens",
        code: 400,
      },
    },
    ...BOTH,
  },
  {
    // Read from a real vLLM 0.33.0. Its tokenizer stops one token over the window, so the size of the request is not
    // known.
    server: "vLLM, prompt cut by its tokenizer",
    status: 400,
    body: {
      error: {
        message:
          "This model's maximum context length is 32768 tokens. However, your prompt contains at least 32769 input tokens, which exceeds this limit even without any output tokens. Please reduce the length of the input prompt. (parameter=input_tokens, value=32769)",
        type: "BadRequestError",
        param: "input_tokens",
        code: 400,
      },
    },
    limit: LIMIT,
  },
  {
    // The same file: a text longer than any prompt of the window is refused by its characters, before it is counted.
    server: "vLLM, counted in characters",
    status: 400,
    body: {
      error: {
        message:
          "This model's maximum context length is 32768 tokens. However, your prompt contains 9000000 characters (more than 4194304 characters, which is the upper bound for 32768 input tokens). Please reduce the length of the input prompt.",
        type: "BadRequestError",
        param: "input_text",
        code: 400,
      },
    },
    limit: LIMIT,
  },
  {
    // vllm/renderers/params.py of v0.16.0 and v0.17.1.
    server: "vLLM 0.16",
    status: 400,
    body: {
      error: {
        message:
          "You passed 40012 input tokens and requested 1024 output tokens. However, the model's context length is only 32768 tokens, resulting in a maximum input length of 31744 tokens. Please reduce the length of the input prompt. (parameter=input_tokens, value=40012)",
        type: "BadRequestError",
        param: "input_tokens",
        code: 400,
      },
    },
    ...BOTH,
  },
  {
    // The same file at the same versions.
    server: "vLLM 0.16, counted in characters",
    status: 400,
    body: {
      error: {
        message:
          "You passed 9000000 input characters and requested 1024 output tokens. However, the model's context length is only 32768 tokens, resulting in a maximum input length of 31744 tokens (at most 4063232 characters). Please reduce the length of the input prompt. (parameter=input_text, value=9000000)",
        type: "BadRequestError",
        param: "input_text",
        code: 400,
      },
    },
    limit: LIMIT,
  },
  {
    // vllm/entrypoints/openai/serving_engine.py of v0.10.1 and v0.14.0, engine/serving.py beside it in v0.17.1.
    server: "vLLM, size of the request",
    status: 400,
    body: {
      error: {
        message:
          "This model's maximum context length is 32768 tokens. However, your request has 40012 input tokens. Please reduce the length of the input messages.",
        type: "BadRequestError",
        param: null,
        code: 400,
      },
    },
    ...BOTH,
  },
  {
    // vllm/entrypoints/openai/serving_engine.py of v0.6.0 and v0.9.0. The first number is the sum of the other two.
    server: "vLLM, older, prompt and reply",
    status: 400,
    body: {
      object: "error",
      message:
        "This model's maximum context length is 32768 tokens. However, you requested 40012 tokens (32000 in the messages, 8012 in the completion). Please reduce the length of the messages or completion.",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
    limit: LIMIT,
  },
  {
    // vllm/entrypoints/openai/serving_engine.py of v0.10.0. Older versions send the error's fields at the top level
    // (the body quoted in meta-llama/llama-verifications issue 58).
    server: "vLLM, older",
    status: 400,
    body: {
      object: "error",
      message:
        "This model's maximum context length is 32768 tokens. However, you requested 40012 tokens in the messages, Please reduce the length of the messages.",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
    ...BOTH,
  },
  {
    // Read from a real SGLang 0.5.23, the check a request meets first.
    server: "SGLang",
    status: 400,
    body: {
      object: "error",
      message: "The input (40012 tokens) is longer than the model's context length (32768 tokens).",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
    ...BOTH,
  },
  {
    // Read from a real SGLang 0.5.23 whose memory pool is shorter than the window.
    server: "SGLang, scheduler",
    status: 400,
    body: {
      object: "error",
      message:
        "Input length (40012 tokens) exceeds the maximum allowed length (32768 tokens). Use a shorter input or enable --allow-auto-truncate.",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
    ...BOTH,
  },
  {
    // Read from a real SGLang 0.5.23, when the prompt fits and the prompt with its reply does not. The total is the sum
    // of both, so the size of the request is not known.
    server: "SGLang, prompt and reply",
    status: 400,
    body: {
      object: "error",
      message:
        "Requested token count exceeds the model's maximum context length of 32768 tokens. You requested a total of 40012 tokens: 32000 tokens from the input messages and 8012 tokens for the completion. Please reduce the number of tokens in the input messages or the completion to fit within the limit.",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
    limit: LIMIT,
  },
  {
    // Read from a real llama.cpp b12407.
    server: "llama.cpp",
    status: 400,
    body: {
      error: {
        code: 400,
        message: "request (40012 tokens) exceeds the available context size (32768 tokens), try increasing it",
        type: "exceed_context_size_error",
        n_prompt_tokens: REQUESTED,
        n_ctx: LIMIT,
      },
    },
    ...BOTH,
  },
  {
    // The body quoted in openclaw/openclaw issue 169187, whose sentence starts with a space.
    server: "LM Studio",
    status: 400,
    body: {
      error:
        " Trying to keep the first 40012 tokens when context the overflows. However, the model is loaded with context length of only 32768 tokens, which is not enough. Try to load the model with a larger context length, or provide a shorter input. Error Data: n/a, Additional Data: n/a",
    },
    ...BOTH,
  },
  {
    // The body quoted in zed-industries/zed issue 33938.
    server: "LM Studio, no numbers",
    status: 400,
    body: { error: "The number of tokens to keep from the initial prompt is greater than the context length." },
  },
  {
    // The body quoted in a22carroll/xml-ai-editor issue 1 and lmstudio-ai/lmstudio-bug-tracker issue 2256.
    server: "LM Studio, n_keep",
    status: 400,
    body: {
      error:
        "The number of tokens to keep from the initial prompt is greater than the context length (n_keep: 40012 >= n_ctx: 32768).",
    },
    ...BOTH,
  },
  {
    // mlxrunner/pipeline.go of ollama/ollama v0.40.25.
    server: "Ollama, MLX models",
    status: 400,
    body: {
      error: {
        message: "input length (40012 tokens) exceeds the model's maximum context length (32768 tokens)",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    },
    ...BOTH,
  },
  {
    // server/responses_compact_test.go of ollama/ollama v0.40.25.
    server: "Ollama, cloud models",
    status: 400,
    body: {
      error: { message: "The prompt is too long: 40012, model maximum context length: 32768", code: null },
    },
    ...BOTH,
  },
  {
    // Ollama Cloud, gemma4:31b, on 2026-12-25.
    server: "Ollama, cloud models, by how much",
    status: 400,
    body: {
      error: {
        message:
          "prompt too long; exceeded max context length by 7244 tokens (ref: 00000000-0000-0000-0000-000000000000)",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    },
  },
  {
    // The body quoted in BerriAI/litellm issue 43014.
    server: "Gemini",
    status: 400,
    body: {
      error: {
        code: 400,
        message: "The input token count (40012) exceeds the maximum number of tokens allowed (32768).",
        status: "INVALID_ARGUMENT",
      },
    },
    ...BOTH,
  },
  {
    // The body quoted in google-gemini/gemini-cli issue 15184.
    server: "Gemini, window alone",
    status: 400,
    body: {
      error: {
        code: 400,
        message: "The input token count exceeds the maximum number of tokens allowed 32768.",
        status: "INVALID_ARGUMENT",
      },
    },
    limit: LIMIT,
  },
  {
    // Gemini's OpenAI-compatible endpoint sends its error in an array (the body quoted in alibaba/open-code-review
    // issue 1042, there with another sentence).
    server: "Gemini, in an array",
    status: 400,
    body: [
      {
        error: {
          code: 400,
          message: "The input token count (40012) exceeds the maximum number of tokens allowed (32768).",
          status: "INVALID_ARGUMENT",
        },
      },
    ],
    ...BOTH,
  },
  {
    // The body quoted in entropy-research/Devon issue 88.
    server: "Anthropic, through a gateway",
    status: 400,
    body: {
      type: "error",
      error: { type: "invalid_request_error", message: "prompt is too long: 40012 tokens > 32768 maximum" },
    },
    ...BOTH,
  },
];

/** The Responses API's failure frame, from the test in codex-rs/codex-api/src/sse/responses.rs at faed13f33c. */
export const OPENAI_RESPONSE_FAILED_FRAME = {
  type: "response.failed",
  sequence_number: 3,
  response: {
    id: "resp_1",
    object: "response",
    created_at: 1_759_510_079,
    status: "failed",
    background: false,
    error: { code: "context_length_exceeded", message: OPENAI_SENTENCE },
    usage: null,
    user: null,
    metadata: {},
  },
};

/** Refusals that read like an overflow and are not one. */
export const OTHER_REFUSALS: readonly { readonly name: string; readonly status: number; readonly body: unknown }[] = [
  {
    name: "a rate limit that counts tokens",
    status: 429,
    body: { error: { message: "too many tokens, please wait before trying again.", type: "rate_limit_error" } },
  },
  {
    name: "a rate limit in an overflow's words",
    status: 429,
    body: { error: { message: "prompt is too long: 40012 tokens > 32768 maximum", code: "context_length_exceeded" } },
  },
  {
    name: "an output limit out of range",
    status: 400,
    body: { error: { message: "max_tokens must be less than or equal to 8192", type: "invalid_request_error" } },
  },
  {
    // vllm/entrypoints/openai/serving_engine.py of vllm-project/vllm v0.11.0.
    name: "an output limit that names the window",
    status: 400,
    body: {
      error: {
        message:
          "'max_tokens' or 'max_completion_tokens' is too large: 40000. This model's maximum context length is 32768 tokens and your request has 12 input tokens (40000 > 32768 - 12).",
        type: "BadRequestError",
        code: 400,
      },
    },
  },
  {
    // Read from a real vLLM 0.33.0.
    name: "an output limit beyond the window",
    status: 400,
    body: {
      error: {
        message:
          "max_tokens=999999 cannot be greater than max_model_len=32768. Please request fewer output tokens. (parameter=max_tokens, value=999999)",
        type: "BadRequestError",
        param: "max_tokens",
        code: 400,
      },
    },
  },
  {
    // Read from a real SGLang 0.5.23.
    name: "an output limit beyond what the model writes",
    status: 400,
    body: {
      object: "error",
      message: "max_completion_tokens is too large: 999999.This model supports at most 32768 completion tokens.",
      type: "BadRequestError",
      param: null,
      code: 400,
    },
  },
  {
    // The sentence `isToolCallParseError` matches; Ollama quotes in it what the model wrote.
    name: "an unreadable tool call whose text speaks of an overflow",
    status: 500,
    body: {
      error: { message: "error parsing tool call: raw='the prompt is too long: 5 tokens > 4 maximum', err=invalid" },
    },
  },
  {
    // `func_args_not_string` in common/chat.cpp of ggml-org/llama.cpp b12407. The body is the one quoted in its issue
    // 29931, with other words of the model after "last read".
    name: "a tool call that cannot be parsed, quoted by its server",
    status: 500,
    body: {
      error: {
        code: 500,
        message:
          "Failed to parse tool call arguments as JSON: [json.exception.parse_error.101] parse error at line 1, column 31: syntax error while parsing value - invalid string: missing closing quote; last read: '\"the prompt is too long: 40012 tokens > 32768 maximum'",
        type: "server_error",
      },
    },
  },
  {
    name: "a maximum output in an overflow's words",
    status: 400,
    body: { error: { message: "The maximum output exceeds the context window of this model.", code: null } },
  },
];
