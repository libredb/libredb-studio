/**
 * etcd's E6 cases through the maintenance route: describe "POST /api/db/maintenance" > "an etcd %s on a connection
 * carrying readOnly: true answers 400 naming the mode and sends nothing; without it, it sends %s", moved out of the
 * shared test tests/api/db/maintenance.test.ts with its title, describe path, inputs and assertions kept. The host core
 * install, the stand-ins of `@/lib/auth`, `@/lib/seed/resolve-connection`, `@/lib/db` and `@/lib/db/factory`, and the
 * etcd connection, status, member, alarm and provider builder are copied as that file writes them, and its
 * `beforeEach` as far as these cases read it. These cases read no audit row, so the file leaves `@/lib/audit` real:
 * that file's stand-in of it loads only because its static import of the query event builder binds the real module
 * first, and the route here would load the query event redactor against the stand-in. The route's half of the rule stays in that file on
 * the shared mock provider: describe "POST /api/db/maintenance" > "the connection the factory is handed carries the
 * posted readOnly"; the provider's refusal is etcd's own (tests/unit/db/etcd/write-policy.test.ts). etcd's switch
 * removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createFakeEtcdClient, type FakeEtcdClient } from "../../../helpers/etcd-fake-client";
import { KEY_SPACE_HEADER } from "../../../helpers/etcd-key-space";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";
import { createMockProvider } from "../../../helpers/mock-provider";
import { editorEntryOf } from "../../../helpers/editor-session-entry";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { EtcdAlarm, EtcdMember, EtcdStatus } from "@/lib/db/providers/keyvalue/etcd/client";
import { EtcdProvider } from "@/lib/db/providers/keyvalue/etcd/index";
import { readOnlySentence } from "@/lib/db/providers/keyvalue/etcd/write-policy";
import type { DatabaseConnection } from "@/lib/types";
import type { DatabaseProvider } from "@/lib/db/types";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import {
  QueryError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  TimeoutError,
  AuthenticationError,
  PoolExhaustedError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The route runs and previews through the process's host core (src/lib/provider-host/instance.ts), so this file
// composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

// ─── Create mock objects ────────────────────────────────────────────────────
const mockProvider = createMockProvider();
const mockGetOrCreateProvider = mock(async () => mockProvider as never);

/**
 * The provider the factory stand-in last built, whose capabilities the declarations read answers: a route's connected
 * checks and the session's maintenance then agree, as they do for every shipped provider.
 */
let lastBuilt: { getCapabilities(): unknown } = mockProvider;
const mockReadProviderDeclarations = mock(async (...args: unknown[]) => {
  void args;
  return { capabilities: lastBuilt.getCapabilities(), labels: {}, supportsQueryCancel: false };
});

// ─── Mock getSession for auth ───────────────────────────────────────────────
const mockGetSession = mock(
  async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
);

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
    // The served resolve the route reads: the same resolution, with the record of the resolved type's engine, a legacy
    // engine's, as the server catalog holds it, and its refusal of a type it does not serve.
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = (await connectionOfBody(body)) as { type?: unknown };
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

mock.module("@/lib/db", () => ({
  getOrCreateProvider: async (...args: unknown[]) => {
    const built = await (mockGetOrCreateProvider as (...given: unknown[]) => Promise<{ getCapabilities(): unknown }>)(
      ...args,
    );
    lastBuilt = built;
    return built;
  },
  readProviderDeclarations: mockReadProviderDeclarations,
  createDatabaseProvider: mock(async () => mockProvider),
  removeProvider: mock(async () => {}),
  clearProviderCache: mock(async () => {}),
  getProviderCacheStats: mock(() => ({ size: 0, connections: [] })),
  QueryError,
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  TimeoutError,
  AuthenticationError,
  PoolExhaustedError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
}));

// ─── Mock @/lib/db/factory BEFORE importing the route ───────────────────────
/**
 * The metadata session a kill runs on (docs/providers/CONTRACT.md, clause C-66), answered by default with the same
 * `mockProvider` the editor's stand-in answers, so a kill test written against the editor's provider passes unchanged.
 * The route opens the editor's session through `getOrCreateEditorSession` and the metadata session through
 * `getOrCreateMetadataSession`, whose stand-ins answer the entry a legacy record's open answers for the provider the
 * barrel's `getOrCreateProvider` stand-in, or `mockGetOrCreateMetadataProvider`, answers with the same arguments. Each
 * records what it built, so the declarations read agrees.
 */
const mockGetOrCreateMetadataProvider = mock<(...args: unknown[]) => Promise<never>>(async () => mockProvider as never);
/** The provider `build` answers for `connection` under `execution`, recorded as the last one built. */
async function built(
  build: (...given: unknown[]) => Promise<unknown>,
  connection: unknown,
  execution: unknown,
): Promise<DatabaseProvider> {
  const provider = (await build(connection, {}, execution)) as DatabaseProvider;
  lastBuilt = provider;
  return provider;
}
mock.module("@/lib/db/factory", () => ({
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route reads no cached entry.
  findCachedEditorEntry: mock(() => null),
  getOrCreateEditorSession: async (connection: unknown, _engine: unknown, execution: unknown) =>
    editorEntryOf(
      await built(mockGetOrCreateProvider as (...given: unknown[]) => Promise<unknown>, connection, execution),
    ),
  getOrCreateMetadataSession: async (connection: unknown, _engine: unknown, execution: unknown) =>
    editorEntryOf(await built(mockGetOrCreateMetadataProvider, connection, execution)),
  // src/lib/api/editor-provider.ts imports it, and the route loads that module; this route opens no read-only statement session.
  getOrCreateReadOnlyStatementSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyStatementSession is not read by this route");
  }),
  getOrCreateReadOnlyMetadataSession: mock(async () => {
    throw new Error("getOrCreateReadOnlyMetadataSession is not read by this route");
  }),
}));

// ─── Import route handler AFTER mocking ─────────────────────────────────────
const { POST } = await import("@/app/api/db/maintenance/route");

// ─── Helpers ────────────────────────────────────────────────────────────────
/** A single-member etcd with authentication off, for E6 through this route (#1089, spec 3.6). */
const etcdConnection = {
  id: "etcd-e6",
  name: "etcd E6",
  type: "etcd",
  host: "etcd.test",
  port: 2379,
};

const ETCD_STATUS: EtcdStatus = {
  header: KEY_SPACE_HEADER,
  version: "3.7.2",
  dbSize: "20480",
  dbSizeInUse: "16384",
  dbSizeQuota: "0",
  leader: KEY_SPACE_HEADER.memberId,
  raftIndex: "40",
  raftTerm: "2",
  raftAppliedIndex: "40",
  errors: [],
  isLearner: false,
  storageVersion: "3.7.0",
};
const ETCD_MEMBER: EtcdMember = {
  id: KEY_SPACE_HEADER.memberId,
  name: "etcd-1",
  peerUrls: ["http://127.0.0.1:2380"],
  clientUrls: ["http://127.0.0.1:2379"],
  isLearner: false,
};
/** A raised NOSPACE alarm, so a disarm has a request to send. */
const ETCD_ALARM: EtcdAlarm = { memberId: ETCD_MEMBER.id, alarm: "nospace" };

/** One provider the factory stand-in built, its client, and how many calls its connect sent. */
interface OpenedEtcd {
  readonly client: FakeEtcdClient;
  readonly connectCalls: number;
}

/**
 * The next `getOrCreateProvider` call answered as the factory answers an etcd connection: a provider built
 * from the connection this route hands it, connected to a fake client that records every call. It reads the
 * route's argument, so a route that dropped or rewrote the posted connection's `readOnly` on its way to the
 * factory builds a read-write provider here, and the operation is sent.
 */
function nextEtcdProvider(opened: OpenedEtcd[]): void {
  mockGetOrCreateProvider.mockImplementationOnce(async (...args: unknown[]) => {
    const client = createFakeEtcdClient({
      authStatus: async () => ({ enabled: false, authRevision: "1" }),
      status: async () => ETCD_STATUS,
      memberList: async () => ({ header: KEY_SPACE_HEADER, members: [ETCD_MEMBER] }),
      compact: async () => {},
      defragment: async () => {},
      alarmList: async () => [ETCD_ALARM],
      alarmDisarm: async (alarm) => [alarm],
      close: async () => {},
    });
    const etcd = new EtcdProvider(args[0] as DatabaseConnection, {}, {}, async () => client);
    await etcd.connect();
    opened.push({ client, connectCalls: client.calls.length });
    return etcd as never;
  });
}

// ─── Tests ──────────────────────────────────────────────────────────────────
describe("POST /api/db/maintenance", () => {
  beforeEach(() => {
    clearRateLimitState();
    mockGetSession.mockClear();
    mockGetOrCreateProvider.mockClear();

    // Reset implementations
    mockGetSession.mockImplementation(
      async (): Promise<{ role: string; username: string } | null> => ({ role: "admin", username: "admin" }),
    );
    mockGetOrCreateProvider.mockImplementation(async () => mockProvider as never);
  });

  // #1089 E6: the provider refuses every maintenance operation on a read-only connection, and only the
  // connection this route hands the factory tells it so.
  test.each([
    ["compact", "compact"],
    ["defragment", "defragment"],
    ["disarm", "alarmDisarm"],
  ] as const)(
    "an etcd %s on a connection carrying readOnly: true answers 400 naming the mode and sends nothing; without it, it sends %s",
    async (type, rpc) => {
      const opened: OpenedEtcd[] = [];
      nextEtcdProvider(opened);
      const refused = await POST(
        createMockRequest("/api/db/maintenance", {
          method: "POST",
          body: { type, connection: { ...etcdConnection, readOnly: true } },
        }) as never,
      );
      expect(refused.status).toBe(400);
      expect((await parseResponseJSON<{ error: string }>(refused)).error).toBe(readOnlySentence("connection"));
      const [readOnlyProvider] = opened;
      expect(readOnlyProvider.client.calls.slice(readOnlyProvider.connectCalls)).toEqual([]);

      // The control: the same request on the connection without readOnly sends the operation's own call.
      nextEtcdProvider(opened);
      const ran = await POST(
        createMockRequest("/api/db/maintenance", {
          method: "POST",
          body: { type, connection: etcdConnection },
        }) as never,
      );
      expect(ran.status).toBe(200);
      const [, writer] = opened;
      expect(writer.client.calls.slice(writer.connectCalls).map((call) => call.method)).toContain(rpc);
    },
  );
});
