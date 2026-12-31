/**
 * The answers the window readers are held to, one per server of #3883's table, as each server gives them.
 *
 * "Recorded" means that the answer was read from a running server. Where no such server ran here, the comment names the
 * source or the document its shape is taken from. Some fields no reader looks at are kept, because a real answer has them.
 */

/**
 * llama.cpp (build b12407) started with `-c 32768`, `GET /v1/models`, recorded on 2026-12-23. The second alias is added,
 * for the case that asks by one. `n_ctx_train` is what the model was trained for.
 */
export const LLAMA_CPP_MODELS = {
  models: [{ name: "qwen3.6:35b", model: "qwen3.6:35b", type: "model", capabilities: ["completion"] }],
  object: "list",
  data: [
    {
      id: "qwen3.6:35b",
      aliases: ["qwen3.6:35b", "qwen36"],
      tags: [],
      object: "model",
      created: 1797993679,
      owned_by: "llamacpp",
      meta: {
        vocab_type: 2,
        n_vocab: 248320,
        n_ctx: 32768,
        n_ctx_train: 262144,
        n_embd: 2048,
        n_params: 34660610688,
        size: 20531743232,
        ftype: "Q4_K - Medium",
      },
    },
  ],
};

/** The same server before it states what it serves: only the trained length is there. */
export const LLAMA_CPP_MODELS_TRAINED_ONLY = {
  object: "list",
  data: [{ id: "qwen3.6:35b", object: "model", owned_by: "llamacpp", meta: { n_ctx_train: 262144 } }],
};

/**
 * One model of a llama.cpp router (build b12407, started without a model and with `-c 4096`), `GET /v1/models`, recorded
 * on 2026-12-23 before and after a request loaded the model; `status` is shortened. `context_length` is the length the
 * model was trained for in both, and only the loaded one says what is served.
 */
const LLAMA_CPP_ROUTER_ENTRY = {
  id: "DeepSeek-R1-0528-Qwen3-8B-Q8_0",
  aliases: [],
  tags: [],
  object: "model",
  owned_by: "llamacpp",
  created: 1797998908,
  status: { value: "unloaded" },
  architecture: { input_modalities: ["text"], output_modalities: ["text"] },
  source: "models_dir",
  can_remove: false,
  context_length: 131072,
};

export const LLAMA_CPP_ROUTER_UNLOADED = { data: [LLAMA_CPP_ROUTER_ENTRY], object: "list" };

export const LLAMA_CPP_ROUTER_LOADED = {
  data: [
    {
      ...LLAMA_CPP_ROUTER_ENTRY,
      created: 1797998921,
      status: { value: "loaded" },
      meta: {
        vocab_type: 2,
        n_vocab: 151936,
        n_ctx: 4096,
        n_ctx_train: 131072,
        n_embd: 4096,
        n_params: 8190735360,
        size: 8703561728,
        ftype: "Q8_0",
      },
    },
  ],
  object: "list",
};

/** vLLM 0.33.0, recorded and cut in `permission`: started with `--max-model-len 32768 --served-model-name tiny`, `GET /v1/models`. */
export const VLLM_MODELS = {
  object: "list",
  data: [
    {
      id: "tiny",
      object: "model",
      created: 1797993761,
      owned_by: "vllm",
      root: "/model",
      parent: null,
      max_model_len: 32768,
      permission: [{ id: "modelperm-1", object: "model_permission", allow_sampling: true, organization: "*" }],
    },
  ],
};

/** SGLang 0.5.23 started with `--context-length 32768`, `GET /v1/models`, recorded on 2026-12-23. */
export const SGLANG_MODELS = {
  object: "list",
  data: [
    {
      id: "tiny",
      object: "model",
      created: 1797993922,
      owned_by: "sglang",
      root: "tiny",
      parent: null,
      max_model_len: 32768,
    },
  ],
};

/**
 * A server with a LoRA adapter, `GET /v1/models`, from the sources, not recorded: vLLM 0.33.0 builds an adapter's card
 * without `max_model_len` (`vllm/entrypoints/openai/models/serving.py`), SGLang 0.5.23 with a null one
 * (`python/sglang/srt/entrypoints/http_server.py`). Both name the base model as its `parent`.
 */
export const VLLM_ADAPTER_MODELS = {
  object: "list",
  data: [
    { id: "base", object: "model", owned_by: "vllm", root: "/model", parent: null, max_model_len: 8192 },
    { id: "adapter", object: "model", owned_by: "vllm", root: "/adapters/sql", parent: "base" },
  ],
};

export const SGLANG_ADAPTER_MODELS = {
  object: "list",
  data: [
    { id: "base", object: "model", owned_by: "sglang", root: "base", parent: null, max_model_len: 8192 },
    { id: "adapter", object: "model", owned_by: "sglang", root: "/adapters/sql", parent: "base", max_model_len: null },
  ],
};

/** OpenRouter, both numbers recorded on 2026-12-23, cut to one model whose top provider serves less, `GET /api/v1/models`. */
export const OPENROUTER_MODELS = {
  data: [
    {
      id: "qwen/qwen4-35b-a3b",
      context_length: 1048576,
      top_provider: { context_length: 500000 },
    },
  ],
};

/** Groq and DeepSeek, from their API references, `GET /models`. */
export const CONTEXT_WINDOW_MODELS = {
  object: "list",
  data: [{ id: "hosted", object: "model", owned_by: "hosted", active: true, context_window: 131072 }],
};

/** Mistral, from its API reference, `GET /v1/models`. */
export const MAX_CONTEXT_LENGTH_MODELS = {
  object: "list",
  data: [{ id: "hosted", object: "model", owned_by: "mistralai", max_context_length: 262144 }],
};

/** Anthropic and a LiteLLM proxy that knows the model, from their references, `GET /v1/models`. */
export const MAX_INPUT_TOKENS_MODELS = {
  data: [{ id: "hosted", type: "model", max_input_tokens: 200000, max_tokens: 64000 }],
};

/** Ollama 0.40.25, `GET /v1/models`: ids and nothing about a window (`openai/openai.go`, `Model`). */
export const OLLAMA_OPENAI_MODELS = {
  object: "list",
  data: [{ id: "qwen3:0.6b", object: "model", created: 1797993000, owned_by: "library" }],
};

/** Ollama 0.40.25, `GET /api/ps` before the first call, measured. */
export const OLLAMA_NOTHING_LOADED = { models: [] };

/** The same after it: one entry with its `context_length`, the fields around it those of `ProcessModelResponse`. */
export function ollamaLoaded(name: string, contextLength?: number) {
  return {
    models: [
      {
        name,
        model: name,
        size: 1123872768,
        digest: "7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435",
        details: { format: "gguf", family: "qwen3", parameter_size: "751.63M", quantization_level: "Q4_K_M" },
        expires_at: "2026-12-23T02:05:00.000000000Z",
        size_vram: 1123872768,
        ...(contextLength === undefined ? {} : { context_length: contextLength }),
      },
    ],
  };
}

/** Ollama's answer to `POST /api/generate` with a model and no prompt (its API document, "Load a model"). */
export const OLLAMA_LOAD_DONE = {
  model: "qwen3:0.6b",
  created_at: "2026-12-23T02:00:00.000Z",
  response: "",
  done: true,
  done_reason: "load",
};

/**
 * Ollama Cloud, `POST https://ollama.com/api/show`, recorded on 2026-12-25. Its `GET /api/ps` answers 401 also with a
 * key, and its `GET /v1/models` states no window.
 */
export const OLLAMA_CLOUD_MODEL = {
  capabilities: ["completion", "tools", "thinking"],
  details: {
    parent_model: "gpt-oss:120b",
    format: "",
    family: "gptoss",
    families: null,
    parameter_size: "116829156672",
    quantization_level: "MXFP4",
  },
  model_info: {
    "general.architecture": "gptoss",
    "general.parameter_count": 116829156672,
    "gptoss.context_length": 131072,
    "gptoss.embedding_length": 2880,
  },
  modified_at: "2025-08-05T00:00:00Z",
};

/** The same request for `nemotron-3-ultra`, whose architecture has no name. */
export const OLLAMA_CLOUD_UNNAMED_MODEL = {
  capabilities: ["completion", "thinking", "tools"],
  details: { parent_model: "nemotron-3-ultra", format: "", family: "", families: null, quantization_level: "" },
  model_info: {
    ".context_length": 262144,
    ".embedding_length": 4096,
    "general.architecture": "",
    "general.parameter_count": 550000000000,
  },
  modified_at: "2026-06-04T00:00:00Z",
};

/**
 * LM Studio, from its REST API v1 document (`GET /api/v1/models`): two instances of one model with different windows, and
 * a second model that is on disk only.
 */
export const LM_STUDIO_MODELS = {
  models: [
    {
      type: "llm",
      publisher: "qwen",
      key: "qwen/qwen3-8b",
      display_name: "Qwen3 8B",
      loaded_instances: [
        { id: "qwen/qwen3-8b", config: { context_length: 16384, flash_attention: true } },
        { id: "qwen/qwen3-8b:2", config: { context_length: 8192, flash_attention: true } },
      ],
      max_context_length: 40960,
    },
    {
      type: "llm",
      publisher: "openai",
      key: "openai/gpt-oss-20b",
      display_name: "GPT-OSS 20B",
      loaded_instances: [],
      max_context_length: 131072,
    },
  ],
};

/** LM Studio's answer to a path it does not have: 200 with an error in the body, which is why the shape is checked. */
export const LM_STUDIO_UNKNOWN_PATH = { error: "Unexpected endpoint or method. (GET /api/ps)" };

/** Gemini, from its API reference (`models.get`), `GET /v1beta/models/{model}`. */
export const GEMINI_MODEL = {
  name: "models/gemini-2.5-flash",
  version: "001",
  displayName: "Gemini 2.5 Flash",
  inputTokenLimit: 1048576,
  outputTokenLimit: 65536,
  supportedGenerationMethods: ["generateContent", "countTokens"],
};
