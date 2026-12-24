/**
 * GET /api/admin/settings: every setting of the server, for Admin, Settings.
 *
 * Only getSession is replaced, spread over the real @/lib/auth (pattern: tests/api/admin/governance.test.ts). The case
 * over the whole list puts a random marker into every secret and into the password and the query of an address under every
 * other name, and holds that no answer, audit line or log line carries one.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as realAuth from "@/lib/auth";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer } from "@/lib/audit";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { FakeSettingsStore } from "../../helpers/fake-settings-store";
import { settingsRecord } from "../../helpers/settings-record";

const ADMIN: realAuth.UserPayload = { role: "admin", username: "admin" };
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => ADMIN);

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const session = await mockGetSession();
    return session ? { kind: "authenticated", session } : { kind: "anonymous" };
  }),
}));

const { GET } = await import("@/app/api/admin/settings/route");

const ROUTE = "GET /api/admin/settings";
const savedEnv = { ...process.env };

/** Every line the process writes while a case runs. */
let written: string[] = [];
let sinks: { mockRestore(): void }[] = [];

function request(): Request {
  return new Request("http://localhost:3000/api/admin/settings");
}

async function answered(response: Response): Promise<SettingsAnswer> {
  expect(response.status).toBe(200);
  return (await response.json()) as SettingsAnswer;
}

function auditLines(): Record<string, unknown>[] {
  return written
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => "event" in line);
}

beforeEach(() => {
  for (const { name } of SETTINGS) delete process.env[name];
  clearRateLimitState();
  getServerAuditBuffer().clear();
  mockGetSession.mockImplementation(async () => ADMIN);
  written = [];
  sinks = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    spyOn(console, method).mockImplementation((...line: unknown[]) => {
      written.push(line.map(String).join(" "));
    }),
  );
});

afterEach(() => {
  for (const sink of sinks) sink.mockRestore();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  resetStorageEncryptionKey();
  forgetServerCatalog();
  installStoredSettings(null);
});

describe("GET /api/admin/settings: access", () => {
  test("answers 401 without a session", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required", code: "AUTH_REQUIRED" });
    expect(auditLines()).toEqual([
      expect.objectContaining({ event: "permission_denied", reason: "no_session", route: ROUTE }),
    ]);
  });

  test("answers 403 to a user and writes the refusal to the audit log", async () => {
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Unauthorized. Admin access required.", code: "ADMIN_REQUIRED" });
    expect(auditLines()).toEqual([
      expect.objectContaining({
        event: "permission_denied",
        reason: "insufficient_role",
        actor: "user",
        route: ROUTE,
      }),
    ]);
  });

  test("answers 120 requests in a window, whatever the rate limits of the environment say", async () => {
    for (const { name, group } of SETTINGS) if (group === "rate-limits") process.env[name] = "1";
    for (let count = 1; count <= 120; count++) expect((await GET(request())).status, `request ${count}`).toBe(200);
    const refused = await GET(request());
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).not.toBeNull();
  });
});

describe("GET /api/admin/settings: the answer", () => {
  test.each([
    ["local storage", { STORAGE_PROVIDER: "local" }],
    ["storage on the server", { STORAGE_PROVIDER: "sqlite" }],
    ["governance", { GOVERNANCE_SOURCE: "postgres", STORAGE_PROVIDER: "postgres" }],
  ])("lists every setting under %s and is never cached", async (_mode, environment) => {
    Object.assign(process.env, environment);
    // What the boot does on a server that stores settings; under governance and with local storage nobody asks it.
    installStoredSettings(createStoredSettings({ open: async () => new FakeSettingsStore() }));
    const response = await GET(request());
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { settings } = await answered(response);
    const shown = new Map(settings.map((setting) => [setting.name, setting.value]));
    expect(SETTINGS.filter(({ name }) => !shown.has(name))).toEqual([]);
    for (const [name, value] of Object.entries(environment)) expect(shown.get(name)).toBe(value);
  });

  test("answers the versions of the store, and 200 without them from one that does not answer", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();
    const store = new FakeSettingsStore();
    store.rows = [settingsRecord(1), settingsRecord(2)];
    installStoredSettings(createStoredSettings({ open: async () => store }));
    const { history } = await answered(await GET(request()));
    expect(history?.map(({ version, by }) => [version, by])).toEqual([
      [2, "ada@example.com"],
      [1, "ada@example.com"],
    ]);
    store.failWith(new Error("connection refused"));
    expect((await answered(await GET(request()))).history).toBeNull();
  });

  test("no answer, audit line or log line holds a secret, or the password or key inside an address", async () => {
    installServerCatalog(servingCommittedPackages("provider-bigquery"));
    const names = (await answered(await GET(request()))).settings.map(({ name }) => name);
    const markers = new Map(names.map((name) => [name, randomUUID()]));
    const secrets = new Set<string>(SETTINGS.filter((setting) => setting.class === "secret").map(({ name }) => name));
    for (const [name, marker] of markers) {
      process.env[name] = secrets.has(name) ? marker : `https://user:${marker}@host.example.com/path?key=${marker}`;
    }
    // The rate limiter reads this switch for each request and logs a value it does not know, whatever the route.
    process.env.TRUST_PROXY_HEADERS = "true";
    // Fixed when Studio is built: the browser's scripts hold these two, so they are shown, and as the build wrote them.
    process.env.NEXT_PUBLIC_BASE_PATH = "/tools";
    process.env.NEXT_PUBLIC_BUILT_MONACO_VS_PATH = "/assets/vs";

    const response = await GET(request());
    const text = await response.clone().text();
    const { settings } = await answered(response);
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    const refusal = await (await GET(request())).text();

    expect(settings.map(({ name }) => name)).toEqual(names);
    expect(settings.filter(({ isSet }) => !isSet).map(({ name }) => name)).toEqual([]);
    // The sign-in mode's reader answers a word of its own for a mode it does not know.
    expect(settings.filter(({ value }) => value !== null).map(({ name, value }) => [name, value])).toEqual([
      ["NEXT_PUBLIC_AUTH_PROVIDER", "invalid"],
      ["BASE_PATH", "/tools"],
      ["TRUST_PROXY_HEADERS", "true"],
      ["NEXT_PUBLIC_MONACO_VS_PATH", "/assets/vs"],
    ]);
    const everything = [text, refusal, ...written, JSON.stringify(getServerAuditBuffer().getAll())].join("\n");
    expect(everything).toContain("insufficient_role");
    expect([...markers].filter(([, marker]) => everything.includes(marker)).map(([name]) => name)).toEqual([]);
  });
});
