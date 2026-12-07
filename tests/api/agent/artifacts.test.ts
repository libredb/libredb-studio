/**
 * Reading one artifact a run produced (#329 T11).
 *
 * The rail cites artifacts; this is the only route that hands their ROWS back, and
 * what it pins is where the authority for that comes from:
 *
 *  - The run's own ledger decides whether a correlation id belongs to it. The
 *    artifact store is process-wide and holds every live run's results, so asking it
 *    first would let a caller read another run's rows by naming their own run.
 *  - Results are held in process memory and released when a run ends, so "the run
 *    finished and its rows are gone" is an ordinary answer rather than a failure —
 *    and it is a DIFFERENT answer from "no such artifact", because a user who was
 *    reading a report deserves to know which of the two happened.
 */

import { describe, test, expect, mock, beforeEach, afterEach, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { ownLanguagePlanFormat, withPlan } from "../../helpers/package-catalog";
import { plantedSqlEngine } from "../../helpers/planted-sql-engine";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { getExplainStrategy } from "@/lib/explain";

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "ada" }),
);

const READ_ARTIFACT = {
  correlationId: "corr_9",
  runId: "arun_1",
  operationId: "sql.query.read",
  summary: { rowCount: 2, columnNames: ["id", "total"], elapsedMs: 12 },
};

const RESULT = {
  rows: [
    { id: 1, total: 10 },
    { id: 2, total: 20 },
  ],
  fields: ["id", "total"],
  rowCount: 2,
  executionTime: 12,
};

function fakeRun() {
  return {
    runId: "arun_1",
    mode: "agent",
    status: "running",
    actor: { sessionId: "ada", role: "user" },
    connectionId: "seed:sales",
    objective: "why is checkout slow",
    events: [
      { kind: "run-started", atMs: 1, mode: "agent" },
      { kind: "tool-completed", atMs: 2, stepId: "s1", artifact: READ_ARTIFACT },
    ],
  };
}

let runs: Map<string, ReturnType<typeof fakeRun>>;
/** What the process-wide store currently holds, keyed the way it keys. */
let held: Map<string, { correlationId: string; runId: string; operationId: string; value: unknown }>;

const mockStatus = mock(async (runId: string) => {
  const record = runs.get(runId);
  return record === undefined ? null : { record, cancellationRequested: false };
});

const mockReadAgentArtifact = mock((correlationId: string) => held.get(correlationId));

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
    readAgentArtifact: mockReadAgentArtifact,
  }));
}

installMocks();

const { GET } = await import("@/app/api/agent/runs/[runId]/artifacts/[correlationId]/route");

function params(runId: string, correlationId: string) {
  return { params: Promise.resolve({ runId, correlationId }) };
}

function request(runId = "arun_1", correlationId = "corr_9"): Request {
  return createMockRequest(`/api/agent/runs/${runId}/artifacts/${correlationId}`);
}

beforeEach(() => {
  installMocks();
  clearRateLimitState();
  runs = new Map([["arun_1", fakeRun()]]);
  held = new Map([["corr_9", { ...READ_ARTIFACT, value: RESULT }]]);
  mockGetSession.mockResolvedValue({ role: "user", username: "ada" });
  mockReadAgentArtifact.mockClear();
  // A configured model is what makes the surface exist since #331 T5; the flag is
  // only the off-switch, so the absence test below sets it to a negative value.
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
});

afterEach(() => {
  restoreAgentModel();
});

describe("GET /api/agent/runs/[runId]/artifacts/[correlationId]", () => {
  test("hands back the rows the run stored, with the operation that produced them", async () => {
    const res = await GET(request(), params("arun_1", "corr_9"));
    const body = await parseResponseJSON<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    // Exactly these four: the rows already describe their own shape, so the ledger's
    // summary is not restated beside them where the two could disagree.
    expect(Object.keys(body).toSorted()).toEqual(["correlationId", "operationId", "result", "runId"]);
    expect(body.runId).toBe("arun_1");
    expect(body.correlationId).toBe("corr_9");
    // The operation id comes from the LEDGER entry, which outlives the process, not
    // from the in-memory copy the rows came from.
    expect(body.operationId).toBe("sql.query.read");
    expect((body.result as typeof RESULT).rows).toEqual(RESULT.rows);
  });

  // The grid this feeds would otherwise show NULL where the model's text said NaN.
  test("hands back NaN and the infinities as words, not as null", async () => {
    held.set("corr_9", {
      ...READ_ARTIFACT,
      value: {
        ...RESULT,
        rows: [{ f: Number.NaN, r: Number.POSITIVE_INFINITY, n: Number.NEGATIVE_INFINITY, z: null }],
      },
    });

    const res = await GET(request(), params("arun_1", "corr_9"));
    const body = await parseResponseJSON<{ result: { rows: unknown[] } }>(res);

    expect(res.status).toBe(200);
    expect(body.result.rows).toEqual([{ f: "NaN", r: "Infinity", n: "-Infinity", z: null }]);
  });

  test("the operation reported is the ledger's, not the in-memory copy's", async () => {
    // The ledger is the record that outlives the process; the store is what this
    // process happens to hold. Where they disagree, the durable one is the answer.
    held.set("corr_9", { ...READ_ARTIFACT, operationId: "sql.explain.estimate", value: RESULT });

    const res = await GET(request(), params("arun_1", "corr_9"));
    const body = await parseResponseJSON<{ operationId: string }>(res);

    expect(body.operationId).toBe("sql.query.read");
  });

  test("an artifact this run's ledger does not name is not read from the store at all", async () => {
    held.set("corr_other", {
      correlationId: "corr_other",
      runId: "arun_2",
      operationId: "sql.query.read",
      value: RESULT,
    });

    const res = await GET(request("arun_1", "corr_other"), params("arun_1", "corr_other"));

    expect(res.status).toBe(404);
    expect(mockReadAgentArtifact).not.toHaveBeenCalled();
  });

  test("an artifact the store no longer holds is reported as released, not as missing", async () => {
    held.clear();

    const res = await GET(request(), params("arun_1", "corr_9"));
    const body = await parseResponseJSON<{ error: string; reason: string }>(res);

    expect(res.status).toBe(410);
    expect(body.reason).toBe("released");
    expect(body.error).toContain("no longer");
  });

  test("a stored entry belonging to another run is refused even when the ledger names it", async () => {
    // Defence in depth: the store is process-wide, and correlation ids come from the
    // audit layer rather than from this route.
    held.set("corr_9", { ...READ_ARTIFACT, runId: "arun_2", value: RESULT });

    const res = await GET(request(), params("arun_1", "corr_9"));

    expect(res.status).toBe(410);
  });

  test("another session cannot read the artifact, and is not told the run exists", async () => {
    mockGetSession.mockResolvedValue({ role: "user", username: "grace" });

    const res = await GET(request(), params("arun_1", "corr_9"));

    expect(res.status).toBe(404);
    expect(mockReadAgentArtifact).not.toHaveBeenCalled();
  });

  test("an admin is not exempt", async () => {
    mockGetSession.mockResolvedValue({ role: "admin", username: "root" });

    const res = await GET(request(), params("arun_1", "corr_9"));

    expect(res.status).toBe(404);
  });

  test("an unauthenticated caller is refused", async () => {
    mockGetSession.mockResolvedValue(null);

    const res = await GET(request(), params("arun_1", "corr_9"));

    expect(res.status).toBe(401);
  });

  /*
    A plan artifact is drawn on the server, by the reader of the format the run's engine declares, from the rows the
    route hands back: the browser draws the plan it is handed and reads no row of it. The engine is planted, stating a
    format Studio holds, and the held strategy's reader is a spy, so the case reads no real engine's plan.
  */
  describe("a plan artifact answers the plan drawn for the run's engine", () => {
    const PLAN_ARTIFACT = { ...READ_ARTIFACT, correlationId: "corr_plan", operationId: "sql.explain.estimate" };
    const PLAN_ROWS = [{ "QUERY PLAN": "a planted plan" }];
    const restores: Array<() => void> = [];

    afterEach(() => {
      for (const restore of restores.splice(0)) restore();
      forgetServerCatalog();
    });

    /** Installs `planted`'s catalog and a run of its engine (or of none) whose ledger names one plan artifact. */
    function planRun(planted: ReturnType<typeof plantedSqlEngine>, engine: string | undefined) {
      forgetServerCatalog();
      installServerCatalog(planted.server);
      const run = fakeRun();
      runs.set("arun_1", {
        ...run,
        ...(engine === undefined ? {} : { engine }),
        events: [...run.events, { kind: "tool-completed", atMs: 3, stepId: "s2", artifact: PLAN_ARTIFACT }],
      });
      held.set("corr_plan", { ...PLAN_ARTIFACT, value: { ...RESULT, rows: PLAN_ROWS, fields: ["QUERY PLAN"] } });
    }

    /** Spies on the held reader of the planted format, answering `plan` for the rows it is handed. */
    function plantedReader(plan: unknown) {
      const strategy = getExplainStrategy(ownLanguagePlanFormat());
      if (strategy === null) throw new Error("Studio holds no strategy for its own-language format");
      const extract = spyOn(strategy, "extractPlan").mockImplementation((payload) => payload.rows);
      const draw = spyOn(strategy, "toPlan").mockReturnValue(plan as ReturnType<typeof strategy.toPlan>);
      restores.push(
        () => extract.mockRestore(),
        () => draw.mockRestore(),
      );
      return { extract, draw };
    }

    test("the plan is the one its engine's format draws from the rows the route hands back", async () => {
      const planted = plantedSqlEngine({ edit: withPlan() });
      planRun(planted, planted.engine.id);
      const plan = { root: { label: `step ${randomUUID()}`, children: [] }, raw: PLAN_ROWS };
      const { extract, draw } = plantedReader(plan);

      const res = await GET(request("arun_1", "corr_plan"), params("arun_1", "corr_plan"));
      const body = await parseResponseJSON<Record<string, unknown>>(res);

      expect(res.status).toBe(200);
      expect(Object.keys(body).toSorted()).toEqual(["correlationId", "operationId", "plan", "result", "runId"]);
      expect(body.plan).toEqual(plan);
      expect(extract).toHaveBeenCalledWith({ rows: PLAN_ROWS });
      expect(draw).toHaveBeenCalledWith(PLAN_ROWS);
      expect((body.result as { rows: unknown[] }).rows).toEqual(PLAN_ROWS);
    });

    test("a run that records no engine, and an engine that states no plan, answer no plan", async () => {
      const planted = plantedSqlEngine({ edit: withPlan() });
      planRun(planted, undefined);
      const { draw } = plantedReader({ root: null, raw: [] });
      const unnamed = await parseResponseJSON<Record<string, unknown>>(
        await GET(request("arun_1", "corr_plan"), params("arun_1", "corr_plan")),
      );
      expect(unnamed.plan).toBeNull();

      const unplanned = plantedSqlEngine();
      planRun(unplanned, unplanned.engine.id);
      const stated = await parseResponseJSON<Record<string, unknown>>(
        await GET(request("arun_1", "corr_plan"), params("arun_1", "corr_plan")),
      );
      expect(stated.plan).toBeNull();
      expect(draw).not.toHaveBeenCalled();
    });
  });

  test("the surface does not exist once the operator switches the agent off", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";

    const res = await GET(request(), params("arun_1", "corr_9"));

    expect(res.status).toBe(404);
    expect(mockReadAgentArtifact).not.toHaveBeenCalled();
  });
});
