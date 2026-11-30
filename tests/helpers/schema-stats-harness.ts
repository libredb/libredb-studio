/**
 * The harness the statistics read's tests drive `readSchemaStatistics` with: a provider double whose two methods record
 * every statement they are sent and answer it, and the agent tool context a run hands the read, for
 * tests/unit/lib/agent/schema-stats.test.ts and an engine's own suite.
 *
 * The harness is the spy pair the snapshot suite uses, so a statement that skipped the audited catalog path would show
 * up as a call the suite did not expect.
 */
import { mock } from "bun:test";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { AgentRunMode } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { LEGACY_RUN_SESSIONS } from "./agent-engine-sessions";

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
  /** Every statement sent, through either provider method, in order. */
  readonly statements: () => string[];
  /** The method each statement went through: `queryReadOnly` under the read-only profile, `query` under operations. */
  readonly methods: () => string[];
  /** Every profile the read acquired, in order. */
  readonly profiles: () => string[];
  /** Every argument list the plain `query` was called with, in order. */
  readonly queryArguments: () => unknown[][];
  /** How many times the provider's `prepareQuery` was called. */
  readonly prepared: () => number;
}

/** A harness on a connection of `type` whose provider answers every statement with `answer`. */
export function harness(
  type: DatabaseType,
  answer: (sql: string) => Promise<QueryResult>,
  mode: AgentRunMode = "planning",
  statementLanguage?: AgentToolContext["statementLanguage"],
): Harness {
  const sent: { readonly method: string; readonly sql: string }[] = [];
  const queryArguments: unknown[][] = [];
  let prepared = 0;
  const provider = {
    queryReadOnly: async (sql: string) => {
      sent.push({ method: "queryReadOnly", sql });
      return answer(sql);
    },
    query: async (...args: unknown[]) => {
      const sql = args[0] as string;
      queryArguments.push(args);
      sent.push({ method: "query", sql });
      return answer(sql);
    },
    prepareQuery: () => {
      prepared += 1;
      throw new Error("the statistics read never prepares its composed statement");
    },
  } as unknown as DatabaseProvider;
  const acquireProvider = mock(async (_connection: EngineConnection, _profile: string) => provider);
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
      sessions: LEGACY_RUN_SESSIONS,
      acquireProvider,
      clock: frozenClock,
    },
    artifacts,
    statements: () => sent.map((call) => call.sql),
    methods: () => sent.map((call) => call.method),
    profiles: () => acquireProvider.mock.calls.map((call) => String(call[1])),
    queryArguments: () => queryArguments,
    prepared: () => prepared,
  };
}

const SQLITE_STATISTICS = [
  { table_name: "orders", index_name: "orders_customer_idx", stat: "1000 4" },
  // ANALYZE writes no `sqlite_stat1` row for a table with no index, and the LEFT
  // JOIN in the composed read is what keeps the table listed at all.
  { table_name: "notes", index_name: null, stat: null },
];

/**
 * What a SQLite-dialect server answers the availability probe and the composed statistics read: the probe finds
 * `sqlite_stat1` only `withStatisticsTable`.
 */
export function answerSqlite(withStatisticsTable: boolean): (sql: string) => Promise<QueryResult> {
  return async (sql: string) => {
    if (sql.includes("name = 'sqlite_stat1'")) {
      return result(withStatisticsTable ? [{ name: "sqlite_stat1" }] : []);
    }
    return result(SQLITE_STATISTICS);
  };
}
