/**
 * /api/admin/engines over the server's own dependencies (src/lib/provider-install/engines-dependencies.ts): a real
 * SQLite store, two packages a real start admitted and the operator's seed file. Only getSession is replaced. What the
 * answer says in every state is held by tests/api/admin/engines.test.ts.
 */
import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import * as realAuth from "@/lib/auth";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { decideEngines, forgetEngineChoice, recordEngineChoice } from "@/lib/provider-host/engine-choice";
import { providerPackageStates } from "@/lib/provider-host/package-states";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";
import { newestSetAtBoot } from "@/lib/provider-install/newest-set";
import { resetCache } from "@/lib/seed";
import { resetDiscoveryCache } from "@/lib/seed/discovery-loader";
import { resetKubernetesDiscoveryCache } from "@/lib/seed/kubernetes-discovery-loader";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import type { DatabaseConnection } from "@/lib/types";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";
import { twoPackages } from "../helpers/two-provider-packages";

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => ({ role: "admin", username: "admin" }),
  readSession: async () => ({ kind: "authenticated", session: { role: "admin", username: "admin" } }),
}));

const { GET, POST } = await import("@/app/api/admin/engines/route");

const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "JWT_SECRET",
  "ADMIN_PASSWORD",
  "GOVERNANCE_SOURCE",
  "LIBREDB_DATA_PERSISTENCE",
  "LIBREDB_ENABLED_PROVIDERS",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
  "SEED_CONFIG_PATH",
  "SEED_DISCOVERY_PATH",
  "SEED_KUBERNETES_DISCOVERY_PATH",
];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const scratch = scratchDirectory("libredb-engines-page-");
const logs = (["info", "warn", "error"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));

async function forget(): Promise<void> {
  await closeStorageProvider();
  forgetAuthSecretOrigins();
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
  resetStorageEncryptionKey();
  resetCache();
  resetDiscoveryCache();
  resetKubernetesDiscoveryCache();
}

beforeEach(async () => {
  for (const key of KEYS) delete process.env[key];
  await forget();
});

afterAll(async () => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  for (const spy of logs) spy.mockRestore();
  await forget();
  removeScratch(scratch);
});

/** Starts a server over two packages and a SQLite file of its own, `env` beside them. */
async function start(env: Record<string, string> = {}) {
  const { directory, chosen, left } = twoPackages(scratch);
  Object.assign(process.env, {
    STORAGE_PROVIDER: "sqlite",
    STORAGE_SQLITE_PATH: path.join(scratch, `${randomUUID()}.db`),
    JWT_SECRET: randomUUID() + randomUUID(),
    ADMIN_PASSWORD: randomUUID(),
    LIBREDB_BUNDLED_PROVIDERS_DIR: directory,
    SEED_CONFIG_PATH: path.join(scratch, "no-such-file.yaml"),
    ...env,
  });
  bootstrapAuth();
  expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS, await newestSetAtBoot(false))).toBe(true);
  return { chosen, left, store: (await getStorageProvider())! };
}

const ask = async () => {
  const response = await GET(new Request("http://localhost:3000/api/admin/engines"));
  return { status: response.status, text: await response.text() };
};

describe("GET /api/admin/engines over a real start", () => {
  test("names each connection by four fields, and holds no other value of it", async () => {
    const seeds = path.join(scratch, `${randomUUID()}.yaml`);
    const { chosen, left, store } = await start({ SEED_CONFIG_PATH: seeds });
    const seedSecrets = { host: `${randomUUID()}.example`, user: `u-${randomUUID()}`, password: randomUUID() };
    fs.writeFileSync(
      seeds,
      JSON.stringify({
        version: "1",
        connections: [{ id: "shared", name: "Shared one", type: left.id, roles: ["*"], ...seedSecrets }],
      }),
    );
    const secrets = {
      host: `${randomUUID()}.example`,
      user: `u-${randomUUID()}`,
      password: randomUUID(),
      database: `d-${randomUUID()}`,
      connectionString: `acme://${randomUUID()}:${randomUUID()}@${randomUUID()}.example/x`,
    };
    const connection = { id: "c-1", name: "Orders", type: chosen.id, createdAt: new Date(), port: 48_123, ...secrets };
    await store.setCollection("ann@example.com", "connections", [connection as unknown as DatabaseConnection]);

    const { status, text } = await ask();

    expect(status).toBe(200);
    const body = JSON.parse(text) as EnginesAnswer;
    expect(body.connections).toEqual({
      stored: [{ owner: "ann@example.com", id: "c-1", name: "Orders", engine: chosen.id }],
      unreadable: [],
      seeded: [{ id: "shared", name: "Shared one", engine: left.id }],
      unreadableSources: [],
    });
    for (const value of [...Object.values(secrets), ...Object.values(seedSecrets), "48123", "password", "enc:"]) {
      expect(text).not.toContain(value);
    }
    expect(body).toMatchObject({
      access: { writable: true },
      running: { source: "none" },
      copies: [{ name: os.hostname(), waits: false }],
      generatedSecrets: null,
    });
    expect(body.rows.map((row) => [row.package, row.state, row.proposed])).toEqual(
      [chosen, left].map(({ name }) => [name, "admitted", true]),
    );
  });

  test("says which sources cannot be read, and what a new container does to generated secrets", async () => {
    const seeds = path.join(scratch, `${randomUUID()}.yaml`);
    fs.writeFileSync(seeds, "connections: [");
    const damaged = path.join(scratch, `${randomUUID()}.json`);
    fs.writeFileSync(damaged, "{");
    await start({
      SEED_CONFIG_PATH: seeds,
      SEED_DISCOVERY_PATH: damaged,
      SEED_KUBERNETES_DISCOVERY_PATH: damaged,
      JWT_SECRET: "",
      LIBREDB_DATA_PERSISTENCE: "sometimes",
    });
    const { status, text } = await ask();
    expect(status).toBe(200);
    const body = JSON.parse(text) as EnginesAnswer;
    expect(body.connections.unreadableSources).toEqual(["seeds", "caprover-discovery", "kubernetes-discovery"]);
    expect(body.generatedSecrets).toBe(
      "JWT_SECRET was generated at first boot and the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE holds a value Studio does not know): a new container signs every user out.",
    );
  });

  test("before a start there is nothing to answer from", async () => {
    process.env.STORAGE_PROVIDER = "local";
    expect((await ask()).status).toBe(500);
  });
});

describe("POST /api/admin/engines over a real store", () => {
  const send = (body: unknown) =>
    POST(new Request("http://localhost:3000/api/admin/engines", { method: "POST", body: JSON.stringify(body) }));

  test("of two saves from one version one is written, and the next start takes its engines", async () => {
    const { chosen, left, store } = await start();
    const answers = await Promise.all([chosen, left].map(({ name }) => send({ from: 0, inUse: [name] })));
    expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([200, 409]);
    const winner = answers[0]?.status === 200 ? chosen : left;
    expect(await answers.find(({ status }) => status === 409)?.json()).toMatchObject({
      reason: "choice-moved",
      newest: { version: 1, author: "admin" },
    });
    expect(await store.listProviderSetVersions()).toHaveLength(1);

    // What the next start decides; that it loads those packages alone is in stored-choice-start.test.ts.
    const facts = { listed: null, governed: false, browserStorage: false, newest: await newestSetAtBoot(false) };
    const next = decideEngines(facts)(providerPackageStates());
    expect(next).toMatchObject({ source: "stored", version: 1, types: [winner.id] });
    recordEngineChoice(next);

    const body = JSON.parse((await ask()).text) as EnginesAnswer;
    expect(body).toMatchObject({ running: { source: "stored", version: 1 }, copies: [{ version: 1, waits: false }] });
    expect(body.rows.filter((row) => row.saved).map((row) => row.package)).toEqual([winner.name]);

    expect((await send({ from: 1, restore: 0 })).status).toBe(200);
    expect(JSON.parse((await ask()).text)).toMatchObject({
      newest: 2,
      history: [{ version: 2, from: 0, engines: 2 }, { version: 1 }],
      copies: [{ version: 1, waits: true }],
    });
  });
});
