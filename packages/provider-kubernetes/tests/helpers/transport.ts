/**
 * A recording transport for the Kubernetes client: what `createKubernetesClient` takes in place of the SDK's
 * `createTextTransport`, so a test sees every request the client would have put on the wire and answers it from
 * memory, with no socket and no `mock.module()`.
 *
 * `calls` is the `LoggedCall` log `expectCalls` reads (tests/helpers/call-log.ts): the method is the request line
 * without the origin, `GET /api/v1/namespaces/shop/pods?limit=500`, and the one argument is the body, or null.
 *
 * The legacy helper of the same name, re-pointed from Studio's node transport to the SDK's text transport types.
 */
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { KubernetesSeams, KubernetesTransportFactory } from "../../src/client";
import type { LoggedCall } from "./call-log";

export type KubernetesAnswerFn = (request: TextRequest, line: string) => TextResponse | Promise<TextResponse>;

export interface RecordingKubernetesTransport {
  readonly factory: KubernetesTransportFactory;
  readonly calls: LoggedCall[];
  readonly requests: TextRequest[];
  readonly built: TextTransportOptions[];
  closed(): number;
}

/** A 2xx answer with a JSON body. */
export function jsonAnswer(body: unknown, status = 200, retryAfter: string | null = null): TextResponse {
  return { status, contentType: "application/json", retryAfter, text: JSON.stringify(body) };
}

/** A failure answer whose body is a Status with `reason` and a message no sentence may carry. */
export function statusAnswer(code: number, reason: string, retryAfter: string | null = null): TextResponse {
  return jsonAnswer(
    { kind: "Status", apiVersion: "v1", status: "Failure", message: "leaked-status-message", reason, code },
    code,
    retryAfter,
  );
}

/** The request line of a transport request: its method, path and query, without the origin. */
function requestLine(request: TextRequest): string {
  const url = new URL(request.url);
  return `${request.method} ${url.pathname}${url.search}`;
}

export function recordingKubernetesTransport(
  answer: KubernetesAnswerFn = () => jsonAnswer({}),
): RecordingKubernetesTransport {
  const calls: LoggedCall[] = [];
  const requests: TextRequest[] = [];
  const built: TextTransportOptions[] = [];
  let closed = 0;
  const factory: KubernetesTransportFactory = (options): TextTransport => {
    built.push(options);
    return {
      async request(request) {
        const line = requestLine(request);
        requests.push(request);
        calls.push({ method: line, args: [request.body ?? null] });
        return answer(request, line);
      },
      close() {
        closed += 1;
      },
    };
  };
  return { factory, calls, requests, built, closed: () => closed };
}

/** Seams over a recording transport and a fixed clock; `sleeps` records every wait the client asked for. */
export function testSeams(
  transport: RecordingKubernetesTransport,
  options: { readonly now?: number; readonly random?: number } = {},
): KubernetesSeams & { readonly sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    createTransport: transport.factory,
    now: () => options.now ?? Date.UTC(2026, 9, 10, 12, 0, 0),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => options.random ?? 0,
    sleeps,
  };
}
