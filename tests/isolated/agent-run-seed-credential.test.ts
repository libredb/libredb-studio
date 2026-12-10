/**
 * A run on a seed that declares an agent credential signs in as that credential, from the seed file to the provider.
 *
 * Driven end to end from what an operator writes: a seed file with `agentUser` and `agentPassword` as `${ENV}`
 * references, a run started through `POST /api/agent/runs`, the real drive, the real `resolveServedConnection` and the
 * real factory. PostgreSQL is served from its provider package (#3177), over an implementation whose open records the
 * user and password it was handed and stops there, before any socket (`stoppedOpenImpl`). The assertion reads what each
 * open was handed, never the connection the test wrote, so it fails if the schema, the projection or the resolution
 * drops a field.
 *
 * Isolated because it mocks the run ledger's world, the model and the investigation loop, which other suites import
 * for real. The loop is replaced by one that opens every session a package engine's run can take and stops there.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalWorld } from "@workflow/world-local";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { createMockRequest } from "../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realAuth from "@/lib/auth";
import * as realGate from "@/lib/agent/capability-gate";
import * as realRunStore from "@/lib/agent/run-store";
import type { AgentToolResources } from "@/lib/agent/investigation";
import type { AgentEngineSessions } from "@/lib/agent/tools";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { resetCache } from "@/lib/seed";
import { resetPlaintextWarnings } from "@/lib/seed/credential-resolver";
import { servingCommittedPackageOver, stoppedOpenImpl } from "../helpers/committed-package-catalog";

const dir = mkdtempSync(join(tmpdir(), "agent-run-seed-credential-"));
const world = createLocalWorld({ dataDir: join(dir, "ledger"), recoverActiveRuns: false });

/** The sessions a package engine's run opens, its statement session under agent-read-only and the rest under operations. */
const SESSIONS = [
  "readOnlyStatements",
  "metadataTree",
  "monitoring",
  "composedStatements",
] as const satisfies readonly (keyof AgentEngineSessions)[];

/** The user and password each open of PostgreSQL's package was handed, in order. */
let logins: unknown[][] = [];

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(
    await servingCommittedPackageOver(
      "provider-postgres",
      stoppedOpenImpl((ctx) => {
        logins.push([ctx.connection.user, ctx.connection.password]);
        return new Error("stopped after the open read its login");
      }),
    ),
  );
});
afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});

let acquired: Promise<readonly unknown[][]> = Promise.resolve([]);
let settleAcquired: (logins: readonly unknown[][]) => void = () => {};

/** Opens every session through the run's own openers, as the loop's tools would, and records each refusal. */
const mockRunInvestigation = mock(async (runId: string, options: { resources: AgentToolResources }) => {
  const outcomes: unknown[][] = [];
  for (const session of SESSIONS) {
    // oxlint-disable-next-line no-await-in-loop -- one session at a time, so the captured logins keep their order.
    const error = await options.resources.sessions[session]().then(
      () => null,
      (refusal: unknown) => refusal,
    );
    outcomes.push([session, (error as Error | null)?.message ?? null]);
  }
  settleAcquired(outcomes);
  return { runId, status: "succeeded", stopReason: "report-composed", turns: 1, text: "" };
});

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "ada" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "admin", username: "ada" } })),
}));
mock.module("@/lib/agent/capability-gate", () => ({
  ...realGate,
  admitAgentModel: mock(async () => ({ kind: "allowed", protocol: "native" })),
}));
mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/agent/model-adapter", () => ({
  createAgentModel: mock(async () => ({ provider: "gemini", modelId: "gemini-3-pro" })),
}));
mock.module("@/lib/agent/investigation", () => ({ runInvestigation: mockRunInvestigation }));

const { POST } = await import("@/app/api/agent/runs/route");

function seedFile(entry: Record<string, unknown>): void {
  const path = join(dir, "seed-connections.json");
  writeFileSync(
    path,
    JSON.stringify({ version: "1", connections: [{ name: entry.id, roles: ["admin"], managed: true, ...entry }] }),
  );
  process.env.SEED_CONFIG_PATH = path;
  resetCache();
}

async function startRun(connectionId: string): Promise<readonly unknown[][]> {
  acquired = new Promise((resolve) => {
    settleAcquired = resolve;
  });
  const response = await POST(
    createMockRequest("/api/agent/runs", {
      method: "POST",
      body: { mode: "agent", objective: "why is checkout slow", connectionId },
    }),
  );
  expect(response.status).toBe(202);
  return acquired;
}

beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  resetPlaintextWarnings();
  mockRunInvestigation.mockClear();
  logins = [];
});

afterEach(() => {
  restoreAgentModel();
  delete process.env.SEED_CONFIG_PATH;
  delete process.env.RUN_SEED_OWNER_PASSWORD;
  delete process.env.RUN_SEED_AGENT_USER;
  delete process.env.RUN_SEED_AGENT_PASSWORD;
  resetCache();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a run on a seed with an agent credential", () => {
  const seed = {
    type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    database: "sales",
    user: "owner",
    password: "${RUN_SEED_OWNER_PASSWORD}",
  };

  test("opens every session as the agent user, with its resolved password", async () => {
    process.env.RUN_SEED_OWNER_PASSWORD = "not-a-real-owner-password";
    process.env.RUN_SEED_AGENT_USER = "agent_reader";
    process.env.RUN_SEED_AGENT_PASSWORD = "not-a-real-agent-password";
    seedFile({
      ...seed,
      id: "sales",
      agentUser: "${RUN_SEED_AGENT_USER}",
      agentPassword: "${RUN_SEED_AGENT_PASSWORD}",
    });
    const outcomes = await startRun("seed:sales");

    expect(outcomes.map(([session]) => session)).toEqual([...SESSIONS]);
    expect(logins.length).toBeGreaterThan(0);
    expect(logins).toEqual(logins.map(() => ["agent_reader", "not-a-real-agent-password"]));
  });

  test("opens under the seed's own login when it declares none", async () => {
    process.env.RUN_SEED_OWNER_PASSWORD = "not-a-real-owner-password";
    seedFile({ ...seed, id: "sales-own" });
    await startRun("seed:sales-own");

    expect(logins[0]).toEqual(["owner", "not-a-real-owner-password"]);
  });
});
