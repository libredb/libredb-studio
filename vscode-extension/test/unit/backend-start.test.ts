import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Clock, install } from "@sinonjs/fake-timers";
import { cancelCall } from "@/lib/provider-host/core/console";
import { forgetEnabledProviders, readEnabledProviders } from "@/lib/db/enabled-providers";
import { enabledProviderTypes } from "@/lib/db/factory";
import { forgetServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import { forgetHostCore, HostCoreBootOrderError, hostCore } from "@/lib/provider-host/instance";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import { admitChannelEngines, channelEnabledEngines } from "../../src/backend/channel";
import type { BackendFactory } from "../../src/backend/handlers";
import {
  type BackendProcess,
  closeCutLine,
  closeFailedLine,
  ADMISSION_FAILED_LINE,
  DISCONNECT_CLOSE_MS,
  NO_IPC_CHANNEL,
  startBackend,
} from "../../src/backend/start";
import { writePlantedPackages } from "../fakes/planted-package";

const VERSIONS = { ...process.versions, node: "24.21.0", electron: "43.7.7", modules: "148" };

/** An admission step that admits nothing and lets the backend serve, for the cases about the backend's other steps. */
const ADMITTED = async () => true;

/** A child's process over a fake IPC channel: the host's messages are emitted as message, the child's recorded. */
class FakeProcess extends EventEmitter implements BackendProcess {
  readonly versions = VERSIONS;
  readonly platform = "linux";
  readonly arch = "x64";
  readonly sent: unknown[] = [];
  readonly exits: number[] = [];

  send(message: unknown, _handle?: unknown, _options?: unknown, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message);
    callback?.(null);
    return true;
  }

  exit(code: number): never {
    this.exits.push(code);
    return undefined as never;
  }
}

function fakeFactory(clearProviderCache: () => Promise<void>) {
  let clears = 0;
  const factory: BackendFactory = {
    getOrCreateEditorSession: () => Promise.reject(new Error("not called")),
    getOrCreateMetadataSession: () => Promise.reject(new Error("not called")),
    getOrCreateServerSession: () => Promise.reject(new Error("not called")),
    getOrCreateCatalogSession: () => Promise.reject(new Error("not called")),
    findCachedCatalogEntries: () => [],
    removeProvider: () => Promise.reject(new Error("not called")),
    clearProviderCache: () => {
      clears += 1;
      return clearProviderCache();
    },
    enabledProviderTypes: () => ["postgres", "mssql", "mysql", "mongodb"],
    testConnection: () => Promise.reject(new Error("not called")),
  };
  return { factory, clears: () => clears };
}

/** vscode-jsonrpc handles a message on a later setImmediate turn, which the fake clock leaves real. */
function settle(turns = 5): Promise<void> {
  return new Promise((resolve) => setImmediate(() => (turns > 1 ? settle(turns - 1).then(resolve) : resolve())));
}

describe("startBackend", () => {
  it("refuses to start without an IPC channel", () => {
    const noIpc: BackendProcess = {
      versions: VERSIONS,
      platform: "linux",
      arch: "x64",
      on: () => undefined,
      once: () => undefined,
      exit: (() => undefined) as unknown as BackendProcess["exit"],
    };
    assert.throws(() => startBackend(noIpc, fakeFactory(async () => {}).factory, ">=24.0.0", ADMITTED), {
      message: NO_IPC_CHANNEL,
    });
  });

  it("answers initialize over the IPC channel with its runtime and its enabled providers", async () => {
    const proc = new FakeProcess();
    const connection = startBackend(proc, fakeFactory(async () => {}).factory, ">=24.0.0", ADMITTED);
    proc.emit("message", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 5 } });
    await settle();
    assert.deepEqual(proc.sent, [
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: 5,
          runtime: { node: "24.21.0", electron: "43.7.7", modules: "148", platform: "linux", arch: "x64" },
          enabledProviders: ["postgres", "mssql", "mysql", "mongodb"],
        },
      },
    ]);
    connection.dispose();
  });

  it("exits 0 on the exit notification", async () => {
    const proc = new FakeProcess();
    const connection = startBackend(proc, fakeFactory(async () => {}).factory, ">=24.0.0", ADMITTED);
    proc.emit("message", { jsonrpc: "2.0", method: "exit" });
    await settle();
    assert.deepEqual(proc.exits, [0]);
    connection.dispose();
  });

  describe("once its host closes the channel", () => {
    let clock: Clock;
    let errors: unknown[][];
    const consoleError = console.error;

    beforeEach(() => {
      clock = install({ toFake: ["setTimeout", "clearTimeout"] });
      errors = [];
      console.error = (...args: unknown[]) => {
        errors.push(args);
      };
    });

    afterEach(() => {
      clock.uninstall();
      console.error = consoleError;
    });

    it("closes every pool once and exits 0 only after the close resolves", async () => {
      let close = () => {};
      const { factory, clears } = fakeFactory(() => new Promise<void>((resolve) => (close = resolve)));
      const proc = new FakeProcess();
      startBackend(proc, factory, ">=24.0.0", ADMITTED);
      proc.emit("disconnect");
      await clock.tickAsync(100);
      assert.equal(clears(), 1);
      assert.deepEqual(proc.exits, []);
      close();
      await clock.tickAsync(0);
      assert.deepEqual(proc.exits, [0]);
      assert.equal(clears(), 1);
      assert.deepEqual(errors, []);
    });

    it("exits 0 at 2,000 ms when the close never resolves, with a line saying its connections were not closed", async () => {
      const proc = new FakeProcess();
      startBackend(proc, fakeFactory(() => new Promise<void>(() => {})).factory, ">=24.0.0", ADMITTED);
      proc.emit("disconnect");
      await clock.tickAsync(DISCONNECT_CLOSE_MS - 1);
      assert.equal(DISCONNECT_CLOSE_MS, 2000);
      assert.deepEqual(proc.exits, []);
      await clock.tickAsync(1);
      assert.deepEqual(proc.exits, [0]);
      assert.deepEqual(errors, [[closeCutLine("disconnect")]]);
      assert.equal(
        closeCutLine("disconnect"),
        "The LibreDB backend exits with its connections not closed after its host went away: the close did not finish within 2000 ms.",
      );
    });

    it("logs a close that fails, then exits 0", async () => {
      const failure = new Error("pool hung");
      const proc = new FakeProcess();
      startBackend(proc, fakeFactory(() => Promise.reject(failure)).factory, ">=24.0.0", ADMITTED);
      proc.emit("disconnect");
      await clock.tickAsync(0);
      assert.deepEqual(errors, [[closeFailedLine("disconnect"), failure]]);
      assert.equal(
        closeFailedLine("disconnect"),
        "The LibreDB backend could not close its connections after its host went away:",
      );
      assert.deepEqual(proc.exits, [0]);
    });
  });
});

describe("on SIGTERM or SIGINT", () => {
  let clock: Clock;
  let errors: unknown[][];
  const consoleError = console.error;

  beforeEach(() => {
    clock = install({ toFake: ["setTimeout", "clearTimeout"] });
    errors = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
  });

  afterEach(() => {
    clock.uninstall();
    console.error = consoleError;
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`closes every pool and exits 0 on ${signal}`, async () => {
      let close = () => {};
      const { factory, clears } = fakeFactory(() => new Promise<void>((resolve) => (close = resolve)));
      const proc = new FakeProcess();
      const connection = startBackend(proc, factory, ">=24.0.0", ADMITTED);
      proc.emit(signal, signal);
      // A repeated signal, as a terminal's Ctrl+C beside a forwarded one, starts no second close.
      proc.emit(signal, signal);
      await clock.tickAsync(100);
      assert.equal(clears(), 1);
      assert.deepEqual(proc.exits, []);
      close();
      await clock.tickAsync(0);
      assert.deepEqual(proc.exits, [0]);
      assert.deepEqual(errors, []);
      connection.dispose();
    });

    it(`names ${signal} in the line of a close that fails, then exits 0`, async () => {
      const failure = new Error("pool hung");
      const proc = new FakeProcess();
      const connection = startBackend(proc, fakeFactory(() => Promise.reject(failure)).factory, ">=24.0.0", ADMITTED);
      proc.emit(signal, signal);
      await clock.tickAsync(0);
      assert.deepEqual(errors, [[closeFailedLine(signal), failure]]);
      assert.equal(closeFailedLine(signal), `The LibreDB backend could not close its connections on ${signal}:`);
      assert.deepEqual(proc.exits, [0]);
      connection.dispose();
    });

    it(`names ${signal} in the line of a close cut at 2,000 ms, then exits 0`, async () => {
      const proc = new FakeProcess();
      const connection = startBackend(
        proc,
        fakeFactory(() => new Promise<void>(() => {})).factory,
        ">=24.0.0",
        ADMITTED,
      );
      proc.emit(signal, signal);
      await clock.tickAsync(DISCONNECT_CLOSE_MS);
      assert.deepEqual(proc.exits, [0]);
      assert.deepEqual(errors, [[closeCutLine(signal)]]);
      assert.equal(
        closeCutLine(signal),
        `The LibreDB backend exits with its connections not closed on ${signal}: the close did not finish within 2000 ms.`,
      );
      connection.dispose();
    });
  }
});

/** Waits on setImmediate turns until `done` holds, up to `turns` of them, so an I/O step between them can settle. */
async function until(done: () => boolean, turns = 20_000): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- each turn waits for the one before, on purpose.
  for (let turn = 0; turn < turns && !done(); turn += 1) await settle(1);
  assert.ok(done(), `not done within ${turns} turns`);
}

describe("the backend's admission", () => {
  // The admission reads the bundled directory's variable and the enabled set refuses a set variable, so both are set
  // aside here, and every process-wide outcome the admission keeps is forgotten after each case.
  const saved = {
    bundled: process.env.LIBREDB_BUNDLED_PROVIDERS_DIR,
    enabled: process.env.LIBREDB_ENABLED_PROVIDERS,
  };
  let scratch: string;
  const consoleError = console.error;
  let errors: unknown[][];
  beforeEach(() => {
    // The real path, so the lock's read reaches the same step on macOS, whose temporary directory is a link.
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "libredb-backend-start-")));
    delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    delete process.env.LIBREDB_ENABLED_PROVIDERS;
    forgetServerCatalog();
    forgetProvidersDirectory();
    forgetEnabledProviders();
    errors = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
  });
  afterEach(() => {
    console.error = consoleError;
    forgetServerCatalog();
    forgetProvidersDirectory();
    forgetEnabledProviders();
    rmSync(scratch, { recursive: true, force: true });
    for (const [key, value] of [
      ["LIBREDB_BUNDLED_PROVIDERS_DIR", saved.bundled],
      ["LIBREDB_ENABLED_PROVIDERS", saved.enabled],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("the backend admits its bundled packages before it serves, and serves their engines", async () => {
    const planted = { name: "acme-start-planted", engine: "acmestartplanted", displayName: "Acme Start Planted" };
    writePlantedPackages(scratch, [{ ...planted, commitKeyword: "SETTLE" }]);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = scratch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const proc = new FakeProcess();
    const factory = { ...fakeFactory(async () => {}).factory, enabledProviderTypes };
    const connection = startBackend(proc, factory, ">=24.0.0", async () => {
      await held;
      return admitChannelEngines();
    });
    proc.emit("message", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 5 } });
    await settle();
    // Sent before the admission settled: not answered until it has.
    assert.deepEqual(proc.sent, []);
    release();
    await until(() => proc.sent.length === 1);
    const [initialized] = proc.sent as { result: { enabledProviders: string[] } }[];
    assert.ok(initialized?.result.enabledProviders.includes(planted.engine));
    assert.deepEqual(initialized?.result.enabledProviders, channelEnabledEngines(servedEngines()));
    proc.emit("message", { jsonrpc: "2.0", id: 2, method: "engines/list", params: {} });
    await until(() => proc.sent.length === 2);
    const listed = (proc.sent[1] as { result: { engines: { type: string; label: string }[] } }).result.engines;
    assert.deepEqual(
      listed.filter((engine) => engine.type === planted.engine).map(({ type, label }) => ({ type, label })),
      [{ type: planted.engine, label: planted.displayName }],
    );
    assert.deepEqual(proc.exits, []);
    assert.deepEqual(errors, []);
    connection.dispose();
  });

  // A backend with no bundled directory would serve no engine, so the boot refuses it with the banner that names the
  // variable, and the enabled set is never written.
  it("with no bundled directory set, the boot exits 1 with a line naming the variable, and enables nothing", async () => {
    const exits: (number | undefined)[] = [];
    const realExit = process.exit;
    process.exit = ((code?: number) => {
      exits.push(code);
    }) as typeof process.exit;
    let answer: boolean;
    try {
      answer = await admitChannelEngines();
    } finally {
      process.exit = realExit;
    }
    assert.equal(answer, false);
    assert.deepEqual(exits, [1]);
    const printed = errors.flat().join("\n").split("\n");
    assert.ok(
      printed.includes(" LibreDB Studio cannot start: no providers directory is set, so it would serve no engine"),
    );
    assert.ok(printed.some((line) => line.startsWith(" LIBREDB_BUNDLED_PROVIDERS_DIR names the providers/ directory")));
    assert.deepEqual(readEnabledProviders(), { kind: "every" });
    assert.equal(servedEngines().size, 0);
  });

  it("an admission that throws exits 1 with a line naming the failure, and answers nothing before it", async () => {
    const failure = new Error("the lock could not be read");
    const proc = new FakeProcess();
    const sentAtExit: number[] = [];
    const exit = proc.exit.bind(proc);
    proc.exit = (code: number) => {
      sentAtExit.push(proc.sent.length);
      return exit(code);
    };
    const connection = startBackend(proc, fakeFactory(async () => {}).factory, ">=24.0.0", () =>
      Promise.reject(failure),
    );
    proc.emit("message", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 5 } });
    await settle();
    assert.deepEqual(proc.exits, [1]);
    assert.deepEqual(sentAtExit, [0]);
    assert.deepEqual(errors, [[ADMISSION_FAILED_LINE, failure]]);
    assert.equal(ADMISSION_FAILED_LINE, "The LibreDB backend could not admit its bundled provider packages:");
    connection.dispose();
  });
});

describe("the child entry", () => {
  // The entry refuses to set its enabled set beside a set variable, so a developer's setting is set aside here.
  let savedEnabled: string | undefined;
  before(() => {
    savedEnabled = process.env.LIBREDB_ENABLED_PROVIDERS;
    delete process.env.LIBREDB_ENABLED_PROVIDERS;
  });
  after(() => {
    forgetHostCore();
    forgetEnabledProviders();
    if (savedEnabled !== undefined) process.env.LIBREDB_ENABLED_PROVIDERS = savedEnabled;
  });

  it("installs the provider host core, then starts the backend on its own process, which under Mocha has no IPC channel, so it admits nothing", async () => {
    assert.throws(() => hostCore(), HostCoreBootOrderError);
    assert.deepEqual(readEnabledProviders(), { kind: "every" });

    await assert.rejects(import("../../src/backend/main"), { message: NO_IPC_CHANNEL });

    const core = hostCore();
    assert.deepEqual(Object.keys(core).sort(), [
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
    assert.equal(core.cancelCall, cancelCall);
    assert.ok(Object.isFrozen(core));
    // The admission step runs only once the backend has its channel: the enabled set is not set yet.
    assert.deepEqual(readEnabledProviders(), { kind: "every" });
  });
});
