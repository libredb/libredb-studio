/**
 * Reads a model endpoint's refusal and says whether it was refused for its size: the request held more tokens than the
 * model's context window.
 *
 * The endpoints agree on no status, field or sentence, so the body's own code is read first and the known sentences
 * after it. Where each sentence was read is said beside its row in `tests/fixtures/llm/context-overflow.ts`.
 *
 * From the same bodies it also reads what an endpoint states of its failure, and whether it refused the API key.
 */

/** The two token counts of an overflow, each present only where the endpoint stated it. */
export interface ContextOverflowTokens {
  /** The model's context window as it is served. */
  readonly limit?: number;
  /** The size of the refused request. */
  readonly requested?: number;
}

export interface ContextOverflow extends ContextOverflowTokens {
  /** What the endpoint said, which is not always the error's message: an SDK that cannot read a body drops it. */
  readonly sentence: string;
}

export interface EndpointRefusal {
  readonly status?: number;
  readonly message: string;
  /** The answer's body, as text or already parsed. */
  readonly body?: unknown;
}

/** What an endpoint says of its own failure, each part present only where it stated one. */
export interface EndpointStatement {
  readonly status?: number;
  /** The name it gives the error, as `invalid_api_key`. */
  readonly code?: string;
  readonly message?: string;
}

/** The value of `code` or `type` that names an overflow. */
const OVERFLOW_CODES: ReadonlySet<unknown> = new Set([
  "context_length_exceeded",
  "exceed_context_size_error",
  "model_context_window_exceeded",
]);

interface OverflowSentence {
  readonly wording: RegExp;
  /** What each capture group of `wording` holds, in order. */
  readonly states: readonly (keyof ContextOverflowTokens)[];
}

/**
 * The sentences that name an overflow, with the numbers each can state.
 *
 * A count is captured only in the exact place a server writes the one it means. vLLM also writes "at least" before a
 * prompt it stopped counting, and a number of characters, and some servers write the prompt and its reply as one sum.
 * None of these is the size of the request in tokens.
 */
const OVERFLOW_SENTENCES: readonly OverflowSentence[] = [
  // OpenAI
  { wording: /exceeds the context window/i, states: [] },
  // vLLM, and OpenAI's older models
  {
    wording:
      /maximum context length is (\d+) tokens\. However, you(?:r (?:prompt|messages|request))?(?: (?:contains|has|fills it with|resulted in|requested(?! \d+ tokens \()) (\d+) (?:input )?tokens)?/i,
    states: ["limit", "requested"],
  },
  // vLLM 0.16 and 0.17
  {
    wording:
      /you passed (\d+) input tokens and requested \S+ output tokens\. However, the model's context length is only (\d+) tokens/i,
    states: ["requested", "limit"],
  },
  {
    wording:
      /you passed \d+ input characters and requested \S+ output tokens\. However, the model's context length is only (\d+) tokens/i,
    states: ["limit"],
  },
  // SGLang's scheduler, and Ollama's MLX models
  {
    wording:
      /input length \((\d+) tokens\) exceeds the (?:maximum allowed|model's maximum context) length \((\d+) tokens\)/i,
    states: ["requested", "limit"],
  },
  // SGLang
  {
    wording: /input \((\d+) tokens\) is longer than the model's context length \((\d+) tokens\)/i,
    states: ["requested", "limit"],
  },
  {
    wording: /exceeds the model's maximum context length of (\d+) tokens\. You requested a total of/i,
    states: ["limit"],
  },
  // llama.cpp
  {
    wording: /(?:request \((\d+) tokens\) )?exceeds the available context size(?: \((\d+) tokens\))?/i,
    states: ["requested", "limit"],
  },
  // LM Studio
  {
    wording:
      /trying to keep the first (\d+) tokens when (?:context the|the context|context) overflows(?:\. However, the model is loaded with (?:a )?context length of only (\d+) tokens)?/i,
    states: ["requested", "limit"],
  },
  {
    wording:
      /tokens to keep from the initial prompt is greater than the context length(?: \(n_keep: (\d+) ?>= ?n_ctx: (\d+)\))?/i,
    states: ["requested", "limit"],
  },
  // Gemini
  {
    wording: /input token count(?: \((\d+)\))? exceeds the maximum number of tokens allowed(?: \(?(\d+)\)?)?/i,
    states: ["requested", "limit"],
  },
  // Anthropic, and Ollama's cloud models
  {
    wording: /prompt is too long(?:: (\d+)(?: tokens >|, model maximum context length:) (\d+))?/i,
    states: ["requested", "limit"],
  },
  // Ollama's cloud models too, by how many tokens it was too long
  { wording: /prompt too long; exceeded max context length/i, states: [] },
];

/** A refusal of the reply's length, which can name the window too, and which a shorter request does not repair. */
const OUTPUT_LIMIT = /\bmax_(?:completion_|output_|new_)?tokens\b|maximum output/i;

/** An error that quotes what the model wrote: a tool call the endpoint could not parse, a frame the SDK could not. */
const QUOTES_THE_MODEL = /pars(?:e|ing) tool call|^(?:type validation|json parsing) failed/i;

const RATE_LIMITED = 429;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const tokenCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const withoutUnstated = (limit: number | undefined, requested: number | undefined): ContextOverflowTokens => ({
  ...(limit === undefined ? {} : { limit }),
  ...(requested === undefined ? {} : { requested }),
});

/** The body as a value. A text that is not JSON is no body to read fields from: a proxy's page, or a cut answer. */
function parsedBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The places an endpoint puts an error's fields: the body itself, its `error`, and a stream frame's `response.error`.
 * Gemini's OpenAI-compatible endpoint sends its body in an array.
 */
function errorsIn(body: unknown): readonly unknown[] {
  const bodies: readonly unknown[] = Array.isArray(body) ? body : [body];
  return bodies
    .filter(isFields)
    .flatMap((fields) => [fields.error, isFields(fields.response) ? fields.response.error : undefined, fields]);
}

const isStated = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** What a refusal's body says of the error, and the status it came with. */
export function readEndpointStatement({ status, body }: Omit<EndpointRefusal, "message">): EndpointStatement {
  const errors = errorsIn(parsedBody(body));
  const fields = errors.filter(isFields);
  const code = fields.flatMap((error) => [error.code, error.status, error.type]).find(isStated);
  const message = [...fields.map((error) => error.message), ...errors].find(isStated);
  return {
    ...(status === undefined ? {} : { status }),
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
  };
}

/** The reason Google states beside status 400 for an API key it does not know. */
const KEY_REFUSED_REASON = "API_KEY_INVALID";

/**
 * Whether a refusal's body names the API key as its reason, in the `details` of its error.
 *
 * Only that field is read and never the sentence, so a body that does not state the reason is not taken for one.
 */
export function readKeyRefusal({ body }: Pick<EndpointRefusal, "body">): boolean {
  return errorsIn(parsedBody(body))
    .filter(isFields)
    .flatMap(({ details }) => (Array.isArray(details) ? (details as readonly unknown[]) : []))
    .some((detail) => isFields(detail) && detail.reason === KEY_REFUSED_REASON);
}

/**
 * The overflow a refusal states, or null when it is anything else.
 *
 * A 429 is a rate limit whatever its text says, because its repair is to wait.
 */
export function readContextOverflow({ status, message, body }: EndpointRefusal): ContextOverflow | null {
  if (status === RATE_LIMITED) return null;

  const errors = errorsIn(parsedBody(body));
  const fields = errors.filter(isFields);
  const sentences = [...fields.map((error) => error.message), ...errors, message].filter(
    (text): text is string => typeof text === "string",
  );
  const spoken = readSentences(sentences);

  const named = fields.find((error) => OVERFLOW_CODES.has(error.code) || OVERFLOW_CODES.has(error.type));
  if (named === undefined) return spoken;
  return {
    sentence: spoken?.sentence ?? message,
    ...withoutUnstated(
      tokenCount(named.n_ctx) ?? spoken?.limit,
      tokenCount(named.n_prompt_tokens) ?? spoken?.requested,
    ),
  };
}

function readSentences(sentences: readonly string[]): ContextOverflow | null {
  for (const sentence of sentences) {
    if (OUTPUT_LIMIT.test(sentence) || QUOTES_THE_MODEL.test(sentence)) continue;
    for (const { wording, states } of OVERFLOW_SENTENCES) {
      const found = wording.exec(sentence);
      if (found === null) continue;
      // A group that took no part is undefined, and `Number` of it is no token count.
      const stated = (count: keyof ContextOverflowTokens) => tokenCount(Number(found[states.indexOf(count) + 1]));
      return { sentence, ...withoutUnstated(stated("limit"), stated("requested")) };
    }
  }
  return null;
}
