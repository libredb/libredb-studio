/**
 * The record on the `influxdb` engine (InfluxDB spec 5.1, 5.5, 5.6, 5.8, 6.2, 7; E2, E6, E7, E11, E13, E16): the
 * legacy InfluxQL provider's titles, driven through the served record (`served.ts`) over the real route-table client
 * and a recording transport the implementation is built over, so every request the record would put on the wire is
 * seen and answered from a capture or from an answer built here in the shape the captures show. `mock.module()` is
 * not used, and no case waits on a timer: a held request raises a signal when it reaches the transport.
 *
 * Built rather than captured: the `/health` 401 that leaves the generation unknown, the body over the cap, the 10,001-row
 * body, the `messages` notice, the empty key listings of measurements other than `home`, and the `/query` cut, which
 * no pinned line produced (R39): it is `preview-home` with `cut` set, named `synthetic` below.
 *
 * Where Studio's host now holds a rule the legacy provider held (a bound parameter, a container path, an undeclared
 * kind, a panel not offered), the served record answers the host's refusal and sends nothing, and the record's own
 * rule is held by calling the implementation directly. The call's deadline replaces the connection's query timeout,
 * and the record's requests take it in whole seconds (`time.ts`), so a deadline case waits a second or more.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { CallContext, OpenContext, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { TextTransport, TextTransportOptions } from "@libredb/provider-sdk/net";
import type { InfluxTransportFactory } from "../../src/client";
import {
  INFLUX_LIMITER_OPTIONS,
  INFLUX_LIST_CAP,
  INFLUX_RESPONSE_CAP_BYTES,
  INFLUX_ROW_CUT,
} from "../../src/connection-options";
import { INFLUX_ERROR_SENTENCES } from "../../src/errors";
import {
  AuthenticationError,
  ConnectionError,
  DatabaseConfigError,
  InfluxFailure,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  TimeoutError,
} from "../../src/kinds";
import { DuplicateRunError } from "../../src/limiter";
import { callerBoundTruncationReason } from "../../src/object-paths";
import { evaluateInfluxql, INFLUXQL_MAX_TEXT_BYTES, INFLUXQL_POLICY_SENTENCES } from "../../src/policy";
import { influxdbProviderImpl, type InfluxSessionHandle } from "../../src/provider";
import { toInfluxHealth } from "../../src/monitoring";
import { RUN_DATABASE_SENTENCES } from "../../src/run-database";
import { passThroughEgress } from "../helpers/egress";
import { type InfluxCapture, type InfluxFixtureVersion, loadInfluxCapture } from "../helpers/fixtures";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  CLOCK,
  callContext,
  implOver,
  type Opening,
  openContext,
  refusalOf,
  type ServedProvider,
  served,
  servedProvider,
} from "../helpers/served";
import { type RecordedInfluxRequest, recordingInfluxTransport, type ScriptedAnswer } from "../helpers/transport";

/** A stand-in made at run time: a credential in a test is never a literal. */
const secret = crypto.randomUUID();

const admin = "admin";
const CONNECTION = { host: "127.0.0.1", port: 8086, user: admin, password: secret } as const;

const S = INFLUX_ERROR_SENTENCES as unknown as Record<string, string & ((...parts: string[]) => string)>;

const capture = (version: InfluxFixtureVersion, name: string): InfluxCapture => loadInfluxCapture(version, name);

/** An answer built here in the shape the captures show, for what no capture holds. */
function built(status: number, body: string, contentType: string | null = "application/json"): InfluxCapture {
  return {
    version: "1.13.1",
    name: "built",
    image: "built",
    capturedAt: "built",
    request: { method: "POST", path: "/query", query: {}, auth: "none" },
    status,
    contentType,
    body,
  };
}

/** A one-series `/query` document. */
function series(name: string, columns: readonly string[], values: readonly (readonly unknown[])[]): string {
  return `${JSON.stringify({ results: [{ statement_id: 0, series: [{ name, columns, values }] }] })}\n`;
}

const listing = (...names: string[]): InfluxCapture =>
  built(
    200,
    series(
      "databases",
      ["name"],
      names.map((name) => [name]),
    ),
  );

const EMPTY_RESULT = built(200, '{"results":[{"statement_id":0}]}\n');

/** What `/ping`, `/health` and `SHOW DATABASES` answer on each line, and on a server that names no version. */
const CONNECT: Readonly<Record<"v1" | "v2" | "v3" | "unknown", readonly InfluxCapture[]>> = {
  v1: [capture("1.13.1", "ping-anon"), capture("1.13.1", "health-anon"), capture("1.13.1", "show-databases-admin")],
  v2: [capture("2.9.1", "ping-anon"), capture("2.9.1", "health-anon"), capture("2.9.1", "show-databases-admin")],
  v3: [capture("3.12.0-core", "ping-auth"), capture("3.12.0-core", "show-databases-admin")],
  // A 1.x server with `[http] ping-auth-enabled` answers /health 401: no version is read.
  unknown: [
    capture("1.13.1", "ping-anon"),
    built(401, '{"error":"unable to parse authentication credentials"}\n'),
    capture("3.12.0-core", "show-databases-admin"),
  ],
};

/** A transport wrapped around the recording one: the options it was built with hand it the failure factory. */
type Wrap = (transport: TextTransport, options: TextTransportOptions) => TextTransport;

interface Harness {
  readonly provider: ServedProvider;
  readonly requests: RecordedInfluxRequest[];
  /** How many transports were closed. */
  readonly closed: () => number;
  /** How many transports were built. */
  readonly builtTransports: () => number;
}

/** The implementation over a recording transport whose builds and closes are counted. */
function wired(script: readonly ScriptedAnswer[], wrap: Wrap = (transport) => transport) {
  const wire = recordingInfluxTransport(script);
  let closed = 0;
  let builds = 0;
  const factory: InfluxTransportFactory = (options) => {
    builds += 1;
    const inner = wrap(wire.factory(options), options);
    return {
      request: (request) => inner.request(request),
      close() {
        closed += 1;
        inner.close();
      },
    };
  };
  return { factory, requests: wire.requests, closed: () => closed, builds: () => builds };
}

/** One connection of `opening` to a served record of its own over a recording transport. */
function harness(script: readonly ScriptedAnswer[], opening: Opening = {}, wrap?: Wrap): Harness {
  const wire = wired(script, wrap);
  const record = served(implOver(wire.factory));
  return {
    provider: servedProvider({ ...opening, connection: { ...CONNECTION, ...opening.connection } }, record),
    requests: wire.requests,
    closed: wire.closed,
    builtTransports: wire.builds,
  };
}

const providers: ServedProvider[] = [];

/** A provider connected on one line, with `rest` answering whatever follows the connect sequence. */
async function connected(
  line: keyof typeof CONNECT,
  rest: readonly ScriptedAnswer[] = [],
  opening: Opening = {},
  wrap?: Wrap,
): Promise<Harness> {
  const made = harness([...CONNECT[line], ...rest], opening, wrap);
  await made.provider.connect();
  providers.push(made.provider);
  return made;
}

afterEach(async () => {
  // oxlint-disable-next-line no-await-in-loop -- each provider closes its own client, one after another.
  for (const provider of providers.splice(0)) await provider.disconnect();
});

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

/** Resolves on the next turn of the event loop, after every settled promise has run its callbacks. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

const path = (request: RecordedInfluxRequest): string => new URL(request.url).pathname;

/** The chunked form fields a SELECT carries; a SHOW or an EXPLAIN carries none (R53). */
const QUERY_FORM = { chunked: "true", chunk_size: "1000" };

/** A held request's signal: resolves once `count` requests are held. */
interface Holding {
  readonly held: () => number;
  readonly reached: (count: number) => Promise<void>;
}

/**
 * A transport that answers the first `answered` requests from the recording one and then holds every request until
 * its signal aborts, failing as the SDK's transport fails an aborted request; `reached` resolves once a request is
 * held, which is the signal a test waits on.
 */
function hangingAfter(answered: number): Wrap & Holding {
  let seen = 0;
  const waiters: { readonly count: number; readonly done: () => void }[] = [];
  const held = () => Math.max(seen - answered, 0);
  const wrap: Wrap = (transport, options) => ({
    request(request) {
      seen += 1;
      if (seen <= answered) return transport.request(request);
      for (const waiter of waiters.filter((candidate) => held() >= candidate.count)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.done();
      }
      return new Promise((_, reject) => {
        const fail = () => {
          const reason: unknown = request.signal.reason;
          reject(
            reason instanceof DOMException && reason.name === "TimeoutError"
              ? options.failures.failure("timeout", "The request did not finish within its time limit")
              : options.failures.failure("aborted", "The request was cancelled"),
          );
        };
        if (request.signal.aborted) fail();
        else request.signal.addEventListener("abort", fail, { once: true });
      });
    },
    close: () => transport.close(),
  });
  return Object.assign(wrap, {
    held,
    reached: (count: number) =>
      held() >= count ? Promise.resolve() : new Promise<void>((done) => waiters.push({ count, done })),
  });
}

/** A hostile catalog answer (R43): `count` series of one row each, every one with its own one column. */
function oneColumnSeries(name: string, count: number): InfluxCapture {
  const entries = Array.from({ length: count }, (_, index) => ({ name, columns: [`c${index}`], values: [["x"]] }));
  return built(200, `${JSON.stringify({ results: [{ statement_id: 0, series: entries }] })}\n`);
}

/**
 * A transport that answers the first `answered` requests at once and every later one after `delayMs`, unless its
 * signal aborts first, failing then as the SDK's transport fails a request its deadline stopped; `seen` counts every
 * request.
 */
function slowAfter(answered: number, delayMs: number): Wrap & { readonly seen: () => number } {
  let seen = 0;
  const wrap: Wrap = (transport, options) => ({
    request(request) {
      seen += 1;
      if (seen <= answered) return transport.request(request);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(transport.request(request)), delayMs);
        request.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(options.failures.failure("timeout", "The request did not finish within its time limit"));
          },
          { once: true },
        );
      });
    },
    close: () => transport.close(),
  });
  return Object.assign(wrap, { seen: () => seen });
}

describe("connect (spec 6.2)", () => {
  test("1.x: /ping 204, then /health for the version, then SHOW DATABASES with no db, under the Basic header", async () => {
    const { requests } = await connected("v1");
    expect(requests.map((request) => `${request.method} ${path(request)}`)).toEqual([
      "GET /ping",
      "GET /health",
      "POST /query",
    ]);
    expect(requests[2].form).toEqual({ q: "SHOW DATABASES" });
    expect(requests[2].headers).toEqual({
      authorization: `Basic ${Buffer.from(`admin:${secret}`).toString("base64")}`,
    });
    expect(new URL(requests[2].url).search).toBe("");
  });

  test("3.x: a JSON /ping body decides alone, so /health is not read", async () => {
    const { requests } = await connected("v3", [], { connection: { user: "" } });
    expect(requests.map((request) => path(request))).toEqual(["/ping", "/query"]);
    expect(requests[0].headers).toEqual({ authorization: `Token ${secret}` });
  });

  test("the cached listing: _internal is listed on 1.x and hidden on 3.x and an unknown generation", async () => {
    for (const [line, expected] of [
      ["v1", ["home", "edge", "_internal", "bench"]],
      ["v2", ["_monitoring", "_tasks", "bench", "edge", "home"]],
      ["v3", ["home", "edge", "bench"]],
      ["unknown", ["home", "edge", "bench"]],
    ] as const) {
      const answer = line === "v1" ? CONNECT.v1[2] : line === "v2" ? CONNECT.v2[2] : CONNECT.v3[1];
      // oxlint-disable-next-line no-await-in-loop -- each line connects its own provider in turn.
      const { provider } = await connected(line, [answer], { connection: { database: "home" } });
      // oxlint-disable-next-line no-await-in-loop -- one line's reads are taken in order.
      const containers = await provider.listContainers();
      expect(containers.map((container) => container.name)).toEqual([...expected]);
      expect(containers.filter((container) => container.isSessionDefault).map((container) => container.name)).toEqual([
        "home",
      ]);
    }
  });

  test("a /ping 401 is the line's 401 sentence, and the client is closed", async () => {
    const made = harness([capture("3.12.0-core", "ping-anon")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toBe(S.token3Refused);
    expect(made.closed()).toBe(1);
    expect(made.provider.isConnected()).toBe(false);
  });

  test("a /ping 404 is the not-InfluxDB sentence", async () => {
    const made = harness([built(404, "404 page not found\n", "text/plain")]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.message).toBe(S.noPing("127.0.0.1:8086"));
    expect(made.closed()).toBe(1);
  });

  for (const count of [5000, 20_000]) {
    test(`R43: a SHOW DATABASES answer of ${count} one-column series fails the connect promptly, unread`, async () => {
      const made = harness([
        capture("1.13.1", "ping-anon"),
        capture("1.13.1", "health-anon"),
        oneColumnSeries("databases", count),
      ]);
      const error = await rejection(made.provider.connect());
      expect(error.message).toBe(S.notReadable);
      expect(made.closed()).toBe(1);
    });
  }

  test("R43: 20,000 listed databases are listed as the first 2,000, and the overview reads only those, as a floor", async () => {
    const many = listing(...Array.from({ length: 20_000 }, (_, index) => `d${index}`));
    const made = harness([
      capture("1.13.1", "ping-anon"),
      capture("1.13.1", "health-anon"),
      many,
      many,
      ...Array.from({ length: INFLUX_LIST_CAP }, () => EMPTY_RESULT),
    ]);
    await made.provider.connect();
    providers.push(made.provider);
    const containers = await made.provider.listContainers();
    expect(containers).toHaveLength(INFLUX_LIST_CAP);
    expect(containers.at(-1)?.name).toBe("d1999");
    const overview = await made.provider.getOverview();
    expect(overview.tableCount).toBe(0);
    expect(overview.tableCountSampledFrom).toBeDefined();
    expect(made.requests).toHaveLength(4 + INFLUX_LIST_CAP);
    expect(made.requests.at(-1)?.form?.db).toBe("d1999");
  });

  test("a refused SHOW DATABASES fails the connect with the grants sentence", async () => {
    const made = harness([
      capture("1.13.1", "ping-anon"),
      capture("1.13.1", "health-anon"),
      capture("1.13.1", "reader-forbidden"),
    ]);
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toBe(S.userMayNotListDatabases);
    expect(made.closed()).toBe(1);
  });

  test("a connection refused by its options sends nothing and builds no client", async () => {
    const openings: readonly Opening[] = [
      { connection: { host: "influx.example.com" } },
      // A read-only seed with no secret: the seed stage of R23.
      {
        connection: { password: "", user: "" },
        seedId: "seed-influx",
        policy: { ...AGENT_METADATA, refuseWrites: true },
      },
      { connection: { host: "" } },
    ];
    for (const opening of openings) {
      const made = harness([], opening);
      // oxlint-disable-next-line no-await-in-loop -- each configuration is refused on its own provider in turn.
      const error = await rejection(made.provider.connect());
      expect(error).toBeInstanceOf(DatabaseConfigError);
      expect(made.requests).toHaveLength(0);
      expect(made.builtTransports()).toBe(0);
      expect(made.closed()).toBe(0);
    }
  });

  test("a password over plaintext to a remote host is refused before any client is built", async () => {
    const made = harness([], { connection: { host: "influx.example.com" } });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(
      refusalOf(
        await rejection(
          served(implOver(wired([]).factory)).open(
            openContext({
              connection: { ...CONNECTION, host: "influx.example.com" },
            }),
          ),
        ),
      ).kind,
    ).toBe("config");
    expect(made.builtTransports()).toBe(0);
  });

  test("each open builds its own client, and a close closes that client alone", async () => {
    const wire = wired([...CONNECT.v1, ...CONNECT.v1, capture("1.13.1", "ping-anon")]);
    const record = served(implOver(wire.factory));
    const first = servedProvider({ connection: CONNECTION }, record);
    const second = servedProvider({ connection: CONNECTION }, record);
    await first.connect();
    await second.connect();
    expect(wire.builds()).toBe(2);
    await first.disconnect();
    expect(wire.closed()).toBe(1);
    expect(await second.getHealth()).toEqual(toInfluxHealth());
    await second.disconnect();
    expect(wire.closed()).toBe(2);
  });

  test("disconnect closes the client, and a call after it is refused as not connected", async () => {
    const made = await connected("v1");
    await made.provider.disconnect();
    expect(made.closed()).toBe(1);
    expect(made.provider.isConnected()).toBe(false);
    expect((await rejection(made.provider.query("SHOW DATABASES"))).message).toBe("Provider is not connected");
    await made.provider.disconnect();
    expect(made.closed()).toBe(1);
  });

  test("an open without the call's egress service is refused by name before any transport is built", async () => {
    const made = harness([], { socketEgress: null });
    const error = await rejection(made.provider.connect());
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toContain("socket egress service");
    expect(made.builtTransports()).toBe(0);
  });

  test("every socket of the session dials through the call's egress service", async () => {
    const egress = passThroughEgress();
    const wire = wired([...CONNECT.v1]);
    const factory: InfluxTransportFactory = (options) => {
      // The transport dials through the lookup it is handed: ask it for the origin's host, as a socket would.
      options.lookup?.(options.origin.host);
      return wire.factory(options);
    };
    const provider = servedProvider({ connection: CONNECTION, socketEgress: egress }, served(implOver(factory)));
    await provider.connect();
    providers.push(provider);
    expect(egress.asked).toEqual(["127.0.0.1"]);
  });
});

/** Texts the policy refuses, each with a request it would otherwise have made (E2, E3, E9, R31 is below). */
const REFUSED: readonly string[] = [
  "",
  "   -- only a comment",
  'from(bucket: "home") |> range(start: -1h)',
  "SELECT 'unterminated FROM m",
  "SELECT * FROM m WHERE a = $a",
  "SELECT 1; DROP DATABASE x",
  "SELECT * FROM m -- c\r; DROP DATABASE x",
  "SELECT x FROM m WHERE x > 1 AND /* a/ ' */ x > 0; DROP DATABASE d -- '",
  'SELECT * FROM "home"."autogen"./\'/; DROP DATABASE d --\'',
  "DROP DATABASE x",
  "select temp into other..x from home",
  `SELECT * FROM m WHERE a = 'x${String.fromCharCode(0)}'`,
  "SELECT * FROM m WHERE a = 'é' ; DROP DATABASE x",
];

describe("the query pipeline (spec 5.1)", () => {
  test("one named database is sent as db in a form POST with no URL query, and the answer is a grid", async () => {
    const preview = capture("1.13.1", "preview-home");
    const { provider, requests } = await connected("v1", [preview]);
    const text = preview.request.form?.q as string;
    const result = await provider.query(text);
    const sent = requests[3];
    expect(sent.method).toBe("POST");
    expect(new URL(sent.url).search).toBe("");
    expect(sent.form).toEqual({ db: "home", q: text, ...QUERY_FORM });
    expect(result.fields).toEqual(["time", "co", "hum", "room", "temp"]);
    expect(result.rows).toEqual([{ time: "2026-10-04T01:50:40Z", co: 26, hum: 36.4, room: "Kitchen", temp: 22.2 }]);
    expect(result.rowCount).toBe(1);
    expect(typeof result.executionTime).toBe("number");
    expect(result.pagination).toBeUndefined();
    expect(result.warnings).toBeUndefined();
  });

  const SHOW_LINES = [
    ["1.13.1", "v1"],
    ["2.9.1", "v2"],
    ["3.12.0-core", "v3"],
  ] as const;
  const MULTI_MEASUREMENT_SHOWS = ["show-tag-keys-all", "show-tag-values-room"] as const;

  /** Answers as the line did: its chunked capture when the request asks for chunks, the unchunked one otherwise. */
  const asTheLineAnswers =
    (version: InfluxFixtureVersion, name: string): ScriptedAnswer =>
    (request) =>
      capture(version, request.form?.chunked === "true" ? `${name}-chunked` : name);

  /**
   * The rows of an unchunked capture: every series of its one result, led by the measurement when there is more than
   * one (3.12.0 holds the `room` tag on `home` alone).
   */
  function rowsOf(answer: InfluxCapture): Record<string, unknown>[] {
    const document = JSON.parse(answer.body) as {
      results: { series: { name: string; columns: string[]; values: unknown[][] }[] }[];
    };
    const { series: entries } = document.results[0];
    const lead = new Set(entries.map((entry) => entry.name)).size > 1;
    return entries.flatMap((entry) =>
      entry.values.map((values) =>
        Object.fromEntries([
          ...(lead ? [["measurement", entry.name]] : []),
          ...entry.columns.map((column, index) => [column, values[index]]),
        ]),
      ),
    );
  }

  test.each(SHOW_LINES)(
    "R53: on %s a SHOW over several measurements is sent unchunked and shows every measurement's rows",
    async (version, line) => {
      for (const name of MULTI_MEASUREMENT_SHOWS) {
        const whole = capture(version, name);
        const text = whole.request.form?.q as string;
        // oxlint-disable-next-line no-await-in-loop -- each statement connects its own provider in turn.
        const { provider, requests } = await connected(line, [asTheLineAnswers(version, name)], {
          connection: { database: "home" },
        });
        // oxlint-disable-next-line no-await-in-loop -- the provider was connected just above.
        const result = await provider.query(text);
        expect(requests.at(-1)?.form).toEqual({ db: "home", q: text });
        expect(result.rows).toEqual(rowsOf(whole));
        expect(result.rows.length).toBeGreaterThan(1);
      }
    },
  );

  test("R53: the chunked answer of 1.x and 2.x is what C5 refuses, so SHOW must not be sent chunked", async () => {
    for (const version of ["1.13.1", "2.9.1"] as const) {
      const chunked = capture(version, "show-tag-keys-all-chunked");
      const documents = chunked.body.trim().split("\n");
      expect(documents.length).toBeGreaterThan(1);
      expect(documents.every((document) => !document.includes('"partial"'))).toBe(true);
    }
  });

  test("R53: an EXPLAIN is sent unchunked and a SELECT keeps the chunked row", async () => {
    const { provider, requests } = await connected("v1", [EMPTY_RESULT, EMPTY_RESULT], {
      connection: { database: "home" },
    });
    await provider.query('EXPLAIN SELECT count(temp) FROM "home"');
    await provider.query('SELECT count(temp) FROM "home"');
    expect(requests.slice(3).map((request) => request.form)).toEqual([
      { db: "home", q: 'EXPLAIN SELECT count(temp) FROM "home"' },
      { db: "home", q: 'SELECT count(temp) FROM "home"', ...QUERY_FORM },
    ]);
  });

  test("bound parameters are refused before any request", async () => {
    const { provider, requests } = await connected("v1");
    // Studio's host refuses a request with params, which the manifest does not honour, before the record is called.
    await rejection(provider.query("SELECT * FROM m", [1]));
    await rejection(provider.query("SHOW DATABASES", []));
    expect(requests).toHaveLength(3);
    // The record's own rule, for a caller that skipped the host's check: the legacy sentence, nothing sent.
    const direct = await directSession("v1");
    const error = await rejection(
      direct.execute({ statement: "SELECT * FROM m", page: { unlimited: true }, params: [1] }),
    );
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(INFLUXQL_POLICY_SENTENCES.boundParameter);
    expect(direct.requests).toHaveLength(3);
  });

  test("a text over 65,536 bytes is refused by its byte length, before lexing", async () => {
    const { provider, requests } = await connected("v1");
    const text = `SELECT * FROM mm WHERE a = '${"é".repeat(32_754)}'`;
    const bytes = new TextEncoder().encode(text).length;
    expect(bytes).toBe(INFLUXQL_MAX_TEXT_BYTES + 1);
    const error = await rejection(provider.query(text));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(INFLUXQL_POLICY_SENTENCES.tooLong(bytes));
    expect(requests).toHaveLength(3);
  });

  test("E2: the recording client sees no request for any refused text", async () => {
    const { provider, requests } = await connected("v1");
    for (const text of REFUSED) {
      const verdict = evaluateInfluxql(text);
      expect(verdict.allowed).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- the texts run one after another on one provider, so the request count is read between them.
      const error = await rejection(provider.query(text));
      expect(error).toBeInstanceOf(QueryError);
      if (!verdict.allowed) expect(error.message).toBe(verdict.message);
    }
    expect(requests).toHaveLength(3);
  });

  test("E7: the refusal corpus gets identical verdicts whatever generation /ping reported", async () => {
    const verdicts: string[][] = [];
    for (const line of ["v1", "v2", "v3", "unknown"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each line connects its own provider in turn.
      const { provider, requests } = await connected(line);
      const before = requests.length;
      const messages: string[] = [];
      // oxlint-disable-next-line no-await-in-loop -- the texts run one after another on one provider.
      for (const text of REFUSED) messages.push((await rejection(provider.query(text))).message);
      expect(requests).toHaveLength(before);
      verdicts.push(messages);
    }
    expect(verdicts[1]).toEqual(verdicts[0]);
    expect(verdicts[2]).toEqual(verdicts[0]);
    expect(verdicts[3]).toEqual(verdicts[0]);
  });

  test("two named databases send no db, and the server decides", async () => {
    const answer = capture("1.13.1", "two-databases-admin");
    const { provider, requests } = await connected("v1", [answer]);
    const result = await provider.query(answer.request.form?.q as string);
    expect(requests[3].form).toEqual({ q: answer.request.form?.q as string, ...QUERY_FORM });
    expect(result.rows).toEqual([{ time: "1970-01-01T00:00:00Z", count: 4 }]);
  });

  test("with no named database: the connection's database, else the only visible one, else a refusal", async () => {
    const field = await connected("v1", [EMPTY_RESULT], { connection: { database: "edge" } });
    await field.provider.query("SELECT count(temp) FROM home");
    expect(field.requests[3].form?.db).toBe("edge");

    // A 1.x admin who sees _internal and home runs against home: InfluxDB's own databases never count (R17).
    const only = harness([CONNECT.v1[0], CONNECT.v1[1], listing("_internal", "home", "_monitoring"), EMPTY_RESULT]);
    await only.provider.connect();
    providers.push(only.provider);
    await only.provider.query("SELECT count(temp) FROM home");
    expect(only.requests[3].form?.db).toBe("home");

    const none = await connected("v1");
    const error = await rejection(none.provider.query("SELECT count(temp) FROM home"));
    expect(error).toEqual(new QueryError(RUN_DATABASE_SENTENCES.chooseDatabase));
    expect(none.requests).toHaveLength(3);
  });

  test("SHOW DATABASES needs no database, so it is sent with none whatever the connection names", async () => {
    const { provider, requests } = await connected("v1", [CONNECT.v1[2], CONNECT.v1[2]], {
      connection: { database: "home" },
    });
    await provider.query("SHOW DATABASES");
    await provider.query("  show /* c */ databases ;");
    expect(requests[3].form).toEqual({ q: "SHOW DATABASES" });
    expect(requests[4].form?.db).toBeUndefined();
  });

  // R44 (2): each answered with no db by 1.13.1 as admin, measured live (E1B-fix.md).
  const SERVER_WIDE_TEXTS = [
    "SHOW USERS",
    'SHOW GRANTS FOR "admin"',
    "show grants for reader",
    "SHOW QUERIES",
    "SHOW STATS",
    "SHOW DIAGNOSTICS",
    "SHOW SHARDS",
    "SHOW SHARD GROUPS",
    "SHOW SUBSCRIPTIONS",
    "SHOW CONTINUOUS QUERIES",
    "  show /* c */ continuous\nqueries",
  ];

  test("R44: every server-wide SHOW form is sent with no db, with or without a connection database", async () => {
    const connections: readonly Readonly<Record<string, string>>[] = [{}, { database: "home" }];
    for (const connection of connections) {
      // oxlint-disable-next-line no-await-in-loop -- each configuration connects its own provider in turn.
      const { provider, requests } = await connected(
        "v1",
        SERVER_WIDE_TEXTS.map(() => EMPTY_RESULT),
        { connection },
      );
      for (const text of SERVER_WIDE_TEXTS) {
        // oxlint-disable-next-line no-await-in-loop -- one run at a time, in order.
        await provider.query(text);
      }
      expect(requests.slice(3).map((request) => request.form)).toEqual(SERVER_WIDE_TEXTS.map((q) => ({ q })));
    }
  });

  test("R44: a SHOW form that merely starts like a server-wide one still needs a database", async () => {
    const { provider, requests } = await connected("v1");
    for (const text of ["SHOW SHARD", "SHOW GRANTS", "SHOW CONTINUOUS", "SHOW TAG KEYS", "SHOW SERIES"]) {
      // oxlint-disable-next-line no-await-in-loop -- one run at a time, in order.
      const error = await rejection(provider.query(text));
      expect(error.message).toBe(RUN_DATABASE_SENTENCES.chooseDatabase);
    }
    expect(requests).toHaveLength(3);
  });

  test("SHOW MEASUREMENTS with no ON needs a database like a SELECT does", async () => {
    const { provider, requests } = await connected("v1");
    expect((await rejection(provider.query("SHOW MEASUREMENTS"))).message).toBe(RUN_DATABASE_SENTENCES.chooseDatabase);
    expect(requests).toHaveLength(3);
  });

  const INTERNAL_TEXTS = ["SELECT * FROM _internal. rp. m", "SELECT * FROM _internal.--c\nrp.m"];

  test("E13, R31: _internal named after a dot is refused on 3.x and an unknown generation with no request", async () => {
    for (const line of ["v3", "unknown"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each generation connects its own provider in turn.
      const { provider, requests } = await connected(line);
      for (const text of INTERNAL_TEXTS) {
        // oxlint-disable-next-line no-await-in-loop -- the texts run one after another on one provider.
        const error = await rejection(provider.query(text));
        expect(error).toEqual(new QueryError(RUN_DATABASE_SENTENCES.internalHidden));
      }
      // oxlint-disable-next-line no-await-in-loop -- each generation connects its own provider in turn.
      const field = await connected(line, [], { connection: { database: "_internal" } });
      // oxlint-disable-next-line no-await-in-loop -- the provider was connected just above.
      expect((await rejection(field.provider.query("SELECT * FROM m"))).message).toBe(
        RUN_DATABASE_SENTENCES.internalHidden,
      );
      expect(requests).toHaveLength(CONNECT[line].length);
      expect(field.requests).toHaveLength(CONNECT[line].length);
    }
  });

  test("R44: on 2.x, which hides _internal, the refusal names no line it is not true of, and nothing is sent", async () => {
    const { provider, requests } = await connected("v2");
    const error = await rejection(provider.query('SHOW MEASUREMENTS ON "_internal" LIMIT 3'));
    expect(error.message).toBe(
      "Studio does not read the _internal database on this server; on InfluxDB 3 it holds the server's token table.",
    );
    expect(requests).toHaveLength(3);
  });

  test("E13: on 1.x the same texts are sent with db=_internal", async () => {
    const { provider, requests } = await connected("v1", [EMPTY_RESULT, EMPTY_RESULT]);
    // oxlint-disable-next-line no-await-in-loop -- the scripted answers are taken in order.
    for (const text of INTERNAL_TEXTS) await provider.query(text);
    expect(requests.slice(3).map((request) => request.form)).toEqual(
      INTERNAL_TEXTS.map((q) => ({ db: "_internal", q, chunked: "true", chunk_size: "1000" })),
    );
  });

  test("a status other than 200 and a statement error in a 200 are worded by the error table", async () => {
    const { provider } = await connected("v1", [
      capture("1.13.1", "parse-error"),
      capture("1.13.1", "db-not-found"),
      capture("3.12.0-core", "two-databases"),
    ]);
    const parse = await rejection(provider.query('SELECT count(temp) FROM "home".."home"'));
    expect(parse).toBeInstanceOf(QueryError);
    expect(parse.message).toBe(
      S.parse("error parsing query: found EOF, expected identifier, string, number, bool at line 1, char 46"),
    );
    const missing = await rejection(provider.query('SELECT count(temp) FROM "nope".."home"'));
    expect(missing.message).toBe(S.databaseNotFound("database not found: nope"));
    const two = await rejection(provider.query('SELECT count(v) FROM "home".."numbers", "edge".."numbers"'));
    expect(two.message).toBe(S.oneDatabasePerStatement);
  });

  test("E5: results for more than one statement are the lexer-disagreement error, never rows", async () => {
    const { provider } = await connected("v3", [capture("3.12.0-core", "differential/two-statements")]);
    const error = await rejection(provider.query("SHOW DATABASES"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.lexerDisagreement);
  });

  test.each(["zero-byte", "mid-line", "line-end"] as const)(
    "E11: a /query answer cut %s is the truncation sentence, never zero rows",
    async (cut) => {
      const preview = capture("3.12.0-core", "preview-home");
      const synthetic: InfluxCapture = {
        ...preview,
        cut,
        bytes: 0,
        synthetic: "preview-home with cut set: no /query truncation reproduces on 3.12.0 (R39, T08)",
      };
      const { provider } = await connected("v3", [synthetic]);
      const error = await rejection(provider.query(preview.request.form?.q as string));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(S.truncated);
    },
  );

  test("E16: an answer over the 16 MiB cap is the cap sentence", async () => {
    const { provider } = await connected("v1", [built(200, "x".repeat(INFLUX_RESPONSE_CAP_BYTES + 1))], {
      connection: { database: "home" },
    });
    const error = await rejection(provider.query("SELECT * FROM m", undefined));
    expect(error.message).toBe(S.tooLarge("16 MiB"));
  });

  test("E16: the row cut is reported on pagination.wasLimited", async () => {
    const values = Array.from({ length: INFLUX_ROW_CUT + 1 }, (_, index) => [index, index]);
    const { provider } = await connected("v1", [built(200, series("m", ["time", "v"], values))], {
      connection: { database: "home" },
    });
    const result = await provider.query("SELECT * FROM m");
    expect(result.rows).toHaveLength(INFLUX_ROW_CUT);
    expect(result.rowCount).toBe(INFLUX_ROW_CUT);
    expect(result.pagination).toEqual({
      limit: INFLUX_ROW_CUT,
      offset: 0,
      hasMore: false,
      totalReturned: INFLUX_ROW_CUT,
      wasLimited: true,
    });
  });

  test("the server's notices are the result's warnings", async () => {
    const body = `${JSON.stringify({
      results: [{ statement_id: 0, messages: [{ level: "warning", text: "deprecated" }] }],
    })}\n`;
    const { provider } = await connected("v1", [built(200, body)], { connection: { database: "home" } });
    const result = await provider.query("SELECT * FROM m");
    expect(result.warnings).toEqual([{ message: "deprecated" }]);
  });

  test("R54: a notice echoing the connection's password is withheld, as the same text in an error is", async () => {
    const body = `${JSON.stringify({
      results: [{ statement_id: 0, messages: [{ level: "warning", text: `echo token Token ${secret}` }] }],
    })}\n`;
    const { provider } = await connected("v1", [built(200, body)], { connection: { database: "home" } });
    const result = await provider.query("SELECT * FROM m");
    expect(result.warnings).toEqual([
      { message: "(the server's text was withheld because it contained the configured credential)" },
    ]);
  });

  test("cancelQuery aborts a running run, which is QueryCancelledError; an unknown id answers false", async () => {
    const hanging = hangingAfter(3);
    const { provider } = await connected("v1", [], { connection: { database: "home" } }, hanging);
    const running = rejection(provider.query("SELECT * FROM m", undefined, "q-cancel-1"));
    await hanging.reached(1);
    expect(await provider.cancelQuery("q-cancel-1")).toBe(true);
    const error = await running;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(error.message).toBe(S.cancelled);
    expect(await provider.cancelQuery("q-cancel-1")).toBe(false);
    expect(await provider.cancelQuery("q-unknown")).toBe(false);
  });

  test("a queryId already running is refused, and nothing more is sent", async () => {
    const hanging = hangingAfter(3);
    const { provider } = await connected("v1", [], { connection: { database: "home" } }, hanging);
    const first = rejection(provider.query("SELECT * FROM m", undefined, "q-dup"));
    await hanging.reached(1);
    expect(hanging.held()).toBe(1);
    expect(await rejection(provider.query("SELECT * FROM m", undefined, "q-dup"))).toBeInstanceOf(DuplicateRunError);
    expect(hanging.held()).toBe(1);
    await provider.cancelQuery("q-dup");
    await first;
  });

  test("E16: the deadline is the call's, in whole seconds, on the transport signal", async () => {
    const { provider } = await connected(
      "v1",
      [],
      { connection: { database: "home" }, queryTimeout: 1_400 },
      hangingAfter(3),
    );
    const error = await rejection(provider.query("SELECT * FROM m"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(S.timeout("1000"));
  });

  test("a request the host's signal stops at the call's deadline is the timeout; a stop before it the cancel", async () => {
    for (const [atDeadline, expected] of [
      [true, S.timeout("5000")],
      [false, S.cancelled],
    ] as const) {
      const hanging = hangingAfter(3);
      // oxlint-disable-next-line no-await-in-loop -- each stop runs on its own session in turn.
      const direct = await directSession("v1", { database: "home" }, hanging);
      const host = new AbortController();
      const ctx: CallContext = { ...callContext(5_000), signal: host.signal };
      const running = rejection(direct.execute({ statement: "SELECT * FROM m", page: { unlimited: true } }, ctx));
      // oxlint-disable-next-line no-await-in-loop -- the stop comes once the request is held.
      await hanging.reached(1);
      // The host's signal aborts with a reason of its own, which the transport reads as a cancel.
      if (atDeadline) CLOCK.advance(5_000);
      host.abort(new Error("the host stopped the call"));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const error = await running;
      expect(error.message).toBe(expected);
      expect(error).toBeInstanceOf(atDeadline ? TimeoutError : QueryCancelledError);
    }
  });

  test("E16: a run whose deadline passes while it waits for a permit fails as a timeout, having sent nothing", async () => {
    // One implementation, so every session takes its permits from the engine's one table.
    const { perEngine, perProvider } = INFLUX_LIMITER_OPTIONS;
    const hanging = hangingAfter(3 * (perEngine / perProvider + 1));
    const wire = wired(Array.from({ length: perEngine / perProvider + 1 }, () => CONNECT.v1).flat(), hanging);
    const record = served(implOver(wire.factory));
    const fillers: ServedProvider[] = [];
    for (let index = 0; index < perEngine / perProvider; index += 1) {
      const filler = servedProvider({ connection: { ...CONNECTION, database: "home" } }, record);
      // oxlint-disable-next-line no-await-in-loop -- each filler connects before the next.
      await filler.connect();
      fillers.push(filler);
    }
    const waiting = servedProvider({ connection: { ...CONNECTION, database: "home" }, queryTimeout: 1_000 }, record);
    await waiting.connect();
    providers.push(waiting, ...fillers);
    const ids = (index: number) => Array.from({ length: perProvider }, (_, run) => `q-fill-${index}-${run}`);
    const held = fillers.flatMap((filler, index) =>
      ids(index).map((id) => rejection(filler.query("SELECT * FROM m", undefined, id))),
    );
    await hanging.reached(perEngine);
    const error = await rejection(waiting.query("SELECT * FROM m"));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(S.timeout("1000"));
    expect(hanging.held()).toBe(perEngine);
    for (const [index, filler] of fillers.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      for (const id of ids(index)) expect(await filler.cancelQuery(id)).toBe(true);
    }
    for (const failure of await Promise.all(held)) expect(failure).toBeInstanceOf(QueryCancelledError);
  });

  test("a run cancelled while it waits for a permit is a cancellation, not a timeout, and sent nothing", async () => {
    const { perEngine, perProvider } = INFLUX_LIMITER_OPTIONS;
    const hanging = hangingAfter(3 * (perEngine / perProvider + 1));
    const wire = wired(Array.from({ length: perEngine / perProvider + 1 }, () => CONNECT.v1).flat(), hanging);
    const record = served(implOver(wire.factory));
    const fillers: ServedProvider[] = [];
    for (let index = 0; index < perEngine / perProvider; index += 1) {
      const filler = servedProvider({ connection: { ...CONNECTION, database: "home" } }, record);
      // oxlint-disable-next-line no-await-in-loop -- each filler connects before the next.
      await filler.connect();
      fillers.push(filler);
    }
    const waiting = servedProvider({ connection: { ...CONNECTION, database: "home" } }, record);
    await waiting.connect();
    providers.push(waiting, ...fillers);
    const ids = (index: number) => Array.from({ length: perProvider }, (_, run) => `q-hold-${index}-${run}`);
    const held = fillers.flatMap((filler, index) =>
      ids(index).map((id) => rejection(filler.query("SELECT * FROM m", undefined, id))),
    );
    await hanging.reached(perEngine);
    const pending = rejection(waiting.query("SELECT * FROM m", undefined, "q-waiting"));
    // The run is registered and queued once every promise of its call has settled; nothing waits on a timer.
    await settled();
    expect(await waiting.cancelQuery("q-waiting")).toBe(true);
    const error = await pending;
    expect(error).toBeInstanceOf(QueryCancelledError);
    expect(error).not.toBeInstanceOf(TimeoutError);
    expect(hanging.held()).toBe(perEngine);
    for (const [index, filler] of fillers.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      for (const id of ids(index)) expect(await filler.cancelQuery(id)).toBe(true);
    }
    await Promise.all(held);
  });

  test("a failure the provider did not expect is worded without its text", async () => {
    const { provider } = await connected("v1", [], { connection: { database: "home" } }, (transport) => ({
      request: (request) =>
        new URL(request.url).pathname === "/query" && request.form?.q !== "SHOW DATABASES"
          ? Promise.reject(new Error("secret internals"))
          : transport.request(request),
      close: () => transport.close(),
    }));
    const error = await rejection(provider.query("SELECT * FROM m"));
    expect(error.message).toBe(S.unrecognised);
  });
});

describe("the database a statement is sent with", () => {
  test("a statement that is not server-wide is sent with the connection's database", async () => {
    const { provider, requests } = await connected("v1", [EMPTY_RESULT], { connection: { database: "home" } });
    await provider.query("SHOW MEASUREMENTS");
    expect(requests.at(-1)?.form?.db).toBe("home");
  });

  test("every SHOW form of the grammar is sent with its own text", async () => {
    // Every SHOW statement of the influxql v1.4.1 parser.
    const grammar: Readonly<Record<string, string>> = {
      "SHOW CONTINUOUS QUERIES": "SHOW CONTINUOUS QUERIES",
      "SHOW DATABASES": "SHOW DATABASES",
      "SHOW DIAGNOSTICS": "SHOW DIAGNOSTICS",
      "SHOW FIELD KEY CARDINALITY": "SHOW FIELD KEY CARDINALITY",
      "SHOW FIELD KEY EXACT CARDINALITY": "SHOW FIELD KEY EXACT CARDINALITY",
      "SHOW FIELD KEYS": "SHOW FIELD KEYS",
      "SHOW GRANTS FOR": 'SHOW GRANTS FOR "reader"',
      "SHOW MEASUREMENT CARDINALITY": "SHOW MEASUREMENT CARDINALITY",
      "SHOW MEASUREMENT EXACT CARDINALITY": "SHOW MEASUREMENT EXACT CARDINALITY",
      "SHOW MEASUREMENTS": "SHOW MEASUREMENTS",
      "SHOW QUERIES": "SHOW QUERIES",
      "SHOW RETENTION POLICIES": "SHOW RETENTION POLICIES",
      "SHOW SERIES": "SHOW SERIES",
      "SHOW SERIES CARDINALITY": "SHOW SERIES CARDINALITY",
      "SHOW SERIES EXACT CARDINALITY": "SHOW SERIES EXACT CARDINALITY",
      "SHOW SHARD GROUPS": "SHOW SHARD GROUPS",
      "SHOW SHARDS": "SHOW SHARDS",
      "SHOW STATS": "SHOW STATS",
      "SHOW SUBSCRIPTIONS": "SHOW SUBSCRIPTIONS",
      "SHOW TAG KEY CARDINALITY": "SHOW TAG KEY CARDINALITY",
      "SHOW TAG KEY EXACT CARDINALITY": "SHOW TAG KEY EXACT CARDINALITY",
      "SHOW TAG KEYS": "SHOW TAG KEYS",
      "SHOW TAG VALUES": 'SHOW TAG VALUES WITH KEY = "room"',
      "SHOW TAG VALUES CARDINALITY": 'SHOW TAG VALUES CARDINALITY WITH KEY = "room"',
      "SHOW USERS": "SHOW USERS",
    };
    const texts = Object.values(grammar);
    const { provider, requests } = await connected(
      "v1",
      texts.map(() => EMPTY_RESULT),
      { connection: { database: "home" } },
    );
    for (const text of texts) {
      // oxlint-disable-next-line no-await-in-loop -- each run's request is read as the last one recorded.
      await provider.query(text);
      expect(requests.at(-1)?.form?.q).toBe(text);
    }
  });
});

describe("the object surface (spec 4)", () => {
  const MEASUREMENTS = capture("1.13.1", "show-measurements-home");

  test("listContainers below a database answers nothing and sends nothing", async () => {
    const { provider, requests } = await connected("v1");
    expect(await provider.listContainers(["home"])).toEqual([]);
    expect(requests).toHaveLength(3);
  });

  test("countObjects and listObjects read SHOW MEASUREMENTS ON the database, with db, policy-allowed", async () => {
    const { provider, requests } = await connected("v1", [MEASUREMENTS, MEASUREMENTS]);
    expect(await provider.countObjects(["home"])).toEqual({ measurement: { count: 6 } });
    const objects = await provider.listObjects(["home"], "measurement");
    expect(objects.map((object) => object.path)).toEqual(
      ["edge", "edge cases,m", "home", "numbers", "sparse", 'we"ird name;x'].map((name) => ["home", name]),
    );
    expect(requests[3].form).toEqual({ db: "home", q: `SHOW MEASUREMENTS ON "home" LIMIT 2001` });
  });

  test("a container path that is not [database] and an undeclared kind are refused with no request", async () => {
    const { provider, requests } = await connected("v1");
    // Studio's host refuses each before the record is called (`checkTreeRequest`).
    for (const container of [[], ["home", "autogen"]]) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so none rejects unobserved.
      expect(await rejection(provider.countObjects(container))).toBeInstanceOf(Error);
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so none rejects unobserved.
      expect(await rejection(provider.listObjects(container, "measurement"))).toBeInstanceOf(Error);
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so none rejects unobserved.
      expect(await rejection(provider.describeObjects(container, "measurement"))).toBeInstanceOf(Error);
    }
    for (const call of [
      () => provider.listObjects(["home"], "table"),
      () => provider.describeObject(["home", "m"], "table"),
      () => provider.describeObjects(["home"], "table"),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time, so none rejects unobserved.
      expect(await rejection(call())).toBeInstanceOf(Error);
    }
    // The object path's shape is the record's own rule: the host reads the kind of a describe, not its path.
    const shape = await rejection(provider.describeObject(["home"], "measurement"));
    expect(shape).toBeInstanceOf(QueryError);
    expect(shape.message).toBe('An InfluxDB "measurement" path is [database, name], received ["home"]');
    expect(requests).toHaveLength(3);
  });

  test("describeObject reads the tag keys and the field keys, and adds time", async () => {
    const { provider, requests } = await connected("v1", [
      capture("1.13.1", "show-tag-keys-home"),
      capture("1.13.1", "show-field-keys-home"),
    ]);
    const detail = await provider.describeObject(["home", "home"], "measurement");
    expect(detail.columns.map((column) => [column.name, column.type])).toEqual([
      ["time", "time"],
      ["room", "tag"],
      ["co", "integer"],
      ["hum", "float"],
      ["temp", "float"],
    ]);
    expect(requests.slice(3).map((request) => request.form?.q)).toEqual([
      'SHOW TAG KEYS ON "home" FROM "home"',
      'SHOW FIELD KEYS ON "home" FROM "home"',
    ]);
  });

  test("a name holding a control character is a QueryError naming the quoter's reason, with no request", async () => {
    const { provider, requests } = await connected("v1");
    const error = await rejection(provider.describeObject(["home", `bad${String.fromCharCode(1)}name`], "measurement"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.constructor).toBe(QueryError);
    expect(error.message.length).toBeGreaterThan(0);
    expect(requests).toHaveLength(3);
  });

  test("a surface read the server refuses is worded by the error table", async () => {
    const { provider } = await connected("v1", [capture("1.13.1", "two-databases-reader")]);
    const error = await rejection(provider.listObjects(["edge"], "measurement"));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.readerCannotRead("edge"));
  });

  for (const count of [5000, 20_000]) {
    test(`R43: a SHOW TAG KEYS answer of ${count} one-column series fails describeObject promptly, unread`, async () => {
      const { provider, requests } = await connected("v1", [oneColumnSeries("home", count)]);
      const error = await rejection(provider.describeObject(["home", "home"], "measurement"));
      expect(error.message).toBe(S.notReadable);
      expect(requests).toHaveLength(4);
    });
  }

  test("R43: every read of describeObjects shares the call's one deadline", async () => {
    const names = Array.from({ length: 40 }, (_, index) => [`m${index}`]);
    const slow = slowAfter(4, 50);
    const { provider } = await connected(
      "v1",
      [built(200, series("measurements", ["name"], names)), ...Array.from({ length: 80 }, () => EMPTY_RESULT)],
      { queryTimeout: 1_000 },
      slow,
    );
    const error = await rejection(provider.describeObjects(["home"], "measurement"));
    expect(error).toBeInstanceOf(TimeoutError);
    // Eighty key reads of 50 ms each would take 4 s; the call's one-second deadline stops them early.
    expect(slow.seen() - 4).toBeLessThan(40);
  });

  test("describeObjects describes every listed measurement, and a caller bound is reported", async () => {
    const keys = (request: RecordedInfluxRequest): InfluxCapture => {
      const q = request.form?.q ?? "";
      if (q.startsWith("SHOW MEASUREMENTS")) return MEASUREMENTS;
      if (q === 'SHOW TAG KEYS ON "home" FROM "home"') return capture("1.13.1", "show-tag-keys-home");
      if (q === 'SHOW FIELD KEYS ON "home" FROM "home"') return capture("1.13.1", "show-field-keys-home");
      return EMPTY_RESULT;
    };
    const { provider } = await connected(
      "v1",
      Array.from({ length: 40 }, () => keys),
    );
    const all = await provider.describeObjects(["home"], "measurement");
    expect(all.truncated).toBeUndefined();
    expect(all.details.map((detail) => detail.path[1])).toEqual([
      "edge",
      "edge cases,m",
      "home",
      "numbers",
      "sparse",
      'we"ird name;x',
    ]);
    expect(all.details[2].columns).toHaveLength(5);
    expect(all.details[0].columns.map((column) => column.name)).toEqual(["time"]);

    const two = await provider.describeObjects(["home"], "measurement", 2);
    expect(two.details).toHaveLength(2);
    expect(two.truncated).toEqual({ limit: 2, reason: callerBoundTruncationReason(2) });
  });

  test("describeObjects says so when the listing cap cut the measurements", async () => {
    const names = Array.from({ length: INFLUX_LIST_CAP + 1 }, (_, index) => [`m${index}`]);
    const listed = built(200, series("measurements", ["name"], names));
    const answers: ScriptedAnswer[] = [
      listed,
      listed,
      ...Array.from({ length: INFLUX_LIST_CAP * 2 }, () => EMPTY_RESULT),
    ];
    const { provider } = await connected("v1", answers);
    const batch = await provider.describeObjects(["home"], "measurement");
    expect(batch.details).toHaveLength(INFLUX_LIST_CAP);
    expect(batch.truncated).toEqual({
      limit: INFLUX_LIST_CAP,
      reason: "the measurement listing reads at most 2,000 measurements",
    });
  });

  test("describeObjects reports no cut when the database holds exactly 2,000 measurements", async () => {
    const names = Array.from({ length: INFLUX_LIST_CAP }, (_, index) => [`m${index}`]);
    const listed = built(200, series("measurements", ["name"], names));
    const answers: ScriptedAnswer[] = [
      listed,
      listed,
      ...Array.from({ length: INFLUX_LIST_CAP * 2 }, () => EMPTY_RESULT),
    ];
    const { provider, requests } = await connected("v1", answers);
    const batch = await provider.describeObjects(["home"], "measurement");
    expect(batch.details).toHaveLength(INFLUX_LIST_CAP);
    expect(batch.truncated).toBeUndefined();
    // The listing, the one read that tells 2,000 from more, then two key reads per measurement.
    expect(requests).toHaveLength(3 + 2 + INFLUX_LIST_CAP * 2);
    expect(requests[4].form?.q).toBe('SHOW MEASUREMENTS ON "home" LIMIT 2001');
  });
});

describe("monitoring (spec 7)", () => {
  test("health is one GET /ping, reachability only", async () => {
    const { provider, requests } = await connected("v1", [capture("1.13.1", "ping-anon")]);
    expect(await provider.getHealth()).toEqual(toInfluxHealth());
    expect(path(requests[3])).toBe("/ping");
  });

  test("a /ping the server refuses is still reachability, and a /ping 5xx is thrown, worded", async () => {
    const refused = await connected("v1", [capture("3.12.0-core", "unauthorized")]);
    expect(await refused.provider.getHealth()).toEqual(toInfluxHealth());
    const failing = await connected("v1", [built(503, '{"error":"unavailable"}\n')]);
    const error = await rejection(failing.provider.getHealth());
    expect(error).toBeInstanceOf(InfluxFailure);
    expect(error.message).toBe(S.httpStatus("503", "unavailable"));
  });

  test("the overview counts the measurements of every visible database, and a refused read counts none", async () => {
    const { provider, requests } = await connected("v1", [
      capture("1.13.1", "show-measurements-home"),
      capture("1.13.1", "two-databases-reader"),
      EMPTY_RESULT,
      capture("1.13.1", "show-measurements-home"),
    ]);
    const overview = await provider.getOverview();
    expect(overview).toEqual({
      version: "InfluxDB 1.13.1",
      uptime: "N/A",
      maxConnections: 0,
      databaseSize: "N/A",
      tableCount: 12,
      indexCount: 0,
    });
    expect(requests.slice(3).map((request) => request.form?.db)).toEqual(["home", "edge", "_internal", "bench"]);
  });

  test("the overview is a floor when a listing cap cut a database's measurements", async () => {
    const names = Array.from({ length: INFLUX_LIST_CAP + 1 }, (_, index) => [`m${index}`]);
    const { provider } = await connected("v3", [
      built(200, series("measurements", ["name"], names)),
      EMPTY_RESULT,
      EMPTY_RESULT,
    ]);
    const overview = await provider.getOverview();
    expect(overview.version).toBe("InfluxDB 3 Core 3.12.0");
    expect(overview.tableCount).toBe(INFLUX_LIST_CAP);
    expect(overview.tableCountSampledFrom).toBe(
      "the first 2,000 measurements SHOW MEASUREMENTS returned for each database",
    );
  });

  test("the overview counts none for a 401, 403, 404 or a statement error", async () => {
    const { provider } = await connected("v1", [
      capture("1.13.1", "unauthorized"),
      capture("1.13.1", "reader-forbidden"),
      built(404, "404 page not found\n", "text/plain"),
      capture("1.13.1", "db-not-found"),
    ]);
    expect((await provider.getOverview()).tableCount).toBe(0);
  });

  test("an overview read that is not a refusal is thrown, worded: a 5xx, a lexer disagreement, an unreadable body", async () => {
    const lexer = await connected("v1", [
      capture("3.12.0-core", "differential/two-statements"),
      EMPTY_RESULT,
      EMPTY_RESULT,
      EMPTY_RESULT,
    ]);
    expect((await rejection(lexer.provider.getOverview())).message).toBe(S.lexerDisagreement);
    for (const answer of [built(500, '{"error":"internal"}\n'), built(200, "not json at all\n")]) {
      // The other three databases would answer empty, so a swallowed failure would be an overview of zero.
      // oxlint-disable-next-line no-await-in-loop -- each answer is read by its own provider in turn.
      const { provider, requests } = await connected("v1", [answer, EMPTY_RESULT, EMPTY_RESULT, EMPTY_RESULT]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const error = await rejection(provider.getOverview());
      expect(error).toBeInstanceOf(InfluxFailure);
      expect(error.message).not.toBe(S.unrecognised);
      expect(requests).toHaveLength(4);
    }
  });

  test("R43: the overview stops at its one deadline, however many databases are listed", async () => {
    const names = Array.from({ length: 200 }, (_, index) => `d${index}`);
    const slow = slowAfter(3, 30);
    const made = harness(
      [
        capture("1.13.1", "ping-anon"),
        capture("1.13.1", "health-anon"),
        listing(...names),
        ...names.map(() => EMPTY_RESULT),
      ],
      { queryTimeout: 1_000 },
      slow,
    );
    await made.provider.connect();
    providers.push(made.provider);
    const error = await rejection(made.provider.getOverview());
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.message).toBe(S.timeout("1000"));
    // Two hundred reads of 30 ms each would take 6 s; one one-second deadline for the call stops them early.
    expect(slow.seen() - 3).toBeLessThan(names.length / 2);
  });

  test("a transport failure in the overview is thrown, worded", async () => {
    const { provider } = await connected("v1", [{ ...capture("1.13.1", "show-measurements-home"), cut: "zero-byte" }]);
    expect((await rejection(provider.getOverview())).message).toBe(S.truncated);
  });

  test("the panels InfluxDB has no route for are not offered, and the host refuses each with no request", async () => {
    const { provider, requests } = await connected("v1");
    for (const panel of ["performance", "slowQueries", "activeSessions", "tables", "indexes", "storage"]) {
      // oxlint-disable-next-line no-await-in-loop -- one panel at a time, so none rejects unobserved.
      expect(await rejection(provider.panel(panel))).toBeInstanceOf(Error);
    }
    expect(requests).toHaveLength(3);
  });
});

describe("E6: no trusted internal path", () => {
  test("every q the recording client saw is allowed by the policy", async () => {
    const answer = (request: RecordedInfluxRequest): InfluxCapture => {
      const q = request.form?.q ?? "";
      if (q === "SHOW DATABASES") return CONNECT.v1[2];
      if (q.startsWith("SHOW MEASUREMENTS")) return capture("1.13.1", "show-measurements-home");
      return EMPTY_RESULT;
    };
    const { provider, requests } = await connected(
      "v1",
      Array.from({ length: 40 }, () => answer),
      { connection: { database: "home" } },
    );
    await provider.listContainers();
    await provider.countObjects(["home"]);
    await provider.describeObjects(["home"], "measurement");
    await provider.describeObject(["home", 'we"ird name;x'], "measurement");
    await provider.getOverview();
    await provider.query("SELECT * FROM m");
    const sent = requests.filter((request) => request.form !== undefined);
    expect(sent.length).toBeGreaterThan(20);
    for (const request of sent) expect(evaluateInfluxql(request.form?.q as string).allowed).toBe(true);
  });
});

/** A session opened on the implementation directly, without the served host's checks, for the record's own rules. */
async function directSession(
  line: keyof typeof CONNECT,
  connection: Readonly<Record<string, string>> = {},
  wrap?: Wrap,
  opening: Partial<OpenContext> = {},
  rest: readonly ScriptedAnswer[] = [],
) {
  const wire = wired([...CONNECT[line], ...rest], wrap);
  const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
  const { handle } = await impl.open({ ...openContext({ connection: { ...CONNECTION, ...connection } }), ...opening });
  return {
    impl,
    handle,
    requests: wire.requests,
    execute: async (
      request: Parameters<ProviderImpl<InfluxSessionHandle>["console"]["execute"]>[1],
      ctx = callContext(),
    ) => {
      try {
        return await impl.console.execute(handle, request, { ...ctx, socketEgress: passThroughEgress() });
      } catch (error) {
        const cause = (error as { readonly cause?: unknown }).cause;
        throw cause instanceof InfluxFailure ? cause : error;
      }
    },
  };
}

/** The connect sequence an agent session's open adds on 1.13.1: the principal's proof as a READ user of `home`. */
const PROOF_V1 = [
  capture("1.13.1", "agent-boundary/admin-read-reader"),
  capture("1.13.1", "agent-boundary/listing-reader"),
  capture("1.13.1", "agent-boundary/write-probe-reader-home"),
];

describe("the agent's read-only session", () => {
  test("an open for the agent's statements proves the principal, and each read proves it again before it is sent", async () => {
    const made = harness([...CONNECT.v1, ...PROOF_V1, ...PROOF_V1, capture("1.13.1", "preview-home")], {
      connection: { user: "reader", database: "home" },
      policy: AGENT_STATEMENTS,
    });
    await made.provider.connect();
    providers.push(made.provider);
    const result = await made.provider.queryReadOnly('SELECT * FROM "home"', {
      statementTimeoutMs: 5_000,
      maxResultRows: 10,
      maxResultBytes: 100_000,
    });
    expect(result.rows).toHaveLength(1);
    const texts = made.requests.slice(3).map((request) => request.form?.q);
    // The proof at the open, the proof again before the read, then the read itself: nothing kept between them.
    const probe = /^DELETE FROM "libredb_agent_probe_[0-9a-f]{16}" WHERE time < 0$/;
    expect(texts.slice(0, 2)).toEqual(["SHOW USERS", "SHOW DATABASES"]);
    expect(texts.slice(3, 5)).toEqual(["SHOW USERS", "SHOW DATABASES"]);
    expect(texts[2]).toMatch(probe);
    expect(texts[5]).toMatch(probe);
    // Each proof's probe names a measurement of its own.
    expect(texts[2]).not.toBe(texts[5]);
    expect(texts[6]).toBe('SELECT * FROM "home"');
    expect(made.requests.at(-1)?.form?.db).toBe("home");
  });

  test("an estimating plan and a statement the agent's reader refuses are refused before anything is sent", async () => {
    const made = harness([...CONNECT.v1, ...PROOF_V1], {
      connection: { user: "reader", database: "home" },
      policy: AGENT_STATEMENTS,
    });
    await made.provider.connect();
    providers.push(made.provider);
    const sent = made.requests.length;
    const budget = { statementTimeoutMs: 5_000, maxResultRows: 10, maxResultBytes: 100_000 };
    const plan = await rejection(made.provider.queryReadOnly("SELECT * FROM m", budget, "estimate-plan"));
    expect(plan).toBeInstanceOf(RefusedBeforeSendError);
    expect(plan.message).toBe("InfluxDB composes no estimating plan for the agent");
    const comment = await rejection(made.provider.queryReadOnly("SELECT * FROM m -- c", budget));
    expect(comment).toBeInstanceOf(RefusedBeforeSendError);
    expect(made.requests).toHaveLength(sent);
  });

  test("an agent read's answer is capped on the wire by its byte budget, and past the cap is the byte budget's refusal", async () => {
    // About 110 KB on the wire: past the 64 KiB allowance a one-byte budget leaves.
    const values = Array.from({ length: 1000 }, (_, index) => [index, "x".repeat(100)]);
    const made = harness([...CONNECT.v1, ...PROOF_V1, ...PROOF_V1, built(200, series("m", ["time", "v"], values))], {
      connection: { user: "reader", database: "home" },
      policy: AGENT_STATEMENTS,
    });
    await made.provider.connect();
    providers.push(made.provider);
    // Under the default cap of 16 MiB this answer would be read whole; the agent's cap is its budget's wire bound.
    const budget = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 1 };
    const error = await rejection(made.provider.queryReadOnly("SELECT * FROM m", budget));
    expect((error as InfluxFailure).kind).toBe("byte-budget-refusal");
    const cap = 1 * 6 + 64 * 1024;
    expect(error.message).toBe(`Read-only execution exceeded the byte budget: ${cap + 1} bytes > 1 allowed`);
  });

  test("an answer past the row budget reaches the agent as the row budget's refusal, never cut", async () => {
    const values = Array.from({ length: 3 }, (_, index) => [index, index]);
    const made = harness([...CONNECT.v1, ...PROOF_V1, ...PROOF_V1, built(200, series("m", ["time", "v"], values))], {
      connection: { user: "reader", database: "home" },
      policy: AGENT_STATEMENTS,
    });
    await made.provider.connect();
    providers.push(made.provider);
    const error = await rejection(
      made.provider.queryReadOnly("SELECT * FROM m", {
        statementTimeoutMs: 5_000,
        maxResultRows: 2,
        maxResultBytes: 100_000,
      }),
    );
    expect((error as InfluxFailure).kind).toBe("row-budget-refusal");
    expect(error.message).toBe("Read-only execution exceeded the row budget: 3 rows > 2 allowed");
  });

  test("a read the call's deadline stops is the time budget's refusal, the transport's timeout or the host's stop", async () => {
    const budget = { statementTimeoutMs: 1_000, maxResultRows: 10, maxResultBytes: 100_000 };
    const timed = harness(
      [...CONNECT.v1, ...PROOF_V1, ...PROOF_V1],
      { connection: { user: "reader", database: "home" }, policy: AGENT_STATEMENTS },
      hangingAfter(3 + PROOF_V1.length * 2),
    );
    await timed.provider.connect();
    providers.push(timed.provider);
    const late = await rejection(timed.provider.queryReadOnly("SELECT * FROM m", budget));
    expect((late as InfluxFailure).kind).toBe("time-budget-refusal");
    expect(late.message).toBe("Read-only execution exceeded the time budget: no answer within 1000ms");

    // The host's own signal aborts at the deadline with a reason of its own, which the transport reads as a cancel.
    const hanging = hangingAfter(3 + PROOF_V1.length * 2);
    const direct = await directSession(
      "v1",
      { user: "reader", database: "home" },
      hanging,
      { policy: AGENT_STATEMENTS },
      [...PROOF_V1, ...PROOF_V1],
    );
    const host = new AbortController();
    const ctx: CallContext = { ...callContext(5_000), signal: host.signal };
    const readOnly = { budget: { maxRows: 10, maxBytes: 100_000 } };
    const running = rejection(
      direct.execute({ statement: "SELECT * FROM m", page: { unlimited: true }, readOnly }, ctx),
    );
    await hanging.reached(1);
    CLOCK.advance(5_000);
    host.abort(new Error("the host stopped the call"));
    const error = await running;
    expect(error.message).toBe("Read-only execution exceeded the time budget: no answer within 5000ms");
    expect((error as InfluxFailure).kind).toBe("time-budget-refusal");
  });

  test("a read-only execute on a session not opened for the agent's statements is refused by the record before send", async () => {
    const direct = await directSession("v1", { database: "home" }, undefined, { policy: AGENT_METADATA });
    const error = await rejection(
      direct.execute({
        statement: "SELECT * FROM m",
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 10, maxBytes: 1000 } },
      }),
    );
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe("Read-only execution requires a provider opened under the agent read-only profile");
    expect(direct.requests).toHaveLength(3);
  });
});

describe("one record, two engines", () => {
  test("an influxdb open builds the InfluxQL session, and an influxdb3 open the SQL session", async () => {
    const wire = wired([...CONNECT.v1, capture("3.12.0-core", "ping-auth"), capture("3.12.0-core", "sql-databases")]);
    const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
    const influxql = await impl.open(openContext({ connection: CONNECTION }));
    const sql = await impl.open(
      openContext({ engine: "influxdb3", connection: { host: "127.0.0.1", port: 8181, database: "home" } }),
    );
    expect((influxql.handle as { readonly kind: string }).kind).toBe("influxql");
    expect((sql.handle as { readonly kind: string }).kind).toBe("sql");
    expect(wire.requests.map(path)).toEqual(["/ping", "/health", "/query", "/ping", "/api/v3/configure/database"]);
    expect(wire.builds()).toBe(2);
    const ctx = { ...callContext(), socketEgress: passThroughEgress() };
    await impl.close(influxql.handle, ctx);
    await impl.close(sql.handle, ctx);
    expect(wire.closed()).toBe(2);
  });

  test("each engine's open waits at most the statement timeout it is handed, and its timeout sentence names that bound", async () => {
    // Test Connection hands the open a statement timeout (`OpenContext.statementTimeoutMs`), as it handed the legacy
    // providers their query timeout, which bounded their connect at min(10 s, the query timeout). A server that never
    // answers /ping is answered at that bound, under a deadline a minute away.
    for (const [engine, port] of [
      ["influxdb", 8086],
      ["influxdb3", 8181],
    ] as const) {
      const hanging = hangingAfter(0);
      const record = served(implOver(wired([], hanging).factory));
      const ctx = { ...openContext({ engine, connection: { host: "127.0.0.1", port } }), statementTimeoutMs: 1_000 };
      // oxlint-disable-next-line no-await-in-loop -- each engine's open is checked in turn.
      const error = await rejection(record.open(ctx));
      expect(refusalOf(error)).toEqual({ kind: "timeout", message: S.timeout("1000") });
      expect(hanging.held()).toBe(1);
    }
  }, 30_000);

  test("a handle of another engine's session is refused as a defect naming its kind, never read", async () => {
    const impl = influxdbProviderImpl({ createTransport: wired([]).factory, now: CLOCK.now });
    const planted = { kind: "flux" } as unknown as InfluxSessionHandle;
    const error = await rejection(
      impl.console.execute(planted, { statement: "SELECT 1", page: { unlimited: true } }, callContext()),
    );
    expect(error).not.toBeInstanceOf(InfluxFailure);
    expect(error.message).toBe('The InfluxDB record was handed a session of kind "flux"');
  });

  test("the sessions of one implementation share the engine's one limiter table; another implementation has its own", async () => {
    const { perEngine } = INFLUX_LIMITER_OPTIONS;
    // Two opens on one implementation; every request after their six is held.
    const hanging = hangingAfter(6);
    const wire = wired([...CONNECT.v1, ...CONNECT.v1], hanging);
    const record = served(implOver(wire.factory));
    const first = servedProvider({ connection: { ...CONNECTION, database: "home" } }, record);
    const second = servedProvider({ connection: { ...CONNECTION, database: "home" }, queryTimeout: 1_000 }, record);
    await first.connect();
    await second.connect();
    providers.push(first, second);
    const held = Array.from({ length: perEngine }, (_, run) =>
      rejection(first.query("SELECT * FROM m", undefined, `q-${run}`)),
    );
    await hanging.reached(perEngine);
    // The second session of the same implementation waits for the engine's slots until its deadline.
    expect((await rejection(second.query("SELECT * FROM m"))).message).toBe(S.timeout("1000"));
    // A session of another implementation takes its permits from its own table, and is sent at once.
    const other = await connected("v1", [EMPTY_RESULT], { connection: { database: "home" } });
    expect((await other.provider.query("SELECT * FROM m")).rows).toEqual([]);
    for (let run = 0; run < perEngine; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each run is cancelled in turn.
      expect(await first.cancelQuery(`q-${run}`)).toBe(true);
    }
    await Promise.all(held);
  });
});
