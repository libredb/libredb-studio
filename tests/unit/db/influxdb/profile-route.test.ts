/**
 * InfluxDB's and InfluxDB 3's profile route cases: describe "POST /api/db/profile" > "refuses an InfluxQL connection
 * with a 400 that names the language, and sends nothing (InfluxDB spec 6.7)", "profiles an InfluxDB 3 table with the
 * route's SQL, on the session database, unqualified (R25, K19)" and "an InfluxDB 3 profile past the Core file limit
 * fails with the file-limit sentence (R25)", moved out of the shared test tests/api/db/profile.test.ts with their
 * titles, describe path, inputs and assertions kept, but the InfluxDB 3 connection's token, which is generated at run
 * time and asserted on nowhere. The harness is that file's host core install, factory stand-in and four `mock.module`
 * calls, copied as etcd's copy (tests/unit/db/etcd/profile-route.test.ts) writes them, with the InfluxDB fixtures the
 * cases read (`influxdbConnection`, `influxdb3Connection`, `jsonlAnswer`, `connectedInfluxdb3` and `sqlOf`). The rules
 * over every engine stay in that file: a language the route writes no profile in is refused on the PromQL and Cypher
 * refusal titles, and the route's SQL on the SQL titles; these cases pin InfluxQL's refusal, InfluxDB 3's unqualified
 * statements on the session database and its file-limit sentence. The pair's switch ports or removes
 * tests/unit/db/influxdb/ and names each title here in its case table.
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
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";
import { randomUUID } from "node:crypto";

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
const { InfluxDB3Provider, InfluxDBProvider } = await import("@/lib/db/providers/timeseries/influxdb/index");
const { createInfluxClient } = await import("@/lib/db/providers/timeseries/influxdb/client");
const { INFLUX_ERROR_SENTENCES } = await import("@/lib/db/providers/timeseries/influxdb/errors");
const { loadInfluxCapture } = await import("../../../helpers/influxdb-fixtures");
const { recordingInfluxTransport } = await import("../../../helpers/influxdb-transport");

// ─── Fixtures ───────────────────────────────────────────────────────────────
const influxdbConnection = {
  id: "test-influxdb",
  name: "Test InfluxDB",
  type: "influxdb" as const,
  host: "127.0.0.1",
  port: 8086,
  database: "home",
};

const influxdb3Connection = {
  id: "test-influxdb3",
  name: "Test InfluxDB 3",
  type: "influxdb3" as const,
  host: "127.0.0.1",
  port: 8181,
  password: randomUUID(),
  database: "home",
};

type InfluxCaptureT = import("../../../helpers/influxdb-fixtures").InfluxCapture;
type RecordedInfluxRequestT = import("../../../helpers/influxdb-transport").RecordedInfluxRequest;

/** A jsonl answer of these rows, in the shape the 3.12.0-core captures show. */
function jsonlAnswer(rows: readonly Record<string, unknown>[]): InfluxCaptureT {
  return {
    version: "3.12.0-core",
    name: "built",
    image: "built",
    capturedAt: "built",
    request: { method: "POST", path: "/api/v3/query_sql", query: {}, auth: "bearer" },
    status: 200,
    contentType: "application/jsonl",
    body: rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
  };
}

/**
 * The real InfluxDB 3 provider over the real client and a recording transport, connected to the seeded 3.12.0-core
 * server with Database `home` (`/ping` and the database listing are its captures); `rest` answers what the route
 * sends after the connect.
 */
async function connectedInfluxdb3(
  rest: readonly (InfluxCaptureT | ((request: RecordedInfluxRequestT) => InfluxCaptureT))[],
) {
  const wire = recordingInfluxTransport([
    loadInfluxCapture("3.12.0-core", "ping-auth"),
    loadInfluxCapture("3.12.0-core", "sql-databases"),
    ...rest,
  ]);
  const provider = new InfluxDB3Provider(
    { ...influxdb3Connection, createdAt: new Date(0) },
    {},
    { egress: ALLOWS_PRIVATE_HOSTS },
    (options, routes) => createInfluxClient(options, routes, wire.factory),
  );
  await provider.connect();
  return { provider, requests: wire.requests };
}

/** The statement and database of a recorded `/api/v3/query_sql` request. */
const sqlOf = (request: RecordedInfluxRequestT): { db: string; q: string } => JSON.parse(request.body as string);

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

  test("refuses an InfluxQL connection with a 400 that names the language, and sends nothing (InfluxDB spec 6.7)", async () => {
    // Correct as a fall-through: `offersColumnProfiling` names the two languages the route writes. The provider's own
    // declaration, so the refusal is the one a measurement's profile request meets.
    const influxql = new InfluxDBProvider({ ...influxdbConnection, createdAt: new Date(0) }).getCapabilities();
    const influxqlProvider = createMockProvider({ type: "influxdb", capabilities: influxql });
    mockGetOrCreateProvider.mockResolvedValueOnce(influxqlProvider);
    const body = {
      connection: influxdbConnection,
      tablePath: ["home", "refusal_probe_measurement"],
      columns: ["refusal_probe_field"],
    };

    const refused = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ error: string; code: string }>(refused);

    expect(refused.status).toBe(400);
    expect(data.code).toBe("CONFIG_ERROR");
    expect(data.error).toContain('"influxql"');
    expect(data.error).not.toContain("refusal_probe");
    expect(influxqlProvider.query).not.toHaveBeenCalled();
  });

  test("profiles an InfluxDB 3 table with the route's SQL, on the session database, unqualified (R25, K19)", async () => {
    const { provider, requests } = await connectedInfluxdb3([
      () => jsonlAnswer([{ total: 3 }]),
      () =>
        jsonlAnswer([
          {
            total_count: 3,
            non_null_count: 2,
            distinct_count: 2,
            min_value: 21,
            max_value: 22.5,
          },
        ]),
      () => jsonlAnswer([{ temp: 21 }, { temp: 22.5 }]),
    ]);
    mockGetOrCreateProvider.mockResolvedValueOnce(provider);
    const body = { connection: influxdb3Connection, tablePath: ["home"], columns: ["temp"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{
      tableName: string;
      totalRows: number;
      columns: { name: string; nullCount: number; distinctCount: number; sampleValues?: string[] }[];
    }>(res);
    await provider.disconnect();

    expect(res.status).toBe(200);
    expect(data).toMatchObject({ tableName: "home", totalRows: 3 });
    expect(data.columns).toEqual([
      expect.objectContaining({ name: "temp", nullCount: 1, distinctCount: 2, sampleValues: ["21", "22.5"] }),
    ]);
    // The three statements after the connect, each on the session database and naming the table unqualified.
    const sent = requests.slice(2).map(sqlOf);
    expect(sent.map((statement) => statement.db)).toEqual(["home", "home", "home"]);
    expect(sent[0].q).toBe('SELECT COUNT(*) AS total FROM "home"');
    expect(sent[1].q).toContain('COUNT(DISTINCT "temp") AS distinct_count');
    expect(sent[2].q).toBe('SELECT "temp" FROM "home" LIMIT 6');
  });

  test("an InfluxDB 3 profile past the Core file limit fails with the file-limit sentence (R25)", async () => {
    const { provider, requests } = await connectedInfluxdb3([loadInfluxCapture("3.12.0-core", "filelimit-sql")]);
    mockGetOrCreateProvider.mockResolvedValueOnce(provider);
    const body = { connection: influxdb3Connection, tablePath: ["home"], columns: ["temp"] };

    const res = await POST(createMockRequest("/api/db/profile", { method: "POST", body }) as never);
    const data = await parseResponseJSON<{ error: string }>(res);
    await provider.disconnect();

    expect(res.status).toBe(400);
    expect(data.error).toBe(INFLUX_ERROR_SENTENCES.fileLimit as string);
    // The first COUNT(*) failed the request: nothing was sent after it.
    expect(requests.slice(2).map((request) => sqlOf(request).q)).toEqual(['SELECT COUNT(*) AS total FROM "home"']);
  });
});
