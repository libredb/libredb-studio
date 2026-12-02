/**
 * Modbus's own grounding case: its case of the shared test tests/unit/lib/agent/context-snapshot.test.ts ("an inventory
 * that knows what its objects ARE"), moved here with its title, describe path, inputs, assertions and comment kept, and
 * that file's host core install, `RELAYED_BY` and `frozenClock` copied. The rule over every engine whose inventory needs
 * configuration it lacks stays held in shared files, on a planted provider package's engine
 * (tests/isolated/agent-package-engine-grounding.test.ts) and on the legacy bridge
 * (tests/unit/lib/provider-host/legacy-bridge.test.ts). Modbus's switch removes tests/unit/db/modbus/ whole and names
 * the title here in its case table.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { captureContextSnapshot, packContextForTask, packOperationsInventory } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { inventoryNoun } from "@/lib/agent/inventory-noun";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { providerAuthor } from "@/lib/db/operations/provider-text";
import { MODBUS_NO_MAP_INVENTORY_SENTENCE, ModbusProvider } from "@/lib/db/providers/industrial/modbus/index";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { LEGACY_RUN_SESSIONS } from "../../../helpers/agent-engine-sessions";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The provider that relays every inventory this file packs. */
const RELAYED_BY = providerAuthor("postgres");

const frozenClock = () => 1_000;

describe("an inventory that knows what its objects ARE", () => {
  /**
   * U189: a Modbus connection with no register map. No request lists what a device holds, so with no map nothing of
   * the device was listed, and the grounding says that with the provider's reason rather than "This database
   * reported no tables", which a run read as a device holding nothing.
   */
  test("a Modbus connection with no register map is grounded as unlisted, with the provider's reason", async () => {
    const connection = {
      id: "conn-1",
      name: "plant",
      type: "modbus",
      host: "10.0.0.5",
      port: 502,
      createdAt: new Date(0),
    } as DatabaseConnection;
    const provider = new ModbusProvider(connection);
    const labels = provider.getLabels();
    const capture = await captureContextSnapshot({
      runId: "run-1",
      modelId: "unmeasured-model-for-tests",
      mode: "planning",
      workflowType: "investigation",
      actor: { sessionId: "session-1", role: "user" },
      connection,
      capabilities: provider.getCapabilities(),
      labels,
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
      acquireProvider: mock(async () => provider),
      clock: frozenClock,
    });
    if (capture.kind !== "captured") throw new Error(`expected a capture, got ${capture.kind}`);
    const noun = inventoryNoun(labels);
    const packed = packContextForTask(capture.snapshot, "how many coils does the device have", RELAYED_BY, { noun });

    expect(capture.snapshot.objects).toEqual([]);
    expect(packed).toContain(
      `\nNone of the Coils, Discrete inputs, Input registers and Holding registers could be listed: ${MODBUS_NO_MAP_INVENTORY_SENTENCE}.\nNothing was listed, so this inventory says nothing about which ${noun.plural} the database holds.\n`,
    );
    expect(packed).not.toContain("reported no");
    expect(packOperationsInventory(capture.snapshot, RELAYED_BY, { noun })).toContain(
      `Nothing was listed, so this inventory says nothing about which ${noun.plural} the database holds.`,
    );
  });
});
