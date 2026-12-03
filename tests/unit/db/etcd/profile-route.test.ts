/**
 * etcd's profile route case: describe "POST /api/db/profile" > "refuses an etcd connection, whose text is a line of
 * etcdctl's, and sends nothing (#1089)", moved out of the shared test tests/api/db/profile.test.ts with its title,
 * describe path, inputs and assertions kept, and with that file's host core install, factory stand-in and four
 * `mock.module` calls copied as it writes them. The rule stays in that file on a planted package dialect, a name no
 * dialect row of Studio's holds: "refuses JSON in a dialect of its own, which is not the document the route builds". etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";
import { createMockProvider } from "../../../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { governanceEnabled } from "@/lib/governance/config";
import type { QueryEventInput } from "@/lib/query-events/types";
import type { QueryEventSinkState } from "@/lib/query-events/sink";
import type { DatabaseProvider } from "@/lib/db/types";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { editorEntryOf } from "../../../helpers/editor-session-entry";

// The route reads every statement through the host core, so the file installs one, as the server's composition root
// does.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── Mock providers ─────────────────────────────────────────────────────────
const mockSQLProvider = createMockProvider({
  capabilities: { queryLanguage: "sql" },
});

const mockMongoProvider = createMockProvider({
  capabilities: { queryLanguage: "json" },
});

const mockGetOrCreateProvider = mock<(...args: unknown[]) => Promise<DatabaseProvider>>(async () => mockSQLProvider);

/**
 * Every stand-in the factory mock handed out whose type is not its connection's: the bridge reads the provider's type
 * (its engine's facet row), so a stand-in typed as another engine would test that engine's path. Held empty after
 * every test, so a leaked `mockResolvedValueOnce` fails loudly where it surfaces.
 */
const mistypedStandIns: string[] = [];

/** The factory's open: the test's stand-in, refused by name when its type is not its connection's. */
async function typedStandIn(...args: unknown[]): Promise<DatabaseProvider> {
  const provider = await mockGetOrCreateProvider(...args);
  const connection = args[0] as { type: string };
  if (provider.type !== connection.type) {
    const mismatch = `stand-in of type ${provider.type} for a ${connection.type} connection`;
    mistypedStandIns.push(mismatch);
    throw new Error(mismatch);
  }
  return provider;
}

afterEach(() => {
  const found = [...mistypedStandIns];
  mistypedStandIns.length = 0;
  expect(found).toEqual([]);
});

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

// The query event sink, standing in for the real one: it keeps what a route records, and only under governance, as
// the real `recordQueryEvent()` does, and reports the state a test gives it, which the admission gate reads.
const recordedEvents: QueryEventInput[] = [];
let sinkState: QueryEventSinkState = {
  queued: 0,
  dropped: 0,
  rejected: 0,
  lastFlushAt: null,
  backingOff: false,
  lastSqlstate: null,
};
mock.module("@/lib/query-events/sink", () => ({
  QUERY_EVENT_QUEUE_CAPACITY: 10_000,
  QUERY_EVENT_BATCH_ROWS: 500,
  recordQueryEvent: (input: QueryEventInput) => {
    if (governanceEnabled()) recordedEvents.push(input);
  },
  queryEventSinkState: () => sinkState,
  queryEventSinkClosed: () => false,
  flushQueryEvents: async () => {},
  resetQueryEventSink: () => {},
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
  return {
    resolveServedConnection: mock(async (body: Record<string, unknown>) => {
      if (!body.connection && !body.connectionId) {
        throw new SeedConnectionError("Either connection or connectionId is required", 400);
      }
      const connection = body.connection as { type: string };
      return { connection, engine: servedEngineRecord(connection.type) };
    }),
    SeedConnectionError,
  };
});

// ─── Mock @/lib/db/factory BEFORE importing the route ───────────────────────
mock.module("@/lib/db/factory", () => ({
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route opens the editor's session.
  getOrCreateProvider: mock(async () => {
    throw new Error("getOrCreateProvider is not read by this route");
  }),
  createDatabaseProvider: mock(async () => mockSQLProvider),
  // The barrel `@/lib/db` re-exports it from this module, and the route loads the barrel; never called here.
  readProviderDeclarations: mock(async () => {
    throw new Error("readProviderDeclarations is not read by this route");
  }),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module.
  findCachedEditorEntry: mock(() => null),
  // The barrel `@/lib/db` re-exports it from this module too; this route reads no object tree.
  getOrCreateMetadataProvider: mock(async () => {
    throw new Error("getOrCreateMetadataProvider is not read by this route");
  }),
  // The editor's session the route opens: a legacy record's entry over the test's stand-in, which is handed the open's
  // arguments at the positions `getOrCreateProvider` takes them, so a case reads the open's wait where it always did.
  getOrCreateEditorSession: mock(async (connection: unknown, _engine: unknown, execution: unknown, wait: unknown) =>
    editorEntryOf(await typedStandIn(connection, {}, execution, wait)),
  ),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route reads no object tree.
  getOrCreateMetadataSession: mock(async () => {
    throw new Error("getOrCreateMetadataSession is not read by this route");
  }),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route opens no read-only statement session.
  getOrCreateReadOnlyStatementSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyStatementSession is not read by this route");
  }),
  getOrCreateReadOnlyMetadataSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyMetadataSession is not read by this route");
  }),
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/profile/route");
const { EtcdProvider } = await import("@/lib/db/providers/keyvalue/etcd/index");

// ─── Fixtures ───────────────────────────────────────────────────────────────
const etcdConnection = {
  id: "test-etcd",
  name: "Test etcd",
  type: "etcd" as const,
  host: "localhost",
  port: 2379,
};

describe("POST /api/db/profile", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetOrCreateProvider.mockClear();
    mockGetOrCreateProvider.mockImplementation(async () => mockSQLProvider);
    (mockSQLProvider.query as ReturnType<typeof mock>).mockClear();
    (mockMongoProvider.query as ReturnType<typeof mock>).mockClear();
    mockGetSession.mockClear();
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
  });

  test("refuses an etcd connection, whose text is a line of etcdctl's, and sends nothing (#1089)", async () => {
    // The provider's own declaration, so the refusal is the one a key-prefix group's profile request meets.
    const etcd = new EtcdProvider({ ...etcdConnection, createdAt: new Date(0) }).getCapabilities();
    const etcdProvider = createMockProvider({ type: "etcd", capabilities: etcd });
    mockGetOrCreateProvider.mockResolvedValueOnce(etcdProvider);
    const body = { connection: etcdConnection, tablePath: ["/refusal_probe/*"], columns: ["refusal_probe_column"] };

    const refused = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(refused);

    expect(refused.status).toBe(400);
    expect(data.code).toBe("CONFIG_ERROR");
    expect(data.error).toContain('"json" in the etcd dialect');
    expect(data.error).not.toContain("refusal_probe");
    expect(etcdProvider.query).not.toHaveBeenCalled();
  });
});
