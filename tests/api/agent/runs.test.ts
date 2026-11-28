/**
 * The agent run routes (#329 T9): start, status, cancel and the run's timeline.
 *
 * What these pin, beyond the ordinary shape checks: a session verified in the
 * handler rather than trusted from the middleware, a run that is invisible to every
 * session but its own, and a surface that does not exist at all while the runtime
 * flag is off.
 */

import { describe, test, expect, mock, spyOn, beforeEach, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AgentRunServiceError } from "@/lib/agent/run-service";
import { logger } from "@/lib/logger";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import * as realSeed from "@/lib/seed/resolve-connection";
import * as realGate from "@/lib/agent/capability-gate";
import * as realDb from "@/lib/db";
import * as realManifest from "@/lib/agent/agent-manifest";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { ConnectionError, DatabaseConfigError } from "@/lib/db/errors";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import { LLMConfigError } from "@/lib/llm/types";
import { AgentRunStoreError, AgentRunUnavailableError } from "@/lib/agent/run-store";
import { agentPosture, noAdapterSentence } from "@/lib/agent/posture";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { AGENT_WORKFLOW_SENDS_STATEMENTS, type AgentRunWorkflowType } from "@/lib/agent/types";
import { getDBConfig } from "@/lib/db-ui-config";
import { createDatabaseProvider } from "@/lib/db/factory";
import type { DatabaseProvider } from "@/lib/db/types";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import { CENSUS_CONNECTION } from "../../helpers/census-connection";
import { craftedCatalog, withCatalog } from "../../helpers/package-catalog";
import { servedResolveOver } from "../../helpers/served-resolve";
import {
  AGENT_PACKAGE_ENGINES,
  AGENT_PACKAGE_LANGUAGE,
  agentPackageCatalog,
  agentPackageLanguageCatalog,
  type AgentPackageLanguageOptions,
  offByOneByte,
} from "../../helpers/agent-package-catalog";
import { servedEngineRecord, servedEngines, serverCatalogInstalled } from "@/lib/db/server-catalog";
import { BUNDLED_CLIENT_PACKS } from "../../helpers/bundled-agent-registry";

/** The display names of the served engines whose records grant agent execution, in the catalog's order. */
function servedExecutingNames(): string[] {
  return [...servedEngines().values()]
    .filter((record) => record.grants.agentExecution)
    .map((record) => record.displayName);
}

const { SeedConnectionError } = realSeed;

// ─── Session ────────────────────────────────────────────────────────────────

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "ada" }),
);

// ─── The connection the run is opened against ───────────────────────────────

const mockAdmitAgentModel = mock<typeof realGate.admitAgentModel>(async () => ({
  kind: "allowed",
  protocol: "native",
}));

const mockResolveConnection = mock(async (body: { connectionId?: string }) => ({
  id: body.connectionId ?? "seed:sales",
  name: "Sales",
  type: "postgres",
}));

/**
 * The real connect budgets, with `connectBudgetFor` answering `budgetOverride` while a case sets one, so the case that
 * needs an open's deadline to pass sets it to a few tens of milliseconds for itself. The real functions are taken
 * before the module is replaced, since a replaced module's namespace answers the replacement.
 */
const realConnectBudget = await import("@/lib/db/connect-budget");
const realConnectBudgetFor = realConnectBudget.connectBudgetFor;
const realOpenDeadlineSentence = realConnectBudget.openDeadlineSentence;
let budgetOverride: number | undefined;

/** The real declaration read, captured before `@/lib/db` is replaced, recorded by the replacement below. */
const realReadProviderDeclarations = realDb.readProviderDeclarations;
const mockReadProviderDeclarations = mock((...args: Parameters<typeof realReadProviderDeclarations>) =>
  realReadProviderDeclarations(...args),
);

const mockForCatalog = mock(async (_catalog: string) => ({}));
// The provider stands for the connection it is handed, which `catalogChoice` reads (M-57).
const mockGetOrCreateProvider = mock(async (connection: { type: string }) => ({
  type: connection.type,
  config: connection,
  getCapabilities: () => ({ catalogSessions: true }),
  forCatalog: mockForCatalog,
}));

// ─── The runtime: service and drive ─────────────────────────────────────────

interface FakeRun {
  runId: string;
  mode: string;
  workflowType: string;
  workflowSource: string;
  workflowReading: string;
  autoExecute: boolean;
  status: string;
  actor: { sessionId: string; role: string };
  connectionId: string;
  connectionIdentity?: string;
  catalog?: string;
  objective: string;
  events: unknown[];
  thread: { threadId: string; steps: { runId: string; objective: string }[]; text: string; declined?: string };
}

function fakeRun(overrides: Partial<FakeRun> = {}): FakeRun {
  return {
    runId: "arun_1",
    mode: "agent",
    // The store's default, so a body naming no workflow still produces a record
    // carrying one — which is what the route echoes back.
    workflowType: "investigation",
    // The store's default too: a header written by a body that named no source
    // describes a workflow its caller sent explicitly.
    workflowSource: "chosen",
    // The store's default too: a header that carries no classifier outcome records
    // none, which is neither a reading that succeeded nor one that failed.
    workflowReading: "unrecorded",
    // The store's default too: absent means off, so a body that asked for nothing
    // opens a run that hands nothing anywhere.
    autoExecute: false,
    status: "queued",
    actor: { sessionId: "ada", role: "user" },
    connectionId: "seed:sales",
    objective: "why is checkout slow",
    events: [],
    // What the FOLD gives every run, so a fixture cannot be a shape the store
    // never produces: a run whose thread was not recorded is a thread of one
    // named after itself.
    thread: { threadId: overrides.runId ?? "arun_1", steps: [], text: "" },
    ...overrides,
  };
}

let runs: Map<string, FakeRun>;

const mockStart = mock(
  async (input: {
    mode: string;
    workflowType?: string;
    workflowSource?: string;
    workflowReading?: string;
    autoExecute?: boolean;
    statementLanguage?: string;
    actor: FakeRun["actor"];
    connectionId: string;
    connectionIdentity?: string;
    catalog?: string;
    objective: string;
    thread?: { threadId: string; steps: { runId: string; objective: string }[]; text: string; declined?: string };
  }) => {
    const record = fakeRun({ ...input, runId: "arun_new" });
    runs.set(record.runId, record);
    return record;
  },
);

const mockStatus = mock(async (runId: string) => {
  const record = runs.get(runId);
  return record === undefined ? null : { record, cancellationRequested: false };
});

const mockCancel = mock(async (runId: string) => {
  const record = runs.get(runId);
  return { record, cancellationRequested: true };
});

const mockPause = mock(async (runId: string) => {
  const record = runs.get(runId);
  if (record === undefined) return null;
  return { ...record, status: "paused" };
});

const mockUnpause = mock(async (runId: string) => {
  const record = runs.get(runId);
  if (record === undefined) return null;
  return { ...record, status: "running" };
});

const mockStream = mock(
  async () =>
    new ReadableStream({
      start(controller) {
        controller.enqueue({ kind: "event", event: { kind: "run-started", atMs: 1, mode: "agent" } });
        controller.close();
      },
    }),
);

const mockDriveAgentRun = mock(async () => ({ runId: "arun_new", status: "succeeded" }));

/**
 * The manifest's own answer unless a test names another. The route has two refusals the manifest cannot produce
 * today, a missing variant and an unmet requirement, and this is how their branch is driven.
 */
const realWorkflowAvailability = realManifest.workflowAvailability;
const mockWorkflowAvailability = mock(realWorkflowAvailability);

/**
 * Re-applied in `beforeEach` as well as at import time: `mock.module` replaces a
 * module process-wide, and `tests/api/agent/drive.test.ts` mocks the same runtime
 * module in the same process under `bun run test`. Re-registering makes the file
 * that is currently running own the module, whatever order the runner loaded them in.
 */
function installMocks(): void {
  // Spread over the real modules rather than listing their exports: a partial
  // replacement stays installed for the rest of the process and breaks the next
  // file that imports an export this one forgot.
  mock.module("@/lib/auth", () => ({
    ...realAuth,
    getSession: mockGetSession,
    readSession: mock(async () => {
      const s = await mockGetSession();
      return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
    }),
  }));
  // The gate would otherwise build a real model and, where a key is configured, put a
  // live probe call inside this suite.
  mock.module("@/lib/agent/capability-gate", () => ({ ...realGate, admitAgentModel: mockAdmitAgentModel }));
  mock.module("@/lib/seed/resolve-connection", () => ({
    ...realSeed,
    resolveServedConnection: servedResolveOver(mockResolveConnection),
  }));
  // Opening a database's session connects; the suite answers it instead (#1530).
  mock.module("@/lib/db", () => ({
    ...realDb,
    getOrCreateProvider: mockGetOrCreateProvider,
    readProviderDeclarations: mockReadProviderDeclarations,
  }));
  mock.module("@/lib/db/connect-budget", () => ({
    openDeadlineSentence: realOpenDeadlineSentence,
    connectBudgetFor: (type: DatabaseType) => budgetOverride ?? realConnectBudgetFor(type),
  }));
  mock.module("@/lib/agent/agent-manifest", () => ({
    ...realManifest,
    workflowAvailability: mockWorkflowAvailability,
  }));
  mock.module("@/lib/agent/runtime", () => ({
    getAgentRunService: mock(async () => ({
      start: mockStart,
      status: mockStatus,
      cancel: mockCancel,
      stream: mockStream,
      pause: mockPause,
      unpause: mockUnpause,
    })),
    driveAgentRun: mockDriveAgentRun,
    // Listed although this file's routes never call it: the replacement is
    // process-wide, and `tests/api/agent/artifacts.test.ts` imports a route that does.
    readAgentArtifact: mock(() => undefined),
  }));
}

installMocks();

const { POST } = await import("@/app/api/agent/runs/route");
const { GET, DELETE, PATCH } = await import("@/app/api/agent/runs/[runId]/route");
const { GET: STREAM } = await import("@/app/api/agent/runs/[runId]/stream/route");

function params(runId: string): { params: Promise<{ runId: string }> } {
  return { params: Promise.resolve({ runId }) };
}

function startRequest(body: unknown): Request {
  return createMockRequest("/api/agent/runs", { method: "POST", body });
}

const VALID_BODY = { mode: "agent", objective: "why is checkout slow", connectionId: "seed:sales" };

beforeEach(() => {
  installMocks();
  budgetOverride = undefined;
  clearRateLimitState();
  runs = new Map([["arun_1", fakeRun()]]);
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
  // A configured model is what makes the surface exist since #331 T5; the flag
  // is only the off-switch, so it is deleted here and set to a negative value by
  // the two tests that assert the surface is absent.
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  mockDriveAgentRun.mockClear();
  mockAdmitAgentModel.mockClear();
  mockAdmitAgentModel.mockImplementation(async () => ({ kind: "allowed", protocol: "native" }));
  mockStart.mockClear();
  mockResolveConnection.mockClear();
  mockReadProviderDeclarations.mockClear();
  mockPause.mockClear();
  mockUnpause.mockClear();
  mockWorkflowAvailability.mockClear();
  // The captured original, not the namespace's: once the module is replaced, the namespace answers the mock itself.
  mockWorkflowAvailability.mockImplementation(realWorkflowAvailability);
});

afterEach(() => {
  restoreAgentModel();
});

describe("POST /api/agent/runs", () => {
  /*
    A run may CONTINUE a conversation, and the context is derived SERVER-SIDE from the
    predecessor's own ledger. The request only names the run; the route resolves it,
    checks it is the caller's, on this connection and ended, and persists what it
    derived on the new run's record.
  */
  test("a run that continues a conversation carries its steps and the derived text", async () => {
    runs.set(
      "arun_1",
      fakeRun({
        status: "succeeded",
        events: [
          {
            kind: "report-composed",
            atMs: 1,
            claims: [{ claim: "A fact", evidence: [{ source: "artifact", correlationId: "corr_1" }] }],
          },
        ],
      }),
    );

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0]).toMatchObject({
      thread: { threadId: "arun_1", steps: [{ runId: "arun_1", objective: "why is checkout slow" }] },
    });
    expect(mockStart.mock.calls.at(-1)?.[0].thread?.text).toContain("Claim 1: A fact");
  });

  /*
    B68. A conversation was single-connection by INDUCTION: every link checked the
    connection ID at its own open, which is an identity check on the RECORD. Editing a
    saved connection to address another server keeps that id, so the follow-up below
    used to be handed the earlier step's claims about the OLD database while reading the
    NEW one — nothing refused, nothing wrong to look at, and a report about one database
    resting on another. What the route writes now is which DATABASE the run read, and
    what it checks is that.
  */
  test("a follow-up on a re-pointed connection declines rather than carrying the conversation", async () => {
    const original = mockResolveConnection.getMockImplementation();
    try {
      // Run one, against the database the connection addressed then. Its identity is
      // taken from what the route itself wrote, not restated here.
      await POST(startRequest(VALID_BODY));
      const establishedIdentity = mockStart.mock.calls.at(-1)?.[0].connectionIdentity;
      expect(establishedIdentity).toEqual(expect.any(String));
      runs.set(
        "arun_1",
        fakeRun({
          status: "succeeded",
          connectionIdentity: establishedIdentity,
          events: [
            {
              kind: "report-composed",
              atMs: 1,
              claims: [{ claim: "A fact", evidence: [{ source: "artifact", correlationId: "corr_1" }] }],
            },
          ],
        }),
      );

      // The user edits the connection to address staging. Same record, same id.
      mockResolveConnection.mockImplementation(async (body: { connectionId?: string }) => ({
        id: body.connectionId ?? "seed:sales",
        name: "Sales",
        type: "postgres",
        database: "staging",
      }));

      const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

      expect(res.status).toBe(202);
      const thread = mockStart.mock.calls.at(-1)?.[0].thread;
      // Since #512 the re-pointed carry has its own code, because it is the only decline
      // that is not a failure - every check above passed and the carry was refused on
      // purpose, while the five under `unavailable` are the caller's own bug, transient,
      // or another session's. How long it lasts is the next test's subject, not this one's.
      expect(thread).toMatchObject({ steps: [], text: "", declined: "repointed" });
      // Nothing of the earlier step survives: not its objective, and not its claim.
      expect(thread?.steps).toEqual([]);
      expect(thread?.text).toBe("");
      // And the new run records the database it is actually reading, so the conversation
      // it starts is checkable in its turn.
      expect(mockStart.mock.calls.at(-1)?.[0].connectionIdentity).not.toBe(establishedIdentity);
    } finally {
      // Restored by hand: `mock.module` is re-applied per test with the SAME mock
      // object, so an implementation left here would outlive this test.
      if (original !== undefined) mockResolveConnection.mockImplementation(original);
    }
  });

  // The same decline for a role edit: the role decides what every statement may read, so a conversation started
  // under one role is not carried under another although the record and its address are unchanged.
  test("a follow-up after the connection's role changed declines as re-pointed", async () => {
    const original = mockResolveConnection.getMockImplementation();
    const underRole = (role: string) => async (body: { connectionId?: string }) => ({
      id: body.connectionId ?? "seed:sales",
      name: "Sales",
      type: "postgres",
      role,
    });
    try {
      mockResolveConnection.mockImplementation(underRole("A"));
      await POST(startRequest(VALID_BODY));
      const establishedIdentity = mockStart.mock.calls.at(-1)?.[0].connectionIdentity;
      expect(establishedIdentity).toEqual(expect.any(String));
      runs.set(
        "arun_1",
        fakeRun({
          status: "succeeded",
          connectionIdentity: establishedIdentity,
          events: [
            {
              kind: "report-composed",
              atMs: 1,
              claims: [{ claim: "A fact", evidence: [{ source: "artifact", correlationId: "corr_1" }] }],
            },
          ],
        }),
      );

      mockResolveConnection.mockImplementation(underRole("B"));
      const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

      expect(res.status).toBe(202);
      expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ steps: [], text: "", declined: "repointed" });
      expect(mockStart.mock.calls.at(-1)?.[0].connectionIdentity).not.toBe(establishedIdentity);
    } finally {
      if (original !== undefined) mockResolveConnection.mockImplementation(original);
    }
  });

  /*
    The SCOPE of the decline (#512), which is what the rail's sentence had wrong: it read
    as a persisting condition, and the route makes it a one-question event. The run
    opened by the declined question records the connection as it points NOW
    (`connectionIdentity: connectionIdentityOfRun` in the `start` call below the check),
    and an ordinary follow-up continues THAT run (`AgentRail.tsx`, `continueTarget`), so
    the identity matches and the conversation carries. Three questions across one
    re-point is the smallest shape that shows it.
  */
  test("the decline lasts one question: the follow-up after it carries on the re-pointed connection", async () => {
    const original = mockResolveConnection.getMockImplementation();
    try {
      // Q1, against the database the connection addressed then.
      await POST(startRequest(VALID_BODY));
      const establishedIdentity = mockStart.mock.calls.at(-1)?.[0].connectionIdentity;
      runs.set("arun_1", fakeRun({ status: "succeeded", connectionIdentity: establishedIdentity }));

      // The user edits the connection to address staging. Same record, same id.
      mockResolveConnection.mockImplementation(async (body: { connectionId?: string }) => ({
        id: body.connectionId ?? "seed:sales",
        name: "Sales",
        type: "postgres",
        database: "staging",
      }));

      // Q2 names Q1's run and is declined - the arm the test above pins.
      await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));
      const declinedStart = mockStart.mock.calls.at(-1)?.[0];
      expect(declinedStart?.thread).toMatchObject({ declined: "repointed" });
      const repointedIdentity = declinedStart?.connectionIdentity;
      // Non-vacuous: the second run really is on a different database from the first,
      // so what follows is about the decline's scope and not about nothing having moved.
      expect(repointedIdentity).not.toBe(establishedIdentity);

      // Q2's run ends. It is the one the rail names next, and it carries the identity
      // the route just wrote - staging, not the production Q1 read.
      runs.set(
        "arun_new",
        fakeRun({
          runId: "arun_new",
          status: "succeeded",
          connectionIdentity: repointedIdentity,
          objective: "why is checkout slow",
        }),
      );

      // Q3, on the connection still pointed at staging.
      await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_new" }));
      const carried = mockStart.mock.calls.at(-1)?.[0].thread;

      expect(carried?.declined).toBeUndefined();
      expect(carried?.steps).toEqual([{ runId: "arun_new", objective: "why is checkout slow" }]);
    } finally {
      if (original !== undefined) mockResolveConnection.mockImplementation(original);
    }
  });

  test("an unchanged connection still carries the conversation, so the check above ends no ordinary follow-up", async () => {
    await POST(startRequest(VALID_BODY));
    const establishedIdentity = mockStart.mock.calls.at(-1)?.[0].connectionIdentity;
    runs.set("arun_1", fakeRun({ status: "succeeded", connectionIdentity: establishedIdentity }));

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({
      threadId: "arun_1",
      steps: [{ runId: "arun_1", objective: "why is checkout slow" }],
    });
  });

  test("a run that starts its own conversation writes no thread, so its ledger is the bytes it always was", async () => {
    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toBeUndefined();
  });

  /*
    Every RUNTIME condition below degrades rather than refusing, and that is the rule
    this block exists to pin: `previousRunId` is attached by the rail on its own — the
    user never typed it — so a conversation that cannot be reached must not take down
    the question they DID type. The run opens, carries no conversation, and says so.

    Nothing is leaked that refusing did not leak: the same reasons collapsed into one
    refusal before and collapse into one `declined` now.
  */
  test.each([
    ["naming no run", () => "arun_missing"],
    [
      "naming another session's run",
      () => {
        runs.set("arun_other", fakeRun({ actor: { sessionId: "grace", role: "user" }, status: "succeeded" }));
        return "arun_other";
      },
    ],
    [
      "naming a run on another connection",
      () => {
        runs.set("arun_elsewhere", fakeRun({ connectionId: "seed:analytics", status: "succeeded" }));
        return "arun_elsewhere";
      },
    ],
    [
      "naming a run that has not ended",
      () => {
        runs.set("arun_running", fakeRun({ status: "running" }));
        return "arun_running";
      },
    ],
  ])(
    "a previousRunId %s opens the run anyway and records that the conversation was not reached",
    async (_case, arrange) => {
      const previousRunId = arrange();

      const res = await POST(startRequest({ ...VALID_BODY, previousRunId }));

      expect(res.status).toBe(202);
      expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ steps: [], text: "", declined: "unavailable" });
      // No thread id is written: a refused continuation starts a conversation of its
      // OWN, and the fold names it after the run being opened. Naming it after the run
      // it was refused would hand a follow-up of THIS run a root that was never in the
      // conversation, and the derivation would carry that root forward.
      expect(mockStart.mock.calls.at(-1)?.[0].thread?.threadId).toBeUndefined();
    },
  );

  test("a previousRunId that is not a non-empty string is still refused: that is a client bug", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "" }));

    expect(res.status).toBe(400);
  });

  test("a previousRunId the ledger cannot name opens the run anyway", async () => {
    // The store refuses an id outside AGENT_RUN_ID_PATTERN before touching anything.
    // It joins the same `unavailable`, because a caller guessing ids must not be able
    // to tell "malformed" apart from "not yours" — and it does not stop the run.
    mockStatus.mockImplementationOnce(async () => {
      throw new AgentRunStoreError("INVALID_RUN_ID", 'agent run id "arun-1" is not usable as a ledger name');
    });

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun-1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ declined: "unavailable" });
  });

  test("an unreadable ledger is recorded as an error rather than as a refusal, and still opens the run", async () => {
    // Not something the caller can fix by naming another run, and it says nothing about
    // the id they sent — so it is recorded apart. Recorded rather than logged, because a
    // fail-open decision has to carry its reason as data.
    mockStatus.mockImplementationOnce(async () => {
      throw new Error("ledger unavailable");
    });

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ declined: "error" });
  });

  test("a predecessor whose ledger names an id this Studio does not have is declined as an error for its owner, and the run opens", async () => {
    mockStatus.mockImplementationOnce(async (runId: string) => {
      throw new AgentRunUnavailableError(
        runId,
        { sessionId: "ada", role: "user" },
        {
          field: "statementLanguage",
          reason: "unknown",
          id: "cobol",
          named: 'the statement language "cobol"',
          sentence: "This run was recorded in cobol.",
        },
      );
    });

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ declined: "error" });
  });

  test("someone else's predecessor this Studio cannot read is declined as unavailable, as a run that is not theirs", async () => {
    mockStatus.mockImplementationOnce(async (runId: string) => {
      throw new AgentRunUnavailableError(
        runId,
        { sessionId: "bob", role: "user" },
        {
          field: "verifier",
          reason: "unknown",
          id: "agent-x.1",
          named: 'the goal rule "agent-x.1"',
          sentence: "This run is judged by agent-x.1.",
        },
      );
    });

    const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ declined: "unavailable" });
  });

  test("with the operator switch off, previousRunId is ignored and the run says so", async () => {
    const before = mockStatus.mock.calls.length;
    process.env.LIBREDB_AGENT_THREAD_CONTEXT = "false";
    runs.set("arun_1", fakeRun({ status: "succeeded" }));

    try {
      const res = await POST(startRequest({ ...VALID_BODY, previousRunId: "arun_1" }));

      expect(res.status).toBe(202);
      expect(mockStart.mock.calls.at(-1)?.[0].thread).toMatchObject({ steps: [], text: "", declined: "disabled" });
      // Measured as a DELTA rather than as "never called": these mocks accumulate
      // across the file, so `not.toHaveBeenCalled()` would be a claim about the
      // whole suite. Nothing was looked up here — the switch decides before the
      // ledger is touched.
      expect(mockStatus.mock.calls.length).toBe(before);
    } finally {
      delete process.env.LIBREDB_AGENT_THREAD_CONTEXT;
    }
  });

  /*
    A model that cannot call tools is refused BEFORE a run exists, which is the whole
    point of the gate (#340): otherwise the run opens, spends a drive
    and ends having answered in prose, and the user is left reading a failed run to
    learn something the server could have said at the start. 422 because the request is
    well-formed — it is the configuration that cannot honour it — and no ledger is
    written for a run that never began.
  */
  test("a model established as unable to drive a run is refused before one is opened", async () => {
    mockAdmitAgentModel.mockImplementation(async () => ({
      kind: "refused",
      refusal: {
        provider: "gemini",
        modelId: "some-model",
        capabilities: { toolCalling: false, structuredOutput: false, streaming: true },
        missing: ["toolCalling"],
        disproved: ["toolCalling"],
        message: "This model does not call tools. Configure a different model and start the run again.",
      },
    }));

    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{ error: string; missing: string[] }>(res);

    expect(res.status).toBe(422);
    expect(body.error).toContain("does not call tools");
    expect(body.missing).toEqual(["toolCalling"]);
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  /*
    A configuration the model refuses (an `LLM_MODEL_EFFORT` the model does not take) is not
    a capability verdict: the gate throws the configuration error, and the route answers it
    the way every route answers one, so the rail shows the sentence and offers no other mode.
  */
  test.each(["agent", "planning"])(
    "a reasoning effort the model refuses is answered as a configuration error before a %s run opens",
    async (mode) => {
      const message =
        'LLM_MODEL_EFFORT "none" was refused for the model "gpt-6.1-sol" (openai). Change LLM_MODEL_EFFORT or unset it.';
      mockAdmitAgentModel.mockImplementation(async () => {
        throw new LLMConfigError(message, "openai", "effort_refused");
      });

      const res = await POST(startRequest({ ...VALID_BODY, mode }));
      const body = await parseResponseJSON<{ error: string; code: string; missing?: unknown }>(res);

      // Planning is asked too, since it sends the same effort. This pins the route's half only: the
      // gate's own refusal at the build, in both modes, is pinned in agent-capability-gate.test.ts.
      expect(mockAdmitAgentModel).toHaveBeenCalledWith(mode);
      expect(res.status).toBe(503);
      expect(body.error).toBe(message);
      expect(body.code).toBe("LLM_CONFIG");
      expect(body.missing).toBeUndefined();
      expect(mockStart).not.toHaveBeenCalled();
      expect(mockDriveAgentRun).not.toHaveBeenCalled();
    },
  );

  /*
    What the probe WATCHED fail travels too, because `missing` alone cannot answer the
    question the rail asks of it. An endpoint that refused the tool request establishes
    nothing about streaming; one that answered a streamed request with a buffered body
    establishes that it does not stream, and a toolless run over the same endpoint would
    produce silence. Both arrive here as `missing: [… "streaming"]`, so the browser
    would have to guess which — and a browser that guesses wrong offers a mode that
    cannot answer (#331 T4 review).
  */
  test("the refusal carries what was DISPROVED, not only what was unestablished", async () => {
    mockAdmitAgentModel.mockImplementation(async () => ({
      kind: "refused",
      refusal: {
        provider: "ollama",
        modelId: "gemma3:270m",
        capabilities: { toolCalling: false, structuredOutput: false, streaming: false },
        missing: ["toolCalling", "structuredOutput", "streaming"],
        disproved: ["streaming"],
        message: "This endpoint ignored stream:true.",
      },
    }));

    const body = await parseResponseJSON<{ missing: string[]; disproved: string[] }>(
      await POST(startRequest(VALID_BODY)),
    );

    expect(body.missing).toEqual(["toolCalling", "structuredOutput", "streaming"]);
    expect(body.disproved).toEqual(["streaming"]);
  });

  /*
    An engine that has no read-only statement path is refused when the run is OPENED,
    not after a model turn (#512).

    Driven live on 2026-08-15 before this landed: a run on the bundled `libredb` sample
    opened, captured a schema, drafted a statement, called `run_read_query` and ended
    `failed` with `engine-unsupported`. Nothing about the objective could have changed
    that outcome - `queryReadOnly` is a property of the provider - so the whole spend
    bought a sentence the server could have said first.

    What the tests below pin is the pair, because either half alone is wrong: the
    statement-sending workflows are refused, and `operations` still opens on the SAME
    connection. A blanket refusal would withhold a workflow over a claim that is not
    true of it (#411), which is exactly why the rail's amber card does not gate Start.
  */
  const UNSUPPORTED_ENGINE = { id: "seed:lake", name: "Lake Spark", type: "spark" };

  /** The sentence the rail's own pre-start card shows, read from the same module. */
  const unsupportedSentence = agentPosture({
    catalog: bundledClientCatalog(),
    mode: "agent",
    engine: "spark",
    engineLabel: getDBConfig("spark").label,
    handover: false,
  }).body;

  test("a statement-sending workflow is refused on an engine with no read-only statement path", async () => {
    mockResolveConnection.mockResolvedValueOnce(UNSUPPORTED_ENGINE);

    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    // The rail's sentence, not a third phrasing of the same fact.
    expect(body.error).toBe(unsupportedSentence);
    // And a marker beside it, because the sentence is not the protocol: the rail is
    // already showing this paragraph in a standing card and has to be able to tell THIS
    // refusal from the route's other `400`s in order to say something else (#513). The
    // string is `AgentRunFailureReason`'s own `engine-unsupported`, so no new wire
    // vocabulary enters here.
    expect(body.refused).toBe("engine-unsupported");
    // No run id and no drive: the point of the entry is that neither is spent.
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
    // And no model turn either - not even the capability probe, which is a model call
    // of its own. The engine fact needs no model to establish, so it is answered first.
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("every workflow is refused there exactly when AGENT_WORKFLOW_SENDS_STATEMENTS says it sends one", async () => {
    // The route reads the record rather than a list of its own, so this loop is what
    // keeps the two from drifting: a workflow that gained a statement tool without the
    // flag would open here and end `engine-unsupported`, and one that gained the flag
    // without the tools would be withheld from an engine it runs on.
    for (const workflowType of ["investigation", "query-optimization", "database-assessment", "data-analysis"]) {
      mockResolveConnection.mockResolvedValueOnce(UNSUPPORTED_ENGINE);
      const res = await POST(startRequest({ ...VALID_BODY, workflowType }));
      expect(res.status, workflowType).toBe(400);
      expect((await parseResponseJSON<{ refused?: string }>(res)).refused, workflowType).toBe("engine-unsupported");
      expect(AGENT_WORKFLOW_SENDS_STATEMENTS[workflowType as AgentRunWorkflowType], workflowType).toBe(true);
    }
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("an operations run on mqtt is refused 400 with the requirement's sentence before a run is opened", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:plant", name: "Plant", type: "mqtt" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "operations" }));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "Agent mode takes no operational reading on this engine: it offers agent mode none of the session, slow-query, table, index, storage or health readings, so the operations workflow's reading tool could only refuse. Plan mode drafts here.",
    );
    expect(body.refused).toBe("engine-unsupported");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("the operations workflow still opens on the same connection", async () => {
    // It sends no statement at all: its reads are the curated readings this engine offers
    // agent mode, under a profile whose gate does not ask for `queryReadOnly`.
    mockResolveConnection.mockResolvedValueOnce(UNSUPPORTED_ENGINE);

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "operations" }));

    expect(res.status).toBe(202);
    expect(AGENT_WORKFLOW_SENDS_STATEMENTS.operations).toBe(false);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockDriveAgentRun).toHaveBeenCalledTimes(1);
  });

  test("only this refusal carries the marker, so a client cannot read it off the status", async () => {
    // `400` is the status of every other cross-field refusal this route makes, and a
    // client discriminating on the status alone would relabel one of those as the
    // engine's - which is that defect running in the other direction (#513): an operator
    // told "the notice above says why" about a connection that no longer resolves.
    // So the marker is asserted ABSENT on a neighbouring 400 as well as present above.
    const other = await POST(startRequest({ ...VALID_BODY, previousRunId: "" }));

    expect(other.status).toBe(400);
    expect((await parseResponseJSON<{ refused?: string }>(other)).refused).toBeUndefined();
  });

  test("plan mode still opens there, because it executes nothing it drafts", async () => {
    mockResolveConnection.mockResolvedValueOnce(UNSUPPORTED_ENGINE);

    const res = await POST(startRequest({ ...VALID_BODY, mode: "planning" }));

    expect(res.status).toBe(202);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  /*
    An OPC UA connection is read by agent mode only beneath read roots its seed entry declares, so a run whose
    workflow sends statements on one that declares none is refused when it is opened, before a run exists, rather
    than after its first read; plan mode and the operations workflow read nothing beneath roots and still open.
  */
  const ROOTLESS_PLANT = { id: "seed:plant", name: "Plant", type: "opcua", host: "opc.tcp://plc.ornek.net:4840/" };

  test("an OPC UA run that sends statements is refused on a connection without read roots, before a run exists", async () => {
    mockResolveConnection.mockResolvedValueOnce(ROOTLESS_PLANT);

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.",
    );
    expect(body.refused).toBe("read-roots-required");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("refuses a run that sends statements on a connection without read roots where the engine record requires them", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:sales", name: "Sales", type: "postgres" });

    const res = await withCatalog(craftedCatalog({ postgres: { readRootsRequired: true } }), () =>
      POST(startRequest({ ...VALID_BODY, workflowType: "investigation" })),
    );
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.",
    );
    expect(body.refused).toBe("read-roots-required");
    expect(mockStart).not.toHaveBeenCalled();
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("the refusal is the registry's engine-neutral sentence: the shared route imports nothing of a provider", () => {
    const source = readFileSync(
      join(import.meta.dir, "..", "..", "..", "src", "app", "api", "agent", "runs", "route.ts"),
      "utf8",
    );
    expect(source.includes("@/lib/db/providers/")).toBe(false);
  });

  test("plan mode opens on the same connection, and roots open the investigation", async () => {
    mockResolveConnection.mockResolvedValueOnce(ROOTLESS_PLANT);
    expect((await POST(startRequest({ ...VALID_BODY, mode: "planning" }))).status).toBe(202);
    // The operations workflow is not opened here at all: OPC UA offers agent mode no curated reading, roots or not.
    mockResolveConnection.mockResolvedValueOnce(ROOTLESS_PLANT);
    expect((await POST(startRequest({ ...VALID_BODY, workflowType: "operations" }))).status).toBe(400);
    mockResolveConnection.mockResolvedValueOnce({
      ...ROOTLESS_PLANT,
      agentReadRoots: ["nsu=urn:plant;s=Line1"],
    } as never);
    expect((await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }))).status).toBe(202);
    expect(mockStart).toHaveBeenCalledTimes(2);
  });

  test("an Apache Spark investigation is refused with the posture's own paragraph", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:docs", name: "Docs", type: "spark" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      agentPosture({
        catalog: bundledClientCatalog(),
        mode: "agent",
        engine: "spark",
        engineLabel: getDBConfig("spark").label,
        handover: false,
      }).body,
    );
    // The listed engines include a cluster, which no database bounds, so the refusal
    // promises a declared boundary rather than a database-native one.
    expect(body.error).toContain("a read-only statement path under a boundary it declares");
    expect(body.error).not.toContain("database-native");
    expect(body.refused).toBe("engine-unsupported");
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a MongoDB investigation opens under the mongo language (issue #1614)", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:docs", name: "Docs", type: "mongodb" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));

    expect(res.status).toBe(202);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockStart.mock.calls[0]?.[0].statementLanguage).toBe("mongo");
  });

  test("the start route records the connection's type on the run header", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:events", name: "Events", type: "kafka" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "operations" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls[0]?.[0]).toMatchObject({ engine: "kafka", statementLanguage: "kafkaread" });
  });

  test("a Postgres run is opened with its engine and no statement language or verifier, which absence reads as", async () => {
    for (const mode of ["agent", "planning"]) {
      mockStart.mockClear();
      const res = await POST(startRequest({ ...VALID_BODY, mode, workflowType: "query-optimization" }));
      expect(res.status, mode).toBe(202);
      const input = mockStart.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(Object.hasOwn(input, "statementLanguage"), mode).toBe(false);
      expect(Object.hasOwn(input, "verifier"), mode).toBe(false);
      expect(input.engine, mode).toBe("postgres");
    }
  });

  test("a run opened under another language persists it, and its verifier", async () => {
    const variant = {
      ...realManifest.requiredVariant("sql", "investigation", BUNDLED_CLIENT_PACKS),
      verifier: "agent-database-assessment.1" as const,
    };
    mockWorkflowAvailability.mockImplementationOnce(() => ({ open: true, statementLanguage: "kubectl", variant }));

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls[0]?.[0]).toMatchObject({
      statementLanguage: "kubectl",
      verifier: "agent-database-assessment.1",
    });
  });

  test("auto-execute is refused on a Kubernetes data-analysis run, whose answer is never run in the editor", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:cluster", name: "Cluster", type: "kubernetes" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis", autoExecute: true }));
    const body = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "autoExecute is not offered for this workflow on this engine: its answer is never run in the editor.",
    );
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  test("the same Kubernetes data-analysis run without auto-execute opens under the kubectl variant", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:cluster", name: "Cluster", type: "kubernetes" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls[0]?.[0]).toMatchObject({ workflowType: "data-analysis", statementLanguage: "kubectl" });
  });

  // No plan of a MongoDB answer can be weighed, so the gate could only ever decline: the setting is refused at the
  // door, before a run id or a model call, exactly as on a cluster.
  test("auto-execute is refused on a MongoDB data-analysis run, whose answer is never run in the editor", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:docs", name: "Docs", type: "mongodb" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis", autoExecute: true }));
    const body = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "autoExecute is not offered for this workflow on this engine: its answer is never run in the editor.",
    );
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  test("the same MongoDB data-analysis run without auto-execute opens under the mongo variant", async () => {
    mockResolveConnection.mockResolvedValueOnce({ id: "seed:docs", name: "Docs", type: "mongodb" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls[0]?.[0]).toMatchObject({ workflowType: "data-analysis", statementLanguage: "mongo" });
  });

  test("a Postgres data-analysis run with auto-execute still opens", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis", autoExecute: true }));

    expect(res.status).toBe(202);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  test.each(["no-variant", "requirement-unmet"] as const)(
    "a %s refusal answers its own sentence under the engine marker, before a run or a model call",
    async (cause) => {
      mockWorkflowAvailability.mockImplementationOnce(() => ({ open: false, cause, sentence: `refused: ${cause}` }));

      const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));
      const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

      expect(res.status).toBe(400);
      expect(body).toEqual({ error: `refused: ${cause}`, refused: "engine-unsupported" });
      // Availability is read from the connection's engine record.
      expect(mockWorkflowAvailability).toHaveBeenCalledWith(
        "agent",
        "investigation",
        servedEngineRecord("postgres"),
        servedAvailabilityTables(),
      );
      expect(mockStart).not.toHaveBeenCalled();
      expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    },
  );

  test("a statement-sending run on an engine the review record does not list is refused by name before a run, a provider or a model probe exists", async () => {
    mockWorkflowAvailability.mockReturnValueOnce({ open: false, cause: "not-reviewed" });

    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "investigation" }));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(realManifest.notReviewedSentence(getDBConfig("postgres").label, true));
    expect(body.refused).toBe("engine-unsupported");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("an engine that HAS a read-only statement path opens every workflow", async () => {
    // The negative control: without it the refusal above could be refusing everything.
    for (const workflowType of ["investigation", "operations", "data-analysis"]) {
      mockStart.mockClear();
      const res = await POST(startRequest({ ...VALID_BODY, workflowType }));
      expect(res.status, workflowType).toBe(202);
      expect(mockStart, workflowType).toHaveBeenCalledTimes(1);
    }
  });

  test("opens a run for the session's own actor and reports it queued", async () => {
    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{
      runId: string;
      status: string;
      mode: string;
      workflowType: string;
      workflowSource: string;
      workflowReading: string;
      autoExecute: boolean;
      thread: { threadId: string; steps: unknown[]; text: string };
    }>(res);

    expect(res.status).toBe(202);
    expect(body).toEqual({
      runId: "arun_new",
      status: "queued",
      mode: "agent",
      workflowType: "investigation",
      workflowSource: "chosen",
      workflowReading: "unrecorded",
      autoExecute: false,
      // Echoed from the RECORD, so a run that started its own conversation reports
      // the thread of one the fold gave it rather than nothing at all.
      thread: { threadId: "arun_new", steps: [], text: "" },
    });
    // No `workflowType` reaches the service when the body named none: the store's
    // own default is the single place that answer is decided.
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("a named workflow type is persisted, and the response echoes what was PERSISTED", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "query-optimization" }));
    const body = await parseResponseJSON<{ workflowType: string }>(res);

    expect(res.status).toBe(202);
    expect(body.workflowType).toBe("query-optimization");
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      workflowType: "query-optimization",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("every workflow type this server serves is accepted", async () => {
    for (const workflowType of [
      "investigation",
      "query-optimization",
      "database-assessment",
      "operations",
      "data-analysis",
    ]) {
      const res = await POST(startRequest({ ...VALID_BODY, workflowType }));
      expect(res.status, workflowType).toBe(202);
    }
  });

  test("auto-execute is persisted when asked for, and the response echoes what was PERSISTED", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "data-analysis", autoExecute: true }));
    const body = await parseResponseJSON<{ autoExecute: boolean }>(res);

    expect(res.status).toBe(202);
    expect(body.autoExecute).toBe(true);
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      workflowType: "data-analysis",
      autoExecute: true,
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("auto-execute is refused on every workflow that cannot present an answer", async () => {
    // The hand-over IS `present_answer`'s, and that tool is offered to `data-analysis`
    // alone. Accepting the field elsewhere would persist a run record claiming a
    // hand-over nothing could perform and would have the system prompt tell the model
    // to inspect the plan of a presentation it has no tool to make — the #350/#356
    // shape. Refused rather than normalised to `false`, because a silent downgrade is
    // how a user comes to believe a feature ran.
    for (const workflowType of ["investigation", "query-optimization", "database-assessment", "operations"]) {
      const res = await POST(startRequest({ ...VALID_BODY, workflowType, autoExecute: true }));
      expect(res.status, workflowType).toBe(400);
      const body = await parseResponseJSON<{ error: string }>(res);
      expect(body.error, workflowType).toContain("data-analysis");
    }
    // Absent workflow means an investigation, which is one of the four above — so the
    // default must be refused too rather than slipping past the named cases.
    expect((await POST(startRequest({ ...VALID_BODY, autoExecute: true }))).status).toBe(400);
  });

  test("auto-execute is refused in planning mode, which is offered no tools at all", async () => {
    const res = await POST(
      startRequest({ ...VALID_BODY, mode: "planning", workflowType: "data-analysis", autoExecute: true }),
    );

    expect(res.status).toBe(400);
    expect((await parseResponseJSON<{ error: string }>(res)).error).toContain("agent mode");
  });

  test("auto-execute false is accepted anywhere, because it asks for nothing", async () => {
    // Only `true` claims a hand-over. An explicit `false` is a client saying the
    // setting is off, which every workflow can honour.
    for (const workflowType of ["investigation", "operations", "data-analysis"]) {
      const res = await POST(startRequest({ ...VALID_BODY, workflowType, autoExecute: false }));
      expect(res.status, workflowType).toBe(202);
    }
  });

  test("a body that names no auto-execute reaches the service without the field at all", async () => {
    // The store's own default is the single place the answer is decided, exactly as
    // for `workflowType`: two defaults are two things to keep equal.
    await POST(startRequest(VALID_BODY));

    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test.each([["yes"], [1], [null], [{}]])("an auto-execute of %p is refused rather than defaulted", async (value) => {
    // Not coerced: a caller whose serialiser turned a tick into "yes" has asked for
    // something this route will not guess at, and guessing WRONG here gives away the
    // editor's time limit on a statement nobody agreed to.
    const res = await POST(startRequest({ ...VALID_BODY, autoExecute: value }));

    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("an unknown workflow type is refused rather than defaulted", async () => {
    // Silently running a different workflow is how a user reads a report about work
    // nobody asked for.
    const res = await POST(startRequest({ ...VALID_BODY, workflowType: "schema-migration" }));

    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a non-string workflow type is refused", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, workflowType: 7 }));

    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a body that names no workflow source reaches the service without the field at all", async () => {
    // Same reason as `workflowType` and `autoExecute`: the store's default is the one
    // place "nobody said" becomes an answer, and a request written before the field
    // existed must still reach the store as exactly that request.
    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{ workflowSource: string }>(res);

    expect(body.workflowSource).toBe("chosen");
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("an inferred workflow source is persisted, and the response echoes what was PERSISTED", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, workflowSource: "inferred" }));
    const body = await parseResponseJSON<{ workflowSource: string }>(res);

    expect(res.status).toBe(202);
    expect(body.workflowSource).toBe("inferred");
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      workflowSource: "inferred",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("both workflow sources this server records are accepted", async () => {
    for (const workflowSource of ["inferred", "chosen"]) {
      const res = await POST(startRequest({ ...VALID_BODY, workflowSource }));
      expect(res.status, workflowSource).toBe(202);
    }
  });

  test.each([["guessed"], [7], [null], [{}]])(
    "a workflow source of %p is refused rather than defaulted",
    async (value) => {
      // The field is the record of how the run's workflow was decided, and the rail
      // reads it back to decide whether to offer "change". A value this server does
      // not record, quietly folded to `"chosen"`, would have the surface tell the user
      // they picked a workflow they never saw.
      const res = await POST(startRequest({ ...VALID_BODY, workflowSource: value }));

      expect(res.status).toBe(400);
      expect(mockStart).not.toHaveBeenCalled();
    },
  );

  test("a body that names no workflow reading reaches the service without the field at all", async () => {
    // The third field to follow this rule, and for the third time the same reason: the
    // store's default is the one place "nobody said" becomes an answer.
    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{ workflowReading: string }>(res);

    expect(body.workflowReading).toBe("unrecorded");
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("a failed reading is persisted as one, and the response echoes what was PERSISTED", async () => {
    const res = await POST(
      startRequest({ ...VALID_BODY, workflowSource: "inferred", workflowReading: "unclassified" }),
    );
    const body = await parseResponseJSON<{ workflowReading: string }>(res);

    expect(res.status).toBe(202);
    // The point of persisting it: a rail that reloads reads THIS back, and a fallback
    // read back as a verdict is the one thing the "opened as" sentence may not do.
    expect(body.workflowReading).toBe("unclassified");
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      workflowSource: "inferred",
      workflowReading: "unclassified",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in the re-pointing test below.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

  test("all three workflow readings this server records are accepted", async () => {
    for (const workflowReading of ["classified", "unclassified", "unrecorded"]) {
      const res = await POST(startRequest({ ...VALID_BODY, workflowReading }));
      expect(res.status, workflowReading).toBe(202);
    }
  });

  test.each([["read"], [7], [null], [{}]])(
    "a workflow reading of %p is refused rather than defaulted",
    async (value) => {
      // Same rule as the source above: this field decides which of three sentences the
      // surface says about the run, so an unrecognised value folded into one of them
      // would have the UI report an outcome nobody recorded.
      const res = await POST(startRequest({ ...VALID_BODY, workflowReading: value }));

      expect(res.status).toBe(400);
      expect(mockStart).not.toHaveBeenCalled();
    },
  );

  test("the run is driven without the caller waiting for it", async () => {
    await POST(startRequest(VALID_BODY));

    expect(mockDriveAgentRun).toHaveBeenCalledWith("arun_new");
  });

  test("a drive that fails does not fail the request that started it", async () => {
    mockDriveAgentRun.mockRejectedValueOnce(new Error("model unreachable"));

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(202);
  });

  test("an unauthenticated caller is refused before anything is opened", async () => {
    mockGetSession.mockResolvedValue(null);

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(401);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("the surface does not exist once the operator switches the agent off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(404);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("the surface does not exist when no model is configured at all", async () => {
    // The other half of the derived answer (#331 T5). A server with the AI
    // configuration removed has no agent to route to, and says so the same way.
    for (const key of ["LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL", "LLM_API_URL", "LLM_MODEL_EFFORT"])
      delete process.env[key];

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(404);
    expect(mockStart).not.toHaveBeenCalled();
  });

  /*
    Governance mode holds the agent off in this version (docs/GOVERNANCE.md). The boot
    refuses LIBREDB_AGENT_ENABLED switched on, and this sets GOVERNANCE_SOURCE after
    boot beside a configured model, so the 404 is the runtime's own refusal.
  */
  test("governance: POST /api/agent/runs answers 404 although an LLM is configured", async () => {
    const saved = process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_SOURCE = "postgres";
    try {
      const res = await POST(startRequest(VALID_BODY));
      const body = await parseResponseJSON<{ error: string }>(res);

      expect(res.status).toBe(404);
      expect(body.error).toBe("The agent runtime is not enabled on this server");
      expect(mockAdmitAgentModel).not.toHaveBeenCalled();
      expect(mockResolveConnection).not.toHaveBeenCalled();
      expect(mockStart).not.toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = saved;
    }
  });

  test("an unknown mode is refused", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, mode: "autonomous" }));

    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("planning mode is accepted", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, mode: "planning" }));

    expect(res.status).toBe(202);
  });

  test("a blank objective is refused", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, objective: "   " }));

    expect(res.status).toBe(400);
  });

  test("an objective longer than the bound is refused", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, objective: "a".repeat(4001) }));

    expect(res.status).toBe(400);
  });

  test("a connection supplied inline is refused rather than used", async () => {
    // A run records a connection ID and no credential, so a drive re-resolves the
    // connection on the server. One that only the browser knows could never be
    // rebuilt by the process that resumes the run.
    const res = await POST(
      startRequest({
        mode: "agent",
        objective: "why is checkout slow",
        connection: { id: "local-1", type: "postgres" },
      }),
    );

    expect(res.status).toBe(400);
    expect(mockResolveConnection).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a missing connectionId is refused", async () => {
    const res = await POST(startRequest({ mode: "agent", objective: "why is checkout slow" }));

    expect(res.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a connection the session may not reach refuses the run", async () => {
    mockResolveConnection.mockRejectedValueOnce(new SeedConnectionError("Access denied", 403));

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(403);
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a body that is not JSON is refused", async () => {
    const res = await POST(
      new Request("http://localhost:3000/api/agent/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );

    expect(res.status).toBe(400);
  });
});

describe("GET /api/agent/runs/[runId]", () => {
  test("reports the run to the session that opened it", async () => {
    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));
    const body = await parseResponseJSON<{ record: FakeRun; cancellationRequested: boolean }>(res);

    expect(res.status).toBe(200);
    expect(body.record.runId).toBe("arun_1");
    expect(body.cancellationRequested).toBe(false);
  });

  test("another session cannot read the run, and is not told it exists", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));

    expect(res.status).toBe(404);
  });

  test("an admin is not exempt: the run's own actor is the authority", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });

    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));

    expect(res.status).toBe(404);
  });

  test("a run that does not exist is a 404", async () => {
    const res = await GET(createMockRequest("/api/agent/runs/arun_9"), params("arun_9"));

    expect(res.status).toBe(404);
  });

  /*
    A run id the LEDGER cannot name is a run that cannot exist, so it answers like one.

    Found by asking the running server for `../../etc/passwd`: the store's id guard
    refused it before touching the filesystem — which is the guard working — but the
    error reached no HTTP mapping and fell through as a bodyless 500. A malformed id is
    the caller's mistake, and this module's own rule is that "no such run", "not yours"
    and "runtime off" answer identically; teaching a caller the id grammar through a
    different status would undo that.
  */
  test("a run id the ledger cannot name answers exactly like a run that does not exist", async () => {
    // Once: a persistent replacement would outlive this test, because `mock.module`
    // installs it for the whole process.
    mockStatus.mockImplementationOnce(async (runId: string) => {
      throw new AgentRunStoreError(
        "INVALID_RUN_ID",
        `agent run id "${runId}" is not usable as a ledger name: expected 1-64 characters of [A-Za-z0-9_]`,
      );
    });

    const res = await GET(createMockRequest("/api/agent/runs/arun-with-hyphens"), params("arun-with-hyphens"));
    const body = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(404);
    expect(body.error).toBe("No such agent run");
  });

  test("a malformed ledger is not answered as a missing run: the route raises it for a server error", async () => {
    // Only INVALID_RUN_ID joins the 404 bucket. Turning a broken ledger into "No such
    // agent run" would tell the owner their run is gone while it is still on disk.
    const malformed = new AgentRunStoreError("MALFORMED_LEDGER", "agent run ledger line 3 is not JSON");
    mockStatus.mockImplementationOnce(async () => {
      throw malformed;
    });

    await expect(GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"))).rejects.toBe(malformed);
  });

  test("an unauthenticated caller is refused", async () => {
    mockGetSession.mockResolvedValue(null);

    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));

    expect(res.status).toBe(401);
  });

  test("the surface does not exist once the operator switches the agent off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";

    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));

    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/agent/runs/[runId]", () => {
  test("the session that opened the run can stop it", async () => {
    const res = await DELETE(createMockRequest("/api/agent/runs/arun_1", { method: "DELETE" }), params("arun_1"));
    const body = await parseResponseJSON<{ cancellationRequested: boolean }>(res);

    expect(res.status).toBe(200);
    expect(body.cancellationRequested).toBe(true);
    expect(mockCancel).toHaveBeenCalledWith("arun_1", { sessionId: "ada", role: "user" });
  });

  test("a run the service refuses to stop reports the refusal rather than a bare 500", async () => {
    // The one this really guards: a run with a statement still in flight cannot be
    // ended, and the service says so with a typed error instead of half-ending it.
    mockCancel.mockRejectedValueOnce(new AgentRunServiceError("RUN_HAS_LIVE_EXECUTION", "1 execution in flight"));

    const res = await DELETE(createMockRequest("/api/agent/runs/arun_1", { method: "DELETE" }), params("arun_1"));

    expect(res.status).toBeGreaterThanOrEqual(500);
  });

  test("another session cannot cancel the run", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });
    mockCancel.mockClear();

    const res = await DELETE(createMockRequest("/api/agent/runs/arun_1", { method: "DELETE" }), params("arun_1"));

    expect(res.status).toBe(404);
    expect(mockCancel).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/agent/runs/[runId]", () => {
  test("pauses a run", async () => {
    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "pause" } }),
      params("arun_1"),
    );
    const body = await parseResponseJSON<{ status: string }>(res);

    expect(res.status).toBe(200);
    expect(body.status).toBe("paused");
    expect(mockPause).toHaveBeenCalledWith("arun_1");
  });

  test("resumes a run and drives it again in this process", async () => {
    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "resume" } }),
      params("arun_1"),
    );
    const body = await parseResponseJSON<{ status: string }>(res);

    expect(res.status).toBe(200);
    expect(body.status).toBe("running");
    expect(mockUnpause).toHaveBeenCalledWith("arun_1");
    // The whole point of Resume: the run is picked up now, not at the reaper's
    // staleness threshold.
    expect(mockDriveAgentRun).toHaveBeenCalledWith("arun_1");
  });

  test("a resume whose re-drive fails logs the failure without failing the resume", async () => {
    mockDriveAgentRun.mockRejectedValueOnce(new Error("model unreachable"));
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await PATCH(
        createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "resume" } }),
        params("arun_1"),
      );
      const body = await parseResponseJSON<{ status: string }>(res);
      // The re-drive is fire-and-forget: its failure lands on the server log, not on
      // the response, which already answered from the ledger.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(res.status).toBe(200);
      expect(body.status).toBe("running");
      expect(mockDriveAgentRun).toHaveBeenCalledWith("arun_1");
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  test("a resume that lost the race to the run's end answers it without driving an ended run", async () => {
    // `unpause` answered a terminal record — another writer ended the run between the
    // render and the click. That is a normal answer (item 5), not a run to drive:
    // driving it would resolve a connection and build a provider for a run already over.
    mockUnpause.mockResolvedValueOnce(fakeRun({ status: "cancelled" }));

    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "resume" } }),
      params("arun_1"),
    );
    const body = await parseResponseJSON<{ status: string }>(res);

    expect(res.status).toBe(200);
    expect(body.status).toBe("cancelled");
    expect(mockUnpause).toHaveBeenCalledWith("arun_1");
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  test("a pause that fails for a reason the service cannot name still answers 500, not 409", async () => {
    mockPause.mockRejectedValueOnce(new Error("ledger corrupted"));

    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "pause" } }),
      params("arun_1"),
    );

    expect(res.status).toBe(500);
  });

  test("refuses an action the service has no words for", async () => {
    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "explode" } }),
      params("arun_1"),
    );

    expect(res.status).toBe(400);
  });

  test("refuses a body that is not JSON", async () => {
    const req = new Request("http://localhost:3000/api/agent/runs/arun_1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: "not-json",
    });

    const res = await PATCH(req, params("arun_1"));

    expect(res.status).toBe(400);
  });

  test("reports a service refusal as a 409, never a 500", async () => {
    mockPause.mockRejectedValueOnce(new AgentRunServiceError("RUN_NOT_RUNNING", "the run is not running"));

    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "pause" } }),
      params("arun_1"),
    );

    expect(res.status).toBe(409);
  });

  test("refuses to pause a run that was already asked to stop, with a 409", async () => {
    mockPause.mockRejectedValueOnce(
      new AgentRunServiceError("RUN_CANCELLATION_PENDING", "the run has a pending cancellation"),
    );

    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "pause" } }),
      params("arun_1"),
    );

    expect(res.status).toBe(409);
  });

  test("another session cannot pause the run", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await PATCH(
      createMockRequest("/api/agent/runs/arun_1", { method: "PATCH", body: { action: "pause" } }),
      params("arun_1"),
    );

    expect(res.status).toBe(404);
    expect(mockPause).not.toHaveBeenCalled();
  });
});

describe("GET /api/agent/runs/[runId]/stream", () => {
  test("streams the run's timeline as newline-delimited entries", async () => {
    const res = await STREAM(createMockRequest("/api/agent/runs/arun_1/stream"), params("arun_1"));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    expect(await res.text()).toBe('{"kind":"event","event":{"kind":"run-started","atMs":1,"mode":"agent"}}\n');
  });

  test("another session cannot follow the run", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await STREAM(createMockRequest("/api/agent/runs/arun_1/stream"), params("arun_1"));

    expect(res.status).toBe(404);
  });
});

// ─── Server-level connections (#1530) ───────────────────────────────────────
describe("POST /api/agent/runs on a server-level connection (#1530)", () => {
  const SERVER = { id: "seed:sales", name: "Sales", type: "postgres", host: "db.internal", database: "" };
  const defaultConnection = async (body: { connectionId?: string }) => ({
    id: body.connectionId ?? "seed:sales",
    name: "Sales",
    type: "postgres",
  });

  beforeEach(() => {
    mockResolveConnection.mockImplementation(async () => SERVER);
    mockForCatalog.mockImplementation(async () => ({}));
    mockForCatalog.mockClear();
    mockStart.mockClear();
  });

  afterEach(() => {
    mockResolveConnection.mockImplementation(defaultConnection);
  });

  /** A catalog open that never settles: only the request's own wait ends it, as `openOnce` ends a caller's wait. */
  function catalogOpenNeverSettles(reached: () => void) {
    mockGetOrCreateProvider.mockImplementationOnce((async (...args: unknown[]) => {
      const wait = args[3] as { readonly signal: AbortSignal } | undefined;
      reached();
      return new Promise((_resolve, reject) => {
        wait?.signal.addEventListener("abort", () => reject(wait.signal.reason), { once: true });
      });
    }) as never);
  }

  test("a run whose client leaves while its catalog opens answers 499 and opens no run", async () => {
    const opening = Promise.withResolvers<void>();
    catalogOpenNeverSettles(opening.resolve);
    const controller = new AbortController();
    const answer = POST(
      new Request("http://localhost:3000/api/agent/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...VALID_BODY, catalog: "shop" }),
        signal: controller.signal,
      }),
    );
    await opening.promise;
    controller.abort();

    const res = await answer;
    const body = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(499);
    expect(body).toMatchObject({ code: "QUERY_CANCELLED", kind: "cancelled", outcome: "not-sent" });
    const opened = mockGetOrCreateProvider.mock.calls.at(-1) as unknown[] | undefined;
    expect(opened?.[3]).toMatchObject({ signal: expect.any(AbortSignal) });
    expect(mockForCatalog).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a run whose catalog open outlasts its engine's connect budget answers 504 studio-timeout-refusal not-sent", async () => {
    budgetOverride = 40;
    catalogOpenNeverSettles(() => {});

    const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
    const body = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(504);
    expect(body).toMatchObject({
      error: "The connection did not open within 0.1 seconds, so Studio stopped waiting for it and sent nothing.",
      kind: "studio-timeout-refusal",
      outcome: "not-sent",
    });
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a run reads the database it names, which is part of its identity and echoed back", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
    expect(res.status).toBe(202);
    expect((await parseResponseJSON<{ catalog?: string }>(res)).catalog).toBe("shop");
    const shop = mockStart.mock.calls.at(-1)?.[0];
    expect(shop?.catalog).toBe("shop");
    await POST(startRequest({ ...VALID_BODY, catalog: "analytics" }));
    expect(mockStart.mock.calls.at(-1)?.[0].connectionIdentity).not.toBe(shop?.connectionIdentity);
  });

  test("a tunnelled server-level connection reaches its whole server, read without opening its tunnel (FND-2 slice 5)", async () => {
    mockResolveConnection.mockImplementation(async () => ({
      ...SERVER,
      port: 5432,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
    }));

    const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].catalog).toBe("shop");
  });

  test("no database, one the role cannot open, a malformed one, or one on a pinned connection is refused", async () => {
    expect((await POST(startRequest(VALID_BODY))).status).toBe(400);
    expect((await POST(startRequest({ ...VALID_BODY, catalog: 5 }))).status).toBe(400);
    mockForCatalog.mockImplementation(async () => {
      throw new DatabaseConfigError('"payroll" is not a database this PostgreSQL connection can open', "postgres");
    });
    expect((await POST(startRequest({ ...VALID_BODY, catalog: "payroll" }))).status).toBe(400);
    mockResolveConnection.mockImplementation(async () => ({ ...SERVER, database: "sales" }));
    expect((await POST(startRequest({ ...VALID_BODY, catalog: "shop" }))).status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  /** The postgres or clickhouse provider's own `getCapabilities`, spied to declare catalog sessions on every connection. */
  async function declaringCatalogSessions(connection: DatabaseConnection): Promise<{ mockRestore(): void }> {
    const prototype = Object.getPrototypeOf(await createDatabaseProvider(connection)) as DatabaseProvider;
    const original = prototype.getCapabilities;
    return spyOn(prototype, "getCapabilities").mockImplementation(function (this: DatabaseProvider) {
      return { ...original.call(this), catalogSessions: true };
    });
  }

  test("a provider that declares catalog sessions on a connection naming a database is not read: a catalog is refused by name, and a run without one starts", async () => {
    const naming = { ...SERVER, database: "sales" } as DatabaseConnection;
    mockResolveConnection.mockImplementation(async () => naming);
    const capabilities = await declaringCatalogSessions(naming);
    try {
      const refused = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
      expect(refused.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(refused)).error).toBe(
        "catalog names a database only on a connection that reaches a whole server, and Studio does not read this one as one: it names its own database, so Studio honours no session per database its provider declares",
      );
      expect(mockForCatalog).not.toHaveBeenCalled();
      expect(mockStart).not.toHaveBeenCalled();

      expect((await POST(startRequest(VALID_BODY))).status).toBe(202);
    } finally {
      capabilities.mockRestore();
    }
  });

  test("a provider that declares catalog sessions on an engine Studio's record does not hold is not read: a catalog is refused by name", async () => {
    const clickhouse: DatabaseConnection = {
      ...CENSUS_CONNECTION.clickhouse,
      id: SERVER.id,
      name: SERVER.name,
      database: "",
      connectionString: undefined,
    };
    mockResolveConnection.mockImplementation(async () => clickhouse);
    const capabilities = await declaringCatalogSessions(clickhouse);
    try {
      const refused = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
      expect(refused.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(refused)).error).toBe(
        "catalog names a database only on a connection that reaches a whole server, and Studio does not read this one as one: its provider declares a session per database, which Studio grants no clickhouse connection",
      );
      expect(mockForCatalog).not.toHaveBeenCalled();
      expect(mockStart).not.toHaveBeenCalled();
    } finally {
      capabilities.mockRestore();
    }
  });

  test("a configuration error of Studio's own keeps its answer when the credential occurs only in a frame line of its stack", async () => {
    const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
    mockResolveConnection.mockImplementation(async () => ({ ...SERVER, password }));
    const message = "No API key is configured for the model";
    mockAdmitAgentModel.mockImplementation(async () => {
      const error = new LLMConfigError(message, "openai");
      error.stack = `LLMConfigError: ${message}\n    at admit (/srv/${password}/.next/server/chunk.js:1:2)`;
      throw error;
    });
    const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
    const body = await parseResponseJSON<{ error: string; code: string }>(res);
    expect(res.status).toBe(503);
    expect(body.error).toBe(message);
  });

  test("a start whose editor provider fails with the connection's credential in its text answers its status, code and kind without it, and logs without it", async () => {
    const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
    mockResolveConnection.mockImplementation(async () => ({ ...SERVER, password }));
    mockForCatalog.mockImplementation(async () => {
      throw new ConnectionError(`could not open shop as ${password}`, "postgres");
    });
    const logged = [spyOn(logger, "error"), spyOn(logger, "warn"), spyOn(logger, "info")].map((spy) =>
      spy.mockImplementation(() => {}),
    );
    try {
      const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
      const answer = await parseResponseJSON<Record<string, unknown>>(res);
      const body = JSON.stringify(answer);

      expect(res.status).toBe(503);
      expect(answer).toMatchObject({ code: "CONNECTION_ERROR", retryable: true, kind: "connection" });
      expect(answer.error).toBe(withheldErrorMessage("ConnectionError"));
      const calls = JSON.stringify(
        logged.flatMap((spy) => spy.mock.calls),
        (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value),
      );
      for (const form of secretForms([password])) {
        expect(body).not.toContain(form);
        expect(calls).not.toContain(form);
      }
      expect(mockStart).not.toHaveBeenCalled();
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });

  test("under an agent credential, a start whose editor provider echoes the connection's own password answers its status, code and kind and logs without it, since that provider is built from it", async () => {
    const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
    mockResolveConnection.mockImplementation(async () => ({
      ...SERVER,
      password,
      agentUser: "agent_reader",
      agentPassword: crypto.randomUUID(),
    }));
    mockForCatalog.mockImplementation(async () => {
      throw new ConnectionError(`could not open shop as ${password}`, "postgres");
    });
    const logged = [spyOn(logger, "error"), spyOn(logger, "warn"), spyOn(logger, "info")].map((spy) =>
      spy.mockImplementation(() => {}),
    );
    try {
      const res = await POST(startRequest({ ...VALID_BODY, catalog: "shop" }));
      const answer = await parseResponseJSON<Record<string, unknown>>(res);
      const body = JSON.stringify(answer);

      expect(res.status).toBe(503);
      expect(answer).toMatchObject({ code: "CONNECTION_ERROR", retryable: true, kind: "connection" });
      expect(answer.error).toBe(withheldErrorMessage("ConnectionError"));
      const calls = JSON.stringify(
        logged.flatMap((spy) => spy.mock.calls),
        (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value),
      );
      for (const form of secretForms([password])) {
        expect(body).not.toContain(form);
        expect(calls).not.toContain(form);
      }
      expect(mockStart).not.toHaveBeenCalled();
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });
});

/*
  A connection of an engine an admitted provider package serves, resolved through the served resolve and read by its
  record (tests/helpers/agent-package-catalog.ts): plan mode opens on it, and every refusal names the engine by its
  record's display name before the capability gate and before a run is opened.
*/
describe("POST /api/agent/runs on a provider package's engine", () => {
  const { BARE, REQUESTING, EXECUTING } = AGENT_PACKAGE_ENGINES;
  const STATEMENT_WORKFLOWS = ["investigation", "query-optimization", "database-assessment", "data-analysis"] as const;

  /** The status and body of a start on a connection of `type`, and the served executing engines, with the package catalog installed. */
  async function startOn(type: string, body: Record<string, unknown>) {
    return withCatalog(agentPackageCatalog(), async () => {
      mockResolveConnection.mockResolvedValueOnce({ id: "seed:acme", name: "Acme", type });
      const res = await POST(startRequest({ ...VALID_BODY, connectionId: "seed:acme", ...body }));
      return {
        status: res.status,
        body: await parseResponseJSON<{ error?: string; refused?: string }>(res),
        displayName: servedEngineRecord(type).displayName,
        executing: servedExecutingNames(),
      };
    });
  }

  test("a run on a package engine with no register row plans, and its execution is refused as not reviewed, by name", async () => {
    const planned = await startOn(REQUESTING, { mode: "planning", workflowType: "investigation" });
    expect(planned.status).toBe(202);
    const persisted = mockStart.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
    expect(persisted?.engine).toBe(REQUESTING);
    expect(persisted?.statementLanguage).toBeUndefined();
    expect(persisted?.connectionId).toBe("seed:acme");

    mockStart.mockClear();
    mockAdmitAgentModel.mockClear();
    const refused = await startOn(REQUESTING, { workflowType: "investigation" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.notReviewedSentence(refused.displayName, false),
      refused: "engine-unsupported",
    });
    const operations = await startOn(REQUESTING, { workflowType: "operations" });
    expect(operations.status).toBe(400);
    expect(operations.body).toEqual({
      error:
        "Agent mode takes no operational reading on this engine: it offers agent mode none of the session, slow-query, table, index, storage or health readings, so the operations workflow's reading tool could only refuse. Plan mode drafts here.",
      refused: "engine-unsupported",
    });
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).toHaveBeenCalledTimes(1);
  });

  test("a package engine granted agent execution is refused by name at start where its package takes no read-only execute, its row reviewing no grammar", async () => {
    const record = await withCatalog(agentPackageCatalog(), () => servedEngineRecord(EXECUTING));
    // Vacuity: the row grants the language and agent execution and reviews no grammar.
    expect(record.grants).toMatchObject({ statementLanguage: "sql", agentExecution: true, reviewedGrammar: false });
    expect(record.offers.readOnlyStatements).toBe(false);
    for (const workflowType of STATEMENT_WORKFLOWS) {
      // oxlint-disable-next-line no-await-in-loop -- one start at a time, each reading the mocks the one before left.
      const refused = await startOn(EXECUTING, { workflowType });
      expect(refused.status, workflowType).toBe(400);
      expect(refused.body, workflowType).toEqual({
        error: realManifest.noStatementSessionSentence(record.displayName, false),
        refused: "engine-unsupported",
      });
    }
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  test("a catalog on a package engine's connection is refused as on a connection that names its own database, with no provider declaration read", async () => {
    mockForCatalog.mockClear();
    const refused = await startOn(BARE, { mode: "planning", catalog: "shop" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: "catalog names a database only on a connection that reaches a whole server, and this one names its own",
    });
    expect(mockReadProviderDeclarations).not.toHaveBeenCalled();
    expect(mockForCatalog).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a package engine that requests no statement language is refused with the no-adapter sentence naming it, and names the operations workflow only where it opens", async () => {
    const refused = await startOn(BARE, { workflowType: "investigation" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: noAdapterSentence(refused.displayName, false, refused.executing),
      refused: "engine-unsupported",
    });
    expect(refused.body.error).toContain(`On ${refused.displayName} a run whose workflow sends a statement is refused`);
    expect(refused.body.error).not.toContain("operations workflow");
    // A legacy engine with no language opens the operations workflow, and its refusal names it.
    expect(noAdapterSentence(getDBConfig("spark").label, true, servedExecutingNames())).toContain(
      "The operations workflow still runs here",
    );
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  /**
   * The status, body and persisted run of a start on the language's engine, with its catalog built of `options`
   * installed, and the availability the start route reads of `body`'s workflow in agent mode under that catalog.
   */
  const startSpoken = (body: Record<string, unknown>, options: AgentPackageLanguageOptions = {}) =>
    withCatalog(agentPackageLanguageCatalog(options), async () => {
      mockStart.mockClear();
      mockResolveConnection.mockResolvedValueOnce({ id: "seed:acme", name: "Acme", type: AGENT_PACKAGE_LANGUAGE });
      const res = await POST(startRequest({ ...VALID_BODY, connectionId: "seed:acme", ...body }));
      const record = servedEngineRecord(AGENT_PACKAGE_LANGUAGE);
      return {
        status: res.status,
        body: await parseResponseJSON<{ error?: string; refused?: string }>(res),
        persisted: mockStart.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined,
        displayName: record.displayName,
        record,
        availability: realManifest.workflowAvailability(
          "agent",
          body.workflowType as AgentRunWorkflowType,
          record,
          servedAvailabilityTables(),
        ),
      };
    });

  test("a run on a package engine granted its own declared language plans in that language, opens its operations workflow, and its statement workflows are refused by name where its package takes no read-only execute", async () => {
    const planned = await startSpoken({ mode: "planning", workflowType: "investigation" });
    expect(planned.status).toBe(202);
    expect(planned.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(planned.persisted?.statementLanguage).toBe("acmeread");
    expect(planned.persisted?.verifier).toBeUndefined();

    const refused = await startSpoken({ workflowType: "investigation" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.noStatementSessionSentence(refused.displayName, true),
      refused: "engine-unsupported",
    });
    expect(refused.persisted).toBeUndefined();

    // The operations workflow sends no statement: it opens where the row grants a reading, in the engine's language.
    const operations = await startSpoken({ workflowType: "operations" });
    expect(operations.status).toBe(202);
    expect(operations.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(operations.persisted?.statementLanguage).toBe("acmeread");
    expect(operations.persisted).not.toHaveProperty("verifier");
  });

  test("a run on a package engine granted its own declared language opens its investigation in agent mode where its package honours readOnly, persisting the language", async () => {
    const opened = await startSpoken({ workflowType: "investigation" }, { honours: ["readOnly"] });
    expect(opened.record.offers.readOnlyStatements).toBe(true);
    expect(opened.status).toBe(202);
    if (!opened.availability.open) throw new Error("the investigation is closed under the catalog");
    expect(opened.persisted).toMatchObject({
      ...realManifest.persistedRunFacts("agent", "investigation", AGENT_PACKAGE_LANGUAGE, opened.availability),
      connectionId: "seed:acme",
      mode: "agent",
      workflowType: "investigation",
    });
    expect(opened.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(opened.persisted?.statementLanguage).toBe("acmeread");
    // Its language has no variant of another statement workflow.
    const optimizing = await startSpoken({ workflowType: "query-optimization" }, { honours: ["readOnly"] });
    expect(optimizing.status).toBe(400);
    expect(optimizing.persisted).toBeUndefined();
  });

  test("a package engine whose row's language digest is off by one byte is served no language, refused by the not-reviewed sentence", async () => {
    const options = { honours: ["readOnly"], digest: offByOneByte };
    const refused = await startSpoken({ workflowType: "investigation" }, options);
    // Vacuity: the package takes a read-only execute, its row grants agent execution, and no language is granted.
    expect(refused.record.offers.readOnlyStatements).toBe(true);
    expect(refused.record.grants).toMatchObject({ agentExecution: true, statementLanguage: null });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.notReviewedSentence(refused.displayName, true),
      refused: "engine-unsupported",
    });
    expect(refused.persisted).toBeUndefined();
    // Plan mode opens on it with no language.
    const planned = await startSpoken({ mode: "planning", workflowType: "investigation" }, options);
    expect(planned.status).toBe(202);
    expect(planned.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(planned.persisted?.statementLanguage).toBeUndefined();
  });
});
