import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { AnswerCard, answerCardState } from "@/components/agent/AnswerCard";
import { foldLedgerEntries } from "@/components/agent/timeline";
import type { AgentLedgerEntry } from "@/lib/agent/run-store";
import type { AgentAnswerFact, AgentRunEvent } from "@/lib/agent/types";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";

/** The answer of a run that ended in text (#3889), drawn from the ledger such a run writes. */

afterEach(cleanup);

const artifact = (id: string, rowCount: number, runId = "arun_1", operationId = "sql.query.read") => ({
  correlationId: `corr_${id}`,
  runId,
  operationId,
  summary: { rowCount, columnNames: ["name"], elapsedMs: 3 },
});

const read = (id: string, sql: string, rowCount: number, operationId?: string): AgentRunEvent[] => [
  { kind: "statement-drafted", atMs: 2, stepId: `step_${id}`, sql, rationale: "count" },
  {
    kind: "tool-completed",
    atMs: 3,
    stepId: `step_${id}`,
    resultId: id,
    rowsShown: 5,
    artifact: artifact(id, rowCount, "arun_1", operationId),
  },
];

const finished = (fields: Partial<Extract<AgentRunEvent, { kind: "run-finished" }>>): AgentRunEvent => ({
  kind: "run-finished",
  atMs: 9,
  status: "succeeded",
  stopReason: "answered-in-text",
  goalVerdict: { outcome: "answered", verifier: "agent-investigation.2", unmet: [] },
  ...fields,
});

const timelineOf = (...events: AgentRunEvent[]) =>
  foldLedgerEntries([
    {
      kind: "run-opened",
      atMs: 1,
      runId: "arun_1",
      mode: "agent",
      actor: { sessionId: "ada", role: "user" },
      connectionId: "seed:sales",
      objective: "who leads",
      verifier: "agent-investigation.2",
    },
    ...events.map((event): AgentLedgerEntry => ({ kind: "event", event })),
  ]);

describe("the card of an answer in text", () => {
  test("shows the text, and every read behind it with its statement, its name, its rows and the limit", () => {
    const timeline = timelineOf(
      ...read("r1", "SELECT a FROM t", 200),
      ...read("r2", "SELECT b FROM t", 1),
      finished({ answerText: "**Sales** leads.", answerResult: { resultId: "r2", artifact: artifact("r2", 1) } }),
    );
    expect(answerCardState(timeline)).toBe("text");
    const view = render(<AnswerCard timeline={timeline} />);
    const text = view.getByTestId("agent-answer-text-prose");
    expect(text.textContent).toContain("Sales leads.");
    expect(text.querySelector("strong")?.textContent).toBe("Sales");
    const reads = view.getAllByTestId("agent-answer-read").map((node) => node.textContent);
    expect(reads[0]).toContain("r1 · 200 rows · the most the agent reads at once");
    expect(reads[0]).toContain("SELECT a FROM t");
    expect(reads[1]).toContain("r2 · 1 row");
    expect(reads[1]).not.toContain("the most");
    expect(view.queryByTestId("agent-answer-facts")).toBeNull();
  });

  test("a plan stands in the evidence as a plan of a query that was not run", () => {
    const plan = read("r1", "SELECT a FROM t", 1, "sql.explain.estimate");
    const alone = render(<AnswerCard timeline={timelineOf(...plan, finished({ answerText: "It scans." }))} />);
    expect(alone.getByTestId("agent-answer-evidence").querySelector("summary")?.textContent).toBe("Evidence · 1 plan");
    const row = alone.getByTestId("agent-answer-read").textContent;
    expect(row).toContain("r1 · plan only, the query was not run");
    expect(row).toContain("SELECT a FROM t");
    expect(row).not.toMatch(/\d rows?/);
    cleanup();
    const both = render(
      <AnswerCard
        timeline={timelineOf(...plan, ...read("r2", "SELECT 1", 1), finished({ answerText: "It scans." }))}
      />,
    );
    expect(both.getByTestId("agent-answer-evidence").querySelector("summary")?.textContent).toBe(
      "Evidence · 1 read, 1 plan",
    );
  });

  test("says each fact the ending recorded", () => {
    const facts: readonly (readonly [AgentAnswerFact, string])[] = [
      [{ kind: "no-query" }, "No query was run for this answer."],
      [{ kind: "row-limit", rowCount: 200 }, "200 rows is the most the agent reads at once. There may be more."],
      [{ kind: "part-read", shown: 40, rowCount: 200 }, "The model read 40 of these 200 rows."],
      [{ kind: "unknown-result" }, "The answer names a result that does not exist."],
      [{ kind: "reply-cut" }, "The answer was cut at the model's limit."],
    ];
    const timeline = timelineOf(finished({ answerText: "So.", answerFacts: facts.map(([fact]) => fact) }));
    const view = render(<AnswerCard timeline={timeline} />);
    const said = [...view.getByTestId("agent-answer-facts").querySelectorAll("li")].map((node) => node.textContent);
    expect(said).toEqual(facts.map(([, sentence]) => sentence));
    expect(view.queryByTestId("agent-answer-evidence")).toBeNull();
  });

  test("offers the result it opens with, under the run that read it", () => {
    const onShowArtifact = mock();
    const timeline = timelineOf(
      finished({ answerText: "As before.", answerResult: { resultId: "r1", artifact: artifact("r1", 4, "arun_0") } }),
    );
    const view = render(<AnswerCard timeline={timeline} onShowArtifact={onShowArtifact} />);
    fireEvent.click(view.getByTestId("agent-answer-show-result"));
    expect(onShowArtifact).toHaveBeenCalledWith("corr_r1", undefined, "arun_0");
    expect(timeline.items.at(-1)).toMatchObject({ isAnswer: true, artifactId: "corr_r1", artifactRunId: "arun_0" });
  });

  test("labels each suggested query, also in the name of the control that takes it to the editor", () => {
    const onApplyStatement = mock();
    const block = (sql: string) => `\`\`\`sql\n${sql}\n\`\`\``;
    const timeline = timelineOf(
      finished({
        answerText: ["Run one:", block("UPDATE t SET a = 1"), block("VACUUM t"), block("SELECT 1")].join("\n"),
        suggestedQueries: [
          { sql: "UPDATE t SET a = 1", effect: "change" },
          { sql: "VACUUM t", effect: "unknown" },
          { sql: "SELECT 1", effect: "read" },
        ],
      }),
    );
    const view = render(<AnswerCard timeline={timeline} onApplyStatement={onApplyStatement} />);
    const labels = ["Changes data. Not run.", "May change data. Not run.", "Not run."];
    expect(view.getAllByTestId("prose-code-note").map((node) => node.textContent)).toEqual(labels);
    const apply = view.getAllByTestId("prose-code-apply");
    expect(apply.map((node) => node.getAttribute("aria-label"))).toEqual(
      labels.map((label) => `Apply to editor. ${label}`),
    );
    expect(onApplyStatement).not.toHaveBeenCalled();
    fireEvent.click(apply[0] as HTMLElement);
    expect(onApplyStatement).toHaveBeenCalledWith("UPDATE t SET a = 1");
  });

  test("a run that ended without an answer has no such card", () => {
    const timeline = timelineOf(finished({ stopReason: "model-stopped" }));
    expect(timeline.textAnswer).toBeNull();
    expect(answerCardState(timeline)).toBeNull();
  });
});
