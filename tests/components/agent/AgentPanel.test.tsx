import { PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import "../../setup-dom";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { AgentNotSetUp, AgentPanel, type AgentPanelHandle } from "@/components/agent/AgentPanel";
import { rememberConversation } from "@/components/agent/conversation-memory";
import { type ConversationSettings, ConversationStore } from "@/components/agent/conversation-store";
import type { ConversationPlace } from "@/components/agent/conversation-wire";
import { placeName } from "@/components/agent/copy";
import { EditorDesk } from "@/components/agent/editor-desk";
import type { TurnReading } from "@/components/agent/fold-turn";
import { ResultRows } from "@/components/agent/result-rows";
import { wholeTab } from "../../helpers/attached-tab";
import { answerLanguage } from "@/lib/agent/answer-language";
import { AGENT_MINIMUM_WINDOW, AGENT_TESTED_WINDOW } from "@/lib/agent/context/window/ranges";
import { ApiErrorCode } from "@/lib/api/error-codes";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import {
  AgentConversationServer,
  closing,
  DRIVER,
  ended,
  event,
  json,
  type Json,
  ran,
} from "../../helpers/agent-conversation-server";
import { defaultClientCatalog } from "../../helpers/engine-catalog";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

const WINDOW = "GET /api/agent/window";
const SHOP: ConversationPlace = { connectionId: "seed:shop" };
const CRM: ConversationPlace = { connectionId: "seed:crm" };
const NAMES = new Map([
  ["seed:shop", "shop_db"],
  ["seed:crm", "crm_db"],
]);
const engine =
  defaultClientCatalog().engines.find(({ grants }) => grants.agentExecution && grants.statementLanguage !== null) ??
  null;

let server: AgentConversationServer;
let close: (() => void) | null = null;
const windowOf = (total: number, over: Json = {}) =>
  json({ model: "qwen3.6", window: { total, basis: "served", overflow: "error" }, ...over });

beforeEach(() => {
  localStorage.clear();
  window.sessionStorage.clear();
  server = new AgentConversationServer();
  server.instead.set(WINDOW, () => windowOf(AGENT_TESTED_WINDOW));
});
afterEach(() => {
  close?.();
  close = null;
  cleanup();
  restoreGlobalFetch();
});

type Props = Partial<Parameters<typeof AgentPanel>[0]>;
type Levels = TurnReading["levels"];
async function panel(
  { levels, ...first }: Props & { readonly levels?: Levels } = {},
  place: ConversationPlace | null = SHOP,
  person: string | null = "ada",
) {
  const settings = (at: ConversationPlace | null, who = person): ConversationSettings => ({
    person: who,
    place: at,
    asks: first.place !== null,
    saveOwnConnections: async () => ({ ok: true }),
    columnValues: () => null,
    containerLevels: 1,
    readingOf: () => ({ levels }),
  });
  const store = new ConversationStore(settings(place), 1);
  close = store.mount();
  const [openPlace, onSignIn] = [mock((_: ConversationPlace): string | null => null), mock(() => {})];
  const rows = new ResultRows();
  const nameOf = (id: string) => NAMES.get(id) ?? null;
  const drawn = (over: Props, at: ConversationPlace | null) => (
    <AgentPanel
      conversation={store}
      rows={rows}
      target={at === null ? null : { name: placeName(nameOf(at.connectionId) ?? "", at.catalog), engine, refusals: [] }}
      open={at}
      place={at}
      table="orders"
      host={{ masking: null }}
      nameOf={nameOf}
      asks={0}
      columnValues={() => null}
      isPersonUnread={false}
      openPlace={openPlace}
      onSignIn={onSignIn}
      {...over}
    />
  );
  const view = render(drawn(first, place));
  await act(async () => {});
  return {
    ...view,
    store,
    openPlace,
    onSignIn,
    box: () => view.getByTestId("agent-box") as HTMLTextAreaElement,
    known: () => act(async () => store.use(settings(place, "ada"))),
    again: async (over: Props, at: ConversationPlace | null = place) => {
      act(() => store.use(settings(at)));
      view.rerender(drawn(over, at));
      await act(async () => {});
    },
  };
}
type Panel = Awaited<ReturnType<typeof panel>>;

const press = (view: Pick<Panel, "getByRole">, name: string | RegExp) =>
  act(async () => {
    fireEvent.click(view.getByRole("button", { name }));
  });
async function ask(view: Panel, question: string): Promise<void> {
  fireEvent.change(view.box(), { target: { value: question } });
  await act(async () => {
    fireEvent.keyDown(view.box(), { key: "Enter" });
  });
}
/** Chooses in the menu, as a person does. */
async function choose(view: Panel, name: string): Promise<void> {
  fireEvent.keyDown(view.getByTestId("agent-permission"), { key: "Enter" });
  await act(async () => {
    fireEvent.click(await view.findByRole("menuitemradio", { name: new RegExp(`^${name}`) }));
  });
}
const READS = "Can read data";
const SUGGESTS = "Only suggests queries";
const shownPermission = (view: Panel) => view.getByTestId("agent-permission").textContent;
const answer = (runId: string, text: string) => act(async () => server.record(runId, DRIVER, closing(text), ended()));

describe("asking in the panel", () => {
  test("a package's sentence that Studio withheld is shown as the marker the scrub left, under the package's label", async () => {
    const view = await panel();
    await ask(view, "Who?");
    const packageSentence = PROVIDER_TEXT_WITHHELD;
    const refused = ended({ status: "failed", reason: "agent-principal-refused", packageSentence });
    await act(async () => server.record("arun_1", DRIVER, refused));
    expect(view.getByText("The provider package says:").querySelector("blockquote")?.textContent).toBe(packageSentence);
  });

  test("a question is typed and sent, stands beside its answer, and the box is empty again", async () => {
    const view = await panel();
    expect(view.box().placeholder).toBe("Ask about shop_db");
    expect(view.getByRole("region", { name: "Agent" }).textContent).toContain("shop_db");
    await ask(view, "Who spent the most?");
    expect(server.questions).toEqual([
      { objective: "Who spent the most?", connectionId: "seed:shop", permission: "read-data" },
    ]);
    expect(view.box().value).toBe("");
    fireEvent.change(view.box(), { target: { value: "And then" } });
    await answer("arun_1", "Acme.");
    const article = await view.findByRole("article", { name: "Who spent the most?" });
    await within(article).findByText("Acme.");
    expect(view.box().value).toBe("And then");
    expect(view.box().placeholder).toBe("Ask a follow-up");
  });

  test("a suggestion is a question, and what leaves for the model is said before", async () => {
    const view = await panel();
    expect(view.getByTestId("agent-first-open").textContent).toContain(
      "Sent to qwen3.6: your questions, table and column names, and the rows it reads.",
    );
    await press(view, "Show the newest rows in orders");
    expect(server.questions).toMatchObject([{ objective: "Show the newest rows in orders" }]);
    expect(document.activeElement).toBe(view.box());
  });

  test("the values of columns are named before the first question only where one would send them", async () => {
    const reading = (declaredColumnValues: boolean) => ({
      target: { name: "shop_db", engine: engine && { ...engine, declaredColumnValues }, refusals: [] },
    });
    const asks = () => ({ except: [] });
    const values = "the values of columns that hold few different ones";
    const view = await panel({ ...reading(true), columnValues: asks });
    const said = () => view.getByTestId("agent-first-open").textContent;
    expect(said()).toContain(values);
    await view.again({ ...reading(false), columnValues: asks });
    expect(said()).not.toContain(values);
    await view.again({ ...reading(true), columnValues: () => null });
    expect(said()).not.toContain(values);
    await view.again({ ...reading(true), columnValues: asks });
    act(() => view.store.choose("suggest-only"));
    expect(said()).not.toContain(values);
  });

  test("the chosen permission goes with the question and stays with the turn", async () => {
    const view = await panel();
    act(() => view.store.choose("suggest-only"));
    expect(view.getByTestId("agent-first-open").textContent).not.toContain("rows it reads");
    await ask(view, "Who?");
    expect(server.questions).toMatchObject([{ permission: "suggest-only" }]);
    await answer("arun_1", "Acme.");
    expect(view.getByRole("button", { name: "What the agent may do: Only suggests queries" })).toBeTruthy();
  });

  test("a refused question leaves every answer and the text", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await answer("arun_1", "Acme.");
    await view.findByText("Acme.");
    const refusal = { error: "Too many questions.", code: ApiErrorCode.RATE_LIMITED };
    server.instead.set("POST /api/agent/runs", () => json(refusal, 429));
    await ask(view, "And since?");
    expect((await view.findByRole("alert")).textContent).toContain("Too many questions.");
    expect(view.getByText("Acme.")).toBeTruthy();
    expect(view.box().value).toBe("And since?");
  });

  test("a session that ended offers the way to sign in", async () => {
    const view = await panel();
    server.instead.set("POST /api/agent/runs", () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401));
    await ask(view, "Who?");
    await press(view, "Sign in");
    expect(view.onSignIn).toHaveBeenCalledTimes(1);
  });

  test("a failed question is asked again with its own words and the permission the menu shows", async () => {
    const view = await panel();
    act(() => view.store.choose("suggest-only"));
    await ask(view, "Who?");
    act(() => view.store.choose("read-data"));
    await act(async () => server.record("arun_1", DRIVER, ended({ status: "failed" })));
    await press(view, "Ask again");
    expect(server.questions).toMatchObject([
      { objective: "Who?", permission: "suggest-only" },
      { objective: "Who?", permission: "read-data", conversationId: "arun_1" },
    ]);
  });

  test("a model that cannot read is offered the permission it can work with, with the question, and nothing is sent", async () => {
    const view = await panel();
    server.instead.set("POST /api/agent/runs", () => json({ error: "x", disproved: ["tool-calling"] }, 422));
    await ask(view, "Who?");
    await press(view, 'Use "Only suggests queries"');
    expect(view.box().value).toBe("Who?");
    expect(document.activeElement).toBe(view.box());
    expect(view.getByRole("button", { name: "What the agent may do: Only suggests queries" })).toBeTruthy();
    expect(server.questions).toHaveLength(1);
    server.instead.delete("POST /api/agent/runs");
    act(() => view.store.choose("read-data"));
    await ask(view, "Who?");
    const cannot = ended({ status: "failed", reason: "profile-target-unsupported" });
    await act(async () => server.record("arun_1", DRIVER, cannot));
    await press(view, 'Use "Only suggests queries"');
    expect([view.box().value, view.store.permission()]).toEqual(["Who?", "suggest-only"]);
    expect(server.questions).toHaveLength(2);
  });

  test("Correct this answer takes the person to the box, which says what to write", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await answer("arun_1", "Acme.");
    await press(view, "Correct this answer");
    expect(document.activeElement).toBe(view.box());
    expect(view.box().placeholder).toBe("Say what is wrong, for example: only this year");
    await ask(view, "only this year");
    expect(view.box().placeholder).toBe("Ask a follow-up");
  });
});

describe("the permission", () => {
  const failed = (runId: string) => act(async () => server.record(runId, DRIVER, ended({ status: "failed" })));

  test("Ask again reads no rows once the person chose Only suggests queries", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await failed("arun_1");
    await choose(view, SUGGESTS);
    await press(view, "Ask again");
    expect(server.questions.map(({ permission }) => permission)).toEqual(["read-data", "suggest-only"]);
  });

  test("is remembered for its connection: over a question, New and a reload, and for no other connection", async () => {
    const view = await panel();
    await choose(view, SUGGESTS);
    await ask(view, "Who?");
    await answer("arun_1", "Acme.");
    await press(view, "New");
    expect(shownPermission(view)).toBe(SUGGESTS);
    await ask(view, "Why?");
    expect(server.questions.map(({ permission }) => permission)).toEqual(["suggest-only", "suggest-only"]);
    await view.again({}, CRM);
    expect(shownPermission(view)).toBe(READS);
    close?.();
    cleanup();
    expect(shownPermission(await panel())).toBe(SUGGESTS);
  });

  test("of the question being answered stands in the menu, which does not open and says when it does", async () => {
    const view = await panel();
    await ask(view, "Who?");
    act(() => view.store.choose("suggest-only"));
    const menu = view.getByRole("button", {
      name: "What the agent may do: Can read data. You can change it when this answer is done.",
    });
    expect(menu.getAttribute("aria-disabled")).toBe("true");
    menu.focus();
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(view.queryByRole("menu")).toBeNull();
    await answer("arun_1", "Acme.");
    await waitFor(() => expect(shownPermission(view)).toBe(SUGGESTS));
    expect(view.queryByRole("menu")).toBeNull();
    expect([document.activeElement, menu.getAttribute("aria-disabled")]).toEqual([menu, "false"]);
  });

  test("a menu that was open when the question was taken stays closed after the answer, and leaves the focus", async () => {
    const view = await panel();
    await choose(view, SUGGESTS);
    const taken = Promise.withResolvers<Response>();
    server.instead.set("POST /api/agent/runs", () => taken.promise);
    await ask(view, "Who?");
    fireEvent.keyDown(view.getByTestId("agent-permission"), { key: "Enter" });
    expect(await view.findByRole("menu")).toBeTruthy();
    const runId = server.keep("Who?", [], { permission: "suggest-only" });
    await act(async () => taken.resolve(json({ runId, permission: "suggest-only" }, 202)));
    await waitFor(() => expect(view.queryByRole("menu")).toBeNull());
    fireEvent.change(view.box(), { target: { value: "my follow up" } });
    act(() => view.box().focus());
    await answer(runId, "Acme.");
    await waitFor(() => expect(view.getByTestId("agent-send")).toBeTruthy());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect([view.queryByRole("menu"), document.activeElement, view.box().value]).toEqual([
      null,
      view.box(),
      "my follow up",
    ]);
  });

  test("nothing is sent before it is known who asks, and then the remembered choice is in the menu", async () => {
    const before = await panel();
    await choose(before, SUGGESTS);
    before.unmount();
    close?.();
    const view = await panel({}, SHOP, null);
    await ask(view, "Who?");
    expect([server.questions.length, view.box().value]).toEqual([0, "Who?"]);
    expect(view.getByTestId("agent-send").getAttribute("aria-disabled")).toBe("true");
    await view.known();
    expect(shownPermission(view)).toBe(SUGGESTS);
    await ask(view, "Who?");
    expect(server.questions).toMatchObject([{ objective: "Who?", permission: "suggest-only" }]);
  });

  test("a conversation opened before it is known who asks sends nothing, and can send as soon as it is", async () => {
    server.keep("Who called?", [DRIVER, ended({ status: "failed" })]);
    const view = await panel({}, SHOP, null);
    await press(view, "History");
    await act(async () => fireEvent.click(await view.findByRole("button", { name: /^Who called/ })));
    await view.findByRole("article", { name: "Who called?" });
    fireEvent.change(view.box(), { target: { value: "And since?" } });
    const early = { question: "And since?", permission: "read-data", attachments: [] } as const;
    expect(await act(() => view.store.send(early))).toBe(false);
    expect(server.questions).toEqual([]);
    const sendIsOff = () => view.getByTestId("agent-send").getAttribute("aria-disabled");
    expect(sendIsOff()).toBe("true");
    await view.known();
    expect([sendIsOff(), view.box().value]).toEqual(["false", "And since?"]);
  });

  test("where it could not be read who is signed in, the panel says so and offers nothing that would send", async () => {
    server.keep("Who called?", [DRIVER, ended({ status: "failed" })]);
    server.instead.set(WINDOW, () => windowOf(AGENT_MINIMUM_WINDOW - 1, { fix: "Set it larger." }));
    const view = await panel({ isPersonUnread: true }, SHOP, null);
    const says = "Studio could not read who is signed in, so nothing can be sent. Reload the page.";
    expect(view.getByText(says)).toBeTruthy();
    const reasons = (view.getByTestId("agent-send").getAttribute("aria-describedby") ?? "").split(" ");
    const read = reasons.map((id) => document.getElementById(id)?.textContent ?? "");
    expect([read.length, read[0], read[1]?.includes("16,383")]).toEqual([2, says, true]);

    await press(view, "History");
    await act(async () => fireEvent.click(await view.findByRole("button", { name: /^Who called/ })));
    await view.findByRole("article", { name: "Who called?" });
    expect(view.queryByRole("button", { name: "Ask again" })).toBeNull();
    await view.known();
    expect(view.getByRole("button", { name: "Ask again" })).toBeTruthy();
  });

  test("a question asked again and refused late changes nothing where the person went", async () => {
    const view = await panel();
    act(() => view.store.attach(wholeTab({ id: "t1", name: "Query 1" }, "SELECT * FROM shop_salaries")));
    await ask(view, "Why is shop slow?");
    await failed("arun_1");
    const answered = Promise.withResolvers<Response>();
    server.instead.set("POST /api/agent/runs", () => answered.promise);
    await press(view, "Ask again");
    await view.again({}, CRM);
    await choose(view, SUGGESTS);
    await act(async () => answered.resolve(json({ error: "Not now." }, 503)));
    expect([view.box().value, shownPermission(view)]).toEqual(["", SUGGESTS]);
    expect([view.store.draft().attachments, view.queryByRole("alert")]).toEqual([[], null]);
  });

  test("a question asked again and refused says so once, writes nothing in the box and can be asked once more", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await failed("arun_1");
    server.instead.set("POST /api/agent/runs", () => json({ error: "Not now." }, 503));
    await press(view, "Ask again");
    expect(view.box().value).toBe("");
    expect(view.getAllByText("Not now.")).toHaveLength(1);
    server.instead.delete("POST /api/agent/runs");
    await press(view, "Ask again");
    expect(server.questions).toHaveLength(3);
  });
});

describe("a conversation that could not be read", () => {
  test("has no suggestions in its place, and says where the next question goes", async () => {
    const first = await panel();
    await ask(first, "Who?");
    await answer("arun_1", "Acme.");
    close?.();
    cleanup();
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "boom" }, 500));
    const view = await panel();
    expect(view.queryByTestId("agent-first-open")).toBeNull();
    expect((await view.findByRole("alert")).textContent).toBe("The conversation could not be read.");
    expect(view.getByText("Your next question still goes to this conversation.")).toBeTruthy();
    expect(view.queryByText("boom")).toBeNull();
    close?.();
    cleanup();
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "A later release made it." }, 409));
    const other = await panel();
    expect((await other.findByRole("alert")).textContent).toBe(
      "This version of Studio cannot read the conversation. New starts another one.",
    );
    expect(other.queryByText("Your next question still goes to this conversation.")).toBeNull();
  });
});

describe("where nothing can be asked", () => {
  test("a connection the server cannot use has its reasons and no box", async () => {
    const refusals = ["The server does not have it.", "Another reason."];
    const view = await panel({ target: { name: "shop_db", engine, refusals } }, null);
    for (const sentence of refusals) expect(view.getAllByText(sentence)).toHaveLength(1);
    expect(view.queryByTestId("agent-box")).toBeNull();
  });

  test("its conversation is there to read, with the reasons, and its query can be opened in a tab", async () => {
    server.keep(
      "Who called?",
      [DRIVER, closing("Birch."), ended({ suggestedQueries: [{ sql: "DELETE FROM calls", effect: "change" }] })],
      SHOP,
    );
    rememberConversation("ada", SHOP, "arun_1");
    const onOpenInTab = mock((_: string) => {});
    const refusals = ["The server does not have it."];
    const target = { name: "shop_db", engine, refusals };
    const view = await panel({ target, place: null, host: { masking: null, onOpenInTab } });
    await view.findByText("Birch.");
    expect(view.getAllByText(refusals[0])).toHaveLength(1);
    expect(view.queryByTestId("agent-box")).toBeNull();
    expect(view.queryByRole("button", { name: "Correct this answer" })).toBeNull();
    await press(view, /^Open in new tab/);
    expect(onOpenInTab.mock.calls).toEqual([["DELETE FROM calls"]]);
    expect(await view.store.send({ question: "Who?", permission: "read-data", attachments: [] })).toBe(false);
    expect(server.questions).toEqual([]);
  });

  test("without a connection the panel asks for one", async () => {
    expect((await panel({}, null)).getByText("Choose a connection to ask about it.")).toBeTruthy();
  });

  test("a refusal stays with its connection", async () => {
    const view = await panel();
    server.instead.set("POST /api/agent/runs", () => json({ error: "No role for you." }, 403));
    await ask(view, "Who?");
    await view.findByRole("alert");
    await view.again({}, CRM);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.box().placeholder).toBe("Ask about crm_db");
  });
});

describe("New, and the day", () => {
  test("New starts another conversation and takes the focus to the box", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await answer("arun_1", "Acme.");
    await press(view, "New");
    expect(view.queryByRole("article")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(view.box()));
    await ask(view, "Why?");
    expect(server.questions[1]).not.toHaveProperty("conversationId");
  });

  test("New waits for the question that is being sent", async () => {
    const view = await panel();
    const answered = Promise.withResolvers<Response>();
    server.instead.set("POST /api/agent/runs", () => answered.promise);
    await ask(view, "Who?");
    const button = view.getByRole("button", { name: "New" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await press(view, "New");
    await act(async () => answered.resolve(json({ error: "Not now." }, 503)));
    expect(view.box().value).toBe("Who?");
  });

  test("a conversation of another day says so and offers a new one", async () => {
    const yesterday = Date.now() - 86_400_000;
    server.keep("Who?", [DRIVER, closing("Acme."), ended()], { askedAtMs: yesterday });
    const view = await panel();
    await press(view, "History");
    await act(async () => fireEvent.click(await view.findByRole("button", { name: /^Who\?/ })));
    expect(await view.findByText(/yesterday/)).toBeTruthy();
    await press(view, "Start new");
    expect(view.queryByRole("article")).toBeNull();
    expect(view.queryByText(/yesterday/)).toBeNull();
  });
});

describe("History", () => {
  /** Opens History and presses the conversation whose question starts with `question`. */
  const pick = async (view: Panel, question: string) => {
    await press(view, "History");
    const item = await view.findByRole("button", { name: new RegExp(`^${question}`) });
    await act(async () => fireEvent.click(item));
  };
  const CHANGE = [
    DRIVER,
    closing("Acme."),
    ended({ suggestedQueries: [{ sql: "DELETE FROM calls", effect: "change" }] }),
  ];
  const about = (view: Panel) => view.getByRole("region", { name: "Agent" }).querySelector("header")?.textContent;

  test("a conversation about another connection opens it, and has its box once it is open", async () => {
    server.keep("Who called?", [DRIVER, closing("Birch."), ended()], CRM);
    const view = await panel();
    await pick(view, "Who called");
    await view.findByText("Birch.");
    expect(view.openPlace.mock.calls).toEqual([[CRM]]);
    expect(view.queryByTestId("agent-box")).toBeNull();
    await view.again({}, CRM);
    expect(view.getByText("Birch.")).toBeTruthy();
    expect(view.box().placeholder).toBe("Ask a follow-up");
    expect(view.queryByText(/which is not open/)).toBeNull();
    expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1);
  });

  test("where the open database has to stay, the reason stands under the conversation", async () => {
    server.keep("Who called?", [DRIVER, closing("Birch."), ended()], CRM);
    const view = await panel({ openPlace: () => "A transaction is open on shop_db." });
    await pick(view, "Who called");
    expect((await view.findByRole("alert")).textContent).toBe("A transaction is open on shop_db.");
    await press(view, "Back");
    expect(view.queryByText("Birch.")).toBeNull();
    expect(view.box().placeholder).toBe("Ask about shop_db");
  });

  test.each([
    [
      "whose connection is gone",
      { connectionId: "seed:gone" },
      SHOP,
      "The connection of this conversation is no longer here. You can only read the conversation.",
      "AgentHistoryNew",
    ],
    [
      "that names no database",
      SHOP,
      { ...SHOP, catalog: "us" },
      "This conversation names no database. New starts one about shop_db, database us.",
      "Agentshop_dbHistoryNew",
    ],
    [
      "whose database is not open",
      { ...SHOP, catalog: "eu" },
      { ...SHOP, catalog: "us" },
      "This conversation is about shop_db, database eu, which is not open.",
      "Agentshop_db, database euHistoryNew",
    ],
  ])("a conversation %s can only be read, and says why", async (_, place, open, sentence, header) => {
    server.keep("Who called?", [DRIVER, ...ran("arun_1", "a", "SELECT * FROM calls", 40), ...CHANGE.slice(1)], place);
    const rows = Array.from({ length: 40 }, (_row, n) => ({ name: `Birch ${n}` }));
    server.instead.set("GET /api/agent/runs/arun_1/artifacts/arun_1-a", () =>
      json({
        runId: "arun_1",
        correlationId: "arun_1-a",
        operationId: "sql.query.read",
        result: { rows, fields: ["name"], rowCount: 40 },
      }),
    );
    const host = { masking: null, onOpenInTab: mock(() => {}), onShowRows: mock(() => {}) };
    const view = await panel({ host }, open);
    await pick(view, "Who called");
    expect(await view.findByText(sentence)).toBeTruthy();
    expect(about(view)).toBe(header);
    expect(view.queryByTestId("agent-box")).toBeNull();
    expect(view.getByText("DELETE FROM calls")).toBeTruthy();
    for (const name of [/^Open in new tab/, "Correct this answer", /^Replace/, /^Switch/])
      expect(view.queryByRole("button", { name })).toBeNull();
    await press(view, "Show all 40 rows");
    expect(host.onShowRows).toHaveBeenCalledTimes(1);
    // Nor does the card of the change send the person to a button that is not there.
    expect(view.queryByText(/The agent cannot run this/)).toBeNull();
  });

  test("a conversation that can only be read stays so once the server has lost it", async () => {
    const id = server.keep("Who called?", CHANGE, CRM);
    const working = server.keep("And then?", [DRIVER], { ...CRM, into: id });
    const view = await panel({ host: { masking: null, onOpenInTab: () => {} } });
    await pick(view, "Who called");
    await view.findByText("DELETE FROM calls");
    server.instead.set(`GET /api/agent/runs/${working}/stream`, () => json({ error: "Down" }, 503));
    await act(async () => server.cut(working));
    await view.findByRole("button", { name: "Check again" });
    server.instead.set(`GET /api/agent/conversations/${id}`, () => json({ error: "No such conversation" }, 404));
    await press(view, "Check again");
    await waitFor(() => expect(view.store.snapshot().id).toBeNull());
    expect(view.getByText("DELETE FROM calls")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Open in new tab/ })).toBeNull();
    expect(view.queryByTestId("agent-box")).toBeNull();
    expect(about(view)).toBe("Agentcrm_dbHistoryNew");
  });

  test("where the server is opened as a whole, header, box and a changing query name the open database", async () => {
    server.keep("Who called?", CHANGE, { ...SHOP, catalog: "eu" });
    const view = await panel({ host: { masking: null, onOpenInTab: () => {} } }, { ...SHOP, catalog: "eu" });
    expect(about(view)).toBe("Agentshop_db, database euHistoryNew");
    expect(view.box().placeholder).toBe("Ask about shop_db, database eu");
    await pick(view, "Who called");
    expect(
      await view.findByText(
        "The agent cannot run this. Open it in a new tab, check it, and run it there on shop_db, database eu.",
      ),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: /^Open in new tab/ })).toBeTruthy();
  });

  test("the list has the conversations of the open database first", async () => {
    server.keep("Mine?", CHANGE, SHOP);
    server.keep("Who called?", CHANGE, CRM);
    const view = await panel();
    await press(view, "History");
    const here = await view.findByRole("region", { name: "shop_db" });
    await within(here).findByText("Mine?");
    await within(view.getByRole("region", { name: "Other databases" })).findByText("Who called?");
  });

  test("Back and Escape return to the conversation, and the focus to History", async () => {
    const view = await panel();
    await press(view, "History");
    expect(view.queryByTestId("agent-box")).toBeNull();
    await press(view, "Back");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("History"));
    await press(view, "History");
    fireEvent.keyDown(view.getByRole("searchbox"), { key: "a" });
    expect(view.queryByTestId("agent-box")).toBeNull();
    fireEvent.keyDown(view.getByRole("searchbox"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("History"));
    expect(view.box()).toBeTruthy();
  });

  test.each(["Back", "New"])("Escape closes it from its %s button too", async (name) => {
    const view = await panel();
    await press(view, "History");
    fireEvent.keyDown(view.getByRole("button", { name }), { key: "Escape" });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("History"));
    expect(view.box()).toBeTruthy();
  });

  test("what is attached goes to the open database, not to the conversation of another one on the screen", async () => {
    server.keep("Who called?", [DRIVER, closing("Birch."), ended()], { connectionId: "seed:crm" });
    const view = await panel();
    await press(view, "History");
    await act(async () => fireEvent.click(await view.findByRole("button", { name: /^Who called/ })));
    await view.findByText("This conversation is about crm_db, which is not open.");
    await act(async () => view.store.attach(wholeTab({ id: "t1", name: "Query 1" }, "SELECT * FROM shop_salaries")));
    expect(view.box().placeholder).toBe("Ask about shop_db");
    expect(view.getByRole("list", { name: "Attached to your question" }).textContent).toContain("Query 1");
    await view.again({}, CRM);
    await press(view, "History");
    await act(async () => fireEvent.click(await view.findByRole("button", { name: /^Who called/ })));
    await waitFor(() => expect(view.box().placeholder).toBe("Ask a follow-up"));
    expect(view.queryByRole("list", { name: "Attached to your question" })).toBeNull();
  });

  test("New beside a conversation that can only be read starts one about the open database", async () => {
    server.keep("Who called?", [DRIVER, closing("Birch."), ended()]);
    const view = await panel({}, { ...SHOP, catalog: "us" });
    await pick(view, "Who called");
    await press(view, "New");
    expect(view.box().placeholder).toBe("Ask about shop_db, database us");
  });

  test("a failure is an alert once, not again after the list", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await act(async () => server.record("arun_1", DRIVER, ended({ status: "failed" })));
    const said = (await view.findByRole("alert")).textContent ?? "";
    await press(view, "History");
    await press(view, "Back");
    expect(view.getByText(said)).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("Check again stands beside an agent that is off only where a conversation is open", async () => {
    const off = () => json({ error: "off", code: ApiErrorCode.AGENT_OFF, statusCode: 404 }, 404);
    const said = "The agent is switched off. Your conversations are kept. Ask an administrator, or check again later.";
    const view = await panel();
    server.instead.set("POST /api/agent/runs", off);
    await ask(view, "Who?");
    await view.findByText(said);
    expect(view.queryByRole("button", { name: "Check again" })).toBeNull();

    server.instead.clear();
    await ask(view, "Who?");
    await act(async () => server.record("arun_1", DRIVER, closing("Acme."), ended()));
    server.instead.set("POST /api/agent/runs", off);
    await ask(view, "And now?");
    await view.findByText(said);
    server.instead.clear();
    await press(view, "Check again");
    await waitFor(() => expect(view.queryByText(said)).toBeNull());
    expect(view.getByText("Acme.")).toBeTruthy();
  });

  test("one that cannot be opened keeps the list", async () => {
    server.keep("Who?", [DRIVER, closing("Acme."), ended()]);
    const view = await panel();
    await press(view, "History");
    const item = await view.findByRole("button", { name: /^Who/ });
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "No such conversation" }, 404));
    await act(async () => fireEvent.click(item));
    expect((await view.findByRole("alert")).textContent).toBe("This conversation is no longer on this server.");
  });
});

describe("the window of the model", () => {
  const status = (view: Panel) => view.getByTestId("agent-window-status").textContent;

  test("one token too few cannot send and says why, the minimum can, the tested size says nothing", async () => {
    server.instead.set(WINDOW, () => windowOf(AGENT_MINIMUM_WINDOW - 1, { fix: "Set it larger." }));
    const view = await panel();
    await ask(view, "Who?");
    expect(server.questions).toEqual([]);
    const reason = view.getByTestId("agent-send").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(reason)?.textContent).toContain("16,383");
    expect(view.queryByRole("button", { name: "What is in this database?" })).toBeNull();
    await press(view, "How to fix it");
    expect(view.getAllByText("Set it larger.")).toHaveLength(1);

    server.instead.set(WINDOW, () => windowOf(AGENT_MINIMUM_WINDOW, { fix: "Set it larger." }));
    await press(view, "Check again");
    expect(view.getByTestId("agent-window-notice")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
    await ask(view, "Who?");
    expect(server.questions).toHaveLength(1);
    cleanup();
    server.instead.set(WINDOW, () => windowOf(AGENT_TESTED_WINDOW));
    expect((await panel()).queryByTestId("agent-window-notice")).toBeNull();
  });

  test("Check again reads the window, says the result and returns the focus", async () => {
    server.instead.set(WINDOW, () => windowOf(8_192));
    const view = await panel();
    const reading = Promise.withResolvers<Response>();
    server.instead.set(WINDOW, () => reading.promise);
    const button = view.getByRole("button", { name: "Check again" });
    button.focus();
    await press(view, "Check again");
    await press(view, "Check again");
    expect([status(view), document.activeElement]).toEqual(["Reading the window again.", button]);
    expect(server.count("GET", "/api/agent/window")).toBe(2);
    await act(async () => reading.resolve(windowOf(AGENT_TESTED_WINDOW)));
    expect(status(view)).toContain("32,768");
    expect(document.activeElement).toBe(view.box());
  });

  test("Check again does not take a focus that moved", async () => {
    server.instead.set(WINDOW, () => windowOf(8_192));
    const view = await panel();
    const reading = Promise.withResolvers<Response>();
    server.instead.set(WINDOW, () => reading.promise);
    await press(view, "Check again");
    const elsewhere = view.getByRole("button", { name: "History" });
    elsewhere.focus();
    await act(async () => reading.resolve(windowOf(AGENT_TESTED_WINDOW)));
    expect(document.activeElement).toBe(elsewhere);
  });

  test("the window is read again when a question changes its state, and one that grew by itself announces nothing", async () => {
    server.instead.set(WINDOW, () => windowOf(AGENT_MINIMUM_WINDOW));
    const view = await panel();
    await ask(view, "Who?");
    server.instead.set(WINDOW, () => windowOf(AGENT_TESTED_WINDOW));
    const before = server.count("GET", "/api/agent/window");
    await answer("arun_1", "Acme.");
    await waitFor(() => expect(view.queryByTestId("agent-window-notice")).toBeNull());
    expect(server.count("GET", "/api/agent/window")).toBe(before + 1);
    expect(status(view)).toBe("");
  });

  test.each([
    ["not in memory yet", () => json({ model: "qwen3.6", notLoaded: true }), "read when the first question starts"],
    ["not answered", () => Promise.reject<Response>(new TypeError("offline")), "The context window could not be read."],
    ["refused", () => json({ error: "x" }, 500), "The context window could not be read."],
    ["of another shape", () => json({ model: 1 }), "The context window could not be read."],
  ])("a window that is %s is never a number and refuses nothing", async (_, answered, sentence) => {
    server.instead.set(WINDOW, answered);
    const view = await panel();
    expect(view.getByTestId("agent-first-open").textContent).toContain(sentence);
    expect(view.getByTestId("agent-panel").textContent).not.toContain("tokens");
    await ask(view, "Who?");
    expect(server.questions).toHaveLength(1);
  });
});

describe("the schemas a question covers", () => {
  const SCHEMAS = { levels: [{ label: "Schema", labelPlural: "Schemas" }], reads: "all" } as const;
  const on = (agentContainers: ClientEngine["agentContainers"], base = engine) => ({
    target: { name: "shop_db", engine: base && { ...base, agentContainers }, refusals: [] },
  });
  const chooser = (view: Panel) => view.queryByTestId("agent-containers");
  const table = (...address: string[]) => ({ kind: "object" as const, address, objectKind: "table" });
  const lists = (...names: string[]) =>
    server.instead.set("POST /api/agent/containers", () =>
      json({ listings: [{ parent: [], containers: names.map((name) => ({ path: [name] })) }] }),
    );

  test("the button is not there on an engine without a level, nor for the server's activity", async () => {
    const reading = engine as ClientEngine;
    const activity: ClientEngine = {
      ...reading,
      grants: { ...reading.grants, agentExecution: false },
    };
    const view = await panel(on(SCHEMAS));
    expect(chooser(view)?.textContent).toBe("All schemas");
    await view.again(on(null));
    expect(chooser(view)).toBeNull();
    await view.again(on(SCHEMAS, activity));
    expect(shownPermission(view)).toBe("Reads server activity");
    expect(chooser(view)).toBeNull();
    await choose(view, SUGGESTS);
    expect(chooser(view)?.textContent).toBe("All schemas");
  });

  test("a chosen schema goes with the question, is said under it, and takes the table out of the first screen", async () => {
    lists("crm", "erp");
    const view = await panel(on(SCHEMAS));
    expect(view.getByTestId("agent-first-open").textContent).toContain("Show the newest rows in orders");
    fireEvent.click(chooser(view) as HTMLElement);
    await act(async () => {
      fireEvent.click(await view.findByRole("checkbox", { name: "erp" }));
    });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Done" }));
    });
    expect(view.getByTestId("agent-first-open").textContent).not.toContain("Show the newest rows");
    await press(view, "What is in this database?");
    expect(server.questions).toMatchObject([{ containers: [["erp"]] }]);
    expect(view.getByRole("article").textContent).toContain("Only erp");
  });

  test("while a question is answered the button says what that one covers", async () => {
    const view = await panel(on(SCHEMAS));
    await ask(view, "Who?");
    act(() => view.store.chooseContainers([["erp"]]));
    expect([chooser(view)?.textContent, chooser(view)?.getAttribute("aria-disabled")]).toEqual(["All schemas", "true"]);
    await answer("arun_1", "Acme.");
    await waitFor(() => expect(chooser(view)?.textContent).toBe("Schema: erp"));
    expect(view.getByRole("article").textContent).not.toContain("Only");
  });

  test("an open dialog closes for good when a question is taken elsewhere on the page", async () => {
    lists("erp");
    const view = await panel(on(SCHEMAS));
    fireEvent.click(chooser(view) as HTMLElement);
    await view.findByRole("dialog");
    await act(async () => void (await view.store.send({ question: "Who?", permission: "read-data", attachments: [] })));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await answer("arun_1", "Acme.");
    await waitFor(() => expect(view.getByTestId("agent-send")).toBeTruthy());
    expect(view.queryByRole("dialog")).toBeNull();
  });

  test("an attached table outside the choice is named, and is covered by a press", async () => {
    const view = await panel(on(SCHEMAS));
    act(() => void view.store.attach(table("crm", "customer")));
    expect(view.queryByText(/does not cover/)).toBeNull();
    act(() => view.store.chooseContainers([["erp"]]));
    expect(view.getByText("crm.customer is in crm, which your question does not cover.")).toBeTruthy();
    expect(view.store.containers()).toEqual([["erp"]]);
    await press(view, "Add crm");
    expect(view.store.containers()).toEqual([["erp"], ["crm"]]);
    expect(view.queryByText(/does not cover/)).toBeNull();
    expect(document.activeElement).toBe(view.box());
  });

  test("a character that is not seen is written out in the line of an attached table", async () => {
    const view = await panel(on(SCHEMAS));
    act(() => {
      view.store.attach(table("e\u200brp", "cust\u200bomer"));
      view.store.chooseContainers([["erp"]]);
    });
    const written = String.raw`e\u{200b}rp`;
    expect(view.getByText(/does not cover/).textContent).toBe(
      String.raw`"${written}.cust\u{200b}omer" is in "${written}", which your question does not cover.`,
    );
    expect(view.getByRole("button", { name: /^Add / }).textContent).toBe(`Add "${written}"`);
  });

  test("an attached table of another database is named, and no press could cover it", async () => {
    const view = await panel(on(SCHEMAS), { ...SHOP, catalog: "eu" });
    act(() => {
      view.store.attach(table("us", "erp", "orders"));
      view.store.chooseContainers([["erp"]]);
    });
    expect(view.getByText("us.erp.orders is in us, which your question does not cover.")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  test("it is not offered past the most that can be chosen, nor said without the button or during an answer", async () => {
    const view = await panel(on(SCHEMAS));
    act(() => {
      view.store.attach(table("crm", "customer"));
      view.store.chooseContainers(Array.from({ length: 100 }, (_, at) => [`s${at}`]));
    });
    expect(view.getByText(/does not cover/)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Add crm" })).toBeNull();
    await view.again(on(null));
    expect(view.queryByText(/does not cover/)).toBeNull();
    await view.again(on(SCHEMAS));
    await act(async () => void (await view.store.send({ question: "Who?", permission: "read-data", attachments: [] })));
    act(() => void view.store.attach(table("crm", "customer")));
    expect(view.queryByText(/does not cover/)).toBeNull();
  });

  test("a schema that is gone is refused in the server's words, and Choose again opens the dialog", async () => {
    lists("ods");
    const view = await panel(on(SCHEMAS));
    act(() => view.store.chooseContainers([["erp"]]));
    const error = "This connection sees no schema named erp.";
    server.instead.set("POST /api/agent/runs", () => json({ error, refused: "containers-not-listed" }, 400));
    await ask(view, "Who?");
    expect((await view.findByRole("alert")).textContent).toBe(error);
    expect(view.box().value).toBe("Who?");
    await press(view, "Choose again");
    expect(view.getByRole("checkbox", { name: "erp" }).closest("li")?.textContent).toBe("erpnot found");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Done" }));
    });
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await press(view, "Choose again");
    expect(view.getByRole("dialog")).toBeTruthy();
  });

  test("what to choose under the box is said only where the button stands", async () => {
    const tooLarge = event({
      kind: "context-unavailable",
      reasonCode: "CATALOG_READ_REFUSED",
      detail: "",
      tooLarge: true,
    });
    const ADVICE = "Choose the schemas you need under the question box.";
    const said = (view: Panel) => view.getByRole("article").textContent;
    server.keep("Who called?", [DRIVER, tooLarge, closing("Birch."), ended()], CRM);
    const view = await panel({ ...on(SCHEMAS), levels: SCHEMAS.levels });
    await ask(view, "Who?");
    await act(async () => server.record("arun_2", DRIVER, tooLarge, closing("Acme."), ended()));
    await waitFor(() => expect(said(view)).toContain(ADVICE));

    const reading = engine as ClientEngine;
    await view.again(on(SCHEMAS, { ...reading, grants: { ...reading.grants, agentExecution: false } }));
    expect(shownPermission(view)).toBe("Reads server activity");
    expect(said(view)).toContain("did not get its schema.");
    expect(said(view)).not.toContain("under the question box");
    await view.again(on(SCHEMAS));
    expect(said(view)).toContain(ADVICE);

    // A conversation about another database, which can only be read here.
    await press(view, "History");
    const item = await view.findByRole("button", { name: /^Who called/ });
    await act(async () => fireEvent.click(item));
    await view.findByText("Birch.");
    expect(chooser(view)).toBeNull();
    expect(said(view)).toContain("did not get its schema.");
    expect(said(view)).not.toContain("under the question box");
  });

  test("a database that is named a moment later leaves the box its focus, and an open dialog reads its lists", async () => {
    lists("erp");
    const view = await panel(on(SCHEMAS));
    act(() => view.box().focus());
    await view.again(on(SCHEMAS), { ...SHOP, catalog: "eu" });
    expect(document.activeElement).toBe(view.box());
    fireEvent.click(chooser(view) as HTMLElement);
    await view.findByRole("checkbox", { name: "erp" });
    lists("ods");
    await view.again(on(SCHEMAS), { ...SHOP, catalog: "us" });
    expect(await view.findByRole("checkbox", { name: "ods" })).toBeTruthy();
    expect(view.queryByRole("checkbox", { name: "erp" })).toBeNull();
  });

  test("the dialog stands over the sheet, and Escape closes it alone", async () => {
    lists("erp");
    const onOpenChange = mock((_: boolean) => {});
    const view = await panel({ ...on(SCHEMAS), sheet: { open: true, onOpenChange } });
    fireEvent.click(chooser(view) as HTMLElement);
    const field = await view.findByRole("textbox", { name: "Search schemas" });
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(view.queryByRole("textbox", { name: "Search schemas" })).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(view.box()).toBeTruthy();
  });
});

describe("the panel as a sheet, and asked from outside", () => {
  const sheet = (open: boolean) => ({ open, onOpenChange: mock((_: boolean) => {}) });

  test("the sheet closes through its caller, from the header and with Escape, and the panel beside the editor has no such button", async () => {
    const closed = await panel({ sheet: sheet(false) });
    expect(closed.queryByTestId("agent-panel")).toBeNull();
    const opened = sheet(true);
    await closed.again({ sheet: opened });
    await press(closed, "Close the agent");
    expect(opened.onOpenChange).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(closed.box(), { key: "Escape" });
    expect(opened.onOpenChange).toHaveBeenCalledTimes(2);
    await closed.again({});
    expect(closed.queryByRole("button", { name: "Close the agent" })).toBeNull();
  });

  test("a sheet that closes gives the focus back to what opened it", async () => {
    const view = await panel({ sheet: sheet(false) });
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    await view.again({ sheet: sheet(true) });
    expect(document.activeElement).not.toBe(opener);
    await view.again({ sheet: sheet(false) });
    await waitFor(() => expect(document.activeElement).toBe(opener));
    opener.remove();
  });

  test("a sheet that closes leaves the focus where something else has taken it", async () => {
    const view = await panel({ sheet: sheet(false) });
    const [opener, editor] = [0, 1].map(() => document.body.appendChild(document.createElement("button")));
    opener.focus();
    await view.again({ sheet: sheet(true) });
    const givesBack = mock(() => {});
    opener.addEventListener("focus", givesBack);
    const closed = view.again({ sheet: sheet(false) });
    editor.focus();
    await closed;
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(document.activeElement).toBe(editor);
    expect(givesBack).not.toHaveBeenCalled();
    opener.remove();
    editor.remove();
  });

  test("in a sheet, Escape leaves History first", async () => {
    const opened = sheet(true);
    const view = await panel({ sheet: opened });
    await press(view, "History");
    fireEvent.keyDown(await view.findByRole("searchbox"), { key: "Escape" });
    expect(view.box()).toBeTruthy();
    expect(opened.onOpenChange).not.toHaveBeenCalled();
  });

  test("a change of width keeps the text and the answer", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await answer("arun_1", "Acme.");
    fireEvent.change(view.box(), { target: { value: "And then" } });
    await view.again({ sheet: sheet(true) });
    expect(view.getByText("Acme.")).toBeTruthy();
    expect(view.box().value).toBe("And then");
  });

  test("an ask leaves History and takes the focus to the box, each time it is made, and sends nothing", async () => {
    const view = await panel();
    await press(view, "History");
    act(() => view.store.attach(wholeTab({ id: "t", name: "Query 1" }, "select 1")));
    await view.again({ asks: 1 });
    await waitFor(() => expect(document.activeElement).toBe(view.box()));
    expect(view.getByRole("list", { name: "Attached to your question" }).textContent).toBe("Query 1");
    fireEvent.change(view.box(), { target: { value: "Why slow?" } });
    view.getByRole("button", { name: "History" }).focus();
    act(() => view.store.attach(wholeTab({ id: "t", name: "Query 1" }, "select 1")));
    await view.again({ asks: 2 });
    await waitFor(() => expect(document.activeElement).toBe(view.box()));
    expect(view.box().value).toBe("Why slow?");
    expect(view.getAllByRole("button", { name: "Remove Query 1" })).toHaveLength(1);
    expect(server.questions).toEqual([]);
  });

  test("an ask made while the sheet is closed is served when it opens", async () => {
    const view = await panel({ sheet: sheet(false), asks: 1 });
    await view.again({ sheet: sheet(true), asks: 1 });
    await waitFor(() => expect(document.activeElement).toBe(view.box()));
  });
});

describe("asked from a control elsewhere in Studio", () => {
  const ORDERS = { kind: "object", address: ["orders"], objectKind: "table" } as const;
  const asked = async (over: Props = {}, person: string | null = "ada") => {
    const handle = React.createRef<AgentPanelHandle>();
    const view = await panel({ ref: handle, ...over }, SHOP, person);
    return {
      view,
      ask: (...values: Parameters<AgentPanelHandle["ask"]>) => act(async () => handle.current!.ask(...values)),
    };
  };

  test("a whole request goes with the permission that is chosen, and never with a higher one", async () => {
    const { view, ask: from } = await asked();
    act(() => view.store.choose("suggest-only"));
    expect(await from("fix-error", ORDERS)).toBeNull();
    expect(server.questions).toEqual([
      { objective: "Fix this error.", connectionId: "seed:shop", permission: "suggest-only", attachments: [ORDERS] },
    ]);
    await answer("arun_1", "Done.");
    await from("make-faster", ORDERS);
    expect(server.questions[1]).toMatchObject({ objective: "Make this query faster.", permission: "suggest-only" });
  });

  test("in a window that is too small a whole request only attaches", async () => {
    server.instead.set(WINDOW, () => windowOf(AGENT_MINIMUM_WINDOW - 1));
    const { view, ask: from } = await asked();
    await from("fix-error", ORDERS);
    expect(server.questions).toEqual([]);
    expect(view.store.draft().attachments).toEqual([ORDERS]);
  });

  test("while it is not known who is signed in, a request that would send only attaches", async () => {
    const { view, ask: from } = await asked({ isPersonUnread: true }, null);
    await from("fix-error", ORDERS);
    expect(server.questions).toEqual([]);
    expect(view.store.draft()).toMatchObject({ text: "", attachments: [ORDERS] });
  });

  test("a conversation about another database gives way to the one of the open database", async () => {
    server.keep("Who called?", [DRIVER, closing("Birch."), ended()], { connectionId: "seed:crm" });
    const { view, ask: from } = await asked();
    await act(async () => void (await view.store.open("arun_1", () => null, new AbortController().signal)));
    expect(view.getByText("This conversation is about crm_db, which is not open.")).toBeTruthy();
    await from("ask", ORDERS);
    expect(view.queryByText("Birch.")).toBeNull();
    expect(view.getByRole("button", { name: "Remove the table orders" })).toBeTruthy();
  });
});

describe("an answer beside the editor", () => {
  const TAB = { id: "t", name: "Query 1", text: "SELECT 1" };
  const catalog = defaultClientCatalog();
  const beside = () => {
    const desk = new EditorDesk({
      selection: () => null,
      value: () => TAB.text,
      replaceRange: () => {},
      bringToFront: () => {},
      onReplaced: () => {},
    });
    desk.use({
      tabs: [TAB],
      front: TAB,
      language: answerLanguage(catalog, engine!),
    });
    return desk;
  };
  const kept = (connectionId: string, lines: Json[]) =>
    server.keep("Better?", lines, { connectionId, attachments: [wholeTab(TAB, TAB.text)] });

  test("the button stands on the card of its query, and under the text where the query has no card", async () => {
    kept("seed:shop", [
      DRIVER,
      closing("Try:\n```sql\nSELECT 2\n```"),
      ended({ suggestedQueries: [{ sql: "SELECT 2", effect: "read" }] }),
    ]);
    const view = await panel({ host: { masking: null, editor: beside() } });
    await act(async () => void (await view.store.open("arun_1", () => null, new AbortController().signal)));
    expect(within(view.getByTestId("agent-query-card")).getByRole("button", { name: "Replace my query" })).toBeTruthy();
    expect(view.getAllByRole("button", { name: "Replace my query" })).toHaveLength(1);
  });

  test("a conversation about another database offers nothing for a tab that is alike", async () => {
    kept("seed:crm", [DRIVER, closing("Try:\n```sql\nSELECT 2\n```"), ended()]);
    const view = await panel({ host: { masking: null, editor: beside() } });
    await act(async () => void (await view.store.open("arun_1", () => null, new AbortController().signal)));
    expect(view.getByText("SELECT 2")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Replace my query" })).toBeNull();
  });
});

describe("for an administrator", () => {
  const REFUSED_KEY = ended({ status: "failed", reason: "model-unauthorized" });

  test("Details name the model, its address and what the server said", async () => {
    server.instead.set(WINDOW, () => windowOf(AGENT_TESTED_WINDOW, { asked: { address: "http://model.test/v1" } }));
    const view = await panel();
    await ask(view, "Who?");
    await act(async () =>
      server.record(
        "arun_1",
        DRIVER,
        ended({ status: "failed", reason: "model-unauthorized", modelError: { status: 401, message: "Bad key." } }),
      ),
    );
    await press(view, "Details");
    expect(view.getByText(/http:\/\/model\.test\/v1/)).toBeTruthy();
    expect(view.getByText("Bad key.")).toBeTruthy();
  });

  test("anyone else is sent to an administrator, without Details", async () => {
    const view = await panel();
    await ask(view, "Who?");
    await act(async () => server.record("arun_1", DRIVER, REFUSED_KEY));
    await waitFor(() => expect(view.getByText("An administrator can check the model settings.")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Details" })).toBeNull();
  });

  test("without a model the panel says so and what to set, and leads to where it is set", () => {
    const view = render(<AgentNotSetUp cause="model-not-set-up" details="No AI provider is chosen." />);
    expect(view.getByText("No model is set up on this server.")).toBeTruthy();
    expect(view.getByText("No AI provider is chosen.")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByRole("button", { name: "Details" })).toBeNull();
    expect(view.getByRole("link", { name: "Set up a model" }).getAttribute("href")).toBe("/admin/settings");
  });

  test("while the stored settings are unknown the panel says so, and not that no model is set up", async () => {
    const view = render(<AgentNotSetUp cause="settings-unknown" details="The stored settings are not in force." />);
    expect(view.getByText("Studio cannot use its stored settings, so the agent asks no model.")).toBeTruthy();
    expect(view.queryByText("No model is set up on this server.")).toBeNull();
    await press(view, "Details");
    expect(view.getByText("The stored settings are not in force.")).toBeTruthy();
  });
});

describe("the panel hidden beside the editor", () => {
  const beside = (isHidden: boolean) => ({
    isHidden,
    onHiddenChange: mock((_: boolean) => {}),
    toggle: { current: null as HTMLButtonElement | null },
  });
  const strip = (view: Pick<Panel, "getByRole">) => view.getByRole("button", { name: /^Show the agent/ });

  test("its header hides it, and the strip in its place shows it", async () => {
    const shown = beside(false);
    const view = await panel({ side: shown });
    await press(view, "Hide the agent");
    expect(shown.onHiddenChange.mock.calls).toEqual([[true]]);
    expect(shown.toggle.current).toBe(view.getByRole("button", { name: "Hide the agent" }) as HTMLButtonElement);

    const hidden = beside(true);
    await view.again({ side: hidden });
    expect(view.queryByTestId("agent-box")).toBeNull();
    expect(strip(view).textContent).toBe("Agent");
    expect(hidden.toggle.current).toBe(strip(view) as HTMLButtonElement);
    await press(view, "Show the agent");
    expect(hidden.onHiddenChange.mock.calls).toEqual([[false]]);
  });

  test("a sheet has no such button: it closes", async () => {
    const view = await panel({ sheet: { open: true, onOpenChange: () => {} } });
    expect(view.queryByRole("button", { name: "Hide the agent" })).toBeNull();
  });

  test("an answer goes on while it is hidden, and the strip says that it works and that it is ready", async () => {
    const view = await panel({ side: beside(false) });
    await ask(view, "Who?");
    await view.again({ side: beside(true) });
    expect(strip(view).getAttribute("aria-label")).toBe("Show the agent. Working");
    expect(strip(view).textContent).toBe("AgentWorking");
    await answer("arun_1", "Acme.");
    await waitFor(() => expect(strip(view).textContent).toBe("AgentAnswer ready"));
    expect(view.getByTestId("agent-status").textContent).toBe("Answer ready");

    // Seen once it was open: hidden again, it is no news.
    await view.again({ side: beside(false) });
    await view.findByText("Acme.");
    await view.again({ side: beside(true) });
    expect(strip(view).textContent).toBe("Agent");
  });

  test("a question that ends without an answer is not called ready", async () => {
    const view = await panel({ side: beside(false) });
    await ask(view, "Who?");
    await view.again({ side: beside(true) });
    await act(async () => server.record("arun_1", DRIVER, ended({ status: "failed" })));
    await waitFor(() => expect(strip(view).textContent).toBe("AgentNo answer"));
  });

  test("an ask made while it is hidden is served when it is shown", async () => {
    const view = await panel({ side: beside(true), asks: 1 });
    await view.again({ side: beside(false), asks: 1 });
    await waitFor(() => expect(document.activeElement).toBe(view.box()));
  });

  test("without a model the strip is all there is until somebody opens it", async () => {
    const hidden = beside(true);
    const notSetUp = (side: typeof hidden) => (
      <AgentNotSetUp cause="model-not-set-up" details="No AI provider is chosen." side={side} />
    );
    const view = render(notSetUp(hidden));
    expect(view.queryByText("No model is set up on this server.")).toBeNull();
    await press(view, "Show the agent");
    expect(hidden.onHiddenChange.mock.calls).toEqual([[false]]);
    const shown = beside(false);
    view.rerender(notSetUp(shown));
    expect(view.getByText("No model is set up on this server.")).toBeTruthy();
    await press(view, "Hide the agent");
    expect(shown.onHiddenChange.mock.calls).toEqual([[true]]);
  });
});
