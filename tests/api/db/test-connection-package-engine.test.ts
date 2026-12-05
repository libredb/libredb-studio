/**
 * `POST /api/db/test-connection` for an engine a provider package serves (docs/providers/CONTRACT.md, clauses C-107 and
 * C-112), through the real `resolveServedConnection`, the factory's real one-shot open (`openEngineOnce`) and tunnel
 * scope, each wrapped to record its calls, and the real host core: an admitted engine's connection is validated
 * against its declaration's field rules and the open checks, each refusal a not-sent configuration error, then one
 * session opens through the package, its health is read and it is closed; a package's own words reach the client only
 * where its register row grants them, and then through core's scrub, and a failure is logged by its author, the package's as the package's and Studio's as Studio's; a refused package's
 * engine answers `PROVIDER_UNAVAILABLE` naming the code. A legacy engine's connection runs the same test, told apart
 * only by its record's offers, on the fake legacy provider (tests/helpers/fake-legacy-provider.ts). The factory's other entry points are stood in for and never reached. The SSH tunnel
 * module is stood in for, recording each dial and close, so a granted package engine's test is seen to run through its
 * one-shot tunnel and close it after its session.
 *
 * The packages are in-memory records whose functions call the hooks a case sets, composed against a register of their
 * own (tests/helpers/package-catalog.ts `packageRow`) that grants two of them a row. The deadline case runs on an engine
 * record whose budget is 50 ms; it settles on the route's own answer, never on a timer the test awaits.
 */
// oxlint-disable no-await-in-loop -- each post runs after the one before, on one rate limiter cleared per post.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseGrantRegister } from "@libredb/grant-register";
import {
  type CallRefusal,
  callRefusalSentence,
  type OpenContext,
  type ProviderImpl,
} from "@libredb/provider-sdk/calls";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { HostDefectError, refusalError } from "@/lib/provider-host/access";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  packageRow,
  withFieldRules,
} from "../../helpers/package-catalog";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { bundledProviderError } from "../../helpers/bundled-provider-error";
import { removeScratch } from "../../helpers/provider-artifacts";
import { providerError } from "@libredb/provider-sdk/errors";
import { createMockProvider } from "../../helpers/mock-provider";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import type { DatabaseProvider } from "@/lib/db/types";
import { connectionFieldRefusal, engineConnectionForm } from "@/lib/db-ui-config";
import { UNGRANTED_SSH_TUNNEL_SENTENCE } from "@/lib/db/claim-grants";
import { fakeLegacyModule, LEGACY_STAND_IN } from "../../helpers/fake-legacy-provider";

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }));

// The legacy engine's provider is the fake legacy provider, which connects without a network; its record is the engine's.
mock.module(LEGACY_STAND_IN.module, fakeLegacyModule);

// The spread form, not a hand-written stub: only the session readers are replaced (backlog D85).
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => ({ kind: "authenticated", session: await mockGetSession() })),
}));

/** Every dial of the stood-in tunnel module, and every close of a tunnel or a package's session, in order. */
const tunnelEvents: string[] = [];
/** The far end and options of each dial. */
const tunnelDials: { host: string; port: number; options: unknown }[] = [];
const TUNNEL_LOCAL_PORT = 54_321;
mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number, options?: unknown) => {
    tunnelDials.push({ host, port, options });
    tunnelEvents.push("dial");
    return {
      localHost: "127.0.0.1",
      localPort: TUNNEL_LOCAL_PORT,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        tunnelEvents.push("tunnel close");
      },
    };
  },
  closeSSHTunnel: async () => undefined,
  releaseUnopenedTunnel: async () => undefined,
  tunnelProviderOpened: () => undefined,
  getTunnelInfo: () => undefined,
}));

/** The factory's real one-shot open and one-shot tunnel scope, taken before the factory is stood in for. */
const { openEngineOnce, withEngineOneShotTunnel } = await import("@/lib/db/factory");

/** Every call into the factory's legacy entry points, by name: none may happen for a package engine. */
const factoryCalls: string[] = [];
const recorded = (name: string) => async (): Promise<never> => {
  factoryCalls.push(name);
  throw new Error(`the factory's ${name} was reached`);
};
/** The provider the stood-in factory lends as the open handle of a single-writer file, where a case sets one. */
let lent: DatabaseProvider | null = null;
/** The engine id of each record the one-shot tunnel scope was entered for. */
const tunnelled: string[] = [];
/** The id of each engine record the one-shot open opened. */
const opens: string[] = [];
/** A case's stand-in for the one-shot open, which every case leaves the real one. */
let openOverride: typeof openEngineOnce | undefined;
mock.module("@/lib/db/factory", () => ({
  withEngineOneShotTunnel: (...args: Parameters<typeof withEngineOneShotTunnel>) => {
    tunnelled.push(args[1].id);
    return withEngineOneShotTunnel(...args);
  },
  createDatabaseProvider: recorded("createDatabaseProvider"),
  findOpenSingleWriterProvider: () => {
    factoryCalls.push("findOpenSingleWriterProvider");
    return lent;
  },
  isSingleWriterFileOpen: () => {
    factoryCalls.push("isSingleWriterFileOpen");
    return false;
  },
  getOrCreateProvider: recorded("getOrCreateProvider"),
  removeProvider: recorded("removeProvider"),
  clearProviderCache: recorded("clearProviderCache"),
  getProviderCacheStats: () => ({ size: 0, connections: [] }),
  openEngineOnce: (...args: Parameters<typeof openEngineOnce>) => {
    opens.push(args[1].id);
    return (openOverride ?? openEngineOnce)(...args);
  },
}));

const { POST } = await import("@/app/api/db/test-connection/route");
const { TEST_CONNECTION_STATEMENT_TIMEOUT_MS } = await import("@/lib/api/test-connection");
const legacyOpen = await import("@/lib/provider-host/legacy-adapter/open");

/** The hooks the packages' functions call, set per case. */
let hooks: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
/** The names of the package calls a case saw, in order. */
const seen: string[] = [];

/**
 * An implementation whose every function records its name and calls the case's hook, with a Test Connection check
 * where `checks` says so, for a package whose manifest offers one.
 */
function hookImpl(checks = false): ProviderImpl<unknown> {
  const call =
    (name: string) =>
    (...args: unknown[]) => {
      seen.push(name);
      return (hooks[name] ?? (() => Promise.resolve(undefined)))(...args);
    };
  return {
    open: call("open"),
    close: call("close"),
    health: call("health"),
    console: { execute: call("execute") },
    monitoring: { panel: call("panel") },
    ...(checks && { testConnection: { check: call("check") } }),
  } as unknown as ProviderImpl<unknown>;
}

const HEALTH = { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] };

/** `pkg` with its record's implementation replaced by one that calls the case's hooks, its check where `checks`. */
function withHookImpl(pkg: AdmittedForCatalog, checks = false): AdmittedForCatalog {
  return { ...pkg, record: { ...pkg.record, impl: hookImpl(checks) } };
}

/** The manifest of a package that offers its Test Connection check. */
function offersCheck(manifest: Record<string, unknown>): void {
  (manifest.calls as Record<string, unknown>).testConnection = { check: "offered" };
}

/** A request of write reach none, which states every write path absent. */
function readOnlyClaims(engine: EditableEngine): void {
  engine.policy = { ...engine.policy, writeReach: "none" };
  const absent = { reach: "absent", proof: { module: "src/read-only.ts", symbol: "readOnly" } };
  engine.safeguards = {
    ...engine.safeguards,
    writePaths: { editor: absent, objectEdit: absent, maintenance: absent, transaction: absent },
  };
}

/** Hooks of a package that opens, answers its health and closes. */
function healthyHooks(): typeof hooks {
  return {
    open: () => Promise.resolve({ handle: { session: randomUUID() } }),
    health: () => Promise.resolve(HEALTH),
    close: () => Promise.resolve(),
  };
}

/** A credential of a connection, written into a caution sentence the scrub case's engine declares. */
const declaredSecret = randomUUID();
/** Studio's caution in place of a package's cautions it refused (src/lib/api/test-connection.ts). */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";

/** Declares the cautions the caution cases' engines state: a count with its one-count sentence, a fixed one, a leaky one. */
function withCautions(engine: EditableEngine): void {
  engine.cautions = [
    {
      id: "quiet-plant",
      sentence: "The broker sent nothing for {seconds} seconds.",
      sentenceOne: "The broker sent nothing for {seconds} second.",
      values: [{ name: "seconds", kind: "count" }],
    },
    { id: "empty-map", sentence: "No register map is declared." },
    { id: "leaky", sentence: `The server named ${declaredSecret} in its greeting.` },
  ] as unknown as Record<string, unknown>;
}

/**
 * The connect budget of the short-budget package that offers a check: long enough for its open to answer at once,
 * short enough that a check that never settles ends the test long before the check's own bound.
 */
const CHECKED_BRIEF_BUDGET_MS = 300;

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  const tested = admittedFor("acme-tested", admittedManifest("acmetested", withFieldRules));
  const brief = admittedFor("acme-brief", admittedManifest("acmetestbrief"));
  const words = admittedFor("acme-words", admittedManifest("acmetestwords"));
  const reach = admittedFor("acme-reach", admittedManifest("acmetestreach", readOnlyClaims));
  const unreached = admittedFor("acme-unreached", admittedManifest("acmetestunreached", readOnlyClaims));
  const tunnel = admittedFor("acme-tunnel", admittedManifest("acmetesttunnel"));
  const cautioned = admittedFor("acme-cautioned", admittedManifest("acmetestcautioned", withCautions));
  // A single-writer engine that declares cautions: its request and its row both grant the single-writer file.
  const borrowing = admittedFor(
    "acme-borrowing",
    admittedManifest("acmetestborrowing", (engine) => {
      withCautions(engine);
      engine.policy = { ...engine.policy, singleWriterFile: true };
    }),
  );
  // The packages that offer a Test Connection check: one granted its own words that also declares cautions, one with no
  // register row, one on a short budget, and a single-writer one whose handle a test may borrow.
  const checked = admittedFor("acme-checked", admittedManifest("acmetestchecked", withCautions, [], offersCheck));
  const checkedPlain = admittedFor(
    "acme-checked-plain",
    admittedManifest("acmetestcheckedplain", undefined, [], offersCheck),
  );
  const checkedBrief = admittedFor(
    "acme-checked-brief",
    admittedManifest("acmetestcheckedbrief", undefined, [], offersCheck),
  );
  const checkedBorrowing = admittedFor(
    "acme-checked-borrowing",
    admittedManifest(
      "acmetestcheckedborrowing",
      (engine) => {
        engine.policy = { ...engine.policy, singleWriterFile: true };
      },
      [],
      offersCheck,
    ),
  );
  const register = parseGrantRegister(
    [
      packageRow(words, "acmetestwords", { ownWords: "scrubbed" }),
      packageRow(reach, "acmetestreach", { writeReach: "none" }),
      packageRow(tunnel, "acmetesttunnel", { sshTunnel: null }),
      packageRow(borrowing, "acmetestborrowing", { singleWriterFile: true }),
      packageRow(checked, "acmetestchecked", { ownWords: "scrubbed" }),
      packageRow(checkedBorrowing, "acmetestcheckedborrowing", { singleWriterFile: true }),
    ],
    LEGACY_ENGINE_IDS,
  );
  const composed = composeServerCatalog(
    [
      ...[tested, brief, words, reach, unreached, tunnel, cautioned, borrowing].map((pkg) => withHookImpl(pkg)),
      ...[checked, checkedPlain, checkedBrief, checkedBorrowing].map((pkg) => withHookImpl(pkg, true)),
    ],
    [{ name: "acme-gone", version: "1.0.0", engines: ["acmetestgone"], code: "PROVIDER_LOAD_FAILED" }],
    register,
  );
  const briefEngine = composed.engines.get("acmetestbrief") as EngineRecord;
  const checkedBriefEngine = composed.engines.get("acmetestcheckedbrief") as EngineRecord;
  installServerCatalog({
    engines: new Map([
      ...composed.engines,
      ["acmetestbrief", { ...briefEngine, catalog: { ...briefEngine.catalog, connectBudgetMs: 50 } }],
      [
        "acmetestcheckedbrief",
        { ...checkedBriefEngine, catalog: { ...checkedBriefEngine.catalog, connectBudgetMs: CHECKED_BRIEF_BUDGET_MS } },
      ],
    ]),
    unavailable: composed.unavailable,
  });
});
afterAll(forgetServerCatalog);

beforeEach(() => {
  factoryCalls.length = 0;
  tunnelled.length = 0;
  tunnelEvents.length = 0;
  tunnelDials.length = 0;
  opens.length = 0;
  openOverride = undefined;
  lent = null;
  seen.length = 0;
  hooks = healthyHooks();
  mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
});

/** The route's status and body for `connection`, posted as the dialog posts it. */
async function routeAnswer(
  connection: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  clearRateLimitState();
  const request = createMockRequest("/api/db/test-connection", {
    method: "POST",
    body: { connection: { id: "user-conn", name: "Mine", ...connection } },
  });
  const response = await POST(request as never);
  return { status: response.status, body: (await parseResponseJSON(response)) as Record<string, unknown> };
}

const VALID = { type: "acmetested", host: "db.local", user: "writer" };

/** The error the accessor builds for a call the host refused with `refusal`, after the package was called. */
function hostDefect(refusal: CallRefusal): HostDefectError {
  const error = refusalError(
    { kind: "refused", called: true, refusals: [refusal] },
    { caller: new AbortController().signal, deadlineSentence: "The open ran past its budget." },
  );
  if (!(error instanceof HostDefectError)) throw new Error(`expected a host defect, got ${error.name}`);
  return error;
}

describe("POST /api/db/test-connection for a provider package's engine", () => {
  test("Test Connection opens an admitted engine's session through its package, reads its health and closes it", async () => {
    const type = "acmetested";
    const refusals: [Record<string, unknown>, string][] = [
      [{ database: "d" }, "Enter the host. Nothing was sent."],
      [{ host: "Bad Host", database: "d" }, "Host is letters, digits, dots and hyphens."],
      [{ host: "db.local", user: "ab" }, "User is 3 to 16 characters."],
      [{ host: "db.local" }, "Enter the database. Nothing was sent."],
      [
        { host: "db.local", user: "writer", password: randomUUID() },
        "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.",
      ],
    ];
    for (const [fields, sentence] of refusals) {
      const { status, body } = await routeAnswer({ type, ...fields });
      expect([status, body.code, body.error, body.outcome]).toEqual([400, "CONFIG_ERROR", sentence, "not-sent"]);
    }
    expect(seen).toEqual([]);

    // A hidden database is not checked, and an empty password passes the named check.
    for (const fields of [
      { host: "db.local", user: "writer" },
      { host: "db.local", user: "reader", database: "d", password: "" },
    ]) {
      seen.length = 0;
      const { status, body } = await routeAnswer({ type, ...fields });
      expect(status).toBe(200);
      expect([body.success, body.message, typeof body.latency]).toEqual([true, "Connection successful", "number"]);
      expect(seen).toEqual(["open", "health", "close"]);
    }
    expect(factoryCalls).toEqual([]);
  });

  test("Test Connection's route refuses exactly the connections the dialog refuses for a provider package's engine, its named check included", async () => {
    const type = "acmetested";
    // The dialog's form of the same declaration, composed from the browser's copy of its catalog entry.
    const form = engineConnectionForm(plantedClientCatalog([type], [], { [type]: withFieldRules }).client, type);
    const corpus: Record<string, unknown>[] = [
      {},
      { database: "d" },
      { host: "Bad Host", database: "d" },
      { host: "db.local", user: "ab" },
      { host: "db.local", user: "a".repeat(17) },
      { host: "db.local" },
      { host: "db.local", user: "reader" },
      { host: "db.local", user: "writer", password: randomUUID() },
      { host: "db.local", user: "reader", database: "d", password: randomUUID() },
      { host: "db.local", user: "writer" },
      { host: "db.local", user: "writer", password: "" },
      { host: "db.local", user: "reader", database: "d", password: "" },
      { host: "db.local", database: "d" },
    ];
    let refused = 0;
    for (const fields of corpus) {
      const connection = { type, ...fields };
      const dialog = connectionFieldRefusal(form, fields);
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so the package calls seen are this one's.
      const { status, body } = await routeAnswer(connection);
      if (dialog === undefined) {
        expect({ fields, status, success: body.success }).toEqual({ fields, status: 200, success: true });
      } else {
        refused += 1;
        expect({ fields, answer: [status, body.code, body.error, body.outcome] }).toEqual({
          fields,
          answer: [400, "CONFIG_ERROR", dialog, "not-sent"],
        });
      }
    }
    // The control that the corpus holds both answers, the named check's refusal among them.
    expect(refused).toBe(9);
    expect(
      corpus.some(
        (fields) =>
          connectionFieldRefusal(form, fields) ===
          "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.",
      ),
    ).toBe(true);
  });

  test("a health failure answers the degraded success with Studio's sentence naming its code, and the session is still closed", async () => {
    const secret = randomUUID();
    hooks.health = () => Promise.reject(new Error(secret));
    const error = spyOn(logger, "error");
    try {
      const { status, body } = await routeAnswer(VALID);
      expect(status).toBe(200);
      expect(body).toEqual({
        success: true,
        degraded: true,
        message:
          "Connected, but this server answered no health data: The provider package's health failed (INTERNAL_ERROR); the server's log holds its words.",
      });
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(seen).toEqual(["open", "health", "close"]);
      expect(error.mock.calls.filter(([line]) => line === "A provider package's health failed")).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  test("a refused health answer reads as a degraded test naming the package's defect, logged once", async () => {
    const key = `k${randomUUID().replaceAll("-", "")}`;
    const value = randomUUID();
    const refusal: CallRefusal = { rule: "health-answer-unreadable", pointer: `/${key}`, name: key };
    const defect = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence(refusal)}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const [connection, words] of [
        [VALID, `${PACKAGE_DEFECT_PREFIX} it broke the rule health-answer-unreadable; the server's log names where.`],
        [{ type: "acmetestwords", host: "db.local" }, defect],
      ] as const) {
        error.mockClear();
        seen.length = 0;
        hooks = { ...healthyHooks(), health: () => Promise.resolve({ ...HEALTH, [key]: value }) };
        // oxlint-disable-next-line no-await-in-loop -- one test at a time, so each log line is its own test's.
        const { status, body } = await routeAnswer(connection);
        expect(status).toBe(200);
        expect(body).toEqual({
          success: true,
          degraded: true,
          message: `Connected, but this server answered no health data: ${words}`,
        });
        expect(JSON.stringify(body)).not.toContain(value);
        expect(seen).toEqual(["open", "health", "close"]);
        const lines = error.mock.calls.filter(([line]) => line === "A provider package's health failed");
        expect(lines.map(([, logged]) => (logged as Error).message)).toEqual([defect]);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("an open past the engine's connect budget answers ConnectionError naming the budget, and the late session is closed once it settles", async () => {
    let answer!: (value: unknown) => void;
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => {
      closed = resolve;
    });
    hooks.open = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    hooks.close = (handle) => {
      closed();
      expect(handle).toEqual({ late: true });
      return Promise.resolve();
    };
    const { status, body } = await routeAnswer({ type: "acmetestbrief", host: "db.local" });
    expect([status, body.code]).toEqual([503, "CONNECTION_ERROR"]);
    expect(body.error).toStartWith("The connection test got no answer within");
    answer({ handle: { late: true } });
    await closing;
    expect(seen).toEqual(["open", "close"]);
  });

  test("a package engine's Test Connection that gets no answer is answered at the legacy bound", async () => {
    const handed: OpenContext[] = [];
    const abortedAtOpen: boolean[] = [];
    // The open answers at once as a package whose connect waited the statement timeout it was handed and got nothing
    // answers: a connection failure in its own words naming that bound. No timer runs.
    hooks.open = (ctx) => {
      const context = ctx as OpenContext;
      handed.push(context);
      abortedAtOpen.push(context.signal.aborted);
      return Promise.reject(
        providerError("connection", {
          message: `No answer from db.local within ${String(context.statementTimeoutMs)} ms.`,
        }),
      );
    };
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const started = Date.now();
      const { status, body } = await routeAnswer({ type: "acmetestwords", host: "db.local" });

      expect(handed[0]?.statementTimeoutMs).toBe(10_000);
      // Studio still waits the engine's whole connect budget: it ends nothing at the statement timeout.
      expect(handed[0]?.deadline).toBeGreaterThanOrEqual(started + 70_000 - 1_000);
      expect(abortedAtOpen).toEqual([false]);
      expect([status, body.code, body.outcome, body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        "No answer from db.local within 10000 ms.",
      ]);
      expect(String(body.error)).not.toContain("The connection test got no answer within 70 seconds");
    } finally {
      error.mockRestore();
    }
  });

  test("Test Connection builds a legacy provider and opens a package engine with one statement timeout", async () => {
    const openLegacyEngine = legacyOpen.openLegacyEngine;
    const legacy = spyOn(legacyOpen, "openLegacyEngine").mockImplementation((...args) => openLegacyEngine(...args));
    const handed: OpenContext[] = [];
    hooks.open = (ctx) => {
      handed.push(ctx as OpenContext);
      return Promise.resolve({ handle: { session: randomUUID() } });
    };
    try {
      for (const connection of [{ type: LEGACY_STAND_IN.type, host: "db.example.test", database: "app" }, VALID]) {
        const { status } = await routeAnswer(connection);
        expect(status).toBe(200);
      }
      expect(legacy.mock.calls.map((call) => call[3].queryTimeout)).toEqual([TEST_CONNECTION_STATEMENT_TIMEOUT_MS]);
      expect(handed.map((ctx) => ctx.statementTimeoutMs)).toEqual([TEST_CONNECTION_STATEMENT_TIMEOUT_MS]);
      expect(TEST_CONNECTION_STATEMENT_TIMEOUT_MS).toBe(10_000);
    } finally {
      legacy.mockRestore();
    }
  });

  test("an open that fails answers Studio's sentence naming its code, not-sent, and a close that fails does not change the answer", async () => {
    const secret = randomUUID();
    hooks.open = () => Promise.reject(new Error(secret));
    const error = spyOn(logger, "error");
    const warn = spyOn(logger, "warn");
    try {
      const failed = await routeAnswer(VALID);
      expect([failed.status, failed.body.code, failed.body.outcome]).toEqual([503, "CONNECTION_ERROR", "not-sent"]);
      expect(failed.body.error).toBe(
        "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
      );
      expect(JSON.stringify(failed.body)).not.toContain(secret);

      hooks = { ...healthyHooks(), close: () => Promise.reject(new Error(secret)) };
      const answered = await routeAnswer(VALID);
      expect([answered.status, answered.body.message]).toEqual([200, "Connection successful"]);
      const line = warn.mock.calls.find(
        ([text]) => text === "Test Connection's session of a provider package did not close",
      );
      expect(line?.[1]).toMatchObject({ close: "failed", kind: "internal", code: "INTERNAL_ERROR" });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a granted package's open failure answers a not-sent connection error with its scrubbed words, as a code-only one answers Studio's sentence", async () => {
    const secret = randomUUID();
    const words = `the server refused this client ${randomUUID()}`;
    const granted = { type: "acmetestwords", host: "db.local", password: secret };
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // The open's own words, through core's scrub, as a connection error: an open sends no statement.
      hooks.open = () => Promise.reject(new Error(words));
      const open = await routeAnswer(granted);
      expect([open.status, open.body.code, open.body.outcome, open.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        words,
      ]);
      // The health failure's own words, in the degraded success's sentence.
      hooks = { ...healthyHooks(), health: () => Promise.reject(new Error(words)) };
      const health = await routeAnswer(granted);
      expect([health.status, health.body.degraded, health.body.message]).toEqual([
        200,
        true,
        `Connected, but this server answered no health data: ${words}`,
      ]);
      // Words holding the connection's password are withheld whole, in each answer.
      hooks.open = () => Promise.reject(new Error(`${words} for ${secret}`));
      const withheldOpen = await routeAnswer(granted);
      hooks = { ...healthyHooks(), health: () => Promise.reject(new Error(`${words} for ${secret}`)) };
      const withheldHealth = await routeAnswer(granted);
      expect([withheldOpen.status, withheldOpen.body.outcome, withheldHealth.status]).toEqual([503, "not-sent", 200]);
      for (const answer of [withheldOpen.body, withheldHealth.body]) {
        expect(JSON.stringify(answer)).not.toContain(secret);
        expect(JSON.stringify(answer)).not.toContain(words);
      }

      // No row: Studio's sentence naming the code.
      hooks = { ...healthyHooks(), open: () => Promise.reject(new Error(words)) };
      const coded = await routeAnswer(VALID);
      expect([coded.status, coded.body.code, coded.body.outcome, coded.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        "The provider package's open failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
      expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
    } finally {
      error.mockRestore();
    }
  });

  test("a package's authentication kind on open answers AUTH_ERROR not-sent, and a bare health error the degraded success naming INTERNAL_ERROR, raised by a bundled copy of the SDK", async () => {
    const { providerError, directory } = await bundledProviderError();
    const words = `the server refused this login ${randomUUID()}`;
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooks.open = () => Promise.reject(providerError("authentication", { message: words }));
      const open = await routeAnswer(VALID);
      expect([open.status, open.body.code, open.body.kind, open.body.outcome, open.body.error]).toEqual([
        401,
        "AUTH_ERROR",
        "authentication",
        "not-sent",
        "The provider package's open failed (AUTH_ERROR); the server's log holds its words.",
      ]);

      hooks = { ...healthyHooks(), health: () => Promise.reject(new Error(words)) };
      const health = await routeAnswer(VALID);
      expect([health.status, health.body.degraded, health.body.message]).toEqual([
        200,
        true,
        "Connected, but this server answered no health data: The provider package's health failed (INTERNAL_ERROR); the server's log holds its words.",
      ]);
      expect(JSON.stringify([open.body, health.body])).not.toContain(words);
      expect(error.mock.calls.map(([message, logged]) => [message, (logged as Error).message])).toEqual([
        ["A provider package's open failed", words],
        ["A provider package's health failed", words],
      ]);
    } finally {
      error.mockRestore();
      removeScratch(directory);
    }
  });

  test("a package's open failure is logged once on both grants: the route's answer writes no second line", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      for (const type of ["acmetestwords", "acmetested"]) {
        error.mockClear();
        warn.mockClear();
        hooks = { ...healthyHooks(), open: () => Promise.reject(new Error(randomUUID())) };
        const failed = await routeAnswer({ ...VALID, type });
        expect([type, failed.status, failed.body.code]).toEqual([type, 503, "CONNECTION_ERROR"]);
        expect([type, ...error.mock.calls.map(([line]) => line)]).toEqual([type, "A provider package's open failed"]);
        expect(warn.mock.calls).toEqual([]);
      }
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a package engine whose register row grants its write reach opens a read-only connection, and one without a row is refused before the open", async () => {
    const granted = await routeAnswer({ type: "acmetestreach", host: "db.local", readOnly: true });
    expect([granted.status, granted.body.success, granted.body.message]).toEqual([200, true, "Connection successful"]);
    expect(seen).toEqual(["open", "health", "close"]);

    seen.length = 0;
    const refused = await routeAnswer({ type: "acmetestunreached", host: "db.local", readOnly: true });
    expect([refused.status, refused.body.code, refused.body.outcome]).toEqual([400, "CONFIG_ERROR", "not-sent"]);
    expect(refused.body.error).toStartWith("readOnly: true is refused for acmetestunreached");
    expect(seen).toEqual([]);
  });

  test("the open checks refuse before the budget starts", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { readOnly: true },
        "readOnly: true is refused for acmetested: its provider package's engine does not enforce a read-only mode in this LibreDB Studio, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.",
      ],
      [
        { sshTunnel: { enabled: true, host: "b", port: 22, username: "u", authMethod: "password" } },
        UNGRANTED_SSH_TUNNEL_SENTENCE,
      ],
    ];
    for (const [fields, sentence] of cases) {
      const { status, body } = await routeAnswer({ ...VALID, ...fields });
      expect([status, body.code, body.error, body.outcome]).toEqual([400, "CONFIG_ERROR", sentence, "not-sent"]);
    }
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "user" }));
    const { status, body } = await routeAnswer(VALID);
    expect([status, body.code]).toEqual([400, "CONFIG_ERROR"]);
    expect(body.error).toStartWith("Connections of this engine require an administrator");
    expect(seen).toEqual([]);
  });

  test("Test Connection opens a granted package engine through its tunnel and closes it", async () => {
    const tunnelOn = () => ({
      enabled: true,
      host: "bastion.example",
      port: 22,
      username: "jump",
      authMethod: "password",
      password: randomUUID(),
    });
    const contexts: OpenContext[] = [];
    hooks = {
      open: (ctx: unknown) => {
        contexts.push(ctx as OpenContext);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
      health: () => Promise.resolve(HEALTH),
      close: () => {
        tunnelEvents.push("session close");
        return Promise.resolve();
      },
    };
    const tunnelled = { type: "acmetesttunnel", host: "db.local", port: 7001, sshTunnel: tunnelOn() };

    // One unshared tunnel is dialled, the open is handed its local end and the far end, health is read, and the
    // session closes before the tunnel does.
    const { status, body } = await routeAnswer(tunnelled);
    expect(status).toBe(200);
    expect([body.success, body.message]).toEqual([true, "Connection successful"]);
    expect(tunnelDials).toEqual([{ host: "db.local", port: 7001, options: { shared: false } }]);
    const [ctx] = contexts;
    expect([ctx?.connection.host, ctx?.connection.port]).toEqual(["127.0.0.1", TUNNEL_LOCAL_PORT]);
    expect(ctx?.tunnelFarEnd).toEqual({ host: "db.local", port: 7001 });
    expect(seen).toEqual(["open", "health", "close"]);
    expect(tunnelEvents).toEqual(["dial", "session close", "tunnel close"]);

    // A failed open still closes the tunnel.
    tunnelEvents.length = 0;
    hooks = { ...hooks, open: () => Promise.reject(new Error(randomUUID())) };
    const failed = await routeAnswer(tunnelled);
    expect(failed.body.success).not.toBe(true);
    expect(tunnelEvents).toEqual(["dial", "tunnel close"]);

    // An engine its grant takes no tunnel for is refused by the grant's sentence, not-sent, with no dial.
    tunnelEvents.length = 0;
    const refused = await routeAnswer({ ...VALID, sshTunnel: tunnelOn() });
    expect([refused.status, refused.body.code, refused.body.error, refused.body.outcome]).toEqual([
      400,
      "CONFIG_ERROR",
      UNGRANTED_SSH_TUNNEL_SENTENCE,
      "not-sent",
    ]);
    expect(tunnelEvents).toEqual([]);
    expect(factoryCalls).toEqual([]);
  });

  test("Test Connection answers PROVIDER_UNAVAILABLE naming the refusal code for a refused package's engine", async () => {
    const { status, body } = await routeAnswer({ type: "acmetestgone", host: "db.local" });
    expect([status, body.code]).toEqual([503, "PROVIDER_UNAVAILABLE"]);
    expect(body.error).toBe(
      'The connection type "acmetestgone" is served by a provider package this LibreDB Studio refused when it started (PROVIDER_LOAD_FAILED), so no provider can open it; the server\'s log names the package and why.',
    );
    expect(factoryCalls).toEqual([]);
  });

  test("Test Connection runs one test for a legacy and a package engine, told apart only by the record's offers", async () => {
    for (const connection of [{ type: LEGACY_STAND_IN.type, host: "db.example.test", database: "app" }, VALID]) {
      const { status, body } = await routeAnswer(connection);
      expect(status).toBe(200);
      expect([body.success, body.message, typeof body.latency]).toEqual([true, "Connection successful", "number"]);
    }
    // The legacy record offers a tunnel, so its test entered the one-shot tunnel scope; the package's record offers none.
    expect(tunnelled).toEqual([LEGACY_STAND_IN.type]);
    expect(opens).toEqual([LEGACY_STAND_IN.type, "acmetested"]);
    // The legacy stand-in, LibreDB since PostgreSQL moved into its provider package (#3177), is a single-writer file
    // engine by its record's policy, so its test asks the factory whether its file is open; the package's asks nothing.
    expect(factoryCalls).toEqual(["findOpenSingleWriterProvider", "isSingleWriterFileOpen"]);
    expect(seen).toEqual(["open", "health", "close"]);
  });

  test("a host defect during a package engine's test is logged as Studio's, and the package's own error as the package's", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    /** How many times each of the two attribution lines was logged since the last clear. */
    const attributed = () => {
      const lines = error.mock.calls.map(([line]) => String(line));
      return {
        studio: lines.filter((line) => line === "Unhandled error").length,
        open: lines.filter((line) => line === "A provider package's open failed").length,
        health: lines.filter((line) => line === "A provider package's health failed").length,
      };
    };
    const monitoring = await import("@/lib/api/provider-monitoring");
    const health = spyOn(monitoring, "readSessionHealthWithin");
    try {
      // A scope sent to a session that offers none is a request only Studio builds: Studio's defect.
      const studio = hostDefect({ rule: "request-scope-not-offered", pointer: "/scope" });
      openOverride = () => Promise.reject(studio);
      const own = await routeAnswer(VALID);
      expect([own.status, own.body.code, own.body.error]).toEqual([500, "INTERNAL_ERROR", studio.message]);
      expect(attributed()).toEqual({ studio: 1, open: 0, health: 0 });

      // The same defect raised while the session's health is read is Studio's too, and the session is still closed.
      error.mockClear();
      openOverride = undefined;
      health.mockImplementationOnce(() => Promise.reject(studio));
      const read = await routeAnswer(VALID);
      expect([read.status, read.body.code, read.body.error]).toEqual([500, "INTERNAL_ERROR", studio.message]);
      expect(attributed()).toEqual({ studio: 1, open: 0, health: 0 });
      expect(seen).toEqual(["open", "close"]);

      // A refinement that widens what the package declared is what the package answered: the package's defect, logged
      // in Studio's words naming the rule and the pointer, and answered to this engine, which no row grants its own
      // words, naming the rule alone; since an open sends no statement, as a connection error marked not-sent.
      error.mockClear();
      openOverride = () => Promise.reject(hostDefect({ rule: "refinement-widens", pointer: "/console" }));
      const widened = await routeAnswer(VALID);
      const defect = `${PACKAGE_DEFECT_PREFIX} ${callRefusalSentence({ rule: "refinement-widens", pointer: "/console" })}`;
      expect([widened.status, widened.body.code, widened.body.outcome, widened.body.error]).toEqual([
        503,
        "CONNECTION_ERROR",
        "not-sent",
        `${PACKAGE_DEFECT_PREFIX} it broke the rule refinement-widens; the server's log names where.`,
      ]);
      expect(attributed()).toEqual({ studio: 0, open: 1, health: 0 });
      const logged = error.mock.calls.find(([line]) => line === "A provider package's open failed")?.[1];
      expect(String((logged as Error).message)).toBe(defect);

      // A value the package's own open rejects with is the package's.
      error.mockClear();
      openOverride = undefined;
      hooks.open = () => Promise.reject(new Error(randomUUID()));
      const rejected = await routeAnswer(VALID);
      expect([rejected.status, rejected.body.code]).toEqual([503, "CONNECTION_ERROR"]);
      expect(attributed()).toEqual({ studio: 0, open: 1, health: 0 });
    } finally {
      health.mockRestore();
      error.mockRestore();
    }
  });
});

describe("Test Connection's cautions for a provider package's engine", () => {
  const CAUTIONED = { type: "acmetestcautioned", host: "db.local" };
  /** Hooks of a healthy package whose open names `cautions`. */
  const naming = (cautions: unknown): typeof hooks => ({
    ...healthyHooks(),
    open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions }),
  });
  /** The `logger.error` lines a case's run wrote for a refused open answer. */
  const refusedLines = (error: ReturnType<typeof spyOn<typeof logger, "error">>) =>
    error.mock.calls.filter(([line]) => line === "A provider package's open answered what the provider host refused");

  test("a package engine's declared caution named by its open is shown with its values, and an undeclared one answers Studio's did-not-finish caution", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooks = naming([{ id: "empty-map" }, { id: "quiet-plant", values: { seconds: 3 } }]);
      const named = await routeAnswer(CAUTIONED);
      expect(named.status).toBe(200);
      expect([named.body.success, named.body.message, typeof named.body.latency]).toEqual([
        true,
        "Connection successful",
        "number",
      ]);
      expect(named.body.warnings).toEqual([
        { message: "No register map is declared." },
        { message: "The broker sent nothing for 3 seconds." },
      ]);
      expect(seen).toEqual(["open", "health", "close"]);

      // In the answer's order, and the one-count sentence for exactly one.
      hooks = naming([{ id: "quiet-plant", values: { seconds: 1 } }, { id: "empty-map" }]);
      expect((await routeAnswer(CAUTIONED)).body.warnings).toEqual([
        { message: "The broker sent nothing for 1 second." },
        { message: "No register map is declared." },
      ]);

      // A degraded success carries them too.
      hooks = { ...naming([{ id: "empty-map" }]), health: () => Promise.reject(new Error(randomUUID())) };
      const degraded = await routeAnswer(CAUTIONED);
      expect([degraded.status, degraded.body.degraded, degraded.body.warnings]).toEqual([
        200,
        true,
        [{ message: "No register map is declared." }],
      ]);
      expect(refusedLines(error)).toEqual([]);

      // Each refusal is the package's defect: logged once, naming the rule, and answered with Studio's caution.
      const undeclared = randomUUID();
      for (const cautions of [
        [{ id: undeclared }],
        // Its only fault is the undeclared id: its values are the ones quiet-plant declares.
        [{ id: undeclared, values: { seconds: 3 } }],
        [{ id: "quiet-plant" }],
        [{ id: "quiet-plant", values: { seconds: -1 } }],
        [{ id: "quiet-plant", values: { seconds: 1.5 } }],
      ]) {
        error.mockClear();
        seen.length = 0;
        hooks = naming(cautions);
        const refused = await routeAnswer(CAUTIONED);
        expect([refused.status, refused.body.success, refused.body.message, refused.body.warnings]).toEqual([
          200,
          true,
          "Connection successful",
          [{ message: CHECKS_DID_NOT_FINISH }],
        ]);
        expect(seen).toEqual(["open", "health", "close"]);
        const [line, ...more] = refusedLines(error);
        expect(more).toEqual([]);
        if (line === undefined) throw new Error("the refused cautions were not logged");
        expect((line[1] as Error).message).toStartWith(PACKAGE_DEFECT_PREFIX);
        expect(line[2]).toMatchObject({ rules: ["open-answer-unreadable"] });
        expect(JSON.stringify(refused.body)).not.toContain(undeclared);
        expect(JSON.stringify(error.mock.calls)).not.toContain(undeclared);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's cautions are read only from the session the test opened, never from a borrowed handle", async () => {
    const borrowed = createMockProvider();
    const read = mock(() => [{ message: "a fact the editor's own session learned" }]);
    (borrowed as DatabaseProvider & { connectWarnings?: () => unknown[] }).connectWarnings = read;
    lent = borrowed;
    hooks = naming([{ id: "empty-map" }]);

    const { status, body } = await routeAnswer({ type: "acmetestborrowing", host: "db.local" });

    expect([status, body.success, body.message]).toEqual([200, true, "Connection successful"]);
    expect("warnings" in body).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    expect(factoryCalls).toEqual(["findOpenSingleWriterProvider"]);

    // Nothing lent: the test opens its own session and shows the cautions its open named.
    lent = null;
    factoryCalls.length = 0;
    const opened = await routeAnswer({ type: "acmetestborrowing", host: "db.local" });
    expect(opened.body.warnings).toEqual([{ message: "No register map is declared." }]);
    expect(seen).toEqual(["open", "health", "close"]);
  });

  test("a package engine that declares no caution is answered as before, whatever its open answers", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooks = naming([{ id: "empty-map" }]);
      const { status, body } = await routeAnswer(VALID);
      expect(status).toBe(200);
      expect(Object.keys(body).sort()).toEqual(["latency", "message", "success"]);
      expect([body.success, body.message]).toEqual([true, "Connection successful"]);
      expect(refusedLines(error)).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test("a package engine's caution passes core's scrub of the connection", async () => {
    hooks = naming([{ id: "leaky" }, { id: "empty-map" }]);
    const withheld = await routeAnswer({ ...CAUTIONED, password: declaredSecret });
    expect(withheld.body.warnings).toEqual([
      { message: PROVIDER_TEXT_WITHHELD },
      { message: "No register map is declared." },
    ]);
    expect(JSON.stringify(withheld.body)).not.toContain(declaredSecret);

    // The same sentence on a connection whose credential it does not hold is shown as declared.
    const shown = await routeAnswer({ ...CAUTIONED, password: randomUUID() });
    expect(shown.body.warnings).toEqual([
      { message: `The server named ${declaredSecret} in its greeting.` },
      { message: "No register map is declared." },
    ]);
  });
});

describe("Test Connection's check of a provider package's engine", () => {
  const CHECKED = { type: "acmetestchecked", host: "db.local" };
  const PLAIN = { type: "acmetestcheckedplain", host: "db.local" };
  /** Hooks of a healthy package whose check answers `cautions`. */
  const checking = (cautions: unknown): typeof hooks => ({
    ...healthyHooks(),
    check: () => Promise.resolve({ cautions }),
  });
  /** The `logger.error` lines a case's run wrote for a check that did not finish, threw or ran past its bound. */
  const unfinishedLines = (error: ReturnType<typeof spyOn<typeof logger, "error">>) =>
    error.mock.calls.filter(([line]) => line === "A provider package's Test Connection check did not finish");
  /** The `logger.error` lines a case's run wrote for a check answer the host refused. */
  const refusedLines = (error: ReturnType<typeof spyOn<typeof logger, "error">>) =>
    error.mock.calls.filter(
      ([line]) => line === "A provider package's Test Connection check answered what the provider host refused",
    );

  test("a package's Test Connection check answers its cautions, and a check that throws answers Studio's caution", async () => {
    const first = `The account can take messages from the queue "q-${randomUUID()}".`;
    const second = `The broker raised a resource alarm ${randomUUID()}.`;
    hooks = checking([{ id: "readable-queues", text: first }, { text: second }]);
    const { status, body } = await routeAnswer(CHECKED);
    expect(status).toBe(200);
    expect([body.success, body.message, typeof body.latency]).toEqual([true, "Connection successful", "number"]);
    expect(body.warnings).toEqual([{ message: first }, { message: second }]);
    expect(seen).toEqual(["open", "check", "health", "close"]);

    // A check with nothing to say answers no warnings.
    seen.length = 0;
    hooks = checking([]);
    const quiet = await routeAnswer(CHECKED);
    expect([quiet.status, quiet.body.message, "warnings" in quiet.body]).toEqual([200, "Connection successful", false]);
    expect(seen).toEqual(["open", "check", "health", "close"]);

    // A degraded success carries them too.
    hooks = { ...checking([{ text: first }]), health: () => Promise.reject(new Error(randomUUID())) };
    const degraded = await routeAnswer(CHECKED);
    expect([degraded.status, degraded.body.degraded, degraded.body.warnings]).toEqual([
      200,
      true,
      [{ message: first }],
    ]);

    // A check that throws is the package's defect: Studio's caution, the test still a success, logged once.
    const marker = randomUUID();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      seen.length = 0;
      hooks = { ...healthyHooks(), check: () => Promise.reject(new Error(marker)) };
      const thrown = await routeAnswer(CHECKED);
      expect([thrown.status, thrown.body.success, thrown.body.message, thrown.body.warnings]).toEqual([
        200,
        true,
        "Connection successful",
        [{ message: CHECKS_DID_NOT_FINISH }],
      ]);
      expect(seen).toEqual(["open", "check", "health", "close"]);
      expect(JSON.stringify(thrown.body)).not.toContain(marker);
      const lines = unfinishedLines(error);
      expect(lines).toHaveLength(1);
      expect(lines[0]?.[2]).toMatchObject({ engine: "acmetestchecked", kind: "threw" });
    } finally {
      error.mockRestore();
    }
  });

  test("a malformed check answer answers Studio's caution, logged by engine, kind and rule, with no text of the package's", async () => {
    const planted = randomUUID();
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      for (const cautions of [
        [{ text: `${planted}${"x".repeat(4_096)}` }],
        [{ text: `${planted}${String.fromCodePoint(0x2066)}` }],
        [{ text: `${planted}${String.fromCodePoint(0x0a)}` }],
        Array.from({ length: 17 }, () => ({ text: planted })),
      ]) {
        error.mockClear();
        seen.length = 0;
        hooks = checking(cautions);
        const refused = await routeAnswer(CHECKED);
        expect([refused.status, refused.body.success, refused.body.message, refused.body.warnings]).toEqual([
          200,
          true,
          "Connection successful",
          [{ message: CHECKS_DID_NOT_FINISH }],
        ]);
        expect(seen).toEqual(["open", "check", "health", "close"]);
        const lines = refusedLines(error);
        expect(lines).toHaveLength(1);
        expect(lines[0]?.[2]).toMatchObject({
          engine: "acmetestchecked",
          kind: "malformed",
          rules: ["test-connection-answer-unreadable"],
        });
        expect(unfinishedLines(error)).toEqual([]);
        expect(JSON.stringify(refused.body)).not.toContain(planted);
        expect(JSON.stringify(error.mock.calls)).not.toContain(planted);
        expect(String((lines[0]?.[1] as Error | undefined)?.message)).not.toContain(planted);
      }
    } finally {
      error.mockRestore();
    }
  });

  test("a check's cautions follow the open's named ones, and Studio's caution is shown once", async () => {
    const text = `The broker raised a resource alarm ${randomUUID()}.`;
    hooks = {
      ...checking([{ text }]),
      open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions: [{ id: "empty-map" }] }),
    };
    expect((await routeAnswer(CHECKED)).body.warnings).toEqual([
      { message: "No register map is declared." },
      { message: text },
    ]);

    // The open's cautions refused and the check failing in one test: Studio's caution once.
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      hooks = {
        ...healthyHooks(),
        open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions: [{ id: randomUUID() }] }),
        check: () => Promise.reject(new Error(randomUUID())),
      };
      expect((await routeAnswer(CHECKED)).body.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
      // The open's refused cautions and the check's answer it refused: each logged, and Studio's caution once.
      hooks = {
        ...checking(Array.from({ length: 17 }, () => ({ text }))),
        open: () => Promise.resolve({ handle: { session: randomUUID() }, cautions: [{ id: randomUUID() }] }),
      };
      expect((await routeAnswer(CHECKED)).body.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
    } finally {
      error.mockRestore();
    }
  });

  test("a check's caution passes core's scrub of the connection", async () => {
    const password = randomUUID();
    const other = `The broker raised a resource alarm ${randomUUID()}.`;
    hooks = checking([{ text: `The server greeted the account ${password}.` }, { text: other }]);
    const withheld = await routeAnswer({ ...CHECKED, password });
    expect(withheld.body.warnings).toEqual([{ message: PROVIDER_TEXT_WITHHELD }, { message: other }]);
    expect(JSON.stringify(withheld.body)).not.toContain(password);
  });

  test("a package with no words grant has its check's cautions counted in Studio's sentence and logged", async () => {
    const first = randomUUID();
    const second = randomUUID();
    const warn = spyOn(logger, "warn").mockImplementation(() => undefined);
    const gave = () =>
      warn.mock.calls.filter(([line]) => line === "A provider package's Test Connection check gave a caution");
    try {
      hooks = checking([{ id: "named-one", text: first }, { text: second }]);
      const two = await routeAnswer(PLAIN);
      expect([two.status, two.body.message]).toEqual([200, "Connection successful"]);
      expect(two.body.warnings).toEqual([
        {
          message: "The provider package's Test Connection check gave 2 cautions; the server's log holds their words.",
        },
      ]);
      for (const word of [first, second, "named-one"]) expect(JSON.stringify(two.body)).not.toContain(word);
      expect(gave().map(([, fields]) => fields)).toEqual([
        expect.objectContaining({ engine: "acmetestcheckedplain", id: "named-one", caution: first }),
        expect.objectContaining({ engine: "acmetestcheckedplain", caution: second }),
      ]);
      expect(Object.hasOwn(gave()[1]?.[1] as object, "id")).toBe(false);

      warn.mockClear();
      hooks = checking([{ text: first }]);
      expect((await routeAnswer(PLAIN)).body.warnings).toEqual([
        { message: "The provider package's Test Connection check gave 1 caution; the server's log holds its words." },
      ]);
      expect(gave()).toHaveLength(1);

      hooks = checking([]);
      expect("warnings" in (await routeAnswer(PLAIN)).body).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test("a check is never called on a borrowed handle", async () => {
    lent = createMockProvider();
    hooks = checking([{ text: randomUUID() }]);
    const { status, body } = await routeAnswer({ type: "acmetestcheckedborrowing", host: "db.local" });
    expect([status, body.success, body.message]).toEqual([200, true, "Connection successful"]);
    expect("warnings" in body).toBe(false);
    expect(seen).toEqual([]);
  });

  test("a check still pending at the test's deadline answers the connection error naming the budget", async () => {
    let closed!: () => void;
    const closing = new Promise<void>((resolve) => {
      closed = resolve;
    });
    hooks = {
      ...healthyHooks(),
      check: () => new Promise(() => undefined),
      close: () => {
        closed();
        return Promise.resolve();
      },
    };
    const { status, body } = await routeAnswer({ type: "acmetestcheckedbrief", host: "db.local" });
    expect([status, body.code]).toEqual([503, "CONNECTION_ERROR"]);
    expect(body.error).toStartWith("The connection test got no answer within");
    expect("warnings" in body).toBe(false);
    await closing;
    expect(seen).toEqual(["open", "check", "close"]);
  });
});
