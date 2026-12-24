/**
 * Which layer decides a request to /api/mcp (#246), and that a caller cannot tell from the answer.
 *
 * The proxy decides while the environment holds both the address and the token label. Otherwise it
 * checks the Origin and the route decides the rest. Every request here goes through the real
 * proxy() and, when that lets it through, the real route.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as route from "@/app/api/mcp/route";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { MCP_ROUTE_METHODS } from "@/lib/mcp/config";
import { proxy } from "@/proxy";
import { pinMcpTestEnvironment } from "../helpers/mcp-fixtures";
import { type ChannelOverrides, useMcpChannel as setMcpChannel } from "../helpers/mcp-token";
import { mcpAnswer } from "./helpers/mcp-gate";
import { mcpRequest, originHostRequest, permissionDeniedLines } from "./helpers/mcp-requests";

pinMcpTestEnvironment();

const CASES: ReadonlyArray<[name: string, channel: ChannelOverrides, by: "proxy" | "route"]> = [
  ["both in the environment", {}, "proxy"],
  ["only the address", { label: null }, "route"],
  ["only the label", { url: null }, "route"],
  ["neither", { url: null, label: null }, "route"],
  ["a blank address", { url: "   " }, "route"],
];
const SERVED_METHODS = ["POST", "GET", "HEAD", "DELETE"];
const OTHER_METHODS = ["OPTIONS", "PUT", "PATCH", "PROPFIND"];

const MISSING_TOKEN = { error: "invalid_token", error_description: "Missing Authorization header" };
const REFUSED_TOKEN = { error: "invalid_token", error_description: "The MCP token is invalid, expired or revoked" };

let restoreChannel: () => void = () => {};
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  clearRateLimitState();
  for (const name of ["HOSTNAME", "ALLOWED_ORIGINS"]) saved.set(name, process.env[name]);
  process.env.HOSTNAME = "127.0.0.1";
  delete process.env.ALLOWED_ORIGINS;
});

afterEach(() => {
  restoreChannel();
  restoreChannel = () => {};
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearRateLimitState();
});

interface Observed {
  readonly by: "proxy" | "route";
  readonly status: number;
  readonly body: unknown;
  readonly challenge: string | null;
  /** The reason and the target of every permission_denied line the request wrote, from both layers. */
  readonly lines: ReadonlyArray<readonly [reason: unknown, target: unknown]>;
}

async function observe(channel: ChannelOverrides, request: Parameters<typeof mcpAnswer>[0]): Promise<Observed> {
  restoreChannel();
  restoreChannel = setMcpChannel(channel);
  clearRateLimitState();
  const spy = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { by, response } = await mcpAnswer(request);
    return {
      by,
      status: response.status,
      body: await response.json(),
      challenge: response.headers.get("www-authenticate"),
      lines: permissionDeniedLines(spy).map((line) => [line.reason, line.route] as const),
    };
  } finally {
    spy.mockRestore();
  }
}

describe("control 0.3, 1.3, 1.4: the same answer from either layer", () => {
  describe.each(CASES)("with %s", (_name, channel, by) => {
    test.each(SERVED_METHODS)("a %s without a token gets the same 401 and one line", async (method) => {
      const reference = await observe({}, mcpRequest(method));
      expect(await observe(channel, mcpRequest(method))).toEqual({
        by,
        status: 401,
        body: MISSING_TOKEN,
        challenge: reference.challenge,
        lines: [["mcp_token_invalid", `${method} /api/mcp`]],
      });
      expect(reference.challenge).toStartWith('Bearer error="invalid_token"');
    });

    test("a forged bearer gets the same 401 and one line", async () => {
      const forged = () => mcpRequest("POST", { authorization: "Bearer forged-token-written-in-words" });
      const reference = await observe({}, forged());
      expect(await observe(channel, forged())).toEqual({
        by,
        status: 401,
        body: REFUSED_TOKEN,
        challenge: reference.challenge,
        lines: [[channel.label === null ? "mcp_channel_unconfigured" : "mcp_token_invalid", "POST /api/mcp"]],
      });
    });

    test("a foreign Origin gets the proxy's 403 and one line", async () => {
      const request = originHostRequest("GET", { origin: "http://evil.example", host: "localhost:3000" });
      expect(await observe(channel, request)).toEqual({
        by: "proxy",
        status: 403,
        body: { jsonrpc: "2.0", error: { code: -32000, message: "Invalid Origin: evil.example" }, id: null },
        challenge: null,
        lines: [["origin_mismatch", "GET /api/mcp"]],
      });
    });

    test("a foreign Host on a loopback bind gets the same 403 and one line", async () => {
      expect(await observe(channel, originHostRequest("GET", { host: "evil.example" }))).toEqual({
        by,
        status: 403,
        body: { jsonrpc: "2.0", error: { code: -32000, message: "Invalid Host: evil.example" }, id: null },
        challenge: null,
        lines: [["mcp_host_not_allowed", "GET /api/mcp"]],
      });
    });

    // Next.js answers these without calling a handler, so the route could not refuse them.
    test.each(OTHER_METHODS)("%s without a token stays the proxy's 401", async (method) => {
      const observed = await observe(channel, mcpRequest(method));
      expect(observed).toMatchObject({ by: "proxy", status: 401, body: MISSING_TOKEN });
      expect(observed.lines).toEqual([["mcp_token_invalid", `${method} /api/mcp`]]);
    });
  });
});

describe("control 0.3: what the proxy keeps and what it hands over", () => {
  test("an unusable address in the environment is still the proxy's to refuse", async () => {
    const observed = await observe({ url: "https://mcp-host.test/elsewhere" }, mcpRequest("POST"));
    expect(observed).toMatchObject({ by: "proxy", status: 401, body: MISSING_TOKEN });
  });

  test("the pass to the route carries the security headers", async () => {
    restoreChannel = setMcpChannel({ url: null, label: null });
    const response = await proxy(mcpRequest("POST"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("the methods handed over are those the route exports, and HEAD, which Next.js answers with GET", () => {
    const exported = Object.keys(route).filter((name) => /^[A-Z]+$/.test(name));
    expect([...MCP_ROUTE_METHODS].sort()).toEqual([...exported, "HEAD"].sort());
  });
});
