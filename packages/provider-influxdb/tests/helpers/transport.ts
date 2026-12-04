/**
 * A recording transport for the InfluxDB route-table client (InfluxDB spec 8): what `createInfluxClient` takes in place
 * of the SDK's `createTextTransport`, so a test sees every request the client would have put on the wire and answers
 * it from a committed capture, with no socket and no `mock.module()`. Studio's tests/helpers/influxdb-transport.ts at
 * f9642db38, re-pointed at the SDK's transport types.
 *
 * Each request takes the next scripted answer. A capture with `cut` fails as the SDK's transport fails a body the
 * server ended before its terminating chunk: kind "network" with `truncated` set. A request past the script throws.
 * The signal and the byte cap are honoured as the SDK's transport honours them: an already-aborted signal fails
 * before anything is recorded or answered (kind "timeout" for an `AbortSignal.timeout()` reason, "aborted"
 * otherwise), and a body longer than `maxResponseBytes` fails as kind "too-large", cut or not, since its bytes arrive
 * before the cut. Every failure is built by the failure factory the client handed the transport, as the SDK's
 * transport builds it, so it is born as the package's class.
 */
import type { TextRequest, TextResponse, TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { InfluxTransportFactory } from "../../src/client";
import type { InfluxCapture } from "./fixtures";

export interface RecordedInfluxRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly url: string;
  readonly form?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** The headers the transport was built with: the connection's, the credential among them. */
  readonly headers: Readonly<Record<string, string>>;
}

export type ScriptedAnswer = InfluxCapture | ((request: RecordedInfluxRequest) => InfluxCapture);

/** The SDK transport's failure for an aborted signal: a deadline or a cancellation, told apart by the reason. */
function abortFailure(options: TextTransportOptions, signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? options.failures.failure("timeout", "The request did not finish within its time limit")
    : options.failures.failure("aborted", "The request was cancelled");
}

function recorded(request: TextRequest, headers: Readonly<Record<string, string>>): RecordedInfluxRequest {
  return {
    method: request.method,
    url: request.url,
    ...(request.form === undefined ? {} : { form: request.form }),
    ...(request.body === undefined ? {} : { body: request.body }),
    headers,
  };
}

export function recordingInfluxTransport(script: readonly ScriptedAnswer[]): {
  readonly factory: InfluxTransportFactory;
  readonly requests: RecordedInfluxRequest[];
} {
  const requests: RecordedInfluxRequest[] = [];
  let next = 0;
  const factory = (options: TextTransportOptions): TextTransport => ({
    async request(request): Promise<TextResponse> {
      if (request.signal.aborted) throw abortFailure(options, request.signal);
      const seen = recorded(request, options.headers ?? {});
      requests.push(seen);
      const scripted = script[next];
      if (scripted === undefined) throw new Error(`No scripted answer is left for ${request.method} ${request.url}`);
      next += 1;
      const capture = typeof scripted === "function" ? scripted(seen) : scripted;
      if (Buffer.byteLength(capture.body) > request.maxResponseBytes) {
        throw options.failures.failure(
          "too-large",
          `The response exceeded the ${request.maxResponseBytes}-byte limit for one response, so it was not read to the end`,
        );
      }
      if (capture.cut !== undefined) {
        throw options.failures.failure("network", "The server ended the response before it was complete", {
          truncated: true,
        });
      }
      return { status: capture.status, contentType: capture.contentType, retryAfter: null, text: capture.body };
    },
    close() {},
  });
  return { factory, requests };
}
