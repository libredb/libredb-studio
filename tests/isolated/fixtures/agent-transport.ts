/**
 * Transport doubles for the agent's model-facing tests (#329, T5).
 *
 * The agent's provider registry and capability probe both drive the ratified AI
 * SDK provider packages over an injected `fetch`, so their tests need wire-level
 * fixtures in the three shapes those packages speak: OpenAI-compatible chat
 * completions (the `ollama` and `custom` kinds), OpenAI's Responses API events
 * (the `openai` kind) and Google's `streamGenerateContent` SSE (the `gemini`
 * kind, the repository's default).
 *
 * Every fixture below was checked against the installed packages rather than
 * written from the vendors' documentation — the frame shapes here are the ones
 * `@ai-sdk/openai@4.0.134` and `@ai-sdk/google@4.0.139` actually parse.
 *
 * `tests/isolated/agent-model-adapter.test.ts` (T4) keeps its own local copies of
 * the doubles it needs: rewriting a reviewed test file to import from here would
 * be churn outside this task's scope, and its copies still assert the same wire.
 */

export interface CapturedRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

/** The transport seam the adapters take; kept structural, matching `AgentFetch`. */
export type FetchDouble = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;

export interface Recording {
  readonly fetch: FetchDouble;
  readonly requests: CapturedRequest[];
}

/** A fetch that answers the given responses in order and records what it was asked. */
export function recordingFetch(...responses: Response[]): Recording {
  const requests: CapturedRequest[] = [];
  let served = 0;

  const fetchImpl: FetchDouble = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    requests.push({
      url: typeof input === "string" ? input : String(input),
      headers,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });

    const response = responses[served++];
    if (!response) throw new Error(`unexpected request #${served} to ${String(input)}`);
    return response;
  };

  return { fetch: fetchImpl, requests };
}

/** A fetch that rejects the way a refused TCP connection does. */
export function failingFetch(message: string): FetchDouble {
  return async () => {
    throw new TypeError(message);
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** An endpoint refusal carrying the endpoint's own words, the way both vendors shape it. */
export function endpointError(status: number, message: string): Response {
  return jsonResponse({ error: { message } }, status);
}

function sseResponse(...events: unknown[]): Response {
  const body = events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function chatChunk(delta: Record<string, unknown>, finishReason: string | null = null): Record<string, unknown> {
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function chatToolCallDelta(name: string, argumentsChunk: string, callId = "call_1"): Record<string, unknown> {
  return {
    tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: argumentsChunk } }],
  };
}

/**
 * An OpenAI-compatible stream carrying one tool call whose arguments arrive in a
 * single frame — the shape a server that buffers its own generation sends.
 *
 * `callId` is settable because a multi-turn run accumulates every turn's messages
 * in one transcript, and two turns sharing a tool-call id would be a transcript no
 * real endpoint would accept back.
 */
export function chatToolCallStream(name: string, argumentsJson: string, callId?: string): Response {
  return sseResponse(
    chatChunk({ role: "assistant", content: null, ...chatToolCallDelta(name, argumentsJson, callId) }),
    chatChunk({}, "tool_calls"),
    "[DONE]",
  );
}

/**
 * TWO tool calls in ONE assistant message, which is what a model does when it decides two
 * readings at once and is the shape that broke the transcript.
 *
 * The protocol says every tool call in an assistant message is answered by its own tool result,
 * with nothing between them. A `user` message pushed after the FIRST result leaves the second call
 * unanswered, and the next request is refused: `Tool result is missing for tool call <id>`. One
 * tool call per turn cannot reach that, so nothing tested it.
 */
export function chatTwoToolCallStream(
  first: { readonly name: string; readonly args: string; readonly id: string },
  second: { readonly name: string; readonly args: string; readonly id: string },
): Response {
  return sseResponse(
    chatChunk({
      role: "assistant",
      content: null,
      tool_calls: [
        { index: 0, id: first.id, type: "function", function: { name: first.name, arguments: first.args } },
        { index: 1, id: second.id, type: "function", function: { name: second.name, arguments: second.args } },
      ],
    }),
    chatChunk({}, "tool_calls"),
    "[DONE]",
  );
}

/** The same tool call with its arguments split across frames, as a token-streaming server sends. */
export function chatToolCallStreamInChunks(name: string, argumentChunks: readonly string[]): Response {
  return sseResponse(
    chatChunk({ role: "assistant", content: null, ...chatToolCallDelta(name, "") }),
    ...argumentChunks.map((chunk) => chatChunk(chatToolCallDelta(name, chunk))),
    chatChunk({}, "tool_calls"),
    "[DONE]",
  );
}

/** An OpenAI-compatible stream that answers in prose instead of calling the tool. */
export function chatTextStream(...deltas: string[]): Response {
  return sseResponse(
    chatChunk({ role: "assistant", content: "" }),
    ...deltas.map((content) => chatChunk({ content })),
    chatChunk({}, "stop"),
    "[DONE]",
  );
}

/**
 * The same prose turn, stopped by the SERVER at its own output limit.
 *
 * The only difference from `chatTextStream` is the final frame, and that is the whole point of
 * the fixture: the body is a perfectly ordinary stream of deltas that simply stops, so a client
 * that does not read `finish_reason` cannot tell it from a model that finished its sentence.
 *
 * Measured against Ollama 0.40.15 with `num_predict` set to 64 in a Modelfile: the last frame is
 * `{"choices":[{"delta":{},"finish_reason":"length"}]}` and the body carries nothing else that
 * says the answer was cut.
 */
export function chatTextCutStream(...deltas: string[]): Response {
  return sseResponse(
    chatChunk({ role: "assistant", content: "" }),
    ...deltas.map((content) => chatChunk({ content })),
    chatChunk({}, "length"),
    "[DONE]",
  );
}

/**
 * A tool call whose turn the server then stopped at its output limit.
 *
 * The arguments are COMPLETE and parse, on purpose, and the case exists because of it: a guard
 * that only refused calls with broken arguments would let this one through, and "the call was
 * finished before the cut" is not something a client can know. Some servers cut a turn after a
 * call has been emitted and before the text that follows it, and the frame they send is exactly
 * this.
 *
 * The measured shape of a cut landing INSIDE the arguments is different and is not modelled here
 * because it is not a `length` at all: on `qwen2.5:1.5b` with `num_predict` 56, 64 and 72 Ollama
 * ends the frame `finish_reason: "tool_calls"` with the arguments field holding a single opening
 * brace and nothing after it, which reaches the loop as an unreadable tool call rather than as a
 * cut turn.
 */
export function chatToolCallCutStream(name: string, argumentsJson: string, callId = "call_1"): Response {
  return sseResponse(
    chatChunk({ role: "assistant", content: null, ...chatToolCallDelta(name, argumentsJson, callId) }),
    chatChunk({}, "length"),
    "[DONE]",
  );
}

/**
 * A whole chat completion answered to a streamed request — what an endpoint that
 * ignores `stream: true` sends. The SDK's SSE parser finds no frames in it, so
 * the response arrives with no incremental part at all.
 */
export function chatBufferedCompletion(content: string): Response {
  return jsonResponse({
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

/** A reasoning item as a stateless (`store: false`) Responses call returns it: opaque, encrypted. */
export interface ResponsesReasoning {
  readonly id: string;
  readonly encryptedContent: string;
}

const responseCreated = { type: "response.created", response: { id: "resp_1", created_at: 1, model: "test-model" } };

const responseCompleted = {
  type: "response.completed",
  response: {
    incomplete_details: null,
    usage: {
      input_tokens: 1,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 1 },
    },
  },
};

/** The reasoning item's two events, at output index 0, or none when the turn carries no reasoning. */
function reasoningEvents(reasoning: ResponsesReasoning | undefined): Record<string, unknown>[] {
  if (reasoning === undefined) return [];
  const item = { type: "reasoning", id: reasoning.id, encrypted_content: reasoning.encryptedContent, summary: [] };
  return [
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_item.done", output_index: 0, item },
  ];
}

/**
 * A Responses API stream carrying one function call, optionally after a reasoning item, in the
 * event shapes `@ai-sdk/openai@4.0.134` parses for its `responses()` model.
 */
export function responsesToolCallStream(
  name: string,
  argumentsJson: string,
  options: { readonly callId?: string; readonly reasoning?: ResponsesReasoning } = {},
): Response {
  const callId = options.callId ?? "call_1";
  const index = options.reasoning === undefined ? 0 : 1;
  const item = { type: "function_call", id: `fc_${callId}`, call_id: callId, name };
  return sseResponse(
    responseCreated,
    ...reasoningEvents(options.reasoning),
    { type: "response.output_item.added", output_index: index, item: { ...item, arguments: "" } },
    { type: "response.function_call_arguments.delta", item_id: item.id, output_index: index, delta: argumentsJson },
    {
      type: "response.output_item.done",
      output_index: index,
      item: { ...item, arguments: argumentsJson, status: "completed" },
    },
    responseCompleted,
  );
}

/** A Responses API stream that answers in prose, optionally after a reasoning item. */
export function responsesTextStream(text: string, options: { readonly reasoning?: ResponsesReasoning } = {}): Response {
  const index = options.reasoning === undefined ? 0 : 1;
  const item = { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [] };
  return sseResponse(
    responseCreated,
    ...reasoningEvents(options.reasoning),
    { type: "response.output_item.added", output_index: index, item },
    { type: "response.output_text.delta", item_id: item.id, output_index: index, delta: text },
    { type: "response.output_item.done", output_index: index, item },
    responseCompleted,
  );
}

/**
 * A Responses stream that ends `incomplete`, which is how the Responses API says the server
 * stopped the answer rather than the model: `response.incomplete` carrying
 * `incomplete_details.reason: "max_output_tokens"`, which `@ai-sdk/openai@4.0.134` maps to the
 * `length` finish reason (`mapOpenAIResponseFinishReason`).
 */
export function responsesTextCutStream(text: string): Response {
  const item = { type: "message", id: "msg_1", role: "assistant", status: "incomplete", content: [] };
  return sseResponse(
    responseCreated,
    { type: "response.output_item.added", output_index: 0, item },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.incomplete",
      response: {
        incomplete_details: { reason: "max_output_tokens" },
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  );
}

/** A Google `streamGenerateContent` SSE stream carrying prose. */
export function geminiTextStream(...deltas: string[]): Response {
  return sseResponse(
    ...deltas.map((text) => ({
      candidates: [{ content: { role: "model", parts: [{ text }] } }],
    })),
    {
      candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    },
  );
}

/**
 * The same prose stream, stopped by the model server at its output limit.
 *
 * Gemini says this with `MAX_TOKENS` rather than with a field of its own, and
 * `@ai-sdk/google@4.0.139` maps it to the `length` finish reason (`mapGoogleFinishReason`). The
 * `CONTINUATION` reason a resumable response carries is mapped the same way.
 */
export function geminiTextCutStream(...deltas: string[]): Response {
  return sseResponse(
    ...deltas.map((text) => ({
      candidates: [{ content: { role: "model", parts: [{ text }] } }],
    })),
    {
      candidates: [{ content: { role: "model", parts: [] }, finishReason: "MAX_TOKENS" }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    },
  );
}

/** A Google `streamGenerateContent` SSE frame carrying one function call. */
export function geminiToolCallStream(name: string, args: Record<string, unknown>): Response {
  return sseResponse({
    candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args } }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  });
}

/**
 * A Google function call carrying no `args` at all. `@ai-sdk/google` recognises
 * this shape as a complete no-argument call and emits the tool call with no delta
 * part, which is why the probe counts `tool-input-start` as streaming evidence.
 */
export function geminiArgumentlessToolCallStream(name: string): Response {
  return sseResponse({
    candidates: [{ content: { role: "model", parts: [{ functionCall: { name } }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  });
}

/**
 * A response that never answers, and that ends the way a REAL `fetch` ends one:
 * by erroring its body with an `AbortError` once the caller's signal fires.
 *
 * The signal has to be threaded in because a body that ignores it does not model
 * a slow endpoint at all — it models a transport that cannot be cancelled, which
 * no platform `fetch` is. Verified against the installed SDK: with the signal
 * honoured it emits an `abort` part and closes the stream (which is what a caller
 * timing a request out has to handle), while a body that ignores the signal hangs
 * for as long as the test runner allows and proves only that the fixture ignored it.
 */
export function chatNeverAnswers(signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener("abort", () => {
        controller.error(new DOMException("The operation was aborted.", "AbortError"));
      });
    },
  });

  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A stream that breaks after delivering one valid frame. */
export function brokenMidStream(firstFrame: Response, message: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(await firstFrame.text()));
      controller.error(new Error(message));
    },
  });

  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
