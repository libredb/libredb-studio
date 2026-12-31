/**
 * What `POST /api/agent/runs` answers after an administrator saved another value of the agent's settings on Admin,
 * Settings: the next question follows it in the same process.
 *
 * Both routes are the real ones, over the real service and a real SQLite store in a folder of the test. Replaced: the
 * session read, the ledger world's resolution, the model's admission and the drive, which would call a model.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as realGate from "@/lib/agent/capability-gate";
import * as realRunStore from "@/lib/agent/run-store";
import * as realRuntime from "@/lib/agent/runtime";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { forgetStorageLocation } from "@/lib/data-dir";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import type { SettingsAnswer } from "@/lib/settings/answer";
import { SETTINGS } from "@/lib/settings/definitions";
import { createStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import type { SealedStorageProvider } from "@/lib/storage/types";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";

let world = localWorldAt(ledgerFolder("agent-settings-saved-"));
let session: realAuth.UserPayload;
const driven: string[] = [];

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => session,
  readSession: async () => ({ kind: "authenticated", session }),
}));
mock.module("@/lib/agent/capability-gate", () => ({
  ...realGate,
  admitAgentModel: async () => ({ kind: "allowed", protocol: "native" }),
}));
mock.module("@/lib/agent/runtime", () => ({
  ...realRuntime,
  driveAgentRun: async (runId: string) => {
    driven.push(runId);
  },
}));

const settings = await import("@/app/api/admin/settings/route");
const runs = await import("@/app/api/agent/runs/route");

const environment = { ...process.env };
let folder: string;
let version: number;
let logged: { mockRestore(): void };

beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(async () => {
  forgetServerCatalog();
  expect(await releaseLedgerFolders()).toEqual([]);
});

beforeEach(async () => {
  for (const { name } of SETTINGS) delete process.env[name];
  configureAgentModel();
  folder = mkdtempSync(join(tmpdir(), "libredb-agent-settings-saved-"));
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = join(folder, "store.db");
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  forgetStorageLocation();
  resetStorageEncryptionKey();
  clearRateLimitState();
  world = localWorldAt(ledgerFolder("agent-settings-saved-"));
  driven.length = 0;
  version = 0;
  logged = spyOn(console, "log").mockImplementation(() => {});
  const store = (await getStorageProvider()) as SealedStorageProvider;
  await store.setCollection("ada", "connections", [
    { id: "c1", name: "Mine", type: "postgres", host: "db.test", database: "sales", createdAt: new Date() },
  ]);
  installStoredSettings(createStoredSettings({ open: async () => store }));
});

afterEach(async () => {
  logged.mockRestore();
  installStoredSettings(null);
  await closeStorageProvider();
  restoreAgentModel();
  process.env = { ...environment };
  forgetStorageLocation();
  resetStorageEncryptionKey();
  rmSync(folder, { recursive: true, force: true });
});

/** An administrator saves `set` on Admin, Settings. */
async function save(set: Record<string, string>): Promise<void> {
  session = { username: "root", role: "admin" };
  const body = { baseVersion: version, set };
  const response = await settings.POST(createMockRequest("/api/admin/settings", { method: "POST", body }));
  const answer = (await response.json()) as SettingsAnswer;
  expect(response.status, JSON.stringify(answer)).toBe(200);
  version = answer.record.version;
}

/** Ada asks a question on a connection of her own. */
async function ask(): Promise<{ status: number; code?: string }> {
  session = { username: "ada", role: "user" };
  const body = { permission: "read-data", objective: "How many?", connectionId: "own:c1" };
  const response = await runs.POST(createMockRequest("/api/agent/runs", { method: "POST", body }));
  const { code } = (await response.json()) as { code?: string };
  return { status: response.status, code };
}

test("a question is refused once the agent is switched off, and taken once it is on again", async () => {
  await save({ LIBREDB_AI_ON_USER_CONNECTIONS: "true" });
  expect(await ask()).toEqual({ status: 202, code: undefined });
  await save({ LIBREDB_AGENT_ENABLED: "false" });
  expect(await ask()).toEqual({ status: 404, code: "AGENT_OFF" });
  await save({ LIBREDB_AGENT_ENABLED: "true" });
  expect(await ask()).toEqual({ status: 202, code: undefined });
  expect(driven).toHaveLength(2);
});

test("a question on a person's own connection follows the switch for those connections", async () => {
  expect(await ask()).toEqual({ status: 403, code: "OWN_CONNECTIONS_UNAVAILABLE" });
  await save({ LIBREDB_AI_ON_USER_CONNECTIONS: "true" });
  expect(await ask()).toEqual({ status: 202, code: undefined });
  await save({ LIBREDB_AI_ON_USER_CONNECTIONS: "false" });
  expect(await ask()).toEqual({ status: 403, code: "OWN_CONNECTIONS_UNAVAILABLE" });
  expect(driven).toHaveLength(1);
});
