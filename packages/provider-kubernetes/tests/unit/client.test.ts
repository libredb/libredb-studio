import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ACCEPT_DISCOVERY,
  ACCEPT_JSON,
  ACCEPT_TABLE,
  createKubernetesClient,
  DEFAULT_KUBERNETES_SEAMS,
  retryAfterMs,
} from "../../src/client";
import { readClusterEndpoint } from "../../src/connection-options";
import { KUBERNETES_NO_EGRESS_SERVICE } from "../../src/egress";
import {
  ANONYMOUS_UNAUTHORIZED_SENTENCE,
  KubernetesResponseTooLargeError,
  UNAUTHORIZED_SENTENCE,
} from "../../src/errors";
import { AuthenticationError, DatabaseConfigError, QueryError, TimeoutError } from "../../src/failures";
import type { ResourceRef } from "../../src/request-policy";
import { KUBERNETES_FAILURES, KubernetesTransportFailure } from "../../src/transport-failures";
import { expectCalls } from "../helpers/call-log";
import { kubernetesConnection, openInput, jwt } from "../helpers/connection";
import { handingEgress, loopbackEgress, throwingEgress } from "../helpers/egress";
import { jsonAnswer, recordingKubernetesTransport, statusAnswer, testSeams } from "../helpers/transport";

const PODS: ResourceRef = {
  group: "",
  version: "v1",
  resource: "pods",
  namespaced: true,
  verbs: ["get", "list", "watch"],
};
const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);

function call(overrides: Partial<{ accept: string; maxResponseBytes: number; timeoutMs: number }> = {}) {
  return { signal: new AbortController().signal, timeoutMs: 5_000, ...overrides };
}

function clientWith(
  answer: Parameters<typeof recordingKubernetesTransport>[0],
  connection = kubernetesConnection(),
  random = 0,
) {
  const transport = recordingKubernetesTransport(answer);
  const seams = testSeams(transport, { now: NOW, random });
  const egress = loopbackEgress();
  const endpoint = readClusterEndpoint(openInput(connection, { statementTimeoutMs: 30_000, studioVersion: "0.18.2" }));
  return { client: createKubernetesClient(endpoint, egress, seams), transport, seams, egress };
}

describe("the transport the client builds", () => {
  test("one transport per client, dialling through the call's egress service, refusing upgrades, with accept the one request header", () => {
    const { client, transport, egress } = clientWith(() => jsonAnswer({}));
    expect(transport.built).toHaveLength(1);
    const [options] = transport.built;
    expect(options.refusesUpgrade).toBe(true);
    expect(options.reportsUnreachable).toBe(true);
    expect(options.requestHeaderNames).toEqual(["accept"]);
    expect(options.headers).toEqual({
      authorization: `Bearer ${jwt}`,
      "user-agent": "libredb-studio/0.18.2 (kubernetes)",
    });
    expect(options.maxSockets).toBe(4);
    // Every socket's lookup is the call's egress service's, asked with the host the socket dials.
    expect(egress.asked).toEqual([]);
    options.lookup("api.example");
    expect(egress.asked).toEqual(["api.example"]);
    expect(options.failures).toBe(KUBERNETES_FAILURES);
    client.close();
    expect(transport.closed()).toBe(1);
  });
});

describe("send", () => {
  test("joins the API path, sends the Accept it is given and the byte cap, and resolves a 2xx answer", async () => {
    const { client, transport } = clientWith(
      () => jsonAnswer({ kind: "Table" }),
      kubernetesConnection({ apiPath: "/k8s/clusters/c-1" }),
    );
    const answer = await client.send(
      { op: "list", target: PODS, namespace: "shop", query: { limit: 500, includeObject: "None" } },
      call({ accept: ACCEPT_TABLE, maxResponseBytes: 1024 }),
    );
    expect(answer.status).toBe(200);
    expectCalls(transport, ["GET /k8s/clusters/c-1/api/v1/namespaces/shop/pods?limit=500&includeObject=None"]);
    const [request] = transport.requests;
    expect(request.headers).toEqual({ accept: ACCEPT_TABLE });
    expect(request.maxResponseBytes).toBe(1024);
    expect(new URL(request.url).origin).toBe("https://api.example:6443");
  });

  test("the byte cap is never above 16 MiB, and JSON is the default Accept", async () => {
    const { client, transport } = clientWith(() => jsonAnswer({}));
    await client.send({ op: "version" }, call({ maxResponseBytes: 64 * 1024 * 1024 }));
    expect(transport.requests[0].maxResponseBytes).toBe(16 * 1024 * 1024);
    expect(transport.requests[0].headers).toEqual({ accept: ACCEPT_JSON });
  });

  test("a continue token holding & and = travels as one query value and adds no key", async () => {
    const { client, transport } = clientWith(() => jsonAnswer({}));
    await client.send({ op: "list", target: PODS, namespace: "shop", query: { continue: "a&watch=1&b=c" } }, call());
    const url = new URL(transport.requests[0].url);
    expect([...url.searchParams.keys()]).toEqual(["continue"]);
    expect(url.searchParams.get("continue")).toBe("a&watch=1&b=c");
  });

  test("a POST review carries its JSON body", async () => {
    const { client, transport } = clientWith(() => jsonAnswer({ status: { allowed: true } }, 201));
    await client.send({ op: "review", review: "selfsubjectreviews", body: { kind: "SelfSubjectReview" } }, call());
    expectCalls(transport, [
      { method: "POST /apis/authentication.k8s.io/v1/selfsubjectreviews", args: ['{"kind":"SelfSubjectReview"}'] },
    ]);
  });

  test("a refused request sends nothing", async () => {
    const { client, transport } = clientWith(() => jsonAnswer({}));
    await expect(
      client.send({ op: "get", target: PODS, namespace: "shop", name: "a/b" }, call()),
    ).rejects.toBeInstanceOf(QueryError);
    expect(transport.calls).toEqual([]);
  });

  test("the client's own gate refuses a final path and a query value before the transport", async () => {
    const transport = recordingKubernetesTransport(() => jsonAnswer({}));
    const endpoint = readClusterEndpoint(
      openInput(kubernetesConnection(), { statementTimeoutMs: 30_000, studioVersion: "0.18.2" }),
    );
    const escaping = createKubernetesClient(
      { ...endpoint, apiPath: "/k8s/.." },
      loopbackEgress(),
      testSeams(transport),
    );
    await expect(escaping.send({ op: "version" }, call())).rejects.toThrow(
      "The request path holds a character or a segment Studio never sends. Nothing was sent.",
    );
    const client = createKubernetesClient(endpoint, loopbackEgress(), testSeams(transport));
    await expect(
      client.send({ op: "logs", namespace: "shop", pod: "web", query: { container: "App" } }, call()),
    ).rejects.toThrow("The value of the query key container is outside what Studio sends. Nothing was sent.");
    expect(transport.calls).toEqual([]);
  });

  test("a 401 sends exactly one request and answers the expiry sentence", async () => {
    const { client, transport } = clientWith(() => statusAnswer(401, "Unauthorized"));
    const failure = client.send({ op: "discovery", root: "api" }, call());
    await expect(failure).rejects.toBeInstanceOf(AuthenticationError);
    await expect(failure).rejects.toThrow(UNAUTHORIZED_SENTENCE);
    expect(transport.calls).toHaveLength(1);
  });

  test("a connection that sends no credential is told its 401 and 403 went out anonymous", async () => {
    const anonymous = kubernetesConnection({ password: "" });
    const unauthorized = clientWith(() => statusAnswer(401, "Unauthorized"), anonymous);
    await expect(unauthorized.client.send({ op: "discovery", root: "api" }, call())).rejects.toThrow(
      ANONYMOUS_UNAUTHORIZED_SENTENCE,
    );
    expect(unauthorized.transport.calls).toHaveLength(1);
    const forbidden = clientWith(() => statusAnswer(403, "Forbidden"), anonymous);
    await expect(forbidden.client.send({ op: "discovery", root: "api" }, call())).rejects.toThrow(
      "The API server saw an anonymous request, which may not read the API's discovery at /api (403 Forbidden): this connection sends no token and no client certificate.",
    );
  });

  test("a 403 answers Studio's sentence, never the Status message", async () => {
    const { client } = clientWith(() => statusAnswer(403, "Forbidden"));
    const error = await client.send({ op: "list", target: PODS, namespace: "shop" }, call()).then(
      () => new Error("expected a refusal"),
      (refusal: Error) => refusal,
    );
    expect(error.message).toBe("This connection's identity may not list pods in the namespace shop (403 Forbidden).");
    expect(error.message).not.toContain("leaked-status-message");
  });

  test("a body over the cap and a deadline are worded by errors.ts; any other transport failure passes", async () => {
    const tooLarge = clientWith(() => {
      throw KUBERNETES_FAILURES.failure("too-large", "x");
    });
    await expect(tooLarge.client.send({ op: "list", target: PODS }, call())).rejects.toThrow("larger than 16 MiB");
    const late = clientWith(() => {
      throw KUBERNETES_FAILURES.failure("timeout", "x");
    });
    await expect(late.client.send({ op: "version" }, call())).rejects.toBeInstanceOf(TimeoutError);
    const tls = KUBERNETES_FAILURES.failure("tls", "certificate rejected");
    const broken = clientWith(() => {
      throw tls;
    });
    await expect(broken.client.send({ op: "version" }, call())).rejects.toBe(tls);
  });

  test("json parses the body whatever its content type, and words a body that is not JSON", async () => {
    const parsed = clientWith(() => ({
      status: 200,
      contentType: "text/plain",
      retryAfter: null,
      text: '{"paths":{}}',
    }));
    expect(await parsed.client.json({ op: "openapi-index" }, call())).toEqual({ paths: {} });
    const broken = clientWith(() => ({
      status: 200,
      contentType: "application/json",
      retryAfter: null,
      text: "<html>",
    }));
    await expect(broken.client.json({ op: "version" }, call())).rejects.toThrow(
      "The API server answered the request to read the server's version at /version with a body that is not JSON.",
    );
  });

  test("json refuses a body nested deeper than 1,000 levels, so no renderer meets one, and reads one at 1,000", async () => {
    const nested = (levels: number) => `${'{"a":'.repeat(levels - 1)}[]${"}".repeat(levels - 1)}`;
    const answers = [nested(10_000), `[${nested(1_000)}]`, nested(1_000)];
    const reader = clientWith(() => ({
      status: 200,
      contentType: "application/json",
      retryAfter: null,
      text: answers.shift() as string,
    }));
    const sentence =
      "The API server answered the request to read the server's version at /version with JSON nested deeper than 1,000 levels, deeper than any Kubernetes object, so Studio shows nothing of it.";
    await expect(reader.client.json({ op: "version" }, call())).rejects.toThrow(sentence);
    await expect(reader.client.json({ op: "version" }, call())).rejects.toThrow(sentence);
    expect(await reader.client.json({ op: "version" }, call())).toBeDefined();
  });

  test("the discovery Accept asks for v2, then v2beta1, then plain JSON", () => {
    expect(ACCEPT_DISCOVERY).toBe(
      "application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList,application/json;g=apidiscovery.k8s.io;v=v2beta1;as=APIGroupDiscoveryList,application/json",
    );
  });
});

describe("429 and Retry-After", () => {
  test("Retry-After in seconds is waited once, with the injected jitter, then the request is sent again", async () => {
    let first = true;
    const { client, transport, seams } = clientWith(
      () => {
        const answer = first ? statusAnswer(429, "TooManyRequests", "2") : jsonAnswer({});
        first = false;
        return answer;
      },
      kubernetesConnection(),
      0.5,
    );
    await client.send({ op: "version" }, call());
    expect(transport.calls).toHaveLength(2);
    expect(seams.sleeps).toEqual([2_125]);
  });

  test("Retry-After as an HTTP date waits until that moment", async () => {
    let first = true;
    const date = new Date(NOW + 3_000).toUTCString();
    const { client, seams } = clientWith(() => {
      const answer = first ? statusAnswer(429, "TooManyRequests", date) : jsonAnswer({});
      first = false;
      return answer;
    });
    await client.send({ op: "version" }, call());
    expect(seams.sleeps).toEqual([3_000]);
  });

  test("an absent Retry-After waits 1 s; a second 429 answers the sentence", async () => {
    const { client, transport, seams } = clientWith(() => statusAnswer(429, "TooManyRequests"));
    await expect(client.send({ op: "version" }, call())).rejects.toThrow(
      "The API server is limiting requests and did not read the server's version at /version (HTTP 429, reason TooManyRequests); run it again in a few seconds.",
    );
    expect(seams.sleeps).toEqual([1_000]);
    expect(transport.calls).toHaveLength(2);
  });

  test("a Retry-After above 5 s answers the sentence at once, with no wait and no second request", async () => {
    const { client, transport, seams } = clientWith(() => statusAnswer(429, "TooManyRequests", "6"));
    await expect(client.send({ op: "version" }, call())).rejects.toThrow(
      "The API server is limiting requests and asked Studio to wait 6 s before it would read the server's version at /version, longer than the 5 s Studio waits; run it again later.",
    );
    expect(seams.sleeps).toEqual([]);
    expect(transport.calls).toHaveLength(1);
  });

  /** A client over a clock that the first answer and every wait move forward. */
  function clockedClient(firstTakesMs: number, retryAfter: string) {
    let clock = NOW;
    let first = true;
    const transport = recordingKubernetesTransport(() => {
      if (first) {
        first = false;
        clock += firstTakesMs;
        return statusAnswer(429, "TooManyRequests", retryAfter);
      }
      throw KUBERNETES_FAILURES.failure("timeout", "x");
    });
    const sleeps: number[] = [];
    const seams = {
      ...testSeams(transport, { now: NOW }),
      now: () => clock,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
    };
    const endpoint = readClusterEndpoint(
      openInput(kubernetesConnection(), { statementTimeoutMs: 30_000, studioVersion: "0.18.2" }),
    );
    return { client: createKubernetesClient(endpoint, loopbackEgress(), seams), transport, sleeps };
  }

  test("the request sent again after a wait gets only the time the call has left", async () => {
    const { client, transport, sleeps } = clockedClient(400, "0");
    await expect(client.send({ op: "version" }, call({ timeoutMs: 500 }))).rejects.toThrow(
      "The API server did not answer the request to read the server's version at /version within 0.1 s.",
    );
    expect(sleeps).toEqual([0]);
    expect(transport.calls).toHaveLength(2);
  });

  test("a Retry-After the call has no time left for answers the 429 sentence after one request", async () => {
    const { client, transport, sleeps } = clockedClient(400, "2");
    await expect(client.send({ op: "version" }, call({ timeoutMs: 2_000 }))).rejects.toThrow(
      "The API server is limiting requests and did not read the server's version at /version (HTTP 429, reason TooManyRequests); run it again in a few seconds.",
    );
    expect(sleeps).toEqual([]);
    expect(transport.calls).toHaveLength(1);
  });

  test("the wait with jitter never passes 5 s", async () => {
    let first = true;
    const { client, seams } = clientWith(
      () => {
        const answer = first ? statusAnswer(429, "TooManyRequests", "5") : jsonAnswer({});
        first = false;
        return answer;
      },
      kubernetesConnection(),
      0.99,
    );
    await client.send({ op: "version" }, call({ timeoutMs: 30_000 }));
    expect(seams.sleeps).toEqual([5_000]);
  });

  test("retryAfterMs reads seconds, a date, a past date, an absent and an unreadable value", () => {
    expect(retryAfterMs("4", NOW)).toBe(4_000);
    expect(retryAfterMs(new Date(NOW + 1_500).toUTCString(), NOW)).toBe(1_000);
    expect(retryAfterMs(new Date(NOW - 60_000).toUTCString(), NOW)).toBe(0);
    expect(retryAfterMs(null, NOW)).toBe(1_000);
    expect(retryAfterMs("soon", NOW)).toBe(1_000);
  });
});

describe("the default seams", () => {
  test("sleep resolves after its time, and rejects at once on an aborted signal or when aborted while waiting", async () => {
    await DEFAULT_KUBERNETES_SEAMS.sleep(1, new AbortController().signal);
    const aborted = new AbortController();
    aborted.abort(new Error("stopped"));
    await expect(DEFAULT_KUBERNETES_SEAMS.sleep(1, aborted.signal)).rejects.toThrow("stopped");
    const later = new AbortController();
    const waiting = DEFAULT_KUBERNETES_SEAMS.sleep(10_000, later.signal);
    later.abort(new Error("cancelled"));
    await expect(waiting).rejects.toThrow("cancelled");
    expect(DEFAULT_KUBERNETES_SEAMS.random()).toBeLessThan(1);
    expect(DEFAULT_KUBERNETES_SEAMS.now()).toBeGreaterThan(0);
  });

  test("the retry jitter draws from crypto.getRandomValues, never Math.random, and stays in [0, 1)", () => {
    const mathRandom = spyOn(Math, "random");
    try {
      for (let draw = 0; draw < 50; draw += 1) {
        const value = DEFAULT_KUBERNETES_SEAMS.random();
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(1);
      }
      expect(mathRandom).not.toHaveBeenCalled();
    } finally {
      mathRandom.mockRestore();
    }
  });
});

/**
 * The trust boundary through the SDK's real text transport, to a local node:http server under a name no resolver
 * knows: the stand-in egress services answer 127.0.0.1 for it, so the server is reached only through the call's
 * service. The endpoint is the connection's, read by the connection rules, with its origin moved to plain HTTP on the
 * server's port, so the token and the user-agent are the ones a real open sends.
 */
describe("the trust boundary, over the SDK's text transport", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });

  interface Received {
    readonly path: string;
    readonly headers: IncomingMessage["headers"];
  }

  /** A local server answering every request with `answer`; `received` is every request it read, in order. */
  async function server(
    answer: (request: IncomingMessage, response: ServerResponse) => void,
  ): Promise<{ readonly port: number; readonly received: Received[] }> {
    const received: Received[] = [];
    const listening = createServer((request, response) => {
      received.push({ path: request.url ?? "", headers: request.headers });
      answer(request, response);
    });
    await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
    servers.push(listening);
    return { port: (listening.address() as AddressInfo).port, received };
  }

  /** The connection's endpoint, dialled over plain HTTP at kube.invalid on `port`. */
  function localEndpoint(port: number) {
    const endpoint = readClusterEndpoint(
      openInput(kubernetesConnection(), { statementTimeoutMs: 30_000, studioVersion: "0.18.2" }),
    );
    return { ...endpoint, origin: { scheme: "http" as const, host: "kube.invalid", port }, tls: null };
  }

  /** The rejection `promise` settles with, or a failure when it resolves. */
  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => new Error("expected a rejection, and the request was answered"),
      (error: unknown) => error,
    );
  }

  /** Every own enumerable string the error carries, its message, name and stack included. */
  function carried(error: unknown): string {
    const own = error as Record<string, unknown>;
    return JSON.stringify({ ...own, message: own.message, name: own.name, stack: own.stack });
  }

  test("a call with no socket egress service is refused by name, and no transport is built", () => {
    const transport = recordingKubernetesTransport();
    const endpoint = readClusterEndpoint(openInput(kubernetesConnection()));
    let thrown: unknown;
    try {
      createKubernetesClient(endpoint, undefined, testSeams(transport));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as Error).message).toBe(KUBERNETES_NO_EGRESS_SERVICE);
    expect(transport.built).toEqual([]);
  });

  test("the transport is handed the endpoint's origin and TLS material unchanged, its identity included", () => {
    const farEnd = { tunnelFarEnd: { host: "ctrl.example", port: 6443 } };
    const named = readClusterEndpoint(
      openInput(kubernetesConnection({ tlsServerName: "kubernetes.default.svc" }), farEnd),
    );
    const tunnelled = readClusterEndpoint(openInput(kubernetesConnection({ host: "127.0.0.1", port: 16443 }), farEnd));
    for (const [endpoint, identity] of [
      [named, "kubernetes.default.svc"],
      [tunnelled, "ctrl.example"],
    ] as const) {
      const transport = recordingKubernetesTransport();
      createKubernetesClient(endpoint, loopbackEgress(), testSeams(transport));
      const [options] = transport.built;
      expect(options.origin).toEqual(endpoint.origin);
      expect(options.tls).toBe(endpoint.tls);
      expect(options.tls?.identity).toBe(identity);
      expect(options.headers).toBe(endpoint.headers);
    }
    expect(tunnelled.origin).toEqual({ scheme: "https", host: "127.0.0.1", port: 16443 });
  });

  test("every request dials through the call's egress service, and the server reads the token in one header", async () => {
    const local = await server((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end('{"gitVersion":"v1.35.5+k3s1"}');
    });
    const egress = loopbackEgress();
    const client = createKubernetesClient(localEndpoint(local.port), egress);
    try {
      expect(await client.json({ op: "version" }, call())).toEqual({ gitVersion: "v1.35.5+k3s1" });
    } finally {
      client.close();
    }
    expect(egress.asked).toEqual(["kube.invalid"]);
    expect(egress.resolved).toEqual(["kube.invalid"]);
    expect(local.received.map((request) => request.path)).toEqual(["/version"]);
    const [{ headers }] = local.received;
    expect(headers.authorization).toBe(`Bearer ${jwt}`);
    expect(headers["user-agent"]).toBe("libredb-studio/0.18.2 (kubernetes)");
    expect(headers.accept).toBe(ACCEPT_JSON);
    const elsewhere = Object.entries(headers).filter(
      ([name, value]) => name !== "authorization" && String(value).includes(jwt),
    );
    expect(elsewhere).toEqual([]);
  });

  test("a refusal of the egress service, thrown or handed to the socket, reaches the caller as the very object", async () => {
    const local = await server((_request, response) => response.end("{}"));
    const thrownRefusal = new Error("refused by the egress rule");
    let thrown: unknown;
    try {
      createKubernetesClient(localEndpoint(local.port), throwingEgress(thrownRefusal));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(thrownRefusal);
    const handedRefusal = new Error("refused by the egress rule after resolving");
    const client = createKubernetesClient(localEndpoint(local.port), handingEgress(handedRefusal));
    try {
      expect(await rejection(client.send({ op: "version" }, call()))).toBe(handedRefusal);
    } finally {
      client.close();
    }
    expect(local.received).toEqual([]);
  });

  test("no sentence and no member of an error carries the token, whatever the server answers", async () => {
    // Each request names its answer by its namespace (n401 is answered 401), so the requests are sent together.
    const codes = [401, 403, 404, 410, 422, 429, 500, 503];
    const local = await server((request, response) => {
      const code = Number(/namespaces\/n([0-9]{3})\//.exec(request.url ?? "")?.[1] ?? 500);
      response.statusCode = code;
      response.setHeader("content-type", "application/json");
      if (code === 429) response.setHeader("retry-after", "0");
      // A server that echoes what it was sent: the message and the reason carry the token.
      const echoed = String(request.headers.authorization);
      response.end(JSON.stringify({ kind: "Status", message: echoed, reason: `Leak ${echoed}`, code }));
    });
    // The real transport, and a sleep seam in place of the timer, so the 429's wait is recorded, never waited.
    const sleeps: number[] = [];
    const seams = {
      ...DEFAULT_KUBERNETES_SEAMS,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
    };
    const client = createKubernetesClient(localEndpoint(local.port), loopbackEgress(), seams);
    let errors: unknown[] = [];
    try {
      errors = await Promise.all(
        codes.map((code) => rejection(client.send({ op: "list", target: PODS, namespace: `n${code}` }, call()))),
      );
    } finally {
      client.close();
    }
    // The 429 is sent again once after its one wait, so the server reads one request more.
    expect(sleeps).toHaveLength(1);
    expect(local.received).toHaveLength(9);
    for (const error of errors) {
      expect(error).toBeInstanceOf(Error);
      expect(carried(error)).not.toContain(jwt);
      for (const segment of jwt.split(".")) expect(carried(error)).not.toContain(segment);
    }
  });

  test("a redirect is refused unread, and only the one request is sent", async () => {
    const local = await server((_request, response) => {
      response.statusCode = 302;
      response.setHeader("location", "http://elsewhere.invalid/version");
      response.end("moved");
    });
    const client = createKubernetesClient(localEndpoint(local.port), loopbackEgress());
    let error: unknown;
    try {
      error = await rejection(client.send({ op: "version" }, call()));
    } finally {
      client.close();
    }
    expect(error).toBeInstanceOf(KubernetesTransportFailure);
    expect((error as KubernetesTransportFailure).failureKind).toBe("redirect");
    expect((error as KubernetesTransportFailure).kind).toBe("connection");
    expect(local.received).toHaveLength(1);
  });

  test("a body past the request's byte cap is refused as too large, in Studio's words", async () => {
    const local = await server((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(`"${"x".repeat(1024 * 1024)}"`);
    });
    const client = createKubernetesClient(localEndpoint(local.port), loopbackEgress());
    let error: unknown;
    try {
      error = await rejection(
        client.send({ op: "list", target: PODS, namespace: "shop" }, call({ maxResponseBytes: 1024 * 1024 })),
      );
    } finally {
      client.close();
    }
    expect(error).toBeInstanceOf(KubernetesResponseTooLargeError);
    expect((error as Error).message).toBe(
      "The answer to list pods in the namespace shop is larger than 1 MiB, the most Studio reads in one response; narrow it with -l or --field-selector.",
    );
  });

  test("a server that never answers meets the call's deadline in Studio's words, and a cancel stops the request", async () => {
    let reached: () => void = () => {};
    /** Resolves when the server reads the next request. */
    const nextRequest = () =>
      new Promise<void>((resolve) => {
        reached = resolve;
      });
    // Reads every request and answers none: the response stays open until the test closes the server.
    const local = await server(() => reached());
    const client = createKubernetesClient(localEndpoint(local.port), loopbackEgress());
    try {
      const late = await rejection(client.send({ op: "version" }, call({ timeoutMs: 1_000 })));
      expect(late).toBeInstanceOf(TimeoutError);
      expect((late as Error).message).toBe(
        "The API server did not answer the request to read the server's version at /version within 1 s.",
      );
      const cancel = new AbortController();
      const reaching = nextRequest();
      const cancelled = rejection(client.send({ op: "version" }, { signal: cancel.signal, timeoutMs: 30_000 }));
      await reaching;
      cancel.abort(new Error("cancelled by the caller"));
      const stopped = await cancelled;
      expect(stopped).toBeInstanceOf(KubernetesTransportFailure);
      expect((stopped as KubernetesTransportFailure).failureKind).toBe("aborted");
      expect(local.received).toHaveLength(2);
    } finally {
      client.close();
    }
  });
});
