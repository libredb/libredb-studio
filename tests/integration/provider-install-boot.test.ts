/**
 * Store mode's boot end to end, short of the registry: a real SQLite server store holding one applied set version, the
 * boot install running a real installer child (the stand-in tests/fixtures/provider-install-boot/copy-installer.mjs,
 * which copies the checkout's bundled @libredb/provider-prometheus, since the real installer reads
 * registry.npmjs.org), then real boot admission over an empty bundled directory and the adopted set, then the replica's
 * report. A second boot of the same replica removes the set the first installed and installs it again with a new child,
 * never adopting it. The real installer is exercised against the registry by the kind run on main only.
 *
 * Needs `bun run bundled:install`, as tests/integration/providers-admit-bundled.test.ts does.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { forgetProvidersDirectory, providersDirectory } from "@/lib/provider-host/providers-dir";
import { installStoredProviderSetAtBoot } from "@/lib/provider-install/boot-install";
import { readNewestSet } from "@/lib/provider-install/newest-set";
import { forgetProviderInstallOutcome, providerInstallOutcome } from "@/lib/provider-install/install-outcome";
import { startProviderReplicaReports } from "@/lib/provider-install/replica-report";
import { providerSetDigest } from "@/lib/provider-install/set";
import { resetShutdownHooks, runShutdownHooks } from "@/lib/shutdown";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { removeScratch, scratchDirectory, writeLock } from "../helpers/provider-artifacts";
import { reportedReplicas } from "../helpers/replica-rows";

const ROOT = path.resolve(import.meta.dir, "..", "..");
const STUB = path.join(ROOT, "tests", "fixtures", "provider-install-boot", "copy-installer.mjs");
const PACKAGE = path.join(ROOT, "distribution", "bundled", "node_modules", "@libredb", "provider-prometheus");
const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "JWT_SECRET",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
];
const scratch = scratchDirectory("libredb-provider-install-boot-");
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

afterAll(async () => {
  await closeStorageProvider();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  forgetProvidersDirectory();
  forgetServerCatalog();
  forgetProviderInstallOutcome();
  resetShutdownHooks();
  removeScratch(scratch);
});

describe("store mode's boot over a real SQLite store and a real installer child", () => {
  test("installs the applied set, admits its engine, reports the replica serving it, and a second boot installs it again", async () => {
    const bundled = path.join(scratch, "bundled");
    const install = path.join(scratch, "install");
    fs.mkdirSync(bundled);
    fs.mkdirSync(install);
    writeLock(bundled, []);
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = path.join(scratch, "store.db");
    process.env.JWT_SECRET = randomUUID() + randomUUID();
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    delete process.env.LIBREDB_PROVIDERS_DIR;
    const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE, "package.json"), "utf8")) as { version: string };
    const document = JSON.stringify({
      schema: "libredb.provider-set/1",
      catalog: { version: "1.1.0", integrity: `sha512-${"A".repeat(86)}==` },
      packages: [{ name: "@libredb/provider-prometheus", version, integrity: `sha512-${"Q".repeat(85)}A==` }],
    });
    const digest = providerSetDigest(JSON.parse(document));
    const store = (await getStorageProvider())!;
    const now = new Date().toISOString();
    await store.writeProviderPlan(
      {
        id: "0".repeat(32),
        baseVersion: 0,
        document,
        digest,
        action: "install",
        subject: `@libredb/provider-prometheus ${version}`,
        report: "{}",
        author: "admin",
        createdAt: now,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      now,
    );
    await store.applyProviderPlan({ id: "0".repeat(32), author: "admin", now });
    const config = { directory: install, grantsFile: null, installer: STUB, bundledDirectory: bundled };
    const logs = [spyOn(logger, "info"), spyOn(logger, "warn"), spyOn(logger, "error")].map((spy) =>
      spy.mockImplementation(() => {}),
    );
    try {
      forgetProvidersDirectory();
      await installStoredProviderSetAtBoot(config, await readNewestSet());
      const directory = path.join(install, os.hostname(), `set-${digest}`);
      expect(providerInstallOutcome()).toMatchObject({ served: { version: 1, digest, directory }, failure: null });
      expect(providersDirectory()).toBe(directory);
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const served = serverEngine("prometheus");
      expect(served.kind === "served" ? served.engine.source.name : served.kind).toBe("@libredb/provider-prometheus");
      startProviderReplicaReports();
      expect(
        (await reportedReplicas(store)).map((row) => [row.replica, row.state, row.runningVersion, row.runningDigest]),
      ).toEqual([[os.hostname(), "serving", 1, digest]]);
      await runShutdownHooks();

      // A second boot of the same replica, as after a container restart on a persistent volume: a new child installs
      // the set again over the removed directory, and only that output is adopted.
      fs.writeFileSync(path.join(directory, "rewritten.js"), "module.exports = 1;\n");
      forgetProvidersDirectory();
      forgetServerCatalog();
      forgetProviderInstallOutcome();
      await installStoredProviderSetAtBoot(config, await readNewestSet());
      expect(providersDirectory()).toBe(directory);
      expect(fs.existsSync(path.join(directory, "rewritten.js"))).toBe(false);
      expect(fs.readFileSync(path.join(install, "runs.log"), "utf8")).toBe(`${directory}\n${directory}\n`);
      expect(fs.readdirSync(path.join(install, os.hostname()))).toEqual([`set-${digest}`]);
    } finally {
      for (const spy of logs) spy.mockRestore();
    }
  });
});
