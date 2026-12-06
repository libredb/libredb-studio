/**
 * Every agent and MCP statement gate reads Studio's review record of the engines statements run on at run time, and a
 * provider's own read-only statement path never opens an engine the record does not list. Every server gate, the start
 * of a run, the factory, the core read paths and the MCP statement tools, reads it as each engine record's
 * `agentExecution` grant (`servedEngineRecord` in src/lib/db/server-catalog.ts).
 *
 * The record is narrowed for this one process: the grant of the package stand-in of tests/helpers/fake-package-provider.ts,
 * LibreDB's package served with the fake package session, is false, because the fake connects without a network and
 * answers a read-only execute, so each gate is shown refusing an engine whose package takes the path. PostgreSQL, still
 * on the record, is the control in each test. The catalog serving both, with the narrowed engine's record changed, is
 * installed before any module under test is imported, so a module that derives a set from the records as it loads (the
 * MCP statement arms) derives it from the narrowed one. The catalog is forgotten when the file ends. Run in its own
 * process by `tests/run-tests.ts`, so the substitution reaches no other file.
 */
import { afterAll, describe, expect, mock, spyOn, test, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolContext } from "@/lib/agent/tools";
import type { McpStatementInput } from "@/lib/mcp/tools/run-statement";
import type { DatabaseProvider, ProviderCapabilities, ReadOnlyStatementBudget } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType, QueryResult } from "@/lib/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { LEGACY_RUN_SESSIONS } from "../helpers/agent-engine-sessions";
import { FakePackageProvider, fakePackageCatalogBeside, PACKAGE_STAND_IN } from "../helpers/fake-package-provider";

/** The engine whose review grant this file narrows: the package stand-in. */
const NARROWED = PACKAGE_STAND_IN.type;
/** The control, an engine still on the record: PostgreSQL, served from its provider package (#3177) beside the stand-in. */
const CONTROL = "postgres" as DatabaseType;

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// The server's gates read the narrowed engine's record, so the catalog with that record's grant changed is installed
// before any of them loads, and forgotten when the file ends.
const { craftedCatalog } = await import("../helpers/package-catalog");
const { servingCommittedPackages } = await import("../helpers/committed-package-catalog");
const { forgetServerCatalog, installServerCatalog, serverCatalogInstalled, servedEngineRecord } = await import(
  "@/lib/db/server-catalog"
);
installServerCatalog(
  craftedCatalog({ [NARROWED]: { agentExecution: false } }, {}, await fakePackageCatalogBeside("provider-postgres")),
);
afterAll(forgetServerCatalog);

const { workflowAvailability } = await import("../helpers/bundled-agent-registry");
const { servedAvailabilityTables } = await import("@/lib/agent/languages/server");
const { clearProviderCache, getOrCreateReadOnlyStatementSession } = await import("@/lib/db/factory");
const { ExecutionProfileError } = await import("@/lib/db/errors");
const { runReadOnlyReading } = await import("@/lib/db/operations/read-only-statement");
const { runReadOnlyExecute } = await import("@/lib/api/read-only-execute");
const { providerReadOnlyTarget } = await import("@/lib/api/session-target");
const { runReadQueryTool } = await import("@/lib/agent/tools");
const { AGENT_WORKFLOW_BUDGETS } = await import("@/lib/agent/execution-policy");
const { AgentRunDeadline } = await import("@/lib/agent/deadline");
const { AgentRepairLedger } = await import("@/lib/agent/repair-ledger");
const { ExecutionArtifactStore } = await import("@/lib/db/operations/artifacts");
const { ExecutionBudgetTracker } = await import("@/lib/db/operations/budgets");
const { createCanonicalOperationRegistry } = await import("@/lib/db/operations/descriptors");
const { createTargetScope } = await import("@/lib/db/operations/policy");
const { TABLE_LABELS } = await import("../fixtures/provider-labels");
const { mcpStatementSurface, mcpStatementArm, mcpStatementToolFor } = await import("@/lib/mcp/tools/statement-arms");
const { runStatement } = await import("@/lib/mcp/tools/run-statement");
const { McpConnectionContext } = await import("@/lib/mcp/context");
const { getServerAuditBuffer } = await import("@/lib/audit");
const { pinMcpTestEnvironment, resetMcpTestState, writeSeedFile } = await import("../helpers/mcp-fixtures");

pinMcpTestEnvironment();

const dir = mkdtempSync(join(tmpdir(), "libredb-statement-review-"));

afterAll(async () => {
  await resetMcpTestState();
  rmSync(dir, { recursive: true, force: true });
});

const notReviewed = (type: DatabaseType) =>
  `Provider type "${type}" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements`;

const budget: ReadOnlyStatementBudget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 10_000 };

function answer(): QueryResult {
  return { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 1 };
}

/** Settles `promise` as its value or its error, so a refusal is asserted after a plain await. */
function settled<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

/**
 * Asserts the refusal by its class, code and message only, so an answer that is not one prints as a short line. The
 * class is `StudioProfileRefusal`, the execution profile refusal Studio's own code writes.
 */
function expectNotReviewed(error: unknown, type: DatabaseType): void {
  const seen =
    error instanceof ExecutionProfileError
      ? [error.constructor.name, error.reasonCode, error.message]
      : `not refused: ${Object.prototype.toString.call(error)} ${error?.constructor?.name ?? ""}`;
  expect(seen).toEqual(["StudioProfileRefusal", "PROFILE_ENGINE_NOT_REVIEWED", notReviewed(type)]);
}

describe("an engine the review record does not list, though its provider implements queryReadOnly", () => {
  test("the record this process reads is the shipped one without the package stand-in's engine", async () => {
    // The stand-in's committed package row grants the narrowed engine, so the installed record's false grant is this
    // file's narrowing.
    expect(servingCommittedPackages(PACKAGE_STAND_IN.directory).engines.get(NARROWED)?.grants.agentExecution).toBe(
      true,
    );
    expect(serverCatalogInstalled()).toBe(true);
    expect(servedEngineRecord(NARROWED).grants.agentExecution).toBe(false);
    expect(servedEngineRecord(CONTROL).grants.agentExecution).toBe(true);
    expect(typeof FakePackageProvider.prototype.queryReadOnly).toBe("function");
  });

  test("a statement-sending agent run on the narrowed engine is refused at start as not reviewed, while plan mode, the operations workflow and an engine on the record still open", () => {
    // The stand-in's statement language is its package's, read from the served records' tables as the control's is.
    const tables = servedAvailabilityTables();
    expect(workflowAvailability("agent", "investigation", servedEngineRecord(NARROWED), tables)).toEqual({
      open: false,
      cause: "not-reviewed",
    });
    expect(workflowAvailability("planning", "investigation", servedEngineRecord(NARROWED), tables).open).toBe(true);
    expect(workflowAvailability("agent", "operations", servedEngineRecord(NARROWED), tables).open).toBe(true);
    expect(
      workflowAvailability("agent", "investigation", servedEngineRecord(CONTROL), servedAvailabilityTables()).open,
    ).toBe(true);
  });

  // The cases of a grounding whose composed catalog read is a statement left with PostgreSQL's legacy provider (#3177):
  // the stand-in, LibreDB, grounds through no composed catalog read, and no legacy engine left whose dialect composes one
  // is free to stand in.

  // The acquisitions of the agent profiles ran on a legacy provider (`acquireExecutionProfileProvider`) until LibreDB's
  // move into its provider package (#3182): a package engine's statements run on its read-only statement session,
  // whose open reads the same grant, so this case holds that open, and the agent-operations half, a legacy acquisition
  // only, left with it (backlog PP398).
  test("the agent-read-only and agent-handover acquisitions of a connection of the narrowed engine are refused by name though its provider implements queryReadOnly, and nothing is connected; agent-operations still opens it", async () => {
    const connection: DatabaseConnection = {
      id: "review-narrowed",
      name: "review narrowed",
      type: NARROWED,
      database: "shop",
      createdAt: new Date(0),
    };
    const admin = { allowExternalFileAccess: true };
    const opened = FakePackageProvider.opened.length;
    const queryReadOnly = spyOn(FakePackageProvider.prototype, "queryReadOnly");
    try {
      expectNotReviewed(
        await settled(getOrCreateReadOnlyStatementSession(connection, servedEngineRecord(NARROWED), admin)),
        NARROWED,
      );
      expect(FakePackageProvider.opened.length).toBe(opened);
      expect(queryReadOnly).not.toHaveBeenCalled();
    } finally {
      queryReadOnly.mockRestore();
      await clearProviderCache();
    }
  });

  test("a statement and a reading on the narrowed engine through the core read path are refused by name, and the provider is never called", async () => {
    const queryReadOnly = mock(async () => answer());
    const provider = { queryReadOnly } as unknown as DatabaseProvider;
    const read = mock(async () => answer());

    expectNotReviewed(
      await settled(
        runReadOnlyExecute(providerReadOnlyTarget(provider), {
          type: NARROWED,
          statement: "SELECT 1",
          budget,
          caller: new AbortController().signal,
          route: "/api/mcp",
        }),
      ),
      NARROWED,
    );
    expectNotReviewed(
      await settled(
        runReadOnlyReading({
          type: NARROWED,
          scrub: { type: NARROWED, forms: [] },
          statement: "catalog",
          budget,
          read,
          servedRows: (result) => result.rows,
          maxRows: budget.maxResultRows,
        }),
      ),
      NARROWED,
    );
    expect(queryReadOnly).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    // The control of a reviewed engine on the same legacy provider target left with PostgreSQL's and DuckDB's moves:
    // LibreDB, the one legacy engine left, is the narrowed one, and a package engine is never read on a legacy provider
    // target (backlog PP398).
  });

  test("the agent's statement tool refuses a statement on a connection of the narrowed engine whatever acquirer hands its provider over, and nothing reaches the provider", async () => {
    const queryReadOnly = mock(async () => answer());
    const acquireProvider = mock(async () => ({ queryReadOnly }) as unknown as DatabaseProvider);
    const capabilities: ProviderCapabilities = {
      queryLanguage: "sql",
      supportsExplain: true,
      explainFormat: "postgres-json",
      supportsExternalQueryLimiting: true,
      supportsInlineRowEdit: true,
      supportsMaintenance: false,
      maintenanceOperations: [],
      supportsConnectionString: false,
      defaultPort: null,
      schemaRefreshPattern: "manual",
    };
    const context: AgentToolContext = {
      runId: "run-review",
      modelId: "unmeasured-model-for-tests",
      mode: "agent",
      workflowType: "investigation",
      actor: { sessionId: "session-review", role: "user" },
      connection: { id: "conn-review", name: "Shop", type: NARROWED, createdAt: new Date(0) },
      capabilities,
      labels: TABLE_LABELS,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope("conn-review"),
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxTotalRunMs, () => 1_000),
      repairs: new AgentRepairLedger(),
      // The narrowed engine is a package engine, whose statements run on its read-only statement session: the factory's
      // real open of it, which reads the review grant before anything is opened, so a session it opened is a defect.
      sessions: {
        ...LEGACY_RUN_SESSIONS,
        readOnlyStatements: () =>
          getOrCreateReadOnlyStatementSession(
            { id: "conn-review", name: "Shop", type: NARROWED, database: "shop", createdAt: new Date(0) },
            servedEngineRecord(NARROWED),
            {},
          ).then(() => Promise.reject(new Error("the narrowed engine's read-only statement session opened"))),
      },
      acquireProvider,
      clock: () => 1_000,
    };

    expectNotReviewed(await settled(runReadQueryTool(context, { sql: "SELECT id FROM numbers" })), NARROWED);
    expect(queryReadOnly).not.toHaveBeenCalled();
  });

  test("no MCP statement tool serves the narrowed engine, and run_read_query refuses its seed before anything is acquired", async () => {
    for (const arm of Object.values(mcpStatementSurface().arms)) {
      if (arm !== null) expect(arm.types).not.toContain(NARROWED);
    }
    expect(mcpStatementToolFor(NARROWED)).toBeNull();
    expect(mcpStatementToolFor(CONTROL)).toBe("run_read_query");

    writeSeedFile(dir, [{ id: "shop", type: NARROWED, database: "shop" }]);
    getServerAuditBuffer().clear();
    const arm = mcpStatementArm("run_read_query");
    const acquire = spyOn(McpConnectionContext.prototype, "acquire");
    try {
      const result = await runStatement(
        arm,
        arm.inputSchema.parse({ connection_id: "seed:shop", sql: "SELECT 1" }) as McpStatementInput,
        {
          context: new McpConnectionContext({ username: "alice", role: "admin" }),
          signal: new AbortController().signal,
        },
      );
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        {
          type: "text",
          text: `run_read_query cannot run on this connection: this tool does not serve ${servedEngineRecord(NARROWED).displayName}; use inspect_schema there. It runs on ${arm.engines}.`,
        },
      ]);
      expect(acquire).not.toHaveBeenCalled();
      expect(
        getServerAuditBuffer()
          .getAll()
          .filter((event) => event.type === "mcp_operation"),
      ).toEqual([
        expect.objectContaining({
          action: "run_read_query",
          target: "mcp/decision",
          result: "failure",
          reason: "mcp_execution_failed",
          connectionName: "shop",
        }),
      ]);
    } finally {
      acquire.mockRestore();
    }
  });
});
