/**
 * `POST /api/agent/runs` with a key the model's server refuses: the real route, admission, probe, drive and ledger,
 * against a server that answers as Google does (tests/fixtures/llm/refused-key.ts).
 *
 * Replaced: the session, the ledger world's resolution and the connection a request names, whose engine is a planted
 * provider package. The drive is Studio's own, only kept so that a case can wait for its end.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TreeRequest } from "@libredb/provider-sdk/calls";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realRunStore from "@/lib/agent/run-store";
import type { AgentRunRecord } from "@/lib/agent/types";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { clearProviderCache } from "@/lib/db/factory";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import * as realSeed from "@/lib/seed/resolve-connection";
import { GOOGLE_KEY_REFUSED, GOOGLE_KEY_REFUSED_STATUS } from "../../fixtures/llm/refused-key";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { plantedSqlAgent } from "../../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { servedResolveOver } from "../../helpers/served-resolve";
import { SCHEMA_MODEL } from "../../helpers/server-level-package";

const ENGINE = "acmerefusedkey";
const PACKAGE: SessionPackage = {
  name: "acme-refused-key",
  engine: ENGINE,
  offered: ["objects.tree"],
  honours: ["readOnly"],
  edit: (engine) => {
    engine.objects = structuredClone(SCHEMA_MODEL) as never;
    engine.agent = plantedSqlAgent(null, "This engine keeps no per-column estimate.");
  },
};
const CONNECTION = { id: "seed:acme", name: "Acme", type: ENGINE, host: "acme.local", createdAt: new Date(0) };

const world = localWorldAt(ledgerFolder("agent-refused-key-"));
const session = { role: "admin", username: "ada" };
mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () => ({ kind: "authenticated", session }),
}));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: servedResolveOver(async () => CONNECTION as never),
}));

const realRuntime = { ...(await import("@/lib/agent/runtime")) };
let driven: Promise<unknown> | undefined;
mock.module("@/lib/agent/runtime", () => ({
  ...realRuntime,
  driveAgentRun: (runId: string) => {
    const drive = realRuntime.driveAgentRun(runId);
    driven = drive.catch((error: unknown) => error);
    return drive;
  },
}));

const { POST } = await import("@/app/api/agent/runs/route");
const { GET } = await import("@/app/api/agent/runs/[runId]/route");

const providers = scratchDirectory("studio-agent-refused-key-");
let asked = 0;
let answer: () => Response;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    // The window's reader asks with GET; only a request for an answer is counted.
    if (request.method === "POST") asked += 1;
    return answer();
  },
});

/** One schema holding one item. */
function tree(request: TreeRequest): unknown {
  const item = { path: ["main", "orders"], name: "orders", kind: "item" };
  const detail = { path: item.path, columns: [], indexes: [], foreignKeys: [] };
  switch (request.action) {
    case "containers":
      return { containers: [{ path: ["main"], name: "main", level: 0, isSessionDefault: true }] };
    case "count":
      return { counts: { item: { count: 1 } } };
    case "list":
      return { objects: [item] };
    case "describe":
      return { detail };
    case "describeMany":
      return { details: [detail] };
  }
}

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(providers, [PACKAGE], {
    [ENGINE]: {
      deniedFileAccessRefusal: null,
      statementLanguage: "sql",
      grammarSha256: declaredGrammarSha256(PACKAGE),
      agentExecution: true,
      readRootsRequired: false,
    },
  });
  setHooks(ENGINE, {
    open: async () => ({ handle: { id: randomUUID() } }),
    close: async () => undefined,
    tree: async (...args: unknown[]) => tree(args[1] as TreeRequest),
    // A question that only gets suggestions reads the statistics of the tables before its first turn.
    catalogStatistics: () => "SELECT name FROM acme_statistics",
    statisticsBuild: () => new Map(),
    execute: async () => ({
      results: [
        {
          columns: [{ name: "name" }],
          next: async () => ({ rows: [], done: true }),
          close: async () => undefined,
        },
      ],
      warnings: [],
      executionTimeMs: 1,
    }),
  });
});

const savedFlag = process.env[AGENT_ENABLED_ENV];
beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  process.env.LLM_API_KEY = randomUUID();
  process.env.LLM_API_URL = `http://127.0.0.1:${server.port}/v1beta`;
  clearRateLimitState();
  asked = 0;
  driven = undefined;
});
afterEach(() => {
  restoreAgentModel();
  if (savedFlag === undefined) delete process.env[AGENT_ENABLED_ENV];
  else process.env[AGENT_ENABLED_ENV] = savedFlag;
});
afterAll(async () => {
  await server.stop(true);
  await clearProviderCache();
  forgetHostCore();
  removeScratch(providers);
  expect(await releaseLedgerFolders()).toEqual([]);
});

/** Asks a question, waits for its drive to end, and answers how the run ended and what was logged. */
async function askedToTheEnd(permission: string) {
  const lines: string[] = [];
  const print = (...parts: unknown[]) => void lines.push(parts.map(String).join(" "));
  const spies = [spyOn(console, "warn").mockImplementation(print), spyOn(console, "error").mockImplementation(print)];
  try {
    const response = await POST(
      createMockRequest("/api/agent/runs", {
        method: "POST",
        body: { permission, objective: "which orders are late", connectionId: CONNECTION.id },
      }),
    );
    const body = await parseResponseJSON<{ runId: string; error?: string }>(response);
    expect(response.status, JSON.stringify(body)).toBe(202);
    await driven;
    const read = await GET(createMockRequest(`/api/agent/runs/${body.runId}`), {
      params: Promise.resolve({ runId: body.runId }),
    });
    const { record } = await parseResponseJSON<{ record: AgentRunRecord }>(read);
    return { finished: record.events.find((event) => event.kind === "run-finished"), log: lines.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("a question asked with a key the model's server refuses", () => {
  test.each([
    ["Google's 400", "read-data", GOOGLE_KEY_REFUSED, GOOGLE_KEY_REFUSED_STATUS, 2],
    ["Google's 400", "suggest-only", GOOGLE_KEY_REFUSED, GOOGLE_KEY_REFUSED_STATUS, 1],
    ["a 401", "read-data", { error: { ...GOOGLE_KEY_REFUSED.error, code: 401, details: [] } }, 401, 2],
  ])("%s, %s: the run says the key was refused", async (_, permission, body, status, requests) => {
    answer = () => Response.json(body, { status });

    const { finished, log } = await askedToTheEnd(permission);

    expect(finished).toMatchObject({
      status: "failed",
      reason: "model-unauthorized",
      modelError: { status, message: GOOGLE_KEY_REFUSED.error.message },
    });
    expect(asked).toBe(requests);
    expect(log).toContain("LLMAuthError");
    expect(log).not.toContain("Model refused an agent run");
    expect(log).not.toContain("model-unavailable");
  });
});
