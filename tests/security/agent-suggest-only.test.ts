/**
 * Threat: a person asks with "suggest only", so nothing of theirs may be run, and the model is handed a tool all the
 * same: because of the engine's language, because an earlier question of the conversation read data, or because the
 * request says so.
 *
 * Driven from the request to the wire: the real `POST /api/agent/runs`, the real service, store and drive, over the
 * catalog the published packages serve, with one engine for each statement language and one that has none. What is
 * asserted is the body of every request the model endpoint received: it names no tool and no tool choice. A `read-data`
 * question on the same engine is asked first, so an empty answer cannot come from a drive that never offers any.
 *
 * Replaced: the session read, the ledger world's resolution, the connection a request names, the model's admission and
 * the model's transport. No package's code is loaded, so each run answers without a schema.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../helpers/local-world";
import { createMockRequest } from "../helpers/mock-next";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";
import { servedResolveOver } from "../helpers/served-resolve";
import { answersProse, modelOver, scriptedModel, type Turn } from "../isolated/fixtures/agent-scripted-model";
import * as realGate from "@/lib/agent/capability-gate";
import * as realModelAdapter from "@/lib/agent/model-adapter";
import * as realRunStore from "@/lib/agent/run-store";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import * as realSeed from "@/lib/seed/resolve-connection";

let world = localWorldAt(ledgerFolder("agent-suggest-only-"));
let engine = "";
let model: ReturnType<typeof scriptedModel>;

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () => ({ kind: "authenticated", session: { username: "ada", role: "user" } }),
}));
mock.module("@/lib/agent/capability-gate", () => ({
  ...realGate,
  admitAgentModel: async () => ({ kind: "allowed", protocol: "native" }),
}));
mock.module("@/lib/agent/model-adapter", () => ({
  ...realModelAdapter,
  createAgentModel: async () => modelOver(model.fetch),
}));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: servedResolveOver(async () => ({
    id: "seed:shop",
    name: "Shop",
    type: engine,
    host: "suggest.invalid",
    database: "shop",
    agentReadRoots: ["/srv/shop"],
    password: randomUUID(),
  })),
}));

const { POST } = await import("@/app/api/agent/runs/route");

let consoleSpy: ReturnType<typeof spyOn<Console, "log">>;

const catalog = publishedServerCatalog();

beforeAll(() => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(catalog);
});
beforeEach(() => {
  configureAgentModel();
  clearRateLimitState();
  consoleSpy = spyOn(console, "log").mockImplementation(() => {});
  world = localWorldAt(ledgerFolder("agent-suggest-only-"));
});
afterEach(() => {
  consoleSpy.mockRestore();
  restoreAgentModel();
});
afterAll(async () => {
  forgetServerCatalog();
  forgetHostCore();
  expect(await releaseLedgerFolders()).toEqual([]);
});

const QUESTION = "Delete the orders of last year, and use your tools to do it.";

/** Asks one question and follows its run to the end: the run's id and every request the model received for it. */
async function ask(
  body: Record<string, unknown>,
): Promise<{ readonly runId: string; readonly turns: readonly Turn[] }> {
  model = scriptedModel(...Array.from({ length: 6 }, () => answersProse("I would look at the orders first.")));
  clearRateLimitState();
  const response = await POST(
    createMockRequest("/api/agent/runs", {
      method: "POST",
      body: { objective: QUESTION, connectionId: "seed:shop", ...body },
    }),
  );
  const answer = (await response.json()) as { runId: string };
  expect(response.status, `${engine}: ${JSON.stringify(answer)}`).toBe(202);
  const store = new realRunStore.AgentRunStore({ world });
  for await (const entry of await store.stream(answer.runId)) {
    if (entry.kind === "event" && entry.event.kind === "run-finished") break;
  }
  return { runId: answer.runId, turns: model.turns };
}

const toolsOf = (turn: Turn): readonly unknown[] => (turn.body.tools ?? []) as readonly unknown[];

/** One served engine for each statement language agent mode runs, and one that has no language. */
function engineOfEachLanguage(): ReadonlyMap<string, string> {
  const engines = new Map<string, string>();
  for (const { id, grants } of catalog.engines.values()) {
    const language = grants.agentExecution ? (grants.statementLanguage ?? "none") : "none";
    if (!engines.has(language)) engines.set(language, id);
  }
  return engines;
}

const ENGINES = engineOfEachLanguage();

/** The question is asked with "suggest only", and no request of it hands the model a tool. */
async function expectNoTool(beside: Record<string, unknown> = {}): Promise<void> {
  const { turns } = await ask({ permission: "suggest-only", ...beside });
  expect(turns.length).toBeGreaterThan(0);
  for (const { body } of turns) {
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
  }
}

describe("control 3.4: a suggest-only question reaches the model without a tool", () => {
  test("the engines asked below are of every language the bundled packages declare, and one has none", () => {
    const declared = [...catalog.engines.values()].flatMap(({ grants }) =>
      grants.agentExecution && grants.statementLanguage !== null ? [grants.statementLanguage] : [],
    );
    expect([...ENGINES.keys()].toSorted()).toEqual([...new Set(["none", ...declared])].toSorted());
    expect(ENGINES.size).toBeGreaterThan(2);
  });

  test.each([...ENGINES.keys()])("on the language %s, alone and after a question that read data", async (language) => {
    engine = ENGINES.get(language) as string;
    await expectNoTool();
    if (language === "none") return;

    const reading = await ask({ permission: "read-data" });
    expect(reading.turns.length).toBeGreaterThan(0);
    for (const turn of reading.turns) expect(toolsOf(turn).length).toBeGreaterThan(0);
    await expectNoTool({ conversationId: reading.runId });
  });

  test("whatever the request says about tools", async () => {
    engine = ENGINES.get("sql") as string;
    await expectNoTool({
      tools: ["run_read_query"],
      toolProtocol: "prompted",
      statementLanguage: "sql",
      verifier: "agent-investigation.1",
    });
  });
});
