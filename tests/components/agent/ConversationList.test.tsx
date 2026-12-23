import "../../setup-dom";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConversationList } from "@/components/agent/ConversationList";
import { failureOfCause } from "@/components/agent/conversation-wire";
import type { AgentTurnFailure } from "@/components/agent/turn";
import { AGENT_HISTORY_MAX_CONVERSATIONS } from "@/lib/agent/execution-policy";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { AgentConversationServer, json } from "../../helpers/agent-conversation-server";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

const LIST = "GET /api/agent/conversations";
const NOON = new Date(new Date().setHours(12, 0, 0, 0)).getTime();
const DAY = 86_400_000;
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  connectionId: "seed:shop",
  question: `Question ${id}`,
  questionCount: 3,
  updatedAtMs: NOON,
  state: "answered",
  ...over,
});

let server: AgentConversationServer;
beforeEach(() => {
  server = new AgentConversationServer();
});
afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

type Open = (id: string, signal: AbortSignal) => Promise<AgentTurnFailure | null>;
function list(conversations: readonly unknown[], onOpen: Open = async () => null, nextCursor: string | null = null) {
  server.instead.set(LIST, () => json({ conversations, nextCursor }));
  const onEscape = mock(() => {});
  const nameOf = (id: string) => (id === "seed:shop" ? "shop_db" : null);
  return { ...render(<ConversationList nameOf={nameOf} onOpen={onOpen} onEscape={onEscape} />), onEscape };
}

describe("the list of the conversations", () => {
  test("a conversation has its question, connection, count and time, under its day", async () => {
    const view = list([
      item("a"),
      item("b", { state: "working", questionCount: 1 }),
      item("c", { state: "failed", updatedAtMs: NOON - DAY }),
      item("d", { connectionId: "own:gone", updatedAtMs: new Date(2024, 2, 4, 9, 5).getTime() }),
    ]);
    await view.findByText("Question a");
    const texts = view.getAllByRole("region").map((day) => day.textContent);
    expect(texts).toEqual([
      "TodayQuestion ashop_db, 3 questions, 12:00Question bWorkingshop_db, 1 question, 12:00",
      "YesterdayQuestion cFailedshop_db, 3 questions, 12:00",
      "March 4, 2024Question dconnection no longer here, 3 questions, 09:05",
    ]);
  });

  test("an item of another shape is skipped, and a long or Unicode question is shown as typed", async () => {
    const question = "Kaç sipariş? ".repeat(40).trim();
    const view = list([{ id: 1 }, item("a", { question })]);
    expect((await view.findByText(question)).textContent).toBe(question);
    expect(view.getAllByRole("listitem")).toHaveLength(1);
  });

  test("Find looks through the questions, and says when none has the words", async () => {
    const view = list([item("a", { question: "Top customers" }), item("b", { question: "Slow checkout" })]);
    await view.findByText("Top customers");
    const find = view.getByRole("searchbox", { name: "Find" });
    expect(document.activeElement).toBe(find);
    fireEvent.change(find, { target: { value: " CHECK" } });
    expect(view.queryByText("Top customers")).toBeNull();
    fireEvent.change(find, { target: { value: "zzz" } });
    expect(view.getByText("No question here has these words.")).toBeTruthy();
  });

  test("empty, refused and unreachable are three sentences", async () => {
    await list([]).findByText("No conversations yet.");
    cleanup();
    server.instead.set(LIST, () => json({ error: "Too many requests.", code: ApiErrorCode.RATE_LIMITED }, 429));
    const refused = render(<ConversationList nameOf={() => null} onOpen={async () => null} onEscape={() => {}} />);
    await refused.findByText("Too many requests.");
    server.instead.set(LIST, () => {
      throw new TypeError("offline");
    });
    fireEvent.click(refused.getByRole("button", { name: "Check again" }));
    await refused.findByText("The conversations could not be read.");
    server.instead.set(LIST, () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401));
    fireEvent.click(refused.getByRole("button", { name: "Check again" }));
    await refused.findByText("Your session ended. Sign in again.");
  });

  test("older conversations are appended once", async () => {
    const view = list([item("a")], undefined, "next page");
    const older = await view.findByRole("button", { name: "Show older" });
    server.instead.set(`${LIST}?cursor=next%20page`, () =>
      json({ conversations: [item("a"), item("b")], nextCursor: null }),
    );
    fireEvent.click(older);
    fireEvent.click(older);
    await view.findByText("Question b");
    expect(view.getAllByRole("listitem")).toHaveLength(2);
    expect(server.requests.filter(({ path }) => path.includes("cursor"))).toHaveLength(1);
    expect(view.queryByText("Older conversations are not listed.")).toBeNull();
  });

  test("where the server keeps no more, that is said", async () => {
    const all = Array.from({ length: AGENT_HISTORY_MAX_CONVERSATIONS }, (_, index) => item(`${index}`));
    await list(all).findByText("Older conversations are not listed.");
  });

  test("a conversation that cannot be opened says why, and the next press clears it", async () => {
    const answers = [
      failureOfCause("conversation-gone"),
      failureOfCause("conversation-not-read", "It was made by a later release."),
      null,
    ];
    const view = list([item("a")], async () => answers.shift() ?? null);
    const press = async () => fireEvent.click(await view.findByRole("button", { name: /Question a/ }));
    await press();
    expect((await view.findByRole("alert")).textContent).toBe("This conversation is no longer on this server.");
    await press();
    await view.findByText("It was made by a later release.");
    await press();
    await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  });

  test("the last one asked for is the one shown", async () => {
    const asked: { id: string; signal: AbortSignal; refuse: () => void }[] = [];
    const view = list([item("a"), item("b")], (id, signal) => {
      const answer = Promise.withResolvers<AgentTurnFailure | null>();
      asked.push({ id, signal, refuse: () => answer.resolve(failureOfCause("conversation-gone")) });
      return answer.promise;
    });
    fireEvent.click(await view.findByRole("button", { name: /Question a/ }));
    fireEvent.click(view.getByRole("button", { name: /Question b/ }));
    expect(asked.map(({ id, signal }) => [id, signal.aborted])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    await act(async () => asked[0].refuse());
    expect(view.queryByRole("alert")).toBeNull();
    view.unmount();
    expect(asked[1].signal.aborted).toBe(true);
  });

  test("a list that is left while it is read is not waited for", async () => {
    let signal: AbortSignal | null | undefined;
    server.instead.set(LIST, (init) => {
      signal = init?.signal;
      return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal?.reason)));
    });
    const view = render(<ConversationList nameOf={() => null} onOpen={async () => null} onEscape={() => {}} />);
    expect(view.getByText("Reading the conversations.")).toBeTruthy();
    view.unmount();
    await act(async () => {});
    expect(signal?.aborted).toBe(true);
  });

  test("Escape leaves the list", async () => {
    const view = list([item("a")]);
    fireEvent.keyDown(await view.findByRole("searchbox"), { key: "a" });
    expect(view.onEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(view.getByRole("searchbox"), { key: "Escape" });
    expect(view.onEscape).toHaveBeenCalledTimes(1);
  });
});
