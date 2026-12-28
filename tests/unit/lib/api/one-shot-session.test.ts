/**
 * The frame of a session opened once (`withOneShotSession` in src/lib/api/one-shot-session.ts), over the factory's real
 * one-shot open and tunnel scope, the real host core and a planted provider package whose functions record each open and
 * close. The SSH tunnel module is stood in for, recording each dial and close, so the order across the session and its
 * tunnel is one list. What Test Connection does inside the frame is held by its own tests.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { OpenContext, ProviderImpl } from "@libredb/provider-sdk/calls";
import { ConnectionError, DatabaseConfigError } from "@/lib/db/errors";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { parseGrantRegister } from "@/lib/grant-register";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { packageConnectBudget } from "@/lib/provider-host/open-context";
import { admittedFor, admittedManifest, packageRow, withFieldRules } from "../../../helpers/package-catalog";

/** Every dial, open and close, in the order they happened. */
const events: string[] = [];

mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel: async (_id: string, _tunnel: unknown, host: string, port: number) => {
    events.push("dial");
    return {
      localHost: "127.0.0.1",
      localPort: 54_321,
      remoteHost: host,
      remotePort: port,
      close: async () => {
        events.push("close tunnel");
      },
    };
  },
  closeSSHTunnel: async () => undefined,
  releaseUnopenedTunnel: async () => undefined,
  tunnelProviderOpened: () => undefined,
  getTunnelInfo: () => undefined,
}));

const { withOneShotSession } = await import("@/lib/api/one-shot-session");

const ENGINE_ID = "acmeoneshot";

/** The context of each open the package was handed. */
const contexts: OpenContext[] = [];
/** What the package's open answers, set per case. */
let answerOpen: () => Promise<unknown>;
/** Settles when the package's close was called. */
let closed: PromiseWithResolvers<void>;

const impl = {
  open: (ctx: OpenContext) => {
    events.push("open");
    contexts.push(ctx);
    return answerOpen();
  },
  close: async () => {
    events.push("close session");
    closed.resolve();
  },
  health: () => Promise.reject(new Error("no case reads health")),
  console: { execute: () => Promise.reject(new Error("no case runs a statement")) },
  monitoring: { panel: () => Promise.reject(new Error("no case reads a panel")) },
} as unknown as ProviderImpl<unknown>;

let engine: EngineRecord;

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  const planted = admittedFor("acme-one-shot", admittedManifest(ENGINE_ID, withFieldRules));
  const register = parseGrantRegister([packageRow(planted, ENGINE_ID, { sshTunnel: null })], []);
  const catalog = composeServerCatalog([{ ...planted, record: { ...planted.record, impl } }], [], register);
  engine = catalog.engines.get(ENGINE_ID) as EngineRecord;
});
afterAll(forgetHostCore);

beforeEach(() => {
  events.length = 0;
  contexts.length = 0;
  closed = Promise.withResolvers<void>();
  answerOpen = async () => ({ handle: {} });
});

/** A connection of the planted engine that passes its field rules. */
const DIRECT = {
  id: "conn-1",
  name: "Mine",
  type: ENGINE_ID,
  host: "db.local",
  port: 7001,
  user: "writer",
} as unknown as EngineConnection;

/** The same connection through an SSH tunnel. */
const TUNNELLED = {
  ...DIRECT,
  sshTunnel: {
    enabled: true,
    host: "bastion.example",
    port: 22,
    username: "jump",
    authMethod: "password",
    password: randomUUID(),
  },
} as unknown as EngineConnection;

const run = () => ({
  route: "api/test",
  failure: { logged: false },
  deadlineSentence: (budgetMs: number) => `No answer within ${budgetMs} ms.`,
  closeWarning: "The session did not close",
});

/** What `work` rejected with. */
const rejection = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );

describe("withOneShotSession", () => {
  test("the session closes once and before its tunnel, whether work answers or throws", async () => {
    const order = ["dial", "open", "close session", "close tunnel"];
    const answer = { rows: 1 };
    expect(await withOneShotSession(TUNNELLED, engine, {}, run(), async () => answer)).toBe(answer);
    expect(events).toEqual(order);

    events.length = 0;
    const thrown = new Error("work failed");
    expect(await rejection(withOneShotSession(TUNNELLED, engine, {}, run(), () => Promise.reject(thrown)))).toBe(
      thrown,
    );
    expect(events).toEqual(order);
  });

  test("a run past the engine's budget rejects with its own sentence and closes a session that arrives late", async () => {
    const late = Promise.withResolvers<unknown>();
    answerOpen = () => late.promise;
    const work = mock(async () => "worked");
    const budget = packageConnectBudget(engine);
    // The run's deadline, the engine's connect budget, ends 50 ms from now.
    const now = Date.now() - budget + 50;

    const error = await rejection(withOneShotSession(DIRECT, engine, {}, { ...run(), now }, work));

    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(`No answer within ${budget} ms.`);
    expect(events).toEqual(["open"]);
    late.resolve({ handle: {} });
    await closed.promise;
    expect(events).toEqual(["open", "close session"]);
    expect(work).not.toHaveBeenCalled();
  });

  test("a field rule refuses the connection before a tunnel or a session opens", async () => {
    const work = mock(async () => "worked");
    const noHost = { ...TUNNELLED, host: undefined } as unknown as EngineConnection;

    const error = await rejection(withOneShotSession(noHost, engine, {}, run(), work));

    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect([(error as DatabaseConfigError).message, (error as DatabaseConfigError).outcome]).toEqual([
      "Enter the host. Nothing was sent.",
      "not-sent",
    ]);
    expect(events).toEqual([]);
    expect(work).not.toHaveBeenCalled();
  });

  test("the server level reaches the package's open only where the run states it", async () => {
    await withOneShotSession(DIRECT, engine, {}, { ...run(), serverLevel: true }, async () => undefined);
    await withOneShotSession(DIRECT, engine, {}, run(), async () => undefined);

    expect(contexts.map((ctx) => [Object.hasOwn(ctx, "serverLevel"), ctx.serverLevel])).toEqual([
      [true, true],
      [false, undefined],
    ]);
  });
});
