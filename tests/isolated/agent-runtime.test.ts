/**
 * The composition root (#329 T9): what a route hands the run loop.
 *
 * Isolated because it mocks `@/lib/db` and `@/lib/agent/investigation`, which every
 * provider and agent-loop suite imports for real.
 *
 * The ledger underneath is a REAL `@workflow/world-local` over a temporary data
 * directory, for the same reason `tests/unit/lib/agent/run-store.test.ts` uses one:
 * what is under test is that a drive re-derives everything from a run's own durable
 * record, and a fake store would let that pass while the record said something else.
 */

import { describe, test, expect, mock, spyOn, beforeAll, beforeEach, afterEach, afterAll } from "bun:test";
import { PROVIDER_PROFILE_DENY_CODES, type ProviderProfileDenyCode } from "@libredb/provider-sdk/errors";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import * as realRunStore from "@/lib/agent/run-store";
import { USER_CONNECTIONS_AI_ENV } from "@/lib/config/user-connections-ai";
import { AgentRunServiceError } from "@/lib/agent/run-service";
import { LLMAuthError, LLMConfigError, LLMContextLengthError, LLMError, LLMRateLimitError } from "@/lib/llm/types";
import * as realLlmConfig from "@/lib/llm/utils/config";
import { logger } from "@/lib/logger";
import {
  ConnectionError,
  type ExecutionProfileDenyCode,
  ExecutionProfileError,
  ProviderTextWithheldError,
  StudioProfileRefusal,
  UnknownProviderError,
} from "@/lib/db/errors";
import { typeIdRefusal } from "@/lib/db/type-id";
import { PROVIDER_TEXT_WITHHELD, withheldErrorMessage, withheldProviderError } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import * as realResolveConnection from "@/lib/seed/resolve-connection";
import { agentEngineDeclarations } from "@/lib/agent/engine-view";
import type { AgentInvestigationOptions } from "@/lib/agent/investigation";
import { ModelWindowTooSmallError, RequestTooLargeError } from "@/lib/agent/window-errors";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";
import { servedResolveOver } from "../helpers/served-resolve";
import type { AgentRunFailureReason, AgentRunWorkflowType } from "@/lib/agent/types";
import type { DatabaseConnection } from "@/lib/types";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../helpers/local-world";
import { NOTHING_FOR_THE_AGENT, settingsChecks, useStoredSettings } from "../helpers/stored-settings";
import * as realLocalAccounts from "@/lib/local-accounts";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { OWN_CONNECTIONS_UNREADABLE_MESSAGE } from "@/lib/own-connections/sentences";

// PostgreSQL is served from its provider package (#3177) with its function table, as boot admits it: the run reads its
// record, and its package's declarations stand for the engine's capabilities and labels.
beforeAll(async () => installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres")));
afterAll(forgetServerCatalog);

function freshDataDir(): string {
  return ledgerFolder("agent-runtime-");
}

// One world for the whole file: `driveAgentRun` opens its own service each call, and
// the run it reads has to be the one the previous call wrote.
const world = localWorldAt(freshDataDir());

// Only the fields the composition root reads; the run loop is mocked away here. A provider package engine that grants
// agent execution in SQL, the language a run opened with no other records: no legacy engine is left since LibreDB moved
// into its provider package (#3182), so the legacy acquisition seam (`acquireExecutionProfileProvider`) and the legacy
// declaration read (`readProviderDeclarations`) serve no engine, and their cases left with it (M18a deletes the
// machinery, PP398).
const CONNECTION = { id: "seed:sales", name: "Sales", type: "postgres" } as unknown as DatabaseConnection;

const { SeedConnectionError } = realResolveConnection;
const mockResolveConnection = mock(async () => CONNECTION);
const readConfig = realLlmConfig.resolveConfig;
const mockResolveConfig = mock(() => readConfig());
const mockCreateAgentModel = mock(async (_options?: unknown) => ({ provider: "gemini", modelId: "gemini-3-pro" }));
const mockAccountAllowsRun = mock<(username: string) => Promise<boolean>>(async () => true);

type InvestigationCall = Pick<AgentInvestigationOptions, "resources" | "readWindow">;
let investigationCalls: ({ runId: string } & InvestigationCall)[] = [];

const mockRunInvestigation = mock(async (runId: string, options: InvestigationCall) => {
  investigationCalls.push({ runId, resources: options.resources, readWindow: options.readWindow });
  return { runId, status: "succeeded", stopReason: "report-composed", turns: 1, text: "" };
});

const mockResolveLedger = mock(async () => world);
mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: mockResolveLedger }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolveConnection,
  resolveServedConnection: servedResolveOver(mockResolveConnection),
}));
mock.module("@/lib/local-accounts", () => ({ ...realLocalAccounts, accountAllowsRun: mockAccountAllowsRun }));
mock.module("@/lib/llm/utils/config", () => ({ ...realLlmConfig, resolveConfig: mockResolveConfig }));
mock.module("@/lib/agent/model-adapter", () => ({ createAgentModel: mockCreateAgentModel }));
mock.module("@/lib/agent/investigation", () => ({ runInvestigation: mockRunInvestigation }));

const { AGENT_MAX_ARTIFACTS, driveAgentRun, driveAgentRunOutcome, getAgentRunService, readAgentArtifact } =
  await import("@/lib/agent/runtime");

const ACTOR = { sessionId: "ada", role: "user" } as const;

async function openRun(runId: string, workflowType?: AgentRunWorkflowType): Promise<void> {
  const service = await getAgentRunService();
  await service.start({
    mode: "agent",
    actor: ACTOR,
    connectionId: "seed:sales",
    objective: "why is checkout slow",
    runId,
    ...(workflowType === undefined ? {} : { workflowType }),
  });
}

beforeEach(() => {
  // A configured model is what makes the runtime available since #331 T5; the
  // flag only switches it off. `configureAgentModel` also clears whatever the
  // checkout's `.env` put in `process.env`, so this suite answers the same way
  // here and in CI.
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  investigationCalls = [];
  mockResolveConnection.mockClear();
  mockAccountAllowsRun.mockClear();
});

afterEach(() => {
  restoreAgentModel();
});

afterAll(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("getAgentRunService", () => {
  test("builds a service over the durable backend, whose runs read back", async () => {
    await openRun("arun_readback");

    const report = await (await getAgentRunService()).status("arun_readback");

    expect(report?.record.objective).toBe("why is checkout slow");
    expect(report?.record.actor).toEqual(ACTOR);
  });
});

describe("driveAgentRun", () => {
  /**
   * The wall clock is one of the four figures the decision table varies per workflow,
   * so it has to be built from the RUN'S record: a composition root that read one
   * constant would bound a `database-assessment` drive by an investigation's clock
   * while the rail stated the assessment's, and only one of the two would be true.
   */
  test.each([["investigation"], ["database-assessment"], ["operations"]] as const)(
    "gives a %s run the wall clock its own workflow was frozen with",
    async (workflowType) => {
      await openRun(`arun_clock_${workflowType.replace(/-/g, "_")}`, workflowType);

      await driveAgentRun(`arun_clock_${workflowType.replace(/-/g, "_")}`);

      const { deadline } = investigationCalls[investigationCalls.length - 1].resources;
      const expected = AGENT_WORKFLOW_BUDGETS[workflowType].runDeadlineMs;
      // A fresh deadline has spent only the microseconds since it was constructed.
      expect(deadline.remainingMs()).toBeGreaterThan(expected - 1_000);
      expect(deadline.remainingMs()).toBeLessThanOrEqual(expected);
    },
  );

  test("hands the drive the reader of the configured model's window", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ data: [{ id: "tiny", max_model_len: 32_768 }] }),
    });
    try {
      process.env.LLM_PROVIDER = "custom";
      process.env.LLM_MODEL = "tiny";
      process.env.LLM_API_URL = `http://127.0.0.1:${server.port}/v1`;
      await openRun("arun_window");

      await driveAgentRun("arun_window");

      expect(await investigationCalls[0].readWindow?.(1_000)).toEqual({
        total: 32_768,
        basis: "served",
        overflow: "error",
      });
    } finally {
      await server.stop(true);
    }
  });

  test("resolves the model configuration once, and its model and its error text are of that one", async () => {
    const began = `sk-${crypto.randomUUID()}`;
    process.env.LLM_API_KEY = began;
    await openRun("arun_oneconfig");
    mockResolveConfig.mockClear();
    mockRunInvestigation.mockImplementationOnce(async () => {
      process.env.LLM_API_KEY = `sk-${crypto.randomUUID()}`;
      throw new LLMError(`Incorrect key ${began}`, "gemini");
    });

    const outcome = await driveAgentRunOutcome("arun_oneconfig");

    expect(mockResolveConfig).toHaveBeenCalledTimes(1);
    const resolved = mockResolveConfig.mock.results[0].value;
    expect(mockCreateAgentModel).toHaveBeenLastCalledWith({ resolved });
    expect(outcome).toMatchObject({ kind: "failed", modelConfig: resolved });
    expect(JSON.stringify(await (await getAgentRunService()).status("arun_oneconfig"))).not.toContain(began);
  });

  test("a configuration that does not resolve ends the run as an unusable model does, with its own sentence", async () => {
    const sentence = "The model settings could not be read.";
    await openRun("arun_noconfig");
    mockCreateAgentModel.mockClear();
    mockResolveConfig.mockImplementationOnce(() => {
      throw new LLMConfigError(sentence, "gemini");
    });

    await expect(driveAgentRun("arun_noconfig")).rejects.toThrow(sentence);

    expect(mockCreateAgentModel).not.toHaveBeenCalled();
    const finished = (await (await getAgentRunService()).status("arun_noconfig"))?.record.events.find(
      (event) => event.kind === "run-finished",
    );
    expect(finished).toMatchObject({ status: "failed", reason: "model-unavailable" });
    expect(finished).not.toHaveProperty("modelError");
  });

  test("refuses a run that does not exist", async () => {
    await expect(driveAgentRun("arun_nosuchrun")).rejects.toThrow(AgentRunServiceError);
  });

  test("does not invent a ledger for a run that does not exist", async () => {
    // The refusal above must stay a refusal: a drive asked for an unknown run has
    // nothing to record a failure ON, and writing one would create the very record
    // whose absence it is reporting.
    await expect(driveAgentRun("arun_neverwas")).rejects.toThrow(AgentRunServiceError);

    expect(await (await getAgentRunService()).status("arun_neverwas")).toBeNull();
  });

  // A run on a server-level connection reading the one database it opened on (#1530) is held over a planted provider
  // package by tests/isolated/agent-package-engine-drive.test.ts ("the run's drive reads a connection naming the
  // catalog") and tests/api/agent/runs-server-level.test.ts.

  test("resolves the connection as the run's persisted actor, not as the caller", async () => {
    await openRun("arun_actor");

    await driveAgentRun("arun_actor");

    // The role is what decides which managed connections are visible; taking it
    // from the ledger is what makes a resumed drive see exactly what its opener saw.
    expect(mockResolveConnection).toHaveBeenCalledWith(
      { connectionId: "seed:sales" },
      { role: "user", username: "ada" },
    );
  });

  test("resolves the connection under the display name a run keeps beside its subject", async () => {
    await (
      await getAgentRunService()
    ).start({
      mode: "agent",
      actor: { sessionId: "subject-key", username: "chef", role: "user" },
      connectionId: "seed:sales",
      objective: "why is checkout slow",
      runId: "arun_subject",
    });

    await driveAgentRun("arun_subject");

    expect(mockResolveConnection).toHaveBeenCalledWith(
      { connectionId: "seed:sales" },
      { role: "user", username: "chef" },
    );
  });

  test("scopes the run to its own connection and reaches the database through the profiled seam", async () => {
    await openRun("arun_scope");

    await driveAgentRun("arun_scope");

    const { resources } = investigationCalls[0];
    expect(resources.scope.connectionId).toBe("seed:sales");
    expect(resources.connection).toEqual(CONNECTION);
    // The engine's declarations, read from its record without connecting, under the agent-mode context and the run
    // actor's editor posture.
    const declared = agentEngineDeclarations(servedEngineRecord(CONNECTION.type));
    expect(resources.capabilities).toEqual(declared.capabilities);
    // And the engine's own vocabulary beside them (#414), which is what lets the
    // prompt layer name a Redis inventory's rows without asking the connection's type.
    expect(resources.labels).toEqual(declared.labels);
    // The half that read the profiled seam (`acquireProvider` handing `acquireExecutionProfileProvider` the run actor's
    // editor posture) left with LibreDB, the last legacy engine (#3182): a package engine's run reaches its database
    // through its read-only sessions, opened under the run actor's role (M18a deletes the seam, PP398).
  });

  // Three cases read the legacy acquisition seam or the legacy declaration read, which serve no engine since LibreDB, the
  // last legacy engine, moved into its provider package (#3182), and left with it (M18a deletes the machinery, PP398):
  // the drive's acquisitions passing no wait, an admin's run acquiring under a user's posture, and the declarations read
  // from an agent-mode provider handle. A package engine's declarations are read from its record, which opens nothing.

  test("reads a tunnelled connection's declarations without opening its tunnel (FND-2 slice 5)", async () => {
    await openRun("arun_tunnelled");
    const tunnelled = {
      ...CONNECTION,
      host: "db.internal",
      port: 5432,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
    } as DatabaseConnection;
    mockResolveConnection.mockImplementation(async () => tunnelled);
    // A package engine's declarations are read from its record (`agentEngineDeclarations`), which opens nothing.
    try {
      await driveAgentRun("arun_tunnelled");

      expect(investigationCalls.map((call) => call.runId)).toContain("arun_tunnelled");
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  test("gives the run a canonical registry, a deadline and an empty repair ledger", async () => {
    await openRun("arun_parts");

    await driveAgentRun("arun_parts");

    const { resources } = investigationCalls[0];
    expect(resources.registry.resolve("sql.query.read").kind).toBe("resolved");
    expect(resources.deadline.remainingMs()).toBeGreaterThan(0);
    expect(resources.repairs).toBeDefined();
  });

  test("two drives of one run share the budget and artifact accounting", async () => {
    // They are keyed by run id and released together when the run ends, so a second
    // drive that built its own pair would restart the budget and orphan the results.
    await openRun("arun_shared");

    await driveAgentRun("arun_shared");
    await driveAgentRun("arun_shared");

    expect(investigationCalls[1].resources.tracker).toBe(investigationCalls[0].resources.tracker);
    expect(investigationCalls[1].resources.artifacts).toBe(investigationCalls[0].resources.artifacts);
  });

  test("a drive that cannot resolve the connection leaves a run alone that another drive holds", async () => {
    await openRun("arun_heldelsewhere");
    const service = await getAgentRunService();
    await service.claimDrive("arun_heldelsewhere");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new Error("the connection could not be read");
    });
    try {
      await expect(driveAgentRun("arun_heldelsewhere")).rejects.toThrow("the connection could not be read");
      expect((await service.status("arun_heldelsewhere"))?.record.status).toBe("queued");
      // The claim is still the first drive's.
      await expect(service.claimDrive("arun_heldelsewhere")).rejects.toThrow("already being driven");
    } finally {
      await service.releaseDrive("arun_heldelsewhere");
    }
  });

  test("a refused second drive does not end the run the first drive is carrying", async () => {
    // `runInvestigation` refuses a second concurrent drive of one run by throwing
    // `RUN_ALREADY_DRIVEN`. That refusal is about the DRIVE, not the run: the run is
    // healthy and the first drive is still carrying it, so the composition root must
    // not record `failed` on it. Recording would end the very run the first drive is
    // writing to, after which every later append would fail as `RUN_ALREADY_CLOSED`.
    await openRun("arun_alreadydriven");
    mockRunInvestigation.mockImplementationOnce(async () => {
      throw new AgentRunServiceError(
        "RUN_ALREADY_DRIVEN",
        'agent run "arun_alreadydriven" is already being driven in this process',
      );
    });

    await expect(driveAgentRun("arun_alreadydriven")).rejects.toThrow(AgentRunServiceError);

    const report = await (await getAgentRunService()).status("arun_alreadydriven");
    expect(report?.record.status).toBe("queued");
    expect(report?.record.events.some((event) => event.kind === "run-finished")).toBe(false);
  });
});

/**
 * A drive that dies before the loop does not leave the run sitting at `queued`.
 *
 * `runInvestigation` ends a run it actually entered, so every stop reason it owns is
 * already recorded. What was missing is everything BEFORE it: resolving the
 * connection, reading capabilities and building the model all happen first, and a
 * throw there used to unwind past the ledger entirely. The run stayed `queued` with
 * an empty timeline, the reason readable only in the server log, and — because
 * nothing produces a drive delivery yet (backlog B9) — nothing would ever
 * come back to it.
 *
 * The reason is classified from the error's TYPE and never from its message, which
 * is written by a model provider or a connection resolver and promises nothing about
 * what it does not contain.
 */
describe("a drive that fails before the loop", () => {
  async function finishedEvent(runId: string): Promise<Record<string, unknown> | undefined> {
    const report = await (await getAgentRunService()).status(runId);
    return report?.record.events.find((event) => event.kind === "run-finished") as Record<string, unknown> | undefined;
  }

  test("records an unusable model as failed, not as still queued", async () => {
    await openRun("arun_modelgone");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMConfigError("Gemini API key is required", "gemini");
    });

    await expect(driveAgentRun("arun_modelgone")).rejects.toThrow(LLMConfigError);

    const report = await (await getAgentRunService()).status("arun_modelgone");
    expect(report?.record.status).toBe("failed");
    expect(await finishedEvent("arun_modelgone")).toMatchObject({
      status: "failed",
      reason: "model-unavailable",
    });
  });

  /*
    The three model failures a user can tell apart, and must.

    Collapsing them into "model-unavailable" is what a real run produced on
    2026-08-12: a Gemini free-tier quota of 15 requests per minute was exhausted by
    testing, and the rail reported that the provider "is not configured or could not
    be reached" — of a provider that was configured and had answered a second
    earlier. A quota is the one model failure that fixes itself, and it was the one
    described as a misconfiguration.
  */
  test("records a rate limit as itself, not as an unreachable provider", async () => {
    await openRun("arun_ratelimited");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMRateLimitError("You exceeded your current quota. Please retry in 54.6s.", "gemini");
    });

    await expect(driveAgentRun("arun_ratelimited")).rejects.toThrow(LLMRateLimitError);

    expect(await finishedEvent("arun_ratelimited")).toMatchObject({
      status: "failed",
      reason: "model-rate-limited",
    });
  });

  test.each([
    ["both numbers", { limit: 32_768, requested: 40_012 }, { limitTokens: 32_768, requestedTokens: 40_012 }],
    ["the window alone", { limit: 32_768 }, { limitTokens: 32_768 }],
    ["the size alone", { requested: 40_012 }, { requestedTokens: 40_012 }],
  ])(
    "records a request larger than the window as itself, with %s the server stated",
    async (name, stated, recorded) => {
      const runId = `arun_overflow_${name.replaceAll(" ", "_")}`;
      await openRun(runId);
      mockCreateAgentModel.mockImplementationOnce(async () => {
        throw new LLMContextLengthError("request (40012 tokens) exceeds the available context size", "custom", stated);
      });

      await expect(driveAgentRun(runId)).rejects.toThrow(LLMContextLengthError);

      const finished = await finishedEvent(runId);
      expect(finished).toMatchObject({ status: "failed", reason: "context-overflow" });
      expect(finished?.modelWindow).toEqual(recorded);
    },
  );

  test("records an overflow whose server stated no number without one", async () => {
    await openRun("arun_overflow_silent");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMContextLengthError("Your input exceeds the context window of this model.", "openai");
    });

    await expect(driveAgentRun("arun_overflow_silent")).rejects.toThrow(LLMContextLengthError);

    const finished = (await finishedEvent("arun_overflow_silent")) ?? {};
    expect(finished).toMatchObject({ status: "failed", reason: "context-overflow" });
    expect("modelWindow" in finished).toBe(false);
  });

  test("records a window under the minimum as itself, with the tokens the model is served with", async () => {
    await openRun("arun_window_small");
    mockRunInvestigation.mockImplementationOnce(async () => {
      throw new ModelWindowTooSmallError(4_096);
    });

    await expect(driveAgentRun("arun_window_small")).rejects.toThrow(ModelWindowTooSmallError);

    const finished = await finishedEvent("arun_window_small");
    expect(finished).toMatchObject({ status: "failed", reason: "context-window-too-small" });
    expect(finished?.modelWindow).toEqual({ limitTokens: 4_096 });
  });

  test("records a request that could not be made smaller as an overflow, with its largest part", async () => {
    await openRun("arun_too_large");
    mockRunInvestigation.mockImplementationOnce(async () => {
      throw new RequestTooLargeError(32_768, 35_000, { part: "question", tokens: 31_000 });
    });

    await expect(driveAgentRun("arun_too_large")).rejects.toThrow(RequestTooLargeError);

    const finished = await finishedEvent("arun_too_large");
    expect(finished).toMatchObject({ status: "failed", reason: "context-overflow" });
    expect(finished?.modelWindow).toEqual({
      limitTokens: 32_768,
      requestedTokens: 35_000,
      largest: { part: "question", tokens: 31_000 },
    });
  });

  test("records refused model credentials as itself", async () => {
    await openRun("arun_badkey");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMAuthError("API key not valid", "gemini");
    });

    await expect(driveAgentRun("arun_badkey")).rejects.toThrow(LLMAuthError);

    expect(await finishedEvent("arun_badkey")).toMatchObject({
      status: "failed",
      reason: "model-unauthorized",
      modelError: { message: "API key not valid" },
    });
  });

  test("a key the model server repeats is on no line of the ledger", async () => {
    const key = `sk-${crypto.randomUUID()}`;
    process.env.LLM_API_KEY = key;
    await openRun("arun_repeatedkey");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMAuthError(`Incorrect key ${key}`, "gemini");
    });

    await expect(driveAgentRun("arun_repeatedkey")).rejects.toThrow("contained the key of the model server");

    expect(await finishedEvent("arun_repeatedkey")).toMatchObject({ reason: "model-unauthorized" });
    const report = await (await getAgentRunService()).status("arun_repeatedkey");
    expect(JSON.stringify(report)).not.toContain(key);
  });

  test.each([
    ["the drive's failure, which the callers log", LLMAuthError, "model-unauthorized"],
    ["the line of a failure no other reason fits", LLMError, "model-unavailable"],
  ] as const)("a key the model server repeats is on no line of the log: %s", async (_, Raised, reason) => {
    const key = `sk-${crypto.randomUUID()}`;
    process.env.LLM_API_KEY = key;
    const runId = `arun_loggedkey_${reason.replace("-", "_")}`;
    await openRun(runId);
    // Behind the 200 characters the line is cut at too: a part of a key is of the key.
    const failure = new Raised(`Incorrect key ${key} ${"x".repeat(150)} ${key}`, "gemini");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw failure;
    });
    const lines: string[] = [];
    const print = (...parts: unknown[]) => void lines.push(parts.map(String).join(" "));
    const spies = [spyOn(console, "warn").mockImplementation(print), spyOn(console, "error").mockImplementation(print)];
    try {
      const thrown = await driveAgentRun(runId).then(
        () => null,
        (error: unknown) => error,
      );
      logger.error("Agent run drive ended in failure", thrown, { runId });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    const log = lines.join("\n");
    expect(log).toContain(`${failure.name}: (Studio withheld this text because it contained the key`);
    expect(log).not.toContain(key.slice(0, 12));
    expect(log.includes("message=(Studio withheld this text")).toBe(reason === "model-unavailable");
    expect(failure.message).toContain(key);
  });

  test("records an engine the agent cannot execute on read-only", async () => {
    // The LibreDB sample, a built-in connection of a zero-config deployment, is served by
    // a provider that implements no read-only statement path. Reported as "internal", that
    // is a server fault the user should report; reported as itself, it is a
    // connection they should switch away from.
    await openRun("arun_noprofile");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        'Provider type "libredb" implements no read-only statement path (queryReadOnly)',
        "PROFILE_UNSUPPORTED_BY_PROVIDER",
      );
    });

    await expect(driveAgentRun("arun_noprofile")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_noprofile")).toMatchObject({
      status: "failed",
      reason: "engine-unsupported",
    });
  });

  test("records an engine off the review record as an unsupported engine", async () => {
    // The repair is the same as for an engine with no read-only statement path until an operator grant exists:
    // another engine, or plan mode and the operations workflow on this one.
    await openRun("arun_notreviewed");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        'Provider type "snowflake" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements',
        "PROFILE_ENGINE_NOT_REVIEWED",
      );
    });

    await expect(driveAgentRun("arun_notreviewed")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_notreviewed")).toMatchObject({
      status: "failed",
      reason: "engine-unsupported",
    });
  });

  test("records a misconfigured agent credential as itself, not as an unsupported engine", async () => {
    // `resolveAgentCredential` throws the SAME error type as an engine with no
    // read-only profile, on ANY engine (#459). Classified by type
    // alone, an operator who rotated the secret key under a sealed `agentPassword`
    // was told PostgreSQL offers no read-only execution profile — pointing away from
    // the one thing they could fix. The reason code is what tells the two apart.
    await openRun("arun_badcredential");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        'Connection "seed:sales" configures an agent credential that cannot be resolved',
        "AGENT_CREDENTIAL_UNRESOLVABLE",
      );
    });

    await expect(driveAgentRun("arun_badcredential")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_badcredential")).toMatchObject({
      status: "failed",
      reason: "agent-credential-unusable",
    });
  });

  test("records an agent credential set alongside a connection string as a credential fault", async () => {
    // The second credential code, and the one whose fix is a connection field rather
    // than a key: buildPoolConfig would drop the credential silently, so acquisition
    // is refused. Nothing about the engine is wrong here either.
    await openRun("arun_credentialstring");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        'Connection "seed:sales" configures an agent credential alongside a connection string',
        "AGENT_CREDENTIAL_WITH_CONNECTION_STRING",
      );
    });

    await expect(driveAgentRun("arun_credentialstring")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_credentialstring")).toMatchObject({
      status: "failed",
      reason: "agent-credential-unusable",
    });
  });

  test("records a principal the profile refused as itself, not as an unsupported engine", async () => {
    // The third cause of the same error type, and the one the SQL Server work of
    // 2026-09-18 found folded in. `PROFILE_PRIVILEGES_TOO_BROAD` is raised AFTER the
    // credential resolved and the provider was built: the engine grants the profile
    // and the profile refuses the user. `sa` is exactly that user, and it is the only
    // SQL Server credential this repository's own `database-compose.yml` ships, so
    // the folded label told an operator to change engines when the fix is one
    // CREATE LOGIN.
    await openRun("arun_broadprincipal");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        "The agent read-only execution profile requires a least-privilege SQL Server principal; this principal is unverified or too broad (sysadmin)",
        "PROFILE_PRIVILEGES_TOO_BROAD",
      );
    });

    await expect(driveAgentRun("arun_broadprincipal")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_broadprincipal")).toMatchObject({
      status: "failed",
      reason: "agent-principal-refused",
    });
  });

  test("records a target the profile cannot be granted against as the target, not as the engine", async () => {
    // The control for the test above, and the reason the split cannot quietly
    // collapse again: a classifier that answered the principal reason for every
    // `ExecutionProfileError` would pass that test and fail this one. The engine runs
    // agent mode; what it cannot do is grant the profile against THIS target, an
    // in-memory SQLite database here and a FerretDB server on the MongoDB wire
    // elsewhere, so the engine sentence would send the user away from an engine that works.
    await openRun("arun_stillnoprofile");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(
        "The agent read-only execution profile cannot be granted against an in-memory SQLite database",
        "PROFILE_UNSUPPORTED_TARGET",
      );
    });

    await expect(driveAgentRun("arun_stillnoprofile")).rejects.toThrow(ExecutionProfileError);

    expect(await finishedEvent("arun_stillnoprofile")).toMatchObject({
      status: "failed",
      reason: "profile-target-unsupported",
    });
  });

  /*
    Every deny code against the reason a run records for it, total over the code union, so a code added to
    `ExecutionProfileDenyCode` does not compile here until it is given a reason. Read by code and never by message:
    each case below throws the same sentence, so a classifier that read the message could not tell them apart.
  */
  const REASON_OF_DENY_CODE = {
    UNSUPPORTED_PROFILE: "engine-unsupported",
    PROFILE_UNSUPPORTED_BY_PROVIDER: "engine-unsupported",
    PROFILE_ENGINE_NOT_REVIEWED: "engine-unsupported",
    PROFILE_UNSUPPORTED_TARGET: "profile-target-unsupported",
    PROFILE_PRIVILEGES_TOO_BROAD: "agent-principal-refused",
    PROFILE_PRIVILEGES_TOO_NARROW: "agent-principal-underprivileged",
    PROFILE_SERVER_UNENFORCED: "server-authorization-off",
    AGENT_CREDENTIAL_UNRESOLVABLE: "agent-credential-unusable",
    AGENT_CREDENTIAL_WITH_CONNECTION_STRING: "agent-credential-unusable",
    CONNECTION_SECRET_UNRESOLVABLE: "connection-unresolvable",
    AGENT_CREDENTIAL_REQUIRED: "agent-credential-unusable",
    READ_ROOTS_REQUIRED: "read-roots-required",
  } as const satisfies Record<ExecutionProfileDenyCode, AgentRunFailureReason>;

  test.each(Object.entries(REASON_OF_DENY_CODE) as [ExecutionProfileDenyCode, AgentRunFailureReason][])(
    "records %s as %s",
    async (code, reason) => {
      const runId = `arun_code_${code.toLowerCase()}`;
      await openRun(runId);
      mockResolveConnection.mockImplementationOnce(async () => {
        throw new ExecutionProfileError("the profile refused this connection", code);
      });

      await expect(driveAgentRun(runId)).rejects.toThrow(ExecutionProfileError);

      expect(await finishedEvent(runId)).toMatchObject({ status: "failed", reason });
    },
  );

  test("records a connection that no longer resolves", async () => {
    await openRun("arun_connectiongone");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new SeedConnectionError('connection "seed:sales" was not found', 404);
    });

    await expect(driveAgentRun("arun_connectiongone")).rejects.toThrow();

    expect(await finishedEvent("arun_connectiongone")).toMatchObject({
      status: "failed",
      reason: "connection-unresolvable",
    });
  });

  test("a drive whose connection's type names no provider records provider-unknown, not internal", async () => {
    await openRun("arun_providerunknown");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new UnknownProviderError(typeIdRefusal("acmefoo"));
    });

    await expect(driveAgentRun("arun_providerunknown")).rejects.toThrow(UnknownProviderError);

    expect(await finishedEvent("arun_providerunknown")).toMatchObject({
      status: "failed",
      reason: "provider-unknown",
    });
  });

  test("does not dress an unrecognised failure up as a specific one", async () => {
    await openRun("arun_odd");
    // The model's build, the last step before the loop: the capability read that threw here was the legacy
    // declaration read, which serves no engine since LibreDB moved into its provider package (#3182).
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new TypeError("capabilities blew up");
    });

    await expect(driveAgentRun("arun_odd")).rejects.toThrow(TypeError);

    expect(await finishedEvent("arun_odd")).toMatchObject({ status: "failed", reason: "internal" });
  });

  test("surfaces the original failure to the caller rather than one raised while recording it", async () => {
    // Ending the run is a best effort: if the ledger itself refuses, what the caller
    // needs is still the reason the drive died, not the bookkeeping that followed.
    await openRun("arun_doublefault");
    await (await getAgentRunService()).finish("arun_doublefault", "cancelled");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMConfigError("Gemini API key is required", "gemini");
    });

    await expect(driveAgentRun("arun_doublefault")).rejects.toThrow(LLMConfigError);
  });
});

describe("control 3.43: driveAgentRun, a failure whose text carries the connection's credential", () => {
  const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
  const credentialed = { ...CONNECTION, password } as DatabaseConnection;

  async function finishedReason(runId: string): Promise<unknown> {
    const report = await (await getAgentRunService()).status(runId);
    return (report?.record.events.find((event) => event.kind === "run-finished") as { reason?: unknown } | undefined)
      ?.reason;
  }

  const failures: [string, (text: string) => Error][] = [
    ["a ConnectionError at acquisition", (text) => new ConnectionError(text, "postgres")],
    [
      "an ExecutionProfileError from the provider's connect",
      (text) => new ExecutionProfileError(text, "PROFILE_PRIVILEGES_TOO_BROAD"),
    ],
  ];

  test.each(failures.flatMap(([label, make]) => secretForms([password]).map((form) => [label, form, make] as const)))(
    "a drive whose provider fails with the connection's credential in its text rejects with the withheld error and records the same failure reason: %s, %s",
    async (label, form, make) => {
      const suffix = `${label.length}_${form.length}_${Math.floor(Math.random() * 1e9)}`;
      const plainRun = `arun_plain_${suffix}`;
      const leakyRun = `arun_leaky_${suffix}`;
      await openRun(plainRun);
      await openRun(leakyRun);
      mockResolveConnection.mockImplementation(async () => credentialed);
      try {
        mockRunInvestigation.mockImplementationOnce(async () => {
          throw make("could not connect to the server");
        });
        await driveAgentRun(plainRun).then(
          () => null,
          (error: unknown) => error,
        );
        mockRunInvestigation.mockImplementationOnce(async () => {
          throw make(`could not connect with ${form}`);
        });
        const error = await driveAgentRun(leakyRun).then(
          () => null,
          (thrown: unknown) => thrown,
        );

        expect(error).toBeInstanceOf(ProviderTextWithheldError);
        expect((error as Error).message).toBe(withheldErrorMessage(make("").name));
        for (const each of secretForms([password])) expect(String((error as Error).stack)).not.toContain(each);
        expect(await finishedReason(leakyRun)).toBe(await finishedReason(plainRun));
      } finally {
        mockResolveConnection.mockImplementation(async () => CONNECTION);
      }
    },
  );

  test("a failure that holds no credential is rethrown as the same error", async () => {
    await openRun("arun_samefailure");
    mockResolveConnection.mockImplementation(async () => credentialed);
    const failure = new ConnectionError("could not connect to the server", "postgres");
    try {
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw failure;
      });
      const error = await driveAgentRun("arun_samefailure").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBe(failure);
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  test("a string a provider rejects with is withheld when it holds the connection's credential", async () => {
    await openRun("arun_thrownstring");
    mockResolveConnection.mockImplementation(async () => credentialed);
    try {
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw `could not connect with ${password}`;
      });
      const error = await driveAgentRun("arun_thrownstring").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(ProviderTextWithheldError);
      expect((error as Error).message).toBe(withheldErrorMessage("thrown string"));
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  test("Studio's own error is rethrown as itself when the credential occurs only in a frame line of its stack", async () => {
    await openRun("arun_framepath");
    mockResolveConnection.mockImplementation(async () => credentialed);
    const refusal = new AgentRunServiceError(
      "RUN_ALREADY_DRIVEN",
      'agent run "arun_framepath" is already being driven in this process',
    );
    refusal.stack = `AgentRunServiceError: ${refusal.message}\n    at drive (/srv/${password}/.next/server/chunk.js:1:2)`;
    try {
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw refusal;
      });
      const error = await driveAgentRun("arun_framepath").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBe(refusal);
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  // Two cases read the legacy declaration read, a provider built from the connection before the loop: its constructor
  // error withheld, and its echo of the connection's own password withheld under an agent credential. A package engine's
  // declarations are read from its record, which builds no provider; the read serves no engine since LibreDB, the last
  // legacy engine, moved into its provider package (#3182), and the cases left with it (PP398).

  test("the drive's outcome answers the original failure with the run's scrub, and records the reason driveAgentRun records", async () => {
    await openRun("arun_outcome_wrapped");
    await openRun("arun_outcome_failed");
    mockResolveConnection.mockImplementation(async () => credentialed);
    try {
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw new ConnectionError(`could not connect with ${password}`, "postgres");
      });
      await driveAgentRun("arun_outcome_wrapped").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      const failure = new ConnectionError(`could not connect with ${password}`, "postgres");
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw failure;
      });

      const outcome = await driveAgentRunOutcome("arun_outcome_failed");

      expect(outcome.kind).toBe("failed");
      if (outcome.kind !== "failed") return;
      expect(outcome.error).toBe(failure);
      expect(withheldProviderError(outcome.scrub, outcome.error)).not.toBeNull();
      expect(await finishedReason("arun_outcome_failed")).toBe(await finishedReason("arun_outcome_wrapped"));
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  // The outcome's scrub over the legacy declaration read's echo under an agent credential left with that read (#3182,
  // PP398), as the two cases above did.

  test("a drive that finishes answers its result", async () => {
    await openRun("arun_outcome_finished");

    const outcome = await driveAgentRunOutcome("arun_outcome_finished");

    expect(outcome).toEqual({
      kind: "finished",
      result: {
        runId: "arun_outcome_finished",
        status: "succeeded",
        stopReason: "report-composed",
        turns: 1,
        text: "",
      },
    } as never);
  });

  test("a drive has the stored settings checked before it opens the ledger", async () => {
    await openRun("arun_outcome_checked");
    mockResolveLedger.mockClear();
    let openedBefore = -1;
    const remove = useStoredSettings(NOTHING_FOR_THE_AGENT, () => {
      openedBefore = mockResolveLedger.mock.calls.length;
    });
    try {
      expect((await driveAgentRunOutcome("arun_outcome_checked")).kind).toBe("finished");
      expect([settingsChecks(), openedBefore]).toEqual([1, 0]);
      expect(mockResolveLedger).toHaveBeenCalled();
    } finally {
      remove();
    }
  });

  test("a run that does not exist is thrown, since there is no connection to scrub with", async () => {
    const error = await driveAgentRunOutcome("arun_outcome_none").then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AgentRunServiceError);
    expect((error as AgentRunServiceError).reasonCode).toBe("RUN_NOT_FOUND");
  });
});

describe("control 3.43: driveAgentRun, a provider package's profile refusal", () => {
  const password = `${crypto.randomUUID()}/${crypto.randomUUID().slice(0, 8)}`;
  const credentialed = { ...CONNECTION, password } as DatabaseConnection;

  async function finishedOf(runId: string): Promise<Record<string, unknown>> {
    const report = await (await getAgentRunService()).status(runId);
    const finished = report?.record.events.find((event) => event.kind === "run-finished");
    if (finished === undefined) throw new Error(`run ${runId} did not finish`);
    return finished as unknown as Record<string, unknown>;
  }

  async function eventsOf(runId: string): Promise<string> {
    return JSON.stringify((await (await getAgentRunService()).status(runId))?.record.events);
  }

  /** Drives `runId` on the credentialed connection, its loop failing with `failure`; answers the drive's rejection. */
  async function failedDrive(runId: string, failure: unknown): Promise<unknown> {
    await openRun(runId);
    mockResolveConnection.mockImplementation(async () => credentialed);
    try {
      mockRunInvestigation.mockImplementationOnce(async () => {
        throw failure;
      });
      return await driveAgentRun(runId).then(
        () => null,
        (thrown: unknown) => thrown,
      );
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  }

  test("the engine of this file grants its package's own words, so the cases below are not vacuous", () => {
    expect(servedEngineRecord(CONNECTION.type).grants.ownWords).toBe("scrubbed");
  });

  /**
   * The reason each code a provider package's refusal is answered under is recorded as: every code of the SDK's set,
   * and the code core answers a refusal that states none with (`raisedKindAnswer` in src/lib/api/package-errors.ts).
   */
  const PACKAGE_REASON: Readonly<Record<ProviderProfileDenyCode | "PROFILE_UNSUPPORTED_BY_PROVIDER", string>> = {
    PROFILE_UNSUPPORTED_TARGET: "profile-target-unsupported",
    PROFILE_PRIVILEGES_TOO_BROAD: "agent-principal-refused",
    PROFILE_PRIVILEGES_TOO_NARROW: "agent-principal-underprivileged",
    PROFILE_SERVER_UNENFORCED: "server-authorization-off",
    PROFILE_UNSUPPORTED_BY_PROVIDER: "engine-unsupported",
  };

  test.each([...PROVIDER_PROFILE_DENY_CODES, "PROFILE_UNSUPPORTED_BY_PROVIDER" as const])(
    "a profile refusal a provider package raised records its sentence beside the reason: %s",
    async (reasonCode) => {
      const runId = `arun_spoke_${reasonCode.toLowerCase()}`;
      const sentence = `The read-only profile needs another server setting ${crypto.randomUUID()}.`;

      await failedDrive(runId, new ExecutionProfileError(sentence, reasonCode));

      expect(await finishedOf(runId)).toMatchObject({
        status: "failed",
        reason: PACKAGE_REASON[reasonCode],
        packageSentence: sentence,
      });
    },
  );

  test.each(secretForms([password]))(
    "a sentence holding the connection's credential in any form is recorded withheld, and no event holds the form: %s",
    async (form) => {
      const runId = `arun_spoke_secret_${form.length}_${Math.floor(Math.random() * 1e9)}`;

      await failedDrive(runId, new ExecutionProfileError(`refused as ${form}`, "PROFILE_PRIVILEGES_TOO_BROAD"));

      expect(await finishedOf(runId)).toMatchObject({
        reason: "agent-principal-refused",
        packageSentence: PROVIDER_TEXT_WITHHELD,
      });
      const events = await eventsOf(runId);
      for (const each of secretForms([password])) expect(events).not.toContain(each);
    },
  );

  // Controls: green before the change and after it.
  test("Studio's own profile refusal, a refusal before the connection resolved and any other failure record no sentence", async () => {
    const words = `refused ${crypto.randomUUID()}`;
    await failedDrive("arun_studio_refusal", new StudioProfileRefusal(words, "PROFILE_UNSUPPORTED_BY_PROVIDER"));
    await failedDrive("arun_other_failure", new ConnectionError(words, "postgres"));
    await openRun("arun_before_resolve");
    mockResolveConnection.mockImplementationOnce(async () => {
      throw new ExecutionProfileError(words, "AGENT_CREDENTIAL_UNRESOLVABLE");
    });
    await driveAgentRun("arun_before_resolve").then(
      () => null,
      (thrown: unknown) => thrown,
    );

    const endings = await Promise.all(
      ["arun_studio_refusal", "arun_other_failure", "arun_before_resolve"].map(async (runId) => ({
        runId,
        finished: await finishedOf(runId),
        events: await eventsOf(runId),
      })),
    );
    for (const { runId, finished, events } of endings) {
      expect(finished.status, runId).toBe("failed");
      expect("packageSentence" in finished, runId).toBe(false);
      expect(events, runId).not.toContain(words);
    }
  });

  test.each([
    ["arun_spoke_empty", ""],
    ["arun_spoke_blank", "  \n "],
  ])("a profile refusal whose message is empty records no sentence: %s", async (runId, message) => {
    await failedDrive(runId, new ExecutionProfileError(message, "PROFILE_UNSUPPORTED_TARGET"));
    const finished = await finishedOf(runId);
    expect(finished.reason).toBe("profile-target-unsupported");
    expect("packageSentence" in finished).toBe(false);
  });
});

/**
 * Reading a stored result back (#329 T11).
 *
 * The property that matters is identity: the route that serves an artifact's rows has
 * to read the SAME process-wide store the run wrote them into, or it would answer
 * "released" for results that are sitting in memory. So the store is taken from what
 * a real drive was handed rather than constructed here.
 */
describe("readAgentArtifact", () => {
  const RESULT = { rows: [{ id: 1 }], fields: ["id"], rowCount: 1, executionTime: 4 };
  /** What the module derives its TTL from, restated so this file reads it the same way. */
  const LONGEST_DEADLINE_MS = Math.max(...Object.values(AGENT_WORKFLOW_BUDGETS).map((b) => b.runDeadlineMs));

  test("reads back what the run loop stored, and answers undefined once it has expired", async () => {
    await openRun("arun_artifact");
    await driveAgentRun("arun_artifact");
    const { artifacts } = investigationCalls[0].resources;

    artifacts.put(
      {
        correlationId: "corr_read",
        runId: "arun_artifact",
        operationId: "sql.query.read",
        createdAtMs: 1_000,
        value: RESULT,
      },
      1_000,
    );

    const held = readAgentArtifact("corr_read", 1_500);
    expect(held?.runId).toBe("arun_artifact");
    expect(held?.value).toEqual(RESULT);

    // The TTL is the store's, not this module's: past it the same id is simply gone.
    expect(readAgentArtifact("corr_read", 1_000 + LONGEST_DEADLINE_MS * 4)).toBeUndefined();
  });

  test("a copy of the runtime another bundle loads drives against the same results and executions", async () => {
    const runId = "arun_cross_bundle";
    const correlationId = "corr_cross_bundle";
    await openRun(runId);
    await driveAgentRun(runId);
    const { artifacts, tracker } = investigationCalls[0].resources;
    const artifact = { correlationId, runId, operationId: "sql.query.read", createdAtMs: 1_000, value: RESULT };
    artifacts.put(artifact, 1_000);

    try {
      // Bun caches the query-suffixed import as a module of its own, as Next.js bundles instrumentation, whose
      // resume sweep imports this runtime (src/lib/agent/resume-sweep.ts), apart from the route handlers.
      const otherBundle = "../../src/lib/agent/runtime.ts?other-bundle";
      const otherRuntime = (await import(otherBundle)) as typeof import("@/lib/agent/runtime");
      expect(otherRuntime.readAgentArtifact).not.toBe(readAgentArtifact);
      expect(otherRuntime.readAgentArtifact(correlationId, 1_500)).toEqual(artifact);

      await openRun("arun_cross_bundle_driven");
      await otherRuntime.driveAgentRun("arun_cross_bundle_driven");
      const driven = investigationCalls[investigationCalls.length - 1];
      expect(driven.runId).toBe("arun_cross_bundle_driven");
      expect(driven.resources.artifacts).toBe(artifacts);
      expect(driven.resources.tracker).toBe(tracker);
    } finally {
      artifacts.releaseRun(runId);
    }
  });

  /**
   * The TTL is derived from the LONGEST workflow deadline, and it has to be: the store
   * is process-wide, so a TTL taken from a shorter row would expire a
   * `data-analysis` run's earliest result while that run was still allowed to
   * cite it — the dead reference §1.2 of the design says the multiple exists to
   * prevent. Asserted behaviourally, because the constant is private to the module.
   */
  test("a result outlives the longest run any workflow may have, by the factor the design relies on", async () => {
    await openRun("arun_ttl");
    await driveAgentRun("arun_ttl");
    const { artifacts } = investigationCalls[investigationCalls.length - 1].resources;
    artifacts.put(
      {
        correlationId: "corr_ttl",
        runId: "arun_ttl",
        operationId: "sql.query.read",
        createdAtMs: 1_000,
        value: RESULT,
      },
      1_000,
    );

    for (const [workflow, budget] of Object.entries(AGENT_WORKFLOW_BUDGETS)) {
      expect(readAgentArtifact("corr_ttl", 1_000 + budget.runDeadlineMs * 4 - 1), workflow).toBeDefined();
    }
    expect(readAgentArtifact("corr_ttl", 1_000 + LONGEST_DEADLINE_MS * 4 - 1)).toBeDefined();
    expect(readAgentArtifact("corr_ttl", 1_000 + LONGEST_DEADLINE_MS * 4)).toBeUndefined();
    expect(LONGEST_DEADLINE_MS).toBe(AGENT_WORKFLOW_BUDGETS["data-analysis"].runDeadlineMs);
  });

  test("rows whose time is over leave memory on a timer, when no later run stores anything", async () => {
    const key = Symbol.for("libredb-studio.agent-process-resources");
    const holder = globalThis as unknown as Record<symbol, unknown>;
    const served = holder[key];
    delete holder[key];
    const unref = mock(() => {});
    const every = spyOn(globalThis, "setInterval").mockReturnValue({ unref } as unknown as NodeJS.Timeout);
    try {
      expect(readAgentArtifact("corr_never", 1_000)).toBeUndefined();
      expect(readAgentArtifact("corr_never", 1_000)).toBeUndefined();
      // One timer for the one store of the process, and it keeps no process alive.
      expect(every.mock.calls.map(([, ms]) => ms)).toEqual([60_000]);
      expect(unref).toHaveBeenCalledTimes(1);

      const { artifacts } = holder[key] as (typeof investigationCalls)[number]["resources"];
      const put = (correlationId: string, createdAtMs: number) =>
        artifacts.put(
          { correlationId, runId: "arun_swept", operationId: "sql.query.read", createdAtMs, value: RESULT },
          createdAtMs,
        );
      put("corr_fresh", Date.now());
      const [sweep] = every.mock.calls[0] as unknown as [() => void];
      sweep();
      expect(artifacts.size).toBe(1);
      const later = spyOn(Date, "now").mockReturnValue(Date.now() + LONGEST_DEADLINE_MS * 4);
      try {
        sweep();
      } finally {
        later.mockRestore();
      }
      expect(artifacts.size).toBe(0);
    } finally {
      every.mockRestore();
      holder[key] = served;
    }
  });

  test("an id nothing ever stored is undefined rather than an error", () => {
    expect(readAgentArtifact("corr_never", 1_000)).toBeUndefined();
  });
});

describe("AGENT_MAX_ARTIFACTS", () => {
  /**
   * The largest per-workflow statement ceiling the decision table freezes
   * (`database-assessment`, 45) and the number of concurrent runs the single
   * agent process is sized for (4). Asserted as a product rather than as the
   * number itself so the assertion still means something when another workflow
   * row lands: `data-analysis` at 42 statements is under this, and a row above
   * 45 must move the constant with it.
   */
  const LARGEST_STATEMENT_CEILING = 45;
  const ASSUMED_CONCURRENT_RUNS = 4;

  test("holds every artifact the busiest workflow can produce, on all the runs assumed at once", () => {
    expect(AGENT_MAX_ARTIFACTS).toBeGreaterThanOrEqual(LARGEST_STATEMENT_CEILING * ASSUMED_CONCURRENT_RUNS);
  });
});

/*
  A run on a user's own stored connection (#3632). Its connection is the store row its owner may edit while the run is
  open, so each drive asks again whether the run's account may still read, and holds the connection to the address, the
  login and the connection string the run started on: a new password, a new name or a new colour is the same database,
  another server is not.
*/
describe("driveAgentRun on an own: connection", () => {
  const OWN = {
    id: "own:c1",
    name: "Mine",
    color: "#112233",
    type: "postgres",
    host: "a.example",
    port: 5432,
    database: "shop",
    user: "reader",
    password: ["first", "secret"].join("-"),
  } as unknown as DatabaseConnection;

  async function openOwnRun(runId: string, connection: DatabaseConnection = OWN): Promise<void> {
    const engine = servedEngineRecord("postgres");
    await (
      await getAgentRunService()
    ).start({
      mode: "agent",
      actor: ACTOR,
      connectionId: "own:c1",
      connectionIdentity: connectionIdentity(connection as never, engine.connection.agentIdentityFields),
      objective: "why is checkout slow",
      runId,
    });
  }

  async function finishedEvent(runId: string): Promise<Record<string, unknown> | undefined> {
    const report = await (await getAgentRunService()).status(runId);
    return report?.record.events.find((event) => event.kind === "run-finished") as Record<string, unknown> | undefined;
  }

  const savedSwitch = process.env[USER_CONNECTIONS_AI_ENV];
  beforeEach(() => {
    process.env[USER_CONNECTIONS_AI_ENV] = "true";
  });
  afterEach(() => {
    if (savedSwitch === undefined) delete process.env[USER_CONNECTIONS_AI_ENV];
    else process.env[USER_CONNECTIONS_AI_ENV] = savedSwitch;
    mockResolveConnection.mockImplementation(async () => CONNECTION);
    mockAccountAllowsRun.mockImplementation(async () => true);
  });

  test("an own: run whose account is disabled fails before its connection is resolved", async () => {
    await openOwnRun("arun_own_disabled");
    mockAccountAllowsRun.mockImplementation(async () => false);

    await expect(driveAgentRun("arun_own_disabled")).rejects.toThrow(
      "The account this run belongs to is disabled or removed, so the run stops before reading its connection.",
    );

    expect(mockAccountAllowsRun).toHaveBeenCalledWith("ada");
    expect(await finishedEvent("arun_own_disabled")).toMatchObject({
      status: "failed",
      reason: "connection-unresolvable",
    });
    expect(mockResolveConnection).not.toHaveBeenCalled();
  });

  test("an own: run whose connection now names another server fails before any session opens", async () => {
    await openOwnRun("arun_own_moved");
    mockResolveConnection.mockImplementation(async () => ({ ...OWN, host: "b.example" }) as DatabaseConnection);

    await expect(driveAgentRun("arun_own_moved")).rejects.toThrow(
      "This run's connection was changed while the run was open: its address, its login or its connection string is not the one the run started on. Start a new run on the connection as it is now.",
    );

    expect(await finishedEvent("arun_own_moved")).toMatchObject({ status: "failed", reason: "connection-changed" });
    expect(investigationCalls.map((call) => call.runId)).not.toContain("arun_own_moved");
  });

  /*
    Studio cannot read an engine's connection string engine-neutrally, so the identity compares it whole: a new password
    inside it is a changed connection, and the sentence names the connection string beside the address and the login.
  */
  test("a new password inside a connection string stops an own: run as changed", async () => {
    // The two strings differ only in the text between the user and the host, where a connection string keeps its
    // password; each is built from parts so no scanner reads a literal URL with credentials in it.
    const withString = (connectionString: string) =>
      ({
        ...OWN,
        host: undefined,
        port: undefined,
        database: undefined,
        user: undefined,
        password: undefined,
        connectionString,
      }) as unknown as DatabaseConnection;
    await openOwnRun(
      "arun_own_string",
      withString(["postgres://reader:", "first-value", "@a.example:5432/shop"].join("")),
    );
    mockResolveConnection.mockImplementation(async () =>
      withString(["postgres://reader:", "second-value", "@a.example:5432/shop"].join("")),
    );

    await expect(driveAgentRun("arun_own_string")).rejects.toThrow(
      "This run's connection was changed while the run was open: its address, its login or its connection string is not the one the run started on. Start a new run on the connection as it is now.",
    );

    expect(await finishedEvent("arun_own_string")).toMatchObject({ status: "failed", reason: "connection-changed" });
    expect(investigationCalls.map((call) => call.runId)).not.toContain("arun_own_string");
  });

  // A run recorded with no identity has none to match: it is refused as changed rather than driven on whatever the
  // connection is now.
  test("an own: run recorded without a connection identity is refused as changed", async () => {
    await (
      await getAgentRunService()
    ).start({
      mode: "agent",
      actor: ACTOR,
      connectionId: "own:c1",
      objective: "why is checkout slow",
      runId: "arun_own_unrecorded",
    });
    mockResolveConnection.mockImplementation(async () => OWN);

    await expect(driveAgentRun("arun_own_unrecorded")).rejects.toThrow(
      "This run's connection was changed while the run was open: its address, its login or its connection string is not the one the run started on. Start a new run on the connection as it is now.",
    );

    expect(await finishedEvent("arun_own_unrecorded")).toMatchObject({
      status: "failed",
      reason: "connection-changed",
    });
    expect(investigationCalls.map((call) => call.runId)).not.toContain("arun_own_unrecorded");
  });

  test("a new password, a new name or a new colour keeps an own: run going", async () => {
    const edits = [{ password: ["second", "secret"].join("-") }, { name: "Renamed" }, { color: "#445566" }] as const;
    for (const [index, edit] of edits.entries()) {
      const runId = `arun_own_edit_${index}`;
      // oxlint-disable-next-line no-await-in-loop -- each edit is resolved by the one mock the drive after it reads.
      await openOwnRun(runId);
      mockResolveConnection.mockImplementation(async () => ({ ...OWN, ...edit }) as DatabaseConnection);

      // oxlint-disable-next-line no-await-in-loop -- the drive must read this edit before the next one replaces it.
      await driveAgentRun(runId);
    }

    expect(investigationCalls.map((call) => call.runId)).toEqual(edits.map((_, index) => `arun_own_edit_${index}`));
  });

  /*
    The store holding the account and the connection could not be read: the run ends, since no drive retries a failure
    before its session opens, as internal, whose sentence sends the reader to the server log where the cause was
    written. Not as connection-unresolvable, which tells the owner the connection no longer resolves while it is still
    stored.
  */
  test("a store that cannot be read at a drive ends an own: run as internal under oidc sign-in", async () => {
    await openOwnRun("arun_own_store_down");
    mockResolveConnection.mockImplementation(async () => {
      throw new realResolveConnection.OwnConnectionsUnreadableError();
    });

    await expect(driveAgentRun("arun_own_store_down")).rejects.toThrow(OWN_CONNECTIONS_UNREADABLE_MESSAGE);

    expect(await finishedEvent("arun_own_store_down")).toMatchObject({ status: "failed", reason: "internal" });
  });

  test("a store that cannot be read at a drive ends an own: run as internal under local sign-in", async () => {
    await openOwnRun("arun_own_accounts_down");
    mockAccountAllowsRun.mockImplementation(async () => {
      throw new Error("SQLITE_BUSY");
    });

    await expect(driveAgentRun("arun_own_accounts_down")).rejects.toThrow("SQLITE_BUSY");

    expect(await finishedEvent("arun_own_accounts_down")).toMatchObject({ status: "failed", reason: "internal" });
    expect(mockResolveConnection).not.toHaveBeenCalled();
  });

  test("a seed run reads no account and compares no identity", async () => {
    await openRun("arun_seed_unread");
    // The seed connection resolves to another server than any identity a run could hold, and the run still drives.
    mockResolveConnection.mockImplementation(async () => ({ ...CONNECTION, host: "b.example" }) as DatabaseConnection);

    await driveAgentRun("arun_seed_unread");

    expect(mockAccountAllowsRun).not.toHaveBeenCalled();
    expect(investigationCalls.map((call) => call.runId)).toContain("arun_seed_unread");
  });
});
