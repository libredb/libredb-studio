/**
 * The endpoint a Prometheus connection gets (#1085 S1, section 3.6): what `prometheusConnection` reads from an open's
 * context, before any sender exists.
 *
 * A host or a port carrying URL syntax is refused with the SDK's own refusal (`httpOrigin`), built as the package's
 * `DatabaseConfigError`, and the refusal repeats nothing of the value. "Before any request" is measured on a real local
 * server: each refused value is built so that a URL assembled by string concatenation WOULD reach that server, because
 * its authority is the server's own `127.0.0.1:<port>`, and each refusal test measures that claim beside its zero, so a
 * zero means refused rather than misrouted. The refusal is compared with what the SDK itself answers for the same
 * input, never with a copied sentence.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { httpOrigin } from "@libredb/provider-sdk/net";
import { PROMETHEUS_NEEDS_A_HOST, prometheusConnection } from "../../src/connection-options";
import { connectionHeaders, createHttpTransport, RESPONSE_BYTE_CAP } from "../../src/http-transport";
import { DatabaseConfigError } from "../../src/kinds";
import { createRequestSender } from "../../src/send";
import { passThroughEgress } from "../helpers/egress";

/** Where a string-concatenated URL would put each smuggled suffix: a path, a query, a fragment. */
const SMUGGLED: Readonly<Record<string, string>> = {
  "a path": "/api/v1/admin/tsdb/delete_series",
  "a query": "?match[]=up",
  "a fragment": "#smuggled",
};

interface Hit {
  readonly method: string;
  readonly url: string;
  readonly host: string;
}

let server: Server;
let port: number;
let hits: Hit[];

/** The build information and an instant query's answer, as the server sends them; a 404 for any other path. */
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ["GET /api/v1/status/buildinfo", '{"status":"success","data":{"version":"3.13.3","revision":"","branch":""}}'],
  ["POST /api/v1/query", '{"status":"success","data":{"resultType":"vector","result":[]}}'],
]);

function record(request: IncomingMessage, response: ServerResponse): void {
  hits.push({ method: request.method ?? "", url: request.url ?? "", host: request.headers.host ?? "" });
  request.resume();
  const answer = ANSWERS.get(`${request.method} ${request.url}`);
  if (answer === undefined) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(answer);
}

beforeEach(async () => {
  hits = [];
  server = createServer(record);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** What the SDK itself says about this host and port; a failed test if it accepts them. */
function sdkRefusal(host: unknown, givenPort: unknown): string {
  try {
    httpOrigin("http", host, givenPort, (message) => new Error(message));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the SDK's origin builder accepted a value this test expects it to refuse");
}

/** What `prometheusConnection` threw for `connection`; a failed test if it answered. */
function refusalOf(connection: Record<string, unknown>): Error {
  try {
    prometheusConnection({ connection: connection as never });
  } catch (error) {
    return error as Error;
  }
  throw new Error("prometheusConnection answered where it should have refused");
}

/**
 * The control beside each zero below, one that must match: the URL a concatenating endpoint would build from the same
 * host and port reaches this server and no other.
 */
async function expectConcatenationReachesThisServer(host: string, givenPort: string | number): Promise<void> {
  const concatenated = `http://${host}:${givenPort}/api/v1/status/buildinfo`;
  await fetch(concatenated).then(
    (response) => response.body?.cancel(),
    () => undefined,
  );
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.every((hit) => hit.host === `127.0.0.1:${port}`)).toBe(true);
}

describe("the default endpoint, against a real server", () => {
  test("a valid host and port connect, and a query reaches that server's /api/v1/query", async () => {
    const options = prometheusConnection({ connection: { host: "127.0.0.1", port } });
    const sender = createRequestSender({
      origin: options.origin,
      tls: options.tls,
      headers: connectionHeaders(options.credentials),
      socketEgress: passThroughEgress(),
    });
    try {
      const transport = createHttpTransport({
        send: sender.send,
        endpoint: options.endpoint,
        requestTimeoutMs: 10_000,
        maxResponseBytes: RESPONSE_BYTE_CAP,
      });
      await transport.buildInfo();
      await transport.query("up", { timeoutMs: 10_000, seriesLimit: 500 });
    } finally {
      sender.close();
    }

    // The recorder's own control: it does see a connection that is let through.
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.host === `127.0.0.1:${port}`)).toBe(true);
    expect(hits.at(-1)).toEqual({ method: "POST", url: "/api/v1/query", host: `127.0.0.1:${port}` });
  });

  test.each(Object.keys(SMUGGLED))(
    "refuses a host carrying %s before any request, and does not repeat it",
    async (carrying) => {
      const host = `127.0.0.1:${port}${SMUGGLED[carrying]}`;

      const refusal = refusalOf({ host, port });

      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect(refusal.message).toBe(sdkRefusal(host, port));
      expect(refusal.message).not.toContain(SMUGGLED[carrying]);
      expect(refusal.message).not.toContain(host);
      expect(hits).toEqual([]);
      await expectConcatenationReachesThisServer(host, port);
    },
  );

  test.each(Object.keys(SMUGGLED))(
    "refuses a port carrying %s before any request, and does not repeat it",
    async (carrying) => {
      // Typed as a number, but a connection arrives as JSON from the store, a seed or the API.
      const smuggled = `${port}${SMUGGLED[carrying]}`;

      const refusal = refusalOf({ host: "127.0.0.1", port: smuggled });

      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect(refusal.message).toBe(sdkRefusal("127.0.0.1", smuggled));
      expect(refusal.message).not.toContain(SMUGGLED[carrying]);
      expect(refusal.message).not.toContain(smuggled);
      expect(hits).toEqual([]);
      await expectConcatenationReachesThisServer("127.0.0.1", smuggled);
    },
  );

  test("a connection with no host is refused by name before any request", () => {
    for (const connection of [{ port: 9090 }, { host: "", port: 9090 }]) {
      const refusal = refusalOf(connection);
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect(refusal.message).toBe(PROMETHEUS_NEEDS_A_HOST);
    }
    expect(PROMETHEUS_NEEDS_A_HOST).toBe("A Prometheus connection needs a host");
  });
});

describe("the default endpoint builds the configured origin", () => {
  test("an absent port is the declared default, 9090", () => {
    const options = prometheusConnection({ connection: { host: "prometheus.test" } });

    expect(options.origin).toEqual({ scheme: "http", host: "prometheus.test", port: 9090 });
    expect(options.endpoint.url("/api/v1/query").origin).toBe("http://prometheus.test:9090");
  });

  test.each(["::1", "[::1]"])("the IPv6 literal %p is addressed in brackets", (host) => {
    const options = prometheusConnection({ connection: { host } });

    expect(options.endpoint.url("/api/v1/query").origin).toBe("http://[::1]:9090");
    expect(options.endpoint.url("/api/v1/query", new URLSearchParams([["match[]", "up"]])).href).toBe(
      "http://[::1]:9090/api/v1/query?match%5B%5D=up",
    );
  });
});

describe("the default endpoint takes its scheme from the TLS panel", () => {
  test.each([
    ["require", "https://prometheus.test:9443"],
    ["disable", "http://prometheus.test:9443"],
  ] as const)("ssl.mode %p addresses %p", (mode, origin) => {
    const options = prometheusConnection({ connection: { host: "prometheus.test", port: 9443 }, tls: { mode } });

    expect(options.endpoint.url("/api/v1/query").origin).toBe(origin);
    expect(options.origin.scheme).toBe(mode === "disable" ? "http" : "https");
    expect(options.tls === null).toBe(mode === "disable");
  });
});

describe("the credentials", () => {
  test("the user and the password are read as the connection holds them, an empty one as unset", () => {
    const user = `reader-${randomUUID()}`;
    const secret = randomUUID();

    expect(
      prometheusConnection({ connection: { host: "prometheus.test", user, password: secret } }).credentials,
    ).toEqual({ user, password: secret });
    expect(
      prometheusConnection({ connection: { host: "prometheus.test", user: "", password: "" } }).credentials,
    ).toEqual({});
    expect(prometheusConnection({ connection: { host: "prometheus.test" } }).credentials).toEqual({});
  });

  test.each([
    ["user", "The user name must be text."],
    ["password", "The password or token must be text."],
  ] as const)("a %s that is not text is refused naming the field, never the value", (field, sentence) => {
    const [value] = crypto.getRandomValues(new Uint32Array(1)) as unknown as [number];

    const refusal = refusalOf({ host: "prometheus.test", [field]: value });

    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect(refusal.message).toBe(sentence);
    expect(refusal.message).not.toContain(String(value));
  });

  test("the far end of an SSH tunnel is carried, without brackets, for the sentences that name it", () => {
    const tunnelled = prometheusConnection({
      connection: { host: "127.0.0.1", port: 41_001 },
      tunnelFarEnd: { host: "[fd00::5]", port: 9090 },
    });

    expect(tunnelled.tunnelFarEnd).toBe("fd00::5");
    expect(prometheusConnection({ connection: { host: "prometheus.test" } }).tunnelFarEnd).toBeUndefined();
  });
});
