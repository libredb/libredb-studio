import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { endOidcSession, OIDC_NEGATIVE_CACHE_MS, resetOidcSessions, storeOidcSession } from "@/lib/oidc-session-store";
import { storeOpenShiftSession, resetOpenShiftSessions } from "@/lib/openshift-auth/token-store";

// ─── Cookie & Header jar ────────────────────────────────────────────────────

const jar = new Map<string, string>();
const cookieStore = {
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) as string } : undefined),
  set: (name: string, value: string) => {
    jar.set(name, value);
  },
  delete: (arg: string | { name: string }) => {
    jar.delete(typeof arg === "string" ? arg : arg.name);
  },
};

mock.module("next/headers", () => ({
  cookies: async () => cookieStore,
  headers: async () => new Headers(),
}));

mock.module("@/lib/storage/factory", () => ({
  isServerStorageEnabled: () => false,
  getStorageConfig: () => ({ provider: "local", serverMode: false }),
  getStorageProvider: async () => {
    throw new Error("not used");
  },
  closeStorageProvider: async () => {},
}));

let nextAuthCodeResult: { claims: () => Record<string, unknown>; id_token: string; refresh_token?: string } = {
  claims: () => ({ sub: "oidc-sub-1", iss: "https://idp.example.com", email: "user@example.com" }),
  id_token: "id-token-1",
  refresh_token: "rt-1",
};

const mockRefreshTokenGrant = mock(async () => ({
  claims: () => ({ sub: "oidc-sub-1" }) as Record<string, unknown> | undefined,
  refresh_token: "rt-2" as string | undefined,
}));

mock.module("openid-client", () => ({
  discovery: async () => ({}),
  randomPKCECodeVerifier: () => "verifier",
  calculatePKCECodeChallenge: async () => "challenge",
  randomState: () => "state-1",
  randomNonce: () => "nonce-1",
  buildAuthorizationUrl: () => new URL("https://idp.example.com/authorize"),
  buildEndSessionUrl: () => new URL("https://idp.example.com/logout"),
  authorizationCodeGrant: async () => nextAuthCodeResult,
  refreshTokenGrant: mockRefreshTokenGrant,
  ClientSecretPost: () => () => {},
}));

const { login, readSession } = await import("@/lib/auth");
const { guardRoute } = await import("@/lib/api/require-session");
const { GET: meGET } = await import("@/app/api/auth/me/route");
const { POST: logoutPOST } = await import("@/app/api/auth/logout/route");
const { GET: callbackGET } = await import("@/app/api/auth/oidc/callback/route");
const { encryptState, resetDiscoveryCache } = await import("@/lib/oidc");

describe("OIDC session check (end-to-end)", () => {
  const MUTATED = [
    "NEXT_PUBLIC_AUTH_PROVIDER",
    "OIDC_ISSUER",
    "OIDC_CLIENT_ID",
    "OIDC_CLIENT_SECRET",
    "OIDC_SCOPE",
    "OIDC_SESSION_CHECK_SECONDS",
    "JWT_SECRET",
  ] as const;
  const snapshot: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of MUTATED) snapshot[key] = process.env[key];
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ISSUER = "https://idp.example.com";
    process.env.OIDC_CLIENT_ID = "client-1";
    process.env.OIDC_CLIENT_SECRET = "secret-1";
    process.env.JWT_SECRET = "a-very-long-test-jwt-secret-that-is-over-32-chars";
    process.env.OIDC_SESSION_CHECK_SECONDS = "60";
    delete process.env.OIDC_SCOPE;

    jar.clear();
    mockRefreshTokenGrant.mockClear();
    resetDiscoveryCache();
    resetOidcSessions();
    resetOpenShiftSessions();
  });

  afterEach(() => {
    for (const key of MUTATED) {
      const value = snapshot[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetDiscoveryCache();
    resetOidcSessions();
    resetOpenShiftSessions();
  });

  async function mintSession(lastCheckedAtMs = Date.now(), handle = "oidc-handle-1") {
    storeOidcSession(handle, {
      refreshToken: "rt-1",
      subject: "oidc-sub-1",
      issuer: "https://idp.example.com",
      expiresAtMs: Date.now() + 3600_000,
      lastCheckedAtMs,
    });
    await login("user", "alice", undefined, {
      subject: "oidc-sub-1",
      issuer: "https://idp.example.com",
      sessionHandle: handle,
    });
  }

  test("interval not passed: zero token requests", async () => {
    await mintSession(Date.now());
    const reading = await readSession();
    expect(reading.kind).toBe("authenticated");
    expect(mockRefreshTokenGrant).not.toHaveBeenCalled();
  });

  test("invalid_grant drops record and clears cookie, returning 401 on /api/auth/me and guardRoute", async () => {
    await mintSession(Date.now() - 120_000);
    mockRefreshTokenGrant.mockRejectedValueOnce(Object.assign(new Error("invalid_grant"), { error: "invalid_grant" }));

    const res = await meGET();
    expect(res.status).toBe(401);
    expect(jar.has("auth-token")).toBe(false);
    expect(endOidcSession("oidc-handle-1")).toBe(false);

    // Subsequent guardRoute also answers 401
    const guard = await guardRoute({
      route: "POST /api/db/query",
      bucket: "query",
      request: new Request("https://studio.example.com/api/db/query"),
    });
    expect("response" in guard && guard.response.status).toBe(401);
  });

  test("outage (5xx / invalid_client) keeps cookie and record and returns 503 IDENTITY_PROVIDER_UNAVAILABLE", async () => {
    await mintSession(Date.now() - 120_000);
    mockRefreshTokenGrant.mockRejectedValueOnce(
      Object.assign(new Error("invalid_client"), { error: "invalid_client" }),
    );

    const res = await meGET();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe(ApiErrorCode.IDENTITY_PROVIDER_UNAVAILABLE);
    // Cookie is preserved
    expect(jar.has("auth-token")).toBe(true);

    // Immediate retry hits negative cache without calling provider again
    const guard = await guardRoute({
      route: "POST /api/db/query",
      bucket: "query",
      request: new Request("https://studio.example.com/api/db/query"),
    });
    expect("response" in guard && guard.response.status).toBe(503);
    expect(mockRefreshTokenGrant).toHaveBeenCalledTimes(1);

    // Wait past negative cache (simulated via storing record with expired negativeCachedUntilMs) and recover
    storeOidcSession("oidc-handle-1", {
      refreshToken: "rt-1",
      subject: "oidc-sub-1",
      issuer: "https://idp.example.com",
      expiresAtMs: Date.now() + 3600_000,
      lastCheckedAtMs: Date.now() - 120_000,
      negativeCachedUntilMs: Date.now() - OIDC_NEGATIVE_CACHE_MS,
    });
    mockRefreshTokenGrant.mockResolvedValueOnce({
      claims: () => ({ sub: "oidc-sub-1" }),
      refresh_token: "rt-2",
    });
    const recovered = await meGET();
    expect(recovered.status).toBe(200);
    expect(mockRefreshTokenGrant).toHaveBeenCalledTimes(2);
  });

  test("sub mismatch ends the session", async () => {
    await mintSession(Date.now() - 120_000);
    mockRefreshTokenGrant.mockResolvedValueOnce({
      claims: () => ({ sub: "someone-else" }),
      refresh_token: "rt-2",
    });

    const reading = await readSession();
    expect(reading.kind).toBe("anonymous");
    expect(jar.has("auth-token")).toBe(false);
    expect(endOidcSession("oidc-handle-1")).toBe(false);
  });

  test("logout drops the OIDC session record", async () => {
    await mintSession(Date.now());
    const res = await logoutPOST(new NextRequest("https://studio.example.com/api/auth/logout", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(endOidcSession("oidc-handle-1")).toBe(false);
  });

  test("openshift handle is still refused in oidc mode", async () => {
    storeOpenShiftSession("os-handle-1", {
      token: "os-token",
      uid: "os-uid",
      name: "alice",
      issuer: "https://idp.example.com",
      expiresAtMs: Date.now() + 3600_000,
    });
    await login("user", "alice", undefined, {
      subject: "os-uid",
      issuer: "https://idp.example.com",
      sessionHandle: "os-handle-1",
    });

    const reading = await readSession();
    expect(reading.kind).toBe("anonymous");
    expect(jar.has("auth-token")).toBe(false);
  });

  test("callback refuses missing refresh_token as oidc_config when OIDC_SESSION_CHECK_SECONDS is set", async () => {
    nextAuthCodeResult = {
      claims: () => ({ sub: "oidc-sub-1", iss: "https://idp.example.com", email: "user@example.com" }),
      id_token: "id-token-1",
      refresh_token: undefined,
    };
    const state = await encryptState({ code_verifier: "verifier", state: "state-1", nonce: "nonce-1" });
    jar.set("oidc-state", state);

    const res = await callbackGET(
      new Request("https://studio.example.com/api/auth/oidc/callback?code=c&state=state-1"),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://studio.example.com/login?error=oidc_config");
    expect(jar.has("auth-token")).toBe(false);
  });

  test("callback refuses offline_access in OIDC_SCOPE as oidc_config when OIDC_SESSION_CHECK_SECONDS is set", async () => {
    process.env.OIDC_SCOPE = "openid profile offline_access";
    const state = await encryptState({ code_verifier: "verifier", state: "state-1", nonce: "nonce-1" });
    jar.set("oidc-state", state);

    const res = await callbackGET(
      new Request("https://studio.example.com/api/auth/oidc/callback?code=c&state=state-1"),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://studio.example.com/login?error=oidc_config");
    expect(jar.has("auth-token")).toBe(false);
  });
});
