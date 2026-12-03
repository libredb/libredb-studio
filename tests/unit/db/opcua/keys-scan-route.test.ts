/**
 * OPC UA's level page through the key scan route: the describe "POST /api/db/keys/scan over the OPC UA level provider"
 * moved out of the shared test tests/api/db-keys-scan.test.ts whole, its describe path, titles, inputs, assertions and
 * docblock kept, with the route harness its requests reach copied beside it (the `@/lib/auth`,
 * `@/lib/query-events/sink`, `@/lib/seed/resolve-connection` and `@/lib/db` mocks, `CONNECTION` and `post`). It drives
 * OPC UA's real key scan declaration and level code through the route's checks. The route's level rules are held in
 * that file on planted level doubles: "POST /api/db/keys/scan for one level" (the cursor "0" a first press sends, the
 * prefix untrimmed, every level answer outside its level refused, level pages answered unchanged, and a walk's own
 * refusal of a cursor answered 400 with its sentence) and "POST /api/db/keys/scan in a declared shape" (an empty opaque
 * cursor refused before the walk). OPC UA's switch removes tests/unit/db/opcua/ whole and names each title here in its
 * case table.
 *
 * The mocks are inline, as every file under `tests/api/` keeps them: bun's `mock.module()` is scoped per test file.
 * Each mock with an explicit export list must follow its module's exports, since bun fails a file at load when a module
 * it loads imports a name the list lacks.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../../../helpers/mock-next";
import { createMockProvider } from "../../../helpers/mock-provider";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { QueryEventSinkState } from "@/lib/query-events/sink";
import type { DatabaseProvider, KeyScanOptions, KeyScanPage } from "@/lib/db/types";
import { levelPage, levelSlice, OPCUA_KEY_SCAN } from "@/lib/db/providers/industrial/opcua/key-scan";
import {
  DatabaseError,
  DatabaseConfigError,
  ConnectionError,
  AuthenticationError,
  PoolExhaustedError,
  TimeoutError,
  QueryError,
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
} from "@/lib/db/errors";
import { mapDatabaseError } from "@/lib/db/map-database-error";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { LEGACY_STAND_IN } from "../../../helpers/fake-legacy-provider";

let activeProvider: DatabaseProvider = createMockProvider();
const mockGetOrCreateProvider = mock(async () => activeProvider);

const mockGetSession = mock(async () => ({ role: "admin", username: "admin" }) as unknown);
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

// The query event sink, standing in for the real one: governance is off in this file, so the route records nothing,
// and the admission gate reads an idle sink.
const IDLE_SINK: QueryEventSinkState = {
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
  recordQueryEvent: () => {},
  queryEventSinkState: () => IDLE_SINK,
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
  const connectionOfBody = mock(async (body: Record<string, unknown>) => {
    if (!body.connection && !body.connectionId) {
      throw new SeedConnectionError("Either connection or connectionId is required", 400);
    }
    return (body.connection ?? { id: "seed-1", name: "Seeded", type: "postgres" }) as { type: string };
  });
  return {
    // The key scan resolves through the served resolve: the same connection, with its engine's legacy record.
    resolveServedConnection: async (body: Record<string, unknown>) => {
      const connection = await connectionOfBody(body);
      return { connection, engine: servedEngineRecord(connection.type) };
    },
    SeedConnectionError,
  };
});

mock.module("@/lib/db", () => ({
  getOrCreateProvider: mockGetOrCreateProvider,
  // The maintenance openings read a legacy provider's declarations through the barrel; no request here opens one.
  readProviderDeclarations: () => Promise.reject(new Error("no request of this suite reads a provider's declarations")),
  createDatabaseProvider: mock(),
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
  isDatabaseError,
  isConnectionError,
  isQueryError,
  isTimeoutError,
  isAuthenticationError,
  mapDatabaseError,
  BaseDatabaseProvider: class {},
}));

const scanRoute = await import("@/app/api/db/keys/scan/route");

/** The connection the walk is asked of: the legacy stand-in's type, the mock provider declaring OPC UA's walk. */
const CONNECTION = { id: "conn-1", name: "Local walk", type: LEGACY_STAND_IN.type, host: "127.0.0.1", port: 6380 };

/** Post a body and read the answer back, typed as the caller's `T`. */
async function post<T = Record<string, unknown>>(body: Record<string, unknown>) {
  const response = await scanRoute.POST(
    createMockRequest("/api/db/keys/scan", { method: "POST", body: { connection: CONNECTION, ...body } }) as never,
  );
  return { status: response.status, body: await parseResponseJSON<T>(response) };
}

beforeEach(() => {
  clearRateLimitState();
  mockGetSession.mockClear();
  mockGetOrCreateProvider.mockClear();
  activeProvider = createMockProvider();
});

/**
 * THE OPC UA LEVEL PAGE, DRIVEN THROUGH THE ROUTE AND THROUGH ITS OWN CODE (#1677).
 *
 * This block exists because its absence let two defects pass two reviews. Every OPC UA level test
 * lived beside the provider and called `levelPage` with request shapes the route cannot send -
 * `cursor: ""`, `pattern: ""` - and asserted the cursor `""` at the end of a level. The route
 * refuses an empty cursor, `use-key-scan.ts` reads `"0"` and nothing else as the end of a walk, and
 * `checkAnswer` holds a level page to the RAW pattern. So: a real `OPCUA_KEY_SCAN` declaration, the
 * real `levelSlice`/`levelPage` over references, and the route's own checks in between.
 */
describe("POST /api/db/keys/scan over the OPC UA level provider", () => {
  /** A level of three leaves and one folder, as a Browse answers it. */
  const REFERENCES = [
    {
      nodeId: "ns=3;s=Pump",
      browseName: "Pump",
      displayName: "Pump",
      nodeClass: "Variable",
      referenceTypeId: "i=47",
      mayHaveChildren: false,
    },
    {
      nodeId: "ns=3;s=Plant",
      browseName: "Plant",
      displayName: "Plant",
      nodeClass: "Object",
      referenceTypeId: "i=47",
      mayHaveChildren: true,
    },
    {
      nodeId: "ns=3;s=Pressure",
      browseName: "Pressure",
      displayName: "Pressure",
      nodeClass: "Variable",
      referenceTypeId: "i=47",
      mayHaveChildren: false,
    },
    {
      nodeId: "ns=3;s=Temperature",
      browseName: "Temperature",
      displayName: "Temperature",
      nodeClass: "Variable",
      referenceTypeId: "i=47",
      mayHaveChildren: false,
    },
  ] as const;
  const FOLDERS = new Set(["ns=3;s=Plant"]);

  function opcuaProvider(): DatabaseProvider {
    const provider = createMockProvider({
      type: "opcua",
      capabilities: { keyScan: OPCUA_KEY_SCAN, containerLevels: [] },
    });
    provider.scanKeysPage = mock(async (options: KeyScanOptions) => {
      const pattern = options.pattern ?? "";
      const slice = levelSlice(pattern, REFERENCES as never, { cursor: options.cursor, count: options.count });
      return levelPage(slice, FOLDERS);
    });
    return provider;
  }

  test("the first press sends cursor 0, and a level that fits answers the end in that same word", async () => {
    activeProvider = opcuaProvider();

    // No `cursor` at all, which is what the panel's first press sends: the route defaults it to "0".
    const { status, body } = await post<KeyScanPage>({ level: true });

    expect(status).toBe(200);
    expect(body.keys).toEqual(["Pressure", "Pump", "Temperature"]);
    expect(body.prefixes).toEqual(["Plant/"]);
    // `"0"` is the only end-of-walk signal the panel reads; `""` left every button enabled for ever.
    expect(body.cursor).toBe("0");
  });

  test("paging a level is accepted at every step, and the last page ends it", async () => {
    activeProvider = opcuaProvider();
    const seen: string[] = [];
    let cursor = "0";
    let pages = 0;

    do {
      const { status, body } = await post<KeyScanPage>({ level: true, count: 2, cursor });
      // Every page passes the route's own level checks, which is what a 500 here would mean.
      expect(status).toBe(200);
      seen.push(...body.keys, ...(body.prefixes ?? []));
      cursor = body.cursor;
      pages += 1;
      if (pages > 6) throw new Error("the cursor did not advance");
    } while (cursor !== "0");

    expect(pages).toBe(2);
    // Every entry once, and in byte order once the two lists of each page are put back together:
    // a page answers its keys and its folders separately, so the walk's order is per page.
    expect([...seen].sort()).toEqual(["Plant/", "Pressure", "Pump", "Temperature"]);
    expect(new Set(seen).size).toBe(4);
  });

  /**
   * The filter box sends its text as the prefix, with no separator on the end, and `checkAnswer`
   * holds the answer to that raw text: a provider that read it as a level instead answered keys
   * holding a separator after the pattern, and the route refused the page with a 500 naming it.
   */
  test("a prefix with no trailing separator is answered inside the level the route checks", async () => {
    activeProvider = opcuaProvider();

    const { status, body } = await post<KeyScanPage>({ level: true, pattern: "P" });

    expect(status).toBe(200);
    expect(body.keys).toEqual(["Pressure", "Pump"]);
    expect(body.prefixes).toEqual(["Plant/"]);
  });

  test("a cursor the provider did not write is a 400 with a sentence, not a silent restart", async () => {
    activeProvider = opcuaProvider();

    const { status, body } = await post<{ error?: string }>({ level: true, cursor: "7" });

    expect(status).toBe(400);
    expect(body.error).toContain("not written by the OPC UA provider");
  });

  test("an empty cursor is refused by the route before the provider sees it", async () => {
    activeProvider = opcuaProvider();

    const { status, body } = await post<{ error?: string }>({ level: true, cursor: "" });

    expect(status).toBe(400);
    expect(body.error).toContain("cursor");
  });
});
