/**
 * The whole investigation arc of the agent's end-to-end suites (#329 T14): what drives one scripted investigation
 * against an engine that answers, and the assertions every arc is held to.
 *
 * The core suite (tests/isolated/agent-investigation-e2e.test.ts) drives it on PostgreSQL's real provider and on a
 * provider package's SQL engine, and SQLite's own suite (tests/unit/db/sqlite/agent-investigation-e2e.test.ts) drives
 * it on a real SQLite database file. They share this module rather than a copy so that every engine's arc is asserted
 * by the same `expectTheWholeArc`; a test file cannot import another test file, since its top level would run with it.
 *
 * A fixture states how its run reaches the database, and there is no default:
 *
 *  - **legacy**: the provider is acquired through the production seam, `acquireExecutionProfileProvider`
 *    (src/lib/db/factory.ts), under the agent read-only profile, and the run opens no package session
 *    (`LEGACY_RUN_SESSIONS`);
 *  - **package**: the run reaches a provider package's engine through its read-only metadata and statement sessions
 *    (`readOnlyMetadataSession`, `readOnlyStatementSession` in src/lib/api/editor-provider.ts) for the actor's role, and
 *    an acquisition is a test defect, refused by name.
 *
 * Nothing here registers a `mock.module`: the core suite mocks `pg` process-wide, and this module must not add to what
 * a file importing it shares its process with.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "bun:test";
import { createLocalWorld } from "@workflow/world-local";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import type { AgentEngineCapabilities, AgentEngineLabels } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { type AgentToolResources, runInvestigation } from "@/lib/agent/investigation";
import type { AgentModel } from "@/lib/agent/model-adapter";
import { resolveAgentProviderAdapter } from "@/lib/agent/provider-registry";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type { AgentEngineSessions } from "@/lib/agent/tools";
import type { AgentRunActor, AgentRunEvent } from "@/lib/agent/types";
import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { acquireExecutionProfileProvider, type ExecutionProfile } from "@/lib/db/factory";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import {
  type EngineConnection,
  type EngineRecord,
  legacyConnection,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import type { QueryResult } from "@/lib/types";
import { LEGACY_RUN_SESSIONS } from "../../helpers/agent-engine-sessions";
import { chatToolCallStream, type FetchDouble } from "./agent-transport";

// An admin, because an engine that opens a host file opens it only for a trusted requester (#1523), and an arc on such
// an engine opens on an inline connection; the other arcs read no file-access posture, so the role changes nothing there.
export const ACTOR: AgentRunActor = { sessionId: "sess_e2e", role: "admin" };

const OBJECTIVE = "Which order statuses dominate the orders table?";

/** Connections are dated from a fixed instant; nothing in the arc reads it. */
export const TIME = new Date(0);

// ─── the scripted model ─────────────────────────────────────────────────────

interface Turn {
  readonly body: Record<string, unknown>;
  readonly transcript: string;
}

/** A model whose every turn is a function of what it was actually sent. */
function scriptedModel(...turns: readonly ((turn: Turn) => Response)[]): { fetch: FetchDouble; turns: Turn[] } {
  const seen: Turn[] = [];
  const fetchImpl: FetchDouble = async (_input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const turn: Turn = { body, transcript: JSON.stringify(body.messages ?? []) };
    seen.push(turn);
    const next = turns[seen.length - 1];
    if (!next) throw new TypeError(`the script has no turn ${seen.length}`);
    return next(turn);
  };
  return { fetch: fetchImpl, turns: seen };
}

/**
 * An OpenAI-compatible endpoint on the Chat Completions wire, which the script below speaks; the
 * `openai` kind answers on the Responses API instead, and `ollama` and `custom` stay here.
 */
async function modelOver(fetchImpl: FetchDouble): Promise<AgentModel> {
  const config = {
    provider: "custom",
    apiKey: `sk-${randomUUID()}`,
    model: "gpt-4o-mini",
    apiUrl: "https://llm.internal/v1",
  } as const;
  return {
    provider: "custom",
    modelId: config.model,
    model: await resolveAgentProviderAdapter("custom").createModel(config, fetchImpl),
  };
}

const callsTool = (name: string, input: unknown, callId: string) => (): Response =>
  chatToolCallStream(name, JSON.stringify(input), callId);

/**
 * The correlation id of the LAST read whose result is in the transcript: the one the
 * model just received, which is the artifact a report about it has to cite. Taken from
 * the transcript the way a model would have to take it: `executeAuditedOperation` mints
 * a plain UUID and it reaches the model inside the fenced result's header.
 */
function lastCorrelationIdIn(transcript: string): string {
  const matches = transcript.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g);
  if (!matches?.length) throw new Error(`no artifact reference in the transcript: ${transcript.slice(0, 400)}`);
  return matches[matches.length - 1]!;
}

const REPORT_CLAIM = "Paid is the dominant order status.";

// ─── one process's view of a run ────────────────────────────────────────────

const tempDirs: string[] = [];

/** A fresh temporary directory, removed by `removeTempDirs`. */
export function freshTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Removes every directory `freshTempDir` made since the last call; a file calls it after each case. */
export function removeTempDirs(): void {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

/** How a fixture's run reaches the database; see the module's docblock. */
type ArcArm = { readonly kind: "legacy" } | { readonly kind: "package"; readonly engine: EngineRecord };

export interface Fixture {
  readonly connection: EngineConnection;
  readonly capabilities: AgentEngineCapabilities;
  readonly labels: AgentEngineLabels;
  readonly arm: ArcArm;
  /** The statement the model drafts first, naming a table that is not there. */
  readonly failingSql: string;
  /** The statement it drafts after reading the catalog. */
  readonly repairedSql: string;
}

interface Arc {
  readonly runId: string;
  /** The arm the fixture stated, which decides how `expectTheWholeArc` reads `profiles`. */
  readonly arm: ArcArm["kind"];
  readonly status: string;
  readonly stopReason: string;
  readonly turns: number;
  readonly events: readonly AgentRunEvent[];
  readonly transcripts: readonly string[];
  /** The execution profile every acquisition asked the factory for. */
  readonly profiles: readonly ExecutionProfile[];
  /** The id the model cited, read out of the transcript as a model would have to. */
  readonly citedCorrelationId: string;
  /**
   * What the run's artifact store HELD for that id at the moment the report was
   * composed, the only point from which "stored artifacts" is observable, since
   * finishing a run releases them (`releaseExecutionRun`).
   */
  readonly storedAtReport: QueryResult | null;
  /** Whether the store still holds it once the run has ended. It must not. */
  readonly stillStoredAfterRun: boolean;
}

/** A provider package engine's sessions for the actor's role, each opened through the engine's record. */
function packageSessions(connection: EngineConnection, engine: EngineRecord): AgentEngineSessions {
  const role = { role: ACTOR.role };
  return {
    metadataTree: async () => (await readOnlyMetadataSession(role, connection, engine)).tree,
    monitoring: async () => (await readOnlyMetadataSession(role, connection, engine)).monitoring,
    readOnlyStatements: () => readOnlyStatementSession(role, connection, engine),
    composedStatements: async () => (await readOnlyMetadataSession(role, connection, engine)).composed,
  };
}

/**
 * Drives the whole arc once, against whichever engine the fixture opens.
 *
 * The ledger is a real `@workflow/world-local` over a real temporary directory; the
 * budget tracker, artifact store, deadline and repair ledger are this drive's own, as
 * they are in production.
 */
export async function driveArc(fixture: Fixture): Promise<Arc> {
  const store = new AgentRunStore({
    world: createLocalWorld({ dataDir: freshTempDir("agent-e2e-ledger-"), recoverActiveRuns: false }),
  });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 32 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });

  const profiles: ExecutionProfile[] = [];
  const arm = fixture.arm;
  const resources: AgentToolResources = {
    connection: fixture.connection,
    capabilities: fixture.capabilities,
    labels: fixture.labels,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope(fixture.connection.id),
    tracker,
    artifacts,
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.runDeadlineMs, Date.now),
    repairs: new AgentRepairLedger(),
    sessions: arm.kind === "legacy" ? LEGACY_RUN_SESSIONS : packageSessions(fixture.connection, arm.engine),
    // The production seam, not a stand-in: this is what opens the provider under the
    // read-only profile, so the run really is bounded by the profile's own controls.
    acquireProvider: async (connection, profile) => {
      profiles.push(profile);
      if (arm.kind === "package") {
        throw new Error(
          `a provider package engine's run acquires no provider, yet ${profile} was asked: a test defect`,
        );
      }
      return acquireExecutionProfileProvider(
        legacyConnection(servedEngineRecord(connection.type), connection),
        profile,
        {},
        editorExecutionContext(ACTOR, connection),
      );
    },
  };

  const run = await service.start({
    mode: "agent",
    actor: ACTOR,
    connectionId: fixture.connection.id,
    objective: OBJECTIVE,
  });

  // The report turn is also the only vantage point from which the run's artifact
  // store can be read WHILE the run is live: `finish` releases a run's artifacts with
  // its budget, so a check after `runInvestigation` returns can only ever see the
  // release. Reading it here is what makes "stored artifacts" an observation rather
  // than an inference from the reference the ledger kept.
  let citedCorrelationId = "";
  let storedAtReport: QueryResult | null = null;
  const composesReport = (turn: Turn): Response => {
    citedCorrelationId = lastCorrelationIdIn(turn.transcript);
    storedAtReport = artifacts.get(citedCorrelationId, Date.now())?.value ?? null;
    return chatToolCallStream(
      "compose_report",
      JSON.stringify({
        claims: [{ claim: REPORT_CLAIM, evidence: [{ source: "artifact", correlationId: citedCorrelationId }] }],
      }),
      "call_report",
    );
  };

  const script = scriptedModel(
    callsTool("run_read_query", { sql: fixture.failingSql, rationale: "count the orders by status" }, "call_draft"),
    callsTool("inspect_schema", { table: "orders" }, "call_schema"),
    callsTool("run_read_query", { sql: fixture.repairedSql, rationale: "the table is named orders" }, "call_repair"),
    composesReport,
  );

  const result = await runInvestigation(run.runId, {
    service,
    model: await modelOver(script.fetch),
    resources,
  });

  if (result.status === "paused") {
    throw new Error(`run ${run.runId} paused mid-e2e`);
  }

  const view = await store.read(run.runId);
  if (!view) throw new Error(`run ${run.runId} has no ledger`);

  return {
    runId: result.runId,
    arm: arm.kind,
    status: result.status,
    stopReason: result.stopReason,
    turns: result.turns,
    events: view.record.events,
    transcripts: script.turns.map((turn) => turn.transcript),
    profiles,
    citedCorrelationId,
    storedAtReport,
    stillStoredAfterRun: artifacts.get(citedCorrelationId, Date.now()) !== undefined,
  };
}

// ─── shared assertions ──────────────────────────────────────────────────────

const kindsOf = (events: readonly AgentRunEvent[]): string[] => events.map((event) => event.kind);

/**
 * The arc, asserted as the ordered ledger it wrote.
 *
 * Written as one equality rather than as a set of `toContain`s: the ORDER is the
 * claim. A repair that preceded the failure it repairs, or a report composed before
 * the read it cites, would satisfy every membership check and none of this.
 */
const ARC_LEDGER = [
  "run-started",
  "driver-resolved",
  // The drive's own schema capture, before the model was asked anything (T8).
  "context-captured",
  // Beat 1: the initial draft, recorded before the call it describes.
  "statement-drafted",
  "tool-invoked",
  // Beat 2: the engine refused it, a wrong identifier.
  "tool-refused",
  // Beat 3: the schema tool, which needs no draft (the model supplies a selector).
  "tool-invoked",
  "tool-completed",
  // Beat 4: the repaired statement, verified.
  "statement-drafted",
  "tool-invoked",
  "tool-completed",
  // Beat 5: the report, whose claims cite what the run read.
  "report-composed",
  "run-finished",
];

interface ArcExpectation {
  /** A fragment of the ENGINE's own refusal, so the failure is the database's. */
  readonly failureText: string;
  /** The columns the engine returned for the repaired statement. */
  readonly columnNames: readonly string[];
  readonly rowCount: number;
  /** A value from the rows, which must reach the model fenced as untrusted. */
  readonly rowValue: string;
  /** Content the catalog read really returned, in that engine's own catalog shape. */
  readonly catalogText: string;
  /**
   * Rows the NARROWED catalog read returned. Pins the `table` selector: without the
   * composed `AND … = 'orders'` the read comes back with the other table's rows too,
   * and every content check above would still pass.
   */
  readonly catalogRowCount: number;
  /** The rows the engine returned, which the run's artifact store must hold verbatim. */
  readonly rows: readonly Record<string, unknown>[];
  /**
   * Every object the GROUNDING capture carried, with the kind it was identified as.
   *
   * The composed catalog path is the one every arc's engine grounds through, and this
   * is what says the kind survived it (#789 fix round 3): the ids are the engine's own
   * declaration, and a view is a view rather than an unnamed thing or a table.
   */
  readonly groundedAs: readonly (readonly [string, string | undefined])[];
}

/**
 * A needle as it appears in a captured transcript. The transcript is the request body
 * re-serialised, so an engine message carrying double quotes (`relation "ordrs" …`)
 * is in there escaped; comparing the raw text would silently never match.
 */
const asTranscribed = (text: string): string => JSON.stringify(text).slice(1, -1);

/** The correlation id a completion recorded, or a sentinel that cannot match one. */
function referenceOf(event: AgentRunEvent | undefined): string {
  return event !== undefined && "artifact" in event ? event.artifact.correlationId : "(no artifact)";
}

export function expectTheWholeArc(arc: Arc, expected: ArcExpectation): void {
  expect(arc.status).toBe("succeeded");
  expect(arc.stopReason).toBe("report-composed");
  expect(arc.turns).toBe(4);
  expect(kindsOf(arc.events)).toEqual(ARC_LEDGER);

  if (arc.arm === "legacy") {
    // Every acquisition went through the profile seam, and asked for the read-only
    // profile: the whole run's database access was under it.
    expect(arc.profiles.length).toBeGreaterThan(0);
    expect([...new Set(arc.profiles)]).toEqual(["agent-read-only"]);
  } else {
    // A provider package's engine is reached through its read-only sessions alone: the
    // acquirer was never asked for a provider.
    expect(arc.profiles).toEqual([]);
  }

  // The grounding capture, and what it says each entry IS. Round 2 took the object read
  // off this path to keep every statement inside the read-only envelope, and the kinds
  // went with it: a run on an engine agent mode executes on reached the model with an
  // inventory carrying none. They are composed on the catalog path now, so both
  // assertions hold at once: the envelope test is unchanged and still green, and the
  // model is told what it is looking at.
  const captured = arc.events.find((event) => event.kind === "context-captured");
  const snapshot = captured !== undefined && "snapshot" in captured ? captured.snapshot : undefined;
  expect(snapshot?.objects.map((object) => [object.name, object.kind])).toEqual(
    expected.groundedAs.map((entry) => [...entry]),
  );
  // The kinds the inventory declares are exactly the ones its objects were identified as,
  // which is what `addressableObjects` and the packed prompt both read.
  expect(snapshot?.kinds?.map((kind) => kind.id)).toEqual(["table", "view"]);
  // …and the word reached the MODEL, in the first request, which is the whole of why the
  // kind is read at all.
  expect(arc.transcripts[0]).toContain("(View)");

  // Beat 2: the refusal is a DATABASE error carrying the engine's own words, not a
  // policy denial. The two are different variants on purpose (`tools.ts`), and a run
  // whose repair was prompted by a boundary decision would be a different story.
  const refused = arc.events.find((event) => event.kind === "tool-refused");
  expect(refused && "refusal" in refused && refused.refusal.class).toBe("database-error");
  const refusal = refused && "refusal" in refused && "message" in refused.refusal ? refused.refusal : null;
  expect(refusal?.message).toContain(expected.failureText);
  // …and it reached the model fenced, under the failed statement's fingerprint, the
  // reference a failed execution has instead of a correlation id, since it produced no
  // artifact. Engine words are untrusted content even when they are an error.
  expect(arc.transcripts[1]).toContain(asTranscribed(expected.failureText));
  expect(arc.transcripts[1]).toContain(`reference ${refusal?.statementFingerprint}`);

  const completions = arc.events.filter((event) => event.kind === "tool-completed");
  expect(completions).toHaveLength(2);
  const schemaRead = completions[0];
  const verified = completions[1];

  // Beat 3: the catalog read the repair was informed by, identified by ITS OWN
  // correlation id in the fenced header. Content alone would not do: the T8 snapshot
  // is fenced into the very first request and names the same tables and columns, so
  // an `inspect_schema` result that never arrived would still leave the engine's
  // catalog words in the transcript. The id is what only this read could have put there.
  const schemaTurn = arc.transcripts[2] ?? "";
  expect(schemaTurn).toContain(expected.catalogText);
  // `reference <id>` is the fenced header's own wording, so one assertion pins BOTH
  // that the result was fenced as untrusted content and that it is THIS read's. A bare
  // check for the begin-marker would pin neither: the T8 snapshot is fenced into the
  // very first request, so every transcript from index 0 already carries a fence.
  expect(schemaTurn).toContain(`reference ${referenceOf(schemaRead)}`);
  expect(schemaRead && "artifact" in schemaRead && schemaRead.artifact.summary.rowCount).toBe(expected.catalogRowCount);

  // Beat 4: the verified statement's artifact, summarised from what the engine
  // really returned.
  expect(verified && "artifact" in verified && verified.artifact.summary.rowCount).toBe(expected.rowCount);
  expect(verified && "artifact" in verified && verified.artifact.summary.columnNames).toEqual([
    ...expected.columnNames,
  ]);
  expect(verified && "artifact" in verified && verified.artifact.runId).toBe(arc.runId);
  // The rows themselves reached the model, fenced under the verified read's own
  // reference, not merely present somewhere in a cumulative transcript.
  expect(arc.transcripts[3]).toContain(expected.rowValue);
  expect(arc.transcripts[3]).toContain(`reference ${referenceOf(verified)}`);

  // …and the run's artifact store HELD them while the run was live, keyed by the id
  // the model cited, then released them with the run.
  expect(arc.citedCorrelationId).toBe(referenceOf(verified));
  expect(arc.storedAtReport?.rows).toEqual([...expected.rows]);
  expect(arc.stillStoredAfterRun).toBe(false);

  // Beat 5: the report's claim cites the artifact this run produced, by the id the
  // ledger records for it.
  const report = arc.events.find((event) => event.kind === "report-composed");
  expect(report && "claims" in report && report.claims).toHaveLength(1);
  expect(report && "claims" in report && report.claims[0]?.claim).toBe(REPORT_CLAIM);
  expect(report && "claims" in report && report.claims[0]?.evidence[0]).toEqual({
    source: "artifact",
    correlationId: referenceOf(verified),
  });
}
