import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { DEFAULT_MASKING_CONFIG, type MaskingConfig } from "@/lib/data-masking";
import { resetBootMaskingPolicyFile, MASKING_POLICY_MAX_BYTES } from "@/lib/masking-policy-config";
import type { LegacyMaskingConfigRow, MaskingPolicyInitDecision, MaskingPolicyStore } from "@/lib/storage/types";

let mockSession: { username: string; role: "admin" | "user" } | null = {
  username: "admin@test.com",
  role: "admin",
};

mock.module("@/lib/auth", () => ({
  getSession: async () => mockSession,
  readSession: mock(async () =>
    mockSession ? { kind: "authenticated", session: mockSession } : { kind: "anonymous" },
  ),
}));

let storedPolicy: MaskingConfig | null = null;
let legacyRows: LegacyMaskingConfigRow[] = [];
let serverMode = true;
let throwOnStore = false;

const mockStore: MaskingPolicyStore = {
  getMaskingPolicy: mock(async () => {
    if (throwOnStore) throw new Error("store failure");
    return storedPolicy;
  }),
  setMaskingPolicy: mock(async (policy: MaskingConfig) => {
    if (throwOnStore) throw new Error("store write failure");
    storedPolicy = policy;
  }),
  initializeMaskingPolicy: mock(
    async (decide: (rows: readonly LegacyMaskingConfigRow[]) => MaskingPolicyInitDecision) => {
      if (throwOnStore) throw new Error("store init failure");
      if (storedPolicy !== null) return { outcome: "existing" as const, policy: storedPolicy };
      const decision = decide(legacyRows);
      storedPolicy = decision.policy;
      return { outcome: "initialized" as const, decision };
    },
  ),
};

mock.module("@/lib/storage/factory", () => ({
  getStorageProvider: async () => (serverMode ? mockStore : null),
  isServerStorageEnabled: () => serverMode,
}));

import { GET, PUT } from "@/app/api/masking-policy/route";
import { decideInitialMaskingPolicy, startMaskingPolicyInit } from "@/lib/masking-policy-service";

function makePutRequest(body: unknown, rawBody?: string) {
  return new NextRequest("http://localhost/api/masking-policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

describe("/api/masking-policy", () => {
  let tmpDir: string;
  const savedPolicyPath = process.env.MASKING_POLICY_PATH;

  beforeEach(() => {
    clearRateLimitState();
    mockSession = { username: "admin@test.com", role: "admin" };
    storedPolicy = null;
    legacyRows = [];
    serverMode = true;
    throwOnStore = false;
    delete process.env.MASKING_POLICY_PATH;
    resetBootMaskingPolicyFile();
    tmpDir = mkdtempSync(join(tmpdir(), "libredb-api-masking-"));
  });

  afterEach(() => {
    resetBootMaskingPolicyFile();
    if (savedPolicyPath === undefined) delete process.env.MASKING_POLICY_PATH;
    else process.env.MASKING_POLICY_PATH = savedPolicyPath;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("GET returns 401 when unauthenticated", async () => {
    mockSession = null;
    const res = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("GET allows any signed-in user (admin or non-admin) to read deployment policy in server mode", async () => {
    storedPolicy = { ...DEFAULT_MASKING_CONFIG, enabled: false };
    mockSession = { username: "user@test.com", role: "user" };

    const res = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = await res.json();
    expect(json).toEqual({
      policy: storedPolicy,
      writable: true,
      source: "server",
    });
  });

  test("GET in local mode returns read-only defaults or MASKING_POLICY_PATH (hiding filePath from non-admin)", async () => {
    serverMode = false;

    const defaultRes = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(defaultRes.status).toBe(200);
    expect(await defaultRes.json()).toMatchObject({
      writable: false,
      source: "default",
      policy: { enabled: true },
    });

    const file = join(tmpDir, "policy.yaml");
    writeFileSync(file, "enabled: false\n", "utf8");
    process.env.MASKING_POLICY_PATH = file;

    const adminRes = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(adminRes.status).toBe(200);
    expect(await adminRes.json()).toMatchObject({
      writable: false,
      source: "file",
      filePath: file,
      policy: { enabled: false },
    });

    mockSession = { username: "user@test.com", role: "user" };
    const userRes = await GET(new NextRequest("http://localhost/api/masking-policy"));
    const userJson = await userRes.json();
    expect(userJson.writable).toBe(false);
    expect(userJson.source).toBe("file");
    expect(userJson.filePath).toBeUndefined();
    expect(userJson.policy.enabled).toBe(false);
  });

  test("GET returns 500 when store fails or MASKING_POLICY_PATH is invalid", async () => {
    throwOnStore = true;
    const storeErr = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(storeErr.status).toBe(500);

    throwOnStore = false;
    serverMode = false;
    process.env.MASKING_POLICY_PATH = join(tmpDir, "missing.yaml");
    const fileErr = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(fileErr.status).toBe(500);
  });

  test("PUT returns 401 when unauthenticated", async () => {
    mockSession = null;
    const res = await PUT(makePutRequest({ policy: DEFAULT_MASKING_CONFIG }));
    expect(res.status).toBe(401);
  });

  test("PUT returns 403 for non-admin and leaves stored policy unchanged", async () => {
    storedPolicy = { ...DEFAULT_MASKING_CONFIG, enabled: true };
    mockSession = { username: "user@test.com", role: "user" };

    const res = await PUT(makePutRequest({ policy: { ...DEFAULT_MASKING_CONFIG, enabled: false } }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "ADMIN_REQUIRED" });
    expect(storedPolicy.enabled).toBe(true);
  });

  test("PUT allows admin to persist policy and non-admin immediately reads updated policy", async () => {
    const customPolicy: MaskingConfig = {
      ...DEFAULT_MASKING_CONFIG,
      enabled: false,
      roleSettings: {
        admin: { canToggle: true, canReveal: true },
        user: { canToggle: true, canReveal: true },
      },
    };

    const putRes = await PUT(makePutRequest({ policy: customPolicy }));
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toMatchObject({
      writable: true,
      source: "server",
      policy: { enabled: false, roleSettings: { user: { canToggle: true, canReveal: true } } },
    });

    mockSession = { username: "user@test.com", role: "user" };
    const getRes = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      policy: { enabled: false, roleSettings: { user: { canToggle: true, canReveal: true } } },
    });
  });

  test("PUT returns 409 in local mode, 400 on malformed/invalid policy, 413 on oversized body, and 500 on store error", async () => {
    const badJson = await PUT(makePutRequest(null, "{not json"));
    expect(badJson.status).toBe(400);

    const missingPolicy = await PUT(makePutRequest({}));
    expect(missingPolicy.status).toBe(400);

    const invalidPolicy = await PUT(makePutRequest({ policy: { enabled: "nope" } }));
    expect(invalidPolicy.status).toBe(400);

    const tooLarge = await PUT(makePutRequest(null, " ".repeat(MASKING_POLICY_MAX_BYTES + 10)));
    expect(tooLarge.status).toBe(413);

    serverMode = false;
    const readOnly = await PUT(makePutRequest({ policy: DEFAULT_MASKING_CONFIG }));
    expect(readOnly.status).toBe(409);

    serverMode = true;
    throwOnStore = true;
    const err = await PUT(makePutRequest({ policy: DEFAULT_MASKING_CONFIG }));
    expect(err.status).toBe(500);
  });

  test("first-boot migration adopts single admin row, falls back on multiple admin rows, and seeds file once", async () => {
    const currentPolicy = () => storedPolicy;
    // 1 admin row + 1 non-admin row -> adopts admin patterns/roleSettings, keeping enabled: true
    legacyRows = [
      {
        userId: "admin@test.com",
        data: JSON.stringify({
          enabled: false,
          roleSettings: {
            admin: { canToggle: true, canReveal: true },
            user: { canToggle: true, canReveal: false },
          },
        }),
        isAdmin: true,
      },
      { userId: "user@test.com", data: JSON.stringify({ enabled: true }), isAdmin: false },
    ];
    await startMaskingPolicyInit();
    expect(currentPolicy()?.enabled).toBe(true);
    expect(currentPolicy()?.roleSettings.user.canToggle).toBe(true);

    // Multiple admin rows -> starts from defaults without merging
    storedPolicy = null;
    legacyRows = [
      { userId: "admin1@test.com", data: JSON.stringify({ enabled: false }), isAdmin: true },
      { userId: "admin2@test.com", data: JSON.stringify({ enabled: false }), isAdmin: true },
    ];
    await startMaskingPolicyInit();
    expect(currentPolicy()?.enabled).toBe(true);

    // Fresh store with MASKING_POLICY_PATH -> seeds from file as initial value only
    storedPolicy = null;
    legacyRows = [];
    const file = join(tmpDir, "seed.yaml");
    writeFileSync(file, "enabled: false\n", "utf8");
    process.env.MASKING_POLICY_PATH = file;
    await startMaskingPolicyInit();
    expect(currentPolicy()?.enabled).toBe(false);

    // Fresh store with no legacy rows and no MASKING_POLICY_PATH -> initializes with defaults
    storedPolicy = null;
    legacyRows = [];
    delete process.env.MASKING_POLICY_PATH;
    await startMaskingPolicyInit();
    expect(currentPolicy()?.enabled).toBe(true);

    // Fresh store with invalid MASKING_POLICY_PATH in server mode -> GET returns 500
    storedPolicy = null;
    process.env.MASKING_POLICY_PATH = join(tmpDir, "missing-server.yaml");
    const badServerSeed = await GET(new NextRequest("http://localhost/api/masking-policy"));
    expect(badServerSeed.status).toBe(500);
    delete process.env.MASKING_POLICY_PATH;

    // Local mode and store failure do not throw in startMaskingPolicyInit
    serverMode = false;
    await expect(startMaskingPolicyInit()).resolves.toBeUndefined();
    serverMode = true;
    throwOnStore = true;
    await expect(startMaskingPolicyInit()).resolves.toBeUndefined();
  });

  test("decideInitialMaskingPolicy handles OIDC rows, corrupted rows, and keeps enabled: true on adoption", () => {
    const decision = decideInitialMaskingPolicy([
      {
        userId: "sub:oidc-admin",
        data: JSON.stringify({
          enabled: false,
          roleSettings: {
            admin: { canToggle: true, canReveal: true },
            user: { canToggle: true, canReveal: true },
          },
        }),
        isAdmin: null,
      },
      { userId: "broken", data: "{bad", isAdmin: true },
    ]);
    expect(decision.adoptedFrom).toBe("sub:oidc-admin");
    expect(decision.policy.enabled).toBe(true);
    expect(decision.policy.roleSettings.user.canReveal).toBe(true);
  });
});
