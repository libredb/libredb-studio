/**
 * Who states the window of the configured model, per provider kind (#3883).
 *
 * Each reader asks its sources in order and stops at the first that answers. `served` means that the running server
 * said it and `declared` that a catalogue did. The lengths a model was trained for stand beside these numbers in
 * several answers (`n_ctx_train`, Ollama's `model_info`, LM Studio's `max_context_length`) and are never read.
 *
 * The answers these readers were written against are in `tests/fixtures/agent/window/server-answers.ts`.
 */

import { isRecord } from "@/lib/is-record";
import type { StatedWindow } from "./model-window";
import openaiWindows from "./openai-windows.generated.json";
import { type WindowEndpoint, type WindowReading, type WindowReadOptions, WindowSource } from "./source";

export type { WindowEndpoint, WindowFetch, WindowReading, WindowReadOptions } from "./source";

/** How the reader of one provider kind is called. */
export type WindowReader = (endpoint: WindowEndpoint, options: WindowReadOptions) => Promise<WindowReading>;

/** `value` as a number of tokens, or undefined: zero, null and text are how servers say that they do not know. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The records in `holder[key]`, or undefined when there is no list. */
function recordsIn(holder: unknown, key: string): Record<string, unknown>[] | undefined {
  const list = isRecord(holder) ? holder[key] : undefined;
  return Array.isArray(list) ? list.filter(isRecord) : undefined;
}

// ─── OpenAI-compatible servers ──────────────────────────────────────────────

/** The window in one entry of `GET /models`, from the first field that holds one. */
function listedWindow(entry: Record<string, unknown>): StatedWindow | undefined {
  const served =
    // vLLM and SGLang, then llama.cpp, whose number is that of one request slot.
    tokenCount(entry.max_model_len) ?? tokenCount(isRecord(entry.meta) ? entry.meta.n_ctx : undefined);
  if (served !== undefined) return { tokens: served, basis: "served" };

  const context = tokenCount(entry.context_length);
  if (context !== undefined) {
    // A router names the model's window and that of the host it prefers. A request has to fit the smaller.
    const top = tokenCount(isRecord(entry.top_provider) ? entry.top_provider.context_length : undefined);
    return { tokens: Math.min(context, top ?? context), basis: "declared" };
  }

  const declared = tokenCount(entry.context_window) ?? tokenCount(entry.max_context_length);
  if (declared !== undefined) return { tokens: declared, basis: "declared" };

  const input = tokenCount(entry.max_input_tokens);
  return input === undefined ? undefined : { tokens: input, basis: "declared", input };
}

/** The window LM Studio loaded this model with: the smallest, because a request may reach any instance. */
function loadedInstanceWindow(answer: unknown, model: string): StatedWindow | undefined {
  for (const entry of recordsIn(answer, "models") ?? []) {
    const instances = recordsIn(entry, "loaded_instances") ?? [];
    if (entry.key !== model && !instances.some((instance) => instance.id === model)) continue;
    const windows = instances
      .map((instance) => tokenCount(isRecord(instance.config) ? instance.config.context_length : undefined))
      .filter((window) => window !== undefined);
    return windows.length === 0 ? undefined : { tokens: Math.min(...windows), basis: "served" };
  }
  return undefined;
}

/** The reader of `custom`, and of `openai` on a host that is not OpenAI's own. */
export async function readCompatibleWindow(
  endpoint: WindowEndpoint,
  options: WindowReadOptions,
): Promise<WindowReading> {
  const source = new WindowSource(endpoint, options);

  const listed = recordsIn(await source.get(`${source.basePath}/models`), "data")?.find(
    (entry) => entry.id === endpoint.model || (Array.isArray(entry.aliases) && entry.aliases.includes(endpoint.model)),
  );
  const stated = listed === undefined ? undefined : listedWindow(listed);
  if (stated !== undefined) return source.reading("error", stated);

  // An Ollama is often configured as a custom endpoint. Its shape is what tells it, because LM Studio answers a path it
  // does not have with 200 and an error in the body.
  const inMemory = recordsIn(await source.get(OLLAMA_MODELS_IN_MEMORY), "models");
  if (inMemory !== undefined) return ollamaReading(source, endpoint.model, options, inMemory);

  return source.reading(
    "error",
    loadedInstanceWindow(await source.get("/api/v1/models"), endpoint.model) ?? "not-stated",
  );
}

// ─── Ollama ─────────────────────────────────────────────────────────────────

const OLLAMA_MODELS_IN_MEMORY = "/api/ps";

/** `name` and `name:latest` are one model. A registry's port also has a colon, so only the last part is looked at. */
function withTag(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1).includes(":") ? name : `${name}:latest`;
}

function inMemoryEntry(
  entries: readonly Record<string, unknown>[],
  model: string,
): Record<string, unknown> | undefined {
  return entries.find((entry) => typeof entry.name === "string" && withTag(entry.name) === withTag(model));
}

/**
 * The window of a server that answered as Ollama. It decides the size when it loads the model and states it nowhere
 * before, so for a question the model is loaded first. A request that does not fit loses its oldest messages, and the
 * answer says nothing about it, whatever kind the server is configured as.
 */
async function ollamaReading(
  source: WindowSource,
  model: string,
  options: WindowReadOptions,
  inMemory: readonly Record<string, unknown>[],
): Promise<WindowReading> {
  let entry = inMemoryEntry(inMemory, model);
  if (entry === undefined) {
    if (options.loadTimeoutMs === undefined) return source.reading("silent", "not-loaded");
    // A model and no prompt loads it and generates nothing.
    const loaded = await source.post("/api/generate", { model }, options.loadTimeoutMs);
    if (loaded === undefined) return source.reading("silent", "not-stated");
    entry = inMemoryEntry(recordsIn(await source.get(OLLAMA_MODELS_IN_MEMORY), "models") ?? [], model);
  }
  const tokens = tokenCount(entry?.context_length);
  return source.reading("silent", tokens === undefined ? "not-stated" : { tokens, basis: "served" });
}

/** The reader of `ollama`. */
export async function readOllamaWindow(endpoint: WindowEndpoint, options: WindowReadOptions): Promise<WindowReading> {
  const source = new WindowSource(endpoint, options);
  const inMemory = recordsIn(await source.get(OLLAMA_MODELS_IN_MEMORY), "models");
  if (inMemory === undefined) return source.reading("silent", "not-stated");
  return ollamaReading(source, endpoint.model, options, inMemory);
}

// ─── Hosted providers ───────────────────────────────────────────────────────

const OPENAI_HOST = "https://api.openai.com";

const OPENAI_WINDOWS: Readonly<Record<string, { readonly context: number; readonly input?: number }>> =
  openaiWindows.models;

/**
 * The reader of `openai`. OpenAI's own model list has no window in it, so on its host the vendored list answers, by
 * exact id: an id it does not hold is unknown, and is never guessed from a prefix or a family.
 */
export async function readOpenAIWindow(endpoint: WindowEndpoint, options: WindowReadOptions): Promise<WindowReading> {
  const source = new WindowSource(endpoint, options);
  if (source.address !== OPENAI_HOST) return readCompatibleWindow(endpoint, options);
  if (!Object.hasOwn(OPENAI_WINDOWS, endpoint.model)) return source.reading("error", "not-stated");
  const { context, input } = OPENAI_WINDOWS[endpoint.model];
  return source.reading("error", { tokens: context, basis: "declared", ...(input === undefined ? {} : { input }) });
}

/** The reader of `gemini`, whose limit is one for input, so it is the total and the input limit. */
export async function readGeminiWindow(endpoint: WindowEndpoint, options: WindowReadOptions): Promise<WindowReading> {
  const source = new WindowSource(endpoint, options);
  // As `@ai-sdk/google` builds the path of the model call: an id with a slash in it already names its collection.
  const path = endpoint.model.includes("/") ? endpoint.model : `models/${endpoint.model}`;
  const answer = await source.get(`${source.basePath}/${path}`);
  const input = tokenCount(isRecord(answer) ? answer.inputTokenLimit : undefined);
  return source.reading("error", input === undefined ? "not-stated" : { tokens: input, basis: "declared", input });
}
