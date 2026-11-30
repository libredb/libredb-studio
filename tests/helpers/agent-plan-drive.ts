/**
 * One plan drive through the real `runInvestigation` on a connection whose read-only open refuses, for the tests that
 * show where a plan run reads its statistics: tests/unit/lib/agent/investigation.test.ts and an engine's own suite.
 *
 * The drive writes its ledger in a temporary directory of its own; a file that drives calls
 * `removePlanDriveDataDirs` in its `afterAll`. The agent's statements run through the host core, so the calling file
 * installs one for its runs.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalWorld } from "@workflow/world-local";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { runInvestigation } from "@/lib/agent/investigation";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import { ExecutionProfileError } from "@/lib/db/errors";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { DatabaseProvider, ProviderCapabilities, ProviderLabels } from "@/lib/db/types";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { answersProse, modelOver, promptText, scriptedModel } from "../isolated/fixtures/agent-scripted-model";
import { LEGACY_RUN_SESSIONS } from "./agent-engine-sessions";

/** The engine declarations a drive is handed, as `AgentToolContext` carries them. */
export interface PlanDriveDeclarations {
  readonly capabilities: ProviderCapabilities;
  readonly labels: ProviderLabels;
}

/** What a plan drive on a connection whose read-only open refuses leaves behind. */
export interface ProfileDrive {
  readonly requested: readonly string[];
  readonly statements: readonly string[];
  readonly status: string | undefined;
  readonly events: readonly AgentRunEvent[];
  readonly opening: string;
}

const dataDirs: string[] = [];

/** Removes every ledger directory a drive of this module wrote. */
export function removePlanDriveDataDirs(): void {
  for (const dir of dataDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * One plan drive whose acquirer serves `agent-operations` and refuses `agent-read-only`, the way a login that can write
 * is refused by an engine that proves its read-only principal at open. The provider double lists one table, and its
 * `query` answers `statistics` for any statement it is sent, so a statistics read through the operations profile is
 * visible in `statements`; its `queryReadOnly` must never be reached.
 */
export async function planDriveRefusingReadOnly(
  connection: DatabaseConnection,
  declared: PlanDriveDeclarations,
  statistics: readonly Record<string, unknown>[],
  { reuseHeld = false }: { readonly reuseHeld?: boolean } = {},
): Promise<ProfileDrive> {
  // A cold process, unless the drive is the one after it on the same connection: that one is grounded on the inventory
  // the first held, and still reads its own statistics.
  if (!reuseHeld) forgetHeldSnapshots();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-plan-profile-"));
  dataDirs.push(dataDir);
  const { capabilities, labels } = declared;
  const [listed] = capabilities.objectKinds ?? [];
  if (listed === undefined) throw new Error(`${connection.type} declares no object kind to list`);
  const statements: string[] = [];
  // One container per declared level, so the table sits where the engine's own walk would find it.
  const levels = ["app", "dbo"].slice(0, capabilities.containerLevels?.length ?? 0);
  const provider = {
    type: connection.type,
    // The provider answers the object model the run's context states, which its session states and every read is held to.
    getCapabilities: () => capabilities,
    listContainers: async (parent: readonly string[] = []) =>
      parent.length < levels.length
        ? [{ path: levels.slice(0, parent.length + 1), name: levels[parent.length], level: parent.length }]
        : [],
    countObjects: async () => ({ [listed.id]: { count: 1 } }),
    listObjects: async (container: readonly string[], kind: string) =>
      kind === listed.id ? [{ path: [...container, "orders"], name: "orders", kind }] : [],
    describeObjects: async () => ({ details: [] }),
    query: async (sql: string) => {
      statements.push(sql);
      return {
        rows: [...statistics],
        fields: Object.keys(statistics[0] ?? {}),
        rowCount: statistics.length,
        executionTime: 1,
      };
    },
    queryReadOnly: async () => {
      throw new Error("a plan run that grounds under the operations profile sends no statement through queryReadOnly");
    },
  } as unknown as DatabaseProvider;
  const requested: string[] = [];
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const run = await service.start({
    mode: "planning",
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: connection.id,
    objective: "Which orders are largest?",
  });
  const closing = ["Here is the read.", "", "```sql", "SELECT * FROM orders", "```"].join("\n");
  const script = scriptedModel(answersProse(closing), answersProse(closing));

  await runInvestigation(run.runId, {
    service,
    model: await modelOver(script.fetch),
    resources: {
      connection,
      capabilities,
      labels,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(connection.id),
      tracker,
      artifacts,
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.runDeadlineMs, () => 10_000),
      repairs: new AgentRepairLedger(),
      sessions: LEGACY_RUN_SESSIONS,
      acquireProvider: async (_connection, profile) => {
        requested.push(profile);
        if (profile === "agent-read-only") {
          throw new ExecutionProfileError(
            "not-a-real-login can write, so the read-only open refuses it",
            "PROFILE_PRIVILEGES_TOO_BROAD",
          );
        }
        return provider;
      },
    },
  });

  const view = await store.read(run.runId);
  if (!view) throw new Error(`run ${run.runId} has no ledger`);
  const [first] = script.turns;
  return {
    requested,
    statements,
    status: view.record.status,
    events: view.record.events,
    opening: first === undefined ? "" : promptText(first),
  };
}
