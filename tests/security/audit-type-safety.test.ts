import { beforeAll, afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../helpers/mock-next";
import { createMockProvider } from "../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { getServerAuditBuffer, sanitizeAuditInput } from "@/lib/audit";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../helpers/committed-package-catalog";

/**
 * Threat: a non-string value reaching the authoritative stdout audit line unbounded, breaking the
 * fixed-shape `libredb.audit.v1` contract. `sanitizeAuditInput` (src/lib/audit.ts) sweeps only
 * `typeof value === "string"`, so a field that is supposed to be a string but isn't at runtime -
 * because a route destructured it straight out of an untyped `await request.json()` body - was
 * skipped by the sweep entirely and copied verbatim by `toAuditLine`.
 *
 * `POST /api/db/maintenance` is the real call site: it destructures `target` from the request body
 * and passes it through `emitAuditEvent` as the AuditEvent's `target` field (which becomes `route`
 * on the stdout line). Deliberately NOT mocking `@/lib/audit` here - the whole point is to exercise
 * the real sanitizer against the real route.
 */

// PostgreSQL, the connection type the cases here name, is served by its provider package (#3177), so the file installs
// the catalog serving it.
const fileCatalog = () => servingCommittedPackages("provider-postgres");
beforeAll(() => installServerCatalog(fileCatalog()));
afterAll(forgetServerCatalog);

const mockProvider = createMockProvider();
const mockGetOrCreateProvider = mock(async () => mockProvider as never);
const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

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
    // The served resolve the route reads: the same resolution, with the record of the resolved type's engine, a legacy
    // engine's, as the server catalog holds it.
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

mock.module("@/lib/db", () => ({
  getOrCreateProvider: mockGetOrCreateProvider,
  // The route reads the provider's declarations once its own checks pass; the request here is refused before.
  readProviderDeclarations: mock(async () => ({
    capabilities: mockProvider.getCapabilities(),
    labels: mockProvider.getLabels(),
    supportsQueryCancel: false,
  })),
  createDatabaseProvider: mock(async () => mockProvider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
}));

const { POST } = await import("@/app/api/db/maintenance/route");

const validConnection = {
  id: "test-1",
  name: "Test DB",
  type: "postgres",
  host: "localhost",
  port: 5432,
  database: "testdb",
};

describe("POST /api/db/maintenance audit type safety", () => {
  beforeEach(() => {
    clearRateLimitState();
    getServerAuditBuffer().clear();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  test("a non-string target is refused before it reaches the audit line or the buffer", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const req = createMockRequest("/api/db/maintenance", {
        method: "POST",
        body: {
          type: "vacuum",
          // A shape the AuditEvent type never produces. `body` from `await request.json()` is untyped,
          // and this once reached emitAuditEvent's `target` field as-is; the route now refuses it first,
          // the way it refuses a non-string `container`.
          target: { nested: { token: "s3cr3t-value" } },
          connection: validConnection,
        },
      });

      const res = await POST(req as never);
      const body = (await parseResponseJSON(res)) as { error?: string };

      expect(res.status).toBe(400);
      expect(body.error).toBe(`"target" must be a string naming the object to run against`);

      // Nothing reaches the stdout line or the buffer the admin UI serves, so no object can sit where
      // the schema promises a string; sanitizeAuditInput's own cases below still hold that rule.
      expect(spy).not.toHaveBeenCalled();
      expect(getServerAuditBuffer().getAll()).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * Threat: `sanitizeAuditInput`'s coercion exemption for `duration` (the one AuditEvent field
 * legitimately typed as a number) must be keyed on the FIELD NAME, not merely on the runtime value
 * being a number - otherwise any other field arriving as a bare number (again, from an untyped
 * `await request.json()` body) would silently skip coercion the same way a nested object once did,
 * reaching the stdout line and the buffer as a raw number where the schema promises a string.
 */
describe("sanitizeAuditInput's duration exemption is keyed on the field name", () => {
  test("coerces a non-duration field to a string even when it arrives as a bare number", () => {
    const result = sanitizeAuditInput({
      type: "maintenance",
      action: "vacuum",
      // A shape the AuditEvent type never produces but nothing at runtime rejects.
      target: 42 as unknown as string,
      user: "admin",
      result: "success",
    });

    expect(typeof result.target).toBe("string");
    expect(result.target).toBe("42");
  });

  test("writes a fixed marker for a value JSON.stringify refuses, so the field is still a string", () => {
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    const result = sanitizeAuditInput({
      type: "maintenance",
      action: "vacuum",
      // Neither shape can come out of JSON.parse; a hand-built event could carry either.
      target: circular as unknown as string,
      user: BigInt(10) as unknown as string,
      result: "success",
    });

    expect(result.target).toBe("[unserializable]");
    expect(result.user).toBe("[unserializable]");
  });

  test("leaves a genuine duration number untouched", () => {
    const result = sanitizeAuditInput({
      type: "maintenance",
      action: "vacuum",
      target: "orders",
      user: "admin",
      result: "success",
      duration: 1500,
    });

    expect(result.duration).toBe(1500);
    expect(typeof result.duration).toBe("number");
  });
});

/**
 * Threat: CodeQL's js/remote-property-injection (alerts #113/#114) - `sanitizeAuditInput` writes
 * through `mutable[key]` where `key` is enumerated from an object built by spreading
 * `POST /api/admin/audit`'s client-supplied JSON body (see src/app/api/admin/audit/route.ts). This
 * reproduces that exact shape: `JSON.parse` can produce an own property literally named
 * "__proto__" (it is not special to JSON.parse, only to certain assignment forms), and object
 * spread copies it as a plain own data property rather than resolving it as the prototype link.
 * DANGEROUS_KEYS skips it before the dynamic write, so the loop never even attempts
 * `mutable["__proto__"] = ...` - not relying on the spread's own accident of safety to hold.
 */
test("sanitizeAuditInput does not let an own __proto__ key from a spread JSON body reach the dynamic write", () => {
  const clientBody = JSON.parse('{"__proto__": {"polluted": "yes"}}') as Record<string, unknown>;
  const event = {
    ...clientBody,
    type: "maintenance",
    action: "vacuum",
    target: "orders",
    user: "admin",
    result: "success",
  } as unknown as Record<string, unknown>;

  expect(() => sanitizeAuditInput(event as never)).not.toThrow();
  const result = sanitizeAuditInput(event as never) as unknown as Record<string, unknown>;

  expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  // Skipped, not deleted: the own "__proto__" property survives untouched (a pre-existing,
  // separately tracked residual - sanitizeAuditInput only sweeps top-level strings - not something
  // this guard is responsible for closing).
  expect(Object.prototype.hasOwnProperty.call(result, "__proto__")).toBe(true);
});
