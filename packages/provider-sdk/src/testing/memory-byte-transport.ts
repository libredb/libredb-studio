/**
 * The memory byte transport: a byte transport with no socket, for a package's client tests, whose answers the test
 * states. It has the signature of `createByteTransport` plus the answerer, so it stands where a client takes its
 * transport factory, `(options) => ByteTransport`, by partial application.
 *
 * It runs the wire transport's own code, not a copy of it: the checks when it is built (the failure factory, the
 * response-header selection, the socket bound, the scheme and TLS, the lookup source asked once with the origin's host,
 * the connection headers and the request's header names, the signer), the checks of each request in the wire order,
 * the header set handed to the signer and the one signer call with the Host the wire transport sends, the refusal of a
 * 101 and of a 3xx with its status and selected headers, the response-header selection and the cap and the cut. So a
 * client test cannot pass against a stand-in that accepts what the wire transport refuses.
 *
 * It differs from the wire transport only where there is no socket:
 * - nothing is dialled and the lookup the source answered is never called;
 * - `maxSockets` queues nothing: every request is signed and answered as it arrives;
 * - a HEAD answers no body, whatever the answerer returns, as node:http reads none;
 * - the answerer's headers are read as node:http reads a server's: `content-type`, `retry-after` and `location` the
 *   first of repeated lines, `content-encoding` the lines joined with ", ", and the selection from every line in order;
 * - the answerer's body is counted as one chunk, so the cap and the cut give what they give over a socket;
 * - the answerer's promise is raced against the request's signal and close(), which fail it through the caller's
 *   `failures` with the wire transport's sentences; an answerer that throws, or whose promise rejects, or whose answer
 *   throws when it is read, rejects the request with what was thrown, so a test plants a transport failure by
 *   throwing one built with `options.failures`.
 */
import {
  admitter,
  type ByteRequestTarget,
  type ByteResponse,
  type ByteTransport,
  type ByteTransportOptions,
  byteAnswer,
  byteConnection,
  cappedBody,
  checkedByteRequest,
  type JoinedAnswerHeaders,
  signedByteHeaders,
  signerFailure,
} from "../net/byte-transport";
import { abortFailure } from "../net/failures";
import { CLOSED } from "../net/transport-core";

/** What the answerer is handed: the request as the wire transport would write it. */
export interface MemoryByteSent {
  readonly method: "GET" | "HEAD";
  readonly target: ByteRequestTarget;
  /** Every header the wire transport would write, lower-case: connection, request, host, accept-encoding, signed. */
  readonly headers: Readonly<Record<string, string>>;
  /** The request's own signal, so an answerer that waits can stop when the request does. */
  readonly signal: AbortSignal;
}

/** What the answerer answers: a status, headers as a server writes them, and a body. */
export interface MemoryByteAnswer {
  readonly status: number;
  /** As a server writes them: name and value pairs in order, duplicates kept, any case. */
  readonly headers?: readonly (readonly [name: string, value: string])[];
  /** Absent: an empty body. Dropped for a HEAD. */
  readonly body?: Uint8Array;
}

export type MemoryByteAnswerer = (sent: MemoryByteSent) => MemoryByteAnswer | Promise<MemoryByteAnswer>;

/** Headers node:http keeps the first of when a server repeats them; content-encoding is joined instead. */
const FIRST_OF_REPEATED = ["content-type", "retry-after", "location"] as const;

/** The answerer's header lines as node:http joins a server's, for the four the byte transport reads. */
function joinedHeaders(lines: readonly (readonly [string, string])[]): JoinedAnswerHeaders {
  const joined: Record<string, string> = {};
  for (const [given, value] of lines) {
    const name = given.toLowerCase();
    if ((FIRST_OF_REPEATED as readonly string[]).includes(name)) {
      if (!Object.hasOwn(joined, name)) joined[name] = value;
    } else if (name === "content-encoding") {
      joined[name] = Object.hasOwn(joined, name) ? `${joined[name]}, ${value}` : value;
    }
  }
  return joined;
}

/**
 * A byte transport answered by `answer` instead of a server, under the wire transport's rules; see the module
 * docblock for the few places it differs. Built with the options a wire transport takes, and refused where it would be.
 */
export function memoryByteTransport(options: ByteTransportOptions, answer: MemoryByteAnswerer): ByteTransport {
  const connection = byteConnection(options);
  const { failures } = connection;
  let closed = false;
  /** Each request the answerer has not answered yet, by the function that stops it; close() stops them all. */
  const active = new Set<(failure: Error) => void>();
  const admitted = admitter(failures, () => closed);

  return {
    async request(request) {
      const checked = checkedByteRequest(connection, request, admitted);
      const { method, target, signal } = checked;
      return new Promise<ByteResponse>((resolve, reject) => {
        let settled = false;
        const settle = (): boolean => {
          if (settled) return false;
          settled = true;
          active.delete(fail);
          signal.removeEventListener("abort", onAbort);
          return true;
        };
        const fail = (failure: unknown): void => {
          if (settle()) reject(failure);
        };
        const onAbort = (): void => fail(abortFailure(failures, signal));
        active.add(fail);
        signal.addEventListener("abort", onAbort, { once: true });
        let headers: Readonly<Record<string, string>>;
        try {
          headers = signedByteHeaders(connection, checked);
        } catch (error) {
          fail(signerFailure(error));
          return;
        }
        // A signer that cancelled this request or closed the transport has settled it already: nothing is answered.
        if (settled) return;
        let answered: Promise<MemoryByteAnswer>;
        try {
          answered = Promise.resolve(
            answer(Object.freeze({ method, target, headers: Object.freeze({ ...headers }), signal })),
          );
        } catch (error) {
          fail(error);
          return;
        }
        answered
          .then((given) => {
            if (settled) return;
            const lines = given.headers ?? [];
            const respond = byteAnswer(
              connection,
              checked,
              given.status,
              lines.flatMap(([name, value]) => [name, value]),
              joinedHeaders(lines),
            );
            if (respond instanceof Error) {
              fail(respond);
              return;
            }
            const body = cappedBody(connection, checked);
            const chunk = method === "HEAD" || given.body === undefined ? undefined : Buffer.from(given.body);
            const taken = chunk === undefined ? "kept" : body.take(chunk);
            if (taken instanceof Error) {
              fail(taken);
              return;
            }
            if (settle()) resolve(respond(body.bytes(), taken === "cut"));
          })
          // A throw while the answer is read (an answer that is not an object, a body Buffer.from cannot take, a
          // caller failure that throws) settles the request too, as a rejection of the answerer's promise does.
          .catch(fail);
      });
    },
    close() {
      closed = true;
      for (const stop of [...active]) stop(failures.failure("aborted", CLOSED));
    },
  };
}
