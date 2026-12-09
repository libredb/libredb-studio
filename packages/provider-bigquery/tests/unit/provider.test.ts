/**
 * BigQuery's provider calls over a fake transport.
 *
 * Studio's legacy tests (tests/unit/db/bigquery/provider.test.ts at 99045ca7a), their titles kept but where the port
 * differs: the legacy replaced its transport and credential policy modules with mock.module; this hands the record its
 * transport opener (`bigqueryProviderImpl(openTransport, credentialIo)`) and the credential chain's IO, so no module is
 * mocked, and the real credential policy resolves every password. A refusal is the package's own class, carried as the
 * cause of the provider error the record throws. Dropped with the legacy class: the capabilities (the manifest states
 * them, tests/unit/manifest.test.ts) and the calls on a provider that never connected (the host holds the sessions);
 * the dry run is a statement sent with the execute request field plan, where the legacy read a marker. The
 * bound parameters are refused by Studio's host, so that title runs over the served record. Every token is generated
 * at run time.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type CallContext, encodedRowBytes, type SocketEgress } from "@libredb/provider-sdk/calls";
import type { BigQueryCredentials } from "../../src/credential-policy";
import { AuthenticationError, DatabaseConfigError, QueryError, TimeoutError } from "../../src/errors";
import type { GoogleCredentialIo } from "../../src/google-credentials";
import { bigQueryIdentifier, catalogLimits } from "../../src/objects";
import { renderPlan } from "../../src/plan";
import { type BigQuerySession, bigqueryProviderImpl, jobLocation } from "../../src/provider";
import type { AuthEnv } from "../../src/server-identity-gate";
import {
  BigQueryApiError,
  type BigQueryDatasetRef,
  type BigQueryQueryOptions,
  type BigQueryQueryResult,
  type BigQueryTable,
  type BigQueryTableRef,
  type BigQueryTransport,
} from "../../src/transport";
import { BigQueryTransportFailure } from "../../src/transport-failures";
import { type LegacyView, legacyView, type Opening, served } from "../helpers/served";

function result(over: Partial<BigQueryQueryResult> = {}): BigQueryQueryResult {
  return {
    fields: [],
    rows: [],
    totalBytesProcessed: null,
    totalBytesBilled: null,
    cacheHit: false,
    affectedRows: null,
    executionTimeMs: 1.4,
    ...over,
  };
}

class FakeTransport implements BigQueryTransport {
  calls: { sql: string; options: BigQueryQueryOptions }[] = [];
  listTablesCalls: string[] = [];
  listTablesSignals: (AbortSignal | undefined)[] = [];
  listTablesGate: Promise<void> | null = null;
  getTableCalls: string[] = [];
  closed = false;
  datasets: BigQueryDatasetRef[] = [
    { id: "sales", location: "EU" },
    { id: "logs", location: "EU" },
  ];
  datasetsError: unknown = null;
  tables: Record<string, BigQueryTableRef[]> = {
    sales: [
      { id: "orders", type: "TABLE" },
      { id: "v_orders", type: "VIEW" },
      { id: "mv_orders", type: "MATERIALIZED_VIEW" },
      { id: "broken", type: "TABLE" },
    ],
  };
  tablesError: unknown = null;
  onQuery: (sql: string, options: BigQueryQueryOptions) => Promise<BigQueryQueryResult> = async () => result();

  async query(sql: string, options: BigQueryQueryOptions): Promise<BigQueryQueryResult> {
    this.calls.push({ sql, options });
    return this.onQuery(sql, options);
  }
  async listDatasets(): Promise<BigQueryDatasetRef[]> {
    if (this.datasetsError) throw this.datasetsError;
    return this.datasets;
  }
  async listTables(dataset: string, signal?: AbortSignal): Promise<BigQueryTableRef[]> {
    this.listTablesCalls.push(dataset);
    this.listTablesSignals.push(signal);
    if (this.listTablesGate) await this.listTablesGate;
    if (this.tablesError) throw this.tablesError;
    return this.tables[dataset] ?? [];
  }
  async getTable(dataset: string, table: string): Promise<BigQueryTable> {
    this.getTableCalls.push(`${dataset}.${table}`);
    if (table === "broken") throw new BigQueryApiError(404, "notFound", "gone");
    return {
      fields: [
        { name: "id", type: "INT64", mode: "REQUIRED" },
        { name: "tags", type: "STRING", mode: "REPEATED" },
        { name: "addr", type: "RECORD", fields: [{ name: "city", type: "STRING" }] },
      ],
    };
  }
  close(): void {
    this.closed = true;
  }
}

let fake = new FakeTransport();
const createCalls: [string, BigQueryCredentials, SocketEgress | undefined, SocketEgress | undefined, AuthEnv][] = [];

/** The credential chain's IO: the open's environment snapshot, and no ADC file anywhere. */
const noAdcFile = (env: AuthEnv): GoogleCredentialIo => ({
  env,
  readFile: () => {
    throw Object.assign(new Error("absent"), { code: "ENOENT" });
  },
  homeDir: () => "/nowhere",
  platform: "linux",
});

const impl = bigqueryProviderImpl((...args) => {
  createCalls.push(args);
  return fake;
}, noAdcFile);

/** A pasted access token, generated at run time. */
const pastedToken = () => `ya29.${randomUUID()}`;
let token = pastedToken();

const base = (): Record<string, string> => ({ database: "my-proj", schema: "sales", password: token });
const opened: LegacyView[] = [];

function view(over: Record<string, string | undefined> = {}, opening: Omit<Opening, "connection"> = {}): LegacyView {
  const connection = Object.fromEntries(
    Object.entries({ ...base(), ...over }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const provider = legacyView(impl, { ...opening, connection });
  opened.push(provider);
  return provider;
}

async function connected(over: Record<string, string | undefined> = {}, opening: Omit<Opening, "connection"> = {}) {
  const provider = view(over, opening);
  await provider.connect();
  return provider;
}

const sessionOf = (provider: LegacyView) => provider.handle() as BigQuerySession;

/** Answers the region INFORMATION_SCHEMA catalog reads. */
function catalogQueries(sql: string): Promise<BigQueryQueryResult> | null {
  if (sql.includes(".TABLES")) {
    return Promise.resolve(
      result({
        rows: [
          { table_schema: "sales", table_name: "orders", table_type: "BASE TABLE" },
          { table_schema: "sales", table_name: "v_orders", table_type: "VIEW" },
          { table_schema: "sales", table_name: "mv_orders", table_type: "MATERIALIZED VIEW" },
          { table_schema: "orphan", table_name: "x", table_type: "BASE TABLE" },
        ],
      }),
    );
  }
  if (sql.includes(".COLUMNS")) {
    return Promise.resolve(
      result({
        rows: [
          { table_schema: "sales", table_name: "orders", column_name: "id", data_type: "INT64", is_nullable: "NO" },
          { table_schema: "sales", table_name: "orders", column_name: "note", data_type: "STRING", is_nullable: "YES" },
        ],
      }),
    );
  }
  return null;
}

beforeEach(() => {
  fake = new FakeTransport();
  createCalls.length = 0;
  token = pastedToken();
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((provider) => provider.disconnect()));
});

describe("construction and metadata", () => {
  test("a missing project id is a config error", async () => {
    const error = await view({ database: "" })
      .connect()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toBe("BigQuery requires a project id in the database field");
    expect(createCalls).toHaveLength(0);
  });

  test("backtick quoting escapes a backtick and a backslash", () => {
    expect(bigQueryIdentifier("a`b\\c")).toBe("`a\\`b\\\\c`");
  });

  test("jobLocation prefers the default dataset, else the majority", () => {
    const ds = [
      { id: "a", location: "US" },
      { id: "b", location: "EU" },
      { id: "c", location: "EU" },
    ];
    expect(jobLocation(ds, "a")).toBe("US");
    expect(jobLocation(ds)).toBe("EU");
    expect(jobLocation([])).toBeUndefined();
  });
});

describe("connect / disconnect", () => {
  test("detects the location and probes with it", async () => {
    const provider = await connected();
    const [project, creds, egress, metadataEgress, env] = createCalls[0];
    expect(project).toBe("my-proj");
    expect(creds).toEqual({ type: "access_token", token });
    expect(egress).toBeDefined();
    // The open's context holds no metadata egress service, so the transport is handed none.
    expect(metadataEgress).toBeUndefined();
    expect(env).toEqual({});
    expect(fake.calls[0].sql).toBe("SELECT 1");
    expect(fake.calls[0].options.location).toBe("EU");
    expect(provider.isConnected()).toBe(true);
    await provider.disconnect();
    expect(fake.closed).toBe(true);
    expect(provider.isConnected()).toBe(false);
  });

  test("no datasets: probe sent without a location", async () => {
    fake.datasets = [];
    await connected();
    expect(fake.calls[0].options.location).toBeUndefined();
  });

  test("a keyless connection a user created is refused; an operator-seeded one uses the server's credentials", async () => {
    const error = await view({ password: " " })
      .connect()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain("only for operator-seeded connections");
    expect(createCalls).toHaveLength(0);
    const seeded = await connected(
      { password: undefined },
      { policy: { managed: true }, env: { BIGQUERY_SERVER_CREDENTIALS: "true" } },
    );
    expect(seeded.isConnected()).toBe(true);
    expect(createCalls[0][1]).toEqual({ type: "metadata", host: "metadata.google.internal" });
    expect(createCalls[0][4]).toEqual({ BIGQUERY_SERVER_CREDENTIALS: "true" });
  });

  test("a datasets listing the principal may not read leaves the location to BigQuery", async () => {
    fake.datasetsError = new BigQueryApiError(403, "accessDenied", "no datasets.list");
    const provider = await connected();
    expect(provider.isConnected()).toBe(true);
    expect(fake.calls[0].options.location).toBeUndefined();
  });

  test("an authentication failure from the token source still fails the connect", async () => {
    fake.datasetsError = new AuthenticationError("token refused");
    await expect(view().connect()).rejects.toBeInstanceOf(AuthenticationError);
    expect(fake.calls).toHaveLength(0);
  });

  test("401 maps to AuthenticationError and closes the transport", async () => {
    fake.datasetsError = new BigQueryApiError(401, null, "bad token");
    await expect(view().connect()).rejects.toBeInstanceOf(AuthenticationError);
    expect(fake.closed).toBe(true);
  });

  test("accessDenied is a permission problem, a QueryError", async () => {
    fake.onQuery = async () => {
      throw new BigQueryApiError(403, "accessDenied", "nope");
    };
    const error = await view()
      .connect()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QueryError);
    expect(error).not.toBeInstanceOf(AuthenticationError);
  });

  test("other API errors map to QueryError", async () => {
    fake.onQuery = async () => {
      throw new BigQueryApiError(400, "invalid", "bad");
    };
    await expect(view().connect()).rejects.toBeInstanceOf(QueryError);
  });

  test("a transport timeout maps to TimeoutError", async () => {
    fake.onQuery = async () => {
      throw new BigQueryTransportFailure("timeout", "timed out");
    };
    await expect(view().connect()).rejects.toBeInstanceOf(TimeoutError);
  });

  test("a plain error leaves as itself, never dressed up as BigQuery's answer", async () => {
    const plain = new Error("boom");
    fake.onQuery = async () => {
      throw plain;
    };
    expect(
      await view()
        .connect()
        .catch((e: unknown) => e),
    ).toBe(plain);
  });

  test("each step of the open is bounded by the statement timeout plus the client grace", async () => {
    const timeouts = spyOn(AbortSignal, "timeout");
    let bounds: number[];
    try {
      await connected({}, { statementTimeoutMs: 7_000 });
      bounds = timeouts.mock.calls.map(([ms]) => ms);
    } finally {
      timeouts.mockRestore();
    }
    expect(fake.calls[0].options.jobTimeoutMs).toBe(7_000);
    // The datasets listing and the probe, each 7 s plus the 5 s grace.
    expect(bounds.filter((ms) => ms === 12_000)).toHaveLength(2);
  });

  test("a call without the egress service is refused by name before any transport", async () => {
    const error = await view({}, { socketEgress: null })
      .connect()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect((error as Error).message).toContain("carries no socket egress service");
    expect(createCalls).toHaveLength(0);
  });
});

describe("query", () => {
  test("refuses parameters", async () => {
    const provider = legacyView(served(impl), { connection: base() });
    opened.push(provider);
    await provider.connect();
    const before = fake.calls.length;
    const error = await provider.query("SELECT ?", [1]).catch((e: unknown) => e);
    expect((error as Error).name).toBe("CallRefusalError");
    expect(fake.calls).toHaveLength(before);
  });

  test("result with column types and a billed warning", async () => {
    const provider = await connected();
    fake.onQuery = async () =>
      result({
        fields: [
          { name: "id", type: "INT64" },
          { name: "s", type: "RECORD", mode: "REPEATED", fields: [{ name: "x", type: "STRING" }] },
          { name: "e", type: "RECORD", fields: [] },
        ],
        rows: [
          { id: 1, s: [], e: null },
          { id: 2, s: [], e: null },
        ],
        totalBytesProcessed: 1024,
        totalBytesBilled: 10485760,
      });
    const r = await provider.query("SELECT * FROM t");
    expect(fake.calls.at(-1)?.options.defaultDataset).toBe("sales");
    expect(fake.calls.at(-1)?.options.location).toBe("EU");
    expect(fake.calls.at(-1)?.options.dryRun).toBeUndefined();
    expect(fake.calls.at(-1)?.options.maxRows).toBe(100_000);
    expect(r.rowCount).toBe(2);
    expect(r.columnTypes).toEqual({ id: "INT64", s: "ARRAY<STRUCT<x STRING>>", e: "RECORD" });
    expect(r.warnings?.[0].message).toContain("billed");
    expect(r.warnings?.[0].message).not.toContain("cache hit");
  });

  test("cache hit, no billed bytes", async () => {
    const provider = await connected({ schema: undefined });
    fake.onQuery = async () => result({ totalBytesProcessed: 0, cacheHit: true });
    const r = await provider.query("SELECT 1");
    expect(fake.calls.at(-1)?.options.defaultDataset).toBeUndefined();
    expect(r.warnings?.[0].message).toContain("(cache hit)");
    expect(r.warnings?.[0].message).not.toContain("billed");
    expect(r.columnTypes).toBeUndefined();
  });

  test("no warning without processed bytes; DML affected rows; no location", async () => {
    fake.datasets = [];
    const provider = await connected();
    // BigQuery sends the table's schema with a DML answer.
    fake.onQuery = async () => result({ affectedRows: 7, fields: [{ name: "id", type: "INTEGER" }] });
    const r = await provider.query("DELETE FROM t WHERE true");
    expect(fake.calls.at(-1)?.options.location).toBeUndefined();
    expect(r.rowCount).toBe(7);
    expect(r.fields).toEqual([]);
    expect(r.columnTypes).toBeUndefined();
    expect(r.warnings).toBeUndefined();
  });

  test("errors are mapped", async () => {
    const provider = await connected();
    fake.onQuery = async () => {
      throw new BigQueryApiError(400, "invalidQuery", "Syntax error");
    };
    await expect(provider.query("SELEC")).rejects.toBeInstanceOf(QueryError);
  });

  test("a statement sent with plan runs as a dry-run job and answers the bytes it would process", async () => {
    const provider = await connected();
    fake.onQuery = async () => result({ totalBytesProcessed: 1073741824, totalBytesBilled: 0 });
    const ctx: CallContext = {
      deadline: Date.now() + 30_000,
      signal: new AbortController().signal,
      env: { get: () => undefined },
    };
    const statement = "UPDATE t SET a = 1 WHERE true";
    const answer = await impl.console.execute(
      sessionOf(provider),
      { statement, page: { unlimited: true }, plan: true },
      ctx,
    );

    // The statement as written, as one dry-run job: nothing runs, nothing is billed.
    expect(fake.calls.at(-1)?.sql).toBe(statement);
    expect(fake.calls.at(-1)?.options.dryRun).toBe(true);
    const [source] = answer.results;
    if (source === undefined) throw new Error("a dry run answered no result");
    expect(source.columns).toEqual([{ name: "bytes_processed" }, { name: "bytes_processed_human" }]);
    const batch = await source.next({ maxRows: 10, maxBytes: 1024 * 1024, measure: encodedRowBytes });
    await source.close();
    expect(batch.rows).toEqual([[1073741824, "1 GB"]]);
    expect(answer.warnings).toEqual([]);

    // The row it answers is drawn by the package's renderer, keyed by the result's column names as Studio hands it, and
    // the plan's processed amount is the words the dry run answered.
    const rows = batch.rows.map((row) => Object.fromEntries(source.columns.map((column, i) => [column.name, row[i]])));
    const plan = renderPlan("bigquery-dryrun", rows);
    expect(plan?.root?.label).toBe("Dry run: 1 GB would be processed");
    expect(plan?.processed).toBe("1 GB");

    // A statement sent without plan runs as before.
    await provider.query("SELECT 1");
    expect(fake.calls.at(-1)?.options.dryRun).toBeUndefined();
  });

  test("a statement's job runs under the statement timeout the open was handed", async () => {
    const provider = await connected({}, { statementTimeoutMs: 9_000 });
    await provider.query("SELECT 2");
    expect(fake.calls.at(-1)?.options.jobTimeoutMs).toBe(9_000);
  });
});

describe("object surface via INFORMATION_SCHEMA", () => {
  test("containers, counts, objects and bulk columns", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => catalogQueries(sql) ?? result();

    expect(await provider.listContainers(["x"])).toEqual([]);
    expect(await provider.listContainers()).toEqual([
      { path: ["logs"], name: "logs", level: 0, isSessionDefault: false },
      { path: ["sales"], name: "sales", level: 0, isSessionDefault: true },
    ]);
    expect(await provider.listContainers([])).toHaveLength(2);

    expect(await provider.countObjects(["sales"])).toEqual({
      table: { count: 1 },
      view: { count: 1 },
      materialized_view: { count: 1 },
    });
    expect(await provider.countObjects(["logs"])).toEqual({
      table: { count: 0 },
      view: { count: 0 },
      materialized_view: { count: 0 },
    });
    // A dataset the catalog does not know (created within its TTL) is answered over REST.
    expect(await provider.countObjects(["nowhere"])).toEqual({
      table: { count: 0 },
      view: { count: 0 },
      materialized_view: { count: 0 },
    });

    expect(await provider.listObjects(["sales"], "view")).toEqual([
      { path: ["sales", "v_orders"], name: "v_orders", kind: "view" },
    ]);

    const batch = await provider.describeObjects(["sales"], "table");
    expect(batch.details[0].columns).toEqual([
      { name: "id", type: "INT64", nullable: false, isPrimary: false },
      { name: "note", type: "STRING", nullable: true, isPrimary: false },
    ]);
    expect(batch.truncated).toBeUndefined();

    const views = await provider.describeObjects(["sales"], "view", 5);
    expect(views.details[0].columns).toEqual([]);

    // The catalog is read once (2 region queries) and cached.
    expect(fake.calls.filter((c) => c.sql.includes("INFORMATION_SCHEMA")).length).toBe(2);
    expect(fake.listTablesCalls).toEqual(["nowhere"]);
  });

  test("DDL drops the catalog and table lists; a plain read does not", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => catalogQueries(sql) ?? result();
    await provider.listObjects(["sales"], "table");
    await provider.query("SELECT 1");
    await provider.listObjects(["sales"], "table");
    expect(fake.calls.filter((c) => c.sql.includes(".TABLES")).length).toBe(1);
    await provider.query("CREATE TABLE x (a INT64)");
    await provider.listObjects(["sales"], "table");
    expect(fake.calls.filter((c) => c.sql.includes(".TABLES")).length).toBe(2);
    await provider.disconnect();
    await provider.connect();
    await provider.listObjects(["sales"], "table");
    expect(fake.calls.filter((c) => c.sql.includes(".TABLES")).length).toBe(3);
  });

  test("one unreadable region falls back to REST for its datasets only", async () => {
    fake.datasets = [
      { id: "sales", location: "EU" },
      { id: "us_data", location: "US" },
    ];
    fake.tables.us_data = [{ id: "u", type: "TABLE" }];
    const provider = await connected();
    fake.onQuery = async (sql) => {
      if (sql.includes("region-us")) throw new BigQueryApiError(403, "accessDenied", "no");
      return catalogQueries(sql) ?? result();
    };
    expect((await provider.listObjects(["sales"], "table")).map((o) => o.name)).toEqual(["orders"]);
    expect((await provider.listObjects(["us_data"], "table")).map((o) => o.name)).toEqual(["u"]);
    expect(fake.listTablesCalls).toEqual(["us_data"]);
    expect((await provider.describeObjects(["us_data"], "table")).details[0].columns).toHaveLength(3);
  });

  test("a catalog where every region failed is cached for a minute, not five", async () => {
    const provider = await connected();
    let fail = true;
    fake.onQuery = async (sql) => {
      if (fail) throw new Error("transient");
      return catalogQueries(sql) ?? result();
    };
    const now = spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const catalogReads = () => fake.calls.filter((c) => c.sql.includes("INFORMATION_SCHEMA")).length;
      await provider.listObjects(["sales"], "table");
      expect(fake.listTablesCalls).toEqual(["sales"]);
      expect(catalogReads()).toBe(2);
      fail = false;
      now.mockReturnValue(1_000_000 + 30_001);
      await provider.listObjects(["sales"], "table");
      expect(fake.listTablesCalls).toEqual(["sales", "sales"]);
      expect(catalogReads()).toBe(2);
      now.mockReturnValue(1_000_000 + 60_001);
      await provider.listObjects(["sales"], "table");
      expect(catalogReads()).toBe(4);
      expect(fake.listTablesCalls).toEqual(["sales", "sales"]);
    } finally {
      now.mockRestore();
    }
  });

  test("a region over the row cap is treated as unread, not truncated", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => catalogQueries(sql) ?? result();
    const original = catalogLimits.maxRows;
    catalogLimits.maxRows = 3;
    try {
      await provider.listObjects(["sales"], "table");
    } finally {
      catalogLimits.maxRows = original;
    }
    expect(fake.calls.find((c) => c.sql.includes(".TABLES"))?.options.maxRows).toBe(4);
    expect(fake.listTablesCalls).toEqual(["sales"]);
  });

  test("catalog expires after its TTL", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => catalogQueries(sql) ?? result();
    const now = spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      await provider.listObjects(["sales"], "table");
      now.mockReturnValue(1_000_000 + 5 * 60_000 + 1);
      await provider.listObjects(["sales"], "table");
    } finally {
      now.mockRestore();
    }
    expect(fake.calls.filter((c) => c.sql.includes(".TABLES")).length).toBe(2);
  });

  test("truncation by limit", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => catalogQueries(sql) ?? result();
    fake.tables.sales = [];
    const batch = await provider.describeObjects(["sales"], "table", 1);
    expect(batch.details).toHaveLength(1);
    expect(batch.truncated).toBeUndefined();
  });

  test("bad limits are refused", async () => {
    const provider = await connected();
    await expect(provider.describeObjects(["sales"], "table", 0)).rejects.toBeInstanceOf(QueryError);
    await expect(provider.describeObjects(["sales"], "table", 1.5)).rejects.toBeInstanceOf(QueryError);
  });

  test("unknown kind and bad container shape", async () => {
    const provider = await connected();
    await expect(provider.listObjects(["sales"], "index")).rejects.toBeInstanceOf(QueryError);
    await expect(provider.listObjects(["a", "b"], "table")).rejects.toThrow(
      'A BigQuery container path is [dataset], received ["a","b"]',
    );
  });

  test("listContainers maps transport errors", async () => {
    const provider = await connected();
    fake.datasetsError = new BigQueryApiError(401, null, "expired");
    await expect(provider.listContainers()).rejects.toBeInstanceOf(AuthenticationError);
  });

  test("listContainers orders the datasets by UTF-16 code unit, whatever order the API lists them in", async () => {
    // Code unit order puts capitals before "_" and "_" before lower case, and compares digits one by one, where a
    // locale-aware order would not.
    fake.datasets = ["sales", "a9", "_raw", "a10", "Logs"].map((id) => ({ id, location: "EU" }));
    const provider = await connected();
    expect(await provider.listContainers()).toEqual(
      ["Logs", "_raw", "a10", "a9", "sales"].map((id) => ({
        path: [id],
        name: id,
        level: 0,
        isSessionDefault: id === "sales",
      })),
    );
  });
});

describe("object surface via REST fallback", () => {
  async function restProvider() {
    const provider = await connected();
    fake.onQuery = async (sql) => {
      if (sql.includes("INFORMATION_SCHEMA")) throw new BigQueryApiError(403, "accessDenied", "no");
      return result();
    };
    return provider;
  }

  test("counts and lists from tables.list, cached for its TTL", async () => {
    const provider = await restProvider();
    const now = spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      expect(await provider.countObjects(["sales"])).toEqual({
        table: { count: 2 },
        view: { count: 1 },
        materialized_view: { count: 1 },
      });
      expect((await provider.listObjects(["sales"], "materialized_view")).map((o) => o.name)).toEqual(["mv_orders"]);
      expect(fake.listTablesCalls).toEqual(["sales"]);
      now.mockReturnValue(1_000_000 + 30_001);
      await provider.listObjects(["sales"], "table");
      expect(fake.listTablesCalls).toEqual(["sales", "sales"]);
    } finally {
      now.mockRestore();
    }
  });

  test("a cached listing is answered before the catalog is consulted", async () => {
    const provider = await restProvider();
    await provider.countObjects(["sales"]);
    (sessionOf(provider).catalog as unknown as { catalogCache: unknown }).catalogCache = null;
    const before = fake.calls.length;
    await provider.countObjects(["sales"]);
    expect(fake.calls.length).toBe(before);
    expect(fake.listTablesCalls).toEqual(["sales"]);
  });

  test("a shared listing runs on its own deadline: one caller's abort fails only that caller", async () => {
    const provider = await restProvider();
    await provider.countObjects(["logs"]); // reads the (null) catalog once
    let open!: () => void;
    fake.listTablesGate = new Promise((resolve) => {
      open = resolve;
    });
    const catalog = sessionOf(provider).catalog;
    const short = new AbortController();
    const first = catalog.listTables("sales", short.signal);
    const second = catalog.listTables("sales", new AbortController().signal);
    await Promise.resolve();
    short.abort(new Error("caller gone"));
    expect(await first.catch((error: unknown) => (error as Error).message)).toBe("caller gone");
    open();
    expect(await second).toHaveLength(4);
    expect(fake.listTablesCalls).toEqual(["logs", "sales"]);
    expect(fake.listTablesSignals.at(-1)).not.toBe(short.signal);
    const aborted = AbortSignal.abort(new Error("already gone"));
    expect(await catalog.listTables("sales", aborted).catch((error: unknown) => (error as Error).message)).toBe(
      "already gone",
    );
  });

  test("a failed listing is unavailable and not cached", async () => {
    const provider = await restProvider();
    fake.tablesError = new Error("rate limited");
    expect(await provider.countObjects(["sales"])).toEqual({
      table: { unavailable: "rate limited" },
      view: { unavailable: "rate limited" },
      materialized_view: { unavailable: "rate limited" },
    });
    fake.tablesError = "plain";
    expect((await provider.countObjects(["sales"])).table).toEqual({ unavailable: "plain" });
    fake.tablesError = null;
    expect((await provider.countObjects(["sales"])).table).toEqual({ count: 2 });
  });

  test("describeObject reads the REST schema", async () => {
    const provider = await restProvider();
    const detail = await provider.describeObject(["sales", "orders"], "table");
    expect(detail.columns).toEqual([
      { name: "id", type: "INT64", nullable: false, isPrimary: false },
      { name: "tags", type: "ARRAY<STRING>", nullable: true, isPrimary: false },
      { name: "addr", type: "STRUCT<city STRING>", nullable: true, isPrimary: false },
    ]);
    await expect(provider.describeObject(["sales"], "table")).rejects.toThrow(
      'A BigQuery "table" path is [dataset, name], received ["sales"]',
    );
    await expect(provider.describeObject(["sales", "x"], "nope")).rejects.toBeInstanceOf(QueryError);
  });

  test("describeObjects: per-table failure keeps the batch, limit truncates", async () => {
    const provider = await restProvider();
    const batch = await provider.describeObjects(["sales"], "table");
    expect(batch.details.map((d) => [d.path[1], d.columns.length])).toEqual([
      ["broken", 0],
      ["orders", 3],
    ]);
    const bounded = await provider.describeObjects(["sales"], "table", 1);
    expect(bounded.details).toHaveLength(1);
    expect(bounded.truncated?.limit).toBe(1);
    expect(bounded.truncated?.reason).toBe("the bulk column read was bounded at 1 object by its caller");
    const none = await provider.describeObjects(["logs"], "table");
    expect(none.details).toEqual([]);
  });
});

describe("monitoring", () => {
  function monitoringAnswers(sql: string): Promise<BigQueryQueryResult> {
    if (sql.includes("COUNTIF(cache_hit)")) return Promise.resolve(result({ rows: [{ total: 3600, cached: 900 }] }));
    if (sql.includes("GROUP BY query"))
      return Promise.resolve(
        result({
          rows: [
            { query: "SELECT 1", calls: 2, total_ms: 100, min_ms: 40, max_ms: 60 },
            { query: "SELECT 2", calls: 0 },
          ],
        }),
      );
    if (sql.includes("state != 'DONE'"))
      return Promise.resolve(
        result({
          rows: [
            {
              job_id: "j1",
              user_email: "a@b",
              state: "RUNNING",
              query: "SELECT 3",
              start_time: "2026-01-01T00:00:00Z",
              ms: 2500,
            },
            { job_id: "j2", state: "PENDING" },
          ],
        }),
      );
    if (sql.includes("total_rows"))
      return Promise.resolve(
        result({
          rows: [
            { table_schema: "sales", table_name: "orders", total_rows: 10, total_logical_bytes: 2048 },
            { table_schema: "sales", table_name: "empty" },
          ],
        }),
      );
    if (sql.includes("GROUP BY table_schema"))
      return Promise.resolve(
        result({
          rows: [
            { table_schema: "sales", tables: 2, bytes: 4096 },
            { table_schema: "logs", tables: 1 },
          ],
        }),
      );
    return Promise.resolve(result());
  }

  const monitoringCacheOf = (provider: LegacyView) =>
    (sessionOf(provider).monitoring as unknown as { cache: Map<string, unknown> }).cache;

  test("reads every panel from the region INFORMATION_SCHEMA", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => monitoringAnswers(sql);

    expect(await provider.getOverview()).toMatchObject({
      version: "BigQuery (EU)",
      databaseSize: "4 KB",
      databaseSizeBytes: 4096,
      tableCount: 3,
    });
    expect(fake.calls.at(-1)?.sql).toContain("`region-eu`.INFORMATION_SCHEMA.TABLE_STORAGE");
    expect(fake.calls.at(-1)?.sql).toContain("project_id = 'my-proj'");

    expect(await provider.getPerformanceMetrics()).toEqual({ cacheHitRatio: 25, queriesPerSecond: 1 });

    const slow = await provider.getSlowQueries({ limit: 5000 });
    expect(slow[0]).toEqual({
      query: "SELECT 1",
      calls: 2,
      totalTime: 100,
      avgTime: 50,
      minTime: 40,
      maxTime: 60,
      rows: 0,
    });
    expect(slow[1]).toMatchObject({ calls: 0, totalTime: 0, avgTime: 0, minTime: 0, maxTime: 0 });
    expect(fake.calls.at(-1)?.sql).toContain("LIMIT 200");
    await provider.getSlowQueries();

    const sessions = await provider.getActiveSessions({ limit: 0 });
    expect(sessions[0]).toMatchObject({
      pid: "j1",
      user: "a@b",
      database: "my-proj",
      state: "running",
      query: "SELECT 3",
      duration: "3s",
      durationMs: 2500,
    });
    expect(sessions[0].queryStart).toBeInstanceOf(Date);
    expect(sessions[1]).toMatchObject({ user: "", query: "", durationMs: 0 });
    expect(sessions[1].queryStart).toBeUndefined();
    expect(fake.calls.at(-1)?.sql).toContain("LIMIT 1");
    await provider.getActiveSessions();

    const tables = await provider.getTableStats({ schema: "o'k" });
    expect(fake.calls.at(-1)?.sql).toContain("table_schema = 'o\\'k'");
    expect(tables[0]).toEqual({
      schemaName: "sales",
      tableName: "orders",
      rowCount: 10,
      totalSize: "2 KB",
      totalSizeBytes: 2048,
    });
    expect(tables[1]).toMatchObject({ rowCount: 0, totalSizeBytes: 0 });
    await provider.getTableStats();

    expect(await provider.getStorageStats()).toEqual([
      { name: "sales", location: "EU", size: "4 KB", sizeBytes: 4096 },
      { name: "logs", location: "EU", size: "0 B", sizeBytes: 0 },
    ]);

    expect(await provider.getHealth()).toEqual({
      databaseSize: "N/A",
      cacheHitRatio: "N/A",
      slowQueries: [],
      activeSessions: [],
    });
  });

  test("the indexes panel, which the manifest does not offer, is refused by name", async () => {
    const provider = await connected();
    const error = await provider.panel({ panel: "indexes" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toBe('BigQuery has no monitoring panel "indexes"');
  });

  test("JOBS reads are cached for a minute, TABLE_STORAGE reads for fifteen", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => monitoringAnswers(sql);
    const now = spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      await provider.getPerformanceMetrics();
      await provider.getOverview();
      await provider.getPerformanceMetrics();
      await provider.getOverview();
      expect(fake.calls.length).toBe(3);
      now.mockReturnValue(1_000_000 + 60_001);
      await provider.getPerformanceMetrics();
      await provider.getOverview();
      expect(fake.calls.length).toBe(4);
      now.mockReturnValue(1_000_000 + 15 * 60_000 + 1);
      await provider.getOverview();
      expect(fake.calls.length).toBe(5);
    } finally {
      now.mockRestore();
    }
  });

  test("the overview and the storage panel share one TABLE_STORAGE read", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => monitoringAnswers(sql);
    const before = fake.calls.length;
    await provider.getOverview();
    await provider.getStorageStats();
    expect(fake.calls.length).toBe(before + 1);
  });

  test("the cache drops expired entries and holds at most 50", async () => {
    const provider = await connected();
    fake.onQuery = async (sql) => monitoringAnswers(sql);
    const cache = monitoringCacheOf(provider);
    const now = spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      for (let i = 0; i < 55; i++) await provider.getTableStats({ schema: `s${i}` });
      expect(cache.size).toBe(50);
      now.mockReturnValue(1_000_000 + 15 * 60_000 + 1);
      await provider.getTableStats({ schema: "fresh" });
      expect(cache.size).toBe(1);
    } finally {
      now.mockRestore();
    }
    await provider.disconnect();
    expect(cache.size).toBe(0);
  });

  test("a project with no tables reads 0 B, not N/A", async () => {
    const provider = await connected();
    fake.onQuery = async () => result({ rows: [] });
    expect(await provider.getOverview()).toMatchObject({ databaseSize: "0 B", databaseSizeBytes: 0, tableCount: 0 });
  });

  test("no location: everything empty", async () => {
    fake.datasets = [];
    const provider = await connected();
    expect(await provider.getOverview()).toMatchObject({ version: "BigQuery", databaseSize: "N/A", tableCount: 0 });
    expect(await provider.getPerformanceMetrics()).toEqual({});
    expect(await provider.getStorageStats()).toEqual([]);
    expect(fake.calls.length).toBe(1);
  });

  test("a refused read is empty and not cached; zero jobs give no metrics", async () => {
    const provider = await connected();
    fake.onQuery = async () => {
      throw new BigQueryApiError(403, "accessDenied", "no listAll");
    };
    const cache = monitoringCacheOf(provider);
    expect(await provider.getSlowQueries()).toEqual([]);
    expect(cache.size).toBe(0);
    const before = fake.calls.length;
    await provider.getSlowQueries();
    expect(fake.calls.length).toBe(before + 1);
    fake.onQuery = async () => result({ rows: [{ total: 0, cached: 0 }] });
    expect(await provider.getPerformanceMetrics()).toEqual({});
  });
});
