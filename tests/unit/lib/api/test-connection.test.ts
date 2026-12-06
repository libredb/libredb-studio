import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { type CallContext, envReader, type SocketEgress } from "@libredb/provider-sdk/calls";
import type { Calls } from "@libredb/provider-sdk/manifest";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { ConnectionError, DatabaseConfigError } from "@/lib/db/errors";
import { withheldErrorMessage } from "@/lib/db/operations/provider-text";
import type { DatabaseProvider, EditorExecutionContext } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import type { DatabaseConnection, QueryWarning } from "@/lib/types";
import { createMockProvider } from "../../../helpers/mock-provider";
import { serverOnlyReach, valueImportClosure } from "../../../helpers/value-import-closure";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { HealthSession } from "@/lib/provider-host/core/monitoring";
import type { ContractSession } from "@/lib/provider-host/core/contract-session";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import { forgetHostCore, HostCoreBootOrderError, hostCore, installHostCore } from "@/lib/provider-host/instance";

/** Every step the core takes, in the order it took them, across the tunnel, the factory and the provider. */
let steps: string[] = [];
/**
 * The connection, options, execution context and statement timeout of each one-shot open (`openEngineOnce`), one entry
 * per call.
 */
let created: unknown[][] = [];
/** The provider each one-shot open answers, built and not connected, as a legacy record's open answers it. */
let built: DatabaseProvider;
/** The open single-writer handle `findOpenSingleWriterProvider` answers, or null. */
let borrowed: DatabaseProvider | null = null;
/** Whether a handle of any posture holds the file. */
let fileOpen = false;
/** What the one-shot open waits for before it answers; settled unless a case holds the build. */
let building: Promise<void> = Promise.resolve();

const findOpenSingleWriterProvider = mock((connection: unknown, allowExternalFileAccess: boolean) => {
  void connection;
  void allowExternalFileAccess;
  return borrowed;
});
const getOrCreateProvider = mock(async () => built);

mock.module("@/lib/db/factory", () => ({
  withEngineOneShotTunnel: async (
    connection: DatabaseConnection,
    _engine: unknown,
    _scrub: unknown,
    run: (effective: DatabaseConnection) => Promise<unknown>,
  ) => {
    steps.push("tunnel open");
    try {
      return await run({ ...connection, host: "127.0.0.1", port: 40001 });
    } finally {
      steps.push("tunnel close");
    }
  },
  findOpenSingleWriterProvider,
  isSingleWriterFileOpen: () => fileOpen,
  getOrCreateProvider,
  // Test Connection opens every engine through it, and every engine is a provider package's since LibreDB, the last
  // legacy engine, moved into its provider package (#3182): the open answers a package's session over `built`.
  openEngineOnce: async (
    connection: unknown,
    _engine: unknown,
    execution: unknown,
    _within: unknown,
    options: unknown,
    statementTimeoutMs?: unknown,
  ) => {
    created.push([connection, options, execution, statementTimeoutMs]);
    steps.push("create");
    await building;
    return { form: "session", ...sessionOver(built) };
  },
}));

/** A session's calls offering nothing but what every session answers: its health read, and no Test Connection check. */
const SESSION_CALLS: Calls = {
  console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
  objects: { tree: "not-offered", source: "not-offered" },
  maintenance: { run: "not-offered", preview: "not-offered" },
  monitoring: { panel: "not-offered", poolStats: "not-offered" },
  testConnection: { check: "not-offered" },
};

/**
 * A package's opened session over `provider`, a recording double: its health read is the double's `getHealth`, its
 * close the double's `disconnect`, so each pushes its step as the double's member does.
 */
function sessionOver(provider: DatabaseProvider): OpenedPackageSession {
  const session = {
    calls: SESSION_CALLS,
    health: () => provider.getHealth(),
    close: () => provider.disconnect(),
  } as unknown as ContractSession;
  const socketEgress = { resolve: () => Promise.reject(new Error("no dial")) } as unknown as SocketEgress;
  return { session, env: envReader([], () => undefined), socketEgress };
}

const core = await import("@/lib/api/test-connection");

/** The core's test of `tested`, handed the server catalog's record of its type as both callers hand it. */
function testConnection(tested: DatabaseConnection, context: EditorExecutionContext, label: string, now?: number) {
  return core.testConnection(tested, servedEngineRecord(tested.type), context, label, { logged: false }, now);
}

// The health read goes through the process's host core (src/lib/provider-host/instance.ts), so this file composes its
// own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// PostgreSQL's record, a networked engine's that offers a tunnel, and the embedded store's, which grants a
// single-writer file, are their committed packages' (LibreDB, the last legacy engine, moved into its package with
// #3182).
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres", "provider-libredb")));
afterAll(forgetServerCatalog);

/** A health answer of the SDK's `HealthInfo`, which the host core reads before the test does. */
const HEALTH = { databaseSize: "0 B", cacheHitRatio: "0", slowQueries: [], activeSessions: [] };

interface RecordingSteps {
  connect?: () => Promise<void>;
  getHealth?: () => Promise<unknown>;
  disconnect?: () => Promise<void>;
  connectWarnings?: () => QueryWarning[];
  testConnectionWarnings?: () => Promise<unknown>;
}

/** A provider whose every step pushes its own name onto `steps` before it does what `over` says. */
function recording(over: RecordingSteps = {}): DatabaseProvider {
  const step =
    <T>(name: string, run: () => Promise<T> | T) =>
    () => {
      steps.push(name);
      return run();
    };
  const provider = Object.assign(createMockProvider(), {
    connect: mock(step("connect", over.connect ?? (async () => {}))),
    getHealth: mock(step("getHealth", over.getHealth ?? (async () => HEALTH))),
    disconnect: mock(step("disconnect", over.disconnect ?? (async () => {}))),
  });
  if (over.connectWarnings) Object.assign(provider, { connectWarnings: step("connectWarnings", over.connectWarnings) });
  if (over.testConnectionWarnings) {
    Object.assign(provider, { testConnectionWarnings: step("testConnectionWarnings", over.testConnectionWarnings) });
  }
  return provider;
}

const connection: DatabaseConnection = {
  id: "c1",
  name: "c1",
  type: "postgres",
  host: "db",
  port: 5432,
  database: "app",
} as DatabaseConnection;
const execution = { allowExternalFileAccess: true } as EditorExecutionContext;
const route = "test-route";
const tunnelled = { ...connection, host: "127.0.0.1", port: 40001 };
/** A connection of an engine whose record grants a single-writer file (`grants.singleWriterFile`). */
const singleWriter = { ...connection, type: "libredb", database: "/data/held.libredb" } as DatabaseConnection;
const callsOf = (fn: unknown) => (fn as ReturnType<typeof mock>).mock.calls;

beforeEach(() => {
  steps = [];
  created = [];
  borrowed = null;
  fileOpen = false;
  building = Promise.resolve();
  findOpenSingleWriterProvider.mockClear();
  getOrCreateProvider.mockClear();
});

describe("testConnection", () => {
  let errorLog: ReturnType<typeof spyOn> | undefined;
  afterEach(() => {
    errorLog?.mockRestore();
    errorLog = undefined;
  });

  test("runs the row's steps in order through the tunnel, and caches nothing", async () => {
    // The steps held a legacy provider's connect and its own cautions before LibreDB, the last legacy engine, moved
    // into its provider package (#3182); a package's session is connected by its open, and its cautions are its open's
    // and its check's (test-connection-check.test.ts).
    built = recording();
    const answer = await testConnection(connection, execution, route);
    expect(steps).toEqual(["tunnel open", "create", "getHealth", "disconnect", "tunnel close"]);
    expect(created).toEqual([[tunnelled, {}, execution, 10000]]);
    expect(answer).toEqual({ success: true, message: "Connection successful", latency: expect.any(Number) });
    expect(getOrCreateProvider).not.toHaveBeenCalled();
  });

  test("answers no warnings key when there are no cautions", async () => {
    built = recording();
    const answer = await testConnection(connection, execution, route);
    expect(answer).toEqual({ success: true, message: "Connection successful", latency: expect.any(Number) });
    expect("warnings" in answer).toBe(false);
  });

  test("a failed health read after a connect is a degraded success carrying the server's sentence", async () => {
    built = recording({
      getHealth: async () => {
        throw new Error("Keyspace system_views does not exist");
      },
    });
    const answer = await testConnection(connection, execution, route);
    expect(answer).toEqual({
      success: true,
      degraded: true,
      message: "Connected, but this server answered no health data: Keyspace system_views does not exist",
    });
    expect(callsOf(built.disconnect)).toHaveLength(1);
    expect(steps.slice(-2)).toEqual(["disconnect", "tunnel close"]);
  });

  test("a health rejection that is not an Error is written as a string", async () => {
    built = recording({
      getHealth: () => Promise.reject("plain"),
    });
    const answer = await testConnection(connection, execution, route);
    expect(answer.message).toEndWith(": plain");
  });

  // The case "checks that reject are logged under the caller's route and answered as one caution" read Test
  // Connection's legacy arm (a legacy provider's connect, its own cautions and checks, its disconnect, or a borrowed
  // legacy handle), which no engine reaches since LibreDB, the last legacy engine, moved into its provider package
  // (#3182); it goes with the legacy machinery in M18a (backlog PP398). A package's cautions and its check are held
  // by test-connection-check.test.ts.

  describe("provider text that holds the connection's credential", () => {
    const password = crypto.randomUUID();
    const holding = { ...connection, password } as DatabaseConnection;

    test("a health failure that holds the connection's credential answers a degraded success with the withheld sentence", async () => {
      built = recording({
        getHealth: async () => {
          throw new ConnectionError(`health read as ${password} failed`, "libredb");
        },
      });
      const answer = await testConnection(holding, execution, route);
      expect(answer).toEqual({
        success: true,
        degraded: true,
        message: `Connected, but this server answered no health data: ${withheldErrorMessage("ConnectionError")}`,
      });
      expect(answer.message).not.toContain(password);
    });

    // The case "cautions that hold the credential are withheld" read Test Connection's legacy arm (a legacy
    // provider's connect, its own cautions and checks, its disconnect, or a borrowed legacy handle), which no engine
    // reaches since LibreDB, the last legacy engine, moved into its provider package (#3182); it goes with the legacy
    // machinery in M18a (backlog PP398). A package's cautions and its check are held by
    // test-connection-check.test.ts.

    // The case "a rejected check that holds the credential is logged withheld" read Test Connection's legacy arm (a
    // legacy provider's connect, its own cautions and checks, its disconnect, or a borrowed legacy handle), which no
    // engine reaches since LibreDB, the last legacy engine, moved into its provider package (#3182); it goes with the
    // legacy machinery in M18a (backlog PP398). A package's cautions and its check are held by
    // test-connection-check.test.ts.
  });

  // The case "checks that resolve something other than an array get the same caution" read Test Connection's legacy
  // arm (a legacy provider's connect, its own cautions and checks, its disconnect, or a borrowed legacy handle),
  // which no engine reaches since LibreDB, the last legacy engine, moved into its provider package (#3182); it goes
  // with the legacy machinery in M18a (backlog PP398). A package's cautions and its check are held by
  // test-connection-check.test.ts.

  // The case "a connect deadline rejects with a ConnectionError naming the wait, after the provider is closed" read
  // Test Connection's legacy arm (a legacy provider's connect, its own cautions and checks, its disconnect, or a
  // borrowed legacy handle), which no engine reaches since LibreDB, the last legacy engine, moved into its provider
  // package (#3182); it goes with the legacy machinery in M18a (backlog PP398). A package's cautions and its check
  // are held by test-connection-check.test.ts.

  // The case "a failed disconnect after a failed connect is swallowed, so the connect's error is the answer" read
  // Test Connection's legacy arm (a legacy provider's connect, its own cautions and checks, its disconnect, or a
  // borrowed legacy handle), which no engine reaches since LibreDB, the last legacy engine, moved into its provider
  // package (#3182); it goes with the legacy machinery in M18a (backlog PP398). A package's cautions and its check
  // are held by test-connection-check.test.ts.

  describe("the test's deadline, its engine's connect budget", () => {
    /** The test's sentence for a test its engine's budget of `seconds` ended. */
    const SENTENCE = (seconds: number) =>
      `The connection test got no answer within ${seconds} seconds: check the address, the port, the network path and that the server is running.`;
    /** A `now` that puts the deadline of an engine with budget `budgetMs` `aheadMs` from now. */
    const deadlineIn = (aheadMs: number, budgetMs = 70_000) => Date.now() - budgetMs + aheadMs;
    /** A `now` so far back that the budget of any engine had passed before the test started. */
    const passed = () => Date.now() - 400_000;
    /** Resolves once `condition` holds, read after each turn of the event loop, never a timer. */
    async function until(condition: () => boolean, what: string): Promise<void> {
      for (let turn = 0; !condition(); turn += 1) {
        if (turn === 1_000) throw new Error(`${what} did not happen within 1000 turns of the event loop`);
        // oxlint-disable-next-line no-await-in-loop -- each turn reads the condition again after what it let run.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    /** A disconnect that records its step and resolves `closed` when it runs. */
    function closing() {
      const closed = Promise.withResolvers<void>();
      return {
        closed: closed.promise,
        disconnect: async () => {
          closed.resolve();
        },
      };
    }

    // The case "a connect still pending at the engine's connect budget rejects with the test's ConnectionError, and
    // its provider is closed once the connect settles" read Test Connection's legacy arm (a legacy provider's
    // connect, its own cautions and checks, its disconnect, or a borrowed legacy handle), which no engine reaches
    // since LibreDB, the last legacy engine, moved into its provider package (#3182); it goes with the legacy
    // machinery in M18a (backlog PP398). A package's cautions and its check are held by
    // test-connection-check.test.ts.

    // The case "a connect that fails after the deadline gets its provider closed too, and its failure goes nowhere"
    // read Test Connection's legacy arm (a legacy provider's connect, its own cautions and checks, its disconnect, or
    // a borrowed legacy handle), which no engine reaches since LibreDB, the last legacy engine, moved into its
    // provider package (#3182); it goes with the legacy machinery in M18a (backlog PP398). A package's cautions and
    // its check are held by test-connection-check.test.ts.

    test("a deadline that passed while the tunnel opened builds nothing", async () => {
      built = recording();

      const caught = await testConnection(connection, execution, route, passed()).catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(ConnectionError);
      expect((caught as Error).message).toBe(SENTENCE(70));
      await until(() => steps.includes("tunnel close"), "the tunnel's close");
      expect(steps).toEqual(["tunnel open", "tunnel close"]);
      expect(created).toHaveLength(0);
    });

    test("a deadline that passed while the session was opened reads no health, and closes what was opened", async () => {
      const build = Promise.withResolvers<void>();
      building = build.promise;
      const close = closing();
      built = recording({ disconnect: close.disconnect });

      const caught = await testConnection(connection, execution, route, deadlineIn(30)).catch(
        (error: unknown) => error,
      );

      expect((caught as Error).message).toBe(SENTENCE(70));
      build.resolve();
      await close.closed;
      await until(() => steps.includes("tunnel close"), "the tunnel's close");
      expect(steps).toEqual(["tunnel open", "create", "disconnect", "tunnel close"]);
    });

    test("a health read still pending at the deadline answers the test's ConnectionError, never a degraded success", async () => {
      // The case also held a legacy provider's own checks pending at the deadline before LibreDB, the last legacy
      // engine, moved into its provider package (#3182); a package's check under the test's deadline is held by
      // test-connection-check.test.ts.
      const health = closing();
      built = recording({ getHealth: () => new Promise<never>(() => {}), disconnect: health.disconnect });
      const inHealth = await testConnection(connection, execution, route, deadlineIn(30)).catch(
        (error: unknown) => error,
      );
      expect(inHealth).toBeInstanceOf(ConnectionError);
      expect((inHealth as Error).message).toBe(SENTENCE(70));
      await health.closed;
      await until(() => steps.includes("tunnel close"), "the tunnel's close");
      // The session is closed at once, before the tunnel it runs over.
      expect(steps).toEqual(["tunnel open", "create", "getHealth", "disconnect", "tunnel close"]);
    });

    test("a health read whose deadline passed before its timer fired answers the test's ConnectionError and reads no health", async () => {
      const now = deadlineIn(30);
      const deadline = now + 70_000;
      // The open holds the thread until the clock is past the deadline, and every later step runs as a microtask, so
      // the deadline's timer has not fired when the health read starts: only the read's own refusal answers. A legacy
      // provider's connect held it before LibreDB, the last legacy engine, moved into its provider package (#3182).
      building = Promise.resolve().then(() => {
        while (Date.now() <= deadline + 5) {
          // Spins on the clock by design: a timer here would let the deadline's own timer fire first.
        }
      });
      built = recording();

      const caught = await testConnection(connection, execution, route, now).catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(ConnectionError);
      expect((caught as Error).message).toBe(SENTENCE(70));
      expect(callsOf(built.getHealth)).toEqual([]);
      expect(steps).toEqual(["tunnel open", "create", "disconnect", "tunnel close"]);
    });

    test("the health read is one host core health call on the session the test opened, under the test's own deadline", async () => {
      // The case also read a borrowed legacy handle's health before LibreDB, the last legacy engine, moved into its
      // provider package (#3182); a borrowed handle goes with the legacy machinery in M18a (backlog PP398).
      const calls: { session: HealthSession; ctx: CallContext }[] = [];
      const real = hostCore();
      const spying: HostCore = {
        ...real,
        healthCall: (session, ctx, ports) => {
          calls.push({ session, ctx });
          return real.healthCall(session, ctx, ports);
        },
      };
      const now = Date.now();
      forgetHostCore();
      installHostCore(spying, "test");
      try {
        built = recording();
        const answer = await testConnection(connection, execution, route, now);
        expect(answer).toEqual({ success: true, message: "Connection successful", latency: expect.any(Number) });
        expect(callsOf(built.getHealth)).toEqual([[]]);
      } finally {
        forgetHostCore();
        installHostCore(real, "test");
      }

      expect(calls).toHaveLength(1);
      for (const { ctx } of calls) {
        // PostgreSQL's record states no connect budget of its own, so it takes the host's default.
        expect(ctx.deadline).toBe(now + packageConnectBudget(servedEngineRecord("postgres")));
        expect(ctx.signal).toBeInstanceOf(AbortSignal);
        expect(ctx.signal.aborted).toBe(false);
      }
    });

    test("a health failure after the test's deadline is logged by kind and code, never its text, and the answer stays the test's ConnectionError", async () => {
      const secret = crypto.randomUUID();
      const logged = Promise.withResolvers<unknown[]>();
      const warned: unknown[][] = [];
      const warn = spyOn(logger, "warn").mockImplementation((...args: unknown[]) => {
        warned.push(args);
        logged.resolve(args);
      });
      try {
        const pending = Promise.withResolvers<never>();
        const close = closing();
        built = recording({ getHealth: () => pending.promise, disconnect: close.disconnect });

        const caught = await testConnection(connection, execution, route, deadlineIn(30)).catch(
          (error: unknown) => error,
        );
        expect(caught).toBeInstanceOf(ConnectionError);
        expect((caught as Error).message).toBe(SENTENCE(70));
        expect(warned).toEqual([]);
        pending.reject(new Error(secret));
        await logged.promise;
        await close.closed;
      } finally {
        warn.mockRestore();
      }

      expect(warned).toEqual([
        [
          "A monitoring read Studio stopped waiting for failed afterwards",
          { route, facet: "health", kind: "internal", code: "INTERNAL_ERROR" },
        ],
      ]);
      expect(JSON.stringify(warned)).not.toContain(secret);
    });

    test("a health read made before the host core is installed fails by name, never a degraded success, and the session is closed", async () => {
      const real = hostCore();
      const close = closing();
      built = recording({ disconnect: close.disconnect });
      forgetHostCore();
      let caught: unknown;
      try {
        caught = await testConnection(connection, execution, route).catch((error: unknown) => error);
      } finally {
        installHostCore(real, "test");
      }

      expect(caught).toBeInstanceOf(HostCoreBootOrderError);
      await close.closed;
      expect(callsOf(built.getHealth)).toEqual([]);
      expect(steps).toEqual(["tunnel open", "create", "disconnect", "tunnel close"]);
    });

    test("a test that answers within its budget answers as before", async () => {
      built = recording();
      const answer = await testConnection(connection, execution, route);
      expect(answer.success).toBe(true);
      expect(steps).toEqual(["tunnel open", "create", "getHealth", "disconnect", "tunnel close"]);
    });
  });

  // The case "a borrowed single-writer handle is read for health and never created, checked or closed" read Test
  // Connection's legacy arm (a legacy provider's connect, its own cautions and checks, its disconnect, or a borrowed
  // legacy handle), which no engine reaches since LibreDB, the last legacy engine, moved into its provider package
  // (#3182); it goes with the legacy machinery in M18a (backlog PP398). A package's cautions and its check are held
  // by test-connection-check.test.ts.

  test("beside a writer of the other posture the test handle opens read-only", async () => {
    built = recording();
    fileOpen = true;
    await testConnection(singleWriter, execution, route);
    expect(created[0][2]).toEqual({ readOnly: true });
  });

  test("an engine whose record grants no single-writer file never looks for a handle to borrow", async () => {
    built = recording();
    borrowed = recording();
    fileOpen = true;
    // PostgreSQL's record grants none; the embedded store's legacy record crafted to grant none stood here before
    // LibreDB, the last legacy engine, moved into its provider package (#3182).
    expect(servedEngineRecord(connection.type).grants.singleWriterFile).toBe(false);
    await testConnection(connection, execution, route);
    expect(callsOf(findOpenSingleWriterProvider)).toEqual([]);
    expect(created[0][2]).toBe(execution);
  });

  test("a connection its engine's field rules refuse is refused with the rule's sentence before the tunnel opens or anything is built, and its statement was not sent", async () => {
    built = recording();
    // The engine's record is planted with a Host check that refuses an address literal, and the tunnel is on, so a
    // tunnel dialled before the refusal would show in the steps.
    const sentence = `An address is not a host here (${crypto.randomUUID()}).`;
    const engine = servedEngineRecord(connection.type);
    const checksHost = {
      ...engine,
      fieldRules: {
        connectionFields: ["host"],
        fieldRules: { host: { check: (value: string) => (/^\d+(\.\d+){3}$/.test(value) ? sentence : undefined) } },
      },
    } as typeof engine;
    const refused = {
      ...connection,
      host: "1.2.3.4",
      sshTunnel: { enabled: true, host: "bastion.example.com", port: 22, username: "jump", authMethod: "password" },
    } as DatabaseConnection;
    let thrown: unknown;
    try {
      await core.testConnection(refused, checksHost, execution, route, { logged: false });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as DatabaseConfigError).message).toBe(sentence);
    expect((thrown as DatabaseConfigError).outcome).toBe("not-sent");
    expect(steps).toEqual([]);
    expect(created).toEqual([]);
  });

  // A pin, green before and after the seed load's stand-in: Test Connection opens the connection's own login, so its
  // path hands the evaluator no stand-in, and an agent credential beside a blank user meets nothing here.
  test("an agent credential on the connection does not meet a required field on Test Connection's path, refused not-sent before any open", async () => {
    built = recording();
    const served = servedEngineRecord(connection.type);
    // The record crafted to take an agent pair, which the seed load would read as a stand-in: vacuity. The embedded
    // store's own takes none, and no networked legacy engine is left free to stand in since PostgreSQL's move into its
    // provider package (#3177).
    const engine = {
      ...served,
      grants: { ...served.grants, agentCredential: { form: "pair", supersededBy: [] } },
    } as typeof served;
    expect(engine.grants.agentCredential).not.toBeNull();
    const required = `Enter the user (${crypto.randomUUID()}).`;
    const requiresUser = {
      ...engine,
      fieldRules: { connectionFields: ["user"], fieldRules: { user: { required } } },
    } as typeof engine;
    const agentOnly = {
      ...connection,
      agentUser: `agent-${crypto.randomUUID()}`,
      agentPassword: crypto.randomUUID(),
    } as DatabaseConnection;
    let thrown: unknown;
    try {
      await core.testConnection(agentOnly, requiresUser, execution, route, { logged: false });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect([(thrown as DatabaseConfigError).message, (thrown as DatabaseConfigError).outcome]).toEqual([
      required,
      "not-sent",
    ]);
    expect(steps).toEqual([]);
    expect(created).toEqual([]);
  });
});

describe("the core's import closure stays free of Next", () => {
  // The VS Code extension's backend child runs this module outside Next. It reaches the drivers through
  // the factory, so packages are allowed; Next, query events and governance are not.
  test("no value import in the closure reaches next, query events or governance", () => {
    const closure = valueImportClosure("src/lib/api/test-connection.ts");
    expect(closure.unresolved).toEqual([]);
    expect(serverOnlyReach(closure)).toEqual([]);
    // A control on the walk: the modules this core imports by value, and the provider host behind the factory.
    expect(closure.modules).toEqual(
      expect.arrayContaining([
        "src/lib/db/factory.ts",
        "src/lib/db/errors.ts",
        "src/lib/logger.ts",
        "src/lib/api/provider-monitoring.ts",
        "src/lib/provider-host/instance.ts",
        "src/lib/provider-host/open-engine.ts",
      ]),
    );
  });

  test("a control: the same walk over the Test Connection route finds Next", () => {
    expect(serverOnlyReach(valueImportClosure("src/app/api/db/test-connection/route.ts"))).toContain("next/server");
  });
});
