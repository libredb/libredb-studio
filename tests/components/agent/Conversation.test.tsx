import "../../setup-dom";

import React from "react";
import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { Conversation } from "@/components/agent/Conversation";
import { type ConversationShown, NOTHING_SHOWN, type ShownTurn } from "@/components/agent/conversation-turns";
import { failureOfCause } from "@/components/agent/conversation-wire";
import { ResultRows } from "@/components/agent/result-rows";
import type { AgentTurn } from "@/components/agent/turn-types";
import type { TurnHost } from "@/components/agent/Turn";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { AgentConversationServer, json } from "../../helpers/agent-conversation-server";
import { plantResizeObserver, sizeOf } from "../../helpers/agent-scroll";
import { agentTurn, turnResult } from "../../helpers/agent-turn";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

let sizes: ReturnType<typeof plantResizeObserver>;
beforeEach(() => {
  sizes = plantResizeObserver();
});
afterEach(() => {
  cleanup();
  sizes.restore();
  restoreGlobalFetch();
  jest.useRealTimers();
});

const NOW = new Date(2026, 11, 23, 12).getTime();
const shownTurn = (turn: Partial<AgentTurn> = {}, over: Partial<ShownTurn> = {}): ShownTurn => ({
  turn: agentTurn(turn),
  earlier: "none",
  attached: [],
  startedAtMs: NOW,
  newsAtMs: NOW,
  endedHere: false,
  ...over,
});
const working = (kind: "waiting" | "answer" = "waiting") =>
  shownTurn({ runId: "arun_9", state: "working", text: null, durationMs: null, working: { kind } });

const HOST: TurnHost = { masking: null };
type Props = Partial<Parameters<typeof Conversation>[0]> & { readonly turns?: readonly ShownTurn[] };
function conversation(first: Props) {
  const rows = first.rows ?? new ResultRows();
  const drawn = ({ turns = [], shown, ...over }: Props) => (
    <Conversation
      shown={{ ...NOTHING_SHOWN, turns, ...shown } as ConversationShown}
      connection="shop"
      model="qwen3.6"
      rows={rows}
      host={HOST}
      actions={{}}
      canChoose={false}
      {...over}
    >
      <p>Nothing yet</p>
    </Conversation>
  );
  const view = render(drawn(first));
  return { ...view, again: (props: Props) => view.rerender(drawn(props)) };
}

describe("a question with its answer", () => {
  test("a turn is an article headed by its question, shown as it was typed", () => {
    const question = "**Which** <b>customers</b>\nspent the most?";
    const { getByRole } = conversation({ turns: [shownTurn({ question })] });
    const article = getByRole("article");
    const heading = within(article).getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(question);
    expect(article.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(heading.querySelector("b, strong")).toBeNull();
  });

  test("what the question carried is named under it", () => {
    const attachments = ["Query 1, lines 2 to 4"];
    expect(conversation({ turns: [shownTurn({ attachments })] }).getByRole("article").textContent).toContain(
      "with Query 1, lines 2 to 4",
    );
  });

  test("facts stand outside the model's text", () => {
    const { getByText } = conversation({ turns: [shownTurn({ facts: [{ kind: "row-limit", rowCount: 500 }] })] });
    expect(getByText(/500/).contains(getByText("Acme spent the most."))).toBe(false);
    expect(getByText("Acme spent the most.").textContent).toBe("Acme spent the most.");
  });

  test("rows of an earlier question say so in their card, with the query that read them while that question is here", () => {
    const result = turnResult();
    const read = { kind: "read", of: "query", table: null, words: null, outcome: "done", message: null } as const;
    const first = shownTurn({
      opened: result,
      steps: [
        { kind: "schema", objectCount: 3 },
        { ...read, statement: result.statement, result, elapsedMs: 100 },
      ],
    });
    const second = shownTurn({
      runId: "arun_2",
      question: "And again?",
      opened: { ...result, statement: null },
      facts: [{ kind: "earlier-rows", queried: false }],
    });
    const card = (view: ReturnType<typeof conversation>) =>
      within(view.getAllByRole("article").at(-1) as HTMLElement).getByTestId("agent-result-card");
    const view = conversation({ turns: [first, second] });
    expect(card(view).textContent).toContain("These rows are from an earlier question. No new query was run.");
    fireEvent.click(within(card(view)).getByRole("button", { name: "Query" }));
    expect(card(view).textContent).toContain("select name, total from orders");

    // Too old to be on the screen, or not told: the sentence alone.
    for (const turns of [[second], [shownTurn({ opened: result }), second]]) {
      cleanup();
      const alone = card(conversation({ turns }));
      expect(alone.textContent).toContain("These rows are from an earlier question.");
      expect(within(alone).queryByRole("button", { name: "Query" })).toBeNull();
    }
  });

  test("a turn without a result has no card, and one query has one Open in new tab", () => {
    const onOpenInTab = mock((_: string) => {});
    const query = {
      statement: "select 1",
      effect: "read",
      reason: null,
      refusal: null,
      opens: true,
      facts: [],
    } as const;
    const { queryByRole, getAllByRole } = conversation({
      turns: [shownTurn({ queries: [query], text: "Here:\n```sql\nselect 1\n```" })],
      host: { ...HOST, onOpenInTab },
    });
    expect(queryByRole("group", { name: "Result" })).toBeNull();
    const buttons = getAllByRole("button", { name: /Open in new tab/ });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onOpenInTab).toHaveBeenCalledWith("select 1");
  });

  test("what it read so far is kept below the reason, which is on the screen once", () => {
    const { getAllByText, getByText, getByRole } = conversation({
      turns: [shownTurn({ state: "failed", failure: failureOfCause("model-unreachable") }, { endedHere: true })],
    });
    expect(getAllByText("What it read so far is kept below.")).toHaveLength(1);
    const alert = getByRole("alert");
    expect(alert.compareDocumentPosition(getByText("Acme spent the most.")) & 4).toBe(4);
  });

  test("a question that failed keeps the rows it read, and without anything read promises nothing", async () => {
    const server = new AgentConversationServer();
    const result = { rows: [{ name: "Acme" }], fields: ["name"], rowCount: 1 };
    const body = { runId: "arun_1", correlationId: "c1", operationId: "sql.query.read", result };
    server.instead.set("GET /api/agent/runs/arun_1/artifacts/c1", () => json(body));
    const failed = {
      runId: "arun_1",
      state: "failed",
      text: null,
      failure: failureOfCause("model-unreachable"),
    } as const;
    const view = conversation({
      turns: [shownTurn({ ...failed, opened: turnResult({ runId: "arun_1", rowCount: 1 }) })],
    });
    await act(async () => {});
    expect(view.getByText("What it read so far is kept below.")).toBeTruthy();
    expect(within(view.getByRole("group", { name: "Result" })).getByRole("cell").textContent).toBe("Acme");
    view.again({ turns: [shownTurn({ ...failed, opened: null })] });
    expect(view.queryByText("What it read so far is kept below.")).toBeNull();
    expect(view.queryByRole("group", { name: "Result" })).toBeNull();
  });

  test.each([
    ["not-sent", "Earlier questions are not sent to the model on this server."],
    ["repointed", "The connection reads another database now, so the model did not get the earlier questions."],
    ["unread", "The earlier questions could not be read, so the model did not get them."],
  ] as const)("that the model did not get the earlier questions is never folded: %s", (earlier, sentence) => {
    const { getByText, getAllByText } = conversation({ turns: [shownTurn({ steps: [], model: null }, { earlier })] });
    expect(getAllByText(sentence)).toHaveLength(1);
    expect(getByText(sentence).closest("details, [hidden], [data-state=closed]")).toBeNull();
  });

  test("shortened earlier messages are said before the question, outside its article", () => {
    const { getByText } = conversation({ turns: [shownTurn({ earlierShortened: true })] });
    expect(getByText(/Earlier messages were shortened/).closest("article")).toBeNull();
  });

  test("Correct this answer stands on the last answer only, and not beside a failure or a working question", () => {
    const onCorrect = mock(() => {});
    const correct = { name: "Correct this answer" };
    const view = conversation({
      turns: [shownTurn(), shownTurn({ runId: "arun_2", state: "not-answered" })],
      onCorrect,
    });
    const [button, ...others] = view.getAllByRole("button", correct);
    expect(others).toEqual([]);
    expect(button.closest("article")).toBe(view.getAllByRole("article")[1]);
    fireEvent.click(button);
    expect(onCorrect).toHaveBeenCalledTimes(1);
    view.again({ turns: [shownTurn(), working()], onCorrect });
    expect(view.queryByRole("button", correct)).toBeNull();
    view.again({ turns: [shownTurn({ state: "failed", failure: failureOfCause("model-unreachable") })], onCorrect });
    expect(view.queryByRole("button", correct)).toBeNull();
  });
});

describe("the rows of the answers", () => {
  const HELD = (run: number) => `GET /api/agent/runs/arun_${run}/artifacts/c1`;
  const answers = (count: number) =>
    Array.from({ length: count }, (_, index) => {
      const runId = `arun_${index + 1}`;
      return shownTurn({ runId, question: `Question ${index + 1}`, opened: turnResult({ runId, rowCount: 6 }) });
    });
  const served = (runId: string) => ({
    runId,
    correlationId: "c1",
    operationId: "sql.query.read",
    result: { rows: Array.from({ length: 6 }, () => ({ name: "Acme" })), fields: ["name"], rowCount: 6 },
  });

  test("the newest three read their rows by themselves, an older one on a press", async () => {
    const server = new AgentConversationServer();
    for (const run of [1, 2, 3, 4, 5]) server.instead.set(HELD(run), () => json(served(`arun_${run}`)));
    const onShowRows = mock(() => {});
    const view = conversation({ turns: answers(5), host: { ...HOST, onShowRows } });
    await act(async () => {});
    expect(server.requests.map(({ path }) => path.split("/")[4])).toEqual(["arun_3", "arun_4", "arun_5"]);
    const first = within(view.getAllByRole("article")[0]);
    await act(async () => fireEvent.click(first.getByRole("button", { name: "Show" })));
    expect(first.getAllByRole("cell")[0].textContent).toBe("Acme");
    fireEvent.click(first.getByRole("button", { name: /^Show all/ }));
    expect(onShowRows).toHaveBeenCalledWith(expect.objectContaining({ runId: "arun_1" }), "Question 1");
  });

  test("the card says that the agent is off, and other refusals in the server's words", async () => {
    const server = new AgentConversationServer();
    const result = { runId: "arun_1", correlationId: "c1", resultId: "r1" };
    const refusals = [
      [
        json({ error: "x", code: ApiErrorCode.AGENT_OFF }, 404),
        "The agent is switched off. Your conversations are kept. Ask an administrator, or check again later.",
      ],
      [json({ error: "The server says why." }, 409), "The server says why."],
    ] as const;
    for (const [refusal, sentence] of refusals) {
      server.instead.set(HELD(1), () => refusal.clone());
      server.instead.set("POST /api/agent/runs/arun_1/results/r1/read", () => refusal.clone());
      const rows = new ResultRows();
      await rows.read(result);
      expect(rows.of(result)).toEqual({ state: "unreadable", sentence });
      await rows.readAgain(result);
      expect(rows.of(result)).toEqual({ state: "unreadable", sentence });
    }
  });
});

describe("while a question is answered", () => {
  test("the working line has the step and the seconds, and names the model after ten quiet seconds", () => {
    jest.useFakeTimers({ now: NOW });
    const { getByTestId } = conversation({ turns: [working()] });
    const line = getByTestId("agent-working");
    expect(line.textContent).toBe("Working0 s");
    act(() => jest.advanceTimersByTime(9_000));
    expect(line.textContent).toBe("Working9 s");
    act(() => jest.advanceTimersByTime(1_000));
    expect(line.textContent).toBe("Waiting for the model.10 s");
    expect(line.querySelector("[aria-hidden]")?.className).toContain("motion-reduce:animate-none");
  });

  test("a query that takes long is not blamed on the model, and a cut wire is said", () => {
    jest.useFakeTimers({ now: NOW + 30_000 });
    const turns = [shownTurn({ state: "working", text: null, working: { kind: "query" } })];
    const view = conversation({ turns });
    expect(view.getByTestId("agent-working").textContent).not.toContain("Waiting for the model");
    view.again({ turns, shown: { ...NOTHING_SHOWN, turns, reconnecting: true } });
    expect(view.getByTestId("agent-working").textContent).toBe("The connection to Studio was cut, trying again.30 s");
  });

  test("steps are said in the status at most every five seconds, the log itself is silent", () => {
    jest.useFakeTimers({ now: NOW });
    const view = conversation({ turns: [working()] });
    const said = () => view.getByTestId("agent-status").textContent;
    expect(view.getByRole("log", { name: "Conversation" }).getAttribute("aria-live")).toBe("off");
    act(() => jest.advanceTimersByTime(0));
    expect(said()).toBe("Working");
    view.again({ turns: [working("answer")] });
    act(() => jest.advanceTimersByTime(4_900));
    expect(said()).toBe("Working");
    act(() => jest.advanceTimersByTime(100));
    expect(said()).not.toBe("Working");
    view.again({ turns: [shownTurn({ opened: turnResult({ rowCount: 10 }) }, { endedHere: true })] });
    expect(said()).toBe("Answer ready, 10 rows");
  });

  test("a stop is said, a failure is the alert's, and an old answer is no news", () => {
    const view = conversation({ turns: [shownTurn()] });
    const said = () => view.getByTestId("agent-status").textContent;
    expect(said()).toBe("");
    view.again({ turns: [shownTurn({ state: "stopped" }, { endedHere: true })] });
    expect(said()).toBe("The answer was stopped");
    view.again({ turns: [shownTurn({ failure: failureOfCause("model-unreachable") }, { endedHere: true })] });
    expect(said()).toBe("");
  });
});

describe("the view", () => {
  test("nothing yet and a conversation that is being read are two things", () => {
    const view = conversation({});
    expect(view.getByText("Nothing yet")).toBeTruthy();
    view.again({ shown: { ...NOTHING_SHOWN, opening: true } });
    expect(view.queryByText("Nothing yet")).toBeNull();
    expect(view.getByText("Reading the conversation.")).toBeTruthy();
  });

  test("it follows only a reader at the end, else there is Latest", () => {
    const view = conversation({ turns: [shownTurn()] });
    const log = view.getByRole("log");
    const latest = () => view.queryByRole("button", { name: "Latest" });
    sizeOf(log, { text: 1_000, box: 400 });
    act(() => sizes.resized());
    expect(log.scrollTop).toBe(600);
    // It grew before the event of the scrolling arrived: nobody went up.
    sizeOf(log, { text: 1_200, box: 400 });
    fireEvent.scroll(log);
    act(() => sizes.resized());
    expect(log.scrollTop).toBe(800);
    log.scrollTop = 300;
    fireEvent.scroll(log);
    sizeOf(log, { text: 1_500, box: 400 });
    act(() => sizes.resized());
    expect(log.scrollTop).toBe(300);
    fireEvent.click(latest() as HTMLElement);
    expect(log.scrollTop).toBe(1_100);
    expect(latest()).toBeNull();
  });

  test("a resize keeps the end in view, with one observer", () => {
    const view = conversation({ turns: [shownTurn()] });
    const log = view.getByRole("log");
    sizeOf(log, { text: 1_000, box: 400 });
    act(() => sizes.resized());
    sizeOf(log, { text: 1_000, box: 200 });
    act(() => sizes.resized());
    expect(log.scrollTop).toBe(800);
    view.again({ turns: [shownTurn(), working()] });
    expect(sizes.made()).toBe(1);
  });

  test("a new question is read from its end, also by a reader who went up", () => {
    const view = conversation({ turns: [shownTurn()] });
    const log = view.getByRole("log");
    sizeOf(log, { text: 1_000, box: 400 });
    act(() => sizes.resized());
    log.scrollTop = 0;
    fireEvent.scroll(log);
    view.again({ turns: [shownTurn(), shownTurn({ runId: "arun_2" })] });
    expect(log.scrollTop).toBe(600);
  });
});
