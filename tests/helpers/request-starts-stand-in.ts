/**
 * Stand-ins for what the request drain (src/lib/shutdown-drain.ts) reads from node:diagnostics_channel's
 * `http.server.request.start` channel: a source of request starts, the server and the response each message names.
 *
 * A unit test drives the drain through this source so that it places each message exactly; the real channel is watched on
 * Node.js and on Bun by tests/unit/lib/shutdown-drain-runtimes.test.ts. The source counts subscriptions and
 * unsubscriptions and hands each published message to every handler still subscribed, synchronously, as Node.js does.
 * The server records each `close` and `closeIdleConnections` call; the response is an EventEmitter whose `end()` emits
 * `finish` and `close` once, as a finished response does, and whose `abort()` emits `close` alone, as a response whose
 * client went away does. It records each header set on it and drops each one removed, and `sendHeaders()` marks its headers sent, after
 * which `setHeader()` and `removeHeader()` throw, as Node.js's do. A message names a socket, a plain object that stands
 * for one connection.
 */
import { EventEmitter } from "node:events";
import type { RequestStarts } from "@/lib/shutdown-drain";

export interface RequestStartsStandIn {
  /** The source to hand the drain. */
  readonly starts: RequestStarts;
  /** How many times the drain subscribed. */
  subscriptions(): number;
  /** How many times the drain unsubscribed. */
  unsubscriptions(): number;
  /** Hands `message` to every handler still subscribed, as the channel does when a server receives a request. */
  publish(message: unknown): void;
}

/** Returns a fresh source with nothing subscribed. */
export function requestStartsStandIn(): RequestStartsStandIn {
  const handlers = new Set<(message: unknown) => void>();
  let subscribed = 0;
  let unsubscribed = 0;
  return {
    starts: (onMessage) => {
      subscribed += 1;
      const handler = (message: unknown) => onMessage(message);
      handlers.add(handler);
      return () => {
        unsubscribed += 1;
        handlers.delete(handler);
      };
    },
    subscriptions: () => subscribed,
    unsubscriptions: () => unsubscribed,
    publish(message) {
      for (const handler of [...handlers]) handler(message);
    },
  };
}

export interface StandInServer {
  close(): StandInServer;
  closeIdleConnections(): void;
  /** Every call, in order. */
  readonly calls: ("close" | "closeIdleConnections")[];
}

/** Returns a server that records each `close` and `closeIdleConnections` call. */
export function standInServer(): StandInServer {
  const calls: StandInServer["calls"] = [];
  const server: StandInServer = {
    calls,
    close() {
      calls.push("close");
      return server;
    },
    closeIdleConnections() {
      calls.push("closeIdleConnections");
    },
  };
  return server;
}

export interface StandInResponse extends EventEmitter {
  /** Ends the response as a finished one does: emits `finish` and `close` once. */
  end(): void;
  /** Ends the response as one whose client went away does: emits `close` once, and no `finish`. */
  abort(): void;
  /** Whether its headers have gone out. */
  headersSent: boolean;
  /** Sets a header, as long as the headers have not gone out. */
  setHeader(name: string, value: string): void;
  /** Removes a header, as long as the headers have not gone out. */
  removeHeader(name: string): void;
  /** Sends the headers: from then on `setHeader()` throws. */
  sendHeaders(): void;
  /** Every header set, by name. */
  readonly headers: Record<string, string>;
}

/** Returns a response in flight: an EventEmitter that emits `close` once, on `end()` or `abort()`. */
export function standInResponse(): StandInResponse {
  const response = new EventEmitter() as StandInResponse;
  let closed = false;
  const close = (finished: boolean) => {
    if (closed) return;
    closed = true;
    if (finished) response.emit("finish");
    response.emit("close");
  };
  const headers: Record<string, string> = {};
  Object.assign(response, {
    end: () => close(true),
    abort: () => close(false),
    headersSent: false,
    headers,
    setHeader(name: string, value: string) {
      if (response.headersSent) throw new Error("Cannot set headers after they are sent to the client");
      headers[name] = value;
    },
    removeHeader(name: string) {
      if (response.headersSent) throw new Error("Cannot remove headers after they are sent to the client");
      delete headers[name];
    },
    sendHeaders() {
      response.headersSent = true;
    },
  });
  return response;
}

/** A connection: the drain only tells one from another. */
export function standInSocket(): object {
  return {};
}

/**
 * A message as the channel publishes it, with the three fields the drain reads; without `socket`, the request comes on
 * a connection of its own.
 */
export function requestStart(
  server: StandInServer,
  response: StandInResponse,
  socket: object = standInSocket(),
): { server: unknown; response: unknown; socket: unknown } {
  return { server, response, socket };
}
