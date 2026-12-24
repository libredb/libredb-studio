/**
 * A question keeps the model configuration it began with: the window it is fitted to, the server and the model of every
 * request, and the key that is taken out of the text of a failure, also when the settings change while it runs. A switch
 * that an administrator turns off ends it all the same.
 *
 * The composition root, the run loop, the ledger and the model adapter are the real ones, over two stand-in model
 * servers. Isolated because it replaces the ledger's world, the resolve of the run's connection and the opening of its sessions, which
 * other suites import for real.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rowsSource } from "@libredb/provider-sdk/calls";
import { persistedRunFacts } from "@/lib/agent/agent-manifest";
import { AGENT_ENABLED_ENV, getAgentRuntimeConfig } from "@/lib/agent/config";
import { connectionIdentity, fingerprintInventory, forgetHeldSnapshots } from "@/lib/agent/context-snapshot";
import { servedAvailabilityTables } from "@/lib/agent/languages/server";
import type { AgentGoalVerifierId } from "@/lib/agent/goal-verifier";
import * as realRunSessions from "@/lib/agent/run-sessions";
import * as realRunStore from "@/lib/agent/run-store";
import type { AgentRunEvent } from "@/lib/agent/types";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import * as realEditorProvider from "@/lib/api/editor-provider";
import * as realAccounts from "@/lib/local-accounts";
import { logger } from "@/lib/logger";
import { isOwnConnectionId } from "@/lib/own-connections/vocabulary";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import * as realResolveConnection from "@/lib/seed/resolve-connection";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { workflowAvailability } from "../helpers/bundled-agent-registry";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";
import { ledgerFolder, localWorldAt, releaseLedgerFolders } from "../helpers/local-world";
import { type PlantedRun, packageEngineRun } from "../helpers/planted-sql-overlay";
import { rankingSchema } from "../helpers/schema-ranking";
import { servedResolveOver } from "../helpers/served-resolve";
import { type StandInModelServer, startStandInModelServer } from "../helpers/stand-in-model-server";
import { NOTHING_FOR_THE_AGENT, useStoredSettings } from "../helpers/stored-settings";

const world = localWorldAt(ledgerFolder("agent-drive-model-config-"));
/** The connection of the run. A case about a person's own one gives it another id. */
const CONNECTION = { id: "seed:orders", name: "Orders", createdAt: new Date(0) };

let postgres: EngineRecord;
let planted: PlantedRun;
/** What happens between the build of the model and the first read of its window, set by a case. */
let whenSessionsAreMade = (): void => {};

mock.module("@/lib/agent/run-store", () => ({
  ...realRunStore,
  resolveAgentLedgerWorld: async (toEndQuestions?: boolean) => {
    if (getAgentRuntimeConfig(toEndQuestions).enabled) return world;
    throw new realRunStore.AgentRunStoreError("RUNTIME_DISABLED", "the ledger is closed");
  },
}));
mock.module("@/lib/local-accounts", () => ({ ...realAccounts, accountAllowsRun: async () => true }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolveConnection,
  resolveServedConnection: servedResolveOver(async () => planted.context.connection),
}));
mock.module("@/lib/api/editor-provider", () => ({
  ...realEditorProvider,
  readOnlyStatementSession: () => planted.context.sessions.readOnlyStatements(),
  // The three targets of a metadata session, each opened when it is asked for.
  readOnlyMetadataSession: async () => {
    const { sessions } = planted.context;
    return {
      get tree() {
        return sessions.metadataTree();
      },
      get monitoring() {
        return sessions.monitoring();
      },
      get composed() {
        return sessions.composedStatements();
      },
    };
  },
}));
// Taken once, since the import reads the replacement as soon as there is one.
const { runSessions } = realRunSessions;
mock.module("@/lib/agent/run-sessions", () => ({
  ...realRunSessions,
  runSessions: (...run: Parameters<typeof runSessions>) => {
    whenSessionsAreMade();
    return runSessions(...run);
  },
}));

const { driveAgentRun, getAgentRunService } = await import("@/lib/agent/runtime");

let first: StandInModelServer;
let second: StandInModelServer;
let firstKey = "";

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(await servingCommittedPackagesWithFunctions("provider-postgres"));
  postgres = servedEngineRecord("postgres");
});
afterAll(async () => {
  forgetHostCore();
  forgetServerCatalog();
  expect(await releaseLedgerFolders()).toEqual([]);
});

beforeEach(async () => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  forgetHeldSnapshots();
  first = await startStandInModelServer({ model: "first-model", window: 32_768 });
  second = await startStandInModelServer({ model: "second-model", window: 65_536 });
  firstKey = `sk-${randomUUID()}`;
  configure(first, firstKey);
  plant();
  whenSessionsAreMade = () => {};
});
afterEach(async () => {
  restoreAgentModel();
  await Promise.all([first.stop(), second.stop()]);
});

/** What a statement of the run does to the settings before it is answered, and how many were sent. */
let whenRead = (): void => {};
let reads = 0;

/** Opens the connection of the run on the engine, under its id. */
function plant(): void {
  reads = 0;
  whenRead = () => {};
  planted = packageEngineRun(postgres, {
    mode: "agent",
    statementLanguage: "sql",
    connection: CONNECTION,
    answer: async () => {
      reads += 1;
      whenRead();
      return {
        results: [rowsSource([{ name: "id", type: "int4" }], [[1]])],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      };
    },
  });
}

function configure(server: StandInModelServer, key: string): void {
  process.env.LLM_PROVIDER = "custom";
  process.env.LLM_MODEL = server.model;
  process.env.LLM_API_URL = server.baseUrl;
  process.env.LLM_API_KEY = key;
}

async function openRun({
  knowsSchema = true,
  verifier,
}: { knowsSchema?: boolean; verifier?: AgentGoalVerifierId } = {}) {
  const availability = workflowAvailability("agent", "investigation", postgres, servedAvailabilityTables());
  if (!availability.open) throw new Error("the run does not open");
  const { runId } = await (
    await getAgentRunService()
  ).start({
    mode: "agent",
    workflowType: "investigation",
    ...persistedRunFacts("agent", postgres.id, availability),
    ...(verifier === undefined ? {} : { verifier }),
    actor: { sessionId: "ada", role: "user" },
    connectionId: CONNECTION.id,
    ...(isOwnConnectionId(CONNECTION.id)
      ? { connectionIdentity: connectionIdentity(planted.context.connection, postgres.connection.agentIdentityFields) }
      : {}),
    objective: "How many orders are open?",
  });
  if (!knowsSchema) return runId;
  const { kinds, objects } = rankingSchema("gitlab");
  const inventory = { kinds, objects: objects.slice(0, 5) };
  const fingerprint = fingerprintInventory(inventory);
  await new realRunStore.AgentRunStore({ world }).appendEvent(runId, {
    kind: "context-captured",
    atMs: 1,
    fingerprint,
    tableCount: inventory.objects.length,
    snapshot: { ...inventory, connectionId: CONNECTION.id, capturedAtMs: 1, fingerprint },
  });
  return runId;
}

/** Drives a run to its failure, and answers what was recorded, thrown and logged, as the start route logs it. */
async function driveToFailure() {
  const runId = await openRun();
  const lines: string[] = [];
  const print = (...parts: unknown[]) => void lines.push(parts.map(String).join(" "));
  const spies = (["log", "info", "warn", "error"] as const).map((level) => spyOn(console, level));
  for (const spy of spies) spy.mockImplementation(print);
  let thrown: unknown;
  try {
    await driveAgentRun(runId).catch((error: unknown) => {
      thrown = error;
      logger.error("Agent run drive ended in failure", error, { runId });
    });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  const record = (await (await getAgentRunService()).status(runId))?.record;
  return { thrown, log: lines.join("\n"), events: record?.events ?? [], ledger: JSON.stringify(record) };
}

const eventOf = <K extends AgentRunEvent["kind"]>(events: readonly AgentRunEvent[], kind: K) =>
  events.find((event): event is Extract<AgentRunEvent, { kind: K }> => event.kind === kind);

describe("a question whose settings became unknown before it is driven", () => {
  test.each(["LLM_CONTEXT_WINDOW", "LIBREDB_AGENT_ENABLED"] as const)(
    "is recorded as a failure of Studio, and no model server is asked: %s",
    async (name) => {
      const sentence = unknownSettingSentence(name, "refused");
      const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, [name]: { unknown: "refused" } });
      try {
        const { thrown, log, events } = await driveToFailure();

        const ending = eventOf(events, "run-finished");
        expect(ending).toMatchObject({ status: "failed", reason: "internal" });
        expect(ending?.modelError).toBeUndefined();
        expect((thrown as Error).message).toBe(sentence);
        // The panel sends the reader to the log, also where the caller of the drive writes no line of its own.
        expect(log.split("\n").filter((line) => line.includes("cannot be driven"))).toEqual([
          expect.stringContaining(sentence),
        ]);
        expect(log).not.toContain("model-unavailable");
        expect([...first.asked, ...second.asked]).toEqual([]);
      } finally {
        remove();
      }
    },
  );
});

describe("a run that another drive holds, when a second drive finds the model settings unknown", () => {
  const unknown = { ...NOTHING_FOR_THE_AGENT, LLM_CONTEXT_WINDOW: { unknown: "refused" } } as const;
  const sentence = unknownSettingSentence("LLM_CONTEXT_WINDOW", "refused");
  const endings = async (runId: string) =>
    (await (await getAgentRunService()).status(runId))?.record.events.filter(({ kind }) => kind === "run-finished");

  test("in this process it goes on, and is recorded once, as succeeded", async () => {
    const runId = await openRun();
    let remove = useStoredSettings(NOTHING_FOR_THE_AGENT);
    let refused: Promise<unknown> = Promise.resolve(null);
    try {
      first.play(() => {
        if (first.turns.length > 1) return { text: "One order is open." };
        remove();
        remove = useStoredSettings(unknown);
        refused = driveAgentRun(runId).catch((error: unknown) => error);
        return { ...READ, delayMs: 400 };
      });

      const result = await driveAgentRun(runId);

      expect(await refused).toMatchObject({ message: sentence });
      expect(result.status).toBe("succeeded");
      expect(await endings(runId)).toMatchObject([{ status: "succeeded" }]);
    } finally {
      remove();
    }
  });

  test("in another process it is left alone while its claim is fresh, and ended once after that", async () => {
    const runId = await openRun();
    const remove = useStoredSettings(unknown);
    try {
      const store = new realRunStore.AgentRunStore({ world });
      await store.tryClaimDrive(runId, "elsewhere", Date.now() + 60_000);
      const warned = spyOn(logger, "warn");
      try {
        await expect(driveAgentRun(runId)).rejects.toThrow(sentence);
        // Nothing in the ledger tells of this failure, so the log does.
        expect(warned.mock.calls.filter(([line]) => line.includes("not recorded"))).toEqual([
          [expect.any(String), { route: "agent/runtime", runId, reason: "internal" }],
        ]);
      } finally {
        warned.mockRestore();
      }
      expect(await endings(runId)).toEqual([]);

      await store.releaseDrive(runId, "elsewhere");
      await expect(driveAgentRun(runId)).rejects.toThrow(sentence);
      await expect(driveAgentRun(runId)).rejects.toThrow();
      expect(await endings(runId)).toMatchObject([{ status: "failed", reason: "internal" }]);
      expect(first.asked).toEqual([]);
    } finally {
      remove();
    }
  });
});

describe("the claim of a drive that failed", () => {
  test("is free again where the run was paused meanwhile and its failure could not be recorded", async () => {
    const runId = await openRun();
    const service = await getAgentRunService();
    await service.markRunning(runId);
    await service.pause(runId);
    const remove = useStoredSettings({ ...NOTHING_FOR_THE_AGENT, LLM_CONTEXT_WINDOW: { unknown: "refused" } });
    try {
      await expect(driveAgentRun(runId)).rejects.toThrow(unknownSettingSentence("LLM_CONTEXT_WINDOW", "refused"));
    } finally {
      remove();
    }
    await service.unpause(runId);
    first.play(() => ({ text: "One order is open." }));

    expect((await driveAgentRun(runId)).status).toBe("succeeded");
  });

  test("does not keep the failure from the ledger where its release could not be written", async () => {
    const write = world.streams.write.bind(world.streams);
    let lost = 0;
    const streams = spyOn(world.streams, "write").mockImplementation(async (...args) => {
      if (lost === 0 && String(args[2]).includes('"drive-released"')) {
        lost += 1;
        throw new Error("the disk is full");
      }
      return write(...args);
    });
    first.play(() => ({ status: 401, body: { error: { message: "Wrong key." } } }));
    try {
      const { events } = await driveToFailure();
      expect(lost).toBe(1);
      expect(events.filter(({ kind }) => kind === "run-finished")).toMatchObject([
        { status: "failed", reason: "model-unauthorized" },
      ]);
    } finally {
      streams.mockRestore();
    }
  });
});

const READ = { toolCalls: [{ name: "run_read_query", arguments: { sql: "SELECT 1 AS id", rationale: "a look" } }] };

describe("a question whose model settings change while it runs", () => {
  test.each([
    ["before its window is read", "sessions"],
    ["between its first and its second request", "first answer"],
  ] as const)("keeps the configuration it began with: %s", async (_, moment) => {
    const change = () => {
      configure(second, `sk-${randomUUID()}`);
      process.env.LLM_CONTEXT_WINDOW = "20000";
    };
    if (moment === "sessions") whenSessionsAreMade = change;
    first.play(() => {
      if (first.turns.length === 1) {
        if (moment === "first answer") change();
        return READ;
      }
      return { status: 400, body: { error: { message: `Refused for ${firstKey}`, code: "refused" } } };
    });

    const { thrown, log, events, ledger } = await driveToFailure();

    expect(process.env.LLM_MODEL).toBe(second.model);
    expect(eventOf(events, "driver-resolved")).toMatchObject({
      modelId: first.model,
      window: { total: 32_768, basis: "served" },
    });
    expect(first.turns.length).toBeGreaterThan(1);
    expect(new Set(first.turns.map(({ body }) => body.model))).toEqual(new Set([first.model]));
    expect(second.asked).toEqual([]);

    const withheld = expect.stringContaining("contained the key of the model server");
    expect(eventOf(events, "run-finished")).toMatchObject({
      status: "failed",
      reason: "model-unavailable",
      modelError: { status: 400, code: "refused", message: withheld },
    });
    expect((thrown as Error).message).toEqual(withheld);
    // The line of the mapped failure and the caller's own line.
    expect(log).toContain("LLMError mapped to model-unavailable");
    expect(log).toContain("Agent run drive ended in failure");
    for (const text of [ledger, log, String(thrown)]) expect(text).not.toContain(firstKey);
  });

  test("takes out the start of the first key where the server masked the rest", async () => {
    const start = firstKey.slice(0, 10);
    first.play(() => {
      configure(second, `sk-${randomUUID()}`);
      return { status: 400, body: { error: { message: `Refused for ${start}... Check it.` } } };
    });

    const { thrown, log, events, ledger } = await driveToFailure();

    expect(eventOf(events, "run-finished")?.modelError?.message).toBe("Refused for *** Check it.");
    for (const text of [ledger, log, String(thrown)]) expect(text).not.toContain(start);
  });

  test("the address of the model's server is on no line of the ledger and of the log", async () => {
    first.play(() => ({ status: 400, body: { error: { message: "Refused." } } }));

    const { log, events, ledger } = await driveToFailure();

    expect(eventOf(events, "run-finished")?.modelError?.message).toBe("Refused.");
    const { host } = new URL(first.baseUrl);
    expect(ledger).not.toContain(host);
    expect(log).not.toContain(host);
  });
});

describe.each([
  ["seed:orders", "LIBREDB_AGENT_ENABLED", "agent-switched-off"],
  ["own:orders", "LIBREDB_AGENT_ENABLED", "agent-switched-off"],
  ["own:orders", "LIBREDB_AI_ON_USER_CONNECTIONS", "own-connections-switched-off"],
] as const)("a question on %s when an administrator changes %s", (connectionId, name, stopReason) => {
  const NAMES = ["STORAGE_PROVIDER", "ALLOW_CUSTOM_CONNECTIONS", "LIBREDB_AI_ON_USER_CONNECTIONS"] as const;
  const saved = NAMES.map((setting) => [setting, process.env[setting]] as const);
  let stored: Record<string, string | null | { readonly unknown: "refused" }> = {};
  let remove = () => {};
  let switchOff = () => {};

  beforeEach(() => {
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.ALLOW_CUSTOM_CONNECTIONS = "true";
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
    CONNECTION.id = connectionId;
    plant();
    stored = { ...NOTHING_FOR_THE_AGENT, LIBREDB_AI_ON_USER_CONNECTIONS: "true" };
    remove = useStoredSettings(stored);
    switchOff = () => {
      stored[name] = "false";
    };
  });
  afterEach(() => {
    remove();
    CONNECTION.id = "seed:orders";
    for (const [setting, value] of saved) {
      if (value === undefined) delete process.env[setting];
      else process.env[setting] = value;
    }
  });

  const recordOf = async (runId: string) => (await (await getAgentRunService(true)).status(runId))?.record;
  const ended = async (runId: string) => {
    const result = await driveAgentRun(runId);
    const record = await recordOf(runId);
    const endings = record?.events.filter(({ kind }) => kind === "run-finished");
    expect(result).toMatchObject({ status: "failed", stopReason });
    expect(record?.status).toBe("failed");
    expect(endings).toEqual([expect.objectContaining({ status: "failed", stopReason })]);
    expect(endings?.[0]).not.toHaveProperty("reason");
  };

  test("ends before its next statement", async () => {
    first.play(() => {
      switchOff();
      return READ;
    });
    await ended(await openRun());
    expect(first.turns).toHaveLength(1);
    expect(reads).toBe(0);
  });

  test("ends before the next statement of the same turn, and before its next request", async () => {
    whenRead = switchOff;
    const other = { ...READ.toolCalls[0], arguments: { sql: "SELECT 2 AS id", rationale: "another look" } };
    first.play(() => ({ toolCalls: [...READ.toolCalls, other] }));
    await ended(await openRun());
    expect(first.turns).toHaveLength(1);
    expect(reads).toBe(1);
  });

  test("keeps the report that was being composed", async () => {
    const claims = [{ claim: "One order is open.", evidence: [{ source: "artifact", correlationId: "r1" }] }];
    first.play(() => {
      if (first.turns.length === 1) return READ;
      switchOff();
      return { toolCalls: [{ name: "compose_report", arguments: { claims } }] };
    });
    const runId = await openRun({ verifier: "agent-investigation.1" });
    expect(await driveAgentRun(runId)).toMatchObject({ status: "succeeded", stopReason: "report-composed" });
    expect(first.turns).toHaveLength(2);
  });

  test("ends before its first request where the switch goes off while the schema is read", async () => {
    const opened = mock(async () => {
      switchOff();
      throw new Error("not read");
    });
    planted = {
      ...planted,
      context: { ...planted.context, sessions: { ...planted.context.sessions, readOnlyStatements: opened } },
    };
    await ended(await openRun({ knowsSchema: false }));
    expect(opened).toHaveBeenCalled();
    expect(first.turns).toEqual([]);
  });

  test("does not stay queued where its drive finds the switch off", async () => {
    const runId = await openRun();
    switchOff();
    await ended(runId);
    expect(first.asked).toEqual([]);
    expect(reads).toBe(0);
    expect(eventOf((await recordOf(runId))?.events ?? [], "run-finished")).not.toHaveProperty("goalVerdict");
  });

  test("is left to the drive that holds it", async () => {
    const runId = await openRun();
    const store = new realRunStore.AgentRunStore({ world });
    await store.tryClaimDrive(runId, "elsewhere", Date.now() + 60_000);
    switchOff();
    await expect(driveAgentRun(runId)).rejects.toMatchObject({ reasonCode: "RUN_ALREADY_DRIVEN" });
    expect((await recordOf(runId))?.status).toBe("queued");
  });

  test("is free for the next drive where its ending could not be written, as of a paused run", async () => {
    const runId = await openRun();
    const service = await getAgentRunService();
    await service.markRunning(runId);
    await service.pause(runId);
    switchOff();
    await expect(driveAgentRun(runId)).rejects.toThrow();
    expect((await recordOf(runId))?.status).toBe("paused");

    stored[name] = "true";
    await service.unpause(runId);
    first.play(() => ({ text: "One order is open." }));
    expect((await driveAgentRun(runId)).status).toBe("succeeded");
  });

  test("ends as stopped where Stop was asked before its drive found the switch off", async () => {
    const runId = await openRun();
    const service = await getAgentRunService();
    await service.markRunning(runId);
    await service.cancel(runId, { sessionId: "ada", role: "user" });
    switchOff();
    expect(await driveAgentRun(runId)).toMatchObject({ status: "cancelled", stopReason: "cancelled" });
    expect(first.asked).toEqual([]);
  });

  test("ends as stopped where Stop was asked as well", async () => {
    const runId = await openRun();
    const service = await getAgentRunService();
    let stopped: Promise<unknown> = Promise.resolve();
    first.play(() => {
      switchOff();
      stopped = service.cancel(runId, { sessionId: "ada", role: "user" });
      return { ...READ, delayMs: 200 };
    });
    expect(await driveAgentRun(runId)).toMatchObject({ status: "cancelled", stopReason: "cancelled" });
    await stopped;
  });

  test("goes on while the value is not known, and none begins", async () => {
    const forget = () => {
      stored[name] = { unknown: "refused" };
    };
    first.play(() => {
      forget();
      return first.turns.length === 1 ? READ : { text: "One order is open." };
    });
    expect(await driveAgentRun(await openRun())).toMatchObject({ status: "succeeded" });
    expect(reads).toBe(1);

    stored[name] = "true";
    const next = await openRun();
    const asked = first.asked.length;
    forget();
    await expect(driveAgentRun(next)).rejects.toThrow(unknownSettingSentence(name, "refused"));
    expect(eventOf((await recordOf(next))?.events ?? [], "run-finished")).toMatchObject({
      status: "failed",
      reason: "internal",
    });
    expect(first.asked).toHaveLength(asked);
  });
});

test("a question does not stay queued where its drive finds no model set up", async () => {
  const runId = await openRun();
  for (const name of ["LLM_PROVIDER", "LLM_MODEL", "LLM_API_URL", "LLM_API_KEY"]) delete process.env[name];
  await expect(driveAgentRun(runId)).rejects.toThrow();
  const record = (await (await getAgentRunService(true)).status(runId))?.record;
  expect(eventOf(record?.events ?? [], "run-finished")).toMatchObject({
    status: "failed",
    reason: "model-unavailable",
  });
});
