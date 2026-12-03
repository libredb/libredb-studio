/**
 * `POST /api/db/keys/scan`
 *
 * The walk a caller drives, and the refusals that stand between a caller and a provider that has
 * no key space to walk. The suite below is deliberately heavier on REFUSALS than on the happy
 * path, because a route whose only job is to forward four fields has exactly one interesting
 * question per field: what it does when the field is absent, malformed, or out of range.
 *
 * The mocks are inline rather than in a shared helper, and the request is built by
 * `createMockRequest` with the session supplied by a mocked `@/lib/auth`. That is the one pattern
 * every file under `tests/api/` already uses — bun's `mock.module()` is scoped per test FILE, so
 * hoisting these into a helper breaks re-application (`tests/api/db/schema-list.test.ts`).
 */
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { createMockRequest, parseResponseJSON } from "../helpers/mock-next";
import { createMockProvider } from "../helpers/mock-provider";
import { grantedSnapshot } from "../helpers/governance/granted-snapshot";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { governanceEnabled } from "@/lib/governance/config";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { validateSettings } from "@/lib/governance/settings";
import { buildQueryEvent, queryEventPolicy } from "@/lib/query-events/build";
import { redactRecordStatement } from "@/lib/query-events/redact";
import type { QueryEventInput } from "@/lib/query-events/types";
import type { QueryEventSinkState } from "@/lib/query-events/sink";
import type { DatabaseProvider, KeyScanOptions, KeyScanPage } from "@/lib/db/types";
import { ETCD_KEY_SCAN } from "@/lib/db/providers/keyvalue/etcd/key-scan";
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
import { PROVIDER_TEXT_WITHHELD, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { LEGACY_STAND_IN } from "../helpers/fake-legacy-provider";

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

// The query event sink, standing in for the real one: it keeps what the route records, and only under governance, as
// the real `recordQueryEvent()` does, and reports the state a test gives it, which the admission gate reads.
const recordedEvents: QueryEventInput[] = [];
const IDLE_SINK: QueryEventSinkState = {
  queued: 0,
  dropped: 0,
  rejected: 0,
  lastFlushAt: null,
  backingOff: false,
  lastSqlstate: null,
};
let sinkState: QueryEventSinkState = IDLE_SINK;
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

/**
 * The engine the walk is asked of: the legacy stand-in's type, with the mock provider below declaring the walk, so the
 * route's rules are read on a legacy record and no engine's own walk.
 */
const STAND_IN = LEGACY_STAND_IN.type;

const CONNECTION = { id: "conn-1", name: "Local walk", type: STAND_IN, host: "127.0.0.1", port: 6380 };

/** The batch sizes a provider that declares a walk with a database level declares, so a bound exists to be exceeded. */
const DECLARED = { defaultCount: 500, maxCount: 1000 };

const PAGE: KeyScanPage = {
  keys: ["app:env", "app:cache:ttl"],
  cursor: "2",
  total: 31,
  types: { "app:env": "string", "app:cache:ttl": "string" },
};

/**
 * A provider that declares the walk, with the walk itself supplied per test.
 *
 * `walk` is undefined for the tests that check the DECLARATION WITHOUT THE METHOD — the state an
 * external implementer of the published interface can genuinely be in, and the one the route
 * names rather than letting a TypeError stand in for it.
 */
function declaringProvider(walk?: (options: KeyScanOptions) => Promise<KeyScanPage>): DatabaseProvider {
  // A container level beside the walk: the route takes `database` only from an engine that declares a level to name
  // (spec 3.4).
  const provider = createMockProvider({
    type: STAND_IN,
    capabilities: {
      keyScan: DECLARED,
      containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    },
  });
  if (walk !== undefined) provider.scanKeysPage = mock(walk);
  return provider;
}

/**
 * Post a body and read the answer back.
 *
 * `T` is the caller's, and it is the reason this is generic: `parseResponseJSON<T>()` types its
 * result as `T`, and `toEqual` will not compare a `T` against a bare `Record<string, unknown>`. The
 * success case names `KeyScanPage`; every refusal case keeps the default, because a refusal body is
 * read field by field.
 */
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

describe("POST /api/db/keys/scan", () => {
  test("refuses an engine with no key space to walk, in this route's own words", async () => {
    activeProvider = createMockProvider({ type: "postgres" });

    const { status, body } = await post({});

    expect(status).toBe(400);
    expect(body.error).toContain("postgres declares no key-space walk");
    // The refusal names WHY, because "unsupported" on its own reads as a missing feature rather
    // than as the fact that a catalog-backed engine has nothing here to page.
    expect(body.error).toContain("enumerated from a catalog");
  });

  test("refuses a declaration with no method behind it, rather than crashing on it", async () => {
    // The state a third-party implementer is really in the moment they declare the capability:
    // without this branch the route would call `undefined` and answer a 500 from a TypeError,
    // which reads like a crash instead of like the named defect it is.
    activeProvider = declaringProvider();

    const { status, body } = await post({});

    expect(status).toBe(500);
    expect(body.error).toBe(`${STAND_IN} declares keyScan but implements no scanKeysPage`);
  });

  test("answers the page the walk returned", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    const { status, body } = await post<KeyScanPage>({});

    expect(status).toBe(200);
    expect(body).toEqual(PAGE);
  });

  test("starts a walk when no cursor is given, and forwards the one it is given", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    await post({});
    // ABSENT MEANS START. A caller with no cursor has one thing to mean by that, and requiring
    // them to spell "0" would make the first press of a Scan button an error to be fixed.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: undefined });

    await post({ cursor: "17" });
    // The cursor is OPAQUE and passes through untouched: this provider never parses one, and a
    // route that parsed or re-derived it would break the moment an engine changed its spelling.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "17", pattern: undefined, count: 500, database: undefined });
  });

  test("refuses a cursor that is not a decimal one", async () => {
    activeProvider = declaringProvider(async () => PAGE);

    const { status, body } = await post({ cursor: "not-a-cursor" });

    expect(status).toBe(400);
    expect(body.error).toContain('"cursor" must be a decimal cursor');
  });

  test("forwards a pattern, trimmed", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    await post({ pattern: "  app:*  " });

    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: "app:*", count: 500, database: undefined });
  });

  test("refuses an empty pattern rather than forwarding a match-nothing", async () => {
    activeProvider = declaringProvider(async () => PAGE);

    const { status, body } = await post({ pattern: "   " });

    expect(status).toBe(400);
    expect(body.error).toContain('"pattern" must be a non-empty string');
  });

  test("defaults the batch size from the declaration and forwards one the caller names", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    await post({});
    // The default is the DECLARATION's, not a number written into this route: two defaults for
    // one engine is how a panel and its provider come to disagree about what a batch is.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: undefined });

    await post({ count: 50 });
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 50, database: undefined });
  });

  test("refuses a batch size that is not a positive integer", async () => {
    activeProvider = declaringProvider(async () => PAGE);

    for (const count of [0, -1, 1.5, "10", null, true]) {
      const { status, body } = await post({ count });
      expect({ count, status }).toEqual({ count, status: 400 });
      expect(body.error).toContain('"count" must be a positive integer');
    }
  });

  test("refuses a batch size above the declared maximum instead of clamping it", async () => {
    activeProvider = declaringProvider(async () => PAGE);

    const { status, body } = await post({ count: 1001 });

    expect(status).toBe(400);
    // Clamping would answer 1001 with a batch of 1000 and say nothing, which is a wrong answer
    // about what a batch is. The refusal names the bound so the caller can pick a legal one.
    expect(body.error).toContain('"count" must be at most 1000');
  });

  test("accepts the declared maximum itself, which is a bound and not a wall", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    const { status, body } = await post<KeyScanPage>({ count: 1000 });

    expect(status).toBe(200);
    expect(body).toEqual(PAGE);
    // Forwarded as the caller's own number and not clamped down to the DEFAULT, so the bound
    // above is the only thing a legal batch can hit: a route that capped at `maxCount - 1` would
    // answer a 1000-key page with half of it and the refusal above would never be reached.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 1000, database: undefined });
  });

  test("forwards the database the caller names and leaves it absent otherwise", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    await post({ database: 3 });
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: 3 });

    await post({});
    // Absent rather than 0: which database the session is in is the CONNECTION's state, and this
    // route does not hold it. Answering 0 here would silently walk database 0 for a session
    // sitting in another one.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: undefined });
  });

  test("forwards database 0 as a database, and does not read it back as absent", async () => {
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    const { status, body } = await post<KeyScanPage>({ database: 0 });

    expect(status).toBe(200);
    expect(body).toEqual(PAGE);
    // 0 is a REAL database index, and the test above is what makes this non-vacuous: absent
    // forwards `undefined`, so a truthiness check anywhere along this line - `database ||
    // undefined`, an `if (database)` - would walk the session's database instead of database 0
    // and answer about keys the caller did not ask for. Every other value the route refuses is
    // refused for the opposite reason (a negative index or a non-integer), so 0 is the one legal
    // number a coercion loses while the refusal list stays green.
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: 0 });
  });

  test("refuses a database index that is not a non-negative integer", async () => {
    activeProvider = declaringProvider(async () => PAGE);

    for (const database of [-1, 1.5, "3", null, true]) {
      const { status, body } = await post({ database });
      expect({ database, status }).toEqual({ database, status: 400 });
      expect(body.error).toContain('"database" must be a non-negative integer');
    }
  });
});

/**
 * The route in a declared shape (spec 3.4, 4.6): an etcd-shaped provider walks a byte-ordered key
 * space with an opaque cursor and a literal prefix, and names no database in it.
 */
describe("POST /api/db/keys/scan in a declared shape", () => {
  const ETCD_SCAN = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "walk",
  } as const;
  const ETCD_PAGE: KeyScanPage = {
    keys: ["/app/a"],
    cursor: "k:L2FwcC9i:12:9",
    total: 9,
    types: {},
    skipped: { count: 1, reason: "a key that is not UTF-8 text has no name a row could carry." },
  };

  /** An etcd-shaped provider: the walk declared in its shape, and no container level (spec 4.1). */
  function prefixProvider(walk: (options: KeyScanOptions) => Promise<KeyScanPage>): DatabaseProvider {
    const provider = createMockProvider({ type: "etcd", capabilities: { keyScan: ETCD_SCAN, containerLevels: [] } });
    provider.scanKeysPage = mock(walk);
    return provider;
  }

  test("forwards an opaque cursor exactly as the previous page wrote it", async () => {
    const walk = mock(async () => ETCD_PAGE);
    activeProvider = prefixProvider(walk);

    const { status, body } = await post<KeyScanPage>({ cursor: "k:L2FwcC9i:12:9" });

    expect(status).toBe(200);
    // The page travels as the provider answered it, `skipped` included.
    expect(body).toEqual(ETCD_PAGE);
    expect(walk).toHaveBeenLastCalledWith({
      cursor: "k:L2FwcC9i:12:9",
      pattern: undefined,
      count: 500,
      database: undefined,
    });

    // Nothing is trimmed or read: a cursor only its provider can read is handed over as it came, spaces
    // included, and that provider refuses one it did not write.
    for (const cursor of [" k:L2FwcC9i:12:9 ", "  "]) {
      await post({ cursor });
      expect(walk).toHaveBeenLastCalledWith({ cursor, pattern: undefined, count: 500, database: undefined });
    }
  });

  test('passes a page through with total 0 for a declaration whose totalScope is "none"', async () => {
    const uncountedScan = { ...ETCD_SCAN, totalScope: "none" } as const;
    const uncountedPage: KeyScanPage = { keys: ["/app/a", "/app/b"], cursor: "k:L2FwcC9i:h", total: 0, types: {} };
    const walk = mock(async () => uncountedPage);
    const provider = createMockProvider({
      type: "etcd",
      capabilities: { keyScan: uncountedScan, containerLevels: [] },
    });
    provider.scanKeysPage = mock(walk);
    activeProvider = provider;

    const { status, body } = await post<KeyScanPage>({});

    expect(status).toBe(200);
    // The route neither reads nor replaces the total: 0 travels as the provider answered it.
    expect(body).toEqual(uncountedPage);
    expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern: undefined, count: 500, database: undefined });
  });

  test("a page's skipped reason and read outcome sentences that hold the connection's credential answer the withheld sentence, and its keys as the provider answered them", async () => {
    const password = crypto.randomUUID();
    const page: KeyScanPage = {
      keys: ["/app/a", "/app/b"],
      cursor: "k:L2FwcC9i:12:9",
      total: 9,
      types: {},
      skipped: { count: 2, reason: `keys under ${password} are not UTF-8 text` },
      readOutcome: {
        scope: "incomplete",
        endReason: `the server closed the stream for ${password}`,
        provenLoss: [`a message for ${password} was dropped`, "a message over the size limit was skipped"],
      },
    };
    activeProvider = prefixProvider(async () => page);

    const { status, body } = await post<KeyScanPage>({ connection: { ...CONNECTION, password } });

    expect(status).toBe(200);
    expect(body).toEqual({
      keys: ["/app/a", "/app/b"],
      cursor: "k:L2FwcC9i:12:9",
      total: 9,
      types: {},
      skipped: { count: 2, reason: PROVIDER_TEXT_WITHHELD },
      readOutcome: {
        scope: "incomplete",
        endReason: PROVIDER_TEXT_WITHHELD,
        provenLoss: [PROVIDER_TEXT_WITHHELD, "a message over the size limit was skipped"],
      },
    });
    expect(JSON.stringify(body)).not.toContain(password);
  });

  test("refuses an opaque cursor that is not a non-empty string", async () => {
    activeProvider = prefixProvider(async () => ETCD_PAGE);

    for (const cursor of ["", 17, null, true]) {
      const { status, body } = await post({ cursor });
      expect({ cursor, status }).toEqual({ cursor, status: 400 });
      expect(body.error).toBe('"cursor" must be the cursor the previous page answered with');
    }
  });

  test("forwards a prefix as typed, untrimmed and unescaped", async () => {
    const walk = mock(async () => ETCD_PAGE);
    activeProvider = prefixProvider(walk);

    // Review Focus 1: a space at either end, both quotes, a newline, `#`, `$`, a glob metacharacter and
    // a leading `-` are bytes of the prefix, and a trimmed one would walk a different range.
    for (const pattern of [" a/", "/-a b'\"\n#$[x]/", "  "]) {
      await post({ pattern });
      expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern, count: 500, database: undefined });
    }
  });

  test("refuses an empty prefix or one that is not a string", async () => {
    activeProvider = prefixProvider(async () => ETCD_PAGE);

    for (const pattern of ["", 5, null]) {
      const { status, body } = await post({ pattern });
      expect({ pattern, status }).toEqual({ pattern, status: 400 });
      expect(body.error).toBe('"pattern" must be a non-empty string');
    }
  });

  test("refuses a database on an engine that walks one key space, in this route's own words", async () => {
    const walk = mock(async () => ETCD_PAGE);
    activeProvider = prefixProvider(walk);

    for (const database of [0, 3]) {
      const { status, body } = await post({ database });
      expect({ database, status }).toEqual({ database, status: 400 });
      expect(body.error).toBe(
        'etcd walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name',
      );
    }
    // Refused before the walk: no page is read for a question the engine cannot answer.
    expect(walk).not.toHaveBeenCalled();
  });

  test("refuses a database on a one-key-space engine in the database's words even beside a bad level", async () => {
    const walk = mock(async () => ETCD_PAGE);
    activeProvider = prefixProvider(walk);

    // The answer this request had before "level" existed: a level field must not reorder the refusals.
    const { status, body } = await post({ database: 0, level: false });
    expect(status).toBe(400);
    expect(body.error).toBe(
      'etcd walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name',
    );
    expect(walk).not.toHaveBeenCalled();
  });
});

/**
 * The route for an engine that lists its key space one level at a time (Keys panel levels, spec 3.3).
 *
 * The double declares `levels` in the only shape the route accepts, an uncounted prefix walk, and its
 * type id is only the word the sentences carry: no provider in the fleet declares `levels` here.
 */
describe("POST /api/db/keys/scan for one level", () => {
  const LEVEL_SCAN = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "none",
    levels: { rootKind: "bucket" },
  } as const;
  const ETCD_LIKE = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "walk",
  } as const;
  /** A planted uncounted prefix walk: the shipped prefix walk's shape, a literal prefix and no count. */
  const UNCOUNTED_PREFIX_WALK = Object.freeze({
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "none",
  } as const);
  const EMPTY_LEVEL: KeyScanPage = { keys: [], prefixes: [], cursor: "0", total: 0, types: {} };

  /** A provider with the given walk declaration and no container level, its walk supplied per test. */
  function levelProvider(
    walk: (options: KeyScanOptions) => Promise<KeyScanPage>,
    keyScan: Record<string, unknown> = LEVEL_SCAN,
    type: DatabaseProvider["type"] = STAND_IN,
  ): DatabaseProvider {
    const provider = createMockProvider({
      type,
      capabilities: { keyScan: keyScan as never, containerLevels: [] },
    });
    provider.scanKeysPage = mock(walk);
    return provider;
  }

  /** The options object the walk was last handed, read whole so a key added with `undefined` shows. */
  function lastOptions(walk: { mock: { calls: unknown[][] } }): Record<string, unknown> {
    const call = walk.mock.calls.at(-1);
    if (call === undefined) throw new Error("the walk was never called");
    return call[0] as Record<string, unknown>;
  }

  test("forwards exactly today's four keys, with no level key, to the shipped etcd walk, an uncounted prefix walk and a walk with a database level", async () => {
    const shapes = [
      {
        type: STAND_IN,
        // A walk declared inline in its capabilities beside a database level. etcd's is the shipped one.
        keyScan: { defaultCount: 500, maxCount: 1000 },
        containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
      },
      { type: "etcd", keyScan: ETCD_KEY_SCAN, containerLevels: [] },
      { type: STAND_IN, keyScan: UNCOUNTED_PREFIX_WALK, containerLevels: [] },
    ] as const;
    for (const shape of shapes) {
      const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => PAGE);
      const provider = createMockProvider({
        type: shape.type,
        capabilities: { keyScan: shape.keyScan, containerLevels: shape.containerLevels },
      });
      provider.scanKeysPage = mock(walk);
      activeProvider = provider;

      const { status } = await post({});

      expect({ type: shape.type, status }).toEqual({ type: shape.type, status: 200 });
      // `toEqual` ignores a property whose value is `undefined`, so the keys are read by name and the
      // object compared strictly: a `level: undefined` key would pass the existing cases and fail here.
      expect(Object.keys(lastOptions(walk)).sort()).toEqual(["count", "cursor", "database", "pattern"]);
      expect(lastOptions(walk)).toStrictEqual({ cursor: "0", pattern: undefined, count: 500, database: undefined });
    }
  });

  test("forwards level: true with the prefix untrimmed", async () => {
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => EMPTY_LEVEL);
    activeProvider = levelProvider(walk);

    const { status } = await post({ level: true, pattern: " sales/" });

    expect(status).toBe(200);
    expect(lastOptions(walk)).toStrictEqual({
      cursor: "0",
      pattern: " sales/",
      count: 500,
      database: undefined,
      level: true,
    });
  });

  test("refuses a level that is present and not true", async () => {
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => EMPTY_LEVEL);
    activeProvider = levelProvider(walk);

    for (const level of [false, "true", 1, null]) {
      const { status, body } = await post({ level });
      expect({ level, status }).toEqual({ level, status: 400 });
      expect(body.error).toBe('"level" must be true, or absent for a walk of keys only');
    }
    expect(walk).not.toHaveBeenCalled();
  });

  test("refuses level: false and level: null on an engine without levels, in the level sentence", async () => {
    // Spec-mandated (SPEC-2 3.3): main answered these with a page; a level that is present and not
    // true is a malformed body whatever the engine declares.
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => PAGE);
    activeProvider = declaringProvider(walk);

    for (const level of [false, null]) {
      // oxlint-disable-next-line no-await-in-loop -- one body at a time: each reads the one active provider.
      const { status, body } = await post({ level });
      expect({ level, status }).toEqual({ level, status: 400 });
      expect(body.error).toBe('"level" must be true, or absent for a walk of keys only');
    }
    expect(walk).not.toHaveBeenCalled();
  });

  test("refuses level: true on an engine that declares no folder listing", async () => {
    const keysWalk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => PAGE);
    activeProvider = declaringProvider(keysWalk);
    const keys = await post({ level: true });
    expect(keys.status).toBe(400);
    expect(keys.body.error).toBe(
      `${STAND_IN} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`,
    );

    const etcdWalk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => PAGE);
    activeProvider = levelProvider(etcdWalk, ETCD_LIKE, "etcd");
    const etcd = await post({ level: true });
    expect(etcd.status).toBe(400);
    expect(etcd.body.error).toBe(
      'etcd declares no folder listing: its walk pages keys only, so "level" has nothing to ask for',
    );

    expect(keysWalk).not.toHaveBeenCalled();
    expect(etcdWalk).not.toHaveBeenCalled();
  });

  test("answers 500 for levels declared on a walk that is not an uncounted prefix walk, on every request", async () => {
    const sentence = `${STAND_IN} declares levels on a walk that is not an uncounted prefix walk: levels need pattern "prefix" and totalScope "none"`;
    for (const keyScan of [
      { ...LEVEL_SCAN, pattern: "glob" },
      { ...LEVEL_SCAN, totalScope: "walk" },
    ]) {
      const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => EMPTY_LEVEL);
      activeProvider = levelProvider(walk, keyScan);
      for (const body of [{ level: true }, {}]) {
        const answer = await post(body);
        expect({ keyScan, body, status: answer.status }).toEqual({ keyScan, body, status: 500 });
        expect(answer.body.error).toBe(sentence);
      }
      expect(walk).not.toHaveBeenCalled();
    }
  });

  test("forwards exactly four keys and answers a key page on a level double asked without level", async () => {
    const keysOnly: KeyScanPage = { keys: ["sales/2026/orders.csv"], cursor: "0", total: 0, types: {} };
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => keysOnly);
    activeProvider = levelProvider(walk);

    const { status, body } = await post<KeyScanPage>({ pattern: "sales/" });

    expect(status).toBe(200);
    expect(body).toStrictEqual(keysOnly);
    expect(Object.keys(lastOptions(walk)).sort()).toEqual(["count", "cursor", "database", "pattern"]);
    expect(lastOptions(walk)).toStrictEqual({ cursor: "0", pattern: "sales/", count: 500, database: undefined });
  });

  test("answers a page larger than its count unchanged, because a key walk is never counted", async () => {
    const big: KeyScanPage = {
      keys: Array.from({ length: 1200 }, (_, index) => `k:${index}`),
      cursor: "5",
      total: 1200,
      types: {},
    };
    activeProvider = declaringProvider(async () => big);

    const { status, body } = await post<KeyScanPage>({ count: 1000 });

    expect(status).toBe(200);
    expect(body).toStrictEqual(big);
    expect("prefixes" in body).toBe(false);
  });

  test("answers 500 for folder prefixes on a walk that asked for keys only", async () => {
    const stray: KeyScanPage = { keys: ["a/x"], prefixes: ["a/b/"], cursor: "0", total: 0, types: {} };

    activeProvider = levelProvider(async () => stray);
    const level = await post({});
    expect(level.status).toBe(500);
    expect(level.body.error).toBe(`${STAND_IN} answered folder prefixes to a walk that asked for keys only`);

    activeProvider = declaringProvider(async () => stray);
    const keys = await post({});
    expect(keys.status).toBe(500);
    expect(keys.body.error).toBe(`${STAND_IN} answered folder prefixes to a walk that asked for keys only`);
  });

  test("answers 500 for an empty folder list on a walk that asked for keys only, as for a full one", async () => {
    // Present is the defect, not non-empty: a key walk's page carries no `prefixes` at all.
    const empty: KeyScanPage = { keys: ["a/x"], prefixes: [], cursor: "0", total: 0, types: {} };

    activeProvider = levelProvider(async () => empty);
    const level = await post({});
    expect(level.status).toBe(500);
    expect(level.body.error).toBe(`${STAND_IN} answered folder prefixes to a walk that asked for keys only`);

    activeProvider = declaringProvider(async () => empty);
    const keys = await post({});
    expect(keys.status).toBe(500);
    expect(keys.body.error).toBe(`${STAND_IN} answered folder prefixes to a walk that asked for keys only`);
  });

  test("answers 500, in its own sentence, for each level answer outside the level it was asked for", async () => {
    const cases: Array<{ page: Partial<KeyScanPage>; error: string }> = [
      {
        page: { prefixes: ["b/x/"] },
        error: `${STAND_IN} answered a folder outside the level it was asked for: "b/x/"`,
      },
      { page: { prefixes: ["a/x"] }, error: `${STAND_IN} answered a folder outside the level it was asked for: "a/x"` },
      { page: { prefixes: ["a/"] }, error: `${STAND_IN} answered a folder outside the level it was asked for: "a/"` },
      {
        page: { prefixes: ["a/x/y/"] },
        error: `${STAND_IN} answered a folder outside the level it was asked for: "a/x/y/"`,
      },
      { page: { prefixes: ["a/x/", "a/x/"] }, error: `${STAND_IN} answered the folder "a/x/" twice on one level page` },
      { page: { keys: ["a/x/y"] }, error: `${STAND_IN} answered a key outside the level it was asked for: "a/x/y"` },
      { page: { keys: ["b"] }, error: `${STAND_IN} answered a key outside the level it was asked for: "b"` },
      {
        page: { keys: Array.from({ length: 1000 }, (_, index) => `a/k${index}`), prefixes: ["a/x/"] },
        error: `${STAND_IN} answered 1001 entries to a level page of at most 1000`,
      },
    ];
    for (const { page, error } of cases) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, ...page }));
      const answer = await post({ level: true, pattern: "a/", count: 1000 });
      expect({ error, status: answer.status }).toEqual({ error, status: 500 });
      expect(answer.body.error).toBe(error);
    }
  });

  test("ends a folder at the first separator after the pattern, even where two occurrences overlap", async () => {
    const twoCharacters = { ...LEVEL_SCAN, separator: "::" };
    // "x:::" holds its first "::" at index 1: the level's folder is "x::", and "x:::" is one level deeper.
    const outside = [
      { request: { level: true }, prefix: "x:::" },
      { request: { level: true, pattern: "a::" }, prefix: "a::x:::" },
    ];
    for (const { request, prefix } of outside) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, prefixes: [prefix] }), twoCharacters);
      const answer = await post(request);
      expect({ prefix, status: answer.status }).toEqual({ prefix, status: 500 });
      expect(answer.body.error).toBe(
        `${STAND_IN} answered a folder outside the level it was asked for: ${JSON.stringify(prefix)}`,
      );
    }
    const inside = [
      { request: { level: true }, prefix: "x::" },
      { request: { level: true, pattern: "a::" }, prefix: "a::x::" },
    ];
    for (const { request, prefix } of inside) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, prefixes: [prefix] }), twoCharacters);
      const answer = await post(request);
      expect({ prefix, status: answer.status }).toEqual({ prefix, status: 200 });
    }
  });

  test("answers 500 for a folder too short to hold the separator, which no separator search finds", async () => {
    const twoCharacters = { ...LEVEL_SCAN, separator: "::" };
    const cases = [
      { keyScan: LEVEL_SCAN, request: { level: true }, prefix: "" },
      { keyScan: twoCharacters, request: { level: true }, prefix: "x" },
      { keyScan: twoCharacters, request: { level: true, pattern: "x" }, prefix: "x" },
    ];
    for (const { keyScan, request, prefix } of cases) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, prefixes: [prefix] }), keyScan);
      const answer = await post(request);
      expect({ prefix, status: answer.status }).toEqual({ prefix, status: 500 });
      expect(answer.body.error).toBe(
        `${STAND_IN} answered a folder outside the level it was asked for: ${JSON.stringify(prefix)}`,
      );
    }
  });

  test("answers 500 for the same key twice on one level page", async () => {
    activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, keys: ["a/x", "a/y", "a/x"] }));
    const answer = await post({ level: true, pattern: "a/" });
    expect(answer.status).toBe(500);
    expect(answer.body.error).toBe(`${STAND_IN} answered the key "a/x" twice on one level page`);
  });

  test("answers 500 for an empty key on the top level, where no folder marker can be empty", async () => {
    activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, keys: [""] }));
    const answer = await post({ level: true });
    expect(answer.status).toBe(500);
    expect(answer.body.error).toBe(`${STAND_IN} answered a key outside the level it was asked for: ""`);
  });

  test("answers level pages that keep to their level unchanged", async () => {
    const cases: Array<{ request: Record<string, unknown>; page: KeyScanPage }> = [
      // The top level, with no pattern.
      {
        request: { level: true },
        page: { keys: ["readme"], prefixes: ["sales/", "/"], cursor: "0", total: 0, types: {} },
      },
      // A key equal to the pattern: an object store's folder marker.
      { request: { level: true, pattern: "a/" }, page: { ...EMPTY_LEVEL, keys: ["a/"] } },
      // An empty segment is a folder of its own.
      { request: { level: true, pattern: "a/" }, page: { ...EMPTY_LEVEL, prefixes: ["a//"] } },
      // A pattern that ends mid-segment.
      {
        request: { level: true, pattern: "sales/2026/ord" },
        page: {
          keys: ["sales/2026/orders.csv"],
          prefixes: ["sales/2026/ord-archive/"],
          cursor: "c1",
          total: 0,
          types: {},
        },
      },
      // A level page with no prefixes field at all.
      { request: { level: true, pattern: "a/" }, page: { keys: ["a/x"], cursor: "0", total: 0, types: {} } },
    ];
    for (const { request, page } of cases) {
      activeProvider = levelProvider(async () => page);
      const answer = await post<KeyScanPage>(request);
      expect({ request, status: answer.status }).toEqual({ request, status: 200 });
      expect(answer.body).toStrictEqual(page);
    }
  });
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

describe("POST /api/db/keys/scan under governance", () => {
  const GOVERNANCE_ENV: Readonly<Record<string, string>> = {
    GOVERNANCE_SOURCE: "postgres",
    GOVERNANCE_POSTGRES_URL: "postgresql://libredb_studio@db.internal:5432/libredb?sslmode=verify-full",
    GOVERNANCE_INSTANCE_ID: "libredb-studio",
  };
  const SUBJECT = "8d0f6a4e-2b1c-4f3a-9e7d-5c6b4a3f2e1d";
  /** A governed connection as `resolveServedConnection` hands it to the route: a seed id and the grant's level. */
  const GOVERNED = { ...CONNECTION, id: "seed:cache", name: "Cache", grantLevel: "read" };
  let saved: Record<string, string | undefined> = {};

  /** Swaps in a snapshot whose `settings_v1` holds `values`, as a load of the governance source does. */
  function settings(values: Record<string, unknown>): void {
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings(
        Object.entries(values).map(([key, value]) => ({ key, value, updated_at: new Date() })),
        1,
      ),
    });
  }

  /** The rows the real builder makes of the events the route recorded, under the policy in force. */
  const rows = () =>
    recordedEvents.map((input) => buildQueryEvent(input, queryEventPolicy(), { studioInstance: "libredb-studio" }));

  async function postGoverned<T = Record<string, unknown>>(body: Record<string, unknown>) {
    return post<T>({ connection: GOVERNED, ...body });
  }

  beforeEach(() => {
    saved = {};
    for (const [name, value] of Object.entries(GOVERNANCE_ENV)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    recordedEvents.length = 0;
    sinkState = IDLE_SINK;
    mockGetSession.mockImplementation(async () => ({ role: "user", username: "alice", idpSubject: SUBJECT }));
  });

  afterEach(() => {
    resetGovernanceState();
    mockGetSession.mockImplementation(async () => ({ role: "admin", username: "admin" }));
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test("governance: each page records one key-scan event with the number of keys returned", async () => {
    settings({ "queryLog.statementCapture": "full" });
    const walk = mock(async (options: KeyScanOptions) =>
      options.cursor === "0" ? PAGE : { keys: ["app:z"], cursor: "0", total: 31, types: { "app:z": "string" } },
    );
    activeProvider = declaringProvider(walk);

    const first = await postGoverned<KeyScanPage>({ pattern: "app:*", count: 100 });
    const second = await postGoverned<KeyScanPage>({ cursor: "2", pattern: "app:*", count: 100 });

    expect(first).toEqual({ status: 200, body: PAGE });
    expect(second.status).toBe(200);
    expect(rows()).toEqual([
      expect.objectContaining({
        source: "key-scan",
        subject: SUBJECT,
        session_role: "user",
        connection_id: "cache",
        engine: STAND_IN,
        access_level: "read",
        statement_type: "OTHER",
        statement: "SCAN 0 MATCH app:* COUNT 100",
        row_count: 2,
        status: "success",
      }),
      expect.objectContaining({ statement: "SCAN 2 MATCH app:* COUNT 100", row_count: 1, status: "success" }),
    ]);
  });

  test("governance: a page without a pattern records no MATCH, and redacted capture records the walk as the engine's redaction reads it", async () => {
    settings({ "queryLog.statementCapture": "full" });
    activeProvider = declaringProvider(async () => PAGE);

    await postGoverned({});
    await postGoverned({ cursor: "17", pattern: "secret:customer-42:*" });

    const composed = ["SCAN 0 COUNT 500", "SCAN 17 MATCH secret:customer-42:* COUNT 500"];
    expect(rows().map((row) => row.statement)).toEqual(composed);

    // The same events read under redacted capture: each statement is what the engine's record redacts the composition
    // to, through the redaction the event builder calls, and the pattern's literal is gone.
    settings({ "queryLog.statementCapture": "redacted" });
    const record = servedEngineRecord(STAND_IN);
    expect(rows().map((row) => row.statement)).toEqual(
      composed.map((text) => redactRecordStatement(text, record).statement),
    );
    expect(JSON.stringify(rows())).not.toContain("customer-42");
  });

  test("governance: a walk that fails records status error, and a cancelled one status cancelled", async () => {
    settings({});
    activeProvider = declaringProvider(async () => {
      throw new ConnectionError("Connection lost", STAND_IN);
    });
    const failed = await postGoverned({});

    const { QueryCancelledError } = await import("@/lib/db/errors");
    activeProvider = declaringProvider(async () => {
      throw new QueryCancelledError("Query was cancelled", STAND_IN);
    });
    await postGoverned({});

    expect(failed.status).toBe(503);
    expect(rows()).toEqual([
      expect.objectContaining({ status: "error", error_code: "CONNECTION_ERROR", row_count: null, statement: null }),
      expect.objectContaining({ status: "cancelled", error_code: "QUERY_CANCELLED", row_count: null }),
    ]);
  });

  test("governance: a walk that fails with an error holding the connection's credential records the withheld sentence and the error's API code, and a cancel still records cancelled", async () => {
    settings({ "queryLog.statementCapture": "full" });
    const password = crypto.randomUUID();
    const connection = { ...GOVERNED, password };
    const { QueryCancelledError } = await import("@/lib/db/errors");
    activeProvider = declaringProvider(async () => {
      throw new QueryError(`SCAN refused for ${password}`, STAND_IN);
    });
    const failed = await post({ connection });
    activeProvider = declaringProvider(async () => {
      throw new QueryCancelledError(`SCAN of ${password} was cancelled`, STAND_IN);
    });
    await post({ connection });
    activeProvider = declaringProvider(async () => {
      throw new QueryError("SCAN refused", STAND_IN);
    });
    await post({ connection });

    expect(failed.status).toBe(400);
    expect(rows()).toEqual([
      expect.objectContaining({
        status: "error",
        error_code: "QUERY_ERROR",
        error_message: withheldErrorMessage("QueryError"),
      }),
      expect.objectContaining({
        status: "cancelled",
        error_code: "QUERY_CANCELLED",
        error_message: withheldErrorMessage("QueryCancelledError"),
      }),
      expect.objectContaining({ status: "error", error_code: "QUERY_ERROR", error_message: "SCAN refused" }),
    ]);
    expect(JSON.stringify(rows())).not.toContain(password);
  });

  test("governance: a page that breaks the level contract records status error", async () => {
    settings({});
    activeProvider = declaringProvider(async () => ({ ...PAGE, prefixes: ["app:"] }));

    const { status } = await postGoverned({});

    expect(status).toBe(500);
    expect(rows()).toEqual([expect.objectContaining({ status: "error", row_count: null })]);
  });

  test("governance: refuse mode with a backing-off sink answers 503 AUDIT_UNAVAILABLE before the walk and records a refused event", async () => {
    settings({ "queryLog.onSinkFailure": "refuse" });
    sinkState = { ...IDLE_SINK, backingOff: true, lastSqlstate: "57P01" };
    const walk = mock(async () => PAGE);
    activeProvider = declaringProvider(walk);

    const { status, body } = await postGoverned({});

    expect(status).toBe(503);
    expect(body.code).toBe("AUDIT_UNAVAILABLE");
    expect(walk).not.toHaveBeenCalled();
    expect(rows()).toEqual([
      expect.objectContaining({
        source: "key-scan",
        status: "refused",
        engine: STAND_IN,
        access_level: "read",
        error_code: "AUDIT_UNAVAILABLE",
      }),
    ]);
  });

  test("with governance off a page records nothing and the refuse setting has no say", async () => {
    for (const name of Object.keys(GOVERNANCE_ENV)) delete process.env[name];
    sinkState = { ...IDLE_SINK, backingOff: true };
    activeProvider = declaringProvider(async () => PAGE);

    const { status, body } = await post<KeyScanPage>({});

    expect(status).toBe(200);
    expect(body).toEqual(PAGE);
    expect(recordedEvents).toEqual([]);
  });
});
