/**
 * The pure parts of the live checks' support module (tests/live/live-support.ts): how a check reads its environment,
 * how it reads an MCP answer, and how it compares the served panels with the manifest's. The checks themselves run by
 * hand against a built Studio and a live broker, so these rules, which decide whether a run starts and what it
 * compares, are held here.
 */
import { describe, expect, test } from "bun:test";
import { MOSQUITTO_TIMED_OUT, mcpMessage, requireEnvironment, samePanels, toolOutput } from "../live/live-support";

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

describe("the served panels", () => {
  test("the served panels match the manifest's whatever the order of their members, and a value or member that differs does not", () => {
    const manifest = { overview: "offered", storage: "offered", tables: "not-offered" };
    expect(samePanels({ tables: "not-offered", overview: "offered", storage: "offered" }, manifest)).toBe(true);
    expect(samePanels({ overview: "offered", storage: "not-offered", tables: "not-offered" }, manifest)).toBe(false);
    expect(samePanels({ overview: "offered", storage: "offered" }, manifest)).toBe(false);
    expect(samePanels({ ...manifest, indexes: "not-offered" }, manifest)).toBe(false);
  });
});

describe("a broker tool's answer", () => {
  const ran = (status: number | null, stdout: string, stderr = "") => ({ status, stdout, stderr, error: undefined });

  test("a tool that exits zero answers its standard output", () => {
    expect(toolOutput("mosquitto_pub", ran(0, "done\n"), [0])).toBe("done\n");
  });

  test("a timed read whose timeout ends it answers what it printed, since a retained-only read exits on no other signal", () => {
    // mosquitto_sub --retained-only exits only on the first message without the retained flag, which a quiet branch never
    // sends, so its -W timeout ends the read, with libmosquitto's MOSQ_ERR_TIMEOUT as its exit status.
    expect(
      toolOutput("mosquitto_sub", ran(MOSQUITTO_TIMED_OUT, "a/b RUN\n", "Timed out\n"), [0, MOSQUITTO_TIMED_OUT]),
    ).toBe("a/b RUN\n");
  });

  test("any other exit fails by the tool's name, its exit and its standard error, and never names its arguments", () => {
    const secret = crypto.randomUUID();
    const failure = (() => {
      try {
        toolOutput("mosquitto_pub", ran(MOSQUITTO_TIMED_OUT, "", `Timed out ${secret.length}\n`), [0]);
        return undefined;
      } catch (error) {
        return error as Error;
      }
    })();
    expect(failure?.message).toBe("mosquitto_pub exited 27: Timed out 36");
    expect(() => toolOutput("mosquitto_sub", ran(5, "", "Connection error: Not authorized\n"), [0, 27])).toThrow(
      "mosquitto_sub exited 5: Connection error: Not authorized",
    );
    // A tool that could not start at all fails with the reason it did not start.
    const missing = { status: null, stdout: "", stderr: "", error: new Error("spawn docker ENOENT") };
    expect(() => toolOutput("mosquitto_sub", missing, [0])).toThrow("mosquitto_sub did not run: spawn docker ENOENT");
  });
});
