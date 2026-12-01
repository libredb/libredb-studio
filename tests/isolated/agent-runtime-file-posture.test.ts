/**
 * The run's declaration provider is built under the run actor's file-access posture (FND-2 slice 3).
 *
 * Isolated because it mocks `@/lib/agent/investigation`, which every agent-loop suite imports for real. Unlike
 * tests/isolated/agent-runtime.test.ts, `@/lib/db` is NOT mocked: the drive reaches the real provider factory, which
 * refuses a connection whose posture is denied when it builds the provider of an engine whose record says so. The
 * claim is the legacy path's, since a provider package engine's declarations open nothing, so the engine is the fake
 * legacy provider's (tests/helpers/fake-legacy-provider.ts), mounted through a subclass that states the labels the
 * declaration build reads, and its record is crafted (`craftedCatalog`) to open a local file, read the posture and
 * refuse a denied one with a sentence generated at run time. So an administrator's run on such a file reaches its
 * investigation, and a user's run is refused at the declaration build with the record's own sentence, recorded failed,
 * and no provider is built. The ledger is a real `@workflow/world-local` over a temporary directory; only the ledger
 * world, the connection resolver, the model, the investigation loop and the stand-in's provider module are replaced.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createLocalWorld } from "@workflow/world-local";
import { configureAgentModel, restoreAgentModel } from "../helpers/agent-model-env";
import { AGENT_ENABLED_ENV } from "@/lib/agent/config";
import * as realRunStore from "@/lib/agent/run-store";
import * as realResolve from "@/lib/seed/resolve-connection";
import { forgetStorageLocation } from "@/lib/data-dir";
import { DatabaseConfigError } from "@/lib/db/errors";
import type { DatabaseConnection } from "@/lib/types";
import { servedResolveOver } from "../helpers/served-resolve";
import { FakeLegacyProvider, LEGACY_STAND_IN } from "../helpers/fake-legacy-provider";
import { craftedCatalog, withCatalog } from "../helpers/package-catalog";
import { TABLE_LABELS } from "../fixtures/provider-labels";

/** The crafted record's refusal of a denied posture, generated at run time. */
const DENIED = `denied-${randomUUID()}`;

/** The fake legacy provider with the labels the declaration build reads, counting the providers built. */
class LabelledFake extends FakeLegacyProvider {
  static built = 0;
  constructor(config: ConstructorParameters<typeof FakeLegacyProvider>[0]) {
    super(config);
    LabelledFake.built += 1;
  }
  getLabels() {
    return TABLE_LABELS;
  }
}
mock.module(LEGACY_STAND_IN.module, () => ({
  [LEGACY_STAND_IN.exportName]: LabelledFake,
  [LEGACY_STAND_IN.buildName]: (connection: ConstructorParameters<typeof FakeLegacyProvider>[0]) =>
    new LabelledFake(connection),
}));

/** The stand-in's record, crafted to open a local file, read the run actor's posture and refuse a denied one. */
const CRAFTED = craftedCatalog({
  [LEGACY_STAND_IN.type]: { opensLocalFile: true, readsFileAccessPosture: true, deniedFileAccessRefusal: DENIED },
});

const work = fs.mkdtempSync(path.join(os.tmpdir(), "agent-runtime-file-posture-"));
const previousStoragePath = process.env.STORAGE_SQLITE_PATH;
process.env.STORAGE_SQLITE_PATH = path.join(work, "data", "libredb-storage.db");
forgetStorageLocation();

const world = createLocalWorld({ dataDir: path.join(work, "ledger"), recoverActiveRuns: false });
const file = path.join(work, "app.db");
fs.writeFileSync(file, "");
const CONNECTION = {
  id: "seed:app",
  name: "App",
  type: LEGACY_STAND_IN.type,
  database: file,
} as unknown as DatabaseConnection;

let investigated: string[] = [];
mock.module("@/lib/agent/run-store", () => ({ ...realRunStore, resolveAgentLedgerWorld: async () => world }));
mock.module("@/lib/seed/resolve-connection", () => ({
  ...realResolve,
  resolveServedConnection: servedResolveOver(async () => CONNECTION),
}));
mock.module("@/lib/agent/model-adapter", () => ({
  createAgentModel: async () => ({ provider: "gemini", modelId: "gemini-3-pro" }),
}));
mock.module("@/lib/agent/investigation", () => ({
  runInvestigation: async (runId: string) => {
    investigated.push(runId);
    return { runId, status: "succeeded", stopReason: "report-composed", turns: 1, text: "" };
  },
}));

const { driveAgentRun, getAgentRunService } = await import("@/lib/agent/runtime");

async function openRun(runId: string, role: "admin" | "user", mode: "agent" | "planning"): Promise<void> {
  const service = await getAgentRunService();
  await service.start({
    mode,
    actor: { sessionId: role, role },
    connectionId: "seed:app",
    objective: "count rows",
    runId,
  });
}

beforeEach(() => {
  delete process.env[AGENT_ENABLED_ENV];
  configureAgentModel();
  investigated = [];
  LabelledFake.built = 0;
});

afterAll(() => {
  restoreAgentModel();
  if (previousStoragePath === undefined) delete process.env.STORAGE_SQLITE_PATH;
  else process.env.STORAGE_SQLITE_PATH = previousStoragePath;
  forgetStorageLocation();
  fs.rmSync(work, { recursive: true, force: true });
});

for (const mode of ["agent", "planning"] as const) {
  test(`an administrator's ${mode} run on a file of an engine whose record refuses a denied posture reaches its investigation`, async () => {
    const runId = `arun_file_admin_${mode}`;
    await withCatalog(CRAFTED, async () => {
      await openRun(runId, "admin", mode);
      await driveAgentRun(runId);
    });

    expect(investigated).toEqual([runId]);
    expect(LabelledFake.built).toBeGreaterThan(0);
  });

  test(`a user's ${mode} run on such a file is refused at the declaration build with its record's own sentence`, async () => {
    const runId = `arun_file_user_${mode}`;
    const refused = await withCatalog(CRAFTED, async () => {
      await openRun(runId, "user", mode);
      return driveAgentRun(runId).then(
        () => null,
        (error: unknown) => error,
      );
    });

    expect(refused).toBeInstanceOf(DatabaseConfigError);
    expect((refused as Error).message).toBe(DENIED);
    expect(LabelledFake.built).toBe(0);
    expect(investigated).toEqual([]);
    const status = await (await getAgentRunService()).status(runId);
    expect((status?.record as unknown as { status?: unknown } | undefined)?.status).toBe("failed");
  });
}
