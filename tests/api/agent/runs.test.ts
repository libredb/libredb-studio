/**
 * The agent run routes (#329 T9): start, status, cancel and the run's timeline.
 *
 * What these pin, beyond the ordinary shape checks: a session verified in the
 * handler rather than trusted from the middleware, a run that is invisible to every
 * session but its own, and a surface that does not exist at all while the runtime
 * flag is off.
 */

import { describe, test, expect, mock, spyOn, beforeEach, afterEach, beforeAll, afterAll } from "bun:test";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AgentRunServiceError } from "@/lib/agent/run-service";
import { logger } from "@/lib/logger";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import * as realSeed from "@/lib/seed/resolve-connection";
import * as realGate from "@/lib/agent/capability-gate";
import * as realManifest from "@/lib/agent/agent-manifest";
import type { AgentDeclaredLanguageId } from "@/lib/agent/agent-manifest";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import { LLMConfigError } from "@/lib/llm/types";
import { AgentRunStoreError, AgentRunUnavailableError } from "@/lib/agent/run-store";
import { noAdapterSentence } from "@/lib/agent/posture";
import { AGENT_PERMISSIONS } from "@/lib/agent/permission";
import { packSnapshot } from "@/lib/agent/packed-snapshot";
import type { AgentPermission } from "@/lib/agent/types";
import { craftedCatalog } from "../../helpers/package-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
import { servedResolveOver } from "../../helpers/served-resolve";
import {
  AGENT_PACKAGE_ENGINES,
  AGENT_PACKAGE_LANGUAGE,
  agentPackageCatalog,
  agentPackageLanguageCatalog,
  type AgentPackageLanguageOptions,
  offByOneByte,
} from "../../helpers/agent-package-catalog";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord, servedEngines } from "@/lib/db/server-catalog";
import { BUNDLED_CLIENT_PACKS } from "../../helpers/bundled-agent-registry";

/** The display names of the served engines whose records grant agent execution, in the catalog's order. */
function servedExecutingNames(): string[] {
  return [...servedEngines().values()]
    .filter((record) => record.grants.agentExecution)
    .map((record) => record.displayName);
}

const { SeedConnectionError } = realSeed;

// PostgreSQL is served from its provider package (#3177), so every case resolves its record from the committed package's
// catalog, and a case that crafts a grant crafts it on that catalog.
const fileCatalog = () => servingCommittedPackages("provider-postgres");
beforeAll(() => installServerCatalog(fileCatalog()));
afterAll(forgetServerCatalog);

// ─── Session ────────────────────────────────────────────────────────────────

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string; idpSubject?: string; idpIssuer?: string } | null> => ({
    role: "user",
    username: "ada",
  }),
);

// ─── The connection the run is opened against ───────────────────────────────

const mockAdmitAgentModel = mock<typeof realGate.admitAgentModel>(async () => ({
  kind: "allowed",
  protocol: "native",
}));

// A connection that names its own database: PostgreSQL's connection that names none reaches its whole server, where a
// run names the database it reads in `catalog` (tests/api/agent/runs-server-level.test.ts).
const mockResolveConnection = mock(
  async (body: { connectionId?: string }): Promise<{ id: string; name: string; type: string; database?: string }> => ({
    id: body.connectionId ?? "seed:sales",
    name: "Sales",
    type: "postgres",
    database: "sales",
  }),
);

const mockForCatalog = mock(async (_catalog: string) => ({}));
// The provider stands for the connection it is handed, which `catalogChoice` reads.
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
  permission?: string;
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
    permission?: string;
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

const realStatus = async (runId: string) => {
  const record = runs.get(runId);
  return record === undefined ? null : { record, cancellationRequested: false };
};
const mockStatus = mock(realStatus);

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
 * Re-applied in `beforeEach` as well as at import time, so each test starts from the modules as this file
 * registers them.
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
  mock.module("@/lib/agent/agent-manifest", () => ({
    ...realManifest,
    workflowAvailability: mockWorkflowAvailability,
  }));
  mock.module("@/lib/agent/runtime", () => ({
    getAgentRunService: mock(async () => ({
      start: mockStart,
      status: mockStatus,
      cancel: mockCancel,
      conversationHead: async () => null,
      follow: mockStream,
      pause: mockPause,
      unpause: mockUnpause,
    })),
    driveAgentRun: mockDriveAgentRun,
    // Listed although this file's routes never call it: the stub stands in for the whole module.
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

const VALID_BODY = { permission: "read-data", objective: "why is checkout slow", connectionId: "seed:sales" };

beforeEach(() => {
  installMocks();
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
  mockPause.mockClear();
  mockUnpause.mockClear();
  mockWorkflowAvailability.mockClear();
  // The captured original, not the namespace's: once the module is replaced, the namespace answers the mock itself.
  mockWorkflowAvailability.mockImplementation(realWorkflowAvailability);
});

afterEach(() => {
  restoreAgentModel();
});

describe("control 3.4, 3.42: POST /api/agent/runs", () => {
  // A user's own stored connection (#3632) resolves under its own: id, as the stored resolve answers it, and the run
  // records that id and the identity of what it reads, which each drive and hand-over hold it to.
  const OWN_BODY = { ...VALID_BODY, connectionId: "own:c1" };

  test("a start on an own: connection records the own: id and its identity", async () => {
    const res = await POST(startRequest(OWN_BODY));

    expect(res.status).toBe(202);
    expect(mockResolveConnection).toHaveBeenCalledWith({ connectionId: "own:c1" }, expect.anything());
    expect(mockStart.mock.calls.at(-1)?.[0]).toMatchObject({
      connectionId: "own:c1",
      connectionIdentity: expect.any(String),
    });
  });

  test("a run that starts its own conversation writes no thread, so its ledger is the bytes it always was", async () => {
    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls.at(-1)?.[0].thread).toBeUndefined();
  });

  test.each([[""], ["   "], [7], [null]])(
    "a catalog of %p is refused before the connection is resolved: one named must be a non-empty string",
    async (catalog) => {
      const res = await POST(startRequest({ ...VALID_BODY, catalog }));

      expect(res.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(res)).error).toBe(
        "catalog must be a non-empty string when provided",
      );
      expect(mockResolveConnection).not.toHaveBeenCalled();
      expect(mockStart).not.toHaveBeenCalled();
    },
  );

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
    the way every route answers one, so the panel shows the sentence and offers no other permission.
  */
  test.each([
    ["read-data", "agent"],
    ["suggest-only", "planning"],
  ])(
    "a reasoning effort the model refuses is answered as a configuration error before a %s run opens",
    async (permission, mode) => {
      const message =
        'LLM_MODEL_EFFORT "none" was refused for the model "gpt-6.1-sol" (openai). Change LLM_MODEL_EFFORT or unset it.';
      mockAdmitAgentModel.mockImplementation(async () => {
        throw new LLMConfigError(message, "openai", "effort_refused");
      });

      const res = await POST(startRequest({ ...VALID_BODY, permission }));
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
    question the panel asks of it. An endpoint that refused the tool request establishes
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
    true of it (#411).
  */
  // No legacy engine lacks a read-only statement path since Snowflake, the last, moved into its provider package, so the
  // pair below holds on a crafted record only for the operations half (backlog PP392).

  test("an operations run on an engine that offers agent mode no reading is refused 400 with the requirement's sentence before a run is opened", async () => {
    // PostgreSQL's record, crafted to offer agent mode no reading.
    mockResolveConnection.mockResolvedValueOnce({
      id: "seed:plant",
      name: "Plant",
      type: "postgres",
      database: "plant",
    });

    const res = await withCatalogInPlaceOf(
      fileCatalog,
      craftedCatalog({ postgres: { agentReadings: [] } }, {}, fileCatalog()),
      () => POST(startRequest({ ...VALID_BODY, permission: "server-activity" })),
    );
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      'The agent takes no operational reading on this engine: it is offered none of the session, slow-query, table, index, storage or health readings, so there is no server activity for it to read. Use "Can read data" or "Only suggests queries" here.',
    );
    expect(body.refused).toBe("engine-unsupported");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  /*
    A connection of an engine whose record requires read roots is read by agent mode only beneath read roots its seed
    entry declares, so a run whose workflow sends statements on one that declares none is refused when it is opened,
    before a run exists, rather than after its first read; plan mode reads nothing beneath roots and still opens.
  */
  test("refuses a run that sends statements on a connection without read roots where the engine record requires them", async () => {
    mockResolveConnection.mockResolvedValueOnce({
      id: "seed:sales",
      name: "Sales",
      type: "postgres",
      database: "sales",
    });

    const res = await withCatalogInPlaceOf(
      fileCatalog,
      craftedCatalog({ postgres: { readRootsRequired: true } }, {}, fileCatalog()),
      () => POST(startRequest(VALID_BODY)),
    );
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(
      "This connection declares no read roots: the agent reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.",
    );
    expect(body.refused).toBe("read-roots-required");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("plan mode opens on a connection without read roots where the engine record requires them, and roots open the investigation", async () => {
    // PostgreSQL's record, crafted to require read roots and to offer agent mode no reading.
    const rootless = { id: "seed:sales", name: "Sales", type: "postgres", database: "sales" };
    await withCatalogInPlaceOf(
      fileCatalog,
      craftedCatalog({ postgres: { readRootsRequired: true, agentReadings: [] } }, {}, fileCatalog()),
      async () => {
        mockResolveConnection.mockResolvedValueOnce(rootless);
        expect((await POST(startRequest({ ...VALID_BODY, permission: "suggest-only" }))).status).toBe(202);
        // The operations workflow is not opened here at all: the record offers agent mode no curated reading, roots or not.
        mockResolveConnection.mockResolvedValueOnce(rootless);
        expect((await POST(startRequest({ ...VALID_BODY, permission: "server-activity" }))).status).toBe(400);
        mockResolveConnection.mockResolvedValueOnce({
          ...rootless,
          agentReadRoots: [`root-${crypto.randomUUID()}`],
        } as never);
        expect((await POST(startRequest(VALID_BODY))).status).toBe(202);
      },
    );
    expect(mockStart).toHaveBeenCalledTimes(2);
  });

  test("a Postgres run is opened with its engine and no statement language, which absence reads as, and an agent run with its rule", async () => {
    for (const permission of ["read-data", "suggest-only"]) {
      mockStart.mockClear();
      const res = await POST(startRequest({ ...VALID_BODY, permission }));
      expect(res.status, permission).toBe(202);
      const input = mockStart.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(Object.hasOwn(input, "statementLanguage"), permission).toBe(false);
      expect(input.verifier, permission).toBe(permission === "read-data" ? "agent-investigation.2" : undefined);
      expect(input.engine, permission).toBe("postgres");
    }
  });

  test("a run opened under another language persists it, and its verifier", async () => {
    const variant = {
      ...realManifest.requiredVariant("sql", "investigation", BUNDLED_CLIENT_PACKS),
      verifier: "agent-database-assessment.1" as const,
    };
    // The planted declared language's name: a language other than SQL, whatever module or package states it.
    const statementLanguage = "acmeread" as AgentDeclaredLanguageId;
    mockWorkflowAvailability.mockImplementationOnce(() => ({ open: true, statementLanguage, variant }));

    const res = await POST(startRequest(VALID_BODY));

    expect(res.status).toBe(202);
    expect(mockStart.mock.calls[0]?.[0]).toMatchObject({
      statementLanguage: "acmeread",
      verifier: "agent-database-assessment.1",
    });
  });

  test.each(["no-variant", "requirement-unmet"] as const)(
    "a %s refusal answers its own sentence under the engine marker, before a run or a model call",
    async (cause) => {
      mockWorkflowAvailability.mockImplementationOnce(() => ({ open: false, cause, sentence: `refused: ${cause}` }));

      const res = await POST(startRequest(VALID_BODY));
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

    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{ error: string; refused?: string }>(res);

    expect(res.status).toBe(400);
    expect(body.error).toBe(realManifest.notReviewedSentence(servedEngineRecord("postgres").displayName, true));
    expect(body.refused).toBe("engine-unsupported");
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockGetOrCreateProvider).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
  });

  test("an engine that HAS a read-only statement path opens every permission", async () => {
    // The negative control: without it the refusal above could be refusing everything.
    for (const permission of ["read-data", "suggest-only", "server-activity"]) {
      mockStart.mockClear();
      const res = await POST(startRequest({ ...VALID_BODY, permission }));
      expect(res.status, permission).toBe(202);
      expect(mockStart, permission).toHaveBeenCalledTimes(1);
    }
  });

  test("opens a run for the session's own actor and reports it queued", async () => {
    const res = await POST(startRequest(VALID_BODY));
    const body = await parseResponseJSON<{
      runId: string;
      status: string;
      permission: string;
      thread: { threadId: string; steps: unknown[]; text: string };
    }>(res);

    expect(res.status).toBe(202);
    expect(body).toEqual({
      runId: "arun_new",
      status: "queued",
      permission: "read-data",
      // Echoed from the RECORD, so a run that started its own conversation reports
      // the thread of one the fold gave it rather than nothing at all.
      thread: { threadId: "arun_new", steps: [], text: "" },
    });
    expect(mockStart).toHaveBeenCalledWith({
      mode: "agent",
      permission: "read-data",
      workflowType: "investigation",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      engine: "postgres",
      verifier: "agent-investigation.2",
      // The database behind that record, fingerprinted by the route (B68). Asserted as a
      // presence here and by value in tests/api/agent/ask-in-conversation.test.ts.
      connectionIdentity: expect.any(String),
      objective: "why is checkout slow",
    });
  });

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

  test("the permission that only suggests is accepted", async () => {
    const res = await POST(startRequest({ ...VALID_BODY, permission: "suggest-only" }));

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
        permission: "read-data",
        objective: "why is checkout slow",
        connection: { id: "local-1", type: "postgres" },
      }),
    );

    expect(res.status).toBe(400);
    expect(mockResolveConnection).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a missing connectionId is refused", async () => {
    const res = await POST(startRequest({ permission: "read-data", objective: "why is checkout slow" }));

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

describe("control 1.14: agent runs of two subjects that share one display name", () => {
  const FIRST = { role: "user", username: "chef", idpSubject: "s-1", idpIssuer: "https://idp.example.test" };
  const SECOND = { ...FIRST, idpSubject: "s-2" };

  /** Starts a run as `FIRST` and keeps it, ended, under the actor the route recorded. */
  async function startedByFirst(): Promise<void> {
    mockGetSession.mockResolvedValue(FIRST);
    expect((await POST(startRequest(VALID_BODY))).status).toBe(202);
    const [{ actor }] = mockStart.mock.calls.at(-1) as unknown as [Pick<FakeRun, "actor">];
    runs.set("arun_first", fakeRun({ runId: "arun_first", status: "succeeded", actor }));
  }

  test("a run is its subject's alone, also after the display name changes", async () => {
    await startedByFirst();
    const read = () => GET(createMockRequest("/api/agent/runs/arun_first"), params("arun_first"));

    expect((await read()).status).toBe(200);
    mockGetSession.mockResolvedValue({ ...FIRST, username: "chef.renamed" });
    expect((await read()).status).toBe(200);
    mockGetSession.mockResolvedValue(SECOND);
    expect((await read()).status).toBe(404);
  });

  test("the run keeps the display name beside the subject, for the log lines of its drive", async () => {
    await startedByFirst();

    expect(mockStart.mock.calls.at(-1)?.[0]).toMatchObject({ actor: { role: "user", username: "chef" } });
  });

  test("the other subject is not told of a run this build cannot read", async () => {
    await startedByFirst();
    const { actor } = runs.get("arun_first") as FakeRun;
    const refusal = { field: "workflowType", reason: "unknown", sentence: "unreadable" } as never;
    mockStatus.mockImplementation(async () => {
      throw new AgentRunUnavailableError("arun_first", actor as never, refusal);
    });
    try {
      mockGetSession.mockResolvedValue(SECOND);
      expect((await GET(createMockRequest("/api/agent/runs/arun_first"), params("arun_first"))).status).toBe(404);

      mockGetSession.mockResolvedValue(FIRST);
      expect((await GET(createMockRequest("/api/agent/runs/arun_first"), params("arun_first"))).status).toBe(409);
    } finally {
      mockStatus.mockImplementation(realStatus);
    }
  });

  test("a run an earlier release recorded under the display name is served to neither", async () => {
    runs.set("arun_old", fakeRun({ runId: "arun_old", actor: { sessionId: "chef", role: "user" } }));

    for (const session of [FIRST, SECOND]) {
      mockGetSession.mockResolvedValue(session);
      // oxlint-disable-next-line no-await-in-loop -- one session at a time, as the mock holds one.
      expect((await GET(createMockRequest("/api/agent/runs/arun_old"), params("arun_old"))).status).toBe(404);
    }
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

  test("sends a capture as the stream does, with its objects counted and not listed", async () => {
    const started = { kind: "run-started", atMs: 1, mode: "agent" };
    const objects = [{ name: "orders", columns: [], indexes: [] }];
    const snapshot = { connectionId: "seed:sales", fingerprint: "ctx_1", capturedAtMs: 2, objects };
    const capture = { kind: "context-captured", atMs: 2, fingerprint: "ctx_1", tableCount: 1, snapshot };
    runs.set("arun_1", fakeRun({ events: [started, capture] }));

    const res = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));
    const body = await parseResponseJSON<{ record: FakeRun; cancellationRequested: boolean }>(res);

    expect(body).toEqual({
      record: fakeRun({ events: [started, { ...capture, snapshot: { ...snapshot, objects: [], objectCount: 1 } }] }),
      cancellationRequested: false,
    });
  });

  test("sends a capture with its objects packed as the one that lists them, on this route and on the stream", async () => {
    const snapshot = {
      objects: [{ name: "orders", columns: [], indexes: [] }],
      connectionId: "seed:sales",
      fingerprint: "ctx_1",
      capturedAtMs: 2,
    };
    const capture = { kind: "context-captured", atMs: 2, fingerprint: "ctx_1", tableCount: 1 };
    const sent = async (event: Record<string, unknown>) => {
      runs.set("arun_1", fakeRun({ events: [event] }));
      const report = await GET(createMockRequest("/api/agent/runs/arun_1"), params("arun_1"));
      mockStream.mockResolvedValueOnce(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ kind: "event", event });
            controller.close();
          },
        }),
      );
      const stream = await STREAM(createMockRequest("/api/agent/runs/arun_1/stream"), params("arun_1"));
      return [await report.text(), await stream.text()];
    };

    const packed = await sent({ ...capture, packedSnapshot: await packSnapshot(snapshot) });

    expect(packed).toEqual(await sent({ ...capture, snapshot }));
    for (const text of packed) expect(text).toContain('"objects":[],');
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

  test("sends a capture with an empty object list and the number of its objects, and every other member as recorded", async () => {
    const capture = {
      kind: "context-captured",
      atMs: 2,
      fingerprint: "ctx_1",
      tableCount: 2,
      charged: { statements: 3, elapsedMs: 9 },
      snapshot: {
        connectionId: "seed:orders",
        fingerprint: "ctx_1",
        capturedAtMs: 2,
        kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
        unreadCatalogParts: [{ part: "indexes", reason: "refused" }],
        objects: [
          { name: "orders", columns: [], indexes: [] },
          { name: "customers", columns: [], indexes: [] },
        ],
      },
    };
    const bare = { kind: "context-captured", atMs: 3, fingerprint: "ctx_2", tableCount: 1 };
    const opened = { kind: "run-opened", atMs: 1, runId: "arun_1", mode: "agent" };
    mockStream.mockResolvedValueOnce(
      new ReadableStream({
        start(controller) {
          controller.enqueue(opened);
          controller.enqueue({ kind: "event", event: capture });
          controller.enqueue({ kind: "event", event: bare });
          controller.close();
        },
      }),
    );

    const res = await STREAM(createMockRequest("/api/agent/runs/arun_1/stream"), params("arun_1"));

    const lines = (await res.text())
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    const { objects, ...rest } = capture.snapshot;
    expect(lines).toEqual([
      opened,
      // The list stays, empty: a page of an earlier release, still open, reads its length.
      { kind: "event", event: { ...capture, snapshot: { ...rest, objects: [], objectCount: objects.length } } },
      { kind: "event", event: bare },
    ]);
  });

  test("another session cannot follow the run", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await STREAM(createMockRequest("/api/agent/runs/arun_1/stream"), params("arun_1"));

    expect(res.status).toBe(404);
  });
});

// ─── Server-level connections (#1530) ───────────────────────────────────────
// A run on a server-level connection of a provider package's engine, which names the database it reads in `catalog`,
// is held by tests/api/agent/runs-server-level.test.ts over a planted package; a catalog on a connection that serves no
// catalog session is refused, as the package describe below pins.

/*
  A connection of an engine an admitted provider package serves, resolved through the served resolve and read by its
  record (tests/helpers/agent-package-catalog.ts): plan mode opens on it, and every refusal names the engine by its
  record's display name before the capability gate and before a run is opened.
*/
describe("control 3.42: POST /api/agent/runs on a provider package's engine", () => {
  const { BARE, REQUESTING, EXECUTING } = AGENT_PACKAGE_ENGINES;

  /** The status and body of a start on a connection of `type`, and the served executing engines, with the package catalog installed. */
  async function startOn(type: string, body: Record<string, unknown>) {
    return withCatalogInPlaceOf(fileCatalog, agentPackageCatalog(), async () => {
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
    const planned = await startOn(REQUESTING, { permission: "suggest-only" });
    expect(planned.status).toBe(202);
    const persisted = mockStart.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
    expect(persisted?.engine).toBe(REQUESTING);
    expect(persisted?.statementLanguage).toBeUndefined();
    expect(persisted?.connectionId).toBe("seed:acme");

    mockStart.mockClear();
    mockAdmitAgentModel.mockClear();
    const refused = await startOn(REQUESTING, { permission: "read-data" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.notReviewedSentence(refused.displayName, false),
      refused: "engine-unsupported",
    });
    const operations = await startOn(REQUESTING, { permission: "server-activity" });
    expect(operations.status).toBe(400);
    expect(operations.body).toEqual({
      error:
        'The agent takes no operational reading on this engine: it is offered none of the session, slow-query, table, index, storage or health readings, so there is no server activity for it to read. Use "Only suggests queries" here.',
      refused: "engine-unsupported",
    });
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).toHaveBeenCalledTimes(1);
  });

  test("a package engine granted agent execution is refused by name at start where its package takes no read-only execute, its row reviewing no grammar", async () => {
    const record = await withCatalogInPlaceOf(fileCatalog, agentPackageCatalog(), () => servedEngineRecord(EXECUTING));
    // Vacuity: the row grants the language and agent execution and reviews no grammar.
    expect(record.grants).toMatchObject({ statementLanguage: "sql", agentExecution: true, reviewedGrammar: false });
    expect(record.offers.readOnlyStatements).toBe(false);
    const refused = await startOn(EXECUTING, { permission: "read-data" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.noStatementSessionSentence(record.displayName),
      refused: "engine-unsupported",
    });
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockDriveAgentRun).not.toHaveBeenCalled();
  });

  test("a catalog on a package engine's connection is refused as on a connection that names its own database, with no provider declaration read", async () => {
    mockForCatalog.mockClear();
    const refused = await startOn(BARE, { permission: "suggest-only", catalog: "shop" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: "catalog names a database only on a connection that reaches a whole server, and this one names its own",
    });
    expect(mockForCatalog).not.toHaveBeenCalled();
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  test("a package engine that requests no statement language is refused with the no-adapter sentence naming it, and names the operations workflow only where it opens", async () => {
    const refused = await startOn(BARE, { permission: "read-data" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: noAdapterSentence(refused.displayName, false, refused.executing),
      refused: "engine-unsupported",
    });
    expect(refused.body.error).toContain(`On ${refused.displayName} a question that reads data is refused`);
    expect(refused.body.error).not.toContain("Reads server activity");
    // An engine with no language that offers a reading opens the operations workflow, and its refusal names it by its permission.
    expect(noAdapterSentence("Acme Store", true, servedExecutingNames())).toContain(
      '"Reads server activity" still works here',
    );
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  /**
   * The status, body and persisted run of a start on the language's engine, with its catalog built of `options`
   * installed, and the availability the start route reads of its permission's workflow in agent mode under that catalog.
   */
  const startSpoken = (body: { readonly permission: AgentPermission }, options: AgentPackageLanguageOptions = {}) =>
    withCatalogInPlaceOf(fileCatalog, agentPackageLanguageCatalog(options), async () => {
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
          AGENT_PERMISSIONS[body.permission].workflowType,
          record,
          servedAvailabilityTables(),
        ),
      };
    });

  test("a run on a package engine granted its own declared language plans in that language, opens its operations workflow, and its statement workflows are refused by name where its package takes no read-only execute", async () => {
    const planned = await startSpoken({ permission: "suggest-only" });
    expect(planned.status).toBe(202);
    expect(planned.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(planned.persisted?.statementLanguage).toBe("acmeread");
    expect(planned.persisted?.verifier).toBeUndefined();

    const refused = await startSpoken({ permission: "read-data" });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({
      error: realManifest.noStatementSessionSentence(refused.displayName),
      refused: "engine-unsupported",
    });
    expect(refused.persisted).toBeUndefined();

    // The operations workflow sends no statement: it opens where the row grants a reading, in the engine's language.
    const operations = await startSpoken({ permission: "server-activity" });
    expect(operations.status).toBe(202);
    expect(operations.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(operations.persisted?.statementLanguage).toBe("acmeread");
    expect(operations.persisted?.verifier).toBe("agent-operations.2");
  });

  test("a run on a package engine granted its own declared language opens its investigation in agent mode where its package honours readOnly, persisting the language", async () => {
    const opened = await startSpoken({ permission: "read-data" }, { honours: ["readOnly"] });
    expect(opened.record.offers.readOnlyStatements).toBe(true);
    expect(opened.status).toBe(202);
    if (!opened.availability.open) throw new Error("the investigation is closed under the catalog");
    expect(opened.persisted).toMatchObject({
      ...realManifest.persistedRunFacts("agent", AGENT_PACKAGE_LANGUAGE, opened.availability),
      connectionId: "seed:acme",
      mode: "agent",
      workflowType: "investigation",
    });
    expect(opened.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(opened.persisted?.statementLanguage).toBe("acmeread");
  });

  test("a package engine whose row's language digest is off by one byte is served no language, refused by the not-reviewed sentence", async () => {
    const options = { honours: ["readOnly"], digest: offByOneByte };
    const refused = await startSpoken({ permission: "read-data" }, options);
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
    const planned = await startSpoken({ permission: "suggest-only" }, options);
    expect(planned.status).toBe(202);
    expect(planned.persisted?.engine).toBe(AGENT_PACKAGE_LANGUAGE);
    expect(planned.persisted?.statementLanguage).toBeUndefined();
  });
});
