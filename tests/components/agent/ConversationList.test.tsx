import "../../setup-dom";

import React from "react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { ConversationList } from "@/components/agent/ConversationList";
import { failureOfCause } from "@/components/agent/conversation-wire";
import type { AgentTurnFailure } from "@/components/agent/turn-types";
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
  const nameOf = (id: string) => (id === "seed:shop" ? "shop_db" : null);
  return render(<ConversationList open={null} nameOf={nameOf} onOpen={onOpen} />);
}

describe("the list where no database is open", () => {
  test("a conversation has its question, connection, count and time, under its day", async () => {
    const view = list([
      item("a"),
      item("b", { state: "working", questionCount: 1 }),
      item("c", { state: "failed", updatedAtMs: NOON - DAY }),
      item("e", { catalog: "eu", updatedAtMs: NOON - DAY }),
      item("d", { connectionId: "own:gone", updatedAtMs: new Date(2024, 2, 4, 9, 5).getTime() }),
    ]);
    await view.findByText("Question a");
    const texts = view.getAllByRole("region").map((day) => day.textContent);
    expect(texts).toEqual([
      "TodayQuestion ashop_db, 3 questions, 12:00Question bWorkingshop_db, 1 question, 12:00",
      "YesterdayQuestion cFailedshop_db, 3 questions, 12:00Question eshop_db, database eu, 3 questions, 12:00",
      "March 4, 2024Question dconnection no longer here, 3 questions, 09:05",
    ]);
  });

  test("an item of another shape is skipped, and a long or Unicode question is shown as typed", async () => {
    const question = "Kaç sipariş? ".repeat(40).trim();
    const view = list([{ id: 1 }, item("b", { catalog: 7 }), item("a", { question })]);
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

  test("empty, refused, unreachable, signed out and switched off have a sentence each", async () => {
    await list([]).findByText("No conversations yet.");
    cleanup();
    server.instead.set(LIST, () => json({ error: "Too many requests.", code: ApiErrorCode.RATE_LIMITED }, 429));
    const refused = render(<ConversationList open={null} nameOf={() => null} onOpen={async () => null} />);
    await refused.findByText("Too many requests.");
    server.instead.set(LIST, () => {
      throw new TypeError("offline");
    });
    fireEvent.click(refused.getByRole("button", { name: "Check again" }));
    await refused.findByText("The conversations could not be read.");
    server.instead.set(LIST, () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401));
    fireEvent.click(refused.getByRole("button", { name: "Check again" }));
    await refused.findByText("Your session ended. Sign in again.");
    server.instead.set(LIST, () => json({ error: "x", code: ApiErrorCode.AGENT_OFF }, 404));
    fireEvent.click(refused.getByRole("button", { name: "Check again" }));
    await refused.findByText(
      "The agent is switched off. Your conversations are kept. Ask an administrator, or check again later.",
    );
  });

  test("older conversations are appended once", async () => {
    const view = list([item("a")], undefined, "next page");
    const older = await view.findByRole("button", { name: "Show older" });
    server.instead.set(`${LIST}?cursor=next+page`, () =>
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
    await view.findByText("The conversation could not be read.");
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
    const view = render(<ConversationList open={null} nameOf={() => null} onOpen={async () => null} />);
    expect(view.getByText("Reading the conversations.")).toBeTruthy();
    view.unmount();
    await act(async () => {});
    expect(signal?.aborted).toBe(true);
  });
});

describe("the list beside an open database", () => {
  const SALES = { place: { connectionId: "seed:server", catalog: "sales" }, name: "shop-server, database sales" };
  const HERE = `${LIST}?connectionId=seed%3Aserver&catalog=sales`;
  const OTHERS = `${HERE}&others=true`;
  const CONNECTIONS = new Map([
    ["seed:server", "shop-server"],
    ["seed:crm", "crm_db"],
  ]);
  const nameOf = (id: string) => CONNECTIONS.get(id) ?? null;
  const here = (id: string, over: Record<string, unknown> = {}) => item(id, { ...SALES.place, ...over });
  const other = (id: string, over: Record<string, unknown> = {}) => item(id, { connectionId: "seed:crm", ...over });
  const serve = (path: string, conversations: readonly unknown[], nextCursor: string | null = null) =>
    server.instead.set(path, () => json({ conversations, nextCursor }));
  const drawn = (open: Parameters<typeof ConversationList>[0]["open"] = SALES, onOpen: Open = async () => null) => (
    <ConversationList open={open} nameOf={nameOf} onOpen={onOpen} />
  );
  type View = ReturnType<typeof render>;
  const group = (view: View, name: string) => view.queryByRole("region", { name });
  const settled = (view: View) => waitFor(() => expect(view.queryByText("Reading the conversations.")).toBeNull());

  test("its conversations stand first under its name, then those of the others with theirs", async () => {
    serve(HERE, [here("a"), here("b", { updatedAtMs: NOON - DAY })]);
    serve(OTHERS, [
      other("c"),
      here("d", { catalog: "eu", questionCount: 1 }),
      here("e", { catalog: undefined, updatedAtMs: NOON - DAY }),
    ]);
    const view = render(drawn());
    await settled(view);
    expect(group(view, SALES.name)?.textContent).toBe(
      "shop-server, database salesTodayQuestion a3 questions, 12:00YesterdayQuestion b3 questions, 12:00",
    );
    expect(group(view, "Other databases")?.textContent).toBe(
      "Other databasesTodayQuestion ccrm_db, 3 questions, 12:00Question dshop-server, database eu, 1 question, 12:00" +
        "YesterdayQuestion eshop-server, 3 questions, 12:00",
    );
    expect(server.requests.map(({ path }) => `GET ${path}`)).toEqual([HERE, OTHERS]);
  });

  test("a connection with one database is asked for by its id alone", async () => {
    serve(`${LIST}?connectionId=seed%3Acrm`, [other("a")]);
    const view = render(drawn({ place: { connectionId: "seed:crm" }, name: "crm_db" }));
    await view.findByText("Question a");
    expect(group(view, "crm_db")).toBeTruthy();
  });

  test("a database without a conversation says so, and without others there is no second group", async () => {
    serve(HERE, []);
    serve(OTHERS, []);
    const view = render(drawn());
    await settled(view);
    expect(group(view, SALES.name)?.textContent).toBe(`${SALES.name}No conversations about this database yet.`);
    expect(group(view, "Other databases")).toBeNull();
    expect(view.queryByText("No conversations yet.")).toBeNull();
  });

  test("each group shows its own older ones, and says for itself where the server keeps no more", async () => {
    const all = (one: typeof here) =>
      Array.from({ length: AGENT_HISTORY_MAX_CONVERSATIONS }, (_, index) => one(`${one === here ? "h" : "o"}${index}`));
    serve(HERE, [here("a")], "7.a");
    serve(`${HERE}&cursor=7.a`, [here("b")]);
    serve(OTHERS, all(other).slice(0, 49), "8.o");
    serve(`${OTHERS}&cursor=8.o`, all(other).slice(49));
    const view = render(drawn());
    await settled(view);
    const older = (name: string) =>
      within(group(view, name) as HTMLElement).queryByRole("button", { name: "Show older" });
    fireEvent.click(older(SALES.name) as HTMLElement);
    await view.findByText("Question b");
    expect(older(SALES.name)).toBeNull();
    expect(view.queryByText("Older conversations are not listed.")).toBeNull();
    fireEvent.click(older("Other databases") as HTMLElement);
    await view.findByText("Question o49");
    const cut = view.getAllByText("Older conversations are not listed.");
    expect(cut).toHaveLength(1);
    expect(group(view, "Other databases")?.contains(cut[0])).toBe(true);
  });

  test("Find looks through both, draws no group without a match, and says once that there is none", async () => {
    serve(HERE, [here("a", { question: "Top customers" })]);
    serve(OTHERS, [other("b", { question: "Slow checkout" })]);
    const view = render(drawn());
    await settled(view);
    const find = (value: string) => fireEvent.change(view.getByRole("searchbox"), { target: { value } });
    find("CHECK");
    expect(group(view, SALES.name)).toBeNull();
    expect(group(view, "Other databases")?.textContent).toContain("Slow checkout");
    find("customers");
    expect(group(view, SALES.name)?.textContent).toContain("Top customers");
    expect(group(view, "Other databases")).toBeNull();
    find("zzz");
    expect(view.getAllByText("No question here has these words.")).toHaveLength(1);
    expect(view.queryAllByRole("region")).toEqual([]);
  });

  test.each([
    ["the open database's", SALES.name, "Other databases", HERE, OTHERS, here],
    ["the others'", "Other databases", SALES.name, OTHERS, HERE, other],
  ])(
    "while Find has words, %s group stays as long as it has older ones to read",
    async (_, name, rest, path, full, one) => {
      serve(path, [one("a", { question: "First" })], "7.a");
      serve(`${path}&cursor=7.a`, [one("b", { question: "A needle" })]);
      serve(full, []);
      const view = render(drawn());
      await settled(view);
      const find = (value: string) => fireEvent.change(view.getByRole("searchbox"), { target: { value } });
      find("needle");
      expect(group(view, rest)).toBeNull();
      fireEvent.click(within(group(view, name) as HTMLElement).getByRole("button", { name: "Show older" }));
      await view.findByText("A needle");
      expect(group(view, name)?.textContent).not.toContain("First");
      // Read to its end and without a match, it goes.
      find("zzz");
      expect(group(view, name)).toBeNull();
    },
  );

  test("a refusal of both is said once, and Check again reads both", async () => {
    const refuse = () => json({ error: "Too many requests.", code: ApiErrorCode.RATE_LIMITED }, 429);
    server.instead.set(HERE, refuse);
    server.instead.set(OTHERS, refuse);
    const view = render(drawn());
    await settled(view);
    expect(view.getAllByRole("alert").map(({ textContent }) => textContent)).toEqual(["Too many requests."]);
    expect(view.queryByText("No conversations about this database yet.")).toBeNull();
    serve(HERE, [here("a")]);
    serve(OTHERS, [other("b")]);
    fireEvent.click(view.getByRole("button", { name: "Check again" }));
    await view.findByText("Question a");
    await view.findByText("Question b");
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("a refusal of one leaves the other, and Check again reads what was refused", async () => {
    serve(HERE, [here("a")]);
    server.instead.set(OTHERS, () => json({ error: "Too many requests.", code: ApiErrorCode.RATE_LIMITED }, 429));
    const view = render(drawn());
    await settled(view);
    expect(view.getByText("Question a")).toBeTruthy();
    serve(OTHERS, [other("b")]);
    fireEvent.click(view.getByRole("button", { name: "Check again" }));
    await view.findByText("Question b");
    expect(server.requests.map(({ path }) => `GET ${path}`)).toEqual([HERE, OTHERS, OTHERS]);
  });

  test("another open database has its groups read, keeps the words, and gives up an opening on its way", async () => {
    serve(HERE, [here("a")]);
    serve(OTHERS, [other("b")]);
    const asked: AbortSignal[] = [];
    const never: Open = (_id, signal) => {
      asked.push(signal);
      return new Promise(() => {});
    };
    const view = render(drawn(SALES, never));
    fireEvent.click(await view.findByRole("button", { name: /Question b/ }));
    fireEvent.change(view.getByRole("searchbox"), { target: { value: "question" } });
    const crm = `${LIST}?connectionId=seed%3Acrm`;
    serve(crm, [other("b")]);
    serve(`${crm}&others=true`, [here("a")]);
    view.rerender(drawn({ place: { connectionId: "seed:crm" }, name: "crm_db" }, never));
    await waitFor(() => expect(group(view, "crm_db")?.textContent).toContain("Question b"));
    await settled(view);
    expect(group(view, "Other databases")?.textContent).toContain("Question a");
    expect(asked.map(({ aborted }) => aborted)).toEqual([true]);
    expect((view.getByRole("searchbox") as HTMLInputElement).value).toBe("question");
  });
});
