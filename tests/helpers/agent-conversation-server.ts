/**
 * A Studio server that keeps the agent's conversations, as far as the panel can tell (#3891): it takes a question,
 * streams its entries, tells a conversation, lists them, stops an answer and hands out rows. Every request is recorded,
 * and `instead` answers in the server's place.
 */
import { mock } from "bun:test";

export type Json = Record<string, unknown>;

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const event = (body: Json, atMs = 1_002): Json => ({ kind: "event", event: { atMs, ...body } });

const encoder = new TextEncoder();

interface KeptQuestion {
  readonly runId: string;
  readonly question: string;
  readonly attachments: readonly unknown[];
  readonly containers?: unknown;
  readonly permission: string | null;
  readonly askedAtMs: number;
  readonly lines: Json[];
  readonly readers: Set<ReadableStreamDefaultController<Uint8Array>>;
  state: string;
}

interface KeptConversation {
  readonly id: string;
  readonly connectionId: string;
  readonly catalog?: string;
  readonly questions: KeptQuestion[];
}

const ENDS = new Map([
  ["succeeded", "answered"],
  ["failed", "failed"],
  ["cancelled", "stopped"],
]);

export class AgentConversationServer {
  readonly conversations = new Map<string, KeptConversation>();
  readonly requests: { readonly method: string; readonly path: string; readonly body?: Json }[] = [];
  /** Answers instead of the server, by "METHOD path". */
  readonly instead = new Map<string, (init?: RequestInit) => Response | Promise<Response>>();
  private asked = 0;

  constructor() {
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) =>
      this.answer(String(input), init),
    ) as unknown as typeof fetch;
  }

  /** The bodies of the questions that were sent. */
  get questions(): readonly Json[] {
    return this.requests.flatMap(({ method, path, body }) =>
      method === "POST" && path === "/api/agent/runs" ? [body as Json] : [],
    );
  }

  count(method: string, path: string): number {
    return this.requests.filter((request) => request.method === method && request.path === path).length;
  }

  /** Keeps a question the page did not ask, in a new conversation or in the one of `into`. */
  keep(
    question: string,
    lines: readonly Json[],
    over: {
      into?: string;
      connectionId?: string;
      catalog?: string;
      askedAtMs?: number;
      permission?: string;
      attachments?: readonly unknown[];
      containers?: unknown;
    } = {},
  ): string {
    this.asked += 1;
    const runId = `arun_${this.asked}`;
    const id = over.into ?? runId;
    const conversation = this.conversations.get(id) ?? {
      id,
      connectionId: over.connectionId ?? "seed:shop",
      ...(over.catalog === undefined ? {} : { catalog: over.catalog }),
      questions: [],
    };
    this.conversations.set(id, conversation);
    const steps = conversation.questions.map((kept) => ({ runId: kept.runId, objective: kept.question }));
    const kept: KeptQuestion = {
      runId,
      question,
      attachments: over.attachments ?? [],
      ...(over.containers === undefined ? {} : { containers: over.containers }),
      permission: over.permission ?? "read-data",
      askedAtMs: over.askedAtMs ?? 1_000,
      lines: [{ kind: "run-opened", atMs: 1_000, runId, mode: "agent", thread: { threadId: id, steps, text: "" } }],
      readers: new Set(),
      state: "working",
    };
    conversation.questions.push(kept);
    this.record(runId, ...lines);
    return runId;
  }

  /** What is recorded of a question from now on. Its end closes the stream, as the ledger's does. */
  record(runId: string, ...lines: readonly Json[]): void {
    const kept = this.question(runId);
    if (kept === undefined) throw new Error(`no question ${runId}`);
    kept.lines.push(...lines);
    const ending = lines
      .map(({ event: body }) => body as Json | undefined)
      .find((body) => body?.kind === "run-finished");
    if (ending !== undefined) kept.state = ENDS.get(String(ending.status)) ?? "failed";
    for (const reader of kept.readers) {
      reader.enqueue(encoder.encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
      if (ending !== undefined) reader.close();
    }
    if (ending !== undefined) kept.readers.clear();
  }

  /** Ends the streams of a question without its end: an error where the wire was cut, a close where it just stopped. */
  cut(runId: string, how: "error" | "close" = "error"): void {
    const kept = this.question(runId);
    for (const reader of kept?.readers ?? []) {
      if (how === "close") reader.close();
      else reader.error(new Error("the wire was cut"));
    }
    kept?.readers.clear();
  }

  private question(runId: string): KeptQuestion | undefined {
    return [...this.conversations.values()].flatMap(({ questions }) => questions).find((kept) => kept.runId === runId);
  }

  private async answer(path: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : undefined;
    this.requests.push({ method, path, ...(body === undefined ? {} : { body }) });
    const instead = this.instead.get(`${method} ${path}`);
    if (instead !== undefined) return instead(init);
    if (method === "POST" && path === "/api/agent/runs") return this.take(body as Json);
    if (path.split("?")[0] === "/api/agent/conversations")
      return this.list(new URL(path, "http://studio").searchParams);
    const conversation = /^\/api\/agent\/conversations\/([^/]+)$/.exec(path)?.[1];
    if (conversation !== undefined) return this.tell(decodeURIComponent(conversation));
    const [, runId = "", stream] = /^\/api\/agent\/runs\/([^/]+)(\/stream)?$/.exec(path) ?? [];
    const kept = this.question(runId);
    if (kept === undefined) return json({ error: "Not found" }, 404);
    if (method === "DELETE") return json({ runId });
    return stream === undefined ? json({ error: "Not found" }, 404) : this.stream(kept, init?.signal ?? undefined);
  }

  private take(body: Json): Response {
    const { objective, connectionId, catalog, conversationId, permission } = body as Record<string, string | undefined>;
    const conversation = conversationId === undefined ? undefined : this.conversations.get(conversationId);
    if (conversationId !== undefined && conversation === undefined) return json({ error: "No such conversation" }, 404);
    const working = conversation?.questions.find(({ state }) => state === "working");
    if (working !== undefined) {
      const error = "A question of this conversation is still being answered";
      return json({ error, workingRunId: working.runId }, 409);
    }
    const askedAtMs = Date.now();
    const runId = this.keep(String(objective), [], {
      into: conversationId,
      connectionId,
      catalog,
      askedAtMs,
      permission,
      attachments: body.attachments as readonly unknown[] | undefined,
      containers: body.containers,
    });
    return json({ runId, permission }, 202);
  }

  private tell(id: string): Response {
    const conversation = this.conversations.get(id);
    if (conversation === undefined) return json({ error: "No such conversation" }, 404);
    const turns = conversation.questions.map(({ lines, readers: _, ...kept }) => ({
      ...kept,
      events: lines.flatMap((line) => (line.kind === "event" ? [line.event] : [])),
      notes: [],
      answerText: null,
    }));
    const { connectionId, catalog } = conversation;
    return json({ id, connectionId, catalog, permission: turns.at(-1)?.permission ?? null, turns });
  }

  private list(asked: URLSearchParams): Response {
    const [connection, database] = [asked.get("connectionId"), asked.get("catalog") ?? undefined];
    const wanted = [...this.conversations.values()].filter(
      ({ connectionId, catalog }) =>
        connection === null || (connectionId === connection && catalog === database) !== asked.has("others"),
    );
    const conversations = wanted.map(({ id, connectionId, catalog, questions }) => ({
      id,
      connectionId,
      catalog,
      question: questions[0].question,
      questionCount: questions.length,
      updatedAtMs: questions[questions.length - 1].askedAtMs,
      state: questions[questions.length - 1].state,
    }));
    return json({ conversations: conversations.toReversed(), nextCursor: null });
  }

  private stream(kept: KeptQuestion, signal?: AbortSignal): Response {
    let own: ReadableStreamDefaultController<Uint8Array>;
    return new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          own = controller;
          controller.enqueue(encoder.encode(kept.lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
          if (kept.state !== "working") {
            controller.close();
            return;
          }
          kept.readers.add(controller);
          signal?.addEventListener("abort", () => {
            if (kept.readers.delete(own)) own.error(new DOMException("The page moved on.", "AbortError"));
          });
        },
        cancel: () => {
          kept.readers.delete(own);
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } },
    );
  }
}

// What a question records, in the words of the ledger.

export const DRIVER = event({ kind: "driver-resolved", modelId: "qwen3.6:35b" });
export const SCHEMA = event({ kind: "context-reused", fingerprint: "ctx", tableCount: 120, ageMs: 10 });

/** A query that ran: its text, the call and its rows. */
export const ran = (runId: string, step: string, sql: string, rowCount: number, columnNames = ["name", "total"]) => [
  event({ kind: "statement-drafted", stepId: step, fingerprint: step, sql }),
  event({ kind: "tool-invoked", stepId: step, tool: "run_read_query" }),
  event({
    kind: "tool-completed",
    stepId: step,
    resultId: "r1",
    artifact: {
      runId,
      correlationId: `${runId}-${step}`,
      operationId: "sql.query.read",
      summary: { rowCount, columnNames, elapsedMs: 100 },
    },
  }),
];
export const says = (turn: number, text: string): Json => ({ kind: "answer-text", turn, text });
export const closing = (text: string): Json => event({ kind: "closing-statement", text });
export const ended = (over: Json = {}): Json =>
  event({
    kind: "run-finished",
    status: "succeeded",
    stopReason: "model-stopped",
    goalVerdict: { outcome: "answered", verifier: "agent-investigation.2" },
    ...over,
  });
