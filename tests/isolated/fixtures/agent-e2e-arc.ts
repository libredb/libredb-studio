/**
 * The whole investigation arc of the agent's end-to-end suites (#329 T14): what drives one scripted investigation
 * against an engine that answers, and the assertions every arc is held to.
 *
 * The core suite (tests/isolated/agent-investigation-e2e.test.ts) drives it on provider packages' SQL engines. Every
 * arc shares this module rather than a copy so that every engine's arc is asserted by the same `expectTheWholeArc`; a
 * test file cannot import another test file, since its top level would run with it.
 *
 * A fixture states the engine its run reaches: the run reaches a provider package's engine through its read-only
 * metadata and statement sessions (`readOnlyMetadataSession`, `readOnlyStatementSession` in
 * src/lib/api/editor-provider.ts) for the actor's role.
 *
 * Nothing here registers a `mock.module`: a module mock is process-wide, and this module must not add to what a file
 * importing it shares its process with.
 */
import { randomUUID } from "node:crypto";
import { expect } from "bun:test";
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
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { QueryResult } from "@/lib/types";
import { chatToolCallStream, type FetchDouble } from "./agent-transport";
import { ledgerFolder, localWorldAt } from "../../helpers/local-world";

// An admin, because an engine that opens a host file opens it only for a trusted requester (#1523), and an arc on such
// an engine opens on an inline connection; the other arcs read no file-access posture, so the role changes nothing there.
const ACTOR: AgentRunActor = { sessionId: "sess_e2e", role: "admin" };

const OBJECTIVE = "Which order statuses dominate the orders table?";

/** Connections are dated from a fixed instant; nothing in the arc reads it. */
export const TIME = new Date(0);

// ─── the scripted model ─────────────────────────────────────────────────────

interface Turn {
  readonly body: Record<string, unknown>;
  readonly transcript: string;
}

/** A model whose every turn is a function of what it was actually sent. */
function scriptedModel(...turns: readonly ((turn: Turn) => Response | Promise<Response>)[]): {
  fetch: FetchDouble;
  turns: Turn[];
} {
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
 * The name of the LAST read whose result is in the transcript: the one the model just
 * received, which is the artifact a report about it has to cite. Taken from the
 * transcript the way a model would have to take it: `r2`, in the sentence that hands it over.
 */
function lastResultIn(transcript: string): string {
  const matches = [...transcript.matchAll(/(?:artifact |\\n)(r[1-9]\d*)[.:]/g)].map((match) => match[1]!);
  if (matches.length === 0) throw new Error(`no artifact reference in the transcript: ${transcript.slice(0, 400)}`);
  return matches[matches.length - 1]!;
}

const REPORT_CLAIM = "Paid is the dominant order status.";

// ─── one process's view of a run ────────────────────────────────────────────

/** How a fixture's run reaches the database; see the module's docblock. */
type ArcArm = { readonly kind: "package"; readonly engine: EngineRecord };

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
  readonly status: string;
  readonly stopReason: string;
  readonly turns: number;
  readonly events: readonly AgentRunEvent[];
  readonly transcripts: readonly string[];
  /** The id the model cited, read out of the transcript as a model would have to. */
  readonly citedResult: string;
  /** What the run's artifact store HELD under that name's correlation id when the report was composed. */
  readonly storedAtReport: QueryResult | null;
  /** What it holds once the run has ended: the same rows, for up to an hour (`releaseExecutionRun`). */
  readonly storedAfterRun: QueryResult | null;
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
 * The ledger is a real `@workflow/world-local` over a real temporary directory from
 * tests/helpers/local-world.ts, which the caller's `releaseLedgerFolders` closes and
 * removes; the budget tracker, artifact store, deadline and repair ledger are this drive's own, as
 * they are in production.
 */
export async function driveArc(fixture: Fixture): Promise<Arc> {
  const store = new AgentRunStore({
    world: localWorldAt(ledgerFolder("agent-e2e-ledger-")),
  });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 32 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });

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
    sessions: packageSessions(fixture.connection, arm.engine),
  };

  const run = await service.start({
    mode: "agent",
    actor: ACTOR,
    connectionId: fixture.connection.id,
    objective: OBJECTIVE,
  });

  // The report turn is the one point from which the run's artifact store can be read WHILE the run is live. Reading it
  // here is what makes "stored artifacts" an observation rather than an inference from the reference the ledger kept.
  let citedResult = "";
  let storedAtReport: QueryResult | null = null;
  const storedRows = async (name: string): Promise<QueryResult | null> => {
    const events = (await store.read(run.runId))?.record.events ?? [];
    const step = events.find((event) => event.kind === "tool-completed" && event.resultId === name);
    return step === undefined ? null : (artifacts.get(referenceOf(step), Date.now())?.value ?? null);
  };
  const composesReport = async (turn: Turn): Promise<Response> => {
    citedResult = lastResultIn(turn.transcript);
    storedAtReport = await storedRows(citedResult);
    return chatToolCallStream(
      "compose_report",
      JSON.stringify({
        claims: [{ claim: REPORT_CLAIM, evidence: [{ source: "artifact", correlationId: citedResult }] }],
      }),
      "call_report",
    );
  };

  const script = scriptedModel(
    callsTool("run_read_query", { sql: fixture.failingSql, rationale: "count the orders by status" }, "call_draft"),
    callsTool("describe_tables", { tables: ["orders"] }, "call_schema"),
    callsTool("run_read_query", { sql: fixture.repairedSql, rationale: "the table is named orders" }, "call_repair"),
    composesReport,
  );

  const result = await runInvestigation(run.runId, {
    service,
    model: await modelOver(script.fetch),
    resources,
  });

  if (result.stopReason === null) {
    throw new Error(`run ${run.runId} was ${result.status} from outside its loop mid-e2e`);
  }

  const view = await store.read(run.runId);
  if (!view) throw new Error(`run ${run.runId} has no ledger`);

  return {
    runId: result.runId,
    status: result.status,
    stopReason: result.stopReason,
    turns: result.turns,
    events: view.record.events,
    transcripts: script.turns.map((turn) => turn.transcript),
    citedResult,
    storedAtReport,
    storedAfterRun: await storedRows(citedResult),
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
  "schema-looked-up",
  // Beat 3: the description of the table, answered from the captured inventory, which is no step of the run.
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
  /** The table as `describe_tables` writes it, in the types that engine's catalog reported. */
  readonly described: string;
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
  return event !== undefined && "artifact" in event && event.artifact !== undefined
    ? event.artifact.correlationId
    : "(no artifact)";
}

export function expectTheWholeArc(arc: Arc, expected: ArcExpectation): void {
  expect(arc.status).toBe("succeeded");
  expect(arc.stopReason).toBe("report-composed");
  expect(arc.turns).toBe(4);
  expect(kindsOf(arc.events)).toEqual(ARC_LEDGER);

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
  expect(arc.transcripts[0]).toContain("\\nview paid_orders(");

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
  expect(completions).toHaveLength(1);
  const [verified] = completions;

  // Beat 3: the description the repair was informed by, answered from the captured inventory. The fence names the
  // tool, and content alone would not do: the schema block of the first request describes the same table. The answer
  // is no step of the run, so the ledger holds the draft that failed and the one that worked, and nothing between.
  expect(arc.transcripts[2]).toContain(`operation describe_tables; reference ${snapshot?.fingerprint}`);
  expect(arc.transcripts[2]?.split("operation describe_tables")[1]).toContain(expected.described);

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
  expect(arc.transcripts[3]).toContain("reference r1]");

  // …and the run's artifact store held them while the run was live, under the name
  // the model cited, and holds them after it.
  expect(arc.citedResult).toBe("r1");
  expect(arc.storedAtReport?.rows).toEqual([...expected.rows]);
  expect(arc.storedAfterRun?.rows).toEqual([...expected.rows]);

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
