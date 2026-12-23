/**
 * A stand-in for a model server, for tests, `e2e/` and hand checks (#3884).
 *
 * It answers the routes the agent uses, `GET /v1/models` and `POST /v1/chat/completions`, and Ollama's `GET /api/ps` and
 * `POST /api/generate`, with the turns a script names. It keeps every request it received. Plain `node:http` without a
 * package, so it runs under bun and under node, where Playwright starts it.
 *
 * ```ts
 * const server = await startStandInModelServer({
 *   states: "ollama",
 *   window: 4_096,
 *   script: [{ toolCalls: [{ name: "inspect_schema", arguments: {} }] }, { text: "There are two tables." }],
 * });
 * // LLM_PROVIDER=custom LLM_API_URL=server.baseUrl LLM_MODEL=server.model
 * server.window = 32_768; // Every member can be changed while it runs.
 * server.requests; // What it was sent.
 * await server.stop();
 * ```
 *
 * The capability probe and the workflow classifier ask before a run is opened. They are answered without the script, so
 * a script holds the turns of runs alone.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { estimateTokens } from "../../src/lib/agent/context/estimate";

/** One turn of the model. */
export interface StandInReply {
  readonly text?: string;
  readonly toolCalls?: readonly { readonly name: string; readonly arguments: unknown }[];
  /** `tool_calls` with a tool call and `stop` without one, unless this says otherwise. */
  readonly finishReason?: string;
  /** The reported `prompt_tokens`. Absent, it is the count of what was read; `none` reports no usage at all. */
  readonly reportedInput?: number | "none";
  /** How long the server waits before it answers. */
  readonly delayMs?: number;
  /** How long it waits between two pieces of a streamed text. */
  readonly pieceDelayMs?: number;
}

/** An answer that is no turn: a status and its JSON body. */
export interface StandInRefusal {
  readonly status: number;
  readonly body: unknown;
  readonly delayMs?: number;
}

export type StandInAnswer = StandInReply | StandInRefusal;

/** The answers to the turns, in order, or a function that decides each one from what was sent. */
export type StandInScript = readonly StandInAnswer[] | ((request: StandInRequest) => StandInAnswer);

export interface StandInMessage {
  readonly role: string;
  /** The text of the message, whatever form its content was sent in. */
  readonly text: string;
}

/** A request for a completion, as it arrived. */
export interface StandInRequest {
  readonly purpose: "turn" | "probe" | "classification";
  readonly messages: readonly StandInMessage[];
  /** The names of the tools that were offered. */
  readonly tools: readonly string[];
  /** The tokens of the tool definitions and all messages, by Studio's own estimate. */
  readonly sentTokens: number;
  /** The tokens left after the server dropped what did not fit; `sentTokens` when nothing was dropped. */
  readonly readTokens: number;
  /** The JSON body. */
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * What the server does with a request that is larger than its capacity: it refuses it, with this answer or llama.cpp's,
 * or it drops the oldest messages and answers as if nothing happened, as Ollama does.
 */
export type StandInOverflow = { readonly refuse: StandInRefusal | "llama.cpp" } | "cut";

/** How the server states its window: as one of these servers does, or not at all. */
export type StandInStatement = "vllm" | "llama.cpp" | "ollama" | "nothing";

export interface StandInOptions {
  /** 0, the default, takes a free port. */
  readonly port?: number;
  readonly model?: string;
  readonly states?: StandInStatement;
  /** The window it states, 32,768 by default. */
  readonly window?: number;
  /** The tokens it really has room for, where that is less than it states. */
  readonly capacity?: number;
  /** `cut` for `ollama` and llama.cpp's refusal for the others, unless this says otherwise. */
  readonly overflow?: StandInOverflow;
  /**
   * Whether an `ollama` or a `llama.cpp` has the model in memory. False: it states no window until it is asked for the
   * model, which an Ollama and a llama.cpp router do.
   */
  readonly loaded?: boolean;
  readonly script?: StandInScript;
}

const PROBE_TOOL = "libredb_capability_probe";
const CLASSIFIER_WORDS = "You classify a database task into exactly one workflow.";
/** What a classification is answered with. */
const CLASSIFIED_AS = "investigation";
const PIECE = /[\s\S]{1,14}/g;

type Fields = Readonly<Record<string, unknown>>;

export class StandInModelServer {
  readonly model: string;
  states: StandInStatement;
  window: number;
  capacity: number | undefined;
  overflow: StandInOverflow | undefined;
  loaded: boolean;
  /** Every completion that was asked for. */
  readonly requests: StandInRequest[] = [];
  /** Every request of any kind, as `METHOD /path`. */
  readonly asked: string[] = [];

  private script: StandInScript;
  private answered = 0;
  private toolCallCount = 0;
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });

  constructor(options: StandInOptions) {
    this.model = options.model ?? "stand-in";
    this.states = options.states ?? "llama.cpp";
    this.window = options.window ?? 32_768;
    this.capacity = options.capacity;
    this.overflow = options.overflow;
    this.loaded = options.loaded ?? true;
    this.script = options.script ?? [];
  }

  /** The requests that were turns of a run. */
  get turns(): readonly StandInRequest[] {
    return this.requests.filter((request) => request.purpose === "turn");
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** The value for `LLM_API_URL`. */
  get baseUrl(): string {
    return `${this.origin}/v1`;
  }

  /** Answers the next turns from a new script, from its start, and forgets the requests received so far. */
  play(script: StandInScript): void {
    this.script = script;
    this.answered = 0;
    this.requests.length = 0;
    this.asked.length = 0;
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", resolve);
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.close((error) => (error === undefined ? resolve() : reject(error)));
      this.server.closeAllConnections();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const route = `${request.method} ${new URL(request.url ?? "/", "http://stand-in").pathname}`;
    this.asked.push(route);
    const text = await bodyText(request);
    if (route === "GET /v1/models") return json(response, 200, { object: "list", data: [this.listing()] });
    if (route === "POST /v1/chat/completions") return this.complete(JSON.parse(text) as Fields, response);
    if (this.states === "ollama" && route === "GET /api/ps") return json(response, 200, { models: this.inMemory() });
    if (this.states === "ollama" && route === "POST /api/generate") {
      this.loaded = true;
      return json(response, 200, { model: this.model, response: "", done: true, done_reason: "load" });
    }
    return json(response, 404, { error: { message: "File Not Found", type: "not_found_error", code: 404 } });
  }

  /** The model's entry in `GET /v1/models`, with the window where this server puts it. */
  private listing(): Fields {
    const owner = this.states === "llama.cpp" ? "llamacpp" : this.states;
    const entry = { id: this.model, object: "model", created: 1, owned_by: owner };
    if (this.states === "vllm") return { ...entry, max_model_len: this.window };
    if (this.states === "llama.cpp" && this.loaded) return { ...entry, meta: { n_ctx: this.window } };
    return entry;
  }

  private inMemory(): readonly Fields[] {
    return this.loaded ? [{ name: this.model, model: this.model, context_length: this.window }] : [];
  }

  private async complete(body: Fields, response: ServerResponse): Promise<void> {
    // A request for a completion loads the model, as the load without a prompt does.
    this.loaded = true;
    const { request, refusal } = this.receive(body);
    this.requests.push(request);
    const answer = refusal ?? this.answerTo(request);

    if (answer.delayMs !== undefined) await pause(answer.delayMs);
    if ("status" in answer) return json(response, answer.status, answer.body);
    const completion = this.completionOf(answer, request);
    return body.stream === true ? stream(response, body, answer, completion) : json(response, 200, whole(completion));
  }

  /** The request as it is recorded, and the refusal where it is too large for a server that refuses. */
  private receive(body: Fields): { readonly request: StandInRequest; readonly refusal?: StandInRefusal } {
    const messages = records(body.messages).map((message) => ({ role: String(message.role), text: textOf(message) }));
    const tools = records(body.tools);
    const names = tools.map((tool) => String((tool.function as Fields).name));
    const costs = records(body.messages).map((message, index) =>
      estimateTokens(
        `${messages[index].text}${message.tool_calls === undefined ? "" : JSON.stringify(message.tool_calls)}`,
      ),
    );
    // Each definition without the JSON around it, as Studio counts the request it sends.
    const definitions = sum(tools.map((tool) => estimateTokens(JSON.stringify(tool.function))));
    const sentTokens = definitions + sum(costs);
    const capacity = this.capacity ?? this.window;
    const request = { purpose: purposeOf(messages, names), messages, tools: names, sentTokens, body };
    if (sentTokens <= capacity) return { request: { ...request, readTokens: sentTokens } };

    const overflow = this.overflow ?? (this.states === "ollama" ? "cut" : { refuse: "llama.cpp" });
    if (overflow === "cut") {
      return { request: { ...request, readTokens: leftAfterCut(messages, costs, definitions, capacity) } };
    }
    return {
      request: { ...request, readTokens: 0 },
      refusal: overflow.refuse === "llama.cpp" ? llamaCppRefusal(sentTokens, capacity) : overflow.refuse,
    };
  }

  private answerTo(request: StandInRequest): StandInAnswer {
    if (request.purpose === "probe") return { toolCalls: [{ name: PROBE_TOOL, arguments: { acknowledged: true } }] };
    if (request.purpose === "classification") return { text: CLASSIFIED_AS };
    if (typeof this.script === "function") return this.script(request);
    this.answered += 1;
    // Status 400, because the agent sends nothing again after it, so the test sees the missing answer at once.
    return (
      this.script[this.answered - 1] ?? {
        status: 400,
        body: { error: { message: `The stand-in's script has no answer for turn ${this.answered}.`, code: "script" } },
      }
    );
  }

  private completionOf(reply: StandInReply, request: StandInRequest): Completion {
    const toolCalls = (reply.toolCalls ?? []).map((call) => ({
      id: `call_${++this.toolCallCount}`,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
    const input = reply.reportedInput ?? request.readTokens;
    const output = estimateTokens(`${reply.text ?? ""}${toolCalls.length === 0 ? "" : JSON.stringify(toolCalls)}`);
    return {
      about: { id: `chatcmpl-${this.requests.length}`, created: 1, model: this.model },
      text: reply.text ?? "",
      toolCalls,
      finishReason: reply.finishReason ?? (toolCalls.length === 0 ? "stop" : "tool_calls"),
      ...(input === "none"
        ? {}
        : { usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } }),
    };
  }
}

/** Starts a stand-in on the loopback address. */
export async function startStandInModelServer(options: StandInOptions = {}): Promise<StandInModelServer> {
  const server = new StandInModelServer(options);
  await server.listen(options.port ?? 0);
  return server;
}

interface Completion {
  readonly about: Fields;
  readonly text: string;
  readonly toolCalls: readonly Fields[];
  readonly finishReason: string;
  readonly usage?: Fields;
}

function whole({ about, text, toolCalls, finishReason, usage }: Completion): Fields {
  const message = { role: "assistant", content: text, ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }) };
  return {
    ...about,
    object: "chat.completion",
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  };
}

async function stream(
  response: ServerResponse,
  body: Fields,
  reply: StandInReply,
  { about, text, toolCalls, finishReason, usage }: Completion,
): Promise<void> {
  const frame = (fields: Fields): void => {
    response.write(`data: ${JSON.stringify({ ...about, object: "chat.completion.chunk", ...fields })}\n\n`);
  };
  const choice = (delta: Fields, finish: string | null = null): void =>
    frame({ choices: [{ index: 0, delta, finish_reason: finish }] });

  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  choice({ role: "assistant", content: "" });
  for (const piece of text.match(PIECE) ?? []) {
    // A reader that hung up, because the run was stopped, is sent nothing more.
    if (response.destroyed) return;
    choice({ content: piece });
    if (reply.pieceDelayMs !== undefined) await pause(reply.pieceDelayMs);
  }
  if (toolCalls.length > 0) choice({ tool_calls: toolCalls.map((call, index) => ({ index, ...call })) });
  choice({}, finishReason);
  // As the real servers do: the usage of a stream is sent to a client that asked for it.
  const asksForUsage = (body.stream_options as Fields | undefined)?.include_usage === true;
  if (usage !== undefined && asksForUsage) frame({ choices: [], usage });
  response.end("data: [DONE]\n\n");
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function bodyText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const sum = (numbers: readonly number[]): number => numbers.reduce((total, number) => total + number, 0);

const records = (value: unknown): readonly Fields[] => (Array.isArray(value) ? (value as Fields[]) : []);

function textOf(message: Fields): string {
  if (typeof message.content === "string") return message.content;
  return records(message.content)
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

function purposeOf(messages: readonly StandInMessage[], tools: readonly string[]): StandInRequest["purpose"] {
  if (tools.includes(PROBE_TOOL)) return "probe";
  return messages.some((message) => message.text.includes(CLASSIFIER_WORDS)) ? "classification" : "turn";
}

/** The tokens left when the oldest messages after the instructions are dropped until the rest fits. */
function leftAfterCut(
  messages: readonly StandInMessage[],
  costs: readonly number[],
  definitions: number,
  capacity: number,
): number {
  const isInstruction = (index: number): boolean =>
    messages[index].role === "system" || messages[index].role === "developer";
  let left = definitions + sum(costs);
  for (let index = 0; index < costs.length && left > capacity; index += 1) {
    if (!isInstruction(index)) left -= costs[index];
  }
  return Math.min(left, capacity);
}

/** llama.cpp's refusal (build b12407), with the numbers of this request. */
function llamaCppRefusal(sent: number, capacity: number): StandInRefusal {
  return {
    status: 400,
    body: {
      error: {
        code: 400,
        message: `request (${sent} tokens) exceeds the available context size (${capacity} tokens), try increasing it`,
        type: "exceed_context_size_error",
        n_prompt_tokens: sent,
        n_ctx: capacity,
      },
    },
  };
}
