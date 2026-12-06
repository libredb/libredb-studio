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

import { describe, test, expect, mock, beforeEach, afterEach, afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalWorld } from "@workflow/world-local";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import { AGENT_WORKFLOW_BUDGETS } from "@/lib/agent/execution-policy";
import * as realRunStore from "@/lib/agent/run-store";
import { AgentRunServiceError } from "@/lib/agent/run-service";
import { LLMAuthError, LLMConfigError, LLMRateLimitError } from "@/lib/llm/types";
import {
  ConnectionError,
  DatabaseConfigError,
  type ExecutionProfileDenyCode,
  ExecutionProfileError,
  ProviderTextWithheldError,
  UnknownProviderError,
} from "@/lib/db/errors";
import { assertDatabaseType } from "@/lib/db/type-id";
import { withheldErrorMessage, withheldProviderError } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";
import * as realResolveConnection from "@/lib/seed/resolve-connection";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { seedRolesOf } from "@/lib/seed/roles";
import type { SeedConnection } from "@/lib/seed/types";
import * as realDb from "@/lib/db";
import * as realFactory from "@/lib/db/factory";
import { editorExecutionContext } from "@/lib/api/execution-context";
import type { AgentToolResources } from "@/lib/agent/investigation";
import { TABLE_LABELS } from "../fixtures/provider-labels";
import { servedResolveOver } from "../helpers/served-resolve";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { AgentRunFailureReason, AgentRunWorkflowType } from "@/lib/agent/types";
import type { DatabaseConnection } from "@/lib/types";

const { executionContextFor } = realFactory;

const dataDirs: string[] = [];

function freshDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-"));
  dataDirs.push(dir);
  return dir;
}

// One world for the whole file: `driveAgentRun` opens its own service each call, and
// the run it reads has to be the one the previous call wrote.
const world = createLocalWorld({ dataDir: freshDataDir(), recoverActiveRuns: false });

// Only the fields the composition root reads; the run loop is mocked away here.
const CONNECTION = { id: "seed:sales", name: "Sales", type: "postgres" } as unknown as DatabaseConnection;
const CAPABILITIES = { supportsTransactions: true } as unknown as ProviderCapabilities;

const { SeedConnectionError } = realResolveConnection;
const mockResolveConnection = mock(async () => CONNECTION);
const mockGetCapabilities = mock(() => CAPABILITIES);
// Read from the same provider as the capabilities (#414): the run's declared behaviour
// and its declared vocabulary must not be able to come from two different readings.
const mockGetLabels = mock(() => TABLE_LABELS);
const mockCreateAgentModel = mock(async () => ({ provider: "gemini", modelId: "gemini-3-pro" }));

let investigationCalls: { runId: string; resources: AgentToolResources }[] = [];

const mockRunInvestigation = mock(async (runId: string, options: { resources: AgentToolResources }) => {
  investigationCalls.push({ runId, resources: options.resources });
  return { runId, status: "succeeded", stopReason: "report-composed", turns: 1, text: "" };
});

mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolveConnection,
  resolveServedConnection: servedResolveOver(mockResolveConnection),
}));
// What the run's declarations were read with, so the context they come from can be read back.
const mockReadProviderDeclarations = mock(async (...args: unknown[]) => {
  void args;
  return { capabilities: mockGetCapabilities(), labels: mockGetLabels(), supportsQueryCancel: false };
});
mock.module("@/lib/db", () => ({ ...realDb, readProviderDeclarations: mockReadProviderDeclarations }));
// The profiled seam itself, so what the run's acquirer hands it can be read back.
const mockAcquireExecutionProfileProvider = mock(async (...args: unknown[]) => {
  void args;
  return {} as never;
});
mock.module("@/lib/db/factory", () => ({
  ...realFactory,
  acquireExecutionProfileProvider: mockAcquireExecutionProfileProvider,
}));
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
});

afterEach(() => {
  restoreAgentModel();
});

afterAll(() => {
  for (const dir of dataDirs) fs.rmSync(dir, { recursive: true, force: true });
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

  test("a run on a server-level connection reads the one database it opened on (#1530)", async () => {
    const service = await getAgentRunService();
    await service.start({
      mode: "agent",
      actor: ACTOR,
      connectionId: "seed:sales",
      catalog: "shop",
      objective: "why is checkout slow",
      runId: "arun_catalog",
    });
    expect((await service.status("arun_catalog"))?.record.catalog).toBe("shop");

    await driveAgentRun("arun_catalog");

    // That database's session IS the connection naming it, so the run is a single-database run.
    const { resources } = investigationCalls[investigationCalls.length - 1];
    expect(resources.connection).toEqual({ ...CONNECTION, database: "shop" });
  });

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

  test("scopes the run to its own connection and reaches the database through the profiled seam", async () => {
    await openRun("arun_scope");

    await driveAgentRun("arun_scope");

    const { resources } = investigationCalls[0];
    expect(resources.scope.connectionId).toBe("seed:sales");
    expect(resources.connection).toEqual(CONNECTION);
    expect(resources.capabilities).toEqual(CAPABILITIES);
    // And the provider's own vocabulary beside them (#414), which is what lets the
    // prompt layer name a Redis inventory's rows without asking the connection's type.
    expect(resources.labels).toEqual(TABLE_LABELS);
    // Never the shared writable cache: a provider is acquired for the run's
    // execution profile, which is the only seam the tool layer is allowed to use.
    mockAcquireExecutionProfileProvider.mockClear();
    await resources.acquireProvider(CONNECTION, "agent-operations");
    // With the editor posture the run's persisted actor gets on this connection (non-admin DuckDB file access): it decides
    // only which open single-writer handle an operations acquisition may borrow. A user is denied.
    expect(mockAcquireExecutionProfileProvider).toHaveBeenCalledWith(
      CONNECTION,
      "agent-operations",
      {},
      { allowExternalFileAccess: false },
    );
  });

  test("the drive's acquisitions pass no wait of their own: the open's own deadline bounds them", async () => {
    await openRun("arun_no_wait");
    await driveAgentRun("arun_no_wait");
    const { resources } = investigationCalls[investigationCalls.length - 1];
    mockAcquireExecutionProfileProvider.mockClear();

    await resources.acquireProvider(CONNECTION, "agent-operations");
    await resources.acquireProvider(CONNECTION, "agent-read-only");

    // Four arguments each, and no fifth: the drive has no signal of its own, so a wait would end only where the open's
    // own deadline, its engine's connect budget, already ends it.
    expect(mockAcquireExecutionProfileProvider.mock.calls.map((call) => call.length)).toEqual([4, 4]);
  });

  test("an admin's run on a seed offered to admin and user acquires under the posture a user's run gets", async () => {
    // The drive resolves the run actor's own copy of the seed, which names only the roles that actor holds, so an
    // admin's copy of a seed offered to ["admin", "user"] reads ["admin"]. The acquirer's posture is still the one the
    // operator's roles decide (docs/providers/duckdb.md 3.16), so every run on that seed acquires one handle.
    const warehouse = (roles: string[]): SeedConnection => ({
      id: "warehouse",
      name: "Warehouse",
      type: "duckdb",
      database: "/srv/data/warehouse.duckdb",
      roles,
    });
    async function acquirerPosture(role: "admin" | "user", roles: string[], runId: string): Promise<unknown> {
      const [copy] = filterByRoles([warehouse(roles)], seedRolesOf({ role }));
      if (copy === undefined) throw new Error(`a ${role} run cannot resolve a seed offered to ${roles.join(", ")}`);
      mockResolveConnection.mockImplementation(async () => copy);
      const service = await getAgentRunService();
      await service.start({
        mode: "agent",
        actor: { sessionId: role, role },
        connectionId: "seed:warehouse",
        objective: "which region sells most",
        runId,
      });
      await driveAgentRun(runId);
      const { resources } = investigationCalls[investigationCalls.length - 1];
      mockAcquireExecutionProfileProvider.mockClear();
      await resources.acquireProvider(resources.connection, "agent-read-only");
      return mockAcquireExecutionProfileProvider.mock.calls[0]?.[3];
    }

    try {
      expect(await acquirerPosture("admin", ["admin", "user"], "arun_posture_admin_pair")).toEqual({
        allowExternalFileAccess: false,
      });
      expect(await acquirerPosture("user", ["admin", "user"], "arun_posture_user_pair")).toEqual({
        allowExternalFileAccess: false,
      });
      expect(await acquirerPosture("admin", ["admin"], "arun_posture_admin_only")).toEqual({
        allowExternalFileAccess: true,
      });
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  test("reads the run's declarations from a provider built as an agent-mode handle, never as an editor one", async () => {
    await openRun("arun_declared");
    mockReadProviderDeclarations.mockClear();

    await driveAgentRun("arun_declared");

    // A provider that declares less on an agent-mode handle than on an editor one (a tree whose every level is a
    // withheld value) is grounded on what the handle the run acquires declares, so the walk never lists a level the
    // handle refuses. Every agent profile opens readOnly; the operations context sends no statement. It carries the run
    // actor's editor posture, the one its acquirer gets (tests/isolated/agent-runtime-file-posture.test.ts drives it
    // through the real factory).
    expect(mockReadProviderDeclarations).toHaveBeenCalledTimes(1);
    expect(mockReadProviderDeclarations.mock.calls[0]).toEqual([
      CONNECTION,
      executionContextFor("agent-operations", editorExecutionContext(ACTOR, CONNECTION)),
    ]);
    expect(executionContextFor("agent-operations")).toMatchObject({ readOnly: true, sendsStatements: false });
  });

  test("reads a tunnelled connection's declarations without opening its tunnel (FND-2 slice 5)", async () => {
    await openRun("arun_tunnelled");
    const tunnelled = {
      ...CONNECTION,
      host: "db.internal",
      port: 5432,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "jump", authMethod: "password" },
    } as DatabaseConnection;
    mockResolveConnection.mockImplementation(async () => tunnelled);
    mockReadProviderDeclarations.mockImplementationOnce(realFactory.readProviderDeclarations as never);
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

  test("records refused model credentials as itself", async () => {
    await openRun("arun_badkey");
    mockCreateAgentModel.mockImplementationOnce(async () => {
      throw new LLMAuthError("API key not valid", "gemini");
    });

    await expect(driveAgentRun("arun_badkey")).rejects.toThrow(LLMAuthError);

    expect(await finishedEvent("arun_badkey")).toMatchObject({
      status: "failed",
      reason: "model-unauthorized",
    });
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
    AGENT_CREDENTIAL_NOT_TAKEN: "agent-credential-unusable",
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
      assertDatabaseType("acmefoo");
      return CONNECTION;
    });

    await expect(driveAgentRun("arun_providerunknown")).rejects.toThrow(UnknownProviderError);

    expect(await finishedEvent("arun_providerunknown")).toMatchObject({
      status: "failed",
      reason: "provider-unknown",
    });
  });

  test("does not dress an unrecognised failure up as a specific one", async () => {
    await openRun("arun_odd");
    mockGetCapabilities.mockImplementationOnce(() => {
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

describe("driveAgentRun, a failure whose text carries the connection's credential", () => {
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

  test("a provider constructor error in the drive's capability read is withheld too", async () => {
    await openRun("arun_constructor");
    mockResolveConnection.mockImplementation(async () => credentialed);
    try {
      mockReadProviderDeclarations.mockImplementationOnce(async () => {
        throw new DatabaseConfigError(`bad configuration ${password}`, "postgres");
      });
      const error = await driveAgentRun("arun_constructor").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(ProviderTextWithheldError);
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

  test("under an agent credential, the capability read's echo of the connection's own password is withheld, since that read is built from it", async () => {
    await openRun("arun_ownpassword");
    mockResolveConnection.mockImplementation(
      async () =>
        ({ ...credentialed, agentUser: "agent_reader", agentPassword: crypto.randomUUID() }) as DatabaseConnection,
    );
    try {
      mockReadProviderDeclarations.mockImplementationOnce(async () => {
        throw new ConnectionError(`could not connect with ${password}`, "postgres");
      });
      const error = await driveAgentRun("arun_ownpassword").then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(ProviderTextWithheldError);
      expect((error as Error).message).toBe(withheldErrorMessage("ConnectionError"));
      for (const each of secretForms([password])) expect(String((error as Error).stack)).not.toContain(each);
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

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

  test("under an agent credential, the outcome's scrub covers the capability read's echo of the connection's own password", async () => {
    await openRun("arun_outcome_ownpassword");
    mockResolveConnection.mockImplementation(
      async () =>
        ({ ...credentialed, agentUser: "agent_reader", agentPassword: crypto.randomUUID() }) as DatabaseConnection,
    );
    try {
      mockReadProviderDeclarations.mockImplementationOnce(async () => {
        throw new ConnectionError(`could not connect with ${password}`, "postgres");
      });

      const outcome = await driveAgentRunOutcome("arun_outcome_ownpassword");

      expect(outcome.kind).toBe("failed");
      if (outcome.kind !== "failed") return;
      expect(withheldProviderError(outcome.scrub, outcome.error)).not.toBeNull();
    } finally {
      mockResolveConnection.mockImplementation(async () => CONNECTION);
    }
  });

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

  test("a run that does not exist is thrown, since there is no connection to scrub with", async () => {
    const error = await driveAgentRunOutcome("arun_outcome_none").then(
      () => null,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AgentRunServiceError);
    expect((error as AgentRunServiceError).reasonCode).toBe("RUN_NOT_FOUND");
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
