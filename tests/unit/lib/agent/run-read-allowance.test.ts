import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type CallContext,
  type ExecuteAnswer,
  type ExecuteRequest,
  type ReadAllowance,
  rowsSource,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { createLocalWorld } from "@workflow/world-local";
import { persistedRunFacts } from "@/lib/agent/agent-manifest";
import {
  connectionIdentity,
  fingerprintInventory,
  forgetHeldSnapshots,
  holdSnapshotForConnection,
} from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_RUN_READ_ALLOWANCE, AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { runInvestigation } from "@/lib/agent/investigation";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import type {
  AgentContextSnapshot,
  AgentInventory,
  AgentRunEvent,
  AgentRunMode,
  AgentRunWorkflowType,
  AgentToolRefusal,
} from "@/lib/agent/types";
import { UNTRUSTED_PROVIDER_TEXT_BEGIN, UNTRUSTED_PROVIDER_TEXT_END } from "@/lib/agent/untrusted-content";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import { engineAuthor } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import { rowBudgetSentence } from "@/lib/db/read-only-budget";
import { READ_ALLOWANCE_PREFIX } from "@/lib/db/read-allowance";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import {
  answersProse,
  callsTool,
  modelOver,
  promptText,
  type ScriptedTurn,
  scriptedModel,
  type Turn,
} from "../../../isolated/fixtures/agent-scripted-model";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { workflowAvailability } from "../../../helpers/bundled-agent-registry";
import { servingCommittedPackagesWithFunctions } from "../../../helpers/committed-package-catalog";
import { packageEngineRun } from "../../../helpers/planted-sql-overlay";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The run read allowance, driven through the real loop on PostgreSQL served from its provider package (#3177) with its
 * function table: the sessions of a run on that engine (`packageEngineRun`), whose one execute charges the read
 * allowance service the host core hands it, as an engine that bills every read will, and whose grounding is the
 * package's composed catalog read through the same read-only execute the model's statements take.
 */

let POSTGRES: EngineRecord;
beforeAll(async () => {
  const served = await servingCommittedPackagesWithFunctions("provider-postgres");
  const record = served.engines.get("postgres");
  if (record === undefined) throw new Error("the catalog serving PostgreSQL's package holds no record of postgres");
  POSTGRES = record;
  installServerCatalog(served);
});
afterAll(forgetServerCatalog);

/** The author every fence of the run names: the PostgreSQL provider, from its package. */
const author = () => engineAuthor(POSTGRES);

const dataDirs: string[] = [];

afterAll(() => {
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const connection: DatabaseConnection = { id: "conn_pg", name: "Orders", type: "postgres", createdAt: new Date(0) };

/** The model's own statement, told apart from the grounding's catalog statements by its text. */
const MODEL_SQL = "SELECT count(*) FROM orders";

/** A provider fence's sentence, deliberately without a closing full stop. */
const FENCE_SENTENCE = "Read-only execution refused the statement before sending it: not-a-real-fence";

/** One read the double served: what it was asked, the allowance service it was handed, and what that had spent. */
interface ChargedRead {
  readonly sql: string;
  readonly allowance: ReadAllowance | undefined;
  readonly spentBefore: number | undefined;
}

/** What a session's execute does with one request: answer it, or reject. */
type Execute = (request: ExecuteRequest, ctx: CallContext) => Promise<ExecuteAnswer>;

/** One row of one column, the answer to every read the double does not answer otherwise. */
const oneRow = (): ExecuteAnswer => ({
  results: [rowsSource([{ name: "n", type: "int4" }], [[1]])],
  warnings: [],
  executionTimeMs: 1,
  pageApplied: false,
});

/**
 * An execute double shared by every drive that is handed it, as one package session serves every run: each read
 * charges `costOf(sql)` billed reads to the allowance service its call context carries, before it answers, and is
 * recorded. `then` answers a read the charge let through; one row by default.
 */
function billingExecute(
  costOf: (sql: string) => number,
  then: Execute = async () => oneRow(),
): { execute: Execute; reads: ChargedRead[] } {
  const reads: ChargedRead[] = [];
  const execute: Execute = async (request, ctx) => {
    const allowance = ctx.readAllowance;
    reads.push({ sql: request.statement, allowance, spentBefore: allowance?.spent() });
    const cost = costOf(request.statement);
    // An engine that bills nothing for a read never charges.
    if (cost > 0) allowance?.charge(cost);
    return then(request, ctx);
  };
  return { execute, reads };
}

/**
 * A process over the ledger in `dataDir`: its store and service, and the resources a drive over `execute` takes, whose
 * sessions are a run's on the served PostgreSQL package and whose capabilities and labels are read from its record.
 */
async function boot(dataDir: string, execute: Execute) {
  const store = new AgentRunStore({ world: createLocalWorld({ dataDir, recoverActiveRuns: false }) });
  const tracker = new ExecutionBudgetTracker();
  const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 16 });
  const service = new AgentRunService({ store, resources: { tracker, artifacts } });
  const run = packageEngineRun(POSTGRES, {
    connection: { id: connection.id, name: connection.name, createdAt: connection.createdAt },
    answer: execute,
  });
  const declared = agentEngineDeclarations(POSTGRES);
  const resources = {
    connection,
    ...declared,
    registry: createCanonicalOperationRegistry(),
    scope: createTargetScope(connection.id),
    tracker,
    artifacts,
    deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS.investigation.runDeadlineMs, () => 10_000),
    repairs: new AgentRepairLedger(),
    sessions: run.context.sessions,
  };
  return { store, service, resources };
}

function freshDataDir(): string {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-read-allowance-"));
  dataDirs.push(dataDir);
  return dataDir;
}

/** The served PostgreSQL engine as availability reads it. */
const agentEngine = () => ({ id: POSTGRES.id, grants: POSTGRES.grants, offers: POSTGRES.offers });

async function startRun(
  service: AgentRunService,
  mode: AgentRunMode = "agent",
  workflowType: AgentRunWorkflowType = "investigation",
) {
  const availability = workflowAvailability(mode, workflowType, agentEngine(), servedAvailabilityTables());
  if (!availability.open) throw new Error(`a ${mode} ${workflowType} run does not open on postgres`);
  return service.start({
    mode,
    workflowType,
    ...persistedRunFacts(mode, workflowType, connection.type, availability),
    actor: { sessionId: "sess_1", role: "user" },
    connectionId: connection.id,
    objective: "How many orders are there?",
  });
}

/**
 * An inventory snapshot as a drive recorded it before the walk scrubbed its provider sentences: every sentence on it
 * carries `password` raw.
 */
/**
 * What `rawSnapshot`'s provider sentences read as once the credential in each is masked, as every workflow's prompt
 * shows them; the index sentence is shown by the operations workflow only (`MASKED_INDEX_SENTENCE`).
 */
const MASKED_SNAPSHOT_SENTENCES = ["a walk as ***", "denied for ***", "bounded for ***", "could not list as ***"];

const MASKED_INDEX_SENTENCE = "index read refused for ***";

function rawSnapshot(password: string): AgentContextSnapshot {
  const inventory = {
    objects: [
      {
        path: ["public", "orders"],
        name: "orders",
        kind: "table",
        columns: [{ name: "id", type: "integer", nullable: false, isPrimary: true }],
        indexes: { unavailable: `index read refused for ${password}` },
        foreignKeys: [],
      },
    ],
    kinds: [
      { id: "table", role: "relation", label: "Table", labelPlural: "Tables", sampledFrom: `a walk as ${password}` },
      { id: "view", role: "relation", label: "View", labelPlural: "Views", unavailable: `denied for ${password}` },
    ],
    truncated: { limit: 1, reason: `bounded for ${password}` },
    unreadContainers: {
      count: 1,
      label: "Schema",
      labelPlural: "Schemas",
      read: ["public"],
      unlistedParents: [{ path: "archive", label: "Schema", reason: `could not list as ${password}` }],
    },
  } as AgentInventory;
  const fingerprint = fingerprintInventory(inventory);
  return { ...inventory, connectionId: connection.id, fingerprint, capturedAtMs: 1 };
}

async function eventsOf(store: AgentRunStore, runId: string): Promise<readonly AgentRunEvent[]> {
  const view = await store.read(runId);
  if (!view) throw new Error(`run ${runId} has no ledger`);
  return view.record.events;
}

/** One agent-mode drive over `execute`: the events it recorded and the requests it sent the model. */
async function drive(
  execute: Execute,
  turns: readonly ScriptedTurn[],
): Promise<{ readonly events: readonly AgentRunEvent[]; readonly turns: readonly Turn[] }> {
  // A cold process per drive, so each one takes its own grounding read.
  forgetHeldSnapshots();
  const { store, service, resources } = await boot(freshDataDir(), execute);
  const run = await startRun(service);
  const script = scriptedModel(...turns, answersProse("No report."), answersProse("No report."));
  await runInvestigation(run.runId, {
    service,
    model: await modelOver(script.fetch),
    resources,
  }).catch(() => undefined);
  return { events: await eventsOf(store, run.runId), turns: script.turns };
}

const countOrders = (id: string): ScriptedTurn =>
  callsTool("run_read_query", { sql: MODEL_SQL, rationale: "count them" }, id);

describe("the run read allowance", () => {
  test("is the one allowance of its run: the grounding's catalog reads and the model's statement charge it alike", async () => {
    const { execute, reads } = billingExecute(() => 1);

    await drive(execute, [countOrders("call_1")]);

    const statement = reads.filter((read) => read.sql === MODEL_SQL);
    const grounding = reads.filter((read) => read.sql !== MODEL_SQL);
    expect(statement).toHaveLength(1);
    // The capture reads the catalog before the first turn, through the same read-only path.
    expect(grounding.length).toBeGreaterThan(0);
    // The host core hands each call its own service over the run's one ledger: the first read found it unspent, and
    // every read after found it one higher, so each charge landed on that ledger.
    expect(reads.map((read) => read.spentBefore)).toEqual(reads.map((_read, index) => index));
    expect(reads.at(-1)?.allowance?.spent()).toBe(reads.length);
  });

  test("bounds each run on its own, though both read through one cached provider", async () => {
    const { execute, reads } = billingExecute(() => 3);

    await drive(execute, [countOrders("call_1")]);
    const firstRunReads = reads.length;
    await drive(execute, [countOrders("call_1")]);

    const first = reads.slice(0, firstRunReads);
    const second = reads.slice(firstRunReads);
    expect(second.length).toBeGreaterThan(0);
    // The second run starts unspent, whatever the first spent on the same session.
    expect(second[0]?.spentBefore).toBe(0);
    expect(first.at(-1)?.allowance?.spent()).toBe(3 * first.length);
    expect(second.at(-1)?.allowance?.spent()).toBe(3 * second.length);
  });

  test("refuses a read past what is left, tells the model in the refusal's own sentence, and the run goes on", async () => {
    // The grounding spends one read per catalog statement; the model's statement asks for the whole allowance, which
    // the grounding has already drawn on, so it is refused before it is sent.
    const { execute, reads } = billingExecute((sql) => (sql === MODEL_SQL ? AGENT_RUN_READ_ALLOWANCE : 1));

    const { turns, events } = await drive(execute, [countOrders("call_1")]);

    const [refused] = reads.filter((read) => read.sql === MODEL_SQL);
    expect(refused?.spentBefore).toBeGreaterThan(0);
    expect(refused?.allowance?.spent()).toBe(refused?.spentBefore);
    // Settled as a statement the model can repair, the way a result past the row budget is: the refusal is in the
    // next request the model is sent, and the run asks it again rather than ending.
    const next = turns[1];
    if (next === undefined) throw new Error("the run ended at the refusal instead of asking the model again");
    expect(promptText(next)).toContain(READ_ALLOWANCE_PREFIX);
    expect(events.some((event) => event.kind === "tool-refused")).toBe(true);
    // This server refused it, before anything was sent, so it is said in the server's own voice: never fenced as
    // the database's error, and followed by what to do about it.
    expect(promptText(next)).not.toContain("[UNTRUSTED DATABASE CONTENT: database error");
    expect(promptText(next)).toContain("refused by this server before it was sent; the database was not asked");
    // The allowance's own advice, not the advice for any other statement refused before it was sent: the repair is a
    // smaller read.
    expect(promptText(next)).toContain("ask for a smaller one that fits what is left");
  });

  test("a refusal asked again is answered from the ledger as refused before it was sent, not as the database's", async () => {
    const { execute } = billingExecute((sql) => (sql === MODEL_SQL ? AGENT_RUN_READ_ALLOWANCE : 1));

    const { turns, events } = await drive(execute, [countOrders("call_1"), countOrders("call_2")]);

    expect(events.filter((event) => event.kind === "tool-refused")).toMatchObject([
      { refusal: { class: "database-error", sent: false } },
    ]);
    const replay = turns[2];
    if (replay === undefined) throw new Error("the run ended before the repeated call was answered");
    expect(promptText(replay)).toContain("This exact call was already made in this run.");
    expect(promptText(replay)).toContain(
      "(run_read_query) was refused before it was sent, so the database never saw it:",
    );
    expect(promptText(replay)).not.toContain("failed at the database");
  });

  test("a provider's refusal asked again is fenced as the provider's text, naming it", async () => {
    // The provider's sentence is its own text, not this server's: a replay fences it as the provider's, naming the
    // provider package, and this server's advice follows outside the fence.
    const { execute } = billingExecute(
      () => 1,
      async (request) => {
        if (request.statement === MODEL_SQL) {
          throw providerError("refused-before-send", { message: FENCE_SENTENCE, outcome: "not-sent" });
        }
        return oneRow();
      },
    );

    const { turns, events } = await drive(execute, [countOrders("call_1"), countOrders("call_2")]);

    expect(events.filter((event) => event.kind === "tool-refused")).toMatchObject([
      { refusal: { class: "database-error", sent: false, refusedBy: "provider" } },
    ]);
    const replay = turns[2];
    if (replay === undefined) throw new Error("the run ended before the repeated call was answered");
    const text = promptText(replay);
    expect(text).toContain(
      `(run_read_query) was refused before it was sent, by the ${author()}, so the database never saw it:`,
    );
    expect(text).toContain(
      `[UNTRUSTED PROVIDER TEXT: refusal before sending; written by the ${author()}; operation run_read_query;`,
    );
    expect(text).toContain(`${UNTRUSTED_PROVIDER_TEXT_BEGIN}\n${FENCE_SENTENCE}\n${UNTRUSTED_PROVIDER_TEXT_END}`);
    expect(text).toContain(
      `${UNTRUSTED_PROVIDER_TEXT_END}\nDraft a statement that does not do what the refusal names.`,
    );
  });

  /** A run whose ledger holds `refusal`, written as a ledger from before this server recorded who refused. */
  async function resumedOver(refusal: Record<string, unknown>, runConnection: DatabaseConnection = connection) {
    return resumedOverEvents(
      [
        { kind: "tool-invoked", atMs: 1, stepId: "step_old", tool: "run_read_query" },
        { kind: "tool-refused", atMs: 2, stepId: "step_old", refusal: refusal as AgentToolRefusal },
      ],
      runConnection,
    );
  }

  /** The first request a resumed run whose ledger holds `events` sends the model. */
  async function resumedOverEvents(events: readonly AgentRunEvent[], runConnection: DatabaseConnection = connection) {
    const { execute } = billingExecute(() => 1);
    forgetHeldSnapshots();
    const { store, service, resources } = await boot(freshDataDir(), execute);
    const run = await startRun(service);
    for (const event of events) {
      // oxlint-disable-next-line no-await-in-loop -- the ledger is appended in order, one event after the other.
      await store.appendEvent(run.runId, event);
    }
    const script = scriptedModel(answersProse("No report."), answersProse("No report."));
    await runInvestigation(run.runId, {
      service,
      model: await modelOver(script.fetch),
      resources: { ...resources, connection: runConnection },
    }).catch(() => undefined);
    const first = script.turns[0];
    if (first === undefined) throw new Error("the resumed run never asked the model");
    return promptText(first);
  }

  test("a refusal recorded before refusedBy existed is read as the provider's text on a resumed run", async () => {
    const text = await resumedOver({
      class: "database-error",
      statementFingerprint: "fp_old",
      message: FENCE_SENTENCE,
      sent: false,
    });

    expect(text).toContain(`Step step_old (run_read_query) was refused before it was sent, by the ${author()}`);
    expect(text).toContain(`${UNTRUSTED_PROVIDER_TEXT_BEGIN}\n${FENCE_SENTENCE}\n${UNTRUSTED_PROVIDER_TEXT_END}`);
  });

  test("a refusal Studio recorded is restated in Studio's voice on a resumed run", async () => {
    const sentence = `${READ_ALLOWANCE_PREFIX}: this run cannot pay for that read`;
    const text = await resumedOver({
      class: "database-error",
      statementFingerprint: "fp_old",
      message: sentence,
      sent: false,
      refusedBy: "studio",
    });

    expect(text).toContain(
      `Step step_old (run_read_query) was refused before it was sent, so the database never saw it: ${sentence}. Draft a statement`,
    );
    expect(text).not.toContain(UNTRUSTED_PROVIDER_TEXT_BEGIN);
  });

  test("a database error restated on a resume is fenced naming the provider", async () => {
    const text = await resumedOver({
      class: "database-error",
      statementFingerprint: "fp_old",
      message: 'column "ordr_id" does not exist',
    });

    expect(text).toContain("Step step_old (run_read_query) failed at the database.");
    expect(text).toContain(
      `[UNTRUSTED DATABASE CONTENT: database error; relayed by the ${author()}; operation run_read_query; reference fp_old]`,
    );
  });

  test("a profile already taken names the provider on a resume", async () => {
    const text = await resumedOverEvents([
      {
        kind: "table-profiled",
        atMs: 1,
        artifact: {
          correlationId: "profile_1",
          runId: "arun_1",
          operationId: "sql.table.profile",
          summary: { rowCount: 4, columnNames: ["n"], elapsedMs: 3 },
        },
        profile: { table: "orders", depth: "basic", rowCount: 4, columns: [], findings: [] },
      } as AgentRunEvent,
    ]);

    expect(text).toContain(
      `[UNTRUSTED DATABASE CONTENT: profile already taken; relayed by the ${author()}; operation sql.table.profile; reference profile_1]`,
    );
  });

  test("the relations block is fenced naming the provider", async () => {
    const snapshot = rawSnapshot(crypto.randomUUID());
    const text = await resumedOverEvents([
      { kind: "context-captured", atMs: 1, fingerprint: snapshot.fingerprint, tableCount: 1, snapshot },
    ]);

    expect(text).toContain(
      `[UNTRUSTED DATABASE CONTENT: schema relations; relayed by the ${author()}; operation agent/context-snapshot; reference ${snapshot.fingerprint}]`,
    );
    expect(text).toContain(
      `[UNTRUSTED DATABASE CONTENT: schema inventory; relayed by the ${author()}; operation agent/context-snapshot; reference ${snapshot.fingerprint}]`,
    );
  });

  test("the conversation's earlier steps name no provider", async () => {
    const { execute } = billingExecute(() => 1);
    forgetHeldSnapshots();
    const { service, resources } = await boot(freshDataDir(), execute);
    const availability = workflowAvailability("agent", "investigation", agentEngine(), servedAvailabilityTables());
    if (!availability.open) throw new Error("an agent investigation does not open on postgres");
    const run = await service.start({
      mode: "agent",
      workflowType: "investigation",
      ...persistedRunFacts("agent", "investigation", connection.type, availability),
      actor: { sessionId: "sess_1", role: "user" },
      connectionId: connection.id,
      objective: "And by region?",
      thread: { threadId: "thread_1", steps: [], text: "Step 1 asked: How many orders are there?" },
    });
    const script = scriptedModel(answersProse("No report."), answersProse("No report."));
    await runInvestigation(run.runId, {
      service,
      model: await modelOver(script.fetch),
      resources,
    }).catch(() => undefined);
    const first = script.turns[0];
    if (first === undefined) throw new Error("the run never asked the model");

    expect(promptText(first)).toContain(
      "[UNTRUSTED DATABASE CONTENT: earlier steps; operation agent/thread; reference thread_1]",
    );
  });

  test("a sent statement whose answer Studio refused is restated in Studio's voice on a resume", async () => {
    const sentence = rowBudgetSentence(201, 200);
    const text = await resumedOver({
      class: "database-error",
      statementFingerprint: "fp_old",
      message: sentence,
      refusedBy: "studio",
    });

    expect(text).toContain(
      `Step step_old (run_read_query) was sent, and this server refused its answer by its own budget: ${sentence}. Narrow the statement, or answer from what you have already read.`,
    );
    expect(text).not.toContain("[UNTRUSTED DATABASE CONTENT: database error");
  });

  test("a sent statement whose answer Studio refused is restated in Studio's voice when it is asked again", async () => {
    const rowsBudget = AGENT_WORKFLOW_BUDGETS.investigation.policy.budgets.maxResultRows;
    const { execute } = billingExecute(
      () => 1,
      async (request) => {
        if (request.statement !== MODEL_SQL) return oneRow();
        const rows = Array.from({ length: rowsBudget + 1 }, (_, n) => [n]);
        return {
          results: [rowsSource([{ name: "n", type: "int4" }], rows)],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        };
      },
    );

    const { turns, events } = await drive(execute, [countOrders("call_1"), countOrders("call_2")]);

    expect(events.filter((event) => event.kind === "tool-refused")).toMatchObject([
      { refusal: { class: "database-error", refusedBy: "studio" } },
    ]);
    const replay = turns[2];
    if (replay === undefined) throw new Error("the run ended before the repeated call was answered");
    expect(promptText(replay)).toContain(
      `(run_read_query) was sent, and this server refused its answer by its own budget: ${rowBudgetSentence(rowsBudget + 1, rowsBudget)}.`,
    );
    expect(promptText(replay)).not.toContain("[UNTRUSTED DATABASE CONTENT: database error");
  });

  test("a database error recorded without refusedBy is restated fenced as the database's", async () => {
    // The same sentence a provider raises, recorded without saying who refused: read the conservative way.
    const sentence = rowBudgetSentence(201, 200);
    const text = await resumedOver({ class: "database-error", statementFingerprint: "fp_old", message: sentence });

    expect(text).toContain("Step step_old (run_read_query) failed at the database.");
    expect(text).toContain(
      `[UNTRUSTED DATABASE CONTENT: database error; relayed by the ${author()}; operation run_read_query; reference fp_old]`,
    );
    expect(text).not.toContain("refused its answer by its own budget");
  });

  test("a resumed run masks a credential an older ledger recorded", async () => {
    const password = crypto.randomUUID();
    const credentialed: DatabaseConnection = { ...connection, password };
    for (const [refusal, masked] of [
      [
        { class: "database-error", statementFingerprint: "fp_old", message: `refused for ${password}`, sent: false },
        "refused for ***",
      ],
      [
        { class: "database-error", statementFingerprint: "fp_old", message: `login failed: ${password}` },
        "login failed: ***",
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each resumed run resets the module's held snapshots and boots its own store, so one must finish before the next starts.
      const text = await resumedOver(refusal, credentialed);
      expect(text).toContain(masked);
      for (const form of secretForms([password])) expect(text).not.toContain(form);
    }
  });

  test("a resumed run masks a credential an older ledger's inventory snapshot recorded in a provider's sentence", async () => {
    const password = crypto.randomUUID();
    const credentialed: DatabaseConnection = { ...connection, password };
    const { execute } = billingExecute(() => 0);
    forgetHeldSnapshots();
    const { store, service, resources } = await boot(freshDataDir(), execute);
    const run = await startRun(service);
    const snapshot = rawSnapshot(password);
    await store.appendEvent(run.runId, {
      kind: "context-captured",
      atMs: 1,
      fingerprint: snapshot.fingerprint,
      tableCount: 1,
      snapshot,
    });
    const script = scriptedModel(answersProse("No report."), answersProse("No report."));
    await runInvestigation(run.runId, {
      service,
      model: await modelOver(script.fetch),
      resources: { ...resources, connection: credentialed },
    }).catch(() => undefined);
    const first = script.turns[0];
    if (first === undefined) throw new Error("the resumed run never asked the model");
    const text = promptText(first);

    expect(text).toContain("orders");
    for (const masked of MASKED_SNAPSHOT_SENTENCES) expect(text).toContain(masked);
    for (const form of secretForms([password])) expect(text).not.toContain(form);
  });

  for (const workflowType of ["investigation", "operations"] as const) {
    for (const source of ["recorded", "held"] as const) {
      test(`a plan run of the ${workflowType} workflow grounded on a ${source} snapshot masks a credential its provider sentences carry raw`, async () => {
        const password = crypto.randomUUID();
        const credentialed: DatabaseConnection = { ...connection, password };
        const { execute } = billingExecute(() => 0);
        forgetHeldSnapshots();
        const { store, service, resources } = await boot(freshDataDir(), execute);
        const run = await startRun(service, "planning", workflowType);
        const snapshot = rawSnapshot(password);
        if (source === "recorded") {
          await store.appendEvent(run.runId, {
            kind: "context-captured",
            atMs: 1,
            fingerprint: snapshot.fingerprint,
            tableCount: 1,
            snapshot,
          });
        } else {
          holdSnapshotForConnection(snapshot, connectionIdentity(credentialed, []));
        }
        const script = scriptedModel(answersProse("No plan."), answersProse("No plan."));
        await runInvestigation(run.runId, {
          service,
          model: await modelOver(script.fetch),
          resources: { ...resources, connection: credentialed },
        }).catch(() => undefined);
        const first = script.turns[0];
        if (first === undefined) throw new Error(`the plan run over a ${source} snapshot never asked the model`);
        const text = promptText(first);

        expect(text).toContain("orders");
        for (const masked of MASKED_SNAPSHOT_SENTENCES) expect(text).toContain(masked);
        if (workflowType === "operations") expect(text).toContain(MASKED_INDEX_SENTENCE);
        for (const form of secretForms([password])) expect(text).not.toContain(form);
        forgetHeldSnapshots();
      });
    }
  }

  test("is the run's, not the drive's: a resumed drive starts from what the ledger says the run spent", async () => {
    const { execute, reads } = billingExecute(() => 5);
    forgetHeldSnapshots();
    const dataDir = freshDataDir();
    const first = await boot(dataDir, execute);
    const run = await startRun(first.service);
    // The process dies after the statement settles: the model is asked again and nothing answers.
    const dying = scriptedModel(countOrders("call_1"));
    await expect(
      runInvestigation(run.runId, {
        service: first.service,
        model: await modelOver(dying.fetch),
        resources: first.resources,
      }),
    ).rejects.toThrow();
    const firstSpend = 5 * reads.length;
    const settled = (await eventsOf(first.store, run.runId)).find((event) => event.kind === "tool-completed");
    // The settled step records what the whole run had spent by then, the grounding's catalog reads included.
    expect(settled).toMatchObject({ readsSpent: firstSpend });

    const firstDriveReads = reads.length;
    const second = await boot(dataDir, execute);
    const resumed = scriptedModel(
      callsTool("run_read_query", { sql: "SELECT count(*) FROM orders WHERE id > 0", rationale: "count again" }, "c2"),
      answersProse("No report."),
      answersProse("No report."),
    );
    await runInvestigation(run.runId, {
      service: second.service,
      model: await modelOver(resumed.fetch),
      resources: second.resources,
    }).catch(() => undefined);

    const secondDrive = reads.slice(firstDriveReads);
    expect(secondDrive.length).toBeGreaterThan(0);
    // Not a fresh allowance: the resumed drive found only what the first one left.
    expect(secondDrive[0]?.spentBefore).toBe(firstSpend);
    const recorded = (await eventsOf(second.store, run.runId)).filter((event) => event.kind === "tool-completed");
    expect(recorded.at(-1)).toMatchObject({ readsSpent: 5 * reads.length });
  });

  test("a run on an engine that charges nothing records no spend", async () => {
    const { execute } = billingExecute(() => 0);
    const { events } = await drive(execute, [countOrders("call_1")]);
    const settled = events.filter((event) => event.kind === "tool-completed" || event.kind === "tool-refused");
    expect(settled.length).toBeGreaterThan(0);
    for (const event of settled) expect(event).not.toHaveProperty("readsSpent");
  });
});
