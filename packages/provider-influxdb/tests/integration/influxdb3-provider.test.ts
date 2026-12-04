/**
 * The record on the `influxdb3` engine (SQL), end to end over the captures (InfluxDB spec 5.2, 6.2, 7): the legacy
 * integration test's titles, replayed through the served record (`served.ts`).
 *
 * The real route-table client (`client.ts`), the record's open, object surface, query pipeline, result shaping and
 * error table all run; only the server is fake. The fake is the recording transport of `tests/helpers/transport.ts`,
 * which the implementation is built over, so every request goes through the client's route table and the SDK
 * transport's seam and is answered from what the seeded server answered. `mock.module()` is not used.
 *
 * The answers were captured on 2026-10-04 (`tests/fixtures/influxdb/manifest.json`) by tests/live/influxdb-evidence.ts,
 * Studio's then and the package's since the switch, from the `influxdb3` service of Studio's `database-compose.yml`
 * seeded by tests/fixtures/docker/influxdb/seed.sh:
 * influxdb:3.12.0-core@sha256:624d69bca6bf6fb174aca5a974e1d96e5c5486994e6ae35bc9b4fe02b9520076.
 *
 * A request is answered by what it asks, not by its position, because the surface check decides its own reads. What
 * is BUILT rather than captured: the table listing, which `sql-tables` read with no `WHERE` (its six `iox` rows, the
 * ones `table_schema = 'iox'` keeps, are what the record's listing answers), and the column listings of the tables
 * other than `home` and the hostile one, answered with `home`'s. The token is made at run time.
 *
 * Studio's own tools over the engine (MCP's `run_read_query`, the generators) are not the package's: they stay with
 * Studio's tests until the engine's switch. The windowed preview those generators write from the manifest's SQL
 * statement facts is composed here by the forms the SDK documents for them (tests/helpers/sql-statements.ts).
 */
import { describe, expect, test } from "bun:test";
import { buildInfluxConnectionOptions } from "../../src/connection-options";
import { createInfluxClient } from "../../src/client";
import { INFLUX_ERROR_SENTENCES } from "../../src/errors";
import { InfluxFailure, QueryError, RefusedBeforeSendError } from "../../src/kinds";
import { SQL_ROUTES } from "../../src/routes";
import { evaluateInfluxSql } from "../../src/sql-policy";
import { passThroughEgress } from "../helpers/egress";
import {
  type InfluxCapture,
  loadInfluxCapture,
  loadInfluxManifest,
  loadWriteRefusalCaptures,
} from "../helpers/fixtures";
import { assertObjectSurface } from "../helpers/object-surface";
import { AGENT_STATEMENTS, implOver, type Opening, served, servedProvider } from "../helpers/served";
import { windowedPreview } from "../helpers/sql-statements";
import { type RecordedInfluxRequest, recordingInfluxTransport } from "../helpers/transport";

const S = INFLUX_ERROR_SENTENCES as unknown as Record<string, string & ((...parts: string[]) => string)>;

/** A stand-in made at run time: a credential in a test is never a literal. */
const token = crypto.randomUUID();

const CONNECTION = { host: "127.0.0.1", port: 8181, password: token, database: "home" } as const;

const capture = (name: string): InfluxCapture => loadInfluxCapture("3.12.0-core", name);

const LISTING_Q =
  "SELECT table_name FROM information_schema.tables WHERE table_schema = 'iox' ORDER BY table_name LIMIT 2001";
const SCHEMA_PREFIX = "SELECT key, data_type FROM system.influxdb_schema WHERE measurement = ";

/** The `iox` rows of `sql-tables`, as the listing's `WHERE table_schema = 'iox'` answers them. */
function ioxListing(): InfluxCapture {
  const tables = capture("sql-tables");
  const rows = tables.body
    .split("\n")
    .filter((line) => line.includes('"table_schema":"iox"'))
    .map((line) => `${JSON.stringify({ table_name: JSON.parse(line).table_name })}\n`);
  return { ...tables, name: "built", body: rows.join("") };
}

const IOX_TABLES = ["edge", "edge cases,m", "home", "numbers", "sparse", 'we"ird name;x'];

/** The seeded server: each request answered by the capture of what it asks, `/ping` by `ping-auth`. */
function recordedServer(extra: Readonly<Record<string, InfluxCapture>> = {}, opening: Opening = {}) {
  const answer = (request: RecordedInfluxRequest): InfluxCapture => {
    const path = new URL(request.url).pathname;
    if (path === "/ping") return capture("ping-auth");
    if (path === "/api/v3/configure/database") return capture("sql-databases");
    const { q } = JSON.parse(request.body as string) as { q: string };
    if (Object.hasOwn(extra, q)) return extra[q];
    if (q === LISTING_Q) return ioxListing();
    if (q === (capture("sql-schema-hostile").request.body as { q: string }).q) return capture("sql-schema-hostile");
    if (q.startsWith(SCHEMA_PREFIX)) return { ...capture("sql-schema-home"), name: "built" };
    throw new Error(`no capture answers ${q}`);
  };
  const wire = recordingInfluxTransport(Array.from({ length: 200 }, () => answer));
  const provider = servedProvider(
    { engine: "influxdb3", ...opening, connection: CONNECTION },
    served(implOver(wire.factory)),
  );
  return { provider, wire };
}

const body = (request: RecordedInfluxRequest): { db: string; q: string; format: string } =>
  JSON.parse(request.body as string);

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

test("the header names the image and the date the manifest records", () => {
  expect(
    loadInfluxManifest()
      .versions.filter((entry) => entry.version === "3.12.0-core")
      .map((entry) => `${entry.image} ${entry.capturedAt}`),
  ).toEqual([
    "influxdb:3.12.0-core@sha256:624d69bca6bf6fb174aca5a974e1d96e5c5486994e6ae35bc9b4fe02b9520076 2026-10-04",
  ]);
});

describe("InfluxDB 3.12.0 Core, replayed", () => {
  test("connect reads /ping and the listing; the object surface meets the fleet's contract", async () => {
    const { provider, wire } = recordedServer();
    await provider.connect();
    expect(wire.requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/ping",
      "/api/v3/configure/database",
    ]);
    await assertObjectSurface(provider, {
      engine: "influxdb3",
      containers: [],
      container: [],
      kinds: { table: IOX_TABLES.length },
      sampleObject: { path: ["home"], kind: "table" },
    });
    const sent = wire.requests.filter((request) => request.body !== undefined).map(body);
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.db).toBe("home");
      expect(evaluateInfluxSql(request.q).allowed).toBe(true);
    }
    expect((await provider.getOverview()).version).toBe("InfluxDB 3 Core 3.12.0, database home");
    await provider.disconnect();
  });

  test("the hostile table describes through its quoted literal", async () => {
    const { provider } = recordedServer();
    await provider.connect();
    const detail = await provider.describeObject(['we"ird name;x'], "table");
    expect(detail.columns.map((column) => column.name)).toEqual(["time", "room", "v"]);
    await provider.disconnect();
  });

  test("the windowed preview of home the stated facts write, with Studio's LIMIT 50, is the text the capture ran, and the record answers its rows", async () => {
    const preview = capture("sql-preview-home");
    const q = (preview.request.body as { q: string }).q;
    // Studio pages the preview by the engine's stated paging, LIMIT n OFFSET m, the first page with no OFFSET.
    expect(`${windowedPreview("home")} LIMIT 50`).toBe(q);
    const { provider, wire } = recordedServer({ [q]: preview });
    await provider.connect();
    const result = await provider.query(q);
    expect(body(wire.requests.at(-1) as RecordedInfluxRequest)).toEqual(
      preview.request.body as { db: string; q: string; format: string },
    );
    expect(result.fields).toEqual(["co", "hum", "room", "temp", "time"]);
    expect(result.rows.length).toBeGreaterThan(0);
    await provider.disconnect();
  });

  test("sql-edge: integers beyond 2^53 are exact strings, timestamps keep their nanoseconds", async () => {
    const edge = capture("sql-edge");
    const q = (edge.request.body as { q: string }).q;
    const { provider } = recordedServer({ [q]: edge });
    await provider.connect();
    const result = await provider.query(q);
    const byKind = (kind: string) => result.rows.filter((row) => row.kind === kind)[0];
    expect(byKind("int64-max").v).toBe("9223372036854775807");
    expect(byKind("above-2-53").v).toBe("9007199254740993");
    expect(byKind("above-2-53").time).toBe("2022-01-01T08:00:00.000000003");
    await provider.disconnect();
  });

  test("sql-sparse: the columns are the ordered union of the keys, and a missing key is null", async () => {
    const sparse = capture("sql-sparse");
    const q = (sparse.request.body as { q: string }).q;
    const { provider } = recordedServer({ [q]: sparse });
    await provider.connect();
    const result = await provider.query(q);
    expect(result.fields).toEqual(["a", "b", "id", "time", "c"]);
    expect(result.rows[1]).toEqual({ a: 3, b: null, id: "r2", time: "2022-01-01T08:00:01", c: null });
    await provider.disconnect();
  });

  test("an empty column name reaches the grid as (No column name)", async () => {
    // The body is what 3.12 Core answered on 2026-10-07 for `SELECT 1 AS ""`, put behind a captured statement.
    const sparse = capture("sql-sparse");
    const q = (sparse.request.body as { q: string }).q;
    const { provider } = recordedServer({ [q]: { ...sparse, name: "built", body: '{"":1}\n' } });
    await provider.connect();
    const result = await provider.query(q);
    expect(result.fields).toEqual(["(No column name)"]);
    expect(result.rows).toEqual([{ "(No column name)": 1 }]);
    await provider.disconnect();
  });

  test("a line naming a column twice is refused with the column's name, never shown a column short", async () => {
    // The body is what 3.12 Core answered on 2026-10-07 for `SELECT c1.usage, c2.usage FROM cpu c1 CROSS JOIN cpu
    // c2`, put behind a captured statement so the request the record builds is one the fake answers.
    const sparse = capture("sql-sparse");
    const q = (sparse.request.body as { q: string }).q;
    const { provider } = recordedServer({ [q]: { ...sparse, name: "built", body: '{"usage":1.5,"usage":1.5}\n' } });
    await provider.connect();
    const error = await rejection(provider.query(q));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(S.repeatedColumn("usage"));
    await provider.disconnect();
  });

  test("the error captures are worded by the error table, never shown as rows", async () => {
    const cases: readonly [string, string][] = [
      ["sql-parse-error", S.sqlParse('SQL error: ParserError("Expected: an expression, found: EOF")')],
      ["sql-planning-error", S.sqlPlan("Error during planning: table 'public.iox.nope' not found")],
      ["sql-cross-database", S.crossDatabase("edge.iox.numbers", "home")],
      [
        "sql-schema-error",
        S.sqlRefused(
          "Schema error: No field named nope. Valid fields are home.co, home.hum, home.room, home.temp, home.time.",
        ),
      ],
      ["filelimit-sql", S.fileLimit],
    ];
    const extra = Object.fromEntries(
      cases.map(([name]) => [(capture(name).request.body as { q: string }).q, capture(name)]),
    );
    const { provider } = recordedServer(extra);
    await provider.connect();
    for (const [name, message] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each capture is replayed in turn.
      const error = await rejection(provider.query((capture(name).request.body as { q: string }).q));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(message);
    }
    await provider.disconnect();
  });

  test.each(["sql-truncated", "sql-truncated-mid-line", "sql-truncated-zero"])(
    "E11: %s is the truncation sentence, never a partial result",
    async (name) => {
      const cut = capture(name);
      const q = (cut.request.body as { q: string }).q;
      const { provider } = recordedServer({ [q]: cut });
      await provider.connect();
      const error = await rejection(provider.query(q));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(S.truncated);
      await provider.disconnect();
    },
  );
});

/**
 * The agent read-only profile's boundary, replayed: what 3.12.0 Core answered each write, DDL, COPY, SET, PREPARE and
 * transaction statement sent raw to `query_sql` (tests/live/influxdb3-write-refusals.ts, 2026-10-29). The
 * read policy refuses every one of these texts before sending, so the boundary claim rests on the server's answers:
 * each request is the one the package's client builds for that text, each answer is a planner refusal, and each one
 * reaches an agent read as a statement refusal, never as rows.
 */
describe("InfluxDB 3.12.0 Core's write refusals, replayed", () => {
  const BUDGET = { statementTimeoutMs: 5_000, maxResultRows: 100, maxResultBytes: 65_536 } as const;
  const STATEMENTS = loadWriteRefusalCaptures().filter((entry) => !entry.name.startsWith("write-refusal/token-"));
  const REFUSAL = /^(Error during planning: (DML|DDL|Statement) not supported: |This feature is not implemented: )/;
  const textOf = (entry: InfluxCapture): string => (entry.request.body as { q: string }).q;
  const agent = (extra: Readonly<Record<string, InfluxCapture>>) => recordedServer(extra, { policy: AGENT_STATEMENTS });

  test("43 statements were captured, every one refused by the planner with a 400 or a 405 and no rows", () => {
    expect(STATEMENTS).toHaveLength(43);
    for (const entry of STATEMENTS) {
      expect([400, 405]).toContain(entry.status);
      expect(entry.contentType).toBeNull();
      expect(entry.body).toMatch(REFUSAL);
    }
  });

  test("the captures cover every write and DDL verb the boundary names", () => {
    const verbs = new Set(STATEMENTS.map((entry) => textOf(entry).split(" ")[0]));
    for (const verb of ["INSERT", "CREATE", "DROP", "DELETE", "UPDATE", "COPY", "ALTER", "TRUNCATE", "MERGE", "SET"]) {
      expect(verbs).toContain(verb);
    }
    expect(STATEMENTS.map(textOf)).toContain(
      "CREATE EXTERNAL TABLE libredb_wr_x STORED AS CSV LOCATION '/tmp/libredb-wr.csv'",
    );
  });

  test.each(STATEMENTS.map((entry) => [entry.name, entry] as const))(
    "%s: the request is the one Studio's client builds, and the planner's answer is a statement refusal",
    async (_name, entry) => {
      // The client sends what the capture sent: the policy is the record's, not the client's.
      const wire = recordingInfluxTransport([entry]);
      const options = buildInfluxConnectionOptions({
        engine: "influxdb3",
        connection: CONNECTION,
        refuseWrites: false,
      });
      const client = createInfluxClient(options, SQL_ROUTES, passThroughEgress(), wire.factory);
      const answer = await client.send(
        { route: "query", values: { db: "home", q: textOf(entry) } },
        AbortSignal.timeout(5_000),
      );
      client.close();
      expect(body(wire.requests[0])).toEqual(entry.request.body as { db: string; q: string; format: string });
      expect(answer.status).toBe(entry.status);

      // The record refuses the text itself before sending it.
      expect(evaluateInfluxSql(textOf(entry)).allowed).toBe(false);

      // And an agent read the planner answers this way is refused in the server's own words.
      const { provider } = agent({ "SELECT 1": entry });
      await provider.connect();
      const error = await rejection(provider.queryReadOnly("SELECT 1", BUDGET));
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toContain(entry.body.replace(REFUSAL, "").slice(0, 40));
      await provider.disconnect();
    },
  );

  test("a Core token is an admin token: the token table holds *:*:*, and no route mints a scoped one", () => {
    const tokens = capture("write-refusal/token-permissions");
    expect(tokens.request.body).toEqual({
      db: "_internal",
      q: "SELECT name, permissions FROM system.tokens ORDER BY name",
      format: "jsonl",
    });
    expect(tokens.body).toBe('{"name":"_admin","permissions":"*:*:*"}\n');
    const scoped = capture("write-refusal/token-resource-route");
    expect([scoped.request.path, scoped.status, scoped.body]).toEqual([
      "/api/v3/enterprise/configure/token",
      404,
      "Not found",
    ]);
  });

  test("system.queries is refused with nothing sent, and system.influxdb_schema is read", async () => {
    const schema = capture("sql-schema-home");
    const { provider, wire } = agent({ "SELECT * FROM system.influxdb_schema": schema });
    await provider.connect();
    const sent = wire.requests.length;
    const error = await rejection(provider.queryReadOnly("SELECT * FROM system.queries", BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toContain("system.influxdb_schema");
    expect(wire.requests.length).toBe(sent);
    const result = await provider.queryReadOnly("SELECT * FROM system.influxdb_schema", BUDGET);
    expect(result.rows.length).toBeGreaterThan(0);
    await provider.disconnect();
  });

  test("a statement the read policy refuses is refused before it is sent, in the policy's words", async () => {
    const { provider, wire } = agent({});
    await provider.connect();
    const sent = wire.requests.length;
    const statement = "DELETE FROM home";
    const verdict = evaluateInfluxSql(statement);
    expect(verdict.allowed).toBe(false);
    const error = await rejection(provider.queryReadOnly(statement, BUDGET));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe(verdict.allowed ? "" : verdict.message);
    expect(wire.requests.length).toBe(sent);
    await provider.disconnect();
  });

  test("a row-cut overflow and a cell-budget overflow of a captured answer are each refused, never truncated", async () => {
    const preview = capture("sql-tables");
    const q = (preview.request.body as { q: string }).q;
    const { provider } = agent({ [q]: preview });
    await provider.connect();
    const rows = preview.body.split("\n").filter((line) => line.trim() !== "").length;
    const cut = await rejection(provider.queryReadOnly(q, { ...BUDGET, maxResultRows: rows - 1 }));
    expect(cut.message).toBe(`Read-only execution exceeded the row budget: ${rows} rows > ${rows - 1} allowed`);
    expect((cut as InfluxFailure).kind).toBe("row-budget-refusal");
    await provider.disconnect();

    const wide = `{${Array.from({ length: 125_001 }, (_, column) => `"c${column}":1`).join(",")}}\n`;
    const cells = agent({ [q]: { ...preview, name: "built", body: wide + wide } });
    await cells.provider.connect();
    const overflow = await rejection(cells.provider.queryReadOnly(q, { ...BUDGET, maxResultBytes: 50_000_000 }));
    expect(overflow.message).toBe("Read-only execution exceeded the row budget: 2 rows > 1 allowed");
    expect((overflow as InfluxFailure).kind).toBe("row-budget-refusal");
    await cells.provider.disconnect();
  });
});
