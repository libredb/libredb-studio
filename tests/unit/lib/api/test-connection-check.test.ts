/**
 * The time bound of a provider package's Test Connection check (src/lib/api/test-connection.ts, `packageCheckCautions`
 * and `testConnection`): the check's deadline is the earlier of its own bound and the test's deadline, a check past its
 * bound answers Studio's caution with its signal aborted and the test goes on to the health read, a check that fails
 * after that stop is logged by kind and code, and the check is handed the context members the health read is handed.
 *
 * The engine is a composed package record (tests/helpers/package-catalog.ts) and its session a fake the test drives:
 * the one-shot open is stood in for to answer it. A slow check is a promise the test never settles, and every case
 * awaits the answer of the function under test, never a timer.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseGrantRegister } from "@libredb/grant-register";
import {
  type CallContext,
  envReader,
  type SocketEgress,
  TEST_CONNECTION_CHECK_BUDGET_MS,
  type TestConnectionCheckAnswer,
} from "@libredb/provider-sdk/calls";
import type { Calls } from "@libredb/provider-sdk/manifest";
import { type EngineRecord, legacyProviderType } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { connectionTextScrub } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import type { ContractSession } from "@/lib/provider-host/core/contract-session";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import type { OpenedPackageSession } from "@/lib/provider-host/open-engine";
import type { DatabaseConnection } from "@/lib/types";
import { admittedFor, admittedManifest } from "../../../helpers/package-catalog";

/** The session the stood-in one-shot open answers, set per case. */
let opened: OpenedPackageSession | undefined;
const realFactory = { ...(await import("@/lib/db/factory")) };
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  openEngineOnce: async () => {
    if (opened === undefined) throw new Error("no session was planted for the open");
    return { form: "session", ...opened };
  },
}));

const core = await import("@/lib/api/test-connection");

/** Studio's caution in place of a package's cautions it refused. */
const CHECKS_DID_NOT_FINISH =
  "The extra checks Test Connection runs for this connection did not finish, so a caution they would give may be missing.";
const HEALTH = { databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] };
const ENGINE = "acmetestbound";
const ROUTE = "tests/test-connection-check";

let engine: EngineRecord;

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  const pkg = admittedFor(
    "acme-bound",
    admittedManifest(ENGINE, undefined, [], (manifest) => {
      (manifest.calls as Record<string, unknown>).testConnection = { check: "offered" };
    }),
  );
  engine = composeServerCatalog([pkg], [], parseGrantRegister([], LEGACY_ENGINE_IDS)).engines.get(
    ENGINE,
  ) as EngineRecord;
});
afterAll(forgetHostCore);

const connection = { id: "bound", name: "bound", type: ENGINE, host: "db.local" } as unknown as DatabaseConnection;
const scrub = () => connectionTextScrub(connection, legacyProviderType(engine), "any");

/** Calls offering the Test Connection check and nothing else. */
const CALLS: Calls = {
  console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
  objects: { tree: "not-offered", source: "not-offered" },
  maintenance: { run: "not-offered", preview: "not-offered" },
  monitoring: { panel: "not-offered", poolStats: "not-offered" },
  testConnection: { check: "offered" },
};

/** A package's opened session whose check runs `check`, recording each step and the context each call was given. */
function sessionOf(check: (ctx: CallContext) => Promise<TestConnectionCheckAnswer>) {
  const steps: string[] = [];
  const contexts: Record<string, CallContext> = {};
  const session = {
    calls: CALLS,
    testConnectionCheck: (ctx: CallContext) => {
      steps.push("check");
      contexts.check = ctx;
      return check(ctx);
    },
    health: (ctx: CallContext) => {
      steps.push("health");
      contexts.health = ctx;
      return Promise.resolve(HEALTH);
    },
    close: () => {
      steps.push("close");
      return Promise.resolve();
    },
  } as unknown as ContractSession;
  const socketEgress = { resolve: () => Promise.reject(new Error("no dial")) } as unknown as SocketEgress;
  const open: OpenedPackageSession = { session, env: envReader([], () => undefined), socketEgress };
  return { open, steps, contexts };
}

/** A check that never answers. */
const never = (): Promise<TestConnectionCheckAnswer> => new Promise(() => undefined);

describe("a provider package's Test Connection check under its time bound", () => {
  test("a check past its time bound answers Studio's caution and its signal is aborted", async () => {
    expect(TEST_CONNECTION_CHECK_BUDGET_MS).toBe(15_000);
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const fx = sessionOf(never);
      const cautions = await core.packageCheckCautions(fx.open, engine, scrub(), ROUTE, undefined, 30);
      expect(cautions).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
      const ctx = fx.contexts.check as CallContext;
      expect(ctx.signal.aborted).toBe(true);
      expect((ctx.signal.reason as Error).name).toBe("TimeoutError");
      const lines = error.mock.calls.filter(
        ([line]) => line === "A provider package's Test Connection check did not finish",
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]?.[2]).toMatchObject({ route: ROUTE, engine: ENGINE, kind: "timed-out" });

      // Through the whole test: a success with that caution, the health read made after it, the session closed.
      error.mockClear();
      const tested = sessionOf(never);
      opened = tested.open;
      const answer = await core.testConnection(connection, engine, {}, ROUTE, { logged: false }, Date.now(), 30);
      expect(answer).toMatchObject({ success: true, message: "Connection successful" });
      expect(answer.warnings).toEqual([{ message: CHECKS_DID_NOT_FINISH }]);
      expect(tested.steps).toEqual(["check", "health", "close"]);
    } finally {
      opened = undefined;
      error.mockRestore();
    }
  });

  test("a check that fails after its stop is logged once by kind and code, with no text", async () => {
    const marker = randomUUID();
    let fail!: (error: unknown) => void;
    let logged!: () => void;
    const lateLogged = new Promise<void>((resolve) => {
      logged = resolve;
    });
    const error = spyOn(logger, "error").mockImplementation(() => undefined);
    const warn = spyOn(logger, "warn").mockImplementation((line) => {
      if (line === "A provider package's Test Connection check failed after Studio stopped waiting") logged();
    });
    try {
      const fx = sessionOf(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
      expect(await core.packageCheckCautions(fx.open, engine, scrub(), ROUTE, undefined, 30)).toEqual([
        { message: CHECKS_DID_NOT_FINISH },
      ]);
      fail(new Error(marker));
      await lateLogged;
      const lines = warn.mock.calls.filter(
        ([line]) => line === "A provider package's Test Connection check failed after Studio stopped waiting",
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]?.[1]).toEqual({ route: ROUTE, engine: ENGINE, kind: "internal", code: "INTERNAL_ERROR" });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(marker);
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  test("a check's deadline is the earlier of its bound and the test's deadline", async () => {
    const answered = (): Promise<TestConnectionCheckAnswer> => Promise.resolve({ cautions: [] });
    // A test deadline sooner than the bound: the check's deadline is the test's.
    const sooner = sessionOf(answered);
    const testDeadline = Date.now() + 5_000;
    const outer = new AbortController();
    await core.packageCheckCautions(sooner.open, engine, scrub(), ROUTE, {
      deadline: testDeadline,
      signal: outer.signal,
    });
    expect(sooner.contexts.check?.deadline).toBe(testDeadline);

    // A bound sooner than the test's deadline: the check's deadline is its bound from the call.
    const later = sessionOf(answered);
    const before = Date.now();
    await core.packageCheckCautions(
      later.open,
      engine,
      scrub(),
      ROUTE,
      { deadline: Date.now() + 60_000, signal: outer.signal },
      1_000,
    );
    const deadline = later.contexts.check?.deadline as number;
    expect(deadline).toBeGreaterThanOrEqual(before + 1_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 1_000);

    // The test's own stop: no caution, since the caller answers its own deadline error.
    const stopped = sessionOf(never);
    const stopping = new AbortController();
    const pending = core.packageCheckCautions(stopped.open, engine, scrub(), ROUTE, {
      deadline: Date.now() + 60_000,
      signal: stopping.signal,
    });
    stopping.abort(new Error("the test's deadline"));
    expect(await pending).toEqual([]);
  });

  test("a check is handed the context members the health read is handed", async () => {
    const fx = sessionOf(() => Promise.resolve({ cautions: [] }));
    opened = fx.open;
    try {
      const answer = await core.testConnection(connection, engine, {}, ROUTE, { logged: false });
      expect(answer).toMatchObject({ success: true, message: "Connection successful" });
    } finally {
      opened = undefined;
    }
    expect(fx.steps).toEqual(["check", "health", "close"]);
    const check = fx.contexts.check as CallContext;
    const health = fx.contexts.health as CallContext;
    expect(Object.keys(check).sort()).toEqual(Object.keys(health).sort());
    expect(check.env).toBe(health.env);
    expect(check.socketEgress).toBe(health.socketEgress);
    expect(check.env).toBe(fx.open.env);
    expect(check.socketEgress).toBe(fx.open.socketEgress);
  });
});
