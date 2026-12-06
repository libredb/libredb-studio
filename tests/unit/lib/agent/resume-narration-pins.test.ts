import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rowsSource } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { createLocalWorld } from "@workflow/world-local";
import { persistedRunFacts } from "@/lib/agent/agent-manifest";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { runInvestigation } from "@/lib/agent/investigation";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentArtifactReference, AgentRunEvent, AgentRunWorkflowType } from "@/lib/agent/types";
import { fenceUntrustedContent } from "@/lib/agent/untrusted-content";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { engineAuthor } from "@/lib/db/operations/provider-text";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { type EngineRecord, forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { clearProviderCache } from "@/lib/db/factory";
import type { QueryResult } from "@/lib/types";
import {
  answersProse,
  callsTool,
  modelOver,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "../../../isolated/fixtures/agent-scripted-model";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { workflowAvailability } from "../../../helpers/bundled-agent-registry";
import { committedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";
import { acmereadReadingData } from "../../../helpers/declared-agent-language";
import { driveDeclaredReading, userMessagesOf } from "../../../helpers/declared-reading-drive";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { packageEngineRun } from "../../../helpers/planted-sql-overlay";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// Each SQL drive runs on PostgreSQL served from its provider package (#3177) with its function table, as boot admits
// it, so the run's grounding is the package's own composed catalog read. Beside it, a planted package engine whose
// declared statement language states a curated reading with a held notice (tests/helpers/declared-agent-language.ts),
// admitted by Studio's boot admission from a scratch providers directory, for the held notice's pins.
const HELD_LANGUAGE = "acmepinheld";
const HELD_ENGINE = "acmepinheldengine";
const HELD_NOTICE = `You hold a widget sample, ${randomUUID()}: cite it in your report.`;
const HELD_DATA = (() => {
  const data = acmereadReadingData(HELD_LANGUAGE, "run_acmepinheld_read");
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const [reading] = agent.readings as readonly AgentCuratedReading[];
  const stated = reading as AgentCuratedReading;
  return {
    ...data,
    agent: { ...agent, readings: [{ ...stated, evidence: { ...stated.evidence, heldNotice: HELD_NOTICE } }] },
  };
})();
const statesHeldLanguage = (engine: Record<string, Record<string, unknown>>) => {
  engine.agent = { statementLanguage: HELD_LANGUAGE, overlay: { dialect: null, grounding: null } };
  withStatementLanguageData(engine as never, HELD_DATA);
};
const providers = scratchDirectory("studio-resume-narration-pins-");
let POSTGRES: EngineRecord;
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [
      {
        name: "acme-pin-held",
        engine: HELD_ENGINE,
        honours: ["readOnly"],
        offered: ["agent.reading"],
        edit: statesHeldLanguage,
      },
    ],
    {
      [HELD_ENGINE]: {
        agentExecution: true,
        readRootsRequired: false,
        deniedFileAccessRefusal: null,
        statementLanguage: HELD_LANGUAGE,
        languageSha256: declaredLanguageSha256(
          admittedManifest(HELD_ENGINE, statesHeldLanguage, ["readOnly"], (manifest) => {
            (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
          }),
        ),
      },
    },
    await committedPackagesWithFunctions("provider-postgres"),
  );
  POSTGRES = servedEngineRecord("postgres");
});
afterAll(async () => {
  forgetServerCatalog();
  await clearProviderCache();
  removeScratch(providers);
});

/**
 * The sentences the run loop speaks from core rather than from a language pack, pinned verbatim as they read before
 * the run resolver: what a resumed run is told about a profile and a statement recommendation it already made, and
 * the plan-bar notice.
 *
 * Each drive is the real `runInvestigation` over a real ledger in a temporary directory and the scripted model the
 * isolated suite drives, over the sessions of a run on the served PostgreSQL package (`packageEngineRun`), whose one
 * execute answers every statement with one row.
 */

const dataDirs: string[] = [];

afterAll(() => {
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
});

interface Drive {
  readonly events: readonly AgentRunEvent[];
  readonly turns: readonly Turn[];
}

/**
 * One agent-mode run of `turns` on `engine`, opened the way the start route opens it, over the sessions of a run on
 * that package engine, whose one execute answers every statement with one row; its capabilities and labels are read
 * from the record as the drive reads them. `prior` is appended to the ledger before the drive, as a resumed run finds it.
 */
async function drive(
  engine: EngineRecord,
  options: {
    readonly workflowType: AgentRunWorkflowType;
    readonly turns?: readonly ScriptedTurn[];
    readonly prior?: readonly AgentRunEvent[];
  },
): Promise<Drive> {
  const { workflowType, turns = [], prior = [] } = options;
  forgetHeldSnapshots();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-narration-pins-"));
  dataDirs.push(dataDir);
  const run = packageEngineRun(engine, {
    mode: "agent",
    statementLanguage: "sql",
    connection: { id: "conn_pg", name: "Orders", createdAt: new Date(0) },
    answer: async () => ({
      results: [rowsSource([{ name: "n", type: "int4" }], [[1]])],
      warnings: [],
      executionTimeMs: 1,
      pageApplied: false,
    }),
  });
  const { connection } = run.context;
  const declared = await agentEngineDeclarations(engine, connection, {});
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const availability = workflowAvailability(
    "agent",
    workflowType,
    { id: engine.id, grants: engine.grants, offers: engine.offers },
    servedAvailabilityTables(),
  );
  if (!availability.open) throw new Error(`${workflowType} does not open on ${engine.id}`);
  const started = await service.start({
    mode: "agent",
    workflowType,
    ...persistedRunFacts("agent", workflowType, engine.id, availability),
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: connection.id,
    objective: "Which customers ordered most?",
  });
  for (const event of prior) {
    // oxlint-disable-next-line no-await-in-loop -- a ledger is ordered: each event lands after the one before it.
    await store.appendEvent(started.runId, event);
  }
  const script = scriptedModel(...turns, answersProse("No report."), answersProse("No report."));
  await runInvestigation(started.runId, {
    service,
    model: await modelOver(script.fetch),
    resources: {
      connection,
      ...declared,
      registry: createCanonicalOperationRegistry(),
      scope: createTargetScope(connection.id),
      tracker,
      artifacts,
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS[workflowType].runDeadlineMs, () => 10_000),
      repairs: new AgentRepairLedger(),
      sessions: run.context.sessions,
      acquireProvider: run.context.acquireProvider,
    },
  }).catch(() => undefined);
  const view = await store.read(started.runId);
  if (!view) throw new Error(`run ${started.runId} has no ledger`);
  return { events: view.record.events, turns: script.turns };
}

/** The `user` messages one request carried, each as its text. */
function userMessages(turn: Turn | undefined): string[] {
  if (turn === undefined) throw new Error("the drive sent no such request");
  return ((turn.body.messages ?? []) as { role?: string; content?: unknown }[]).flatMap((message) =>
    message.role === "user" && typeof message.content === "string" ? [message.content] : [],
  );
}

/** The one message of the first request that carries `marker`. */
function openingMessageWith(run: Drive, marker: string): string {
  const found = userMessages(run.turns[0]).filter((message) => message.includes(marker));
  if (found.length !== 1) throw new Error(`expected one opening message with ${marker}, found ${found.length}`);
  return found[0] as string;
}

const artifact = (correlationId: string, operationId: string): AgentArtifactReference => ({
  correlationId,
  runId: "arun_1",
  operationId,
  summary: { rowCount: 4, columnNames: ["n"], elapsedMs: 3 },
});

/** A profile a dead earlier drive took, under `operationId`, with one finding. */
const profiled = (operationId: string): AgentRunEvent => ({
  kind: "table-profiled",
  atMs: 1,
  artifact: artifact("profile_1", operationId),
  profile: {
    table: "orders",
    depth: "basic",
    rowCount: 4,
    columns: [{ column: "customer", present: 3 }],
    findings: [{ code: "high_null", column: "customer", detail: "One value in four is missing." }],
  },
});

/**
 * The narration of `profiled` as the run loop speaks it today, whatever the run's language: fenced as SQL's, naming
 * the provider of the run's engine as the one that relayed the names.
 */
const profileNarration = (engine: EngineRecord): string =>
  `A table was already profiled at basic depth (4 row(s)), artifact profile_1. That profile is recorded; deepen it only if it left a question.\n${fenceUntrustedContent(
    "table: orders\ncustomer: high_null",
    {
      label: "profile already taken",
      operationId: "sql.table.profile",
      reference: "profile_1",
      relayedBy: engineAuthor(engine),
    },
  )}`;

describe("a resumed run that already profiled a table", () => {
  test("on SQL is told the profile, fenced under the SQL profile's operation id", async () => {
    const run = await drive(POSTGRES, {
      workflowType: "database-assessment",
      prior: [profiled("sql.table.profile")],
    });

    expect(openingMessageWith(run, "A table was already profiled")).toContain(profileNarration(POSTGRES));
  });
});

describe("a resumed SQL run that already recommended a statement", () => {
  test.each([
    [
      "index",
      "CREATE INDEX orders_customer_idx ON orders (customer)",
      "A index was already recommended and is recorded: CREATE INDEX orders_customer_idx ON orders (customer). Do not propose it a second time.",
    ],
    [
      "rewrite",
      "SELECT customer FROM orders WHERE customer = 1",
      "A rewrite was already recommended and is recorded: SELECT customer FROM orders WHERE customer = 1. Do not propose it a second time.",
    ],
  ] as const)("of a %s is told it by its statement", async (change, statement, sentence) => {
    const run = await drive(POSTGRES, {
      workflowType: "query-optimization",
      prior: [
        {
          kind: "recommendation",
          atMs: 1,
          change,
          statement,
          rationale: "The plan reads orders end to end.",
          evidence: [{ source: "artifact", correlationId: "plan_1" }],
        },
      ],
    });

    expect(openingMessageWith(run, "already recommended")).toContain(sentence);
  });
});

describe("the plan-bar notice", () => {
  test("follows an optimization run's first plan, in these words", async () => {
    const run = await drive(POSTGRES, {
      workflowType: "query-optimization",
      turns: [callsTool("inspect_plan", { sql: "SELECT customer FROM orders" }, "call_plan")],
    });

    expect(userMessages(run.turns[1])).toContain(
      "You have a plan in hand, and this workflow is judged on a comparison rather than on the plan alone: a report answers when two plans have been compared, or when an index is recommended citing the plan whose access path it would change. Neither is recorded yet. Before you call compose_report, either call inspect_plan on a rewritten form of the statement and then compare_plans with the two artifact ids, or call recommend_change for an index citing the plan artifact you already hold.",
    );
    expect(userMessages(run.turns[0]).join("\n")).not.toContain("You have a plan in hand");
  });
});

describe("the held notice", () => {
  /** Hooks of the planted engine's package: each reading answers two rows. */
  const answersReadings = () =>
    setHooks(HELD_ENGINE, {
      open: () => Promise.resolve({ handle: { session: randomUUID() } }),
      close: () => Promise.resolve(),
      reading: () =>
        Promise.resolve({ kind: "rows", columns: [{ name: "widget", type: "text" }], rows: [["w0"], ["w1"]] }),
    });

  test("follows the turn that took the reading's first evidence, in its declared words", async () => {
    answersReadings();
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "database-assessment",
      dataDirs,
      turns: [callsTool("sample_widgets", { space: "w1" }, "call_sample")],
    });

    expect(userMessages(run.turns[1])).toContain(HELD_NOTICE);
    expect(userMessages(run.turns[0]).join("\n")).not.toContain(HELD_NOTICE);
  });

  test("is not told again to a resumed run whose ledger records it delivered", async () => {
    answersReadings();
    const run = await driveDeclaredReading(HELD_ENGINE, {
      workflowType: "database-assessment",
      dataDirs,
      prior: [{ kind: "guidance-issued", atMs: 1, notice: "usage-bar", atTurn: 1, toolCalls: 1 }],
      turns: [callsTool("sample_widgets", { space: "w1" }, "call_sample")],
    });

    expect(run.turns.flatMap((turn) => userMessagesOf(turn)).join("\n")).not.toContain(HELD_NOTICE);
  });
});
