/**
 * GET and POST /api/mcp/token (#246): the MCP channel's status for the signed-in user, and a token
 * minted for that user's own role, answered once and stored nowhere. The session is a real signed
 * cookie read through a replaced next/headers, so getSession and verifyJWT run as they do in the app.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeJwt, SignJWT } from "jose";
import type { SeedEntry } from "../../helpers/mcp-fixtures";
import type { UserPayload } from "@/lib/auth";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { NOTHING_FOR_MCP, settingsChecks, useStoredSettings } from "../../helpers/stored-settings";

let cookieStore: Record<string, { value: string } | undefined> = {};
let requestHeaders = new Headers();
mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => cookieStore[name],
    set: (name: string, value: string) => {
      cookieStore[name] = { value };
    },
  }),
  headers: async () => requestHeaders,
}));

const { GET, POST } = await import("@/app/api/mcp/token/route");
const mcpRoute = await import("@/app/api/mcp/route");
const { getSession, renewSession, signJWT, verifyJWT } = await import("@/lib/auth");
const { getJwtSecret } = await import("@/lib/config/auth-env");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { logger } = await import("@/lib/logger");
const { verifyMcpToken } = await import("@/lib/mcp/token");
const { resetCache } = await import("@/lib/seed");
const fixtures = await import("../../helpers/mcp-fixtures");
const harness = await import("../../helpers/mcp-harness");
const { useMcpChannel, useStoredMcpChannel } = await import("../../helpers/mcp-token");
const bearerProvider = await import("../../helpers/oidc-bearer-provider");
const { resetBearerKeys } = await import("@/lib/oidc-bearer");
const { forgetServerCatalog } = await import("@/lib/db/server-catalog");
const { createHostCore } = await import("@/lib/provider-host/core/host-core");
const { forgetHostCore, installHostCore } = await import("@/lib/provider-host/instance");
const { plantMcpSqlSeeds } = await import("../../helpers/mcp-planted-sql-seed");
const { closeStorageProvider, getStorageProvider } = await import("@/lib/storage/factory");
const { forgetStorageLocation } = await import("@/lib/data-dir");
const { resetStorageEncryptionKey } = await import("@/lib/storage/encryption");
const { removeScratch, scratchDirectory } = await import("../../helpers/provider-artifacts");

const dir = mkdtempSync(join(tmpdir(), "libredb-mcp-token-route-"));
const NOT_ISSUED = "MCP tokens cannot be issued on this server";
const AUDIT_FAILED = "The token was not issued because its audit record could not be written.";
const SEED_UNREADABLE =
  "The seed connection file could not be read, so the connections an MCP token reaches are unknown; the server log names the cause";
const OWN_UNREADABLE =
  "The connections you keep in Studio's storage could not be read, so the connections an MCP token reaches are unknown; the server log names the cause";
let restoreChannel: () => void = () => {};

/** The cookie of a session signed in `secondsAgo` and issued then, with the claims login() writes. */
async function signIn(
  username: string,
  role: "admin" | "user",
  claims: Partial<UserPayload> = {},
  secondsAgo = 0,
): Promise<void> {
  const signedInAt = Math.floor(Date.now() / 1000) - secondsAgo;
  cookieStore = {
    "auth-token": { value: await signJWT({ username, role, signedInAt, ...claims }, 86_400, signedInAt) },
  };
}

const RECENT_SIGN_IN_REQUIRED =
  "Sign in again to create a token: a token can only be created within 10 minutes of signing in.";

const mintRequest = (headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/mcp/token", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
  });

/** The planted SQL engine (tests/helpers/mcp-planted-sql-seed.ts) every seed of this file is of. */
const providers = scratchDirectory("studio-mcp-token-planted-");
let sql = "";

/** A seed of the planted SQL engine named `id`, with `fields` beside it. */
const seed = (id: string, fields: Partial<SeedEntry> = {}): SeedEntry => ({
  id,
  type: sql,
  host: "db.example.test",
  ...fields,
});

beforeAll(async () => {
  fixtures.pinMcpTestEnvironment();
  installHostCore(createHostCore(), "test");
  sql = (await plantMcpSqlSeeds(providers)).sql.id;
});

beforeEach(() => {
  clearRateLimitState();
  cookieStore = {};
  requestHeaders = new Headers();
  restoreChannel = useMcpChannel();
  fixtures.writeSeedFile(dir, [
    seed("everyone", { roles: ["*"] }),
    seed("admins", { roles: ["admin"] }),
    seed("silent", { mcp: null }),
  ]);
});

afterEach(async () => {
  restoreChannel();
  delete process.env.RATE_LIMIT_QUERY_MAX;
  await fixtures.resetMcpTestState();
});

afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(providers);
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/mcp/token", () => {
  test("answers 401 without a session", async () => {
    expect((await GET()).status).toBe(401);
  });

  test("answers a ready channel and the opted-in connections the user's role reaches", async () => {
    await signIn("bob", "user");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      state: "ready",
      problems: [],
      url: harness.MCP_TEST_URL,
      tokenTtlDays: 30,
      visibleConnections: 1,
    });
  });

  test("has the stored settings checked after the session, before it reads the channel", async () => {
    const remove = useStoredSettings(NOTHING_FOR_MCP, () => {
      process.env.LIBREDB_MCP_ENABLED = "false";
    });
    try {
      expect((await GET()).status).toBe(401);
      expect(settingsChecks()).toBe(0);
      await signIn("bob", "user");
      expect((await (await GET()).json()).state).not.toBe("ready");
      expect(settingsChecks()).toBe(1);
    } finally {
      remove();
    }
  });

  test("counts the admin-only connection for an admin", async () => {
    await signIn("alice", "admin");
    expect((await (await GET()).json()).visibleConnections).toBe(2);
  });

  test("answers zero for a role no opted-in connection admits, which the screen explains", async () => {
    fixtures.writeSeedFile(dir, [seed("admins", { roles: ["admin"] }), seed("silent", { mcp: null })]);
    await signIn("bob", "user");
    expect((await (await GET()).json()).visibleConnections).toBe(0);
  });

  describe("with Agent, Plan and MCP on the caller's own stored connections (#3632)", () => {
    const KEYS = [
      "LIBREDB_AI_ON_USER_CONNECTIONS",
      "NEXT_PUBLIC_AUTH_PROVIDER",
      "STORAGE_PROVIDER",
      "STORAGE_SQLITE_PATH",
    ];
    const saved = new Map<string, string | undefined>();
    let storeDir = "";

    beforeEach(() => {
      for (const key of KEYS) saved.set(key, process.env[key]);
      storeDir = mkdtempSync(join(tmpdir(), "libredb-mcp-token-own-"));
      process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
      process.env.STORAGE_PROVIDER = "sqlite";
      process.env.STORAGE_SQLITE_PATH = join(storeDir, "store.db");
      forgetStorageLocation();
      resetStorageEncryptionKey();
    });

    afterEach(async () => {
      await closeStorageProvider();
      for (const key of KEYS) {
        const value = saved.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      forgetStorageLocation();
      resetStorageEncryptionKey();
      rmSync(storeDir, { recursive: true, force: true });
    });

    /** Bob's stored account, which a local session is read against, and his connections: one ticked, one not. */
    async function storeBobs(): Promise<void> {
      const store = (await getStorageProvider())!;
      const now = new Date().toISOString();
      await store.insertAccount({
        email: "bob",
        passwordHash: "not-a-hash",
        role: "user",
        totpSecret: null,
        totpPending: null,
        disabled: false,
        sessionVersion: 1,
        createdAt: now,
        updatedAt: now,
      });
      const record = (id: string, mcp?: true) => ({
        id,
        name: id,
        type: sql,
        host: "bob-db",
        createdAt: new Date(),
        mcp,
      });
      await store.setCollection("bob", "connections", [record("c1", true), record("c2")]);
    }

    test("the count includes the caller's own ticked connections", async () => {
      await storeBobs();
      await signIn("bob", "user", { sessionVersion: 1 });

      expect((await (await GET()).json()).visibleConnections).toBe(2);
    });

    test("the count reads the session's identity provider subject, which owns no local account's row", async () => {
      await storeBobs();
      await signIn("bob", "user", {
        sessionVersion: 1,
        idpSubject: "sub-bob",
        idpIssuer: "https://issuer.example.test",
      });

      expect((await (await GET()).json()).visibleConnections).toBe(1);
    });

    test("a store that cannot be read is named as the read that failed, never the seed file", async () => {
      await storeBobs();
      await signIn("bob", "user", { sessionVersion: 1 });
      const store = (await getStorageProvider())!;
      const read = spyOn(store, "readConnections").mockRejectedValue(new Error("the disk at /var/data is gone"));
      const errorLog = spyOn(logger, "error").mockImplementation(() => {});
      try {
        const body = await (await GET()).json();
        expect(body.visibleConnections).toBeNull();
        expect(body.problems).toContain(OWN_UNREADABLE);
        expect(body.problems).not.toContain(SEED_UNREADABLE);
        expect(JSON.stringify(body)).not.toContain("/var/data");
        expect(errorLog.mock.calls.map(([message]) => message)).toContain(
          "Could not read the caller's own stored connections for MCP",
        );
      } finally {
        read.mockRestore();
        errorLog.mockRestore();
      }
    });
  });

  test("names everything enabling it needs when it is off", async () => {
    restoreChannel();
    restoreChannel = useMcpChannel({ enabled: null, url: null, label: null });
    await signIn("alice", "admin");
    expect(await (await GET()).json()).toEqual({
      state: "off",
      problems: [
        "LIBREDB_MCP_ENABLED is off: set it to true, on or 1 to enable MCP",
        "LIBREDB_MCP_URL is not set: set it to the address clients use, such as https://studio.example.com/api/mcp",
        "LIBREDB_MCP_TOKEN_LABEL is not set: set it to any value, and change it to revoke every MCP token at once",
      ],
      url: null,
      tokenTtlDays: 30,
      visibleConnections: 2,
    });
  });

  test("answers null connections, with a problem, when the seed file cannot be read", async () => {
    const file = join(dir, "broken.json");
    writeFileSync(file, "{ not json");
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      await signIn("alice", "admin");
      const body = await (await GET()).json();
      expect(body.visibleConnections).toBeNull();
      expect(body.problems).toContain(SEED_UNREADABLE);
      expect(body.problems).not.toContain(OWN_UNREADABLE);
      expect(errorLog.mock.calls.map(([message]) => message)).toEqual(["Could not load managed connections for MCP"]);
    } finally {
      errorLog.mockRestore();
    }
  });

  test("is never metered", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "1";
    await signIn("alice", "admin");
    for (let i = 0; i < 3; i += 1) expect((await GET()).status).toBe(200);
    expect((await POST(mintRequest())).status).toBe(200);
  });
});

describe("a token signed with JWT_SECRET that is not a session", () => {
  test("the OIDC state cookie is refused by GET and POST, and reads nothing", async () => {
    cookieStore = {
      "auth-token": {
        value: await new SignJWT({ code_verifier: "verifier", state: "state", nonce: "nonce" })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(getJwtSecret()),
      },
    };
    const status = await GET();
    expect(status.status).toBe(401);
    expect(await status.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
    const mint = await POST(mintRequest());
    expect(mint.status).toBe(401);
    expect(await mint.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test.each([
    ["an empty user name", { username: "", role: "admin" }],
    ["a role that is neither admin nor user", { username: "bob", role: "owner" }],
  ])("a payload with %s is refused by both", async (_name, payload) => {
    cookieStore = {
      "auth-token": {
        value: await new SignJWT(payload)
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(getJwtSecret()),
      },
    };
    expect((await GET()).status).toBe(401);
    expect((await POST(mintRequest())).status).toBe(401);
  });
});

const MCP_NAMES = [
  "LIBREDB_MCP_ENABLED",
  "LIBREDB_MCP_URL",
  "LIBREDB_MCP_TOKEN_LABEL",
  "LIBREDB_MCP_TOKEN_TTL_DAYS",
] as const;

describe("with the MCP settings in the store", () => {
  test("GET answers a ready channel, and POST a token for the stored address", async () => {
    restoreChannel();
    restoreChannel = useStoredMcpChannel({ LIBREDB_MCP_TOKEN_TTL_DAYS: "7" });
    await signIn("bob", "user");
    const status = await GET();
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      state: "ready",
      problems: [],
      url: harness.MCP_TEST_URL,
      tokenTtlDays: 7,
    });
    const mint = await POST(mintRequest());
    expect(mint.status).toBe(200);
    const { token, url } = (await mint.json()) as { token: string; url: string };
    expect(url).toBe(harness.MCP_TEST_URL);
    expect(await verifyMcpToken(token)).toMatchObject({ sub: "bob", role: "user", aud: harness.MCP_TEST_URL });
  });

  test("GET says of a setting that could not be read that nobody has to fix it", async () => {
    restoreChannel();
    restoreChannel = useStoredMcpChannel("unread", {});
    await signIn("bob", "user");
    expect(await (await GET()).json()).toMatchObject({ state: "misconfigured", isUnread: true });
    restoreChannel();
    restoreChannel = useStoredMcpChannel("refused", {});
    expect(await (await GET()).json()).not.toHaveProperty("isUnread");
  });

  // The lifetime is asked only here: the address, the label and the switch are in the environment of the second case.
  test.each([
    ["everything in a record that is not in force", { url: null, label: null, enabled: null }, [...MCP_NAMES]],
    ["only the lifetime in a record that is not in force", {}, ["LIBREDB_MCP_TOKEN_TTL_DAYS" as const]],
  ])("with %s, GET names each setting and POST answers 409 and signs nothing", async (_name, environment, names) => {
    restoreChannel();
    restoreChannel = useStoredMcpChannel("refused", environment);
    await signIn("alice", "admin");
    const status = (await (await GET()).json()) as { state: string; problems: string[] };
    expect(status.state).not.toBe("ready");
    expect(status.problems).toEqual([unknownSettingSentence(names, "refused")]);
    const signs = spyOn(SignJWT.prototype, "sign");
    try {
      const mint = await POST(mintRequest());
      expect(mint.status).toBe(409);
      expect(await mint.json()).toEqual({ error: NOT_ISSUED, problems: status.problems });
      expect(signs).not.toHaveBeenCalled();
    } finally {
      signs.mockRestore();
    }
  });
});

describe("a URL that carries credentials", () => {
  test("is named by its rule in both answers, and no part of it is repeated", async () => {
    restoreChannel();
    // Built from parts with a password generated at run time, so the file holds no credential for a secret scanner to flag.
    const credentialed = new URL("https://studio.example/api/mcp");
    credentialed.username = "someone";
    credentialed.password = crypto.randomUUID();
    restoreChannel = useMcpChannel({ url: credentialed.href });
    await signIn("alice", "admin");
    for (const response of [await GET(), await POST(mintRequest())]) {
      const text = await response.text();
      expect(JSON.parse(text).problems).toContain("LIBREDB_MCP_URL must not carry a user name or password");
      for (const part of ["someone", credentialed.password, "studio.example"]) expect(text).not.toContain(part);
    }
  });
});

describe("control 1.11: POST /api/mcp/token", () => {
  test("answers guardRoute's 401 without a session", async () => {
    const response = await POST(mintRequest());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
  });

  test("mints for the session's user and role, once, with no-store, verifiable only under the MCP key", async () => {
    await signIn("bob", "user");
    const response = await POST(mintRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { token: string; expiresAt: string; url: string };
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "token", "url"]);
    expect(body.url).toBe(harness.MCP_TEST_URL);
    expect(await verifyMcpToken(body.token)).toMatchObject({ sub: "bob", role: "user" });
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect(await verifyJWT(body.token)).toBeNull();
    cookieStore = { "auth-token": { value: body.token } };
    expect(await getSession()).toBeNull();
    await signIn("bob", "user");
    expect(await (await GET()).text()).not.toContain(body.token);
  });

  test("an MCP bearer authenticates nothing here", async () => {
    await signIn("alice", "admin");
    const { token } = (await (await POST(mintRequest())).json()) as { token: string };
    cookieStore = {};
    expect((await POST(mintRequest({ authorization: `Bearer ${token}` }))).status).toBe(401);
  });

  // The native client that holds an access token never signed in to Studio, however new the token is
  // (src/lib/oidc-bearer.ts).
  test("a bearer access token cannot mint, and nothing is signed", async () => {
    const fetchSpy = bearerProvider.stubIdentityProvider();
    bearerProvider.useBearerEnv();
    resetBearerKeys();
    try {
      requestHeaders = new Headers({ authorization: `Bearer ${await bearerProvider.signBearer()}` });
      const response = await POST(mintRequest());

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: "A token can only be created from a browser session: sign in to Studio and create it there.",
      });
    } finally {
      bearerProvider.restoreBearerEnv();
      fetchSpy.mockRestore();
    }
  });

  test("a user-role token lists only what that role reaches, and an admin's the admin-only connection too", async () => {
    for (const [username, role, ids] of [
      ["bob", "user", ["seed:everyone"]],
      ["alice", "admin", ["seed:everyone", "seed:admins"]],
    ] as const) {
      await signIn(username, role);
      const { token } = (await (await POST(mintRequest())).json()) as { token: string };
      const session = await harness.connectClient(harness.routeServe(mcpRoute), { token });
      try {
        const result = await session.client.callTool({ name: "list_connections", arguments: {} });
        expect(
          (result.structuredContent as { connections: Array<{ id: string }> }).connections.map((entry) => entry.id),
        ).toEqual([...ids]);
      } finally {
        await session.close();
      }
    }
  });

  test("a session with claimRoles mints a token carrying claimRoles that reaches custom role connections", async () => {
    const origProvider = process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    const origPrefix = process.env.OIDC_ROLE_PREFIX;
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ROLE_PREFIX = "team-";
    try {
      fixtures.writeSeedFile(dir, [
        seed("everyone", { roles: ["*"], mcp: true }),
        seed("billing", { roles: ["team-billing"], mcp: true }),
        seed("analytics", { roles: ["team-analytics"], mcp: true }),
      ]);
      const identity = { idpSubject: "subject-carol", idpIssuer: "https://sso.example.com" };
      await signIn("carol", "user", { claimRoles: ["team-billing"], ...identity });
      const { token } = (await (await POST(mintRequest())).json()) as { token: string };
      expect(decodeJwt(token)).toMatchObject({ sub: "carol", ...identity });
      const session = await harness.connectClient(harness.routeServe(mcpRoute), { token });
      try {
        const result = await session.client.callTool({ name: "list_connections", arguments: {} });
        const ids = (result.structuredContent as { connections: Array<{ id: string }> }).connections.map((c) => c.id);
        expect(ids).toEqual(["seed:everyone", "seed:billing"]);
      } finally {
        await session.close();
      }
    } finally {
      if (origProvider !== undefined) process.env.NEXT_PUBLIC_AUTH_PROVIDER = origProvider;
      else delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
      if (origPrefix !== undefined) process.env.OIDC_ROLE_PREFIX = origPrefix;
      else delete process.env.OIDC_ROLE_PREFIX;
    }
  });

  test.each([
    ["off", { enabled: null }, "LIBREDB_MCP_ENABLED is off"],
    ["without a label", { label: null }, "LIBREDB_MCP_TOKEN_LABEL is not set"],
    ["without a URL", { url: null }, "LIBREDB_MCP_URL is not set"],
    [
      "with a URL that does not end in /api/mcp",
      { url: "https://mcp-host.test/api/mcp/" },
      "LIBREDB_MCP_URL must end in /api/mcp",
    ],
    ["with a lifetime of 0", { ttlDays: "0" }, "LIBREDB_MCP_TOKEN_TTL_DAYS must be a whole number"],
    ["with a lifetime of 366", { ttlDays: "366" }, "LIBREDB_MCP_TOKEN_TTL_DAYS must be a whole number"],
    ["with a lifetime of abc", { ttlDays: "abc" }, "LIBREDB_MCP_TOKEN_TTL_DAYS must be a whole number"],
  ] as const)(
    "answers 409 naming the problem when the channel is %s, and signs nothing",
    async (_name, overrides, problem) => {
      restoreChannel();
      restoreChannel = useMcpChannel(overrides);
      await signIn("alice", "admin");
      const signs = spyOn(SignJWT.prototype, "sign");
      try {
        const response = await POST(mintRequest());
        expect(response.status).toBe(409);
        const body = (await response.json()) as { error: string; problems: string[] };
        expect(body.error).toBe(NOT_ISSUED);
        expect(body.problems.some((text) => text.startsWith(problem))).toBe(true);
        expect(signs).not.toHaveBeenCalled();
      } finally {
        signs.mockRestore();
      }
    },
  );

  test("refuses a session signed in more than ten minutes ago and signs nothing, so a rotated label is not re-minted on an old session", async () => {
    await signIn("bob", "admin", {}, 601);
    const signs = spyOn(SignJWT.prototype, "sign");
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await POST(mintRequest());
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: RECENT_SIGN_IN_REQUIRED });
      expect(signs).not.toHaveBeenCalled();
      const lines = sink.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(lines.filter((line) => line.event === "mcp_operation")).toEqual([]);
    } finally {
      signs.mockRestore();
      sink.mockRestore();
    }
  });

  test("mints on a session signed in nine minutes ago", async () => {
    await signIn("bob", "admin", {}, 540);
    const response = await POST(mintRequest());
    expect(response.status).toBe(200);
    expect(await verifyMcpToken(((await response.json()) as { token: string }).token)).toMatchObject({ sub: "bob" });
  });

  test("refuses a session issued again two hours after its sign-in, which is no sign-in", async () => {
    await signIn("bob", "admin", {}, 7200);
    const session = await getSession();
    if (session === null) throw new Error("the session does not verify");
    await renewSession(session, "admin", 1);
    const response = await POST(mintRequest());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: RECENT_SIGN_IN_REQUIRED });
  });

  test("refuses a session that does not say when it was signed in", async () => {
    await signIn("bob", "admin", { signedInAt: undefined });
    const response = await POST(mintRequest());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: RECENT_SIGN_IN_REQUIRED });
  });

  test("spends one slot of the query budget", async () => {
    process.env.RATE_LIMIT_QUERY_MAX = "1";
    await signIn("alice", "admin");
    expect((await POST(mintRequest())).status).toBe(200);
    expect((await POST(mintRequest())).status).toBe(429);
  });

  test("writes one mint_token event for the session's user", async () => {
    await signIn("alice", "admin");
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      await POST(mintRequest());
      const lines = sink.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(lines.filter((line) => line.event === "mcp_operation")).toEqual([
        expect.objectContaining({ action: "mint_token", route: "mcp/token", actor: "alice", outcome: "success" }),
      ]);
    } finally {
      sink.mockRestore();
    }
  });

  test("answers 500 and signs nothing when that event cannot be written, so the record comes first", async () => {
    await signIn("alice", "admin");
    const signs = spyOn(SignJWT.prototype, "sign");
    const sink = spyOn(console, "log").mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    const errorLog = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const response = await POST(mintRequest());
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: AUDIT_FAILED });
      expect(signs).not.toHaveBeenCalled();
    } finally {
      signs.mockRestore();
      sink.mockRestore();
      errorLog.mockRestore();
    }
  });
});
