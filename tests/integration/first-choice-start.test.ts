/**
 * The engines a new server begins with: the steps of the start that have to do with the store, as register() runs them,
 * over a store that does not exist, one that does, and a start where something else decides.
 */
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { engineChoice, forgetEngineChoice } from "@/lib/provider-host/engine-choice";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import type { LockEntry } from "@/lib/provider-host/providers-lock-format";
import { firstChoice, prepareFirstChoiceAtBoot } from "@/lib/provider-install/first-choice";
import { newestSetAtBoot } from "@/lib/provider-install/newest-set";
import * as factory from "@/lib/storage/factory";
import { firstVersion, recordFirstVersion } from "@/lib/storage/first-version";
import { packageRow, rawManifest } from "../helpers/package-catalog";
import { lockEntryOf, removeScratch, scratchDirectory, writeArtifact, writeLock } from "../helpers/provider-artifacts";
import { twoPackages } from "../helpers/two-provider-packages";

const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_LIBREDB_PATH",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "LIBREDB_ENABLED_PROVIDERS",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "LIBREDB_PROVIDERS_DIR",
  "SEED_CONFIG_PATH",
  "SEED_DISCOVERY_PATH",
  "SEED_KUBERNETES_DISCOVERY_PATH",
];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const scratch = scratchDirectory("libredb-first-choice-start-");
const logs = (["info", "warn", "error"] as const).map((level) => spyOn(logger, level).mockImplementation(() => {}));

/** The engine of each package the last call of `providers` with its name wrote. */
const ids = new Map<string, string>();

/** A providers directory of packages with one engine each, whose id no other case has: admission takes an id, and a name, once per process. */
function providers(...names: string[]): string {
  const directory = path.join(scratch, `providers-${randomUUID()}`);
  fs.mkdirSync(directory);
  const entry = "dist/index.mjs";
  const entries = names.map((name) => {
    const id = `acme${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    ids.set(name, id);
    const manifest = rawManifest(id);
    (manifest.runtime as Record<string, unknown>).entry = entry;
    const source = `const f = () => {}; export default { contract: "0.1", manifest: ${JSON.stringify(manifest)}, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };\n`;
    const pkg = {
      name,
      version: "1.0.0",
      engines: [id],
      entry,
      files: { "libredb-provider.json": JSON.stringify(manifest), [entry]: source },
    };
    writeArtifact(directory, pkg);
    return lockEntryOf(directory, pkg);
  });
  writeLock(directory, entries);
  return directory;
}

/** Gives the one package of `directory` a grant in its lock entry, which only the operator's lock may hold. */
function grantInLock(directory: string): string {
  const file = path.join(directory, "providers.lock.json");
  const [entry] = JSON.parse(fs.readFileSync(file, "utf8")).entries as LockEntry[];
  const engine = entry!.engines[0]!;
  writeLock(directory, [{ ...entry!, grants: [{ engine, grants: packageRow(entry!, engine, {}).grants }] }]);
  return directory;
}

const LISTED = "@libredb/provider-redis";
const OTHER = "@libredb/provider-kafka";

beforeEach(async () => {
  await factory.closeStorageProvider();
  for (const key of KEYS) delete process.env[key];
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  recordFirstVersion(null);
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
});

afterAll(async () => {
  await factory.closeStorageProvider();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  for (const spy of logs) spy.mockRestore();
  recordFirstVersion(null);
  forgetServerCatalog();
  forgetEngineChoice();
  forgetProvidersDirectory();
  removeScratch(scratch);
});

/** The choices the store holds after the store steps of a start; `admits` also loads the packages, once per case. */
async function start(admits: boolean) {
  await factory.closeStorageProvider();
  recordFirstVersion(null);
  expect(prepareFirstChoiceAtBoot()).toBe(true);
  const newest = await newestSetAtBoot(false);
  if (admits) expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS, newest)).toBe(true);
  const versions = await (await factory.getStorageProvider())!.listProviderSetVersions();
  return versions.map(({ version, author, action, subject }) => [version, author, action, subject]);
}

const FIRST = [[1, "LibreDB Studio", "begin", "first list"]];

describe("a new server", () => {
  test.each([
    ["sqlite", "STORAGE_SQLITE_PATH", "new.db", LISTED],
    ["libredb", "STORAGE_LIBREDB_PATH", "new.libredb", "@libredb/provider-mongodb"],
  ])(
    "on %s begins with the listed engines and the operator's, and keeps its list",
    async (provider, key, file, listed) => {
      const own = `@acme/beside-${provider}`;
      Object.assign(process.env, {
        STORAGE_PROVIDER: provider,
        [key]: path.join(scratch, file),
        LIBREDB_BUNDLED_PROVIDERS_DIR: providers(listed, OTHER),
        LIBREDB_PROVIDERS_DIR: grantInLock(providers(own)),
      });
      expect(await start(true)).toEqual(FIRST);
      expect([...servedEngines().keys()].sort()).toEqual([ids.get(listed)!, ids.get(own)!].sort());
      expect(engineChoice()).toMatchObject({ source: "stored", version: 1 });
      expect(await start(false)).toEqual(FIRST);
    },
  );

  test("whose packages hold none of the list has every engine in use and no list", async () => {
    const { directory } = twoPackages(scratch);
    Object.assign(process.env, {
      STORAGE_PROVIDER: "sqlite",
      STORAGE_SQLITE_PATH: path.join(scratch, "none.db"),
      LIBREDB_BUNDLED_PROVIDERS_DIR: directory,
    });
    expect(await start(true)).toEqual([]);
    expect(engineChoice()).toMatchObject({ source: "none" });
  });

  test.each([
    ["a seed file", { SEED_CONFIG_PATH: "/nowhere/seed.yaml" }],
    ["CapRover discovery", { SEED_DISCOVERY_PATH: "/nowhere/apps.json" }],
    ["Kubernetes discovery", { SEED_KUBERNETES_DISCOVERY_PATH: "/nowhere/k8s.json" }],
    ["the variable", { LIBREDB_ENABLED_PROVIDERS: "postgres" }],
    ["governance", { GOVERNANCE_SOURCE: "postgres" }],
  ])("with %s gets no list, and none once that is gone", async (_what, env) => {
    Object.assign(process.env, {
      STORAGE_PROVIDER: "sqlite",
      STORAGE_SQLITE_PATH: path.join(scratch, `${randomUUID()}.db`),
      LIBREDB_BUNDLED_PROVIDERS_DIR: providers(LISTED, OTHER),
      ...env,
    });
    expect(await start(false)).toEqual([]);
    for (const key of Object.keys(env)) delete process.env[key];
    expect(await start(false)).toEqual([]);
  });

  test.each([
    ["whose lock cannot be read", true, "its bundled providers lock is invalid"],
    ["with no providers directory", false, "no providers directory is set"],
  ])("%s stops before its store exists", (_what, hasDirectory, why) => {
    const file = path.join(scratch, "never.db");
    Object.assign(process.env, { STORAGE_PROVIDER: "sqlite", STORAGE_SQLITE_PATH: file });
    if (hasDirectory) {
      const directory = providers(LISTED);
      fs.writeFileSync(path.join(directory, "providers.lock.json"), "{");
      process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = directory;
    }
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as never);
    const printed = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(prepareFirstChoiceAtBoot()).toBe(false);
      expect(exit.mock.calls).toEqual([[1]]);
      expect(printed.mock.calls.flat().join("\n")).toContain(why);
    } finally {
      exit.mockRestore();
      printed.mockRestore();
    }
    expect([firstVersion(), fs.existsSync(file)]).toEqual([null, false]);
  });
});

test("an operator's package with the name of one of Studio's has Studio's entry", () => {
  const first = firstChoice([LISTED, OTHER], [OTHER, "@acme/own"]);
  expect(JSON.parse(first!.document)).toMatchObject({
    catalog: null,
    packages: [],
    choice: [
      { package: "@acme/own", inUse: true },
      { package: OTHER, inUse: false },
      { package: LISTED, inUse: true },
    ],
  });
});
