import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { register } from "@/instrumentation";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetEgressDecision } from "@/lib/db/egress-decision";
import { forgetTrustMaterial } from "@/lib/db/trust-material";
import * as cutRequest from "@/lib/cut-request";
import * as dataDir from "@/lib/data-dir";
import { forgetStorageLocation } from "@/lib/data-dir";
import { logger } from "@/lib/logger";
import { cancelCall, endScopeCall, transactionCall } from "@/lib/provider-host/core/console";
import { forgetHostCore, HostCoreBootOrderError, hostCore } from "@/lib/provider-host/instance";
import { forgetServerCatalog, serverCatalogInstalled } from "@/lib/db/server-catalog";
import * as governanceConfig from "@/lib/governance/config";
import * as governancePreflight from "@/lib/governance/preflight";
import * as governanceStart from "@/lib/governance/start";
import * as startupBanner from "@/lib/startup-banner";
import * as boot from "@/lib/provider-host/boot";
import * as declaredSamples from "@/lib/provider-host/declared-samples";
import * as providersDir from "@/lib/provider-host/providers-dir";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import * as bootInstall from "@/lib/provider-install/boot-install";
import * as firstChoice from "@/lib/provider-install/first-choice";
import * as newestSet from "@/lib/provider-install/newest-set";
import type { NewestSet } from "@/lib/provider-install/stored-set";
import * as replicaReport from "@/lib/provider-install/replica-report";
import * as resealAtBoot from "@/lib/storage/reseal-at-boot";
import * as maskingPolicyService from "@/lib/masking-policy-service";
import * as resumeSweep from "@/lib/agent/resume-sweep";
import * as storedSettings from "@/lib/settings/stored";
import { installedStoredSettings, installStoredSettings } from "@/lib/settings/stored";
import * as storageFactory from "@/lib/storage/factory";
import { closeStorageProvider } from "@/lib/storage/factory";
import { getPendingSeeds, getUnavailableSamples } from "@/lib/seed";
import * as samples from "@/lib/seed/samples";
import { getSampleSeedState, resetSampleSeedStates, unavailableSentence } from "@/lib/seed/samples";
import * as authBootstrap from "@/lib/auth-bootstrap";
import * as shutdownHandler from "@/lib/shutdown-handler";
import { installShutdownHandler, resetShutdownHandler } from "@/lib/shutdown-handler";
import * as uncaughtException from "@/lib/uncaught-exception";
import {
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_NAME,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  PLANTED_SAMPLE_SWITCH,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  type PlantedDeclaredSample,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_NAME,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
  SECOND_SAMPLE_SWITCH,
} from "../helpers/planted-declared-sample";
import { installUncaughtExceptionExit, resetUncaughtExceptionExit } from "@/lib/uncaught-exception";
import { writeLock } from "../helpers/provider-artifacts";
import { shutdownStandIn } from "../helpers/shutdown-stand-in";
import { standInProcess } from "../helpers/uncaught-exception-stand-in";

/*
  A sample path that runs through a regular file is a path the admission cannot check on POSIX, which reports it as
  ENOTDIR, so the sample is refused target-unreadable. Windows reports the same path as absent (ENOENT), so the
  admission lets it through and its copy fails at the mkdir instead, as copy-failed with EEXIST. Both are a failed
  sample listed unavailable with its reason and code while the rest goes on, which is what the test below holds.
*/
const UNCHECKABLE_PATH =
  process.platform === "win32"
    ? ({ reason: "copy-failed", code: "EEXIST" } as const)
    : ({ reason: "target-unreadable", code: "ENOTDIR" } as const);

const ENV_KEYS = [
  "NEXT_RUNTIME",
  PLANTED_SAMPLE_SWITCH,
  PLANTED_SAMPLE_PATH,
  SECOND_SAMPLE_SWITCH,
  SECOND_SAMPLE_PATH,
  "LIBREDB_ENABLED_PROVIDERS",
  "STORAGE_SQLITE_PATH",
  "LIBREDB_PROVIDERS_DIR",
  "LIBREDB_BUNDLED_PROVIDERS_DIR",
  "JWT_SECRET",
  "ADMIN_PASSWORD",
  "AUTH_BOOTSTRAP",
  "LIBREDB_NO_BANNER",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "NODE_EXTRA_CA_CERTS",
  "MASKING_POLICY_PATH",
  "DB_HTTP_BLOCK_PRIVATE_HOSTS",
  "LIBREDB_RUN_CONFIRMATION",
  "LIBREDB_ADMIN_FILE_ACCESS",
  "LIBREDB_STORED_SETTINGS",
  "NEXT_MANUAL_SIG_HANDLE",
  "STORAGE_ENCRYPTION_RESEAL",
  "STORAGE_ENCRYPTION_REQUIRE_V2",
  "STORAGE_PROVIDER",
  "STORAGE_LEGACY_OWNER_PROOF",
  "STORAGE_POSTGRES_URL",
  "LIBREDB_PROVIDER_INSTALL",
  "LIBREDB_PROVIDER_INSTALL_DIR",
  "LIBREDB_PROVIDER_GRANTS_FILE",
  "LIBREDB_PROVIDER_INSTALLER",
];

/** Sets NODE_ENV, or removes it for `undefined`; the env typings declare it read-only. */
function setNodeEnv(value: string | undefined): void {
  const env = process.env as Record<string, string | undefined>;
  if (value === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = value;
}

/** The planted declared sample has no seed state: register() never started seeding. */
function noSampleStarted(): boolean {
  return getSampleSeedState(PLANTED_SAMPLE_SEED_ID) === undefined;
}

/** Whether a host core is installed in this process. */
function hostInstalled(): boolean {
  try {
    hostCore();
    return true;
  } catch (error) {
    if (error instanceof HostCoreBootOrderError) return false;
    throw error;
  }
}

/** The samples seed fire-and-forget; poll for their observable effects. */
async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("control 0.6: instrumentation register()", () => {
  let orig: Record<string, string | undefined>;
  let tmpDir: string;
  /**
   * The two samples bundled packages declare, which register() is handed as it reads its bundled packages' samples
   * (tests/helpers/planted-declared-sample.ts): no provider package is admitted in this file, so the read is answered
   * with them.
   */
  let planted: PlantedDeclaredSample;
  let second: PlantedDeclaredSample;
  let handedPlanted: { mockRestore(): void };
  /** Studio's bundled providers directory for every boot below: its lock lists no package. */
  let bundledDir: string;

  beforeEach(() => {
    orig = {};
    for (const key of ENV_KEYS) {
      orig[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "instrumentation-"));
    process.env.STORAGE_SQLITE_PATH = path.join(tmpDir, "libredb-storage.db");
    // A boot with no providers directory set is refused, so each boot below reads a bundled directory whose lock lists
    // no package; it is a directory of its own, so tmpDir holds only what register() writes.
    bundledDir = fs.mkdtempSync(path.join(os.tmpdir(), "instrumentation-bundled-"));
    writeLock(bundledDir, []);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundledDir;
    // Keep the boot banner out of the test output; the banner tests below opt
    // back in explicitly.
    process.env.LIBREDB_NO_BANNER = "1";
    // Its artifact is a directory of its own: tmpDir holds only what register() writes.
    planted = plantDeclaredSample(fs.mkdtempSync(path.join(os.tmpdir(), "instrumentation-artifact-")));
    second = plantSecondDeclaredSample(fs.mkdtempSync(path.join(os.tmpdir(), "instrumentation-second-artifact-")));
    handedPlanted = spyOn(declaredSamples, "bundledPackageSamples").mockImplementation(() => ({
      declared: [planted.declared, second.declared],
      refused: new Map(),
    }));
    resetSampleSeedStates();
    // register() takes the egress decision and Studio's storage location and reads the trust material once per
    // process; forgotten here, each boot below takes them as a new one.
    forgetEgressDecision();
    forgetTrustMaterial();
    forgetStorageLocation();
    forgetProvidersDirectory();
    // register() installs the provider host core and the server's engine catalog once per process; forgotten here,
    // each boot below installs its own.
    forgetHostCore();
    forgetServerCatalog();
    // register() installs the uncaught-exception exit once per process; installed on a stand-in here first, its own
    // install attaches nothing, so no test in this file binds the real process.exit. The tests about that install
    // reset this one first.
    installUncaughtExceptionExit(standInProcess());
    // The same for the shutdown handler, so no test in this file attaches a real SIGTERM or SIGINT listener; the tests
    // about that install reset this one first.
    installShutdownHandler(shutdownStandIn(), "nextjs");
  });

  afterEach(async () => {
    // Drain the fire-and-forget copies before anything they read is taken away.
    //
    // register() returns while the sample copies are still running, and not
    // every test above awaits them. A copy logs when it lands, so a later
    // test's logger spy would catch a line no call of its own produced:
    // measured on 2026-09-17 as a red Windows leg (CI run 35172616920) where a
    // copy's completion line reached the fast-path test, which asserts exactly
    // that no such info line appears.
    //
    // Draining on pendingSeeds is enough to contain the log: the sample
    // service sets each terminal state and logs in the same synchronous step,
    // so an empty list means every line has already been emitted into the
    // test that started it. The cleanup runs in `finally`, because a drain
    // that times out must not leave the next test to fail on this one's env
    // and state.
    try {
      await waitFor(() => getPendingSeeds().length === 0);
    } finally {
      for (const key of ENV_KEYS) {
        if (orig[key] === undefined) delete process.env[key];
        else process.env[key] = orig[key];
      }
      handedPlanted.mockRestore();
      fs.rmSync(planted.declared.artifact, { recursive: true, force: true });
      fs.rmSync(second.declared.artifact, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(bundledDir, { recursive: true, force: true });
      resetSampleSeedStates();
      forgetEgressDecision();
      forgetTrustMaterial();
      forgetStorageLocation();
      forgetProvidersDirectory();
      forgetHostCore();
      forgetServerCatalog();
      installStoredSettings(null);
      resetUncaughtExceptionExit();
      resetShutdownHandler();
    }
  });

  /**
   * Runs `body` with the uncaught-exception exit forgotten and process.exit replaced by a recorder, so register()
   * installs the exit on the real process without binding the real process.exit. `added()` lists the
   * uncaughtException listeners attached since the start; they are removed afterwards, and the exit forgotten again.
   */
  async function withRecordedExit(
    body: (added: () => NodeJS.UncaughtExceptionListener[]) => Promise<void>,
  ): Promise<{ exits: Array<number | undefined>; added: NodeJS.UncaughtExceptionListener[] }> {
    resetUncaughtExceptionExit();
    const before = process.listeners("uncaughtException");
    const added = () => process.listeners("uncaughtException").filter((listener) => !before.includes(listener));
    const originalExit = process.exit;
    const exits: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exits.push(code);
    }) as unknown as typeof process.exit;
    let attached: NodeJS.UncaughtExceptionListener[] = [];
    try {
      await body(added);
    } finally {
      attached = added();
      for (const listener of attached) process.removeListener("uncaughtException", listener);
      process.exit = originalExit;
      resetUncaughtExceptionExit();
    }
    return { exits, added: attached };
  }

  /**
   * Runs `body` with the shutdown handler forgotten and process.exit replaced by a recorder, so register() installs the
   * handler on the real process without binding the real process.exit. It answers the SIGTERM and SIGINT listeners
   * attached meanwhile, which are removed afterwards, and the handler forgotten again.
   */
  async function withSignalListeners(
    body: (added: () => number) => Promise<void>,
  ): Promise<{ exits: Array<number | undefined>; sigterm: number; sigint: number }> {
    resetShutdownHandler();
    const sigtermBefore = process.listeners("SIGTERM");
    const sigintBefore = process.listeners("SIGINT");
    const addedTerm = () => process.listeners("SIGTERM").filter((listener) => !sigtermBefore.includes(listener));
    const addedInt = () => process.listeners("SIGINT").filter((listener) => !sigintBefore.includes(listener));
    const originalExit = process.exit;
    const exits: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exits.push(code);
    }) as unknown as typeof process.exit;
    let sigterm = 0;
    let sigint = 0;
    try {
      await body(() => addedTerm().length + addedInt().length);
    } finally {
      const term = addedTerm();
      const int = addedInt();
      sigterm = term.length;
      sigint = int.length;
      for (const listener of term) process.removeListener("SIGTERM", listener);
      for (const listener of int) process.removeListener("SIGINT", listener);
      process.exit = originalExit;
      resetShutdownHandler();
    }
    return { exits, sigterm, sigint };
  }

  /** The environment of a boot over a server store, with nothing else to do. */
  function serverStore(): void {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
  }

  /** Takes the read of the provider set and the report of this copy away, for a start over a store that is not about them. */
  function storeNotAsked(): { restore(): void } {
    const newest = spyOn(newestSet, "newestSetAtBoot").mockImplementation(async () => ({ kind: "none" }));
    const reports = spyOn(replicaReport, "startProviderReplicaReports").mockImplementation(() => {});
    return {
      restore() {
        newest.mockRestore();
        reports.mockRestore();
      },
    };
  }

  test("does nothing outside the nodejs runtime, and attaches no uncaught-exception exit", async () => {
    process.env.NEXT_RUNTIME = "edge";

    const { exits, added } = await withRecordedExit(() => register());

    expect(process.env.JWT_SECRET).toBeUndefined();
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);
    expect(added).toEqual([]);
    expect(exits).toEqual([]);
  });

  test("does nothing outside the nodejs runtime, and attaches no shutdown handler", async () => {
    process.env.NEXT_RUNTIME = "edge";

    const { exits, sigterm, sigint } = await withSignalListeners(() => register());

    expect([sigterm, sigint]).toEqual([0, 0]);
    expect(exits).toEqual([]);
  });

  test("register() installs the shutdown handler once, and before the auth bootstrap", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = "x".repeat(32);
    const listenersAtBootstrap: number[] = [];
    const installedCores: unknown[] = [];
    let realBootstrap = true;
    const bootstrap = spyOn(authBootstrap, "bootstrapAuth");
    try {
      const { exits, sigterm, sigint } = await withSignalListeners(async (added) => {
        bootstrap.mockImplementation(() => {
          listenersAtBootstrap.push(added());
          realBootstrap = false;
        });
        await register();
        installedCores.push(hostCore());
        // A second register() in one process installs from the same composition root, which keeps the first core.
        await register();
        installedCores.push(hostCore());
      });

      expect(realBootstrap).toBe(false);
      expect(listenersAtBootstrap).toEqual([2, 2]);
      expect([sigterm, sigint]).toEqual([1, 1]);
      expect(exits).toEqual([]);
      expect(installedCores).toHaveLength(2);
      expect(installedCores[1]).toBe(installedCores[0]);
    } finally {
      bootstrap.mockRestore();
    }
  });

  test.each([
    ["true", "studio"],
    ["", "nextjs"],
    [undefined, "nextjs"],
  ] as const)(
    "with NEXT_MANUAL_SIG_HANDLE=%p register() installs the uncaught-exception exit, then the guard of cut requests, then the shutdown handler for owner %s on the process, then bootstraps auth",
    async (value, owner) => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.AUTH_BOOTSTRAP = "off";
      process.env[SECOND_SAMPLE_SWITCH] = "false";
      process.env[PLANTED_SAMPLE_SWITCH] = "false";
      process.env.JWT_SECRET = "x".repeat(32);
      if (value !== undefined) process.env.NEXT_MANUAL_SIG_HANDLE = value;
      const order: string[] = [];
      const readOwner = shutdownHandler.exitOwnerAtBoot;
      const spies = [
        // This file runs under Bun, where `true` refuses the boot: read the variable as on Node.js, where it is served.
        spyOn(shutdownHandler, "exitOwnerAtBoot").mockImplementation(() => readOwner({ node: "24.22.1" })),
        spyOn(uncaughtException, "installUncaughtExceptionExit").mockImplementation(() => {
          order.push("uncaught-exception exit");
        }),
        spyOn(cutRequest, "guardCutRequests").mockImplementation(() => {
          order.push("cut-request guard");
        }),
        spyOn(shutdownHandler, "installShutdownHandler").mockImplementation(() => {
          order.push("shutdown handler");
        }),
        spyOn(authBootstrap, "bootstrapAuth").mockImplementation(() => {
          order.push("auth bootstrap");
        }),
      ];
      try {
        await register();

        expect(order).toEqual(["uncaught-exception exit", "cut-request guard", "shutdown handler", "auth bootstrap"]);
        expect(shutdownHandler.installShutdownHandler).toHaveBeenCalledWith(process, owner);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    },
  );

  test("register() takes Studio's storage location after the shutdown handler and before the auth bootstrap", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = "x".repeat(32);
    const order: string[] = [];
    const readOwner = shutdownHandler.exitOwnerAtBoot;
    const takeLocation = dataDir.storageLocation;
    const spies = [
      // This file runs under Bun, where `true` refuses the boot: read the variable as on Node.js, where it is served.
      spyOn(shutdownHandler, "exitOwnerAtBoot").mockImplementation(() => readOwner({ node: "24.22.1" })),
      spyOn(shutdownHandler, "installShutdownHandler").mockImplementation(() => {
        order.push("shutdown handler");
      }),
      spyOn(dataDir, "storageLocation").mockImplementation(() => {
        order.push("storage location");
        return takeLocation();
      }),
      spyOn(authBootstrap, "bootstrapAuth").mockImplementation(() => {
        order.push("auth bootstrap");
      }),
    ];
    try {
      await register();
      expect(order.slice(0, 3)).toEqual(["shutdown handler", "storage location", "auth bootstrap"]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("register() takes the bundled and the operator's providers directories after Studio's storage location and before the auth bootstrap", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = "x".repeat(32);
    const order: string[] = [];
    const takeLocation = dataDir.storageLocation;
    const takeProviders = providersDir.providersDirectory;
    const takeBundled = providersDir.bundledProvidersDirectory;
    const spies = [
      spyOn(dataDir, "storageLocation").mockImplementation(() => {
        order.push("storage location");
        return takeLocation();
      }),
      spyOn(providersDir, "providersDirectory").mockImplementation(() => {
        order.push("providers directory");
        return takeProviders();
      }),
      spyOn(providersDir, "bundledProvidersDirectory").mockImplementation(() => {
        order.push("bundled providers directory");
        return takeBundled();
      }),
      spyOn(authBootstrap, "bootstrapAuth").mockImplementation(() => {
        order.push("auth bootstrap");
      }),
    ];
    try {
      await register();
      expect(order.slice(0, 4)).toEqual([
        "storage location",
        "bundled providers directory",
        "providers directory",
        "auth bootstrap",
      ]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("register() refuses a NEXT_MANUAL_SIG_HANDLE that is neither empty nor true, before installing the handler", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.NEXT_MANUAL_SIG_HANDLE = "1";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const bootstrap = spyOn(authBootstrap, "bootstrapAuth");
    let banner = "";
    try {
      const { exits, sigterm, sigint } = await withSignalListeners(() => register());
      banner = errorSpy.mock.calls.flat().join("\n");

      expect(exits).toEqual([1]);
      expect([sigterm, sigint]).toEqual([0, 0]);
      expect(bootstrap).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      bootstrap.mockRestore();
    }
    expect(banner).toContain('NEXT_MANUAL_SIG_HANDLE is set to "1"');
    expect(noSampleStarted()).toBe(true);
  });

  test.each(["production", "development"])(
    "installs the uncaught-exception exit on the process once, however often register() runs (NODE_ENV=%s)",
    async (nodeEnv) => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.AUTH_BOOTSTRAP = "off";
      process.env[SECOND_SAMPLE_SWITCH] = "false";
      process.env[PLANTED_SAMPLE_SWITCH] = "false";
      // A secret the auth preflight accepts, so a production boot runs to the end and only the exit is under test.
      process.env.JWT_SECRET = "x".repeat(32);
      const savedNodeEnv = process.env.NODE_ENV;
      const rejectionsBefore = process.listeners("unhandledRejection");
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      let rejectionsAfter: NodeJS.UnhandledRejectionListener[] = [];
      const installedCores: unknown[] = [];
      try {
        const { exits, added } = await withRecordedExit(async (addedSoFar) => {
          setNodeEnv(nodeEnv);
          await register();
          installedCores.push(hostCore());
          // A second register() in one process installs from the same composition root, which keeps the first core.
          await register();
          installedCores.push(hostCore());
          rejectionsAfter = process.listeners("unhandledRejection");
          // What an uncaught exception does: Node.js calls the listener with the error.
          for (const listener of addedSoFar()) listener(new TypeError("boom"), "uncaughtException");
        });

        expect(added).toHaveLength(1);
        expect(exits).toEqual([70]);
        expect(rejectionsAfter).toEqual(rejectionsBefore);
        expect(installedCores).toHaveLength(2);
        expect(installedCores[1]).toBe(installedCores[0]);
      } finally {
        setNodeEnv(savedNodeEnv);
        errorSpy.mockRestore();
      }
    },
  );

  test("register() installs the provider host core once, after the boot checks", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    const installedAtReseal: boolean[] = [];
    const reseal = spyOn(resealAtBoot, "resealStoreAtBoot").mockImplementation(async () => {
      installedAtReseal.push(hostInstalled());
      return true;
    });
    try {
      await register();
    } finally {
      reseal.mockRestore();
    }

    // The re-seal runs after boot admission, which the host core precedes.
    expect(installedAtReseal).toEqual([true]);
    const core = hostCore();
    expect(Object.keys(core).sort()).toEqual([
      "agentReadingCall",
      "answerBudget",
      "cancelCall",
      "contentCall",
      "descriptions",
      "editCall",
      "endScopeCall",
      "executeCall",
      "healthCall",
      "keyScanCall",
      "maintenancePreviewCall",
      "maintenanceRunCall",
      "panelCall",
      "poolStatsCall",
      "rowBudget",
      "sourceCall",
      "testConnectionCheckCall",
      "transactionCall",
      "treeCall",
      "uploadCall",
    ]);
    expect(core.cancelCall).toBe(cancelCall);
    expect(core.endScopeCall).toBe(endScopeCall);
    expect(core.transactionCall).toBe(transactionCall);
    expect(Object.isFrozen(core)).toBe(true);
  });

  test("the credential re-seal runs after provider admission", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    const events: string[] = [];
    const original = boot.admitProvidersAtBoot;
    const admit = spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools) => {
      const admitted = await original(moduleMcpTools);
      events.push("admitted");
      return admitted;
    });
    // The re-seal classifies each stored connection by its engine's record, so the catalog is installed when it runs.
    const reseal = spyOn(resealAtBoot, "resealStoreAtBoot").mockImplementation(async () => {
      events.push(`re-seal, catalog ${serverCatalogInstalled() ? "installed" : "absent"}`);
      return true;
    });
    try {
      await register();
    } finally {
      admit.mockRestore();
      reseal.mockRestore();
    }

    expect(events).toEqual(["admitted", "re-seal, catalog installed"]);
  });

  test("register() runs the governance catalog check after provider admission and before the credential re-seal and governance", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    const events: string[] = [];
    const original = boot.admitProvidersAtBoot;
    const admit = spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools) => {
      const admitted = await original(moduleMcpTools);
      events.push("admitted");
      return admitted;
    });
    // The check reads the allow list and the metadata endpoint opt-ins against the installed catalog.
    const check = spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => {
      events.push(`catalog check, catalog ${serverCatalogInstalled() ? "installed" : "absent"}`);
      return true;
    });
    const reseal = spyOn(resealAtBoot, "resealStoreAtBoot").mockImplementation(async () => {
      events.push("re-seal");
      return true;
    });
    const banner = spyOn(startupBanner, "printStartupBanner").mockImplementation(() => {
      events.push("banner");
    });
    try {
      await register();
    } finally {
      admit.mockRestore();
      check.mockRestore();
      reseal.mockRestore();
      banner.mockRestore();
    }

    expect(events).toEqual(["admitted", "catalog check, catalog installed", "re-seal", "banner"]);
  });

  test("a governance catalog check that refuses stops register before the re-seal, governance, the banner and the samples", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    const check = spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => false);
    const reseal = spyOn(resealAtBoot, "resealStoreAtBoot");
    const governance = spyOn(governanceConfig, "governanceEnabled");
    const banner = spyOn(startupBanner, "printStartupBanner");
    try {
      await register();
      expect(check).toHaveBeenCalledTimes(1);
      expect(reseal).not.toHaveBeenCalled();
      // The env preflight, the first list, the read of the store and the choice of the engines in use each read it once;
      // the governance start never does.
      expect(governance).toHaveBeenCalledTimes(4);
      expect(banner).not.toHaveBeenCalled();
    } finally {
      check.mockRestore();
      reseal.mockRestore();
      governance.mockRestore();
      banner.mockRestore();
    }
    expect(serverCatalogInstalled()).toBe(true);
    expect(noSampleStarted()).toBe(true);
  });

  test("a boot a check refuses installs no host core", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.NEXT_MANUAL_SIG_HANDLE = "1";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { exits } = await withSignalListeners(() => register());

      expect(exits).toEqual([1]);
    } finally {
      errorSpy.mockRestore();
    }
    expect(hostInstalled()).toBe(false);
    expect(() => hostCore()).toThrow(HostCoreBootOrderError);
  });

  test("register() refuses an unknown LIBREDB_PROVIDER_INSTALL among the preflights, before the host core", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env.LIBREDB_PROVIDER_INSTALL = "values";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const install = spyOn(bootInstall, "installStoredProviderSetAtBoot");
    try {
      const { exits } = await withSignalListeners(() => register());
      expect(exits).toEqual([1]);
      expect(errorSpy.mock.calls.flat().join("\n")).toContain("LIBREDB_PROVIDER_INSTALL is invalid");
      expect(install).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      install.mockRestore();
    }
    expect(hostInstalled()).toBe(false);
  });

  test("register() refuses a STORAGE_LEGACY_OWNER_PROOF that cannot be used, before the host core", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env.STORAGE_LEGACY_OWNER_PROOF = "username";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { exits } = await withSignalListeners(() => register());
      expect(exits).toEqual([1]);
      expect(errorSpy.mock.calls.flat().join("\n")).toContain("STORAGE_LEGACY_OWNER_PROOF cannot be used");
    } finally {
      errorSpy.mockRestore();
    }
    expect(hostInstalled()).toBe(false);
  });

  test("register() refuses a STORAGE_POSTGRES_URL TLS setting Studio does not take with the auth preflight, before the later checks and the host core", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env.STORAGE_PROVIDER = "postgres";
    process.env.STORAGE_POSTGRES_URL = "postgresql://studio:s3cr3t-pw@db.example.com:5432/app?sslmode=prefer";
    // Later checks that would refuse too, so the banner shows which one ran first.
    process.env.STORAGE_LEGACY_OWNER_PROOF = "username";
    process.env.LIBREDB_PROVIDER_INSTALL = "values";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { exits } = await withSignalListeners(() => register());
      const printed = errorSpy.mock.calls.flat().join("\n");
      expect(exits).toEqual([1]);
      expect(printed).toContain("STORAGE_POSTGRES_URL sets sslmode=prefer, which Studio does not take");
      expect(printed).not.toContain("STORAGE_LEGACY_OWNER_PROOF");
      expect(printed).not.toContain("LIBREDB_PROVIDER_INSTALL");
      expect(printed).not.toContain("s3cr3t-pw");
    } finally {
      errorSpy.mockRestore();
    }
    expect(hostInstalled()).toBe(false);
  });

  test("in store mode register() reads the newest set once and installs it after the host core and before admission, and starts the replica reports after admission", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    const installDir = path.join(tmpDir, "install");
    fs.mkdirSync(installDir);
    const installer = path.join(tmpDir, "providers-install.mjs");
    fs.writeFileSync(installer, "");
    fs.writeFileSync(path.join(tmpDir, "providers-admit.mjs"), "");
    process.env.LIBREDB_PROVIDER_INSTALL = "store";
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.LIBREDB_PROVIDER_INSTALL_DIR = installDir;
    process.env.LIBREDB_PROVIDER_INSTALLER = installer;
    const events: string[] = [];
    const handed: unknown[] = [];
    const asked: boolean[] = [];
    const decidedWith: unknown[] = [];
    const read = { kind: "none" } as const;
    const newest = spyOn(newestSet, "newestSetAtBoot").mockImplementation(async (isInstallerOn) => {
      asked.push(isInstallerOn);
      events.push(`newest set, host core ${hostInstalled() ? "installed" : "absent"}`);
      return read;
    });
    const install = spyOn(bootInstall, "installStoredProviderSetAtBoot").mockImplementation(async (...given) => {
      handed.push(given);
      events.push(`install, host core ${hostInstalled() ? "installed" : "absent"}`);
    });
    const original = boot.admitProvidersAtBoot;
    const admit = spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools, newestRead) => {
      events.push("admit");
      decidedWith.push(newestRead);
      return await original(moduleMcpTools, newestRead);
    });
    const reports = spyOn(replicaReport, "startProviderReplicaReports").mockImplementation(() => {
      events.push(`reports, catalog ${serverCatalogInstalled() ? "installed" : "absent"}`);
    });
    const check = spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => {
      events.push("governance catalog check");
      return true;
    });
    try {
      await register();
    } finally {
      newest.mockRestore();
      install.mockRestore();
      admit.mockRestore();
      reports.mockRestore();
      check.mockRestore();
      await closeStorageProvider();
    }
    expect(events).toEqual([
      "newest set, host core installed",
      "install, host core installed",
      "admit",
      "reports, catalog installed",
      "governance catalog check",
    ]);
    expect(handed).toEqual([
      [{ directory: installDir, grantsFile: null, installer, bundledDirectory: bundledDir }, read],
    ]);
    // Asked once, for the installer and the choice of engines together.
    expect([asked, decidedWith]).toEqual([[true], [read]]);
  });

  test.each([
    ["makes the first list ready before it asks the store", true, ["first list", "newest set"]],
    ["asks no store where the locks that list needs stop the start", false, ["first list"]],
  ])("register() %s", async (_what, goesOn, steps) => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    const events: string[] = [];
    const spies = [
      spyOn(firstChoice, "prepareFirstChoiceAtBoot").mockImplementation(() => {
        events.push("first list");
        return goesOn;
      }),
      spyOn(newestSet, "newestSetAtBoot").mockImplementation(async () => {
        events.push("newest set");
        return null as unknown as NewestSet;
      }),
      spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => false),
    ];
    try {
      await register();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(events).toEqual(steps);
    expect(serverCatalogInstalled()).toBe(goesOn);
  });

  /** The steps of a start with the installer off, each a stand-in but admission, and what each was asked. */
  async function startWithoutInstaller(answer: NewestSet | null) {
    const events: string[] = [];
    const original = boot.admitProvidersAtBoot;
    const spies = [
      spyOn(newestSet, "newestSetAtBoot").mockImplementation(async (isInstallerOn) => {
        events.push(`newest set, installer ${isInstallerOn ? "on" : "off"}`);
        // Null is an answer with the installer off alone.
        return answer as NewestSet;
      }),
      spyOn(bootInstall, "installStoredProviderSetAtBoot").mockImplementation(async () => {
        events.push("install");
      }),
      spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools, newest) => {
        events.push(newest === answer ? "admit with the answer" : "admit");
        return await original(moduleMcpTools, newest);
      }),
      spyOn(replicaReport, "startProviderReplicaReports").mockImplementation(() => {
        events.push(`reports, catalog ${serverCatalogInstalled() ? "installed" : "absent"}`);
      }),
    ];
    try {
      await register();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return events;
  }

  test("with the switch off register() installs nothing, and reports this copy only where the start asked the store", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    expect(await startWithoutInstaller(null)).toEqual(["newest set, installer off", "admit with the answer"]);
    forgetServerCatalog();
    forgetHostCore();
    expect(await startWithoutInstaller({ kind: "none" })).toEqual([
      "newest set, installer off",
      "admit with the answer",
      "reports, catalog installed",
    ]);
  });

  test.each([
    ["the variable", { LIBREDB_ENABLED_PROVIDERS: "acmeone" }],
    ["governance", { GOVERNANCE_SOURCE: "postgres" }],
    ["browser storage", { STORAGE_PROVIDER: "local" }],
  ])("register() touches no store before the re-seal where %s decides the engines in use", async (_, environment) => {
    serverStore();
    Object.assign(process.env, environment);
    const store = spyOn(storageFactory, "getStorageProvider").mockImplementation(async () => null);
    const spies = [
      spyOn(governancePreflight, "verifyGovernanceEnvAtBoot").mockImplementation(() => true),
      // The check governance refuses a start with, and the last step before the re-seal.
      spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => false),
      spyOn(logger, "error").mockImplementation(() => {}),
    ];
    try {
      await register();
      expect(serverCatalogInstalled()).toBe(true);
      expect(store).not.toHaveBeenCalled();
    } finally {
      for (const spy of [...spies, store]) spy.mockRestore();
    }
  });

  test("register() admits providers once, after the host core and before governance and the samples", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    process.env.JWT_SECRET = randomUUID();
    const events: string[] = [];
    const original = boot.admitProvidersAtBoot;
    const handed: unknown[] = [];
    const admit = spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools) => {
      events.push(`admit, host core ${hostInstalled() ? "installed" : "absent"}`);
      handed.push(moduleMcpTools);
      return await original(moduleMcpTools);
    });
    // The governance preflight reads governanceEnabled too, so the governance start is marked where it reads it again.
    const governance = spyOn(governanceConfig, "governanceEnabled").mockImplementation(() => {
      events.push("governance");
      return false;
    });
    const banner = spyOn(startupBanner, "printStartupBanner").mockImplementation(() => {
      events.push("banner");
    });
    const seeding = spyOn(samples, "startSampleSeeding").mockImplementation(async () => {
      events.push("samples");
    });
    try {
      await register();
      expect(serverCatalogInstalled()).toBe(true);
      await register();
    } finally {
      admit.mockRestore();
      governance.mockRestore();
      banner.mockRestore();
      seeding.mockRestore();
    }
    // After the host core and the boot checks (the governance preflight reads governanceEnabled first), and right
    // before the choice of the engines in use, which admission reads it for, the governance catalog check, the stored
    // settings and the governance start, which each read it once, the banner and the samples.
    const admitted = events.indexOf("admit, host core installed");
    expect(admitted).toBeGreaterThan(0);
    expect(events.slice(admitted, admitted + 6)).toEqual([
      "admit, host core installed",
      "governance",
      "governance",
      "governance",
      "governance",
      "banner",
    ]);
    expect(events.indexOf("samples")).toBeGreaterThan(admitted + 5);
    // The second register() reaches admission, which reads nothing once a catalog is installed.
    expect(events.filter((event) => event.startsWith("admit")).length).toBe(2);
    expect(serverCatalogInstalled()).toBe(true);
    // Each call hands the module languages' MCP tools, the list the catalog's set rules read, by identity.
    expect(handed).toEqual([MODULE_MCP_TOOLS, MODULE_MCP_TOOLS]);
    for (const list of handed) expect(list).toBe(MODULE_MCP_TOOLS);
  });

  test("register() hands the sample service the samples its bundled packages declare, read after admission", async () => {
    // This case answers the read itself, so the file's planted answer is taken away first.
    handedPlanted.mockRestore();
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    const events: string[] = [];
    const original = boot.admitProvidersAtBoot;
    const admit = spyOn(boot, "admitProvidersAtBoot").mockImplementation(async (moduleMcpTools) => {
      const admitted = await original(moduleMcpTools);
      events.push("admitted");
      return admitted;
    });
    const planted: samples.PackageSamples = {
      declared: [],
      refused: new Map([["acmeinstrumented", ["PROVIDER_LOAD_FAILED"]]]),
    };
    const read = spyOn(declaredSamples, "bundledPackageSamples").mockImplementation(() => {
      events.push(`read, catalog ${serverCatalogInstalled() ? "installed" : "absent"}`);
      return planted;
    });
    const handed: unknown[][] = [];
    const seeding = spyOn(samples, "startSampleSeeding").mockImplementation(async (...args: unknown[]) => {
      events.push("samples");
      handed.push(args);
    });
    try {
      await register();
    } finally {
      admit.mockRestore();
      read.mockRestore();
      seeding.mockRestore();
    }
    expect(events).toEqual(["admitted", "read, catalog installed", "samples"]);
    expect(handed).toHaveLength(1);
    expect(handed[0]?.[0]).toBe(planted);
  });

  test("a boot a check refuses admits no provider", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.NEXT_MANUAL_SIG_HANDLE = "1";
    const admit = spyOn(boot, "admitProvidersAtBoot");
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { exits } = await withSignalListeners(() => register());
      expect(exits).toEqual([1]);
      expect(admit).not.toHaveBeenCalled();
    } finally {
      admit.mockRestore();
      errorSpy.mockRestore();
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a providers lock that cannot be read stops register before governance, the banner and the samples", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    process.env.LIBREDB_PROVIDERS_DIR = path.join(tmpDir, "no-providers-here");
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    const printed = spyOn(startupBanner, "printStartupBanner");
    let banner = "";
    let output = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
      expect(printed).not.toHaveBeenCalled();
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
      printed.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LibreDB Studio cannot start: its providers lock is invalid");
    expect(banner).toContain("the providers directory does not exist");
    expect(noSampleStarted()).toBe(true);
    expect(output).not.toContain("Star the project");
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a boot with no providers directory set stops register before governance, the banner and the samples", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    delete process.env.LIBREDB_PROVIDERS_DIR;
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    const printed = spyOn(startupBanner, "printStartupBanner");
    const governance = spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot");
    const reseal = spyOn(resealAtBoot, "resealStoreAtBoot");
    let banner = "";
    let output = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
      expect([printed, governance, reseal].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
      printed.mockRestore();
      governance.mockRestore();
      reseal.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LibreDB Studio cannot start: no providers directory is set, so it would serve no engine");
    expect(banner).toContain("LIBREDB_BUNDLED_PROVIDERS_DIR names the providers/ directory beside server.js");
    expect(noSampleStarted()).toBe(true);
    expect(output).not.toContain("Star the project");
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("attaches the exit before the boot preflights, so a refused boot has it too", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.JWT_SECRET = "x".repeat(24); // Cosmos randomString(24), as in the #227 test above
    process.env.ADMIN_PASSWORD = "set-so-bootstrap-has-nothing-to-do";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { exits, added } = await withRecordedExit(() => register());

      expect(exits).toEqual([1]);
      expect(added).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("runs auth bootstrap, then seeds nothing when both samples are disabled", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await register();
    } finally {
      log.mockRestore();
    }

    expect(process.env.JWT_SECRET).toBeDefined();
    expect(process.env.ADMIN_PASSWORD).toBeDefined();
    expect(fs.existsSync(path.join(tmpDir, "auth-bootstrap.json"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(noSampleStarted()).toBe(true);
  });

  test("hard-exits before seeding when JWT_SECRET is set but too short (#227)", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.JWT_SECRET = "x".repeat(24); // Cosmos randomString(24)
    process.env.ADMIN_PASSWORD = "set-so-bootstrap-has-nothing-to-do";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    let banner = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      banner = errorSpy.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("JWT_SECRET is too short");
    // register() must abandon the rest of boot: no sample seeding is started,
    // and the short secret is left exactly as the operator set it.
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(process.env.JWT_SECRET).toBe("x".repeat(24));
  });

  test("hard-exits before seeding and the banner when NODE_EXTRA_CA_CERTS names a missing file", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.NODE_EXTRA_CA_CERTS = path.join(tmpDir, "absent-ca-bundle.crt");
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    let banner = "";
    let output = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("NODE_EXTRA_CA_CERTS");
    // register() abandons the rest of boot: no sample is seeded and no welcome is printed.
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
  });

  test("hard-exits before seeding and the banner when DB_HTTP_BLOCK_PRIVATE_HOSTS is invalid", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS = "yes";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    const info = spyOn(logger, "info").mockImplementation(() => {});
    let banner = "";
    let output = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
      expect(info.mock.calls.filter((call) => call[1]?.route === "egress-decision")).toEqual([]);
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
      info.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("DB_HTTP_BLOCK_PRIVATE_HOSTS is invalid");
    expect(banner).toContain('Got "yes"');
    // register() abandons the rest of boot: no sample is seeded and no welcome is printed.
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
  });

  test("a credential re-seal that fails stops register before the banner and the samples", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.STORAGE_ENCRYPTION_RESEAL = "true";
    process.env.STORAGE_PROVIDER = "sqlite";
    // An in-memory store cannot be backed up, so the re-seal refuses to run.
    process.env.STORAGE_SQLITE_PATH = ":memory:";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const unasked = storeNotAsked();
    let banner = "";
    let output = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
      warn.mockRestore();
      unasked.restore();
      await closeStorageProvider();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("the credential re-seal did not complete");
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
  });

  test("the credential re-seal runs after the auth bootstrap and the preflights, so a refused boot never touched the store", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.STORAGE_ENCRYPTION_RESEAL = "true";
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS = "yes";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const info = spyOn(logger, "info").mockImplementation(() => {});
    let banner = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      warn.mockRestore();
      info.mockRestore();
      await closeStorageProvider();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("DB_HTTP_BLOCK_PRIVATE_HOSTS is invalid");
    expect(banner).not.toContain("credential re-seal");
    // Neither the store nor a backup of it was created: the re-seal never ran.
    expect(fs.readdirSync(tmpDir).filter((name) => name.startsWith("libredb-storage.db"))).toEqual([]);
  });

  test("runs the run confirmation preflight: an invalid LIBREDB_RUN_CONFIRMATION hard-exits before seeding and the banner", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.LIBREDB_RUN_CONFIRMATION = "strict";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    let banner = "";
    let output = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LIBREDB_RUN_CONFIRMATION is invalid");
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
    // Neither the store nor a backup of it was created: the re-seal never ran.
    expect(fs.readdirSync(tmpDir).filter((name) => name.startsWith("libredb-storage.db"))).toEqual([]);
  });

  test("an unknown LIBREDB_ADMIN_FILE_ACCESS stops the boot by name", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.LIBREDB_ADMIN_FILE_ACCESS = "all";
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    let banner = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LIBREDB_ADMIN_FILE_ACCESS is invalid");
    expect(noSampleStarted()).toBe(true);
  });

  test("an unknown LIBREDB_STORED_SETTINGS stops the boot by name", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.LIBREDB_STORED_SETTINGS = "maybe";
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    let banner = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LIBREDB_STORED_SETTINGS is invalid");
    expect(noSampleStarted()).toBe(true);
    expect(installedStoredSettings()).toBeNull();
    expect(fs.readdirSync(tmpDir).filter((name) => name.startsWith("libredb-storage.db"))).toEqual([]);
  });

  /**
   * Keeps register() from opening the store in the background for the masking policy: nothing here waits for that, so
   * the store's file would still be open when afterEach removes it, which Windows refuses with EBUSY.
   */
  function withoutMaskingPolicyInit() {
    return spyOn(maskingPolicyService, "startMaskingPolicyInit").mockImplementation(async () => undefined);
  }

  test("register() starts the stored settings after the re-seal and does not wait for the store", async () => {
    serverStore();
    const unasked = storeNotAsked();
    const order: string[] = [];
    const never = new Promise<never>(() => {});
    const spies = [
      spyOn(resealAtBoot, "resealStoreAtBoot").mockImplementation(async () => {
        order.push("re-seal");
        return true;
      }),
      spyOn(storageFactory, "getStorageProvider").mockImplementation(() => {
        order.push("store");
        return never;
      }),
    ];
    try {
      const started = performance.now();
      await register();
      // The wait for a first answer is 2 seconds, and nothing else of this boot takes a second.
      expect(performance.now() - started).toBeLessThan(1500);
      expect(order).toEqual(["re-seal", "store"]);
      expect(installedStoredSettings()?.snapshot()).toMatchObject({ held: null, failing: false });
    } finally {
      unasked.restore();
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("the sweep and the masking policy start once the first read of the stored settings has ended or was given up", async () => {
    serverStore();
    const unasked = storeNotAsked();
    const firstRead = Promise.withResolvers<void>();
    const start = spyOn(storedSettings, "startStoredSettings").mockImplementation(() => firstRead.promise);
    const sweep = spyOn(resumeSweep, "startAgentResumeSweep").mockImplementation(() => undefined);
    const policy = withoutMaskingPolicyInit();
    try {
      await register();
      expect(start).toHaveBeenCalledTimes(1);
      expect(sweep).not.toHaveBeenCalled();
      expect(policy).not.toHaveBeenCalled();
      firstRead.resolve();
      await waitFor(() => sweep.mock.calls.length === 1 && policy.mock.calls.length === 1);
    } finally {
      unasked.restore();
      start.mockRestore();
      sweep.mockRestore();
      policy.mockRestore();
    }
  });

  test.each([
    ["with local storage", { STORAGE_PROVIDER: "local" }],
    ["with the switch off", { LIBREDB_STORED_SETTINGS: "false" }],
    ["under governance", { GOVERNANCE_SOURCE: "postgres" }],
  ])("%s no stored settings are installed, and sweep and masking policy start at once", async (_, environment) => {
    serverStore();
    Object.assign(process.env, environment);
    const spies = [
      // Governance is on for the question asked here and for nothing else of this boot.
      spyOn(governancePreflight, "verifyGovernanceEnvAtBoot").mockImplementation(() => true),
      spyOn(governancePreflight, "verifyGovernanceCatalogAtBoot").mockImplementation(() => true),
      spyOn(governanceStart, "startGovernance").mockImplementation(() => undefined),
    ];
    const start = spyOn(storedSettings, "startStoredSettings");
    const sweep = spyOn(resumeSweep, "startAgentResumeSweep").mockImplementation(() => undefined);
    const policy = withoutMaskingPolicyInit();
    const unasked = storeNotAsked();
    try {
      await register();
      expect(start).not.toHaveBeenCalled();
      expect(installedStoredSettings()).toBeNull();
      expect(sweep).toHaveBeenCalledTimes(1);
      expect(policy).toHaveBeenCalledTimes(1);
    } finally {
      unasked.restore();
      for (const spy of [...spies, start, sweep, policy]) spy.mockRestore();
    }
  });

  /** Boots with both samples disabled and answers the egress decision lines logged, in order. */
  async function bootEgressLines(): Promise<unknown[][]> {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      await register();
      return info.mock.calls.filter((call) => call[1]?.route === "egress-decision");
    } finally {
      info.mockRestore();
    }
  }

  test("reports the egress decision once at boot, an unset variable as the documented default", async () => {
    expect(await bootEgressLines()).toEqual([
      [
        "Private database destinations are reachable",
        {
          route: "egress-decision",
          variable: "DB_HTTP_BLOCK_PRIVATE_HOSTS",
          blocksPrivateHosts: false,
          source: "default",
        },
      ],
    ]);
  });

  test("reports a set DB_HTTP_BLOCK_PRIVATE_HOSTS as set", async () => {
    process.env.DB_HTTP_BLOCK_PRIVATE_HOSTS = "true";
    expect(await bootEgressLines()).toEqual([
      [
        "Private database destinations are blocked",
        { route: "egress-decision", variable: "DB_HTTP_BLOCK_PRIVATE_HOSTS", blocksPrivateHosts: true, source: "set" },
      ],
    ]);
  });

  test("reports the storage location once at boot", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      await register();
      expect(info.mock.calls.filter((call) => call[1]?.route === "storage-location")).toEqual([
        [
          "Studio's storage location is taken for this process",
          {
            route: "storage-location",
            storageFile: path.join(tmpDir, "libredb-storage.db"),
            dataDirectory: tmpDir,
            libredbFile: path.join(tmpDir, "libredb-storage.libredb"),
          },
        ],
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("reports the providers directory once at boot", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    // A providers directory whose lock names no package: boot admission reads it and admits nothing.
    fs.mkdirSync(path.join(tmpDir, "providers"));
    writeLock(path.join(tmpDir, "providers"), []);
    process.env.LIBREDB_PROVIDERS_DIR = path.join(tmpDir, "providers");
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      await register();
      expect(info.mock.calls.filter((call) => call[1]?.route === "providers-directory")).toEqual([
        [
          "Studio's providers directory is taken for this process",
          { route: "providers-directory", providersDirectory: path.join(tmpDir, "providers") },
        ],
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("hard-exits before seeding and the banner when the governance preflight refuses the environment", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    // Governance on, with none of the settings it requires.
    process.env.GOVERNANCE_SOURCE = "postgres";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    let banner = "";
    let output = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("GOVERNANCE_POSTGRES_URL is not set");
    expect(banner).toContain("GOVERNANCE_INSTANCE_ID is not set");
    // register() abandons the rest of boot: no sample is seeded and no welcome is printed.
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
  });

  test("hard-exits before seeding and the banner when the Kubernetes access review preflight refuses the environment", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    // The review on, with none of the settings it requires.
    process.env.KUBERNETES_ACCESS_REVIEW = "on";
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    let banner = "";
    let output = "";
    try {
      await register();
      banner = errorSpy.mock.calls.flat().join("\n");
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
      log.mockRestore();
    }

    expect(exitCalls).toEqual([1]);
    expect(banner).toContain(
      "KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT and KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO are both unset",
    );
    expect(noSampleStarted()).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
    expect(output).not.toContain("Star the project");
  });

  test("starts copying both samples without blocking boot", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    const plantedFile = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    const secondFile = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = plantedFile;
    process.env[SECOND_SAMPLE_PATH] = secondFile;

    await register(); // must resolve without waiting for either copy

    // Non-blocking proof: a copy needs event-loop turns this synchronous check does not grant, so right after
    // register() resolves both copies MUST still be in flight. If boot ever waits for a copy, this fails.
    expect(getPendingSeeds()).toEqual([PLANTED_SAMPLE_SEED_ID, SECOND_SAMPLE_SEED_ID]);
    expect(fs.existsSync(plantedFile)).toBe(false);
    expect(fs.existsSync(secondFile)).toBe(false);

    await waitFor(() => getPendingSeeds().length === 0);
    expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
    expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
    expect(fs.statSync(plantedFile).size).toBe(planted.bytes.length);
    expect(fs.statSync(secondFile).size).toBe(second.bytes.length);
  });

  test("a fast-path boot stays quiet: one debug line per present sample, no info line", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    const plantedFile = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    const secondFile = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[PLANTED_SAMPLE_PATH] = plantedFile;
    process.env[SECOND_SAMPLE_PATH] = secondFile;
    fs.writeFileSync(plantedFile, "already seeded on a previous boot");
    fs.writeFileSync(secondFile, "already seeded on a previous boot");

    const info = spyOn(logger, "info").mockImplementation(() => {});
    const debug = spyOn(logger, "debug").mockImplementation(() => {});
    try {
      await register();
      await waitFor(() => getPendingSeeds().length === 0);

      expect(info.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("Embedded sample"))).toEqual([]);
      expect(
        debug.mock.calls
          .filter((c) => c[0] === "Embedded sample already present")
          .map((c) => String(c[1]?.seedId))
          .sort(),
      ).toEqual([PLANTED_SAMPLE_SEED_ID, SECOND_SAMPLE_SEED_ID]);
    } finally {
      info.mockRestore();
      debug.mockRestore();
    }
    expect(fs.readFileSync(plantedFile, "utf8")).toBe("already seeded on a previous boot");
    expect(fs.readFileSync(secondFile, "utf8")).toBe("already seeded on a previous boot");
  });

  test("a copy that fails is listed unavailable, logged once, and boot continues", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[PLANTED_SAMPLE_PATH] = path.join(tmpDir, PLANTED_SAMPLE_FILE);
    process.env[SECOND_SAMPLE_PATH] = path.join(tmpDir, SECOND_SAMPLE_FILE);
    // A declared sample's asset is read from its artifact: removed there, its copy fails.
    fs.rmSync(path.join(planted.declared.artifact, "sample", "data.db"));
    fs.rmSync(path.join(second.declared.artifact, "sample", "data.db"));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await register();
      await waitFor(() => getPendingSeeds().length === 0);
      const unavailable = (c: unknown[]) => c[0] === "Embedded sample unavailable";
      expect(
        warn.mock.calls
          .filter(unavailable)
          .map(
            (c) => `${String((c[1] as { seedId?: string })?.seedId)} ${String((c[1] as { reason?: string })?.reason)}`,
          )
          .sort(),
      ).toEqual([`${PLANTED_SAMPLE_SEED_ID} asset-missing`, `${SECOND_SAMPLE_SEED_ID} asset-missing`]);
      const sentence = unavailableSentence("asset-missing");
      expect(getUnavailableSamples(["admin"])).toEqual([
        { seedId: PLANTED_SAMPLE_SEED_ID, name: PLANTED_SAMPLE_NAME, reason: "asset-missing", sentence },
        { seedId: SECOND_SAMPLE_SEED_ID, name: SECOND_SAMPLE_NAME, reason: "asset-missing", sentence },
      ]);
      // Listing again logs nothing: each failure was logged once, when it happened.
      const logged = warn.mock.calls.length;
      getUnavailableSamples(["admin"]);
      expect(warn.mock.calls.length).toBe(logged);
    } finally {
      warn.mockRestore();
    }
    expect(fs.existsSync(path.join(tmpDir, PLANTED_SAMPLE_FILE))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, SECOND_SAMPLE_FILE))).toBe(false);
  });

  test("a sample whose path cannot be checked is listed unavailable, logged once, and boot continues with the other", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    const blocker = path.join(tmpDir, "a-regular-file");
    fs.writeFileSync(blocker, "");
    process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
    const secondFile = path.join(tmpDir, SECOND_SAMPLE_FILE);
    process.env[SECOND_SAMPLE_PATH] = secondFile;
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await register();
      await waitFor(() => getPendingSeeds().length === 0);
      expect(
        warn.mock.calls.filter((c) => c[0] === "Embedded sample unavailable").map((c) => [c[1]?.seedId, c[1]?.reason]),
      ).toEqual([[PLANTED_SAMPLE_SEED_ID, UNCHECKABLE_PATH.reason]]);
      expect(getUnavailableSamples(["admin"])).toEqual([
        {
          seedId: PLANTED_SAMPLE_SEED_ID,
          name: PLANTED_SAMPLE_NAME,
          reason: UNCHECKABLE_PATH.reason,
          sentence: unavailableSentence(UNCHECKABLE_PATH.reason, UNCHECKABLE_PATH.code),
        },
      ]);
    } finally {
      warn.mockRestore();
    }
    expect(fs.statSync(secondFile).size).toBe(second.bytes.length);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a sample in a directory the server cannot search does not stop boot (POSIX, not root)",
    async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.AUTH_BOOTSTRAP = "off";
      const locked = path.join(tmpDir, "locked");
      fs.mkdirSync(locked);
      process.env[PLANTED_SAMPLE_PATH] = path.join(locked, PLANTED_SAMPLE_FILE);
      const secondFile = path.join(tmpDir, SECOND_SAMPLE_FILE);
      process.env[SECOND_SAMPLE_PATH] = secondFile;
      fs.chmodSync(locked, 0o000);
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        await register();
        await waitFor(() => getPendingSeeds().length === 0);
        expect(getUnavailableSamples(["admin"]).map(({ reason, sentence }) => ({ reason, sentence }))).toEqual([
          { reason: "target-unreadable", sentence: unavailableSentence("target-unreadable", "EACCES") },
        ]);
        expect(fs.existsSync(secondFile)).toBe(true);
      } finally {
        warn.mockRestore();
        fs.chmodSync(locked, 0o700);
      }
    },
  );

  test("prints the boot banner even when both samples are disabled", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    delete process.env.LIBREDB_NO_BANNER;

    const log = spyOn(console, "log").mockImplementation(() => {});
    let output = "";
    try {
      await register();
      // Read the recorded calls before mockRestore(): bun clears them on restore.
      output = log.mock.calls.flat().join("\n");
    } finally {
      log.mockRestore();
    }

    expect(output).toContain("LibreDB Studio");
    expect(output).toContain("https://github.com/libredb/libredb-studio");
  });

  test("prints no banner when the server refuses to boot (#227)", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.JWT_SECRET = "x".repeat(24);
    process.env.ADMIN_PASSWORD = "set-so-bootstrap-has-nothing-to-do";
    process.env[SECOND_SAMPLE_SWITCH] = "false";
    process.env[PLANTED_SAMPLE_SWITCH] = "false";
    delete process.env.LIBREDB_NO_BANNER;

    const originalExit = process.exit;
    process.exit = (() => {}) as unknown as typeof process.exit;
    const log = spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    let output = "";
    try {
      await register();
      output = log.mock.calls.flat().join("\n");
    } finally {
      process.exit = originalExit;
      log.mockRestore();
      errorSpy.mockRestore();
    }

    expect(output).not.toContain("Star the project");
  });

  // The failure is produced by a directory whose mode forbids writing, which nothing can arrange
  // on Windows (chmod there only toggles the read-only bit) or as root (mode bits do not apply).
  // Named in the title rather than returned early from the body: a bare `return` reports a pass on
  // a machine that never ran the assertion, which is the same output a real pass gives.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "logs a warning and keeps boot alive when seeding fails (POSIX non-root only: needs an unwritable directory)",
    async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.AUTH_BOOTSTRAP = "off";
      const lockedDir = path.join(tmpDir, "locked");
      fs.mkdirSync(lockedDir);
      fs.chmodSync(lockedDir, 0o500);
      process.env[SECOND_SAMPLE_PATH] = path.join(lockedDir, SECOND_SAMPLE_FILE);
      process.env[PLANTED_SAMPLE_SWITCH] = "false";
      const warn = spyOn(logger, "warn").mockImplementation(() => {});
      try {
        await register();
        await waitFor(() => getPendingSeeds().length === 0);
        expect(warn.mock.calls.map((c) => [c[0], c[1]?.seedId, c[1]?.reason])).toEqual([
          ["Embedded sample unavailable", SECOND_SAMPLE_SEED_ID, "copy-failed"],
        ]);
        expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({
          phase: "failed",
          reason: "copy-failed",
          sentence: unavailableSentence("copy-failed", "EACCES"),
        });
      } finally {
        warn.mockRestore();
        fs.chmodSync(lockedDir, 0o700);
      }
    },
  );

  test("hard-exits before host core and seeding when MASKING_POLICY_PATH names an invalid file (#2573)", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.AUTH_BOOTSTRAP = "off";
    process.env.JWT_SECRET = randomUUID();
    const badFile = path.join(tmpDir, "bad-masking.yaml");
    fs.writeFileSync(badFile, "enabled: not-a-boolean\n", "utf8");
    process.env.MASKING_POLICY_PATH = badFile;

    const originalExit = process.exit;
    const exits: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exits.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      await register();
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }

    expect(exits).toEqual([1]);
    expect(hostInstalled()).toBe(false);
    expect(noSampleStarted()).toBe(true);
  });
});
