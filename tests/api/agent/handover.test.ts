/**
 * Replaying the answer a run handed to the editor (#373 review).
 *
 * The security finding this route exists to answer: the hand-over used to reach the
 * ORDINARY editor route, a plain read-write session whose only protection was a
 * syntactic check. The agent's own read is bounded by the ENGINE — `BEGIN READ ONLY`
 * on PostgreSQL, `PRAGMA query_only` on SQLite — so the same statement text could be
 * harmless where the run proved it and harmful where it was replayed.
 *
 * What this file pins is the whole of the new boundary, and each test is one half of
 * a sentence that would otherwise be a promise:
 *
 *  - The statement is the LEDGER's. The request carries none, so nothing a user types
 *    can reach this profile and there is no "run this read-only" endpoint here.
 *  - The connection is the LEDGER's too, resolved server-side under the run's own
 *    persisted actor.
 *  - The gate's outcome is honoured: only an answer the run recorded as
 *    `auto-executed` is replayed.
 *  - It runs through `queryReadOnly` under `agent-handover`, never `query()`, and
 *    with the budget the checkbox names, through the host core's read-only execute
 *    under the request's signal and the host's page budget.
 */

import { describe, test, expect, mock, beforeEach, afterEach, spyOn, beforeAll, afterAll } from "bun:test";
import { sessionPrincipal } from "@/lib/session-principal";
import { randomUUID } from "node:crypto";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AGENT_HANDOVER_BUDGET, AGENT_HANDOVER_READ_ALLOWANCE } from "@/lib/agent/execution-policy";
import { byteBudgetSentence, rowBudgetSentence, TIME_BUDGET_PREFIX } from "@/lib/db/read-only-budget";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  CutValueRefusal,
  ExecutionProfileError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  SerialisedResultRefusal,
  StudioProfileRefusal,
  TimeBudgetRefusal,
} from "@/lib/db/errors";
import { PROVIDER_TEXT_WITHHELD, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { logger } from "@/lib/logger";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { seedRolesOf } from "@/lib/seed/roles";
import type { SeedConnection } from "@/lib/seed/types";
import * as realAuth from "@/lib/auth";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servedResolveOver } from "../../helpers/served-resolve";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import {
  AGENT_PACKAGE_ENGINES,
  AGENT_PACKAGE_LANGUAGE,
  agentPackageCatalog,
} from "../../helpers/agent-package-catalog";
import { craftedCatalog, withCatalog, withEngineRecord } from "../../helpers/package-catalog";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";

// The replay's statement runs through the host core's read-only execute, so this file installs one for its requests.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const ANSWER_SQL = "SELECT region, SUM(net_total) AS net_total FROM orders GROUP BY region";

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string; idpSubject?: string; idpIssuer?: string } | null> => ({
    role: "user",
    username: "ada",
  }),
);

function answerEvent(overrides: Record<string, unknown> = {}) {
  return {
    kind: "answer-composed",
    atMs: 3,
    sql: ANSWER_SQL,
    artifact: {
      correlationId: "corr-answer",
      runId: "arun_1",
      operationId: "sql.query.read",
      summary: { rowCount: 2, columnNames: ["region", "net_total"], elapsedMs: 11 },
    },
    presentation: { kind: "table" },
    handover: "auto-executed",
    ...overrides,
  };
}

function fakeRun(
  events: unknown[] = [answerEvent()],
  actor: { sessionId: string; username?: string; role: string } = { sessionId: "ada", role: "user" },
) {
  return {
    runId: "arun_1",
    mode: "agent",
    workflowType: "data-analysis",
    status: "succeeded",
    autoExecute: true,
    actor,
    connectionId: "seed:sales",
    objective: "which region sells most",
    events: [{ kind: "run-started", atMs: 1, mode: "agent" }, ...events],
  };
}

let runs: Map<string, ReturnType<typeof fakeRun>>;

/**
 * The real provider factory, taken before the module is replaced: the acquisition of a legacy engine's provider is
 * stood in for, and a provider package's read-only statement session is the factory's own, whose opener refuses a
 * package that takes no read-only execute before anything opens.
 */
const realFactory = { ...(await import("@/lib/db/factory")) };

const mockStatus = mock(async (runId: string) => {
  const record = runs.get(runId);
  return record === undefined ? null : { record, cancellationRequested: false };
});

// The legacy acquisition is stood in for, so the connection is a legacy record's: LibreDB's committed package record,
// which grants agent execution, crafted to offer a legacy provider, its execution-profile acquisition and its catalog
// session, as the route's legacy arm reads them. No shipped engine is legacy since LibreDB moved into its provider package
// (#3182); the route's legacy arm goes with the legacy machinery in M18a (backlog PP398), and its package arm is held by
// tests/api/agent/handover-package-engine.test.ts.
const SEED_CONNECTION = { id: "seed:sales", name: "Sales", type: "libredb" };
const fileCatalog = () => servingCommittedPackages("provider-libredb");
beforeAll(() => installServerCatalog(fileCatalog()));
afterAll(forgetServerCatalog);

const mockResolveConnection = mock(
  async (_body: { connectionId?: string }, _session: { role: string; username: string }) => SEED_CONNECTION,
);
/** The read-only statement session open a replay would reach the database through, which no case here reaches. */
// The factory's opener of a read-only statement session, recorded and handed on to the real one.
const mockOpenStatements = mock(realFactory.getOrCreateReadOnlyStatementSession);

// One stand-in class for every install, so a module that extends it at its first load (the run's connection identity
// refusal) is still answered by the route as the refusal it is after a later install.
class StandInSeedConnectionError extends Error {
  constructor(
    message: string,
    public statusCode: number,
  ) {
    super(message);
    this.name = "SeedConnectionError";
  }
}

function installMocks(): void {
  mock.module("@/lib/auth", () => ({
    ...realAuth,
    getSession: mockGetSession,
    readSession: mock(async () => {
      const s = await mockGetSession();
      return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
    }),
  }));
  mock.module("@/lib/agent/runtime", () => ({
    getAgentRunService: mock(async () => ({ status: mockStatus })),
    driveAgentRun: mock(async () => ({ runId: "arun_1", status: "succeeded" })),
    readAgentArtifact: mock(() => undefined),
  }));
  mock.module("@/lib/seed/resolve-connection", () => ({
    resolveServedConnection: servedResolveOver(mockResolveConnection),
    SeedConnectionError: StandInSeedConnectionError,
  }));
  mock.module("@/lib/db/factory", () => ({ ...realFactory, getOrCreateReadOnlyStatementSession: mockOpenStatements }));
}

installMocks();

const { POST } = await import("@/app/api/agent/runs/[runId]/handover/route");
const { CONNECTION_CHANGED_MESSAGE } = await import("@/lib/agent/run-connection-identity");

function params(runId = "arun_1") {
  return { params: Promise.resolve({ runId }) };
}

function request(runId = "arun_1", body?: unknown): Request {
  return createMockRequest(`/api/agent/runs/${runId}/handover`, { method: "POST", ...(body ? { body } : {}) });
}

beforeEach(() => {
  installMocks();
  clearRateLimitState();
  runs = new Map([["arun_1", fakeRun()]]);
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
  mockResolveConnection.mockClear();
  mockOpenStatements.mockClear();
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
});

afterEach(() => {
  restoreAgentModel();
});

// The two opens here held the legacy execution-profile acquisition (`acquireExecutionProfileProvider`), which serves no
// engine since LibreDB, the last legacy engine, moved into its provider package (#3182): the server catalog refuses a
// record that offers a legacy provider no legacy adapter serves, so no record reaches it. A package engine's open is
// held by tests/api/agent/handover-package-engine.test.ts ("a package engine's open that outlasts its record's connect
// budget answers 504 not-sent"); the acquisition goes with the legacy machinery in M18a (backlog PP398).

describe("control 3.4: POST /api/agent/runs/[runId]/handover", () => {
  // The replays here ran on the legacy execution-profile acquisition, which no record reaches since LibreDB, the last
  // legacy engine, moved into its provider package (#3182). Their claims on a package engine's replay are held by
  // tests/api/agent/handover-package-engine.test.ts: "an auto-executed answer of a package engine is replayed on its
  // read-only statement session, and a request never names the statement", "a package engine's replay opens the run's own
  // connection as the run's actor, ...", "a run recorded with a database on a connection that serves no catalog session
  // is refused by name before anything opens", "a run recorded with a database on a server-level connection replays its
  // answer in that database", "a package engine's replay runs under the hand-over budget, ...",
  // "a package engine's replay hands its package a read allowance of the request's own, ..." and "a package engine's
  // replay answers its cells and vector columns in the form a legacy replay has, and its failure in the words its record
  // grants"; the review record's refusal before any send is held by the agent statement gate's own tests. The acquisition
  // goes with the legacy machinery in M18a (backlog PP398).

  test("a run whose gate declined is refused, and told so", async () => {
    runs.set("arun_1", fakeRun([answerEvent({ handover: "applied", handoverWarning: "the plan reads as expensive" })]));

    const res = await POST(request(), params());
    const body = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(409);
    expect(body.error).toContain("did not hand this statement over");
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("a run that was never opened with auto-execute is refused the same way", async () => {
    runs.set("arun_1", fakeRun([answerEvent({ handover: "none" })]));

    const res = await POST(request(), params());

    expect(res.status).toBe(409);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("a declared language's answer, recorded with no hand-over, is never replayed on its engine", async () => {
    // A declared language's variants refuse auto-execute, so its answer is recorded `none`. The route must refuse it
    // on that record alone, before it resolves the engine or reaches its read path. The planted package engine of a
    // declared language stands for any such engine.
    mockResolveConnection.mockResolvedValue({ id: "seed:acme", name: "Acme", type: AGENT_PACKAGE_LANGUAGE });
    try {
      runs.set("arun_1", {
        ...fakeRun([
          answerEvent({
            sql: '{"read": "topics"}',
            handover: "none",
            artifact: {
              correlationId: "corr-answer",
              runId: "arun_1",
              operationId: "acmeread.query.read",
              summary: { rowCount: 2, columnNames: ["NAME", "STATUS"], elapsedMs: 4 },
            },
          }),
        ]),
        autoExecute: false,
        connectionId: "seed:acme",
      });

      const res = await POST(request(), params());

      expect(res.status).toBe(409);
      expect(mockOpenStatements).not.toHaveBeenCalled();
    } finally {
      mockResolveConnection.mockResolvedValue(SEED_CONNECTION);
    }
  });

  test("a run that composed no answer has nothing to replay", async () => {
    runs.set("arun_1", fakeRun([]));

    const res = await POST(request(), params());

    expect(res.status).toBe(404);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("another session cannot replay the statement, and is not told the run exists", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await POST(request(), params());

    expect(res.status).toBe(404);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("the owner's subject replays it, and the connection is resolved under its display name and subject", async () => {
    const identity = { username: "chef", idpSubject: "s-1", idpIssuer: "https://idp.example.test" };
    const actor = { sessionId: sessionPrincipal(identity), username: "chef", role: "user" };
    runs.set("arun_1", fakeRun([answerEvent()], actor));
    mockGetSession.mockResolvedValue({ role: "user", ...identity });

    await POST(request(), params());

    expect(mockResolveConnection).toHaveBeenCalledWith({ connectionId: "seed:sales" }, { role: "user", ...identity });
  });

  test("hand-over of an own: run whose connection changed answers 409 and replays nothing", async () => {
    const started = { id: "own:c1", name: "Mine", type: "libredb", host: "a.example", user: "reader" };
    const fields = servedEngineRecord("libredb").connection.agentIdentityFields;
    runs.set("arun_1", {
      ...fakeRun(),
      connectionId: "own:c1",
      connectionIdentity: connectionIdentity(started as never, fields),
    } as ReturnType<typeof fakeRun>);
    mockResolveConnection.mockResolvedValueOnce({ ...started, host: "b.example" } as typeof SEED_CONNECTION);

    const response = await POST(request(), params());

    expect([response.status, (await response.json()).error]).toEqual([409, CONNECTION_CHANGED_MESSAGE]);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("an admin is not exempt", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });

    const res = await POST(request(), params());

    expect(res.status).toBe(404);
  });

  test("an unauthenticated caller is refused", async () => {
    mockGetSession.mockResolvedValue(null);

    const res = await POST(request(), params());

    expect(res.status).toBe(401);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });

  test("the surface does not exist once the operator switches the agent off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";

    const res = await POST(request(), params());

    expect(res.status).toBe(404);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });
});

// "the hand-over's statement on the host core" and "a provider's own budget refusal" ran their statement on the legacy
// acquisition's provider, which no record reaches since LibreDB moved into its provider package (#3182); a package's
// read-only execute under the host core, its page budget and its budget refusal kinds are held engine-neutrally by
// tests/unit/lib/api/read-only-execute.test.ts and tests/unit/lib/api/package-errors.test.ts (backlog PP398).

describe("control 3.43: a replay whose provider's text carries the connection's credential", () => {
  // The failures here were raised by the legacy acquisition or its provider, which no record reaches since LibreDB moved
  // into its provider package (#3182); every word a package's error kind carries to a client passes core's scrub on route
  // answers, refusals and warnings, held by tests/security/package-error-kind-scrub.test.ts, and a package replay's
  // failure in the words its record grants by tests/api/agent/handover-package-engine.test.ts (backlog PP398).

  test("a connection that no longer resolves is answered before any provider is built", async () => {
    mockResolveConnection.mockRejectedValueOnce(new Error("the connection is gone"));
    const res = await POST(request(), params());
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(mockOpenStatements).not.toHaveBeenCalled();
  });
});

describe("the hand-over on a provider package's engine", () => {
  type RefusalBody = { error: string; code?: string; kind?: string; outcome?: string };

  test("a hand-over of a run on a package engine that takes no read-only execute is refused by name before any session opens", async () => {
    // The route's log of an unhandled refusal is silenced; the answer is what the case reads.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The answer the legacy acquisition's refusal of an engine with no read-only statement path got, measured with
      // `createErrorResponse` on its `StudioProfileRefusal` before LibreDB, the last legacy engine, moved into its provider
      // package (#3182): no record reaches that acquisition since (backlog PP398).
      const legacy = { status: 500, code: "INTERNAL_ERROR", kind: undefined, outcome: undefined };

      for (const engine of Object.values(AGENT_PACKAGE_ENGINES)) {
        // oxlint-disable-next-line no-await-in-loop -- one hand-over at a time, each under the catalog it installs.
        const { res, body, displayName } = await withCatalogInPlaceOf(fileCatalog, agentPackageCatalog(), async () => {
          mockResolveConnection.mockResolvedValueOnce({ id: "seed:acme", name: "Acme", type: engine });
          const answered = await POST(request(), params());
          return {
            res: answered,
            body: await parseResponseJSON<RefusalBody>(answered),
            displayName: servedEngineRecord(engine).displayName,
          };
        });
        // The provider factory's opener of the package's read-only statement session refuses it, in its sentence.
        expect(body.error, engine).toBe(
          `The provider package of ${displayName} takes no read-only execute (it does not list readOnly among the request fields it honours), so Studio opens no read-only statement session on it.`,
        );
        expect({ status: res.status, code: body.code, kind: body.kind, outcome: body.outcome }, engine).toEqual({
          status: legacy.status,
          code: legacy.code,
          kind: legacy.kind,
          outcome: legacy.outcome,
        });
      }
      // The opener was asked once per engine, and refused each before any session opened.
      expect(mockOpenStatements).toHaveBeenCalledTimes(Object.values(AGENT_PACKAGE_ENGINES).length);
    } finally {
      error.mockRestore();
    }
  });
});
