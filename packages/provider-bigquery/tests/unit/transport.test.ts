/**
 * BigQuery's REST transport: its lanes, the quota project, the token answers, the emulator, the query and its job
 * cancel, the project id, the per-token lanes, the catalog, close and abort, and malformed wire answers.
 *
 * Studio's legacy tests (tests/unit/db/bigquery/transport.test.ts at 99045ca7a), their titles kept but where the port
 * differs: the legacy replaced Studio's node transport module with mock.module; this hands the transport a recording
 * factory (../helpers/auth-fakes.ts `fakeTransports`) in place of the SDK's createTextTransport, so no module is
 * mocked; a lane dials through the call's egress service in place of Studio's egress decision; and a failure is the
 * package's BigQueryTransportFailure, its kind on `failureKind`. Every secret and token is generated at run time.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { TextRequest, TextResponse } from "@libredb/provider-sdk/net";
import { AuthenticationError, DatabaseConfigError } from "../../src/errors";
import { BIGQUERY_NO_EGRESS_SERVICE, isEgressRefusal } from "../../src/egress";
import { GOOGLE_TOKEN_SOURCE_SENTENCES } from "../../src/google-token-source";
import {
  apiOrigin,
  BigQueryApiError,
  type BigQueryLane,
  createBigQueryTransport,
  decodeCell,
} from "../../src/transport";
import { BIGQUERY_FAILURES, BigQueryTransportFailure } from "../../src/transport-failures";
import type { BigQueryCredentials } from "../../src/credential-policy";
import type { AuthEnv } from "../../src/server-identity-gate";
import { fakeTransports, jsonAnswer } from "../helpers/auth-fakes";
import { handingEgress, passThroughEgress } from "../helpers/egress";

type Answer = TextResponse | Promise<TextResponse>;

let tokenCount = 0;
// expires_in under a minute: every call fetches a new token, so each call can rotate the lane.
let tokenTtl = 3600;
const issue = (): Answer => jsonAnswer({ access_token: `t${++tokenCount}`, expires_in: tokenTtl });
let api: (req: TextRequest) => Answer = () => jsonAnswer({});
/** The token endpoint and the metadata server: a fresh token unless a test answers otherwise. */
let token: (req: TextRequest) => Answer = issue;

/** Every transport the connection under test built, answered by `api` on the API lane and `token` on the others. */
let seams = fakeTransports<BigQueryLane>();
const built = () => seams.lanes;
const EGRESS = passThroughEgress();
const METADATA_EGRESS = passThroughEgress();

/** The transport under test, its lanes built by the recording factory. */
const transportOf = (
  project: string,
  credentials: BigQueryCredentials,
  env: AuthEnv = {},
  metadataEgress: SocketEgress = METADATA_EGRESS,
) => createBigQueryTransport(project, credentials, EGRESS, metadataEgress, env, seams.createTransport);

const CLIENT_SECRET = crypto.randomUUID();
const REFRESH_TOKEN = `1//${crypto.randomUUID()}`;
const creds = {
  type: "authorized_user",
  clientId: "id",
  clientSecret: CLIENT_SECRET,
  refreshToken: REFRESH_TOKEN,
} as const;
const signal = new AbortController().signal;
const json = (body: unknown, status = 200) => jsonAnswer(body, status);
/** An answer whose body is the text as written, not JSON. */
const text = (status: number, body: string): TextResponse => ({
  status,
  contentType: "text/html",
  retryAfter: null,
  text: body,
});
const apiLanes = () => built().filter((b) => b.lane === "api");
const apiCalls = () => apiLanes().flatMap((b) => b.requests);
const opts = { jobTimeoutMs: 1000, maxRows: 100, signal };
const never = () => new Promise<TextResponse>(() => {});

beforeEach(() => {
  seams = fakeTransports<BigQueryLane>((request, lane) => (lane === "api" ? api(request) : token(request)));
  tokenCount = 0;
  tokenTtl = 3600;
  token = issue;
});

describe("bigquery transport wiring", () => {
  const tokenLanes = () => built().filter((b) => b.options.origin.host !== "bigquery.googleapis.com");

  test("14: no auth lane is built before the first token is needed", () => {
    transportOf("p", creds);
    expect(built()).toHaveLength(0);
  });

  test("14: the token lane is built on the first refresh, dialling through the call's egress service and refusing upgrades", async () => {
    api = () => json({ datasets: [] });
    const bq = transportOf("p", creds);
    await bq.listDatasets(signal);
    await bq.listDatasets(signal);
    expect(tokenLanes().map((b) => b.options)).toEqual([
      {
        origin: { scheme: "https", host: "oauth2.googleapis.com", port: 443 },
        tls: { rejectUnauthorized: true, identity: "oauth2.googleapis.com" },
        maxSockets: 1,
        lookup: expect.any(Function),
        failures: BIGQUERY_FAILURES,
        headers: {},
        refusesUpgrade: true,
      },
    ]);
    const asked = EGRESS.asked.length;
    tokenLanes()[0].options.lookup("oauth2.googleapis.com");
    expect(EGRESS.asked.slice(asked)).toEqual(["oauth2.googleapis.com"]);
  });

  test("14: the metadata lane is http with the flavor header, refusing upgrades", async () => {
    api = () => json({ datasets: [] });
    await transportOf("p", { type: "metadata", host: "meta" }).listDatasets(signal);
    expect(tokenLanes().map((b) => b.options)).toEqual([
      {
        origin: { scheme: "http", host: "meta", port: 80 },
        tls: null,
        maxSockets: 1,
        lookup: expect.any(Function),
        failures: BIGQUERY_FAILURES,
        headers: { "metadata-flavor": "Google" },
        refusesUpgrade: true,
      },
    ]);
  });

  test("the credential chain's last step dials the metadata server through the metadata egress, and is refused by name where the open holds none", async () => {
    api = () => json({ datasets: [] });
    const metadataEgress = passThroughEgress();
    await transportOf("p", { type: "metadata", host: "meta:8080" }, {}, metadataEgress).listDatasets(signal);
    const [metadataLane] = built().filter((b) => b.lane === "metadata");
    expect(metadataLane?.options.origin).toEqual({ scheme: "http", host: "meta", port: 8080 });
    // The metadata server is asked through the metadata egress alone, never through the socket egress, which refuses
    // a link-local address.
    const socketAsked = EGRESS.asked.length;
    metadataLane?.options.lookup("meta");
    expect(metadataEgress.asked).toEqual(["meta"]);
    expect(EGRESS.asked.length).toBe(socketAsked);

    const before = built().length;
    const refused = await createBigQueryTransport(
      "p",
      { type: "metadata", host: "meta" },
      EGRESS,
      undefined,
      {},
      seams.createTransport,
    )
      .listDatasets(signal)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as Error).message).toBe(GOOGLE_TOKEN_SOURCE_SENTENCES.noMetadataEgress);
    // Nothing was dialled: no metadata lane and no API lane were built.
    expect(built().slice(before)).toEqual([]);
  });

  test("14: a pasted access token builds no auth lane and is sent as is", async () => {
    api = () => json({ datasets: [] });
    const pasted = crypto.randomUUID();
    await transportOf("p", { type: "access_token", token: pasted }).listDatasets(signal);
    expect(tokenLanes()).toHaveLength(0);
    expect(built().map((b) => b.options.headers)).toEqual([{ authorization: `Bearer ${pasted}` }]);
  });
});

describe("bigquery quota project", () => {
  const quota = { ...creds, quotaProjectId: "quota-proj" } as const;

  test("5: an authorized user's quota project is sent as x-goog-user-project on API and cancel lanes", async () => {
    api = (req) =>
      req.url.includes("/cancel")
        ? json({})
        : req.url.includes("/queries/")
          ? json({ error: { message: "boom" } }, 500)
          : json({ jobComplete: false, jobReference: { jobId: "j1" } });
    await transportOf("p", quota)
      .query("SELECT 1", opts)
      .catch(() => {});
    const apiLanes = built().filter((b) => b.options.origin.host === "bigquery.googleapis.com");
    expect(apiLanes.length).toBeGreaterThan(1);
    expect(apiLanes.some((b) => b.requests.some((r) => r.url.includes("/cancel")))).toBe(true);
    for (const lane of apiLanes) expect(lane.options.headers).toMatchObject({ "x-goog-user-project": "quota-proj" });
    const tokenLane = built().find((b) => b.options.origin.host === "oauth2.googleapis.com");
    expect(tokenLane?.options.headers).toEqual({});
  });

  test("no quota project, no header; and none to the emulator", async () => {
    api = () => json({ datasets: [] });
    await transportOf("p", creds).listDatasets(signal);
    await transportOf("p", quota, {
      BIGQUERY_EMULATOR_HOST: "127.0.0.1:9050",
    }).listDatasets(signal);
    for (const lane of built()) expect(lane.options.headers).not.toHaveProperty("x-goog-user-project");
  });
});

describe("bigquery token answers", () => {
  const answer = (status: number, body: unknown): Answer => json(body, status);
  const failure = async (reply: Answer) => {
    token = () => reply;
    api = () => json({ datasets: [] });
    return transportOf("p", creds)
      .listDatasets(signal)
      .catch((e) => e);
  };

  test("12: an expires_in of 0 or below is read as Google's one hour", async () => {
    for (const ttl of [0, -5]) {
      built().length = 0;
      tokenCount = 0;
      tokenTtl = ttl;
      api = () => json({ datasets: [] });
      const bq = transportOf("p", creds);
      await bq.listDatasets(signal);
      await bq.listDatasets(signal);
      expect(tokenCount).toBe(1);
    }
  });

  test("12: an empty token is refused", async () => {
    const error = await failure(answer(200, { access_token: "", expires_in: 3600 }));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toBe("Google token request failed: HTTP 200");
    expect(apiCalls()).toHaveLength(0);
  });

  test("12: a reason is cut to 300 characters", async () => {
    const error = await failure(answer(400, { error: "invalid_grant", error_description: "x".repeat(500) }));
    expect(error.message).toBe(`Google token request failed: ${"x".repeat(300)}`);
  });

  test("12: a null body is refused cleanly", async () => {
    const error = await failure(text(400, "null"));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toBe("Google token request failed: HTTP 400");
  });

  test("17: a reason that holds the refresh token is withheld whole", async () => {
    const error = await failure(
      answer(400, { error: "invalid_grant", error_description: `Bad token ${REFRESH_TOKEN} for id` }),
    );
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).not.toContain(REFRESH_TOKEN);
    expect(error.message).toBe(
      "Google token request failed: (the server's text was withheld because it contained the configured credential)",
    );
  });

  test("a reason without a credential form is quoted as before", async () => {
    const error = await failure(answer(400, { error: "invalid_grant", error_description: "Account not found" }));
    expect(error.message).toBe("Google token request failed: Account not found");
  });
});

describe("BIGQUERY_EMULATOR_HOST", () => {
  test("unset or blank, the API is Google's over https", () => {
    for (const env of [{}, { BIGQUERY_EMULATOR_HOST: "  " }]) {
      expect(apiOrigin(env)).toEqual({ scheme: "https", host: "bigquery.googleapis.com", port: 443 });
    }
  });

  test("host:port is plain http, and a URL keeps its scheme and default port", () => {
    expect(apiOrigin({ BIGQUERY_EMULATOR_HOST: "localhost:9050" })).toEqual({
      scheme: "http",
      host: "localhost",
      port: 9050,
    });
    expect(apiOrigin({ BIGQUERY_EMULATOR_HOST: "emulator" })).toEqual({ scheme: "http", host: "emulator", port: 80 });
    expect(apiOrigin({ BIGQUERY_EMULATOR_HOST: "https://bq.test" })).toEqual({
      scheme: "https",
      host: "bq.test",
      port: 443,
    });
  });

  test("routes every API request to the emulator without TLS", async () => {
    api = () => json({ datasets: [] });
    const bq = transportOf(
      "p",
      { type: "access_token", token: "t" },
      {
        BIGQUERY_EMULATOR_HOST: "127.0.0.1:9050",
      },
    );
    await bq.listDatasets(signal);
    const lane = built().find((b) => b.options.origin.port === 9050);
    expect(lane?.options).toMatchObject({ origin: { scheme: "http", host: "127.0.0.1", port: 9050 }, tls: null });
    expect(lane?.requests[0].url).toStartWith("http://127.0.0.1:9050/bigquery/v2/projects/p/datasets?");
  });

  test("sends no credential: no token request and no authorization header, a key JSON notwithstanding", async () => {
    api = () => json({ jobComplete: true, jobReference: { jobId: "j" } });
    const key = {
      type: "service_account",
      clientEmail: "sa@p.iam.gserviceaccount.com",
      privateKey: "not a key",
    } as const;
    const bq = transportOf("p", key, { BIGQUERY_EMULATOR_HOST: "127.0.0.1:9050" });
    await bq.listDatasets(signal);
    await bq.query("SELECT 1", opts);
    expect(built().some((b) => b.options.origin.host === "oauth2.googleapis.com")).toBe(false);
    expect(tokenCount).toBe(0);
    const lanes = built().filter((b) => b.options.origin.port === 9050);
    expect(lanes.length).toBeGreaterThan(0);
    for (const lane of lanes) expect(lane.options.headers ?? {}).not.toHaveProperty("authorization");
    bq.close();
  });
});

describe("bigquery query", () => {
  test("posts jobs.query with location, defaultDataset and dryRun, decoding rows and totals", async () => {
    api = () =>
      json({
        jobComplete: true,
        schema: {
          fields: [
            { name: "n", type: "INTEGER" },
            { name: "f", type: "FLOAT64" },
          ],
        },
        rows: [{ f: [{ v: "1" }, { v: "2.5" }] }],
        totalBytesProcessed: "1024",
        totalBytesBilled: "2048",
        cacheHit: true,
        numDmlAffectedRows: "3",
      });
    const bq = transportOf("my-proj", creds);
    const result = await bq.query("SELECT 1", { ...opts, location: "EU", defaultDataset: "ds", dryRun: true });
    expect(result).toMatchObject({
      fields: [{ name: "n" }, { name: "f" }],
      rows: [{ n: "1", f: 2.5 }],
      totalBytesProcessed: 1024,
      totalBytesBilled: 2048,
      cacheHit: true,
      affectedRows: 3,
    });
    const [req] = apiCalls();
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://bigquery.googleapis.com/bigquery/v2/projects/my-proj/queries");
    expect(JSON.parse(req.body ?? "")).toEqual({
      query: "SELECT 1",
      location: "EU",
      useLegacySql: false,
      dryRun: true,
      maxResults: 100,
      timeoutMs: 1000,
      jobTimeoutMs: "1000",
      formatOptions: { useInt64Timestamp: true },
      defaultDataset: { projectId: "my-proj", datasetId: "ds" },
    });
    const lane = built().find((b) => b.options.origin.host === "bigquery.googleapis.com");
    expect(lane?.options.headers).toEqual({ authorization: "Bearer t1" });
  });

  test("a bare answer has no rows, no schema and null totals", async () => {
    api = () => json({ rows: "nope", totalBytesProcessed: "x" });
    const result = await transportOf("p", creds).query("SELECT 1", opts);
    expect(result).toMatchObject({
      fields: [],
      rows: [],
      totalBytesProcessed: null,
      totalBytesBilled: null,
      cacheHit: false,
      affectedRows: null,
    });
    expect(JSON.parse(apiCalls()[0].body ?? "")).not.toHaveProperty("location");
  });

  test("polls an incomplete job, then follows pageToken up to maxRows", async () => {
    const field = [{ name: "n", type: "INTEGER" }];
    const pages = [
      json({ jobComplete: false, jobReference: { jobId: "j/1", location: "EU" } }),
      json({
        jobComplete: true,
        schema: { fields: field },
        rows: [{ f: [{ v: "1" }] }, { f: [{ v: "2" }] }],
        pageToken: "p2",
      }),
      json({
        jobComplete: true,
        rows: [{ f: [{ v: "3" }] }, { f: [{ v: "4" }] }],
        pageToken: "p3",
        totalBytesProcessed: "9",
      }),
    ];
    api = () => pages.shift() ?? json({});
    const result = await transportOf("p", creds).query("SELECT n", {
      ...opts,
      maxRows: 3,
    });
    expect(result.rows).toEqual([{ n: "1" }, { n: "2" }, { n: "3" }]);
    expect(result.totalBytesProcessed).toBe(9);
    const urls = apiCalls().map((r) => new URL(r.url));
    expect(urls).toHaveLength(3);
    expect(urls[1].pathname).toBe("/bigquery/v2/projects/p/queries/j%2F1");
    expect(Object.fromEntries(urls[1].searchParams)).toEqual({
      maxResults: "3",
      timeoutMs: "1000",
      "formatOptions.useInt64Timestamp": "true",
      location: "EU",
    });
    expect(urls[2].searchParams.get("pageToken")).toBe("p2");
    expect(urls[2].searchParams.get("maxResults")).toBe("1");
  });

  test("a pageToken without a job reference is not followed", async () => {
    api = () => json({ pageToken: "p2", jobReference: {}, rows: [] });
    await transportOf("p", creds).query("SELECT 1", opts);
    expect(apiCalls()).toHaveLength(1);
  });

  test("an error envelope becomes BigQueryApiError with status, reason and message", async () => {
    api = () => json({ error: { message: "Not found: Table x", errors: [{ reason: "notFound" }] } }, 404);
    const err = await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch((e) => e);
    expect(err).toBeInstanceOf(BigQueryApiError);
    expect(err).toMatchObject({
      name: "BigQueryApiError",
      status: 404,
      reason: "notFound",
      message: "Not found: Table x",
    });
  });

  test("a non-JSON error is reported by status", async () => {
    api = () => text(502, "<html>bad gateway</html>");
    const err = await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch((e) => e);
    expect(err).toMatchObject({ status: 502, reason: null, message: "BigQuery answered HTTP 502" });
  });

  test("a non-JSON success reads as an empty answer", async () => {
    api = () => text(200, "ok");
    expect((await transportOf("p", creds).query("SELECT 1", opts)).rows).toEqual([]);
  });
});

describe("bigquery job cancel", () => {
  const failing = (location?: string) => {
    api = (req) =>
      req.method === "POST" && req.url.includes("/cancel")
        ? json({}, 500)
        : req.url.includes("/queries/")
          ? json({ error: { message: "boom" } }, 500)
          : json({ jobComplete: false, jobReference: { jobId: "j/1", ...(location ? { location } : {}) } });
  };
  const cancels = () => apiCalls().filter((r) => r.url.includes("/cancel"));

  test("a failure while polling cancels the job with its location, swallowing a failed cancel, and rethrows", async () => {
    failing("EU");
    const err = await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch((e) => e);
    expect(err).toMatchObject({ message: "boom" });
    const [cancel] = cancels();
    expect(cancel.method).toBe("POST");
    expect(cancel.url).toBe("https://bigquery.googleapis.com/bigquery/v2/projects/p/jobs/j%2F1/cancel?location=EU");
    expect(cancel.signal).not.toBe(signal);
  });

  test("a cancel that never reaches the API is swallowed, and the poll's own error is what surfaces", async () => {
    api = (req) =>
      req.method === "POST" && req.url.includes("/cancel")
        ? Promise.reject(new BigQueryTransportFailure("network", "connection reset"))
        : req.url.includes("/queries/")
          ? json({ error: { message: "boom" } }, 500)
          : json({ jobComplete: false, jobReference: { jobId: "j/1" } });
    const err = await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch((e) => e);
    expect(err).toBeInstanceOf(BigQueryApiError);
    expect(err).toMatchObject({ message: "boom" });
    expect(cancels()).toHaveLength(1);
  });

  test("a job without a location cancels without the parameter", async () => {
    failing();
    await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch(() => {});
    expect(cancels()[0].url).toEndWith("/jobs/j%2F1/cancel");
  });

  test("success and a failed first response cancel nothing", async () => {
    api = () => json({ jobComplete: true, jobReference: { jobId: "j" } });
    await transportOf("p", creds).query("SELECT 1", opts);
    api = () => json({ error: { message: "bad" } }, 400);
    await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch(() => {});
    expect(cancels()).toHaveLength(0);
  });
});

describe("bigquery project id", () => {
  test.each(["..", ".", "a/b", "", "1abc", "a b", "a?b"])("rejects %p", (project) => {
    expect(() => transportOf(project, creds)).toThrow("not a valid project id");
  });

  test.each(["my-proj-123", "example.com:my-proj"])("accepts %p", (project) => {
    expect(() => transportOf(project, creds)).not.toThrow();
  });
});

describe("bigquery token lanes", () => {
  test("a new token opens a new lane; the old one closes once its in-flight request ends", async () => {
    tokenTtl = 30;
    let release: (value: TextResponse) => void = () => {};
    const held = new Promise<TextResponse>((resolve) => {
      release = resolve;
    });
    let first = true;
    api = () => {
      if (first) {
        first = false;
        return held;
      }
      return json({ datasets: [] });
    };
    const bq = transportOf("p", creds);
    const slow = bq.listDatasets(signal);
    await Bun.sleep(0);
    await bq.listDatasets(signal);
    const lanes = built().filter((b) => b.options.origin.host === "bigquery.googleapis.com");
    expect(lanes.map((l) => l.options.headers.authorization)).toEqual(["Bearer t1", "Bearer t2"]);
    expect(lanes[0].closed).toBe(0);
    release(json({ datasets: [] }));
    await slow;
    expect(lanes[0].closed).toBe(1);
    expect(lanes[1].closed).toBe(0);

    // A third token retires the idle second lane at once.
    await bq.listDatasets(signal);
    expect(lanes[1].closed).toBe(1);
  });

  test("the same token reuses its lane, and close() closes every lane and the oauth transport", async () => {
    api = () => json({ datasets: [] });
    const bq = transportOf("p", creds);
    await bq.listDatasets(signal);
    await bq.listDatasets(signal);
    const lanes = built().filter((b) => b.options.origin.host === "bigquery.googleapis.com");
    expect(lanes).toHaveLength(1);
    bq.close();
    expect(lanes[0].closed).toBe(1);
    expect(built().find((b) => b.options.origin.host === "oauth2.googleapis.com")?.closed).toBe(1);
  });
});

describe("bigquery catalog", () => {
  test("listDatasets follows nextPageToken", async () => {
    const pages = [
      json({ datasets: [{ datasetReference: { datasetId: "a" }, location: "US" }], nextPageToken: "n2" }),
      json({ datasets: [{ datasetReference: { datasetId: "b" }, location: "EU" }] }),
    ];
    api = () => pages.shift() ?? json({});
    expect(await transportOf("p", creds).listDatasets(signal)).toEqual([
      { id: "a", location: "US" },
      { id: "b", location: "EU" },
    ]);
    const urls = apiCalls().map((r) => new URL(r.url));
    expect(urls[0].search).toBe("?maxResults=1000");
    expect(urls[1].searchParams.get("pageToken")).toBe("n2");
  });

  test("listTables follows nextPageToken and tolerates an empty page", async () => {
    const pages = [
      json({ tables: [{ tableReference: { tableId: "t1" }, type: "TABLE" }], nextPageToken: "n2" }),
      json({}),
    ];
    api = () => pages.shift() ?? json({});
    expect(await transportOf("p", creds).listTables("d s", signal)).toEqual([{ id: "t1", type: "TABLE" }]);
    const urls = apiCalls().map((r) => new URL(r.url));
    expect(urls[0].pathname).toBe("/bigquery/v2/projects/p/datasets/d%20s/tables");
    expect(urls[1].searchParams.get("pageToken")).toBe("n2");
  });

  test("getTable returns the schema, empty when absent", async () => {
    api = () => json({ schema: { fields: [{ name: "a", type: "STRING" }] } });
    const bq = transportOf("p", creds);
    expect(await bq.getTable("d", "t/1", signal)).toEqual({
      fields: [{ name: "a", type: "STRING" }],
    });
    expect(new URL(apiCalls()[0].url).pathname).toBe("/bigquery/v2/projects/p/datasets/d/tables/t%2F1");
    api = () => json({});
    expect(await bq.getTable("d", "t", signal)).toEqual({ fields: [] });
  });
});

describe("bigquery close and abort", () => {
  const cancels = () => apiCalls().filter((r) => r.url.includes("/cancel"));

  test("a request after close() is refused without opening a lane", async () => {
    api = () => json({ datasets: [] });
    const bq = transportOf("p", creds);
    bq.close();
    const err = await bq.listDatasets(signal).catch((e) => e);
    expect(err).toBeInstanceOf(BigQueryTransportFailure);
    expect(err).toMatchObject({ failureKind: "aborted", message: "The BigQuery connection is closed" });
    expect(apiCalls()).toHaveLength(0);
  });

  test("close() during a poll aborts it, and the cancel still goes out on a transport closed after it", async () => {
    api = (req) =>
      req.url.includes("/cancel")
        ? json({})
        : req.method === "POST"
          ? json({ jobComplete: false, jobReference: { jobId: "j1" } })
          : never();
    const bq = transportOf("p", creds);
    const run = bq.query("SELECT 1", opts).catch((e) => e);
    while (!apiCalls().some((r) => r.method === "GET")) await Bun.sleep(0);
    bq.close();
    expect(await run).toMatchObject({ failureKind: "aborted" });
    expect(cancels()).toHaveLength(1);
    const cancelLane = built().find((b) => b.requests.some((r) => r.url.includes("/cancel")));
    expect(cancelLane?.closed).toBe(1);
  });

  test("an abort while the first POST is in flight has no job id to cancel", async () => {
    api = never;
    const controller = new AbortController();
    const run = transportOf("p", creds)
      .query("SELECT 1", { ...opts, signal: controller.signal })
      .catch((e) => e);
    while (apiCalls().length === 0) await Bun.sleep(0);
    controller.abort();
    expect(await run).toMatchObject({ failureKind: "aborted" });
    expect(cancels()).toHaveLength(0);
  });

  test("a first page that fails to decode after naming the job cancels it", async () => {
    api = (req) =>
      req.url.includes("/cancel")
        ? json({})
        : json({
            jobComplete: true,
            jobReference: { jobId: "j1", location: 7 },
            schema: { fields: [null] },
            rows: [{ f: [] }],
          });
    expect(
      await transportOf("p", creds)
        .query("SELECT 1", opts)
        .catch((e) => e),
    ).toBeInstanceOf(TypeError);
    expect(cancels().map((r) => r.url)).toEqual([
      "https://bigquery.googleapis.com/bigquery/v2/projects/p/jobs/j1/cancel",
    ]);
  });
});

describe("bigquery close: the token source", () => {
  const cancels = () => apiCalls().filter((r) => r.url.includes("/cancel"));

  test("15: a call after close() keeps the BigQuery sentence and asks for no token", async () => {
    api = () => json({ datasets: [] });
    const bq = transportOf("p", creds);
    bq.close();
    const err = await bq.listDatasets(signal).catch((e) => e);
    expect(err).toMatchObject({ failureKind: "aborted", message: "The BigQuery connection is closed" });
    expect(tokenCount).toBe(0);
    expect(built()).toHaveLength(0);
  });

  test("15: close() aborts a token refresh in flight", async () => {
    token = () => never();
    api = () => json({ datasets: [] });
    const bq = transportOf("p", creds);
    const run = bq.listDatasets(signal).catch((e) => e);
    while (built().length === 0 || built()[0].requests.length === 0) await Bun.sleep(0);
    const refresh = built()[0].requests[0];
    expect(refresh.signal.aborted).toBe(false);
    bq.close();
    expect(refresh.signal.aborted).toBe(true);
    expect(await run).toMatchObject({ failureKind: "aborted" });
    expect(apiCalls()).toHaveLength(0);
  });

  test("15: a job is cancelled with the bearer of the lane it last ran on, asking for no new token", async () => {
    tokenTtl = 30;
    api = (req) =>
      req.url.includes("/cancel")
        ? json({})
        : req.method === "POST"
          ? json({ jobComplete: false, jobReference: { jobId: "j1" } })
          : json({ error: { message: "boom" } }, 500);
    const err = await transportOf("p", creds)
      .query("SELECT 1", opts)
      .catch((e) => e);
    expect(err).toMatchObject({ message: "boom" });
    expect(tokenCount).toBe(2);
    const cancelLane = built().find((b) => b.requests.some((r) => r.url.includes("/cancel")));
    expect(cancelLane?.options.headers).toMatchObject({ authorization: "Bearer t2" });
    expect(cancels()).toHaveLength(1);
  });

  test("15: close() during a poll cancels the job with the job lane's bearer and quota project", async () => {
    api = (req) =>
      req.url.includes("/cancel")
        ? json({})
        : req.method === "POST"
          ? json({ jobComplete: false, jobReference: { jobId: "j1" } })
          : never();
    const bq = transportOf("p", { ...creds, quotaProjectId: "quota-proj" });
    const run = bq.query("SELECT 1", opts).catch((e) => e);
    while (!apiCalls().some((r) => r.method === "GET")) await Bun.sleep(0);
    bq.close();
    expect(await run).toMatchObject({ failureKind: "aborted" });
    expect(tokenCount).toBe(1);
    const cancelLane = built().find((b) => b.requests.some((r) => r.url.includes("/cancel")));
    expect(cancelLane?.options.headers).toEqual({ "x-goog-user-project": "quota-proj", authorization: "Bearer t1" });
    expect(cancels()).toHaveLength(1);
  });
});

describe("bigquery malformed wire answers", () => {
  test("decodeCell turns a malformed REPEATED, STRUCT or TIMESTAMP cell into null", () => {
    const repeated = { name: "r", type: "STRING", mode: "REPEATED" as const };
    expect(decodeCell(repeated, "x")).toBeNull();
    expect(decodeCell(repeated, ["bare", null, { v: "a" }])).toEqual([null, null, "a"]);
    const struct = { name: "s", type: "STRUCT", fields: [{ name: "a", type: "STRING" }] };
    expect(decodeCell(struct, "x")).toBeNull();
    expect(decodeCell(struct, { f: "x" })).toBeNull();
    expect(decodeCell(struct, { f: [null] })).toEqual({ a: null });
    expect(decodeCell({ name: "s", type: "RECORD", fields: "x" as never }, { f: [] })).toEqual({});
    expect(decodeCell({ name: "t", type: "TIMESTAMP" }, "soon")).toBeNull();
    expect(decodeCell({ name: "t", type: "TIMESTAMP" }, "9".repeat(30))).toBeNull();
  });

  test("rows without cells, a non-list schema and a non-string pageToken decode to nulls and stop", async () => {
    const fields = [{ name: "a", type: "STRING" }];
    api = () =>
      json({ jobComplete: true, jobReference: { jobId: "j" }, schema: { fields }, rows: [null, {}], pageToken: 5 });
    const bq = transportOf("p", creds);
    expect((await bq.query("SELECT 1", opts)).rows).toEqual([{ a: null }, { a: null }]);
    expect(apiCalls()).toHaveLength(1);
    api = () => json({ jobComplete: true, schema: { fields: "x" }, rows: [{ f: [{ v: "1" }] }] });
    expect(await bq.query("SELECT 1", opts)).toMatchObject({ fields: [], rows: [{}] });
    api = () => text(200, "null");
    expect((await bq.query("SELECT 1", opts)).rows).toEqual([]);
  });

  test("an error envelope with odd shapes still reports by status", async () => {
    const bq = transportOf("p", creds);
    api = () => json({ error: { message: 5, errors: "x" } }, 400);
    expect(await bq.query("SELECT 1", opts).catch((e) => e)).toMatchObject({
      reason: null,
      message: "BigQuery answered HTTP 400",
    });
    api = () => json({ error: { errors: [{ reason: 3 }] } }, 400);
    expect(await bq.query("SELECT 1", opts).catch((e) => e)).toMatchObject({ reason: null });
    api = () => json([1], 500);
    expect(await bq.query("SELECT 1", opts).catch((e) => e)).toMatchObject({ status: 500, reason: null });
  });

  test("malformed catalog entries are skipped and a non-list page is empty", async () => {
    api = () =>
      json({
        datasets: [
          null,
          {},
          { datasetReference: { datasetId: 1 }, location: "US" },
          { datasetReference: { datasetId: "x" } },
          { datasetReference: { datasetId: "a" }, location: "US" },
        ],
        nextPageToken: 7,
      });
    const bq = transportOf("p", creds);
    expect(await bq.listDatasets(signal)).toEqual([{ id: "x" }, { id: "a", location: "US" }]);
    api = () =>
      json({
        tables: [
          3,
          { tableReference: null },
          { tableReference: { tableId: "t" } },
          { tableReference: { tableId: "u" }, type: "VIEW" },
        ],
      });
    expect(await bq.listTables("d", signal)).toEqual([{ id: "u", type: "VIEW" }]);
    api = () => json({ tables: { nope: 1 } });
    expect(await bq.listTables("d", signal)).toEqual([]);
  });
});

describe("bigquery egress", () => {
  test("the API transport under BIGQUERY_EMULATOR_HOST dials through the call's egress service and passes its refusal on as the very object", async () => {
    let connections = 0;
    const server = createServer((_request, response) => {
      response.statusCode = 500;
      response.end("unexpected request");
    });
    server.on("connection", () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const refusal = new Error("refused by the call's egress service");
      const egress = handingEgress(refusal);
      // The SDK's own transport, not the recording factory: the refusal must come from a real dial.
      const bigquery = createBigQueryTransport(
        "demo-project",
        { type: "access_token", token: crypto.randomUUID() },
        egress,
        undefined,
        {
          BIGQUERY_EMULATOR_HOST: `localhost:${(server.address() as AddressInfo).port}`,
        },
      );
      const failure = await bigquery.listDatasets(AbortSignal.timeout(5000)).then(
        () => null,
        (error: unknown) => error,
      );
      bigquery.close();
      expect(failure).toBe(refusal);
      expect(isEgressRefusal(failure)).toBe(true);
      expect(egress.asked).toEqual(["localhost"]);
      expect(egress.resolved).toEqual(["localhost"]);
      expect(connections).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("a call with no egress service is refused by name before any transport is built", () => {
    let thrown: unknown;
    try {
      createBigQueryTransport("p", creds, undefined, undefined, {}, seams.createTransport);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DatabaseConfigError);
    expect((thrown as Error).message).toBe(BIGQUERY_NO_EGRESS_SERVICE);
    expect(built()).toHaveLength(0);
  });
});
