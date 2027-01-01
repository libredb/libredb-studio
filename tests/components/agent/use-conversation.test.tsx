import { wholeTab } from "../../helpers/attached-tab";
import { attachmentsOf } from "@/lib/agent/attachment-request";
import type { AgentAttachment } from "@/lib/agent/attachments";
import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import React from "react";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ConversationPlace } from "@/components/agent/conversation-wire";
import { rememberConversation, rememberedConversation } from "@/components/agent/conversation-memory";
import { type ConversationSettings, ConversationStore } from "@/components/agent/conversation-store";
import { useConversation, useDraft, useShownConversation } from "@/components/agent/use-conversation";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import {
  claimAccountWorkspace,
  clearAccountWorkspace,
  forgetAgentConversations,
  WORKSPACE_OWNER_KEY,
} from "@/lib/storage/local-storage";
import {
  AgentConversationServer,
  closing,
  DRIVER,
  ended,
  event,
  json,
  ran,
  says,
  SCHEMA,
} from "../../helpers/agent-conversation-server";
import { restoreGlobalFetch } from "../../helpers/mock-fetch";

const SHOP: ConversationPlace = { connectionId: "seed:shop" };
const CRM: ConversationPlace = { connectionId: "seed:crm" };
const OWN: ConversationPlace = { connectionId: "own:mine" };

let server: AgentConversationServer;
const open: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
  window.sessionStorage.clear();
  server = new AgentConversationServer();
});
afterEach(() => {
  for (const close of open.splice(0)) close();
  cleanup();
  restoreGlobalFetch();
});

const settings = (over: Partial<ConversationSettings> = {}): ConversationSettings => ({
  person: "ada",
  place: SHOP,
  asks: true,
  saveOwnConnections: async () => ({ ok: true }),
  columnValues: () => null,
  containerLevels: 1,
  readingOf: () => ({}),
  ...over,
});

/** The page as it opens for `ada` on the shop, or as `over` says. */
function page(over: Partial<ConversationSettings> = {}) {
  const store = new ConversationStore(settings(over), 1);
  const close = store.mount();
  open.push(close);
  return { store, close };
}

const ask = (store: ConversationStore, question: string) =>
  store.send({ question, permission: "read-data", attachments: [] });
const turns = (store: ConversationStore) => store.snapshot().turns.map(({ turn }) => turn);
const states = (store: ConversationStore) => turns(store).map(({ question, state }) => [question, state]);
const settled = (store: ConversationStore) =>
  waitFor(() => {
    expect(store.snapshot().opening).toBe(false);
    expect(turns(store).at(-1)?.state).not.toBe("working");
  });
const has = (store: ConversationStore, count: number) => waitFor(() => expect(turns(store)).toHaveLength(count));
const agentKeys = (storage: Storage) =>
  Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "").filter((key) =>
    key.includes("agent_"),
  );
/** Types into `box` as a browser does, with nothing run after it. */
function typeInto(box: HTMLTextAreaElement, text: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}
const answerOf = (text: string) => [DRIVER, SCHEMA, closing(text), ended()];

describe("what the model was given of the earlier questions", () => {
  test.each([
    [{ steps: [] }, "none"],
    [{ steps: [{ runId: "arun_1", objective: "Who?" }] }, "sent"],
    [{ steps: [], declined: "disabled" }, "not-sent"],
    [{ steps: [], declined: "repointed" }, "repointed"],
    [{ steps: [], declined: "error" }, "unread"],
    [{ steps: [], declined: "unavailable" }, "unread"],
  ] as const)("a header with %j is %s", async (thread, earlier) => {
    const header = { kind: "run-opened", atMs: 1_000, runId: "arun_2", mode: "agent", thread };
    const lines = [header, DRIVER, closing("Acme."), ended()].map((line) => `${JSON.stringify(line)}\n`);
    server.instead.set("GET /api/agent/runs/arun_2/stream", () => new Response(lines.join("")));
    const { store } = page();
    await ask(store, "Who?");
    server.record("arun_1", ...answerOf("Acme."));
    await settled(store);
    await ask(store, "Which?");
    await settled(store);
    expect(store.snapshot().turns.map((turn) => turn.earlier)).toEqual(["none", earlier]);
  });
});

describe("asking", () => {
  test("a question goes with the permission and the database, and its answer arrives as it is written", async () => {
    const { store } = page({ place: { ...SHOP, catalog: "eu" } });
    expect(await ask(store, "  Which customers spent the most? ")).toBe(true);
    expect(server.questions).toEqual([
      {
        permission: "read-data",
        objective: "Which customers spent the most?",
        connectionId: "seed:shop",
        catalog: "eu",
      },
    ]);
    server.record("arun_1", DRIVER, SCHEMA, says(1, "Acme "));
    await waitFor(() => expect(turns(store)[0].text).toBe("Acme "));
    server.record("arun_1", says(1, "spent the most."), closing("Acme spent the most."), ended());
    await settled(store);
    expect(turns(store)[0]).toMatchObject({ state: "answered", text: "Acme spent the most.", working: null });
    expect(store.snapshot().turns[0]).toMatchObject({ earlier: "none", endedHere: true });
  });

  test("a question that may read data asks for column values as the shell says at that moment, and no other does", async () => {
    let except = ["city"];
    const { store } = page({ columnValues: () => ({ except }) });
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    except = ["city", "nick"];
    await ask(store, "Two");
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    await store.send({ question: "Three", permission: "suggest-only", attachments: [] });
    expect(server.questions.map((sent) => sent.columnValues)).toEqual([
      { except: ["city"] },
      { except: ["city", "nick"] },
      undefined,
    ]);
  });

  test("a follow-up names its conversation, New does not", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    await ask(store, "Two");
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    expect(states(store)).toEqual([
      ["One", "answered"],
      ["Two", "answered"],
    ]);
    expect(store.snapshot().turns[1].earlier).toBe("sent");
    store.startNew();
    expect(turns(store)).toEqual([]);
    await ask(store, "Three");
    expect(server.questions.map(({ conversationId }) => conversationId)).toEqual([undefined, "arun_1", undefined]);
    expect(states(store)).toEqual([["Three", "working"]]);
  });

  test("an empty question, and a second one while the first is answered, are not sent", async () => {
    const { store } = page();
    expect(await ask(store, "  ")).toBe(false);
    await ask(store, "One");
    expect(await ask(store, "Two")).toBe(false);
    expect(server.questions).toHaveLength(1);
  });

  test("two presses at once send one question", async () => {
    const { store } = page();
    expect(await Promise.all([ask(store, "One"), ask(store, "One")])).toEqual([true, false]);
    expect(server.questions).toHaveLength(1);
  });

  test("a turn keeps the permission it was asked with", async () => {
    const { store } = page();
    await store.send({ question: "One", permission: "suggest-only", attachments: [] });
    expect(server.questions[0].permission).toBe("suggest-only");
    expect(turns(store)[0].permission).toBe("suggest-only");
  });

  test("what the question carries is sent and shown with it, and again after a reload", async () => {
    const { store } = page();
    const attached = wholeTab({ id: "t1", name: "Query 1" }, "select 1\n");
    await store.send({ question: "Why?", permission: "read-data", attachments: [attached] });
    expect(turns(store)[0].attachments).toEqual(["Query 1"]);
    // The server's own check takes it as it was sent.
    expect(attachmentsOf(server.questions[0].attachments)).toEqual({ attachments: [attached] });

    const again = page().store;
    await has(again, 1);
    expect(turns(again)[0].attachments).toEqual(["Query 1"]);
    expect(again.snapshot().turns[0].attached).toEqual([attached]);
  });

  test("what is attached while a question is on its way goes with the next one", async () => {
    const { store } = page();
    const [first, second] = ["a", "b"].map((id) => wholeTab({ id, name: `Query ${id}` }, "select 1"));
    store.writeDraft({ text: "One" });
    store.attach(first);
    const sending = store.send({ question: "One", permission: "read-data", attachments: store.draft().attachments });
    store.attach(second);
    await sending;
    expect(store.draft()).toEqual({ text: "", attachments: [second] });

    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    store.writeDraft({ text: "Two" });
    const next = store.send({ question: "Two", permission: "read-data", attachments: store.draft().attachments });
    store.writeDraft({ text: "Three" });
    await next;
    expect(store.draft()).toEqual({ text: "Three", attachments: [] });
  });

  test("a question carries four things: a fifth is not taken, and the same one again takes its place", async () => {
    const { store } = page();
    const tables = ["a", "b", "c"].map((name) => ({ kind: "object", address: [name], objectKind: "table" }) as const);
    const tab = { id: "t", name: "Query 1" };
    for (const one of [...tables, wholeTab(tab, "select 1")]) expect(store.attach(one)).toBe(true);
    expect(store.attach({ kind: "object", address: ["d"], objectKind: "table" })).toBe(false);
    expect(store.attach(tables[0])).toBe(true);
    expect(store.attach(wholeTab(tab, "select 2"))).toBe(true);
    expect(store.draft().attachments).toEqual([tables[1], tables[2], tables[0], wholeTab(tab, "select 2")]);
  });

  test("an own connection is saved before the question is sent, and a failed save sends nothing", async () => {
    const order: string[] = [];
    const saveOwnConnections = mock(async (_connectionId: string) => {
      order.push(`saved after ${server.questions.length} questions`);
      return { ok: true } as const;
    });
    const { store } = page({ place: OWN, saveOwnConnections });
    await ask(store, "One");
    expect(order).toEqual(["saved after 0 questions"]);
    // Named as the store holds it, so the save of another connection of the list does not stop the question.
    expect(saveOwnConnections.mock.calls).toEqual([["mine"]]);

    const refusing = page({ place: OWN, saveOwnConnections: async () => ({ ok: false, error: "The store is full." }) });
    refusing.store.startNew();
    expect(await ask(refusing.store, "Two")).toBe(false);
    expect(server.questions).toHaveLength(1);
    expect(refusing.store.snapshot().trouble).toMatchObject({ cause: "not-saved", sentence: "The store is full." });
  });

  test("a server connection is not saved first, and the save error leaves with the connection", async () => {
    const saveOwnConnections = mock(async () => ({ ok: false, error: "The store is full." }) as const);
    const { store } = page({ saveOwnConnections });
    await ask(store, "One");
    expect(saveOwnConnections).not.toHaveBeenCalled();
    store.use(settings({ place: OWN, saveOwnConnections }));
    await ask(store, "Two");
    expect(store.snapshot().trouble).not.toBeNull();
    store.use(settings({ place: CRM, saveOwnConnections }));
    expect(store.snapshot().trouble).toBeNull();
  });
});

describe("a question the server refuses", () => {
  const POST = "POST /api/agent/runs";
  const refusals: readonly (readonly [string, () => Response, object])[] = [
    [
      "401, the session ended",
      () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401),
      { cause: "session-ended" },
    ],
    [
      "401, a database that refuses its password is no ended session",
      () => json({ error: "The password was refused.", code: "AUTH_ERROR" }, 401),
      { cause: "refused", sentence: "The password was refused." },
    ],
    ["413, too long", () => json({ error: "too large" }, 413), { cause: "question-too-long" }],
    [
      "400, the server's own sentence",
      () => json({ error: "objective must be shorter" }, 400),
      { cause: "refused", sentence: "objective must be shorter" },
    ],
    [
      "400, an unknown code is not interpreted",
      () => json({ error: "No.", refused: "a-code-of-tomorrow" }, 400),
      { cause: "refused", sentence: "No." },
    ],
    [
      "400, an engine that cannot be read",
      () => json({ error: "long words", refused: "engine-unsupported" }, 400),
      { cause: "engine-unsupported", sentence: null },
    ],
    [
      "422, a model that cannot call tools",
      () => json({ error: "x", missing: ["toolCalling", "telepathy"], disproved: ["toolCalling"] }, 422),
      { cause: "model-cannot-read" },
    ],
    [
      "422, a model that cannot stream is not offered Only suggests queries",
      () => json({ error: "x", missing: ["streaming"], disproved: ["streaming"] }, 422),
      { cause: "model-cannot-stream" },
    ],
    ["422 without a list", () => json({ error: "x" }, 422), { cause: "model-cannot-read" }],
    [
      "429, Studio's own limit, with its seconds",
      () => json({ error: "Too many requests. Try again in 12 seconds.", code: ApiErrorCode.RATE_LIMITED }, 429),
      { cause: "asked-too-often", sentence: "Too many requests. Try again in 12 seconds." },
    ],
    [
      "429, the model provider's limit",
      () => json({ error: "x", code: ApiErrorCode.LLM_RATE_LIMIT }, 429),
      { cause: "model-rate-limited" },
    ],
    [
      "503, a refused model setting is not a missing capability",
      () => json({ error: "LLM_MODEL_EFFORT is not known to this model.", code: "LLM_CONFIG" }, 503),
      { cause: "refused", sentence: "LLM_MODEL_EFFORT is not known to this model." },
    ],
    [
      "a refusal without a sentence of its own is not shown as an empty one",
      () => new Response("<html>bad gateway</html>", { status: 502 }),
      { cause: "refused", sentence: "Studio answered 502 without a reason." },
    ],
    ["an accepted question without an id is an error", () => json({}, 202), { cause: "internal" }],
    [
      "a request that does not arrive is said",
      () => {
        throw new TypeError("fetch failed");
      },
      { cause: "studio-unreachable" },
    ],
  ];

  test.each(refusals)("%s", async (_name, answer, trouble) => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    server.instead.set(POST, answer);
    store.writeDraft({ text: "Two" });
    expect(await ask(store, "Two")).toBe(false);
    expect(store.snapshot().trouble).toMatchObject(trouble);
    // Every answer and the text stay, and nothing else was asked for.
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(store.draft().text).toBe("Two");
    expect(store.snapshot().sending).toBe(false);
    expect(server.count("GET", "/api/agent/runs/arun_2/stream")).toBe(0);

    server.instead.delete(POST);
    expect(await ask(store, "Two")).toBe(true);
    expect(store.snapshot().trouble).toBeNull();
    expect(store.draft().text).toBe("");
  });

  test("a question that is too long is not sent", async () => {
    const { store } = page();
    expect(await ask(store, "x".repeat(4_001))).toBe(false);
    expect(store.snapshot().trouble?.cause).toBe("question-too-long");
    expect(server.questions).toEqual([]);
    expect(await ask(store, "x".repeat(4_000))).toBe(true);
  });

  test("the panel and the server draw the line of an attachment that is too long at the same character", async () => {
    const { tab } = wholeTab({ id: "t", name: "Query 1" }, "");
    const half = "x".repeat(8_000);
    const fits: readonly AgentAttachment[] = [
      wholeTab(tab, half + half),
      { kind: "result", tab, statement: half + half },
      { kind: "query-error", tab, statement: half, message: half },
      { kind: "object", address: ["orders"], objectKind: "table" },
    ];
    const tooLong: readonly AgentAttachment[] = [
      wholeTab(tab, `${half}${half}x`),
      { kind: "result", tab, statement: `${half}${half}x` },
      { kind: "query-error", tab, statement: half, message: `${half}x` },
    ];
    expect(attachmentsOf(fits)).toEqual({ attachments: fits });
    for (const attachment of tooLong) {
      const { store } = page();
      expect(attachmentsOf([attachment])).toHaveProperty("refusal");
      expect(await store.send({ question: "Why?", permission: "read-data", attachments: [attachment] })).toBe(false);
      expect(store.snapshot().trouble?.cause).toBe("question-too-long");
    }
    expect(server.questions).toEqual([]);
    const { store } = page();
    expect(await store.send({ question: "Why?", permission: "read-data", attachments: fits })).toBe(true);
  });

  test("404, a connection that is gone is no lost conversation", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    server.instead.set("POST /api/agent/runs", () => json({ error: "This connection was deleted." }, 404));
    await ask(store, "Two");
    expect(store.snapshot().trouble).toMatchObject({ cause: "refused", sentence: "This connection was deleted." });
  });

  test("409, another tab's question appears, and is followed to its answer", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    server.keep("From the other tab", [DRIVER, SCHEMA], { into: "arun_1" });
    store.writeDraft({ text: "Two" });
    expect(await ask(store, "Two")).toBe(false);
    expect(store.snapshot().trouble?.cause).toBe("another-question");
    expect(states(store)).toEqual([
      ["One", "answered"],
      ["From the other tab", "working"],
    ]);
    expect(store.draft().text).toBe("Two");
    server.record("arun_2", closing("other"), ended());
    await settled(store);
    expect(await ask(store, "Two")).toBe(true);
    expect(server.questions.at(-1)?.conversationId).toBe("arun_1");
  });

  test("404, the conversation is gone: its answers stay, the text stays, and the next question starts one", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    server.conversations.clear();
    store.writeDraft({ text: "Two" });
    expect(await ask(store, "Two")).toBe(false);
    expect(store.snapshot().trouble?.cause).toBe("conversation-gone");
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(store.draft().text).toBe("Two");
    expect(await ask(store, "Two")).toBe(true);
    expect(server.questions.at(-1)?.conversationId).toBeUndefined();
    expect(states(store)).toEqual([["Two", "working"]]);
  });
});

describe("while an answer is written", () => {
  test("a note beside the ledger is a step at its time, and one without its fields costs only itself", async () => {
    const { store } = page();
    const lines = [
      closing("Emma."),
      { kind: "schema-looked-up", atMs: 1, tool: "describe_tables", tables: ["orders"], found: 1 },
      { kind: "text-before-call", atMs: 2, text: "I look first." },
      { kind: "request-shortened", atMs: 3, results: 1, steps: 0 },
      { kind: "schema-looked-up", atMs: 4 },
      { kind: "text-before-call", atMs: 4 },
      { kind: "request-shortened" },
      ended(),
    ];
    server.instead.set(
      "GET /api/agent/runs/arun_1/stream",
      () => new Response(lines.map((line) => JSON.stringify(line)).join("\n")),
    );
    await ask(store, "One");
    await settled(store);
    const [turn] = turns(store);
    expect(turn.steps.map(({ kind }) => kind)).toEqual(["looked-up", "text"]);
    expect(turn.earlierShortened).toBe(false);
  });

  test("a split line is one entry, and an unreadable line costs only itself", async () => {
    const { store } = page();
    const line = `${JSON.stringify(closing("Ünïcode"))}\n`;
    const bytes = new TextEncoder().encode(
      `{"kind":"answer-text","turn":1}\n{"kind":"tomorrow"}\nnot json\n[]\n${line}${JSON.stringify(ended())}`,
    );
    server.instead.set("GET /api/agent/runs/arun_1/stream", () => {
      const cuts = [0, 40, bytes.indexOf(0xc3) + 1, bytes.length];
      return new Response(
        new ReadableStream({
          start(controller) {
            for (let index = 1; index < cuts.length; index += 1) {
              controller.enqueue(bytes.slice(cuts[index - 1], cuts[index]));
            }
            controller.close();
          },
        }),
      );
    });
    await ask(store, "One");
    await settled(store);
    expect(turns(store)[0]).toMatchObject({ text: "Ünïcode", state: "answered" });
  });

  test.each(["error", "close"] as const)("a stream that stops (%s) keeps what is there and goes on", async (how) => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER, SCHEMA, ...ran("arun_1", "a", "select 1", 2), says(1, "Acme"));
    await waitFor(() => expect(turns(store)[0].text).toBe("Acme"));
    const seen: (string | null)[] = [];
    const unsubscribe = store.subscribe(() => seen.push(turns(store)[0].text));
    server.cut("arun_1", how);
    await waitFor(() => expect(server.count("GET", "/api/agent/runs/arun_1/stream")).toBe(2));
    server.record("arun_1", closing("Acme led."), ended());
    await settled(store);
    unsubscribe();
    expect(seen).not.toContain(null);
    expect(turns(store)[0]).toMatchObject({ text: "Acme led.", queryCount: 1 });
    expect(turns(store)[0].steps.filter(({ kind }) => kind === "read")).toHaveLength(1);
    expect(store.snapshot()).toMatchObject({ reconnecting: false, trouble: null });
  });

  test("an answer that ended while the stream was cut arrives", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    await waitFor(() => expect(turns(store)[0].model).not.toBeNull());
    server.cut("arun_1");
    server.record("arun_1", SCHEMA, closing("Done."), ended());
    await settled(store);
    expect(turns(store)[0].text).toBe("Done.");
    expect(store.snapshot().turns[0].endedHere).toBe(true);
  });

  test("a stream that cannot be read again says so, keeps the turn, and Check again goes on", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER, says(1, "Acme"));
    await waitFor(() => expect(turns(store)[0].text).toBe("Acme"));
    const offline = () => {
      throw new TypeError("offline");
    };
    server.instead.set("GET /api/agent/runs/arun_1/stream", offline);
    server.instead.set("GET /api/agent/conversations/arun_1", offline);
    let said = false;
    store.subscribe(() => {
      said ||= store.snapshot().reconnecting;
    });
    server.cut("arun_1");
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("answer-lost"));
    expect(said).toBe(true);
    expect(store.snapshot().reconnecting).toBe(false);
    expect(turns(store)[0]).toMatchObject({ text: "Acme", state: "working" });
    const tries = server.count("GET", "/api/agent/runs/arun_1/stream");
    expect(tries).toBeLessThanOrEqual(4);

    server.instead.clear();
    store.readAgain();
    server.record("arun_1", closing("Acme led."), ended());
    await settled(store);
    expect(turns(store)[0].text).toBe("Acme led.");
    expect(store.snapshot().trouble).toBeNull();
  });

  test("a session that ended while an answer is written is said", async () => {
    const { store } = page();
    await ask(store, "One");
    const refuse = () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401);
    server.instead.set("GET /api/agent/runs/arun_1/stream", refuse);
    server.instead.set("GET /api/agent/conversations/arun_1", refuse);
    server.cut("arun_1");
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("session-ended"));
  });

  test("a question that left its conversation is lost, and the reading ends", async () => {
    const { store } = page();
    await ask(store, "One");
    server.instead.set("GET /api/agent/conversations/arun_1", () => {
      const other = {
        runId: "arun_9",
        question: "Other",
        attachments: [],
        askedAtMs: 1,
        events: [],
        state: "answered",
      };
      return json({ id: "arun_1", connectionId: "seed:shop", turns: [other] });
    });
    server.cut("arun_1");
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("answer-lost"));
    expect(states(store)).toEqual([["One", "working"]]);
  });

  test("Stop asks once, and only for a question that is working", async () => {
    const { store } = page();
    await store.stop();
    await ask(store, "One");
    await Promise.all([store.stop(), store.stop()]);
    expect(server.count("DELETE", "/api/agent/runs/arun_1")).toBe(1);
    expect(store.snapshot().stopping).toBe(true);
    server.record("arun_1", ended({ status: "cancelled", stopReason: "cancelled", goalVerdict: undefined }));
    await settled(store);
    expect(turns(store)[0].state).toBe("stopped");
    expect(store.snapshot().stopping).toBe(false);
    await store.stop();
    expect(server.requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
  });

  test("Stop frees the conversation also where nobody ends the answer any more", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    await store.stop();
    server.record("arun_1", { kind: "cancellation-requested", atMs: 1_004, bySessionId: "ada" });
    await settled(store);
    expect(turns(store)[0].state).toBe("stopped");
  });

  test.each(["with the stop", "a moment after it"])(
    "Stop shows how an answer ended that nothing followed any more: %s",
    async (when) => {
      const { store } = page();
      await ask(store, "One");
      server.record("arun_1", DRIVER, closing("Acme"));
      await waitFor(() => expect(turns(store)[0].text).toBe("Acme"));
      const offline = () => {
        throw new TypeError("offline");
      };
      server.instead.set("GET /api/agent/runs/arun_1/stream", offline);
      server.instead.set("GET /api/agent/conversations/arun_1", offline);
      server.cut("arun_1");
      await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("answer-lost"));

      server.instead.clear();
      const stopped = ended({ status: "cancelled", stopReason: "cancelled", goalVerdict: undefined });
      if (when === "with the stop") {
        server.instead.set("DELETE /api/agent/runs/arun_1", () => {
          server.record("arun_1", stopped);
          return json({ runId: "arun_1" });
        });
      }
      await store.stop();
      if (when !== "with the stop") {
        await waitFor(() => expect(server.count("GET", "/api/agent/runs/arun_1/stream")).toBeGreaterThan(3));
        expect(store.snapshot()).toMatchObject({ stopping: true, trouble: null });
        server.record("arun_1", stopped);
      }
      await settled(store);
      expect(turns(store)[0]).toMatchObject({ state: "stopped", text: "Acme" });
      expect(store.snapshot()).toMatchObject({ stopping: false, trouble: null });
    },
  );

  test("Stop shows the end while the server tells no conversation, from the entries that still arrive", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    // What the server answers while a setting of the model is not known.
    const unknown = () => json({ error: "The stored settings are not in force.", code: ApiErrorCode.LLM_CONFIG }, 503);
    server.instead.set("GET /api/agent/conversations/arun_1", unknown);
    server.instead.set("GET /api/agent/runs/arun_1/stream", unknown);
    await store.stop();
    await waitFor(() => expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1));
    await act(async () => {});
    expect(store.snapshot()).toMatchObject({ stopping: true, trouble: null });
    server.record("arun_1", ended({ status: "cancelled", stopReason: "cancelled", goalVerdict: undefined }));
    await settled(store);
    expect(turns(store)[0].state).toBe("stopped");
    expect(store.snapshot()).toMatchObject({ stopping: false, trouble: null });
  });

  test("the end of an earlier question's stream does not end the following of the next one", async () => {
    let first: ReadableStreamDefaultController<Uint8Array> | undefined;
    server.instead.set(
      "GET /api/agent/runs/arun_1/stream",
      () => new Response(new ReadableStream({ start: (controller) => void (first = controller) })),
    );
    const { store } = page();
    await ask(store, "One");
    await waitFor(() => expect(first).toBeDefined());
    const lines = answerOf("1").map((line) => `${JSON.stringify(line)}\n`);
    first?.enqueue(new TextEncoder().encode(lines.join("")));
    await settled(store);
    server.record("arun_1", ...answerOf("1"));
    await ask(store, "Two");
    server.record("arun_2", DRIVER);
    await waitFor(() => expect(turns(store)[1].model).not.toBeNull());

    first?.close();
    await act(async () => {});
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "x" }, 500));
    await store.stop();
    await waitFor(() => expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1));
    await act(async () => {});
    expect(store.snapshot()).toMatchObject({ stopping: true, trouble: null });
  });

  test("the reading after Stop that arrives late leaves the next question on the screen", async () => {
    const { store } = page();
    await ask(store, "One");
    const reading = Promise.withResolvers<Response>();
    server.instead.set("GET /api/agent/conversations/arun_1", () => reading.promise);
    await store.stop();
    await waitFor(() => expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1));
    server.record("arun_1", ended({ status: "cancelled", stopReason: "cancelled", goalVerdict: undefined }));
    await settled(store);
    // What the server held before the second question.
    server.instead.clear();
    const before = await (await fetch("/api/agent/conversations/arun_1")).json();
    await ask(store, "Two");

    reading.resolve(json(before));
    await act(async () => {});
    expect(states(store)).toEqual([
      ["One", "stopped"],
      ["Two", "working"],
    ]);
  });

  test("a session that ended is said after Stop, also while the entries still arrive", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    const refuse = () => json({ error: "x", code: ApiErrorCode.AUTH_REQUIRED }, 401);
    server.instead.set("GET /api/agent/conversations/arun_1", refuse);
    await store.stop();
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("session-ended"));
  });

  test("a question that is read again after Stop is followed once", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    await waitFor(() => expect(turns(store)[0].model).not.toBeNull());
    const readers = () => server.conversations.get("arun_1")?.questions[0].readers.size;
    await store.stop();
    await waitFor(() => expect(server.count("GET", "/api/agent/runs/arun_1/stream")).toBe(2));
    await act(async () => {});
    expect(readers()).toBe(1);
  });

  test("a stream that was being read again when Stop was pressed is no longer said to reconnect", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", DRIVER);
    await waitFor(() => expect(turns(store)[0].model).not.toBeNull());
    server.instead.set("GET /api/agent/conversations/arun_1", () => new Promise<Response>(() => {}));
    server.cut("arun_1");
    await waitFor(() => expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1));
    expect(store.snapshot().reconnecting).toBe(true);

    server.instead.clear();
    // The new stream has not answered yet, so nothing but the reading can take the word away.
    server.instead.set("GET /api/agent/runs/arun_1/stream", () => new Promise<Response>(() => {}));
    await store.stop();
    await waitFor(() => expect(server.count("GET", "/api/agent/runs/arun_1/stream")).toBe(2));
    expect(store.snapshot()).toMatchObject({ stopping: true, reconnecting: false });
  });

  test("an accepted stop whose answer cannot be read says so, and Check again shows the end", async () => {
    const { store } = page();
    await ask(store, "One");
    server.instead.set("GET /api/agent/runs/arun_1/stream", () => json({ error: "x" }, 500));
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "x" }, 500));
    server.cut("arun_1");
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("answer-lost"));
    await store.stop();
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("conversation-not-read"));
    server.instead.clear();
    server.record("arun_1", ended({ status: "cancelled", stopReason: "cancelled", goalVerdict: undefined }));
    store.readAgain();
    await settled(store);
    expect(turns(store)[0].state).toBe("stopped");
  });

  test("a refused stop is said and can be repeated", async () => {
    const { store } = page();
    await ask(store, "One");
    server.instead.set("DELETE /api/agent/runs/arun_1", () => json({ error: "x" }, 500));
    await store.stop();
    expect(store.snapshot()).toMatchObject({ stopping: false, trouble: { cause: "stop-refused" } });
    server.instead.set("DELETE /api/agent/runs/arun_1", () => json({ code: ApiErrorCode.AUTH_REQUIRED }, 401));
    await store.stop();
    expect(store.snapshot().trouble?.cause).toBe("session-ended");
    server.instead.clear();
    await store.stop();
    expect(store.snapshot()).toMatchObject({ stopping: true, trouble: null });
  });

  test("Stop works on the question after a stopped one", async () => {
    const { store } = page();
    const stopped = ended({ status: "cancelled", goalVerdict: undefined });
    await ask(store, "One");
    await store.stop();
    server.record("arun_1", stopped);
    await settled(store);
    await ask(store, "Two");
    await store.stop();
    expect(server.count("DELETE", "/api/agent/runs/arun_2")).toBe(1);
  });

  test("the turn is folded once for each entry", async () => {
    let folds = 0;
    const readingOf = () => ({
      tablesOf: () => {
        folds += 1;
        return ["orders"];
      },
    });
    const { store } = page({ readingOf });
    await ask(store, "One");
    server.record("arun_1", DRIVER, SCHEMA, ...ran("arun_1", "a", "select 1", 2), closing("1"), ended());
    await settled(store);
    const after = folds;
    store.writeDraft({ text: "Two" });
    store.use(settings({ readingOf }));
    await ask(store, "Two");
    server.record("arun_2", DRIVER);
    await waitFor(() => expect(turns(store)[1].model).not.toBeNull());
    expect(folds).toBe(after);
  });

  test("the reading ends with the page", async () => {
    const { store, close } = page();
    await ask(store, "One");
    close();
    server.record("arun_1", ...answerOf("late"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(states(store)).toEqual([["One", "working"]]);
  });
});

describe("while the agent is off", () => {
  const PATHS = [
    "DELETE /api/agent/runs/arun_1",
    "GET /api/agent/runs/arun_1/stream",
    "GET /api/agent/conversations/arun_1",
    "POST /api/agent/runs",
  ];
  const off = (code: string) => {
    for (const path of PATHS) server.instead.set(path, () => json({ error: "off", code, statusCode: 404 }, 404));
  };
  const kept = (store: ConversationStore, cause: string) =>
    waitFor(() => {
      expect(store.snapshot()).toMatchObject({ id: "arun_1", stopping: false, trouble: { cause } });
      expect(turns(store)).toHaveLength(1);
    });

  test.each([
    [ApiErrorCode.AGENT_OFF, "agent-off"],
    [ApiErrorCode.LLM_UNCONFIGURED, "model-not-set-up"],
  ])("Stop, a cut stream and a new question say so and keep the conversation: %s", async (code, cause) => {
    const { store } = page();
    await ask(store, "One");
    off(code);
    await store.stop();
    await kept(store, cause);

    server.instead.clear();
    store.readAgain();
    await waitFor(() => expect(store.snapshot()).toMatchObject({ opening: false, trouble: null }));
    off(code);
    server.cut("arun_1");
    await kept(store, cause);

    server.instead.clear();
    server.record("arun_1", ended({ status: "failed", stopReason: "agent-switched-off", goalVerdict: undefined }));
    store.readAgain();
    await settled(store);
    expect(turns(store)[0].failure?.cause).toBe("agent-switched-off");
    off(code);
    expect(await ask(store, "Two")).toBe(false);
    await kept(store, cause);

    server.instead.clear();
    expect(await ask(store, "Two")).toBe(true);
    expect(server.questions.at(-1)?.conversationId).toBe("arun_1");
  });
});

describe("a reload, another browser, another database", () => {
  test("a reload reads the conversation and asks nothing", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(first.store);
    first.close();

    const { store } = page();
    expect(store.snapshot()).toMatchObject({ id: "arun_1", opening: true });
    await settled(store);
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(store.snapshot().turns[0].endedHere).toBe(false);
    expect(server.questions).toHaveLength(1);
    await ask(store, "Two");
    expect(server.questions[1].conversationId).toBe("arun_1");
  });

  test("a reload while working follows and can stop, and no entry is there twice", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", DRIVER, SCHEMA, ...ran("arun_1", "a", "select 1", 2), says(1, "Ac"));
    await waitFor(() => expect(turns(first.store)[0].text).toBe("Ac"));
    first.close();

    const { store } = page();
    await waitFor(() => expect(turns(store)[0]?.text).toBe("Ac"));
    expect(turns(store)[0].steps.filter(({ kind }) => kind === "read")).toHaveLength(1);
    await store.stop();
    expect(server.count("DELETE", "/api/agent/runs/arun_1")).toBe(1);
  });

  test("each connection, and each of its databases, has its own conversation", async () => {
    const { store } = page();
    await ask(store, "Shop");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    store.use(settings({ place: CRM }));
    expect(turns(store)).toEqual([]);
    await ask(store, "Crm");
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    store.use(settings({ place: { ...CRM, catalog: "eu" } }));
    expect(turns(store)).toEqual([]);
    store.use(settings());
    await has(store, 1);
    expect(states(store)).toEqual([["Shop", "answered"]]);
    store.use(settings({ place: null }));
    expect(store.snapshot().turns).toEqual([]);
    expect(await ask(store, "Nowhere")).toBe(false);
  });

  test("a change of the connection while an answer is written: it is there on the way back", async () => {
    const { store } = page();
    await ask(store, "Shop");
    server.record("arun_1", DRIVER);
    store.use(settings({ place: CRM }));
    server.record("arun_1", SCHEMA, closing("late"), ended());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(turns(store)).toEqual([]);
    store.use(settings());
    await has(store, 1);
    expect(turns(store)[0].text).toBe("late");
  });

  test("a question keeps the connection it was asked on", async () => {
    const { store } = page();
    let accept = () => {};
    const held = new Promise<void>((resolve) => {
      accept = resolve;
    });
    server.instead.set("POST /api/agent/runs", async (init) => {
      await held;
      server.instead.clear();
      return fetch("/api/agent/runs", init);
    });
    store.writeDraft({ text: "Shop" });
    const asked = ask(store, "Shop");
    store.use(settings({ place: CRM }));
    accept();
    expect(await asked).toBe(true);
    expect(server.questions.at(-1)?.connectionId).toBe("seed:shop");
    expect(turns(store)).toEqual([]);
    store.use(settings());
    await has(store, 1);
    expect(states(store)).toEqual([["Shop", "working"]]);
    expect(store.draft().text).toBe("");
  });

  test("a refusal that arrives after the connection changed is not said on the other one", async () => {
    const { store } = page();
    server.instead.set("POST /api/agent/runs", () => json({ error: "No." }, 400));
    const asked = ask(store, "Shop");
    store.use(settings({ place: CRM }));
    expect(await asked).toBe(false);
    expect(store.snapshot()).toMatchObject({ trouble: null, sending: false });
  });

  test("a conversation that is gone says so, and what was typed meanwhile stays", async () => {
    const first = page();
    await ask(first.store, "One");
    first.close();
    server.conversations.clear();
    const { store } = page();
    store.writeDraft({ text: "Two" });
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("conversation-gone"));
    expect(store.snapshot()).toMatchObject({ id: null, opening: false });
    expect(store.draft().text).toBe("Two");
    expect(agentKeys(localStorage)).toEqual([]);
  });

  test("a question to a conversation that could not be read goes to it, and brings its earlier answers", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "boom" }, 500));
    const { store } = page();
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("conversation-not-read"));
    server.instead.clear();
    await ask(store, "Two");
    expect(server.questions[1]).toMatchObject({ objective: "Two", conversationId: "arun_1" });
    await has(store, 2);
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    expect(states(store)).toEqual([
      ["One", "answered"],
      ["Two", "answered"],
    ]);
    expect(server.count("GET", "/api/agent/runs/arun_2/stream")).toBe(1);
  });

  test("where the earlier answers still cannot be read, the new one arrives and the panel says so", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    server.instead.set("GET /api/agent/conversations/arun_1", () => json({ error: "boom" }, 500));
    const { store } = page();
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("conversation-not-read"));
    await ask(store, "Two");
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    expect(states(store)).toEqual([["Two", "answered"]]);
    expect(store.snapshot().trouble?.cause).toBe("conversation-not-read");
  });

  test.each([
    ["not JSON", () => new Response("x")],
    ["another shape", () => json({ id: "arun_1", connectionId: "seed:shop", turns: [{ runId: 1 }] })],
    ["no question", () => json({ id: "arun_1", connectionId: "seed:shop", turns: [] })],
  ])("a conversation this page cannot read is said, and can be read again: %s", async (_name, answer) => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    server.instead.set("GET /api/agent/conversations/arun_1", answer);
    const { store } = page();
    await waitFor(() => expect(store.snapshot().trouble?.cause).toBe("conversation-not-read"));
    server.instead.clear();
    store.readAgain();
    await settled(store);
    expect(states(store)).toEqual([["One", "answered"]]);
  });

  test("nothing is sent where nothing can be asked, and its conversation is there", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    const { store } = page({ asks: false });
    await has(store, 1);
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(await ask(store, "Two")).toBe(false);
    expect(server.questions).toHaveLength(1);
    // It can be asked a moment later: the same conversation goes on, and nothing is read again.
    store.use(settings());
    expect(await ask(store, "Two")).toBe(true);
    expect(server.questions[1].conversationId).toBe("arun_1");
    expect(server.count("GET", "/api/agent/conversations/arun_1")).toBe(1);
  });
});

describe("a conversation opened from History", () => {
  const SALES = { connectionId: "seed:server", catalog: "sales" };
  const SERVER = { connectionId: "seed:server" };
  const stays = () => null;
  const never = () => new AbortController().signal;
  const readings = (id: string) => server.count("GET", `/api/agent/conversations/${id}`);
  const at = (store: ConversationStore, place: ConversationPlace | null) => store.use(settings({ place }));
  const rememberedFor = (place: ConversationPlace) => rememberedConversation("ada", place);

  test("says why it cannot be read, and leaves the one shown", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    const openPlace = mock(stays);
    expect(await store.open("arun_none", openPlace, never())).toMatchObject({ cause: "conversation-gone" });
    expect(openPlace).not.toHaveBeenCalled();
    expect(states(store)).toEqual([["One", "answered"]]);
  });

  test("one about the open database asks for no other", async () => {
    const { store } = page();
    const old = server.keep("Old", answerOf("old"));
    const openPlace = mock(stays);
    expect(await store.open(old, openPlace, never())).toBeNull();
    expect(openPlace).not.toHaveBeenCalled();
    expect(rememberedFor(SHOP)).toBe(old);
  });

  test("the reason the left has to stay is the answer, and nothing changes", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    const other = server.keep("Old", answerOf("old"), CRM);
    const before = store.snapshot();
    expect(await store.open(other, () => "A transaction is open.", never())).toMatchObject({
      cause: "refused",
      sentence: "A transaction is open.",
    });
    expect(store.snapshot()).toBe(before);
    expect(rememberedFor(CRM)).toBeNull();
  });

  test("what was picked is forgotten once it is left", async () => {
    const [unnamed, named] = [{ connectionId: "seed:c" }, { connectionId: "seed:c", catalog: "x" }];
    const { store } = page();
    const old = server.keep("Old", answerOf("old"), CRM);
    const mine = server.keep("Mine", answerOf("mine"), named);
    rememberConversation("ada", named, mine);
    expect(await store.open(old, stays, never())).toBeNull();
    for (const place of [CRM, unnamed, named]) at(store, place);
    await settled(store);
    expect(store.snapshot()).toMatchObject({ id: mine, place: named });
  });

  test("a reading that was given up opens nothing, also where its answer arrives", async () => {
    const { store } = page();
    const other = server.keep("Old", answerOf("old"), CRM);
    const given = new AbortController();
    const openPlace = mock(stays);
    const opening = store.open(other, openPlace, given.signal);
    given.abort();
    await expect(opening).rejects.toThrow();
    expect(openPlace).not.toHaveBeenCalled();
    expect(store.snapshot().id).toBeNull();
  });

  test("from one connection to another it stays with its text and its answer, and is read once", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    const other = server.keep("Old", [DRIVER, says(1, "Ac")], CRM);
    const openPlace = mock(stays);
    expect(await store.open(other, openPlace, never())).toBeNull();
    expect(openPlace.mock.calls).toEqual([[CRM]] as never);
    expect(store.snapshot()).toMatchObject({ id: other, place: CRM, opening: false });
    expect(await ask(store, "Two")).toBe(false);
    expect(rememberedFor(CRM)).toBeNull();
    store.writeDraft({ text: "typed for it" });

    at(store, CRM);
    expect(store.snapshot().id).toBe(other);
    expect(store.draft().text).toBe("typed for it");
    expect(rememberedFor(CRM)).toBe(other);
    expect(rememberedFor(SHOP)).toBe("arun_1");
    server.record(other, says(1, "me."), closing("Acme."), ended());
    await settled(store);
    expect(turns(store)[0].text).toBe("Acme.");
    expect(readings(other)).toBe(1);
    expect(server.count("GET", `/api/agent/runs/${other}/stream`)).toBe(1);

    // And back: the panel goes with the database, as it does after every other change.
    at(store, SHOP);
    await has(store, 1);
    expect(states(store)).toEqual([["One", "answered"]]);
  });

  test("on a whole server it stays until the server's database is named, and is remembered for that one only", async () => {
    const { store } = page();
    const old = server.keep("Old", answerOf("old"), SALES);
    await store.open(old, stays, never());
    at(store, SERVER);
    expect(store.snapshot().id).toBe(old);
    expect(rememberedFor(SERVER)).toBeNull();
    expect(await ask(store, "Too early")).toBe(false);
    at(store, SALES);
    expect(store.snapshot().id).toBe(old);
    expect([rememberedFor(SERVER), rememberedFor(SALES)]).toEqual([null, old]);
    expect(readings(old)).toBe(1);
    expect(await ask(store, "Two")).toBe(true);
    expect(server.questions[0]).toMatchObject({ ...SALES, conversationId: old });
  });

  test("where the server names another database it stays to be read, and a click on a third one is followed", async () => {
    const { store } = page();
    const old = server.keep("Old", answerOf("old"), SALES);
    await store.open(old, stays, never());
    at(store, SERVER);
    at(store, { ...SERVER, catalog: "eu" });
    expect(store.snapshot()).toMatchObject({ id: old, place: SALES });
    expect(await ask(store, "Two")).toBe(false);
    expect(rememberedFor({ ...SERVER, catalog: "eu" })).toBeNull();
    at(store, { ...SERVER, catalog: "us" });
    expect(store.snapshot()).toMatchObject({ id: null, place: { ...SERVER, catalog: "us" } });
  });

  test("from one database of a server to another", async () => {
    const { store } = page({ place: { ...SERVER, catalog: "old" } });
    const conversation = server.keep("Old", answerOf("old"), SALES);
    await store.open(conversation, stays, never());
    at(store, SALES);
    expect(store.snapshot().id).toBe(conversation);
    expect(rememberedFor(SALES)).toBe(conversation);
    expect(readings(conversation)).toBe(1);
  });

  test("one that names no database stays on its connection, and leaves with the next database", async () => {
    const { store } = page();
    const old = server.keep("Old", answerOf("old"), SERVER);
    await store.open(old, stays, never());
    at(store, SERVER);
    at(store, SALES);
    expect(store.snapshot()).toMatchObject({ id: old, place: SERVER });
    expect(rememberedFor(SALES)).toBeNull();
    at(store, { ...SERVER, catalog: "eu" });
    expect(store.snapshot().id).toBeNull();
  });

  test("one whose database stays closed gives way to the next database that is opened", async () => {
    const { store } = page();
    const old = server.keep("Old", answerOf("old"), CRM);
    await store.open(old, stays, never());
    at(store, OWN);
    expect(store.snapshot()).toMatchObject({ id: null, place: OWN });
  });

  test("a press on Ask the agent leaves it for the conversation of the open database", async () => {
    const { store } = page();
    await store.open(server.keep("Old", answerOf("old"), CRM), stays, never());
    store.openHere();
    expect(store.snapshot()).toMatchObject({ id: null, place: SHOP });
  });
});

describe("what a question is limited to", () => {
  const KEY = "libredb_agent_containers:seed%3Ashop";
  const sent = () => server.questions.map(({ containers }) => containers);

  test("every question on the database goes with the choice, and its turn says so", async () => {
    const { store } = page();
    expect(store.containers()).toBeNull();
    store.chooseContainers([["erp"], ["ods"]]);
    await ask(store, "One");
    expect(turns(store)[0].containers).toEqual([["erp"], ["ods"]]);
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    store.chooseContainers(null);
    await ask(store, "Two");
    server.record("arun_2", ...answerOf("2"));
    await settled(store);
    expect(sent()).toEqual([[["erp"], ["ods"]], undefined]);
    expect(turns(store).map(({ containers }) => containers)).toEqual([[["erp"], ["ods"]], null]);
    store.readAgain();
    await settled(store);
    expect(turns(store).map(({ containers }) => containers)).toEqual([[["erp"], ["ods"]], null]);
  });

  test("on two levels a question goes with whole databases and with schemas of others", async () => {
    const { store } = page({ containerLevels: 2 });
    store.chooseContainers([["Sales", "erp"], ["Accounting"]]);
    await ask(store, "One");
    expect(sent()).toEqual([[["Sales", "erp"], ["Accounting"]]]);
  });

  test("a reading of the server's activity does not, and keeps the choice", async () => {
    const { store } = page();
    store.chooseContainers([["erp"]]);
    await store.send({ question: "One", permission: "server-activity", attachments: [] });
    expect(sent()).toEqual([undefined]);
    expect(turns(store)[0].containers).toBeNull();
    expect(store.containers()).toEqual([["erp"]]);
  });

  test("a choice is of its person and its database, and the same one is the same object", () => {
    const { store, close } = page();
    store.chooseContainers([["erp"]]);
    expect(store.containers()).toBe(store.containers());
    store.use(settings({ place: { ...SHOP, catalog: "eu" } }));
    expect(store.containers()).toBeNull();
    store.chooseContainers([["ods"]]);
    store.use(settings({ place: null }));
    expect(store.containers()).toBeNull();
    store.chooseContainers([["lost"]]);
    store.use(settings());
    expect(store.containers()).toEqual([["erp"]]);
    close();
    expect(page().store.containers()).toEqual([["erp"]]);
    expect(page({ person: "grace" }).store.containers()).toBeNull();
    page().store.chooseContainers(null);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(store.containers()).toBeNull();
  });

  test("a choice made in another tab of the browser is the choice here, until the panel is gone", () => {
    const { store, close } = page();
    const told = mock(() => {});
    store.subscribeToDraft(told);
    // As a browser tells the other tabs of a write, null for a store that was cleared.
    const elsewhere = (key: string | null) => window.dispatchEvent(new window.StorageEvent("storage", { key }));
    localStorage.setItem(KEY, JSON.stringify({ person: "ada", containers: [["ods"]] }));
    elsewhere(KEY);
    expect(store.containers()).toEqual([["ods"]]);
    expect(told).toHaveBeenCalledTimes(1);
    localStorage.clear();
    elsewhere(null);
    expect(store.containers()).toBeNull();
    expect(told).toHaveBeenCalledTimes(2);
    elsewhere("libredb_history");
    close();
    elsewhere(KEY);
    expect(told).toHaveBeenCalledTimes(2);
  });

  test.each<[unknown]>([
    ["{"],
    [{ person: "ada" }],
    ...[[], "erp", [[]], [["erp"], []], [[""]], [[7]], ["erp"], [["Sales", "erp"]]].map((containers): [unknown] => [
      { person: "ada", containers },
    ]),
  ])("%j in the store is no choice", (kept) => {
    localStorage.setItem(KEY, typeof kept === "string" ? kept : JSON.stringify(kept));
    expect(page().store.containers()).toBeNull();
  });

  test("an engine that a question cannot be limited on sends none", async () => {
    page().store.chooseContainers([["erp"]]);
    const { store } = page({ containerLevels: 0 });
    expect(store.containers()).toBeNull();
    await ask(store, "One");
    expect(sent()).toEqual([undefined]);
  });

  test("a browser that keeps nothing holds the choice here, for its person alone", () => {
    const { store } = page();
    store.chooseContainers([["erp"]]);
    const real = globalThis.localStorage;
    const full = () => {
      throw new Error("full");
    };
    globalThis.localStorage = { ...real, getItem: (key) => real.getItem(key), setItem: full, removeItem: full };
    try {
      store.chooseContainers([["ods"]]);
      expect(store.containers()).toEqual([["ods"]]);
      store.chooseContainers(null);
      expect(store.containers()).toBeNull();
      store.chooseContainers([["ods"]]);
      store.use(settings({ person: "grace" }));
      expect(store.containers()).toBeNull();
    } finally {
      globalThis.localStorage = real;
    }
  });

  test("a container that is gone is refused with its own cause, which a new choice takes away", async () => {
    const { store } = page();
    store.chooseContainers([["erp"]]);
    const error = "This connection sees no schema named erp.";
    server.instead.set("POST /api/agent/runs", () => json({ error, refused: "containers-not-listed" }, 400));
    expect(await ask(store, "One")).toBe(false);
    expect(store.snapshot().trouble).toMatchObject({ cause: "containers-not-listed", sentence: error });
    store.chooseContainers([["ods"]]);
    expect(store.snapshot().trouble).toBeNull();
  });

  test("the lists are read for the open database, an own connection saved first", async () => {
    const LISTS = "/api/agent/containers";
    const listings = [{ parent: [], containers: [{ path: ["erp"], isDefault: true }] }];
    const counts = [{ container: ["erp"], kinds: [] }];
    server.instead.set(`POST ${LISTS}`, () => json({ listings }));
    server.instead.set(`POST ${LISTS}/counts`, () => json({ counts }));
    const { signal } = new AbortController();
    const { store } = page({ place: { ...SHOP, catalog: "eu" } });
    expect(await store.listContainers(null, signal)).toEqual({ value: listings } as never);
    await store.listContainers([["Sales"]], signal);
    expect(await store.countContainers([["erp"]], signal)).toEqual({ value: counts } as never);
    expect(server.requests.map(({ body }) => body)).toEqual([
      { connectionId: "seed:shop", catalog: "eu" },
      { connectionId: "seed:shop", catalog: "eu", parents: [["Sales"]] },
      { connectionId: "seed:shop", catalog: "eu", containers: [["erp"]] },
    ]);

    let saved = { ok: true } as Awaited<ReturnType<ConversationSettings["saveOwnConnections"]>>;
    const before = server.requests.length;
    const saveOwnConnections = mock(async () => saved);
    const own = page({ place: OWN, saveOwnConnections }).store;
    await own.listContainers(null, signal);
    expect(saveOwnConnections).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(before + 1);
    saved = { ok: false, error: "The store is full." };
    expect(await own.countContainers([["erp"]], signal)).toMatchObject({
      refusal: { cause: "not-saved", sentence: "The store is full." },
    });
    expect(server.requests).toHaveLength(before + 1);
  });

  test("an answer of the lists that nobody can read is a failure", async () => {
    server.instead.set("POST /api/agent/containers", () => json({ listings: "x" }));
    server.instead.set("POST /api/agent/containers/counts", () => json(null));
    const { store } = page();
    const { signal } = new AbortController();
    expect(await store.listContainers(null, signal)).toMatchObject({ refusal: { cause: "internal" } });
    expect(await store.countContainers([["erp"]], signal)).toMatchObject({ refusal: { cause: "internal" } });
  });

  test("a list that nobody waits for any more is not asked for after the connection is saved", async () => {
    const left = new AbortController();
    const { store } = page({
      place: OWN,
      saveOwnConnections: async () => {
        left.abort();
        return { ok: true };
      },
    });
    await expect(store.listContainers(null, left.signal)).rejects.toThrow();
    expect(server.requests).toEqual([]);
  });
});

describe("the browser's own memory", () => {
  test("the question that is not sent yet is kept for each conversation, over a reload", async () => {
    const { store, close } = page();
    store.writeDraft({ text: "half a ques" });
    store.use(settings({ place: CRM }));
    expect(store.draft().text).toBe("");
    close();
    expect(page().store.draft().text).toBe("half a ques");
  });

  test("the chosen permission is kept for its connection and its person, whichever of its databases is open", () => {
    const { store, close } = page();
    expect(store.permission()).toBeNull();
    store.choose("suggest-only");
    store.use(settings({ place: { ...SHOP, catalog: "eu" } }));
    expect(store.permission()).toBe("suggest-only");
    store.use(settings({ place: CRM }));
    expect(store.permission()).toBeNull();
    store.use(settings({ place: null }));
    store.choose("suggest-only");
    expect(store.permission()).toBeNull();
    close();
    expect(page().store.permission()).toBe("suggest-only");
    expect(page({ person: "grace" }).store.permission()).toBeNull();
  });

  test("the last choice holds, also one made in another tab, and one the browser does not keep holds here", () => {
    const { store } = page();
    store.choose("read-data");
    page().store.choose("suggest-only");
    expect(store.permission()).toBe("suggest-only");
    const real = globalThis.localStorage;
    globalThis.localStorage = {
      ...real,
      getItem: (key: string) => real.getItem(key),
      setItem: () => {
        throw new Error("full");
      },
    };
    try {
      store.choose("read-data");
      expect(store.permission()).toBe("read-data");
    } finally {
      globalThis.localStorage = real;
    }
  });

  test("a permission chosen before it is known who is signed in holds, and nonsense in the store is none", () => {
    const early = page({ person: null });
    early.store.choose("suggest-only");
    early.store.use(settings());
    expect(early.store.permission()).toBe("suggest-only");
    localStorage.setItem("libredb_agent_permission:seed%3Ashop", JSON.stringify({ person: "ada", permission: "all" }));
    expect(page().store.permission()).toBeNull();
  });

  test("a page whose browser copy was taken over by another account writes and removes nothing", async () => {
    const { store } = page();
    await ask(store, "One");
    server.record("arun_1", ...answerOf("1"));
    await settled(store);
    claimAccountWorkspace("ada");
    localStorage.setItem(WORKSPACE_OWNER_KEY, "grace");
    try {
      const before = agentKeys(localStorage);
      expect(before).toHaveLength(1);
      store.writeDraft({ text: "secret draft" });
      store.choose("suggest-only");
      store.startNew();
      await ask(store, "Two");
      expect(agentKeys(localStorage)).toEqual(before);
      expect(agentKeys(window.sessionStorage)).toEqual([]);
    } finally {
      holdWorkspaceOwner(null);
    }
  });

  test("what is typed while a question is on its way is not lost", async () => {
    const { store } = page();
    store.writeDraft({ text: "One" });
    const asked = ask(store, "One");
    store.writeDraft({ text: "One and more" });
    await asked;
    expect(store.draft().text).toBe("One and more");
  });

  test("what is typed before it is known who is signed in stays", async () => {
    const first = page();
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    const { store } = page({ person: null });
    expect(store.snapshot().id).toBeNull();
    store.writeDraft({ text: "typed early" });
    store.use(settings());
    await settled(store);
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(store.draft().text).toBe("typed early");
  });

  test("what is typed before the open database of a whole server is known goes with it", async () => {
    const first = page({ place: { ...SHOP, catalog: "eu" } });
    await ask(first.store, "One");
    server.record("arun_1", ...answerOf("1"));
    first.close();
    const { store } = page();
    store.writeDraft({ text: "typed early" });
    store.use(settings({ place: { ...SHOP, catalog: "eu" } }));
    await settled(store);
    expect(states(store)).toEqual([["One", "answered"]]);
    expect(store.draft().text).toBe("typed early");
    // Another database, which the person opens, has a box of its own.
    store.use(settings({ place: { ...SHOP, catalog: "us" } }));
    expect(store.draft().text).toBe("");
  });

  test("offering a question fills an empty box only", () => {
    const { store } = page();
    store.offer({ text: "Again?" });
    expect(store.draft().text).toBe("Again?");
    store.writeDraft({ text: "mine" });
    store.offer({ text: "Again?" });
    expect(store.draft().text).toBe("mine");
  });

  test("a second person on this browser sees nothing of the first, whether or not the first signed out", async () => {
    const { store, close } = page();
    await ask(store, "Secret");
    store.writeDraft({ text: "secret draft" });
    store.choose("suggest-only");
    close();
    const second = page({ person: "grace" });
    expect(second.store.snapshot()).toMatchObject({ id: null, opening: false, turns: [] });
    expect(second.store.draft().text).toBe("");
    second.close();

    const kept = () => [localStorage, window.sessionStorage].map((storage) => agentKeys(storage).length);
    expect(kept()).toEqual([2, 1]);
    clearAccountWorkspace();
    expect(kept()).toEqual([0, 0]);
  });

  test("a sign-out that keeps the copy forgets the conversations and the drafts too", async () => {
    const { store } = page();
    await ask(store, "Secret");
    store.writeDraft({ text: "secret draft" });
    forgetAgentConversations();
    const after = page();
    expect(after.store.snapshot().id).toBeNull();
    expect(after.store.draft().text).toBe("");
  });

  test("a question that is taken after the page was left writes nothing", async () => {
    const { store, close } = page();
    const asked = ask(store, "One");
    close();
    expect(await asked).toBe(true);
    expect(localStorage.length).toBe(0);
  });

  test("a store that holds nonsense or refuses costs nothing but the memory", async () => {
    const { store, close } = page();
    await ask(store, "One");
    close();
    const [key] = agentKeys(localStorage);
    localStorage.setItem(key, "{");
    expect(page().store.snapshot().id).toBeNull();
    localStorage.setItem(key, '{"person":"ada","id":7}');
    expect(page().store.snapshot().id).toBeNull();

    const real = globalThis.localStorage;
    const refuse = () => {
      throw new Error("blocked");
    };
    globalThis.localStorage = { ...real, getItem: refuse, setItem: refuse, removeItem: refuse };
    try {
      const blocked = page();
      expect(await ask(blocked.store, "Two")).toBe(true);
      expect(states(blocked.store)).toEqual([["Two", "working"]]);
    } finally {
      globalThis.localStorage = real;
    }
  });
});

describe("in the shell", () => {
  /**
   * The box is on the page from a commit on, and a person can type before React has run the effects that follow it: a
   * slow machine lost the text there. The observer types the moment the box appears, as no `act` would let it.
   */
  test.each([
    ["the database arrives", { ...settings(), place: null }],
    ["the page opens", settings()],
  ] as const)("what is typed the moment the box appears is kept, when %s", async (_, first) => {
    const { store: earlier, close } = page();
    await ask(earlier, "One");
    server.record("arun_1", ...answerOf("1"));
    close();
    let show: (next: ConversationSettings) => void = () => {};
    function Page() {
      const [now, setNow] = React.useState<ConversationSettings | null>(null);
      React.useEffect(() => {
        show = setNow;
      }, []);
      return now === null ? null : <Shell now={now} />;
    }
    function Shell({ now }: { now: ConversationSettings }) {
      const conversation = useConversation(now);
      return now.place === null ? <p>no database</p> : <Box conversation={conversation} />;
    }
    function Box({ conversation }: { conversation: ConversationStore }) {
      const { text } = useDraft(conversation);
      return (
        <textarea value={text} onChange={(event) => conversation.writeDraft({ text: event.currentTarget.value })} />
      );
    }
    const view = render(<Page />);
    const boxAppeared = new Promise<HTMLTextAreaElement>((resolve) => {
      new MutationObserver((_records, observer) => {
        const box = view.container.querySelector("textarea");
        if (box === null) return;
        observer.disconnect();
        typeInto(box, "typed at once");
        resolve(box);
      }).observe(view.container, { childList: true, subtree: true });
    });
    const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      show(first);
      if (first.place === null) {
        await waitFor(() => expect(view.container.textContent).toBe("no database"));
        show(settings());
      }
      const box = await boxAppeared;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(box.value).toBe("typed at once");
    } finally {
      scope.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  test("the shell does not render when an answer grows, and what reads the conversation does", async () => {
    const shellRendered = mock(() => {});
    const panelRendered = mock(() => {});
    const held: { store: ConversationStore | null } = { store: null };
    const hold = (store: ConversationStore) => {
      held.store = store;
    };
    const fixed = settings();
    function Panel({ conversation }: { conversation: ConversationStore }) {
      React.useEffect(() => panelRendered());
      const { turns: shown } = useShownConversation(conversation);
      const draft = useDraft(conversation);
      return (
        <p>
          {shown.at(-1)?.turn.text}|{draft.text}
        </p>
      );
    }
    function Shell() {
      const conversation = useConversation(fixed);
      React.useEffect(() => shellRendered());
      React.useEffect(() => hold(conversation), [conversation]);
      return <Panel conversation={conversation} />;
    }
    const view = render(<Shell />);
    const shell = shellRendered.mock.calls.length;
    await act(async () => {
      await ask(held.store as ConversationStore, "One");
      server.record("arun_1", DRIVER, says(1, "Acme"));
      (held.store as ConversationStore).writeDraft({ text: "next" });
    });
    await waitFor(() => expect(view.container.textContent).toBe("Acme|next"));
    expect(shellRendered).toHaveBeenCalledTimes(shell);
    expect(panelRendered.mock.calls.length).toBeGreaterThan(1);
  });

  test("an answer that arrives touches no tab and starts nothing", async () => {
    const { store } = page();
    await ask(store, "One");
    const handedOver = event({
      kind: "answer-composed",
      sql: "select 1",
      artifact: {
        runId: "arun_1",
        correlationId: "arun_1-a",
        operationId: "sql.query.read",
        summary: { rowCount: 2, columnNames: ["name"], elapsedMs: 1 },
      },
      presentation: { kind: "table" },
      handover: "auto-executed",
    });
    server.record("arun_1", DRIVER, ...ran("arun_1", "a", "select 1", 2), handedOver, ended());
    await settled(store);
    expect(turns(store)[0].opened?.correlationId).toBe("arun_1-a");
    expect(server.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /api/agent/runs",
      "GET /api/agent/runs/arun_1/stream",
    ]);
  });
});
