/**
 * What the guard of cut requests (src/lib/cut-request.ts) refuses of the experimental channel it reads, and which
 * requests it leaves alone. A real server on Node.js and on Bun is held by tests/unit/lib/cut-request-runtimes.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { guardCutRequests } from "@/lib/cut-request";
import { requestStartsStandIn, standInResponse } from "../../helpers/request-starts-stand-in";

describe("guardCutRequests", () => {
  test("listens on a request whose connection closed before its answer, and on no other", () => {
    const source = requestStartsStandIn();
    guardCutRequests(source.starts);
    const socket = new EventEmitter();
    const [answered, givenUp, heard, cut] = Array.from({ length: 4 }, () => new EventEmitter());
    const response = standInResponse();
    const queued = standInResponse();
    const told: Error[] = [];
    heard.on("error", (error: Error) => told.push(error));
    // Node.js destroys the waiting requests from a listener as old as the connection.
    const atNodesTurn: number[] = [];
    socket.on("close", () => atNodesTurn.push(cut.listenerCount("error")));
    source.publish({ request: answered, response, socket });
    source.publish({ request: givenUp, response: queued, socket });
    source.publish({ request: heard, response: standInResponse(), socket });
    source.publish({ request: cut, response: standInResponse(), socket });
    response.end();
    queued.abort();
    expect(cut.listenerCount("error")).toBe(0);

    socket.emit("close");
    expect(atNodesTurn).toEqual([1]);
    expect([answered, givenUp, heard, cut].map((request) => request.listenerCount("error"))).toEqual([0, 1, 1, 1]);
    const error = new Error("aborted");
    expect(cut.emit("error", error)).toBe(true);
    heard.emit("error", error);
    expect(told).toEqual([error]);
  });

  test("a message without a usable request, response or socket is refused by the channel's name", () => {
    const source = requestStartsStandIn();
    guardCutRequests(source.starts);
    const usable = { request: new EventEmitter(), response: standInResponse(), socket: new EventEmitter() };
    for (const message of [
      undefined,
      null,
      {},
      { ...usable, request: undefined },
      { ...usable, request: { listenerCount() {} } },
      { ...usable, request: { on() {} } },
      { ...usable, response: {} },
      { ...usable, socket: null },
    ]) {
      expect(() => source.publish(message)).toThrow(
        "A message on http.server.request.start has no request, response or socket with the events of a node:http one: the experimental channel changed in this Node.js or Bun release (src/lib/cut-request.ts)",
      );
    }
    expect(() => source.publish(usable)).not.toThrow();
  });
});
