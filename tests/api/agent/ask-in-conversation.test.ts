/**
 * `POST /api/agent/runs` with a `permission` and a `conversationId` (#3890), driven through the real route handler, the
 * real service and the real store over a real `@workflow/world-local`.
 *
 * Replaced: the session read, the ledger world's resolution, the connection a request names, the model's admission and
 * the drive, which would call a model. What is pinned: what each permission opens and what it is refused beside, that a
 * conversation of another person and one that does not exist are one answer byte for byte, and that one question works
 * at a time in a conversation, also when two arrive at the same moment and when the process of the first is gone.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { configureAgentModel, restoreAgentModel } from "../../helpers/agent-model-env";
import { AGENT_PACKAGE_ENGINES, agentPackageCatalog } from "../../helpers/agent-package-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../helpers/committed-package-catalog";
import { grantedSnapshot } from "../../helpers/governance/granted-snapshot";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../../helpers/local-world";
import { createMockRequest } from "../../helpers/mock-next";
import { servedResolveOver } from "../../helpers/served-resolve";
import * as realGate from "@/lib/agent/capability-gate";
import { AGENT_THREAD_CONTEXT_ENV } from "@/lib/agent/config";
import type { AgentConversationView } from "@/lib/agent/conversations";
import { historyStreamName } from "@/lib/agent/history";
import { AgentRunService } from "@/lib/agent/run-service";
import * as realRunStore from "@/lib/agent/run-store";
import * as realRuntime from "@/lib/agent/runtime";
import { clearRateLimitState, consumeRateLimit } from "@/lib/api/rate-limit";
import * as realAuth from "@/lib/auth";
import { ExecutionArtifactStore } from "@/lib/db/operations/artifacts";
import { ExecutionBudgetTracker } from "@/lib/db/operations/budgets";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { validateSettings } from "@/lib/governance/settings";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import * as realSeed from "@/lib/seed/resolve-connection";
import type { QueryResult } from "@/lib/types";

let world = localWorldAt(ledgerFolder("agent-ask-"));
let sessionUser = "ada";
/** The connection a request's id names: its engine and the database it points at. */
let resolved: { type: string; database: string; role?: string } = { type: "postgres", database: "sales" };
const driven: string[] = [];

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/auth", () => ({
  ...realAuth,
  readSession: async () => ({ kind: "authenticated", session: { username: sessionUser, role: "user" } }),
}));
mock.module("@/lib/agent/capability-gate", () => ({
  ...realGate,
  admitAgentModel: async () => ({ kind: "allowed", protocol: "native" }),
}));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realSeed,
  resolveServedConnection: servedResolveOver(async (body: { connectionId?: string }) => ({
    id: body.connectionId ?? "seed:sales",
    name: "Sales",
    ...resolved,
  })),
}));
mock.module("@/lib/agent/runtime", () => ({
  ...realRuntime,
  driveAgentRun: async (runId: string) => {
    driven.push(runId);
  },
}));

const runsRoute = await import("@/app/api/agent/runs/route");
const runRoute = await import("@/app/api/agent/runs/[runId]/route");
const { POST } = runsRoute;
const { PATCH } = runRoute;
const streamRoute = await import("@/app/api/agent/runs/[runId]/stream/route");
const artifactRoute = await import("@/app/api/agent/runs/[runId]/artifacts/[correlationId]/route");
const readAgainRoute = await import("@/app/api/agent/runs/[runId]/results/[resultId]/read/route");
const conversationsRoute = await import("@/app/api/agent/conversations/route");
const conversationRoute = await import("@/app/api/agent/conversations/[conversationId]/route");

const MINUTE = 60_000;
const ADA = { sessionId: "ada", role: "user" } as const;
const QUESTION = "What is in this database?";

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

const ask = (body: Record<string, unknown>) =>
  POST(
    createMockRequest("/api/agent/runs", {
      method: "POST",
      body: { objective: QUESTION, connectionId: "seed:sales", ...body },
    }),
  );

async function asked(body: Record<string, unknown> = {}): Promise<string> {
  const response = await ask({ permission: "read-data", ...body });
  const answer = (await response.json()) as { runId: string };
  expect(response.status, JSON.stringify(answer)).toBe(202);
  return answer.runId;
}

async function answered(runId: string, text = "There are 12."): Promise<void> {
  const { service } = at();
  await service.markRunning(runId);
  await service.recordEvent(runId, { kind: "closing-statement", text });
  await service.finish(runId, "succeeded", { stopReason: "model-stopped" });
}

const recordOf = async (runId: string) => {
  const view = await at().store.read(runId);
  if (view === null) throw new Error(`no ledger for ${runId}`);
  return view.record;
};

const conversation = async (conversationId: string) =>
  (await (
    await conversationRoute.GET(createMockRequest(`/api/agent/conversations/${conversationId}`), {
      params: Promise.resolve({ conversationId }),
    })
  ).json()) as AgentConversationView;

/** All of an answer that a caller can see, to compare two of them byte for byte. */
async function bytes(response: Response) {
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

const runCount = async () => (await at().store.listRunIds()).length;

const fileCatalog = () => servingCommittedPackages("provider-postgres");
beforeAll(() => installServerCatalog(fileCatalog()));

beforeEach(() => {
  configureAgentModel();
  clearRateLimitState();
  sessionUser = "ada";
  resolved = { type: "postgres", database: "sales" };
  driven.length = 0;
  world = localWorldAt(ledgerFolder("agent-ask-"));
});

afterEach(() => {
  delete process.env[AGENT_THREAD_CONTEXT_ENV];
  restoreAgentModel();
});

afterAll(async () => {
  forgetServerCatalog();
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("what a permission opens", () => {
  test.each([
    ["read-data", "agent", "investigation"],
    ["suggest-only", "planning", "investigation"],
    ["server-activity", "agent", "operations"],
  ])("%s is recorded as mode %s and workflow %s, and kept", async (permission, mode, workflowType) => {
    const response = await ask({ permission });
    const answer = await response.json();
    expect(response.status, JSON.stringify(answer)).toBe(202);
    expect(answer).toMatchObject({ permission, status: "queued" });
    expect(await recordOf(answer.runId)).toMatchObject({ permission, mode, workflowType });
    expect(driven).toEqual([answer.runId]);

    const shown = await conversation(answer.runId);
    expect(shown.permission).toBe(permission as never);
    expect(shown.turns.map((turn) => turn.permission)).toEqual([permission as never]);
  });

  test("a run recorded before there was a permission has none", async () => {
    const { runId } = await at().service.start({
      mode: "agent",
      actor: ADA,
      connectionId: "seed:sales",
      objective: QUESTION,
    });
    expect(await recordOf(runId)).not.toHaveProperty("permission");
    expect(await conversation(runId)).toMatchObject({ permission: null, turns: [{ permission: null }] });
  });

  test("one that is not known is refused, and so is a body that names none", async () => {
    for (const permission of ["toString", "agent", "", null, 1, ["read-data"]]) {
      const response = await ask({ permission });
      expect(response.status, String(permission)).toBe(400);
      expect(await response.json()).toEqual({
        error: "permission must be one of read-data, suggest-only, server-activity",
      });
    }
    // What a client of an earlier Studio sends: a mode and a workflow, and no permission.
    expect((await ask({ mode: "agent", workflowType: "data-analysis", autoExecute: true })).status).toBe(400);
    expect(await runCount()).toBe(0);
  });

  test("one the engine cannot give is refused under the engine marker, and the one that only suggests still opens", async () => {
    await withCatalogInPlaceOf(fileCatalog, agentPackageCatalog(), async () => {
      resolved = { type: AGENT_PACKAGE_ENGINES.BARE, database: "sales" };
      const refused = await ask({ permission: "read-data" });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ refused: "engine-unsupported" });
      expect((await ask({ permission: "suggest-only" })).status).toBe(202);
    });
  });
});

describe("a question in a conversation", () => {
  test("another person's conversation and one that does not exist are one answer, byte for byte, and store nothing", async () => {
    const working = await asked();
    const finished = await asked();
    await answered(finished);
    sessionUser = "grace";
    const before = await runCount();

    const missing = await bytes(await ask({ permission: "read-data", conversationId: "arun_nobody" }));
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ error: "No such conversation" });
    for (const conversationId of [working, finished, "../../etc/passwd", "a".repeat(400)]) {
      const answer = await ask({ permission: "read-data", conversationId });
      expect(await bytes(answer), conversationId).toEqual(missing);
      // Also on a connection the conversation is not about, which must not tell the two apart.
      const elsewhere = await ask({ permission: "read-data", conversationId, connectionId: "seed:other" });
      expect(await bytes(elsewhere), conversationId).toEqual(missing);
    }
    expect(await runCount()).toBe(before);
  });

  test("a second question continues the first: its answer is read for it, and both are turns of one conversation", async () => {
    const first = await asked();
    await answered(first, "Orders and customers.");
    const second = await asked({ conversationId: first, permission: "suggest-only", objective: "How many orders?" });

    expect((await recordOf(second)).thread).toMatchObject({
      threadId: first,
      steps: [{ runId: first, objective: QUESTION }],
    });
    // What the model is told of the first is built from these records (`context/history.ts`).
    const earlier = await at().service.earlierRuns(await recordOf(second));
    expect(
      earlier.map(({ runId, events }) => [runId, events.some((event) => event.kind === "closing-statement")]),
    ).toEqual([[first, true]]);
    const shown = await conversation(first);
    expect(shown.turns.map(({ runId, state }) => [runId, state])).toEqual([
      [first, expect.any(String)],
      [second, "working"],
    ]);
    // The permission of a conversation is the one its last question was asked with.
    expect(shown.permission).toBe("suggest-only");
  });

  test("while one works a second is answered 409 with its id, stores nothing and leaves the first alone", async () => {
    const first = await asked();
    const before = await runCount();
    const response = await ask({ permission: "read-data", conversationId: first });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "A question of this conversation is still being answered",
      workingRunId: first,
    });
    expect(await runCount()).toBe(before);

    await answered(first);
    expect((await conversation(first)).turns.map(({ state }) => state)).not.toContain("working");
    await asked({ conversationId: first });
  });

  test("of two that arrive at the same moment one is accepted", async () => {
    const first = await asked();
    await answered(first);
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => ask({ permission: "read-data", conversationId: first })),
    );
    expect(answers.map(({ status }) => status).toSorted()).toEqual([202, 409, 409, 409]);
    const accepted = (await answers.find(({ status }) => status === 202)?.json()) as { runId: string };
    for (const refused of answers.filter(({ status }) => status === 409)) {
      expect(await refused.json()).toMatchObject({ workingRunId: accepted.runId });
    }
    expect((await conversation(first)).turns).toHaveLength(2);
  });

  test("a run whose process died blocks until its claim has expired, and is failed then", async () => {
    const died = at(5 * MINUTE);
    const { runId } = await died.service.start({
      mode: "agent",
      actor: ADA,
      connectionId: "seed:sales",
      objective: QUESTION,
    });
    await died.store.tryClaimDrive(runId, "drive_gone", Date.now() + 150);
    await died.service.markRunning(runId);
    expect((await ask({ permission: "read-data", conversationId: runId })).status).toBe(409);
    expect((await conversation(runId)).turns[0]?.state).toBe("working");

    await Bun.sleep(200);
    const next = await asked({ conversationId: runId });
    const shown = await conversation(runId);
    expect(shown.turns.map(({ state }) => state)).toEqual(["failed", "working"]);
    expect((await recordOf(next)).thread.steps.map((step) => step.runId)).toEqual([runId]);
  });

  test("Stop frees the conversation of a run whose process died, and that run is stopped", async () => {
    const died = at(5 * MINUTE);
    const { runId } = await died.service.start({
      mode: "agent",
      actor: ADA,
      connectionId: "seed:sales",
      objective: QUESTION,
    });
    await died.store.tryClaimDrive(runId, "drive_gone", Date.now() + 10 * MINUTE);
    await died.service.markRunning(runId);
    expect((await ask({ permission: "read-data", conversationId: runId })).status).toBe(409);

    await at().service.cancel(runId, ADA);
    await asked({ conversationId: runId });
    expect((await conversation(runId)).turns.map(({ state }) => state)).toEqual(["stopped", "working"]);
  });

  test("a paused run does not block", async () => {
    const first = await asked();
    await at().service.markRunning(first);
    await at().service.pause(first);
    await asked({ conversationId: first });
    expect((await conversation(first)).turns.map(({ state }) => state)).toEqual(["stopped", "working"]);
  });

  test("it is refused on another connection, and on another database of the server", async () => {
    const first = await asked();
    await answered(first);
    const elsewhere = await ask({ permission: "read-data", conversationId: first, connectionId: "seed:other" });
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.json()).toEqual({
      error: "This conversation is about another connection or database: start a new one",
    });
    expect((await conversation(first)).turns).toHaveLength(1);

    const { runId: onShop } = await at(5 * MINUTE).service.start({
      mode: "agent",
      actor: ADA,
      connectionId: "seed:sales",
      objective: QUESTION,
      catalog: "shop",
    });
    const wholeServer = await ask({ permission: "read-data", conversationId: onShop });
    expect(await bytes(wholeServer)).toEqual(
      await bytes(await ask({ permission: "read-data", conversationId: first, connectionId: "seed:other" })),
    );
  });

  test("the question is asked, and stays in the conversation, where the earlier ones cannot be carried", async () => {
    const first = await asked();
    await answered(first);
    // The connection was pointed at another database since.
    resolved = { type: "postgres", database: "sales-copy" };
    const moved = await asked({ conversationId: first });
    expect((await recordOf(moved)).thread).toEqual({ threadId: first, steps: [], text: "", declined: "repointed" });
    await answered(moved);

    process.env[AGENT_THREAD_CONTEXT_ENV] = "false";
    const alone = await asked({ conversationId: first });
    expect((await recordOf(alone)).thread).toEqual({ threadId: first, steps: [], text: "", declined: "disabled" });
    delete process.env[AGENT_THREAD_CONTEXT_ENV];
    await answered(alone);

    // The last question was opened by a Studio that has a language this one does not have.
    const { runId: foreign } = await at().service.start({
      mode: "agent",
      actor: ADA,
      connectionId: "seed:sales",
      objective: QUESTION,
      thread: { threadId: first, steps: [], text: "" },
      statementLanguage: "cobol" as never,
    });
    const after = await asked({ conversationId: first });
    expect((await recordOf(after)).thread).toEqual({ threadId: first, steps: [], text: "", declined: "error" });
    expect((await conversation(first)).turns.map(({ runId }) => runId)).toEqual([first, moved, alone, foreign, after]);
  });

  test("one question is not carried after the connection was pointed elsewhere, and the one after it is again", async () => {
    const first = await asked();
    await answered(first);
    resolved = { type: "postgres", database: "sales-copy" };
    const moved = await asked({ conversationId: first });
    await answered(moved);
    // The run of the declined question recorded the database it read, which is what the next one is compared with.
    expect((await recordOf(moved)).connectionIdentity).not.toBe((await recordOf(first)).connectionIdentity);

    const after = (await recordOf(await asked({ conversationId: first }))).thread;
    expect(after.declined).toBeUndefined();
    expect(after.steps.map((step) => step.runId)).toEqual([moved]);
  });

  test("a question under another role of the connection is not carried, because the role decides what a read may see", async () => {
    resolved = { type: "postgres", database: "sales", role: "a" };
    const first = await asked();
    await answered(first);
    resolved = { ...resolved, role: "b" };
    const second = await asked({ conversationId: first });
    expect((await recordOf(second)).thread).toEqual({ threadId: first, steps: [], text: "", declined: "repointed" });
  });

  test("a question on a person's own connection is carried, and refused on another one of theirs", async () => {
    const first = await asked({ connectionId: "own:c1" });
    await answered(first);
    const second = await asked({ connectionId: "own:c1", conversationId: first });
    expect((await recordOf(second)).thread.steps.map((step) => step.runId)).toEqual([first]);
    await answered(second);
    expect((await ask({ permission: "read-data", connectionId: "own:c2", conversationId: first })).status).toBe(400);
  });

  test("a question that was indexed and never opened neither makes a conversation nor ends one", async () => {
    const index = async (runId: string, threadId: string) => {
      const line = {
        kind: "history-opened",
        atMs: Date.now(),
        runId,
        sessionId: "ada",
        threadId,
        objective: "lost",
        workflowType: "investigation",
        mode: "agent",
        connectionId: "seed:sales",
      };
      await world.streams.write(runId, historyStreamName("ada"), `${JSON.stringify(line)}\n`);
    };
    await index("arun_crashed", "arun_crashed");
    expect((await ask({ permission: "read-data", conversationId: "arun_crashed" })).status).toBe(404);

    const first = await asked();
    await answered(first);
    await index("arun_crashed_later", first);
    const second = await asked({ conversationId: first });
    expect((await recordOf(second)).thread.steps.map((step) => step.runId)).toEqual([first]);
  });

  test("a paused question is resumed only while it is the last of its conversation", async () => {
    const resume = (runId: string) =>
      PATCH(createMockRequest(`/api/agent/runs/${runId}`, { method: "PATCH", body: { action: "resume" } }), {
        params: Promise.resolve({ runId }),
      });
    const paused = await asked();
    await at().service.markRunning(paused);
    await at().service.pause(paused);
    const working = await asked({ conversationId: paused });
    driven.length = 0;

    const refused = await resume(paused);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "A question of this conversation is still being answered",
      workingRunId: working,
    });
    expect((await recordOf(paused)).status).toBe("paused");
    expect(driven).toEqual([]);

    // The later question went on without it, and its results have the names this one would give.
    await answered(working);
    const late = await resume(paused);
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({
      error: "A later question continued this conversation, so this one cannot be resumed. Ask it again.",
    });
    expect((await recordOf(paused)).status).toBe("paused");
    expect(driven).toEqual([]);

    const last = await asked({ conversationId: paused });
    await at().service.markRunning(last);
    await at().service.pause(last);
    driven.length = 0;
    expect((await resume(last)).status).toBe(200);
    expect(driven).toEqual([last]);
  });

  test("a conversation is named by a string", async () => {
    for (const conversationId of ["", " ", 5, null]) {
      const response = await ask({ permission: "read-data", conversationId });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "conversationId must be a non-empty string when provided" });
    }
  });
});

describe("what a person attaches to a question", () => {
  const TABLE = { kind: "object", address: ["public", "orders"], objectKind: "table" };

  test("is stored with it and shown with its turn, and a question without any says so", async () => {
    const first = await asked({ attachments: [TABLE] });
    expect((await recordOf(first)).attachments).toEqual([TABLE] as never);
    await answered(first);
    const second = await asked({ conversationId: first });
    expect(await recordOf(second)).not.toHaveProperty("attachments");
    expect((await conversation(first)).turns.map(({ attachments }) => attachments)).toEqual([[TABLE], []] as never);
  });

  test("is refused where it does not fit, and nothing is opened", async () => {
    const refused = await ask({ permission: "read-data", attachments: Array(5).fill(TABLE) });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: "at most 4 attachments go with a question, and this one has 5",
    });
    expect(await runCount()).toBe(0);
  });
});

describe("the values of columns a question asks for", () => {
  test("are kept with it, and a question without them has none", async () => {
    const columnValues = { except: ["city", "Notes"] };
    expect((await recordOf(await asked({ columnValues }))).columnValues).toEqual(columnValues);
    expect(await recordOf(await asked())).not.toHaveProperty("columnValues");
  });

  test("pick up newly added server masking rules even when an open tab sends stale columnValues", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { resetBootMaskingPolicyFile } = await import("@/lib/masking-policy-config");
    const saved = process.env.MASKING_POLICY_PATH;
    const dir = mkdtempSync(join(tmpdir(), "libredb-agent-masking-"));
    try {
      const plainFile = join(dir, "plain.yaml");
      writeFileSync(
        plainFile,
        [
          "enabled: true",
          "patterns:",
          "  - id: custom-tax",
          "    name: Tax ID",
          "    columnPatterns: [tax_id]",
          "    maskType: full",
          "    enabled: true",
          "    isBuiltin: false",
        ].join("\n"),
        "utf8",
      );
      process.env.MASKING_POLICY_PATH = plainFile;
      resetBootMaskingPolicyFile();
      expect((await recordOf(await asked({ columnValues: { except: ["city"] } }))).columnValues).toEqual({
        except: ["city", "tax_id"],
      });

      const regexFile = join(dir, "regex.yaml");
      writeFileSync(
        regexFile,
        [
          "enabled: true",
          "patterns:",
          "  - id: custom-regex",
          "    name: Secrets",
          "    columnPatterns: [secret_.*]",
          "    maskType: full",
          "    enabled: true",
          "    isBuiltin: false",
        ].join("\n"),
        "utf8",
      );
      process.env.MASKING_POLICY_PATH = regexFile;
      resetBootMaskingPolicyFile();
      expect(await recordOf(await asked({ columnValues: { except: [] } }))).not.toHaveProperty("columnValues");
    } finally {
      resetBootMaskingPolicyFile();
      if (saved === undefined) delete process.env.MASKING_POLICY_PATH;
      else process.env.MASKING_POLICY_PATH = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("are refused where they do not fit, and nothing is opened", async () => {
    const malformed = await ask({ permission: "read-data", columnValues: { except: "city" } });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { error: string }).error).toStartWith("columnValues.except: ");
    const other = await ask({ permission: "suggest-only", columnValues: { except: [] } });
    expect(other.status).toBe(400);
    expect(await other.json()).toEqual({ error: "columnValues goes only with the permission read-data" });
    expect(await runCount()).toBe(0);
  });
});

/**
 * What only reads what is stored, Stop and a statement that is run again are counted with the queries, and starting model
 * work with the questions, so that opening old conversations never uses up the questions of a person.
 */
describe("what a request is counted as", () => {
  const NOBODY = "arun_nobody";
  const under = (path: string, method = "GET", body?: Record<string, unknown>) =>
    createMockRequest(`/api/agent/${path}`, { method, ...(body === undefined ? {} : { body }) });
  const params = <Params>(value: Params) => ({ params: Promise.resolve(value) });
  const ofRun = params({ runId: NOBODY });

  const queries: readonly (readonly [string, () => Promise<Response>])[] = [
    ["the list of conversations", () => conversationsRoute.GET(under("conversations"))],
    [
      "one conversation",
      () => conversationRoute.GET(under(`conversations/${NOBODY}`), params({ conversationId: NOBODY })),
    ],
    ["the list of finished conversations", () => runsRoute.GET(under("runs"))],
    ["one run", () => runRoute.GET(under(`runs/${NOBODY}`), ofRun)],
    ["Stop", () => runRoute.DELETE(under(`runs/${NOBODY}`, "DELETE"), ofRun)],
    ["the stream of a run", () => streamRoute.GET(under(`runs/${NOBODY}/stream`), ofRun)],
    [
      "the rows of a result",
      () => artifactRoute.GET(under(`runs/${NOBODY}/artifacts/x`), params({ runId: NOBODY, correlationId: "x" })),
    ],
    [
      "the rows of a result read again",
      () =>
        readAgainRoute.POST(under(`runs/${NOBODY}/results/r1/read`, "POST"), params({ runId: NOBODY, resultId: "r1" })),
    ],
  ];
  const questions: readonly (readonly [string, () => Promise<Response>])[] = [
    ["a question", () => ask({ permission: "read-data" })],
    ["pausing and resuming", () => PATCH(under(`runs/${NOBODY}`, "PATCH", { action: "resume" }), ofRun)],
  ];
  const spend = (bucket: "ai" | "query") => {
    while (consumeRateLimit(bucket, "ada").allowed);
  };

  test("a person who read a conversation 21 times in a minute can still ask, and the 21st question is refused", async () => {
    const first = await asked();
    await answered(first);
    for (let read = 1; read <= 21; read += 1) {
      const response = await conversationRoute.GET(under(`conversations/${first}`), params({ conversationId: first }));
      expect(response.status, `reading ${read}`).toBe(200);
    }
    for (let question = 2; question <= 20; question += 1) await asked();
    const refused = await ask({ permission: "read-data" });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: "RATE_LIMITED" });
  });

  test.each(queries)("%s is counted with the queries", async (_, request) => {
    spend("ai");
    expect((await request()).status).not.toBe(429);
    spend("query");
    expect((await request()).status).toBe(429);
  });

  test.each(questions)("%s is counted with the questions", async (_, request) => {
    spend("query");
    expect((await request()).status).not.toBe(429);
    spend("ai");
    expect((await request()).status).toBe(429);
  });

  test.each([...queries, ...questions])("%s is refused while the control plane switches AI off", async (_, request) => {
    const source = process.env.GOVERNANCE_SOURCE;
    process.env.GOVERNANCE_SOURCE = "postgres";
    recordGovernanceSnapshot({
      ...grantedSnapshot([], []),
      settings: validateSettings([{ key: "ai.enabled", value: false, updated_at: new Date() }], 1),
    });
    try {
      const refused = await request();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "AI_DISABLED" });
    } finally {
      resetGovernanceState();
      if (source === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = source;
    }
  });
});
