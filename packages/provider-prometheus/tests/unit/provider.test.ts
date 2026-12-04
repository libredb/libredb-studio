/**
 * The Prometheus record: lifecycle and composition (#1085 sections 3.5, 5.1, 5.2 and 6.1 to 6.3), ported from the
 * legacy provider's tests/unit/db/prometheus/provider.test.ts at 7bb89f0f0.
 *
 * The record holds no wire format, no result shaping and no error table, so what this file tests is the composition:
 * which transport a session gets, what reaches it, what comes back, and which module answers each surface. Everything
 * below the record is the REAL module (the session's sender, the HTTP API reader, the result shaper, the error table
 * and the query slots) and only the network is fake: the record is built over a recording transport
 * (tests/helpers/transport.ts) that answers from the payloads captured from a live Prometheus 3.13.3, read through the
 * one fixture reader (tests/helpers/fixtures.ts), with the edge cases built inline and said so where they are. The
 * record is reached as Studio's host reaches it, served through the SDK's `serve` (tests/helpers/served.ts), and every
 * call's deadline is written on that helper's standing clock, so a deadline names whole seconds a test set.
 *
 * The TLS tests inject no transport, because the transport a TLS panel gets, and the material it is built with, are
 * decided in the open and nowhere else: they open the record against local HTTPS listeners presenting certificates
 * made at run time (tests/helpers/listeners.ts). Two globals are replaced only inside the one test that reads each,
 * and restored in `finally`: `AbortSignal.timeout`, for the deadline each read is armed with, and `performance.now`,
 * the clock a query's execution time is read from; `Date.now` is replaced in the one test of the default clock. No
 * `mock.module()`: it is process-wide in bun.
 */
// oxlint-disable no-await-in-loop -- each call runs after the one before, on purpose: the requests are pinned in order.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  CallRefusalError,
  type DatabaseObject,
  type DialectRequestFunction,
  dialectRequestArguments,
  type KindCount,
  type ObjectDetail,
  type ObjectDetailBatch,
  type ObjectSourceDocument,
} from "@libredb/provider-sdk/calls";
import { QUERY_CONCURRENCY_LIMIT } from "../../src/concurrency";
import { prometheusConnection } from "../../src/connection-options";
import { formatDuration } from "../../src/format";
import { promqlSelectQuery } from "../../src/generators";
import { createHttpTransport, RESPONSE_BYTE_CAP } from "../../src/http-transport";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
} from "../../src/kinds";
import {
  PROMETHEUS_SCHEMA_NAME,
  readHealth,
  readOverview,
  readStorageStats,
  readTableStats,
  TSDB_TOP_METRICS,
} from "../../src/monitoring";
import { INVENTORY_WINDOW_MS, METRIC_LIST_CAP, PrometheusObjects } from "../../src/objects";
import { metricSelector } from "../../src/promql";
import { PROMETHEUS_PROVIDER_SENTENCES, prometheusProviderImpl } from "../../src/provider";
import { DEFAULT_QUERY_LIMIT, MATRIX_SAMPLE_BUDGET, RESULT_BYTE_BUDGET, shapeQueryResult } from "../../src/results";
import { createRequestSender, type InboundResponse } from "../../src/send";
import { type PrometheusTransport, PrometheusTransportError } from "../../src/transport";
import { loopbackEgress, passThroughEgress } from "../helpers/egress";
import { capture, captureBody, captureVm } from "../helpers/fixtures";
import { closeAll, httpsListener, makeCertificates, type TransportCertificates } from "../helpers/listeners";
import {
  CLOCK,
  callContext,
  DEFAULT_QUERY_TIMEOUT_MS,
  EDITOR,
  type Opening,
  openContext,
  outcomeOf,
  refusalOf,
  served,
  servedProvider,
} from "../helpers/served";
import { type Answer, type Asked, type RecordingTransport, recordingTransport } from "../helpers/transport";

// ============================================================================
// The fake network, answering from what a live server answered
// ============================================================================

/** A capture handed back as the transport hands an answer on: the server's own bytes, its status and content type. */
const replay = (name: string): InboundResponse => {
  const answer = capture(name);
  return { status: answer.status, contentType: answer.headers["content-type"] ?? null, body: answer.text };
};

/** An answer built inline, for an edge no capture holds; each use says which edge. */
const json = (body: string, status = 200): InboundResponse => ({ status, contentType: "application/json", body });

/** The capture that answers each endpoint the record's own calls reach, by path. */
const CAPTURED: Readonly<Record<string, string>> = {
  "/api/v1/status/buildinfo": "buildinfo",
  "/api/v1/status/runtimeinfo": "runtimeinfo",
  "/api/v1/status/flags": "flags",
  // Every TSDB read is answered with the capture taken at `limit=10000`, whose lists are complete: it holds whatever
  // a smaller `limit` would, and each check below compares the record with the monitoring module over the same answer.
  "/api/v1/status/tsdb": "tsdb-status-10000",
  // `query=up`: one series per scraped target.
  "/api/v1/query": "query-vector",
  "/-/healthy": "health-healthy",
  "/-/ready": "health-ready",
};

const captured: Answer = ({ request }) => {
  const name = CAPTURED[request.pathname];
  if (name === undefined) throw new Error(`no captured answer for ${request.method} ${request.pathname}`);
  return replay(name);
};

let net: RecordingTransport;
let respond: Answer = captured;

const sent = () => net.sent;
const queries = () => net.sent.filter((request) => request.pathname === "/api/v1/query");

/** A query request the test answers later; one whose signal aborts fails as the transport fails it. */
interface Held {
  readonly asked: Asked;
  release(): void;
}

let held: Held[] = [];

/** Holds every query until the test releases it; every other endpoint answers as captured. */
const holdQueries: Answer = (asked) => {
  if (asked.request.pathname !== "/api/v1/query") return captured(asked);
  return new Promise<InboundResponse>((resolve) => {
    held.push({ asked, release: () => resolve(replay("query-vector")) });
  });
};

const heldQueryText = (slot: Held): string | null | undefined => slot.asked.request.form?.get("query");

beforeEach(() => {
  respond = captured;
  held = [];
  net = recordingTransport((asked) => respond(asked));
});

// ============================================================================
// Helpers
// ============================================================================

/** One turn of the event loop, after every promise already queued has run. */
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs turns until `ready()` holds, and fails naming what never happened. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (ready()) return;
    await turn();
  }
  throw new Error(`never happened: ${what}`);
}

/** Gives anything that could still happen the turns to happen in, before an absence is asserted. */
async function settle(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) await turn();
}

const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/**
 * The `timeout` parameter as the server reads it, in milliseconds: `parseDuration` in `web/api/v1/api.go` (v3.13.3)
 * takes a bare number as seconds first, then a duration such as `1234ms`, `1.234s` or `1s234ms`.
 */
function durationMs(value: string | null | undefined): number {
  const written = value ?? "";
  if (/^\d+(?:\.\d+)?$/.test(written)) return Math.round(Number(written) * 1000);
  const parts = [...written.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  if (parts.length === 0 || parts.map((part) => part[0]).join("") !== written) {
    throw new Error(`not a timeout the server reads: ${String(value)}`);
  }
  return Math.round(parts.reduce((total, [, amount, unit]) => total + Number(amount) * UNIT_MS[unit], 0));
}

/** One connection over this test's recording transport, not yet opened. */
const provider = (opening: Opening = {}) => servedProvider(opening, net.factory);

/** A connection past its open, with the open's request cleared from the record. */
async function connectedProvider(opening: Opening = {}) {
  const connected = provider(opening);
  await connected.connect();
  net.sent.length = 0;
  return connected;
}

/** The HTTP API reader over a sender of its own on the same fake network, for the delegation checks. */
function directTransport(): PrometheusTransport {
  const connection = prometheusConnection({ connection: { host: "prometheus.test", port: 9090 } });
  const sender = createRequestSender(
    { origin: connection.origin, tls: null, headers: {}, socketEgress: passThroughEgress() },
    recordingTransport((asked) => respond(asked)).factory,
  );
  return createHttpTransport({
    send: sender.send,
    endpoint: connection.endpoint,
    requestTimeoutMs: DEFAULT_QUERY_TIMEOUT_MS,
    maxResponseBytes: RESPONSE_BYTE_CAP,
  });
}

const SHAPE = { seriesLimit: DEFAULT_QUERY_LIMIT, sampleBudget: MATRIX_SAMPLE_BUDGET, byteBudget: RESULT_BYTE_BUDGET };
const DIRECT_QUERY = { timeoutMs: DEFAULT_QUERY_TIMEOUT_MS, seriesLimit: DEFAULT_QUERY_LIMIT };

/** The Authorization header the session's transport was built with, if any. */
const authorizationOf = (headers: Readonly<Record<string, string>>): string | undefined =>
  Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];

// ============================================================================
// The open
// ============================================================================

describe("connect", () => {
  test("the open addresses the connection's own host and port, and 9090 where it names none", async () => {
    await provider().connect();
    // The control: the port is the connection's own, not a constant the record writes.
    await provider({ connection: { port: 9091 } }).connect();
    await servedProvider({ connection: { host: "prometheus.test" } }, net.factory).connect();

    expect(net.built.map((options) => options.origin)).toEqual([
      { scheme: "http", host: "prometheus.test", port: 9090 },
      { scheme: "http", host: "prometheus.test", port: 9091 },
      { scheme: "http", host: "prometheus.test", port: 9090 },
    ]);
    expect(sent().map((request) => request.pathname)).toEqual([
      "/api/v1/status/buildinfo",
      "/api/v1/status/buildinfo",
      "/api/v1/status/buildinfo",
    ]);
  });

  test("the scheme follows the TLS panel: no panel and disable are http, require is https", async () => {
    for (const tls of [undefined, { mode: "disable" as const }, { mode: "require" as const }]) {
      await provider(tls === undefined ? {} : { tls }).connect();
    }

    expect(net.built.map((options) => [options.origin.scheme, options.tls === null])).toEqual([
      ["http", true],
      ["http", true],
      ["https", false],
    ]);
  });

  test("hands the connection's user and password to the transport as its Basic credential", async () => {
    const user = "reader";
    const password = crypto.randomUUID();
    await provider({ connection: { user, password } }).connect();
    expect(authorizationOf(net.built[0].headers)).toBe(
      `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
    );

    // The control: a connection with neither sends no credential at all.
    await provider().connect();
    expect(authorizationOf(net.built[1].headers)).toBeUndefined();
  });

  const LINE_FEED_CREDENTIALS: [string, { readonly user?: string }][] = [
    ["the password of a Basic credential", { user: "reader" }],
    ["a bearer token", {}],
  ];

  test.each(LINE_FEED_CREDENTIALS)(
    "a line feed in %s is refused before any request, and neither the error nor the log carries it (#1085 S3)",
    async (_where, credential) => {
      const marker = crypto.randomUUID();
      const password = `${marker}\n`;
      const logged: string[] = [];
      const errorSpy = spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
        logged.push(parts.map(String).join(" "));
      });
      try {
        const failure = (await outcomeOf(provider({ connection: { ...credential, password } }).connect())).error;

        expect(failure).toBeInstanceOf(DatabaseConfigError);
        // Refused before any transport existed, so nothing could be sent.
        expect(net.built).toEqual([]);
        expect(sent()).toEqual([]);
        const basic = Buffer.from(`${credential.user ?? ""}:${password}`).toString("base64");
        for (const surface of [(failure as Error).message, ...logged]) {
          expect(surface).not.toContain(marker);
          expect(surface).not.toContain(basic);
        }
        // The package writes no log of its own: the host logs a failed open, from the refusal's words alone.
        expect(logged).toEqual([]);
      } finally {
        errorSpy.mockRestore();
      }
    },
  );

  test("an unreachable server at the open is a ConnectionError, and the transport it built is closed", async () => {
    respond = ({ fail }) => {
      throw fail("network", "connect ECONNREFUSED 127.0.0.1:9090");
    };
    const connection = provider();

    await expect(connection.connect()).rejects.toBeInstanceOf(ConnectionError);
    expect(connection.isConnected()).toBe(false);
    expect(net.closed()).toBe(1);
  });

  test("a 401 with no envelope in front of the API is an AuthenticationError", async () => {
    // What the basic-auth `prometheus-auth` service answered a request with no credential (M5): a plain-text 401, and
    // no envelope.
    respond = () => replay("auth-no-credentials");

    await expect(provider().connect()).rejects.toBeInstanceOf(AuthenticationError);
  });

  test("a connection with no host is refused at the open, before any transport is built", async () => {
    const failure = (await outcomeOf(provider({ connection: { host: "" } }).connect())).error;

    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe("A Prometheus connection needs a host");
    expect(net.built).toEqual([]);
  });
});

// ============================================================================
// The open over TLS, with no transport injected (#1085 S8)
// ============================================================================

describe("connect over TLS, through the request function a real connection gets (#1085 S8)", () => {
  let certificates: TransportCertificates;

  beforeAll(() => {
    certificates = makeCertificates();
  });

  afterAll(async () => {
    await closeAll();
  });

  /** A listener answering every request with the captured build info, the one read the open makes. */
  function buildInfoHandler(_request: unknown, response: import("node:http").ServerResponse): void {
    const buildinfo = capture("buildinfo");
    response.writeHead(buildinfo.status, buildinfo.headers);
    response.end(buildinfo.text);
  }

  /** The record as Studio's host builds it, with no seam: the SDK's own transport, from the connection and its panel. */
  const providerFor = (port: number, tls: Opening["tls"]) =>
    servedProvider(
      {
        connection: { host: "127.0.0.1", port },
        ...(tls === undefined ? {} : { tls }),
        socketEgress: loopbackEgress(),
      },
      undefined,
    );

  test("verify-full with no CA refuses the test CA's server as a ConnectionError naming the code, and sends it nothing", async () => {
    const listener = await httpsListener(certificates.local, buildInfoHandler);
    const refused = providerFor(listener.port, { mode: "verify-full" });

    const failure = (await outcomeOf(refused.connect())).error;

    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toContain("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect(listener.seen).toEqual([]);
    expect(refused.isConnected()).toBe(false);
    // The control, sent after the refusal: the same server, checked against the CA that signed it, is connected to.
    const trusted = providerFor(listener.port, { mode: "verify-full", caCert: certificates.ca });
    await trusted.connect();
    expect(trusted.isConnected()).toBe(true);
    expect(listener.seen.map((hit) => hit.url)).toEqual(["/api/v1/status/buildinfo"]);
    await trusted.disconnect();
  });

  test("verify-ca refuses a CA that did not sign the server, and connects with the one that did", async () => {
    const listener = await httpsListener(certificates.local, buildInfoHandler);

    const failure = (
      await outcomeOf(providerFor(listener.port, { mode: "verify-ca", caCert: certificates.rogueCa }).connect())
    ).error;

    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as Error).message).toContain("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect(listener.seen).toEqual([]);
    // The control: the CA that did sign it is trusted.
    const trusted = providerFor(listener.port, { mode: "verify-ca", caCert: certificates.ca });
    await trusted.connect();
    expect(listener.seen.map((hit) => hit.url)).toEqual(["/api/v1/status/buildinfo"]);
    await trusted.disconnect();
  });

  test("require encrypts without verifying, so it connects to the same server with no CA", async () => {
    const listener = await httpsListener(certificates.local, buildInfoHandler);
    const connection = providerFor(listener.port, { mode: "require" });

    await connection.connect();

    expect(connection.isConnected()).toBe(true);
    expect(listener.seen.map((hit) => hit.url)).toEqual(["/api/v1/status/buildinfo"]);
    await connection.disconnect();
  });

  test("the panel's client certificate and key reach a server that asks for one", async () => {
    const listener = await httpsListener({ ...certificates.local, clientCa: certificates.clientCa }, buildInfoHandler);

    // Without them the server ends the handshake; how the runtime reports that varies, so only the refusal is asserted.
    const refused = (
      await outcomeOf(providerFor(listener.port, { mode: "verify-full", caCert: certificates.ca }).connect())
    ).error;
    expect(refused).toBeInstanceOf(ConnectionError);
    expect(listener.seen).toEqual([]);

    const presenting = providerFor(listener.port, {
      mode: "verify-full",
      caCert: certificates.ca,
      clientCert: certificates.client.cert,
      clientKey: certificates.client.key,
    });
    await presenting.connect();

    expect(listener.seen.map((hit) => ({ url: hit.url, authorized: hit.authorized }))).toEqual([
      { url: "/api/v1/status/buildinfo", authorized: true },
    ]);
    await presenting.disconnect();
  });
});

// ============================================================================
// The bounds the record hands the transport (#1085 S5)
// ============================================================================

describe("the bounds the record hands the transport (#1085 S5)", () => {
  /** Built inline: a one-name metric listing, what the object read below is answered with. */
  const oneMetricListing: Answer = (asked) =>
    asked.request.pathname === "/api/v1/label/__name__/values"
      ? json('{"status":"success","data":["up"]}')
      : captured(asked);

  test("every request carries the response byte cap: connect, a query, a monitoring read and an object read", async () => {
    respond = oneMetricListing;
    const connection = provider();

    await connection.connect();
    await connection.query("up");
    await connection.getTableStats();
    await connection.listObjects([], "metric");

    expect(sent().map((request) => [request.pathname, request.maxBytes])).toEqual([
      ["/api/v1/status/buildinfo", RESPONSE_BYTE_CAP],
      ["/api/v1/query", RESPONSE_BYTE_CAP],
      ["/api/v1/status/tsdb", RESPONSE_BYTE_CAP],
      ["/api/v1/label/__name__/values", RESPONSE_BYTE_CAP],
    ]);
  });

  test("every read that is not a query has the call's time, in whole seconds, as its deadline", async () => {
    // Each deadline is recorded as it is armed and handed back as a signal that never fires, so nothing here waits on
    // a clock. Replaced for this test alone.
    const armed: { readonly ms: number; readonly signal: AbortSignal }[] = [];
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const { signal } = new AbortController();
      armed.push({ ms, signal });
      return signal;
    });
    /** The deadline armed for exactly this request's signal. */
    const deadlineOf = (request: { readonly signal: AbortSignal }): number | undefined =>
      armed.find((deadline) => deadline.signal === request.signal)?.ms;
    try {
      respond = oneMetricListing;
      // Not a whole number of seconds, so a deadline that is not floored is told apart.
      const connection = provider({ queryTimeout: 4321 });

      await connection.connect();
      await connection.getTableStats();
      await connection.listObjects([], "metric");

      expect(sent().map((request) => [request.pathname, deadlineOf(request)])).toEqual([
        ["/api/v1/status/buildinfo", 4000],
        ["/api/v1/status/tsdb", 4000],
        ["/api/v1/label/__name__/values", 4000],
      ]);
    } finally {
      timeout.mockRestore();
    }
  });

  test("the object surface's existence read is bounded as a query is, by the call's time in whole seconds and the series cap", async () => {
    // Built inline: a metric listing one name past the cap, so a name outside it is asked about with a count over the
    // hour the listing covers (#1085 4.3, 4.4).
    const listing = JSON.stringify({
      status: "success",
      data: Array.from({ length: METRIC_LIST_CAP + 1 }, (_, index) => `studio_listed_${index}`),
    });
    respond = (asked) => {
      if (asked.request.pathname === "/api/v1/label/__name__/values") return json(listing);
      // The metadata read that follows: the captured answer for a name with none.
      if (asked.request.pathname === "/api/v1/metadata") return replay("metadata-unknown");
      return captured(asked);
    };
    const connection = await connectedProvider({ queryTimeout: 4321 });

    await connection.readObjectSource(["studio_unlisted"], "metric");

    const [existence, ...others] = queries();
    expect(others).toEqual([]);
    expect(existence.form?.get("query")).toBe(`count(last_over_time(${metricSelector("studio_unlisted")}[1h]))`);
    expect(durationMs(existence.form?.get("timeout"))).toBe(4000);
    expect(existence.form?.get("limit")).toBe(String(DEFAULT_QUERY_LIMIT + 1));
  });

  test("a call with under a second left sends nothing: the open, a query, a tree read, a panel and health answer their timeout", async () => {
    const connection = await connectedProvider();
    const { record } = connection;
    const opened = await record.open(openContext());
    net.sent.length = 0;
    const built = net.built.length;
    const short = () => callContext(999, passThroughEgress());

    for (const call of [
      (): Promise<unknown> =>
        record.console.execute(opened.handle, { statement: "up", page: { unlimited: true } }, short()),
      () => record.objects!.tree!(opened.handle, { action: "list", container: [], kind: "metric" }, short()),
      () => record.monitoring!.panel!(opened.handle, { panel: "tables" }, short()),
      () => record.health(opened.handle, short()),
      () => record.open(openContext({ queryTimeout: 999 })),
    ]) {
      const failure = (await outcomeOf(call())).error;
      expect(refusalOf(failure)).toEqual({
        kind: "timeout",
        message:
          "The request was not sent: Prometheus takes a request's time-out in whole seconds, and the call had less than a second left. Allow it more time.",
      });
    }
    // The open was refused before any transport was built, and nothing was sent.
    expect(net.built.length).toBe(built);
    expect(sent()).toEqual([]);

    // The control: a whole second is a deadline, and the same query is sent with it.
    await record.console.execute(
      opened.handle,
      { statement: "up", page: { unlimited: true } },
      callContext(1000, passThroughEgress()),
    );
    expect(queries().map((request) => request.form?.get("timeout"))).toEqual(["1"]);
  });
});

// ============================================================================
// The console's execute
// ============================================================================

describe("query", () => {
  test("the editor text reaches the server unchanged, asking for one series more than the cap", async () => {
    const connection = await connectedProvider();
    const statement =
      '# requests by code\nsum by (code) (rate(prometheus_http_requests_total{handler=~"/api/.+"}[5m])) + 0 # & % = +';

    await connection.query(statement);

    expect(queries()).toHaveLength(1);
    expect(queries()[0].method).toBe("POST");
    expect(queries()[0].form?.get("query")).toBe(statement);
    // The shaper shows at most DEFAULT_QUERY_LIMIT series; the query asks for one more, so a cut is always seen.
    expect(queries()[0].form?.get("limit")).toBe(String(DEFAULT_QUERY_LIMIT + 1));
  });

  test("the call's time, in whole seconds, is the query's own timeout", async () => {
    const connection = await connectedProvider({ queryTimeout: 2345 });
    await connection.query("up");
    expect(durationMs(queries()[0].form?.get("timeout"))).toBe(2000);

    // The control: with none configured it is the call's own default, not a number chosen here.
    const byDefault = await connectedProvider();
    await byDefault.query("up");
    expect(durationMs(queries()[0].form?.get("timeout"))).toBe(DEFAULT_QUERY_TIMEOUT_MS);
  });

  test("a text holding only comments and whitespace is refused before any request (#1085 5.1)", async () => {
    const connection = await connectedProvider();

    for (const statement of ["", "   \n\t", "# only a comment", "# one\n  # two\n\n"]) {
      await expect(connection.query(statement)).rejects.toBeInstanceOf(QueryError);
    }
    // The refusal names the server, not the product: a wire-compatible relative answers here too.
    await expect(connection.query("# only a comment")).rejects.toThrow(
      "The PromQL text holds no expression once its # comments and whitespace are removed, so nothing was sent to the server.",
    );
    expect(sent()).toEqual([]);

    // The controls: an expression under the same comments is sent, and so is a string literal whose text holds a `#`.
    await connection.query("# one\n  # two\nup");
    await connection.query('"#"');
    expect(queries().map((request) => request.form?.get("query"))).toEqual(["# one\n  # two\nup", '"#"']);
  });

  test("a comment runs to a line break only, so text after a U+2028 inside it is still the comment", async () => {
    // The lexer ends a comment at \r or \n alone (`lexLineComment`, `isEndOfLine`), so a line separator does not end
    // it. Built from its code, because a typed escape lands as the character.
    const lineSeparator = String.fromCharCode(0x2028);
    const EMPTY_EXPRESSION = "The PromQL text holds no expression once its # comments and whitespace are removed";
    const connection = await connectedProvider();

    await expect(connection.query(`# a comment${lineSeparator}up`)).rejects.toThrow(EMPTY_EXPRESSION);
    // Many #s before a line separator: the text a regular expression cut would scan once per #.
    await expect(connection.query(`${"#".repeat(20_000)}${lineSeparator}`)).rejects.toThrow(EMPTY_EXPRESSION);
    expect(sent()).toEqual([]);

    // The control: after a real line break the expression is sent.
    await connection.query(`# a comment${lineSeparator}\nup`);
    expect(queries().map((request) => request.form?.get("query"))).toEqual([`# a comment${lineSeparator}\nup`]);
  });

  test("bound values are refused by the host before the record is called, because the manifest honours none", async () => {
    const connection = await connectedProvider();
    const opened = await connection.record.open(openContext());
    net.sent.length = 0;

    const refusal = (
      await outcomeOf(
        connection.record.console.execute(
          opened.handle,
          { statement: "up", params: ["x"], page: { unlimited: true } },
          callContext(DEFAULT_QUERY_TIMEOUT_MS, passThroughEgress()),
        ),
      )
    ).error;

    expect(refusal).toBeInstanceOf(CallRefusalError);
    expect(sent()).toEqual([]);
    // The control: the same statement without bound values is sent.
    await connection.record.console.execute(
      opened.handle,
      { statement: "up", page: { unlimited: true } },
      callContext(DEFAULT_QUERY_TIMEOUT_MS, passThroughEgress()),
    );
    expect(queries()).toHaveLength(1);
  });

  test("the text Generate Query writes reaches the server as one request, byte for byte (#1085 6.4)", async () => {
    const connection = await connectedProvider();
    const columns = [
      { name: "code", type: "label" },
      { name: "handler", type: "label" },
    ];
    // Generate Query's text as Studio's host writes it: the package's request function, called with the path, the
    // columns and the scope (`dialectRequestArguments`).
    const write: DialectRequestFunction = promqlSelectQuery;
    const generated = write(...dialectRequestArguments(["prometheus_http_requests_total"], columns));
    if (generated === null) throw new Error("Generate Query wrote no request for the metric.");

    await connection.query(generated);

    expect(queries()).toHaveLength(1);
    expect(queries()[0].form?.get("query")).toBe(generated);
  });

  test("an answer is the result shaper's own rows and fields, timed, with no warnings and no bound when the engine sent none", async () => {
    const connection = await connectedProvider();

    const result = await connection.query("up");
    const expected = shapeQueryResult(await directTransport().query("up", DIRECT_QUERY), SHAPE);

    expect(result.rows).toEqual(expected.rows);
    expect(result.fields).toEqual(expected.fields);
    expect(result.rowCount).toBe(expected.rows.length);
    // Non-vacuous: the captured `up` answer holds at least the self-scrape series.
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.executionTime).toBeGreaterThanOrEqual(0);
    expect(expected.warnings).toEqual([]);
    expect(expected.wasLimited).toBe(false);
    expect("warnings" in result).toBe(false);
    expect(result.boundApplied).toBe(false);
  });

  test("the engine's warnings and infos arrive as the result's warnings", async () => {
    // The two captured notice answers, each asked with the statement beside it.
    const notices = [
      ["query-warning-notice", "quantile(2, up)"],
      ["query-info-notice", "rate(go_goroutines[1m])"],
    ] as const;

    for (const [name, statement] of notices) {
      respond = (asked) => (asked.request.pathname === "/api/v1/query" ? replay(name) : captured(asked));
      const connection = await connectedProvider();

      const result = await connection.query(statement);
      const expected = shapeQueryResult(await directTransport().query(statement, DIRECT_QUERY), SHAPE);

      expect(result.warnings).toEqual(expected.warnings);
      // Non-vacuous: each capture carries a notice in the engine's own words.
      expect(expected.warnings.length).toBeGreaterThan(0);
    }
  });

  test("a result cut at the series cap says so as a bound the record applied (#1085 5.4), beside the shaper's warning", async () => {
    // Built inline: one series more than the cap, which no captured payload holds.
    const overCap = JSON.stringify({
      status: "success",
      data: {
        resultType: "vector",
        result: Array.from({ length: DEFAULT_QUERY_LIMIT + 1 }, (_, index) => ({
          metric: { __name__: "series_cap_probe", index: String(index) },
          value: [1758585600, "1"],
        })),
      },
    });
    respond = (asked) => (asked.request.pathname === "/api/v1/query" ? json(overCap) : captured(asked));
    const connection = await connectedProvider();

    const result = await connection.query("series_cap_probe");

    expect(result.rows.length).toBeLessThanOrEqual(DEFAULT_QUERY_LIMIT);
    expect(result.boundApplied).toBe(true);
    expect(result.warnings?.length ?? 0).toBeGreaterThan(0);
  });

  test("a matrix whose grid passes the cell budget is cut to the series that fit, and says so as a bound the record applied (#1085 5.4)", async () => {
    // Built inline, since no capture comes near the budget. Every series but the last holds one sample at one shared
    // instant; the last brings enough instants of its own that the grid passes the budget only once it is added.
    const instant = 1758585600;
    const ownInstants = Math.floor(MATRIX_SAMPLE_BUDGET / DEFAULT_QUERY_LIMIT);
    const overBudget = JSON.stringify({
      status: "success",
      data: {
        resultType: "matrix",
        result: Array.from({ length: DEFAULT_QUERY_LIMIT }, (_, index) => ({
          metric: { __name__: "budget_probe", index: String(index) },
          values:
            index < DEFAULT_QUERY_LIMIT - 1
              ? [[instant, "1"]]
              : Array.from({ length: ownInstants }, (_, step) => [instant + 1 + step, "1"]),
        })),
      },
    });
    respond = (asked) => (asked.request.pathname === "/api/v1/query" ? json(overBudget) : captured(asked));
    const connection = await connectedProvider();

    const result = await connection.query("budget_probe[1h]");
    const expected = shapeQueryResult(await directTransport().query("budget_probe[1h]", DIRECT_QUERY), SHAPE);

    expect(result.rows).toEqual(expected.rows);
    expect(result.fields).toEqual(expected.fields);
    expect(result.warnings).toEqual(expected.warnings);
    expect(result.boundApplied).toBe(true);
    // Non-vacuous: at these bounds the shaper cuts this answer, and its notice names the budget.
    const budgetNotice = `held to ${MATRIX_SAMPLE_BUDGET.toLocaleString("en-US")} cells`;
    expect(expected.wasLimited).toBe(true);
    expect(expected.warnings.some((warning) => warning.message.includes(budgetNotice))).toBe(true);
  });

  test("a vector whose rows pass the byte budget is cut to the series that fit, and says so as a bound the record applied (#1085 5.4)", async () => {
    // Built inline, since no capture comes near the budget: every series carries two long label names no other series
    // carries, and a vector row holds a field for every label name of the series kept, so the rows grow with the
    // square of the series kept, and the byte budget is the one bound that cuts.
    const padding = "x".repeat(100);
    const overBudget = JSON.stringify({
      status: "success",
      data: {
        resultType: "vector",
        result: Array.from({ length: DEFAULT_QUERY_LIMIT }, (_, index) => ({
          metric: { __name__: "byte_probe", [`a${index}_${padding}`]: "1", [`b${index}_${padding}`]: "1" },
          value: [1758585600, "1"],
        })),
      },
    });
    respond = (asked) => (asked.request.pathname === "/api/v1/query" ? json(overBudget) : captured(asked));
    const connection = await connectedProvider();

    const result = await connection.query("byte_probe");
    const expected = shapeQueryResult(await directTransport().query("byte_probe", DIRECT_QUERY), SHAPE);

    expect(result.rows).toEqual(expected.rows);
    expect(result.fields).toEqual(expected.fields);
    expect(result.warnings).toEqual(expected.warnings);
    expect(result.boundApplied).toBe(true);
    const byteNotice = `held to ${RESULT_BYTE_BUDGET.toLocaleString("en-US")} bytes`;
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows.length).toBeLessThan(DEFAULT_QUERY_LIMIT);
    expect(result.warnings?.some((warning) => warning.message.includes(byteNotice))).toBe(true);
  });

  test("an engine error arrives as the class its errorType names", async () => {
    // The captured parse error: status 400 and `errorType` `bad_data`, asked with `sum(`.
    respond = (asked) => (asked.request.pathname === "/api/v1/query" ? replay("error-bad-data") : captured(asked));
    const connection = await connectedProvider();

    await expect(connection.query("sum(")).rejects.toBeInstanceOf(QueryError);
  });

  test("the host's stop of a query's call ends it as a cancellation, and frees its slot", async () => {
    respond = holdQueries;
    const connection = await connectedProvider();
    const record = connection.record;
    const opened = await record.open(openContext());
    net.sent.length = 0;
    const stop = new AbortController();
    const ctx = { ...callContext(DEFAULT_QUERY_TIMEOUT_MS, passThroughEgress()), signal: stop.signal };

    const running = outcomeOf(
      record.console.execute(opened.handle, { statement: "up", page: { unlimited: true } }, ctx),
    );
    await until(() => held.length === 1, "the query reaching the server");
    stop.abort(new Error("the host went away"));

    const failure = (await running).error;
    expect(refusalOf(failure).kind).toBe("cancelled");
    expect(held[0].asked.request.signal.aborted).toBe(true);
    // The control: the same session runs the next query, so the slot was freed.
    respond = captured;
    await record.console.execute(
      opened.handle,
      { statement: "up", page: { unlimited: true } },
      callContext(DEFAULT_QUERY_TIMEOUT_MS, passThroughEgress()),
    );
    expect(queries()).toHaveLength(2);
  });
});

// ============================================================================
// The query slots (#1085 S6) and cancellation (M1)
// ============================================================================

describe("the query slots and cancellation", () => {
  /** The existence read of a metric outside a capped listing: a count over the listing's own hour (#1085 4.4). */
  const EXISTENCE = `count(last_over_time(${metricSelector("studio_unlisted")}[1h]))`;

  test("a query past the limit waits for a slot, and a monitoring read does not queue behind queries", async () => {
    respond = holdQueries;
    const connection = await connectedProvider();
    const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
      outcomeOf(connection.query(`vector(${index})`)),
    );
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");

    const overflow = outcomeOf(connection.query("vector(99)"));
    await settle();
    expect(queries().map((request) => request.form?.get("query"))).not.toContain("vector(99)");

    // A monitoring read is not a query and takes no slot: it completes while every slot is held.
    expect((await connection.getTableStats()).length).toBeGreaterThan(0);

    // The control: freeing one slot is exactly what lets the waiting query reach the server.
    held[0].release();
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT + 1, "the waiting query reaching the server");
    expect(heldQueryText(held[QUERY_CONCURRENCY_LIMIT])).toBe("vector(99)");

    for (const slot of held) slot.release();
    for (const outcome of await Promise.all([...running, overflow])) expect(outcome.error).toBeUndefined();
  });

  test("a query that waited for a slot reports the time of its own exchange, not of its wait (#1085 S6)", async () => {
    // `performance.now` is the clock the execution time is read from, and nothing else on this path reads it, so a
    // stubbed one makes both the wait and the exchange exact.
    let clock = 1_000;
    const now = spyOn(performance, "now").mockImplementation(() => clock);
    try {
      respond = holdQueries;
      const connection = await connectedProvider();
      const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
        outcomeOf(connection.query(`vector(${index})`)),
      );
      await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");
      const waiting = outcomeOf(connection.query("vector(99)"));
      await settle();

      // Thirty seconds pass while it waits, then a slot comes free.
      clock += 30_000;
      held[0].release();
      await until(() => held.length === QUERY_CONCURRENCY_LIMIT + 1, "the waiting query reaching the server");
      // Its own exchange takes seven milliseconds.
      clock += 7;
      held[QUERY_CONCURRENCY_LIMIT].release();

      expect((await waiting).value?.executionTime).toBe(7);
      // The control: the query that held its slot through the wait reports all of it.
      expect((await running[0]).value?.executionTime).toBe(30_000);

      for (const slot of held) slot.release();
      for (const outcome of await Promise.all(running)) expect(outcome.error).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  test("the object surface's existence read waits for a slot too, because it is a PromQL evaluation (#1085 S6)", async () => {
    // Built inline: a metric listing one name past the cap, which no capture is long enough for.
    const listing = JSON.stringify({
      status: "success",
      data: Array.from({ length: METRIC_LIST_CAP + 1 }, (_, index) => `studio_listed_${index}`),
    });
    respond = (asked) => {
      if (asked.request.pathname === "/api/v1/label/__name__/values") return json(listing);
      if (asked.request.pathname === "/api/v1/metadata") return replay("metadata-unknown");
      return holdQueries(asked);
    };
    const connection = await connectedProvider();
    const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
      outcomeOf(connection.query(`vector(${index})`)),
    );
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");

    const source = outcomeOf(connection.readObjectSource(["studio_unlisted"], "metric"));
    await until(
      () => sent().some((request) => request.pathname === "/api/v1/label/__name__/values"),
      "the metric listing read",
    );
    await settle();
    expect(queries().map((request) => request.form?.get("query"))).not.toContain(EXISTENCE);

    // The control: freeing one slot is exactly what lets the existence read reach the server.
    held[0].release();
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT + 1, "the existence read reaching the server");
    expect(heldQueryText(held[QUERY_CONCURRENCY_LIMIT])).toBe(EXISTENCE);

    for (const slot of held) slot.release();
    for (const outcome of await Promise.all(running)) expect(outcome.error).toBeUndefined();
    expect((await source).error).toBeUndefined();
  });

  test("disconnect ends an existence read still waiting for a slot, and it is never sent", async () => {
    const listing = JSON.stringify({
      status: "success",
      data: Array.from({ length: METRIC_LIST_CAP + 1 }, (_, index) => `studio_listed_${index}`),
    });
    respond = (asked) =>
      asked.request.pathname === "/api/v1/label/__name__/values" ? json(listing) : holdQueries(asked);
    const connection = await connectedProvider();
    const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
      outcomeOf(connection.query(`vector(${index})`)),
    );
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");
    const source = outcomeOf(connection.readObjectSource(["studio_unlisted"], "metric"));
    await until(
      () => sent().some((request) => request.pathname === "/api/v1/label/__name__/values"),
      "the metric listing read",
    );
    await settle();

    await connection.disconnect();

    expect((await source).error).toBeInstanceOf(QueryCancelledError);
    for (const outcome of await Promise.all(running)) expect(outcome.error).toBeInstanceOf(QueryCancelledError);
    await settle();
    expect(queries().map((request) => request.form?.get("query"))).not.toContain(EXISTENCE);
    expect(queries()).toHaveLength(QUERY_CONCURRENCY_LIMIT);
  });

  test("a query cancelled while it waits for a slot never reaches the server, and ends as a cancellation (#1085 S6)", async () => {
    respond = holdQueries;
    const connection = await connectedProvider();
    const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
      outcomeOf(connection.query(`vector(${index})`, `running-${index}`)),
    );
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");
    const waiting = outcomeOf(connection.query("vector(99)", "waiting"));
    await settle();

    expect(await connection.cancelQuery("waiting")).toBe(true);
    expect((await waiting).error).toBeInstanceOf(QueryCancelledError);

    for (const slot of held) slot.release();
    for (const outcome of await Promise.all(running)) expect(outcome.error).toBeUndefined();
    await settle();
    expect(queries().map((request) => request.form?.get("query"))).not.toContain("vector(99)");
    expect(queries()).toHaveLength(QUERY_CONCURRENCY_LIMIT);
    // And the name went with the query: nothing is left to cancel under it.
    expect(await connection.cancelQuery("waiting")).toBe(false);
  });

  test("cancelQuery aborts that query's request, and the query ends as a cancellation", async () => {
    respond = holdQueries;
    const connection = await connectedProvider();
    const running = outcomeOf(connection.query("vector(1)", "to-cancel"));
    await until(() => held.length === 1, "the query reaching the server");

    expect(await connection.cancelQuery("to-cancel")).toBe(true);

    expect((await running).error).toBeInstanceOf(QueryCancelledError);
    expect(held[0].asked.request.signal.aborted).toBe(true);
  });

  test("cancelQuery answers false, and sends nothing, for a name no running query carries", async () => {
    const connection = await connectedProvider();

    expect(await connection.cancelQuery("never-started")).toBe(false);
    expect(sent()).toEqual([]);

    // The control: the same name is cancellable while a query carries it.
    respond = holdQueries;
    const running = outcomeOf(connection.query("vector(1)", "never-started"));
    await until(() => held.length === 1, "the query reaching the server");
    expect(await connection.cancelQuery("never-started")).toBe(true);
    expect((await running).error).toBeInstanceOf(QueryCancelledError);
  });

  test("disconnect ends every query as a cancellation, running or waiting, named or not", async () => {
    respond = holdQueries;
    // The implementation itself, so the cancel below can be asked of the session the close let go of.
    const impl = prometheusProviderImpl({ createTransport: net.factory, now: CLOCK.now });
    const session = (await impl.open(openContext())).handle;
    const execute = (statement: string, runId?: string) =>
      outcomeOf(
        impl.console.execute(
          session,
          { statement, page: { unlimited: true }, ...(runId === undefined ? {} : { runId }) },
          callContext(DEFAULT_QUERY_TIMEOUT_MS, passThroughEgress()),
        ),
      );
    const running = Array.from({ length: QUERY_CONCURRENCY_LIMIT }, (_, index) =>
      execute(`vector(${index})`, index === 0 ? "named" : undefined),
    );
    await until(() => held.length === QUERY_CONCURRENCY_LIMIT, "every slot taken");
    const waiting = execute("vector(99)", "queued");
    await settle();

    await impl.close(session, callContext());
    // Asked before the queries have settled, so the answer is the close's own: each query also drops its name when it
    // ends, and asked after that, this line would hold without it.
    expect((await impl.console.cancel?.(session, { runId: "named" }, callContext()))?.cancelled).toBe(false);

    for (const outcome of await Promise.all([...running, waiting])) {
      expect(refusalOf(outcome.error).kind).toBe("cancelled");
    }
    expect(held.every((slot) => slot.asked.request.signal.aborted)).toBe(true);
    expect(queries().map((request) => request.form?.get("query"))).not.toContain("vector(99)");
    // The session's transport is closed with it.
    expect(net.closed()).toBe(1);
  });
});

// ============================================================================
// The monitoring surfaces (#1085 6.2)
// ============================================================================

describe("the monitoring surfaces", () => {
  test("each is the monitoring module's own answer, over the same transport", async () => {
    const connection = await connectedProvider();
    const direct = directTransport();

    expect(await connection.getHealth()).toEqual(await readHealth(direct));
    expect(await connection.getOverview()).toEqual(await readOverview(direct, formatDuration));
    expect(await connection.getTableStats()).toEqual(await readTableStats(direct));
    expect(await connection.getStorageStats()).toEqual(await readStorageStats(direct));
    // Non-vacuous: the captured TSDB status names the metrics with the most series.
    expect((await connection.getTableStats()).length).toBeGreaterThan(0);
  });

  test("a schema filter naming any schema answers no metrics and reads nothing, because no metric is in one", async () => {
    const connection = await connectedProvider();

    expect(await connection.getTableStats({ schema: "public" })).toEqual([]);
    expect(sent()).toEqual([]);

    // The controls: the schema Prometheus reports its metrics under, and no filter at all, both read.
    expect((await connection.getTableStats({ schema: PROMETHEUS_SCHEMA_NAME })).length).toBeGreaterThan(0);
    expect((await connection.getTableStats()).length).toBeGreaterThan(0);
  });

  test("the panels Prometheus publishes nothing for are not offered, and a request for one reads nothing", async () => {
    const connection = await connectedProvider();

    for (const panel of ["performance", "slowQueries", "activeSessions", "indexes"] as const) {
      const failure = (await outcomeOf(connection.panel({ panel } as never))).error;
      expect(failure).toBeInstanceOf(CallRefusalError);
    }
    // The record answers one that skipped the host's check as the host does.
    const impl = prometheusProviderImpl({ createTransport: net.factory, now: CLOCK.now });
    const session = (await impl.open(openContext())).handle;
    net.sent.length = 0;
    const direct = (await outcomeOf(impl.monitoring!.panel!(session, { panel: "indexes" }, callContext()))).error;
    expect(direct).toBeInstanceOf(CallRefusalError);
    expect((direct as CallRefusalError).refusals).toEqual([{ rule: "request-panel-not-offered", pointer: "/panel" }]);
    expect(sent()).toEqual([]);

    // The control: the same connection reads a panel that is offered.
    await connection.getTableStats();
    expect(sent().map((request) => request.pathname)).toContain("/api/v1/status/tsdb");
  });

  test("a failed monitoring read arrives as this repository's error class", async () => {
    const connection = await connectedProvider();
    respond = ({ fail }) => {
      throw fail("network", "connect ECONNREFUSED 127.0.0.1:9090");
    };

    await expect(connection.getTableStats()).rejects.toBeInstanceOf(ConnectionError);
  });

  test("the overview's uptime is written as Studio's panels write a duration", async () => {
    for (const [ms, written] of [
      [999, "999ms"],
      [1500, "1.50s"],
      [90_000, "1.50m"],
      [5_400_000, "1.50h"],
    ] as const) {
      expect(formatDuration(ms)).toBe(written);
    }
    const connection = await connectedProvider();
    const runtime = captureBody<{ data: { startTime: string; serverTime: string } }>("runtimeinfo").data;
    const upForMs = Date.parse(runtime.serverTime) - Date.parse(runtime.startTime);
    expect((await connection.getOverview()).uptime).toBe(formatDuration(upForMs));
  });
});

// ============================================================================
// The object surface (#1085 section 4), which PrometheusObjects owns
// ============================================================================

describe("the object surface", () => {
  const COUNTS: Record<string, KindCount> = { metric: { count: 3 } };
  const OBJECTS: DatabaseObject[] = [{ path: ["up"], name: "up", kind: "metric" }];
  const DETAIL: ObjectDetail = { path: ["up"], columns: [], indexes: [], foreignKeys: [] };
  const BATCH: ObjectDetailBatch = { details: [DETAIL] };
  const SOURCE: ObjectSourceDocument = {
    path: ["up"],
    kind: "metric",
    parts: [{ id: "metadata", label: "Metadata", text: "{}", language: "json", form: "complete", origin: "rendered" }],
  };

  type SurfaceMethod =
    | "listContainers"
    | "countObjects"
    | "listObjects"
    | "describeObject"
    | "describeObjects"
    | "readObjectSource";

  /** The record answers what `PrometheusObjects` answered, for exactly the arguments the request names. */
  async function expectDelegated<K extends SurfaceMethod>(
    method: K,
    call: (connection: Awaited<ReturnType<typeof connectedProvider>>) => Promise<unknown>,
    args: unknown[],
    answer: Awaited<ReturnType<PrometheusObjects[K]>>,
  ): Promise<void> {
    const spy = spyOn(PrometheusObjects.prototype, method).mockResolvedValue(answer as never);
    try {
      const connection = await connectedProvider();
      expect(await call(connection)).toEqual(answer);
      expect(spy.mock.calls).toEqual([args as never]);
    } finally {
      spy.mockRestore();
    }
  }

  test("listContainers", () => expectDelegated("listContainers", (c) => c.listContainers(), [undefined], []));
  test("countObjects", () => expectDelegated("countObjects", (c) => c.countObjects([]), [[]], COUNTS));
  test("listObjects", () =>
    expectDelegated("listObjects", (c) => c.listObjects([], "metric"), [[], "metric"], OBJECTS));
  test("describeObject", () =>
    expectDelegated("describeObject", (c) => c.describeObject(["up"], "metric"), [["up"], "metric"], DETAIL));
  test("describeObjects", () =>
    expectDelegated("describeObjects", (c) => c.describeObjects([], "metric", 10), [[], "metric", 10], BATCH));
  test("readObjectSource", () =>
    expectDelegated("readObjectSource", (c) => c.readObjectSource(["up"], "metric"), [["up"], "metric"], SOURCE));

  test("a transport failure under the object surface arrives as this repository's error class", async () => {
    const spy = spyOn(PrometheusObjects.prototype, "countObjects").mockRejectedValue(
      new PrometheusTransportError("unavailable", "the server is not ready"),
    );
    try {
      const connection = await connectedProvider();
      await expect(connection.countObjects([])).rejects.toBeInstanceOf(ConnectionError);
    } finally {
      spy.mockRestore();
    }
  });

  test("with no clock injected, the inventory window is read against the real one", async () => {
    // Built inline: a one-name listing, since what this test reads is the window asked for.
    respond = (asked) =>
      asked.request.pathname === "/api/v1/label/__name__/values"
        ? json('{"status":"success","data":["up"]}')
        : captured(asked);
    const at = Date.now();
    // `Date.now` is read at call time, so replacing it here is what the default clock sees; the helper's contexts are
    // written on it too, so every deadline stays a minute from the clock the record reads.
    const clock = spyOn(Date, "now").mockReturnValue(at);
    try {
      const connection = servedProvider(
        {},
        net.factory,
        served(prometheusProviderImpl({ createTransport: net.factory }) as never),
      );
      await connection.connect();
      const listings = () => sent().filter((request) => request.pathname === "/api/v1/label/__name__/values");
      await connection.listObjects([], "metric");
      expect(listings()[0].search.get("start")).toBe(String((at - INVENTORY_WINDOW_MS) / 1000));
      expect(listings()[0].search.get("end")).toBe(String(at / 1000));

      // The control: the window moves with the clock, so the values above are about which clock was read.
      clock.mockReturnValue(at + 3_600_000);
      await connection.listObjects([], "metric");
      expect(listings()[1].search.get("end")).toBe(String((at + 3_600_000) / 1000));
    } finally {
      clock.mockRestore();
    }
  });
});

// ============================================================================
// The declarations (#1085 6.3)
// ============================================================================

describe("the declarations", () => {
  test("the Tables caption is true of the list getTableStats answers, on Prometheus and on VictoriaMetrics", async () => {
    // Prometheus cuts its ranked list at limit and VictoriaMetrics at topN, and each lists fewer where the head holds
    // fewer metrics, so "at most" is the count that holds on both. The caption itself is the manifest's
    // (monitoring.test "the Tables caption is the manifest's, naming TSDB_TOP_METRICS").
    const listedFrom = async (answer: InboundResponse) => {
      respond = (asked) => (asked.request.pathname === "/api/v1/status/tsdb" ? answer : captured(asked));
      return (await connectedProvider()).getTableStats();
    };
    const vm = captureVm("tsdb-status-50-topn");
    const onPrometheus = await listedFrom(replay("tsdb-status-10000"));
    const onVictoriaMetrics = await listedFrom({
      status: vm.status,
      contentType: vm.headers["content-type"] ?? null,
      body: vm.text,
    });

    for (const [engine, listed] of [
      ["prometheus", onPrometheus],
      ["victoriametrics", onVictoriaMetrics],
    ] as const) {
      const counts = listed.map((row) => row.rowCount).filter((count): count is number => count !== undefined);

      expect(listed.length, engine).toBeGreaterThan(0);
      expect(listed.length, engine).toBeLessThanOrEqual(TSDB_TOP_METRICS);
      expect(counts.length, engine).toBe(listed.length);
      // The most series first.
      expect(counts, engine).toEqual(counts.toSorted((a, b) => b - a));
    }

    // The Prometheus capture at limit=10000 lists every metric in the head, so there the list is at its bound and no
    // metric left out of it has more series than one listed.
    const everyMetric = captureBody<{ data: { seriesCountByMetricName: { name: string; value: number }[] } }>(
      "tsdb-status-10000",
    ).data.seriesCountByMetricName;
    const names = new Set(onPrometheus.map((row) => row.tableName));
    const fewestListed = Math.min(
      ...onPrometheus.map((row) => row.rowCount).filter((count): count is number => count !== undefined),
    );

    expect(onPrometheus.length).toBe(TSDB_TOP_METRICS);
    expect(everyMetric.length).toBeGreaterThan(TSDB_TOP_METRICS);
    expect(everyMetric.filter((entry) => !names.has(entry.name)).every((entry) => entry.value <= fewestListed)).toBe(
      true,
    );
  });
});

describe("the agent's refusals the record holds on its own", () => {
  test("an agent read on a session not opened to be sent statements is refused by the record before anything is sent", async () => {
    const impl = prometheusProviderImpl({ createTransport: net.factory, now: CLOCK.now });
    for (const policy of [EDITOR, { ...EDITOR, readOnly: true, sendsStatements: false }]) {
      const session = (await impl.open(openContext({ policy }))).handle;
      net.sent.length = 0;
      const failure = (
        await outcomeOf(
          impl.console.execute(
            session,
            { statement: "up", page: { unlimited: true }, readOnly: { budget: { maxRows: 3, maxBytes: 100_000 } } },
            callContext(),
          ),
        )
      ).error;
      expect(refusalOf(failure)).toEqual({
        kind: "refused-before-send",
        outcome: "not-sent",
        message: PROMETHEUS_PROVIDER_SENTENCES.profileRequired,
      });
      expect(sent()).toEqual([]);
    }
  });
});
