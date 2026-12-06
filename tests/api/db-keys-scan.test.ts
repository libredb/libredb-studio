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
import { afterAll, beforeAll, describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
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
import { type DatabaseProvider, type KeyScanOptions, type KeyScanPage, keyScanShape } from "@/lib/db/types";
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
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { PROVIDER_TEXT_WITHHELD, withheldErrorMessage } from "@/lib/db/operations/provider-text";
import { PACKAGE_DEFECT_PREFIX } from "@/lib/api/package-errors";
import type { KeyScanAnswer, KeyScanRequest, ProviderImpl } from "@libredb/provider-sdk/calls";
import { parseGrantRegister } from "@libredb/grant-register";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { DatabaseType } from "@/lib/types";
import { admittedFor, admittedManifest, type EditableEngine, packageRow } from "../helpers/package-catalog";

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
const { clearProviderCache } = await import("@/lib/db/factory");

// The walk runs on a provider package's editor session through the host core, so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

/**
 * The engine the walk is asked of: a planted provider package engine, so the route's rules are read on a record and no
 * shipped engine's own walk. Its declared walk is the one the case's provider double states (`activeProvider`'s
 * `keyScan` and container levels), planted under this one id before each request (`installWalkOf`), and its session's
 * key scan is the double's `scanKeysPage`. The walk was read off a legacy provider's declarations through the legacy
 * arm of the route before LibreDB, the last legacy engine, moved into its provider package (#3182); a case whose subject
 * was a legacy declaration's own defect, which admission refuses in a package's manifest, left with it, with a sentence
 * naming backlog PP398.
 */
const STAND_IN = "acmekeywalk" as DatabaseType;

/** The planted engine's session: an open answers a handle, and each key scan is the active double's walk. */
const WALK_IMPL: ProviderImpl<object> = {
  open: async () => ({ handle: {} }),
  close: async () => {},
  health: () => Promise.reject(new Error("the key scan route reads no health")),
  console: { execute: () => Promise.reject(new Error("the key scan route runs no statement")) },
  objects: {
    tree: () => Promise.reject(new Error("the key scan route reads no tree")),
    keyScan: async (_handle, request: KeyScanRequest): Promise<KeyScanAnswer> => {
      const walk = activeProvider.scanKeysPage;
      if (walk === undefined) throw new Error("the active provider double states no scanKeysPage");
      return (await walk.call(activeProvider, request)) as KeyScanAnswer;
    },
  },
};

/** A relation kind of the planted model, named `id`. */
const kindOf = (id: string) => ({
  id,
  role: "relation",
  label: id,
  labelPlural: `${id}s`,
  hasSource: false,
  sourceLanguage: null,
  hasColumns: false,
  acceptsSourceEdits: false,
  childKinds: [],
  attachedTo: null,
  acceptsRowWrites: false,
  enumeratedBy: null,
  countIsListing: false,
  machineNames: null,
  group: null,
});

/** The declaration key of the catalog installed last, so a request of the same walk installs nothing. */
let installedWalk: string | undefined;

/**
 * Installs the catalog that plants `STAND_IN` with the walk `provider` states: its `keyScan` in the declared shape
 * (`keyScanShape`'s defaults where the double leaves a member out, `database: "numbered"` where the double states a
 * container level beside it, its `levels`, and `count: "hint"` on a walk of keys only), its container levels, and a kind for a level walk's root; or no key
 * scan at all where the double states none. The engine's register row grants a caller whose file access is denied its
 * connections, the package its own words through core's scrub, and the review of its declared grammar, as the legacy
 * record that stood in here held them. A walk installed anew clears the provider cache, so no
 * session of the walk before it is read.
 */
async function installWalkOf(provider: DatabaseProvider): Promise<void> {
  const capabilities = provider.getCapabilities();
  const capability = capabilities.keyScan;
  const levels = capabilities.containerLevels ?? [];
  const key = JSON.stringify({ capability, levels });
  if (key === installedWalk) return;
  const rootKind =
    capability?.levels !== undefined && typeof capability.levels === "object" ? capability.levels.rootKind : undefined;
  const manifest = admittedManifest(
    STAND_IN,
    (engine: EditableEngine) => {
      (engine as Record<string, unknown>).objects = {
        containerLevels: levels.map(({ id, label, labelPlural }) => ({ id, label, labelPlural })),
        containerPathShapes: "exact",
        containerNameSpelling: null,
        objectKinds: [kindOf(rootKind ?? "key")],
        rowActions: [],
        containersNameKinds: false,
        tablesNeedContainer: false,
        tablesAreDerivedGroupings: false,
        agentWalkScope: null,
        schemaDiffScope: null,
        maskedNameKinds: [],
        ...(capability === undefined
          ? {}
          : {
              keyScan: {
                defaultCount: capability.defaultCount,
                maxCount: capability.maxCount,
                ...keyScanShape(capability),
                // A walk of keys only takes its count as a hint, as the legacy arm never held a key walk's page to its
                // count; a level walk is held to it.
                ...(capability.levels === undefined ? { count: "hint" } : { levels: capability.levels }),
                ...(levels.length > 0 ? { database: "numbered" } : {}),
              },
            }),
      };
    },
    [],
    (raw) => {
      const objects = (raw.calls as Record<string, Record<string, unknown>>).objects as Record<string, unknown>;
      objects.tree = "offered";
      objects.keyScan = capability === undefined ? "not-offered" : "offered";
    },
  );
  const pkg = admittedFor("acme-key-walk", manifest, { impl: WALK_IMPL as ProviderImpl<unknown> });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted walk's manifest states no SQL text");
  const row = packageRow(pkg, STAND_IN, {
    deniedFileAccessRefusal: null,
    readsFileAccessPosture: false,
    opensLocalFile: false,
    // The package's own words reach the client through core's scrub, as a legacy provider's did.
    ownWords: "scrubbed",
    // The grammar it declares is reviewed, so capture keeps a page's composed statement as it kept the legacy walk's.
    grammarSha256: grammarSha256(sqlText.grammar),
  });
  forgetServerCatalog();
  installServerCatalog(composeServerCatalog([pkg], [], parseGrantRegister([row], LEGACY_ENGINE_IDS)));
  installedWalk = key;
  await clearProviderCache();
}
afterAll(async () => {
  forgetServerCatalog();
  await clearProviderCache();
});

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
 */
function declaringProvider(walk: (options: KeyScanOptions) => Promise<KeyScanPage>): DatabaseProvider {
  // A container level beside the walk: the route takes `database` only from an engine that declares a level to name
  // (spec 3.4).
  const provider = createMockProvider({
    type: STAND_IN,
    capabilities: {
      keyScan: DECLARED,
      containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
    },
  });
  provider.scanKeysPage = mock(walk);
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
  await installWalkOf(activeProvider);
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

    // A record that offers no key scan is refused by its offer before any open. The sentence naming a catalog-backed
    // engine ("declares no key-space walk ... enumerated from a catalog") answered a legacy provider's declarations,
    // read after its open, before LibreDB's move into its provider package (#3182; the legacy arm, backlog PP398).
    expect(status).toBe(400);
    expect(body.error).toBe(
      "This connection's engine offers no key scan in this LibreDB Studio, so Studio opened nothing.",
    );
  });

  // A declaration of the walk with no method behind it was a legacy provider's own state (backlog PP398): a package
  // that offers `objects.keyScan` and implements none is refused at admission.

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
 * The route in a declared shape (spec 3.4, 4.6): a prefix walk's provider walks a byte-ordered key
 * space with an opaque cursor and a literal prefix, and names no database in it.
 */
describe("POST /api/db/keys/scan in a declared shape", () => {
  const PREFIX_SCAN = {
    defaultCount: 500,
    maxCount: 1000,
    separator: "/",
    cursor: "opaque",
    pattern: "prefix",
    totalScope: "walk",
  } as const;
  const PREFIX_PAGE: KeyScanPage = {
    keys: ["/app/a"],
    cursor: "k:L2FwcC9i:12:9",
    total: 9,
    types: {},
    skipped: { count: 1, reason: "a key that is not UTF-8 text has no name a row could carry." },
  };

  /** A prefix walk's provider: the walk declared in its shape, and no container level (spec 4.1). */
  function prefixProvider(walk: (options: KeyScanOptions) => Promise<KeyScanPage>): DatabaseProvider {
    const provider = createMockProvider({
      type: STAND_IN,
      capabilities: { keyScan: PREFIX_SCAN, containerLevels: [] },
    });
    provider.scanKeysPage = mock(walk);
    return provider;
  }

  test("forwards an opaque cursor exactly as the previous page wrote it", async () => {
    const walk = mock(async () => PREFIX_PAGE);
    activeProvider = prefixProvider(walk);

    const { status, body } = await post<KeyScanPage>({ cursor: "k:L2FwcC9i:12:9" });

    expect(status).toBe(200);
    // The page travels as the provider answered it, `skipped` included.
    expect(body).toEqual(PREFIX_PAGE);
    expect(walk).toHaveBeenLastCalledWith({
      cursor: "k:L2FwcC9i:12:9",
      pattern: undefined,
      count: 500,
      database: undefined,
    });

    // A cursor with spaces, which the legacy arm handed over as it came, is refused before the call on the package
    // path, as the SDK's opaque spelling holds no space: "an opaque cursor over the bound or outside the allowed
    // characters is refused in both directions" in tests/api/db/keys-scan-package-engine.test.ts (backlog PP398).
  });

  test('passes a page through with total 0 for a declaration whose totalScope is "none"', async () => {
    const uncountedScan = { ...PREFIX_SCAN, totalScope: "none" } as const;
    const uncountedPage: KeyScanPage = { keys: ["/app/a", "/app/b"], cursor: "k:L2FwcC9i:h", total: 0, types: {} };
    const walk = mock(async () => uncountedPage);
    const provider = createMockProvider({
      type: STAND_IN,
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
    activeProvider = prefixProvider(async () => PREFIX_PAGE);

    for (const cursor of ["", 17, null, true]) {
      const { status, body } = await post({ cursor });
      expect({ cursor, status }).toEqual({ cursor, status: 400 });
      expect(body.error).toBe('"cursor" must be the cursor the previous page answered with');
    }
  });

  test("forwards a prefix as typed, untrimmed and unescaped", async () => {
    const walk = mock(async () => PREFIX_PAGE);
    activeProvider = prefixProvider(walk);

    // Review Focus 1: a space at either end, both quotes, a newline, `#`, `$`, a glob metacharacter and
    // a leading `-` are bytes of the prefix, and a trimmed one would walk a different range.
    for (const pattern of [" a/", "/-a b'\"\n#$[x]/", "  "]) {
      await post({ pattern });
      expect(walk).toHaveBeenLastCalledWith({ cursor: "0", pattern, count: 500, database: undefined });
    }
  });

  test("refuses an empty prefix or one that is not a string", async () => {
    activeProvider = prefixProvider(async () => PREFIX_PAGE);

    for (const pattern of ["", 5, null]) {
      const { status, body } = await post({ pattern });
      expect({ pattern, status }).toEqual({ pattern, status: 400 });
      expect(body.error).toBe('"pattern" must be a non-empty string');
    }
  });

  test("refuses a database on an engine that walks one key space, in this route's own words", async () => {
    const walk = mock(async () => PREFIX_PAGE);
    activeProvider = prefixProvider(walk);

    for (const database of [0, 3]) {
      const { status, body } = await post({ database });
      expect({ database, status }).toEqual({ database, status: 400 });
      expect(body.error).toBe(
        `${STAND_IN} walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name`,
      );
    }
    // Refused before the walk: no page is read for a question the engine cannot answer.
    expect(walk).not.toHaveBeenCalled();
  });

  test("refuses a database on a one-key-space engine in the database's words even beside a bad level", async () => {
    const walk = mock(async () => PREFIX_PAGE);
    activeProvider = prefixProvider(walk);

    // The answer this request had before "level" existed: a level field must not reorder the refusals.
    const { status, body } = await post({ database: 0, level: false });
    expect(status).toBe(400);
    expect(body.error).toBe(
      `${STAND_IN} walks one key space and declares no database level: "database" names the numbered database to walk, and this engine has none to name`,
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
  const COUNTED_PREFIX_WALK = {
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
  /** A key walk's empty last page, which every shape's answer check takes. */
  const EMPTY_LEVEL_KEYS: KeyScanPage = { keys: [], cursor: "0", total: 0, types: {} };
  /**
   * Holds `error` to the package defect a page the host core's answer check refuses answers (`checkKeyScanAnswer`),
   * 500, naming the member of the page at `pointer`, or the page itself where it is null. The legacy arm's own
   * sentences for the same pages, each naming the engine and the key or folder, left with LibreDB's move into its
   * provider package (#3182; backlog PP398).
   */
  const expectKeyScanDefect = (error: unknown, pointer: string | null) => {
    expect(String(error)).toStartWith(`${PACKAGE_DEFECT_PREFIX} The key scan page `);
    expect(String(error)).toContain(pointer === null ? " at the top level " : ` at "${pointer}"`);
  };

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

  test("forwards exactly the request's own keys, with no level key, to a counted prefix walk, an uncounted prefix walk and a walk with a database level", async () => {
    const shapes = [
      {
        type: STAND_IN,
        // A walk declared inline in its capabilities beside a database level.
        keyScan: { defaultCount: 500, maxCount: 1000 },
        containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
      },
      { type: STAND_IN, keyScan: COUNTED_PREFIX_WALK, containerLevels: [] },
      { type: STAND_IN, keyScan: UNCOUNTED_PREFIX_WALK, containerLevels: [] },
    ] as const;
    for (const shape of shapes) {
      const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => EMPTY_LEVEL_KEYS);
      const provider = createMockProvider({
        type: shape.type,
        capabilities: { keyScan: shape.keyScan, containerLevels: shape.containerLevels },
      });
      provider.scanKeysPage = mock(walk);
      activeProvider = provider;

      const { status } = await post({});

      expect({ type: shape.type, status }).toEqual({ type: shape.type, status: 200 });
      // `toEqual` ignores a property whose value is `undefined`, so the keys are read by name and the
      // object compared strictly: a `level: undefined` key would pass the existing cases and fail here. A package's
      // request carries no member a request leaves absent, where the legacy arm's carried `pattern` and `database`
      // undefined.
      expect(Object.keys(lastOptions(walk)).sort()).toEqual(["count", "cursor"]);
      expect(lastOptions(walk)).toStrictEqual({ cursor: "0", count: 500 });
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

    const prefixWalk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => PAGE);
    activeProvider = levelProvider(prefixWalk, COUNTED_PREFIX_WALK, STAND_IN);
    const prefix = await post({ level: true });
    expect(prefix.status).toBe(400);
    expect(prefix.body.error).toBe(
      `${STAND_IN} declares no folder listing: its walk pages keys only, so "level" has nothing to ask for`,
    );

    expect(keysWalk).not.toHaveBeenCalled();
    expect(prefixWalk).not.toHaveBeenCalled();
  });

  // Levels declared on a walk that is not an uncounted prefix walk was a legacy declaration's defect (backlog PP398): a
  // package's manifest stating it is refused at admission (`key-scan-levels-spelling`).

  test("forwards exactly the request's keys and answers a key page on a level double asked without level", async () => {
    const keysOnly: KeyScanPage = { keys: ["sales/2026/orders.csv"], cursor: "0", total: 0, types: {} };
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => keysOnly);
    activeProvider = levelProvider(walk);

    const { status, body } = await post<KeyScanPage>({ pattern: "sales/" });

    expect(status).toBe(200);
    expect(body).toStrictEqual(keysOnly);
    expect(Object.keys(lastOptions(walk)).sort()).toEqual(["count", "cursor", "pattern"]);
    expect(lastOptions(walk)).toStrictEqual({ cursor: "0", pattern: "sales/", count: 500 });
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
    expectKeyScanDefect(level.body.error, "/prefixes");

    activeProvider = declaringProvider(async () => stray);
    const keys = await post({});
    expect(keys.status).toBe(500);
    expectKeyScanDefect(keys.body.error, "/prefixes");
  });

  test("answers 500 for an empty folder list on a walk that asked for keys only, as for a full one", async () => {
    // Present is the defect, not non-empty: a key walk's page carries no `prefixes` at all.
    const empty: KeyScanPage = { keys: ["a/x"], prefixes: [], cursor: "0", total: 0, types: {} };

    activeProvider = levelProvider(async () => empty);
    const level = await post({});
    expect(level.status).toBe(500);
    expectKeyScanDefect(level.body.error, "/prefixes");

    activeProvider = declaringProvider(async () => empty);
    const keys = await post({});
    expect(keys.status).toBe(500);
    expectKeyScanDefect(keys.body.error, "/prefixes");
  });

  test("answers 500, in its own sentence, for each level answer outside the level it was asked for", async () => {
    // Each page with the pointer the host core's answer check names, and the legacy arm's sentence for it.
    const cases: Array<{ page: Partial<KeyScanPage>; pointer: string | null; error: string }> = [
      {
        page: { prefixes: ["b/x/"] },
        pointer: "/prefixes/0",
        error: `${STAND_IN} answered a folder outside the level it was asked for: "b/x/"`,
      },
      {
        page: { prefixes: ["a/x"] },
        pointer: "/prefixes/0",
        error: `${STAND_IN} answered a folder outside the level it was asked for: "a/x"`,
      },
      {
        page: { prefixes: ["a/"] },
        pointer: "/prefixes/0",
        error: `${STAND_IN} answered a folder outside the level it was asked for: "a/"`,
      },
      {
        page: { prefixes: ["a/x/y/"] },
        pointer: "/prefixes/0",
        error: `${STAND_IN} answered a folder outside the level it was asked for: "a/x/y/"`,
      },
      {
        page: { prefixes: ["a/x/", "a/x/"] },
        pointer: "/prefixes/1",
        error: `${STAND_IN} answered the folder "a/x/" twice on one level page`,
      },
      {
        page: { keys: ["a/x/y"] },
        pointer: "/keys/0",
        error: `${STAND_IN} answered a key outside the level it was asked for: "a/x/y"`,
      },
      {
        page: { keys: ["b"] },
        pointer: "/keys/0",
        error: `${STAND_IN} answered a key outside the level it was asked for: "b"`,
      },
      {
        page: { keys: Array.from({ length: 1000 }, (_, index) => `a/k${index}`), prefixes: ["a/x/"] },
        pointer: null,
        error: `${STAND_IN} answered 1001 entries to a level page of at most 1000`,
      },
    ];
    for (const { page, pointer, error } of cases) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, ...page }));
      const answer = await post({ level: true, pattern: "a/", count: 1000 });
      expect({ error, status: answer.status }).toEqual({ error, status: 500 });
      expectKeyScanDefect(answer.body.error, pointer);
    }
  });

  // A folder ending at the first of two overlapping occurrences of a two-character separator was a legacy level walk's
  // (backlog PP398): a package's level walk nests by a separator of one UTF-16 code unit, which admission holds it to
  // (`key-scan-levels-separator`).

  test("answers 500 for a folder too short to hold the separator, which no separator search finds", async () => {
    // The two cases of a two-character separator were a legacy level walk's (backlog PP398): a package's level walk
    // nests by a separator of one UTF-16 code unit.
    const cases = [{ keyScan: LEVEL_SCAN, request: { level: true }, prefix: "" }];
    for (const { keyScan, request, prefix } of cases) {
      activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, prefixes: [prefix] }), keyScan);
      const answer = await post(request);
      expect({ prefix, status: answer.status }).toEqual({ prefix, status: 500 });
      expectKeyScanDefect(answer.body.error, "/prefixes/0");
    }
  });

  test("answers 500 for the same key twice on one level page", async () => {
    activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, keys: ["a/x", "a/y", "a/x"] }));
    const answer = await post({ level: true, pattern: "a/" });
    expect(answer.status).toBe(500);
    expectKeyScanDefect(answer.body.error, "/keys/2");
  });

  test("answers 500 for an empty key on the top level, where no folder marker can be empty", async () => {
    activeProvider = levelProvider(async () => ({ ...EMPTY_LEVEL, keys: [""] }));
    const answer = await post({ level: true });
    expect(answer.status).toBe(500);
    expectKeyScanDefect(answer.body.error, "/keys/0");
  });

  test("answers 400 with the walk's own sentence for a cursor the walk refuses as not its own", async () => {
    const sentence = `This cursor was not written by the walk ${crypto.randomUUID()}. Open the folder again.`;
    const walk = mock<(options: KeyScanOptions) => Promise<KeyScanPage>>(async () => {
      throw new DatabaseConfigError(sentence, STAND_IN);
    });
    activeProvider = levelProvider(walk);

    const { status, body } = await post<{ error?: string }>({ level: true, cursor: "7" });

    expect(status).toBe(400);
    expect(body.error).toBe(sentence);
    expect(lastOptions(walk).cursor).toBe("7");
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
      // A level page with no prefixes field at all, which the legacy arm answered, left with LibreDB's move into its
      // provider package (#3182; backlog PP398): a package's level page answers its folders, an empty list where the
      // level holds none, and the host core refuses one without them.
    ];
    for (const { request, page } of cases) {
      activeProvider = levelProvider(async () => page);
      const answer = await post<KeyScanPage>(request);
      expect({ request, status: answer.status }).toEqual({ request, status: 200 });
      expect(answer.body).toStrictEqual(page);
    }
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
