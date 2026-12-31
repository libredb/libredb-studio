/**
 * `GET /api/agent/conversations` and `GET /api/agent/conversations/[conversationId]` (#3890), driven through the real
 * route handlers, the real service and the real store over a real `@workflow/world-local`.
 *
 * Replaced: the session read, which needs a request scope, and the ledger world's resolution, pointed at this file's
 * world. What is pinned: whose conversations a caller sees, that another person's conversation and one that does not
 * exist are one answer byte for byte, the state of a question without an end, and what a turn carries.
 */

import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import type { AgentConversationPage, AgentConversationView } from "@/lib/agent/conversations";
import { AgentRunService } from "@/lib/agent/run-service";
import { runHeaderRefusal } from "@/lib/agent/run-ledger-ids";
import * as realRunStore from "@/lib/agent/run-store";
import type { AgentRunEvent, AgentThreadHeader } from "@/lib/agent/types";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import type { QueryResult } from "@/lib/types";

let world = localWorldAt(ledgerFolder("agent-conversations-"));
let sessionUser: string | null = "ada";
let sessionRole: "admin" | "user" = "user";

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () =>
    sessionUser === null
      ? { kind: "anonymous" }
      : { kind: "authenticated", session: { username: sessionUser, role: sessionRole } },
}));

const listRoute = await import("@/app/api/agent/conversations/route");
const oneRoute = await import("@/app/api/agent/conversations/[conversationId]/route");
const runRoute = await import("@/app/api/agent/runs/[runId]/route");
const streamRoute = await import("@/app/api/agent/runs/[runId]/stream/route");

const MINUTE = 60_000;

/** A service and store whose clock stands `ago` milliseconds before now, to write what an earlier moment wrote. */
function at(ago = 0) {
  const clock = () => Date.now() - ago;
  const store = new realRunStore.AgentRunStore({ world, clock });
  const service = new AgentRunService({
    store,
    clock,
    resources: {
      tracker: new ExecutionBudgetTracker(),
      artifacts: new ExecutionArtifactStore<QueryResult>({ ttlMs: MINUTE, maxArtifacts: 5 }),
    },
  });
  return { store, service };
}

interface Asked {
  readonly ago?: number;
  readonly who?: string;
  readonly question?: string;
  readonly after?: readonly string[];
  readonly catalog?: string;
  readonly statementLanguage?: string;
}

async function ask({ ago = 0, who = "ada", question = "How many orders?", after = [], ...rest }: Asked = {}) {
  const thread: AgentThreadHeader | undefined =
    after[0] === undefined
      ? undefined
      : { threadId: after[0], steps: after.map((runId) => ({ runId, objective: "before" })), text: "" };
  const { runId } = await at(ago).service.start({
    mode: "agent",
    actor: { sessionId: who, role: "user" },
    connectionId: "seed:sales",
    objective: question,
    ...(thread === undefined ? {} : { thread }),
    ...(rest as object),
  });
  return runId;
}

async function answered(runId: string, text: string, ago = 0): Promise<void> {
  const { service } = at(ago);
  await service.markRunning(runId);
  await service.recordEvent(runId, { kind: "closing-statement", text });
  await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
}

const event = (fields: Record<string, unknown>): AgentRunEvent => fields as unknown as AgentRunEvent;

const list = (query = "") => listRoute.GET(createMockRequest(`/api/agent/conversations${query}`));
const one = (conversationId: string) =>
  oneRoute.GET(createMockRequest(`/api/agent/conversations/${conversationId}`), {
    params: Promise.resolve({ conversationId }),
  });
const run = (runId: string) => ({ params: Promise.resolve({ runId }) });
const listed = async (query = "") => (await (await list(query)).json()) as AgentConversationPage;
const opened = async (id: string) => (await (await one(id)).json()) as AgentConversationView;

/** All of an answer that a caller can see, to compare two of them byte for byte. */
async function bytes(response: Response) {
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  clearRateLimitState();
  sessionUser = "ada";
  sessionRole = "user";
  world = localWorldAt(ledgerFolder("agent-conversations-"));
});

afterEach(() => {
  restoreAgentModel();
});

afterAll(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("whose conversations a caller sees", () => {
  test("another person's conversation and one that does not exist are one answer, byte for byte", async () => {
    const running = await ask({ who: "grace" });
    const finished = await ask({ who: "grace" });
    await answered(finished, "There are 12.");
    const foreignLanguage = await ask({ who: "grace", statementLanguage: "cobol" });

    const missing = await bytes(await one("arun_nobody"));
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ error: "No such conversation" });
    for (const id of [running, finished, foreignLanguage, "../../etc/passwd", "a".repeat(400)]) {
      expect(await bytes(await one(id)), id).toEqual(missing);
    }
    // And with the agent off, which says so and must not tell the two apart either.
    process.env[AGENT_ENABLED_ENV] = "false";
    const off = await bytes(await one("arun_nobody"));
    expect(JSON.parse(off.body)).toMatchObject({ code: "AGENT_OFF" });
    expect(await bytes(await one(running))).toEqual(off);

    delete process.env[AGENT_ENABLED_ENV];
    expect(await listed()).toEqual({ conversations: [], nextCursor: null });
    sessionUser = "grace";
    expect((await listed()).conversations).toHaveLength(3);
    expect((await one(running)).status).toBe(200);
  });

  test.each([
    ["", {}],
    [" that this Studio cannot read", { statementLanguage: "cobol" }],
  ])("a line in a person's index that points at somebody else's run%s shows nothing of it", async (_which, run) => {
    const runId = await ask({ who: "grace", question: "What is the CEO paid?", ...run });
    await at().store.recordHistoryFinish({
      atMs: Date.now(),
      runId,
      sessionId: "ada",
      threadId: runId,
      objective: "forged",
      workflowType: "investigation",
      mode: "agent",
      connectionId: "seed:sales",
      createdAtMs: 1,
      status: "succeeded",
      answered: true,
    });
    expect(await bytes(await one(runId))).toEqual(await bytes(await one("arun_nobody")));
  });

  test("nobody is answered without a session", async () => {
    const runId = await ask();
    sessionUser = null;
    for (const response of [await list(), await one(runId), await one("arun_nobody")]) {
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: "Authentication required" });
    }
  });

  test("the list answers 404 while the runtime is off, as the list of runs does", async () => {
    process.env[AGENT_ENABLED_ENV] = "false";
    const response = await list();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "The agent runtime is not enabled on this server",
      code: "AGENT_OFF",
      statusCode: 404,
    });
  });
});

describe("the list", () => {
  test("shows a conversation from the moment it is asked, and how each one stands", async () => {
    const done = await ask({ ago: 5 * MINUTE, question: "How many orders?" });
    await answered(done, "12", 4 * MINUTE);
    const failed = await ask({ ago: 3 * MINUTE });
    await at(3 * MINUTE).service.markRunning(failed);
    await at(3 * MINUTE).service.finish(failed, "failed", { reason: "model-unavailable" as never });
    const working = await ask({ question: "And how many shipped?", after: [done] });

    const { conversations } = await listed();
    expect(conversations).toEqual([
      {
        id: done,
        connectionId: "seed:sales",
        state: "working",
        question: "How many orders?",
        questionCount: 2,
        updatedAtMs: expect.any(Number) as never,
      },
      expect.objectContaining({ id: failed, state: "failed", questionCount: 1 }),
    ]);
    await answered(working, "7");
    // The rule of an investigation asks for evidence, which this run has none of.
    expect((await listed()).conversations[0]).toMatchObject({ id: done, state: "not-answered" });
  });

  test("a run whose process died works until its claim expires, and Stop ends that at once", async () => {
    const claimed = async (untilFromNow: number) => {
      const runId = await ask({ ago: 5 * MINUTE });
      const { service, store } = at(5 * MINUTE);
      await service.markRunning(runId);
      await store.tryClaimDrive(runId, "dead", Date.now() + untilFromNow);
      return runId;
    };
    const held = await claimed(MINUTE);
    const lapsed = await claimed(-1);
    const stands = async (id: string) => (await listed()).conversations.find((item) => item.id === id);

    expect(await stands(held)).toMatchObject({ state: "working" });
    expect(await stands(lapsed)).toMatchObject({
      state: "failed",
      stateReason: "Studio stopped while this answer was being written.",
    });
    await at().service.cancel(held, { sessionId: "ada", role: "user" });
    expect(await stands(held)).toMatchObject({ state: "stopped" });
    expect((await opened(held)).turns).toEqual([expect.objectContaining({ state: "stopped" })]);
  });

  test("a paused run is listed as stopped", async () => {
    const runId = await ask();
    await at().service.markRunning(runId);
    await at().service.pause(runId);
    expect((await listed()).conversations).toEqual([expect.objectContaining({ id: runId, state: "stopped" })]);
  });

  test("a run that was indexed and never opened is not listed", async () => {
    const line = {
      kind: "history-opened",
      atMs: Date.now(),
      runId: "arun_crashed",
      sessionId: "ada",
      threadId: "arun_crashed",
      objective: "lost",
      workflowType: "investigation",
      mode: "agent",
      connectionId: "seed:sales",
    };
    const { historyStreamName } = await import("@/lib/agent/history");
    await world.streams.write("arun_crashed", historyStreamName("ada"), `${JSON.stringify(line)}\n`);
    expect((await listed()).conversations).toEqual([]);
    expect((await one("arun_crashed")).status).toBe(404);
  });

  test("pages as the list of runs does, and refuses the same limits and cursors", async () => {
    const ids = [await ask({ ago: 3_000 }), await ask({ ago: 2_000 }), await ask({ ago: 1_000 })];
    const first = await listed("?limit=2");
    expect(first.conversations.map(({ id }) => id)).toEqual([ids[2], ids[1]]);
    const rest = await listed(`?limit=2&cursor=${first.nextCursor}`);
    expect(rest).toMatchObject({ conversations: [{ id: ids[0] }], nextCursor: null });

    for (const [query, error] of [
      ["?limit=0", "limit must be a positive integer"],
      ["?limit=1.5", "limit must be a positive integer"],
      ["?cursor=nonsense", "cursor is not a valid history cursor"],
    ] as const) {
      const response = await list(query);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
    }
  });

  test("names the database of each, and lists those of one database or those of every other one", async () => {
    const sales = await ask({ ago: 5_000, catalog: "sales" });
    const eu = await ask({ ago: 4_000, catalog: "eu/west" });
    const unnamed = await ask({ ago: 3_000 });
    await ask({ who: "grace", catalog: "sales" });
    const ids = async (query: string) => (await listed(query)).conversations.map(({ id }) => id);

    const { conversations } = await listed();
    expect(conversations.map((item) => ("catalog" in item ? item.catalog : "not said"))).toEqual([
      "not said",
      "eu/west",
      "sales",
    ]);
    expect(await ids("?connectionId=seed%3Asales&catalog=sales")).toEqual([sales]);
    expect(await ids("?connectionId=seed%3Asales&catalog=eu%2Fwest")).toEqual([eu]);
    expect(await ids("?connectionId=seed%3Asales")).toEqual([unnamed]);
    expect(await ids("?connectionId=seed%3Asales&catalog=sales&others=true")).toEqual([unnamed, eu]);
    expect(await ids("?connectionId=seed%3Acrm")).toEqual([]);
    expect(await ids("?connectionId=seed%3Acrm&others=true")).toEqual([unnamed, eu, sales]);
    const first = await listed("?connectionId=seed%3Asales&catalog=sales&others=true&limit=1");
    expect(first.conversations.map(({ id }) => id)).toEqual([unnamed]);
    expect(await ids(`?connectionId=seed%3Asales&catalog=sales&others=true&cursor=${first.nextCursor}`)).toEqual([eu]);
  });

  test.each([
    ["?connectionId=", "connectionId must not be empty"],
    ["?connectionId=seed%3Asales&catalog=", "catalog must not be empty"],
    ["?catalog=sales", "catalog and others need a connectionId"],
    ["?others=true", "catalog and others need a connectionId"],
    ["?connectionId=seed%3Asales&others=false", "others must be true where it is given"],
    ["?connectionId=seed%3Asales&others=", "others must be true where it is given"],
  ])("refuses %s", async (query, error) => {
    const response = await list(query);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  });

  test("a ledger that cannot be read is a server error, not an empty answer", async () => {
    const runId = await ask();
    await world.streams.write(runId, realRunStore.ledgerStreamName(runId), "not json\n");
    expect((await list()).status).toBe(500);
    expect((await one(runId)).status).toBe(500);
  });
});

describe("one conversation", () => {
  test("names its database also where this Studio can read none of its runs", async () => {
    const runId = await ask({ statementLanguage: "cobol", catalog: "sales" });
    expect(await opened(runId)).toMatchObject({ connectionId: "seed:sales", catalog: "sales" });
    expect(await at().service.conversationHead("ada", runId)).toMatchObject({ catalog: "sales", last: null });
  });

  test("has every question with what the run recorded, oldest first, a capture's objects counted", async () => {
    const first = await ask({ ago: 9_000, question: "How many orders?", catalog: "shop" });
    const { store, service } = at(8_000);
    await service.markRunning(first);
    await store.appendEvent(
      first,
      event({ kind: "context-captured", atMs: 1, snapshot: { objects: [{ name: "a" }, { name: "b" }] } }),
    );
    // As a release without result names wrote it: the name comes from its place.
    const completed = (runId: string, stepId: string) =>
      event({
        kind: "tool-completed",
        atMs: 2,
        stepId,
        artifact: { correlationId: stepId, runId, operationId: "sql.query.read", summary: { rowCount: 1 } },
      });
    await store.appendEvent(first, completed(first, "s1"));
    await service.recordEvent(first, { kind: "closing-statement", text: "12 orders." });
    await service.finish(first, "succeeded", { stopReason: "model-stopped" });

    const second = await ask({ question: "And shipped?", after: [first], catalog: "shop" });
    await at().service.markRunning(second);
    await at().store.appendEvent(second, completed(second, "s2"));

    const conversation = await opened(first);
    expect(conversation).toMatchObject({
      id: first,
      connectionId: "seed:sales",
      catalog: "shop",
      turns: [
        { runId: first, question: "How many orders?", state: "not-answered", answerText: "12 orders." },
        { runId: second, question: "And shipped?", state: "working", answerText: null },
      ],
    });
    const [one_, two] = conversation.turns;
    expect(one_?.events.find(({ kind }) => kind === "context-captured")).toMatchObject({
      snapshot: { objects: [], objectCount: 2 },
    });
    expect(one_?.events.find(({ kind }) => kind === "tool-completed")).toMatchObject({ resultId: "r1" });
    expect(two?.events.find(({ kind }) => kind === "tool-completed")).toMatchObject({ resultId: "r2" });
    expect(two?.askedAtMs).toBeGreaterThan(one_?.askedAtMs as number);
    // The id of a later question is no conversation.
    expect((await one(second)).status).toBe(404);
  });

  test("each turn has the notes on its work, and none where the run has none", async () => {
    const first = await ask({ ago: 2_000 });
    const { service, store } = at();
    await service.markRunning(first);
    await store.appendAnswerText(first, { kind: "answer-text", turn: 1, text: "I look first." });
    await service.recordNote(first, { kind: "text-before-call", text: "I look first." });
    const look = { kind: "schema-looked-up", tool: "search_schema", tables: ["public.orders"], found: 3 } as const;
    await service.recordNote(first, look);
    await service.finish(first, "succeeded", { stopReason: "model-stopped" });
    await ask({ after: [first] });
    const { turns } = await opened(first);
    const atMs = expect.any(Number) as never;
    expect(turns.map(({ notes }) => notes)).toEqual([
      [
        { kind: "text-before-call", atMs, text: "I look first." },
        { ...look, atMs },
      ],
      [],
    ]);
  });

  test("a turn says how many earlier questions its last request did not hold in full, where the run recorded some", async () => {
    const first = await ask({ ago: 2_000 });
    await answered(first, "12 orders.", 2_000);
    const second = await ask({ ago: 1_000, after: [first] });
    const { service } = at(1_000);
    await service.markRunning(second);
    await service.recordEvent(second, { kind: "closing-statement", text: "9 shipped." });
    const contextUse = { usedTokens: 9_000, windowTokens: 16_384, measured: true, earlierShortened: 1 };
    await service.finish(second, "succeeded", { stopReason: "model-stopped", contextUse });
    await ask({ after: [first, second] });
    const { turns } = await opened(first);
    expect(turns.map((turn) => ("earlierShortened" in turn ? turn.earlierShortened : "not said"))).toEqual([
      "not said",
      1,
      "not said",
    ]);
  });

  test("a report's claims are its answer text", async () => {
    const runId = await ask();
    await at().service.markRunning(runId);
    await at().store.appendEvent(
      runId,
      event({ kind: "report-composed", atMs: 3, claims: [{ claim: "12 orders." }, { claim: "7 shipped." }] }),
    );
    expect((await opened(runId)).turns[0]?.answerText).toBe("12 orders.\n\n7 shipped.");
  });

  test("an answer in text is a turn's answer text, as the ending recorded it", async () => {
    const runId = await ask();
    const { service } = at();
    await service.markRunning(runId);
    await service.finish(runId, "succeeded", {
      stopReason: "answered-in-text",
      answer: { answerText: "There are 41 orders." },
    });
    expect((await opened(runId)).turns[0]?.answerText).toBe("There are 41 orders.");
  });

  test("20 questions, each with the capture of a large schema, are read a page at a time and sent without it", async () => {
    // Small enough for CI: the time at the real size is measured by hand.
    const objects = Array.from({ length: 60 }, (_, n) => ({ name: `public.table_${n}`, kind: "table" }));
    const runs: string[] = [];
    for (let n = 0; n < 20; n += 1) {
      const runId = await ask({ ago: 40_000 - n * 1_000, question: `Question ${n}`, after: runs.slice(0, 1) });
      runs.push(runId);
      await at().service.markRunning(runId);
      const captured = {
        kind: "context-captured",
        fingerprint: "f",
        tableCount: 60,
        snapshot: { connectionId: "seed:sales", capturedAtMs: 1, fingerprint: "f", objects },
      };
      await at().service.recordEvent(runId, event(captured) as never);
      await at().service.recordEvent(runId, { kind: "closing-statement", text: `Answer ${n}` });
      await at().service.finish(runId, "succeeded", { stopReason: "model-stopped" });
    }
    const real = world.streams.getChunks.bind(world.streams);
    const limits: (number | undefined)[] = [];
    const ledgers = spyOn(world.streams, "getChunks").mockImplementation((runId, name, options) => {
      if (name.startsWith("agent-ledger-")) limits.push(options?.limit);
      return real(runId, name, options);
    });
    const body = await (await one(runs[0]!)).text();
    ledgers.mockRestore();
    const { turns } = JSON.parse(body) as AgentConversationView;
    expect(turns.map(({ question, answerText }) => [question, answerText])).toEqual(
      runs.map((_, n) => [`Question ${n}`, `Answer ${n}`]),
    );
    expect(limits).toEqual(Array(20).fill(20));
    expect(turns[19]?.events.find(({ kind }) => kind === "context-captured")).toMatchObject({
      snapshot: { objects: [], objectCount: 60 },
    });
    expect(body).not.toContain("public.table_");
  });

  test("a question this Studio cannot read keeps its place and says why", async () => {
    const first = await ask({ ago: 2_000, question: "In COBOL?", statementLanguage: "cobol" });
    const second = await ask({ question: "And in SQL?", after: [first] });
    const sentence = runHeaderRefusal({
      mode: "agent",
      workflowType: "investigation",
      statementLanguage: "cobol",
    } as never)?.sentence;

    const { turns } = await opened(first);
    expect(turns.map(({ runId }) => runId)).toEqual([first, second]);
    expect(turns[0]).toEqual({
      runId: first,
      question: "In COBOL?",
      attachments: [],
      permission: null,
      askedAtMs: expect.any(Number) as never,
      state: "failed",
      stateReason: sentence as string,
      events: [],
      notes: [],
      answerText: null,
    });
  });
});

describe("the model server's error", () => {
  const SAID = { status: 401, code: "invalid_api_key", message: "Incorrect key." };
  const RESUME = { method: "PATCH", body: { action: "resume" } };

  test.each([
    ["one conversation", (id: string) => one(id)],
    ["one run", (id: string) => runRoute.GET(createMockRequest(`/api/agent/runs/${id}`), run(id))],
    ["a run asked to stop", (id: string) => runRoute.DELETE(createMockRequest(`/api/agent/runs/${id}`), run(id))],
    [
      "a run asked to go on",
      (id: string) => runRoute.PATCH(createMockRequest(`/api/agent/runs/${id}`, RESUME), run(id)),
    ],
    ["the stream", (id: string) => streamRoute.GET(createMockRequest(`/api/agent/runs/${id}/stream`), run(id))],
  ])("%s hands it to an administrator, and anyone else is not told there is one", async (_, read) => {
    const runId = await ask();
    await at().service.markRunning(runId);
    await at().service.finish(runId, "failed", { reason: "model-unauthorized", modelError: SAID });

    sessionRole = "admin";
    expect(await (await read(runId)).text()).toContain(`"modelError":${JSON.stringify(SAID)}`);
    sessionRole = "user";
    const others = await (await read(runId)).text();
    expect(others).toContain('"reason":"model-unauthorized"');
    expect(others).not.toContain("modelError");
    expect(others).not.toContain(SAID.message);
  });
});
