import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { StepsLine } from "@/components/agent/StepsLine";
import type { AgentTurn, AgentTurnResult, AgentTurnStep } from "@/components/agent/turn-types";
import { agentTurn, turnResult } from "../../helpers/agent-turn";

afterEach(cleanup);

const read = (over: Partial<Extract<AgentTurnStep, { kind: "read" }>> = {}): AgentTurnStep => {
  const result = turnResult();
  return {
    kind: "read",
    of: "query",
    table: null,
    words: null,
    outcome: "done",
    statement: result.statement,
    result,
    elapsedMs: 100,
    message: null,
    ...over,
  };
};

const opened = (
  over: Partial<AgentTurn>,
  onShow?: (result: AgentTurnResult) => void,
  earlier: "none" | "sent" = "none",
) => {
  const line = render(<StepsLine turn={agentTurn(over)} earlier={earlier} onShow={onShow} />);
  fireEvent.click(line.getAllByRole("button")[0]);
  return line;
};

describe("the line under an answer", () => {
  test("the fold is a button that says whether it is open", () => {
    const { getByRole, container } = render(
      <StepsLine
        turn={agentTurn({ steps: [read()], queryCount: 2, tables: ["orders", "customers"] })}
        earlier="none"
      />,
    );
    const fold = getByRole("button", { name: "Ran 2 queries on orders and customers, 14 s" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("li")).toBeNull();
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(fold.getAttribute("aria-controls") ?? "")?.querySelector("li")).toBeTruthy();
  });

  test("a turn that has nothing to open is a line and no button", () => {
    const { queryByRole, container } = render(<StepsLine turn={agentTurn()} earlier="none" />);
    expect(queryByRole("button")).toBeNull();
    expect(container.textContent).toBe("Nothing was read, 14 s");
  });

  test("each other result has Show, named with its line, and the open one has none", () => {
    const onShow = mock((_: AgentTurnResult) => {});
    const other = turnResult({ correlationId: "c0", rowCount: 5 });
    const { getAllByRole, getByRole } = opened(
      { steps: [read({ result: other }), read()], opened: turnResult() },
      onShow,
    );
    expect(getAllByRole("button", { name: /^Show/ })).toHaveLength(1);
    fireEvent.click(getByRole("button", { name: "Show: Ran a query, 5 rows, 0.1 s" }));
    expect(onShow).toHaveBeenCalledWith(other);
  });

  test("without a host to show rows no Show is offered", () => {
    expect(opened({ steps: [read()] }).queryByRole("button", { name: /^Show/ })).toBeNull();
  });

  test("a query that failed keeps its text and the database's words, as text", () => {
    const { container } = opened({
      steps: [read({ outcome: "failed", result: null, statement: "select totl", message: "no column <b>totl</b>" })],
    });
    expect(container.textContent).toContain("A query failed, 0.1 s");
    expect(container.querySelector("pre")?.textContent).toBe("select totl");
    expect(container.querySelector("blockquote")?.textContent).toBe("no column <b>totl</b>");
    expect(container.querySelector("b")).toBeNull();
  });

  test("what the model said before it went on, a compared plan and a noted reading are all readable", () => {
    const { container } = opened({
      steps: [
        { kind: "text", text: "Let me **look**." },
        { kind: "plans-compared", statement: "select 2" },
        { kind: "noted", headline: "Sampled the widgets", detail: "3 widgets" },
        { kind: "schema-part-unread", part: "the indexes", reason: "permission denied" },
      ],
    });
    expect(container.querySelector("strong")?.textContent).toBe("look");
    expect(container.querySelector("pre")?.textContent).toBe("select 2");
    expect(container.textContent).toContain("3 widgets");
    expect(container.textContent).toContain("permission denied");
  });

  test("the schema is one line, whether it was read or not", () => {
    const { container } = opened({
      steps: [{ kind: "schema", objectCount: 120 }, { kind: "schema-unread" }, { kind: "column-values-unread" }],
    });
    expect([...container.querySelectorAll("li")].map((line) => line.textContent)).toEqual([
      "Read the names of 120 tables",
      "The schema could not be read",
      "The values of columns could not be read, so the model worked without them",
    ]);
  });

  test("what the reading left out is told in lines of the engine's own words, a name as text", () => {
    const { container } = opened({
      steps: [
        { kind: "schema", objectCount: 5_000 },
        {
          kind: "schema-read-in-part",
          container: "Sales.erp",
          held: { label: "Table", labelPlural: "Tables", count: 6_000, held: 5_000 },
        },
        {
          kind: "schema-left-out",
          container: "<b>dbo</b>",
          kinds: [{ label: "Table", labelPlural: "Tables", count: 5_200, held: 0 }],
        },
        {
          kind: "schema-left-out-more",
          counts: [{ count: 25, label: "Schema", labelPlural: "Schemas" }],
          named: true,
        },
        { kind: "schema-more-in-part", count: { count: 1, label: "Schema", labelPlural: "Schemas" } },
        { kind: "schema-columns-left-out", objectCount: 1 },
        { kind: "schema-reading-ended", afterMs: 10_000 },
      ],
    });
    expect([...container.querySelectorAll("li")].map((line) => line.textContent)).toEqual([
      "Read the names of 5,000 tables",
      "Read 5,000 of the 6,000 tables of Sales.erp",
      'Did not read "<b>dbo</b>": 5,200 tables',
      "Did not read 25 more schemas",
      "Read 1 more schema in part",
      "Did not read the columns of 1 table",
      "The reading ended after 10 seconds",
    ]);
    expect(container.querySelector("b")).toBeNull();
  });

  test("the model and the window it used are in the fold", () => {
    const model = { id: "qwen3.6:35b", used: { usedTokens: 9_840, windowTokens: 32_768, measured: true } };
    expect(opened({ model }).container.textContent).toContain("Model: qwen3.6:35b, used 9,840 of 32,768 tokens");
  });

  test("a follow-up says what the model has of the earlier questions", () => {
    expect(opened({ steps: [read()] }, undefined, "sent").container.textContent).toContain(
      "The model has the earlier questions, answers and queries, and may have rows of their results.",
    );
  });

  test("no text of an opened fold is smaller than twelve pixels", () => {
    const fence = "```";
    const { container } = opened({ steps: [{ kind: "text", text: `Try:\n${fence}\nselect 1\n${fence}` }, read()] });
    expect(container.innerHTML).not.toMatch(/text-\[0\.\d+rem\]/);
  });

  test("a fact is never in the fold", () => {
    const { container } = opened({ steps: [read()], facts: [{ kind: "schema-incomplete", part: "the indexes" }] });
    expect(container.textContent).not.toContain("Studio could not read the indexes");
  });
});
