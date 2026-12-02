/**
 * Qdrant's connection classified by `POST /api/agent/classify`: Qdrant's case moved out of the shared test
 * tests/api/agent/classify.test.ts, with its title, describe path, inputs and assertions kept, and the file-local
 * mocks (the session, the workflow classifier and the seed resolution), `installMocks` and `classifyRequest` it reads
 * copied. The rule over every engine, that a connection is classified in the statement language its engine record
 * grants, stays in that file. Qdrant's switch removes tests/unit/db/qdrant/ whole and names this title in its case
 * table.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realClassifier from "@/lib/agent/workflow-classifier";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import * as realSeed from "@/lib/seed/resolve-connection";
import { configureAgentModel, restoreAgentModel } from "../../../helpers/agent-model-env";
import { openWorkflows } from "../../../helpers/bundled-agent-registry";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { createMockRequest } from "../../../helpers/mock-next";
import { servedResolveOver } from "../../../helpers/served-resolve";

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "ada" }),
);

const mockClassify = mock<typeof realClassifier.classifyAgentWorkflow>(async () => ({
  workflowType: "query-optimization",
  outcome: "classified",
}));

const mockResolveConnection = mock(async (body: { connectionId?: string }) => ({
  id: body.connectionId ?? "seed:sales",
  name: "Sales",
  type: "postgres",
}));

/**
 * Re-applied in `beforeEach` as well as at import time: `mock.module` replaces a
 * module process-wide, so the file currently running has to own the module whatever
 * order the runner loaded the agent suites in.
 */
function installMocks(): void {
  mock.module("@/lib/auth", () => ({
    ...realAuth,
    getSession: mockGetSession,
    readSession: mock(async () => {
      const s = await mockGetSession();
      return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
    }),
  }));
  mock.module("@/lib/agent/workflow-classifier", () => ({
    ...realClassifier,
    classifyAgentWorkflow: mockClassify,
  }));
  mock.module("@/lib/seed/resolve-connection", () => ({
    ...realSeed,
    resolveServedConnection: servedResolveOver(mockResolveConnection),
  }));
}

installMocks();

const { POST } = await import("@/app/api/agent/classify/route");

function classifyRequest(body: unknown): Request {
  return createMockRequest("/api/agent/classify", { method: "POST", body });
}

beforeEach(() => {
  installMocks();
  clearRateLimitState();
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  mockClassify.mockClear();
  mockResolveConnection.mockClear();
  mockClassify.mockImplementation(async () => ({ workflowType: "query-optimization", outcome: "classified" }));
});

afterEach(() => {
  restoreAgentModel();
});

describe("POST /api/agent/classify", () => {
  test("a Qdrant connection is classified in its own family's terms", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:points", name: "Points", type: "qdrant" });

    const res = await POST(
      classifyRequest({
        objective: "how many points each collection holds",
        connectionId: "seed:points",
        mode: "agent",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockClassify).toHaveBeenCalledWith("how many points each collection holds", {
      statementLanguage: "qdrantapi",
      workflows: openWorkflows("agent", legacyAgentEngine("qdrant")),
    });
  });
});
