/**
 * The record on the `influxdb` engine (InfluxQL), end to end over the captures (InfluxDB spec 5.1, 6.2, 7): the legacy
 * integration test's titles, replayed through the served record (`served.ts`).
 *
 * The real route-table client (`client.ts`), the record's open, object surface, query pipeline, result shaping and
 * error table all run; only the server is fake. The fake is the recording transport of `tests/helpers/transport.ts`,
 * which the implementation is built over, so every request goes through the client's route table and the SDK
 * transport's seam and is answered from what the seeded server answered. `mock.module()` is not used.
 *
 * The answers were captured on 2026-10-04 (`tests/fixtures/influxdb/manifest.json`) by tests/live/influxdb-evidence.ts,
 * Studio's then and the package's since the switch, from the services of Studio's `database-compose.yml` seeded by
 * tests/fixtures/docker/influxdb/seed.sh:
 * - influxdb:1.13.1@sha256:3e3913d3b7512d1749922c8183bbf2a76973dd9f98e1a1e3249c652ec1576fc0
 * - influxdb:2.9.1@sha256:db0bdab1e5ad5ee899c127b8c13d9c986a3ced78cd9200dd80a1064bf1533b6e
 * - influxdb:3.12.0-core@sha256:624d69bca6bf6fb174aca5a974e1d96e5c5486994e6ae35bc9b4fe02b9520076
 *
 * A request is answered by what it asks, not by its position, because the surface check decides its own reads. What
 * is BUILT rather than captured: the tag and field key listings of the measurements other than `home` (an empty result,
 * as a measurement with no key of that kind answers), and the `/query` cut, which no pinned line produced (R39):
 * `preview-home` with `cut` set, named `synthetic` below. The catalog captures were taken without the record's
 * `LIMIT 2001` (each line lists six measurements, under the limit), and the hostile-names capture reads the hostile
 * measurement with the generated source text rather than the windowed preview, whose hour holds none of its 2022
 * points; the windowed preview's answer is built empty. The generated previews are the tree click's requests, written
 * by the request function the dialect row names, as Studio's host writes them.
 *
 * Where Studio's host now holds a rule the legacy provider held (a read-only execute on a session not opened for the
 * agent's statements), the served record answers the host's refusal and sends nothing, and the record's own rule is
 * held by calling the implementation directly. The credentials are made at run time.
 */
import { describe, expect, test } from "bun:test";
import {
  CallRefusalError,
  type DialectRequestFunction,
  dialectRequestArguments,
  type OpenPolicy,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUX_ERROR_SENTENCES } from "../../src/errors";
import { INFLUXQL_AGENT_QUERY_TEXT_SENTENCE } from "../../src/influxql-agent-read";
import { influxqlSource } from "../../src/influxql-quote";
import { ExecutionProfileError, InfluxFailure, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { evaluateInfluxql } from "../../src/policy";
import record from "../../src/index";
import { influxdbProviderImpl } from "../../src/provider";
import { passThroughEgress } from "../helpers/egress";
import {
  INFLUX_FIXTURE_VERSIONS,
  type InfluxCapture,
  type InfluxFixtureVersion,
  loadInfluxCapture,
  loadInfluxManifest,
} from "../helpers/fixtures";
import { assertObjectSurface } from "../helpers/object-surface";
import {
  AGENT_METADATA,
  AGENT_STATEMENTS,
  CLOCK,
  callContext,
  implOver,
  type Opening,
  openContext,
  refusalOf,
  served,
  servedProvider,
} from "../helpers/served";
import { type RecordedInfluxRequest, recordingInfluxTransport, type ScriptedAnswer } from "../helpers/transport";

const S = INFLUX_ERROR_SENTENCES as unknown as Record<string, string & ((...parts: string[]) => string)>;
const manifest = manifestJson as unknown as ProviderManifest;

/** Stand-ins made at run time: a credential in a test is never a literal. */
const secret = crypto.randomUUID();
const token = crypto.randomUUID();

const admin = "admin";
const readerName = "reader";
const CONNECTION = { host: "127.0.0.1", port: 8086, user: admin, password: secret } as const;

/** What `SHOW DATABASES` lists to the admin principal on each line, `_internal` already hidden on 3.x. */
const CONTAINERS: Readonly<Record<InfluxFixtureVersion, readonly string[]>> = {
  "1.13.1": ["home", "edge", "_internal", "bench"],
  "2.9.1": ["_monitoring", "_tasks", "bench", "edge", "home"],
  "3.12.0-core": ["home", "edge", "bench"],
};

const EMPTY_RESULT = '{"results":[{"statement_id":0}]}\n';

/** An answer for one text: a capture, or one chosen by the rest of the request. */
type ExtraAnswer = InfluxCapture | ((request: RecordedInfluxRequest) => InfluxCapture);

/** The seeded server of one line: each request answered by the capture of what it asks. */
function recordedServer(version: InfluxFixtureVersion, extra: Readonly<Record<string, ExtraAnswer>> = {}) {
  const capture = (name: string) => loadInfluxCapture(version, name);
  const answer = (request: RecordedInfluxRequest): InfluxCapture => {
    const path = new URL(request.url).pathname;
    if (path === "/ping") return capture(version === "3.12.0-core" ? "ping-auth" : "ping-anon");
    if (path === "/health") return capture("health-anon");
    const q = request.form?.q ?? "";
    if (Object.hasOwn(extra, q)) {
      const scripted = extra[q];
      return typeof scripted === "function" ? scripted(request) : scripted;
    }
    if (q === "SHOW DATABASES") return capture("show-databases-admin");
    // The capture was taken as `SHOW MEASUREMENTS ON "home"`; its six names are under the record's LIMIT 2001.
    if (q === 'SHOW MEASUREMENTS ON "home" LIMIT 2001') return capture("show-measurements-home");
    if (q === 'SHOW TAG KEYS ON "home" FROM "home"') return capture("show-tag-keys-home");
    if (q === 'SHOW FIELD KEYS ON "home" FROM "home"') return capture("show-field-keys-home");
    if (q.startsWith("SHOW TAG KEYS") || q.startsWith("SHOW FIELD KEYS")) {
      return { ...capture("show-tag-keys-home"), name: "built", body: EMPTY_RESULT };
    }
    throw new Error(`no capture answers ${q}`);
  };
  const wire = recordingInfluxTransport(Array.from({ length: 200 }, () => answer));
  const connection = version === "1.13.1" ? CONNECTION : { ...CONNECTION, user: "" };
  return { provider: servedProvider({ connection }, served(implOver(wire.factory))), wire, capture };
}

/**
 * The tree click's request for `path`, as Studio's host writes it: the request function the influxdb engine's dialect
 * row names at the table slot, from the entry's function table, handed what the host hands it.
 */
function influxqlTableQuery(path: readonly string[]): string {
  const name = manifest.engines.find((engine) => engine.id === "influxdb")?.editor.dialect?.requestFunctions?.table;
  const write = record.functions?.influxdb?.[name as string] as DialectRequestFunction | undefined;
  if (write === undefined) throw new Error("The influxdb engine's dialect names no tree click request function.");
  const text = write(...dialectRequestArguments(path, []));
  if (text === null) throw new Error("The tree click request function wrote no request.");
  return text;
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

test("the header names the images and the date the manifest records", () => {
  expect(loadInfluxManifest().versions.map((entry) => `${entry.image} ${entry.capturedAt}`)).toEqual([
    "influxdb:1.13.1@sha256:3e3913d3b7512d1749922c8183bbf2a76973dd9f98e1a1e3249c652ec1576fc0 2026-10-04",
    "influxdb:2.9.1@sha256:db0bdab1e5ad5ee899c127b8c13d9c986a3ced78cd9200dd80a1064bf1533b6e 2026-10-04",
    "influxdb:3.12.0-core@sha256:624d69bca6bf6fb174aca5a974e1d96e5c5486994e6ae35bc9b4fe02b9520076 2026-10-04",
  ]);
});

describe.each([...INFLUX_FIXTURE_VERSIONS])("InfluxDB %s, replayed", (version) => {
  test("connect reads the version and the listing; the object surface meets the fleet's contract", async () => {
    const { provider, wire } = recordedServer(version);
    await provider.connect();
    expect(wire.requests.map((request) => new URL(request.url).pathname)).toEqual(
      version === "3.12.0-core" ? ["/ping", "/query"] : ["/ping", "/health", "/query"],
    );
    await assertObjectSurface(provider, {
      engine: "influxdb",
      containers: CONTAINERS[version].map((name) => [name]),
      container: ["home"],
      kinds: { measurement: 6 },
      sampleObject: { path: ["home", "home"], kind: "measurement" },
    });
    for (const request of wire.requests.filter((sent) => sent.form !== undefined)) {
      expect(evaluateInfluxql(request.form?.q as string).allowed).toBe(true);
    }
    await provider.disconnect();
  });

  test("the preview of home has rows, and the preview of edge, whose points are from 2022, has none", async () => {
    const home = loadInfluxCapture(version, "preview-home");
    const edge = loadInfluxCapture(version, "preview-edge-empty");
    const { provider, wire } = recordedServer(version, {
      [influxqlTableQuery(["home", "home"])]: home,
      [influxqlTableQuery(["home", "edge"])]: edge,
    });
    await provider.connect();
    // The generated text is the text the capture was taken with.
    expect(influxqlTableQuery(["home", "home"])).toBe(home.request.form?.q as string);
    expect(influxqlTableQuery(["home", "edge"])).toBe(edge.request.form?.q as string);
    const rows = await provider.query(influxqlTableQuery(["home", "home"]));
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.fields).toEqual(["time", "co", "hum", "room", "temp"]);
    const empty = await provider.query(influxqlTableQuery(["home", "edge"]));
    expect(empty.rows).toEqual([]);
    expect(wire.requests.slice(-2).map((request) => request.form?.db)).toEqual(["home", "home"]);
    await provider.disconnect();
  });

  test("edge-values: integers beyond 2^53 are exact strings, times keep their nanoseconds", async () => {
    const edge = loadInfluxCapture(version, "edge-values");
    const q = edge.request.form?.q as string;
    const { provider } = recordedServer(version, { [q]: edge });
    await provider.connect();
    const result = await provider.query(q);
    const byKind = (kind: string) => result.rows.filter((row) => row.kind === kind);
    expect(byKind("int64-max")[0].v).toBe("9223372036854775807");
    expect(byKind("int64-min")[0].v).toBe("-9223372036854775808");
    expect(byKind("above-2-53")[0].v).toBe("9007199254740993");
    expect(result.rows[0].time).toBe("2022-01-01T08:00:00.000000001Z");
    expect(byKind("nanoseconds")[0].time).toBe("2022-01-01T08:00:00.123456789Z");
    await provider.disconnect();
  });

  test("hostile-names: the generated source of the hostile measurement is what was replayed", async () => {
    const hostile = loadInfluxCapture(version, "hostile-names");
    const q = hostile.request.form?.q as string;
    expect(q).toContain(influxqlSource("home", 'we"ird name;x'));
    const { provider, wire } = recordedServer(version, { [q]: hostile });
    await provider.connect();
    const result = await provider.query(q);
    expect(wire.requests.at(-1)?.form?.db).toBe("home");
    expect(result.rows.map((row) => row.measurement)).toEqual(["edge cases,m", 'we"ird name;x']);
    await provider.disconnect();
  });

  test("hostile-names: T14's generated preview of the hostile measurement is allowed and sent with db=home", async () => {
    const preview = influxqlTableQuery(["home", 'we"ird name;x']);
    // The same source text the hostile-names capture read, so the server parsed this name as one measurement.
    expect(preview).toContain(influxqlSource("home", 'we"ird name;x'));
    expect(evaluateInfluxql(preview).allowed).toBe(true);
    // Built, not captured: the windowed hour holds none of the measurement's 2022 points, as preview-edge-empty shows.
    const empty: InfluxCapture = { ...loadInfluxCapture(version, "preview-edge-empty"), name: "built" };
    const { provider, wire } = recordedServer(version, { [preview]: empty });
    await provider.connect();
    const result = await provider.query(preview);
    expect(wire.requests.at(-1)?.form).toMatchObject({ q: preview, db: "home" });
    expect(result.rows).toEqual([]);
    await provider.disconnect();
  });

  test("the error captures are worded by the error table, never shown as rows", async () => {
    const parse = loadInfluxCapture(version, "parse-error");
    const missing = loadInfluxCapture(version, "db-not-found");
    const { provider } = recordedServer(version, {
      [parse.request.form?.q as string]: parse,
      'SELECT count(temp) FROM "nope".."home"': missing,
    });
    await provider.connect();
    const parsed = await rejection(provider.query(parse.request.form?.q as string));
    expect(parsed).toBeInstanceOf(QueryError);
    expect(parsed.message).toContain(version === "3.12.0-core" ? "parsing error" : "found EOF");
    const notFound = await rejection(provider.query('SELECT count(temp) FROM "nope".."home"'));
    expect(notFound).toBeInstanceOf(QueryError);
    expect(notFound.message).toContain("database not found: nope");
    await provider.disconnect();
  });

  test("E11: a /query answer the server ended early is the truncation sentence", async () => {
    const home = loadInfluxCapture(version, "preview-home");
    const synthetic: InfluxCapture = {
      ...home,
      cut: "mid-line",
      bytes: Math.floor(home.body.length / 2),
      synthetic: "preview-home with cut set: no /query truncation reproduces on 3.12.0 (R39, T08)",
    };
    const { provider } = recordedServer(version, { [home.request.form?.q as string]: synthetic });
    await provider.connect();
    const error = await rejection(provider.query(home.request.form?.q as string));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.truncated);
    await provider.disconnect();
  });

  test("R53: SHOW TAG KEYS and SHOW TAG VALUES over every measurement show their rows, sent unchunked", async () => {
    // Each text is answered as the line answered it: chunked when the request asks for chunks, whole otherwise. The
    // captures name their database with db=home; the texts here name it with ON, as the connection names none.
    const shows = [
      ['SHOW TAG KEYS ON "home"', "show-tag-keys-all"],
      ['SHOW TAG VALUES ON "home" WITH KEY = "room"', "show-tag-values-room"],
    ] as const;
    const { provider, wire } = recordedServer(
      version,
      Object.fromEntries(
        shows.map(([q, name]) => [
          q,
          (request: RecordedInfluxRequest) =>
            loadInfluxCapture(version, request.form?.chunked === "true" ? `${name}-chunked` : name),
        ]),
      ),
    );
    await provider.connect();
    for (const [q, name] of shows) {
      // oxlint-disable-next-line no-await-in-loop -- one run at a time on one provider.
      const result = await provider.query(q);
      expect(wire.requests.at(-1)?.form).toEqual({ db: "home", q });
      const whole = JSON.parse(loadInfluxCapture(version, name).body) as {
        results: { series: { values: unknown[] }[] }[];
      };
      expect(result.rowCount).toBe(whole.results[0].series.reduce((sum, entry) => sum + entry.values.length, 0));
      expect(result.rowCount).toBeGreaterThan(1);
    }
    await provider.disconnect();
  });
});

describe.each(["1.13.1", "3.12.0-core"] as const)("InfluxDB %s, R31", (version) => {
  test("segment-after-dot: the provider sends db=home for a source with whitespace after its dots", async () => {
    const segment = loadInfluxCapture(version, "segment-after-dot");
    const q = segment.request.form?.q as string;
    const { provider, wire } = recordedServer(version, { [q]: segment });
    await provider.connect();
    const result = await provider.query(q);
    expect(wire.requests.at(-1)?.form?.db).toBe("home");
    expect(result.rows).toEqual([{ time: "1970-01-01T00:00:00Z", count: 26 }]);
    await provider.disconnect();
  });
});

test("C5: the 3.12.0 multi-statement answer is the lexer-disagreement error", async () => {
  const two = loadInfluxCapture("3.12.0-core", "differential/two-statements");
  const { provider } = recordedServer("3.12.0-core", { "SHOW DATABASES ": two });
  await provider.connect();
  const error = await rejection(provider.query("SHOW DATABASES "));
  expect(error).toBeInstanceOf(QueryError);
  expect(error.message).toBe(S.lexerDisagreement);
  await provider.disconnect();
});

/**
 * The agent read-only profile, over the captures of tests/fixtures/influxdb/<version>/agent-boundary/: what 1.13.1 and
 * 2.9.1 answered each principal, with Studio's read policy bypassed when they were taken. Every request the record
 * sends is pinned, URL and form; the write probe's measurement carries a fresh nonce, so it is matched by its shape.
 */
describe("the agent read-only profile", () => {
  const BUDGET = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 100_000 } as const;
  const PROBE = /^DELETE FROM "libredb_agent_probe_[0-9a-f]{16}" WHERE time < 0$/;
  const URL_QUERY = "http://127.0.0.1:8086/query";
  const NOT_AGENT = "Read-only execution requires a provider opened under the agent read-only profile";
  const at = (version: "1.13.1" | "2.9.1", name: string) => loadInfluxCapture(version, `agent-boundary/${name}`);

  /** The connect sequence of a line, its listing as the given capture. */
  const CONNECT = {
    "1.13.1": [loadInfluxCapture("1.13.1", "ping-anon"), loadInfluxCapture("1.13.1", "health-anon")],
    "2.9.1": [loadInfluxCapture("2.9.1", "ping-anon"), loadInfluxCapture("2.9.1", "health-anon")],
  } as const;

  /** The proof's answers for one principal, in the order it sends. */
  const PROOF = {
    reader: [
      at("1.13.1", "admin-read-reader"),
      at("1.13.1", "listing-reader"),
      at("1.13.1", "write-probe-reader-home"),
    ],
    rw: [
      at("1.13.1", "admin-read-rw"),
      at("1.13.1", "listing-rw"),
      at("1.13.1", "write-probe-rw-home"),
      at("1.13.1", "write-probe-rw-other"),
    ],
    ro: [at("2.9.1", "listing-ro"), at("2.9.1", "write-probe-ro-home")],
  } as const;

  /** The base connection of a line: the reader's on 1.13.1, a token's on 2.9.1. */
  const baseConnection = (version: "1.13.1" | "2.9.1") =>
    version === "1.13.1" ? { ...CONNECTION, user: readerName } : { ...CONNECTION, user: "", password: token };

  function agentServer(
    version: "1.13.1" | "2.9.1",
    listing: InfluxCapture,
    script: readonly ScriptedAnswer[],
    connection: Readonly<Record<string, string>> = {},
    policy: OpenPolicy = AGENT_STATEMENTS,
  ) {
    const wire = recordingInfluxTransport([...CONNECT[version], listing, ...script]);
    const opening: Opening = {
      connection: { ...baseConnection(version), database: "home", ...connection },
      policy,
    };
    return { provider: servedProvider(opening, served(implOver(wire.factory))), wire };
  }

  /** The implementation itself, opened on the same script, for the record's own refusal of a read-only execute. */
  async function directAgentRefusal(
    listing: InfluxCapture,
    connection: Readonly<Record<string, string>>,
    policy: OpenPolicy,
  ) {
    const wire = recordingInfluxTransport([...CONNECT["1.13.1"], listing]);
    const impl = influxdbProviderImpl({ createTransport: wire.factory, now: CLOCK.now });
    const ctx = () => ({ ...callContext(), socketEgress: passThroughEgress() });
    const { handle } = await impl.open(
      openContext({ connection: { ...baseConnection("1.13.1"), database: "home", ...connection }, policy }),
    );
    const sent = wire.requests.length;
    const error = await rejection(
      impl.console.execute(
        handle,
        {
          statement: "SELECT * FROM home",
          page: { unlimited: true },
          readOnly: { budget: { maxRows: BUDGET.maxResultRows, maxBytes: BUDGET.maxResultBytes } },
        },
        ctx(),
      ),
    );
    expect(wire.requests).toHaveLength(sent);
    await impl.close(handle, ctx());
    return error;
  }

  /** The forms the proof sent, the probe's measurement read as its shape. */
  const forms = (requests: readonly RecordedInfluxRequest[]) =>
    requests.map((request) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe(URL_QUERY);
      const form = { ...request.form };
      if (PROBE.test(form.q ?? "")) form.q = "<probe>";
      return form;
    });

  test("an editor handle refuses queryReadOnly before anything is sent", async () => {
    const editor: OpenPolicy = { ...AGENT_STATEMENTS, readOnly: false };
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [], {}, editor);
    await provider.connect();
    const sent = wire.requests.length;
    // Studio's host refuses it before the record is called; the record refuses it too, in the legacy words.
    expect(await rejection(provider.queryReadOnly("SELECT * FROM home", BUDGET))).toBeInstanceOf(CallRefusalError);
    expect(wire.requests).toHaveLength(sent);
    await provider.disconnect();
    const error = await directAgentRefusal(at("1.13.1", "listing-reader"), {}, editor);
    expect(refusalOf(error)).toMatchObject({ kind: "refused-before-send", message: NOT_AGENT });
  });

  test("the operations profile, which sends no statement, opens a writing principal unproved and refuses queryReadOnly", async () => {
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-rw"), [], { user: "rw" }, AGENT_METADATA);
    await provider.connect();
    // The connect sequence alone: no SHOW USERS, no second listing, no probe.
    expect(forms(wire.requests.slice(2))).toEqual([{ q: "SHOW DATABASES" }]);
    expect(await rejection(provider.queryReadOnly("SELECT * FROM home", BUDGET))).toBeInstanceOf(CallRefusalError);
    expect(wire.requests).toHaveLength(3);
    await provider.disconnect();
    const error = await directAgentRefusal(at("1.13.1", "listing-rw"), { user: "rw" }, AGENT_METADATA);
    expect(refusalOf(error)).toMatchObject({ kind: "refused-before-send", message: NOT_AGENT });
  });

  test("1.13.1: a READ user opens, proved by SHOW USERS refused and the no-op DELETE refused on every database it lists", async () => {
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), PROOF.reader);
    await provider.connect();
    expect(forms(wire.requests.slice(2))).toEqual([
      { q: "SHOW DATABASES" },
      { q: "SHOW USERS" },
      { q: "SHOW DATABASES" },
      { db: "home", q: "<probe>" },
    ]);
    await provider.disconnect();
  });

  test.each([
    [
      "a user that also writes a second database",
      "rw",
      "PROFILE_PRIVILEGES_TOO_BROAD",
      'can write the database "other"',
    ],
    ["an admin", "admin", "PROFILE_PRIVILEGES_TOO_BROAD", "answered this one SHOW USERS"],
  ] as const)("1.13.1: %s is refused at open, and the client is closed", async (_name, principal, code, says) => {
    const script = principal === "rw" ? PROOF.rw : [at("1.13.1", "admin-read-admin")];
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-rw"), script);
    const error = await rejection(provider.connect());
    expect(error).toBeInstanceOf(ExecutionProfileError);
    expect((error as ExecutionProfileError).reasonCode).toBe(code);
    expect(error.message).toContain(says);
    expect(provider.isConnected()).toBe(false);
    expect(wire.requests).toHaveLength(3 + script.length);
  });

  test("1.13.1: a server with authentication off is refused at open as unenforced", async () => {
    const { provider } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [at("1.13.1", "admin-read-auth-off")], {
      user: "",
      password: "",
    });
    const error = await rejection(provider.connect());
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_SERVER_UNENFORCED");
  });

  test("2.9.1: a token that reads one bucket opens; the operator token is refused by the system buckets it lists", async () => {
    const reader = agentServer("2.9.1", at("2.9.1", "listing-ro"), PROOF.ro);
    await reader.provider.connect();
    expect(forms(reader.wire.requests.slice(2))).toEqual([
      { q: "SHOW DATABASES" },
      { q: "SHOW DATABASES" },
      { db: "home", q: "<probe>" },
    ]);
    expect(reader.wire.requests[2]?.headers.authorization).toBe(`Token ${token}`);
    await reader.provider.disconnect();

    const operator = agentServer("2.9.1", at("2.9.1", "listing-operator"), [at("2.9.1", "listing-operator")]);
    const error = await rejection(operator.provider.connect());
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(error.message).toContain("system buckets");
  });

  test("InfluxDB 3 is refused at open on this path, with no proof sent", async () => {
    const wire = recordingInfluxTransport([
      loadInfluxCapture("3.12.0-core", "ping-auth"),
      loadInfluxCapture("3.12.0-core", "show-databases-admin"),
    ]);
    const provider = servedProvider(
      {
        connection: { ...CONNECTION, user: "", password: crypto.randomUUID(), database: "home" },
        policy: AGENT_STATEMENTS,
      },
      served(implOver(wire.factory)),
    );
    const error = await rejection(provider.connect());
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_UNSUPPORTED_TARGET");
    expect(error.message).toContain("this server is InfluxDB 3");
    expect(wire.requests).toHaveLength(2);
  });

  test("the proof runs again before every statement, each with its own probe, then the statement with the bound db", async () => {
    const select = loadInfluxCapture("1.13.1", "preview-home");
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [
      ...PROOF.reader,
      ...PROOF.reader,
      select,
      ...PROOF.reader,
      at("1.13.1", "show-measurements-reader"),
    ]);
    await provider.connect();
    const opened = wire.requests.length;
    const result = await provider.queryReadOnly("SELECT * FROM home", BUDGET);
    expect(result.rowCount).toBeGreaterThan(0);
    const shown = await provider.queryReadOnly("SHOW MEASUREMENTS", BUDGET);
    expect(shown.rows).toEqual([{ name: "big" }, { name: "home" }]);
    expect(forms(wire.requests.slice(opened))).toEqual([
      { q: "SHOW USERS" },
      { q: "SHOW DATABASES" },
      { db: "home", q: "<probe>" },
      { db: "home", q: "SELECT * FROM home", chunked: "true", chunk_size: "1000" },
      { q: "SHOW USERS" },
      { q: "SHOW DATABASES" },
      { db: "home", q: "<probe>" },
      { db: "home", q: "SHOW MEASUREMENTS" },
    ]);
    const probes = wire.requests.map((request) => request.form?.q).filter((q) => PROBE.test(q ?? ""));
    expect(new Set(probes).size).toBe(probes.length);
    await provider.disconnect();
  });

  test("a write granted after the open is caught by the next statement's proof, and the statement is never sent", async () => {
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [...PROOF.reader, ...PROOF.rw]);
    await provider.connect();
    const opened = wire.requests.length;
    const error = await rejection(provider.queryReadOnly("SELECT * FROM home", BUDGET));
    expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_PRIVILEGES_TOO_BROAD");
    expect(wire.requests.slice(opened).map((request) => request.form?.q)).not.toContain("SELECT * FROM home");
    await provider.disconnect();
  });

  test.each([
    'SELECT * INTO "other".."m" FROM home',
    "SHOW QUERIES",
    "SHOW CONTINUOUS QUERIES",
    "SELECT * FROM home -- c",
    "SHOW MEASUREMENTS\r",
    "EXPLAIN SHOW MEASUREMENTS",
    'SHOW TAG VALUES CARDINALITY ON "other" WITH KEY = "tenant"',
    'SHOW FIELD KEYS FROM "other"."autogen"."m"',
  ])("%p is refused before the proof or the statement is sent", async (statement) => {
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), PROOF.reader);
    await provider.connect();
    const opened = wire.requests.length;
    const error = await rejection(provider.queryReadOnly(statement, BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(wire.requests).toHaveLength(opened);
    await provider.disconnect();
  });

  test.each(["show-queries-during-admin-read-reader", "show-continuous-queries-reader"])(
    "an answer shaped as %s is refused from its columns, whatever statement was sent",
    async (name) => {
      // The reader is never bypassed here: an admitted SELECT is answered, as a spelling the reader missed would be,
      // with the statement text 1.13.1 handed the reader. The refusal reads the answer alone and carries none of it.
      const captured = at("1.13.1", name);
      const answered = { ...captured, body: captured.body.replaceAll("<qid>", "7") };
      const { provider } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [
        ...PROOF.reader,
        ...PROOF.reader,
        answered,
      ]);
      await provider.connect();
      const error = await rejection(provider.queryReadOnly("SELECT * FROM home", BUDGET));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(INFLUXQL_AGENT_QUERY_TEXT_SENTENCE);
      expect(error.message).not.toContain("SELECT count(v)");
      expect(error.message).not.toContain("CREATE CONTINUOUS QUERY");
      await provider.disconnect();
    },
  );

  test("an estimating plan is refused before anything is sent", async () => {
    const { provider, wire } = agentServer("1.13.1", at("1.13.1", "listing-reader"), PROOF.reader);
    await provider.connect();
    const opened = wire.requests.length;
    expect((await rejection(provider.queryReadOnly("SELECT * FROM home", BUDGET, "estimate-plan"))).message).toBe(
      "InfluxDB composes no estimating plan for the agent",
    );
    expect(wire.requests).toHaveLength(opened);
    await provider.disconnect();
  });

  test("a result past the row budget is refused, never cut", async () => {
    const shown = at("1.13.1", "show-measurements-reader");
    const { provider } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [
      ...PROOF.reader,
      ...PROOF.reader,
      shown,
    ]);
    await provider.connect();
    const error = await rejection(provider.queryReadOnly("SHOW MEASUREMENTS", { ...BUDGET, maxResultRows: 1 }));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toStartWith("Read-only execution exceeded the row budget: 2 rows > 1 allowed");
    expect((error as InfluxFailure).kind).toBe("row-budget-refusal");
    await provider.disconnect();
  });

  test("an answer past the response cap is the byte budget refusal; a refused read is the server's sentence", async () => {
    const big = { ...loadInfluxCapture("1.13.1", "preview-home"), body: `${" ".repeat(70_000)}{}` };
    const { provider } = agentServer("1.13.1", at("1.13.1", "listing-reader"), [
      ...PROOF.reader,
      ...PROOF.reader,
      big,
      ...PROOF.reader,
      loadInfluxCapture("1.13.1", "reader-forbidden"),
    ]);
    await provider.connect();
    const tight = { ...BUDGET, maxResultBytes: 100 };
    const error = await rejection(provider.queryReadOnly("SELECT * FROM home", tight));
    expect(error.message).toBe(
      `Read-only execution exceeded the byte budget: ${100 * 6 + 64 * 1024 + 1} bytes > 100 allowed`,
    );
    expect((error as InfluxFailure).kind).toBe("byte-budget-refusal");
    const forbidden = await rejection(provider.queryReadOnly('SELECT * FROM "edge".."edge"', BUDGET));
    expect(forbidden).toBeInstanceOf(QueryError);
    expect(forbidden.message).not.toContain("budget");
    await provider.disconnect();
  });

  test("the boundary with Studio's admission bypassed: SELECT ... INTO is refused to the reader, and the writer's lands", () => {
    // Reader, into the bound database and into a second one, in every spelling: an authorization refusal, never a
    // parse error, and the state read before and after shows nothing written.
    for (const shape of [
      "bound",
      "bound-unqualified",
      "second",
      "second-default-rp",
      "second-subquery",
      "second-explain",
      "second-explain-analyze",
    ]) {
      const refused = at("1.13.1", `into-${shape}-reader`);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatch(
        /error authorizing query: reader not authorized .*, requires WRITE on (home|other)"/,
      );
    }
    expect(at("1.13.1", "into-state-other-after-reader").body).toBe(at("1.13.1", "into-state-other-before").body);
    expect(at("1.13.1", "into-state-home-after-reader").body).toBe(at("1.13.1", "into-state-home-before").body);
    // The positive control: the same statement from a user that holds WRITE there writes, which the proof refuses.
    expect(at("1.13.1", "into-second-rw").status).toBe(200);
    expect(at("1.13.1", "into-state-other-after-rw").body).toContain("libredb_into");
    // 2.9.1 writes no SELECT ... INTO for any token, the operator's included: the top-level form is refused, as not
    // implemented or as a database the token cannot see, and the subquery form either is refused the same way or is
    // answered with the inner rows and its INTO dropped. The state read before and after is the same.
    for (const principal of ["ro", "rwother", "readother", "operator"]) {
      expect(at("2.9.1", `into-bound-${principal}`).body).toBe(
        '{"results":[{"statement_id":0,"error":"not implemented: SELECT INTO"}]}\n',
      );
    }
    for (const [principal, error] of [
      ["ro", "database not found: other"],
      ["rwother", "database not found: other"],
      ["readother", "not implemented: SELECT INTO"],
      ["operator", "not implemented: SELECT INTO"],
    ] as const) {
      const second = at("2.9.1", `into-second-${principal}`);
      expect([second.status, JSON.parse(second.body)]).toEqual([200, { results: [{ statement_id: 0, error }] }]);
    }
    for (const principal of ["ro", "rwother"]) {
      expect(JSON.parse(at("2.9.1", `into-second-subquery-${principal}`).body)).toEqual({
        results: [{ statement_id: 0, error: "database not found: other" }],
      });
    }
    for (const principal of ["readother", "operator"]) {
      const answered = JSON.parse(at("2.9.1", `into-second-subquery-${principal}`).body);
      expect(answered.results[0].series[0].name).toBe("home");
      expect(answered.results[0].error).toBeUndefined();
    }
    expect(at("2.9.1", "into-state-other-after").body).toBe(at("2.9.1", "into-state-other-before").body);
    expect(at("2.9.1", "into-state-home-after").body).toBe(at("2.9.1", "into-state-home-before").body);
  });
});
