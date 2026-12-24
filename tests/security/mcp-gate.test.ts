/**
 * Which layer decides a request to /api/mcp (#246), and that a caller cannot tell from the answer.
 *
 * The proxy decides while the environment holds both the address and the token label. Otherwise it
 * checks the Origin and the route decides the rest, also over an address and a label an
 * administrator saved on the page. Every request here goes through the real proxy() and, when that
 * lets it through, the real route.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as route from "@/app/api/mcp/route";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { MCP_ROUTE_METHODS } from "@/lib/mcp/config";
import { proxy } from "@/proxy";
import { pinMcpTestEnvironment } from "../helpers/mcp-fixtures";
import {
  type ChannelOverrides,
  mintTestToken,
  NO_MCP_ENVIRONMENT,
  useMcpChannel as setMcpChannel,
  useStoredMcpChannel as setStoredMcpChannel,
} from "../helpers/mcp-token";
import { NOTHING_FOR_MCP, settingsChecks } from "../helpers/stored-settings";
import { mcpAnswer } from "./helpers/mcp-gate";
import { mcpRequest, originHostRequest, permissionDeniedLines } from "./helpers/mcp-requests";

pinMcpTestEnvironment();

/** The stored settings of a case, over what the page saves to turn MCP on; null is a server without stored settings. */
type Stored = NonNullable<Parameters<typeof setStoredMcpChannel>[0]> | null;

const CASES: ReadonlyArray<[name: string, channel: ChannelOverrides, by: "proxy" | "route", stored: Stored]> = [
  ["both in the environment", {}, "proxy", null],
  ["only the address", { label: null }, "route", null],
  ["only the label", { url: null }, "route", null],
  ["neither", { url: null, label: null }, "route", null],
  ["a blank address", { url: "   " }, "route", null],
  ["both in the store", NO_MCP_ENVIRONMENT, "route", {}],
  ["the address in the environment and the label in the store", { label: null }, "route", {}],
  ["the label in the environment and the address in the store", { url: null }, "route", {}],
  ["a store that is not known", NO_MCP_ENVIRONMENT, "route", "unread"],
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

async function observe(
  channel: ChannelOverrides,
  request: Parameters<typeof mcpAnswer>[0],
  stored: Stored = null,
): Promise<Observed> {
  restoreChannel();
  restoreChannel = stored === null ? setMcpChannel(channel) : setStoredMcpChannel(stored, channel);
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
  describe.each(CASES)("with %s", (_name, channel, by, stored) => {
    const labelled = channel.label !== null || (stored !== null && typeof stored === "object");

    test.each(SERVED_METHODS)("a %s without a token gets the same 401 and one line", async (method) => {
      const reference = await observe({}, mcpRequest(method));
      expect(await observe(channel, mcpRequest(method), stored)).toEqual({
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
      expect(await observe(channel, forged(), stored)).toEqual({
        by,
        status: 401,
        body: REFUSED_TOKEN,
        challenge: reference.challenge,
        lines: [[labelled ? "mcp_token_invalid" : "mcp_channel_unconfigured", "POST /api/mcp"]],
      });
    });

    test("a foreign Origin gets the proxy's 403 and one line", async () => {
      const request = originHostRequest("GET", { origin: "http://evil.example", host: "localhost:3000" });
      expect(await observe(channel, request, stored)).toEqual({
        by: "proxy",
        status: 403,
        body: { jsonrpc: "2.0", error: { code: -32000, message: "Invalid Origin: evil.example" }, id: null },
        challenge: null,
        lines: [["origin_mismatch", "GET /api/mcp"]],
      });
    });

    test("a foreign Host on a loopback bind gets the same 403 and one line", async () => {
      expect(await observe(channel, originHostRequest("GET", { host: "evil.example" }), stored)).toEqual({
        by,
        status: 403,
        body: { jsonrpc: "2.0", error: { code: -32000, message: "Invalid Host: evil.example" }, id: null },
        challenge: null,
        lines: [["mcp_host_not_allowed", "GET /api/mcp"]],
      });
    });

    // Next.js answers these without calling a handler, so the route could not refuse them.
    test.each(OTHER_METHODS)("%s without a token stays the proxy's 401", async (method) => {
      const observed = await observe(channel, mcpRequest(method), stored);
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

  test.each(CASES)("with %s, the proxy never has the store asked", async (_name, channel, _by, stored) => {
    restoreChannel = setStoredMcpChannel(stored ?? NOTHING_FOR_MCP, channel);
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const method of [...SERVED_METHODS, ...OTHER_METHODS]) await proxy(mcpRequest(method));
      expect(settingsChecks()).toBe(0);
      // The control: the same stand-in counts the check of the route.
      await route.GET(mcpRequest("GET"));
      expect(settingsChecks()).toBe(1);
    } finally {
      log.mockRestore();
    }
  });

  test("with both in the environment, a stored address and label change nothing", async () => {
    restoreChannel = setStoredMcpChannel();
    const ofTheStore = await mintTestToken();
    restoreChannel();
    restoreChannel = setMcpChannel();
    const ofTheEnvironment = await mintTestToken();
    const post = (token: string) => mcpRequest("POST", { authorization: `Bearer ${token}` });
    // With the environment's own address, so that the label alone tells the two tokens apart.
    expect(await observe({}, post(ofTheStore), {})).toMatchObject({ by: "proxy", status: 401, body: REFUSED_TOKEN });
    const passed = await proxy(post(ofTheEnvironment));
    expect(passed.headers.get("x-middleware-next")).toBe("1");
  });

  test("a stored address joins the hosts of a loopback bind and not the origins", async () => {
    const stored = { LIBREDB_MCP_URL: "https://studio.example/api/mcp" };
    const named = originHostRequest("GET", { host: "studio.example" });
    expect(await observe(NO_MCP_ENVIRONMENT, named, stored)).toMatchObject({ by: "route", status: 401 });
    const foreign = originHostRequest("GET", { host: "studio.example", origin: "https://studio.example" });
    expect(await observe(NO_MCP_ENVIRONMENT, foreign, stored)).toMatchObject({ by: "proxy", status: 403 });
  });
});
