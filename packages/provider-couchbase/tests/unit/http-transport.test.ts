/**
 * Couchbase HTTP transport (issue #262, decisions 1, 3 and 5)
 *
 * Every request goes over the SDK's text transport, which never reads `globalThis.fetch`, so the cluster is a scripted
 * listener on a real loopback socket (tests/helpers/scripted-server.ts) and every socket is dialled through a lookup
 * standing in for the call's egress service (tests/helpers/egress.ts), which answers 127.0.0.1 for every name. A case
 * whose origin is fixed by a default port (the management and query ports a connection names none of, the secure
 * ports) cannot reach a listener on the port the system picked, so it records the transport each origin is built with
 * and the requests it is handed through the transport's `createTextTransport` dependency instead, as the legacy agent
 * path's cases recorded its node transports. The SRV resolver is injected through the same dependency seam:
 * mock.module() is deliberately not used, since it is process-wide in bun.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { type AddressInfo, createServer as createNetServer, type Socket } from "node:net";
import type { TlsSettings } from "@libredb/provider-sdk/calls";
import type { TextRequest, TextResponse, TextTransportOptions } from "@libredb/provider-sdk/net";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";
import { CouchbaseConfigError } from "../../src/errors";
import {
  COUCHBASE_RESPONSE_CAP_BYTES,
  CouchbaseHttpTransport,
  type CouchbaseHttpTransportDeps,
} from "../../src/http-transport";
import { type CouchbaseEndpoint, CouchbaseError } from "../../src/transport";
import { loopbackEgress, lookupRefusingEgress, type RecordingEgress, stallingEgress } from "../helpers/egress";
import {
  NODE_SERVICES_PATH,
  QUERY_PATH,
  type ScriptedServer,
  startScriptedServer,
  successPayload,
} from "../helpers/scripted-server";
import { makeTlsMaterial } from "../helpers/tls-material";

// ============================================================================
// Helpers
// ============================================================================

const USER = "Administrator";
/** Made up at run time: no credential is written into this file. */
const PASSWORD = randomUUID();
const BASIC = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`;

let server: ScriptedServer;
let egress: RecordingEgress;
const open: CouchbaseHttpTransport[] = [];

beforeAll(async () => {
  server = await startScriptedServer();
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.requests.length = 0;
  server.route = (request) => {
    if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
    return { json: successPayload() };
  };
  egress = loopbackEgress();
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((transport) => transport.close()));
});

function makeEndpoint(overrides: Partial<CouchbaseEndpoint> = {}): CouchbaseEndpoint {
  return { host: "127.0.0.1", port: server.port, user: USER, password: PASSWORD, bucket: "travel", ...overrides };
}

/** A transport to the scripted listener, every socket dialled through `egress`, closed after the test. */
function makeTransport(
  overrides: Partial<CouchbaseEndpoint> = {},
  deps: CouchbaseHttpTransportDeps = {},
  through: RecordingEgress = egress,
): CouchbaseHttpTransport {
  const transport = new CouchbaseHttpTransport(makeEndpoint(overrides), through.source, deps);
  open.push(transport);
  return transport;
}

/** A request's bounds on the editor path: a signal no test fires. */
const call = () => ({ signal: new AbortController().signal });

/** Route the management discovery call, answer every statement with `payload`. */
function routeQuery(payload: unknown, status = 200, nodeServices: unknown = undefined) {
  server.route = (request) => {
    if (request.path === NODE_SERVICES_PATH) return { json: nodeServices ?? server.nodeServices() };
    return { status, json: payload };
  };
}

function queryUrls(): string[] {
  return server.urls().filter((url) => url.includes(QUERY_PATH));
}

function discoveryUrls(): string[] {
  return server.urls().filter((url) => url.includes(NODE_SERVICES_PATH));
}

function lastQueryBody(): Record<string, unknown> {
  return server.queryBodies().at(-1) ?? {};
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

/** What one transport the seam built was built with and handed. */
interface Built {
  options: TextTransportOptions;
  requests: TextRequest[];
  closed: number;
}

/**
 * A `createTextTransport` that records what each transport was built with and handed, and answers by URL path, so a
 * case whose origin is a default port needs no listener on it.
 */
function recordingDeps(
  answer: (request: TextRequest) => { status: number; text: string } | Error,
  built: Built[],
): CouchbaseHttpTransportDeps {
  return {
    resolveSrv: async () => [],
    createTextTransport: (options) => {
      const record: Built = { options, requests: [], closed: 0 };
      built.push(record);
      return {
        request: async (request: TextRequest): Promise<TextResponse> => {
          record.requests.push(request);
          const reply = answer(request);
          if (reply instanceof Error) throw reply;
          return { status: reply.status, contentType: "application/json", retryAfter: null, text: reply.text };
        },
        close: () => {
          record.closed++;
        },
      };
    },
  };
}

const RECORDED_NODE_SERVICES = {
  nodesExt: [{ hostname: "node1.local", services: { mgmt: 8091, n1ql: 8093, n1qlSSL: 18093 } }],
};

/** A recorded cluster: nodeServices advertises node1.local on the default ports, and every statement succeeds. */
function recordedCluster(nodeServices: unknown = RECORDED_NODE_SERVICES) {
  return (request: TextRequest) => {
    const path = new URL(request.url).pathname;
    if (path === NODE_SERVICES_PATH) return { status: 200, text: JSON.stringify(nodeServices) };
    if (path === "/whoami") return { status: 200, text: JSON.stringify(WHOAMI) };
    if (path === QUERY_PATH) return { status: 200, text: JSON.stringify(successPayload()) };
    return { status: 200, text: "{}" };
  };
}

function recordedUrls(built: Built[]): string[] {
  return built.flatMap((record) => record.requests.map((request) => request.url));
}

const WHOAMI = { roles: [{ role: "query_select", bucket_name: "travel", scope_name: "*", collection_name: "*" }] };

// ============================================================================
// The lookup source every socket dials through
// ============================================================================

describe("CouchbaseHttpTransport dials through the call's egress lookup", () => {
  test("a refusal the egress lookup answers is the request's error, and no socket is opened", async () => {
    const refusal = new Error("Studio's egress rule refused the address");
    const refusing = lookupRefusingEgress(refusal);

    const failure = await failureOf(
      makeTransport({ host: "cb.example.test" }, {}, refusing).manage("/pools/default", call()),
    );

    expect(failure).toBe(refusal);
    expect(refusing.asked).toEqual(["cb.example.test"]);
    expect(refusing.resolved).toEqual(["cb.example.test"]);
    expect(server.requests).toEqual([]);
  });

  test("a refusal the egress service throws for a host is the request's error, before any socket", async () => {
    const refusal = new Error("Studio's egress rule refused the literal");
    const refusing = loopbackEgress({ "cb.example.test": refusal });

    const failure = await failureOf(makeTransport({ host: "cb.example.test" }, {}, refusing).query("SELECT 1", call()));

    expect(failure).toBe(refusal);
    expect(refusing.resolved).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  test("every origin's sockets dial through the lookup, the management host's and the advertised node's", async () => {
    await makeTransport({ host: "cb.example.test" }).query("SELECT 1", call());

    expect(egress.asked).toEqual(["cb.example.test", "node1.local"]);
    expect(server.urls()).toEqual([
      `http://cb.example.test:${server.port}${NODE_SERVICES_PATH}`,
      `http://node1.local:${server.port}${QUERY_PATH}`,
    ]);
  });

  test("a transport built without its lookup source is refused by name before any socket, and sends nothing", async () => {
    const Untyped = CouchbaseHttpTransport as unknown as new (endpoint: CouchbaseEndpoint) => CouchbaseHttpTransport;
    const transport = new Untyped(makeEndpoint());
    open.push(transport);

    const failure = await failureOf(transport.manage("/pools/default", call()));

    expect(failure).toBeInstanceOf(CouchbaseConfigError);
    expect(server.requests).toEqual([]);
  });
});

// ============================================================================
// Query execution
// ============================================================================

describe("CouchbaseHttpTransport.query", () => {
  test("throws when a 200 response reports a failed statement (decision 5)", async () => {
    routeQuery({
      requestID: "1",
      signature: null,
      results: [],
      status: "errors",
      errors: [{ code: 3000, msg: "syntax error - line 1, column 8, near 'SELCT'" }],
    });

    const error = (await failureOf(makeTransport().query("SELCT 1", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.code).toBe(3000);
    expect(error.message).toContain("syntax error");
    expect(error.retriable).toBe(false);
  });

  test("throws a generic failure when the failed statement carries no error detail", async () => {
    routeQuery({ requestID: "1", results: [], status: "errors", errors: [] });

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.code).toBe(0);
    expect(error.retriable).toBe(false);
  });

  test("marks a transient statement failure as retriable", async () => {
    routeQuery({ results: [], status: "errors", errors: [{ code: 1080, msg: "Timeout 30s exceeded" }] });

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error.code).toBe(1080);
    expect(error.retriable).toBe(true);
  });

  test("reads an error message from the message field and defaults a missing code", async () => {
    routeQuery({ results: [], status: "errors", errors: [{ message: "alternate wording" }] });

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error.code).toBe(0);
    expect(error.message).toBe("alternate wording");
  });

  test("falls back to a default message when the failure carries neither msg nor message", async () => {
    routeQuery({ results: [], status: "errors", errors: [{ code: 5000 }] });

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error.code).toBe(5000);
    expect(error.message.length).toBeGreaterThan(0);
  });

  test("maps rows, field names, execution time, mutations and warnings", async () => {
    routeQuery(
      successPayload({
        results: [
          { id: "hotel::1", city: "Bursa" },
          { id: "hotel::2", city: "Istanbul" },
        ],
        metrics: { executionTime: "12.5ms", mutationCount: 2 },
        warnings: [{ code: 3239, msg: "advisor is unavailable" }],
      }),
    );

    const result = await makeTransport().query("SELECT id, city FROM hotel", call());

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({ id: "hotel::1", city: "Bursa" });
    expect(result.fieldNames).toEqual(["id", "city"]);
    expect(result.executionTimeMs).toBe(12.5);
    expect(result.mutationCount).toBe(2);
    expect(result.warnings).toEqual([{ code: 3239, message: "advisor is unavailable" }]);
  });

  test("omits a code the cluster did not report instead of reporting zero", async () => {
    // The code is now published to the user (#273), so a substituted zero would
    // put a code on screen that the cluster never sent - and 0 is a legal code,
    // so nothing downstream could tell it apart from a real one.
    routeQuery(successPayload({ warnings: [null, { message: "no code here" }] }));

    const result = await makeTransport().query("SELECT 1", call());

    expect(result.warnings).toEqual([{ message: "" }, { message: "no code here" }]);
    // toEqual treats an explicit undefined as absent, so the key itself is checked.
    expect(result.warnings.every((warning) => !("code" in warning))).toBe(true);
  });

  test("returns an empty warning list when the cluster sends none", async () => {
    const result = await makeTransport().query("SELECT 1", call());
    expect(result.warnings).toEqual([]);
  });

  test("returns null field names for the SELECT * wildcard", async () => {
    routeQuery(successPayload({ signature: { "*": "*" }, results: [{ hotel: { city: "Bursa" } }] }));

    const result = await makeTransport().query("SELECT * FROM hotel", call());

    expect(result.fieldNames).toBeNull();
    expect(result.rows).toEqual([{ hotel: { city: "Bursa" } }]);
  });

  test("returns null field names when a wildcard is mixed with named projections", async () => {
    // Verified live: `SELECT META(u).id AS __id, u.* FROM ks AS u` signs as
    // { id: "json", "*": "*" }. Taking the signature keys verbatim would name the
    // columns __id and "*", so the grid would render an empty "*" column and hide
    // every field the wildcard actually expanded to. Any wildcard key means the
    // signature cannot describe the rows; the caller derives fields from them instead.
    routeQuery(
      successPayload({
        signature: { id: "json", "*": "*" },
        results: [{ __id: "u::1", n: 1, note: "no index here" }],
      }),
    );

    const result = await makeTransport().query("SELECT META(u).id AS __id, u.* FROM ks AS u", call());

    expect(result.fieldNames).toBeNull();
    expect(result.rows).toEqual([{ __id: "u::1", n: 1, note: "no index here" }]);
  });

  test("returns null field names when the signature is not an object", async () => {
    routeQuery(successPayload({ signature: "json" }));
    expect((await makeTransport().query("INFER hotel", call())).fieldNames).toBeNull();
  });

  test("returns null field names when the response carries no signature", async () => {
    routeQuery({ requestID: "1", results: [], status: "success", metrics: {} });
    expect((await makeTransport().query("SELECT 1", call())).fieldNames).toBeNull();
  });

  test("returns no rows when the response carries no row array", async () => {
    routeQuery({ requestID: "1", status: "success", metrics: {} });

    const result = await makeTransport().query("UPDATE hotel SET x = 1", call());

    expect(result.rows).toEqual([]);
    expect(result.mutationCount).toBe(0);
    expect(result.executionTimeMs).toBe(0);
  });

  test("returns zeroed metrics when the response carries no metrics object", async () => {
    routeQuery({ requestID: "1", results: [], status: "success" });

    const result = await makeTransport().query("SELECT 1", call());

    expect(result.executionTimeMs).toBe(0);
    expect(result.mutationCount).toBe(0);
  });

  test("parses every duration format the cluster emits", async () => {
    const cases: Array<[string, number]> = [
      ["1.234ms", 1.234],
      ["1.5s", 1500],
      ["2m30s", 150000],
      ["1h2m3.5s", 3723500],
      ["750µs", 0.75],
      ["750us", 0.75],
      ["900ns", 0.0009],
      ["not-a-duration", 0],
    ];

    // The statement doubles as the duration the scripted cluster reports back, so
    // every case can run against one transport.
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
      const { statement } = JSON.parse(request.body) as { statement: string };
      return { json: successPayload({ metrics: { executionTime: statement } }) };
    };

    const transport = makeTransport();
    const results = await Promise.all(cases.map(([duration]) => transport.query(duration, call())));

    results.forEach((result, index) => {
      expect(result.executionTimeMs).toBeCloseTo(cases[index][1], 6);
    });
  });

  test("falls back to the elapsed duration when no execution duration is reported", async () => {
    routeQuery(successPayload({ metrics: { elapsedTime: "3.5ms" } }));
    expect((await makeTransport().query("SELECT 1", call())).executionTimeMs).toBe(3.5);
  });

  test("sends request_plus scan consistency by default so a user sees their own writes", async () => {
    await makeTransport().query("SELECT city FROM hotel", call());

    const body = lastQueryBody();
    expect(body.statement).toBe("SELECT city FROM hotel");
    expect(body.scan_consistency).toBe("request_plus");
    expect(body.timeout).toBe("30000ms");
    expect(body.metrics).toBe(true);
    expect(body.args).toBeUndefined();

    const sent = server.requests.filter((request) => request.path === QUERY_PATH).at(-1);
    expect(sent?.method).toBe("POST");
    expect(sent?.headers["content-type"]).toBe("application/json");
    expect(sent?.headers.authorization).toBe(BASIC);
  });

  test("pins the query context to the connection's bucket so scope.collection resolves", async () => {
    // The schema explorer shows a collection as `scope.collection` (the bucket is
    // pinned by the connection), and the generated statement uses that same name.
    // SQL++ reads a bare two-part name as bucket.collection, so without a query
    // context `inventory.hotel` is looked up as a BUCKET called inventory and the
    // statement dies with "Ambiguous reference to field 'inventory'". Verified live:
    // sending query_context resolves both the two-part name and a fully qualified
    // three-part path, so what the sidebar displays is what the user can run.
    await makeTransport().query("SELECT d.* FROM `inventory`.`hotel` AS d", call());

    expect(lastQueryBody().query_context).toBe("default:`travel`");
  });

  test("omits the query context when the connection pins no bucket", async () => {
    await makeTransport({ bucket: undefined }).query("SELECT 1", call());
    expect(lastQueryBody().query_context).toBeUndefined();
  });

  test("honours scan consistency, args, timeout, readonly and profile overrides", async () => {
    await makeTransport().query("SELECT city FROM hotel WHERE country = $1", {
      ...call(),
      args: ["Turkey"],
      timeoutMs: 5000,
      readonly: true,
      profile: "timings",
      scanConsistency: "not_bounded",
    });

    const body = lastQueryBody();
    expect(body.scan_consistency).toBe("not_bounded");
    expect(body.args).toEqual(["Turkey"]);
    expect(body.timeout).toBe("5000ms");
    expect(body.readonly).toBe(true);
    expect(body.profile).toBe("timings");
  });

  test("omits an empty argument list", async () => {
    await makeTransport().query("SELECT 1", { ...call(), args: [] });
    expect(lastQueryBody().args).toBeUndefined();
  });

  test("a deadline on the caller's signal ends the wait as a timeout, not retriable", async () => {
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
      // Never answered: the caller's deadline ends the wait.
      return { write: () => undefined };
    };

    const error = (await failureOf(
      makeTransport().query("SELECT 1", { signal: AbortSignal.timeout(200) }),
    )) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("timeout");
    expect(error.message).toBe("Couchbase request failed: The request did not finish within its time limit");
    expect(error.retriable).toBe(false);
  });

  test("a cancel on the caller's signal ends the wait as a cancel, not retriable", async () => {
    const controller = new AbortController();
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
      controller.abort();
      return { write: () => undefined };
    };

    const error = (await failureOf(makeTransport().query("SELECT 1", { signal: controller.signal }))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("aborted");
    expect(error.message).toBe("Couchbase request failed: The request was cancelled");
    expect(error.retriable).toBe(false);
  });
});

// ============================================================================
// Query port discovery (decision 3)
// ============================================================================

describe("CouchbaseHttpTransport query endpoint discovery", () => {
  test("resolves the query port from nodeServices and caches it", async () => {
    const transport = makeTransport();
    await transport.query("SELECT 1", call());
    await transport.query("SELECT 2", call());

    expect(discoveryUrls()).toHaveLength(1);
    expect(queryUrls()).toHaveLength(2);
    expect(queryUrls()[0]).toBe(`http://node1.local:${server.port}${QUERY_PATH}`);
    expect(server.urls()[0]).toBe(`http://127.0.0.1:${server.port}${NODE_SERVICES_PATH}`);
  });

  test("prefers an advertised alternate address", async () => {
    routeQuery(successPayload(), 200, {
      nodesExt: [
        {
          hostname: "node1.local",
          services: { n1ql: 8093 },
          alternateAddresses: { external: { hostname: "cb.example.com", ports: { n1ql: server.port } } },
        },
      ],
    });

    await makeTransport().query("SELECT 1", call());

    expect(queryUrls()[0]).toBe(`http://cb.example.com:${server.port}${QUERY_PATH}`);
  });

  test("falls back to the node's own hostname when the alternate address has no query port", async () => {
    routeQuery(successPayload(), 200, {
      nodesExt: [
        {
          hostname: "node1.local",
          services: { n1ql: server.port },
          alternateAddresses: { external: { hostname: "cb.example.com", ports: { mgmt: 30001 } } },
        },
      ],
    });

    await makeTransport().query("SELECT 1", call());

    expect(queryUrls()[0]).toBe(`http://node1.local:${server.port}${QUERY_PATH}`);
  });

  test("falls back to the request host when a node advertises no hostname", async () => {
    routeQuery(successPayload(), 200, { nodesExt: [{ services: { n1ql: server.port } }] });

    await makeTransport().query("SELECT 1", call());

    expect(queryUrls()[0]).toBe(`http://127.0.0.1:${server.port}${QUERY_PATH}`);
  });

  test("falls back to the default query port when no node runs the query service", async () => {
    const built: Built[] = [];
    const cluster = recordedCluster({ nodesExt: [{ hostname: "node1.local", services: { mgmt: 8091 } }] });

    await makeTransport({ port: 8091 }, recordingDeps(cluster, built)).query("SELECT 1", call());

    expect(recordedUrls(built).filter((url) => url.includes(QUERY_PATH))).toEqual([
      `http://127.0.0.1:8093${QUERY_PATH}`,
    ]);
  });

  test("falls back to the default query port when the cluster reports no nodes at all", async () => {
    const built: Built[] = [];

    await makeTransport({ port: 8091 }, recordingDeps(recordedCluster({}), built)).query("SELECT 1", call());

    expect(recordedUrls(built).filter((url) => url.includes(QUERY_PATH))).toEqual([
      `http://127.0.0.1:8093${QUERY_PATH}`,
    ]);
  });

  test("brackets an IPv6 host", async () => {
    const built: Built[] = [];
    const cluster = recordedCluster({ nodesExt: [{ hostname: "fd00::1", services: { n1ql: 8093 } }] });

    await makeTransport({ host: "::1", port: 8091 }, recordingDeps(cluster, built)).query("SELECT 1", call());

    expect(recordedUrls(built)).toEqual([
      `http://[::1]:8091${NODE_SERVICES_PATH}`,
      `http://[fd00::1]:8093${QUERY_PATH}`,
    ]);
  });

  test("discovers once for concurrent queries", async () => {
    const transport = makeTransport();
    await Promise.all([
      transport.query("SELECT 1", call()),
      transport.query("SELECT 2", call()),
      transport.query("SELECT 3", call()),
    ]);

    expect(discoveryUrls()).toHaveLength(1);
    expect(queryUrls()).toHaveLength(3);
  });

  test("does not cache a failed discovery", async () => {
    server.route = () => ({ status: 503, json: {} });

    await expect(makeTransport().query("SELECT 1", call())).rejects.toBeInstanceOf(CouchbaseError);

    const transport = makeTransport();
    await expect(transport.query("SELECT 1", call())).rejects.toBeInstanceOf(CouchbaseError);

    routeQuery(successPayload());
    const result = await transport.query("SELECT 1", call());

    expect(result.rows).toHaveLength(1);
  });

  test("re-discovers the endpoint after close()", async () => {
    const transport = makeTransport();
    await transport.query("SELECT 1", call());
    await transport.close();
    await transport.query("SELECT 2", call());

    expect(discoveryUrls()).toHaveLength(2);
  });
});

// ============================================================================
// Endpoint validation and redirects
// ============================================================================

describe("CouchbaseHttpTransport endpoint validation", () => {
  // A host is spliced into nothing: one that would rewrite the URL around it is
  // refused before the transport exists, so no request can carry the credential.
  test.each(["evil.example/steal?", "user@evil.example", "db#x", "db\\evil", "db%2f", "db evil"])(
    "refuses the host %p before any request is sent",
    (host) => {
      expect(() => makeTransport({ host })).toThrow(CouchbaseConfigError);
      expect(server.requests).toHaveLength(0);
    },
  );

  test.each([0, 65536, 1.5, "8091abc"])("refuses the port %p before any request is sent", (port) => {
    expect(() => makeTransport({ port: port as number })).toThrow(CouchbaseConfigError);
    expect(server.requests).toHaveLength(0);
  });

  // The cluster reports its node addresses, and they are held to the same rule as
  // the configured one: the query request carries the same credential.
  test.each([
    ["a node hostname", () => ({ nodesExt: [{ hostname: "evil.example/steal?", services: { n1ql: 8093 } }] })],
    [
      "an alternate address",
      () => ({
        nodesExt: [
          {
            hostname: "node1.local",
            services: { n1ql: 8093 },
            alternateAddresses: { external: { hostname: "user@evil.example", ports: { n1ql: 30093 } } },
          },
        ],
      }),
    ],
    ["a query port", () => ({ nodesExt: [{ hostname: "node1.local", services: { n1ql: 70000 } }] })],
  ])("refuses %s the cluster reports before any query is sent", async (_label, nodeServices) => {
    routeQuery(successPayload(), 200, nodeServices());

    await expect(makeTransport().query("SELECT 1", call())).rejects.toBeInstanceOf(CouchbaseConfigError);
    expect(queryUrls()).toHaveLength(0);
  });

  test("refuses a host an SRV record names before any request is sent", async () => {
    const deps: CouchbaseHttpTransportDeps = {
      resolveSrv: async () => [{ name: "evil.example/steal?", port: 11207, priority: 0, weight: 0 }],
    };

    await expect(makeTransport({ port: undefined }, deps).manage("/pools/default", call())).rejects.toBeInstanceOf(
      CouchbaseConfigError,
    );
    expect(server.requests).toHaveLength(0);
    expect(egress.asked).toEqual([]);
  });
});

describe("CouchbaseHttpTransport redirects", () => {
  test("refuses a 3xx response naming only the target origin, and the next request on the transport is answered", async () => {
    server.route = (request) =>
      request.path === "/pools/default"
        ? { status: 302, text: "moved", headers: { location: "https://evil.example:9443/steal?token=SECRET" } }
        : { json: { ok: true } };
    const transport = makeTransport();

    const error = (await failureOf(transport.manage("/pools/default", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("redirect");
    expect(error.retriable).toBe(false);
    expect(error.message).toContain("HTTP 302");
    expect(error.message).toContain("https://evil.example:9443");
    expect(error.message).not.toContain("SECRET");
    expect(server.requests).toHaveLength(1);
    expect(await transport.manage("/pools/default/buckets/travel", call())).toEqual({ ok: true });
  });

  // The transport never follows a redirect, since it would carry the credential to the target.
  test("does not follow a real redirect to another server", async () => {
    const target = await startScriptedServer();
    target.route = () => ({ json: {} });
    server.route = () => ({
      status: 307,
      text: "",
      headers: { location: `http://127.0.0.1:${target.port}/pools/default` },
    });

    try {
      const error = (await failureOf(makeTransport().manage("/pools/default", call()))) as CouchbaseError;

      expect(error.failure).toBe("redirect");
      expect(target.requests).toEqual([]);
    } finally {
      await target.close();
    }
  });
});

// ============================================================================
// Capella SRV resolution (decision 3)
// ============================================================================

describe("CouchbaseHttpTransport SRV resolution", () => {
  test("resolves the SRV record when the connection carries no explicit port", async () => {
    const seen: string[] = [];
    const built: Built[] = [];
    const deps: CouchbaseHttpTransportDeps = {
      ...recordingDeps(recordedCluster(), built),
      resolveSrv: async (name: string) => {
        seen.push(name);
        return [{ name: "node-1.cb.example.com", port: 11207, priority: 0, weight: 0 }];
      },
    };

    await makeTransport({ host: "cb.example.com", port: undefined }, deps).query("SELECT 1", call());

    expect(seen).toEqual(["_couchbases._tcp.cb.example.com"]);
    expect(recordedUrls(built)[0]).toBe(`http://node-1.cb.example.com:8091${NODE_SERVICES_PATH}`);
  });

  test("treats the host as a direct A record when the SRV lookup returns nothing", async () => {
    const built: Built[] = [];

    await makeTransport({ host: "cb.example.com", port: undefined }, recordingDeps(recordedCluster(), built)).query(
      "SELECT 1",
      call(),
    );

    expect(recordedUrls(built)[0]).toBe(`http://cb.example.com:8091${NODE_SERVICES_PATH}`);
  });

  test("never lets a DNS failure be fatal", async () => {
    const built: Built[] = [];
    const deps: CouchbaseHttpTransportDeps = {
      ...recordingDeps(recordedCluster(), built),
      resolveSrv: async () => {
        throw new Error("ENOTFOUND");
      },
    };

    const result = await makeTransport({ host: "cb.example.com", port: undefined }, deps).query("SELECT 1", call());

    expect(result.rows).toHaveLength(1);
    expect(recordedUrls(built)[0]).toBe(`http://cb.example.com:8091${NODE_SERVICES_PATH}`);
  });

  test("skips the SRV lookup when the connection carries an explicit port", async () => {
    let called = false;
    const deps: CouchbaseHttpTransportDeps = {
      resolveSrv: async () => {
        called = true;
        return [];
      },
    };

    await makeTransport({}, deps).query("SELECT 1", call());

    expect(called).toBe(false);
    expect(server.urls()[0]).toBe(`http://127.0.0.1:${server.port}${NODE_SERVICES_PATH}`);
  });

  test("resolves the SRV record again after close()", async () => {
    let lookups = 0;
    const deps: CouchbaseHttpTransportDeps = {
      ...recordingDeps(recordedCluster(), []),
      resolveSrv: async () => {
        lookups += 1;
        return [];
      },
    };

    const transport = makeTransport({ host: "cb.example.com", port: undefined }, deps);
    await transport.query("SELECT 1", call());
    await transport.close();
    await transport.query("SELECT 2", call());

    expect(lookups).toBe(2);
  });
});

// ============================================================================
// Error mapping
// ============================================================================

describe("CouchbaseHttpTransport error mapping", () => {
  const httpCases: Array<[number, boolean, string]> = [
    [401, false, "credentials"],
    [403, false, "permission"],
    [503, true, "unavailable"],
  ];

  for (const [httpCode, retriable, fragment] of httpCases) {
    test(`maps HTTP ${httpCode}`, async () => {
      routeQuery({}, httpCode);

      const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

      expect(error).toBeInstanceOf(CouchbaseError);
      expect(error.code).toBe(httpCode);
      expect(error.retriable).toBe(retriable);
      expect(error.message.toLowerCase()).toContain(fragment);
    });
  }

  test("treats any other server error as retriable", async () => {
    routeQuery({}, 500);

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error.code).toBe(500);
    expect(error.retriable).toBe(true);
  });

  test("treats a non-JSON client error as a non-retriable failure", async () => {
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
      return { status: 404, text: "<html>not found</html>", headers: { "content-type": "text/html" } };
    };

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error.code).toBe(404);
    expect(error.retriable).toBe(false);
  });

  // #1431: the reason the runtime keeps in `cause` reaches the message.
  test("a refused connection names the refusal and the address, as a retriable network failure", async () => {
    const error = (await failureOf(
      makeTransport({ port: REFUSED_LOOPBACK_PORT }).manage("/pools/default", call()),
    )) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.code).toBe(0);
    expect(error.retriable).toBe(true);
    expect(error.failure).toBe("network");
    expect(error.message).toBe(`Couchbase request failed: connection refused at 127.0.0.1:${REFUSED_LOOPBACK_PORT}`);
  });

  test("a deadline while the socket is still connecting names the address, as a retriable connection failure", async () => {
    const stalled = stallingEgress();

    const error = (await failureOf(
      makeTransport({ host: "cb.example.test" }, {}, stalled).manage("/pools/default", {
        signal: AbortSignal.timeout(200),
      }),
    )) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("unreachable");
    expect(error.retriable).toBe(true);
    expect(error.message).toMatch(
      new RegExp(`^Couchbase request failed: cb\\.example\\.test:${server.port} could not be reached within \\d+ms$`),
    );
  });
});

// ============================================================================
// Management REST
// ============================================================================

describe("CouchbaseHttpTransport.manage", () => {
  test("returns the parsed management payload", async () => {
    server.route = (request) =>
      request.path === "/pools/default/buckets/travel" ? { json: { basicStats: { diskUsed: 1024 } } } : { json: {} };

    const stats = await makeTransport().manage<{ basicStats: { diskUsed: number } }>(
      "/pools/default/buckets/travel",
      call(),
    );

    expect(stats.basicStats.diskUsed).toBe(1024);
    expect(server.requests[0].url).toBe(`http://127.0.0.1:${server.port}/pools/default/buckets/travel`);
    expect(server.requests[0].method).toBe("GET");
    expect(server.requests[0].headers.accept).toBe("application/json");
    expect(server.requests[0].headers.authorization).toBe(BASIC);
  });

  test("maps a management failure the same way as a query failure", async () => {
    server.route = () => ({ status: 403, json: {} });

    const error = (await failureOf(makeTransport().manage("/pools/default", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.code).toBe(403);
  });

  test("returns a null payload when a management answer is not JSON", async () => {
    server.route = () => ({ text: "not json" });

    expect(await makeTransport().manage("/pools/default", call())).toBeNull();
  });

  test("uses an empty credential pair when the connection carries none", async () => {
    server.route = () => ({ json: {} });

    await makeTransport({ user: undefined, password: undefined }).manage("/pools/default", call());

    expect(server.requests[0].headers.authorization).toBe(`Basic ${Buffer.from(":").toString("base64")}`);
  });

  test("defaults the host when the connection carries none", async () => {
    const built: Built[] = [];

    await makeTransport({ host: undefined, port: 8091 }, recordingDeps(recordedCluster(), built)).manage(
      "/pools/default",
      call(),
    );

    expect(recordedUrls(built)).toEqual(["http://localhost:8091/pools/default"]);
  });
});

// ============================================================================
// TLS (the open's SSL / TLS settings)
// ============================================================================

describe("CouchbaseHttpTransport TLS", () => {
  function tlsOf(built: Built[]) {
    return built.map((record) => record.options.tls);
  }

  test("routes a TLS connection over https with the secure ports and the panel's material", async () => {
    const built: Built[] = [];
    const tls: TlsSettings = { mode: "verify-full", caCert: "ca-pem", clientCert: "cert-pem", clientKey: "key-pem" };

    const result = await makeTransport({ tls, port: undefined }, recordingDeps(recordedCluster(), built)).query(
      "SELECT 1",
      call(),
    );

    expect(result.rows).toHaveLength(1);
    expect(recordedUrls(built)).toEqual([
      `https://127.0.0.1:18091${NODE_SERVICES_PATH}`,
      `https://node1.local:18093${QUERY_PATH}`,
    ]);
    expect(built[1].requests[0].method).toBe("POST");
    expect(tlsOf(built)).toEqual([
      {
        rejectUnauthorized: true,
        ca: Buffer.from("ca-pem"),
        cert: Buffer.from("cert-pem"),
        key: Buffer.from("key-pem"),
        identity: "127.0.0.1",
      },
      {
        rejectUnauthorized: true,
        ca: Buffer.from("ca-pem"),
        cert: Buffer.from("cert-pem"),
        key: Buffer.from("key-pem"),
        // Each origin's certificate is checked against the host it dials.
        identity: "node1.local",
      },
    ]);
  });

  test("accepts a self-signed cluster in require mode", async () => {
    const built: Built[] = [];

    await makeTransport({ tls: { mode: "require" } }, recordingDeps(recordedCluster(), built)).query(
      "SELECT 1",
      call(),
    );

    expect(tlsOf(built)[0]).toEqual({ rejectUnauthorized: false, identity: "127.0.0.1" });
  });

  // D26: the mode a `couchbases://` Capella endpoint can satisfy as pasted - its certificate
  // is signed by a public root, so the chain is checkable with nothing to paste.
  test("verifies the chain in verify-system mode without a pasted CA", async () => {
    const built: Built[] = [];

    await makeTransport({ tls: { mode: "verify-system" } }, recordingDeps(recordedCluster(), built)).query(
      "SELECT 1",
      call(),
    );

    expect(tlsOf(built)[0]).toEqual({ rejectUnauthorized: true, identity: "127.0.0.1" });
  });

  test("honours an explicit rejectUnauthorized override", async () => {
    const built: Built[] = [];

    await makeTransport(
      { tls: { mode: "require", rejectUnauthorized: true } },
      recordingDeps(recordedCluster(), built),
    ).query("SELECT 1", call());

    expect(tlsOf(built)[0]?.rejectUnauthorized).toBe(true);

    const relaxed: Built[] = [];
    await makeTransport(
      { tls: { mode: "verify-ca", rejectUnauthorized: false } },
      recordingDeps(recordedCluster(), relaxed),
    ).query("SELECT 1", call());

    expect(tlsOf(relaxed)[0]?.rejectUnauthorized).toBe(false);
  });

  test("keeps a disabled TLS mode on plain http", async () => {
    await makeTransport({ tls: { mode: "disable" } }).query("SELECT 1", call());

    expect(server.urls()[0]).toBe(`http://127.0.0.1:${server.port}${NODE_SERVICES_PATH}`);
  });

  describe("over a real TLS listener", () => {
    let secure: ScriptedServer;
    let ca = "";

    beforeAll(async () => {
      const material = makeTlsMaterial();
      ca = material.ca;
      secure = await startScriptedServer({ tls: material.server });
      secure.route = () => ({ json: { ok: true } });
    }, 60_000);

    afterAll(async () => {
      await secure.close();
    });

    test("a certificate the pasted authority signed, for the host dialled, is admitted in verify-full mode", async () => {
      const transport = makeTransport({
        host: "localhost",
        port: secure.port,
        tls: { mode: "verify-full", caCert: ca },
      });

      expect(await transport.manage("/pools/default", call())).toEqual({ ok: true });
      expect(secure.urls().at(-1)).toBe(`https://localhost:${secure.port}/pools/default`);
    });

    test("a certificate no trusted authority signed is refused as a retriable TLS failure, never read", async () => {
      const transport = makeTransport({ host: "localhost", port: secure.port, tls: { mode: "verify-system" } });

      const error = (await failureOf(transport.manage("/pools/default", call()))) as CouchbaseError;

      expect(error).toBeInstanceOf(CouchbaseError);
      expect(error.failure).toBe("tls");
      expect(error.retriable).toBe(true);
      expect(error.message).toStartWith("Couchbase request failed: ");
    });

    test("require mode encrypts without checking the certificate", async () => {
      const transport = makeTransport({ host: "localhost", port: secure.port, tls: { mode: "require" } });

      expect(await transport.manage("/pools/default", call())).toEqual({ ok: true });
    });
  });
});

// ============================================================================
// Answer bounds: the byte cap and an answer that stops before it is complete
// ============================================================================

/**
 * Serves `{"ok":true}` padded with spaces to `total` bytes, written a MiB at a time under backpressure, so no test holds
 * the whole answer, and records how many bytes it wrote and whether the socket closed before the answer was finished.
 */
function streamingAnswer(total: number) {
  const outcome = { written: 0, closedEarly: false };
  const head = Buffer.from('{"ok":true}');
  const pad = Buffer.alloc(1024 * 1024, 0x20);
  const write = (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/json", "content-length": String(total) });
    res.on("close", () => {
      outcome.closedEarly = !res.writableFinished;
    });
    res.write(head);
    outcome.written = head.length;
    const pump = () => {
      while (outcome.written < total && !res.destroyed) {
        const size = Math.min(pad.length, total - outcome.written);
        outcome.written += size;
        if (!res.write(pad.subarray(0, size))) {
          res.once("drain", pump);
          return;
        }
      }
      if (!res.destroyed) res.end();
    };
    pump();
  };
  return { outcome, write };
}

/** Declares 1000 bytes, writes 100, then closes (`fin`) or resets (`reset`) the socket. */
function cutAnswer(how: "fin" | "reset" | "chunked-fin") {
  return (res: ServerResponse) => {
    res.writeHead(200, {
      "content-type": "application/json",
      ...(how === "chunked-fin" ? {} : { "content-length": "1000" }),
    });
    res.write(`{"results":[${"1,".repeat(40)}`, () => {
      if (how === "reset") res.socket?.resetAndDestroy();
      else res.socket?.end();
    });
  };
}

/**
 * A raw listener that answers every request with `101 Switching Protocols` and an Upgrade header, then closes the socket
 * (`fin`) or keeps it open (`open`). close() destroys any socket still open, so the listener can stop.
 */
async function startSwitchingServer(how: "fin" | "open") {
  const sockets = new Set<Socket>();
  const listener = createNetServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.once("data", () => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      if (how === "fin") socket.end();
    });
  });
  await new Promise<void>((resolve) => {
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address() as AddressInfo;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        listener.close(() => resolve());
      }),
  };
}

describe("CouchbaseHttpTransport answer bounds", () => {
  test("reads an answer of exactly the cap", async () => {
    server.route = () => ({ write: streamingAnswer(COUCHBASE_RESPONSE_CAP_BYTES).write });

    expect(await makeTransport().manage("/pools/default", call())).toEqual({ ok: true });
  });

  test("refuses an answer past the cap by name, and closes the socket before the rest is sent", async () => {
    const { outcome, write } = streamingAnswer(COUCHBASE_RESPONSE_CAP_BYTES * 4);
    let closed: () => void = () => undefined;
    const socketClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    server.route = () => ({
      write: (res: ServerResponse) => {
        res.on("close", () => closed());
        write(res);
      },
    });

    const error = (await failureOf(makeTransport().manage("/pools/default", call()))) as CouchbaseError;
    // Waits for the server side of the socket to close, so the outcome below is final.
    await socketClosed;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("too-large");
    expect(error.message).toBe(
      `Couchbase request failed: The response exceeded the ${COUCHBASE_RESPONSE_CAP_BYTES}-byte limit for one response, so it was not read to the end`,
    );
    expect(error.code).toBe(0);
    expect(error.retriable).toBe(false);
    expect(outcome.closedEarly).toBe(true);
    expect(outcome.written).toBeLessThan(COUCHBASE_RESPONSE_CAP_BYTES * 4);
  });

  test.each([
    ["the server closes the socket", "fin"],
    ["a chunked answer's socket closes before its last chunk", "chunked-fin"],
  ] as const)("rejects with a named network failure when %s before the answer is complete", async (_label, how) => {
    server.route = () => ({ write: cutAnswer(how) });

    const error = (await failureOf(makeTransport().manage("/pools/default", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.message).toBe("Couchbase request failed: The server ended the response before it was complete");
    expect(error.failure).toBe("network");
    expect(error.code).toBe(0);
    expect(error.retriable).toBe(true);
  });

  test("rejects with a named network failure when the server resets the socket mid-answer", async () => {
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) return { json: server.nodeServices() };
      return { write: cutAnswer("reset") };
    };

    const error = (await failureOf(makeTransport().query("SELECT 1", call()))) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.message).toStartWith("Couchbase request failed: ");
    expect(error.failure).toBe("network");
    expect(error.code).toBe(0);
    expect(error.retriable).toBe(true);
  });

  test.each([
    ["closes the socket", "fin"],
    ["keeps the socket open", "open"],
  ] as const)("rejects with a named network failure when the server switches protocols and %s", async (_label, how) => {
    const switching = await startSwitchingServer(how);

    try {
      const error = (await failureOf(
        makeTransport({ port: switching.port }).manage("/pools/default", call()),
      )) as CouchbaseError;

      expect(error).toBeInstanceOf(CouchbaseError);
      expect(error.message).toStartWith(
        "Couchbase request failed: The server switched the connection to another protocol",
      );
      expect(error.failure).toBe("network");
      expect(error.code).toBe(0);
      expect(error.retriable).toBe(true);
    } finally {
      await switching.close();
    }
  });
});

// ============================================================================
// The agent path: the caller's signal and byte cap
// ============================================================================

describe("CouchbaseHttpTransport agent path", () => {
  const bounds = () => ({ signal: new AbortController().signal, maxResponseBytes: 65536 });

  test("reads GET /whoami on the management port, on the origin's transport, under the caller's bounds", async () => {
    const built: Built[] = [];
    const transport = makeTransport({ port: 8091 }, recordingDeps(recordedCluster(), built));
    const request = bounds();

    expect(await transport.whoami(request)).toEqual(WHOAMI);

    expect(built).toHaveLength(1);
    const { lookup, failures, ...stated } = built[0].options;
    expect(stated).toEqual({
      origin: { scheme: "http", host: "127.0.0.1", port: 8091 },
      tls: null,
      maxSockets: 8,
      reportsUnreachable: true,
      headers: { accept: "application/json", authorization: BASIC },
    });
    // The lookup source the transport was built with, by identity.
    expect(lookup).toBe(egress.source);
    expect(typeof failures.failure).toBe("function");
    expect(built[0].requests).toEqual([
      { method: "GET", url: "http://127.0.0.1:8091/whoami", signal: request.signal, maxResponseBytes: 65536 },
    ]);
  });

  test("maps a refused GET /whoami like any management failure", async () => {
    const transport = makeTransport(
      {},
      recordingDeps(() => ({ status: 401, text: "" }), []),
    );
    await expect(transport.whoami(bounds())).rejects.toMatchObject({ name: "CouchbaseError", code: 401 });
  });

  test("sends one agent statement with its full request text: no args, no transaction, no prepared name", async () => {
    const built: Built[] = [];
    const transport = makeTransport({ port: 8091 }, recordingDeps(recordedCluster(), built));
    const request = bounds();

    const result = await transport.agentQuery("SELECT 1 AS a", { ...request, timeoutMs: 5000, readonly: true });

    expect(result.rows).toEqual([{ id: "hotel::1", city: "Bursa" }]);
    expect(built.map((record) => record.options.origin)).toEqual([
      { scheme: "http", host: "127.0.0.1", port: 8091 },
      { scheme: "http", host: "node1.local", port: 8093 },
    ]);
    expect(built[0].requests.map((sent) => sent.url)).toEqual([`http://127.0.0.1:8091${NODE_SERVICES_PATH}`]);
    expect(built[0].requests[0].signal).toBe(request.signal);
    expect(built[1].requests).toEqual([
      {
        method: "POST",
        url: `http://node1.local:8093${QUERY_PATH}`,
        body: '{"statement":"SELECT 1 AS a","timeout":"5000ms","readonly":true,"scan_consistency":"request_plus","query_context":"default:`travel`"}',
        signal: request.signal,
        maxResponseBytes: 65536,
      },
    ]);
  });

  test("sends the readonly flag as the caller asks, and discovers the query port once", async () => {
    const built: Built[] = [];
    const transport = makeTransport({}, recordingDeps(recordedCluster(), built));

    await transport.agentQuery("SELECT 1 AS a", { ...bounds(), timeoutMs: 1000, readonly: true });
    await transport.agentQuery('DELETE FROM `_default` USE KEYS "k"', {
      ...bounds(),
      timeoutMs: 1000,
      readonly: false,
    });

    expect(built[0].requests).toHaveLength(1);
    expect(built[1].requests.map((sent) => JSON.parse(sent.body ?? "{}").readonly)).toEqual([true, false]);
  });

  test("does not keep a failed discovery, and asks again on the next call", async () => {
    let failing = true;
    const built: Built[] = [];
    const transport = makeTransport(
      {},
      recordingDeps((request) => {
        if (new URL(request.url).pathname === NODE_SERVICES_PATH && failing) {
          failing = false;
          return { status: 503, text: "" };
        }
        return recordedCluster()(request);
      }, built),
    );

    await expect(
      transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true }),
    ).rejects.toMatchObject({ code: 503 });
    await transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true });
    expect(built[0].requests.map((sent) => new URL(sent.url).pathname)).toEqual([
      NODE_SERVICES_PATH,
      NODE_SERVICES_PATH,
    ]);
  });

  test("reads a statement the cluster refused inside its answer, as the editor path does", async () => {
    const refused = {
      status: 401,
      text: JSON.stringify({ errors: [{ code: 13014, msg: "User does not have credentials" }], status: "fatal" }),
    };
    const transport = makeTransport(
      {},
      recordingDeps((request) => {
        if (new URL(request.url).pathname === QUERY_PATH) return refused;
        return recordedCluster()(request);
      }, []),
    );
    await expect(
      transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true }),
    ).rejects.toMatchObject({ name: "CouchbaseError", code: 13014, message: "User does not have credentials" });
  });

  test("lets a transport failure leave as it came", async () => {
    const lost = new Error("socket destroyed");
    const transport = makeTransport(
      {},
      recordingDeps(() => lost, []),
    );
    await expect(transport.whoami(bounds())).rejects.toBe(lost);
  });

  test("an answer past the caller's byte cap is refused by the cap's name", async () => {
    server.route = () => ({ json: { roles: [], padding: "x".repeat(1024) } });

    const error = (await failureOf(
      makeTransport().whoami({ signal: new AbortController().signal, maxResponseBytes: 512 }),
    )) as CouchbaseError;

    expect(error).toBeInstanceOf(CouchbaseError);
    expect(error.failure).toBe("too-large");
    expect(error.message).toBe(
      "Couchbase request failed: The response exceeded the 512-byte limit for one response, so it was not read to the end",
    );
  });

  test("takes the panel's TLS material, checked against the host each request dials, and the secure ports", async () => {
    const built: Built[] = [];
    const transport = makeTransport(
      { tls: { mode: "require" }, port: undefined },
      recordingDeps(recordedCluster(), built),
    );

    await transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true });

    expect(built.map((record) => [record.options.origin, record.options.tls])).toEqual([
      [
        { scheme: "https", host: "127.0.0.1", port: 18091 },
        { rejectUnauthorized: false, identity: "127.0.0.1" },
      ],
      [
        // Each transport checks the certificate against the host it dials, as the editor's TLS request does.
        { scheme: "https", host: "node1.local", port: 18093 },
        { rejectUnauthorized: false, identity: "node1.local" },
      ],
    ]);
  });

  test("keeps one transport per origin, shared with the editor path, and close() closes each and forgets the discovery", async () => {
    const built: Built[] = [];
    const transport = makeTransport({}, recordingDeps(recordedCluster(), built));

    await transport.whoami(bounds());
    await transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true });
    await transport.whoami(bounds());
    await transport.query("SELECT 1", call());
    expect(built).toHaveLength(2);

    await transport.close();
    expect(built.map((record) => record.closed)).toEqual([1, 1]);

    await transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true });
    expect(built).toHaveLength(4);
    expect(built[2].requests.map((sent) => new URL(sent.url).pathname)).toEqual([NODE_SERVICES_PATH]);
  });

  test("refuses a private node the cluster advertises through the egress lookup, before any request to it", async () => {
    const refusal = new Error("Studio's egress rule refused 10.0.0.5");
    const refusing = loopbackEgress({ "10.0.0.5": refusal });
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) {
        return { json: { nodesExt: [{ hostname: "10.0.0.5", services: { n1ql: server.port } }] } };
      }
      return { json: successPayload() };
    };
    const transport = makeTransport({ host: "cb.example.test" }, {}, refusing);

    const failure = await failureOf(transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true }));

    expect(failure).toBe(refusal);
    expect(server.urls()).toEqual([`http://cb.example.test:${server.port}${NODE_SERVICES_PATH}`]);
  });

  test("refuses a private external alternate address the cluster advertises through the egress lookup, before any request to it", async () => {
    const refusal = new Error("Studio's egress rule refused 10.0.0.5");
    const refusing = loopbackEgress({ "10.0.0.5": refusal });
    server.route = (request) => {
      if (request.path === NODE_SERVICES_PATH) {
        return {
          json: {
            nodesExt: [
              {
                hostname: "cb-internal.example.test",
                alternateAddresses: { external: { hostname: "10.0.0.5", ports: { n1ql: server.port } } },
                services: { n1ql: server.port },
              },
            ],
          },
        };
      }
      return { json: successPayload() };
    };
    const transport = makeTransport({ host: "cb.example.test" }, {}, refusing);

    const failure = await failureOf(transport.agentQuery("SELECT 1", { ...bounds(), timeoutMs: 1000, readonly: true }));

    expect(failure).toBe(refusal);
    expect(server.urls()).toEqual([`http://cb.example.test:${server.port}${NODE_SERVICES_PATH}`]);
  });

  test("refuses a private management host an SRV answer names, on the agent path, through the egress lookup", async () => {
    const refusal = new Error("Studio's egress rule refused 10.0.0.7");
    const refusing = loopbackEgress({ "10.0.0.7": refusal });
    const transport = makeTransport(
      { host: "cb.example.test", port: undefined },
      { resolveSrv: async () => [{ name: "10.0.0.7", port: 11207, priority: 0, weight: 0 }] },
      refusing,
    );

    const failure = await failureOf(transport.whoami(bounds()));

    expect(failure).toBe(refusal);
    expect(refusing.asked).toEqual(["10.0.0.7"]);
    expect(server.requests).toEqual([]);
  });
});
