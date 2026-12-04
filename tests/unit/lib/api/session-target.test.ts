/**
 * The session targets of the caller facades (src/lib/api/session-target.ts): what a facade of the provider host core
 * runs its calls on, a session, the environment each call is given, its statement timeout and the run marks of its
 * cache entry. A legacy provider's target is one bridged session of it, with no environment, its provider's statement
 * timeout and marks that count nothing; `markedCall` brackets one call with a target's marks.
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  BATCH_MAX_BYTES,
  CallRefusalError,
  type Column,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  PAGE_MAX_BYTES,
  rowsSource,
  sparseRowsSource,
} from "@libredb/provider-sdk/calls";
import type { Calls } from "@libredb/provider-sdk/manifest";
import { hostPorts } from "@/lib/api/editor-query";
import {
  entryAgentReadingTarget,
  entryConsoleTarget,
  entryMonitoringTarget,
  markedCall,
  packageMaintenanceOpening,
  providerConsoleTarget,
  providerMaintenanceTarget,
  providerComposedRead,
  providerMonitoringTarget,
  providerSampleRead,
  providerTreeTarget,
  readOnlyPageResult,
  recordingRaised,
  type ObjectRead,
  type SessionTarget,
} from "@/lib/api/session-target";
import type { CachedSession } from "@/lib/db/factory";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { StudioByteBudgetRefusal } from "@/lib/db/errors";
import { errorOutcome } from "@/lib/db/error-record";
import { providerTextScrub } from "@/lib/db/operations/provider-text";
import { prepareHostPage } from "@/lib/db/host-paging";
import { declaredSessionModel, type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import {
  DEFAULT_QUERY_TIMEOUT,
  type DatabaseProvider,
  type MaintenanceDeclaration,
  type PreparedQuery,
  type QueryPrepareOptions,
} from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { rowsWithNonFiniteWords } from "@/lib/non-finite";
import type { ConsoleSession, PageRecord } from "@/lib/provider-host/core/console";
import type { ObjectsSession } from "@/lib/provider-host/core/objects";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { bridgedConsole, bridgedMaintenance } from "@/lib/provider-host/legacy-bridge";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import { splitExecutionUnits } from "@/lib/sql/statement-splitter";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import type { DatabaseConnection, QueryResult } from "@/lib/types";
import { createMockProvider } from "../../../helpers/mock-provider";
import { legacyRow, TAGGED_COLUMNS, taggedRow } from "../../../helpers/package-cells";
import {
  VECTOR_RESULT_COLUMNS,
  VECTOR_RESULT_VECTOR_COLUMNS,
  vectorResultRow,
} from "../../../helpers/package-vector-result";
import { ownLanguagePlanFormat, withHostPaging, withPlan } from "../../../helpers/package-catalog";
import { plantedSqlEngine } from "../../../helpers/planted-sql-engine";

/** A declaration with vacuum on a row and whole, and analyze on a row. */
const DECLARED: Required<MaintenanceDeclaration> = {
  maintenanceOperations: ["vacuum", "analyze"],
  maintenanceOperationSpecs: {
    vacuum: { label: "Vacuum", perEntity: true, global: true },
    analyze: { label: "Analyze", perEntity: true, global: false },
  },
};

/** A mock PostgreSQL provider whose statement timeout is `queryTimeout`, connected as `DECLARED`. */
function providerOf(queryTimeout?: number): DatabaseProvider {
  return createMockProvider({
    config: { id: "c1", name: "Prod", type: "postgres", host: "db.internal", queryTimeout } as DatabaseConnection,
    capabilities: { supportsMaintenance: true, ...DECLARED },
  });
}

/** The mock behind a provider's member, for its recorded calls and its implementation. */
const mockOf = (fn: unknown) => fn as ReturnType<typeof mock>;

/** Marks that record each mark in `marks`. */
function recordedMarks(marks: string[]): Pick<SessionTarget<unknown>, "started" | "ended"> {
  return {
    started: () => {
      marks.push("started");
    },
    ended: (record) => {
      marks.push(`ended ${record?.kind}`);
    },
  };
}

describe("the session targets of a legacy provider", () => {
  test("a provider's monitoring target is one bridged session with no environment and no marks under the provider's statement timeout, and its maintenance target reads the provider's narrowed maintenance when a call reads it, never when it is built", async () => {
    const provider = providerOf(4_000);
    const monitoring = providerMonitoringTarget(provider);
    expect(monitoring.session.calls.monitoring.panel).toBe("offered");
    expect(monitoring.session.panels).toBe(bridgedConsole(provider, {}).session.panels);
    expect(typeof monitoring.session.health).toBe("function");
    // No environment: the reader a legacy provider's tree target holds, which declares no variable.
    expect(monitoring.env).toBe(providerTreeTarget(provider).env);
    expect(() => monitoring.env.get(randomUUID())).toThrow();
    // The statement timeout is read when asked, so a later change of the connection's timeout is the one read.
    expect(monitoring.timeout()).toBe(4_000);
    provider.config.queryTimeout = 7_000;
    expect(monitoring.timeout()).toBe(7_000);
    expect(monitoring.started()).toBeUndefined();
    expect(monitoring.ended({ kind: "answered" })).toBeUndefined();

    // The maintenance target's session is the bridged one without its maintenance, which no builder reads.
    const capabilities = mockOf(provider.getCapabilities);
    capabilities.mockClear();
    const maintenance = providerMaintenanceTarget(provider, DECLARED);
    const builtReads = capabilities.mock.calls.length;
    expect(Object.hasOwn(maintenance.session, "maintenance")).toBe(false);
    expect(maintenance.session.calls.maintenance.run).toBe("offered");
    expect(maintenance.env).toBe(monitoring.env);
    expect(maintenance.timeout()).toBe(7_000);
    expect(maintenance.started()).toBeUndefined();
    expect(maintenance.ended(undefined)).toBeUndefined();
    // Read on each call: the declaration narrowed by what the connected provider accepts at that call.
    const first = maintenance.maintenance();
    expect(capabilities.mock.calls.length).toBe(builtReads + 1);
    expect(first).toEqual(bridgedMaintenance(provider, DECLARED));
    capabilities.mockImplementation(() => ({ supportsMaintenance: true, maintenanceOperations: ["vacuum"] }));
    const second = maintenance.maintenance();
    expect(second).not.toBe(first);
    expect(second).toEqual(bridgedMaintenance(provider, DECLARED));
    expect(second).not.toEqual(first);

    // A declaration the SDK refuses to narrow is refused by `maintenance()`, never by the builder.
    const refused = { ...DECLARED, maintenanceOperations: ["vacuum", "analyze", "shrink"] };
    const unreadable = {
      ...refused,
      maintenanceOperationSpecs: { ...DECLARED.maintenanceOperationSpecs, shrink: { label: "Shrink" } },
    } as unknown as MaintenanceDeclaration;
    const built = providerMaintenanceTarget(provider, unreadable);
    expect(() => built.maintenance()).toThrow(CallRefusalError);

    // The engine user is the provider's, read when asked: none for a provider that names none.
    expect(maintenance.engineUser()).toBeUndefined();
    const engineUser = `user-${randomUUID()}`;
    const named = providerMaintenanceTarget(
      { ...provider, engineUser: () => engineUser } as DatabaseProvider,
      DECLARED,
    );
    expect(named.engineUser()).toBe(engineUser);
  });

  test("markedCall marks a call started before it runs and ended as its record once it answered, and ended undefined for a call that threw, passing the error as the same object", async () => {
    const marks: string[] = [];
    const target = recordedMarks(marks);
    const answer = { kind: "answered" as const, answer: randomUUID() };
    const record = await markedCall(target, async () => {
      marks.push("called");
      return answer;
    });
    expect(record).toBe(answer);
    expect(marks).toEqual(["started", "called", "ended answered"]);

    marks.length = 0;
    const thrown = new Error(randomUUID());
    let caught: unknown;
    try {
      await markedCall(target, () => Promise.reject(thrown));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(thrown);
    expect(marks).toEqual(["started", "ended undefined"]);
  });
});

describe("the agent reading target of a cache entry", () => {
  test("entryAgentReadingTarget answers a package session's target with its engine and scrub, and refuses a legacy provider's entry as a host defect", async () => {
    const session = { marker: randomUUID() };
    const env = { marker: randomUUID() };
    const socketEgress = { marker: randomUUID() };
    const engine = { id: "acmereading", marker: randomUUID() } as unknown as EngineRecord;
    const entry = {
      opened: { form: "session", session, env, socketEgress },
      engine,
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    const connection = { id: "r", name: "r", type: "acmereading", queryTimeout: 4321 } as unknown as EngineConnection;
    const scrub = providerTextScrub(
      { id: "r", name: "r", type: "postgres", host: "db.internal", password: randomUUID() } as DatabaseConnection,
      "any",
    );

    const target = entryAgentReadingTarget(entry, connection, scrub);
    expect(target.session as unknown).toBe(session);
    expect(target.env as unknown).toBe(env);
    expect(target.socketEgress as unknown).toBe(socketEgress);
    expect(target.engine).toBe(engine);
    expect(target.scrub).toBe(scrub);
    expect(target.timeout()).toBe(4321);
    await markedCall(target, async () => {
      expect(entry.running).toBe(1);
      return { kind: "answered" as const };
    });
    expect([entry.running, entry.lastUsed > 0]).toEqual([0, true]);

    // A legacy engine has no agent reading call: only an opener of a package's session reaches this builder.
    const legacy = { opened: { form: "provider", provider: providerOf() }, running: 0 } as unknown as CachedSession;
    expect(() => entryAgentReadingTarget(legacy, connection, scrub)).toThrow(
      "A legacy provider's cache entry reached the agent reading target of a provider package's session: a host defect.",
    );
  });
});

describe("the monitoring target of a cache entry", () => {
  /** A provider package's session entry offering `maintenance.run` or not, with a full spec and a bare one. */
  function packageEntry(run: "offered" | "not-offered") {
    const session = {
      calls: { maintenance: { run, preview: "offered" } },
      maintenance: {
        maintenance: ["vacuum", "kill"],
        maintenanceSpecs: [
          {
            operation: "vacuum",
            label: "Vacuum",
            perEntity: true,
            global: false,
            title: "Vacuum the table",
            description: "Reclaims space.",
            confirmation: "typed-target",
            preview: true,
            kinds: ["table"],
          },
          {
            operation: "kill",
            label: "Kill",
            perEntity: false,
            global: false,
            title: null,
            description: null,
            confirmation: null,
            preview: false,
            kinds: null,
          },
        ],
      },
      marker: randomUUID(),
    };
    const env = { marker: randomUUID() };
    const socketEgress = { marker: randomUUID() };
    const entry = {
      opened: { form: "session", session, env, socketEgress },
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    return { entry, session, env, socketEgress };
  }
  const connection = { id: "p", name: "p", type: "acmemon", queryTimeout: 1234 } as unknown as EngineConnection;

  test("a package entry's monitoring target is its session under its declared environment and the connection's timeout, its calls marked on the entry, and its accepted maintenance the session's narrowed maintenance in Studio's form", async () => {
    const { entry, session, env, socketEgress } = packageEntry("offered");
    const target = entryMonitoringTarget(entry, connection);
    expect(target.session as unknown).toBe(session);
    expect(target.env as unknown).toBe(env);
    expect(target.socketEgress as unknown).toBe(socketEgress);
    expect(target.timeout()).toBe(1234);
    expect(entryMonitoringTarget(entry, { ...connection, queryTimeout: undefined }).timeout()).toBe(
      DEFAULT_QUERY_TIMEOUT,
    );
    await markedCall(target, async () => {
      expect(entry.running).toBe(1);
      return { kind: "answered" as const };
    });
    expect([entry.running, entry.lastUsed > 0]).toEqual([0, true]);

    // Studio's form: each spec's absent card fields absent, and `preview` only where the spec states it true.
    const accepted = target.accepted();
    expect(accepted).toEqual({
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum", "kill"],
      maintenanceOperationSpecs: {
        vacuum: {
          label: "Vacuum",
          perEntity: true,
          global: false,
          title: "Vacuum the table",
          description: "Reclaims space.",
          confirmation: "typed-target",
          preview: true,
          kinds: ["table"],
        },
        kill: { label: "Kill", perEntity: false, global: false },
      },
    });
    expect(Object.isFrozen(accepted)).toBe(true);
    expect(Object.keys(accepted.maintenanceOperationSpecs?.kill ?? {})).toEqual(["label", "perEntity", "global"]);
    // A copy: what a caller reads cannot reach the session's own lists.
    expect(accepted.maintenanceOperations).not.toBe(session.maintenance.maintenance);
    expect(accepted.maintenanceOperationSpecs?.vacuum?.kinds).not.toBe(session.maintenance.maintenanceSpecs[0]?.kinds);

    // A session that does not offer `maintenance.run` accepts none, whatever its declaration lists.
    expect(entryMonitoringTarget(packageEntry("not-offered").entry, connection).accepted()).toEqual({
      supportsMaintenance: false,
      maintenanceOperations: [],
      maintenanceOperationSpecs: {},
    });
  });

  test("a provider entry's monitoring target is the provider's, whose accepted maintenance is the provider's capabilities read when asked", () => {
    const provider = providerOf(4_000);
    const entry = { opened: { form: "provider", provider }, running: 0 } as unknown as CachedSession;
    const capabilities = mockOf(provider.getCapabilities);
    capabilities.mockClear();
    // A legacy provider's target reads the provider's own statement timeout, never the connection's.
    const target = entryMonitoringTarget(entry, connection);
    expect(target.session.calls.monitoring.panel).toBe("offered");
    expect(target.timeout()).toBe(4_000);
    expect(target.env).toBe(providerMonitoringTarget(provider).env);
    expect("socketEgress" in target).toBe(false);
    target.started();
    target.ended({ kind: "answered" });
    expect(entry.running).toBe(0);

    const fresh = { supportsMaintenance: true, maintenanceOperations: ["analyze"] };
    capabilities.mockImplementation(() => fresh);
    const before = capabilities.mock.calls.length;
    expect(target.accepted()).toBe(fresh as never);
    expect(capabilities.mock.calls.length).toBe(before + 1);
    expect(providerMonitoringTarget(provider).accepted()).toBe(fresh as never);
  });
});

describe("the console target", () => {
  test("a provider's console target is one bridged session with no environment and no marks, and an entry's is its session by form, the package's counting each call on the entry", async () => {
    // A provider's: one bridged session, which offers the cancel exactly where the provider can cancel.
    const provider = providerOf(4_000);
    Object.assign(provider, { cancelQuery: mock(async () => true) });
    const target = providerConsoleTarget(provider);
    expect(target.session.calls.console.cancel).toBe("offered");
    expect(target.session.calls).toEqual(bridgedConsole(provider, {}).session.calls);
    expect(target.env).toBe(providerTreeTarget(provider).env);
    expect("socketEgress" in target).toBe(false);
    expect(target.timeout()).toBe(4_000);
    expect(target.started()).toBeUndefined();
    expect(target.ended({ kind: "answered" })).toBeUndefined();
    expect(providerConsoleTarget(providerOf()).session.calls.console.cancel).toBe("not-offered");

    // A provider entry's: the provider's console target, its statement timeout the provider's own.
    const providerEntry = { opened: { form: "provider", provider }, running: 0 } as unknown as CachedSession;
    const connection = { id: "p", name: "p", type: "acmecon", queryTimeout: 1234 } as unknown as EngineConnection;
    const fromProvider = entryConsoleTarget(providerEntry, connection);
    expect(fromProvider.session.calls).toEqual(target.session.calls);
    expect(fromProvider.env).toBe(target.env);
    expect(fromProvider.timeout()).toBe(4_000);
    fromProvider.started();
    fromProvider.ended({ kind: "answered" });
    expect(providerEntry.running).toBe(0);

    // A package entry's: its session, its declared environment, the connection's timeout or Studio's default, and
    // each call counted on the entry until it answered, or until the call a stop answered has settled.
    const session = { calls: { console: { cancel: "offered" } }, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const socketEgress = { marker: randomUUID() };
    const entry = {
      opened: { form: "session", session, env, socketEgress },
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    const packaged = entryConsoleTarget(entry, connection);
    expect(packaged.session as unknown).toBe(session);
    expect(packaged.env as unknown).toBe(env);
    expect(packaged.socketEgress as unknown).toBe(socketEgress);
    expect(packaged.timeout()).toBe(1234);
    expect(entryConsoleTarget(entry, { ...connection, queryTimeout: undefined }).timeout()).toBe(DEFAULT_QUERY_TIMEOUT);
    packaged.started();
    expect(entry.running).toBe(1);
    packaged.ended({ kind: "answered" });
    expect([entry.running, entry.lastUsed > 0]).toEqual([0, true]);
    const settled = Promise.withResolvers<void>();
    packaged.started();
    packaged.ended({ kind: "stopped", settled: settled.promise });
    expect(entry.running).toBe(1);
    settled.resolve();
    await settled.promise;
    await Promise.resolve();
    expect(entry.running).toBe(0);
  });
});

describe("the maintenance opening of a provider package's cache entry", () => {
  /** A session offering `maintenance.run` or not, its narrowed maintenance one vacuum spec. */
  function packageOpened(run: "offered" | "not-offered", engineUser?: string) {
    const maintenance = {
      maintenance: ["vacuum"],
      maintenanceSpecs: [
        {
          operation: "vacuum",
          label: "Vacuum",
          perEntity: false,
          global: true,
          title: null,
          description: null,
          confirmation: null,
          preview: false,
          kinds: null,
        },
      ],
    };
    const session = { calls: { maintenance: { run, preview: "not-offered" } }, maintenance, marker: randomUUID() };
    const env = { marker: randomUUID() };
    const socketEgress = { marker: randomUUID() };
    const opened = { session, env, socketEgress, ...(engineUser === undefined ? {} : { engineUser }) };
    const entry = { opened: { form: "session", ...opened }, running: 0, lastUsed: 0 } as unknown as CachedSession;
    return { entry, opened: opened as unknown as OpenedPackageSession, session, env, socketEgress, maintenance };
  }
  const connection = { id: "p", name: "p", type: "acmemaint", queryTimeout: 1234 } as unknown as EngineConnection;

  test("a package entry's maintenance opening accepts the session's narrowed maintenance and its target is the session under its environment and timeout, marked on the entry, with the engine user its open answered", async () => {
    const engineUser = `user-${randomUUID()}`;
    const { entry, opened, session, env, socketEgress, maintenance } = packageOpened("offered", engineUser);
    const opening = packageMaintenanceOpening(entry, opened, connection);
    expect(opening.accepted()).toEqual({
      supportsMaintenance: true,
      maintenanceOperations: ["vacuum"],
      maintenanceOperationSpecs: { vacuum: { label: "Vacuum", perEntity: false, global: true } },
    });
    const target = await opening.target();
    expect(target.session as unknown).toBe(session);
    expect(target.env as unknown).toBe(env);
    expect(target.socketEgress as unknown).toBe(socketEgress);
    expect(target.timeout()).toBe(1234);
    expect(target.maintenance() as unknown).toBe(maintenance);
    expect(target.engineUser()).toBe(engineUser);
    await markedCall(target, async () => {
      expect(entry.running).toBe(1);
      return { kind: "answered" as const };
    });
    expect([entry.running, entry.lastUsed > 0]).toEqual([0, true]);
    const untimed = await packageMaintenanceOpening(entry, opened, { ...connection, queryTimeout: undefined }).target();
    expect(untimed.timeout()).toBe(DEFAULT_QUERY_TIMEOUT);

    // An open that answered no engine user names none; a session that does not offer `maintenance.run` accepts none.
    const unnamed = packageOpened("not-offered");
    const refusing = packageMaintenanceOpening(unnamed.entry, unnamed.opened, connection);
    expect((await refusing.target()).engineUser()).toBeUndefined();
    expect(refusing.accepted()).toEqual({
      supportsMaintenance: false,
      maintenanceOperations: [],
      maintenanceOperationSpecs: {},
    });
  });
});

describe("the console target's run forms", () => {
  const core = createHostCore();
  const ROUTE = "session-target-test";
  const scrub = providerTextScrub(
    { id: "c1", name: "Prod", type: "postgres", host: "db.internal" } as DatabaseConnection,
    "any",
  );
  /** A context an hour out on a signal no one aborts, with no environment. */
  const contextOf = () => ({
    deadline: Date.now() + 3_600_000,
    signal: new AbortController().signal,
    env: envReader([], () => undefined),
  });

  /** The limiter's rule as a SQL provider applies it: a bound of ours on every statement. */
  function limited(sql: string, options: QueryPrepareOptions = {}): PreparedQuery {
    const limit = options.limit ?? 500;
    const offset = options.offset ?? 0;
    return { query: `${sql} LIMIT ${limit} OFFSET ${offset}`, wasLimited: true, limit, offset };
  }

  const resultOf = (rows: Record<string, unknown>[]): QueryResult => ({
    rows,
    fields: ["n"],
    rowCount: rows.length,
    executionTime: 3,
  });

  /** A session's calls: execute honouring `offset`, and the transaction facet offered or not. */
  function callsOf(transaction: boolean): Calls {
    return {
      console: {
        execute: { honours: ["offset"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: transaction ? "offered" : "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    };
  }

  /** A provider package's cache entry over a session whose execute answers `answer`, recording each request. */
  function packageEntryOf(
    answer: (request: ExecuteRequest) => ExecuteAnswer,
    ownWords: "scrubbed" | "code-only" = "scrubbed",
  ) {
    const requests: ExecuteRequest[] = [];
    const session: ConsoleSession = {
      calls: callsOf(true),
      readOnlyStatements: false,
      execute: async (request) => {
        requests.push(request);
        return answer(request);
      },
    };
    const env = envReader([], () => undefined);
    const entry = {
      opened: { form: "session", session, env },
      engine: { grants: { ownWords }, paging: null },
      running: 0,
      lastUsed: 0,
    } as unknown as CachedSession;
    return { entry, session, requests, target: entryConsoleTarget(entry, connection) };
  }
  const connection = { id: "p", name: "p", type: "acmerun", queryTimeout: 1234 } as unknown as EngineConnection;
  const COLUMNS: readonly Column[] = [{ name: "n", type: "int8" }, { name: "label" }];

  test("a provider's console target runs each statement on a bridged session of its own built with the run's page options, and answers the body the editor builds from the legacy result", async () => {
    const query = mock(async (_sql: string) => resultOf([{ n: 1 }, { n: 2 }, { n: 3 }]));
    const provider = Object.assign(providerOf(), { prepareQuery: mock(limited), query });
    const target = providerConsoleTarget(provider);
    const run = { statement: "SELECT n FROM t", options: { limit: 2, offset: 4 }, scrub, route: ROUTE };

    const form = target.statement(run);
    // A session of its own per statement, so one run's legacy result is never another's.
    expect(target.statement(run).session).not.toBe(form.session);
    expect(form.page).toEqual({ limit: 2, offset: 4 });
    // The bridge writes its own bound, so the statement sent is the run's own.
    expect(form.statement).toBe("SELECT n FROM t");
    expect(target.statement({ ...run, options: { unlimited: true } }).page).toEqual({ unlimited: true });
    // A statement Studio composed runs as any statement does: the bridge prepares it as its provider always has.
    const composed = target.statement({ ...run, composed: true });
    expect([composed.statement, composed.page]).toEqual([form.statement, form.page]);
    expect(form.cancelSent()).toBe(false);

    const record = await core.executeCall(
      form.session,
      { statement: "SELECT n FROM t", page: form.page },
      contextOf(),
      form.pumpLimits,
      hostPorts(ROUTE, form.cancelSent),
    );
    expect(record.kind).toBe("page");
    const { body, resultSetCount } = form.body(record as PageRecord);

    // The bridge adds the probe row in its prepare, and the body cuts it back off (#1440).
    expect(query.mock.calls.map((call) => call[0])).toEqual(["SELECT n FROM t LIMIT 3 OFFSET 4"]);
    expect(body.rows).toEqual([{ n: 1 }, { n: 2 }]);
    expect(body.pagination).toEqual({ limit: 2, offset: 4, hasMore: true, totalReturned: 2, wasLimited: true });
    expect(resultSetCount).toBe(1);
  });

  test("a package entry's console target runs each statement on its session, asking one row past the page, and answers its page under the record's grant of its own words", async () => {
    const said = `notice ${randomUUID()}`;
    const answer = (): ExecuteAnswer => ({
      results: [
        rowsSource(
          COLUMNS,
          [
            [BigInt(1), "a"],
            [BigInt(2), "b"],
            [BigInt(3), "c"],
          ],
          3,
        ),
      ],
      warnings: [{ message: said }],
      executionTimeMs: 7,
      pageApplied: true,
    });
    const scrubbed = packageEntryOf(answer);
    const form = scrubbed.target.statement({
      statement: "SELECT n, label FROM t",
      options: { limit: 2, offset: 4 },
      scrub,
      route: ROUTE,
    });
    expect(form.session).toBe(scrubbed.session);
    expect(form.page).toEqual({ limit: 3, offset: 4 });
    // An engine whose record states no paging is sent the statement as written.
    expect(form.statement).toBe("SELECT n, label FROM t");
    expect(form.cancelSent()).toBe(false);

    const record = await core.executeCall(
      form.session,
      { statement: "SELECT n, label FROM t", page: form.page },
      contextOf(),
      form.pumpLimits,
      hostPorts(ROUTE),
    );
    const limits = scrubbed.target.statement({
      statement: "SELECT n, label FROM t",
      options: { limit: 2 },
      scrub,
      route: ROUTE,
    });
    expect(limits.pumpLimits({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false })).toEqual({
      maxRows: 3,
      maxBytes: PAGE_MAX_BYTES,
      batchMaxBytes: BATCH_MAX_BYTES,
    });
    const { body } = form.body(record as PageRecord);
    expect(scrubbed.requests.map((request) => request.page)).toEqual([{ limit: 3, offset: 4 }]);
    expect(body).toEqual({
      rows: [
        { n: "1", label: "a" },
        { n: "2", label: "b" },
      ],
      fields: ["n", "label"],
      columnTypes: { n: "int8" },
      rowCount: 2,
      executionTime: 7,
      warnings: [{ message: said }],
      pagination: { limit: 2, offset: 4, hasMore: true, totalReturned: 2, wasLimited: true },
    });

    // A record that grants the package no words of its own answers Studio's sentence naming their count.
    const codeOnly = packageEntryOf(answer, "code-only");
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const own = codeOnly.target.statement({
        statement: "SELECT n, label FROM t",
        options: { limit: 2 },
        scrub,
        route: ROUTE,
      });
      const ownRecord = await core.executeCall(
        own.session,
        { statement: "SELECT n, label FROM t", page: own.page },
        contextOf(),
        own.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(own.body(ownRecord as PageRecord).body.warnings).toEqual([
        { message: "The provider package returned 1 warning; the server's log holds their words." },
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a provider's transaction script unit is the bridge's where the provider holds a transaction session, and its bridged console, which offers no transaction, where it does not", async () => {
    const [unit] = splitExecutionUnits("SELECT n FROM t", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const result = resultOf([{ n: 1 }]);
    const queryInTransaction = mock(async (_sql: string) => result);
    const transactional = Object.assign(providerOf(), {
      prepareQuery: mock(limited),
      beginTransaction: mock(async () => undefined),
      commitTransaction: mock(async () => undefined),
      rollbackTransaction: mock(async () => undefined),
      isInTransaction: mock(() => true),
      queryInTransaction,
    });

    const form = providerConsoleTarget(transactional).transactionScriptUnit({ unit, lastUnitOptions: { limit: 5 } });
    expect(form.session.calls.console.transaction).toBe("offered");
    const record = await core.executeCall(
      form.session,
      { statement: unit.sql, page: { limit: 5, offset: 0 }, transaction: true },
      contextOf(),
      form.pumpLimits,
      hostPorts(ROUTE),
    );
    expect(record.kind).toBe("page");
    // The legacy result by reference, the unit's text bounded by the provider's prepare and never probed.
    expect(form.answered(record as PageRecord)).toBe(result);
    expect(queryInTransaction.mock.calls.map((call) => call[0])).toEqual(["SELECT n FROM t LIMIT 5 OFFSET 0"]);
    (record as PageRecord).release();

    // A provider without a transaction session: its bridged console, which the host core refuses a unit before the call.
    const plain = Object.assign(providerOf(), { prepareQuery: mock(limited), query: mock(async () => result) });
    const bare = providerConsoleTarget(plain).transactionScriptUnit({ unit });
    expect(bare.session.calls.console.transaction).toBe("not-offered");
    const refused = await core.executeCall(
      bare.session,
      { statement: unit.sql, page: { unlimited: true }, transaction: true },
      contextOf(),
      bare.pumpLimits,
      hostPorts(ROUTE),
    );
    expect(refused).toMatchObject({ kind: "refused", called: false });
    expect(plain.query).not.toHaveBeenCalled();
  });

  test("a package entry's transaction script unit is its session, every row for a unit but the last and the request's limit for the last, its result the page's rows keyed by column name in a legacy provider's row form", async () => {
    const [unit] = splitExecutionUnits("SELECT n, label FROM t", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const { target, session, requests } = packageEntryOf(() => ({
      results: [
        rowsSource(
          COLUMNS,
          [
            [BigInt(1), "a"],
            [BigInt(2), "b"],
            [BigInt(3), "c"],
          ],
          9,
        ),
      ],
      warnings: [],
      executionTimeMs: 4,
      pageApplied: false,
      sessionState: "in-transaction",
    }));
    const empty: ExecuteAnswer = { results: [], warnings: [], executionTimeMs: 0, pageApplied: false };

    const middle = target.transactionScriptUnit({ unit });
    expect(middle.session).toBe(session);
    expect(middle.pumpLimits(empty).maxRows).toBe(Number.MAX_SAFE_INTEGER);
    expect(target.transactionScriptUnit({ unit, lastUnitOptions: { unlimited: true } }).pumpLimits(empty)).toEqual({
      maxRows: Number.MAX_SAFE_INTEGER,
      maxBytes: PAGE_MAX_BYTES,
      batchMaxBytes: BATCH_MAX_BYTES,
    });

    // Every row of a unit but the last: the page holds them all, and the row count is the package's own.
    const whole = await core.executeCall(
      session,
      { statement: unit.sql, page: { unlimited: true }, transaction: true },
      contextOf(),
      middle.pumpLimits,
      hostPorts(ROUTE),
    );
    expect(middle.answered(whole as PageRecord)).toEqual({
      rows: [
        { n: "1", label: "a" },
        { n: "2", label: "b" },
        { n: "3", label: "c" },
      ],
      fields: ["n", "label"],
      columnTypes: { n: "int8" },
      rowCount: 9,
      executionTime: 4,
    });
    (whole as PageRecord).release();

    // The last unit asks the request's page and no row past it: its row count is the rows answered.
    const last = target.transactionScriptUnit({ unit, lastUnitOptions: { limit: 2 } });
    const paged = await core.executeCall(
      session,
      { statement: unit.sql, page: { limit: 2, offset: 0 }, transaction: true },
      contextOf(),
      last.pumpLimits,
      hostPorts(ROUTE),
    );
    expect(last.answered(paged as PageRecord)).toMatchObject({ rowCount: 2, fields: ["n", "label"] });
    expect((last.answered(paged as PageRecord) as QueryResult).rows).toHaveLength(2);
    (paged as PageRecord).release();
    expect(requests.map((request) => request.page)).toEqual([{ unlimited: true }, { limit: 2, offset: 0 }]);
  });

  test("a package transaction script unit whose page the host cut by bytes is the unit's StudioByteBudgetRefusal, never a shorter result", () => {
    const value = randomUUID();
    const [unit] = splitExecutionUnits("SELECT n FROM t", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const { target } = packageEntryOf(() => {
      throw new Error("the form's answer reads the page record alone");
    });
    const form = target.transactionScriptUnit({ unit });
    form.pumpLimits({ results: [rowsSource(COLUMNS, [])], warnings: [], executionTimeMs: 0, pageApplied: false });
    const record = {
      kind: "page",
      page: { rows: [[BigInt(1), value]], bytes: PAGE_MAX_BYTES, end: "byte-limit" },
      resultCount: 1,
      pageApplied: false,
      executionTimeMs: 1,
      warnings: [],
      sessionState: "in-transaction",
      release: () => undefined,
    } as PageRecord;

    let caught: unknown;
    try {
      form.answered(record);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(StudioByteBudgetRefusal);
    expect((caught as Error).message).toBe(
      `The unit's result is more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, and a script's answer has no field to say where a page ends, so Studio answers none of its rows.`,
    );
    expect(errorOutcome(caught)).toBe("unknown");
    expect((caught as Error).message).not.toContain(value);
  });

  test("a sparse page's body rows lack the absent members and its fields name every column", async () => {
    const label = randomUUID();
    const columns: readonly Column[] = [{ name: "id" }, { name: "state" }, { name: "label" }];
    const rows = [
      ["a", undefined, label],
      ["b", null, undefined],
      ["c", "Fault", "x"],
    ];
    const { target } = packageEntryOf(() => ({
      results: [sparseRowsSource(columns, rows)],
      warnings: [],
      executionTimeMs: 2,
      pageApplied: true,
    }));
    const form = target.statement({ statement: "find", options: { limit: 2 }, scrub, route: ROUTE });
    const record = await core.executeCall(
      form.session,
      { statement: "find", page: form.page },
      contextOf(),
      form.pumpLimits,
      hostPorts(ROUTE),
    );
    if (record.kind !== "page") throw new Error(`the answer was not a page: ${JSON.stringify(record)}`);
    expect(record.sparseRows).toBe(true);

    // The editor's body: the probe row cut off as for any page, each absent member left out, a null kept.
    const { body } = form.body(record);
    expect(body.fields).toEqual(["id", "state", "label"]);
    expect(body.rows).toEqual([
      { id: "a", label },
      { id: "b", state: null },
    ]);
    expect(Object.hasOwn(body.rows[0] ?? {}, "state")).toBe(false);
    expect(body.pagination).toMatchObject({ limit: 2, hasMore: true, totalReturned: 2 });

    // The read-only page and a script unit read the same record the same way.
    const unitRecord = {
      kind: "page",
      page: { rows, bytes: 1, end: "done" },
      resultCount: 1,
      pageApplied: false,
      sparseRows: true,
      executionTimeMs: 1,
      warnings: [],
      release: () => undefined,
    } as PageRecord;
    const [unit] = splitExecutionUnits("find", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const unitForm = target.transactionScriptUnit({ unit });
    unitForm.pumpLimits({ results: [rowsSource(columns, [])], warnings: [], executionTimeMs: 0, pageApplied: false });
    for (const result of [unitForm.answered(unitRecord) as QueryResult, readOnlyPageResult(unitRecord, columns)]) {
      expect(result.fields).toEqual(["id", "state", "label"]);
      expect(result.rows).toEqual([
        { id: "a", label },
        { id: "b", state: null },
        { id: "c", state: "Fault", label: "x" },
      ]);
    }
  });

  test("a package entry's script unit and read-only page answer each cell as a legacy provider's row holds it", () => {
    const [unit] = splitExecutionUnits("SELECT * FROM t", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const { target } = packageEntryOf(() => {
      throw new Error("the form's answer reads the page record alone");
    });
    const form = target.transactionScriptUnit({ unit });
    form.pumpLimits({
      results: [rowsSource(TAGGED_COLUMNS, [])],
      warnings: [],
      executionTimeMs: 0,
      pageApplied: false,
    });
    const record = {
      kind: "page",
      page: { rows: [taggedRow()], bytes: 1, end: "done" },
      resultCount: 1,
      rowCount: 1,
      pageApplied: false,
      executionTimeMs: 1,
      warnings: [],
      release: () => undefined,
    } as PageRecord;
    const legacyText = JSON.stringify(rowsWithNonFiniteWords([legacyRow()]));

    for (const result of [form.answered(record) as QueryResult, readOnlyPageResult(record, TAGGED_COLUMNS)]) {
      const [row] = result.rows;
      // In process: a Buffer, the number, the digits and the Date, as a legacy provider's row holds them.
      expect(Buffer.isBuffer(row?.blob)).toBe(true);
      expect(row?.nan).toBeNaN();
      expect(row?.big).toBe("9223372036854775807");
      expect(row?.at).toBeInstanceOf(Date);
      expect(row?.doc).toEqual({ $: "bytes", v: "3q2+7w==" });
      // Through the JSON boundary a legacy result's rows pass, the legacy text.
      expect(JSON.stringify(rowsWithNonFiniteWords(result.rows))).toBe(legacyText);
    }
  });

  test("a package entry's script unit, transaction unit, sample read and composed read answer its vector columns", () => {
    const [unit] = splitExecutionUnits("SELECT * FROM t", resolveSqlGrammar("postgres"));
    if (unit === undefined) throw new Error("the splitter answered no unit");
    const { target } = packageEntryOf(() => {
      throw new Error("the form's answer reads the page record alone");
    });
    const run = { statement: "SELECT * FROM t", scrub, route: ROUTE };
    const record = {
      kind: "page",
      page: { rows: [vectorResultRow()], bytes: 1, end: "done" },
      resultCount: 1,
      rowCount: 1,
      pageApplied: false,
      executionTimeMs: 1,
      warnings: [],
      release: () => undefined,
    } as PageRecord;
    for (const form of [
      target.scriptUnit({ unit, scrub, route: ROUTE }),
      target.transactionScriptUnit({ unit }),
      target.sampleRead(run, 5),
      target.composedRead(run),
    ]) {
      form.pumpLimits({
        results: [rowsSource(VECTOR_RESULT_COLUMNS, [])],
        warnings: [],
        executionTimeMs: 0,
        pageApplied: false,
      });
      expect((form.answered(record) as QueryResult).vectorColumns).toEqual({ ...VECTOR_RESULT_VECTOR_COLUMNS });
    }
  });

  test("a console target answers the plan its session supports, a provider's read from its capabilities when asked and a provider package's composed from its record", () => {
    const provider = providerOf();
    const capabilities = mockOf(provider.getCapabilities);
    capabilities.mockImplementation(() => ({ supportsExplain: true, explainFormat: "postgres-json" }));
    const target = providerConsoleTarget(provider);
    const built = capabilities.mock.calls.length;
    const support = target.explainSupport();
    expect(capabilities.mock.calls.length).toBe(built + 1);
    expect([support.supportsExplain, support.explainFormat]).toEqual([true, "postgres-json"]);

    const untouched = {
      calls: callsOf(false),
      readOnlyStatements: false,
      execute: () => {
        throw new Error("a plan read called the session");
      },
    };
    const entryOf = (engine: EngineRecord) =>
      ({
        opened: { form: "session", session: untouched, env: envReader([], () => undefined) },
        engine,
        running: 0,
        lastUsed: 0,
      }) as unknown as CachedSession;
    const unplanned = entryOf(plantedSqlEngine().record);
    expect(entryConsoleTarget(unplanned, connection).explainSupport()).toEqual({ supportsExplain: false });
    expect(unplanned.running).toBe(0);
    const planned = entryOf(plantedSqlEngine({ edit: withPlan() }).record);
    expect(entryConsoleTarget(planned, connection).explainSupport()).toEqual({
      supportsExplain: true,
      explainFormat: ownLanguagePlanFormat(),
    });
    expect(planned.running).toBe(0);
  });

  describe("the console target's script forms", () => {
    test("a provider's console target runs each unit of a script on the bridge's script unit session, its last unit bounded under the provider's type with the request's page options", async () => {
      const [unit] = splitExecutionUnits("SELECT n FROM t", resolveSqlGrammar("postgres"));
      if (unit === undefined) throw new Error("the splitter answered no unit");
      const result = resultOf([{ n: 1 }]);
      const query = mock(async (_sql: string) => result);
      const prepareQuery = mock(limited);
      const provider = Object.assign(providerOf(), { prepareQuery, query });
      const target = providerConsoleTarget(provider);

      // A unit but the last: a session of its own per unit, sent as written, the legacy result by reference.
      const middle = target.scriptUnit({ unit, scrub, route: ROUTE });
      expect(target.scriptUnit({ unit, scrub, route: ROUTE }).session).not.toBe(middle.session);
      expect(middle.session).not.toBe(target.session);
      expect(middle.session.calls.console.execute.honours).toEqual(["offset"]);
      expect(middle.cancelSent()).toBe(false);
      const whole = await core.executeCall(
        middle.session,
        { statement: unit.sql, page: { unlimited: true } },
        contextOf(),
        middle.pumpLimits,
        hostPorts(ROUTE, middle.cancelSent),
      );
      expect(whole.kind).toBe("page");
      expect(middle.answered(whole as PageRecord)).toBe(result);
      (whole as PageRecord).release();
      expect(prepareQuery).not.toHaveBeenCalled();

      // The last unit: its read bounded by the provider's prepare with the request's page options, never probed.
      const last = target.scriptUnit({ unit, lastUnitOptions: { limit: 5 }, scrub, route: ROUTE });
      const paged = await core.executeCall(
        last.session,
        { statement: unit.sql, page: { limit: 5, offset: 0 } },
        contextOf(),
        last.pumpLimits,
        hostPorts(ROUTE, last.cancelSent),
      );
      expect(last.answered(paged as PageRecord)).toBe(result);
      (paged as PageRecord).release();
      expect(prepareQuery.mock.calls).toEqual([["SELECT n FROM t", { limit: 5 }]]);
      expect(query.mock.calls.map((call) => call[0])).toEqual(["SELECT n FROM t", "SELECT n FROM t LIMIT 5 OFFSET 0"]);
    });

    test("a package entry's console target runs each unit of a script on its session, every row for a unit but the last and the request's limit for the last, its warnings answered by the record's grant of its own words", async () => {
      const [unit] = splitExecutionUnits("SELECT n, label FROM t", resolveSqlGrammar("postgres"));
      if (unit === undefined) throw new Error("the splitter answered no unit");
      const said = `notice ${randomUUID()}`;
      let warned = true;
      const answer = (): ExecuteAnswer => ({
        results: [
          rowsSource(
            COLUMNS,
            [
              [BigInt(1), "a"],
              [BigInt(2), "b"],
            ],
            2,
          ),
        ],
        warnings: warned ? [{ message: said }] : [],
        executionTimeMs: 5,
        pageApplied: false,
      });
      const empty: ExecuteAnswer = { results: [], warnings: [], executionTimeMs: 0, pageApplied: false };
      const scrubbed = packageEntryOf(answer);

      // A unit but the last: the session itself, every row, and its warnings scrubbed where the record grants words.
      const middle = scrubbed.target.scriptUnit({ unit, scrub, route: ROUTE });
      expect(middle.session).toBe(scrubbed.session);
      expect(middle.cancelSent()).toBe(false);
      expect(middle.pumpLimits(empty)).toEqual({
        maxRows: Number.MAX_SAFE_INTEGER,
        maxBytes: PAGE_MAX_BYTES,
        batchMaxBytes: BATCH_MAX_BYTES,
      });
      const whole = await core.executeCall(
        middle.session,
        { statement: unit.sql, page: { unlimited: true } },
        contextOf(),
        middle.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(middle.answered(whole as PageRecord)).toEqual({
        rows: [
          { n: "1", label: "a" },
          { n: "2", label: "b" },
        ],
        fields: ["n", "label"],
        columnTypes: { n: "int8" },
        rowCount: 2,
        executionTime: 5,
        warnings: [{ message: said }],
      });
      (whole as PageRecord).release();

      // The last unit asks the request's limit and no row past it.
      const last = scrubbed.target.scriptUnit({ unit, lastUnitOptions: { limit: 1 }, scrub, route: ROUTE });
      expect(last.pumpLimits(empty).maxRows).toBe(1);
      const paged = await core.executeCall(
        last.session,
        { statement: unit.sql, page: { limit: 1, offset: 0 } },
        contextOf(),
        last.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(last.answered(paged as PageRecord)).toMatchObject({ rowCount: 1, rows: [{ label: "a" }] });
      (paged as PageRecord).release();
      expect(scrubbed.requests.map((request) => request.page)).toEqual([{ unlimited: true }, { limit: 1, offset: 0 }]);

      // A record that grants the package no words of its own answers Studio's sentence naming their count, logged.
      const codeOnly = packageEntryOf(answer, "code-only");
      const logged: unknown[][] = [];
      const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
      try {
        const own = codeOnly.target.scriptUnit({ unit, scrub, route: ROUTE });
        const ownRecord = await core.executeCall(
          own.session,
          { statement: unit.sql, page: { unlimited: true } },
          contextOf(),
          own.pumpLimits,
          hostPorts(ROUTE),
        );
        expect(own.answered(ownRecord as PageRecord).warnings).toEqual([
          { message: "The provider package returned 1 warning; the server's log holds their words." },
        ]);
        (ownRecord as PageRecord).release();
      } finally {
        warn.mockRestore();
      }
      expect(logged).toHaveLength(1);
      expect(JSON.stringify(logged[0]?.[1])).toContain(ROUTE);

      // A unit that reported no warning answers none, never an empty list.
      warned = false;
      const quiet = scrubbed.target.scriptUnit({ unit, scrub, route: ROUTE });
      const quietRecord = await core.executeCall(
        quiet.session,
        { statement: unit.sql, page: { unlimited: true } },
        contextOf(),
        quiet.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(Object.hasOwn(quiet.answered(quietRecord as PageRecord), "warnings")).toBe(false);
      (quietRecord as PageRecord).release();
    });
  });

  describe("the reads built for the data profile and a composed statement", () => {
    test("the profile's sample and a composed read are each one bridged session of the provider, the sample built with its page of rows and the composed one sending the statement alone", async () => {
      const result = resultOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
      const query = mock(async (..._args: unknown[]) => result);
      const prepareQuery = mock(limited);
      const provider = Object.assign(providerOf(), { prepareQuery, query });

      // The sample: a bridged console session of its own, bounded by the provider's prepare with the page of rows.
      const sample = providerSampleRead(provider, 2);
      expect(providerSampleRead(provider, 2).session).not.toBe(sample.session);
      const sampled = await core.executeCall(
        sample.session,
        { statement: "SELECT n FROM t", page: { limit: 2, offset: 0 } },
        contextOf(),
        sample.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(sampled.kind).toBe("page");
      expect(sample.answered()).toBe(result);
      (sampled as PageRecord).release();
      // The bridge adds the probe row past the page in its prepare (#1440).
      expect(prepareQuery.mock.calls.map((call) => call[1])).toEqual([{ limit: 2 }, { limit: 3, unlimited: false }]);
      expect(query.mock.calls.map((call) => call[0])).toEqual(["SELECT n FROM t LIMIT 3 OFFSET 0"]);

      // The composed read: execute alone, honouring no field, the statement sent alone to the plain query.
      query.mockClear();
      const composed = providerComposedRead(provider);
      expect(providerComposedRead(provider).session).not.toBe(composed.session);
      expect(composed.session.calls.console.execute.honours).toEqual([]);
      const read = await core.executeCall(
        composed.session,
        { statement: "SELECT count(*) FROM t", page: { unlimited: true } },
        contextOf(),
        composed.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(composed.answered()).toBe(result);
      (read as PageRecord).release();
      expect(query.mock.calls).toEqual([["SELECT count(*) FROM t"]]);
      expect(prepareQuery).toHaveBeenCalledTimes(2);
    });

    test("a provider's console target states the data profile's composed read as its bridge's composed statement session and its sample as a bridged console session asked its page, each answering the provider's result by reference", async () => {
      const result = resultOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
      const query = mock(async (..._args: unknown[]) => result);
      const prepareQuery = mock(limited);
      const provider = Object.assign(providerOf(), { prepareQuery, query });
      const target = providerConsoleTarget(provider);
      const run = { statement: "SELECT count(*) FROM t", scrub, route: ROUTE };

      // The composed read: the bridge's composed statement session, a session of its own per read, which honours no
      // field and sends the provider's plain query the statement alone.
      const composed = target.composedRead(run);
      expect(target.composedRead(run).session).not.toBe(composed.session);
      expect(composed.session.calls.console.execute.honours).toEqual([]);
      expect([composed.statement, composed.page]).toEqual([run.statement, { unlimited: true }]);
      const read = await core.executeCall(
        composed.session,
        { statement: composed.statement, page: composed.page },
        contextOf(),
        composed.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(read.kind).toBe("page");
      expect(composed.answered(read as PageRecord)).toBe(result);
      (read as PageRecord).release();
      expect(query.mock.calls).toEqual([["SELECT count(*) FROM t"]]);
      expect(prepareQuery).not.toHaveBeenCalled();

      // The sample: a bridged console session of its own, asked its page, the provider's prepare writing its bound one
      // row past it (#1440).
      query.mockClear();
      const sampleRun = { ...run, statement: "SELECT n FROM t" };
      const sample = target.sampleRead(sampleRun, 2);
      expect(target.sampleRead(sampleRun, 2).session).not.toBe(sample.session);
      expect([sample.statement, sample.page]).toEqual(["SELECT n FROM t", { limit: 2, offset: 0 }]);
      const sampled = await core.executeCall(
        sample.session,
        { statement: sample.statement, page: sample.page },
        contextOf(),
        sample.pumpLimits,
        hostPorts(ROUTE),
      );
      expect(sampled.kind).toBe("page");
      expect(sample.answered(sampled as PageRecord)).toBe(result);
      (sampled as PageRecord).release();
      expect(prepareQuery.mock.calls.map((call) => call[1])).toEqual([{ limit: 2 }, { limit: 3, unlimited: false }]);
      expect(query.mock.calls.map((call) => call[0])).toEqual(["SELECT n FROM t LIMIT 3 OFFSET 0"]);
    });

    /** A planted package engine's cache entry over a fake session whose execute records each request. */
    function plantedEntryOf(record: EngineRecord, answer: (request: ExecuteRequest) => ExecuteAnswer) {
      const requests: ExecuteRequest[] = [];
      const session: ConsoleSession = {
        calls: callsOf(false),
        readOnlyStatements: false,
        execute: async (request) => {
          requests.push(request);
          return answer(request);
        },
      };
      const entry = {
        opened: { form: "session", session, env: envReader([], () => undefined) },
        engine: record,
        running: 0,
        lastUsed: 0,
      } as unknown as CachedSession;
      return { entry, session, requests, target: entryConsoleTarget(entry, connection) };
    }

    test("a provider package's console target states the data profile's composed read as the composed statement form and its sample as its statement asked a page, each answering the page's result and refusing a page the host cut by bytes", async () => {
      const HOST_PAGED = plantedSqlEngine({ edit: withHostPaging() }).record;
      const UNPAGED = plantedSqlEngine().record;
      if (HOST_PAGED.paging === null) throw new Error("the planted engine states no paging");
      expect(UNPAGED.paging).toBeNull();
      const count = "SELECT COUNT(*) AS total FROM t";
      const COUNTED: readonly Column[] = [{ name: "total", type: "int8" }];
      // The page writer would bound the count were it a caller's statement; the composed read sends it as composed.
      expect(prepareHostPage(HOST_PAGED.paging, count, { limit: 5 }).wasLimited).toBe(true);

      for (const record of [HOST_PAGED, UNPAGED]) {
        const planted = plantedEntryOf(record, () => ({
          results: [rowsSource(COUNTED, [[BigInt(42)]])],
          warnings: [],
          executionTimeMs: 4,
          pageApplied: false,
        }));
        const composed = planted.target.composedRead({ statement: count, scrub, route: ROUTE });
        expect(composed.session).toBe(planted.session);
        expect([composed.statement, composed.page]).toEqual([count, { unlimited: true }]);
        // oxlint-disable-next-line no-await-in-loop -- each engine's read is answered before the next one runs.
        const read = await core.executeCall(
          composed.session,
          { statement: composed.statement, page: composed.page },
          contextOf(),
          composed.pumpLimits,
          hostPorts(ROUTE),
        );
        const limits = planted.target.composedRead({ statement: count, scrub, route: ROUTE });
        expect(limits.pumpLimits({ results: [], warnings: [], executionTimeMs: 0, pageApplied: false })).toEqual({
          maxRows: Number.MAX_SAFE_INTEGER,
          maxBytes: PAGE_MAX_BYTES,
          batchMaxBytes: BATCH_MAX_BYTES,
        });
        // The legacy row form: a bigint count as its digits.
        expect(composed.answered(read as PageRecord)).toEqual({
          rows: [{ total: "42" }],
          fields: ["total"],
          columnTypes: { total: "int8" },
          rowCount: 1,
          executionTime: 4,
        });
        (read as PageRecord).release();
        expect(planted.requests).toEqual([{ statement: count, page: { unlimited: true } }]);
      }

      // The sample: the bound Studio wrote for one row past the page, sent as every row, where the record states
      // paging; the statement as written asked the page one row past it where it states none.
      const sampleText = "SELECT n FROM t";
      const sixRows = (): ExecuteAnswer => ({
        results: [
          rowsSource(
            COLUMNS,
            Array.from({ length: 6 }, (_, n) => [BigInt(n), `r${n}`]),
          ),
        ],
        warnings: [],
        executionTimeMs: 2,
        pageApplied: false,
      });
      const written = plantedEntryOf(HOST_PAGED, sixRows);
      const hostSample = written.target.sampleRead({ statement: sampleText, scrub, route: ROUTE }, 5);
      expect([hostSample.statement, hostSample.page]).toEqual([
        prepareHostPage(HOST_PAGED.paging, sampleText, { limit: 6, unlimited: false }).query,
        { unlimited: true },
      ]);
      expect(hostSample.statement).not.toBe(sampleText);
      const sessionPaged = plantedEntryOf(UNPAGED, sixRows);
      const sessionSample = sessionPaged.target.sampleRead({ statement: sampleText, scrub, route: ROUTE }, 5);
      expect([sessionSample.statement, sessionSample.page]).toEqual([sampleText, { limit: 6, offset: 0 }]);
      const sampled = await core.executeCall(
        sessionSample.session,
        { statement: sessionSample.statement, page: sessionSample.page },
        contextOf(),
        sessionSample.pumpLimits,
        hostPorts(ROUTE),
      );
      const rows = sessionSample.answered(sampled as PageRecord).rows;
      (sampled as PageRecord).release();
      expect(rows).toHaveLength(6);
      expect(rows[0]).toEqual({ n: "0", label: "r0" });

      // A page the host cut by bytes is refused in the profile's own sentence, never answered short.
      const value = randomUUID();
      const cutRecord = {
        kind: "page",
        page: { rows: [[BigInt(1), value]], bytes: PAGE_MAX_BYTES, end: "byte-limit" },
        resultCount: 1,
        pageApplied: false,
        executionTimeMs: 1,
        warnings: [],
        sessionState: "idle",
        release: () => undefined,
      } as unknown as PageRecord;
      for (const form of [
        plantedEntryOf(UNPAGED, sixRows).target.composedRead({ statement: count, scrub, route: ROUTE }),
        plantedEntryOf(HOST_PAGED, sixRows).target.sampleRead({ statement: sampleText, scrub, route: ROUTE }, 5),
      ]) {
        form.pumpLimits({ results: [rowsSource(COLUMNS, [])], warnings: [], executionTimeMs: 0, pageApplied: false });
        let caught: unknown;
        try {
          form.answered(cutRecord);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(StudioByteBudgetRefusal);
        expect((caught as Error).message).toBe(
          `The data profile's read answered more than the ${PAGE_MAX_BYTES} bytes one page of a result may hold, so Studio answers no figure from it.`,
        );
        expect(errorOutcome(caught)).toBe("unknown");
        expect((caught as Error).message).not.toContain(value);
      }
    });

    test("a console target answers its capabilities when asked: a provider's own, and a provider package's as its record composes them", () => {
      const provider = providerOf();
      const own = { queryLanguage: "sql", marker: randomUUID() };
      const capabilities = mockOf(provider.getCapabilities);
      capabilities.mockImplementation(() => own);
      const target = providerConsoleTarget(provider);
      const built = capabilities.mock.calls.length;
      expect(target.capabilities()).toBe(own as never);
      expect(capabilities.mock.calls.length).toBe(built + 1);

      for (const record of [plantedSqlEngine().record, plantedSqlEngine({ edit: withPlan() }).record]) {
        const untouched = plantedEntryOf(record, () => {
          throw new Error("a capabilities read called the session");
        });
        expect(untouched.target.capabilities()).toStrictEqual(
          recordCapabilities(record, declaredSessionModel(record), servedPackage(record).session),
        );
        expect(untouched.requests).toEqual([]);
        expect(untouched.entry.running).toBe(0);
      }
    });
  });
});

describe("the object target a route records what a session raised on", () => {
  test("recordingRaised keeps the session's edit and records what it raised as the edit's call", async () => {
    const calls: Calls = {
      console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
      objects: { tree: "not-offered", source: "offered", edit: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    };
    const failures = {
      plan: new Error(randomUUID()),
      current: new Error(randomUUID()),
      apply: new Error(randomUUID()),
    };
    const answer = { current: { text: "", language: "sql" } } as const;
    let calledOnSession = false;
    const session: ObjectsSession = {
      calls,
      edit(request) {
        calledOnSession = this === session;
        if (request.partId === "fails") return Promise.reject(failures[request.action]);
        return Promise.resolve(answer);
      },
    };
    const target: SessionTarget<ObjectsSession> = {
      session,
      env: envReader([], () => undefined),
      timeout: () => DEFAULT_QUERY_TIMEOUT,
      started: () => {},
      ended: () => {},
    };
    const raised = new Map<unknown, ObjectRead>();
    const recorded = recordingRaised(target, raised);
    const ctx = { deadline: Date.now() + 60_000, signal: new AbortController().signal, env: target.env };
    const address = { path: ["a"], kind: "routine" } as const;

    expect(Object.hasOwn(recorded.session, "edit")).toBe(true);
    expect(await recorded.session.edit?.({ action: "current", ...address, partId: "body" }, ctx)).toBe(answer);
    expect(calledOnSession).toBe(true);
    const requests = {
      plan: { action: "plan", ...address, partId: "fails", text: "t" },
      current: { action: "current", ...address, partId: "fails" },
      apply: {
        action: "apply",
        ...address,
        partId: "fails",
        strategy: "replace-in-place-statement",
        unit: {
          medium: "statement",
          steps: [{ text: "", language: "sql", segments: [{ from: "provider", text: "" }] }],
        },
        session: [],
        revision: { check: "unavailable", reason: "none" },
        consequences: [],
      },
    } as const;
    await expect(recorded.session.edit?.(requests.plan, ctx)).rejects.toBe(failures.plan);
    await expect(recorded.session.edit?.(requests.current, ctx)).rejects.toBe(failures.current);
    await expect(recorded.session.edit?.(requests.apply, ctx)).rejects.toBe(failures.apply);
    expect([...raised.entries()]).toEqual([
      [failures.plan, "object edit plan"],
      [failures.current, "object edit current read"],
      [failures.apply, "object edit apply"],
    ]);
    // A session that offers no edit keeps none.
    const withoutEdit: ObjectsSession = { calls };
    expect(Object.hasOwn(recordingRaised({ ...target, session: withoutEdit }, raised).session, "edit")).toBe(false);
  });
});
