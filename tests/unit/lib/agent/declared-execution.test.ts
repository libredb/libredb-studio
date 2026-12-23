/**
 * Agent mode offers and executes a curated reading a provider package's engine's statement language states as data
 * (src/lib/agent/languages/declared-execution.ts, through the run loop's dispatch in src/lib/agent/investigation.ts):
 * the reading's workflow is offered `run_read_query`, the reading's tool and `compose_report`; a call of the tool is
 * parsed by the input composed from the reading's fields before anything else, then runs through the one audited call
 * (policy, charge, deadline, repair ledger, artifact) on the engine's read-only statement session, through the agent
 * reading facade and the host core's agent reading call; its rows reach the model inside the database content fence;
 * a refusal of the reading is stored by its declared code and told in its declared sentence; past the reading's own row
 * ceiling or the run's bytes it is refused in the reading's own advice; a step writes the declared evidence event; a
 * narrowed run stops keeping the tool after three readings; and the run is judged by the reading's declared goal rule.
 *
 * The packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), which installs their catalog; each engine states a planted language with
 * a curated reading (tests/helpers/declared-agent-language.ts) its register row grants by the data's digest, and each
 * package function calls the hook the case sets. A drive is the real `runInvestigation` over a real ledger in a scratch
 * directory and a scripted model. Paths are built with `path.join` and no file mode, link or line ending is read, so
 * every platform takes the same steps; no case awaits a timer; every password and marker is generated at run time.
 */
import { providerError } from "@libredb/provider-sdk/errors";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ConnectionError } from "@/lib/db/errors";
import { randomUUID } from "node:crypto";
import type { AgentReadingRequest, OpenContext } from "@libredb/provider-sdk/calls";
import {
  type AgentCuratedReading,
  type ComposedAgentCuratedReading,
  composeStatementLanguageData,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { persistedRunFacts, workflowAvailability } from "@/lib/agent/agent-manifest";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { engineAuthor } from "@/lib/db/operations/provider-text";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { verifyRunGoal } from "@/lib/agent/goal-verifier";
import { runInvestigation } from "@/lib/agent/investigation";
import { declaredAgentLanguages } from "@/lib/agent/languages/declared-client";
import { declaredReadingTool } from "@/lib/agent/languages/declared-execution";
import { composeDeclaredReadings, declaredShortfallNotice } from "@/lib/agent/languages/declared-readings";
import { fillAgentText } from "@/lib/agent/languages/declared-words";
import { composeDeclaredGoalRules } from "@/lib/agent/languages/declared-verifiers";
import { servedAvailabilityTables, servedClientPacks } from "@/lib/agent/languages/server";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import { agentToolDefinition, selectAgentTools, type AgentToolContext } from "@/lib/agent/tools";
import type {
  AgentArtifactReference,
  AgentDeclaredEvidenceKind,
  AgentRunEvent,
  AgentRunWorkflowType,
} from "@/lib/agent/types";
import { UNTRUSTED_CONTENT_END } from "@/lib/ai/untrusted-content";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { resolveAgentAvailability } from "@/lib/agent/config";
import { readOnlyStatementSession } from "@/lib/api/editor-provider";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { clearProviderCache } from "@/lib/db/factory";
import { type EngineConnection, type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { acmereadCardData, acmereadReadingData } from "../../../helpers/declared-agent-language";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages, type SessionPackage, setHooks } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import {
  answersProse,
  callsTool,
  modelOver,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "../../../isolated/fixtures/agent-scripted-model";
import { chatToolCallStream } from "../../../isolated/fixtures/agent-transport";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../../helpers/local-world";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/** The planted language and engine; the reading is `acmereadReading`'s, its ceiling 50 rows. */
const LANGUAGE = "acmeexecread";
const ENGINE = "acmeexecreading";
/** A second language whose reading takes the same tool name, its ceiling 300 rows, and its engine. */
const OTHER_LANGUAGE = "acmeexecother";
const OTHER_ENGINE = "acmeexecotherreading";

const DATA = acmereadReadingData(LANGUAGE, "run_acmeexecread_read");
const OTHER_DATA = (() => {
  const data = acmereadReadingData(OTHER_LANGUAGE, "run_acmeexecother_read");
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const [reading] = agent.readings as readonly AgentCuratedReading[];
  return { ...data, agent: { ...agent, readings: [{ ...(reading as AgentCuratedReading), rowCeiling: 300 }] } };
})();
const READING = statedReading(DATA);
/**
 * A third language, whose request form names the package's reader `readAcmeRequest`, and whose reading takes a request
 * field `command` in place of the filter, and its engine.
 */
const REQUEST_LANGUAGE = "acmeexecreq";
const REQUEST_ENGINE = "acmeexecrequest";
const REQUEST_DATA = (() => {
  const data = acmereadReadingData(REQUEST_LANGUAGE, "run_acmeexecreq_read");
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const [reading] = agent.readings as readonly AgentCuratedReading[];
  const withheld = { code: "withheld-topic", sentence: `The topic is withheld ${randomUUID()}.` };
  return {
    ...data,
    agent: {
      ...agent,
      request: {
        ...agent.request,
        reader: "readAcmeRequest",
        readerRefusals: { failed: { code: "unreadable", sentence: "Unreadable." }, answered: [withheld] },
      },
      readings: [
        {
          ...(reading as AgentCuratedReading),
          input: [
            { name: "space", kind: "dnsLabel", required: true },
            { name: "command", kind: "request", required: false },
          ],
        },
      ],
    },
  } as NonNullable<StatementLanguageData>;
})();

/** The one curated reading `data` states, as the server catalog composes it. */
function statedReading(data: NonNullable<StatementLanguageData>): ComposedAgentCuratedReading {
  const [reading] = composeStatementLanguageData(data).agent?.readings ?? [];
  if (reading === undefined) throw new Error(`${data.name} states no curated reading`);
  return reading;
}

/** The engine edit that states `data` and requests its language. */
const statesLanguage =
  (data: NonNullable<StatementLanguageData>) => (engine: Record<string, Record<string, unknown>>) => {
    engine.agent = { statementLanguage: data.name };
    withStatementLanguageData(engine as never, data);
  };
const packageOf = (name: string, engine: string, data: NonNullable<StatementLanguageData>): SessionPackage => ({
  name,
  engine,
  honours: ["readOnly"],
  offered: ["agent.reading"],
  edit: statesLanguage(data),
});
/** The register row of `engine`: agent execution, and its language granted by the digest of the data it declares. */
const rowOf = (engine: string, data: NonNullable<StatementLanguageData>) => ({
  agentExecution: true,
  readRootsRequired: false,
  deniedFileAccessRefusal: null,
  statementLanguage: data.name,
  languageSha256: declaredLanguageSha256(
    admittedManifest(engine, statesLanguage(data), ["readOnly"], (manifest) => {
      (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
    }),
  ),
});

const providers = scratchDirectory("studio-declared-execution-");
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [
      packageOf("acme-exec-reading", ENGINE, DATA),
      packageOf("acme-exec-other", OTHER_ENGINE, OTHER_DATA),
      packageOf("acme-exec-request", REQUEST_ENGINE, REQUEST_DATA),
    ],
    {
      [ENGINE]: rowOf(ENGINE, DATA),
      [OTHER_ENGINE]: rowOf(OTHER_ENGINE, OTHER_DATA),
      [REQUEST_ENGINE]: rowOf(REQUEST_ENGINE, REQUEST_DATA),
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
  expect(await releaseLedgerFolders()).toEqual([]);
});

/** What the package was called with in one case. */
interface Seen {
  readonly opens: OpenContext[];
  readonly readings: AgentReadingRequest[];
  readonly executes: unknown[];
}

/** Hooks of `engine`'s package recording every open, reading and execute, each reading answered by `answer`. */
function hooksOf(engine: string, answer: (request: AgentReadingRequest) => unknown): Seen {
  const seen: Seen = { opens: [], readings: [], executes: [] };
  setHooks(engine, {
    open: (ctx) => {
      seen.opens.push(ctx as OpenContext);
      return Promise.resolve({ handle: { session: randomUUID() } });
    },
    close: () => Promise.resolve(),
    execute: (_handle, request) => {
      seen.executes.push(request);
      return Promise.resolve({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false });
    },
    reading: (_handle, request) => {
      seen.readings.push(request as AgentReadingRequest);
      return Promise.resolve(answer(request as AgentReadingRequest));
    },
  });
  return seen;
}

/** A reading's answer of `count` rows of one widget column and one count column. */
const rowsAnswer = (count: number, widget = "w") => ({
  kind: "rows",
  columns: [{ name: "widget", type: "text" }, { name: "count" }],
  rows: Array.from({ length: count }, (_, index) => [`${widget}${index}`, index]),
});

/** A connection of `engine` with its own id and a generated password. */
function connectionOf(engine: string): EngineConnection {
  return {
    id: `seed:${randomUUID()}`,
    name: "Acme",
    type: engine,
    host: "exec.local",
    password: randomUUID(),
    createdAt: new Date(0),
  } as EngineConnection;
}

/**
 * The context of one call of a run of `workflowType` in `language` on `engine`, built as the drive builds it: the
 * engine's facts from its record, its read-only statement session over the real opener, and an acquirer that fails
 * the case if called.
 */
async function contextOf(
  engine: string,
  language: string,
  workflowType: AgentRunWorkflowType = "database-assessment",
): Promise<{ context: AgentToolContext; record: EngineRecord }> {
  const record = servedEngineRecord(engine);
  const connection = connectionOf(engine);
  const { capabilities, labels } = agentEngineDeclarations(record);
  const context: AgentToolContext = {
    runId: `run-${randomUUID()}`,
    modelId: "unmeasured-model-for-tests",
    mode: "agent",
    workflowType,
    statementLanguage: language as never,
    engine,
    actor: { sessionId: "session-1", role: "user" },
    connection,
    capabilities,
    labels,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope(connection.id),
    tracker: new ExecutionBudgetTracker(),
    artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 }),
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS[workflowType].policy.budgets.maxTotalRunMs * 2, () => 1_000),
    repairs: new AgentRepairLedger(),
    sessions: {
      metadataTree: () => Promise.reject(new Error("a reading opens no metadata session: a test defect")),
      monitoring: () => Promise.reject(new Error("a reading opens no monitoring session: a test defect")),
      composedStatements: () => Promise.reject(new Error("a reading opens no composed session: a test defect")),
      readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, record),
    },
    clock: () => 1_000,
  };
  return { context, record };
}

/** The reading tool of `language` named `sample_widgets`, which every planted language here states. */
function sampleTool(language: string) {
  const tool = declaredReadingTool(language as never, "sample_widgets");
  if (tool === undefined) throw new Error(`${language} states no reading tool named sample_widgets`);
  return tool;
}

/**
 * One drive of a run of the reading's workflow on `ENGINE` with `turns`: its events and the turns the model was sent.
 * A run given `prior` events holds them on its ledger before the drive starts, as a resumed run does.
 */
async function drive(turns: readonly ScriptedTurn[], prior: readonly AgentRunEvent[] = []) {
  forgetHeldSnapshots();
  const dataDir = ledgerFolder("declared-execution-");
  const record = servedEngineRecord(ENGINE);
  const connection = connectionOf(ENGINE);
  const { capabilities, labels } = agentEngineDeclarations(record);
  const store = new AgentRunStore({ world: localWorldAt(dataDir) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const availability = workflowAvailability("agent", "database-assessment", record, servedAvailabilityTables());
  if (!availability.open) throw new Error(`the reading's workflow does not open: ${JSON.stringify(availability)}`);
  const run = await service.start({
    mode: "agent",
    workflowType: "database-assessment",
    ...persistedRunFacts("agent", "database-assessment", ENGINE, availability),
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: connection.id,
    objective: "How healthy are the widgets of space w1?",
  });
  if (prior.length > 0) await service.markRunning(run.runId);
  // oxlint-disable-next-line no-await-in-loop -- a ledger is appended to one event after the one before.
  for (const event of prior) await store.appendEvent(run.runId, event);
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
      deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS["database-assessment"].runDeadlineMs, () => 10_000),
      repairs: new AgentRepairLedger(),
      sessions: {
        metadataTree: () => Promise.reject(new Error("no metadata session in this drive")),
        monitoring: () => Promise.reject(new Error("no monitoring session in this drive")),
        composedStatements: () => Promise.reject(new Error("no composed session in this drive")),
        readOnlyStatements: () => readOnlyStatementSession({ role: "user" }, connection, record),
      },
    },
  }).catch(() => undefined);
  const view = await store.read(run.runId);
  if (!view) throw new Error(`run ${run.runId} has no ledger`);
  return { record: view.record, events: view.record.events, turns: script.turns };
}

/**
 * A report whose one claim cites the artifact the run was handed last (`Stored as artifact <id>`): the planted texts
 * carry generated markers, so the first id of a transcript is no artifact.
 */
const reportOnStored =
  (claim: string): ScriptedTurn =>
  (turn: Turn): Response => {
    const stored = [...turn.transcript.matchAll(/Stored as artifact (r[1-9]\d*)/g)].at(-1)?.[1];
    if (stored === undefined) throw new Error("the run was handed no artifact to cite");
    const evidence = [{ source: "artifact", correlationId: stored }];
    return chatToolCallStream("compose_report", JSON.stringify({ claims: [{ claim, evidence }] }), "call_report");
  };

/** The tool names a scripted turn was offered. */
const offeredIn = (turn: { body: { tools?: unknown } } | undefined): string[] =>
  ((turn?.body.tools ?? []) as { function?: { name?: string } }[]).map((entry) => entry.function?.name ?? "");

describe("a package engine's declared curated reading", () => {
  test("a package engine's declared curated reading is offered and executed through the audited call", async () => {
    // The offer: the reading's workflow on the language offers the declared read, the reading's tool and the report.
    const language = LANGUAGE as never;
    const tools = selectAgentTools({ mode: "agent", workflowType: "database-assessment", statementLanguage: language });
    expect<readonly string[]>(tools.map((tool) => tool.name)).toEqual([
      "run_read_query",
      "sample_widgets",
      "compose_report",
    ]);
    expect(tools[0]).toBe(agentToolDefinition(language, "investigation", "run_read_query"));
    const offered = tools[1];
    expect<string | undefined>(offered?.operationId).toBe(`${LANGUAGE}.sample.read`);
    expect(offered?.description).toBe(READING.tool.description as string);
    expect(offered?.inputSchema).toBe(sampleTool(LANGUAGE).input);
    expect<string | undefined>(servedClientPacks()[language]?.variants["database-assessment"]?.verifier).toBe(
      READING.goal.verifier,
    );

    // The execution, driven by the run loop: one call of the package with the parsed input, the reading's ceiling and
    // the run's bytes; the step settles completed under the reading's operation, and the declared event is written.
    const seen = hooksOf(ENGINE, () => rowsAnswer(2));
    const { events } = await drive([
      callsTool("sample_widgets", { space: "w1", filter: "Big" }),
      answersProse("Nothing more."),
    ]);
    expect(seen.readings).toEqual([
      { reading: "sample", input: { space: "w1", filter: "Big" }, maxRows: 50, maxBytes: 262_144 },
    ]);
    const completed = events.find((event) => event.kind === "tool-completed");
    if (completed?.kind !== "tool-completed") throw new Error("no step completed");
    expect(completed.artifact.operationId).toBe(`${LANGUAGE}.sample.read`);
    expect(completed.artifact.summary.rowCount).toBe(2);
    expect<unknown>(events.filter((event) => event.kind === "declared-evidence")).toEqual([
      {
        kind: "declared-evidence",
        atMs: expect.any(Number),
        event: "widgets-sampled",
        artifact: completed.artifact,
        values: { space: "w1", filter: "Big" },
      },
    ]);
  });

  test("a model-written input outside the stated schema is refused before the package is called", async () => {
    const seen = hooksOf(ENGINE, () => rowsAnswer(1));
    const tool = sampleTool(LANGUAGE);
    const marker = randomUUID();
    for (const input of [
      { space: "w1", other: marker },
      { filter: marker },
      { space: "Bad_Label" },
      { space: "w1", filter: "   " },
      { space: "w1", filter: "x".repeat(257) },
      { space: "w1", filter: `a\u202e${marker}` },
      { space: "w1", filter: `a\u2028${marker}` },
    ]) {
      const { context } = await contextOf(ENGINE, LANGUAGE);
      const outcome = await tool.run(context, input);
      expect(outcome.kind, JSON.stringify(input)).toBe("unavailable");
      if (outcome.kind === "unavailable") {
        expect(outcome.reasonCode).toBe("INVALID_TOOL_INPUT");
        expect(outcome.modelText).not.toContain(marker);
      }
      expect(context.tracker.usage(context.runId).executedStatements).toBe(0);
    }
    expect(seen.opens).toEqual([]);
    expect(seen.readings).toEqual([]);
  });

  test("an answer past the ceiling is refused in the reading's own advice and nothing is kept", async () => {
    hooksOf(ENGINE, () => ({ kind: "over-ceiling" }));
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const outcome = await sampleTool(LANGUAGE).run(context, { space: "w1" });
    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "reading-refused", reasonCode: "READING_OVER_BUDGET" },
      modelText: "That sample holds more than 50 rows, so none of it was kept.",
    });
    expect(context.artifacts.size).toBe(0);
  });

  test("an answer past the run's bytes is refused in the reading's own byte advice", async () => {
    hooksOf(ENGINE, () => rowsAnswer(20, "x".repeat(20_000)));
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const outcome = await sampleTool(LANGUAGE).run(context, { space: "w1" });
    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "reading-refused", reasonCode: "READING_OVER_BUDGET" },
      modelText: "That sample holds more than the 262144 bytes this run may carry.",
    });
  });

  test("the reading's own ceiling stands over the run's row budget", async () => {
    const seen = hooksOf(OTHER_ENGINE, () => rowsAnswer(250));
    const { context } = await contextOf(OTHER_ENGINE, OTHER_LANGUAGE);
    expect(AGENT_WORKFLOW_BUDGETS["database-assessment"].policy.budgets.maxResultRows).toBe(200);
    const outcome = await sampleTool(OTHER_LANGUAGE).run(context, { space: "w1" });
    expect(seen.readings.map((request) => request.maxRows)).toEqual([300]);
    if (outcome.kind !== "completed") throw new Error(`expected rows, got ${JSON.stringify(outcome)}`);
    expect(outcome.artifact.summary.rowCount).toBe(250);
  });

  test("a declared refusal is stored by its code, told in its declared sentence, and writes its declared event", async () => {
    hooksOf(ENGINE, () => ({ kind: "refused", code: "SAMPLER_OFFLINE" }));
    const tool = sampleTool(LANGUAGE);
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const outcome = await tool.run(context, { space: "w2" });
    expect(outcome).toMatchObject({
      kind: "refused",
      refusal: { class: "reading-refused", reasonCode: "SAMPLER_OFFLINE" },
      modelText: READING.refusals[0]?.text as string,
    });
    if (outcome.kind !== "refused") throw new Error("not refused");
    expect<unknown>(tool.refused(outcome.refusal, { space: "w2" })).toEqual({
      kind: "declared-evidence",
      event: "sampler-offline",
      values: { space: "w2" },
    });

    // Through the run loop: the step settles refused and the declared event is on the ledger without an artifact.
    hooksOf(ENGINE, () => ({ kind: "refused", code: "SAMPLER_OFFLINE" }));
    const { events } = await drive([callsTool("sample_widgets", { space: "w2" }), answersProse("Nothing more.")]);
    expect<unknown>(events.filter((event) => event.kind === "declared-evidence")).toEqual([
      { kind: "declared-evidence", atMs: expect.any(Number), event: "sampler-offline", values: { space: "w2" } },
    ]);
    expect(events.some((event) => event.kind === "tool-refused")).toBe(true);
  });

  test("a reading whose read-only session the package fails to open ends as the package's open failure, quoting none of its words", async () => {
    const words = randomUUID();
    setHooks(ENGINE, { open: () => Promise.reject(new Error(words)), close: () => Promise.resolve() });
    const { context } = await contextOf(ENGINE, LANGUAGE);
    let thrown: unknown;
    try {
      await sampleTool(LANGUAGE).run(context, { space: "w1" });
    } catch (caught) {
      thrown = caught;
    }

    // A failure before the statement left is the drive's to answer, as every grounding read's is: the open's answer.
    expect(thrown).toBeInstanceOf(ConnectionError);
    expect((thrown as Error).message).toBe(
      "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
    );
    expect((thrown as Error).message).not.toContain(words);
  });

  test("the reading is made only on the engine's read-only statement session", async () => {
    const seen = hooksOf(ENGINE, () => rowsAnswer(1));
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const outcome = await sampleTool(LANGUAGE).run(context, { space: "w1" });
    expect(outcome.kind).toBe("completed");
    expect(seen.opens).toHaveLength(1);
    expect(seen.opens[0]?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    expect(seen.readings).toHaveLength(1);
  });

  test("the reading's rows reach the model inside the database content fence, its column names with them", async () => {
    const column = `col ${UNTRUSTED_CONTENT_END} ${randomUUID()}`;
    const cell = `cell ${UNTRUSTED_CONTENT_END} ${randomUUID()}`;
    hooksOf(ENGINE, () => ({ kind: "rows", columns: [{ name: column, type: "text" }], rows: [[cell]] }));
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const outcome = await sampleTool(LANGUAGE).run(context, { space: "w1" });
    if (outcome.kind !== "completed") throw new Error(`expected rows, got ${JSON.stringify(outcome)}`);
    const text = outcome.modelText;
    // One fence: its header names the relaying package, its body carries every row and column name neutralised.
    expect(text.split(UNTRUSTED_CONTENT_END)).toHaveLength(2);
    const [outside, ...rest] = text.split("\n");
    expect(outside).not.toContain(column.slice(4, 20));
    expect(rest.join("\n")).toContain(engineAuthor(servedEngineRecord(ENGINE)));
    const body = text.slice(text.indexOf("\n") + 1, text.lastIndexOf(UNTRUSTED_CONTENT_END));
    expect(body).toContain(column.slice(column.length - 36));
    expect(body).toContain(cell.slice(cell.length - 36));
    expect(body.includes(UNTRUSTED_CONTENT_END)).toBe(false);
  });

  test("governance holds agent mode off for a package engine that states a reading", async () => {
    const previous = process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_SOURCE = "postgres";
    try {
      expect(servedEngineRecord(ENGINE).grants.agentExecution).toBe(true);
      expect(await resolveAgentAvailability()).toMatchObject({ available: false, reason: "GOVERNANCE_HOLD" });
    } finally {
      if (previous === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = previous;
    }
  });

  test("a declared reading's tool is dispatched by the run's own language", async () => {
    // Two languages state a reading under one tool name: a call in a run of either language reads that language's
    // package alone, at that reading's own ceiling.
    const mine = hooksOf(ENGINE, () => rowsAnswer(1));
    const other = hooksOf(OTHER_ENGINE, () => rowsAnswer(1));
    expect(sampleTool(LANGUAGE)).not.toBe(sampleTool(OTHER_LANGUAGE));
    const { context } = await contextOf(OTHER_ENGINE, OTHER_LANGUAGE);
    expect((await sampleTool(OTHER_LANGUAGE).run(context, { space: "w1" })).kind).toBe("completed");
    expect(mine.readings).toEqual([]);
    expect(other.readings.map((request) => request.maxRows)).toEqual([300]);
    // A name no reading of the run's language states is no declared tool.
    expect(declaredReadingTool(LANGUAGE as never, "gauge_widgets")).toBeUndefined();
    expect(declaredReadingTool(undefined, "sample_widgets")).toBeUndefined();
  });

  test("a reading whose input is a request admits it by the language's request form and reader before the package is called", async () => {
    const agent = REQUEST_DATA.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
    const form = agent.request as Extract<typeof agent.request, { kind: "json-object" }>;
    const withheld = form.readerRefusals?.answered[0];
    if (withheld === undefined) throw new Error("the planted reader answers no refusal");
    const read: string[] = [];
    const readings: AgentReadingRequest[] = [];
    setHooks(REQUEST_ENGINE, {
      open: () => Promise.resolve({ handle: { session: randomUUID() } }),
      close: () => Promise.resolve(),
      readAcmeRequest: (text) => {
        read.push(text as string);
        return (text as string).includes("offsets")
          ? { admitted: false, refusal: withheld.code }
          : { admitted: true, identity: "topics" };
      },
      reading: (_handle, request) => {
        readings.push(request as AgentReadingRequest);
        return Promise.resolve(rowsAnswer(1));
      },
    });
    const tool = sampleTool(REQUEST_LANGUAGE);
    const run = async (command: string) => {
      const { context } = await contextOf(REQUEST_ENGINE, REQUEST_LANGUAGE);
      return tool.run(context, { space: "w1", command });
    };

    // The form refuses it first, in its declared sentence: the reader and the package are never reached.
    const notARead = await run(JSON.stringify({ read: "nope" }));
    expect(notARead).toMatchObject({ kind: "unavailable", reasonCode: "INVALID_TOOL_INPUT" });
    expect(notARead.kind === "unavailable" && notARead.modelText).toContain(form.selector?.refusal.sentence as string);
    expect(read).toEqual([]);
    // The form admits it and the package's reader refuses it, in the language's declared sentence for its code.
    const offsets = JSON.stringify({ read: "offsets", topic: "orders" });
    const refused = await run(offsets);
    expect(refused).toMatchObject({ kind: "unavailable", reasonCode: "INVALID_TOOL_INPUT" });
    expect(refused.kind === "unavailable" && refused.modelText).toContain(withheld.sentence);
    expect(read).toEqual([offsets]);
    expect(readings).toEqual([]);
    // Both admit it: the reading is called with the request as the model wrote it, lines and all.
    const topics = '{\n  "read": "topics"\n}';
    expect((await run(topics)).kind).toBe("completed");
    expect(readings).toEqual([
      { reading: "sample", input: { space: "w1", command: topics }, maxRows: 50, maxBytes: 262_144 },
    ]);
  });

  test("a narrowed run stops holding the reading's tool after three readings", async () => {
    hooksOf(ENGINE, (request) => rowsAnswer(1, request.input.space as string));
    const read = (index: number) => callsTool("sample_widgets", { space: `s${index}` }, `call_${index}`);
    // The twelfth call with nothing reported narrows the run (its call ceiling), counted from before that call's
    // reading is recorded: its reading and the next two are the three.
    const { turns } = await drive([
      ...Array.from({ length: 14 }, (_, index) => read(index)),
      answersProse("Still nothing to report."),
    ]);
    expect(offeredIn(turns[11])).toEqual(["run_read_query", "sample_widgets", "compose_report", "read_result"]);
    // Narrowed: the reading's tool is kept beside the report until three readings since the narrowing.
    expect(offeredIn(turns[12]).sort()).toEqual(["compose_report", "read_result", "sample_widgets"]);
    expect(offeredIn(turns[13]).sort()).toEqual(["compose_report", "read_result", "sample_widgets"]);
    expect(offeredIn(turns[14])).toEqual(["compose_report", "read_result"]);
  });

  test("a held report is told the reading's own notice for a shortfall the reading states, and none for one it does not", () => {
    const none = READING.goal.shortfalls.none;
    if (none === undefined) throw new Error("the planted reading states no notice for a run that took no reading");
    expect(declaredShortfallNotice(LANGUAGE, none.id)).toBe(fillAgentText(none.notice, {}));
    // No reading of the language states this shortfall, so the drive falls to Studio's own notice for it.
    expect(declaredShortfallNotice(LANGUAGE, "no-plan-comparison")).toBeUndefined();
  });

  test("a reading called again with the same values is answered with the same rows and read once, and one outside its schema records no declared event", async () => {
    const seen = hooksOf(ENGINE, () => rowsAnswer(2));
    const { events, turns } = await drive([
      callsTool("sample_widgets", { space: "w1" }),
      callsTool("sample_widgets", { space: "w1" }),
      callsTool("sample_widgets", { space: "Bad_Label" }),
      answersProse("Nothing more."),
    ]);

    expect(seen.readings).toHaveLength(1);
    expect(events.filter((event) => event.kind === "declared-evidence")).toHaveLength(1);
    const told = turns.map((turn) => {
      const last = ((turn.body.messages ?? []) as unknown[]).at(-1) as { role?: string; content?: string } | undefined;
      return last?.role === "tool" ? (last.content ?? "") : "";
    });
    expect(told[1]).toStartWith("r1: 2 rows.\n");
    expect(told[2]).toBe(told[1]?.replace(/CONTENT: .*?, 2 row/, "CONTENT: stored result, 2 row") as string);
    expect(told[3]).toStartWith("The arguments did not match the shape this tool declares, so nothing was done.");
  });

  test("a refused reading called again with the same values is answered from the ledger and sends nothing", async () => {
    const seen = hooksOf(ENGINE, () => ({ kind: "refused", code: "SAMPLER_OFFLINE" }));
    const { events, turns } = await drive([
      callsTool("sample_widgets", { space: "w2" }),
      callsTool("sample_widgets", { space: "w2" }, "call_2"),
      answersProse("Nothing more."),
    ]);

    expect(seen.readings).toHaveLength(1);
    expect(events.filter((event) => event.kind === "tool-refused")).toHaveLength(1);
    expect(events.filter((event) => event.kind === "declared-evidence")).toHaveLength(1);
    const last = ((turns[2]?.body.messages ?? []) as { role?: string; content?: string }[]).at(-1);
    expect(last?.role).toBe("tool");
    expect(last?.content).toStartWith("This exact call was already made in this run. Step ");
    expect(last?.content).toContain("SAMPLER_OFFLINE");
  });

  test("a resumed run is told each declared event its ledger holds in the reading's own words", async () => {
    hooksOf(ENGINE, () => rowsAnswer(1));
    const { turns } = await drive(
      [answersProse("Nothing more.")],
      [
        {
          kind: "declared-evidence",
          atMs: 1,
          event: "sampler-offline" as AgentDeclaredEvidenceKind,
          values: { space: "w9" },
        },
      ],
    );

    const told = JSON.stringify(turns[0]?.body.messages ?? []);
    expect(told).toContain("No sampler answers in space w9.");
  });

  test("a reading its ledger holds as invoked and never settled is not read again, and the run is told it is indeterminate", async () => {
    // The step a call of these values is: what a first drive invoked it as.
    hooksOf(ENGINE, () => rowsAnswer(1));
    const first = await drive([callsTool("sample_widgets", { space: "w1" }), answersProse("Nothing more.")]);
    const invoked = first.events.find((event) => event.kind === "tool-invoked");
    if (invoked?.kind !== "tool-invoked") throw new Error("the first drive invoked no reading");

    // A drive that died after invoking it: the ledger holds the invocation and no settlement.
    const seen = hooksOf(ENGINE, () => rowsAnswer(1));
    const { events, turns } = await drive(
      [callsTool("sample_widgets", { space: "w1" }), answersProse("Nothing more.")],
      [{ ...invoked, atMs: 1 }],
    );

    expect(seen.readings).toEqual([]);
    expect(events.filter((event) => event.kind === "declared-evidence")).toEqual([]);
    // The call's own answer, the last message the next turn was sent.
    const messages = (turns[1]?.body.messages ?? []) as { role?: string; content?: string }[];
    expect(messages.at(-1)).toMatchObject({
      role: "tool",
      content: `Step ${invoked.stepId} (sample_widgets) was started before this run was interrupted and its outcome was never recorded, so whether it reached the database cannot be known. It will not be repeated. Draft a different call if you still need what it would have produced.`,
    });
  });

  test("a reading past the run's repair attempts is not read, told the budget is spent, and writes no declared event", async () => {
    // Each failed reading is a database error, which costs one repair attempt.
    const seen = hooksOf(ENGINE, () => {
      throw providerError("query", { message: "the sampler table is locked" });
    });
    const { events, turns } = await drive([
      callsTool("sample_widgets", { space: "w1" }),
      callsTool("sample_widgets", { space: "w2" }),
      callsTool("sample_widgets", { space: "w3" }),
      callsTool("sample_widgets", { space: "w4" }),
      answersProse("Nothing more."),
    ]);

    expect(seen.readings.map((request) => request.input)).toEqual([{ space: "w1" }, { space: "w2" }, { space: "w3" }]);
    expect(events.filter((event) => event.kind === "tool-refused")).toHaveLength(4);
    expect(events.filter((event) => event.kind === "declared-evidence")).toEqual([]);
    const messages = (turns[4]?.body.messages ?? []) as { role?: string; content?: string }[];
    expect(messages.at(-1)).toMatchObject({
      role: "tool",
      content:
        "This run has used all of its repair attempts. Stop drafting statements and report what has been established.",
    });
  });

  test("two inputs differing in case are two reads", async () => {
    // A refused reading is recorded in the repair ledger so the identical reading is not asked for twice; one whose
    // value differs only in case is another reading, and reaches the package.
    const seen = hooksOf(ENGINE, () => ({ kind: "refused", code: "SAMPLER_OFFLINE" }));
    const { context } = await contextOf(ENGINE, LANGUAGE);
    const tool = sampleTool(LANGUAGE);
    expect((await tool.run(context, { space: "w1", filter: "big" })).kind).toBe("refused");
    expect((await tool.run(context, { filter: "big", space: "w1" })).kind).toBe("unavailable");
    expect((await tool.run(context, { space: "w1", filter: "BIG" })).kind).toBe("refused");
    expect(seen.readings.map((request) => request.input.filter)).toEqual(["big", "BIG"]);
  });

  test("a run of the reading's workflow is judged by the declared rule", async () => {
    hooksOf(ENGINE, () => rowsAnswer(3));
    const read = await drive([
      callsTool("sample_widgets", { space: "w1" }),
      reportOnStored("The widgets were sampled."),
    ]);
    expect<string | undefined>(read.record.verifier).toBe(READING.goal.verifier);
    expect(verifyRunGoal({ ...read.record, status: "succeeded" }, servedClientPacks())).toMatchObject({
      outcome: "answered",
      verifier: READING.goal.verifier,
    });

    // The same ledger without the declared event the reading wrote: the report cites a read, and no reading is held.
    const unread = {
      ...read.record,
      status: "succeeded" as const,
      events: read.events.filter((e) => e.kind !== "declared-evidence"),
    };
    expect(verifyRunGoal(unread, servedClientPacks())).toMatchObject({
      outcome: "unanswered",
      unmet: ["no-widget-sample"],
    });
  });

  test("the cited bar counts a card citing the reading, and a card citing none falls short", () => {
    // The gauge reading is judged on the cited bar, and the language's card names it.
    const languages = declaredAgentLanguages(
      [composeStatementLanguageData(acmereadCardData("acmeexeccited", "run_acmeexeccited_read"))],
      [],
    );
    const [declared] = composeDeclaredReadings(languages);
    if (declared === undefined) throw new Error("the carded language states no reading");
    const rule = composeDeclaredGoalRules([declared], () => false).get(declared.verifier);
    if (rule === undefined) throw new Error("the cited reading composed no rule");

    const gauge = (rows: number): AgentArtifactReference => ({
      correlationId: `corr-${randomUUID()}`,
      runId: "run-cited",
      operationId: "acmeexeccited.gauge.read",
      summary: { rowCount: rows, columnNames: ["widget"], elapsedMs: 1 },
    });
    const read = gauge(2);
    const other = gauge(1);
    const held: AgentRunEvent[] = [
      { kind: "tool-completed", atMs: 1, stepId: "s1", artifact: read },
      { kind: "declared-evidence", atMs: 2, event: declared.evidence, artifact: read, values: { space: "w1" } },
      { kind: "tool-completed", atMs: 3, stepId: "s2", artifact: other },
    ];
    const cite = (artifact: AgentArtifactReference) =>
      [{ source: "artifact" as const, correlationId: artifact.correlationId }] as const;
    const card = (artifact: AgentArtifactReference): AgentRunEvent =>
      ({
        kind: "recommendation",
        atMs: 4,
        change: "resize",
        space: "w1",
        ownerKind: "Deployment",
        current: { limits: {} },
        rationale: "The gauge reads low.",
        evidence: cite(artifact),
      }) as unknown as AgentRunEvent;
    const report = (artifact: AgentArtifactReference): AgentRunEvent => ({
      kind: "report-composed",
      atMs: 5,
      claims: [{ claim: "The widgets were gauged.", evidence: cite(artifact) }],
    });
    const judged = (events: readonly AgentRunEvent[]) =>
      rule({ status: "succeeded", events } as unknown as Parameters<typeof rule>[0]);

    // A card citing the reading answers the bar, whatever the report cites.
    expect(judged([...held, card(read), report(other)])).toEqual([]);
    // A card citing no reading falls short, even beside a report that cites one: the card is the run's answer.
    expect<readonly string[]>(judged([...held, card(other), report(read)])).toEqual(["no-gauge-cited"]);
    // With no card, the report's claims decide, as before the card was offered.
    expect(judged([...held, report(read)])).toEqual([]);
    expect<readonly string[]>(judged([...held, report(other)])).toEqual(["no-gauge-cited"]);
    // A recommendation under another word is no card of the language's and is not counted.
    const foreign = { ...(card(other) as object), change: "index", statement: "CREATE INDEX i ON t (c)" };
    expect(judged([...held, foreign as AgentRunEvent, report(read)])).toEqual([]);
  });
});
