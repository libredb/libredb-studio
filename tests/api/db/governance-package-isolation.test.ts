/**
 * Threat: one signed-in user of a governed connection reaching another user's database session through Studio's
 * shared server process (docs/SECURITY_CONTROLS.md, control 0.9), on an engine an admitted provider package serves.
 *
 * Under governance each user's requests run on a package session of their own, keyed by the session's identity
 * provider subject, so two users granted the same level on the same connection, which resolve to the same record and
 * the same credential, still never share a session, a transaction, a cancel or a disconnect. This file proves it through
 * the routes themselves: the governed `resolveServedConnection`, the real factory's editor cache and the real host core,
 * on the planted package's sessions.
 *
 * The snapshot is the real one: Studio's own loader reads it from a fake `pg` that answers a governance source's rows
 * (tests/helpers/governance/pg-fake.ts), with envelopes sealed by the test sealer to a keyring file of a fresh key, the
 * credentials generated at run time. Its one row names `acmegov`, the engine of a provider package written into a
 * scratch providers directory and admitted by Studio's boot admission (tests/helpers/package-session-fixture.ts), which
 * offers `console.cancel`, `console.transaction` and the tree and requests the database server level
 * (`governedServerLevel`), with the register row of a networked engine
 * (tests/helpers/governance/planted-engine.ts `GOVERNED_GRANTS`) that reviews the grammar it declares, and
 * GOVERNANCE_ALLOWED_ENGINES names it. Each open of the package answers a session object of its own, which records the
 * pool and the credential its open was handed, the statements it ran, the cancels it was sent and its transaction state.
 * Nothing awaits a timer: the slow statement's start resolves a promise the case waits on, and only its own session's
 * cancel settles it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ExecuteRequest, OpenContext, TransactionAnswer, TransactionRequest } from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import * as auth from "@/lib/auth";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { keyringFileOf, removeKeyringFiles, testKey } from "../../helpers/governance/keyring-file";
import { sealSecret } from "../../helpers/governance/lsb1-seal";
import { answerSnapshot, contractRow, FakePool, fakePg } from "../../helpers/governance/pg-fake";
import { GOVERNED_ENGINE, GOVERNED_GRANTS, governedServerLevel } from "../../helpers/governance/planted-engine";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const realPg = await import("pg");
mock.module("pg", () => ({ Pool: FakePool, Client: realPg.Client, types: realPg.types }));

/** A route's POST handler, called with a plain Request as the server calls it. */
type Handler = (request: Request) => Promise<Response>;
const handler = (module: { POST: unknown }): Handler => module.POST as Handler;

const queryRoute = handler(await import("@/app/api/db/query/route"));
const transactionRoute = handler(await import("@/app/api/db/transaction/route"));
const cancelRoute = handler(await import("@/app/api/db/cancel/route"));
const disconnectRoute = handler(await import("@/app/api/db/disconnect/route"));
const { clearProviderCache, getProviderCacheStats } = await import("@/lib/db/factory");
const { loadGovernanceSnapshot } = await import("@/lib/governance/snapshot");
const { closeGovernancePool } = await import("@/lib/governance/db");
const { governanceState, recordGovernanceSnapshot, resetGovernanceState } = await import("@/lib/governance/state");
const { resetGovernanceKeyring } = await import("@/lib/governance/keyring");
const { clearRateLimitState } = await import("@/lib/api/rate-limit");
const { logger } = await import("@/lib/logger");

const ISSUER = "https://idp.example.com/realms/libredb";
const ALICE: auth.UserPayload = {
  role: "user",
  username: "alice@example.com",
  idpSubject: "alice-subject",
  idpIssuer: ISSUER,
};
const BOB: auth.UserPayload = {
  role: "user",
  username: "bob@example.com",
  idpSubject: "bob-subject",
  idpIssuer: ISSUER,
};
const CAROL: auth.UserPayload = {
  role: "user",
  username: "carol@example.com",
  idpSubject: "carol-subject",
  idpIssuer: ISSUER,
};

/** The text of the statement that runs until its own session's cancel stops it. */
const SLOW_STATEMENT = "SELECT 60 AS slow";

/** One package session: what its open was handed, what it ran and was sent, and its transaction state. */
interface PlantedSession {
  readonly pool: OpenContext["pool"];
  readonly credential: { readonly user: unknown; readonly password: unknown };
  readonly runs: string[];
  readonly cancels: string[];
  state: TransactionAnswer["sessionState"];
  /** Ends the run of each run id this session is running, by run id. */
  readonly running: Map<string, (error: Error) => void>;
  closed: boolean;
}

/** Every session the package opened, oldest first. */
const sessions: PlantedSession[] = [];

/** Resolves once a slow statement started on some session; replaced for each slow run. */
let slowStarted: Promise<void> = Promise.resolve();
let startSlow: () => void = () => undefined;

/** A result of one row, as the package's execute answers it. */
function oneRow() {
  return {
    columns: [{ name: "answer" }],
    next: () => Promise.resolve({ rows: [[1]], done: true }),
    close: () => Promise.resolve(),
  };
}

const ORDERS_DEFINITION = { host: "orders.db.example.internal", port: 5432, database: "orders" };
const KEY = testKey();
const READ_CREDENTIAL = { user: "reader", password: randomUUID() };
const WRITE_CREDENTIAL = { user: "writer", password: randomUUID() };

const seal = (level: "read" | "write", credential: Readonly<Record<string, string>>) =>
  sealSecret(
    KEY.publicKey,
    { connectionId: "orders", level, engine: GOVERNED_ENGINE, definition: ORDERS_DEFINITION },
    credential,
  );

const grantRow = (subject: string, level: "read" | "write") => ({
  subject,
  connection_id: "orders",
  level,
  expires_at: null,
  downgraded: false,
  granted_at: new Date("2026-10-15T08:00:00.000Z"),
});

/** One connection, the same write grant to Alice and Bob, whose records and credentials are the same, and Carol's read. */
const SOURCE = {
  contract: [contractRow(1)],
  connections: [
    {
      connection_id: "orders",
      name: "Orders",
      engine: GOVERNED_ENGINE,
      environment: "production",
      group_name: null,
      color: null,
      definition: ORDERS_DEFINITION,
      read_secret: seal("read", READ_CREDENTIAL),
      write_secret: seal("write", WRITE_CREDENTIAL),
      mcp_enabled: false,
      updated_at: new Date("2026-10-15T08:00:00.000Z"),
    },
  ],
  grants: [
    grantRow(ALICE.idpSubject as string, "write"),
    grantRow(BOB.idpSubject as string, "write"),
    grantRow(CAROL.idpSubject as string, "read"),
  ],
  settings: [],
  revocations: [],
  canary: [],
};

const ENV: Readonly<Record<string, string | undefined>> = {
  GOVERNANCE_SOURCE: "postgres",
  GOVERNANCE_POSTGRES_URL: "postgresql://libredb_studio:example-only-url-password@db.internal:5432/libredb",
  GOVERNANCE_PRIVATE_KEYS_FILE: keyringFileOf(KEY),
  GOVERNANCE_POSTGRES_SCHEMA: undefined,
  GOVERNANCE_ALLOWED_ENGINES: GOVERNED_ENGINE,
  GOVERNANCE_REFRESH_MS: undefined,
  GOVERNANCE_MAX_STALENESS_MS: undefined,
  ALLOW_CUSTOM_CONNECTIONS: undefined,
};
const saved = new Map<string, string | undefined>();

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const GOVERNED_PACKAGE: SessionPackage = {
  name: "acme-governed-isolation",
  engine: GOVERNED_ENGINE,
  offered: ["console.cancel", "console.transaction", "objects.tree"],
  edit: governedServerLevel,
};
const providers = scratchDirectory("studio-governance-package-isolation-");

/** The snapshot the loader read in beforeAll, swapped back in fresh before every test. */
let loaded: NonNullable<ReturnType<typeof governanceState>["snapshot"]>;

beforeAll(async () => {
  setHooks(GOVERNED_ENGINE, {
    open: (ctx) => {
      const { connection, pool } = ctx as OpenContext;
      const session: PlantedSession = {
        pool,
        credential: { user: connection.user, password: connection.password },
        runs: [],
        cancels: [],
        state: "not-in-transaction",
        running: new Map(),
        closed: false,
      };
      sessions.push(session);
      return Promise.resolve({ handle: session });
    },
    close: (handle) => {
      (handle as PlantedSession).closed = true;
      return Promise.resolve();
    },
    health: () => Promise.resolve({}),
    execute: (handle, request) => {
      const session = handle as PlantedSession;
      const { statement, runId, transaction } = request as ExecuteRequest;
      session.runs.push(statement);
      if (statement.startsWith(SLOW_STATEMENT)) {
        return new Promise((_resolve, reject) => {
          session.running.set(runId as string, (error) => {
            session.running.delete(runId as string);
            reject(error);
          });
          startSlow();
        });
      }
      return Promise.resolve({
        results: [oneRow()],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
        ...(transaction === true ? { sessionState: session.state } : {}),
      });
    },
    cancel: (handle, request) => {
      const session = handle as PlantedSession;
      const { runId } = request as { runId: string };
      session.cancels.push(runId);
      const stop = session.running.get(runId);
      stop?.(providerError("cancelled", { message: "The statement was cancelled." }));
      return Promise.resolve({ cancelled: stop !== undefined });
    },
    transaction: (handle, request) => {
      const session = handle as PlantedSession;
      const { action } = request as TransactionRequest;
      if (action === "begin") session.state = "in-transaction";
      if (action === "commit" || action === "rollback") session.state = "not-in-transaction";
      return Promise.resolve(
        action === "begin" ? { sessionState: session.state, stateReported: true } : { sessionState: session.state },
      );
    },
  });
  await admitSessionPackages(providers, [GOVERNED_PACKAGE], {
    [GOVERNED_ENGINE]: { ...GOVERNED_GRANTS, grammarSha256: declaredGrammarSha256(GOVERNED_PACKAGE) },
  });
  installHostCore(createHostCore(), "test");
  for (const [name, value] of Object.entries(ENV)) {
    saved.set(name, process.env[name]);
    setEnv(name, value);
  }
  fakePg.respond = answerSnapshot(SOURCE);
  const quiet = [spyOn(logger, "info"), spyOn(logger, "warn")].map((spy) => spy.mockImplementation(() => {}));
  try {
    await loadGovernanceSnapshot();
  } finally {
    for (const spy of quiet) spy.mockRestore();
  }
  const { snapshot, failure } = governanceState();
  if (snapshot === null) throw new Error(`the governance snapshot did not load: ${failure?.detail ?? "no failure"}`);
  loaded = snapshot;
});

afterAll(async () => {
  await clearProviderCache();
  forgetHostCore();
  removeScratch(providers);
  await closeGovernancePool();
  resetGovernanceState();
  resetGovernanceKeyring();
  removeKeyringFiles();
  fakePg.reset();
  for (const [name, value] of saved) setEnv(name, value);
});

/** The session reader, answering as whoever `send` last sent a request for. */
let getSession: ReturnType<typeof spyOn>;
let readSession: ReturnType<typeof spyOn>;
const quiet: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  clearRateLimitState();
  recordGovernanceSnapshot({ ...loaded, loadedAt: Date.now() });
  getSession = spyOn(auth, "getSession").mockResolvedValue(ALICE);
  readSession = spyOn(auth, "readSession").mockImplementation(async () => {
    const s = await auth.getSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  });
  quiet.push(
    ...[spyOn(logger, "info"), spyOn(logger, "debug"), spyOn(logger, "error")].map((spy) =>
      spy.mockImplementation(() => {}),
    ),
  );
});

afterEach(() => {
  getSession.mockRestore();
  readSession.mockRestore();
  for (const spy of quiet.splice(0)) spy.mockRestore();
});

/** Sends `body` to `route` as `session`, as that user's browser would, and reads the answer. */
async function send(session: auth.UserPayload, route: Handler, body: Record<string, unknown>) {
  getSession.mockResolvedValue(session);
  clearRateLimitState();
  const response = await route(
    new Request("http://localhost/api/db/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const onOrders = (body: Record<string, unknown>) => ({ connectionId: "seed:orders", ...body });

describe("per-user isolation of a provider package's sessions under governance", () => {
  test("under governance two users of one package connection never share a session, a transaction, a cancel or a disconnect", async () => {
    // A SESSION: each user's first statement opens a package session of their own, with the owner's pool share and the
    // credential of the user's grant, and a user's next statement is served by the session they already hold.
    expect((await send(ALICE, queryRoute, onOrders({ sql: "SELECT 1" }))).status).toBe(200);
    expect((await send(BOB, queryRoute, onOrders({ sql: "SELECT 1" }))).status).toBe(200);
    expect((await send(ALICE, queryRoute, onOrders({ sql: "SELECT 1" }))).status).toBe(200);

    expect(sessions).toHaveLength(2);
    expect(getProviderCacheStats()).toEqual({ size: 2, connections: ["seed:orders", "seed:orders"] });
    const [alice, bob] = sessions as [PlantedSession, PlantedSession];
    expect(alice.pool).toMatchObject({ min: 0, max: 3 });
    expect(bob.pool).toEqual(alice.pool);
    // Both hold a write grant, so both open with the write envelope's credential.
    expect([alice.credential, bob.credential]).toEqual([WRITE_CREDENTIAL, WRITE_CREDENTIAL]);
    expect([alice.runs, bob.runs]).toEqual([["SELECT 1", "SELECT 1"], ["SELECT 1"]]);

    // A TRANSACTION: Alice's open transaction is neither seen nor joined by Bob, who begins one of his own.
    expect(await send(ALICE, transactionRoute, onOrders({ action: "begin" }))).toMatchObject({ status: 200 });
    expect([alice.state, bob.state]).toEqual(["in-transaction", "not-in-transaction"]);
    expect(await send(BOB, transactionRoute, onOrders({ action: "status" }))).toEqual({
      status: 200,
      body: { inTransaction: false, ownedByYou: false, heldByAnotherSession: false, startedAt: null },
    });
    expect((await send(BOB, queryRoute, onOrders({ sql: "SELECT 2" }))).status).toBe(200);
    expect(await send(BOB, transactionRoute, onOrders({ action: "begin" }))).toMatchObject({ status: 200 });
    expect([alice.state, bob.state]).toEqual(["in-transaction", "in-transaction"]);
    // Nothing Bob sent reached Alice's session.
    expect(alice.runs.includes("SELECT 2")).toBe(false);

    // A CANCEL: Alice's statement runs under the id her editor minted, and Bob naming that id stops nothing: his
    // cancel reaches his own session alone, which runs no such statement.
    slowStarted = new Promise<void>((resolve) => {
      startSlow = resolve;
    });
    const aliceRun = send(ALICE, queryRoute, onOrders({ sql: SLOW_STATEMENT, queryId: "alice-query" }));
    await slowStarted;
    expect([...alice.running.keys()]).toEqual(["alice-query"]);

    expect(await send(BOB, cancelRoute, onOrders({ queryId: "alice-query" }))).toEqual({
      status: 200,
      body: { cancelled: false },
    });
    expect([alice.cancels, bob.cancels]).toEqual([[], ["alice-query"]]);
    expect([...alice.running.keys()]).toEqual(["alice-query"]);

    // A DISCONNECT: Bob ends his transaction and disconnects, which closes his session and nothing of Alice's.
    expect(await send(BOB, transactionRoute, onOrders({ action: "rollback" }))).toMatchObject({ status: 200 });
    expect(await send(BOB, disconnectRoute, { connectionId: "seed:orders" })).toEqual({
      status: 200,
      body: { success: true },
    });
    expect([alice.closed, bob.closed]).toEqual([false, true]);
    expect(getProviderCacheStats()).toEqual({ size: 1, connections: ["seed:orders"] });
    expect([...alice.running.keys()]).toEqual(["alice-query"]);
    expect(alice.state).toBe("in-transaction");
    expect(await send(ALICE, transactionRoute, onOrders({ action: "status" }))).toMatchObject({
      status: 200,
      body: { inTransaction: true, ownedByYou: true, heldByAnotherSession: false },
    });

    // A READ GRANT: Carol's session is a third one, opened with the read envelope's credential.
    expect((await send(CAROL, queryRoute, onOrders({ sql: "SELECT 3" }))).status).toBe(200);
    expect(sessions).toHaveLength(3);
    expect(sessions[2]?.credential).toEqual(READ_CREDENTIAL);
    expect(sessions[2]?.runs).toEqual(["SELECT 3"]);

    // The control: Alice's own cancel reaches her statement, and her transaction commits on the session she kept.
    expect(await send(ALICE, cancelRoute, onOrders({ queryId: "alice-query" }))).toEqual({
      status: 200,
      body: { cancelled: true },
    });
    expect(await aliceRun).toMatchObject({ status: 499, body: { code: "QUERY_CANCELLED" } });
    expect(alice.cancels).toEqual(["alice-query"]);
    expect(await send(ALICE, transactionRoute, onOrders({ action: "commit" }))).toMatchObject({ status: 200 });
    expect(alice.state).toBe("not-in-transaction");
    expect(sessions).toHaveLength(3);
    expect(sessions.map(({ closed }) => closed)).toEqual([false, true, false]);
  });
});
