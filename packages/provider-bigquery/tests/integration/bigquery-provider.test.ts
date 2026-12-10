/**
 * BigQuery's record, end to end: the served record, the real transport and token source; only the SDK's text
 * transport is replaced, by a factory the transport is handed. Answers replay tests/fixtures/bigquery/2026-10-13-eu/,
 * recorded on 2026-10-13 in region EU (see its README). Built instead: a successful token answer (it carries a live
 * token) and transport timeouts (no answer exists).
 *
 * Studio's legacy test (tests/integration/db/bigquery-provider.test.ts at 99045ca7a), its titles kept but where the
 * port differs: the legacy replaced Studio's node transport module with mock.module; this hands the record a transport
 * opener whose lanes are this file's fake, so no module is mocked. Every call goes through the SDK's `serve`, as
 * Studio's host makes it: the object surface is held by the SDK's tree checks on every answer and the conformance
 * invariants (../helpers/object-surface.ts) in place of Studio's helper, and a request the manifest does not take (a
 * bound parameter, an undeclared kind, a container of another depth) is refused by the host before the package is
 * called. Dropped: the dry run's legacy title, since a dry run is now a statement sent with the execute request field
 * plan, held with its plan renderer by tests/unit/provider.test.ts and tests/unit/plan.test.ts, and the maintenance
 * and index panels, which the manifest does not offer. Every key, secret and token is generated at run time.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import {
  createTextTransport,
  type TextRequest,
  type TextResponse,
  type TextTransport,
  type TextTransportOptions,
} from "@libredb/provider-sdk/net";
import { BIGQUERY_CREDENTIAL_SENTENCES } from "../../src/credential-policy";
import { AuthenticationError, DatabaseConfigError, QueryError, TimeoutError } from "../../src/errors";
import { GOOGLE_EXTERNAL_ACCOUNT_SENTENCES, GOOGLE_STS_URL } from "../../src/external-account";
import { bigqueryProviderImpl } from "../../src/provider";
import { type BigQueryLane, createBigQueryTransport } from "../../src/transport";
import { BigQueryTransportFailure } from "../../src/transport-failures";
import { assertObjectSurface } from "../helpers/object-surface";
import { type LegacyView, legacyView, type Opening, served } from "../helpers/served";

// ============================================================================
// The fake network
// ============================================================================

type Wire = Record<string, unknown>;
type Reply = { status: number; json: Wire };
interface Logged {
  method: string;
  path: string;
  params: URLSearchParams;
  body: Wire | null;
  authorization: string | undefined;
  userProject: string | undefined;
}

const CAPTURES = join(import.meta.dir, "..", "fixtures", "bigquery", "2026-10-13-eu");
function captured(scenario: string, exchange = 0): Reply {
  const file = JSON.parse(readFileSync(join(CAPTURES, `${scenario}.json`), "utf8")) as {
    exchanges: { request: { path: string }; response: { status: number; body: Wire } }[];
  };
  const { status, body } = file.exchanges[exchange].response;
  return { status, json: body };
}
function capturedGet(scenario: string, path: string): Reply | undefined {
  const file = JSON.parse(readFileSync(join(CAPTURES, `${scenario}.json`), "utf8")) as {
    exchanges: { request: { path: string }; response: { status: number; body: Wire } }[];
  };
  const hit = file.exchanges.find((e) => e.request.path.split("?")[0] === path);
  return hit && { status: hit.response.status, json: hit.response.body };
}

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const CLIENT_EMAIL = "studio@demo-project.iam.gserviceaccount.com";
const KEY_JSON = JSON.stringify({ type: "service_account", client_email: CLIENT_EMAIL, private_key: privateKey });
const USER_GRANT = {
  client_id: "cid.apps.googleusercontent.com",
  client_secret: randomUUID(),
  refresh_token: `1//${randomUUID()}`,
};
const USER_JSON = JSON.stringify({ type: "authorized_user", ...USER_GRANT, quota_project_id: "quota-project" });

const ok = (json: Wire): Reply => ({ status: 200, json });
const apiError = (status: number, message: string, reason: string): Reply => ({
  status,
  json: { error: { code: status, message, errors: [{ reason, message }] } },
});
class FakeGoogle {
  requests: Logged[] = [];
  informationSchema = true;
  refundsCreated = false;
  missing = new Set<string>();
  tokenReply: Reply | null = null;
  datasetsReply: Reply | null = null;
  tokensIssued = 0;
  closed = 0;
  /** Every transport's options and lane, in the order they were built. */
  built: { options: TextTransportOptions; lane: BigQueryLane }[] = [];
  /** The protected header of each service-account assertion. */
  assertionHeaders: Wire[] = [];
  /** What the subject URL of an external account answers, as text. */
  subjectText = "";
  /** Every request the subject URL was sent, with the headers it carried. */
  subjectRequests: { url: string; headers: Readonly<Record<string, string>> }[] = [];
  /** Every form posted to Google's STS. */
  exchanges: Record<string, string>[] = [];
  /** A test's own answer for a jobs.query / GET getQueryResults; return undefined to fall through. */
  onQuery: (sql: string, body: Wire) => Reply | undefined = () => undefined;
  onPoll: (jobId: string, params: URLSearchParams) => Reply | undefined = () => undefined;

  create(options: TextTransportOptions, lane: BigQueryLane): TextTransport {
    this.built.push({ options, lane });
    const headers = options.headers ?? {};
    const authorization = headers.authorization;
    const userProject = headers["x-goog-user-project"];
    return {
      request: async (request: TextRequest): Promise<TextResponse> => {
        const url = new URL(request.url);
        if (url.host === "tokens.example") {
          this.subjectRequests.push({ url: request.url, headers });
          return { status: 200, contentType: "text/plain", retryAfter: null, text: this.subjectText };
        }
        const reply = this.route(request, url, authorization, userProject);
        return {
          status: reply.status,
          contentType: "application/json",
          retryAfter: null,
          text: JSON.stringify(reply.json),
        };
      },
      close: () => {
        this.closed += 1;
      },
    };
  }

  private route(
    request: TextRequest,
    url: URL,
    authorization: string | undefined,
    userProject: string | undefined,
  ): Reply {
    if (url.host === "oauth2.googleapis.com") return this.token(request);
    if (url.host === "sts.googleapis.com") return this.exchange(request);
    const path = url.pathname.replace("/bigquery/v2/projects/demo-project", "");
    const body = request.body ? (JSON.parse(request.body) as Wire) : null;
    this.requests.push({ method: request.method, path, params: url.searchParams, body, authorization, userProject });
    if (url.host !== "bigquery.googleapis.com" || !url.pathname.startsWith("/bigquery/v2/projects/demo-project")) {
      return apiError(404, "no such route", "notFound");
    }

    if (request.method === "POST" && path === "/queries") return this.jobsQuery(body!);
    if (request.method === "POST" && /^\/jobs\/[^/]+\/cancel$/.test(path)) return captured("slow-job", 3);
    const poll = /^\/queries\/([^/]+)$/.exec(path);
    if (request.method === "GET" && poll) {
      return this.onPoll(decodeURIComponent(poll[1]), url.searchParams) ?? apiError(404, "Not found: Job", "notFound");
    }
    if (request.method === "GET" && path === "/datasets") return this.datasetsReply ?? captured("datasets-list");
    if (request.method === "GET" && /^\/datasets\/[^/]+\/tables$/.test(path)) {
      return capturedGet("tables-list", path) ?? apiError(404, "Not found: Dataset", "notFound");
    }
    const table = /^\/datasets\/([^/]+)\/tables\/([^/]+)$/.exec(path);
    if (request.method === "GET" && table) {
      const missing = captured("tables-get", 5);
      if (this.missing.has(`${table[1]}/${table[2]}`)) return missing;
      return capturedGet("tables-get", path) ?? missing;
    }
    return apiError(404, `no route for ${request.method} ${path}`, "notFound");
  }

  private exchange(request: TextRequest): Reply {
    expect(request.url).toBe(GOOGLE_STS_URL);
    this.exchanges.push({ ...request.form! });
    this.tokensIssued += 1;
    return ok({ access_token: `ya29.federated-token-${this.tokensIssued}`, expires_in: 3600 });
  }

  private token(request: TextRequest): Reply {
    if (this.tokenReply) return this.tokenReply;
    const form = request.form!;
    if (form.grant_type === "refresh_token") {
      expect(form).toEqual({ grant_type: "refresh_token", ...USER_GRANT });
      this.tokensIssued += 1;
      return ok({ access_token: `ya29.fake-token-${this.tokensIssued}`, expires_in: 3600 });
    }
    expect(form.grant_type).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, payload, signature] = form.assertion.split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    expect(verified).toBe(true);
    this.assertionHeaders.push(JSON.parse(Buffer.from(header, "base64url").toString()) as Wire);
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Wire;
    expect(claims).toMatchObject({ iss: CLIENT_EMAIL, scope: "https://www.googleapis.com/auth/bigquery" });
    this.tokensIssued += 1;
    return ok({ access_token: `ya29.fake-token-${this.tokensIssued}`, expires_in: 3600 });
  }

  private jobsQuery(body: Wire): Reply {
    const sql = String(body.query);
    if (body.dryRun === true) return captured("dry-run");
    const own = this.onQuery(sql, body);
    if (own) return own;
    if (/INFORMATION_SCHEMA/.test(sql)) {
      if (!this.informationSchema) return captured("access-denied");
      return this.informationSchemaReply(sql);
    }
    if (/^\s*CREATE TABLE shop\.refunds/i.test(sql)) {
      this.refundsCreated = true;
      return captured("ddl");
    }
    if (sql === "SELECT 1") return captured("select-1");
    return captured("syntax-error");
  }

  private informationSchemaReply(sql: string): Reply {
    const catalog = this.refundsCreated ? "catalog-after-ddl" : "catalog";
    if (/INFORMATION_SCHEMA\.TABLES$/.test(sql)) return captured(catalog, 0);
    if (/INFORMATION_SCHEMA\.COLUMNS\b/.test(sql)) return captured(catalog, 1);
    if (/COUNTIF\(cache_hit\)/.test(sql)) return captured("monitoring", 0);
    if (/GROUP BY query/.test(sql)) return captured("monitoring", 1);
    if (/state != 'DONE'/.test(sql)) return captured("slow-job", 2);
    if (/GROUP BY table_schema/.test(sql)) return captured("storage", 0);
    if (/total_rows, total_logical_bytes/.test(sql)) return captured("storage", 1);
    return apiError(400, `unexpected INFORMATION_SCHEMA read: ${sql}`, "invalidQuery");
  }
}

let google = new FakeGoogle();

/** The served record, every lane of every session built by the fake network of the test running. */
const record = served(
  bigqueryProviderImpl((project, creds, egress, metadataEgress, env) =>
    createBigQueryTransport(project, creds, egress, metadataEgress, env, (options, lane) =>
      google.create(options, lane),
    ),
  ),
);

// ============================================================================
// Harness
// ============================================================================

const connection = (over: Record<string, string> = {}): Record<string, string> => ({
  database: "demo-project",
  password: KEY_JSON,
  ...over,
});

const opened: LegacyView[] = [];
function view(over: Record<string, string> = {}, opening: Omit<Opening, "connection"> = {}): LegacyView {
  const provider = legacyView(record, { ...opening, connection: connection(over) });
  opened.push(provider);
  return provider;
}
async function open(over: Record<string, string> = {}, opening: Omit<Opening, "connection"> = {}) {
  const provider = view(over, opening);
  await provider.connect();
  return provider;
}
const posted = (path: string) => google.requests.filter((r) => r.method === "POST" && r.path === path);
const queriesWith = (needle: RegExp) => posted("/queries").filter((r) => needle.test(String(r.body?.query)));

beforeEach(() => {
  google = new FakeGoogle();
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((p) => p.disconnect()));
});

// ============================================================================
// Connect
// ============================================================================

describe("connect", () => {
  test("signs a service-account assertion, detects the dataset location and probes with SELECT 1 there", async () => {
    const provider = await open();
    expect(provider.isConnected()).toBe(true);
    expect(google.tokensIssued).toBe(1);
    const probe = queriesWith(/^SELECT 1$/)[0];
    expect(probe.body).toMatchObject({ location: "EU", useLegacySql: false, dryRun: false });
    expect(probe.authorization).toBe("Bearer ya29.fake-token-1");

    await provider.query("SELECT 1");
    expect(google.tokensIssued).toBe(1);
  });

  test("an explicit location skips the datasets listing", async () => {
    await open({ location: "europe-west3" });
    expect(google.requests.some((r) => r.path === "/datasets")).toBe(false);
    expect(queriesWith(/^SELECT 1$/)[0].body).toMatchObject({ location: "europe-west3" });
  });

  test("the default dataset's location wins over the majority", async () => {
    google.datasetsReply = captured("datasets-list-mixed-locations");
    await open({ schema: "regional" });
    expect(queriesWith(/^SELECT 1$/)[0].body).toMatchObject({ location: "europe-west3" });
  });

  test("a principal without datasets.list still connects, leaving the location to BigQuery", async () => {
    google.datasetsReply = captured("access-denied");
    const provider = await open();
    expect(provider.isConnected()).toBe(true);
    expect(queriesWith(/^SELECT 1$/)[0].body?.location).toBeUndefined();
  });

  test("a keyless connection that is not operator-seeded is refused before anything is sent", async () => {
    await expect(view({ password: "" }).connect()).rejects.toThrow(/only for operator-seeded connections/);
    expect(google.requests).toHaveLength(0);
    expect(google.tokensIssued).toBe(0);
  });

  test("a rejected token request is an AuthenticationError and leaves the provider disconnected", async () => {
    google.tokenReply = captured("token-rejected");
    const provider = view();
    const failure = await provider.connect().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AuthenticationError);
    expect((failure as Error).message).toContain("Invalid grant: account not found");
    expect(provider.isConnected()).toBe(false);
    expect(google.closed).toBeGreaterThan(0);
  });
});

describe("sign-in through the shared Google auth", () => {
  const refusedBeforeSending = async (password: string) => {
    const failure = await view({ password })
      .connect()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect(google.built).toHaveLength(0);
    expect(google.tokensIssued).toBe(0);
    return (failure as Error).message;
  };

  test("a credential that does not parse is refused with the shared sentence, before anything is sent", async () => {
    expect(await refusedBeforeSending("{nope")).toBe(
      "The credential starts like JSON but is not valid JSON: paste a service-account key JSON, an authorized-user JSON or an access token",
    );
  });

  test("a key with an empty client_email is refused before any request", async () => {
    expect(await refusedBeforeSending(JSON.stringify({ ...(JSON.parse(KEY_JSON) as Wire), client_email: "" }))).toBe(
      "The service-account key JSON needs client_email and private_key as non-empty strings",
    );
  });

  test("the assertion header carries the key id as kid", async () => {
    await open({ password: JSON.stringify({ ...(JSON.parse(KEY_JSON) as Wire), private_key_id: "key-id-1" }) });
    expect(google.assertionHeaders).toEqual([{ alg: "RS256", typ: "JWT", kid: "key-id-1" }]);
  });

  test("an authorized user's quota project goes as x-goog-user-project on API and cancel requests", async () => {
    google.onQuery = (sql) => (sql === "SELECT slow" ? captured("slow-job", 0) : undefined);
    google.onPoll = () => {
      throw new BigQueryTransportFailure("timeout", "request timed out");
    };
    const provider = await open({ password: USER_JSON });
    await expect(provider.query("SELECT slow")).rejects.toBeInstanceOf(TimeoutError);
    const job = (captured("slow-job", 0).json.jobReference as { jobId: string }).jobId;
    expect(posted(`/jobs/${encodeURIComponent(job)}/cancel`)).toHaveLength(1);
    expect(google.requests.length).toBeGreaterThan(2);
    for (const request of google.requests) expect(request.userProject).toBe("quota-project");
  });

  test("the token lane dials through the call's egress service, one socket, refusing upgrades, and a pasted token builds none", async () => {
    await open();
    const tokenLanes = google.built.filter(({ options }) => options.origin.host === "oauth2.googleapis.com");
    expect(tokenLanes).toHaveLength(1);
    expect(tokenLanes[0].options).toMatchObject({ maxSockets: 1, refusesUpgrade: true });
    expect(typeof tokenLanes[0].options.lookup).toBe("function");

    google = new FakeGoogle();
    const pasted = `ya29.${randomUUID()}`;
    await open({ password: pasted });
    expect(google.built.some(({ options }) => options.origin.host !== "bigquery.googleapis.com")).toBe(false);
    expect(google.tokensIssued).toBe(0);
    expect(queriesWith(/^SELECT 1$/)[0].authorization).toBe(`Bearer ${pasted}`);
  });
});

describe("the server's own identity on a seed-file row read in literal mode", () => {
  let scratch: string;
  let env: Record<string, string>;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "libredb-bq-literal-"));
    const keyFile = join(scratch, "server-key.json");
    writeFileSync(keyFile, KEY_JSON);
    env = { BIGQUERY_SERVER_CREDENTIALS: "true", GOOGLE_APPLICATION_CREDENTIALS: keyFile };
  });
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test("a managed row carrying the marker with an empty password is refused at connect, with no request", async () => {
    const failure = await view({ password: "" }, { policy: { managed: true, literalSeedFile: true }, env })
      .connect()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DatabaseConfigError);
    expect((failure as Error).message).toBe(BIGQUERY_CREDENTIAL_SENTENCES.literalSeedFile);
    expect(google.built).toHaveLength(0);
    expect(google.requests).toHaveLength(0);
    expect(google.tokensIssued).toBe(0);
  });

  test("the same row without the marker signs in as the server, as today", async () => {
    const provider = await open({ password: "" }, { policy: { managed: true }, env });
    expect(provider.isConnected()).toBe(true);
    expect(google.tokensIssued).toBe(1);
  });
});

describe("an external-account credential (workload identity federation)", () => {
  const AUDIENCE = "//iam.googleapis.com/projects/123456/locations/global/workloadIdentityPools/acme/providers/people";
  const jwt = `eyJhbGciOiJSUzI1NiJ9.${randomUUID()}.signature`;
  const POOL_HEADER = randomUUID();
  const federation = (url = "https://tokens.example/subject/alice") =>
    JSON.stringify({
      type: "external_account",
      audience: AUDIENCE,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      token_url: GOOGLE_STS_URL,
      credential_source: { url, headers: { "X-Pool": POOL_HEADER } },
    });
  /** A governed connection's open: managed, not a literal seed-file row, and no server-identity opt-in. */
  const GOVERNED = { policy: { managed: true, literalSeedFile: false }, env: {} } as const;

  test("a governed-shape connection reads its subject token, exchanges it at STS and queries with the result", async () => {
    google.subjectText = `${jwt}\n`;
    const provider = await open({ password: federation() }, GOVERNED);
    expect(provider.isConnected()).toBe(true);
    expect(google.subjectRequests).toEqual([
      { url: "https://tokens.example/subject/alice", headers: { "x-pool": POOL_HEADER } },
    ]);
    expect(google.exchanges).toEqual([
      {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        audience: AUDIENCE,
        scope: "https://www.googleapis.com/auth/bigquery",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
        subject_token: jwt,
      },
    ]);
    expect(queriesWith(/^SELECT 1$/)[0].authorization).toBe("Bearer ya29.federated-token-1");
    expect(google.built.map(({ lane }) => lane)).toEqual(["subject", "sts", "api"]);
    for (const { options } of google.built) expect(typeof options.lookup).toBe("function");
  });

  test("a token service's own bearer and a query written by hand reach the subject request as written", async () => {
    google.subjectText = jwt;
    const bearer = `Bearer ${randomUUID()}`;
    const password = JSON.stringify({
      ...(JSON.parse(federation("https://tokens.example/id?audience=api%3A%2F%2Fstudio&a=b+c&flag")) as Wire),
      credential_source: {
        url: "https://tokens.example/id?audience=api%3A%2F%2Fstudio&a=b+c&flag",
        headers: { Authorization: bearer },
      },
    });
    await open({ password }, GOVERNED);
    expect(google.subjectRequests).toEqual([
      { url: "https://tokens.example/id?audience=api%3A%2F%2Fstudio&a=b+c&flag", headers: { authorization: bearer } },
    ]);
    expect(google.exchanges).toHaveLength(1);
  });

  test("a connection a browser sent, and a seed-file row read in literal mode, send nothing, opt-in or not", async () => {
    const openings: readonly Omit<Opening, "connection">[] = [
      { policy: { managed: false, literalSeedFile: false }, env: {} },
      { policy: { managed: true, literalSeedFile: true }, env: {} },
      { policy: { managed: false, literalSeedFile: false }, env: { BIGQUERY_SERVER_CREDENTIALS: "true" } },
      { policy: { managed: true, literalSeedFile: true }, env: { BIGQUERY_SERVER_CREDENTIALS: "true" } },
    ];
    for (const opening of openings) {
      // oxlint-disable-next-line no-await-in-loop -- one opening at a time, so a failure names it.
      const failure = await view({ password: federation() }, opening)
        .connect()
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DatabaseConfigError);
      expect((failure as Error).message).toBe(GOOGLE_EXTERNAL_ACCOUNT_SENTENCES.serverWrittenOnly);
    }
    expect(google.built).toHaveLength(0);
    expect(google.subjectRequests).toHaveLength(0);
    expect(google.tokensIssued).toBe(0);
  });

  test("under BIGQUERY_EMULATOR_HOST no subject token is read and nothing is exchanged", async () => {
    await view({ password: federation() }, { ...GOVERNED, env: { BIGQUERY_EMULATOR_HOST: "127.0.0.1:9050" } })
      .connect()
      .catch(() => undefined);
    expect(google.built.map(({ lane }) => lane).filter((lane) => lane !== "api")).toEqual([]);
    expect(google.subjectRequests).toHaveLength(0);
    expect(google.exchanges).toHaveLength(0);
  });

  test("a link-local subject host is refused by the call's egress service as the very object, and STS is never asked", async () => {
    const refusal = new Error("refused: a link-local address");
    const asked: string[] = [];
    const egress: SocketEgress = {
      lookup(host) {
        asked.push(host);
        if (host === "169.254.169.254") throw refusal;
        return ((_hostname: string, _options: unknown, callback: (error: Error | null) => void) =>
          callback(new Error("no socket in this test"))) as ReturnType<SocketEgress["lookup"]>;
      },
    };
    const realSubject = served(
      bigqueryProviderImpl((project, creds, socketEgress, metadataEgress, env) =>
        createBigQueryTransport(project, creds, socketEgress, metadataEgress, env, (options, lane) =>
          lane === "subject" ? createTextTransport(options) : google.create(options, lane),
        ),
      ),
    );
    const provider = legacyView(realSubject, {
      connection: connection({ password: federation("https://169.254.169.254/token") }),
      ...GOVERNED,
      socketEgress: egress,
    });
    opened.push(provider);
    const failure = await provider.connect().catch((error: unknown) => error);
    expect(failure).toBe(refusal);
    // No socket was opened: the service refused the host itself, before any lane could dial it, every time it was asked.
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(["169.254.169.254"]));
    expect(google.exchanges).toHaveLength(0);
  });

  describe("a redirect from the subject URL", () => {
    let target: Server;
    let subject: Server;
    let targetHits = 0;
    const listen = (server: Server) =>
      new Promise<number>((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
      );

    afterEach(async () => {
      await Promise.all(
        [subject, target].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      );
    });

    test("is refused naming only the target's origin, its target is never contacted, and STS is never asked", async () => {
      targetHits = 0;
      target = createServer((_request, response) => {
        targetHits += 1;
        response.end(jwt);
      });
      const targetPort = await listen(target);
      subject = createServer((_request, response) => {
        response.writeHead(302, { location: `http://127.0.0.1:${targetPort}/stolen?token=secret-path` });
        response.end();
      });
      const subjectPort = await listen(subject);
      const realSubject = served(
        bigqueryProviderImpl((project, creds, socketEgress, metadataEgress, env) =>
          createBigQueryTransport(project, creds, socketEgress, metadataEgress, env, (options, lane) =>
            lane === "subject" ? createTextTransport(options) : google.create(options, lane),
          ),
        ),
      );
      const provider = legacyView(realSubject, {
        connection: connection({ password: federation(`http://127.0.0.1:${subjectPort}/subject`) }),
        ...GOVERNED,
      });
      opened.push(provider);
      const failure = await provider.connect().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      const message = (failure as Error).message;
      expect(message).toContain("302");
      expect(message).toContain(`http://127.0.0.1:${targetPort}`);
      expect(message).not.toContain("secret-path");
      expect(targetHits).toBe(0);
      expect(google.exchanges).toHaveLength(0);
    });
  });
});

// ============================================================================
// query()
// ============================================================================

describe("query", () => {
  test("polls an unfinished job, follows pageToken and decodes INT64, TIMESTAMP, STRUCT and ARRAY", async () => {
    google.onQuery = (sql) => (sql.startsWith("SELECT order_id") ? captured("slow-job", 0) : undefined);
    const polls: URLSearchParams[] = [];
    google.onPoll = (_job, params) => {
      polls.push(params);
      return captured("typed-pages", polls.length);
    };
    const provider = await open({ schema: "shop" });
    const result = await provider.query("SELECT order_id, placed_at, ship, tags, total, paid FROM orders");

    expect(posted("/queries").at(-1)!.body).toMatchObject({
      location: "EU",
      defaultDataset: { projectId: "demo-project", datasetId: "shop" },
      formatOptions: { useInt64Timestamp: true },
    });
    expect(polls[0].get("location")).toBe("EU");
    expect(polls[0].get("pageToken")).toBeNull();
    expect(polls[1].get("pageToken")).toBe("<page-1>");

    expect(result.fields).toEqual(["order_id", "placed_at", "ship", "tags", "total", "paid"]);
    expect(result.rowCount).toBe(3);
    expect(result.rows[0]).toEqual({
      order_id: "9007199254740993",
      placed_at: "2023-11-14T22:13:20.123Z",
      ship: { city: "Berlin", zip: "10115" },
      tags: ["a", "b"],
      total: 12.5,
      paid: true,
    });
    expect(result.rows[1].tags).toEqual([]);
    expect(result.rows[2].ship).toEqual({ city: "Bonn", zip: "10115" });
    expect(result.columnTypes).toEqual({
      order_id: "INT64",
      placed_at: "TIMESTAMP",
      ship: "STRUCT<city STRING, zip INT64>",
      tags: "ARRAY<STRING>",
      total: "FLOAT64",
      paid: "BOOL",
    });
    // getQueryResults carries no billed bytes.
    expect(result.warnings).toEqual([{ message: "Processed 0 B (cache hit)", severity: "info" }]);
  });

  test("says when the answer came from the cache and reports DML rows as rowCount", async () => {
    google.onQuery = (sql) =>
      sql.startsWith("SELECT cached")
        ? captured("cache-hit", 1)
        : sql.startsWith("DELETE")
          ? captured("dml")
          : undefined;
    const provider = await open();
    expect((await provider.query("SELECT cached")).warnings).toEqual([
      { message: "Processed 0 B, billed 0 B (cache hit)", severity: "info" },
    ]);
    const dml = await provider.query("DELETE FROM shop.orders WHERE true");
    expect(dml.rowCount).toBe(7);
    // BigQuery answers a DELETE with the table's schema; the grid shows the count only when fields are empty.
    expect(dml).toMatchObject({ rows: [], fields: [] });
    expect(dml.columnTypes).toBeUndefined();
  });

  test("refuses parameters before anything is sent", async () => {
    const provider = await open();
    const before = google.requests.length;
    const failure = await provider.query("SELECT ?", [1]).catch((error: unknown) => error);
    expect((failure as Error).name).toBe("CallRefusalError");
    expect(google.requests).toHaveLength(before);
  });

  test("a 400 envelope is a QueryError carrying BigQuery's message", async () => {
    const provider = await open();
    const failure = await provider.query("SELEC nope").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(QueryError);
    expect((failure as Error).message).toContain("Syntax error");
  });

  test("a 401 is an AuthenticationError and a 403 a QueryError", async () => {
    const provider = await open();
    google.onQuery = (sql) =>
      sql === "SELECT unauth" ? captured("auth-401") : sql === "SELECT denied" ? captured("access-denied") : undefined;
    await expect(provider.query("SELECT unauth")).rejects.toBeInstanceOf(AuthenticationError);
    const denied = await provider.query("SELECT denied").catch((error: unknown) => error);
    expect(denied).toBeInstanceOf(QueryError);
    expect((denied as Error).message).toContain("Access Denied");
  });

  test("a transport timeout is a TimeoutError", async () => {
    const provider = await open();
    google.onQuery = () => {
      throw new BigQueryTransportFailure("timeout", "request timed out");
    };
    await expect(provider.query("SELECT slow")).rejects.toBeInstanceOf(TimeoutError);
  });

  test("a timeout while polling cancels the job so it stops billing", async () => {
    google.onQuery = (sql) => (sql === "SELECT slow" ? captured("slow-job", 0) : undefined);
    google.onPoll = () => {
      throw new BigQueryTransportFailure("timeout", "request timed out");
    };
    const provider = await open();
    await expect(provider.query("SELECT slow")).rejects.toBeInstanceOf(TimeoutError);
    const job = (captured("slow-job", 0).json.jobReference as { jobId: string }).jobId;
    const cancel = posted(`/jobs/${encodeURIComponent(job)}/cancel`);
    expect(cancel).toHaveLength(1);
    expect(cancel[0].params.get("location")).toBe("EU");
  });
});

// ============================================================================
// Object surface and catalog
// ============================================================================

describe("object surface", () => {
  // BigQuery declares no source-bearing or editable kind, and every declared kind carries columns.
  const expectation = {
    containers: [["archive"], ["shop"]],
    container: ["shop"],
    kinds: { table: 2, view: 1, materialized_view: 1 },
    sampleObject: { path: ["shop", "orders"], kind: "table" },
  } as const;

  test("satisfies the conformance contract with INFORMATION_SCHEMA readable", async () => {
    const provider = await open({ schema: "shop" });
    await assertObjectSurface(provider, expectation);
    // One catalog read of each view serves every listing, count and bulk column read.
    expect(queriesWith(/INFORMATION_SCHEMA\.TABLES/)).toHaveLength(1);
    expect(queriesWith(/INFORMATION_SCHEMA\.COLUMNS/)).toHaveLength(1);
    expect(queriesWith(/INFORMATION_SCHEMA\.TABLES/)[0].body).toMatchObject({ jobTimeoutMs: expect.any(String) });
    expect(String(queriesWith(/INFORMATION_SCHEMA\.TABLES/)[0].body?.query)).toContain(
      "`demo-project`.`region-eu`.INFORMATION_SCHEMA.TABLES",
    );
  });

  test("satisfies it again over REST alone when INFORMATION_SCHEMA is refused", async () => {
    google.informationSchema = false;
    const provider = await open();
    await assertObjectSurface(provider, expectation);
    expect(google.requests.some((r) => r.method === "GET" && r.path === "/datasets/shop/tables")).toBe(true);
    expect(google.requests.some((r) => r.method === "GET" && r.path === "/datasets/shop/tables/orders")).toBe(true);
  });

  test("lists datasets as containers, marking the connection's default", async () => {
    const provider = await open({ schema: "shop" });
    expect(await provider.listContainers()).toEqual([
      { path: ["archive"], name: "archive", level: 0, isSessionDefault: false },
      { path: ["shop"], name: "shop", level: 0, isSessionDefault: true },
    ]);
    expect(await provider.listContainers(["shop"])).toEqual([]);
  });

  test("describeObjects reads columns from the catalog without a per-table call, and from REST per table otherwise", async () => {
    const withCatalog = await open();
    const batch = await withCatalog.describeObjects(["shop"], "table");
    expect(batch.details.map((d) => d.path)).toEqual([
      ["shop", "customers"],
      ["shop", "orders"],
    ]);
    expect(batch.details[0].columns).toContainEqual({
      name: "address",
      type: "STRUCT<city STRING, zip INT64>",
      nullable: true,
      isPrimary: false,
    });
    expect(batch.details[1].columns[0]).toEqual({ name: "order_id", type: "INT64", nullable: false, isPrimary: false });
    expect(google.requests.filter((r) => r.path.startsWith("/datasets/shop/tables/"))).toHaveLength(0);

    google.informationSchema = false;
    google.requests.length = 0;
    const viaRest = await (await open()).describeObjects(["shop"], "table");
    expect(viaRest.details[0].columns.map((c) => c.type)).toEqual([
      "INT64",
      "STRING",
      "STRUCT<city STRING, zip INT64>",
      "ARRAY<STRING>",
    ]);
    expect(google.requests.filter((r) => /^\/datasets\/shop\/tables\/[^/]+$/.test(r.path))).toHaveLength(2);
  });

  test("a table whose columns cannot be read loses its columns, not the inventory", async () => {
    google.informationSchema = false;
    const provider = await open();
    expect((await provider.listObjects(["shop"], "table")).map((o) => o.name)).toEqual(["customers", "orders"]);
    // Dropped after the (cached) listing: its columns read 404.
    google.missing.add("shop/customers");
    const batch = await provider.describeObjects(["shop"], "table");
    expect(batch.details.map((d) => [d.path[1], d.columns.length])).toEqual([
      ["customers", 0],
      ["orders", 4],
    ]);
  });

  test("a DDL statement invalidates the cached catalog, a read does not", async () => {
    const provider = await open();
    expect((await provider.listObjects(["shop"], "table")).map((o) => o.name)).toEqual(["customers", "orders"]);
    await provider.query("SELECT 1");
    await provider.listObjects(["shop"], "table");
    expect(queriesWith(/INFORMATION_SCHEMA\.TABLES/)).toHaveLength(1);

    await provider.query("CREATE TABLE shop.refunds (refund_id INT64)");
    expect((await provider.listObjects(["shop"], "table")).map((o) => o.name)).toEqual([
      "customers",
      "orders",
      "refunds",
    ]);
    expect(queriesWith(/INFORMATION_SCHEMA\.TABLES/)).toHaveLength(2);
  });

  test("refuses an undeclared kind and a malformed container path", async () => {
    const provider = await open();
    const kind = await provider.listObjects(["shop"], "routine").catch((error: unknown) => error);
    expect((kind as Error).name).toBe("CallRefusalError");
    const path = await provider.listObjects(["demo-project", "shop"], "table").catch((error: unknown) => error);
    expect((path as Error).name).toBe("CallRefusalError");
  });
});

// ============================================================================
// Monitoring
// ============================================================================

describe("monitoring", () => {
  test("every panel reads its region's INFORMATION_SCHEMA view and maps the rows", async () => {
    const provider = await open();
    const overview = await provider.getOverview();
    expect(overview).toMatchObject({
      version: "BigQuery (EU)",
      tableCount: 4,
      databaseSize: "551 B",
      databaseSizeBytes: 551,
      indexCount: 0,
    });
    expect(await provider.getPerformanceMetrics()).toEqual({ cacheHitRatio: 15, queriesPerSecond: 0.01 });
    const slow = await provider.getSlowQueries({ limit: 5 });
    expect(slow).toHaveLength(5);
    expect(slow[1]).toEqual({
      query: "DELETE FROM shop.orders WHERE true",
      calls: 1,
      totalTime: 885,
      avgTime: 885,
      minTime: 885,
      maxTime: 885,
      rows: 0,
    });
    const sessions = await provider.getActiveSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      pid: (captured("slow-job", 0).json.jobReference as { jobId: string }).jobId,
      user: "<user-1>",
      database: "demo-project",
      state: "running",
      duration: "8s",
      durationMs: 8090,
    });
    expect(sessions[0].queryStart).toEqual(new Date(1791876491557));
    expect(await provider.getTableStats({ schema: "shop" })).toEqual([
      { schemaName: "shop", tableName: "orders", rowCount: 7, totalSize: "280 B", totalSizeBytes: 280 },
      { schemaName: "shop", tableName: "daily_totals", rowCount: 7, totalSize: "168 B", totalSizeBytes: 168 },
      { schemaName: "shop", tableName: "customers", rowCount: 2, totalSize: "63 B", totalSizeBytes: 63 },
    ]);
    expect(await provider.getStorageStats()).toEqual([
      { name: "shop", location: "EU", size: "511 B", sizeBytes: 511 },
      { name: "archive", location: "EU", size: "40 B", sizeBytes: 40 },
    ]);
    expect((await provider.getHealth()).slowQueries).toEqual([]);

    const sent = posted("/queries").map((r) => r.body!);
    const storage = sent.find((b) => /COUNT\(\*\) AS tables/.test(String(b.query)))!;
    expect(storage).toMatchObject({ location: "EU" });
    expect(String(storage.query)).toContain("`demo-project`.`region-eu`.INFORMATION_SCHEMA.TABLE_STORAGE");
    expect(String(storage.query)).toContain("project_id = 'demo-project' AND NOT deleted");
    expect(sent.some((b) => String(b.query).includes("table_schema = 'shop'"))).toBe(true);
    expect(sent.some((b) => String(b.query).includes("LIMIT 5"))).toBe(true);
  });

  test("a repeated poll within a minute is served from the cache", async () => {
    const provider = await open();
    await provider.getOverview();
    await provider.getOverview();
    expect(queriesWith(/COUNT\(\*\) AS tables/)).toHaveLength(1);
  });

  test("a refused read leaves the panels empty rather than failing", async () => {
    google.informationSchema = false;
    const provider = await open();
    expect(await provider.getOverview()).toMatchObject({ databaseSize: "N/A", tableCount: 0 });
    expect(await provider.getPerformanceMetrics()).toEqual({});
    expect(await provider.getSlowQueries()).toEqual([]);
    expect(await provider.getActiveSessions()).toEqual([]);
    expect(await provider.getTableStats()).toEqual([]);
    expect(await provider.getStorageStats()).toEqual([]);
  });
});
