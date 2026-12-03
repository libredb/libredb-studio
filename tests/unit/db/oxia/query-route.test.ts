/**
 * An Oxia command through the editor's query route: the describe "POST /api/db/query: an oxia buffer" moved whole out of
 * the shared test tests/api/db/query.test.ts, with its titles, inputs, assertions and comments kept, and the least of
 * that file's harness the describe reads copied: its host core, its `mock.module` calls exactly as written (the real
 * modules' spreads included, less the shared file's override of the served resolve and its failing query event
 * insert, which only its other tests set), `mockProvider`, `mockGetOrCreateEditorSession` and the route import. The rule over every engine, that a row's
 * declared console text bound is answered 413 in UTF-8 bytes before any provider and the bound itself reaches the
 * provider whole, stays in that file on "POST /api/db/query: a declared console text bound". Oxia's switch ports or
 * retires each title here through its case table.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";
import { createMockProvider } from "../../../helpers/mock-provider";
import { editorEntryOf } from "../../../helpers/editor-session-entry";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { OXIA_MAX_TEXT_BYTES } from "@/lib/languages/oxiacli/constants";
import {
  QueryError,
  TimeoutError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  QueryCancelledError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import type { CachedSession } from "@/lib/db/factory";
import type { QueryEventRow } from "@/lib/query-events/types";
import type { QueryEventBatchWrite } from "@/lib/query-events/postgres-sink";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servedEngineRecord } from "@/lib/db/server-catalog";

// The editor query reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── Mock provider ──────────────────────────────────────────────────────────
const mockProvider = createMockProvider();
/** The editor's one open of any record (`getOrCreateEditorSession`), answering the entry of `mockProvider`. */
const mockGetOrCreateEditorSession = mock<(...args: unknown[]) => Promise<CachedSession>>(async () =>
  editorEntryOf(mockProvider),
);
/** The legacy entry points the route's imports name and it never calls. */
const notReached = mock(async () => {
  throw new Error("The query route opens through getOrCreateEditorSession, not this entry point.");
});
/**
 * The declarations a route reads without connecting, `provider-meta`'s way (#457, FND-2 slice 5): read off the mock
 * provider, so a test that injects one `getCapabilities` answer shapes this read.
 */
const mockReadProviderDeclarations = mock(async (_connection: unknown) => ({
  capabilities: mockProvider.getCapabilities(),
  labels: mockProvider.getLabels(),
  supportsQueryCancel: false,
}));
const realFactory = { ...(await import("@/lib/db/factory")) };

const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

// ─── Mock auth + seed resolution BEFORE importing the route ─────────────────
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
      public code?: string,
    ) {
      super(message);
      this.name = "SeedConnectionError";
    }
  }
  const connectionOfBody = mock(async (body: Record<string, unknown>) => {
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    // A managed id resolves from the OPERATOR's config and everything the caller attached to the
    // request is discarded, which the real `resolveServedConnection` does for the same reason (a `seed:`
    // id is the operator's namespace, GHSA-3wh2-8x78). This is exactly the path the top-level
    // `database` field has to survive: nothing the caller sent on a connection reaches this object.
    if (typeof body.connectionId === "string" && body.connectionId.startsWith("seed:")) {
      return {
        id: body.connectionId,
        name: "Seed walk",
        type: LEGACY_STAND_IN.type,
        host: "seed-host",
        port: 6379,
        database: "0",
      };
    }
    return body.connection;
  });
  return {
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

// ─── Mock @/lib/db BEFORE importing the route ───────────────────────────────
mock.module("@/lib/db", () => ({
  getOrCreateProvider: notReached,
  readProviderDeclarations: mockReadProviderDeclarations,
  removeProvider: mock(),
  clearProviderCache: mock(),
  getProviderCacheStats: mock(),
  QueryError,
  TimeoutError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  QueryCancelledError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
  BaseDatabaseProvider: class {},
}));

// ─── The query event insert, faked: the sink, the builder and the admission gate stay real ──────
const realPostgresSink = await import("@/lib/query-events/postgres-sink");
/** Every row the sink handed to an insert that took it. */
const insertedEvents: QueryEventRow[] = [];
mock.module("@/lib/query-events/postgres-sink", () => ({
  ...realPostgresSink,
  writeQueryEventBatch: mock(async (rows: readonly QueryEventRow[]): Promise<QueryEventBatchWrite> => {
    insertedEvents.push(...rows);
    return { settled: rows.length, rejections: [], failure: null };
  }),
}));

// ─── The editor's one open, replaced; the rest of the factory stays real ────
mock.module("@/lib/db/factory", () => ({ ...realFactory, getOrCreateEditorSession: mockGetOrCreateEditorSession }));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/query/route");
const { LEGACY_STAND_IN } = await import("../../../helpers/fake-legacy-provider");

describe("POST /api/db/query: an oxia buffer", () => {
  const oxia = { id: "oxia-1", name: "Oxia", type: "oxia", host: "127.0.0.1", port: 6648 };

  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateEditorSession.mockClear();
    (mockProvider.prepareQuery as ReturnType<typeof mock>).mockClear();
  });

  test("reaches the provider whole, its # comment and its quotes kept (SB2-4.3)", async () => {
    // One `oxia client` read command is not SQL text: the route reads no SQL comment out of it and splits nothing.
    const sql = "# the keys of one tenant\nlist --key-min '/t a/' --key-max \"/t a0\" # until the next tenant\n";
    const res = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql } }) as never,
    );
    expect(res.status).toBe(200);
    expect(mockGetOrCreateEditorSession).toHaveBeenCalledTimes(1);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toBe(sql);
  });

  test("answers 413 one byte past the real row's bound, before any provider, and lets the bound itself through", async () => {
    // The route reads the bound from oxia's own vocabulary row, so this is what the registration adds here.
    const over = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 4)}`;
    const refused = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql: over } }) as never,
    );
    expect(refused.status).toBe(413);
    expect((await parseResponseJSON<{ error?: string }>(refused)).error).toBe(
      `The statement is ${OXIA_MAX_TEXT_BYTES + 1} bytes in UTF-8, over the ${OXIA_MAX_TEXT_BYTES}-byte limit for this connection type. Shorten it to run it.`,
    );
    expect(mockGetOrCreateEditorSession).not.toHaveBeenCalled();

    const atBound = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 5)}`;
    expect(atBound).toHaveLength(OXIA_MAX_TEXT_BYTES);
    const res = await POST(
      createMockRequest("/api/db/query", { method: "POST", body: { connection: oxia, sql: atBound } }) as never,
    );
    expect(res.status).toBe(200);
    expect((mockProvider.prepareQuery as ReturnType<typeof mock>).mock.calls[0][0]).toBe(atBound);
  });
});
