import { afterAll, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeJwt } from "jose";

// A session is a stateless 24-hour JWT, so the registry has to be consulted on every request or a
// disabled, demoted, deleted or password-reset account keeps what its token named until expiry.
// Each case here logs in through the real route, keeps that cookie, and replays it after the change.

const cookieStore: Record<string, { value: string } | undefined> = {};

mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => cookieStore[name],
    set: (name: string, value: string) => {
      cookieStore[name] = { value };
    },
    delete: (name: string | { name: string }) => {
      delete cookieStore[typeof name === "string" ? name : name.name];
    },
  }),
  headers: async () => ({ get: () => null }),
}));

const { signJWT } = await import("@/lib/auth");
const accountsRoute = await import("@/app/api/admin/accounts/route");
const emailRoute = await import("@/app/api/admin/accounts/[email]/route");
const { POST: login } = await import("@/app/api/auth/login/route");
const { GET: me } = await import("@/app/api/auth/me/route");
const storageRoute = await import("@/app/api/storage/route");
const collectionRoute = await import("@/app/api/storage/[collection]/route");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { closeStorageProvider, getStorageProvider } = await import("@/lib/storage/factory");

const dir = mkdtempSync(join(tmpdir(), "libredb-account-sessions-"));
// The suite password lives in tests/setup.ts. Repeating the literal here is what GitGuardian flags.
const adminPassword = process.env.ADMIN_PASSWORD ?? "";
const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "OIDC_ISSUER",
  "ADMIN_TOTP_SECRET",
  "USER_TOTP_SECRET",
];
const savedEnv: Record<string, string | undefined> = {};

// Placeholders, not credentials: a realistic literal here is what secret scanners flag.
const TEST_PASSWORD = "password";
const NEW_TEST_PASSWORD = "password-new";
function request(method: string, path: string, body?: unknown) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.30" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Log in through the route and return the cookie it set. */
async function signIn(email: string, password: string): Promise<string> {
  delete cookieStore["auth-token"];
  const res = await login(request("POST", "/api/auth/login", { email, password }) as never);
  expect(res.status).toBe(200);
  const token = cookieStore["auth-token"]?.value;
  if (!token) throw new Error(`login for ${email} set no cookie`);
  return token;
}

function presentCookie(token: string) {
  cookieStore["auth-token"] = { value: token };
}

async function create(email: string, password: string, role: "admin" | "user") {
  const res = await accountsRoute.POST(request("POST", "/api/admin/accounts", { email, password, role }));
  expect(res.status).toBe(201);
}

async function patch(email: string, body: unknown) {
  return emailRoute.PATCH(request("PATCH", `/api/admin/accounts/${email}`, body), {
    params: Promise.resolve({ email }),
  });
}

async function whoami() {
  return me();
}

async function putConnections(id: string) {
  return collectionRoute.PUT(request("PUT", "/api/storage/connections", { data: [{ id }] }) as never, {
    params: Promise.resolve({ collection: "connections" }),
  });
}

describe("control 1.7: a live session follows its stored account", () => {
  let admin = "";

  beforeAll(() => {
    for (const key of KEYS) savedEnv[key] = process.env[key];
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = join(dir, "store.db");
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
    delete process.env.ADMIN_TOTP_SECRET;
    delete process.env.USER_TOTP_SECRET;
  });

  beforeEach(() => {
    clearRateLimitState();
  });

  afterAll(async () => {
    await closeStorageProvider();
    for (const key of KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test("a token with no session version, as minted before the registry existed, is refused", async () => {
    // Upgrade path: the cookie predates the accounts table. Signing in again once is the cost.
    presentCookie(await signJWT({ role: "admin", username: "admin@libredb.org" }));
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(401);
    admin = await signIn("admin@libredb.org", adminPassword);
    presentCookie(admin);
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(200);
  });

  test("a token for an email the registry does not hold is refused", async () => {
    presentCookie(await signJWT({ role: "admin", username: "ghost@example.com" }));
    expect((await whoami()).status).toBe(401);
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(401);
  });

  test("disabling ends the live session, and enabling again does not revive it", async () => {
    presentCookie(admin);
    await create("dave@example.com", TEST_PASSWORD, "user");
    const dave = await signIn("dave@example.com", TEST_PASSWORD);
    presentCookie(dave);
    expect((await storageRoute.GET(request("GET", "/api/storage") as never)).status).toBe(200);

    presentCookie(admin);
    expect((await patch("dave@example.com", { disabled: true })).status).toBe(200);
    presentCookie(dave);
    expect((await storageRoute.GET(request("GET", "/api/storage") as never)).status).toBe(401);
    // The refused cookie is cleared, so the proxy stops sending the tab back from /login.
    expect(cookieStore["auth-token"]).toBeUndefined();
    presentCookie(dave);
    expect((await putConnections("dave-after-disable")).status).toBe(401);

    presentCookie(admin);
    expect((await patch("dave@example.com", { disabled: false })).status).toBe(200);
    presentCookie(dave);
    expect((await whoami()).status).toBe(401);
    presentCookie(await signIn("dave@example.com", TEST_PASSWORD));
    expect((await whoami()).status).toBe(200);
  });

  test("a demoted admin loses the registry at the next request and cannot promote itself back", async () => {
    presentCookie(admin);
    await create("erin@example.com", TEST_PASSWORD, "admin");
    const erin = await signIn("erin@example.com", TEST_PASSWORD);
    presentCookie(erin);
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(200);

    presentCookie(admin);
    expect((await patch("erin@example.com", { role: "user" })).status).toBe(200);
    presentCookie(erin);
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(401);
    expect((await patch("erin@example.com", { role: "admin" })).status).toBe(401);
    const provider = await getStorageProvider();
    expect((await provider?.getAccount("erin@example.com"))?.role).toBe("user");
  });

  test("a deleted account's live session cannot write rows for a later account with the same email", async () => {
    presentCookie(admin);
    await create("frank@example.com", TEST_PASSWORD, "user");
    const frank = await signIn("frank@example.com", TEST_PASSWORD);
    presentCookie(frank);
    expect((await putConnections("frank-before-delete")).status).toBe(200);

    presentCookie(admin);
    const removed = await emailRoute.DELETE(request("DELETE", "/api/admin/accounts/frank@example.com"), {
      params: Promise.resolve({ email: "frank@example.com" }),
    });
    expect(removed.status).toBe(200);
    presentCookie(frank);
    expect((await putConnections("frank-ghost")).status).toBe(401);
    const provider = await getStorageProvider();
    expect(await provider?.getCollection("frank@example.com", "connections")).toBeNull();

    presentCookie(admin);
    await create("frank@example.com", NEW_TEST_PASSWORD, "user");
    // The new account shares the email, not the old one's sessions.
    presentCookie(frank);
    expect((await whoami()).status).toBe(401);
    presentCookie(await signIn("frank@example.com", NEW_TEST_PASSWORD));
    const view = (await (await storageRoute.GET(request("GET", "/api/storage") as never)).json()) as {
      connections?: unknown;
    };
    expect(view.connections).toBeUndefined();
  });

  test("an admin password reset ends the account's sessions; changing your own keeps the current one", async () => {
    presentCookie(admin);
    await create("gina@example.com", TEST_PASSWORD, "user");
    const gina = await signIn("gina@example.com", TEST_PASSWORD);
    presentCookie(admin);
    expect((await patch("gina@example.com", { password: NEW_TEST_PASSWORD })).status).toBe(200);
    presentCookie(gina);
    expect((await whoami()).status).toBe(401);

    const olderAdmin = await signIn("admin@libredb.org", adminPassword);
    presentCookie(admin);
    expect((await patch("admin@libredb.org", { password: NEW_TEST_PASSWORD })).status).toBe(200);
    // The route re-issued the actor's cookie with the new session version.
    expect(cookieStore["auth-token"]?.value).not.toBe(admin);
    expect((await accountsRoute.GET(request("GET", "/api/admin/accounts"))).status).toBe(200);
    admin = cookieStore["auth-token"]?.value ?? "";
    presentCookie(olderAdmin);
    expect((await whoami()).status).toBe(401);
  });

  test("changing your own account keeps the session's time of sign-in and its end", async () => {
    presentCookie(admin);
    await create("hana@example.com", TEST_PASSWORD, "admin");
    let signedIn: string;
    setSystemTime(new Date(Date.now() - 2 * 60 * 60 * 1000));
    try {
      signedIn = await signIn("hana@example.com", TEST_PASSWORD);
    } finally {
      setSystemTime();
    }
    const before = decodeJwt(signedIn);
    expect(before.signedInAt).toBe(before.iat);

    // The role it already has changes nothing, and removing passkeys raises the session version.
    for (const [body, raised] of [
      [{ role: "admin" }, 0],
      [{ clearPasskeys: true }, 1],
    ] as const) {
      presentCookie(signedIn);
      expect((await patch("hana@example.com", body)).status).toBe(200);
      const after = cookieStore["auth-token"]?.value ?? "";
      expect(after).not.toBe(signedIn);
      expect(decodeJwt(after)).toEqual({
        ...before,
        sessionVersion: (before.sessionVersion as number) + raised,
        iat: expect.any(Number),
      });
      expect((await whoami()).status).toBe(200);
    }
  });

  test("a registry that cannot be read answers 503 instead of refusing the session (#1942)", async () => {
    const provider = await getStorageProvider();
    if (!provider) throw new Error("sqlite provider missing");
    const failure = spyOn(provider, "getAccount").mockRejectedValue(new Error("database is locked"));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      presentCookie(admin);
      const res = await whoami();
      expect(res.status).toBe(503);
      expect(errorSpy.mock.calls.flat().map(String).join("\n")).toContain("database is locked");
    } finally {
      failure.mockRestore();
      errorSpy.mockRestore();
    }
    presentCookie(admin);
    expect((await whoami()).status).toBe(200);
  });

  test("OIDC sessions are not checked against the registry", async () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    try {
      process.env.OIDC_ISSUER = "https://sso.example.com";
      const identity = { idpSubject: "issuer-only", idpIssuer: "https://sso.example.com", ownerRule: 2 as const };
      presentCookie(await signJWT({ role: "user", username: "issuer-only@example.com", ...identity }));
      expect((await whoami()).status).toBe(200);
      expect((await storageRoute.GET(request("GET", "/api/storage") as never)).status).toBe(200);
    } finally {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
    }
  });
});
