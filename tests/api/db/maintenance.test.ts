/**
 * `POST /api/db/maintenance` on PostgreSQL, the engine its provider package serves (#3177), through the real provider
 * factory and the real host core: the package's manifest, register row and record are the committed ones, and its
 * implementation is this file's (`servingCommittedPackageOver`), whose open answers a handle, the placements the
 * connected server accepts and the engine user a case states, and whose maintenance run answers what a case states,
 * so no case dials a database. The cases pin the route's own behaviour: its checks and their order, the placement
 * gate, the audit rows and query events, the provider text it withholds, and how the host core's stops reach the
 * answer. The legacy provider's own path (its declarations read, its error classes mapped by `mapDatabaseError`, its
 * server-level catalog sessions) is deleted in M18a (backlog PP398), and its cases left this file when PostgreSQL
 * moved into its package; a package engine's maintenance beside its panels is held in
 * tests/api/db/monitoring-package-engine.test.ts.
 *
 * `@/lib/auth`, the audit buffer, the served connection resolve and the query event sink and admission gate are
 * mocked; the factory's editor and metadata opens are wrapped to record which one the route asked for, calling the
 * real functions. Nothing awaits a timer: a run a case holds signals when the package was reached.
 */
import { afterAll, beforeAll, describe, test, expect, mock, beforeEach, spyOn } from "bun:test";
import type {
  CallContext,
  MaintenanceAccepted,
  MaintenanceRunAnswer,
  MaintenanceRunRequest,
  OpenAnswer,
  OpenContext,
  ProviderImpl,
  Refinement,
} from "@libredb/provider-sdk/calls";
import { providerError } from "@libredb/provider-sdk/errors";
import { createMockRequest, parseResponseJSON } from "../../helpers/mock-next";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import {
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { admittedFor, admittedManifest } from "../../helpers/package-catalog";
import { servingCommittedPackageOver, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
import { buildQueryEvent } from "@/lib/query-events/build";
import type { QueryEventInput } from "@/lib/query-events/types";
import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { logger } from "@/lib/logger";
import { HOST_DEFECT_PREFIX } from "@/lib/provider-host/access";
import { createHostCore, type HostCore } from "@/lib/provider-host/core/host-core";
import type { MaintenanceRunRecord, MaintenanceSession } from "@/lib/provider-host/core/maintenance";
import { forgetHostCore, hostCore, installHostCore } from "@/lib/provider-host/instance";

// The route runs through the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── The package's implementation ───────────────────────────────────────────
/** A session this file's implementation opened: its number, in the order the opens ran. */
interface Handle {
  readonly opened: number;
}

let opens = 0;
/** What each open answers beside its handle: the refinement and the engine user a case states; none by default. */
const mockOpen = mock(
  async (_ctx: OpenContext, answer: Omit<OpenAnswer<Handle>, "handle">): Promise<OpenAnswer<Handle>> => ({
    handle: { opened: ++opens },
    ...answer,
  }),
);
/** The open's answer beside its handle, which a case replaces. */
let openAnswer: { refine?: Refinement; engineUser?: string } = {};
const OK: MaintenanceRunAnswer = { success: true, executionTime: 100, message: "OK" };
const mockRun = mock<
  (handle: Handle, request: MaintenanceRunRequest, ctx: CallContext) => Promise<MaintenanceRunAnswer>
>(async () => OK);
const IMPL: ProviderImpl<Handle> = {
  open: (ctx) => mockOpen(ctx, openAnswer),
  close: async () => {},
  health: () => Promise.reject(new Error("the maintenance route reads no health")),
  console: { execute: () => Promise.reject(new Error("the maintenance route sends no statement")) },
  maintenance: { run: (handle, request, ctx) => mockRun(handle, request, ctx) },
};

/** Each maintenance request the package was sent, in order. */
const runs = (): MaintenanceRunRequest[] => mockRun.mock.calls.map(([, request]) => request);
/** The session each run was sent on, by the number of its open. */
const ranOn = (): number[] => mockRun.mock.calls.map(([handle]) => handle.opened);

/**
 * The placements the connected server accepts for each operation named, as an open's refinement: one named with
 * neither placement is withdrawn, and one left out keeps its declared placements, as PostgreSQL's own probe leaves
 * `kill` out.
 */
function accepting(placements: Readonly<Record<string, { perEntity: boolean; global: boolean }>>): Refinement {
  return {
    maintenance: Object.entries(placements).map(([operation, { perEntity, global }]) => ({
      operation: operation as MaintenanceAccepted["operation"],
      perEntity,
      global,
    })),
  };
}

// ─── The catalog: the committed PostgreSQL package over the implementation above ─
let fileCatalog: ServerCatalog;
beforeAll(async () => {
  fileCatalog = await servingCommittedPackageOver("provider-postgres", IMPL as ProviderImpl<unknown>);
  installServerCatalog(fileCatalog);
});
afterAll(forgetServerCatalog);

// ─── Mock getSession for auth ───────────────────────────────────────────────
const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

// ─── Mock audit buffer ──────────────────────────────────────────────────────
const mockAuditPush = mock((_event?: unknown) => ({
  id: "1",
  timestamp: new Date().toISOString(),
  type: "maintenance",
  action: "VACUUM",
  target: "all",
  user: "admin",
  result: "success" as const,
}));

// ─── Mock dependencies BEFORE importing route ───────────────────────────────
mock.module("@/lib/auth", () => ({
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
  signJWT: mock(async () => "mock-token"),
  verifyJWT: mock(async () => null),
  login: mock(async () => {}),
  logout: mock(async () => {}),
}));

mock.module("@/lib/seed/resolve-connection", () => {
  class SeedConnectionError extends Error {
    constructor(
      message: string,
      public statusCode: number,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  const connectionOfBody = mock(async (body: Record<string, unknown>) => {
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    return body.connection;
  });
  return {
    // The served resolve the route reads: the same resolution, with the record of the resolved type's engine as the
    // server catalog holds it, and its refusal of a type it does not serve.
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

mock.module("@/lib/audit", () => ({
  getServerAuditBuffer: () => ({ push: mockAuditPush }),
  // The route calls emitAuditEvent (the sanitizing boundary), not buffer.push, directly. This
  // delegates to the same push mock the test suite already exercises, so no assertion elsewhere
  // needs to change target.
  emitAuditEvent: (event: Record<string, unknown>) => mockAuditPush(event as never),
  AuditRingBuffer: class {},
  loadAuditFromStorage: () => [],
  saveAuditToStorage: () => {},
}));

// ─── The factory's opens, recorded around the real ones ─────────────────────
/**
 * Which of the factory's opens the route asked for, in order, around the real functions: the editor's session or the
 * record's metadata session. Each real function is held before its module is mocked: a mocked module's namespace
 * object answers the mock, so a delegate read through it would call itself.
 */
const asked: ("editor" | "metadata")[] = [];
const realFactory = { ...(await import("@/lib/db/factory")) };
const openEditorSession = realFactory.getOrCreateEditorSession;
const openMetadataSession = realFactory.getOrCreateMetadataSession;
const unreached = () => Promise.reject(new Error("the legacy provider's open was reached"));
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  getOrCreateProvider: unreached,
  getOrCreateEditorSession: (...args: Parameters<typeof openEditorSession>) => {
    asked.push("editor");
    return openEditorSession(...args);
  },
  getOrCreateMetadataSession: (...args: Parameters<typeof openMetadataSession>) => {
    asked.push("metadata");
    return openMetadataSession(...args);
  },
}));

// ─── Mock the query event sink and the admission gate (docs/GOVERNANCE.md#query-events) ───
// The recorder captures each event the route describes, and a test builds its row with the real builder. The gate
// admits by default, which is what it does with governance off; a test makes it refuse.
const mockRecordQueryEvent = mock((_input: QueryEventInput) => {});
const mockAdmitQueryExecution = mock(() => {});
const realSink = { ...(await import("@/lib/query-events/sink")) };
mock.module("@/lib/query-events/sink", () => ({ ...realSink, recordQueryEvent: mockRecordQueryEvent }));
mock.module("@/lib/query-events/admission", () => ({ admitQueryExecution: mockAdmitQueryExecution }));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/maintenance/route");
const { SeedConnectionError } = await import("@/lib/seed/resolve-connection");
const { clearProviderCache } = await import("@/lib/db/factory");
afterAll(clearProviderCache);

// ─── Helpers ────────────────────────────────────────────────────────────────
const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

/** Every case starts with no session open, the implementation's default answers and nothing recorded. */
async function freshState(): Promise<void> {
  await clearProviderCache();
  clearRateLimitState();
  asked.length = 0;
  openAnswer = {};
  mockOpen.mockClear();
  mockRun.mockReset();
  mockRun.mockImplementation(async () => OK);
  mockGetSession.mockReset();
  mockGetSession.mockImplementation(
    async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
  );
  mockAuditPush.mockClear();
  mockRecordQueryEvent.mockClear();
  mockAdmitQueryExecution.mockReset();
}

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("POST /api/db/maintenance", () => {
  beforeEach(freshState);

  test.each<[string, string]>([
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "7"],
    ["text that is not JSON", "{"],
  ])("a body that is %s answers 400 with a fixed sentence and opens no session", async (_label, raw) => {
    const res = await POST(
      new Request("http://localhost:3000/api/db/maintenance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON<{ error: string }>(res)).toEqual({ error: "Invalid request body" });
    expect(mockOpen).not.toHaveBeenCalled();
  });

  test("an error that holds the connection's credential keeps its status and code and holds none of it", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    const send = () =>
      POST(createMockRequest("/api/db/maintenance", { method: "POST", body: { type: "vacuum", connection } }) as never);
    mockRun.mockImplementationOnce(async () => {
      throw providerError("query", { message: `at or near ${password}: syntax error`, sqlState: "42601" });
    });
    const withheld = await send();
    const body = await parseResponseJSON<Record<string, unknown>>(withheld);
    expect(withheld.status).toBe(400);
    expect(body).toMatchObject({ code: "QUERY_ERROR" });
    expect(JSON.stringify(body)).not.toContain(password);

    mockRun.mockImplementationOnce(async () => {
      throw providerError("query", { message: "at or near vacuum: syntax error", sqlState: "42601" });
    });
    const clean = await send();
    expect(clean.status).toBe(400);
    expect(await parseResponseJSON(clean)).toMatchObject({
      code: "QUERY_ERROR",
      error: "at or near vacuum: syntax error",
    });
  });

  test("a maintenance message that holds the connection's credential answers the withheld sentence, and a clean message and the rows as the package answered them", async () => {
    const password = crypto.randomUUID();
    const connection = { ...validConnection, password };
    const send = () =>
      POST(createMockRequest("/api/db/maintenance", { method: "POST", body: { type: "vacuum", connection } }) as never);
    mockRun.mockResolvedValueOnce({ success: false, executionTime: 3, message: `ERR invalid password ${password}` });
    const withheld = await send();
    const body = await parseResponseJSON<Record<string, unknown>>(withheld);
    expect(withheld.status).toBe(200);
    expect(body).toEqual({ success: false, executionTime: 3, message: PROVIDER_TEXT_WITHHELD });
    expect(JSON.stringify(body)).not.toContain(password);

    const clean = { success: true, executionTime: 2, message: "VACUUM completed" };
    mockRun.mockResolvedValueOnce(clean);
    expect(await parseResponseJSON(await send())).toEqual(clean);

    const read = {
      success: true,
      executionTime: 1,
      message: "INFO read 1 line",
      rows: [{ section: "server", key: "server_version", value: "17.2" }],
      fields: ["section", "key", "value"],
    };
    mockRun.mockResolvedValueOnce(read);
    expect(await parseResponseJSON(await send())).toEqual(read);
  });

  test("admin with valid params returns maintenance result", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ success: boolean; executionTime: number; message: string }>(res);

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.executionTime).toBe(100);
    expect(data.message).toBe("OK");
  });

  // #772: the wire contract carries the table's container beside its target, and the route
  // passes it through untouched. Reading only `target` was the whole defect - every provider
  // then had to guess a namespace from a bare name.
  test("passes the container through to the package", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", container: "reporting", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(runs()).toEqual([{ operation: "vacuum", target: "users", container: "reporting" }]);
  });

  // #1091 review: the audit row recorded only `target`, so `app.orders` and `public.orders`
  // logged identically. The container is what tells them apart.
  test("the audit event records the container beside the target", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "orders", container: "app", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.target).toBe("orders");
    expect(event.container).toBe("app");
  });

  test("a whole-database request records no container, and the target keeps its `all` fallback", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.target).toBe("all");
    expect(event.container).toBeUndefined();
  });

  test("a request with no container reaches the package with none", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    await POST(req as never);

    expect(runs()).toEqual([{ operation: "vacuum", target: "users" }]);
  });

  // #1091 review: a non-string container used to reach the provider, where it failed as
  // `identifier.replace is not a function` - a 500 for what is a malformed request. The route
  // answers 400 and runs nothing.
  test.each<[string, unknown]>([
    ["an object", { schema: "app" }],
    ["a number", 7],
    ["an array", ["app"]],
    ["null", null],
    ["false", false],
  ])("a non-string container (%s) answers 400 and runs nothing", async (_label, container) => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", container, connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("container");
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  // A non-string target reached the provider the same way, where a number failed as
  // `identifier.replace is not a function` (a 500 quoting provider source), and the audit row
  // recorded the serialized value. The route answers 400, opens no session and records nothing.
  test.each<[string, unknown]>([
    ["an object", { name: "users" }],
    ["a number", 7],
    ["an array", ["users"]],
    ["null", null],
    ["false", false],
  ])("a non-string target (%s) answers 400 and runs nothing", async (_label, target) => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target, connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(400);
    expect(await parseResponseJSON<{ error: string }>(res)).toEqual({
      error: `"target" must be a string naming the object to run against`,
    });
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  test("an empty-string container is a container the caller omitted, not a malformed one", async () => {
    // The same reading `target: ""` gets below: a falsy string is the absence of the field.
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", container: "", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(runs()).toEqual([{ operation: "vacuum", target: "users" }]);
  });

  // Threat: the run has already completed by the time emitAuditEvent runs (see the route's
  // own comment). Before this fix, a broken audit sink shared the operation's try/catch, so a
  // throw here would 500 a client that must not be told to retry an operation - possibly a
  // destructive one, like "kill" - that already succeeded.
  test("a broken audit sink does not turn a completed maintenance operation into a 500", async () => {
    mockAuditPush.mockImplementationOnce(() => {
      throw new Error("audit sink unavailable");
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ success: boolean; executionTime: number; message: string }>(res);

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.message).toBe("OK");
  });

  // The audit log is where an operator reconstructs what was done to a database, so a
  // refusal recorded as a completed operation is worse than no record: `success: false`
  // on an HTTP 200 is the ordinary answer for a target the engine would not touch.
  test("an operation the engine refused is audited as a failure, not as success", async () => {
    mockRun.mockImplementation(async () => ({
      success: false,
      executionTime: 3,
      message: 'VACUUM failed: relation "missing" does not exist',
    }));

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "missing", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ success: boolean }>(res);

    // Still a 200: the request was well formed and the statement reached the engine. What
    // the engine answered travels in the body, and in the audit row.
    expect(res.status).toBe(200);
    expect(data.success).toBe(false);
    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    expect((mockAuditPush.mock.calls[0]![0] as { result: string }).result).toBe("failure");
  });

  test("non-admin user returns 403", async () => {
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "user" }),
    );

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(403);
    expect(data.error).toContain("Unauthorized");
  });

  // Threat: a role denial that leaves no trace. An authenticated caller probing for a role it does
  // not hold was invisible in the one channel this project treats as authoritative.
  test("non-admin denial emits permission_denied with reason insufficient_role", async () => {
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "bob" }),
    );

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0][0] as Record<string, unknown>;
    expect(event.type).toBe("permission_denied");
    expect(event.reason).toBe("insufficient_role");
    expect(event.user).toBe("bob");
    expect(event.target).toBe("POST /api/db/maintenance");
  });

  test("a broken audit sink does not turn the role denial into a 500", async () => {
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "user", username: "bob" }),
    );
    mockAuditPush.mockImplementationOnce(() => {
      throw new Error("audit sink unavailable");
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(403);
  });

  // Guarded by guardRoute now: an unauthenticated caller is rejected at the session check,
  // before the route's own admin-role check ever runs, so this is 401 ("not authenticated"),
  // distinct from "non-admin user returns 403" above ("authenticated but forbidden").
  test("no session returns 401", async () => {
    mockGetSession.mockImplementation(async () => null);

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(401);
    expect(data.error).toContain("Authentication required");
  });

  test("missing connection returns 400", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users" },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("required");
  });

  test("missing type returns 400", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("Maintenance type is required");
  });

  test("a server that accepts no maintenance refuses the operation after connect", async () => {
    openAnswer = {
      refine: accepting({
        vacuum: { perEntity: false, global: false },
        analyze: { perEntity: false, global: false },
        reindex: { perEntity: false, global: false },
        kill: { perEntity: false, global: false },
      }),
    };

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    // The record offers vacuum on PostgreSQL, so the refusal comes from the connected server, after connect.
    expect(res.status).toBe(400);
    expect(data.code).toBe("FACET_NOT_OFFERED");
    expect(data.error).toBe(
      '"vacuum" is not a maintenance operation the PostgreSQL server this connection reaches accepts, which accepts none; nothing was run.',
    );
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockRun).not.toHaveBeenCalled();
  });

  test("unsupported operation type returns 400", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "optimize", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.code).toBe("FACET_NOT_OFFERED");
    expect(data.error).toBe(
      '"optimize" is not a maintenance operation LibreDB Studio offers on PostgreSQL, which offers vacuum, analyze, reindex, kill; no connection was opened and nothing was run.',
    );
    expect(mockOpen).not.toHaveBeenCalled();
  });

  // FND-4: the record's maintenance list is read before any session opens, so an operation the engine does not offer
  // opens no session, no SSH tunnel and no connection, and is refused by name. The engine is a planted package engine
  // whose declaration offers no maintenance.
  test("an operation the engine does not offer is refused FACET_NOT_OFFERED by name before any session opens", async () => {
    const id = "acmemaintnone";
    const catalog = composeServerCatalog(
      [admittedFor("acme-maint-none", admittedManifest(id))],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const displayName = catalog.engines.get(id)?.displayName;
    const res = await withCatalogInPlaceOf(
      () => fileCatalog,
      catalog,
      () =>
        POST(
          createMockRequest("/api/db/maintenance", {
            method: "POST",
            body: { type: "vacuum", connection: { ...validConnection, type: id } },
          }) as never,
        ),
    );
    const data = await parseResponseJSON<{
      error: string;
      code: string;
      statusCode: number;
      kind: string;
      outcome: string;
    }>(res);

    expect(res.status).toBe(400);
    expect(data).toEqual({
      error: `"vacuum" is not a maintenance operation LibreDB Studio offers on ${displayName}, which offers none; no connection was opened and nothing was run.`,
      code: "FACET_NOT_OFFERED",
      statusCode: 400,
      kind: "not-offered",
      outcome: "not-sent",
    });
    expect(asked).toEqual([]);
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
    expect(mockRecordQueryEvent).not.toHaveBeenCalled();
  });

  test("an operation the connected server does not accept is refused FACET_NOT_OFFERED after connect, naming what it accepts", async () => {
    // YugabyteDB's shape: a PostgreSQL wire server that accepts no REINDEX, narrowed at connect.
    openAnswer = {
      refine: accepting({
        vacuum: { perEntity: true, global: true },
        analyze: { perEntity: true, global: true },
        reindex: { perEntity: false, global: false },
      }),
    };

    const res = await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type: "reindex", target: "users", connection: validConnection },
      }) as never,
    );
    const data = await parseResponseJSON<{ error: string; code: string; outcome: string }>(res);

    expect(res.status).toBe(400);
    expect(data.code).toBe("FACET_NOT_OFFERED");
    expect(data.outcome).toBe("not-sent");
    expect(data.error).toBe(
      '"reindex" is not a maintenance operation the PostgreSQL server this connection reaches accepts, which accepts vacuum, analyze, kill; nothing was run.',
    );
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  test.each<[string, unknown]>([
    ["the number 5", 5],
    ["true", true],
    ["an object", {}],
    ["an array", []],
  ])("a type that is not text is refused with a fixed sentence before any session opens: %s", async (_label, type) => {
    const res = await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type, target: "users", connection: validConnection },
      }) as never,
    );

    expect(res.status).toBe(400);
    expect(await parseResponseJSON<{ error: string }>(res)).toEqual({
      error: '"type" must be a string naming a maintenance operation',
    });
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
  });

  test("a connection whose type names no provider is refused PROVIDER_UNKNOWN before any session opens", async () => {
    const res = await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type: "vacuum", connection: { ...validConnection, type: "acmefoo" } },
      }) as never,
    );
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.code).toBe("PROVIDER_UNKNOWN");
    expect(data.error).toBe('No provider for the connection type "acmefoo" is installed in this LibreDB Studio.');
    expect(asked).toEqual([]);
  });

  // ─── U20: the route gates on WHAT an operation can be pointed at ──────────
  //
  // The maintenance list says only that an operation EXISTS on this engine; each spec also
  // says what KIND of target it takes, and both UI surfaces already gate on
  // `maintenanceControl`. The route did not, so a caller reaching the API directly bypassed the
  // only declaration that says a target is meaningless here. The U20 backlog entry reports that
  // gap from a live SQLite run: POST {type:"vacuum", target:"users"} answered 200 and vacuumed
  // the whole file - the reading `perEntity: false` exists to withhold.
  //
  // These tests measure the status code and the message, not that run: the placements below are
  // the ones a connected server's refinement accepts, so what is asserted is that the route
  // refuses the request the session's maintenance says is meaningless and attempts nothing.
  const narrowedPlacements = () =>
    accepting({
      // A whole-database vacuum only, which ignores a target entirely.
      vacuum: { perEntity: false, global: true },
      analyze: { perEntity: true, global: true },
      // A reindex of one table at a time, with no whole-database form.
      reindex: { perEntity: true, global: false },
    });

  test("an operation that takes no target refuses a request that names one", async () => {
    openAnswer = { refine: narrowedPlacements() };

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string; success?: boolean }>(res);

    expect(res.status).toBe(400);
    // The declaration's own wording for the control, and what it does accept.
    expect(data.error).toContain("Vacuum Table");
    expect(data.error).toContain("whole database");
    // A client error, not a maintenance verdict: no `success` field for a caller to
    // read as "the engine refused the work".
    expect(data.success).toBeUndefined();
    // Nothing was attempted, so nothing may be recorded as done.
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  test("an operation that requires a target refuses a request without one", async () => {
    openAnswer = { refine: narrowedPlacements() };

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "reindex", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("Reindex Table");
    expect(data.error).toContain("target");
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  test("an empty target string reads as the whole-database form, not as a target", async () => {
    openAnswer = { refine: narrowedPlacements() };

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "", connection: validConnection },
    });

    const res = await POST(req as never);

    // Same reading the audit row below already uses (`target || "all"`).
    expect(res.status).toBe(200);
    expect(runs()).toEqual([{ operation: "vacuum" }]);
  });

  test("a target an operation does accept still runs", async () => {
    openAnswer = { refine: narrowedPlacements() };

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "analyze", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(mockAuditPush).toHaveBeenCalledTimes(1);
  });

  // PostgreSQL declares `kill` `perEntity: false, global: false`: its target is a backend's
  // pid, which no table row and no whole-database card can supply. Both halves false therefore
  // does NOT mean "takes no target" - it means the target comes from somewhere neither placement
  // describes (the Sessions panel), so the placement gate has nothing to say and must not refuse it.
  test("kill keeps its session-id target, which neither placement describes", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "kill", target: "4711", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(runs()).toEqual([{ operation: "kill", target: "4711" }]);
    expect((mockAuditPush.mock.calls[0]![0] as { type: string }).type).toBe("kill_session");
  });

  // A session whose open measured no placements keeps the declaration's, which offers vacuum on a row and whole.
  test("a session whose server narrowed nothing accepts a target as declared", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(200);
    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  // #1387: the engine refusing the statement is the engine's answer, not Studio failing: a package raises it as a
  // query error with the engine's sentence, which the route answers 400 in the words PostgreSQL's register row grants.
  test("a run the engine refused as a statement error answers 400 QUERY_ERROR with the engine's own message", async () => {
    const message = "REINDEX not supported yet";
    mockRun.mockImplementation(async () => {
      throw providerError("query", { message, sqlState: "0A000" });
    });

    const res = await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type: "vacuum", connection: validConnection },
      }) as never,
    );
    const data = await parseResponseJSON<{ error: string; code: string }>(res);

    expect(res.status).toBe(400);
    expect(data.code).toBe("QUERY_ERROR");
    expect(data.error).toBe(message);
  });

  // #1091 review (R04 G8): a run that threw left no audit event at all, so the log an
  // operator reconstructs a database's history from had no line for an operation that may have
  // reached the engine before it failed. The row is the success row's shape with a closed reason
  // and the time the call took, and it never carries the thrown message.
  test("a maintenance run that throws is audited as a failure with a closed reason", async () => {
    mockRun.mockImplementation(async () => {
      throw providerError("database", { message: "Internal maintenance failure" });
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "orders", container: "app", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.type).toBe("maintenance");
    expect(event.action).toBe("VACUUM");
    expect(event.target).toBe("orders");
    expect(event.container).toBe("app");
    expect(event.connectionName).toBe("Test DB");
    expect(event.user).toBe("admin");
    expect(event.result).toBe("failure");
    expect(event.reason).toBe("maintenance_execution_failed");
    expect(typeof event.duration).toBe("number");
    expect(JSON.stringify(event)).not.toContain("Internal maintenance failure");
  });

  test("a thrown whole-database run is audited with the `all` target and no container", async () => {
    mockRun.mockImplementation(async () => {
      throw providerError("database", { message: "Internal maintenance failure" });
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", connection: { ...validConnection, name: "" } },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.target).toBe("all");
    expect(event.container).toBeUndefined();
    expect(event.connectionName).toBe("testdb");
  });

  test("a thrown kill is audited as a kill_session failure", async () => {
    mockRun.mockImplementation(async () => {
      throw providerError("database", { message: "backend already gone" });
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "kill", target: "4711", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.type).toBe("kill_session");
    expect(event.action).toBe("KILL");
    expect(event.target).toBe("4711");
    expect(event.result).toBe("failure");
  });

  // A broken sink must not replace the operation's own failure with its own: the caller still
  // reads the run's failure, not a 500 about the audit log.
  test("a broken audit sink does not change the answer for a thrown run", async () => {
    mockRun.mockImplementation(async () => {
      throw providerError("query", { message: "relation does not exist" });
    });
    mockAuditPush.mockImplementationOnce(() => {
      throw new Error("audit sink unavailable");
    });

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);
    const data = await parseResponseJSON<{ error: string }>(res);

    expect(res.status).toBe(400);
    expect(data.error).toContain("relation does not exist");
    expect(data.error).not.toContain("audit sink");
  });

  // The closed reason names a thrown run and nothing else: a completed run, and one the engine
  // refused in its own answer, carry no reason, so the three stay apart in the log.
  test.each<[string, boolean]>([
    ["a completed run", true],
    ["a run the engine refused", false],
  ])("%s carries no reason", async (_label, success) => {
    mockRun.mockImplementation(async () => ({ success, executionTime: 1, message: "done" }));

    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "vacuum", target: "users", connection: validConnection },
    });

    await POST(req as never);

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    expect((mockAuditPush.mock.calls[0]![0] as Record<string, unknown>).reason).toBeUndefined();
  });

  // Refusals the route decides before calling the package are not maintenance runs and write no
  // maintenance row, thrown or otherwise.
  test("a request refused before the package is called writes no maintenance row", async () => {
    const req = createMockRequest("/api/db/maintenance", {
      method: "POST",
      body: { type: "optimize", target: "users", connection: validConnection },
    });

    const res = await POST(req as never);

    expect(res.status).toBe(400);
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();
  });

  // The session is opened from the connection the request resolved, so the posted readOnly reaches the open: PostgreSQL's
  // record enforces no read-only mode, so the open refuses it, not-sent, before the package is asked anything.
  test("the posted readOnly reaches the session's open, which refuses it on an engine that enforces none", async () => {
    const send = (connection: Record<string, unknown>) =>
      POST(
        createMockRequest("/api/db/maintenance", {
          method: "POST",
          body: { type: "vacuum", target: "users", connection },
        }) as never,
      );

    const readOnly = await send({ ...validConnection, readOnly: true });
    expect(readOnly.status).toBe(400);
    expect(await parseResponseJSON(readOnly)).toMatchObject({ code: "CONFIG_ERROR", outcome: "not-sent" });
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockAuditPush).not.toHaveBeenCalled();

    // The control: the same request on the connection without readOnly opens its session and runs.
    expect((await send(validConnection)).status).toBe(200);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0]?.[0].policy.refuseWrites).toBe(false);
  });

  // Spec 3.11: every row this route writes names the engine principal, where the session's open answered one.
  test.each<[string, () => void, "success" | "failure"]>([
    ["a completed run", () => {}, "success"],
    [
      "a run the engine refused",
      () => {
        mockRun.mockImplementation(async () => ({ success: false, executionTime: 1, message: "refused" }));
      },
      "failure",
    ],
    [
      "a run that throws",
      () => {
        mockRun.mockImplementation(async () => {
          throw providerError("database", { message: "Internal maintenance failure" });
        });
      },
      "failure",
    ],
  ])("%s writes the engine principal on its row", async (_label, arrange, result) => {
    openAnswer = { engineUser: "app_maintainer" };
    arrange();
    await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type: "vacuum", target: "orders", container: "app", connection: validConnection },
      }) as never,
    );

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    const event = mockAuditPush.mock.calls[0]![0] as Record<string, unknown>;
    expect(event.engineUser).toBe("app_maintainer");
    expect(event.result).toBe(result);
  });

  test("a session whose open names no engine user writes a row with no such key", async () => {
    await POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { type: "vacuum", target: "orders", connection: validConnection },
      }) as never,
    );

    expect(mockAuditPush).toHaveBeenCalledTimes(1);
    expect(Object.hasOwn(mockAuditPush.mock.calls[0]![0] as object, "engineUser")).toBe(false);
  });

  describe("governance query events", () => {
    const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
    /** A governed connection as `resolveServedConnection` hands it out: the `seed:` id and the level of its credential. */
    const governedConnection = { ...validConnection, id: "seed:orders", grantLevel: "write" };

    beforeEach(() => {
      mockGetSession.mockImplementation(
        async () =>
          ({ role: "admin", username: "ada", idpSubject: SUBJECT, idpIssuer: "https://idp.example.test" }) as {
            role: string;
            username: string;
          },
      );
    });

    const recorded = (): QueryEventInput[] => mockRecordQueryEvent.mock.calls.map(([input]) => input);
    const maintenance = (body: Record<string, unknown>) =>
      POST(
        createMockRequest("/api/db/maintenance", {
          method: "POST",
          body: { connection: governedConnection, ...body },
        }) as never,
      );

    test("governance: one maintenance event per action with its status", async () => {
      expect((await maintenance({ type: "vacuum", target: "orders" })).status).toBe(200);
      // The engine's verdict, not the request's: a run the engine would not do is an error.
      mockRun.mockImplementationOnce(async () => ({ success: false, executionTime: 1, message: "refused" }));
      expect((await maintenance({ type: "analyze" })).status).toBe(200);
      // A run that threw may have reached the engine, so it is recorded too.
      mockRun.mockImplementationOnce(async () => {
        throw providerError("query", { message: 'relation "orders" does not exist' });
      });
      expect((await maintenance({ type: "reindex", target: "orders" })).status).toBe(400);

      expect(recorded().map(({ source, status }) => [source, status])).toEqual([
        ["maintenance", "success"],
        ["maintenance", "error"],
        ["maintenance", "error"],
      ]);
      expect(mockAdmitQueryExecution).toHaveBeenCalledTimes(3);

      const row = buildQueryEvent(
        recorded()[0]!,
        { statementCapture: "full", maxStatementBytes: 4096 },
        { studioInstance: "libredb-studio" },
      );
      expect(row).toMatchObject({
        source: "maintenance",
        status: "success",
        subject: SUBJECT,
        username: "ada",
        session_role: "admin",
        connection_id: "orders",
        connection_name: "Test DB",
        engine: "postgres",
        access_level: "write",
        // The package builds the statement inside its run, so the route has no text to record.
        statement: null,
        statement_type: "OTHER",
        error_code: null,
      });
    });

    test("governance: refuse mode answers 503 AUDIT_UNAVAILABLE before the action runs and records a refused event", async () => {
      mockAdmitQueryExecution.mockImplementationOnce(() => {
        throw Object.assign(new SeedConnectionError("Query execution is unavailable", 503), {
          code: "AUDIT_UNAVAILABLE",
        });
      });

      const res = await maintenance({ type: "vacuum", target: "orders" });

      expect(res.status).toBe(503);
      expect((await parseResponseJSON<{ code: string }>(res)).code).toBe("AUDIT_UNAVAILABLE");
      expect(mockRun).not.toHaveBeenCalled();
      expect(mockAuditPush).not.toHaveBeenCalled();
      expect(recorded()).toHaveLength(1);
      expect(recorded()[0]).toMatchObject({
        source: "maintenance",
        status: "refused",
        errorCode: "AUDIT_UNAVAILABLE",
        statement: null,
        connection: { id: "seed:orders", engine: "postgres", accessLevel: "write" },
      });
    });

    test("a request refused before the action is admitted records nothing", async () => {
      const res = await maintenance({ type: "optimize", target: "orders" });

      expect(res.status).toBe(400);
      expect(mockAdmitQueryExecution).not.toHaveBeenCalled();
      expect(recorded()).toEqual([]);
    });
  });
});

describe("what the maintenance route answers today, which the host core keeps", () => {
  /** Each kind a package raises, and the status, code and retry hint its answer carries. */
  const PACKAGE_ERRORS: readonly {
    readonly kind: "query" | "connection" | "timeout" | "pool-exhausted" | "permission";
    readonly status: number;
    readonly code: string;
  }[] = [
    { kind: "query", status: 400, code: "QUERY_ERROR" },
    { kind: "connection", status: 503, code: "CONNECTION_ERROR" },
    { kind: "timeout", status: 504, code: "TIMEOUT_ERROR" },
    { kind: "pool-exhausted", status: 503, code: "POOL_EXHAUSTED" },
    { kind: "permission", status: 403, code: "PERMISSION_DENIED" },
  ];

  beforeEach(freshState);

  function post(body: Record<string, unknown>): Promise<Response> {
    return POST(
      createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: { connection: validConnection, ...body },
      }) as never,
    );
  }

  test("a run's package error answers by its kind, with its code, kind and outcome", async () => {
    for (const raised of PACKAGE_ERRORS) {
      const text = `refused ${crypto.randomUUID()}`;
      mockRun.mockImplementation(async () => {
        throw providerError(raised.kind, { message: text });
      });

      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each answer is its own error's.
      const response = await post({ type: "vacuum", target: "users", container: "app" });
      // oxlint-disable-next-line no-await-in-loop -- the answer of the request above.
      const body = await parseResponseJSON<Record<string, unknown>>(response);

      expect([raised.kind, response.status]).toEqual([raised.kind, raised.status]);
      expect([raised.kind, body]).toEqual([
        raised.kind,
        expect.objectContaining({ code: raised.code, statusCode: raised.status, kind: raised.kind }),
      ]);
    }
  });

  test("the package is asked once with the operation, the target the request names, none for an empty one, and the container, and the answer is its result", async () => {
    const result = {
      success: true,
      executionTime: 7,
      message: `vacuumed ${crypto.randomUUID()}`,
      rows: [{ section: "server", key: "uptime", value: 12 }],
      fields: ["section", "key", "value"],
    };
    const calls: [Record<string, unknown>, MaintenanceRunRequest][] = [
      [
        { type: "vacuum", target: "users", container: "app" },
        { operation: "vacuum", target: "users", container: "app" },
      ],
      [{ type: "vacuum", target: "" }, { operation: "vacuum" }],
      [
        { type: "kill", target: "4711" },
        { operation: "kill", target: "4711" },
      ],
    ];

    for (const [body, request] of calls) {
      mockRun.mockReset();
      mockRun.mockImplementation(async () => result);

      // oxlint-disable-next-line no-await-in-loop -- one request at a time, so each call is its own request's.
      const response = await post(body);
      // oxlint-disable-next-line no-await-in-loop -- the answer of the request above.
      const answer = await parseResponseJSON<Record<string, unknown>>(response);

      expect([body, response.status]).toEqual([body, 200]);
      expect([body, runs()]).toEqual([body, [request]]);
      expect([body, answer]).toEqual([body, result]);
    }
  });
});

describe("the maintenance route on the host core", () => {
  beforeEach(freshState);

  /** A maintenance request whose signal is `signal`, as a browser that may leave sends it. */
  function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return POST(
      new Request("http://localhost:3000/api/db/maintenance", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connection: validConnection, ...body }),
        ...(signal === undefined ? {} : { signal }),
      }) as never,
    );
  }

  /** Runs `body` with a core `make` builds around the real one installed, then puts the real one back. */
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

  /** The audit rows the route wrote. */
  const auditRows = () => mockAuditPush.mock.calls.map((call) => call[0] as Record<string, unknown>);

  test("the route opens a session once, after its own checks, and none for a request it refuses", async () => {
    mockGetSession.mockImplementationOnce(async () => ({ role: "user", username: "user" }));
    const refused = [
      await post({ type: "vacuum" }),
      await POST(
        new Request("http://localhost:3000/api/db/maintenance", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "[]",
        }) as never,
      ),
      await post({ type: "optimize" }),
    ];

    expect(refused.map((response) => response.status)).toEqual([403, 400, 400]);
    expect(asked).toEqual([]);
    expect(mockOpen).not.toHaveBeenCalled();

    const response = await post({ type: "vacuum", target: "users", container: "app" });

    expect(response.status).toBe(200);
    expect(asked).toEqual(["editor"]);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0]?.[0].connection).toMatchObject({ host: "localhost", database: "testdb" });
  });

  test("a run whose request leaves while the package runs answers 499 at once, outcome unknown, and is audited as an unknown outcome", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const pending = Promise.withResolvers<never>();
    const reached = Promise.withResolvers<void>();
    mockRun.mockImplementation(() => {
      reached.resolve();
      return pending.promise;
    });
    const caller = new AbortController();
    try {
      const answering = post({ type: "vacuum", target: "users", container: "app" }, caller.signal);
      await reached.promise;
      caller.abort(new DOMException("The request went away.", "AbortError"));
      const response = await answering;
      const body = await parseResponseJSON<Record<string, unknown>>(response);

      expect(response.status).toBe(499);
      expect(body).toMatchObject({ code: "QUERY_CANCELLED", outcome: "unknown" });
      expect(auditRows()).toEqual([
        expect.objectContaining({
          type: "maintenance",
          action: "VACUUM",
          target: "users",
          container: "app",
          result: "failure",
          reason: "maintenance_outcome_unknown",
          duration: expect.any(Number),
        }),
      ]);
      expect(mockRecordQueryEvent.mock.calls.map((call) => call[0].status)).toEqual(["cancelled"]);
      pending.reject(new Error(crypto.randomUUID()));
      await pending.promise.catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      warn.mockRestore();
    }
  });

  test("a run whose request is already gone answers 499 not-sent, asks the package nothing and writes no audit row", async () => {
    const caller = new AbortController();
    caller.abort(new DOMException("The request went away.", "AbortError"));

    const response = await post({ type: "vacuum" }, caller.signal);
    const body = await parseResponseJSON<Record<string, unknown>>(response);

    expect(response.status).toBe(499);
    expect(body).toMatchObject({ code: "QUERY_CANCELLED", outcome: "not-sent" });
    expect(mockRun).not.toHaveBeenCalled();
    expect(auditRows()).toEqual([]);
    expect(mockRecordQueryEvent.mock.calls.map((call) => call[0].status)).toEqual(["cancelled"]);
  });

  test("a run past its deadline answers 504 studio-timeout-refusal naming the run, and is audited as an unknown outcome", async () => {
    const response = await withCore(
      (real) => ({
        ...real,
        maintenanceRunCall: async (): Promise<MaintenanceRunRecord> => ({
          kind: "stopped",
          reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
          settled: Promise.resolve(),
        }),
      }),
      () => post({ type: "vacuum" }),
    );
    const body = await parseResponseJSON<Record<string, unknown>>(response);

    expect(response.status).toBe(504);
    expect(body).toMatchObject({ code: "TIMEOUT_ERROR", kind: "studio-timeout-refusal", outcome: "unknown" });
    expect(body.error).toBe(
      "The maintenance run did not answer within the statement timeout of 60 seconds and 10 seconds more for the engine's own answer, so Studio stopped waiting for it.",
    );
    expect(auditRows()).toEqual([
      expect.objectContaining({ result: "failure", reason: "maintenance_outcome_unknown", target: "all" }),
    ]);
    expect(mockRecordQueryEvent.mock.calls.map((call) => call[0].status)).toEqual(["error"]);
  });

  test("a broken audit sink does not change the answer for a run Studio stopped waiting for", async () => {
    const logged = spyOn(logger, "error").mockImplementation(() => {});
    mockAuditPush.mockImplementationOnce(() => {
      throw new Error("audit sink down");
    });
    try {
      const response = await withCore(
        (real) => ({
          ...real,
          maintenanceRunCall: async (): Promise<MaintenanceRunRecord> => ({
            kind: "stopped",
            reason: new DOMException("The call's deadline has passed.", "TimeoutError"),
            settled: Promise.resolve(),
          }),
        }),
        () => post({ type: "vacuum" }),
      );

      expect(response.status).toBe(504);
      expect(await parseResponseJSON(response)).toMatchObject({ kind: "studio-timeout-refusal" });
      expect(logged.mock.calls.map((call) => call[0])).toContain("Failed to record maintenance audit event");
    } finally {
      logged.mockRestore();
    }
  });

  test("a run the host refuses before the call answers as a defect of Studio and writes no audit row", async () => {
    const error = mock(() => {});
    const logged = spyOn(logger, "error").mockImplementation(error);
    try {
      const response = await withCore(
        (real) => ({
          ...real,
          maintenanceRunCall: async (): Promise<MaintenanceRunRecord> => ({
            kind: "refused",
            called: false,
            refusals: [{ rule: "request-operation-not-offered", pointer: "/operation" }],
          }),
        }),
        () => post({ type: "vacuum" }),
      );
      const body = await parseResponseJSON<Record<string, unknown>>(response);

      expect(response.status).toBe(500);
      expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
      expect(String(body.error).startsWith(HOST_DEFECT_PREFIX)).toBe(true);
      expect(body.error).toContain('"/operation"');
      expect(mockRun).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([]);
      expect(mockRecordQueryEvent.mock.calls.map((call) => call[0].status)).toEqual(["error"]);
    } finally {
      logged.mockRestore();
    }
  });

  test("an error the host raises before the package is called is not audited as an execution failure", async () => {
    const logged = spyOn(logger, "error").mockImplementation(() => {});
    const real = hostCore();
    try {
      // No core installed: the process was composed wrong, and nothing reached the package.
      forgetHostCore();
      const unbooted = await post({ type: "vacuum" });

      expect(unbooted.status).toBe(500);
      expect(mockRun).not.toHaveBeenCalled();
      expect(auditRows()).toEqual([]);
      expect(mockRecordQueryEvent.mock.calls.map((call) => call[0].status)).toEqual(["error"]);
    } finally {
      forgetHostCore();
      installHostCore(real, "test");
      logged.mockRestore();
    }
  });

  test("a connection whose connected maintenance is narrower than its declaration is refused the placement its session's maintenance withdrew", async () => {
    // Declared: every operation on a row and whole but kill. Connected: vacuum whole only, analyze and reindex withdrawn.
    openAnswer = {
      refine: accepting({
        vacuum: { perEntity: false, global: true },
        analyze: { perEntity: false, global: false },
        reindex: { perEntity: false, global: false },
      }),
    };
    const sessions: MaintenanceSession[] = [];
    const [onRow, withdrawn, whole] = await withCore(
      (real) => ({
        ...real,
        maintenanceRunCall: (session, request, ctx, ports) => {
          sessions.push(session);
          return real.maintenanceRunCall(session, request, ctx, ports);
        },
      }),
      async () => [
        await post({ type: "vacuum", target: "users" }),
        await post({ type: "analyze", target: "users" }),
        await post({ type: "vacuum" }),
      ],
    );

    expect([onRow.status, withdrawn.status, whole.status]).toEqual([400, 400, 200]);
    expect((await parseResponseJSON<{ error: string }>(onRow)).error).toBe(
      "Vacuum Table takes no target on this database: it runs over the whole database. Omit 'target'.",
    );
    expect(await parseResponseJSON(withdrawn)).toMatchObject({ code: "FACET_NOT_OFFERED" });
    expect(runs()).toEqual([{ operation: "vacuum" }]);
    // The one run the route sent was held to the session's maintenance: the declaration narrowed as connected.
    expect(sessions.map((session) => session.maintenance)).toEqual([
      {
        maintenance: ["vacuum", "kill"],
        maintenanceSpecs: [
          expect.objectContaining({ operation: "vacuum", perEntity: false, global: true }),
          expect.objectContaining({ operation: "kill", perEntity: false, global: false }),
        ],
      },
    ]);
    expect(auditRows()).toEqual([expect.objectContaining({ action: "VACUUM", target: "all", result: "success" })]);
  });

  test("kill's session target passes the host's placement check, which neither placement describes", async () => {
    const response = await post({ type: "kill", target: "4711" });

    expect(response.status).toBe(200);
    expect(runs()).toEqual([{ operation: "kill", target: "4711" }]);
    expect(auditRows()).toEqual([expect.objectContaining({ type: "kill_session", result: "success" })]);
  });

  test("a kill runs on the connection's metadata session, and every other operation on the editor's session", async () => {
    openAnswer = { engineUser: "studio_admin" };
    mockRun.mockImplementation(async (_handle, request) => ({
      success: true,
      executionTime: 1,
      message: request.operation === "kill" ? "Terminated" : "OK",
    }));

    const killed = await post({ type: "kill", target: "4711" });

    expect(killed.status).toBe(200);
    expect(await parseResponseJSON(killed)).toMatchObject({ success: true, message: "Terminated" });
    expect(asked).toEqual(["metadata"]);
    expect(auditRows()).toEqual([
      expect.objectContaining({ type: "kill_session", result: "success", engineUser: "studio_admin" }),
    ]);

    mockAuditPush.mockClear();
    const vacuumed = await post({ type: "vacuum", target: "users" });
    const analyzed = await post({ type: "analyze", target: "users" });

    expect([vacuumed.status, analyzed.status]).toEqual([200, 200]);
    expect(asked).toEqual(["metadata", "editor", "editor"]);
    expect(runs()).toEqual([
      { operation: "kill", target: "4711" },
      { operation: "vacuum", target: "users" },
      { operation: "analyze", target: "users" },
    ]);
    // The kill ran on the metadata session's open, and both other runs on the one editor session opened after it.
    const [kill, vacuum, analyze] = ranOn();
    expect(kill).not.toBe(vacuum);
    expect(vacuum).toBe(analyze);
  });

  test("a kill answers while the editor's session holds a run, without waiting for it", async () => {
    // The editor's session holds: its run signals `reached` and settles only when this test rejects it.
    const held = Promise.withResolvers<never>();
    const reached = Promise.withResolvers<void>();
    const marker = `killed ${crypto.randomUUID()}`;
    mockRun.mockImplementation(async (_handle, request) => {
      if (request.operation === "kill") return { success: true, executionTime: 1, message: marker };
      reached.resolve();
      return held.promise;
    });
    const logged = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const holding = post({ type: "vacuum", target: "users" });
      await reached.promise;
      const response = await post({ type: "kill", target: "4711" });

      expect(response.status).toBe(200);
      expect(await parseResponseJSON(response)).toMatchObject({ success: true, message: marker });
      held.reject(providerError("database", { message: "released by the test" }));
      await holding;
      expect(asked).toEqual(["editor", "metadata"]);
    } finally {
      logged.mockRestore();
    }
  });
});
