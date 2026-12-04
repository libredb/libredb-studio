/**
 * The Qdrant record at its own seam (vector-family spec 3.13, 6.2, 6.6, 6.7), served as Studio's host reaches it: the
 * open with its two requests, closing what it built on a failure; the version's gate reaching the payload sample; one
 * limiter permit per read; a console request's failures worded by the error table with the request's deadline; a
 * cancel by run id; the call's time in whole seconds and its stop words; and that every surface answers exactly what
 * the module that owns it answers over the same answers, so the record composes and never reshapes.
 *
 * Every transport comes from `fakeClients` (tests/helpers/surface-client.ts), which answers from the captures of the
 * seeded server behind the real REST client; the captures replayed request by request run in qdrant-provider.test.ts.
 * Every context is written on the served helper's test clock, so each deadline a sentence names is one set here, and
 * no wait is on a timer: a held answer settles on a promise the test or the request's own signal settles.
 */
import { describe, expect, test } from "bun:test";
import { CallRefusalError, type ProviderImpl } from "@libredb/provider-sdk/calls";
import type { QdrantAnswer, QdrantRequest, QdrantRouteTemplates } from "../../src/client";
import { QDRANT_DEFAULT_PORT } from "../../src/connection-options";
import { AuthenticationError, ConnectionError, DatabaseConfigError, QueryCancelledError } from "../../src/errors";
import { qdrantTableQuery } from "../../src/generators";
import { toQdrantIndexStats, toQdrantTableStats } from "../../src/monitoring";
import { readQdrantConsoleFacts, VISIBLE_TO_CREDENTIAL } from "../../src/objects";
import { QDRANT_LIMITER_OPTIONS, QDRANT_ROUTE_TEMPLATES, qdrantProviderImpl } from "../../src/provider";
import { parseQdrantRequest, qdrantPhase0, qdrantPhase1 } from "../../src/request";
import { qdrantResult } from "../../src/results";
import { readQdrantCollection } from "../../src/schema";
import { QdrantTransportFailure } from "../../src/transport-failures";
import { expectCalls } from "../helpers/call-log";
import { capturedText } from "../helpers/facts";
import { QDRANT_FIXTURE_ROUTES } from "../helpers/routes";
import {
  CLOCK,
  callContext,
  EDITOR,
  legacyResult,
  type Opening,
  openContext,
  refusalOf,
  rejection,
  served,
  servedProvider,
} from "../helpers/served";
import { type Answering, fakeClients } from "../helpers/surface-client";
import { recordedAnswer, resultOf, SEEDED_COLLECTIONS, vectorCapture } from "../helpers/surface-fixtures";

/** A key made at run time: the record holds no key, so no value is compared but the one this run sent. */
const TEST_PASSWORD = crypto.randomUUID();

const status = (code: number, text: string): QdrantAnswer => ({
  status: code,
  contentType: "text/plain",
  retryAfter: null,
  text,
});

const json = (code: number, text: string): QdrantAnswer => ({ ...status(code, text), contentType: "application/json" });

/** The recorded server, with one operation's answer replaced. */
function answering(op: QdrantRequest["op"], answer: QdrantAnswer): Answering {
  return (request) => (request.op === op ? answer : recordedAnswer(request));
}

function providerOf(answer?: Answering, opening: Opening = {}) {
  const clients = fakeClients(answer);
  const provider = servedProvider(opening, clients.factory);
  return { provider, clients };
}

async function connected(...args: Parameters<typeof providerOf>) {
  const built = providerOf(...args);
  await built.provider.connect();
  built.clients.calls.length = 0;
  return built;
}

const DESCRIBED = SEEDED_COLLECTIONS.map((name) =>
  readQdrantCollection(name, resultOf(vectorCapture(`describe-${name}`))),
);

const QUERY = 'POST /collections/docs/points/query\n{"query": 42, "using": "text", "limit": 3}';

/**
 * An answer held until `release` is called, or refused when the request's own signal aborts, as the transport does;
 * `reached` resolves when the request arrives.
 */
function held() {
  let arrive: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  let release: (answer: QdrantAnswer) => void = () => {};
  const answer = (signal: AbortSignal) =>
    new Promise<QdrantAnswer>((resolve, reject) => {
      release = resolve;
      arrive();
      signal.addEventListener(
        "abort",
        () => reject(new QdrantTransportFailure("aborted", "The request was stopped before its answer arrived.")),
        { once: true },
      );
    });
  return { reached, answer, release: (value: QdrantAnswer) => release(value) };
}

describe("declarations", () => {
  test("the constructor validates nothing and builds no client", () => {
    const { provider, clients } = providerOf(undefined, { connection: { user: "refused-at-connect" } });
    expect(provider.isConnected()).toBe(false);
    expect(clients.built).toEqual([]);
  });

  test("a request is run as written: no limit is added and there is no page two", async () => {
    const { provider } = await connected();
    const answer = await provider.execute("GET /collections");
    expect(answer.pageApplied).toBe(false);
    expect(answer.boundApplied).toBeUndefined();
    expect((await legacyResult(answer)).rowCount).toBe(SEEDED_COLLECTIONS.length);
  });

  test("the limiter's bounds are spec 6.6's", () => {
    expect(QDRANT_LIMITER_OPTIONS).toEqual({ perProvider: 4, perEngine: 16, queueDepth: 64 });
  });

  test("the client's route table is the 17 routes of the pinned OpenAPI's v1 fixture", () => {
    // The client reads a route's query keys as a set, so their order is not compared.
    const normalised = (table: QdrantRouteTemplates) =>
      Object.fromEntries(
        Object.entries(table).map(([op, route]) => [op, { ...route, query: [...route.query].sort() }]),
      );
    expect(normalised(QDRANT_ROUTE_TEMPLATES)).toEqual(normalised(QDRANT_FIXTURE_ROUTES));
    expect(Object.keys(QDRANT_ROUTE_TEMPLATES)).toHaveLength(17);
  });
});

describe("connect", () => {
  test("exactly two requests, GET / and then GET /collections, with the route table", async () => {
    const { provider, clients } = providerOf();
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    expectCalls(clients, ["root", "get_collections"]);
    expect(clients.built).toHaveLength(1);
    expect(clients.built[0]?.origin).toEqual({ scheme: "http", host: "127.0.0.1", port: QDRANT_DEFAULT_PORT });
    expect(clients.built[0]?.headers).toEqual({});
  });

  test("a refused connection builds no client and sends nothing", async () => {
    // A secret holding a line break, which no header can carry.
    const { provider, clients } = providerOf(undefined, { connection: { password: `${crypto.randomUUID()}\n` } });
    expect(await rejection(provider.connect())).toBeInstanceOf(DatabaseConfigError);
    expect(clients.built).toEqual([]);
    expectCalls(clients, []);
    expect(provider.isConnected()).toBe(false);
  });

  test("a 401 on the collection list is the API key's refusal, and the client is closed", async () => {
    const { provider, clients } = providerOf(answering("get_collections", status(401, "Invalid API key or JWT")));
    expect(await rejection(provider.connect())).toBeInstanceOf(AuthenticationError);
    expect(((await rejection(provider.connect())) as Error).message).toContain("Qdrant refused the API key or JWT");
    expect(clients.closed()).toBe(2);
    expect(provider.isConnected()).toBe(false);
  });

  test("a 403 on the collection list says the credential may not list collections", async () => {
    const forbidden = json(403, '{"status":{"error":"Forbidden: Global access is required"}}');
    const { provider } = providerOf(answering("get_collections", forbidden));
    expect(((await rejection(provider.connect())) as Error).message).toContain("not allowed to list collections");
  });

  test("an empty collection list connects with no warning", async () => {
    const empty = json(200, '{"result":{"collections":[]},"status":"ok","time":0}');
    const { provider } = providerOf(answering("get_collections", empty));
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
  });

  test("disconnect closes the one client", async () => {
    const { provider, clients } = await connected();
    await provider.disconnect();
    expect(clients.closed()).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("a key over plaintext to a remote host is refused before a client is built, naming its three ways out", async () => {
    const { provider, clients } = providerOf(undefined, {
      connection: { host: "qdrant.example.com", password: crypto.randomUUID() },
    });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    for (const exit of ["SSL / TLS", "SSH tunnel", "clear the"]) expect((error as Error).message).toContain(exit);
    expect(clients.built).toEqual([]);
  });

  test("a read-only seed with no key is refused with the no-secret sentence before any request", async () => {
    const { provider, clients } = providerOf(undefined, {
      seedId: "vectors",
      policy: { ...EDITOR, refuseWrites: true },
    });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toStartWith("Credential warning: ");
    expect(clients.built).toEqual([]);
  });

  // The legacy connect waited min(10 s, queryTimeout) in exact milliseconds; the time left stays whole seconds.
  test.each([
    { handed: 4_000, left: 60_000, named: 4_000 },
    { handed: 2_500, left: 60_000, named: 2_500 },
    { handed: 400, left: 60_000, named: 400 },
    { handed: 60_000, left: 60_000, named: 10_000 },
    { handed: 5_000, left: 3_400, named: 3_000 },
  ])(
    "the open waits the statement timeout it is handed, under the surface's 10 s and the time left: $handed ms handed, $left ms left",
    async ({ handed, left, named }) => {
      const clients = fakeClients((request) => {
        if (request.op === "root") throw new QdrantTransportFailure("timeout", "late");
        return recordedAnswer(request);
      });
      const record = served(
        qdrantProviderImpl({ createTransport: clients.factory, now: CLOCK.now }) as ProviderImpl<unknown>,
      );
      const error = await rejection(
        record.open({ ...openContext({ queryTimeout: left }), statementTimeoutMs: handed }),
      );
      expect(refusalOf(error)).toEqual({
        kind: "timeout",
        message: `The request to Qdrant did not finish within ${named} ms, so Studio stopped waiting.`,
      });
      // Sent, never refused as no time left: a sub-second statement timeout bounds the request, as legacy's did.
      expectCalls(clients, ["root"]);
    },
  );

  test("the open's requests stop at the statement timeout it is handed, never only at the deadline", async () => {
    const hanging = held();
    const clients = fakeClients((request, signal) =>
      request.op === "root" ? hanging.answer(signal) : recordedAnswer(request),
    );
    const record = served(
      qdrantProviderImpl({ createTransport: clients.factory, now: CLOCK.now }) as ProviderImpl<unknown>,
    );
    const context = { ...openContext(), statementTimeoutMs: 1 };
    const error = await rejection(record.open(context));
    expect(refusalOf(error)).toEqual({
      kind: "timeout",
      message: "The request to Qdrant did not finish within 1 ms, so Studio stopped waiting.",
    });
    expect(context.signal.aborted).toBe(false);
  });
});

describe("the version reaches the payload sample", () => {
  test.each([
    ["1.19.1", true],
    ["1.19.0", true],
    ["1.18.3", false],
    ["1.20.0-dev", false],
  ])("a server reporting %s samples by slice: %s", async (version, slice) => {
    const root = json(200, JSON.stringify({ title: "qdrant", version }));
    const { provider, clients } = await connected(answering("root", root));
    await provider.describeObject(["docs"], "collection");
    expect(String(clients.calls[1]?.args?.[1]).includes('"slice"')).toBe(slice);
  });

  test("a server reporting no version connects and samples the first page", async () => {
    const root = json(200, '{"title":"qdrant"}');
    const { provider, clients } = await connected(answering("root", root));
    await provider.describeObject(["docs"], "collection");
    expect(clients.calls[1]?.args?.[1]).toBe('{"limit":1000,"with_payload":true,"with_vector":false}');
  });
});

describe("the surfaces compose and never reshape", () => {
  test("the tree: no container, the count, the listing", async () => {
    const { provider, clients } = await connected();
    expect(await provider.listContainers()).toEqual([]);
    expect(await provider.countObjects([])).toEqual({ collection: { count: 7 } });
    expect((await provider.listObjects([], "collection")).map((object) => object.name)).toEqual([
      ...SEEDED_COLLECTIONS,
    ]);
    expectCalls(clients, ["get_collections", "get_collections"]);
  });

  test("with a credential the listing is labelled as what it may see", async () => {
    const { provider } = await connected(undefined, { connection: { password: TEST_PASSWORD } });
    expect(await provider.countObjects([])).toEqual({ collection: { count: 7, sampledFrom: VISIBLE_TO_CREDENTIAL } });
  });

  test("describeObject, describeObjects and the Source make objects.ts's reads", async () => {
    const { provider, clients } = await connected();
    await provider.describeObject(["plain"], "collection");
    expectCalls(clients, ["get_collection", "scroll_points"]);
    clients.calls.length = 0;
    const batch = await provider.describeObjects([], "collection", 3);
    expect(batch.details).toHaveLength(3);
    expectCalls(clients, ["get_collections", "get_collection", "get_collection", "get_collection"]);
    clients.calls.length = 0;
    await provider.readObjectSource(["docs"], "collection");
    expect(clients.calls).toHaveLength(6);
  });

  test("the panels are monitoring.ts's over the same descriptions", async () => {
    const { provider } = await connected();
    expect(await provider.getTableStats()).toEqual(toQdrantTableStats(DESCRIBED));
    expect(await provider.getIndexStats()).toEqual(toQdrantIndexStats(DESCRIBED));
    expect((await provider.getOverview()).version).toBe("1.19.1");
    expect((await provider.getHealth()).databaseSize).toBe("N/A");
  });

  test("a surface's failure is worded by errors.ts: a 503 is a connection error", async () => {
    const { provider } = await connected(answering("get_collection", status(503, "Service Unavailable")));
    expect(await rejection(provider.describeObject(["docs"], "collection"))).toBeInstanceOf(ConnectionError);
  });

  test("a surface read whose request fails before any answer is worded by errors.ts, not passed through raw", async () => {
    const { provider } = await connected((request) => {
      if (request.op === "get_collection") throw new Error("socket closed");
      return recordedAnswer(request);
    });
    const failure = await rejection(provider.describeObject(["docs"], "collection"));
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("in a way Studio does not recognise");
    expect((failure as Error).message).not.toBe("socket closed");
  });

  test("a surface read takes one permit each: twenty descriptions never put five in flight", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `c${index}`);
    // The first four descriptions are held until all four are in flight, then every answer is given at once: a
    // fifth admitted before the release would be counted, and no timer decides when an answer arrives.
    let holding = 0;
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { provider, clients } = await connected(async (request) => {
      if (request.op === "get_collections") {
        return json(200, JSON.stringify({ result: { collections: names.map((name) => ({ name })) } }));
      }
      if (request.op === "get_collection" && holding < 4) {
        holding += 1;
        if (holding === 4) release();
        await released;
      }
      return recordedAnswer({ ...request, params: { collection_name: "plain" } });
    });
    await provider.describeObjects([], "collection");
    expect(clients.maxInFlight()).toBeLessThanOrEqual(4);
  });

  test("an unoffered panel is refused as the SDK's serve refuses it", async () => {
    // Studio's host and the SDK's serve refuse a panel the manifest does not offer before the record is called, so the
    // implementation is called directly, as a caller that skipped that check would, and answers the very refusal serve
    // answers for the same request: no provider error kind, the call refusal of the panel rule.
    const request = { panel: "slowQueries", limit: 10 } as const;
    const clients = fakeClients();
    const impl = qdrantProviderImpl({ createTransport: clients.factory, now: CLOCK.now });
    const opened = await impl.open(openContext());
    clients.calls.length = 0;
    const error = await rejection(impl.monitoring?.panel?.(opened.handle, request, callContext()));
    expect(error).toBeInstanceOf(CallRefusalError);
    expect(refusalOf(error).kind).toBeUndefined();
    expectCalls(clients, []);

    const record = served(qdrantProviderImpl({ createTransport: fakeClients().factory, now: CLOCK.now }));
    const session = await record.open(openContext());
    const refused = await rejection(record.monitoring?.panel?.(session.handle, request, callContext()));
    expect(refused).toBeInstanceOf(CallRefusalError);
    expect((error as CallRefusalError).refusals).toEqual((refused as CallRefusalError).refusals);
    expect((error as CallRefusalError).refusals).toEqual([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
    expect((error as CallRefusalError).message).toBe((refused as CallRefusalError).message);
  });
});

describe("the query path", () => {
  test("a request is execute.ts's: one call for one request", async () => {
    const { provider, clients } = await connected();
    await provider.query("GET /collections/docs");
    expectCalls(clients, ["get_collection"]);
  });

  test("a legacy name such as a:b, listed by the server, opens from the tree with exactly one scroll of that collection", async () => {
    const listed = json(200, '{"result":{"collections":[{"name":"a:b"}]},"status":"ok","time":0}');
    const scrolled = json(200, '{"result":{"points":[],"next_page_offset":null},"status":"ok","time":0}');
    const { provider, clients } = await connected((request) =>
      request.op === "get_collections"
        ? listed
        : request.op === "scroll_points"
          ? scrolled
          : recordedAnswer({ ...request, params: { collection_name: "plain" } }),
    );
    const [object] = await provider.listObjects([], "collection");
    clients.calls.length = 0;
    await provider.query(qdrantTableQuery(object?.path ?? []));
    // execute.ts describes a point route's collection before it runs the request (spec 6.6, phase 1).
    expect(clients.calls.map((call) => [call.method, call.args?.[0]])).toEqual([
      ["get_collection", "a:b"],
      ["scroll_points", "a:b"],
    ]);
  });

  test("a console request's failure is worded by errors.ts, with the request's own deadline", async () => {
    const missing = status(404, "Not found: Collection `gone` doesn't exist!");
    const { provider } = await connected(answering("get_collection", missing));
    expect(((await rejection(provider.query("GET /collections/gone"))) as Error).message).toBe(
      "The collection does not exist or is not visible to this credential.",
    );
    const broken = await connected((request) => {
      if (request.op === "get_collection") throw new Error("socket closed");
      return recordedAnswer(request);
    });
    expect(((await rejection(broken.provider.query("GET /collections/docs"))) as Error).message).toContain(
      "in a way Studio does not recognise",
    );
  });

  test("an answer past the transport cap names the request's limit and the vectors it asked for", async () => {
    const { provider } = await connected((request) => {
      if (request.op === "scroll_points") throw new QdrantTransportFailure("too-large", "past the cap");
      return recordedAnswer(request);
    });
    expect(
      (
        (await rejection(
          provider.query('POST /collections/docs/points/scroll\n{"limit": 1000, "with_vector": true}'),
        )) as Error
      ).message,
    ).toBe(
      "Qdrant's answer is larger than the 16 MiB Studio reads for one response, so it was not read. The request asked for limit 1000 with every vector. Lower limit, or set with_vector to false or to the vectors needed.",
    );
  });

  test("a served answer carries the result's column types, its dense, sparse and multi vector columns and its warnings", async () => {
    const request =
      'POST /collections/edge_values/points\n{"ids": [1, 2, 3], "with_payload": true, "with_vector": true}';
    const captured = capturedText("retrieve-edge_values");
    const { provider } = await connected(answering("get_points", json(200, captured)));
    const served = await provider.query(request);
    const shape = qdrantPhase1(
      qdrantPhase0(parseQdrantRequest(request)),
      new Map([["edge_values", readQdrantConsoleFacts(capturedText("describe-edge_values"))]]),
    ).shape;
    const direct = qdrantResult(captured, shape, { executionTime: 0 });
    // The capture holds every vector kind and a warning, so an answer that dropped any of them cannot pass.
    expect(new Set(Object.values(direct.vectorColumns ?? {}).map((vector) => vector.kind))).toEqual(
      new Set(["dense", "sparse", "multi"]),
    );
    expect(direct.warnings?.length).toBeGreaterThan(0);
    expect(served.fields).toEqual(direct.fields);
    expect(served.columnTypes).toEqual(direct.columnTypes);
    expect(served.vectorColumns).toEqual(direct.vectorColumns);
    expect(served.warnings).toEqual(direct.warnings);
  });

  test("a scroll's next-page warning is served with its code", async () => {
    const request = 'POST /collections/docs/points/scroll\n{"limit": 5, "with_payload": ["seq"], "with_vector": true}';
    // The captured scroll, answered as if more points followed it: its next page starts at the point 42.
    const captured = JSON.parse(capturedText("scroll-docs")) as { result: Record<string, unknown> };
    const paged = JSON.stringify({ ...captured, result: { ...captured.result, next_page_offset: 42 } });
    const { provider } = await connected(answering("scroll_points", json(200, paged)));
    const served = await provider.query(request);
    const shape = qdrantPhase1(
      qdrantPhase0(parseQdrantRequest(request)),
      new Map([["docs", readQdrantConsoleFacts(capturedText("describe-docs"))]]),
    ).shape;
    const direct = qdrantResult(paged, shape, { executionTime: 0 });
    expect(direct.warnings?.map((warning) => warning.code)).toContain("next_page_offset");
    expect(served.warnings).toEqual(direct.warnings);
  });

  test("cancelQuery answers false for a run it does not know", async () => {
    const { provider } = await connected();
    expect(await provider.cancelQuery("q-1-unknown")).toBe(false);
  });

  test("console.cancel stops a running read by its run id and answers false for an unknown one", async () => {
    const hanging = held();
    const { provider } = await connected((request, signal) =>
      request.op === "query_points" ? hanging.answer(signal) : recordedAnswer(request),
    );
    const running = provider.query(QUERY, undefined, "q-7-abc");
    await hanging.reached;
    expect(await provider.cancelQuery("q-7-other")).toBe(false);
    expect(await provider.cancelQuery("q-7-abc")).toBe(true);
    const error = await rejection(running);
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("q-7-abc")).toBe(false);
  });

  test("a byte-cut result answers boundApplied, and a whole one none", async () => {
    // 200 points of a 60,000-character payload text each, below the text cell's bound, pass the 8 MiB conversion
    // budget together; two do not.
    const big = "x".repeat(60_000);
    const points = (count: number) =>
      JSON.stringify({
        result: {
          points: Array.from({ length: count }, (_, id) => ({ id, payload: { text: big } })),
          next_page_offset: null,
        },
        status: "ok",
        time: 0,
      });
    let count = 200;
    const { provider } = await connected((request) =>
      request.op === "scroll_points" ? json(200, points(count)) : recordedAnswer(request),
    );
    const cut = await provider.execute('POST /collections/docs/points/scroll\n{"limit": 200, "with_vector": false}');
    expect(cut.boundApplied).toBe(true);
    count = 2;
    const whole = await provider.execute('POST /collections/docs/points/scroll\n{"limit": 2, "with_vector": false}');
    expect(whole.boundApplied).toBeUndefined();
  });

  test("a scroll whose points hold different payload keys is served, a key a point lacks answered as null as the legacy provider answered it", async () => {
    const answer = JSON.stringify({
      result: {
        points: [
          { id: 1, payload: { alpha: 6, beta: null } },
          { id: 2, payload: { gamma: "x" } },
          { id: 3, payload: {} },
        ],
        next_page_offset: null,
      },
      status: "ok",
      time: 0,
    });
    const { provider } = await connected(answering("scroll_points", json(200, answer)));
    const served = await provider.query('POST /collections/docs/points/scroll\n{"limit": 3, "with_vector": false}');
    expect(served.fields).toEqual(["id", "alpha", "beta", "gamma"]);
    expect(served.rows.map((row) => Object.assign({}, row))).toEqual([
      { id: "1", alpha: 6, beta: null, gamma: null },
      { id: "2", alpha: null, beta: null, gamma: "x" },
      { id: "3", alpha: null, beta: null, gamma: null },
    ]);
  });
});

describe("the call's time and its stop words", () => {
  test("a call's deadline is whole seconds and never more than the call has left, and one with no time left sends nothing", async () => {
    const failing: Answering = (request) => {
      if (request.op === "count_points") throw new QdrantTransportFailure("timeout", "late");
      return recordedAnswer(request);
    };
    // 10.9 s left: the request's deadline is 10 s, the whole seconds the call holds, never 11.
    const { provider, clients } = await connected(failing, { queryTimeout: 10_900 });
    expect(((await rejection(provider.query("POST /collections/docs/points/count"))) as Error).message).toStartWith(
      "The request to Qdrant did not finish within 10000 ms",
    );
    expect(clients.calls.find((call) => call.method === "count_points")).toBeDefined();
    // Under a second left: the timeout, and nothing queued or sent.
    const late = await connected(undefined, { queryTimeout: 60_000 });
    const record = late.provider.record;
    const opened = await record.open(openContext());
    late.clients.calls.length = 0;
    const error = await rejection(
      record.console.execute(
        opened.handle,
        { statement: "GET /collections", page: { unlimited: true } },
        callContext(900),
      ),
    );
    expect(refusalOf(error)).toEqual({
      kind: "timeout",
      message: "The request did not finish within its 0 s deadline.",
    });
    expectCalls(late.clients, []);
  });

  test("a caller's stop before the deadline is a cancel, and the deadline a timeout", async () => {
    // The caller goes while the read is in flight, with time left: a cancel.
    const hanging = held();
    const { provider: record } = await connected((request, signal) =>
      request.op === "query_points" ? hanging.answer(signal) : recordedAnswer(request),
    );
    const opened = await record.record.open(openContext());
    const caller = new AbortController();
    const running = record.record.console.execute(
      opened.handle,
      { statement: QUERY, page: { unlimited: true } },
      { ...callContext(), signal: caller.signal },
    );
    await hanging.reached;
    caller.abort(new Error("the caller went"));
    expect(refusalOf(await rejection(running))).toEqual({
      kind: "cancelled",
      message: "The request to Qdrant was cancelled.",
    });
    // The host aborts the call's signal at its deadline: the clock reads the deadline, so a timeout naming it.
    const late = held();
    const { provider: second } = await connected((request, signal) =>
      request.op === "query_points" ? late.answer(signal) : recordedAnswer(request),
    );
    const reopened = await second.record.open(openContext());
    const host = new AbortController();
    const context = { ...callContext(30_000), signal: host.signal };
    const timed = second.record.console.execute(
      reopened.handle,
      { statement: QUERY, page: { unlimited: true } },
      context,
    );
    await late.reached;
    CLOCK.advance(30_000);
    try {
      host.abort(new DOMException("The call reached its deadline", "TimeoutError"));
      expect(refusalOf(await rejection(timed))).toEqual({
        kind: "timeout",
        message: "The request did not finish within its 30 s deadline.",
      });
    } finally {
      CLOCK.advance(-30_000);
    }
  });

  test("a permit wait past the deadline answers the timeout", async () => {
    // One implementation whose four session permits are held by four hanging reads; a fifth call waits for a permit.
    const hanging = Array.from({ length: 4 }, () => held());
    let next = 0;
    const clients = fakeClients((request, signal) => {
      if (request.op === "get_collection" && next < hanging.length) {
        const answer = hanging[next]?.answer(signal) as Promise<QdrantAnswer>;
        next += 1;
        return answer;
      }
      return recordedAnswer(request);
    });
    const record = served(
      qdrantProviderImpl({ createTransport: clients.factory, now: CLOCK.now }) as ProviderImpl<unknown>,
    );
    const opened = await record.open(openContext());
    const holders = SEEDED_COLLECTIONS.slice(0, 4).map((name) =>
      record.objects?.tree?.(opened.handle, { action: "describe", path: [name], kind: "collection" }, callContext()),
    );
    await Promise.all(hanging.map((entry) => entry.reached));
    const host = new AbortController();
    const waiting = record.objects?.tree?.(
      opened.handle,
      { action: "count", container: [] },
      { ...callContext(10_000), signal: host.signal },
    );
    CLOCK.advance(10_000);
    try {
      host.abort(new DOMException("The call reached its deadline", "TimeoutError"));
      expect(refusalOf(await rejection(waiting))).toEqual({
        kind: "timeout",
        message: "The request to Qdrant did not finish within 10000 ms, so Studio stopped waiting.",
      });
    } finally {
      CLOCK.advance(-10_000);
    }
    for (const entry of hanging)
      entry.release(recordedAnswer({ op: "get_collection", params: { collection_name: "plain" }, query: {} }));
    await Promise.allSettled(holders);
  });
});
