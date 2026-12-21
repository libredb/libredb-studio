/**
 * The agent run start (src/app/api/agent/runs/route.ts) on a server-level connection of a provider package's engine:
 * one whose engine states `connection.serverLevel`, its databases selected by the field `database`, whose grant Studio
 * holds, and which names no database (`servesCatalogSessions` in src/lib/db/catalog-scope.ts). A run there reads one database, named in `catalog`:
 * without one it is refused, and one the server session does not list is refused before the run exists
 * (`admitCatalog` in src/lib/db/factory.ts); the run is recorded with the catalog and the identity of the connection
 * naming it.
 *
 * The package is written into a scratch providers directory and admitted by Studio's boot admission
 * (tests/helpers/server-level-package.ts); the provider factory and the host core are Studio's own. The session, the
 * capability gate, the served resolve and the run service are stood in for. Nothing awaits a timer and no file mode,
 * link or line ending is read, so every platform reaches the same step.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { installHostCore } from "@/lib/provider-host/instance";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { admitSessionPackages } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import {
  isServerOpen,
  openedDatabase,
  type PlantedOpen,
  SERVER_LEVEL_ROW,
  serverConnection,
  serverLevelHooks,
  serverLevelPackage,
} from "../../helpers/server-level-package";

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "user", username: "ada" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "user", username: "ada" } })),
}));
const realGate = await import("@/lib/agent/capability-gate");
const mockAdmitAgentModel = mock(async () => ({ kind: "allowed" as const, protocol: "native" as const }));
mock.module("@/lib/agent/capability-gate", () => ({ ...realGate, admitAgentModel: mockAdmitAgentModel }));

/** The connection the start resolves to, set by each case, with the record its engine is served with. */
let resolved: EngineConnection;
const realSeed = await import("@/lib/seed/resolve-connection");
const { servedEngineRecord } = await import("@/lib/db/server-catalog");
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: mock(async () => ({ connection: resolved, engine: servedEngineRecord(resolved.type) })),
}));

/** What the run service was asked to start, in order. */
const started: Record<string, unknown>[] = [];
const mockDrive = mock(async () => undefined);
const realRuntime = await import("@/lib/agent/runtime");
mock.module("@/lib/agent/runtime", () => ({
  ...realRuntime,
  getAgentRunService: mock(async () => ({
    start: async (input: Record<string, unknown>) => {
      started.push(input);
      return {
        ...input,
        runId: "arun_server",
        status: "queued",
        workflowType: "investigation",
        workflowSource: "chosen",
        workflowReading: "unrecorded",
        autoExecute: false,
        thread: { threadId: "arun_server", steps: [], text: "" },
      };
    },
  })),
  driveAgentRun: mockDrive,
}));

const factory = await import("@/lib/db/factory");
const { POST } = await import("@/app/api/agent/runs/route");

const SERVER = "acmerunserver";
const DATABASES = ["crm", "shop"];
const providers = scratchDirectory("studio-agent-run-server-level-");
let engine: EngineRecord;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  const engines = await admitSessionPackages(providers, [serverLevelPackage("acme-run-server", SERVER)], {
    // File access confined for a caller whose file access is denied, so the run's actor, a user, opens it.
    [SERVER]: { ...SERVER_LEVEL_ROW, deniedFileAccessRefusal: null },
  });
  engine = engines.get(SERVER) as EngineRecord;
});
afterAll(async () => {
  await factory.clearProviderCache();
  removeScratch(providers);
});

let opens: PlantedOpen[];
beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  clearRateLimitState();
  started.length = 0;
  mockAdmitAgentModel.mockClear();
  mockDrive.mockClear();
  opens = serverLevelHooks(SERVER, DATABASES);
});
afterEach(async () => {
  restoreAgentModel();
  await factory.clearProviderCache();
});

/** The status and body of a plan-mode start on `connection`, with `body` merged into the request. */
async function start(connection: Record<string, unknown>, body: Record<string, unknown> = {}) {
  resolved = connection as unknown as EngineConnection;
  const response = await POST(
    createMockRequest("/api/agent/runs", {
      method: "POST",
      body: { mode: "planning", objective: "which orders are late", connectionId: connection.id, ...body },
    }),
  );
  return { status: response.status, body: await parseResponseJSON<Record<string, unknown>>(response) };
}

describe("POST /api/agent/runs on a server-level connection", () => {
  test("a run on a server-level connection requires a catalog and is refused without one", async () => {
    const connection = serverConnection(SERVER);
    const refused = await start(connection);
    expect(refused).toEqual({
      status: 400,
      body: {
        error: "This connection reaches every database on its server: name the database the run reads in catalog",
      },
    });
    expect(started).toEqual([]);
    expect(opens).toEqual([]);
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();

    // Named, the run opens, recorded with the catalog and the identity of the connection naming it.
    const opened = await start(connection, { catalog: "shop" });
    expect(opened.status).toBe(202);
    expect(opened.body.catalog).toBe("shop");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      catalog: "shop",
      connectionId: connection.id,
      connectionIdentity: connectionIdentity(
        { ...(connection as unknown as EngineConnection), database: "shop" },
        engine.connection.agentIdentityFields,
      ),
    });
    expect(started[0]?.connectionIdentity).not.toBe(
      connectionIdentity(connection as unknown as EngineConnection, engine.connection.agentIdentityFields),
    );
    // The catalog was admitted on the server session's listing, and no session opened in it at the start.
    expect(opens.map((open) => [isServerOpen(open), openedDatabase(open)])).toEqual([[true, undefined]]);
  });

  test("a run naming a catalog the server does not list is refused before the run exists", async () => {
    const refused = await start(serverConnection(SERVER), { catalog: "template1" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('"template1" is not a database this connection can open');
    expect(started).toEqual([]);
    expect(mockAdmitAgentModel).not.toHaveBeenCalled();
    expect(opens.every(isServerOpen)).toBe(true);
    expect(opens.some((open) => openedDatabase(open) === "template1")).toBe(false);
  });

  test("a catalog on a connection of the same engine that names its own database is refused, and nothing opens", async () => {
    const refused = await start(serverConnection(SERVER, { database: "crm" }), { catalog: "shop" });
    expect(refused).toEqual({
      status: 400,
      body: {
        error: "catalog names a database only on a connection that reaches a whole server, and this one names its own",
      },
    });
    expect(started).toEqual([]);
    expect(opens).toEqual([]);
  });
});
