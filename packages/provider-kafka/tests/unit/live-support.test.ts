/**
 * The pure parts of the live checks' support module (tests/live/live-support.ts): how a check reads its environment,
 * and how it reads an MCP answer. The checks themselves run by hand against a built Studio and a live broker, so these
 * two rules, which decide whether a run starts and what it compares, are held here.
 */
import { describe, expect, test } from "bun:test";
import { mcpMessage, requireEnvironment } from "../live/live-support";

describe("the live checks' environment", () => {
  test("a live check refuses to start without each environment variable it needs, naming every missing one, before any request", () => {
    const set = crypto.randomUUID();
    let fetched = false;
    const refusal = (() => {
      try {
        requireEnvironment(["LIVE_A", "LIVE_B", "LIVE_C"], { LIVE_A: set, LIVE_B: "" });
        fetched = true;
        return undefined;
      } catch (error) {
        return error as Error;
      }
    })();
    expect(fetched).toBe(false);
    expect(refusal?.message).toBe("This live check needs LIVE_B, LIVE_C in its environment, and nothing was sent");
    // No value is named, only the variables.
    expect(refusal?.message).not.toContain(set);
    expect(requireEnvironment(["LIVE_A"], { LIVE_A: set })).toEqual({ LIVE_A: set });
  });
});

describe("an MCP answer", () => {
  const route = "POST /api/mcp tools/call";

  test("an MCP answer is read as its one JSON-RPC message, and an answer of none or two is refused by name", () => {
    const message = { jsonrpc: "2.0", id: 1, result: { content: [] } };
    expect(mcpMessage(route, 200, `event: message\ndata: ${JSON.stringify(message)}\n\n`)).toEqual(message);
    // A CRLF line end, as an event stream may write one, reads the same.
    expect(mcpMessage(route, 200, `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`)).toEqual(message);
    expect(() => mcpMessage(route, 200, "event: message\n\n")).toThrow(
      `${route} answered 0 messages where one was expected`,
    );
    expect(() =>
      mcpMessage(route, 200, `data: ${JSON.stringify(message)}\n\ndata: ${JSON.stringify(message)}\n\n`),
    ).toThrow(`${route} answered 2 messages where one was expected`);
    expect(() => mcpMessage(route, 200, "data: [1]\n\n")).toThrow(
      `${route} answered a data line that is not a JSON object`,
    );
    expect(() => mcpMessage(route, 200, "data: {not json\n\n")).toThrow(
      `${route} answered a data line that is not a JSON object`,
    );
    expect(() => mcpMessage(route, 401, '{"error":"unauthorized"}')).toThrow(`${route} answered 401`);
  });
});
