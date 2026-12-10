/**
 * A fake libSQL server for the package's tests: a loopback HTTP listener that answers Hrana's `/v2/pipeline` with one
 * step per statement a test's `answer` writes, and `/version` as the test's `version` says, recording every request it
 * received (its path, its Authorization header and its body). The real provider, the real Hrana transport and the
 * SDK's request all run; only the server is fake, and nothing leaves the machine.
 */
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";

/** A row set or step as Hrana encodes one. */
export type Cell = Record<string, unknown>;

/** A result step: declared columns, positional typed values, and any envelope member a case overrides. */
export function result(cols: [string, string | null][], rows: Cell[][], extra: Record<string, unknown> = {}): Cell {
  return {
    type: "ok",
    response: {
      type: "execute",
      result: {
        cols: cols.map(([name, decltype]) => ({ name, decltype })),
        rows,
        affected_row_count: 0,
        last_insert_rowid: null,
        replication_index: "1",
        rows_read: rows.length,
        rows_written: 0,
        query_duration_ms: 0.107,
        ...extra,
      },
    },
  };
}

export function text(value: string): Cell {
  return { type: "text", value };
}

export function int(value: number | string): Cell {
  return { type: "integer", value: String(value) };
}

/** A statement's own failure, carried inside an HTTP 200 as Hrana carries it. */
export function failure(message: string, code: string): Cell {
  return { type: "error", error: { message, code } };
}

/** What the server answers one statement with: a step, or a whole HTTP answer that ends the request. */
export type Answer = (sql: string, args: unknown[]) => Cell | HttpAnswer;

/** An HTTP answer in place of the pipeline's: a status and a body, sent as they are. */
export interface HttpAnswer {
  readonly http: { readonly status: number; readonly body: string; readonly headers?: Record<string, string> };
}

function isHttpAnswer(step: Cell | HttpAnswer): step is HttpAnswer {
  return Object.hasOwn(step, "http");
}

export function http(status: number, body: string, headers: Record<string, string> = {}): HttpAnswer {
  return { http: { status, body, headers } };
}

/** One request the server received. */
export interface Received {
  readonly path: string;
  readonly authorization: string | null;
  readonly body: string;
}

/** One statement as it reached the server: its text and its bound values, the wire encoding unwrapped. */
export interface SentStatement {
  readonly sql: string;
  readonly args: unknown[];
}

export interface HranaServer {
  readonly port: number;
  /** The handler each statement is answered with; a test replaces it. */
  answer: Answer;
  /** What `/version` answers. */
  version: HttpAnswer["http"];
  /**
   * Whether a pipeline carrying `sql` is never answered: the server holds the request open until the client goes or
   * the server closes, as a server running a long statement does.
   */
  hang: (sql: string) => boolean;
  /** How long the server waits before it answers a request, in milliseconds: 0 unless a case sets it. */
  delayMs: number;
  readonly received: Received[];
  /** Every statement of every pipeline received, in order. */
  statements(): SentStatement[];
  close(): Promise<void>;
}

interface Statement {
  readonly sql?: string;
  readonly args?: { readonly value?: unknown; readonly base64?: unknown }[];
}

function boundArgs(statement: Statement | undefined): unknown[] {
  return (statement?.args ?? []).map((arg) => arg.value ?? arg.base64);
}

function pipelineStatements(body: string): Statement[] {
  const requests = (JSON.parse(body) as { requests?: { type: string; stmt?: Statement }[] }).requests ?? [];
  return requests.filter((request) => request.type === "execute").map((request) => request.stmt ?? {});
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(body);
}

/**
 * Starts a fake server on `host` (127.0.0.1 unless stated) answering each statement with `answer`: plain HTTP, or HTTPS
 * presenting `tls`'s certificate where it is given.
 */
export async function startHranaServer(
  answer: Answer,
  tls?: { readonly cert: string; readonly key: string },
  host = "127.0.0.1",
): Promise<HranaServer> {
  const received: Received[] = [];
  const state: { answer: Answer; version: HttpAnswer["http"]; hang: (sql: string) => boolean; delayMs: number } = {
    answer,
    version: { status: 200, body: "sqld 0.24.33 (f8fb14f3 2026-08-11)" },
    hang: () => false,
    delayMs: 0,
  };
  const listener: RequestListener = (request, response) => {
    void readBody(request).then(async (body) => {
      const path = request.url ?? "";
      received.push({ path, authorization: request.headers.authorization ?? null, body });
      if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (path === "/version") {
        send(response, state.version.status, state.version.body, state.version.headers);
        return;
      }
      const steps: Cell[] = [];
      const statements = pipelineStatements(body);
      if (statements.some((statement) => state.hang(String(statement.sql)))) return;
      for (const statement of statements) {
        const step = state.answer(String(statement.sql), boundArgs(statement));
        if (isHttpAnswer(step)) {
          send(response, step.http.status, step.http.body, step.http.headers);
          return;
        }
        steps.push(step);
      }
      send(response, 200, JSON.stringify({ baton: null, base_url: null, results: [...steps, { type: "ok" }] }));
    });
  };
  const server: Server = tls === undefined ? createServer(listener) : createTlsServer(tls, listener);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    get answer() {
      return state.answer;
    },
    set answer(next: Answer) {
      state.answer = next;
    },
    get version() {
      return state.version;
    },
    set version(next: HttpAnswer["http"]) {
      state.version = next;
    },
    get hang() {
      return state.hang;
    },
    set hang(next: (sql: string) => boolean) {
      state.hang = next;
    },
    get delayMs() {
      return state.delayMs;
    },
    set delayMs(next: number) {
      state.delayMs = next;
    },
    received,
    statements: () =>
      received
        .filter((one) => one.path === "/v2/pipeline")
        .flatMap((one) =>
          pipelineStatements(one.body).map((statement) => ({ sql: String(statement.sql), args: boundArgs(statement) })),
        ),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
