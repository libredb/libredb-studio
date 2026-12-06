/**
 * Firestore REST v1 over the SDK's text transport, the only module that puts a Firestore request on the wire.
 *
 * Every request passes buildRequest, the closed table of spec S1, before a token is asked for or a socket opened.
 * The bearer token is a connection header of the text transport, so each token gets its own API lane; a lane a newer
 * token replaced closes once its in-flight requests finish. Every API lane carries both routing headers and, for an
 * authorized-user credential with a quota project, x-goog-user-project. Every lane dials through the call's socket
 * egress service (`ctx.socketEgress`) but the metadata lane: a client built without it is refused by name before
 * anything else, the API lanes take the lookup the service answered for the origin's host when the client was built, so
 * a literal address the service refuses is refused then, before any lane, and the token lane asks the service for its
 * own host. The service refuses link-local and metadata addresses for every lane it serves, and its refusal is the
 * answer (plan D3). The metadata lane dials through the open's metadata egress service (`ctx.metadataEgress`), which
 * Studio hands only to an operator-seeded connection whose operator opted in and which answers only the declared
 * metadata host; where the open holds none, the metadata step is refused by name. A non-2xx answer is read as Google's error envelope and mapped by
 * errors.ts; a 2xx body that is not JSON is an explicit error.
 * Against the emulator, one plain-HTTP lane whose only authorization header is the literal `Bearer owner` serves every
 * request, and no token source, token request or metadata request is ever built.
 * Every request runs under one signal: the caller's cancel, the client's close and a deadline of the connection's query
 * timeout plus LIMITS.deadlineGraceMs; close() aborts what is in flight, closes every lane and the token source, and
 * refuses every later send.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import {
  endpointUrl,
  type HttpOrigin,
  httpOrigin,
  type TextResponse,
  type TextTransport,
} from "@libredb/provider-sdk/net";
import { DEFAULT_DATABASE_ID, FIRESTORE_API_ORIGIN, FIRESTORE_SCOPE, LIMITS } from "./constants";
import type { FirestoreAuth } from "./credential-policy";
import { requireEgress } from "./egress";
import {
  type ErrorContext,
  endsInError,
  type GoogleError,
  mapGoogleError,
  mapTransportFailure,
  readGoogleError,
} from "./errors";
import { quotaProjectHeaders } from "./google/credentials";
import { createGoogleTokenSource } from "./google/token-source";
import { FirestoreFailure, QueryError } from "./kinds";
import { databaseName, type FirestoreTarget } from "./names";
import { buildRequest, type FirestoreRequest } from "./requests";
import type { FirestoreSeams } from "./seams";
import { FIRESTORE_FAILURES, FirestoreTransportFailure } from "./transport-failures";

export interface SendOptions {
  readonly signal: AbortSignal;
  readonly context: ErrorContext;
}

export interface FirestoreClientOptions {
  /** The connection's query timeout; DEFAULT_QUERY_TIMEOUT_MS when absent. */
  readonly queryTimeoutMs?: number;
  /**
   * The call's socket egress service (`ctx.socketEgress`), which every lane but the metadata server's dials through;
   * absent, nothing is dialled.
   */
  readonly egress: SocketEgress | undefined;
  /**
   * The open's metadata egress service (`ctx.metadataEgress`), which the metadata server's lane dials through; absent
   * where the open holds none, and the metadata step is then refused by name.
   */
  readonly metadataEgress?: SocketEgress | undefined;
}

export interface FirestoreClient {
  readonly mode: "google" | "emulator";
  readonly target: FirestoreTarget;
  /** The parsed JSON of a 2xx answer; a mapped error otherwise. */
  send(request: FirestoreRequest, options: SendOptions): Promise<unknown>;
  close(): void;
}

export const FIRESTORE_TRANSPORT_SENTENCES = Object.freeze({
  notJson: "Firestore answered with a body that is not JSON",
  closed: "The Firestore connection is closed",
});

const S = FIRESTORE_TRANSPORT_SENTENCES;
const API_MAX_SOCKETS = 8;
const EMULATOR_BEARER = "owner";
/** Studio's default query timeout, in milliseconds, for a connection that states none. */
export const DEFAULT_QUERY_TIMEOUT_MS = 60_000;

interface Lane {
  readonly bearer: string;
  readonly node: TextTransport;
  inFlight: number;
}

/** The web SDK's REST routing headers: the project, the database when it is not the default, and the resource prefix. */
export function routingHeaders(target: FirestoreTarget): Readonly<Record<string, string>> {
  const params =
    target.databaseId === DEFAULT_DATABASE_ID
      ? `project_id=${target.projectId}`
      : `project_id=${target.projectId}&database_id=${target.databaseId}`;
  return { "x-goog-request-params": params, "google-cloud-resource-prefix": databaseName(target) };
}

function httpsOrigin(url: string): HttpOrigin {
  return httpOrigin("https", new URL(url).hostname, 443, FIRESTORE_FAILURES.refusal);
}

function tlsFor(origin: HttpOrigin) {
  return origin.scheme === "https" ? { rejectUnauthorized: true, identity: origin.host } : null;
}

/**
 * Google's error envelope plus the Retry-After header as received; errors.ts chooses between RetryInfo's delay and
 * the header and writes the 429 sentence, so this module normalises neither.
 */
function answerError(response: TextResponse): GoogleError {
  const error = readGoogleError(response.status, response.text);
  return response.retryAfter === null ? error : { ...error, retryAfter: response.retryAfter };
}

/**
 * The package's own refusal raised on the way (the closed table, a token refusal, a URL refusal) passes; the rest is
 * mapped, the transport's failure by its kind.
 */
function failure(error: unknown, context: ErrorContext): unknown {
  return error instanceof FirestoreFailure && !(error instanceof FirestoreTransportFailure)
    ? error
    : mapTransportFailure(error, context);
}

export function createFirestoreClient(
  target: FirestoreTarget,
  auth: FirestoreAuth,
  seams: FirestoreSeams,
  options: FirestoreClientOptions,
): FirestoreClient {
  const egress = requireEgress(options.egress);
  const deadlineMs = (options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS) + LIMITS.deadlineGraceMs;
  const closer = new AbortController();
  const origin =
    auth.mode === "emulator"
      ? httpOrigin("http", auth.emulator.host, auth.emulator.port, FIRESTORE_FAILURES.refusal)
      : httpsOrigin(FIRESTORE_API_ORIGIN);
  // Asked once, here: a literal address the service refuses is refused before any lane or token request.
  const apiLookup = egress.lookup(origin.host);
  const { metadataEgress } = options;
  const tokens =
    auth.mode === "emulator"
      ? null
      : createGoogleTokenSource(auth.credentials, {
          scope: FIRESTORE_SCOPE,
          maxResponseBytes: LIMITS.tokenResponseBytes,
          now: () => seams.now(),
          timeoutSignal: (ms) => seams.timeoutSignal(ms),
          createTransport: seams.createTransport,
          lookup: (host) => egress.lookup(host),
          metadataLookup: metadataEgress === undefined ? null : (host) => metadataEgress.lookup(host),
          failures: FIRESTORE_FAILURES,
        });
  // The emulator lane carries Bearer owner alone: no routing header and no quota project, since no credential exists.
  const extraHeaders: Readonly<Record<string, string>> =
    auth.mode === "emulator" ? {} : { ...routingHeaders(target), ...quotaProjectHeaders(auth.credentials) };
  const lanes = new Set<Lane>();
  let current: Lane | null = null;

  // Only a lane this client still owns closes here: close() already closed and dropped every lane it held.
  const retire = (lane: Lane) => {
    if (!lanes.has(lane) || lane === current || lane.inFlight !== 0) return;
    lane.node.close();
    lanes.delete(lane);
  };

  async function laneFor(signal: AbortSignal): Promise<Lane> {
    const bearer = tokens === null ? EMULATOR_BEARER : await tokens.token(signal);
    // Checked after the await too: close() may land while the token is on its way.
    if (closer.signal.aborted) throw FIRESTORE_FAILURES.failure("aborted", S.closed);
    if (current?.bearer !== bearer) {
      const previous = current;
      current = {
        bearer,
        node: seams.createTransport(
          {
            origin,
            tls: tlsFor(origin),
            maxSockets: API_MAX_SOCKETS,
            headers: { authorization: `Bearer ${bearer}`, ...extraHeaders },
            lookup: () => apiLookup,
            failures: FIRESTORE_FAILURES,
            refusesUpgrade: true,
          },
          tokens === null ? "emulator" : "api",
        ),
        inFlight: 0,
      };
      lanes.add(current);
      if (previous !== null) retire(previous);
    }
    return current;
  }

  async function exchange(request: FirestoreRequest, signal: AbortSignal): Promise<TextResponse> {
    // The closed table first: a refused request costs no token and no socket.
    const built = buildRequest(target, request);
    const params = new URLSearchParams(built.query.map(([name, value]) => [name, value]));
    const url = endpointUrl(
      origin,
      built.path,
      FIRESTORE_FAILURES.refusal,
      built.query.length === 0 ? undefined : params,
    );
    const lane = await laneFor(signal);
    lane.inFlight += 1;
    try {
      return await lane.node.request({
        method: built.method,
        url,
        ...(built.body === undefined ? {} : { body: built.body }),
        signal,
        maxResponseBytes: built.cap === "large" ? LIMITS.largeResponseBytes : LIMITS.smallResponseBytes,
      });
    } finally {
      lane.inFlight -= 1;
      retire(lane);
    }
  }

  return {
    mode: auth.mode,
    target,
    async send(request, { signal, context }) {
      if (closer.signal.aborted) {
        throw mapTransportFailure(FIRESTORE_FAILURES.failure("aborted", S.closed), {
          ...context,
          requestKind: request.kind,
        });
      }
      // One signal for the token wait and the request: the caller's cancel, this client's close, and the deadline.
      const bounded = AbortSignal.any([signal, closer.signal, seams.timeoutSignal(deadlineMs)]);
      let response: TextResponse;
      try {
        response = await exchange(request, bounded);
      } catch (error) {
        // The request kind lets errors.ts answer a too-large document read with its own sentence.
        throw failure(error, { ...context, requestKind: request.kind });
      }
      if (response.status < 200 || response.status > 299) {
        throw mapGoogleError(answerError(response), context);
      }
      let answer: unknown;
      try {
        answer = JSON.parse(response.text) as unknown;
      } catch {
        throw new QueryError(S.notJson);
      }
      // A stream that fails after its first element still answers 2xx: its error element names the failure, and the
      // elements before it are never shown as a whole answer.
      if (endsInError(answer)) throw mapGoogleError(answerError(response), context);
      return answer;
    },
    close() {
      if (closer.signal.aborted) return;
      closer.abort();
      current = null;
      for (const lane of lanes) lane.node.close();
      lanes.clear();
      tokens?.close();
    },
  };
}
