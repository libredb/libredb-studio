import { describe, expect, test } from "bun:test";
import { answerTextOf, readsOfAnswer } from "@/lib/agent/run-answer";
import type { AgentReportClaim, AgentRunEvent } from "@/lib/agent/types";

const reference = (id: string) => ({
  correlationId: `corr_${id}`,
  runId: "arun_1",
  operationId: "sql.query.read",
  summary: { rowCount: 3, columnNames: ["id"], elapsedMs: 1 },
});
/** A completed call as the ledger holds it, with the statement it drafted. */
const call = (id: string, tool = "run_read_query"): readonly AgentRunEvent[] => [
  { kind: "statement-drafted", atMs: 1, stepId: `step_${id}`, sql: `SELECT ${id}`, rationale: `why ${id}` },
  { kind: "tool-invoked", atMs: 1, stepId: `step_${id}`, tool },
  { kind: "tool-completed", atMs: 1, stepId: `step_${id}`, artifact: reference(id), resultId: `r${id}` },
];
const claim = (text: string, ...cited: readonly string[]): AgentReportClaim => ({
  claim: text,
  evidence: [
    { source: "context-snapshot", fingerprint: "ctx_1" },
    ...cited.map((id) => ({ source: "artifact" as const, correlationId: `corr_${id}` })),
  ],
});
const report = (...claims: readonly AgentReportClaim[]): AgentRunEvent => ({
  kind: "report-composed",
  atMs: 2,
  claims,
});
const closing = (text: string): AgentRunEvent => ({ kind: "closing-statement", atMs: 3, text });
const namesOf = (events: readonly AgentRunEvent[]) => readsOfAnswer(events).map(({ resultId }) => resultId);

describe("what a run answered in words", () => {
  test("is the claims of its report, also where it wrote a text after it", () => {
    expect(answerTextOf([report(claim("Nine departments."), claim("Sales is the largest.")), closing("Done.")])).toBe(
      "Nine departments.\n\nSales is the largest.",
    );
  });

  test("is its closing text where it filed no report, and null where it wrote neither", () => {
    expect(answerTextOf([...call("1"), closing("There are three.")])).toBe("There are three.");
    expect(answerTextOf(call("1"))).toBeNull();
  });
});

describe("the reads an answer rests on", () => {
  test("are the ones its claims cite, in the order they were made", () => {
    const events = [...call("1"), ...call("2"), ...call("3"), report(claim("b", "3"), claim("a", "1"))];
    expect(namesOf(events)).toEqual(["r1", "r3"]);
    expect(readsOfAnswer(events)[0]).toEqual({
      resultId: "r1",
      statement: "SELECT 1",
      rationale: "why 1",
      artifact: reference("1"),
    });
  });

  test("hold the result it presented as its answer", () => {
    const presented: AgentRunEvent = {
      kind: "answer-composed",
      atMs: 2,
      sql: "SELECT 1",
      artifact: reference("1"),
      presentation: { kind: "table" },
      handover: "none",
    };
    expect(namesOf([...call("1"), ...call("2"), ...call("3"), presented])).toEqual(["r1"]);
  });

  test("are its last two where it names none of them", () => {
    const reads = [...call("1"), ...call("2"), ...call("3")];
    expect(namesOf([...reads, closing("There are three.")])).toEqual(["r2", "r3"]);
    expect(namesOf([...reads, report(claim("From the plan.", "9"))])).toEqual(["r2", "r3"]);
  });

  test("are no plans, no readings and no read that stored nothing", () => {
    const [drafted, invoked] = call("4");
    const refused: AgentRunEvent = {
      kind: "tool-refused",
      atMs: 1,
      stepId: "step_4",
      refusal: { class: "policy-denied", reasonCode: "INPUT_VALIDATION_FAILED" },
    };
    expect(namesOf([...call("1"), ...call("2", "inspect_plan"), drafted!, invoked!, refused])).toEqual(["r1"]);
    expect(namesOf([])).toEqual([]);
  });
});

describe("an answer in text", () => {
  const ended = (id?: string): AgentRunEvent => ({
    kind: "run-finished",
    atMs: 4,
    status: "succeeded",
    answerText: "Sales leads with 74.",
    ...(id === undefined ? {} : { answerResult: { resultId: `r${id}`, artifact: reference(id) } }),
  });

  test("is what the run answered, and rests on the result it opens with and on its last two reads", () => {
    expect(answerTextOf([...call("1"), ended("1")])).toBe("Sales leads with 74.");
    const reads = ["1", "2", "3", "4"].flatMap((id) => call(id));
    expect(namesOf([...reads, ended("1")])).toEqual(["r1", "r3", "r4"]);
    expect(namesOf([...reads, ended("4")])).toEqual(["r3", "r4"]);
    expect(namesOf([...reads, ended()])).toEqual(["r3", "r4"]);
  });
});
