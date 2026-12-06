/**
 * The Weaviate record at its own seam (#1566 spec 2.3, 3.1, 6.2, 7, 9), served as Studio's host reaches it: the open of
 * exactly one `GET /v1/meta`, closing what it built on a failure; the below-floor caution; a console request's failures
 * worded by the error table with the request's deadline; a cancel by run id; one limiter permit per call; the
 * container guard; and that every surface answers what the module that owns it answers over the same answers, so the
 * record composes and never reshapes.
 *
 * Every transport comes from `fakeClients` (tests/helpers/surface.ts), answering from the captures of the seeded
 * servers or from answers written here in the shape the captures show, behind the real REST client.
 */
import { describe, expect, test } from "bun:test";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
  TimeoutError,
} from "../../src/errors";
import {
  readWeaviateHealth,
  readWeaviateIndexStats,
  readWeaviateOverview,
  readWeaviateTableStats,
} from "../../src/monitoring-reads";
import {
  countWeaviateObjects,
  describeWeaviateObject,
  describeWeaviateObjects,
  listWeaviateObjects,
  readWeaviateObjectSource,
  VISIBLE_TO_CREDENTIAL,
  type WeaviateSurfaceContext,
} from "../../src/objects";
import { WEAVIATE_LIMITER_OPTIONS, weaviateProviderImpl } from "../../src/provider";
import { WEAVIATE_CLIENT_ROUTES } from "../../src/routes";
import { RequestRefusal } from "@libredb/provider-sdk/console";
import { WeaviateTransportFailure } from "../../src/transport-failures";
import { expectCalls } from "../helpers/call-log";
import {
  type Answering,
  answer,
  capturedServer,
  fakeClients,
  hangingFixture,
  json,
  overriding,
  rejection,
  version,
} from "../helpers/surface";
import {
  callContext,
  EDITOR,
  legacyResult,
  type Opening,
  openContext,
  refusalOf,
  rejection as servedRejection,
  served,
  servedProvider,
} from "../helpers/served";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";

/** A key made at run time: the record holds no key, so no value is compared but the one this run sent. */
const TEST_KEY = crypto.randomUUID();

const SURFACE = capturedServer("weaviate/surface.json");
const SURFACE_1_37 = capturedServer("weaviate-1-37/surface.json");
const READS = capturedServer("weaviate/reads.json");
const SEARCHES_1_38 = capturedServer("weaviate-1-38/searches.json");

function providerOf(answering: Answering = SURFACE, opening: Opening = {}) {
  const clients = fakeClients(answering);
  const provider = servedProvider(opening, clients.factory);
  return { provider, clients };
}

async function connected(...args: Parameters<typeof providerOf>) {
  const built = providerOf(...args);
  await built.provider.connect();
  built.clients.calls.length = 0;
  return built;
}

/** The context a module function is handed, over the same answers and the same version as the record's. */
function contextOf(
  answering: Answering,
  serverVersion = "1.40.2",
  scoped = false,
): WeaviateSurfaceContext<
  "schema" | "collection" | "objects" | "aliases" | "shards" | "tenants" | "aggregate" | "graphql" | "meta" | "ready"
> {
  const known = new Map();
  return {
    send: async (request, signal) => answering(request, signal),
    signal: new AbortController().signal,
    version: version(serverVersion),
    paths: { get: (kind) => known.get(kind), set: (kind, path) => void known.set(kind, path) },
    scoped,
    readsObjects: true,
  };
}

describe("declarations", () => {
  test("a request is run as written: no limit is added and there is no page two", async () => {
    const { provider } = await connected(READS);
    const answer = await provider.execute("GET /v1/objects?class=Article&limit=3");
    expect(answer.pageApplied).toBe(false);
    expect(answer.boundApplied).toBeUndefined();
    expect((await legacyResult(answer)).rowCount).toBe(3);
  });

  test("the limiter's bounds and the client's route table", () => {
    expect(WEAVIATE_LIMITER_OPTIONS).toEqual({ perProvider: 4, perEngine: 16, queueDepth: 64 });
    expect(Object.keys(WEAVIATE_CLIENT_ROUTES)).toHaveLength(20);
  });
});

describe("connect", () => {
  test("exactly one request, GET /v1/meta, with the route table and the connection's options", async () => {
    const { provider, clients } = providerOf();
    await provider.connect();
    expect(provider.isConnected()).toBe(true);
    expectCalls(clients, [{ method: "meta", args: [{ op: "meta", params: {}, query: {} }] }]);
    expect(clients.built).toHaveLength(1);
    expect(clients.built[0]?.origin).toEqual({ scheme: "http", host: "127.0.0.1", port: 8080 });
    expect(clients.built[0]?.headers).toEqual({});
  });

  test("the key travels in the options as one bearer header; the execution profile's read-only mode too", async () => {
    const { provider, clients } = providerOf(SURFACE, {
      connection: { password: TEST_KEY },
      policy: { ...EDITOR, readOnly: true, sendsStatements: false },
    });
    await provider.connect();
    expect(clients.built[0]?.headers).toEqual({ authorization: `Bearer ${TEST_KEY}` });
    // The read-only mode is the session's: its failures carry no server words, and no stored object is read.
    expectCalls(clients, ["meta"]);
  });

  test("a refused connection builds no client and sends nothing", async () => {
    // A secret holding a line break, which no header can carry.
    const { provider, clients } = providerOf(SURFACE, { connection: { password: `${crypto.randomUUID()}\n` } });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(clients.built).toEqual([]);
    expect(provider.isConnected()).toBe(false);
  });

  test("a 401 on meta is the key's refusal, and the client built is closed", async () => {
    const refused = json({ code: 401, message: "anonymous access not enabled" }, 401);
    const { provider, clients } = providerOf(() => refused);
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as Error).message).toBe(
      "Weaviate refused the API key or token. (Weaviate: anonymous access not enabled)",
    );
    expect(clients.closed).toBe(1);
    expect(provider.isConnected()).toBe(false);
  });

  test("a 403 on meta says the credential may not read the server's meta", async () => {
    const forbidden = json({ error: [{ message: "rbac: authorization, forbidden action(s)" }] }, 403);
    const { provider } = providerOf(() => forbidden);
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as Error).message).toStartWith("The credential is not allowed to read this server's meta.");
  });

  test("a transport failure at connect is worded with the surface's deadline", async () => {
    const { provider, clients } = providerOf(
      () => Promise.reject(new WeaviateTransportFailure("timeout", "timed out")),
      { queryTimeout: 4_000 },
    );
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).message).toBe(
      "The request to Weaviate did not finish within 4000 ms, so Studio stopped waiting.",
    );
    expect(clients.closed).toBe(1);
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
      const clients = fakeClients(() => Promise.reject(new WeaviateTransportFailure("timeout", "timed out")));
      const record = served(weaviateProviderImpl({ createTransport: clients.factory }) as ProviderImpl<unknown>);
      const error = await rejection(
        record.open({ ...openContext({ queryTimeout: left }), statementTimeoutMs: handed }),
      );
      expect(refusalOf(error)).toEqual({
        kind: "timeout",
        message: `The request to Weaviate did not finish within ${named} ms, so Studio stopped waiting.`,
      });
      // Sent, never refused as no time left: a sub-second statement timeout bounds the request, as legacy's did.
      expect(clients.calls.map((call) => call.method)).toEqual(["meta"]);
    },
  );

  test("the open's requests stop at the statement timeout it is handed, never only at the deadline", async () => {
    const clients = fakeClients(
      (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new WeaviateTransportFailure("timeout", "timed out")), {
            once: true,
          });
        }),
    );
    const record = served(weaviateProviderImpl({ createTransport: clients.factory }) as ProviderImpl<unknown>);
    const context = { ...openContext(), statementTimeoutMs: 1 };
    const error = await rejection(record.open(context));
    expect(refusalOf(error)).toEqual({
      kind: "timeout",
      message: "The request to Weaviate did not finish within 1 ms, so Studio stopped waiting.",
    });
    expect(context.signal.aborted).toBe(false);
  });

  test("a server older than 1.37 connects with one warning; a supported or unread version with none", async () => {
    const old = providerOf(overriding(SURFACE, { meta: () => json({ version: "1.36.9" }) })).provider;
    expect(old.connectWarnings()).toEqual([]);
    await old.connect();
    expect(old.connectWarnings()).toEqual([
      {
        message:
          "This Weaviate server is 1.36.9, older than 1.37, the oldest line Studio supports; nothing below it is tested.",
      },
    ]);
    const current = (await connected()).provider;
    expect(current.connectWarnings()).toEqual([]);
    const unread = (await connected(overriding(SURFACE, { meta: () => json({}) }))).provider;
    expect(unread.connectWarnings()).toEqual([]);
  });

  test("open below 1.37 answers the below-floor caution with the version's numbers, and at or above it none", async () => {
    const record = served(
      weaviateProviderImpl({
        createTransport: fakeClients(overriding(SURFACE, { meta: () => json({ version: "1.36.9" }) })).factory,
      }) as ProviderImpl<unknown>,
    );
    const old = await record.open(openContext());
    expect(old.cautions).toEqual([{ id: "below-floor", values: { major: 1, minor: 36, patch: 9 } }]);
    for (const reported of ["1.37.0", "1.40.2"]) {
      const current = served(
        weaviateProviderImpl({
          createTransport: fakeClients(overriding(SURFACE, { meta: () => json({ version: reported }) })).factory,
        }) as ProviderImpl<unknown>,
      );
      // oxlint-disable-next-line no-await-in-loop -- one open at a time.
      expect((await current.open(openContext())).cautions, reported).toBeUndefined();
    }
  });

  test("disconnect closes the one client, and a second disconnect closes nothing", async () => {
    const { provider, clients } = await connected();
    await provider.disconnect();
    expect(clients.closed).toBe(1);
    expect(provider.isConnected()).toBe(false);
    expect(provider.connectWarnings()).toEqual([]);
    await provider.disconnect();
    expect(clients.closed).toBe(1);
  });

  test("a read-only seed with no key is refused with the no-secret sentence before any request", async () => {
    const { provider, clients } = providerOf(SURFACE, {
      seedId: "weaviate-seed",
      policy: { ...EDITOR, refuseWrites: true },
    });
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toStartWith("Credential warning: ");
    expect((error as Error).message).toEndWith(
      "This read-only seed connection is refused with this credential, because the mode would promise a boundary the server does not keep; nothing was sent.",
    );
    expect(clients.built).toEqual([]);
    expectCalls(clients, []);
  });
});

describe("a console request", () => {
  test("runs over the version connect read: GraphQL on 1.38, with the path named on the result", async () => {
    const { provider, clients } = await connected(SEARCHES_1_38);
    const result = await provider.query(
      'POST /v1/search/Article/bm25 {"query": "vector", "limit": 3, "returnProperties": ["title", "wordCount"], "returnMetadata": ["score"]}',
    );
    expectCalls(clients, ["collection", "graphql"]);
    expect(result.warnings).toEqual([{ message: "Answered via GraphQL." }]);
    expect(result.fields).toEqual(["$id", "title", "wordCount", "$score"]);
  });

  test("a failed answer is worded by errors.ts: a missing collection, a GraphQL error under 200", async () => {
    const { provider } = await connected(READS);
    const missing = await rejection(provider.query("GET /v1/schema/Missing"));
    expect(missing).toBeInstanceOf(QueryError);
    expect((missing as Error).message).toBe("The collection does not exist or is not visible to this credential.");
    const graphql = await connected(
      overriding(SEARCHES_1_38, { graphql: () => json({ errors: [{ message: "unexpected token" }] }) }),
    );
    const error = await rejection(graphql.provider.query('POST /v1/search/Article/bm25 {"query": "vector"}'));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "Weaviate did not accept the request as written. (Weaviate: unexpected token)",
    );
  });

  test("a transport failure is worded with the search's deadline, at most the query timeout", async () => {
    const timedOut = () => Promise.reject(new WeaviateTransportFailure("timeout", "timed out"));
    const { provider } = await connected(overriding(READS, { objects: timedOut }), { queryTimeout: 12_000 });
    await expect(provider.query("GET /v1/objects?class=Article&limit=3")).rejects.toThrow(
      "The request to Weaviate did not finish within 12000 ms, so Studio stopped waiting.",
    );
    const long = await connected(overriding(READS, { objects: timedOut }), { queryTimeout: 120_000 });
    await expect(long.provider.query("GET /v1/objects?class=Article&limit=3")).rejects.toThrow(
      "did not finish within 30000 ms",
    );
  });

  test("a COLD tenant is refused by the guard after its record", async () => {
    const { provider, clients } = await connected(READS);
    const error = await rejection(provider.query("GET /v1/objects?class=TenantNotes&limit=2&tenant=initech"));
    expect(error).toBeInstanceOf(RequestRefusal);
    expectCalls(clients, ["collection", "tenant"]);
  });

  test("a running request is cancelled by its queryId; an unknown id answers false", async () => {
    const hang = hangingFixture();
    const { provider } = await connected(overriding(READS, { objects: hang.answer }));
    const running = provider.query("GET /v1/objects?class=Article&limit=3", undefined, "q-cancel");
    await hang.reached;
    expect(await provider.cancelQuery("q-cancel")).toBe(true);
    expect(await rejection(running)).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("q-cancel")).toBe(false);
    expect(await provider.cancelQuery("q-never")).toBe(false);
  });

  test("console.cancel stops a running read by its run id and answers false for an unknown one", async () => {
    const hang = hangingFixture();
    const clients = fakeClients(overriding(READS, { objects: hang.answer }));
    const record = served(weaviateProviderImpl({ createTransport: clients.factory }) as ProviderImpl<unknown>);
    const { handle } = await record.open(openContext());
    const running = record.console.execute(
      handle,
      { statement: "GET /v1/objects?class=Article&limit=3", page: { unlimited: true }, runId: "run-1" },
      callContext(),
    );
    await hang.reached;
    expect(await record.console.cancel?.(handle, { runId: "run-1" }, callContext())).toEqual({ cancelled: true });
    expect(refusalOf(await rejection(running))).toEqual({ kind: "cancelled", message: "The query was cancelled." });
    expect(await record.console.cancel?.(handle, { runId: "run-unknown" }, callContext())).toEqual({
      cancelled: false,
    });
  });

  test("a byte-cut result answers boundApplied, and a whole one none", async () => {
    const big = "x".repeat(2_000);
    const objects = Array.from({ length: 50 }, (_, index) => ({
      id: `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`,
      class: "Article",
      properties: { title: big, body: big, summary: big },
    }));
    // 50 objects of about 6 KB each pass the 16 MB conversion budget only when repeated; the budget is Studio's
    // 8 MiB, so the answer carries enough objects to cross it.
    const many = Array.from({ length: 1_500 }, (_, index) => ({
      ...(objects[index % objects.length] as object),
      id: `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`,
    }));
    const cut = await connected(overriding(READS, { objects: () => json({ objects: many }) }));
    const cutAnswer = await cut.provider.execute("GET /v1/objects?class=Article&limit=1000");
    expect(cutAnswer.boundApplied).toBe(true);
    const cutResult = await legacyResult(cutAnswer);
    expect(cutResult.rowCount).toBeLessThan(1_500);
    expect(cutResult.warnings?.at(-1)?.message).toStartWith("The result reached Studio's");
    const whole = await connected(READS);
    expect((await whole.provider.execute("GET /v1/objects?class=Article&limit=3")).boundApplied).toBeUndefined();
  });

  test("a call's deadline is named in whole seconds, and one with no time left sends nothing", async () => {
    const timedOut = () => Promise.reject(new WeaviateTransportFailure("timeout", "timed out"));
    // A 10 s call whose deadline is a few milliseconds short of ten seconds still names 10000 ms.
    const { provider } = await connected(overriding(READS, { schema: timedOut }), { queryTimeout: 9_990 });
    await expect(provider.query("GET /v1/schema")).rejects.toThrow(
      "The request to Weaviate did not finish within 10000 ms, so Studio stopped waiting.",
    );
    // Under half a second left rounds to none: the execute and a tree call answer their timeout and send nothing.
    const clients = fakeClients(READS);
    const record = served(weaviateProviderImpl({ createTransport: clients.factory }) as ProviderImpl<unknown>);
    const { handle } = await record.open(openContext());
    clients.calls.length = 0;
    const late = await rejection(
      record.console.execute(handle, { statement: "GET /v1/meta", page: { unlimited: true } }, callContext(400)),
    );
    expect(refusalOf(late)).toEqual({
      kind: "timeout",
      message: "The request did not finish within its 0 s deadline.",
    });
    const surfaced = await servedRejection(
      record.objects?.tree?.(handle, { action: "count", container: [] }, callContext(400)),
    );
    expect(refusalOf(surfaced)).toEqual({
      kind: "timeout",
      message: "The request to Weaviate did not finish within 0 ms, so Studio stopped waiting.",
    });
    expectCalls(clients, []);
  });
});

describe("the surface", () => {
  test("there is no container level: the list is empty and any container is refused", async () => {
    const { provider, clients } = await connected();
    expect(await provider.listContainers()).toEqual([]);
    for (const call of [
      () => provider.countObjects(["db"]),
      () => provider.listObjects(["db"], "collection"),
      () => provider.describeObjects(["db"], "collection"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, each refused alone.
      const error = await rejection(call());
      // The manifest's object model states no container level, so Studio's host refuses the call before the record.
      expect((error as Error).name).toBe("CallRefusalError");
      expect((error as Error).message).toContain(
        "a container path whose levels the engine's object model does not state",
      );
    }
    expectCalls(clients, []);
  });

  test("the tree, the columns and the Source are objects.ts's over the same answers", async () => {
    const { provider } = await connected();
    const context = contextOf(SURFACE);
    expect(await provider.countObjects([])).toEqual(await countWeaviateObjects(context));
    expect(await provider.countObjects([])).toEqual({ collection: { count: 7 } });
    expect(await provider.listObjects([], "collection")).toEqual(await listWeaviateObjects(context, "collection"));
    expect(await provider.describeObject(["Article"], "collection")).toEqual(
      await describeWeaviateObject(context, ["Article"], "collection"),
    );
    expect(await provider.describeObjects([], "collection", 2)).toEqual(
      await describeWeaviateObjects(context, "collection", 2),
    );
    expect(await provider.readObjectSource(["TenantNotes"], "collection")).toEqual(
      await readWeaviateObjectSource(context, ["TenantNotes"], "collection"),
    );
  });

  test("the panels are monitoring-reads.ts's over the same answers", async () => {
    const { provider, clients } = await connected();
    const context = contextOf(SURFACE);
    expect(await provider.getHealth()).toEqual(await readWeaviateHealth(context));
    expect(await provider.getOverview()).toEqual(await readWeaviateOverview(context));
    expect(await provider.getTableStats()).toEqual(await readWeaviateTableStats(context));
    expect(await provider.getIndexStats()).toEqual(await readWeaviateIndexStats(context));
    expect(clients.calls.map((call) => call.method).slice(0, 3)).toEqual(["ready", "meta", "schema"]);
  });

  test("a count on 1.37 goes over GraphQL, the version connect read deciding", async () => {
    const { provider, clients } = await connected(SURFACE_1_37);
    const stats = (await provider.getTableStats()) as readonly unknown[];
    expect(stats).toEqual(await readWeaviateTableStats(contextOf(SURFACE_1_37, "1.37.4")));
    expect(clients.calls.filter((call) => call.method === "graphql")).toHaveLength(stats.length);
  });

  test("a credential scopes the counts: the listing says what it may see", async () => {
    const { provider } = await connected(SURFACE, { connection: { password: TEST_KEY } });
    expect(await provider.countObjects([])).toEqual({
      collection: { count: 7, sampledFrom: VISIBLE_TO_CREDENTIAL },
    });
    expect((await provider.getOverview()).tableCountSampledFrom).toBe(VISIBLE_TO_CREDENTIAL);
  });

  test("a surface failure is worded by errors.ts in the request phase", async () => {
    const forbidden = json({ error: [{ message: "rbac: authorization, forbidden action(s) read_schema" }] }, 403);
    const { provider } = await connected(overriding(SURFACE, { schema: () => forbidden }));
    const error = await rejection(provider.listObjects([], "collection"));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe(
      "The credential is not allowed to run this request. (Weaviate: rbac: authorization, forbidden action(s) read_schema)",
    );
    const missing = await connected(overriding(SURFACE, { collection: () => answer(404, "", null) }));
    await expect(missing.provider.describeObject(["Missing"], "collection")).rejects.toThrow(
      'Collection "Missing": The collection does not exist or is not visible to this credential.',
    );
    const unready = await connected(overriding(SURFACE, { ready: () => json("", 503) }));
    expect(await rejection(unready.provider.getHealth())).toBeInstanceOf(ConnectionError);
  });

  test("each surface call takes its own permit: at most four in flight", async () => {
    const slow: Answering = async (request) => {
      await new Promise((resolve) => setImmediate(resolve));
      return SURFACE(request);
    };
    const { provider, clients } = await connected(slow);
    await Promise.all(Array.from({ length: 10 }, () => provider.getHealth()));
    expect(clients.calls).toHaveLength(10);
    expect(clients.maxInFlight).toBe(4);
  });

  test("two sessions of one implementation share sixteen calls in flight", async () => {
    const hang = hangingFixture();
    const clients = fakeClients(overriding(SURFACE, { ready: hang.answer }));
    const record = served(weaviateProviderImpl({ createTransport: clients.factory }) as ProviderImpl<unknown>);
    const sessions = await Promise.all(Array.from({ length: 5 }, () => record.open(openContext())));
    const controller = new AbortController();
    const ctx = { ...callContext(), signal: controller.signal };
    clients.calls.length = 0;
    // Four sessions take their four permits each, the implementation's sixteen; the fifth session's call waits.
    const calls = sessions.flatMap((session, index) =>
      Array.from({ length: index < 4 ? 4 : 1 }, () => record.health(session.handle, ctx)),
    );
    await clients.sent(16);
    await new Promise((resolve) => setImmediate(resolve));
    expect(clients.calls).toHaveLength(16);
    expect(clients.maxInFlight).toBe(16);
    controller.abort(new Error("the test ends the calls"));
    await Promise.allSettled(calls);
  });

  test("each surface call runs under a live deadline signal", async () => {
    const { provider, clients } = await connected();
    await provider.getHealth();
    expect(clients.signals.at(-1)?.aborted).toBe(false);
  });
});
