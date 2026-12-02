/**
 * RabbitMQ's own readings cases: its row of `REFUSED` and its context-without-an-engine case of the shared test
 * tests/unit/lib/agent/operations-readings.test.ts ("inspectOperationsTool on a run's recorded engine"), moved here
 * under their describe path, the row as a one-row `test.each`, so the printed titles are the same, with their inputs
 * and assertions kept, and `readingHarness` and the host core install copied. The rules over every engine stay held in
 * that file and beside it: a kind refused by name before a provider is acquired on Trino's and etcd's rows, a panel a
 * session's row does not offer by tests/unit/lib/provider-host/legacy-bridge.test.ts, and a member a provider does not
 * serve by tests/unit/lib/agent/tools.test.ts. RabbitMQ's switch ports or removes tests/unit/db/rabbitmq/ whole and
 * names each title here in its case table.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { type AgentToolContext, inspectOperationsTool } from "@/lib/agent/tools";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseType, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";
import { LEGACY_RUN_SESSIONS } from "../../../helpers/agent-engine-sessions";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const capabilities = { queryLanguage: "sql" } as unknown as ProviderCapabilities;

function readingHarness(engine: DatabaseType | undefined, type: DatabaseType) {
  const read = mock(async () => [] as unknown[]);
  const health = mock(async () => ({
    activeConnections: 1,
    databaseSize: "1 MB",
    cacheHitRatio: "N/A",
    slowQueries: [],
    activeSessions: [],
  }));
  const provider = {
    type,
    // The provider answers the object model the run's context states, which its session states and every read is held to.
    getCapabilities: () => capabilities,
    getActiveSessions: read,
    getSlowQueries: read,
    getTableStats: read,
    getIndexStats: read,
    getStorageStats: read,
    getHealth: health,
  } as unknown as DatabaseProvider;
  const acquireProvider = mock(async () => provider);
  const tracker = new ExecutionBudgetTracker();
  const repairs = new AgentRepairLedger();
  const context: AgentToolContext = {
    runId: "run-readings",
    modelId: "unmeasured-model-for-tests",
    mode: "agent",
    workflowType: "operations",
    ...(engine === undefined ? {} : { engine }),
    actor: { sessionId: "session-1", role: "user" },
    connection: { id: "conn-1", name: "Readings", type, createdAt: new Date(0) },
    capabilities,
    labels: TABLE_LABELS,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope("conn-1"),
    tracker,
    artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.operations.policy.budgets.maxTotalRunMs * 2, () => 1_000),
    repairs,
    sessions: LEGACY_RUN_SESSIONS,
    acquireProvider,
    clock: () => 1_000,
  };
  return { context, acquireProvider, tracker, repairs, read };
}

const REFUSED: readonly (readonly [DatabaseType, string, string])[] = [
  ["rabbitmq", "sessions", '"sessions" is not a reading the RabbitMQ connection offers agent mode; it offers health.'],
];

describe("inspectOperationsTool on a run's recorded engine", () => {
  test.each(REFUSED)(
    "inspectOperationsTool refuses a kind %s does not offer by name before it acquires a provider (%s)",
    async (engine, kind, detail) => {
      const h = readingHarness(engine, engine);
      const before = h.tracker.usage("run-readings");

      const outcome = await inspectOperationsTool(h.context, { kind });

      expect(outcome).toEqual({
        kind: "unavailable",
        reasonCode: "READING_NOT_OFFERED",
        detail,
        modelText: `This engine does not offer that reading to agent mode, so nothing was read and nothing was spent. Take one of the readings this tool offers here, named in the parentheses after this sentence, or report with what you have already read. (${detail})`,
      });
      expect(h.acquireProvider).not.toHaveBeenCalled();
      expect(h.tracker.usage("run-readings")).toEqual(before);
      expect(h.repairs.attemptsUsed).toBe(0);
    },
  );

  test("a context without an engine on rabbitmq asking for a kind whose panel rabbitmq's row does not offer is refused as KIND_UNSUPPORTED_BY_PROVIDER, its member never called", async () => {
    // A run recorded before the engine field is offered every kind, but its reading is read through the host core,
    // which refuses a panel the session's engine does not offer, so the provider's own member is never reached.
    const h = readingHarness(undefined, "rabbitmq");

    const outcome = await inspectOperationsTool(h.context, { kind: "sessions" });

    if (outcome.kind !== "refused") throw new Error("expected refused");
    expect(outcome.refusal).toMatchObject({ class: "reading-refused", reasonCode: "KIND_UNSUPPORTED_BY_PROVIDER" });
    expect(h.acquireProvider).toHaveBeenCalledTimes(1);
    expect(h.read).not.toHaveBeenCalled();
  });
});
