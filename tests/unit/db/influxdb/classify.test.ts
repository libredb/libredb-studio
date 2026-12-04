/**
 * InfluxDB's agent classification: describe "POST /api/agent/classify" > "an InfluxDB (InfluxQL) connection is
 * classified in its own family's terms", moved out of the shared test tests/api/agent/classify.test.ts with its title,
 * describe path, inputs and assertions kept. The harness is the least of that file's that loads and that the case
 * reads, copied as it writes it: `mockGetSession`, `mockClassify`, `mockResolveConnection`, `installMocks` (its three
 * `mock.module` calls over the real modules), `classifyRequest` and the file's `beforeEach` and `afterEach`. The rule
 * over every engine stays in that file: "classifies in the statement language the connection's engine record grants"
 * and the LibreDB and Neo4j titles; this case pins the InfluxQL statement language influxdb's record grants and its
 * open workflows. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case
 * table.
 */

import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { configureAgentModel, restoreAgentModel } from "../../../helpers/agent-model-env";
import { createMockRequest } from "../../../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import * as realClassifier from "@/lib/agent/workflow-classifier";
import * as realSeed from "@/lib/seed/resolve-connection";
import { legacyAgentEngine } from "../../../helpers/legacy-agent-engine";
import { servedResolveOver } from "../../../helpers/served-resolve";
import { openWorkflows } from "../../../helpers/bundled-agent-registry";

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
  test("an InfluxDB (InfluxQL) connection is classified in its own family's terms", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:metrics", name: "Metrics", type: "influxdb" });

    const res = await POST(
      classifyRequest({ objective: "which room ran hottest", connectionId: "seed:metrics", mode: "agent" }),
    );

    expect(res.status).toBe(200);
    expect(mockClassify).toHaveBeenCalledWith("which room ran hottest", {
      statementLanguage: "influxql",
      workflows: openWorkflows("agent", legacyAgentEngine("influxdb")),
    });
  });
});
