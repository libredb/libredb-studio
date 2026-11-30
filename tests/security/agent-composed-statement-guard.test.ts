import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { getServerAuditBuffer } from "@/lib/audit";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { LEGACY_RUN_SESSIONS } from "../helpers/agent-engine-sessions";
import { withCatalog } from "../helpers/package-catalog";
import { type PlantedSqlOverlay, plantedOverlayRun, plantedSqlOverlay } from "../helpers/planted-sql-overlay";

/**
 * Control 3.4 and 3.5: a statement the server composes meets the statement guard on every profile it is sent under.
 *
 * The statistics read is the one statement the agent sends through `provider.query`, under the operations profile,
 * where no read-only transaction contains it. So the guard every other agent statement meets is the boundary there
 * too: a composition the guard refuses is never sent, nothing is acquired for it, and the refusal is audited as the
 * pipeline's input denial, with no statement text, exactly as the same statement is refused under the execution
 * profile.
 *
 * The composition is planted, since no shipped engine composes one the guard refuses
 * (`tests/unit/lib/agent/schema-stats.test.ts` holds that). A bundled engine's: `mock.module` replaces both statistics
 * compositions, the estimates and the availability probe, with the shipped statement followed by a second one, for a
 * bundled engine only. A provider package engine's (clause M-69): its own composer appends a second statement, or its
 * declared probe holds two (tests/helpers/planted-sql-overlay.ts), each carrying a marker generated at run time. This
 * file runs in a process of its own, so the replacement reaches no other suite.
 */

const PLANTED_TAIL = "; DELETE FROM orders";

/** Whether engine `id` is one of Studio's own, whose composition this file plants by replacing the composer. */
function bundled(id: string): boolean {
  return servedEngineRecord(id).source.package === null;
}

const realComposedSql = { ...(await import("@/lib/agent/composed-sql")) };
mock.module("@/lib/agent/composed-sql", () => ({
  ...realComposedSql,
  composeCatalogRead: (...args: Parameters<typeof realComposedSql.composeCatalogRead>) => {
    const sql = realComposedSql.composeCatalogRead(...args);
    return args[1].kind === "statistics" && bundled(args[0]) ? `${sql}${PLANTED_TAIL}` : sql;
  },
  composeStatisticsAvailabilityProbe: (
    ...args: Parameters<typeof realComposedSql.composeStatisticsAvailabilityProbe>
  ) => {
    const probe = realComposedSql.composeStatisticsAvailabilityProbe(...args);
    return probe === null || !bundled(args[0]) ? probe : `${probe}${PLANTED_TAIL}`;
  },
}));

const { readStatisticsForGrounding } = await import("@/lib/agent/tools");
const { packSchemaStatistics, readSchemaStatistics } = await import("@/lib/agent/schema-stats");
type AgentToolContext = Parameters<typeof readStatisticsForGrounding>[0];

const capabilities: ProviderCapabilities = {
  queryLanguage: "sql",
  supportsExplain: true,
  supportsExternalQueryLimiting: true,
  supportsInlineRowEdit: true,
  supportsMaintenance: false,
  maintenanceOperations: [],
  supportsConnectionString: true,
  defaultPort: 1433,
  schemaRefreshPattern: "manual",
};

const connection: DatabaseConnection = { id: "conn-1", name: "Orders", type: "mssql", createdAt: new Date(0) };

const frozenClock = () => 1_000;

interface Harness {
  readonly context: AgentToolContext;
  readonly acquireProvider: ReturnType<typeof mock>;
  readonly query: ReturnType<typeof mock>;
  readonly queryReadOnly: ReturnType<typeof mock>;
}

/** SQL Server grounds under the operations profile in plan mode and under the execution profile in agent mode. */
function harness(profile: "operations" | "execution", type: DatabaseConnection["type"] = "mssql"): Harness {
  const answer = async (): Promise<QueryResult> => ({ rows: [], fields: [], rowCount: 0, executionTime: 1 });
  const query = mock(answer);
  const queryReadOnly = mock(answer);
  const provider = { query, queryReadOnly } as unknown as DatabaseProvider;
  const acquireProvider = mock(async () => provider);
  return {
    context: {
      runId: "run-1",
      modelId: "unmeasured-model-for-tests",
      mode: profile === "operations" ? "planning" : "agent",
      workflowType: "investigation",
      ...(profile === "operations" ? {} : { statementLanguage: "sql" as const }),
      actor: { sessionId: "session-1", role: "user" },
      connection: { ...connection, type },
      capabilities,
      labels: TABLE_LABELS,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope("conn-1"),
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
      deadline: new AgentRunDeadline(
        AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs * 2,
        frozenClock,
      ),
      repairs: new AgentRepairLedger(),
      sessions: LEGACY_RUN_SESSIONS,
      acquireProvider,
      clock: frozenClock,
    },
    acquireProvider,
    query,
    queryReadOnly,
  };
}

// A provider package engine's statistics read is sent through the host core's console execute.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;
let logSpies: ReturnType<typeof spyOn<Console, "error">>[];

beforeEach(() => {
  getServerAuditBuffer().clear();
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
  logSpies = (["error", "warn", "info", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  );
});

afterEach(() => {
  consoleSpy.mockRestore();
  for (const spy of logSpies) spy.mockRestore();
});

/** Everything both audit destinations recorded, and every log line, as one string to scan. */
function auditedText(): string {
  const lines = [consoleSpy, ...logSpies]
    .flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => String(part)).join(" ")))
    .join("\n");
  return `${JSON.stringify(getServerAuditBuffer().getAll())}\n${lines}`;
}

/** A planted overlay engine whose declared probe holds a second statement carrying its marker. */
function twoStatementProbe(): PlantedSqlOverlay {
  const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
  const planted = plantedSqlOverlay({
    probe: `SELECT name FROM acme_statistics_present; DELETE FROM acme_statistics_present WHERE tag = '${marker}'`,
  });
  return { ...planted, marker };
}

describe("a composed statistics statement the statement guard refuses", () => {
  test("under the operations profile a composed statistics statement the guard refuses is never sent, and the reading is refused", async () => {
    const h = harness("operations");

    const outcome = await readStatisticsForGrounding(h.context, "estimates");

    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" },
    });
    expect(h.acquireProvider).not.toHaveBeenCalled();
    expect(h.query).not.toHaveBeenCalled();
    expect(h.queryReadOnly).not.toHaveBeenCalled();
    // Answered, not thrown, so the drive goes on to its next grounding step with the statistics marked unread.
    const statistics = await readSchemaStatistics(harness("operations").context);
    expect(statistics).toMatchObject({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
  });

  test("the refusal is audited as an input denial of db.schema.read, with no statement text", async () => {
    const h = harness("operations");

    await readStatisticsForGrounding(h.context, "estimates");

    expect(getServerAuditBuffer().getAll()).toEqual([
      expect.objectContaining({
        type: "agent_operation",
        action: "db.schema.read",
        target: "agent/operations/decision",
        user: "agent:user",
        result: "failure",
        reason: "agent_input_validation_failed",
      }),
    ]);
    expect(auditedText()).not.toContain("DELETE");
    expect(auditedText()).not.toContain("sys.partitions");
  });

  test("under the operations profile a statistics availability probe the guard refuses is never sent, and is audited with no statement text", async () => {
    const planted = twoStatementProbe();
    await withCatalog(planted.catalog, async () => {
      const run = plantedOverlayRun(planted);

      const outcome = await readStatisticsForGrounding(run.context, "availability");

      expect(outcome).toMatchObject({
        kind: "refused",
        refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" },
      });
      expect(run.opened.composedStatements).toBe(0);
      expect(run.requests).toEqual([]);
      expect(getServerAuditBuffer().getAll()).toEqual([
        expect.objectContaining({
          type: "agent_operation",
          action: "db.schema.read",
          target: "agent/operations/decision",
          result: "failure",
          reason: "agent_input_validation_failed",
        }),
      ]);
      expect(auditedText()).not.toContain("DELETE");
      expect(auditedText()).not.toContain(planted.marker);
      const statistics = await readSchemaStatistics(plantedOverlayRun(planted).context);
      expect(statistics).toMatchObject({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
    });
  });

  test("a package's composition the guard refuses is never sent, and is audited with no statement text", async () => {
    const marker = `m${crypto.randomUUID().replaceAll("-", "")}`;
    const appending = plantedSqlOverlay({
      functions: {
        catalogStatistics: () => `SELECT name FROM acme_statistics; DELETE FROM t WHERE tag = '${marker}'`,
      },
    });
    for (const planted of [{ ...appending, marker }, twoStatementProbe()]) {
      getServerAuditBuffer().clear();
      await withCatalog(planted.catalog, async () => {
        const run = plantedOverlayRun(planted);

        const statistics = await readSchemaStatistics(run.context);

        expect(statistics).toEqual({ kind: "unavailable", reasonCode: "STATISTICS_READ_REFUSED" });
        // Only a statement the guard admitted opened the session and was sent: the appending composer's probe, which is
        // one statement, and nothing of the two-statement probe's.
        expect(run.requests.map(({ statement }) => statement)).toEqual(
          planted.probe === null || planted.probe.includes(planted.marker) ? [] : [planted.probe],
        );
        expect(run.opened).toEqual({
          metadataTree: 0,
          monitoring: 0,
          readOnlyStatements: 0,
          composedStatements: run.requests.length,
        });
        expect(getServerAuditBuffer().getAll()).toContainEqual(
          expect.objectContaining({
            action: "db.schema.read",
            result: "failure",
            reason: "agent_input_validation_failed",
          }),
        );
        // Nowhere a bundled composition's text does not go: no audit event, no log line, no prompt.
        expect(auditedText()).not.toContain(planted.marker);
        expect(packSchemaStatistics({ objects: [] }, statistics)).not.toContain(planted.marker);
      });
    }
  });

  test("the same statement is refused the same way under the execution profile", async () => {
    const h = harness("execution");

    const outcome = await readStatisticsForGrounding(h.context, "estimates");

    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" },
    });
    expect(h.acquireProvider).not.toHaveBeenCalled();
    expect(h.queryReadOnly).not.toHaveBeenCalled();
    expect(getServerAuditBuffer().getAll()).toEqual([
      expect.objectContaining({
        type: "agent_operation",
        action: "sql.query.read",
        target: "agent/operations/decision",
        result: "failure",
        reason: "agent_input_validation_failed",
      }),
    ]);
    expect(auditedText()).not.toContain("DELETE");
  });
});
