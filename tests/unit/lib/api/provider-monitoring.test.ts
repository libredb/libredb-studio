/**
 * The monitoring caller facade (src/lib/api/provider-monitoring.ts; docs/providers/CONTRACT.md, clause C-74): each
 * panel read of the monitoring dashboard and each pool statistics read is one host core monitoring call on the session
 * of the target its caller hands it, a provider package's session (`entryMonitoringTarget` in
 * src/lib/api/session-target.ts), under a deadline of its own, the statement timeout plus ten
 * seconds from that read's start, and the caller's signal; the dashboard is the declared panels' one orchestration over
 * those calls, and every answer is the provider's own by reference.
 *
 * The real host core is installed for the file; a case that needs a record the real core would answer only at a real
 * deadline installs a core of its own around the real one and restores it. Every double signals when the call reaches
 * it, and no assertion follows a timer. A bounded Node child held a dashboard read whose panels never answer, with a
 * real deadline, and a granted panel read and a granted health read the same, over the legacy bridge's target until
 * LibreDB, the last legacy engine, moved into its provider package (#3182); restating it on a package session's target
 * is backlog PP398.
 *
 * The granted reads, the agent's curated readings' facade (clause C-76), run under a deadline the caller was granted
 * and no signal of the caller's own; their cases build each grant here.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  ANSWER_LIST_MAX,
  type CallContext,
  type HealthInfo,
  type MonitoringPanelRequest,
  type SocketEgress,
} from "@libredb/provider-sdk/calls";
import { contextOn, EXECUTE_SLACK_MS } from "@/lib/api/editor-query";
import { PACKAGE_DEFECT_PREFIX, packageAnswers } from "@/lib/api/package-errors";
import {
  type GrantedRead,
  monitoringOptionsRefusal,
  providerMonitoring,
  readGrantedHealth,
  readGrantedPanel,
  readSessionHealthWithin,
} from "@/lib/api/provider-monitoring";
import type { MonitoringTarget } from "@/lib/api/session-target";
import { MONITORING_PANELS, type MonitoringPanel } from "@/lib/db/engine-facets/types";
import { errorCode, errorOutcome } from "@/lib/db/error-record";
import { FacetNotOfferedError, QueryCancelledError, StudioTimeoutRefusal, waitedSeconds } from "@/lib/db/errors";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import type { DatabaseProvider } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { HOST_DEFECT_PREFIX } from "@/lib/provider-host/access";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { HealthRecord, PanelRecord, PoolStatsRecord } from "@/lib/provider-host/core/monitoring";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection } from "@/lib/types";
import { connectionOf, createMockProvider, mockProviderSessions } from "../../../helpers/mock-provider";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const ROUTE = "provider-monitoring-test";
const marker = (): string => randomUUID();

const MEMBER = {
  overview: "getOverview",
  performance: "getPerformanceMetrics",
  slowQueries: "getSlowQueries",
  activeSessions: "getActiveSessions",
  tables: "getTableStats",
  indexes: "getIndexStats",
  storage: "getStorageStats",
} as const satisfies Record<MonitoringPanel, keyof DatabaseProvider>;

const MEMBERS = Object.values(MEMBER);

/** A mock PostgreSQL provider, which offers every panel, whose statement timeout is `queryTimeout`. */
function providerOf(queryTimeout?: number, extra: Record<string, unknown> = {}): DatabaseProvider {
  const provider = createMockProvider({
    config: { id: "c1", name: "Prod", type: "postgres", host: "db.internal", queryTimeout } as DatabaseConnection,
  });
  return Object.assign(provider, extra);
}

/**
 * The sessions every case's double is served by: PostgreSQL's committed package, which offers every panel, its session
 * the double (tests/helpers/mock-provider.ts `mockProviderSessions`). The cases read a legacy provider's bridged target
 * before LibreDB, the last legacy engine, moved into its provider package (#3182); the bridge's own narrowing of the
 * panels by the provider's members, and a legacy record's failures answered as the same object, go with the legacy
 * machinery in M18a (backlog PP398).
 */
const sessions = await mockProviderSessions();
beforeAll(() => installServerCatalog(sessions.catalog));
afterAll(forgetServerCatalog);

/**
 * The monitoring facade of `provider` as a route builds it: the monitoring target of a session opened over it, its
 * engine's record and core's scrub of its connection.
 */
async function monitoringOf(provider: DatabaseProvider, caller: AbortSignal, route: string, clock?: () => number) {
  return providerMonitoring(
    await sessions.monitoring(provider),
    packageAnswers(sessions.record, providerTextScrub(connectionOf(provider), "any"), route),
    caller,
    clock,
  );
}

/** Test Connection's health read of a session over `provider` within the wait of `deadline` and `signal`. */
async function healthWithin(provider: DatabaseProvider, deadline: number, signal: AbortSignal, route: string) {
  const { session } = await sessions.monitoring(provider);
  return readSessionHealthWithin(hostCore(), session, contextOn(deadline, signal), route);
}

/** An overview panel's figures, of the SDK's `DatabaseOverview`, its text generated at run time. */
function overviewOf(): Record<string, unknown> {
  return {
    version: marker(),
    uptime: marker(),
    maxConnections: 0,
    databaseSize: marker(),
    tableCount: 0,
    indexCount: 0,
  };
}

/** The mock behind a provider's member, for its recorded calls and its implementation. */
const mockOf = (fn: unknown) => fn as ReturnType<typeof mock>;

/** Runs `body` with `core` installed in place of the real one, then puts the real one back. */
async function withCore<T>(make: (real: HostCore) => HostCore, body: () => Promise<T>): Promise<T> {
  const real = hostCore();
  forgetHostCore();
  installHostCore(make(real), "test");
  try {
    return await body();
  } finally {
    forgetHostCore();
    installHostCore(real, "test");
  }
}

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

const TIMEOUT_REASON = () => new DOMException("The call's deadline has passed.", "TimeoutError");

/** The deadline sentence of a panel read or the pool statistics read on a provider whose timeout is `queryTimeout`. */
const deadlineSentence = (
  read: "A monitoring panel read" | "The pool statistics read" | "The health read",
  queryTimeout: number,
) =>
  `${read} did not answer within the statement timeout of ${waitedSeconds(queryTimeout)} and ${waitedSeconds(EXECUTE_SLACK_MS)} more for the engine's own answer, so Studio stopped waiting for it.`;

const pooled = () => ({ getPoolStats: mock(() => ({ total: 4, idle: 1, active: 3, waiting: 0 })) });

describe("providerMonitoring", () => {
  // Each case that read a bridged legacy provider offering every monitoring panel stood on PostgreSQL's legacy
  // provider, the one legacy engine that offered them all, and was dropped with its move into its provider package
  // (#3177): no legacy engine left offers every panel, and a legacy engine's panels are its declaration's row, which
  // no test can craft. A package session's panels are read by the cases kept here.

  test("a pool statistics read whose caller leaves is answered a stop at once, and its later failure is logged by kind and code, never its text", async () => {
    const warned: unknown[][] = [];
    const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(args);
    });
    const secret = marker();
    try {
      const pending = Promise.withResolvers<never>();
      const reached = Promise.withResolvers<void>();
      const provider = providerOf(undefined, {
        getPoolStats: mock(() => {
          reached.resolve();
          return pending.promise;
        }),
      });
      const caller = new AbortController();
      const reading = failure(async () => (await monitoringOf(provider, caller.signal, ROUTE)).readPoolStats());
      await reached.promise;
      caller.abort(new DOMException("The request went away.", "AbortError"));
      const left = await reading;
      expect(left).toBeInstanceOf(QueryCancelledError);
      expect(errorOutcome(left)).toBe("unknown");
      pending.reject(new Error(secret));
      await pending.promise.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));

      expect(warned).toEqual([
        [
          "A monitoring read Studio stopped waiting for failed afterwards",
          { route: ROUTE, facet: "poolStats", kind: "internal", code: "INTERNAL_ERROR" },
        ],
      ]);
      expect(JSON.stringify(warned)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  test("a caller already gone sends nothing and is answered not-sent", async () => {
    const provider = providerOf(undefined, pooled());
    const caller = new AbortController();
    caller.abort(new DOMException("The request went away.", "AbortError"));
    const monitoring = await monitoringOf(provider, caller.signal, ROUTE);

    const dashboard = await failure(() => monitoring.readDashboard({}));
    const pool = await failure(() => monitoring.readPoolStats());

    for (const error of [dashboard, pool]) {
      expect(error).toBeInstanceOf(QueryCancelledError);
      expect(errorOutcome(error)).toBe("not-sent");
    }
    for (const member of [...MEMBERS, "getPoolStats" as const]) {
      expect(mockOf((provider as unknown as Record<string, unknown>)[member])).not.toHaveBeenCalled();
    }
  });

  test("a monitoring read past its deadline answers StudioTimeoutRefusal naming the panel read or the pool statistics read, the statement timeout and the slack", async () => {
    const queryTimeout = 2_000;
    const provider = providerOf(queryTimeout, pooled());
    const behind = () => Date.now() - queryTimeout - EXECUTE_SLACK_MS - 1_000;
    const late = await monitoringOf(provider, new AbortController().signal, ROUTE, behind);
    const refusedDashboard = await failure(() => late.readDashboard({}));
    const refusedPool = await failure(() => late.readPoolStats());
    const refusedOverview = await failure(() => late.readOverview());
    const stopped = await withCore(
      (real) => ({
        ...real,
        panelCall: async (): Promise<PanelRecord> => ({
          kind: "stopped",
          reason: TIMEOUT_REASON(),
          settled: Promise.resolve(),
        }),
        poolStatsCall: async (): Promise<PoolStatsRecord> => ({
          kind: "stopped",
          reason: TIMEOUT_REASON(),
          settled: Promise.resolve(),
        }),
      }),
      async () => {
        const monitoring = await monitoringOf(provider, new AbortController().signal, ROUTE);
        return [
          await failure(() => monitoring.readDashboard({})),
          await failure(() => monitoring.readPoolStats()),
          await failure(() => monitoring.readOverview()),
        ];
      },
    );

    for (const [error, read, outcome] of [
      [refusedDashboard, "A monitoring panel read", "not-sent"],
      [refusedPool, "The pool statistics read", "not-sent"],
      [refusedOverview, "A monitoring panel read", "not-sent"],
      [stopped[0], "A monitoring panel read", "unknown"],
      [stopped[1], "The pool statistics read", "unknown"],
      [stopped[2], "A monitoring panel read", "unknown"],
    ] as const) {
      expect(error).toBeInstanceOf(StudioTimeoutRefusal);
      expect((error as Error).message).toBe(deadlineSentence(read, queryTimeout));
      expect(errorOutcome(error)).toBe(outcome);
    }
    for (const member of [...MEMBERS, "getPoolStats" as const]) {
      expect(mockOf((provider as unknown as Record<string, unknown>)[member])).not.toHaveBeenCalled();
    }
  });

  test("a monitoring read refused for any other reason is answered as a host defect, named by its rule", async () => {
    const provider = providerOf(undefined, pooled());
    const caught = await withCore(
      (real) => ({
        ...real,
        panelCall: async (): Promise<PanelRecord> => ({
          kind: "refused",
          called: false,
          refusals: [{ rule: "request-panel-not-offered", pointer: "/panel" }],
        }),
        poolStatsCall: async (): Promise<PoolStatsRecord> => ({
          kind: "refused",
          called: false,
          // A rule none of the accessor's rows for a refusing package session reads (clause C-111).
          refusals: [{ rule: "request-field-empty", pointer: "/monitoring/poolStats", name: "monitoring.poolStats" }],
        }),
      }),
      async () => {
        const monitoring = await monitoringOf(provider, new AbortController().signal, ROUTE);
        return [await failure(() => monitoring.readDashboard({})), await failure(() => monitoring.readPoolStats())];
      },
    );

    for (const error of caught) {
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(QueryCancelledError);
      expect(error).not.toBeInstanceOf(StudioTimeoutRefusal);
      expect((error as Error).message.startsWith(HOST_DEFECT_PREFIX)).toBe(true);
    }
    expect((caught[0] as Error).message).toContain('"/panel"');
    expect((caught[1] as Error).message).toContain("monitoring.poolStats");
  });

  test("a monitoring read before the host core is installed fails by name and reaches no provider", async () => {
    const provider = providerOf(undefined, pooled());
    const real = hostCore();
    forgetHostCore();
    let caught: unknown[];
    try {
      const monitoring = await monitoringOf(provider, new AbortController().signal, ROUTE);
      caught = [
        await failure(() => monitoring.readDashboard({})),
        await failure(() => monitoring.readPoolStats()),
        await failure(() => monitoring.readHealth()),
        await failure(() => monitoring.readOverview()),
        await failure(() => healthWithin(provider, Date.now() + 60_000, new AbortController().signal, ROUTE)),
      ];
    } finally {
      installHostCore(real, "test");
    }

    expect(caught).toHaveLength(5);
    for (const error of caught) expect(error).toBeInstanceOf(HostCoreBootOrderError);
    for (const member of [...MEMBERS, "getPoolStats" as const, "getHealth" as const]) {
      expect(mockOf((provider as unknown as Record<string, unknown>)[member])).not.toHaveBeenCalled();
    }
  });
});

/** A health answer of the test's own, its size drawn at run time. */
function healthOf(): HealthInfo {
  return { activeConnections: 2, databaseSize: marker(), cacheHitRatio: "1", slowQueries: [], activeSessions: [] };
}

/** `provider`'s getHealth answers what `answer` gives, resolving the answered promise when it is called. */
function healthMember(provider: DatabaseProvider, answer: () => Promise<unknown>): Promise<void> {
  const reached = Promise.withResolvers<void>();
  mockOf(provider.getHealth).mockImplementation(() => {
    reached.resolve();
    return answer();
  });
  return reached.promise;
}

/** The warnings logged while `body` runs, `logger.warn` restored afterwards. */
async function warningsOf(body: () => Promise<void>): Promise<unknown[][]> {
  const warned: unknown[][] = [];
  const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
    warned.push(args);
  });
  try {
    await body();
  } finally {
    warn.mockRestore();
  }
  return warned;
}

/** The late log line of a health read whose failure arrived after the wait ended. */
const HEALTH_LATE = [
  "A monitoring read Studio stopped waiting for failed afterwards",
  { route: ROUTE, facet: "health", kind: "internal", code: "INTERNAL_ERROR" },
];

describe("the health and overview reads", () => {
  test("a health read is one host core health call on a deadline of the statement timeout plus ten seconds from its own start and the caller's signal, answering the provider's own health by reference", async () => {
    const provider = providerOf(2_000);
    const health = healthOf();
    void healthMember(provider, async () => health);
    const contexts: CallContext[] = [];
    const starts: number[] = [];
    const steppedClock = () => {
      const at = Date.now() + 7 + starts.length * 7;
      starts.push(at);
      return at;
    };
    const caller = new AbortController();
    const answered = await withCore(
      (real) => ({
        ...real,
        healthCall: (session, ctx, ports) => {
          contexts.push(ctx);
          return real.healthCall(session, ctx, ports);
        },
      }),
      async () => (await monitoringOf(provider, caller.signal, ROUTE, steppedClock)).readHealth(),
    );

    expect(answered).toBe(health);
    expect(mockOf(provider.getHealth).mock.calls).toEqual([[]]);
    expect(contexts).toHaveLength(1);
    expect(starts).toHaveLength(1);
    expect(contexts[0]?.deadline).toBe((starts[0] as number) + 2_000 + EXECUTE_SLACK_MS);
    expect(contexts[0]?.signal.aborted).toBe(false);
    caller.abort(new DOMException("The request went away.", "AbortError"));
    expect(contexts[0]?.signal.aborted).toBe(true);
  });

  test("a health read's provider error reaches the caller as the same object", async () => {
    const provider = providerOf();
    const thrown = new Error(marker());
    void healthMember(provider, async () => {
      throw thrown;
    });

    expect(
      await failure(async () => (await monitoringOf(provider, new AbortController().signal, ROUTE)).readHealth()),
    ).toBe(thrown);
  });

  test("a health read whose caller leaves is answered a stop at once, QueryCancelledError outcome unknown, and its later failure is logged by kind and code, never its text", async () => {
    const secret = marker();
    const warned = await warningsOf(async () => {
      const pending = Promise.withResolvers<never>();
      const provider = providerOf();
      const reached = healthMember(provider, () => pending.promise);
      const caller = new AbortController();
      const reading = failure(async () => (await monitoringOf(provider, caller.signal, ROUTE)).readHealth());
      await reached;
      caller.abort(new DOMException("The request went away.", "AbortError"));
      const left = await reading;
      expect(left).toBeInstanceOf(QueryCancelledError);
      expect(errorOutcome(left)).toBe("unknown");
      pending.reject(new Error(secret));
      await pending.promise.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(warned).toEqual([HEALTH_LATE]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a health read whose caller is already gone sends nothing and is answered not-sent", async () => {
    const provider = providerOf();
    const caller = new AbortController();
    caller.abort(new DOMException("The request went away.", "AbortError"));

    const gone = await failure(async () => (await monitoringOf(provider, caller.signal, ROUTE)).readHealth());

    expect(gone).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(gone)).toBe("not-sent");
    expect(mockOf(provider.getHealth)).not.toHaveBeenCalled();
  });

  test("a health read past its deadline answers StudioTimeoutRefusal naming the health read, the statement timeout and the slack", async () => {
    const provider = providerOf();
    const stopped = await withCore(
      (real) => ({
        ...real,
        healthCall: async (): Promise<HealthRecord> => ({
          kind: "stopped",
          reason: TIMEOUT_REASON(),
          settled: Promise.resolve(),
        }),
      }),
      () => failure(async () => (await monitoringOf(provider, new AbortController().signal, ROUTE)).readHealth()),
    );
    const behind = () => Date.now() - 60_000 - EXECUTE_SLACK_MS - 1_000;
    const refused = await failure(async () =>
      (await monitoringOf(provider, new AbortController().signal, ROUTE, behind)).readHealth(),
    );

    expect(refused).toBeInstanceOf(StudioTimeoutRefusal);
    expect((refused as Error).message).toBe(deadlineSentence("The health read", 60_000));
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
    expect((stopped as Error).message).toBe(
      "The health read did not answer within the statement timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.",
    );
    expect((stopped as Error).message).toBe(deadlineSentence("The health read", 60_000));
    expect(errorOutcome(stopped)).toBe("unknown");
    expect(mockOf(provider.getHealth)).not.toHaveBeenCalled();
  });

  /**
   * The facade on a package session target (`packageMonitoringTarget`) whose panels offer every panel that target
   * offers but `panel`: a session that does not offer a panel. The cases read a legacy provider lacking the panel's
   * member, which the bridge narrowed the panel by, before LibreDB, the last legacy engine, moved into its provider
   * package (#3182); that narrowing goes with the legacy machinery in M18a (backlog PP398).
   */
  function withoutPanel(panel: "overview" | "tables", caller: AbortSignal, clock?: () => number) {
    const none = packageMonitoringTarget();
    Object.assign(none.target.session, { panels: { ...PACKAGE_PANELS, [panel]: "not-offered" } });
    return {
      calls: none.calls,
      monitoring: providerMonitoring(
        none.target,
        packageAnswers(sessions.record, packageScrub(), ROUTE),
        caller,
        clock,
      ),
    };
  }

  test("an overview read is one host core panel call where the engine offers the overview, answering its figures by reference, and reads nothing where it does not", async () => {
    const provider = providerOf(2_000);
    const overview = overviewOf();
    mockOf(provider.getOverview).mockImplementation(async () => overview);
    const panels: { request: MonitoringPanelRequest; ctx: CallContext }[] = [];
    const starts: number[] = [];
    const steppedClock = () => {
      const at = Date.now() + 7 + starts.length * 7;
      starts.push(at);
      return at;
    };
    const caller = new AbortController();
    const none = withoutPanel("overview", caller.signal, steppedClock);
    const [answered, unread] = await withCore(
      (real) => ({
        ...real,
        panelCall: (session, request, ctx, ports) => {
          panels.push({ request, ctx });
          return real.panelCall(session, request, ctx, ports);
        },
      }),
      async () => [
        await (await monitoringOf(provider, caller.signal, ROUTE, steppedClock)).readOverview(),
        await none.monitoring.readOverview(),
      ],
    );

    expect(answered).toBe(overview as never);
    expect(unread).toBeUndefined();
    expect(none.calls).toEqual([]);
    expect(panels.map(({ request }) => request)).toEqual([{ panel: "overview" }]);
    expect(panels[0]?.ctx.deadline).toBe((starts[0] as number) + 2_000 + EXECUTE_SLACK_MS);
    expect(starts).toHaveLength(1);
    expect(mockOf(provider.getOverview).mock.calls).toEqual([[]]);
    caller.abort(new DOMException("The request went away.", "AbortError"));
    expect(panels[0]?.ctx.signal.aborted).toBe(true);
  });

  test("a single panel read answers the panel's member, and a panel the session does not offer is refused before the call", async () => {
    const provider = providerOf(2_000);
    const tables: never[] = [];
    mockOf(provider.getTableStats).mockImplementation(async () => tables);
    const caller = new AbortController();
    const none = withoutPanel("tables", caller.signal);
    const panels: MonitoringPanelRequest[] = [];
    const [answered, refused] = await withCore(
      (real) => ({
        ...real,
        panelCall: (session, request, ctx, ports) => {
          panels.push(request);
          return real.panelCall(session, request, ctx, ports);
        },
      }),
      async () => [
        await (await monitoringOf(provider, caller.signal, ROUTE)).readPanel({ panel: "tables", schema: "public" }),
        await failure(() => none.monitoring.readPanel({ panel: "tables" })),
      ],
    );
    expect(answered).toBe(tables as never);
    expect(mockOf(provider.getTableStats).mock.calls).toEqual([[{ schema: "public" }]]);
    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(panels).toEqual([{ panel: "tables", schema: "public" }]);
    expect(none.calls).toEqual([]);
  });

  test("an overview answer whose form is not the overview panel's fails by name", async () => {
    const provider = providerOf();
    const wrong = await withCore(
      (real) => ({
        ...real,
        panelCall: async (): Promise<PanelRecord> => ({
          kind: "answered",
          answer: { performance: { marker: marker() } } as never,
        }),
      }),
      () => failure(async () => (await monitoringOf(provider, new AbortController().signal, ROUTE)).readOverview()),
    );

    expect((wrong as Error).constructor).toBe(Error);
    expect((wrong as Error).message).toBe(
      "The overview panel read answered a form other than the overview panel's, which is a defect of the session that answered it.",
    );
  });
});

describe("readSessionHealthWithin", () => {
  test("a health read within a wait the caller holds runs on that deadline and that signal itself, and answers the provider's health by reference", async () => {
    const provider = providerOf();
    const health = healthOf();
    void healthMember(provider, async () => health);
    const contexts: CallContext[] = [];
    const deadline = Date.now() + 5_000 + 7;
    const signal = new AbortController().signal;
    const within = await withCore(
      (real) => ({
        ...real,
        healthCall: (session, ctx, ports) => {
          contexts.push(ctx);
          return real.healthCall(session, ctx, ports);
        },
      }),
      () => healthWithin(provider, deadline, signal, ROUTE),
    );

    expect(within).toEqual({ kind: "answered", health });
    expect(within.kind === "answered" && within.health).toBe(health);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.deadline).toBe(deadline);
    expect(contexts[0]?.signal).toBe(signal);
    expect(mockOf(provider.getHealth).mock.calls).toEqual([[]]);
  });

  test("a health read within a wait that ended answers that it ended, before the call or while it was pending, and a later failure is logged by kind and code", async () => {
    const secret = marker();
    const before = providerOf();
    const pendingProvider = providerOf();
    const warned = await warningsOf(async () => {
      const ended = new AbortController();
      ended.abort(new DOMException("The test's deadline has passed.", "TimeoutError"));
      expect(await healthWithin(before, Date.now() + 60_000, ended.signal, ROUTE)).toEqual({ kind: "ended" });

      const pending = Promise.withResolvers<never>();
      const reached = healthMember(pendingProvider, () => pending.promise);
      const wait = new AbortController();
      const reading = healthWithin(pendingProvider, Date.now() + 60_000, wait.signal, ROUTE);
      await reached;
      wait.abort(new DOMException("The test's deadline has passed.", "TimeoutError"));
      expect(await reading).toEqual({ kind: "ended" });
      pending.reject(new Error(secret));
      await pending.promise.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(mockOf(before.getHealth)).not.toHaveBeenCalled();
    expect(mockOf(pendingProvider.getHealth).mock.calls).toEqual([[]]);
    expect(warned).toEqual([HEALTH_LATE]);
    expect(JSON.stringify(warned)).not.toContain(secret);
  });

  test("a health read within a wait passes the provider's error as the same object", async () => {
    const provider = providerOf();
    const thrown = new Error(marker());
    void healthMember(provider, async () => {
      throw thrown;
    });

    expect(await failure(() => healthWithin(provider, Date.now() + 60_000, new AbortController().signal, ROUTE))).toBe(
      thrown,
    );
  });
});

/** A grant of `deadline`, its sentence drawn at run time, and a hold that records what it is handed. */
function grantOf(deadline: number): GrantedRead & { readonly held: Promise<unknown>[] } {
  const held: Promise<unknown>[] = [];
  return {
    deadline,
    deadlineSentence: `The reading did not answer within ${marker()}.`,
    route: ROUTE,
    holdUntilSettled: (settled) => {
      held.push(settled);
    },
    held,
  };
}

/** A grant a minute ahead. */
const minuteGrant = () => grantOf(Date.now() + 60_000);

describe("granted reads", () => {
  test("a granted panel read answers the panel's member through one host core panel call, on a fresh request and a context of deadline, signal, env and the session's socket egress alone", async () => {
    const provider = providerOf();
    const tables = [
      {
        schemaName: marker(),
        tableName: marker(),
        tableSize: "1 MB",
        tableSizeBytes: 1,
        totalSize: "1 MB",
        totalSizeBytes: 1,
      },
    ];
    mockOf(provider.getTableStats).mockImplementation(async () => tables);
    const calls: { request: MonitoringPanelRequest; ctx: CallContext }[] = [];
    const request = { panel: "tables", schema: marker() } as const;
    const grant = minuteGrant();
    const target = await sessions.monitoring(provider);
    const read = await withCore(
      (real) => ({
        ...real,
        panelCall: (session, sent, ctx, ports) => {
          calls.push({ request: sent, ctx });
          return real.panelCall(session, sent, ctx, ports);
        },
      }),
      () => readGrantedPanel(target, request, grant),
    );

    expect(read).toEqual({ kind: "answered", member: tables });
    expect(read.kind === "answered" && read.member).toBe(tables);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.request).toEqual(request);
    expect(calls[0]?.request).not.toBe(request);
    expect(Object.isFrozen(calls[0]?.request)).toBe(true);
    expect(Object.isFrozen(request)).toBe(false);
    expect(Reflect.ownKeys(calls[0]?.ctx ?? {}).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
    expect(calls[0]?.ctx.deadline).toBe(grant.deadline);
    expect(calls[0]?.ctx.signal.aborted).toBe(false);
    expect(mockOf(provider.getTableStats).mock.calls).toEqual([[{ schema: request.schema }]]);
    expect(grant.held).toEqual([]);
  });

  test("a granted panel read of a panel the session does not offer answers not-offered and reads nothing", async () => {
    // The case read LibreDB's legacy session, whose engine row did not offer the performance panel, and a legacy
    // provider lacking its member, which the bridge narrowed the panel by, before LibreDB moved into its provider
    // package (#3182); that narrowing goes with the legacy machinery in M18a (backlog PP398). A package session that
    // does not offer the panel stands for both.
    const unoffering = packageMonitoringTarget();
    const grant = minuteGrant();

    expect(unoffering.target.session.panels.performance).toBe("not-offered");
    expect(await readGrantedPanel(unoffering.target, { panel: "performance" }, grant)).toEqual({
      kind: "not-offered",
    });
    expect(unoffering.calls).toEqual([]);
    expect(grant.held).toEqual([]);
  });

  test("a granted read whose deadline passed before it started is StudioTimeoutRefusal not-sent and reads nothing", async () => {
    const provider = providerOf();
    const target = await sessions.monitoring(provider);
    const grant = grantOf(Date.now() - 1);

    const panel = await failure(() => readGrantedPanel(target, { panel: "storage" }, grant));
    const health = await failure(() => readGrantedHealth(target, grant));

    for (const error of [panel, health]) {
      expect(error).toBeInstanceOf(StudioTimeoutRefusal);
      expect((error as Error).message).toBe(grant.deadlineSentence);
      expect(errorOutcome(error)).toBe("not-sent");
    }
    expect(mockOf(provider.getStorageStats)).not.toHaveBeenCalled();
    expect(mockOf(provider.getHealth)).not.toHaveBeenCalled();
    expect(grant.held).toEqual([]);
  });

  test("a granted read before the host core is installed throws by name before any read", async () => {
    const provider = providerOf();
    const target = await sessions.monitoring(provider);
    const grant = minuteGrant();
    const real = hostCore();
    forgetHostCore();
    try {
      expect(() => readGrantedPanel(target, { panel: "storage" }, grant)).toThrow(HostCoreBootOrderError);
      expect(() => readGrantedHealth(target, grant)).toThrow(HostCoreBootOrderError);
    } finally {
      installHostCore(real, "test");
    }

    expect(mockOf(provider.getStorageStats)).not.toHaveBeenCalled();
    expect(mockOf(provider.getHealth)).not.toHaveBeenCalled();
  });

  test("a granted health read follows the same rules over the host core's health call", async () => {
    const secret = marker();
    const provider = providerOf();
    const health = healthOf();
    void healthMember(provider, async () => health);
    const contexts: CallContext[] = [];
    const grant = minuteGrant();
    const target = await sessions.monitoring(provider);
    const answered = await withCore(
      (real) => ({
        ...real,
        healthCall: (session, ctx, ports) => {
          contexts.push(ctx);
          return real.healthCall(session, ctx, ports);
        },
      }),
      () => readGrantedHealth(target, grant),
    );

    expect(answered).toBe(health);
    expect(contexts).toHaveLength(1);
    expect(Reflect.ownKeys(contexts[0] ?? {}).sort()).toEqual(["deadline", "env", "signal", "socketEgress"]);
    expect(contexts[0]?.deadline).toBe(grant.deadline);

    const stalled = providerOf();
    const pending = Promise.withResolvers<never>();
    void healthMember(stalled, () => pending.promise);
    const stalledTarget = await sessions.monitoring(stalled);
    const short = grantOf(Date.now() + 30);
    const warned = await warningsOf(async () => {
      const stopped = await failure(() => readGrantedHealth(stalledTarget, short));
      expect(stopped).toBeInstanceOf(StudioTimeoutRefusal);
      expect((stopped as Error).message).toBe(short.deadlineSentence);
      expect(errorOutcome(stopped)).toBe("unknown");
      expect(short.held).toHaveLength(1);
      pending.reject(new Error(secret));
      await short.held[0];
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(warned).toEqual([HEALTH_LATE]);
    expect(JSON.stringify(warned)).not.toContain(secret);
    expect(grant.held).toEqual([]);
  });
});

describe("monitoringOptionsRefusal", () => {
  test("the monitoring options are refused by name when a limit is not a whole number from 1 to its list's answer bound or the schema is not text that names one", () => {
    const schema = marker();
    expect(monitoringOptionsRefusal({})).toBeUndefined();
    expect(
      monitoringOptionsRefusal({
        slowQueryLimit: ANSWER_LIST_MAX.slowQueries,
        sessionLimit: ANSWER_LIST_MAX.activeSessions,
        schemaFilter: schema,
      }),
    ).toBeUndefined();
    expect(
      monitoringOptionsRefusal({ includeTables: false, includeIndexes: true, includeStorage: false }),
    ).toBeUndefined();

    const limit = (name: "slowQueryLimit" | "sessionLimit") =>
      `options.${name} must be a whole number from 1 to ${ANSWER_LIST_MAX[name === "slowQueryLimit" ? "slowQueries" : "activeSessions"]}`;
    expect(monitoringOptionsRefusal({ slowQueryLimit: 1, sessionLimit: 1 })).toBeUndefined();
    const schemaSentence = "options.schemaFilter must name a schema, as text that is not empty";
    const badLimits: readonly unknown[] = [0, -1, 1.5, "10", Number.NaN, Number.POSITIVE_INFINITY, 1e300, true, null];
    for (const bad of [...badLimits, Number.MAX_SAFE_INTEGER, ANSWER_LIST_MAX.slowQueries + 1]) {
      expect(monitoringOptionsRefusal({ slowQueryLimit: bad })).toBe(limit("slowQueryLimit"));
    }
    for (const bad of [...badLimits, Number.MAX_SAFE_INTEGER, ANSWER_LIST_MAX.activeSessions + 1]) {
      expect(monitoringOptionsRefusal({ sessionLimit: bad })).toBe(limit("sessionLimit"));
    }
    for (const bad of ["", 7, null, []] as const) {
      expect(monitoringOptionsRefusal({ schemaFilter: bad })).toBe(schemaSentence);
    }
    expect(monitoringOptionsRefusal({ schemaFilter: "", sessionLimit: 0, slowQueryLimit: 0 })).toBe(
      limit("slowQueryLimit"),
    );
    expect(monitoringOptionsRefusal({ schemaFilter: "", sessionLimit: 0 })).toBe(limit("sessionLimit"));
    const secret = marker();
    expect(monitoringOptionsRefusal({ schemaFilter: [secret] })).not.toContain(secret);
  });
});

/** An engine record holding only what `packageFailureAnswer` reads: whether it offers a legacy provider, and its grant. */
function engineOf(legacyProvider: boolean, ownWords: "scrubbed" | "code-only"): EngineRecord {
  return { id: randomUUID(), offers: { legacyProvider }, grants: { ownWords } } as unknown as EngineRecord;
}

/** Core's scrub of a package connection's providers. */
const packageScrub = () =>
  providerTextScrub({ id: "c2", name: "Pkg", type: "postgres", host: "pkg.internal" } as DatabaseConnection, "any");

/** A session's calls with `monitoring.panel` offered or not, pool statistics offered and every other call not. */
function monitoringCalls(panel: "offered" | "not-offered") {
  return {
    console: {
      execute: { honours: [] },
      cancel: "not-offered",
      endScope: "not-offered",
      transaction: "not-offered",
    },
    objects: { tree: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel, poolStats: "offered" },
  } as unknown as MonitoringTarget["session"]["calls"];
}

/** The panels of the package session below: the overview and the tables, and no other. */
const PACKAGE_PANELS = Object.freeze(
  Object.fromEntries(
    MONITORING_PANELS.map((panel) => [panel, panel === "overview" || panel === "tables" ? "offered" : "not-offered"]),
  ),
) as unknown as MonitoringTarget["session"]["panels"];

/**
 * A target of a session of the package form: a panel, pool statistics and health function recording each call's facet
 * and context and answering an answer of its form, the overview and the tables offered, an environment of its own and
 * run marks counted.
 */
function packageMonitoringTarget(panel: "offered" | "not-offered" = "offered", timeout = 2_000) {
  const calls: { facet: string; ctx: CallContext }[] = [];
  const marks: string[] = [];
  const env = { get: () => undefined } as unknown as MonitoringTarget["env"];
  const socketEgress: SocketEgress = { lookup: () => () => undefined };
  const target: MonitoringTarget = {
    session: {
      calls: monitoringCalls(panel),
      panels: PACKAGE_PANELS,
      panel: async (request, ctx) => {
        calls.push({ facet: request.panel, ctx });
        return (request.panel === "overview" ? { overview: overviewOf() } : { tables: [] }) as never;
      },
      poolStats: async (ctx) => {
        calls.push({ facet: "poolStats", ctx });
        return { total: 4, idle: 1, active: 3, waiting: 0 };
      },
      health: async (ctx) => {
        calls.push({ facet: "health", ctx });
        return healthOf();
      },
    },
    env,
    socketEgress,
    timeout: () => timeout,
    accepted: () => ({ supportsMaintenance: false, maintenanceOperations: [] }),
    started: () => {
      marks.push("started");
    },
    ended: (record) => {
      marks.push(`ended ${record?.kind}`);
    },
  };
  return { target, calls, marks, env, socketEgress };
}

/** The errors logged while `body` runs, `logger.error` restored afterwards. */
async function errorsOf(body: () => Promise<void>): Promise<unknown[][]> {
  const logged: unknown[][] = [];
  const error = spyOn(logger, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args);
  });
  try {
    await body();
  } finally {
    error.mockRestore();
  }
  return logged;
}

describe("the monitoring facades on a session target", () => {
  test("a package's failure of a panel, pool statistics or health read reaches the caller as packageFailureAnswer answers it, a dashboard's failed panel holding Studio's sentence where the package's words are code-only, and a legacy record's failure as the same object", async () => {
    const codeOnly = engineOf(false, "code-only");
    const thrown = new Error(marker());
    const sentence = (call: string) =>
      `The provider package's ${call} failed (${errorCode(thrown)}); the server's log holds its words.`;
    const failing = packageMonitoringTarget();
    Object.assign(failing.target.session, {
      panel: async (request: MonitoringPanelRequest) => {
        if (request.panel === "tables") throw thrown;
        return { overview: overviewOf() };
      },
      poolStats: () => Promise.reject(thrown),
      health: () => Promise.reject(thrown),
    });
    const caught: unknown[] = [];
    const logged = await errorsOf(async () => {
      const monitoring = providerMonitoring(
        failing.target,
        packageAnswers(codeOnly, packageScrub(), ROUTE),
        new AbortController().signal,
      );
      const dashboard = await monitoring.readDashboard({});
      expect(dashboard.errors).toEqual({ tables: sentence("panel read") });
      caught.push(await failure(() => monitoring.readPoolStats()), await failure(() => monitoring.readHealth()));
    });
    expect((caught[0] as Error).message).toBe(sentence("pool statistics read"));
    expect((caught[1] as Error).message).toBe(sentence("health"));
    expect(logged.map(([message]) => message)).toEqual([
      "A provider package's panel read failed",
      "A provider package's pool statistics read failed",
      "A provider package's health failed",
    ]);

    // A health answer the core refused is the package's defect, named by its rule.
    const unreadable = packageMonitoringTarget();
    Object.assign(unreadable.target.session, { health: async () => ({ activeConnections: marker() }) });
    let defect: unknown;
    const defectLogged = await errorsOf(async () => {
      defect = await failure(() =>
        providerMonitoring(
          unreadable.target,
          packageAnswers(codeOnly, packageScrub(), ROUTE),
          new AbortController().signal,
        ).readHealth(),
      );
    });
    expect((defect as Error).message).toBe(
      `${PACKAGE_DEFECT_PREFIX} it broke the rule health-answer-unreadable; the server's log names where.`,
    );
    expect(defectLogged).toHaveLength(1);

    // A granted record's failure is answered as raised, logged once; several distinct sentences are joined unmapped.
    const scrubbed = engineOf(false, "scrubbed");
    const words = [`permission denied ${marker()}`, `permission denied ${marker()}`];
    const several = packageMonitoringTarget();
    Object.assign(several.target.session, {
      panel: async (request: MonitoringPanelRequest) => {
        throw new Error(request.panel === "overview" ? words[0] : words[1]);
      },
      health: () => Promise.reject(thrown),
    });
    let joined: unknown;
    let raised: unknown;
    const grantedLogged = await errorsOf(async () => {
      const monitoring = providerMonitoring(
        several.target,
        packageAnswers(scrubbed, packageScrub(), ROUTE),
        new AbortController().signal,
      );
      joined = await failure(() => monitoring.readDashboard({}));
      raised = await failure(() => monitoring.readHealth());
    });
    expect((joined as Error).constructor).toBe(Error);
    expect((joined as Error).message).toBe(words.join("; "));
    expect(raised).toBe(thrown);
    expect(grantedLogged).toHaveLength(3);

    // A legacy record's failure, and Studio's own failure on a package record, pass as the same object, logged nowhere.
    const legacy = packageMonitoringTarget();
    Object.assign(legacy.target.session, { health: () => Promise.reject(thrown) });
    const gone = new AbortController();
    gone.abort(new DOMException("The request went away.", "AbortError"));
    let left: unknown;
    let unbooted: unknown;
    const studioLogged = await errorsOf(async () => {
      const legacyRecord = { ...engineOf(true, "code-only") };
      expect(
        await failure(() =>
          providerMonitoring(
            legacy.target,
            packageAnswers(legacyRecord, packageScrub(), ROUTE),
            new AbortController().signal,
          ).readHealth(),
        ),
      ).toBe(thrown);
      left = await failure(() =>
        providerMonitoring(
          packageMonitoringTarget().target,
          packageAnswers(codeOnly, packageScrub(), ROUTE),
          gone.signal,
        ).readHealth(),
      );
      const real = hostCore();
      forgetHostCore();
      try {
        unbooted = await failure(() =>
          providerMonitoring(
            packageMonitoringTarget().target,
            packageAnswers(codeOnly, packageScrub(), ROUTE),
            new AbortController().signal,
          ).readPoolStats(),
        );
      } finally {
        installHostCore(real, "test");
      }
    });
    expect(left).toBeInstanceOf(QueryCancelledError);
    expect(errorOutcome(left)).toBe("not-sent");
    expect(unbooted).toBeInstanceOf(HostCoreBootOrderError);
    expect(studioLogged).toEqual([]);
  });

  test("an overview answer of another panel's form is answered through the request's package answers, the package's panel read failure for a package record and memberOf's error for a legacy one", async () => {
    const formSentence =
      "The overview panel read answered a form other than the overview panel's, which is a defect of the session that answered it.";
    const otherForm = (real: HostCore): HostCore => ({
      ...real,
      panelCall: async (): Promise<PanelRecord> => ({
        kind: "answered",
        answer: { performance: { marker: marker() } } as never,
      }),
    });
    let packaged: unknown;
    let legacy: unknown;
    const logged = await errorsOf(async () => {
      packaged = await withCore(otherForm, () =>
        failure(() =>
          providerMonitoring(
            packageMonitoringTarget().target,
            packageAnswers(engineOf(false, "code-only"), packageScrub(), ROUTE),
            new AbortController().signal,
          ).readOverview(),
        ),
      );
    });
    // The form check is inside the answered span: Studio's code-only sentence, logged once as the package's panel read.
    expect((packaged as Error).message).toBe(
      `The provider package's panel read failed (${errorCode(new Error(formSentence))}); the server's log holds its words.`,
    );
    expect(logged.map(([message, error]) => [message, (error as Error).message])).toEqual([
      ["A provider package's panel read failed", formSentence],
    ]);

    // A legacy record answers memberOf's own error, logged nowhere here.
    const legacyLogged = await errorsOf(async () => {
      legacy = await withCore(otherForm, () =>
        failure(() =>
          providerMonitoring(
            packageMonitoringTarget().target,
            packageAnswers(engineOf(true, "scrubbed"), packageScrub(), ROUTE),
            new AbortController().signal,
          ).readOverview(),
        ),
      );
    });
    expect([(legacy as Error).constructor, (legacy as Error).message]).toEqual([Error, formSentence]);
    expect(legacyLogged).toEqual([]);
  });

  test("a target whose session does not offer monitoring.panel is refused the dashboard by name before any call, not-sent, while its health is still read", async () => {
    const { target, calls, marks } = packageMonitoringTarget("not-offered");
    const monitoring = providerMonitoring(
      target,
      packageAnswers(engineOf(false, "code-only"), packageScrub(), ROUTE),
      new AbortController().signal,
    );

    const refused = await failure(() => monitoring.readDashboard({}));
    expect(refused).toBeInstanceOf(FacetNotOfferedError);
    expect((refused as FacetNotOfferedError).message).toBe(
      "This connection's provider package does not offer monitoring.panel, so Studio did not call it.",
    );
    expect([(refused as FacetNotOfferedError).facet, (refused as FacetNotOfferedError).operation]).toEqual([
      "monitoring",
      "panel",
    ]);
    expect(errorOutcome(refused)).toBe("not-sent");
    expect(calls).toEqual([]);
    expect(marks).toEqual([]);

    await monitoring.readHealth();
    expect(calls.map(({ facet }) => facet)).toEqual(["health"]);
    expect(marks).toEqual(["started", "ended answered"]);
  });
});
