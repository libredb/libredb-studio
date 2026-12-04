/**
 * The Prometheus record's agent path, driven through the real composition with only the network faked, ported from
 * the legacy provider's tests/unit/db/prometheus/agent-provider.test.ts at 7bb89f0f0: what an agent-mode session sends
 * (every request pinned whole: method, path, URL parameters and form body), what it refuses before anything is sent,
 * how an answer is counted against the budgets and refused rather than cut, how a failure is worded, and what the
 * other surfaces of an agent-mode session answer.
 *
 * The record is reached as Studio's host reaches it, served through the SDK's `serve` (tests/helpers/served.ts), over a
 * recording transport (tests/helpers/transport.ts): an agent read is a console execute carrying `readOnly`, sent only
 * to a session opened with `policy.readOnly` and `policy.sendsStatements`, and its time is the call's deadline in
 * whole seconds. The host's own checks (a read-only execute to a session not opened for one, a panel the manifest does
 * not offer) are asserted where a legacy title read the same refusal from the provider, and the record's own
 * refusal of the same request is asserted on the implementation itself, so neither layer holds the rule alone.
 *
 * The structural closed table is the boundary, so the seam test below drives every read an agent-mode session can make
 * and holds each request it sent to the package's own table of read paths: no admin, remote-write, OTLP, lifecycle or
 * import endpoint is ever reached, and the only POST is the instant query.
 *
 * Every token and user name below is generated at run time.
 */
// oxlint-disable no-await-in-loop -- each read runs after the one before, on purpose: the requests are pinned in order.
import { beforeEach, describe, expect, test } from "bun:test";
import { CallRefusalError } from "@libredb/provider-sdk/calls";
import { PROMETHEUS_AGENT_PROJECTION } from "../../src/agent-projection";
import { PROMETHEUS_AGENT_FAILURE_SENTENCES } from "../../src/agent-read";
import { PROMETHEUS_AGENT_READS } from "../../src/agent-statement";
import { PROMETHEUS_AGENT_WITHHELD } from "../../src/agent-surface";
import {
  ByteBudgetRefusal,
  ConnectionError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
  RowBudgetRefusal,
  TimeoutError,
} from "../../src/kinds";
import { PROMETHEUS_PROVIDER_SENTENCES, prometheusProviderImpl } from "../../src/provider";
import type { PrometheusAgentBudget } from "../../src/read-only-budget";
import { MATRIX_SAMPLE_BUDGET } from "../../src/results";
import type { InboundResponse } from "../../src/send";
import { capture } from "../helpers/fixtures";
import {
  AGENT_OPERATIONS,
  AGENT_STATEMENTS,
  CLOCK,
  callContext,
  EDITOR,
  type Opening,
  openContext,
  outcomeOf,
  refusalOf,
  servedProvider,
} from "../helpers/served";
import { type Answer, type RecordingTransport, recordingTransport, type SentRequest } from "../helpers/transport";

const secret = crypto.randomUUID();
const user = `user-${crypto.randomUUID()}`;
const BUDGET: PrometheusAgentBudget = { maxResultRows: 3, maxResultBytes: 100_000, statementTimeoutMs: 4_000 };

/**
 * Every path the package's transport may build, and nothing else: the closed table of `http-transport.ts`, spelled out
 * here so a path added there must be added here too, on purpose.
 */
const READ_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/query",
  "/api/v1/label/__name__/values",
  "/api/v1/labels",
  "/api/v1/series",
  "/api/v1/metadata",
  "/api/v1/rules",
  "/api/v1/scrape_pools",
  "/api/v1/targets",
  "/api/v1/status/buildinfo",
  "/api/v1/status/runtimeinfo",
  "/api/v1/status/flags",
  "/api/v1/status/tsdb",
  "/-/healthy",
  "/health",
  "/-/ready",
]);

/** Paths that change a server or its process, on Prometheus and on VictoriaMetrics: never sent by Studio. */
const WRITE_PATHS: readonly string[] = [
  "/api/v1/admin/tsdb/delete_series",
  "/api/v1/admin/tsdb/clean_tombstones",
  "/api/v1/admin/tsdb/snapshot",
  "/api/v1/write",
  "/api/v1/otlp/v1/metrics",
  "/-/reload",
  "/-/quit",
  "/api/v1/import",
  "/api/v1/import/prometheus",
  "/internal/force_merge",
  "/snapshot/create",
];

const envelope = (data: unknown, extra: Record<string, unknown> = {}): InboundResponse => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ status: "success", data, ...extra }),
});

const failure = (status: number, errorType: string, error: string): InboundResponse => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ status: "error", errorType, error }),
});

const vector = (count: number, extra: Record<string, unknown> = {}): InboundResponse =>
  envelope(
    {
      resultType: "vector",
      result: Array.from({ length: count }, (_, index) => ({
        metric: { __name__: "up", instance: `host-${index}:9100` },
        value: [1790000000.5, "1"],
      })),
    },
    extra,
  );

/** A matrix of `series` series of `points` samples each, at the same instants. */
const matrix = (series: number, points: number, distinct = false): InboundResponse =>
  envelope({
    resultType: "matrix",
    result: Array.from({ length: series }, (_, index) => ({
      metric: { __name__: "up", instance: `host-${index}:9100` },
      values: Array.from({ length: points }, (_, at) => [1790000000 + at + (distinct ? index * 1000 : 0), "1"]),
    })),
  });

const TARGETS = envelope({
  activeTargets: [
    {
      discoveredLabels: {
        __address__: `${user}:${secret}@localhost:9090`,
        __param_token: secret,
        __scheme__: "http",
        job: "studio-token",
      },
      labels: { instance: `${user}:${secret}@localhost:9090`, job: "studio-token" },
      scrapePool: "studio-token",
      scrapeUrl: `http://localhost:9090/metrics?token=${secret}`,
      globalUrl: `http://host:9090/metrics?token=${secret}`,
      lastError: `Get "http://localhost:9090/metrics?token=${secret}": connection refused`,
      lastScrape: "2026-10-31T00:00:00Z",
      lastScrapeDuration: 0.1,
      health: "down",
      scrapeInterval: "5s",
      scrapeTimeout: "5s",
    },
  ],
  droppedTargets: [],
});

const RULES = envelope({
  groups: [
    {
      name: "studio-urls",
      file: "/etc/prometheus/rules/a.yml",
      interval: 5,
      limit: 0,
      evaluationTime: 0,
      lastEvaluation: "2026-10-31T00:00:00Z",
      rules: [
        {
          state: "firing",
          name: "StudioFiring",
          query: "vector(1)",
          duration: 0,
          keepFiringFor: 0,
          labels: { link: `http://example.invalid/x?token=${secret}` },
          annotations: { runbook_url: `https://${user}:${secret}@runbooks.example.invalid/p?token=${secret}` },
          alerts: [],
          health: "ok",
          lastError: "",
          evaluationTime: 0,
          lastEvaluation: "2026-10-31T00:00:00Z",
          type: "alerting",
        },
      ],
    },
  ],
});

const replay = (name: string): InboundResponse => {
  const answer = capture(name);
  return { status: answer.status, contentType: answer.headers["content-type"] ?? null, body: answer.text };
};

/** The answer to every path an agent-mode session reads, from captures or from the fake answers above. */
const BY_PATH: Readonly<Record<string, () => InboundResponse>> = {
  "/api/v1/status/buildinfo": () => replay("buildinfo"),
  "/api/v1/status/runtimeinfo": () => replay("runtimeinfo"),
  "/api/v1/status/flags": () => replay("flags"),
  "/api/v1/status/tsdb": () => replay("tsdb-status-10000"),
  "/api/v1/label/__name__/values": () => replay("label-values-names"),
  "/api/v1/labels": () => replay("labels-one-metric"),
  "/api/v1/series": () => replay("series-all"),
  "/api/v1/metadata": () => replay("metadata-exact"),
  "/api/v1/rules": () => RULES,
  "/api/v1/scrape_pools": () => envelope({ scrapePools: ["studio-token"] }),
  "/api/v1/targets": () => TARGETS,
  "/-/healthy": () => replay("health-healthy"),
  "/-/ready": () => replay("health-ready"),
};

let net: RecordingTransport;
let queryAnswer: Answer = () => vector(1);

const answer: Answer = (asked) => {
  if (asked.request.pathname === "/api/v1/query") return queryAnswer(asked);
  const byPath = BY_PATH[asked.request.pathname];
  if (byPath === undefined) throw new Error(`no answer for ${asked.request.method} ${asked.request.pathname}`);
  return byPath();
};

beforeEach(() => {
  queryAnswer = () => vector(1);
  net = recordingTransport(answer);
});

const sent = (): SentRequest[] => net.sent;

/** An agent-mode connection past its open, with the open's request cleared. */
async function agentProvider(policy = AGENT_STATEMENTS, opening: Opening = {}) {
  const provider = servedProvider({ ...opening, policy }, net.factory);
  await provider.connect();
  net.sent.length = 0;
  return provider;
}

/** A rejection as a value, awaited before it is matched. */
async function failureOf(promise: Promise<unknown>): Promise<Error> {
  const { error } = await outcomeOf(promise);
  if (error === undefined) throw new Error("expected a rejection");
  return error as Error;
}

/** The implementation itself, past the host: what the record answers a request the host would have refused. */
async function directSession(policy = EDITOR) {
  const impl = prometheusProviderImpl({ createTransport: net.factory, now: CLOCK.now });
  const handle = (await impl.open(openContext({ policy }))).handle;
  net.sent.length = 0;
  return { impl, handle };
}

const readOnly = (budget: PrometheusAgentBudget = BUDGET) => ({
  budget: { maxRows: budget.maxResultRows, maxBytes: budget.maxResultBytes },
});

describe("which handle answers queryReadOnly", () => {
  test("an editor handle refuses it before anything is sent, connected or not", async () => {
    // The host refuses a read-only execute to a session not opened for one, before the record is called.
    const editor = await agentProvider(EDITOR);
    expect(await failureOf(editor.queryReadOnly("up", BUDGET))).toBeInstanceOf(CallRefusalError);
    // And the record refuses it itself, in the legacy provider's sentence.
    const { impl, handle } = await directSession(EDITOR);
    const error = await failureOf(
      impl.console.execute(handle, { statement: "up", page: { unlimited: true }, readOnly: readOnly() }, callContext()),
    );
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: PROMETHEUS_PROVIDER_SENTENCES.profileRequired,
    });
    expect(sent()).toEqual([]);
  });

  test("an operations handle, which sends no statement, refuses it too", async () => {
    const operations = await agentProvider(AGENT_OPERATIONS);
    expect(await failureOf(operations.queryReadOnly("up", BUDGET))).toBeInstanceOf(CallRefusalError);
    const { impl, handle } = await directSession(AGENT_OPERATIONS);
    const error = await failureOf(
      impl.console.execute(handle, { statement: "up", page: { unlimited: true }, readOnly: readOnly() }, callContext()),
    );
    expect(refusalOf(error).message).toBe(PROMETHEUS_PROVIDER_SENTENCES.profileRequired);
    expect(sent()).toEqual([]);
  });

  test("a plan estimate is refused before anything is sent", async () => {
    const provider = await agentProvider();
    const error = await failureOf(provider.queryReadOnly("up", BUDGET, "estimate-plan"));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe(PROMETHEUS_PROVIDER_SENTENCES.noEstimate);
    expect(sent()).toEqual([]);
  });

  test("a read with under a second left is refused before anything is sent", async () => {
    const provider = await agentProvider();
    const error = await failureOf(provider.queryReadOnly("up", { ...BUDGET, statementTimeoutMs: 999 }));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(sent()).toEqual([]);
  });
});

describe("the request an agent read sends", () => {
  test("is the console's instant query, pinned whole", async () => {
    const password = crypto.randomUUID();
    const provider = await agentProvider(AGENT_STATEMENTS, { connection: { user: "reader", password } });
    const result = await provider.queryReadOnly('sum by (job) (up{job="prometheus"})  # why', BUDGET);
    expect(result.rowCount).toBe(1);
    expect(
      sent().map((request) => ({
        method: request.method,
        pathname: request.pathname,
        search: request.searchText,
        headers: request.headers,
        form: request.form?.toString(),
      })),
    ).toEqual([
      {
        method: "POST",
        pathname: "/api/v1/query",
        search: "",
        headers: {
          accept: "application/json",
          authorization: `Basic ${Buffer.from(`reader:${password}`).toString("base64")}`,
        },
        form: new URLSearchParams([
          ["query", 'sum by (job) (up{job="prometheus"})  # why'],
          ["timeout", "4"],
          ["limit", "4"],
        ]).toString(),
      },
    ]);
  });

  test("carries the time budget in whole seconds as the server's time-out and one series past the row budget as its limit", async () => {
    const provider = await agentProvider();
    await provider.queryReadOnly("up", { maxResultRows: 7, maxResultBytes: 100_000, statementTimeoutMs: 1500 });
    const form = sent()[0].form ?? new URLSearchParams();
    expect([...form.keys()]).toEqual(["query", "timeout", "limit"]);
    expect(form.get("timeout")).toBe("1");
    expect(form.get("limit")).toBe("8");
  });

  test("a parameter written into the expression never becomes one: it is refused before anything is sent", async () => {
    const provider = await agentProvider();
    for (const text of ["up&time=0", "up&start=0&end=9999999999&step=1", '{"query":"up","time":0}', "up[$__range]"]) {
      const error = await failureOf(provider.queryReadOnly(text, BUDGET));
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect(error.message).toContain(PROMETHEUS_AGENT_READS);
    }
    expect(sent()).toEqual([]);
  });

  test("nothing of one read is kept for the next", async () => {
    const provider = await agentProvider();
    await provider.queryReadOnly("up", BUDGET);
    await provider.queryReadOnly("count(up)", { ...BUDGET, statementTimeoutMs: 2000 });
    expect(sent().map((request) => request.form?.toString())).toEqual([
      "query=up&timeout=4&limit=4",
      "query=count%28up%29&timeout=2&limit=4",
    ]);
  });
});

describe("how an answer counts against the row budget", () => {
  test("a vector counts one row per series: the budget itself is answered, one past it is refused", async () => {
    const provider = await agentProvider();
    queryAnswer = () => vector(3);
    expect((await provider.queryReadOnly("up", BUDGET)).rowCount).toBe(3);
    queryAnswer = () => vector(4);
    const error = await failureOf(provider.queryReadOnly("up", BUDGET));
    expect(error).toBeInstanceOf(RowBudgetRefusal);
    expect(error.message).toBe("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect((error as RowBudgetRefusal).kind).toBe("row-budget-refusal");
  });

  test("a server that cut its answer at the limit is refused, never shown in part", async () => {
    const provider = await agentProvider();
    queryAnswer = () => vector(2, { warnings: ["results truncated due to limit"] });
    const error = await failureOf(provider.queryReadOnly("up", BUDGET));
    expect(error.message).toBe("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect((error as RowBudgetRefusal).kind).toBe("row-budget-refusal");
  });

  test("a matrix counts every sample of every series", async () => {
    const provider = await agentProvider();
    queryAnswer = () => matrix(1, 3);
    expect((await provider.queryReadOnly("up[1m]", BUDGET)).rows).toHaveLength(3);
    queryAnswer = () => matrix(2, 2);
    const error = await failureOf(provider.queryReadOnly("up[1m]", BUDGET));
    expect(error.message).toBe("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect((error as RowBudgetRefusal).kind).toBe("row-budget-refusal");
  });

  test("a matrix counts native histogram points like samples: the budget itself is answered, one histogram past it is refused", async () => {
    const provider = await agentProvider();
    const histogram = (at: number) => [at, { count: "1", sum: "1", buckets: [[0, "0", "1", "1"]] }];
    const histograms = (count: number) =>
      envelope({
        resultType: "matrix",
        result: [
          {
            metric: { __name__: "latency", instance: "host-0:9100" },
            values: [[1790000000, "1"]],
            histograms: Array.from({ length: count }, (_, index) => histogram(1790000001 + index)),
          },
        ],
      });
    queryAnswer = () => histograms(2);
    expect((await provider.queryReadOnly("latency[1m]", BUDGET)).rowCount).toBe(3);
    queryAnswer = () => histograms(3);
    const error = await failureOf(provider.queryReadOnly("latency[1m]", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe("Read-only execution exceeded the row budget: 4 rows > 3 allowed");
    expect((error as RowBudgetRefusal).kind).toBe("row-budget-refusal");
  });

  test("a series' labels reach the answer projected: an instance with userinfo keeps its host and port", async () => {
    const provider = await agentProvider();
    queryAnswer = () =>
      envelope({
        resultType: "vector",
        result: [{ metric: { __name__: "up", instance: `${user}:${secret}@localhost:9090` }, value: [1, "1"] }],
      });
    const result = await provider.queryReadOnly("up", BUDGET);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(user);
    expect(JSON.stringify(result.rows)).toContain(`localhost:9090 ${PROMETHEUS_AGENT_PROJECTION.mark}`);
  });

  test("a scalar and a string count one", async () => {
    const provider = await agentProvider();
    queryAnswer = () => replay("query-scalar");
    expect((await provider.queryReadOnly("scalar(count(up))", BUDGET)).rowCount).toBe(1);
    queryAnswer = () => replay("query-string");
    expect((await provider.queryReadOnly('"studio"', BUDGET)).rowCount).toBe(1);
  });

  test("a matrix the console's grid would cut is refused", async () => {
    const provider = await agentProvider();
    const rows = 600;
    queryAnswer = () => matrix(rows, 1, true);
    const error = await failureOf(
      provider.queryReadOnly("up[1m]", { maxResultRows: rows, maxResultBytes: 50_000_000, statementTimeoutMs: 4000 }),
    );
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.grid(MATRIX_SAMPLE_BUDGET));
  });

  test("past the byte budget is refused, and the budget itself is answered", async () => {
    const provider = await agentProvider();
    queryAnswer = () => vector(1);
    const bytes = JSON.stringify((await provider.queryReadOnly("up", BUDGET)).rows).length;
    expect((await provider.queryReadOnly("up", { ...BUDGET, maxResultBytes: bytes })).rowCount).toBe(1);
    const error = await failureOf(provider.queryReadOnly("up", { ...BUDGET, maxResultBytes: bytes - 1 }));
    expect(error).toBeInstanceOf(ByteBudgetRefusal);
    expect(error.message).toBe(`Read-only execution exceeded the byte budget: ${bytes} bytes > ${bytes - 1} allowed`);
    expect((error as ByteBudgetRefusal).kind).toBe("byte-budget-refusal");
  });

  test("the engine's notices travel with the rows, verbatim", async () => {
    const provider = await agentProvider();
    queryAnswer = () => replay("query-info-notice");
    const result = await provider.queryReadOnly("rate(go_goroutines[1m])", BUDGET);
    expect(result.warnings?.map((warning) => warning.message)).toEqual([
      'PromQL info: metric might not be a counter, name does not end in _total/_sum/_count/_bucket: "go_goroutines" (1:6)',
    ]);
  });
});

describe("how a failure is worded", () => {
  test("a server time-out by its category with the time budget, never the server's text", async () => {
    const provider = await agentProvider();
    queryAnswer = () => replay("error-timeout");
    const error = await failureOf(provider.queryReadOnly("count_over_time(up[1h:1ms])", BUDGET));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).kind).toBe("timeout");
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.serverTimeout(4000));
    expect(error.message).not.toContain("query timed out");
  });

  test("the server's own sample limit by its category, never the server's text", async () => {
    const provider = await agentProvider();
    queryAnswer = () =>
      failure(422, "execution", "query processing would load too many samples into memory in query execution");
    const error = await failureOf(provider.queryReadOnly("up[30d]", BUDGET));
    expect(error).toBeInstanceOf(QueryError);
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.execution(4000));
    expect(error.message).not.toContain("too many samples");
  });

  test("VictoriaMetrics' numbered categories read as the ones Prometheus names: its points limit never in its own text", async () => {
    const provider = await agentProvider();
    queryAnswer = () => failure(422, "422", "too many points for the given start and step");
    const limit = await failureOf(provider.queryReadOnly("up[1h:1s]", BUDGET));
    expect(limit.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.execution(4000));
    queryAnswer = () => failure(400, "400", 'error when executing query="sum(up) by"');
    const parse = await failureOf(provider.queryReadOnly("sum(up) by", BUDGET));
    expect(parse.message).toBe(
      'The server could not parse the expression (category bad_data): error when executing query="sum(up) by"',
    );
  });

  test("a parse error keeps the server's sentence about the expression", async () => {
    const provider = await agentProvider();
    queryAnswer = () => replay("error-bad-data");
    const error = await failureOf(provider.queryReadOnly("sum(up) by", BUDGET));
    expect(error.message).toStartWith("The server could not parse the expression (category bad_data): ");
    expect(error.message).toContain("parse error");
  });

  test("Studio's own deadline as Studio's, from the ask", async () => {
    const provider = await agentProvider();
    // Held until the read's own deadline aborts it, as the transport fails a request at its signal's timer.
    queryAnswer = () => new Promise<InboundResponse>(() => {});
    const error = await failureOf(provider.queryReadOnly("up", { ...BUDGET, statementTimeoutMs: 1000 }));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).kind).toBe("timeout");
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.deadline(1000));
  });

  test("a wait for a query slot past the time budget as Studio's", async () => {
    const provider = await agentProvider();
    const releases: Array<() => void> = [];
    queryAnswer = () => new Promise((resolve) => releases.push(() => resolve(vector(1))));
    const long = { ...BUDGET, statementTimeoutMs: 60_000 };
    const holders = Array.from({ length: 4 }, () => outcomeOf(provider.queryReadOnly("up", long)));
    const error = await failureOf(provider.queryReadOnly("count(up)", { ...BUDGET, statementTimeoutMs: 1000 }));
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).kind).toBe("timeout");
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.deadline(1000));
    expect(sent().filter((request) => request.form?.get("query") === "count(up)").length).toBe(0);
    for (const release of releases) release();
    for (const holder of await Promise.all(holders)) expect(holder.error).toBeUndefined();
  });

  test("the read's own time ends its wait for a slot, even when the call's signal never stops it", async () => {
    const { impl, handle } = await directSession(AGENT_STATEMENTS);
    const releases: Array<() => void> = [];
    queryAnswer = () => new Promise((resolve) => releases.push(() => resolve(vector(1))));
    const read = (budget: PrometheusAgentBudget, signal?: AbortSignal) =>
      impl.console.execute(
        handle,
        { statement: "up", page: { unlimited: true }, readOnly: readOnly(budget) },
        { ...callContext(budget.statementTimeoutMs), ...(signal === undefined ? {} : { signal }) },
      );
    const holders = Array.from({ length: 4 }, () => outcomeOf(read({ ...BUDGET, statementTimeoutMs: 60_000 })));
    // A signal nothing aborts: only the read's own timer of its time can end the wait.
    const waiting = outcomeOf(read({ ...BUDGET, statementTimeoutMs: 1000 }, new AbortController().signal));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<"never ended">((resolve) => {
      timer = setTimeout(() => resolve("never ended"), 3000);
    });
    const outcome = await Promise.race([waiting, guard]);
    clearTimeout(timer);
    expect(outcome === "never ended" ? outcome : refusalOf(outcome.error)).toEqual({
      kind: "timeout",
      message: PROMETHEUS_AGENT_FAILURE_SENTENCES.deadline(1000),
    });
    for (const release of releases) release();
    for (const holder of await Promise.all(holders)) expect(holder.error).toBeUndefined();
  });

  test("an answer past the response cap as Studio's", async () => {
    const provider = await agentProvider();
    queryAnswer = ({ fail }) => {
      throw fail("too-large", "too large");
    };
    const error = await failureOf(provider.queryReadOnly("up", BUDGET));
    // The sender names the cap it asked for: every request's response byte cap.
    expect(error.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.tooLarge(33_554_432));
    expect(error.message).toContain("33554432 bytes");
  });

  test("every other failure keeps the provider's own classification", async () => {
    const provider = await agentProvider();
    queryAnswer = ({ fail }) => {
      throw fail("network", "The server could not be reached");
    };
    expect(await failureOf(provider.queryReadOnly("up", BUDGET))).toBeInstanceOf(ConnectionError);
    queryAnswer = () => failure(503, "unavailable", "busy");
    expect(await failureOf(provider.queryReadOnly("up", BUDGET))).toBeInstanceOf(ConnectionError);
  });

  test("a disconnect ends a read in flight as a cancellation", async () => {
    const provider = await agentProvider();
    queryAnswer = () => new Promise<InboundResponse>(() => {});
    const pending = outcomeOf(provider.queryReadOnly("up", BUDGET));
    while (sent().length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    await provider.disconnect();
    expect((await pending).error).toBeInstanceOf(QueryCancelledError);
  });
});

describe("the other surfaces of an agent-mode handle", () => {
  test("the console is refused on a read-only handle before anything is sent", async () => {
    // The host sends a read-only statement session no execute without `readOnly`.
    const provider = await agentProvider(AGENT_STATEMENTS);
    expect(await failureOf(provider.query("up"))).toBeInstanceOf(CallRefusalError);
    // And the record refuses it itself, with its reason.
    const { impl, handle } = await directSession(AGENT_STATEMENTS);
    const error = await failureOf(
      impl.console.execute(handle, { statement: "up", page: { unlimited: true } }, callContext()),
    );
    expect(refusalOf(error)).toEqual({
      kind: "refused-before-send",
      outcome: "not-sent",
      message: PROMETHEUS_AGENT_WITHHELD.query,
    });
    expect(sent()).toEqual([]);
  });

  test("the console is refused on a operations handle before anything is sent", async () => {
    const provider = await agentProvider(AGENT_OPERATIONS);
    const error = await failureOf(provider.query("up"));
    expect(error).toBeInstanceOf(RefusedBeforeSendError);
    expect(error.message).toBe(PROMETHEUS_AGENT_WITHHELD.query);
    expect(sent()).toEqual([]);
  });

  for (const [name, policy] of [
    ["read-only", AGENT_STATEMENTS],
    ["operations", AGENT_OPERATIONS],
  ] as const) {
    test(`readings the agent does not take answer their reason on a ${name} handle`, async () => {
      const provider = await agentProvider(policy);
      const error = await failureOf(provider.getOverview());
      expect(error).toBeInstanceOf(QueryError);
      expect(error.message).toBe(PROMETHEUS_AGENT_WITHHELD.overview);
      // The panels Prometheus publishes nothing for are not offered, on any handle, so none is read.
      for (const panel of ["performance", "slowQueries", "activeSessions", "indexes"] as const) {
        expect(await failureOf(provider.panel({ panel } as never))).toBeInstanceOf(CallRefusalError);
      }
      expect(sent()).toEqual([]);
    });
  }

  test("the withheld sentences name the read-only execute, no method the package lacks, and none is kept for a reading no request reaches", () => {
    expect(Object.keys(PROMETHEUS_AGENT_WITHHELD).sort()).toEqual(["byteCount", "overview", "query"]);
    for (const sentence of Object.values(PROMETHEUS_AGENT_WITHHELD)) expect(sentence).not.toContain("queryReadOnly");
    expect(PROMETHEUS_AGENT_WITHHELD.query).toStartWith(
      "Agent mode on Prometheus reads PromQL through the read-only execute, and the object tree, health, storage and table readings from the server's own read endpoints.",
    );
    expect(PROMETHEUS_AGENT_WITHHELD.query).toEndWith(
      "so it is refused on an agent-mode handle; agent reads go through the read-only execute.",
    );
  });

  test("health, storage and table readings are the server's, and never read the flags", async () => {
    const provider = await agentProvider(AGENT_OPERATIONS);
    expect((await provider.getHealth()).activeConnections).toBeUndefined();
    expect((await provider.getStorageStats()).length).toBeGreaterThan(0);
    expect((await provider.getTableStats()).length).toBeGreaterThan(0);
    expect(sent().some((request) => request.pathname.endsWith("/flags"))).toBe(false);
  });

  test("storage and table readings say beside each byte figure that the server publishes none", async () => {
    const provider = await agentProvider(AGENT_OPERATIONS);
    const storage = await provider.getStorageStats();
    expect(storage.map((store) => [store.size, store.sizeBytes])).toEqual([[PROMETHEUS_AGENT_WITHHELD.byteCount, 0]]);
    const tables = await provider.getTableStats();
    expect(tables.length).toBeGreaterThan(0);
    // The agent's table-stats reading forwards tableSize and totalSizeBytes and never totalSize, so the text has to sit
    // in tableSize for the model to read it beside the 0.
    for (const table of tables) {
      expect([table.totalSize, table.totalSizeBytes, table.tableSize, table.tableSizeBytes]).toEqual([
        PROMETHEUS_AGENT_WITHHELD.byteCount,
        0,
        PROMETHEUS_AGENT_WITHHELD.byteCount,
        undefined,
      ]);
    }
    expect(PROMETHEUS_AGENT_WITHHELD.byteCount).toContain("publishes no byte count");
    const editor = await agentProvider(EDITOR);
    expect((await editor.getStorageStats())[0].size).toBe("N/A");
    expect((await editor.getTableStats())[0].totalSize).toBe("N/A");
    expect((await editor.getTableStats())[0].tableSize).toBeUndefined();
  });

  test("the object tree names every target and rule by its projected answer, nothing withheld even as a digest", async () => {
    const provider = await agentProvider(AGENT_OPERATIONS);
    const targets = await provider.listObjects([], "target");
    const rules = await provider.listObjects([], "alerting_rule");
    const detail = await provider.describeObject([...targets[0].path], "target");
    const source = await provider.readObjectSource([...targets[0].path], "target");
    const ruleSource = await provider.readObjectSource([...rules[0].path], "alerting_rule");
    const text = JSON.stringify({ targets, rules, detail, source, ruleSource });
    expect(text).not.toContain(secret);
    expect(text).not.toContain(user);
    expect(targets[0].name).toBe(`localhost:9090 ${PROMETHEUS_AGENT_PROJECTION.mark} (studio-token)`);
    expect(targets[0].path.at(-1)).toStartWith(`http://localhost:9090/metrics ${PROMETHEUS_AGENT_PROJECTION.mark} `);
  });

  test("an editor handle keeps every answer as the server gave it", async () => {
    const provider = await agentProvider(EDITOR);
    const targets = await provider.listObjects([], "target");
    expect(targets[0].name).toBe(`${user}:${secret}@localhost:9090 (studio-token)`);
    expect(targets[0].path.at(-1)).toStartWith(`http://localhost:9090/metrics?token=${secret} `);
    expect((await provider.query("up")).rowCount).toBeGreaterThan(0);
  });
});

describe("the structural closed table", () => {
  test("every request an agent-mode handle sends is a read path of the table, and only the query is a POST", async () => {
    const all: SentRequest[] = [];
    for (const policy of [AGENT_STATEMENTS, AGENT_OPERATIONS]) {
      const provider = servedProvider({ policy }, net.factory);
      await provider.connect();
      if (policy === AGENT_STATEMENTS) {
        await provider.queryReadOnly("up", BUDGET);
        await failureOf(provider.queryReadOnly("up&time=0", BUDGET));
      }
      await provider.getHealth();
      await provider.getStorageStats();
      await provider.getTableStats();
      await failureOf(provider.getOverview());
      await provider.countObjects([]);
      for (const kind of ["metric", "rule_group", "scrape_pool"]) await provider.listObjects([], kind);
      await provider.listObjects([], "target");
      await provider.listObjects([], "alerting_rule");
      await provider.describeObjects([], "metric", 2);
      await provider.describeObject(["up"], "metric");
      await provider.readObjectSource(["up"], "metric");
      all.push(...sent());
      net.sent.length = 0;
      await provider.disconnect();
    }
    expect(all.length).toBeGreaterThan(10);
    for (const request of all) {
      expect(READ_PATHS.has(request.pathname)).toBe(true);
      expect(WRITE_PATHS).not.toContain(request.pathname);
      expect(request.method).toBe(request.pathname === "/api/v1/query" ? "POST" : "GET");
      if (request.method === "GET") expect(request.form).toBeNull();
    }
    // The flags are on the table for the editor's overview, and an agent-mode handle never asks for them.
    expect(all.some((request) => request.pathname === "/api/v1/status/flags")).toBe(false);
    // Every POST is the form the console writes: the expression, the time-out and the limit, nothing else.
    for (const request of all.filter((entry) => entry.method === "POST")) {
      expect([...(request.form ?? new URLSearchParams()).keys()]).toEqual(["query", "timeout", "limit"]);
      expect(request.searchText).toBe("");
    }
  });
});
