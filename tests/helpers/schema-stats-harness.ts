/**
 * The harness the statistics read's tests drive `readSchemaStatistics` with: the agent tool context a run hands the
 * read, for tests/unit/lib/agent/schema-stats.test.ts and an engine's own suite. Its sessions refuse every open by name
 * (`REFUSED_RUN_SESSIONS`), so a read that sent a statement would fail the case.
 */
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { AgentRunMode } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { REFUSED_RUN_SESSIONS } from "./agent-engine-sessions";

const capabilities: ProviderCapabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  explainFormat: "postgres-json",
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: true,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: true,
  defaultPort: 5432,
  schemaRefreshPattern: "manual",
};

function connectionOf(type: DatabaseType): DatabaseConnection {
  return { id: "conn-1", name: "Orders", type, createdAt: new Date(0) };
}

/** A query result holding `rows`, its fields read from the first row. */
export function result(rows: readonly Record<string, unknown>[]): QueryResult {
  return {
    rows: rows as Record<string, unknown>[],
    fields: Object.keys(rows[0] ?? {}),
    rowCount: rows.length,
    executionTime: 3,
  };
}

/** The clock every harness's deadline and context read. */
export const frozenClock = () => 1_000;

export interface Harness {
  readonly context: AgentToolContext;
  readonly artifacts: ExecutionArtifactStore<QueryResult>;
}

/** A harness on a connection of `type`, whose sessions refuse every open. */
export function harness(
  type: DatabaseType,
  mode: AgentRunMode = "planning",
  statementLanguage?: AgentToolContext["statementLanguage"],
): Harness {
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });

  return {
    context: {
      runId: "run-1",
      modelId: "unmeasured-model-for-tests",
      mode,
      workflowType: "investigation",
      ...(statementLanguage === undefined ? {} : { statementLanguage }),
      actor: { sessionId: "session-1", role: "user" },
      connection: connectionOf(type),
      capabilities,
      labels: TABLE_LABELS,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope("conn-1"),
      tracker: new ExecutionBudgetTracker(),
      artifacts,
      deadline: new AgentRunDeadline(
        AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2,
        frozenClock,
      ),
      repairs: new AgentRepairLedger(),
      sessions: REFUSED_RUN_SESSIONS,
      clock: frozenClock,
    },
    artifacts,
  };
}
