import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { modelToolJsonSchema } from "@/lib/agent/model-tool-schema";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import {
  AGENT_TOOL_DEFINITIONS,
  type AgentToolContext,
  type AgentToolDefinition,
  agentReadingsOf,
  inspectOperationsTool,
  selectAgentTools,
} from "@/lib/agent/tools";
import type { AgentRunRecord } from "@/lib/agent/types";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { CURATED_OPERATION_KINDS, createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { DatabaseProvider, ProviderCapabilities } from "@/lib/db/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseType, QueryResult } from "@/lib/types";
import { TABLE_LABELS } from "../../../fixtures/provider-labels";
import { LEGACY_RUN_SESSIONS } from "../../../helpers/agent-engine-sessions";
import { PACKAGE_STAND_IN } from "../../../helpers/fake-package-provider";
import { craftedCatalog } from "../../../helpers/package-catalog";
import { publishedServerCatalog } from "../../../helpers/planted-client-catalog";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { withCatalogInPlaceOf } from "../../../helpers/committed-package-catalog";

/**
 * The curated readings agent mode is offered (FND-4 slice 3): `inspect_operations` offers each run exactly the kinds
 * Studio grants its recorded engine, as its record's grants review them, says nothing about every engine, and refuses
 * any other kind by name before it acquires a session, charges the budget or makes a repair entry. No module is mocked
 * here; the host core is installed, and the published catalog serves every engine, LibreDB's package among them.
 */

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// LibreDB is served by its provider package (#3182): every case reads the published catalog, and a case that crafts a
// catalog of its own installs it in the published catalog's place and the published one again after.
beforeAll(() => installServerCatalog(publishedServerCatalog()));
afterAll(forgetServerCatalog);

type OperationsRun = Pick<AgentRunRecord, "mode" | "workflowType" | "statementLanguage" | "engine">;

/** An agent-mode operations run on `engine`, opened in the language the manifest gives it. */
function operationsRun(engine: DatabaseType | undefined, statementLanguage?: AgentRunRecord["statementLanguage"]) {
  return {
    mode: "agent",
    workflowType: "operations",
    ...(statementLanguage === undefined ? {} : { statementLanguage }),
    ...(engine === undefined ? {} : { engine }),
  } satisfies OperationsRun;
}

function inspectOperationsOf(run: OperationsRun): AgentToolDefinition {
  const definition = selectAgentTools(run).find((tool) => tool.name === "inspect_operations");
  if (definition === undefined) throw new Error("no inspect_operations offered");
  return definition;
}

function kindEnumOf(definition: AgentToolDefinition): unknown {
  const schema = modelToolJsonSchema(definition.inputSchema) as {
    readonly properties: { readonly kind: { readonly enum: unknown } };
  };
  return schema.properties.kind.enum;
}

const OFFERED: readonly (readonly [DatabaseType, AgentRunRecord["statementLanguage"], readonly string[]])[] = [
  ["libredb", undefined, ["table-stats", "storage", "health"]],
];

describe("the inspect_operations definition a run is offered", () => {
  test.each(OFFERED)(
    "the inspect_operations definition on %s offers only its engine's readings",
    (engine, language, kinds) => {
      const definition = inspectOperationsOf(operationsRun(engine, language));

      expect(kindEnumOf(definition)).toEqual([...kinds]);
      expect(definition.operationId).toBe("db.operations.read");
      for (const kind of CURATED_OPERATION_KINDS) {
        expect(definition.description.includes(`${kind} (`), `${engine} ${kind}`).toBe(kinds.includes(kind));
      }
      const narrowsSchema = kinds.includes("table-stats") || kinds.includes("index-stats");
      expect(definition.description.includes("schema narrows"), engine).toBe(narrowsSchema);
    },
  );

  test("a run recorded before the engine field is offered the six kinds it was opened with", () => {
    const definition = inspectOperationsOf(operationsRun(undefined));

    expect(kindEnumOf(definition)).toEqual([...CURATED_OPERATION_KINDS]);
    expect(definition).toBe(AGENT_TOOL_DEFINITIONS.inspect_operations);
    expect(agentReadingsOf(undefined)).toEqual(CURATED_OPERATION_KINDS);
  });

  test("no inspect_operations description claims every engine", () => {
    // Every served engine whose record grants a reading: the published catalog's, since no legacy engine is left (#3182).
    const offering = [...servedEngines().values()]
      .filter((engine) => engine.grants.agentReadings.length > 0)
      .map((engine) => engine.id as DatabaseType);
    expect(offering.length).toBeGreaterThan(0);
    const descriptions = [
      AGENT_TOOL_DEFINITIONS.inspect_operations.description,
      ...offering.map((engine) => inspectOperationsOf(operationsRun(engine)).description),
    ];
    expect(descriptions.filter((description) => /every engine/i.test(description))).toEqual([]);
  });

  test("selectAgentTools hands one run the same frozen array on every call", async () => {
    const first = selectAgentTools(operationsRun("libredb"));
    const second = selectAgentTools({ ...operationsRun("libredb") });

    expect(second).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(inspectOperationsOf(operationsRun("libredb")))).toBe(true);
    // Two engines with one list are handed one set: the tools depend on the readings alone, never on the type id.
    // PostgreSQL's record, served from its provider package (#3177), offers other readings, then is crafted to offer
    // LibreDB's.
    const serving = publishedServerCatalog();
    await withCatalogInPlaceOf(publishedServerCatalog, serving, () => {
      expect(selectAgentTools(operationsRun("postgres"))).not.toBe(selectAgentTools(operationsRun("libredb")));
    });
    const readings = servedEngineRecord("libredb").grants.agentReadings;
    await withCatalogInPlaceOf(
      publishedServerCatalog,
      craftedCatalog({ postgres: { agentReadings: readings } }, {}, serving),
      () => {
        expect(selectAgentTools(operationsRun("postgres"))).toBe(selectAgentTools(operationsRun("libredb")));
      },
    );
  });

  test("a run in another workflow is handed its variant's tools, with no inspect_operations to narrow", () => {
    const tools = selectAgentTools({ mode: "agent", workflowType: "investigation", engine: PACKAGE_STAND_IN.type });

    expect(tools.map((tool) => tool.name)).not.toContain("inspect_operations");
  });

  test("an engine that offers no reading has no inspect_operations to build", async () => {
    // LibreDB's record, crafted to offer agent mode no reading.
    await withCatalogInPlaceOf(publishedServerCatalog, craftedCatalog({ libredb: { agentReadings: [] } }), () => {
      expect(() => selectAgentTools(operationsRun("libredb"))).toThrow(
        "agent tool layer: no operations reading to offer",
      );
    });
  });
});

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
  [
    "libredb",
    "sessions",
    '"sessions" is not a reading the LibreDB connection offers agent mode; it offers table-stats, storage and health.',
  ],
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

  // Two cases of a reading taken on the legacy arm, a provider acquired and read ("a kind the engine offers is acquired
  // and read", "a context without an engine reads every kind, as a run recorded before the field does"), left with
  // LibreDB's legacy provider, the last legacy engine (#3182; backlog PP398): a package engine's readings are taken on its
  // run's monitoring session, which tests/unit/lib/agent/tools.test.ts holds in its inspectOperationsTool describe of
  // what the engine says about itself.

  test("a kind that is no reading at all is still refused as invalid input, before the engine is asked", async () => {
    const h = readingHarness(PACKAGE_STAND_IN.type, PACKAGE_STAND_IN.type);

    const outcome = await inspectOperationsTool(h.context, { kind: "locks" });

    expect(outcome).toMatchObject({ kind: "unavailable", reasonCode: "INVALID_TOOL_INPUT" });
    expect(h.acquireProvider).not.toHaveBeenCalled();
  });
});
