/**
 * Which sessions the subject keys apply to (docs/STORAGE.md, Rows filed under an earlier key): a cookie an earlier
 * release set signs in once more and not in a loop, a native client's access token is filed under its subject with no
 * offer, another issuer's account gets no server storage, and every other mode is as it was. And GET /api/storage/owner,
 * what a caller may read of their own claims.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { signJWT, type UserPayload } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { cookieJar, resetCookieJar } from "../../helpers/next-cookie-jar";
import {
  callback,
  connection,
  decide,
  fileUnder,
  ISSUER,
  openBrowser,
  openOidcOwnerStore,
  owners,
  ownState,
  readStorage,
  saveConnections,
  signIn,
  sql,
  store,
  useBearer,
} from "../../helpers/oidc-owner-store";
import { BEARER_SUBJECT, bearerClaims, signBearer, stubIdentityProvider } from "../../helpers/oidc-bearer-provider";

openOidcOwnerStore();
const { proxy } = await import("@/proxy");
const { sessionOwnerState, sessionStorageOwner } = await import("@/lib/storage/session-owner");
const { offerEarlierKeys } = await import("@/lib/storage/legacy-owner");

const KEY = "chef@example.test";
const CHEF = { sub: "s1", email: KEY };

async function present(session: UserPayload): Promise<void> {
  resetCookieJar();
  cookieJar.set("auth-token", { value: await signJWT(session) });
}

describe("control 1.14: a cookie session from before the upgrade", () => {
  const OLD: UserPayload = { role: "user", username: KEY, idpSubject: "s1", idpIssuer: ISSUER };

  test("is signed out once, reads nothing meanwhile, and the next sign-in's session holds", async () => {
    process.env.OIDC_AUTO_REDIRECT = "true";
    const secret = randomUUID();
    await fileUnder(KEY, secret);
    await present(OLD);

    const read = await readStorage();
    expect(read.status).toBe(401);
    expect(read.text).not.toContain(secret);
    // The cookie is gone, so the proxy sends /login to the provider instead of back to the app.
    expect(cookieJar.has("auth-token")).toBe(false);
    const login = await proxy(new NextRequest("http://localhost:3000/login"));
    expect(login.headers.get("location")).toBe("http://localhost:3000/api/auth/oidc/login");

    await signIn(CHEF);
    const token = cookieJar.get("auth-token")?.value ?? "";
    expect((await readStorage()).status).toBe(409);
    expect((await readStorage()).status).toBe(409);
    expect(cookieJar.get("auth-token")?.value).toBe(token);
    const app = await proxy(new NextRequest("http://localhost:3000/", { headers: { cookie: `auth-token=${token}` } }));
    expect(app.headers.get("location")).toBeNull();
  });

  test("stands where no earlier key is offered: browser storage, and another issuer", async () => {
    await present({ ...OLD, idpIssuer: "https://idp.example.test/realms/other" });
    expect(await readStorage()).toMatchObject({ status: 409, body: { code: "STORAGE_OWNER_ISSUER" } });
    process.env.STORAGE_PROVIDER = "local";
    await present(OLD);
    expect((await readStorage()).status).toBe(404);
    expect(cookieJar.has("auth-token")).toBe(true);
  });
});

test("with browser storage an oidc sign-in keeps no claim, and the owner route has nothing to answer", async () => {
  process.env.STORAGE_PROVIDER = "local";
  await signIn(CHEF);
  expect((await ownState()).status).toBe(404);
});

describe("control 1.14: an account of another issuer", () => {
  test("another issuer's account signs in and is refused server storage, with the variable to correct", async () => {
    const error = spyOn(logger, "debug").mockImplementation(() => {});
    try {
      await fileUnder(KEY, randomUUID());
      await signIn({ ...CHEF, iss: "https://idp.example.test/realms/other" });
      const read = await readStorage();
      expect([read.status, read.body.code]).toEqual([409, "STORAGE_OWNER_ISSUER"]);
      expect(read.body.error).toContain("OIDC_ISSUER");
      expect((await saveConnections([])).status).toBe(409);
      expect((await ownState()).body).toEqual({ state: "issuer", claims: [] });
      expect(await (await store()).listOwnerClaims()).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });
});

describe("control 1.14: an access token", () => {
  let fetchStub: ReturnType<typeof stubIdentityProvider>;
  beforeAll(() => {
    fetchStub = stubIdentityProvider();
  });
  afterAll(() => {
    fetchStub.mockRestore();
  });

  test("is filed under its subject without the callback's rule, offers nothing, and waits with its user", async () => {
    const token = await signBearer(bearerClaims({ email: KEY, email_verified: true }));
    await fileUnder(KEY, randomUUID());
    useBearer(token);
    expect(await readStorage()).toMatchObject({ status: 200, body: {} });
    expect(await (await store()).listOwnerClaims()).toEqual([]);

    await signIn({ sub: BEARER_SUBJECT, email: KEY });
    useBearer(token);
    expect((await readStorage()).status).toBe(409);
    expect((await saveConnections([])).status).toBe(409);
    expect(owners()).toEqual([KEY]);
  });
});

describe("every other mode keeps its keys and asks for no claim", () => {
  test("openshift: the uid, also while its subject has an open claim from oidc mode", async () => {
    const secret = randomUUID();
    await fileUnder(KEY, secret);
    await signIn(CHEF);
    const session: UserPayload = { role: "user", username: "chef", idpSubject: "s1", idpIssuer: ISSUER };
    const provider = await store();
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    expect(await sessionStorageOwner(provider, session)).toBe("sub:s1");
    expect(await sessionOwnerState(provider, session)).toEqual({ state: "ready", claims: [] });
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(await sessionStorageOwner(provider, session)).toBe("sub:s1");
    delete process.env.GOVERNANCE_SOURCE;
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
    expect(await sessionStorageOwner(provider, session)).toBe("chef");
  });

  test("a sign-in under governance offers nothing and its session carries no rule", async () => {
    await fileUnder(KEY, randomUUID());
    process.env.GOVERNANCE_SOURCE = "postgres";
    const signedIn = { claims: { ...CHEF, iss: ISSUER }, displayName: KEY, ip: "unknown" };
    expect(await offerEarlierKeys(signedIn)).toBeUndefined();
    expect(await (await store()).listOwnerClaims()).toEqual([]);
  });
});

describe("control 1.14: GET /api/storage/owner", () => {
  test("answers the caller's own keys and no other claimant, reason or administrator", async () => {
    await fileUnder(KEY, randomUUID());
    await signIn({ sub: "s2", email: KEY });
    const chef = await signIn(CHEF);
    expect((await ownState()).body).toEqual({
      state: "pending",
      claims: [{ legacyKey: KEY, state: "pending", offeredAt: expect.any(String), decidedAt: null }],
    });
    await decide({ action: "approve", legacyKey: KEY, subject: "s1" });
    openBrowser(chef);
    expect((await ownState()).body).toEqual({
      state: "ready",
      claims: [{ legacyKey: KEY, state: "moved", offeredAt: expect.any(String), decidedAt: expect.any(String) }],
    });
  });

  test("a blocked claim reads as pending", async () => {
    await fileUnder("elsewhere", randomUUID());
    sql("UPDATE user_storage SET user_id = ?", KEY);
    const chef = await signIn(CHEF);
    expect((await decide({ action: "approve", legacyKey: KEY, subject: "s1" })).body.reason).toBe("blocked");
    openBrowser(chef);
    const { body, text } = await ownState();
    expect([body.state, body.claims[0].state]).toEqual(["pending", "pending"]);
    expect(text).not.toContain("c1");
  });

  test("needs a session, and a store that fails is an error answer", async () => {
    resetCookieJar();
    expect((await ownState()).status).toBe(401);
    await signIn(CHEF);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const read = spyOn(await store(), "readOwnerClaims").mockRejectedValue(new Error("disk words"));
    try {
      expect((await ownState()).status).toBe(500);
    } finally {
      read.mockRestore();
      error.mockRestore();
    }
  });
});

describe("control 1.14: a moved user's later sign-ins", () => {
  test("a moved user reads the same rows at every later sign-in", async () => {
    const secret = randomUUID();
    await fileUnder("s1", secret);
    await signIn({ sub: "s1" });
    expect(await callback({ sub: "s1" })).not.toContain("error=");
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });
});
