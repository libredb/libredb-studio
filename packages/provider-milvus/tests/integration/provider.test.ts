/**
 * The Milvus record at its own seam, served as Studio's host reaches it: the open, which loads the wire on the first
 * open, maps the connection, builds the one client and reads GetVersion and nothing else, closing what it built on a
 * failure; every surface answering exactly what the module that owns it answers over the same catalog, so the record
 * composes and never reshapes; the console's run, cancel and byte bound; Load and Release refused on a read-only
 * connection; the call's time in whole seconds with its stop words; and the session's close ending what waits on it.
 *
 * Every client is the fake of tests/helpers/catalog-client.ts, which the record builds through the wire `fakeWire`
 * hands it; the real adapter over a recorded wire runs in milvus-provider.test.ts. Every context is written on the
 * served helper's test clock, so each deadline a sentence names is one set here, and no wait is on a timer: a held
 * answer settles when the test releases it or the request's own signal aborts.
 */
import { describe, expect, test } from "bun:test";
import { CallRefusalError } from "@libredb/provider-sdk/calls";
import { type MilvusClient, MilvusError } from "../../src/client";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
} from "../../src/errors";
import { previewMilvusMaintenance } from "../../src/maintenance";
import {
  readMilvusHealth,
  readMilvusIndexStats,
  readMilvusOverview,
  readMilvusTableStats,
} from "../../src/monitoring-reads";
import {
  countMilvusCollections,
  describeMilvusCollection,
  describeMilvusCollections,
  listMilvusCollectionNames,
  listMilvusCollections,
  listMilvusDatabases,
  readMilvusCollectionSource,
} from "../../src/objects";
import { type MilvusWire, milvusProviderImpl } from "../../src/provider";
import * as realWire from "../../src/wire";
import { readOnlySentence } from "../../src/write-policy";
import { expectCalls } from "../helpers/call-log";
import {
  createFakeMilvusClient,
  DOCS_INT64,
  DOCS_INT64_INDEX,
  type FakeCatalog,
  plainCollection,
  SYSTEM_INFO,
  settle,
  testSurface,
  wireIndex,
} from "../helpers/catalog-client";
import { OK_STATUS } from "../helpers/described";
import { dynamicColumn, scalarColumn, scalars } from "../helpers/field-data";
import {
  AGENT_METADATA,
  CLOCK,
  callContext,
  fakeWire,
  type Opening,
  openContext,
  READ_ONLY_CONNECTION,
  refusalOf,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";

/** A password made at run time: the record holds no secret, so no value is compared but the one this run sent. */
const TEST_PASSWORD = crypto.randomUUID();

const CATALOG: FakeCatalog = {
  databases: {
    default: [
      { describe: DOCS_INT64, indexes: [DOCS_INT64_INDEX], rowCount: "2000", partitions: ["_default", "part_a"] },
      { describe: plainCollection("notes"), indexes: [wireIndex("vec", "FLAT", "L2")], rowCount: "7" },
    ],
    probe_db: [{ describe: plainCollection("other", "probe_db"), indexes: [wireIndex("vec", "FLAT", "L2")] }],
  },
  metrics: SYSTEM_INFO,
};

const QUERY = 'POST /v2/vectordb/entities/query\n{"collectionName": "docs_int64", "filter": "", "limit": 10}';

/** A session's view over a fake client, the record built over the wire that hands it out. */
function over(catalog: FakeCatalog = CATALOG, opening: Opening = {}, seams: { sleep?: typeof sleepUntilStopped } = {}) {
  const client = createFakeMilvusClient(catalog);
  const wire = fakeWire(client);
  const record = served({ loadWire: wire.loadWire, ...seams });
  const provider = servedProvider(opening, record);
  return { provider, client, wire, record };
}

/** A connected session whose call log starts empty. */
async function connected(...args: Parameters<typeof over>) {
  const built = over(...args);
  await built.provider.connect();
  built.client.calls.length = 0;
  return built;
}

const failure = (pending: Promise<unknown>): Promise<Error> => rejection(pending) as Promise<Error>;

/** A pause that holds until its signal aborts, so a poll waits on the session or the caller, never on a timer. */
let sleeping: () => void = () => {};
function sleepUntilStopped(_ms: number, signal: AbortSignal): Promise<void> {
  sleeping();
  return new Promise<void>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

describe("the open", () => {
  test("the entry's import loads no driver, and the first open loads the wire once", async () => {
    let loads = 0;
    const client = createFakeMilvusClient(CATALOG);
    const wire = fakeWire(client);
    const impl = milvusProviderImpl({
      now: CLOCK.now,
      loadWire: async () => {
        loads += 1;
        return wire.loadWire();
      },
    });
    // The implementation is what the entry builds: nothing of the wire is loaded until a session opens.
    expect(loads).toBe(0);
    const first = await impl.open(openContext());
    expect(loads).toBe(1);
    await impl.open(openContext());
    expect(loads).toBe(1);
    expect(wire.built()).toBe(2);
    expect(first.serverVersion).toBe("v3.0.2");
  });

  test("maps the connection, builds one client, reads GetVersion and nothing else", async () => {
    const { provider, client, wire } = over();
    await provider.connect();
    expect(wire.opened).toHaveLength(1);
    expect(wire.opened[0]?.target).toBe("dns:127.0.0.1:19530");
    expect(wire.opened[0]?.database).toBe("default");
    expectCalls(client, [{ method: "getVersion", args: ["default"] }]);
    expect(provider.opened().cautions).toBeUndefined();
  });

  test("the connection's database is the one every surface defaults to", async () => {
    const { provider, client } = await connected(CATALOG, { connection: { database: "probe_db" } });
    expect((await provider.listContainers()).find((container) => container.isSessionDefault)?.name).toBe("probe_db");
    expect((await provider.getTableStats()).map((row) => row.tableName)).toEqual(["other"]);
    expect(client.calls.every((call) => call.args?.[0] === "probe_db")).toBe(true);
  });

  test("a connection the mapping refuses never reaches the client", async () => {
    const { provider, wire } = over(CATALOG, { connection: { host: "http://localhost" } });
    expect(await failure(provider.connect())).toBeInstanceOf(DatabaseConfigError);
    expect(wire.built()).toBe(0);
    expect(provider.isConnected()).toBe(false);
  });

  test("a client that cannot be built is worded by the error table", async () => {
    const wire: MilvusWire = {
      ...realWire,
      createGrpcMilvusClient: async () => {
        throw new MilvusError("not-connected", "ECONNREFUSED");
      },
    };
    const provider = servedProvider({}, served({ loadWire: async () => wire }));
    const error = await failure(provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toStartWith("No Milvus answered a plaintext connection at 127.0.0.1:19530.");
    expect(provider.isConnected()).toBe(false);
  });

  test("a GetVersion the server refuses fails the open and closes the client it built", async () => {
    const { provider, client } = over();
    client.on("getVersion", () => new MilvusError("unauthenticated", "auth check failure", { grpcCode: 16 }));
    const error = await failure(provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(client.closes()).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("close closes the one client", async () => {
    const { provider, client } = await connected();
    await provider.disconnect();
    expect(client.closes()).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("an open with no time left is the timeout, and builds no client", async () => {
    const { record, wire } = over();
    const error = await rejection(record.open({ ...openContext(), deadline: CLOCK.mark() + 900 }));
    expect(refusalOf(error)).toEqual({
      kind: "timeout",
      message: "The connection reached its deadline of 0 ms. (it had no time left and sent nothing)",
    });
    expect(wire.built()).toBe(0);
  });

  // The legacy connect took min(10 s, queryTimeout) in exact milliseconds; the time left stays whole seconds.
  test.each([
    { handed: 4_000, left: 60_000, named: 4_000 },
    { handed: 2_500, left: 60_000, named: 2_500 },
    { handed: 400, left: 60_000, named: 400 },
    { handed: 60_000, left: 60_000, named: 10_000 },
    { handed: 5_000, left: 3_400, named: 3_000 },
  ])(
    "the open waits the statement timeout it is handed, under the surface's 10 s and the time left: $handed ms handed, $left ms left",
    async ({ handed, left, named }) => {
      const client = createFakeMilvusClient(CATALOG);
      const deadlines: number[] = [];
      const spied: MilvusClient = {
        ...client,
        getVersion: (options) => {
          deadlines.push(options.deadline);
          return client.getVersion(options);
        },
      };
      const record = served({ loadWire: fakeWire(spied).loadWire });
      const context = { ...openContext({ queryTimeout: left }), statementTimeoutMs: handed };
      const at = CLOCK.now();
      await record.open(context);
      // Sent, never refused as no time left: a sub-second statement timeout bounds the read, as legacy's did.
      expect(deadlines).toEqual([at + named]);

      const refused = over();
      refused.client.on("getVersion", () => new MilvusError("deadline-exceeded", "Deadline exceeded"));
      const error = await rejection(
        refused.record.open({ ...openContext({ queryTimeout: left }), statementTimeoutMs: handed }),
      );
      expect(refusalOf(error).kind).toBe("timeout");
      expect(refusalOf(error).message).toStartWith(
        `The connection reached its deadline of ${named.toLocaleString("en-US")} ms.`,
      );
    },
  );
});

describe("the object surface is objects.ts's", () => {
  test("listContainers is the database listing, and nothing nests under a database", async () => {
    const { provider, client } = await connected();
    expect(await provider.listContainers()).toEqual(
      await listMilvusDatabases(createFakeMilvusClient(CATALOG), testSurface()),
    );
    client.calls.length = 0;
    expect(await provider.listContainers(["default"])).toEqual([]);
    expect(client.calls).toEqual([]);
  });

  test("an execution profile's session lists the connection's own database alone, with no call", async () => {
    const { provider, client } = await connected(CATALOG, {
      policy: AGENT_METADATA,
      connection: { database: "probe_db" },
    });
    expect(await provider.listContainers()).toEqual([
      { path: ["probe_db"], name: "probe_db", level: 0, isSessionDefault: true },
    ]);
    expect(client.calls).toEqual([]);
  });

  test("countObjects and listObjects are one listing each, for the container's database", async () => {
    const { provider, client } = await connected();
    const other = createFakeMilvusClient(CATALOG);
    expect(await provider.countObjects(["probe_db"])).toEqual(
      await countMilvusCollections(other, testSurface(), "probe_db"),
    );
    expect(await provider.listObjects(["probe_db"], "collection")).toEqual(
      await listMilvusCollections(other, testSurface(), "probe_db"),
    );
    expectCalls(client, [
      { method: "showCollections", args: ["probe_db"] },
      { method: "showCollections", args: ["probe_db"] },
    ]);
  });

  test("describeObject, describeObjects and readObjectSource answer what objects.ts answers", async () => {
    const { provider } = await connected();
    const other = createFakeMilvusClient(CATALOG);
    expect(await provider.describeObject(["default", "docs_int64"], "collection")).toEqual(
      await describeMilvusCollection(other, testSurface(), "default", "docs_int64"),
    );
    const names = await listMilvusCollectionNames(other, testSurface(), "default");
    expect(await provider.describeObjects(["default"], "collection", 1)).toEqual(
      await describeMilvusCollections(other, testSurface(), "default", names, 1),
    );
    expect(await provider.readObjectSource(["default", "docs_int64"], "collection")).toEqual(
      await readMilvusCollectionSource(other, testSurface(), "default", "docs_int64"),
    );
  });

  test("a path of the wrong shape and a kind Milvus does not declare are refused with no call", async () => {
    const { provider, client } = await connected();
    const refusals = await Promise.all([
      failure(provider.countObjects([])),
      failure(provider.listObjects(["a", "b"], "collection")),
      failure(provider.describeObjects([], "collection")),
      failure(provider.describeObject(["docs_int64"], "collection")),
      failure(provider.readObjectSource(["default"], "collection")),
      failure(provider.describeObject(["default", "docs_int64", "vec"], "collection")),
      failure(provider.listObjects(["default"], "table")),
      failure(provider.describeObject(["default", "docs_int64"], "table")),
      failure(provider.describeObjects(["default"], "table")),
      failure(provider.readObjectSource(["default", "docs_int64"], "table")),
    ]);
    // Studio's host and the SDK's serve check each container and kind against the manifest's object model; an object's
    // path is the record's to read, refused in the legacy sentence.
    const [describeShape, sourceShape, deeper] = refusals.splice(3, 3) as [Error, Error, Error];
    for (const refusal of refusals) expect(refusal).toBeInstanceOf(CallRefusalError);
    expect(describeShape).toBeInstanceOf(QueryError);
    expect(describeShape.message).toBe('A Milvus "collection" path is [database, name], received ["docs_int64"]');
    expect(sourceShape).toBeInstanceOf(QueryError);
    expect(sourceShape.message).toBe('A Milvus "collection" path is [database, name], received ["default"]');
    expect(deeper.message).toBe(
      'A Milvus "collection" path is [database, name], received ["default","docs_int64","vec"]',
    );
    expect(client.calls).toEqual([]);
  });
});

describe("monitoring is monitoring-reads.ts's", () => {
  test("health, the overview with the version read at the open, the tables and the indexes", async () => {
    const { provider } = await connected();
    const other = createFakeMilvusClient(CATALOG);
    expect(await provider.getHealth()).toEqual(await readMilvusHealth(other, testSurface()));
    expect(await provider.getOverview()).toEqual(
      await readMilvusOverview(other, testSurface(), "default", { reported: "v3.0.2", major: 3, minor: 0 }),
    );
    expect(await provider.getTableStats()).toEqual(await readMilvusTableStats(other, testSurface(), "default"));
    expect(await provider.getTableStats("probe_db")).toEqual(
      await readMilvusTableStats(other, testSurface(), "probe_db"),
    );
    expect(await provider.getIndexStats()).toEqual(await readMilvusIndexStats(other, testSurface(), "default"));
    expect(await provider.getIndexStats("probe_db")).toEqual(
      await readMilvusIndexStats(other, testSurface(), "probe_db"),
    );
  });

  test("an unoffered panel is refused as the SDK's serve refuses it", async () => {
    // Studio's host and the SDK's serve refuse a panel the manifest does not offer before the record is called, so the
    // implementation is called directly, as a caller that skipped that check would, and answers the very refusal serve
    // answers for the same request: no provider error kind, the call refusal of the panel rule.
    const request = { panel: "slowQueries", limit: 10 } as const;
    const client = createFakeMilvusClient(CATALOG);
    const impl = milvusProviderImpl({ loadWire: fakeWire(client).loadWire, now: CLOCK.now });
    const opened = await impl.open(openContext());
    client.calls.length = 0;
    const error = await rejection(impl.monitoring?.panel?.(opened.handle, request, callContext()));
    expect(error).toBeInstanceOf(CallRefusalError);
    expect(refusalOf(error).kind).toBeUndefined();
    expect(client.calls).toEqual([]);

    const { record } = over();
    const session = await record.open(openContext());
    const refused = await rejection(record.monitoring?.panel?.(session.handle, request, callContext()));
    expect(refused).toBeInstanceOf(CallRefusalError);
    expect((error as CallRefusalError).refusals).toEqual((refused as CallRefusalError).refusals);
    expect((error as CallRefusalError).refusals).toEqual([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
  });
});

describe("maintenance is maintenance.ts's", () => {
  test("the preview, over the session's own client", async () => {
    const { provider } = await connected();
    expect(await provider.previewMaintenance("load", ["default", "docs_int64"])).toEqual(
      await previewMilvusMaintenance(createFakeMilvusClient(CATALOG), testSurface(), "load", ["default", "docs_int64"]),
    );
  });

  test("Load and Release run with the collection as the target and the database as the container", async () => {
    const { provider, client } = await connected();
    const loaded = await provider.runMaintenance("load", "docs_int64", "default");
    expect(loaded.message).toStartWith("Loaded: collection docs_int64 of database default");
    const released = await provider.runMaintenance("release", "other", "probe_db");
    expect(released.message).toStartWith("Released: collection other of database probe_db");
    expect(client.calls.map((call) => [call.method, call.args?.[0]])).toEqual([
      ["getLoadState", "default"],
      ["loadCollection", "default"],
      ["getLoadingProgress", "default"],
      ["releaseCollection", "probe_db"],
    ]);
  });

  test("a Load's poll runs inside the call's deadline", async () => {
    const { provider } = await connected(
      { ...CATALOG, progress: ["0"] },
      { queryTimeout: 4_500 },
      // The pause moves the test clock, so the poll's seconds are the clock's.
      { sleep: async (ms: number) => CLOCK.advance(ms) },
    );
    const result = await provider.runMaintenance("load", "docs_int64", "default");
    // 4.5 s left: D is 4 s, so the poll reads at 0, 1, 2 and 3 seconds and stops before a read the deadline would cut.
    expect(result.message).toBe(
      "Loading 0%, continues on the server: Studio stopped watching after 3 seconds, and collection docs_int64 reads Loaded once Milvus finishes.",
    );
  });
});

describe("a read-only connection, down to the session's client", () => {
  test.each([
    ["the connection's own toggle", { policy: READ_ONLY_CONNECTION }, "connection"],
    ["the operator's seed file", { policy: READ_ONLY_CONNECTION, seedId: "vectors-read" }, "seed"],
    ["an execution profile", { policy: AGENT_METADATA }, "execution-profile"],
  ] as const)(
    "Load and Release are refused on a read-only connection before any request: %s",
    async (_where, opening, source) => {
      // A user of its own, so the seed stage lets the read-only seed open.
      const { provider, client } = await connected(CATALOG, {
        ...opening,
        connection: { user: "reader", password: TEST_PASSWORD },
      });
      for (const operation of ["load", "release"] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, each sending nothing.
        const error = await failure(provider.runMaintenance(operation, "docs_int64", "default"));
        expect(error).toBeInstanceOf(QueryError);
        expect(error.message).toBe(readOnlySentence(source));
      }
      expect(client.calls).toEqual([]);
    },
  );

  test("the read-only refusal of Load, Release and their previews is answered as not sent, as the host reads it", async () => {
    const { record, provider, client } = await connected(CATALOG, {
      policy: READ_ONLY_CONNECTION,
      connection: { user: "reader", password: TEST_PASSWORD },
    });
    const handle = provider.opened().handle;
    for (const operation of ["load", "release"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, each sending nothing.
      const run = await rejection(
        record.maintenance?.run?.(handle, { operation, target: "docs_int64", container: "default" }, callContext()),
      );
      expect(refusalOf(run)).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: readOnlySentence("connection"),
      });
      // oxlint-disable-next-line no-await-in-loop -- the preview of the same operation, refused the same way.
      const preview = await rejection(
        record.maintenance?.preview?.(handle, { operation, path: ["default", "docs_int64"] }, callContext()),
      );
      expect(refusalOf(preview)).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: readOnlySentence("connection"),
      });
    }
    expect(client.calls).toEqual([]);
  });

  test("every read still answers in read-only mode, and the Load preview is refused as the Load is", async () => {
    const { provider, client } = await connected(CATALOG, { policy: READ_ONLY_CONNECTION });
    expect(await provider.listObjects(["default"], "collection")).toHaveLength(2);
    // The preview describes a run the mode refuses, so it answers the mode's sentence in place of one (#1418).
    const error = await failure(provider.previewMaintenance("load", ["default", "docs_int64"]));
    expect(error.message).toBe(readOnlySentence("connection"));
    const sent = client.calls.map((call) => call.method);
    expect(sent).toEqual(["showCollections"]);
  });

  test("the same Load on a writable connection is sent, so the refusal above is the mode's", async () => {
    const { provider, client } = await connected();
    const result = await provider.runMaintenance("load", "docs_int64", "default");
    expect(result.success).toBe(true);
    expect(client.calls.map((call) => call.method)).toEqual(["getLoadState", "loadCollection", "getLoadingProgress"]);
  });
});

describe("engineUser, the principal an audit row names", () => {
  test("the configured user", async () => {
    const { provider } = await connected(CATALOG, { connection: { user: "reader", password: TEST_PASSWORD } });
    expect(provider.opened().engineUser).toBe("reader");
  });

  test("the part of a user:password token before its first colon, and nothing after it", async () => {
    const { provider } = await connected(CATALOG, { connection: { password: `reader:${TEST_PASSWORD}` } });
    expect(provider.opened().engineUser).toBe("reader");
  });

  test("the literal token for a token without a colon, and nothing with no credential", async () => {
    const withToken = await connected(CATALOG, { connection: { password: TEST_PASSWORD } });
    expect(withToken.provider.opened().engineUser).toBe("token");
    expect((await connected()).provider.opened().engineUser).toBeUndefined();
  });
});

describe("the console is execute.ts's", () => {
  test("bound parameters are refused before anything is read", async () => {
    const { provider, client, record } = await connected();
    const handle = provider.opened().handle;
    const error = await rejection(
      record.console.execute(handle, { statement: QUERY, page: { unlimited: true }, params: [1] }, callContext()),
    );
    // The manifest honours no params, so Studio's host and the SDK's serve refuse them before the record is called.
    expect(error).toBeInstanceOf(CallRefusalError);
    expect(client.calls).toEqual([]);
  });

  test("a request runs over the session's own client, in the database its body names", async () => {
    const { provider, client } = await connected();
    const result = await provider.query('POST /v2/vectordb/collections/list\n{"dbName": "probe_db"}');
    expect(JSON.stringify(result.rows)).toContain("other");
    expect(client.calls).toContainEqual({ method: "showCollections", args: ["probe_db"] });
  });

  test("cancelQuery answers false for an id that names no run", async () => {
    const { provider } = await connected();
    expect(await provider.cancelQuery("q-1759400000000-abcdef0123456789")).toBe(false);
  });

  test("a byte-cut result answers boundApplied, and a whole one none", async () => {
    // 300 rows of a 40,000-character text each pass the result's byte budget together; two do not.
    const big = "x".repeat(40_000);
    let count = 300;
    const { provider, client } = await connected();
    client.on("query", () => ({
      status: { code: 0, error_code: "Success", reason: "", retriable: false, detail: "", extra_info: {} },
      fields_data: [
        {
          type: "VarChar",
          field_name: "title",
          field: "scalars",
          scalars: { data: "string_data", string_data: { data: Array.from({ length: count }, () => big) } },
          field_id: "101",
          is_dynamic: false,
          valid_data: [],
        },
      ],
      collection_name: "docs_int64",
      output_fields: ["title"],
    }));
    const text =
      'POST /v2/vectordb/entities/query\n{"collectionName": "docs_int64", "filter": "", "limit": 1000, "outputFields": ["title"]}';
    const cut = await provider.execute(text);
    expect(cut.boundApplied).toBe(true);
    count = 2;
    const whole = await provider.execute(text);
    expect(whole.boundApplied).toBeUndefined();
  });

  test("a query whose rows hold different dynamic keys is served with each row's absent key left out, and a null stays null", async () => {
    const { provider, client } = await connected();
    client.on("query", () => ({
      status: OK_STATUS,
      fields_data: [
        scalarColumn("id", "Int64", scalars("long_data", ["1", "2"])),
        dynamicColumn(['{"beta": 6, "alpha": null}', '{"gamma": 1}']),
      ],
      collection_name: "docs_int64",
      output_fields: ["id", "$meta"],
    }));
    const result = await provider.query(QUERY);
    expect(result.fields).toEqual(["id", "beta", "alpha", "gamma"]);
    expect(result.sparseRows).toBe(true);
    expect(result.rows.map((row) => Object.assign({}, row))).toEqual([
      { id: "1", beta: 6, alpha: null },
      { id: "2", gamma: 1 },
    ]);
    expect(Object.hasOwn(result.rows[0], "alpha")).toBe(true);
  });

  test("a search over a dynamic collection leaves a row's absent key out too", async () => {
    const { provider, client } = await connected();
    client.on("search", () => ({
      status: OK_STATUS,
      collection_name: "docs_int64",
      session_ts: "0",
      results: {
        num_queries: "1",
        top_k: "2",
        fields_data: [dynamicColumn(['{"beta": 6}', '{"gamma": 1}'])],
        scores: [0.5, 0.25],
        ids: { int_id: { data: ["1", "2"] }, id_field: "int_id" },
        topks: ["2"],
        output_fields: ["$meta"],
        group_by_field_value: null,
        all_search_count: "2",
        distances: [],
        recalls: [],
        primary_field_name: "id",
        element_indices: null,
        group_by_field_values: [],
      },
    }));
    const result = await provider.query(
      'POST /v2/vectordb/entities/search\n{"collectionName": "docs_int64", "data": [[1, 0, 0, 0, 0, 0, 0, 0]], "annsField": "vec", "limit": 2}',
    );
    expect(result.sparseRows).toBe(true);
    expect(result.rows.map((row) => Object.keys(row))).toEqual([
      ["id", "distance", "beta"],
      ["id", "distance", "gamma"],
    ]);
  });

  test("a result with no dynamic column states no sparse rows, so an absent cell there stays refused", async () => {
    const { provider, client } = await connected();
    client.on("query", () => ({
      status: OK_STATUS,
      fields_data: [scalarColumn("id", "Int64", scalars("long_data", ["1", "2"]))],
      collection_name: "docs_int64",
      output_fields: ["id"],
    }));
    const result = await provider.query(QUERY);
    expect(result.sparseRows).toBeUndefined();
    expect(result.rows.map((row) => Object.assign({}, row))).toEqual([{ id: "1" }, { id: "2" }]);
  });
});

describe("the call's time and its stop words", () => {
  test("a caller's stop before the deadline is a cancel, and the deadline a timeout", async () => {
    // The caller goes while the read is in flight, with time left: a cancel.
    const { provider, client, record } = await connected();
    client.hold("query");
    const caller = new AbortController();
    const running = record.console.execute(
      provider.opened().handle,
      { statement: QUERY, page: { unlimited: true } },
      { ...callContext(), signal: caller.signal },
    );
    await settle();
    caller.abort(new Error("the caller went"));
    expect(refusalOf(await rejection(running))).toEqual({
      kind: "cancelled",
      message: "The entities/query request was cancelled.",
    });
    // The host aborts the call's signal at its deadline: the clock reads the deadline, so a timeout naming it.
    const host = new AbortController();
    const timed = record.console.execute(
      provider.opened().handle,
      { statement: QUERY, page: { unlimited: true } },
      { ...callContext(30_000), signal: host.signal },
    );
    await settle();
    CLOCK.advance(30_000);
    try {
      host.abort(new DOMException("The call reached its deadline", "TimeoutError"));
      const late = refusalOf(await rejection(timed));
      expect(late.kind).toBe("timeout");
      expect(late.message).toStartWith("The entities/query request reached its deadline of 30,000 ms.");
    } finally {
      CLOCK.advance(-30_000);
    }
  });

  test("a call with no time left answers its timeout and sends nothing", async () => {
    const { provider, client, record } = await connected();
    const error = await rejection(
      record.console.execute(
        provider.opened().handle,
        { statement: QUERY, page: { unlimited: true } },
        callContext(900),
      ),
    );
    expect(refusalOf(error)).toEqual({
      kind: "timeout",
      message: "The request reached its deadline of 0 ms. (it had no time left and sent nothing)",
    });
    const tree = await rejection(
      record.objects?.tree?.(provider.opened().handle, { action: "count", container: ["default"] }, callContext(900)),
    );
    expect(refusalOf(tree).kind).toBe("timeout");
    expect(client.calls).toEqual([]);
  });

  test("a permit wait past the deadline answers the timeout", async () => {
    const { provider, client, record } = await connected();
    const release = client.hold("describeCollection");
    const handle = provider.opened().handle;
    const holders = ["docs_int64", "notes", "docs_int64", "notes"].map((name) =>
      record.objects?.tree?.(
        handle,
        { action: "describe", path: ["default", name], kind: "collection" },
        callContext(),
      ),
    );
    await settle();
    expect(client.inFlight()).toBe(4);
    const host = new AbortController();
    const waiting = record.objects?.tree?.(
      handle,
      { action: "count", container: ["default"] },
      { ...callContext(10_000), signal: host.signal },
    );
    await settle();
    CLOCK.advance(10_000);
    try {
      host.abort(new DOMException("The call reached its deadline", "TimeoutError"));
      expect(refusalOf(await rejection(waiting))).toEqual({
        kind: "timeout",
        message:
          "The collection listing of database default reached its deadline of 10,000 ms. (it waited for a permit and sent nothing)",
      });
    } finally {
      CLOCK.advance(-10_000);
    }
    release();
    await Promise.all(holders);
    expect(client.calls.filter((call) => call.method === "showCollections")).toEqual([]);
  });
});

describe("the session's close", () => {
  test("closing the session ends both the lock wait and the poll's sleep", async () => {
    let slept = false;
    sleeping = () => {
      slept = true;
    };
    const { provider, client } = await connected({ ...CATALOG, progress: ["0"] }, {}, { sleep: sleepUntilStopped });
    const watching = failure(provider.runMaintenance("load", "docs_int64", "default"));
    await settle();
    expect(slept).toBe(true);
    const waiting = failure(provider.runMaintenance("load", "notes", "default"));
    await settle();
    // The second Load waits for the lock, so it sent nothing.
    expect(
      client.calls.filter((call) => call.args?.[1] !== undefined && JSON.stringify(call.args[1]).includes("notes")),
    ).toEqual([]);
    await provider.disconnect();
    const [poll, lock] = await Promise.all([watching, waiting]);
    expect(poll).toBeInstanceOf(QueryError);
    expect(poll.message).toBe(
      "Studio stopped watching the load because the connection closed; Milvus continues the load on the server.",
    );
    expect(lock).toBeInstanceOf(QueryError);
    expect(lock.message).toBe(
      "This Load waited for another Load on this connection, and the connection closed first; nothing was sent.",
    );
    expect(lock).not.toBeInstanceOf(QueryCancelledError);
    sleeping = () => {};
  });
});
