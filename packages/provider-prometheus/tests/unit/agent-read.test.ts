/**
 * What an agent's PromQL read answers (agent-read.ts): the answer counted against the row budget before it is shaped,
 * shaped as the console shapes it, and refused past the row or byte budget or where the console's grid would cut it,
 * never answered in part; and every failure of the read worded by its category, the server's own text kept only for a
 * parse error, which is about the model's own expression.
 *
 * Every answer is seam data built inline, as results.test.ts builds them, so each rule meets the one answer that
 * decides it. The legacy provider held these rules only through its record's tests; here they are held on the module
 * itself.
 */
import { describe, expect, test } from "bun:test";
import {
  PROMETHEUS_AGENT_FAILURE_SENTENCES,
  prometheusAgentFailure,
  prometheusAgentResult,
} from "../../src/agent-read";
import { toPrometheusFailure } from "../../src/errors";
import { RESPONSE_BYTE_CAP } from "../../src/http-transport";
import {
  AuthenticationError,
  ByteBudgetRefusal,
  ConnectionError,
  QueryError,
  RowBudgetRefusal,
  TimeoutError,
} from "../../src/kinds";
import {
  byteBudgetSentence,
  measureResultBytes,
  type PrometheusAgentBudget,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "../../src/read-only-budget";
import { MATRIX_SAMPLE_BUDGET, shapeQueryResult } from "../../src/results";
import {
  type PrometheusAnswer,
  type PrometheusQueryData,
  type PrometheusSeries,
  PrometheusTransportError,
} from "../../src/transport";

const BUDGET: PrometheusAgentBudget = { statementTimeoutMs: 30_000, maxResultRows: 3, maxResultBytes: 1_000_000 };

function series(name: string, samples: number, at = 1_790_157_600): PrometheusSeries {
  return {
    labels: { __name__: "up", job: name },
    samples: Array.from({ length: samples }, (_, index) => ({ at: at + index, value: String(index) })),
    histograms: [],
  };
}

function answerOf(value: PrometheusQueryData, truncatedByServer = false): PrometheusAnswer<PrometheusQueryData> {
  return { value, notices: [{ level: "info", message: "the engine's own words" }], truncatedByServer };
}

/** What a call threw, so its class and words can be asserted; a call that returns fails the test by name. */
function thrown(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw, and it returned");
}

describe("prometheusAgentResult", () => {
  test("an answer within every budget is shaped as the console shapes it, the engine's notices verbatim", () => {
    const answer = answerOf({ shape: "vector", series: [series("a", 1), series("b", 1)] });
    const result = prometheusAgentResult(answer, BUDGET, 12);
    const shaped = shapeQueryResult(answer, {
      seriesLimit: BUDGET.maxResultRows,
      sampleBudget: MATRIX_SAMPLE_BUDGET,
      byteBudget: Number.MAX_SAFE_INTEGER,
    });
    expect(result).toEqual({
      rows: shaped.rows,
      fields: shaped.fields,
      rowCount: 2,
      executionTime: 12,
      warnings: [{ message: "the engine's own words" }],
    });
  });

  test("an answer with no notice carries no warnings member", () => {
    const answer: PrometheusAnswer<PrometheusQueryData> = {
      value: { shape: "scalar", sample: { at: 1, value: "2" } },
      notices: [],
      truncatedByServer: false,
    };
    expect(prometheusAgentResult(answer, BUDGET, 1)).not.toHaveProperty("warnings");
  });

  test("a vector counts one row per series, and past the row budget it is refused, never cut", () => {
    const answer = answerOf({ shape: "vector", series: ["a", "b", "c", "d"].map((name) => series(name, 1)) });
    const error = thrown(() => prometheusAgentResult(answer, BUDGET, 1));
    expect(error).toBeInstanceOf(RowBudgetRefusal);
    expect(error).toMatchObject({ kind: "row-budget-refusal", message: rowBudgetSentence(4, 3) });
    // The control: exactly the budget is answered whole.
    expect(prometheusAgentResult(answerOf({ shape: "vector", series: [series("a", 1)] }), BUDGET, 1).rowCount).toBe(1);
  });

  test("a matrix counts every sample and every histogram point of every series", () => {
    // Two series of two samples each are four rows against a budget of three, though the grid would draw two series.
    const answer = answerOf({ shape: "matrix", series: [series("a", 2), series("b", 2)] });
    expect(thrown(() => prometheusAgentResult(answer, BUDGET, 1))).toMatchObject({
      kind: "row-budget-refusal",
      message: rowBudgetSentence(4, 3),
    });
    const histogram = {
      at: 1,
      histogram: { count: "1", sum: "1", buckets: [] },
    };
    const withPoints = answerOf({
      shape: "matrix",
      series: [{ labels: { __name__: "h" }, samples: [], histograms: [histogram, histogram, histogram, histogram] }],
    });
    expect(thrown(() => prometheusAgentResult(withPoints, BUDGET, 1))).toMatchObject({
      message: rowBudgetSentence(4, 3),
    });
  });

  test("an answer the server cut at the limit is refused as past the row budget, never shown in part", () => {
    const answer = answerOf({ shape: "vector", series: [series("a", 1)] }, true);
    expect(thrown(() => prometheusAgentResult(answer, BUDGET, 1))).toMatchObject({
      kind: "row-budget-refusal",
      // A server that cut at the requested limit holds at least one series past the budget.
      message: rowBudgetSentence(4, 3),
    });
  });

  test("a matrix the console's grid would cut is refused rather than cut", () => {
    // 600 series, each one sample at an instant of its own: 600 rows of 600 columns, past the grid's cells.
    const wide = answerOf({
      shape: "matrix",
      series: Array.from({ length: 600 }, (_, index) => series(`s${index}`, 1, 1_790_157_600 + index)),
    });
    const budget = { ...BUDGET, maxResultRows: 1_000 };
    const error = thrown(() => prometheusAgentResult(wide, budget, 1));
    expect(error).toBeInstanceOf(QueryError);
    expect(error).toMatchObject({
      kind: "query",
      message: PROMETHEUS_AGENT_FAILURE_SENTENCES.grid(MATRIX_SAMPLE_BUDGET),
    });
  });

  test("rows past the byte budget are refused in Studio's words", () => {
    const answer = answerOf({ shape: "vector", series: [series("a", 1), series("b", 1)] });
    const bytes = measureResultBytes(prometheusAgentResult(answer, BUDGET, 1).rows);
    const error = thrown(() => prometheusAgentResult(answer, { ...BUDGET, maxResultBytes: bytes - 1 }, 1));
    expect(error).toBeInstanceOf(ByteBudgetRefusal);
    expect(error).toMatchObject({ kind: "byte-budget-refusal", message: byteBudgetSentence(bytes, bytes - 1) });
    // The control: exactly the budget is answered.
    expect(prometheusAgentResult(answer, { ...BUDGET, maxResultBytes: bytes }, 1).rowCount).toBe(2);
  });
});

describe("prometheusAgentFailure", () => {
  const MS = BUDGET.statementTimeoutMs;
  /** The failure an agent read answers, read as the Error every case below expects it to be. */
  const failureOf = (error: unknown, budget: PrometheusAgentBudget): Error =>
    prometheusAgentFailure(error, budget) as Error;

  test("the wait's own deadline and the transport's deadline answer the time budget's sentence, as a time-out", () => {
    const timer = new DOMException("The operation timed out.", "TimeoutError");
    for (const error of [timer, new PrometheusTransportError("deadline", "the deadline passed")]) {
      const failure = failureOf(error, BUDGET);
      expect(failure).toBeInstanceOf(TimeoutError);
      expect(failure).toMatchObject({ kind: "timeout", message: PROMETHEUS_AGENT_FAILURE_SENTENCES.deadline(MS) });
      expect(failure.message).toStartWith(TIME_BUDGET_PREFIX);
    }
  });

  test("a server time-out and an execution refusal are worded by their category, never in the server's text", () => {
    const serverText = `server text ${crypto.randomUUID()}`;
    const timeout = failureOf(new PrometheusTransportError("timeout", serverText), BUDGET);
    expect(timeout).toBeInstanceOf(TimeoutError);
    expect(timeout.message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.serverTimeout(MS));
    const execution = failureOf(new PrometheusTransportError("execution", serverText), BUDGET);
    expect(execution).toBeInstanceOf(QueryError);
    expect(execution).toMatchObject({ kind: "query", message: PROMETHEUS_AGENT_FAILURE_SENTENCES.execution(MS) });
    expect(`${timeout.message} ${execution.message}`).not.toContain(serverText);
  });

  test("a parse error keeps the server's sentence, which is about the model's own expression", () => {
    const failure = failureOf(new PrometheusTransportError("bad_data", "parse error: x"), BUDGET);
    expect(failure).toMatchObject({
      kind: "query",
      message: PROMETHEUS_AGENT_FAILURE_SENTENCES.badData("parse error: x"),
    });
  });

  test("VictoriaMetrics' numbered categories 400 and 422 read as bad_data and execution", () => {
    expect(failureOf(new PrometheusTransportError("400", "cannot parse"), BUDGET).message).toBe(
      PROMETHEUS_AGENT_FAILURE_SENTENCES.badData("cannot parse"),
    );
    expect(failureOf(new PrometheusTransportError("422", "too many points"), BUDGET).message).toBe(
      PROMETHEUS_AGENT_FAILURE_SENTENCES.execution(MS),
    );
  });

  test("an answer past the response cap names the cap it passed", () => {
    const named = new PrometheusTransportError("too_large", "cut", { limitBytes: 1234 });
    expect(failureOf(named, BUDGET).message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.tooLarge(1234));
    // A failure that names no cap is read under the cap every request is read under.
    const unnamed = new PrometheusTransportError("too_large", "cut");
    expect(failureOf(unnamed, BUDGET).message).toBe(PROMETHEUS_AGENT_FAILURE_SENTENCES.tooLarge(RESPONSE_BYTE_CAP));
  });

  test("every other failure keeps the package's own classification", () => {
    const refused = new PrometheusTransportError("unauthorized", "The server refused the credentials (HTTP 401)");
    const failure = failureOf(refused, BUDGET);
    expect(failure).toBeInstanceOf(AuthenticationError);
    expect(failure).toEqual(toPrometheusFailure(refused) as Error);
    const own = new ConnectionError("a redirect, refused");
    expect(failureOf(own, BUDGET)).toBe(own);
  });
});
