/**
 * `POST /api/agent/runs/[runId]/results/[resultId]/read` (#3890): the rows of an earlier answer, read again.
 *
 * Driven through the real route handler, service, store, provider factory, host core and audited execution, over a real
 * `@workflow/world-local` and a fixture package admitted by Studio's own admission. Replaced: the session read, the
 * ledger world's resolution and the connection a run's id names. What is pinned: the statement comes from the ledger
 * and from nowhere else, it runs read-only within one statement's limits under an audit entry of its own, and whoever
 * may not read it learns nothing.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type ExecuteRequest, type OpenContext } from "@libredb/provider-sdk/calls";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { AgentRunService } from "@/lib/agent/run-service";
import * as realRunStore from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer } from "@/lib/audit";
import * as realAuth from "@/lib/auth";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { type EngineConnection, servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import * as realSeed from "@/lib/seed/resolve-connection";
import type { QueryResult } from "@/lib/types";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { plantedSqlAgent } from "../../helpers/planted-sql-agent";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { SERVER_LEVEL_ROW, serverLevelPackage } from "../../helpers/server-level-package";

const MAIN = "acmereadagain";
/** The same package, its engine reaching a whole server when its connection names no database. */
const SERVER = "acmereadagainserver";
/** The same package on an engine Studio's review does not list. */
const UNREVIEWED = "acmereadagainunreviewed";

/** `pkg` with a SQL agent segment, which is what lets a run's workflow send statements to it. */
const speaking = (pkg: SessionPackage): SessionPackage => ({
  ...pkg,
  honours: ["readOnly"],
  edit: (engine) => {
    pkg.edit?.(engine);
    engine.agent = plantedSqlAgent(null, "a limit");
  },
});
const PACKAGES = [
  speaking({ name: "acme-read-again", engine: MAIN }),
  speaking(serverLevelPackage("acme-read-again-server", SERVER)),
  speaking({ name: "acme-read-again-unreviewed", engine: UNREVIEWED }),
];
const reviewed = (pkg: SessionPackage) => ({
  agentExecution: true,
  readRootsRequired: false,
  deniedFileAccessRefusal: null,
  statementLanguage: "sql",
  grammarSha256: declaredGrammarSha256(pkg),
});
const SQL = "SELECT region, total FROM orders";

let world = localWorldAt(ledgerFolder("agent-read-again-"));
let session: { username: string; role: string } | null = { username: "ada", role: "user" };
let resolved: Record<string, unknown>;
const mockResolve = mock(async (_body: { connectionId?: string }, _session: { role: string; username: string }) => ({
  connection: resolved,
  engine: servedEngineRecord(resolved.type),
}));

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () => (session === null ? { kind: "anonymous" } : { kind: "authenticated", session }),
}));
mock.module("@/lib/seed/resolve-connection", () => ({ ...realSeed, resolveServedConnection: mockResolve }));

const factory = await import("@/lib/db/factory");
const { POST } = await import("@/app/api/agent/runs/[runId]/results/[resultId]/read/route");

const providers = scratchDirectory("studio-read-again-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(providers, PACKAGES, {
    [MAIN]: reviewed(PACKAGES[0]),
    [SERVER]: { ...reviewed(PACKAGES[1]), ...SERVER_LEVEL_ROW },
    [UNREVIEWED]: { deniedFileAccessRefusal: null },
  });
});

afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
  expect(await releaseLedgerFolders()).toEqual([]);
});

const connectionOf = (type: string, fields: Record<string, unknown> = {}) => ({
  id: "seed:acme",
  name: "Acme",
  type,
  host: "db.local",
  ...fields,
});

beforeEach(async () => {
  await factory.clearProviderCache();
  clearRateLimitState();
  getServerAuditBuffer().clear();
  session = { username: "ada", role: "user" };
  resolved = connectionOf(MAIN);
  mockResolve.mockClear();
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  world = localWorldAt(ledgerFolder("agent-read-again-"));
});

afterEach(() => {
  restoreAgentModel();
});

function service() {
  const store = new realRunStore.AgentRunStore({ world });
  const resources = {
    tracker: new ExecutionBudgetTracker(),
    artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: 60_000, maxArtifacts: 5 }),
  };
  return { store, runs: new AgentRunService({ store, resources }) };
}

/** One completed step as the ledger holds it: what was drafted, which tool ran it, and the result's name. */
const step = (
  number: number,
  tool = "run_read_query",
  operationId = "sql.query.read",
  sql: string | null = SQL,
): AgentRunEvent[] =>
  [
    ...(sql === null ? [] : [{ kind: "statement-drafted", stepId: `s${number}`, sql, rationale: "to count" }]),
    { kind: "tool-invoked", stepId: `s${number}`, tool, operationId },
    {
      kind: "tool-completed",
      stepId: `s${number}`,
      resultId: `r${number}`,
      artifact: {
        correlationId: randomUUID(),
        runId: "",
        operationId,
        summary: { rowCount: 2, columnNames: ["region", "total"], elapsedMs: 1 },
      },
    },
  ].map((event) => ({ atMs: Date.now(), ...event }) as unknown as AgentRunEvent);

/** An ended run of `who` on the connection as it stands, with `events`. */
async function endedRun(events = step(1), { who = "ada", ...fields }: Record<string, unknown> & { who?: string } = {}) {
  const { runs, store } = service();
  const { runId } = await runs.start({
    mode: "agent",
    actor: { sessionId: who, role: "user" },
    connectionId: "seed:acme",
    connectionIdentity: connectionIdentity(resolved as unknown as EngineConnection, []),
    objective: "What did we sell?",
    engine: resolved.type as string,
    ...fields,
  });
  await runs.markRunning(runId);
  for (const event of events) await store.appendEvent(runId, event);
  await runs.finish(runId, "succeeded", { stopReason: "model-stopped" });
  return runId;
}

const read = (runId: string, resultId = "r1", body?: unknown) =>
  POST(
    createMockRequest(`/api/agent/runs/${runId}/results/${resultId}/read`, {
      method: "POST",
      ...(body ? { body } : {}),
    }),
    {
      params: Promise.resolve({ runId, resultId }),
    },
  );

/** All of an answer that a caller can see, to compare two of them byte for byte. */
async function bytes(response: Response) {
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

type Rows = readonly (readonly unknown[])[];

/** The package answering `rows`, or whatever `execute` does, and every call it saw. */
function packageOf(engine: string, rows: Rows = [["north", 120]], execute?: () => Promise<unknown>) {
  const opens: OpenContext[] = [];
  const statements: ExecuteRequest[] = [];
  setHooks(engine, {
    open: async (ctx) => {
      opens.push(ctx as OpenContext);
      return { handle: { session: randomUUID() } };
    },
    close: async () => undefined,
    execute: async (_handle, request) => {
      statements.push(request as ExecuteRequest);
      if (execute !== undefined) return execute();
      let done = false;
      return {
        results: [
          {
            columns: [{ name: "region" }, { name: "total" }],
            next: async () => {
              const batch = done ? [] : rows;
              done = true;
              return { rows: batch, done: true };
            },
            close: async () => undefined,
          },
        ],
        warnings: [],
        executionTimeMs: 3,
        pageApplied: false,
      };
    },
  });
  return { opens, statements };
}

const audited = () =>
  getServerAuditBuffer()
    .filter({ type: "agent_operation" })
    .map(({ action, target, result, user, correlationId }) => ({ action, target, result, user, correlationId }))
    // The buffer answers the newest first.
    .toReversed();

describe("control 3.4, 3.5: reading the rows of an answer again", () => {
  test("runs the statement the ledger holds, read-only and within one statement's limits, and never one from the request", async () => {
    const seen = packageOf(MAIN, [["north", Number.NaN]]);
    const runId = await endedRun([...step(1, "run_read_query", "sql.query.read", "SELECT 1"), ...step(2)]);
    const before = Date.now();

    const response = await read(runId, "r2", { sql: "SELECT pg_sleep(600)", statement: "DROP TABLE orders" });
    const answer = await response.json();

    expect(response.status, JSON.stringify(answer)).toBe(200);
    expect(Object.keys(answer).toSorted()).toEqual([
      "operationId",
      "readAtMs",
      "result",
      "resultId",
      "runId",
      "statement",
    ]);
    // The words a grid shows for a number JSON has none for, as every other route answers them.
    expect(answer).toMatchObject({
      runId,
      resultId: "r2",
      statement: SQL,
      operationId: "sql.query.read",
      result: { rows: [{ region: "north", total: "NaN" }], fields: ["region", "total"], rowCount: 1 },
    });
    expect(answer.readAtMs).toBeGreaterThanOrEqual(before);
    expect(seen.statements.map(({ statement }) => statement)).toEqual([SQL]);
    expect(seen.statements[0]?.readOnly).toEqual({ budget: { maxRows: 200, maxBytes: 262_144 } });
    expect(seen.opens.map(({ policy }) => policy)).toMatchObject([{ readOnly: true, sendsStatements: true }]);
  });

  test("has an audit entry of its own, and leaves the ended run's ledger as it was", async () => {
    packageOf(MAIN);
    const runId = await endedRun();
    const ledger = JSON.stringify(await service().store.read(runId));

    expect((await read(runId)).status).toBe(200);
    expect((await read(runId)).status).toBe(200);
    const entries = audited();
    expect(entries.map(({ action, target, result, user }) => `${action} ${target} ${result} ${user}`)).toEqual(
      [1, 2].flatMap(() => [
        "sql.query.read agent/operations/decision success agent:user",
        "sql.query.read agent/operations/execution success agent:user",
      ]),
    );
    expect(new Set(entries.map(({ correlationId }) => correlationId)).size).toBe(2);
    expect(JSON.stringify(await service().store.read(runId))).toBe(ledger);
  });

  test("sends what masking needs, as the route of the stored rows does", async () => {
    packageOf(MAIN);
    const runId = await endedRun();
    const record = servedEngineRecord(MAIN);
    const catalog = await import("@/lib/catalog/served-client-catalog");
    const served = catalog.servedClientCatalog();
    const spy = spyOn(catalog, "servedClientCatalog").mockReturnValue({
      ...served,
      catalog: {
        ...served.catalog,
        engines: served.catalog.engines.map((engine) =>
          engine.id === record.id
            ? { ...engine, grants: { ...engine.grants, maskingExemptColumns: ["region"] } }
            : engine,
        ),
      },
    } as never);
    try {
      expect(await (await read(runId)).json()).toMatchObject({ maskingExemptColumns: ["region"] });
    } finally {
      spy.mockRestore();
    }
  });

  test("a result that came from no statement is refused in words, and nothing is opened", async () => {
    const seen = packageOf(MAIN);
    const runId = await endedRun([
      ...step(1, "inspect_plan", "sql.explain.estimate"),
      ...step(2, "profile_table", "sql.table.profile", null),
      ...step(3, "inspect_operations", "db.operations.read", null),
    ]);
    for (const resultId of ["r1", "r2", "r3"]) {
      const response = await read(runId, resultId);
      expect(response.status, resultId).toBe(409);
      expect(await response.json()).toEqual({
        error:
          "This result was not read by a statement of the answer, so there is none to run again. Ask the question again for new values.",
        reason: "no-statement",
      });
    }
    expect(seen.opens).toEqual([]);
  });

  test("a connection that points somewhere else now is refused with that reason, and nothing is opened", async () => {
    const seen = packageOf(MAIN);
    const runId = await endedRun();
    resolved = connectionOf(MAIN, { host: "other.local" });
    const moved = await read(runId);
    expect(moved.status).toBe(409);
    expect(await moved.json()).toEqual({
      error:
        "This connection no longer points at the database this answer was read from, so its rows are not read again. Ask the question again to read from the database as it is now.",
      reason: "connection-changed",
    });
    expect(seen.opens).toEqual([]);
  });

  test("a server-level connection reads the database the run read, and is refused once it serves none", async () => {
    const seen = packageOf(SERVER);
    resolved = connectionOf(SERVER);
    const inSales = { ...resolved, database: "sales" } as unknown as EngineConnection;
    const runId = await endedRun(step(1), { catalog: "sales", connectionIdentity: connectionIdentity(inSales, []) });
    const response = await read(runId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ catalog: "sales" });
    expect(seen.opens[0]?.connection).toMatchObject({ database: "sales" });

    resolved = connectionOf(SERVER, { database: "hr" });
    expect((await read(runId)).status).toBe(409);
  });

  test("a statement that fails now says so in the database's words, and its entry says it failed", async () => {
    packageOf(MAIN, [], () => Promise.reject(new Error(`relation orders is gone ${randomUUID()}`)));
    const runId = await endedRun();
    const response = await read(runId);
    expect(response.status).toBe(400);
    const answer = await response.json();
    expect(answer).toEqual({ error: expect.any(String), reason: "statement-failed" });
    expect(answer.error).not.toBe("");
    expect(audited().map(({ result }) => result)).toEqual(["success", "failure"]);
  });

  test("a statement that answers more than one read may is refused, not cut", async () => {
    packageOf(
      MAIN,
      Array.from({ length: 201 }, (_, index) => ["north", index]),
    );
    const response = await read(await endedRun());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("200"), reason: "statement-failed" });
  });

  test("a statement the guard refuses now is not sent, although the ledger holds it", async () => {
    const seen = packageOf(MAIN);
    const response = await read(await endedRun(step(1, "run_read_query", "sql.query.read", "DELETE FROM orders")));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Studio's rules for reading do not allow this statement any more, so it was not run.",
      reason: "not-allowed",
    });
    expect(seen.opens).toEqual([]);
    expect(audited().map(({ result }) => result)).toEqual(["failure"]);
  });

  test("an engine that agent mode may not read any more is refused before anything opens", async () => {
    const seen = packageOf(UNREVIEWED);
    resolved = connectionOf(UNREVIEWED);
    const response = await read(await endedRun());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Agent mode may not read this database any more, so the rows are not read again.",
      reason: "not-allowed",
    });
    expect(seen.opens).toEqual([]);
  });

  test("a connection that cannot be opened is an error of the server's, not of the statement", async () => {
    setHooks(MAIN, { open: () => Promise.reject(new Error("no route to host")), close: async () => undefined });
    const response = await read(await endedRun());
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.json()).not.toHaveProperty("reason");
  });
});

describe("control 0.3: who may read a result again", () => {
  test("a result of somebody else and one that does not exist are one answer, byte for byte", async () => {
    const seen = packageOf(MAIN);
    const theirs = await endedRun(step(1), { who: "grace" });
    const missing = await bytes(await read("arun_nobody"));
    expect(missing.status).toBe(404);
    for (const id of [theirs, "../../etc/passwd"]) expect(await bytes(await read(id)), id).toEqual(missing);
    session = { username: "root", role: "admin" };
    expect(await bytes(await read(theirs))).toEqual(missing);

    session = { username: "ada", role: "user" };
    const mine = await endedRun();
    const none = await read(mine, "r9");
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "No such result" });
    expect(seen.opens).toEqual([]);
  });

  test("the connection is opened as the person is now, so one who may not open it any more is refused as one who never could", async () => {
    const seen = packageOf(MAIN);
    session = { username: "ada", role: "admin" };
    const runId = await endedRun(step(1), {});
    session = { username: "ada", role: "user" };
    mockResolve.mockImplementationOnce(async (body, who) => {
      expect(who).toMatchObject({ role: "user", username: "ada" });
      throw new realSeed.SeedConnectionError(`Seed connection "${body.connectionId}" not found`, 404);
    });
    const refused = await read(runId);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ error: 'Seed connection "seed:acme" not found' });
    expect(seen.opens).toEqual([]);
  });

  test("nobody reads without a session", async () => {
    const runId = await endedRun();
    session = null;
    expect((await read(runId)).status).toBe(401);
    // As route-auth calls every route: without the context Next.js always gives.
    expect((await POST(createMockRequest("/api/agent/runs/x/results/r1/read", { method: "POST" }))).status).toBe(401);
  });
});
