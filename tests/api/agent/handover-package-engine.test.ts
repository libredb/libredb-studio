/**
 * The hand-over's replay of a run on a provider package's engine (src/app/api/agent/runs/[runId]/handover/route.ts):
 * the answer a run recorded as auto-executed is replayed on the package's read-only statement session, opened through
 * the package as the run's actor, as the seed's agent credential where the seed states one, under the hand-over budget,
 * and answered in the form a legacy replay has.
 *
 * Fixture packages are written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/package-session-fixture.ts), each with a register row that grants agent execution and requires no
 * read roots; each function of a package calls the hook the case sets. The run store, the session and the served
 * resolve are stood in for; the provider factory, the host core and the read-only execute are Studio's own. Nothing
 * awaits a timer: a held open settles on a promise its hook resolves, and the connect budget's wait is the route's own.
 * Paths are the scratch directory's real paths, so the same step is reached on every platform; no file mode, link or
 * line ending is relied on. Every password and marker is generated at run time.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type CallContext,
  DEFAULT_CONNECT_BUDGET_MS,
  type ExecuteRequest,
  type OpenContext,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AGENT_HANDOVER_BUDGET, AGENT_HANDOVER_READ_ALLOWANCE } from "@/lib/agent/execution-policy";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { READ_ALLOWANCE_PREFIX } from "@/lib/db/read-allowance";
import { type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { plantedAgentCredential } from "../../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../../helpers/package-session-fixture";
import { SPARSE_COLUMNS, sparseDocumentRows } from "../../helpers/package-sparse-rows";
import {
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../helpers/package-vector-result";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { SERVER_LEVEL_ROW, serverLevelPackage } from "../../helpers/server-level-package";

/** A package that honours readOnly and takes the seed's agent credential as a pair, its words code-only. */
const MAIN = "acmehandovermain";
/** The same package, its register row granting its own words through core's scrub. */
const WORDS = "acmehandoverwords";
/** The same package, its engine reaching a whole server when its connection names no database, its row granting it. */
const SERVER = "acmehandoverserver";

const AGENT_PAIR = plantedAgentCredential("pair");
/**
 * Agent execution, no read roots, the agent credential's pair, and file access confined for a caller whose file access
 * is denied, so the run's actor, a user, opens it.
 */
const REVIEWED = Object.freeze({
  agentExecution: true,
  readRootsRequired: false,
  deniedFileAccessRefusal: null,
  ...AGENT_PAIR.row,
});

const ANSWER_SQL = "SELECT region, SUM(net_total) AS net_total FROM orders GROUP BY region";

/** The session every request is read as: the run's own actor. */
const mockGetSession = mock(async () => ({ role: "user", username: "ada" }));
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

let runs: Map<string, Record<string, unknown>>;
const realRuntime = await import("@/lib/agent/runtime");
mock.module("@/lib/agent/runtime", () => ({
  ...realRuntime,
  getAgentRunService: mock(async () => ({
    status: async (runId: string) => {
      const record = runs.get(runId);
      return record === undefined ? null : { record, cancellationRequested: false };
    },
  })),
}));

/** The connection the run's persisted id resolves to, and the record its engine is answered with where a case sets one. */
let resolvedConnection: Record<string, unknown>;
let engineOverride: EngineRecord | undefined;
const mockResolve = mock(async (_body: { connectionId?: string }, _session: { role: string; username: string }) => ({
  connection: resolvedConnection,
  engine: engineOverride ?? servedEngineRecord(resolvedConnection.type),
}));
const realResolve = await import("@/lib/seed/resolve-connection");
mock.module("@/lib/seed/resolve-connection", () => ({ ...realResolve, resolveServedConnection: mockResolve }));

const factory = await import("@/lib/db/factory");
const { POST } = await import("@/app/api/agent/runs/[runId]/handover/route");

const providers = scratchDirectory("studio-handover-package-engine-");

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  await admitSessionPackages(
    providers,
    [
      { name: "acme-handover-main", engine: MAIN, honours: ["readOnly"], edit: AGENT_PAIR.edit },
      { name: "acme-handover-words", engine: WORDS, honours: ["readOnly"], edit: AGENT_PAIR.edit },
      {
        ...serverLevelPackage("acme-handover-server", SERVER),
        honours: ["readOnly"],
        edit: (engine) => {
          serverLevelPackage("acme-handover-server", SERVER).edit?.(engine);
          AGENT_PAIR.edit(engine);
        },
      },
    ],
    {
      [MAIN]: REVIEWED,
      [WORDS]: { ...REVIEWED, ownWords: "scrubbed" },
      [SERVER]: { ...REVIEWED, ...SERVER_LEVEL_ROW },
    },
  );
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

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

function fakeRun(events: unknown[] = [answerEvent()], fields: Record<string, unknown> = {}) {
  return {
    runId: "arun_1",
    mode: "agent",
    workflowType: "data-analysis",
    status: "succeeded",
    autoExecute: true,
    actor: { sessionId: "ada", role: "user" },
    connectionId: "seed:acme",
    objective: "which region sells most",
    events: [{ kind: "run-started", atMs: 1, mode: "agent" }, ...events],
    ...fields,
  };
}

/** A connection of `engine` with a generated id and password, and `fields`. */
function connectionOf(engine: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `seed:acme-${randomUUID()}`,
    name: "Acme",
    type: engine,
    host: "db.local",
    password: randomUUID(),
    ...fields,
  };
}

function params(runId = "arun_1") {
  return { params: Promise.resolve({ runId }) };
}

function request(body?: unknown): Request {
  return createMockRequest("/api/agent/runs/arun_1/handover", { method: "POST", ...(body ? { body } : {}) });
}

/** One result set of `columns` answering `rows` in one batch. */
function source(columns: readonly string[], rows: readonly (readonly unknown[])[]) {
  let done = false;
  return {
    columns: columns.map((name) => ({ name })),
    next: () => {
      const batch = done ? [] : rows;
      done = true;
      return Promise.resolve({ rows: batch, done: true });
    },
    close: () => Promise.resolve(),
  };
}

/** What one case's package saw: every call by name with its arguments. */
interface Seen {
  readonly calls: { name: string; args: unknown[] }[];
  /** Resolves once the package's open was called. */
  readonly opened: Promise<void>;
  /** Answers the open the case holds, when it holds one. */
  release: () => void;
}

/**
 * Hooks for `engine`'s package that record every call: `open` answers a fresh handle, or `open()` where the case sets
 * one, or, with `hold`, waits until the case releases it; `execute` answers `answer(request)`, by default two rows of the answer's columns.
 */
function hooksFor(
  engine: string,
  options: {
    hold?: boolean;
    open?: (ctx: OpenContext) => Promise<unknown>;
    execute?: (request: ExecuteRequest, ctx: CallContext) => Promise<unknown>;
  } = {},
): Seen {
  const opened = Promise.withResolvers<void>();
  const seen: Seen = { calls: [], opened: opened.promise, release: () => undefined };
  const push =
    (name: string, answer: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      seen.calls.push({ name, args });
      return answer(...args);
    };
  setHooks(engine, {
    open: (...args) => {
      seen.calls.push({ name: "open", args });
      opened.resolve();
      if (options.open !== undefined) return options.open(args[0] as OpenContext);
      if (options.hold !== true) return Promise.resolve({ handle: { session: randomUUID() } });
      return new Promise((resolve) => {
        seen.release = () => resolve({ handle: { session: randomUUID() } });
      });
    },
    close: push("close", () => Promise.resolve()),
    health: push("health", () =>
      Promise.resolve({ databaseSize: "1", cacheHitRatio: "1", slowQueries: [], activeSessions: [] }),
    ),
    execute: push("execute", (_handle, request, ctx) =>
      options.execute === undefined
        ? Promise.resolve({
            results: [
              source(
                ["region", "net_total"],
                [
                  ["north", 120],
                  ["south", 90],
                ],
              ),
            ],
            warnings: [],
            executionTimeMs: 14,
            pageApplied: false,
          })
        : options.execute(request as ExecuteRequest, ctx as CallContext),
    ),
  });
  return seen;
}

const names = (seen: Seen) => seen.calls.map(({ name }) => name);
const opens = (seen: Seen) =>
  seen.calls.filter(({ name }) => name === "open").map(({ args }) => args[0] as OpenContext);
const executes = (seen: Seen) =>
  seen.calls
    .filter(({ name }) => name === "execute")
    .map(({ args }) => ({ request: args[1] as ExecuteRequest, ctx: args[2] as CallContext }));

beforeEach(async () => {
  await factory.clearProviderCache();
  clearRateLimitState();
  runs = new Map([["arun_1", fakeRun()]]);
  resolvedConnection = connectionOf(MAIN);
  engineOverride = undefined;
  mockResolve.mockClear();
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
});

afterEach(() => {
  restoreAgentModel();
});

type AnswerBody = {
  runId?: string;
  sql?: string;
  result?: {
    rows: Record<string, unknown>[];
    rowCount: number;
    warnings?: { message: string }[];
    vectorColumns?: Record<string, unknown>;
  };
  error?: string;
  code?: string;
  kind?: string;
  outcome?: string;
};

describe("the hand-over on a provider package's engine", () => {
  test("an auto-executed answer of a package engine is replayed on its read-only statement session, and a request never names the statement", async () => {
    const seen = hooksFor(MAIN);
    const res = await POST(request({ sql: "SELECT pg_sleep(600)" }), params());
    const body = await parseResponseJSON<AnswerBody>(res);

    expect(res.status).toBe(200);
    expect(body.runId).toBe("arun_1");
    expect(body.sql).toBe(ANSWER_SQL);
    expect(body.result?.rows).toEqual([
      { region: "north", net_total: 120 },
      { region: "south", net_total: 90 },
    ]);
    // One open, the read-only statement session's, and one read-only execute of the ledger's text, in no mode.
    expect(names(seen)).toEqual(["open", "execute"]);
    expect(opens(seen)[0]?.policy).toMatchObject({ readOnly: true, sendsStatements: true });
    const [sent] = executes(seen);
    expect(sent?.request.statement).toBe(ANSWER_SQL);
    expect(sent?.request.readOnly).toEqual({
      budget: { maxRows: AGENT_HANDOVER_BUDGET.maxResultRows, maxBytes: AGENT_HANDOVER_BUDGET.maxResultBytes },
    });
    // The profiled cache holds that one session; no editor session or metadata session was opened.
    expect(factory.getExecutionProfileCacheStats()).toEqual({
      size: 1,
      connections: [resolvedConnection.id as string],
    });
    expect(factory.getProviderCacheStats().size).toBe(0);
  });

  test("a package engine's hand-over replays only an answer its run recorded as auto-executed, and opens nothing otherwise", async () => {
    const seen = hooksFor(MAIN);
    const warning = `declined ${randomUUID()}`;
    const cases: { events: unknown[]; status: number; error: string }[] = [
      {
        events: [answerEvent({ handover: "applied", handoverWarning: warning })],
        status: 409,
        error: `This run did not hand this statement over to be run: ${warning}`,
      },
      {
        events: [answerEvent({ handover: "none" })],
        status: 409,
        error: "This run did not hand this statement over to be run",
      },
      { events: [], status: 404, error: "This run composed no answer" },
    ];
    for (const each of cases) {
      runs = new Map([["arun_1", fakeRun(each.events)]]);
      clearRateLimitState();
      // oxlint-disable-next-line no-await-in-loop -- one hand-over at a time, each under its own run.
      const res = await POST(request(), params());
      // oxlint-disable-next-line no-await-in-loop -- read before the next run replaces this one.
      const body = await parseResponseJSON<AnswerBody>(res);
      expect({ status: res.status, error: body.error }).toEqual({ status: each.status, error: each.error });
    }
    expect(seen.calls).toEqual([]);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test("a package engine's replay opens the run's own connection as the run's actor, as the seed's agent credential where it states one", async () => {
    // As the seed's agent credential: the open is handed the agent's user and password in place of the connection's.
    const agent = { agentUser: `agent-${randomUUID()}`, agentPassword: randomUUID() };
    resolvedConnection = connectionOf(MAIN, { user: "owner", ...agent });
    const seen = hooksFor(MAIN);
    expect((await POST(request(), params())).status).toBe(200);
    expect(mockResolve.mock.calls[0]).toEqual([{ connectionId: "seed:acme" }, { role: "user", username: "ada" }]);
    const [paired] = opens(seen);
    expect([paired?.connection.user, paired?.connection.password]).toEqual([agent.agentUser, agent.agentPassword]);
    // A non-admin actor opens with external file access off, as the editor's posture reads it.
    expect(paired?.policy).toMatchObject({ allowExternalFileAccess: false });

    // With none, as the connection's own login.
    await factory.clearProviderCache();
    clearRateLimitState();
    resolvedConnection = connectionOf(MAIN, { user: "owner" });
    const own = hooksFor(MAIN);
    expect((await POST(request(), params())).status).toBe(200);
    const [plain] = opens(own);
    expect([plain?.connection.user, plain?.connection.password]).toEqual([
      "owner",
      resolvedConnection.password as string,
    ]);
  });

  test("a run recorded with a database on a connection that serves no catalog session is refused by name before anything opens", async () => {
    const seen = hooksFor(MAIN);
    runs = new Map([["arun_1", fakeRun(undefined, { catalog: "sales" })]]);
    const quiet = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(res.status).toBe(409);
      expect(body.error).toBe(
        `This run reads the database "sales" of connection "seed:acme", and that connection of ${servedEngineRecord(MAIN).displayName} no longer reaches every database on its server in this LibreDB Studio, so the run's connection no longer resolves.`,
      );
    } finally {
      quiet.mockRestore();
    }
    expect(seen.calls).toEqual([]);
    expect(factory.getExecutionProfileCacheStats().size).toBe(0);
  });

  test("a run recorded with a database on a server-level connection replays its answer in that database", async () => {
    const seen = hooksFor(SERVER);
    resolvedConnection = connectionOf(SERVER);
    runs = new Map([["arun_1", fakeRun(undefined, { catalog: "sales" })]]);
    expect((await POST(request(), params())).status).toBe(200);
    const [opened] = opens(seen);
    expect(opens(seen)).toHaveLength(1);
    expect(opened?.connection.database).toBe("sales");
    expect(opened?.serverLevel).toBeUndefined();
    expect(executes(seen)).toHaveLength(1);
  });

  test("a package engine's replay runs under the hand-over budget, and its deadline is the budget's own bound", async () => {
    const started = Date.now();
    const seen = hooksFor(MAIN);
    expect((await POST(request(), params())).status).toBe(200);
    const ended = Date.now();
    const [sent] = executes(seen);
    const deadline = sent?.ctx.deadline as number;
    // The statement timeout from the call's start, which lies between this case's two clock readings.
    expect(Number.isFinite(deadline)).toBe(true);
    expect(deadline).toBeGreaterThanOrEqual(started + AGENT_HANDOVER_BUDGET.statementTimeoutMs);
    expect(deadline).toBeLessThanOrEqual(ended + AGENT_HANDOVER_BUDGET.statementTimeoutMs);
    // Every row is asked for as one row past the budget from the first row, so an answer past it is a refusal.
    expect(sent?.request.page).toEqual({ limit: AGENT_HANDOVER_BUDGET.maxResultRows + 1, offset: 0 });

    // An answer one row past the budget is refused, none of its rows returned.
    await factory.clearProviderCache();
    clearRateLimitState();
    const rows = Array.from({ length: AGENT_HANDOVER_BUDGET.maxResultRows + 1 }, (_, index) => [`r${index}`, index]);
    hooksFor(MAIN, {
      execute: () =>
        Promise.resolve({
          results: [source(["region", "net_total"], rows)],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const quiet = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(res.status).toBe(400);
      expect(body.kind).toBe("studio-row-budget-refusal");
      expect(body.result).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("r0");
    } finally {
      quiet.mockRestore();
    }
  });

  test("a package engine's replay hands its package a read allowance of the request's own, and a charge past it is answered as Studio's own refusal", async () => {
    // Each replay's package reads what its allowance has spent, then charges one billed read.
    const spentBefore: number[] = [];
    const charging = (_request: ExecuteRequest, ctx: CallContext) => {
      const allowance = ctx.readAllowance;
      if (allowance === undefined) throw new Error("the replay's execute carried no read allowance");
      spentBefore.push(allowance.spent());
      allowance.charge(1);
      return Promise.resolve({
        results: [source(["region"], [["north"]])],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      });
    };
    hooksFor(MAIN, { execute: charging });
    expect((await POST(request(), params())).status).toBe(200);
    expect((await POST(request(), params())).status).toBe(200);
    // Two replays, two allowances: each opened unspent, so one replay's spend never reaches the next.
    expect(spentBefore).toEqual([0, 0]);

    // A charge past the replay's allowance is refused before the database, in Studio's sentence, not the package's.
    await factory.clearProviderCache();
    clearRateLimitState();
    hooksFor(MAIN, {
      execute: (_request, ctx) => {
        ctx.readAllowance?.charge(AGENT_HANDOVER_READ_ALLOWANCE + 1);
        throw new Error("a charge past the allowance was not refused");
      },
    });
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(body.kind).toBe("read-allowance-exceeded");
      expect(body.error).toBe(
        `${READ_ALLOWANCE_PREFIX}: the provider package's read needs ${AGENT_HANDOVER_READ_ALLOWANCE + 1} billed reads, and ${AGENT_HANDOVER_READ_ALLOWANCE} of the ${AGENT_HANDOVER_READ_ALLOWANCE} this call may spend is left`,
      );
      expect(body.outcome).toBe("not-sent");
      // Studio's refusal, never logged as the package's failure.
      expect(error.mock.calls.filter(([line]) => line === "A provider package's execute failed")).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's open that outlasts its record's connect budget answers 504 not-sent", async () => {
    // The record's declared budget, shortened for this case, is the one the route waits within.
    const engine = servedEngineRecord(MAIN);
    engineOverride = { ...engine, catalog: { ...engine.catalog, connectBudgetMs: 50 } };
    const seen = hooksFor(MAIN, { hold: true });
    try {
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(res.status).toBe(504);
      expect(body).toMatchObject({ kind: "studio-timeout-refusal", outcome: "not-sent" });
      expect(names(seen)).toEqual(["open"]);
    } finally {
      seen.release();
    }

    // A client that leaves while the package opens is answered 499, not-sent, and nothing is sent.
    await factory.clearProviderCache();
    clearRateLimitState();
    engineOverride = undefined;
    resolvedConnection = connectionOf(MAIN);
    const held = hooksFor(MAIN, { hold: true });
    const controller = new AbortController();
    const answer = POST(
      new Request("http://localhost:3000/api/agent/runs/arun_1/handover", {
        method: "POST",
        signal: controller.signal,
      }),
      params(),
    );
    await held.opened;
    controller.abort();
    const res = await answer;
    const body = await parseResponseJSON<AnswerBody>(res);
    held.release();
    expect(res.status).toBe(499);
    expect(body).toMatchObject({ code: "QUERY_CANCELLED", kind: "cancelled", outcome: "not-sent" });
    expect(names(held)).toEqual(["open"]);
  });

  test("a package engine's replay answers its cells and vector columns in the form a legacy replay has, and its failure in the words its record grants", async () => {
    // Cells: NaN and the infinities as words, a 64-bit integer as its digits; warnings as Studio's one sentence.
    hooksFor(MAIN, {
      execute: () =>
        Promise.resolve({
          results: [
            source(
              ["f", "r", "n", "big", "z"],
              [[Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, BigInt("9007199254740993"), null]],
            ),
          ],
          warnings: [{ message: `notice ${resolvedConnection.password}` }],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const quiet = spyOn(logger, "warn").mockImplementation(() => undefined);
    const errors = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(res.status).toBe(200);
      expect(body.result?.rows).toEqual([
        { f: "NaN", r: "Infinity", n: "-Infinity", big: "9007199254740993", z: null },
      ]);
      expect(body.result?.warnings).toEqual([
        { message: "The provider package returned 1 warning; the server's log holds their words." },
      ]);
      expect(JSON.stringify(body)).not.toContain(resolvedConnection.password as string);
      expect(Object.hasOwn(body.result ?? {}, "vectorColumns")).toBe(false);

      // A result whose columns state vector shapes is replayed with them, as a legacy vector engine's is.
      await factory.clearProviderCache();
      clearRateLimitState();
      hooksFor(MAIN, {
        execute: () =>
          Promise.resolve({
            results: [
              {
                columns: VECTOR_RESULT_COLUMNS,
                next: () => Promise.resolve({ rows: [vectorResultRow()], done: true }),
                close: () => Promise.resolve(),
              },
            ],
            warnings: [],
            executionTimeMs: 1,
            pageApplied: false,
          }),
      });
      const vectors = await parseResponseJSON<AnswerBody>(await POST(request(), params()));
      expect(vectors.result?.vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });

      // A failure under a code-only grant: Studio's sentence naming its code, a QueryError, none of the package's words.
      await factory.clearProviderCache();
      clearRateLimitState();
      const marker = randomUUID();
      hooksFor(MAIN, { execute: () => Promise.reject(new Error(`denied ${marker}`)) });
      const failed = await POST(request(), params());
      const failure = await parseResponseJSON<AnswerBody>(failed);
      expect(failure.code).toBe("QUERY_ERROR");
      expect(failure.error).toBe(
        "The provider package's execute failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(JSON.stringify(failure)).not.toContain(marker);

      // Under a grant of its own words: its message, through core's scrub of the connection.
      await factory.clearProviderCache();
      clearRateLimitState();
      resolvedConnection = connectionOf(WORDS);
      hooksFor(WORDS, { execute: () => Promise.reject(new Error(`denied ${marker}`)) });
      const worded = await parseResponseJSON<AnswerBody>(await POST(request(), params()));
      expect(worded.code).toBe("QUERY_ERROR");
      expect(worded.error).toContain(`denied ${marker}`);

      await factory.clearProviderCache();
      clearRateLimitState();
      resolvedConnection = connectionOf(WORDS);
      hooksFor(WORDS, { execute: () => Promise.reject(new Error(`denied for ${resolvedConnection.password}`)) });
      const scrubbed = await parseResponseJSON<AnswerBody>(await POST(request(), params()));
      expect(JSON.stringify(scrubbed)).not.toContain(resolvedConnection.password as string);
    } finally {
      quiet.mockRestore();
      errors.mockRestore();
    }
  });

  test("a package engine's replay answers the texts it states of its JSON documents", async () => {
    const jsonTexts = [{ row: 0, column: 0, text: '{"n": 9007199254740993}' }];
    hooksFor(MAIN, {
      execute: () =>
        Promise.resolve({
          results: [{ ...source(["doc"], [[{ n: "9007199254740993" }]]), jsonTexts }],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const body = await parseResponseJSON<AnswerBody>(await POST(request(), params()));
    expect(body.result).toMatchObject({ rows: [{ doc: { n: "9007199254740993" } }], jsonTexts });
  });

  test("a sparse package engine's hand-over rows are byte equal to a legacy engine's rows", async () => {
    const rows = sparseDocumentRows(20);
    hooksFor(MAIN, {
      execute: () =>
        Promise.resolve({
          results: [sparseRowsSource(SPARSE_COLUMNS, rows.positional)],
          warnings: [],
          executionTimeMs: 1,
          pageApplied: false,
        }),
    });
    const res = await POST(request(), params());
    const text = await res.text();

    expect(res.status).toBe(200);
    const legacy = JSON.stringify(rows.keysAbsent);
    expect(JSON.stringify(rows.keysUndefined)).toBe(legacy);
    expect(JSON.stringify((JSON.parse(text) as AnswerBody).result?.rows)).toBe(legacy);
    expect(text).toContain(`"rows":${legacy}`);
  });

  test("a package engine's open is handed the connection's statement timeout", async () => {
    const errors = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      resolvedConnection = connectionOf(WORDS, { queryTimeout: 5_000 });
      // The package's connect waited the handed bound and got nothing, so it answers in its own words naming it.
      const seen = hooksFor(WORDS, {
        open: (ctx) => Promise.reject(new Error(`no answer within ${ctx.statementTimeoutMs} ms`)),
      });
      const start = Date.now();
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(opens(seen).map((ctx) => ctx.statementTimeoutMs)).toEqual([5_000]);
      // Studio still waits the engine's connect budget.
      expect(opens(seen)[0]?.deadline ?? 0).toBeGreaterThanOrEqual(start + DEFAULT_CONNECT_BUDGET_MS - 1_000);
      expect(res.status).toBe(503);
      expect(body).toMatchObject({
        code: "CONNECTION_ERROR",
        kind: "connection",
        outcome: "not-sent",
        error: "no answer within 5000 ms",
      });
    } finally {
      errors.mockRestore();
    }
  });

  test("a package engine's open that fails is answered not-sent in the words its record grants, and logged once", async () => {
    const marker = randomUUID();
    const errors = spyOn(logger, "error").mockImplementation(() => undefined);
    const quiet = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      // Under a code-only grant: Studio's sentence naming its code, none of the package's words, one log line.
      const seen = hooksFor(MAIN, { open: () => Promise.reject(new Error(`connect refused ${marker}`)) });
      const res = await POST(request(), params());
      const body = await parseResponseJSON<AnswerBody>(res);
      expect(res.status).toBe(503);
      expect(body).toMatchObject({ code: "CONNECTION_ERROR", kind: "connection", outcome: "not-sent" });
      expect(body.error).toBe("The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.");
      expect(JSON.stringify(body)).not.toContain(marker);
      expect(names(seen)).toEqual(["open"]);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(quiet).not.toHaveBeenCalled();

      // Under a grant of its own words: its message, not-sent, logged once.
      await factory.clearProviderCache();
      clearRateLimitState();
      errors.mockClear();
      resolvedConnection = connectionOf(WORDS);
      const worded = hooksFor(WORDS, { open: () => Promise.reject(new Error(`connect refused ${marker}`)) });
      const answered = await POST(request(), params());
      const wordedBody = await parseResponseJSON<AnswerBody>(answered);
      expect(answered.status).toBe(503);
      expect(wordedBody).toMatchObject({ code: "CONNECTION_ERROR", kind: "connection", outcome: "not-sent" });
      expect(wordedBody.error).toContain(`connect refused ${marker}`);
      expect(names(worded)).toEqual(["open"]);
      expect(errors).toHaveBeenCalledTimes(1);

      // Its words carrying the connection's password are answered with the password withheld.
      await factory.clearProviderCache();
      clearRateLimitState();
      resolvedConnection = connectionOf(WORDS);
      hooksFor(WORDS, { open: () => Promise.reject(new Error(`refused for ${resolvedConnection.password}`)) });
      const scrubbed = await POST(request(), params());
      expect(scrubbed.status).toBe(503);
      expect(JSON.stringify(await parseResponseJSON<AnswerBody>(scrubbed))).not.toContain(
        resolvedConnection.password as string,
      );
    } finally {
      quiet.mockRestore();
      errors.mockRestore();
    }
  });
});
