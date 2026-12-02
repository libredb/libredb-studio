/**
 * The pure parts of the live checks' support module (tests/live/live-support.ts): how a check reads its environment,
 * how it prints an outcome without a credential it was given, how it reads an MCP answer, and how it compares the
 * served panels with the manifest's. The checks themselves run against a built Studio and a live MTConnect agent, by
 * hand, so these rules, which decide whether a run starts, what it prints and what it compares, are held here.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mcpMessage, Outcomes, refusedKind, requireEnvironment, samePanels } from "../live/live-support";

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

describe("an outcome line", () => {
  let printed: string[] = [];
  let log: ReturnType<typeof spyOn>;
  const exitCode = process.exitCode;

  beforeEach(() => {
    printed = [];
    log = spyOn(console, "log").mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
  });

  afterEach(() => {
    log.mockRestore();
    // `finish` set the exit code of this very process; an undefined one does not clear it, so the run's own is put back.
    process.exitCode = exitCode ?? 0;
  });

  test("a check whose line would carry a credential the run was given fails, and the credential is never printed", async () => {
    const credential = crypto.randomUUID();
    const outcomes = new Outcomes([credential]);
    await outcomes.check("a passing check that echoes the credential", () => `answered ${credential}`);
    await outcomes.check("a failing check whose error echoes the credential", () => {
      throw new Error(`refused ${credential}`);
    });
    await outcomes.check("a check that names no credential", () => "answered");
    outcomes.finish("a server");
    expect(printed.join("\n")).not.toContain(credential);
    expect(printed).toEqual([
      "FAIL a passing check that echoes the credential: its line carried a credential the run was given, and is not printed",
      "FAIL a failing check whose error echoes the credential: its line carried a credential the run was given, and is not printed",
      "PASS a check that names no credential: answered",
      "\n1 of 3 checks passed against a server",
      "FAILED a passing check that echoes the credential: its line carried a credential the run was given, and is not printed",
      "FAILED a failing check whose error echoes the credential: its line carried a credential the run was given, and is not printed",
    ]);
    expect(process.exitCode).toBe(1);
  });

  test("an empty credential withholds nothing, since every line would contain it", async () => {
    const outcomes = new Outcomes([""]);
    await outcomes.check("a check", () => "answered");
    expect(printed).toEqual(["PASS a check: answered"]);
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

describe("a refusal of an object kind", () => {
  const route = "POST /api/db/objects/source";
  const sentence = 'mtconnect declares no readable source for kind "dataitem"';

  test("a refusal of an object kind holds its status, outcome not-sent and the kind its sentence names, and any other answer is refused by name", () => {
    const body = { outcome: "not-sent", error: sentence };
    expect(refusedKind(route, { status: 400, body }, { status: 400, kind: "dataitem" })).toEqual({
      ...body,
      status: 400,
    });
    expect(() => refusedKind(route, { status: 400, body }, { status: 400, kind: "condition" })).toThrow(
      `${route} refused with a sentence that does not name the kind "condition": ${sentence}`,
    );
    expect(() => refusedKind(route, { status: 503, body }, { status: 400, kind: "dataitem" })).toThrow(
      `${route} refused with status 503 where 400 was expected: ${sentence}`,
    );
    expect(() =>
      refusedKind(route, { status: 400, body: { ...body, outcome: "unknown" } }, { status: 400, kind: "dataitem" }),
    ).toThrow(`${route} refused with outcome unknown where not-sent was expected: ${sentence}`);
    expect(() => refusedKind(route, { status: 200, body: { parts: [] } }, { status: 400, kind: "dataitem" })).toThrow(
      `${route} was expected to fail, and answered 200`,
    );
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
