/**
 * The MCP endpoint's identity boundary (#246).
 *
 * Every /api/mcp request presents a scoped bearer token, and the Studio session cookie opens
 * nothing on this path: a refusal is a 401 with WWW-Authenticate and no redirect, and it is
 * audited on the stdout channel, metered through the anon bucket. Driven through the real
 * proxy() here, and through proxy and route together where the route decides; the route's own
 * half of the boundary is below it. Every request carries an explicit Host and HOSTNAME is
 * fixed, as csrf-origin.test.ts builds requests.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test, beforeAll } from "bun:test";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import * as route from "@/app/api/mcp/route";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { signJWT } from "@/lib/auth";
import { logger } from "@/lib/logger";
import * as runtimeSettings from "@/lib/governance/settings";
import { validateSettings } from "@/lib/governance/settings";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { ApiErrorCode } from "@/lib/api/error-codes";
import * as accountCheck from "@/lib/mcp/account-check";
import { MCP_ENABLED_ENV, MCP_ENABLED_INVALID_MESSAGE } from "@/lib/mcp/config";
import { config, proxy } from "@/proxy";
import { withBasePathEnv } from "../helpers/base-path";
import { grantedSnapshot } from "../helpers/governance/granted-snapshot";
import { countMethod, pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } from "../helpers/mcp-fixtures";
import { connectClient, legacyPost, readJsonRpc, routeServe } from "../helpers/mcp-harness";
import { mintTestToken, useMcpChannel, useStoredMcpChannel as setStoredMcpChannel } from "../helpers/mcp-token";
import { mcpAnswer } from "./helpers/mcp-gate";
import { mcpRequest, permissionDeniedLines } from "./helpers/mcp-requests";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import {
  openedPackageStandIn,
  FakePackageProvider,
  fakePackageCatalog,
  PACKAGE_STAND_IN,
  resetFakePackage,
} from "../helpers/fake-package-provider";

beforeAll(async () => installServerCatalog(await fakePackageCatalog()));
afterAll(forgetServerCatalog);

/** The fake's read answers one row; a case that reads rows reads these. */
beforeEach(() => {
  FakePackageProvider.answer = () => ({ rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 });
});
afterEach(resetFakePackage);

test("the provider the factory built is the fake", async () => {
  expect(await openedPackageStandIn()).toBeInstanceOf(FakePackageProvider);
});

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

pinMcpTestEnvironment();

let restoreChannel: () => void = () => {};

beforeEach(() => {
  clearRateLimitState();
  restoreChannel = useMcpChannel();
});

afterEach(() => {
  restoreChannel();
  clearRateLimitState();
});

/** A session JWT the session key signed an hour past its exp, as tests/api/proxy.test.ts builds one. */
async function expiredSession(): Promise<string> {
  return new SignJWT({ username: "alice", role: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("-1h")
    .sign(new TextEncoder().encode(process.env.JWT_SECRET));
}

const expectChallenge = async (response: Response, description: string) => {
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toStartWith('Bearer error="invalid_token"');
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await response.json()).toEqual({ error: "invalid_token", error_description: description });
};

describe("control 0.3: through proxy(), a request to /api/mcp", () => {
  test("without Authorization gets 401, the challenge, a JSON body and no Location", async () => {
    await expectChallenge(await proxy(mcpRequest("POST")), "Missing Authorization header");
  });

  test("with a valid session cookie and no bearer gets 401, not the session", async () => {
    const cookie = await signJWT({ username: "alice", role: "admin" });
    await expectChallenge(
      await proxy(mcpRequest("POST", { cookie: `auth-token=${cookie}` })),
      "Missing Authorization header",
    );
  });

  test("with a valid session cookie and an invalid bearer gets 401", async () => {
    const cookie = await signJWT({ username: "alice", role: "admin" });
    const response = await proxy(
      mcpRequest("POST", { cookie: `auth-token=${cookie}`, authorization: "Bearer forged-token-written-in-words" }),
    );
    await expectChallenge(response, "The MCP token is invalid, expired or revoked");
  });

  test("with a forged or an expired cookie and no bearer gets 401", async () => {
    for (const cookie of ["forged-cookie-written-in-words", await expiredSession()]) {
      await expectChallenge(
        await proxy(mcpRequest("POST", { cookie: `auth-token=${cookie}` })),
        "Missing Authorization header",
      );
    }
  });

  test("with a session JWT sent as the bearer gets 401", async () => {
    const session = await signJWT({ username: "alice", role: "admin" });
    await expectChallenge(
      await proxy(mcpRequest("POST", { authorization: `Bearer ${session}` })),
      "The MCP token is invalid, expired or revoked",
    );
  });

  test("ignores a token in the query string", async () => {
    expect((await proxy(mcpRequest("POST", {}, `/api/mcp?access_token=${await mintTestToken()}`))).status).toBe(401);
  });

  test("with a valid bearer passes to the route", async () => {
    const response = await proxy(mcpRequest("POST", { authorization: `Bearer ${await mintTestToken()}` }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("from a foreign Origin as a POST gets checkOrigin's 403 before the bearer is read", async () => {
    const response = await proxy(mcpRequest("POST", { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe("ORIGIN_MISMATCH");
  });

  test("under a nested basePath gets the same answers", async () => {
    await withBasePathEnv("/tools/libredb", async () => {
      const build = (headers: Record<string, string>) =>
        new NextRequest("http://localhost:3000/tools/libredb/api/mcp", {
          nextConfig: { basePath: "/tools/libredb" },
          method: "POST",
          headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
          body: "{}",
        });
      const bare = build({});
      expect(bare.nextUrl.pathname).toBe("/api/mcp");
      expect((await proxy(bare)).status).toBe(401);
      const admitted = await proxy(build({ authorization: `Bearer ${await mintTestToken()}` }));
      expect(admitted.headers.get("x-middleware-next")).toBe("1");
    });
  });
});

describe("through proxy(), the rest of the application", () => {
  test("still refuses /api/db/query without a cookie, with the session-required 401", async () => {
    const response = await proxy(
      new NextRequest("http://localhost:3000/api/db/query", { headers: { host: "localhost:3000" } }),
    );
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("AUTH_REQUIRED");
  });

  test("redirects a bearer POST to an address outside /api to the sign-in page, as docs/MCP.md's 307 row says", async () => {
    const addresses = ["/mcp", "/v1/mcp"];
    const responses = await Promise.all(
      addresses.map((address) => proxy(mcpRequest("POST", { authorization: "Bearer not-a-real-token" }, address))),
    );
    for (const [index, response] of responses.entries()) {
      const address = addresses[index];
      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location") ?? "", "http://localhost:3000");
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBe(address);
      expect(response.headers.get("www-authenticate")).toBeNull();
    }
  });

  test("refuses a cross-origin POST to the minting endpoint with checkOrigin's 403", async () => {
    const cookie = await signJWT({ username: "alice", role: "admin" });
    const request = new NextRequest("http://localhost:3000/api/mcp/token", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example",
        cookie: `auth-token=${cookie}`,
        "content-type": "application/json",
      },
    });
    const response = await proxy(request);
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe("ORIGIN_MISMATCH");
  });
});

describe("control 1.4: through proxy(), a refusal on /api/mcp is audited", () => {
  test("a forged bearer writes one line: anonymous, mcp_token_invalid, POST /api/mcp", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      await proxy(mcpRequest("POST", { authorization: "Bearer forged-token-written-in-words" }));
      expect(permissionDeniedLines(spy)).toEqual([
        expect.objectContaining({ actor: "anonymous", reason: "mcp_token_invalid", route: "POST /api/mcp" }),
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a missing header writes the same reason, and a channel without a label writes mcp_channel_unconfigured", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      await proxy(mcpRequest("POST"));
      restoreChannel();
      restoreChannel = useMcpChannel({ label: null });
      await mcpAnswer(mcpRequest("POST", { authorization: "Bearer any-bearer-written-in-words" }));
      expect(permissionDeniedLines(spy).map((line) => line.reason)).toEqual([
        "mcp_token_invalid",
        "mcp_channel_unconfigured",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a minted token while LIBREDB_MCP_URL is unset writes mcp_channel_unconfigured", async () => {
    const token = await mintTestToken();
    restoreChannel();
    restoreChannel = useMcpChannel({ url: null });
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect((await mcpAnswer(mcpRequest("POST", { authorization: `Bearer ${token}` }))).response.status).toBe(401);
      expect(permissionDeniedLines(spy).map((line) => line.reason)).toEqual(["mcp_channel_unconfigured"]);
    } finally {
      spy.mockRestore();
    }
  });

  test("the lines are bounded to RATE_LIMIT_ANON_MAX plus one per window, the 401s are not", async () => {
    process.env.RATE_LIMIT_ANON_MAX = "2";
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      for (let i = 0; i < 10; i += 1) expect((await proxy(mcpRequest("POST"))).status).toBe(401);
      expect(permissionDeniedLines(spy)).toHaveLength(3);
    } finally {
      spy.mockRestore();
      delete process.env.RATE_LIMIT_ANON_MAX;
    }
  });

  test("a valid cookie and no bearer writes one line", async () => {
    const cookie = await signJWT({ username: "alice", role: "admin" });
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      await proxy(mcpRequest("POST", { cookie: `auth-token=${cookie}` }));
      expect(permissionDeniedLines(spy)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("a throwing sink leaves the 401 unchanged", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      await expectChallenge(await proxy(mcpRequest("POST")), "Missing Authorization header");
    } finally {
      spy.mockRestore();
      errorLog.mockRestore();
    }
  });

  test("a verifier fault answers 500 server_error, logs once and writes no line", async () => {
    const env = process.env as Record<string, string | undefined>;
    const secret = env.JWT_SECRET;
    const mode = env.NODE_ENV;
    delete env.JWT_SECRET;
    env.NODE_ENV = "production";
    const spy = spyOn(console, "log").mockImplementation(() => {});
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const response = await proxy(mcpRequest("POST", { authorization: "Bearer any-bearer-written-in-words" }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "server_error", error_description: "Internal Server Error" });
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(permissionDeniedLines(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
      errorLog.mockRestore();
      env.JWT_SECRET = secret;
      env.NODE_ENV = mode;
    }
  });
});

const ROOT = resolve(import.meta.dir, "../..");

/** A legacy run_read_query call as a NextRequest, so proxy() and the route can both take it. */
function runQueryRequest(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(
    legacyPost(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        // LibreDB's statement tool, which its package declares: the package stand-in's engine, served with the fake
        // package session.
        params: { name: "run_libredb_read", arguments: { connection_id: "seed:shop", statement: "get users:1" } },
      },
      { headers },
    ),
  );
}

describe("control 0.3, 1.4: at the route, called directly so the proxy is bypassed", () => {
  test("a missing or a forged bearer gets a 401 byte-identical to the proxy's", async () => {
    const cases: Record<string, string>[] = [{}, { authorization: "Bearer forged-token-written-in-words" }];
    for (const headers of cases) {
      const viaProxy = await proxy(mcpRequest("POST", headers));
      const viaRoute = await route.POST(mcpRequest("POST", headers));
      expect(viaRoute.status).toBe(401);
      expect(await viaRoute.text()).toBe(await viaProxy.text());
      expect(viaRoute.headers.get("www-authenticate")).toBe(viaProxy.headers.get("www-authenticate"));
    }
  });

  test("its bearer refusals write the same permission_denied lines as the proxy's", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      await route.POST(mcpRequest("POST", { authorization: "Bearer forged-token-written-in-words" }));
      restoreChannel();
      restoreChannel = useMcpChannel({ label: null });
      await route.GET(mcpRequest("GET", { authorization: "Bearer any-bearer-written-in-words" }));
      expect(permissionDeniedLines(spy).map((line) => [line.actor, line.reason, line.route])).toEqual([
        ["anonymous", "mcp_token_invalid", "POST /api/mcp"],
        ["anonymous", "mcp_channel_unconfigured", "GET /api/mcp"],
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a verifier fault answers 500 server_error, logs once and writes no line", async () => {
    const env = process.env as Record<string, string | undefined>;
    const secret = env.JWT_SECRET;
    const mode = env.NODE_ENV;
    delete env.JWT_SECRET;
    env.NODE_ENV = "production";
    const spy = spyOn(console, "log").mockImplementation(() => {});
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const response = await route.POST(mcpRequest("POST", { authorization: "Bearer any-bearer-written-in-words" }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "server_error", error_description: "Internal Server Error" });
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(permissionDeniedLines(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
      errorLog.mockRestore();
      env.JWT_SECRET = secret;
      env.NODE_ENV = mode;
    }
  });

  test("imports and calls neither session reader, so no cookie is read on this path", () => {
    const source = readFileSync(join(ROOT, "src/app/api/mcp/route.ts"), "utf8");
    for (const name of ["guardRoute", "getSession"]) {
      expect(source).not.toMatch(new RegExp(`import[^;]*\\b${name}\\b`));
      expect(source).not.toMatch(new RegExp(`\\b${name}\\s*\\(`));
    }
    // The control: the scan reads the route it names.
    expect(source).toContain("authenticateMcpRequest(");
  });
});

describe("a DELETE with a valid bearer and a JSON content type", () => {
  test("passes proxy(), which alone never answers 405, and the route then answers the SDK's 405 with Allow: POST", async () => {
    const headers = { authorization: `Bearer ${await mintTestToken()}` };
    const viaProxy = await proxy(mcpRequest("DELETE", headers));
    expect(viaProxy.headers.get("x-middleware-next")).toBe("1");
    const viaRoute = await route.DELETE(mcpRequest("DELETE", headers));
    expect(viaRoute.status).toBe(405);
    expect(viaRoute.headers.get("allow")).toBe("POST");
    expect(await viaRoute.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });
});

describe("control 0.3: at the route, the kill switch is read after identity", () => {
  const methods = ["POST", "GET", "DELETE"] as const;

  async function call(method: (typeof methods)[number], token: string): Promise<Response> {
    return routeServe(route)(mcpRequest(method, { authorization: `Bearer ${token}` }));
  }

  test("unset answers a valid token's POST, GET and DELETE with 404 and a plain error object", async () => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: null });
    const token = await mintTestToken();
    for (const method of methods) {
      const response = await call(method, token);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "MCP is not enabled on this server" });
    }
  });

  test.each(["true", "on", "1", " TRUE ", "On"])("%p serves: the SDK answers the GET", async (value) => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: value });
    expect((await call("GET", await mintTestToken())).status).toBe(405);
  });

  test.each(["false", "off", "0", "", "   "])("%p answers 404", async (value) => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: value });
    expect((await call("GET", await mintTestToken())).status).toBe(404);
  });

  test("yes answers every method with 500 naming the variable, never the value, logged once", async () => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: "yes" });
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const token = await mintTestToken();
      for (const method of methods) {
        const response = await call(method, token);
        expect(response.status).toBe(500);
        const body = await response.text();
        expect(JSON.parse(body)).toEqual({ error: MCP_ENABLED_INVALID_MESSAGE });
        expect(body).not.toContain("yes");
      }
      expect(errorLog).toHaveBeenCalledTimes(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  test("a request without a token gets 401 whatever the switch says", async () => {
    // The switch alone changes between iterations; afterEach restores it with the channel.
    for (const enabled of [null, "off", "maybe", "true"]) {
      if (enabled === null) delete process.env[MCP_ENABLED_ENV];
      else process.env[MCP_ENABLED_ENV] = enabled;
      expect((await route.POST(mcpRequest("POST"))).status).toBe(401);
    }
  });

  test("a change between two calls changes the answer", async () => {
    const token = await mintTestToken();
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: "true" });
    expect((await call("GET", token)).status).toBe(405);
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: "off" });
    expect((await call("GET", token)).status).toBe(404);
  });

  // Governance mode holds MCP off in this version (docs/GOVERNANCE.md). GOVERNANCE_SOURCE is set after boot, so the
  // boot refusal of LIBREDB_MCP_ENABLED never ran, and the token's owner check is held open, so the 404 is the hold's
  // whatever that check decides about a token under governance.
  test("governance: /api/mcp answers 404 although LIBREDB_MCP_ENABLED is true", async () => {
    const token = await mintTestToken();
    const saved = process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_SOURCE = "postgres";
    const ownerCheck = spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue(true);
    try {
      for (const method of methods) {
        const response = await call(method, token);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "MCP is not enabled on this server" });
      }
      expect(ownerCheck).toHaveBeenCalledTimes(methods.length);
    } finally {
      ownerCheck.mockRestore();
      if (saved === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = saved;
    }
  });
  test("governance: mcp.enabled=true in the snapshot leaves /api/mcp at 404 while the v1 hold stands", async () => {
    const token = await mintTestToken();
    const saved = process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_SOURCE = "postgres";
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings([{ key: "mcp.enabled", value: true, updated_at: new Date() }], 1),
    });
    const ownerCheck = spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue(true);
    try {
      expect(runtimeSettings.runtimeSetting("mcp.enabled")).toBe(true);
      for (const method of methods) {
        const response = await call(method, token);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "MCP is not enabled on this server" });
      }
    } finally {
      ownerCheck.mockRestore();
      resetGovernanceState();
      if (saved === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = saved;
    }
  });

  // The release that lifts the hold reads mcp.enabled on every request: these stand in for it by answering the
  // setting the store would answer then, with no hold in force.
  test.each([
    [true, "off", 405],
    [false, "true", 404],
    [true, "maybe", 405],
  ] as const)(
    "without a hold, a runtime %p wins over LIBREDB_MCP_ENABLED=%p and the GET answers %p",
    async (value, env, status) => {
      restoreChannel();
      restoreChannel = useMcpChannel({ enabled: env });
      const token = await mintTestToken();
      const spy = spyOn(runtimeSettings, "runtimeSetting").mockImplementation(((key: string) =>
        key === "mcp.enabled" ? value : undefined) as typeof runtimeSettings.runtimeSetting);
      try {
        expect((await call("GET", token)).status).toBe(status);
      } finally {
        spy.mockRestore();
      }
    },
  );
});

describe("control 0.3: no identity, no work", () => {
  const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-auth-"));

  beforeEach(() => {
    writeSeedFile(dir, [{ id: "shop", type: PACKAGE_STAND_IN.type, database: "shop" }]);
  });

  afterEach(async () => {
    await resetMcpTestState();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test.each([
    ["on", "true"],
    ["off", "off"],
  ])("with MCP %s, no refused identity constructs a provider through proxy() or the route", async (_state, enabled) => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled });
    const cookie = await signJWT({ username: "alice", role: "admin" });
    const connects = countMethod(FakePackageProvider.prototype, "connect");
    try {
      const refused: Record<string, string>[] = [
        {},
        { authorization: "Bearer forged-token-written-in-words" },
        { cookie: `auth-token=${cookie}` },
      ];
      for (const headers of refused) {
        expect((await proxy(runQueryRequest(headers))).status).toBe(401);
        expect((await route.POST(runQueryRequest(headers))).status).toBe(401);
      }
      expect(connects.calls).toBe(0);
    } finally {
      connects.restore();
    }
  });

  test("the control: with MCP on, a valid token constructs one, so the count above can fail", async () => {
    const connects = countMethod(FakePackageProvider.prototype, "connect");
    try {
      await readJsonRpc(await route.POST(runQueryRequest({ authorization: `Bearer ${await mintTestToken()}` })));
      expect(connects.calls).toBe(1);
    } finally {
      connects.restore();
    }
  });
});

/** An address and a label an administrator saved on Admin, Settings, through the proxy and then the route. */
describe("control 0.3, 1.4: with the MCP settings in the store", () => {
  /** What a client meets: the proxy's answer, or the route's. */
  const serve = async (request: Request): Promise<Response> => (await mcpAnswer(new NextRequest(request))).response;
  const ask = async (token: string) => mcpAnswer(mcpRequest("GET", { authorization: `Bearer ${token}` }));

  function store(...channel: Parameters<typeof setStoredMcpChannel>): void {
    restoreChannel();
    restoreChannel = setStoredMcpChannel(...channel);
  }

  /** The status of `token` and the reasons of the lines its request wrote. */
  async function observed(token: string): Promise<{ status: number; body: unknown; reasons: unknown[] }> {
    clearRateLimitState();
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const { by, response } = await ask(token);
      expect(by).toBe("route");
      const reasons = permissionDeniedLines(spy).map((line) => line.reason);
      return { status: response.status, body: await response.json(), reasons };
    } finally {
      spy.mockRestore();
    }
  }

  const REFUSED = { error: "invalid_token", error_description: "The MCP token is invalid, expired or revoked" };

  test.each(["admin", "user"] as const)(
    "a token made with the address and label only in the store is accepted by the route, for the role %s",
    async (role) => {
      store();
      const { client, close } = await connectClient(serve, { token: await mintTestToken({ username: "alice", role }) });
      try {
        expect((await client.listTools()).tools.map(({ name }) => name)).toContain("list_connections");
      } finally {
        await close();
      }
    },
  );

  test.each([
    ["label", { LIBREDB_MCP_TOKEN_LABEL: "the-next-channel-label" }],
    ["address", { LIBREDB_MCP_URL: "http://127.0.0.1:3000/api/mcp" }],
  ])("a saved %s ends the tokens of the one before", async (_name, change) => {
    store();
    const before = await mintTestToken();
    // 405 is the SDK's own answer to a GET, behind every check.
    expect(await observed(before)).toMatchObject({ status: 405, reasons: [] });
    store(change);
    expect(await observed(before)).toEqual({ status: 401, body: REFUSED, reasons: ["mcp_token_invalid"] });
    expect(await observed(await mintTestToken())).toMatchObject({ status: 405, reasons: [] });
  });

  test.each(["unread", "refused"] as const)(
    "with the store %s, a token that was valid gets the 401 of a forged one",
    async (reason) => {
      store();
      const token = await mintTestToken();
      store(reason);
      const answer = { status: 401, body: REFUSED, reasons: ["mcp_channel_unconfigured"] };
      expect(await observed(token)).toEqual(answer);
      expect(await observed("forged-token-written-in-words")).toEqual(answer);
    },
  );

  test("with the address and label in the environment and an unknown switch, a valid token gets 404", async () => {
    store({ LIBREDB_MCP_ENABLED: { unknown: "invalid" } }, { enabled: null });
    expect(await observed(await mintTestToken())).toEqual({
      status: 404,
      body: { error: "MCP is not enabled on this server" },
      reasons: [],
    });
  });

  test("a stored lifetime that is not known leaves a token that was made valid", async () => {
    store();
    const token = await mintTestToken();
    store({ LIBREDB_MCP_TOKEN_TTL_DAYS: { unknown: "invalid" } });
    expect(await observed(token)).toMatchObject({ status: 405, reasons: [] });
  });
});

describe("phase 1 serves no protected resource metadata", () => {
  test("no route exists under src/app/.well-known/, and the matcher leaves both metadata paths to Next.js's 404", () => {
    expect(existsSync(join(ROOT, "src/app/.well-known"))).toBe(false);
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/.well-known/oauth-protected-resource")).toBe(false);
    expect(matcher.test("/.well-known/oauth-protected-resource/api/mcp")).toBe(false);
    // The control: the same matcher routes the endpoint itself.
    expect(matcher.test("/api/mcp")).toBe(true);
  });

  test("the 401 challenge names no resource metadata document", async () => {
    const challenge = (await proxy(mcpRequest("POST"))).headers.get("www-authenticate");
    expect(challenge).toContain('scope="mcp:read"');
    expect(challenge).not.toContain("resource_metadata");
  });
});

describe("control 1.4: MCP store outage and token refusal (#1942)", () => {
  test("answers 503 with ACCOUNT_STORE_UNAVAILABLE on store outage, and writes no denial audit", async () => {
    const token = await mintTestToken();
    const ownerCheck = spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue("store_unavailable");
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await route.POST(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            host: "localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      );
      expect(response.status).toBe(503);
      const data = (await response.json()) as { code: string; error: string };
      expect(data.code).toBe(ApiErrorCode.ACCOUNT_STORE_UNAVAILABLE);
      expect(permissionDeniedLines(logSpy)).toHaveLength(0);
    } finally {
      ownerCheck.mockRestore();
      logSpy.mockRestore();
    }
  });

  test("answers 401 when accountCheck returns false and writes denial audit", async () => {
    const token = await mintTestToken();
    const ownerCheck = spyOn(accountCheck, "mcpTokenOwnerAllowed").mockResolvedValue(false);
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await route.POST(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            host: "localhost",
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      );
      expect(response.status).toBe(401);
      expect(permissionDeniedLines(logSpy).map((l) => l.reason)).toEqual(["mcp_token_invalid"]);
    } finally {
      ownerCheck.mockRestore();
      logSpy.mockRestore();
    }
  });
});
