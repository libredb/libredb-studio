/**
 * One drive of a run of a curated reading's workflow on a planted package engine whose statement language states the
 * reading as data, for the tests of what such a run is told (tests/unit/lib/agent/declared-notices.test.ts and
 * tests/unit/lib/agent/resume-narration-pins.test.ts): the real `runInvestigation` over a real ledger in a scratch
 * directory, a scripted model, and the engine's read-only statement session over the real opener, so a reading reaches
 * the package's hooks (tests/helpers/package-session-fixture.ts) as a run's reading does.
 *
 * The engine's package must be admitted, and its catalog installed, before a drive. A connection's password is
 * generated at run time; paths are built with `path.join`, so every platform takes the same steps.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalWorld } from "@workflow/world-local";
import { persistedRunFacts, workflowAvailability } from "@/lib/agent/agent-manifest";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { runInvestigation } from "@/lib/agent/investigation";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentRunEvent, AgentRunRecord, AgentRunWorkflowType } from "@/lib/agent/types";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { type EngineConnection, servedEngineRecord } from "@/lib/db/server-catalog";
import type { QueryResult } from "@/lib/types";
import {
  answersProse,
  modelOver,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "../isolated/fixtures/agent-scripted-model";

/** What a drive left: the run's folded record, its events and the requests the model was sent. */
export interface DeclaredReadingDrive {
  readonly record: AgentRunRecord;
  readonly events: readonly AgentRunEvent[];
  readonly turns: readonly Turn[];
}

/**
 * One agent-mode run of `workflowType` on the served engine `engine`, driven by `turns` and then two turns of prose;
 * `prior` is appended to the ledger before the drive, as a resumed run finds it. Its data directory is pushed onto
 * `dataDirs`, for the caller to remove.
 *
 * @throws {Error} Where the workflow does not open on the engine, or the run left no ledger.
 */
export async function driveDeclaredReading(
  engine: string,
  options: {
    readonly workflowType: AgentRunWorkflowType;
    readonly turns: readonly ScriptedTurn[];
    readonly prior?: readonly AgentRunEvent[];
    readonly dataDirs: string[];
  },
): Promise<DeclaredReadingDrive> {
  const { workflowType, turns, prior = [], dataDirs } = options;
  forgetHeldSnapshots();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "declared-reading-drive-"));
  dataDirs.push(dataDir);
  const record = servedEngineRecord(engine);
  const connection = {
    id: `seed:${randomUUID()}`,
    name: "Acme",
    type: engine,
    host: "drive.local",
    password: randomUUID(),
    createdAt: new Date(0),
  } as EngineConnection;
  const { capabilities, labels } = await agentEngineDeclarations(record, connection, {});
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const availability = workflowAvailability("agent", workflowType, record, servedAvailabilityTables());
  if (!availability.open)
    throw new Error(`${workflowType} does not open on ${engine}: ${JSON.stringify(availability)}`);
  const run = await service.start({
    mode: "agent",
    workflowType,
    ...persistedRunFacts("agent", workflowType, engine, availability),
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: connection.id,
    objective: "How healthy are the widgets of space w1?",
  });
  for (const event of prior) {
    // oxlint-disable-next-line no-await-in-loop -- a ledger is ordered: each event lands after the one before it.
    await store.appendEvent(run.runId, event);
  }
  const script = scriptedModel(...turns, answersProse("No report."), answersProse("No report."));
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
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS[workflowType].runDeadlineMs, () => 10_000),
      repairs: new AgentRepairLedger(),
      sessions: {
        metadataTree: () => Promise.reject(new Error("no metadata session in this drive")),
        monitoring: () => Promise.reject(new Error("no monitoring session in this drive")),
        composedStatements: () => Promise.reject(new Error("no composed session in this drive")),
        readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, record),
      },
      acquireProvider: () => Promise.reject(new Error("a package engine's run acquires no provider")),
    },
  }).catch(() => undefined);
  const view = await store.read(run.runId);
  if (!view) throw new Error(`run ${run.runId} has no ledger`);
  return { record: view.record, events: view.record.events, turns: script.turns };
}

/** The `user` messages one request carried, each as its text. */
export function userMessagesOf(turn: Turn | undefined): string[] {
  if (turn === undefined) throw new Error("the drive sent no such request");
  return ((turn.body.messages ?? []) as { role?: string; content?: unknown }[]).flatMap((message) =>
    message.role === "user" && typeof message.content === "string" ? [message.content] : [],
  );
}

/** The `tool` messages one request carried, each as its text. */
export function toolMessagesOf(turn: Turn | undefined): string[] {
  if (turn === undefined) throw new Error("the drive sent no such request");
  return ((turn.body.messages ?? []) as { role?: string; content?: unknown }[]).flatMap((message) =>
    message.role === "tool" && typeof message.content === "string" ? [message.content] : [],
  );
}
