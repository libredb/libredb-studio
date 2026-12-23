import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { persistedRunFacts } from "@/lib/agent/agent-manifest";
import { contextBudget } from "@/lib/agent/context/budget";
import { forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { AgentRunDeadline } from "@/lib/agent/deadline";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import { runInvestigation } from "@/lib/agent/investigation";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { createAgentModel } from "@/lib/agent/model-adapter";
import { AgentRepairLedger } from "@/lib/agent/repair-ledger";
import { AgentRunService } from "@/lib/agent/run-service";
import { AgentRunStore } from "@/lib/agent/run-store";
import { deriveThreadContext } from "@/lib/agent/thread-context";
import type { AgentRunActor, AgentRunMode, AgentRunRecord, AgentRunWorkflowType } from "@/lib/agent/types";
import { UNTRUSTED_CONTENT_BEGIN, UNTRUSTED_CONTENT_END } from "@/lib/ai/untrusted-content";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { createTargetScope } from "@/lib/db/operations/policy";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { QueryResult } from "@/lib/types";
import { workflowAvailability } from "../helpers/bundled-agent-registry";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../helpers/local-world";
import { packageEngineRun } from "../helpers/planted-sql-overlay";
import {
  type StandInModelServer,
  type StandInReply,
  type StandInRequest,
  startStandInModelServer,
} from "../helpers/stand-in-model-server";

/**
 * How the earlier questions of a conversation reach the model (#3888): what a stand-in model server was sent for a later
 * question, over a real ledger that outlives the process and the sessions of PostgreSQL's package.
 */

let POSTGRES: EngineRecord;
let server: StandInModelServer;
beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres"));
  POSTGRES = servedEngineRecord("postgres");
  server = await startStandInModelServer({});
});
beforeEach(forgetHeldSnapshots);
afterAll(async () => {
  await server.stop();
  forgetHostCore();
  forgetServerCatalog();
  expect(await releaseLedgerFolders()).toEqual([]);
});

const HOUR = 3_600_000;
const CONNECTION = { id: "conn_pg", name: "Staff", createdAt: new Date(0) };
const PEOPLE = Array.from({ length: 200 }, (_, at) => [`Person ${at + 1}`, at % 2 ? "Sales" : "Finance", 83_290 + at]);

interface Asked {
  readonly mode?: AgentRunMode;
  readonly workflow?: AgentRunWorkflowType;
  readonly protocol?: "prompted";
  readonly actor?: AgentRunActor;
  readonly rows?: readonly (readonly unknown[])[];
  readonly columns?: readonly string[];
}

/** One conversation: a data folder, and what lives in the memory of the process that serves it. */
function conversation(window = 32_768) {
  const folder = ledgerFolder("agent-earlier-questions-");
  let now = Date.now();
  const clock = () => now;
  const boot = () => {
    const store = new AgentRunStore({ world: localWorldAt(folder), clock });
    const tracker = new ExecutionBudgetTracker();
    const artifacts = new ExecutionArtifactStore<QueryResult>({ ttlMs: HOUR, maxArtifacts: 180 });
    return {
      store,
      tracker,
      artifacts,
      service: new AgentRunService({ store, resources: { tracker, artifacts }, clock }),
    };
  };
  let process = boot();
  let last: AgentRunRecord | null = null;

  /** Opens a question that continues the one before it, as the route does, without asking the model. */
  const open = async (question: string, more: Asked = {}): Promise<string> => {
    const { mode = "agent", workflow = "investigation" } = more;
    const availability = workflowAvailability(mode, workflow, POSTGRES, servedAvailabilityTables());
    if (!availability.open) throw new Error(`${mode} ${workflow} does not open`);
    const { runId } = await process.service.start({
      mode,
      workflowType: workflow,
      ...(more.protocol === undefined ? {} : { toolProtocol: more.protocol }),
      ...persistedRunFacts(mode, workflow, POSTGRES.id, availability),
      actor: more.actor ?? { sessionId: "sess_1", role: "user" },
      connectionId: CONNECTION.id,
      objective: question,
      ...(last === null ? {} : { thread: deriveThreadContext(last) }),
    });
    return runId;
  };
  const keep = async (runId: string): Promise<AgentRunRecord> => {
    last = (await process.service.status(runId))!.record;
    return last;
  };

  return {
    open,
    keep,
    get service() {
      return process.service;
    },
    get store() {
      return process.store;
    },
    pass: (ms: number) => {
      now += ms;
    },
    /** Another process over the same folder: what was in memory is gone. */
    restart: () => {
      process = boot();
      forgetHeldSnapshots();
    },
    /** Asks a question and answers what the model was sent first, and the run as it was recorded. */
    ask: async (question: string, script: readonly StandInReply[], more: Asked = {}) => {
      const runId = await open(question, more);
      const { mode = "agent", workflow = "investigation" } = more;
      const columns = more.columns ?? ["name", "department", "amount"];
      const run = packageEngineRun(POSTGRES, {
        mode,
        statementLanguage: "sql",
        connection: CONNECTION,
        answer: async () => ({
          results: [
            rowsSource(
              columns.map((name) => ({ name, type: "text" })),
              (more.rows ?? PEOPLE).map((row) => [...row]),
            ),
          ],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
      });
      server.window = window;
      server.play(script);
      await runInvestigation(runId, {
        service: process.service,
        model: await createAgentModel({
          config: { provider: "custom", model: server.model, apiUrl: server.baseUrl, apiKey: randomUUID() },
        }),
        readWindow: async () => ({ total: window, basis: "served", overflow: "error" }),
        resources: {
          connection: run.context.connection,
          ...agentEngineDeclarations(POSTGRES),
          registry: createCanonicalOperationRegistry(),
          scope: createTargetScope(CONNECTION.id),
          tracker: process.tracker,
          artifacts: process.artifacts,
          deadline: new AgentRunDeadline(AGENT_WORKFLOW_BUDGETS[workflow].runDeadlineMs, () => 10_000),
          repairs: new AgentRepairLedger(),
          sessions: run.context.sessions,
          clock,
        },
      });
      return { runId, first: server.turns[0]!, record: await keep(runId) };
    },
  };
}

const PEOPLE_SQL = "SELECT name, department, amount FROM salary ORDER BY amount DESC LIMIT 200";
const read = (sql: string, rationale = "why"): StandInReply => ({
  toolCalls: [{ name: "run_read_query", arguments: { sql, rationale } }],
});
/** A question that reads once and answers. */
const answers = (text: string, sql = PEOPLE_SQL): readonly StandInReply[] => [read(sql), { text }, { text }];
const done: readonly StandInReply[] = [{ text: "Done." }, { text: "Done." }];

interface SentMessage {
  readonly role: string;
  readonly content: unknown;
  readonly tool_calls?: readonly {
    readonly id: string;
    readonly function: { readonly name: string; readonly arguments: string };
  }[];
  readonly tool_call_id?: string;
}
const sentOf = (request: StandInRequest): readonly SentMessage[] => request.body.messages as readonly SentMessage[];
const textOf = (request: StandInRequest): string => request.messages.map(({ text }) => text).join("\n");
const placeOf = (request: StandInRequest, text: string): number =>
  request.messages.findIndex((message) => message.text.includes(text));

describe("a later question", () => {
  test("holds the earlier question, its statement as a tool call with a matching answer, and the reply", async () => {
    const talk = conversation();
    await talk.ask("List the highest salaries.", answers("Here are the 200 highest salaries."));
    const { first } = await talk.ask("How many of them are in Sales?", done);

    const sent = sentOf(first);
    const at = placeOf(first, "List the highest salaries.");
    expect(sent[at]).toMatchObject({ role: "user", content: "List the highest salaries." });
    const call = sent[at + 1]?.tool_calls?.[0];
    expect(sent[at + 1]?.role).toBe("assistant");
    expect(call?.function.name).toBe("run_read_query");
    expect(JSON.parse(call!.function.arguments)).toEqual({ sql: PEOPLE_SQL, rationale: "why" });
    expect(sent[at + 2]).toMatchObject({ role: "tool", tool_call_id: call!.id });
    expect(first.messages[at + 2]?.text).toContain(
      "r1: 200 rows, columns name, department, amount. amount: 83290 to 83489.",
    );
    expect(first.messages[at + 2]?.text).toEndWith("The rows are not in this conversation; read_result shows them.");
    expect(first.messages[at + 3]).toEqual({ role: "assistant", text: "Here are the 200 highest salaries." });
    expect(first.messages.at(-1)).toEqual({ role: "user", text: "How many of them are in Sales?" });
  });
});
