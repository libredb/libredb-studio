/**
 * The start over a saved choice of engines, its store steps together as register() runs them (src/instrumentation.ts):
 * the newest version read from a real store, admission over two bundled packages and the report of this copy, on SQLite
 * and on LibreDB. The last block holds the bound of the same steps over a store that never answers, on a stepped clock.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog, servedEngines, serverEngine } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { engineChoice, forgetEngineChoice } from "@/lib/provider-host/engine-choice";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { newestSetAtBoot } from "@/lib/provider-install/newest-set";
import { startProviderReplicaReports } from "@/lib/provider-install/replica-report";
import { choiceDocument } from "@/lib/provider-install/set";
import { resetShutdownHooks, runShutdownHooks } from "@/lib/shutdown";
import * as factory from "@/lib/storage/factory";
import { rawManifest } from "../helpers/package-catalog";
import { lockEntryOf, removeScratch, scratchDirectory, writeArtifact, writeLock } from "../helpers/provider-artifacts";
import { reportedReplicas } from "../helpers/replica-rows";
import { steppedClock } from "../helpers/stepped-clock";

const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_LIBREDB_PATH",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "LIBREDB_ENABLED_PROVIDERS",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const scratch = scratchDirectory("libredb-stored-choice-start-");
const logs = (["info", "warn", "error"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));

/** Writes a providers directory of two packages, each of which leaves a file as its code runs, and answers them. */
function twoPackages() {
  const directory = path.join(scratch, `providers-${randomUUID()}`);
  fs.mkdirSync(directory);
  const packages = ["chosen", "left"].map((word) => {
    const id = `acme${word}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const manifest = rawManifest(id);
    const entry = "dist/index.mjs";
    (manifest.runtime as Record<string, unknown>).entry = entry;
    const mark = path.join(scratch, `ran-${id}`);
    const source = [
      `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(mark)}, "");`,
      "const f = () => {};",
      `export default { contract: "0.1", manifest: ${JSON.stringify(manifest)}, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };`,
    ].join("\n");
    const files = { "libredb-provider.json": JSON.stringify(manifest), [entry]: source };
    const pkg = { name: `@acme/provider-${id}`, version: "1.0.0", engines: [id], entry, files };
    writeArtifact(directory, pkg);
    return { id, name: pkg.name, entry: lockEntryOf(directory, pkg), ran: () => fs.existsSync(mark) };
  });
  writeLock(
    directory,
    packages.map(({ entry }) => entry),
  );
  const [chosen, left] = packages as [(typeof packages)[number], (typeof packages)[number]];
  return { directory, chosen, left };
}

beforeEach(async () => {
  await factory.closeStorageProvider();
  for (const key of KEYS) delete process.env[key];
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
  resetShutdownHooks();
});

afterAll(async () => {
  await factory.closeStorageProvider();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  for (const spy of logs) spy.mockRestore();
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
  resetShutdownHooks();
  removeScratch(scratch);
});

/** The steps of the start that have to do with the store, in the order of register(). */
async function start(): Promise<void> {
  const newest = await newestSetAtBoot(false);
  expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS, newest)).toBe(true);
  if (newest !== null) startProviderReplicaReports();
}

describe("a start over a saved choice", () => {
  test.each([
    ["sqlite", "STORAGE_SQLITE_PATH", "store.db"],
    ["libredb", "STORAGE_LIBREDB_PATH", "store.libredb"],
  ])("on %s loads the chosen package alone, and this copy's row holds the version", async (provider, key, file) => {
    const { directory, chosen, left } = twoPackages();
    Object.assign(process.env, {
      STORAGE_PROVIDER: provider,
      [key]: path.join(scratch, file),
      LIBREDB_BUNDLED_PROVIDERS_DIR: directory,
    });
    const store = (await factory.getStorageProvider())!;
    const choice = [chosen, left].map(({ name }) => ({ package: name, inUse: name === chosen.name }));
    const { document, digest } = choiceDocument({ catalog: null, packages: [], choice });
    const now = new Date().toISOString();
    await store.saveProviderSet({
      baseVersion: 0,
      document,
      digest,
      author: "admin",
      action: "choose",
      subject: "1 of 2 engines",
      now,
    });

    await start();

    expect([chosen.ran(), left.ran()]).toEqual([true, false]);
    expect([...servedEngines().keys()]).toEqual([chosen.id]);
    expect(serverEngine(left.id).kind).toBe("not-in-use");
    expect(engineChoice()).toMatchObject({ source: "stored", version: 1, digest, types: [chosen.id] });
    const row = { replica: os.hostname(), state: "serving", runningVersion: 1, runningDigest: digest, detail: null };
    expect(await reportedReplicas(store)).toEqual([expect.objectContaining(row)]);
    await runShutdownHooks();
    expect(await store.listReplicas()).toEqual([expect.objectContaining({ ...row, state: "stopped" })]);
  });
});

describe("a start over a store that never answers", () => {
  test("goes on after 35 seconds with every package, waits for nothing after that, and asks the store no more", async () => {
    const { directory, chosen, left } = twoPackages();
    Object.assign(process.env, { STORAGE_PROVIDER: "postgres", LIBREDB_BUNDLED_PROVIDERS_DIR: directory });
    const store = spyOn(factory, "getStorageProvider").mockImplementation(() => new Promise(() => {}));
    const clock = steppedClock();
    const timers = clock.asTimers();
    try {
      const newest = await clock.until(newestSetAtBoot(false));
      expect([clock.seconds(), clock.waiting(), store.mock.calls.length]).toEqual([35, 0, 1]);
      // From here on the process's own timers run: the import deadline of a package is the only one the start sets.
      timers.restore();
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS, newest)).toBe(true);
      expect(startProviderReplicaReports()).toBeUndefined();
      await new Promise((go) => setImmediate(go));
      expect(store.mock.calls.length).toBe(1);
    } finally {
      timers.restore();
      store.mockRestore();
    }
    expect([chosen.ran(), left.ran()]).toEqual([true, true]);
    expect(engineChoice()).toMatchObject({ source: "store-unreadable", attempts: 1 });
  });
});
