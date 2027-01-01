/**
 * The boot install of store mode (src/lib/provider-install/boot-install.ts), with an injected installer runner and a
 * fake store: every boot installs the desired set afresh into this replica's own directory, adopts only that run's
 * output, removes everything an earlier boot left there, and on each explicit `install-failed` state serves the bundled
 * packages alone. No case starts a child or reaches the registry; the runner stands in for the child and writes the
 * report the real installer would.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { logger } from "@/lib/logger";
import {
  forgetProvidersDirectory,
  providersDirectory,
  providersDirectoryCheck,
} from "@/lib/provider-host/providers-dir";
import {
  type BootInstallDependencies,
  installStoredProviderSetAtBoot,
  type ProviderInstallConfig,
  STORE_WAIT_MS,
} from "@/lib/provider-install/boot-install";
import {
  forgetProviderInstallConfig,
  forgetProviderInstallOutcome,
  providerInstallConfig,
  providerInstallOutcome,
} from "@/lib/provider-install/install-outcome";
import type { InstallerChildRequest, InstallerChildRun } from "@/lib/provider-install/installer-child";
import { INSTALL_REPORT_SCHEMA } from "@/lib/provider-install/report";
import { providerSetDigest } from "@/lib/provider-install/set";
import type { ProviderSetVersion, ProviderSetVersionSummary } from "@/lib/storage/types";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-boot-install-");
const NOW = new Date("2026-12-15T10:00:00.000Z");
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const CATALOG = { version: "1.1.0", integrity: INTEGRITY };

/** A set document naming `names`, each at `version`, as the store holds it. */
function setDocument(names: readonly string[], version = "0.1.3"): string {
  return JSON.stringify({
    schema: "libredb.provider-set/1",
    catalog: CATALOG,
    packages: names.map((name) => ({ name: `@libredb/provider-${name}`, version, integrity: INTEGRITY })),
  });
}

/** The stored row of `document` at `version`. */
function row(version: number, document: string): ProviderSetVersion {
  return {
    version,
    document,
    digest: providerSetDigest(JSON.parse(document)),
    author: "admin",
    action: "install",
    subject: "x",
    createdAt: "2026-12-14T00:00:00.000Z",
  };
}

/** A fake store holding `rows`, the highest the desired one; `fail` makes the first `failures.left` reads throw. */
function fakeStore(rows: readonly ProviderSetVersion[], fail?: Error, failures = { left: Number.POSITIVE_INFINITY }) {
  return async () => ({
    async readDesiredProviderSet() {
      if (fail && failures.left > 0) {
        failures.left -= 1;
        throw fail;
      }
      return rows.length === 0 ? null : rows.reduce((a, b) => (a.version > b.version ? a : b));
    },
    async listProviderSetVersions(): Promise<ProviderSetVersionSummary[]> {
      if (fail) throw fail;
      return [...rows].sort((a, b) => b.version - a.version).map(({ document: _document, ...summary }) => summary);
    },
  });
}

/** The value of `flag` in a run's arguments. */
function flag(request: InstallerChildRequest, name: string): string | undefined {
  const at = request.args.indexOf(name);
  return at === -1 ? undefined : request.args[at + 1];
}

/** A written install report for `digest`, or a refused one with `refusals`. */
function report(digest: string, refusals: { rule: string; subject: string; sentence: string }[] = []) {
  return {
    schema: INSTALL_REPORT_SCHEMA,
    mode: "install",
    outcome: refusals.length === 0 ? "written" : "refused",
    set: "/s",
    out: "/o",
    setDigest: `sha256:${digest}`,
    catalog: { pinned: { version: "1.1.0", sequence: 1 }, newest: { version: "1.1.0", sequence: 1 } },
    packages: [],
    refusals,
    timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 1, admissionMs: refusals.length === 0 ? 1 : null },
  };
}

/** A runner that records each request and answers `answer(request)`, writing what it returns. */
function recordingRunner(answer: (request: InstallerChildRequest) => Partial<InstallerChildRun>) {
  const requests: InstallerChildRequest[] = [];
  const runInstaller = async (request: InstallerChildRequest): Promise<InstallerChildRun> => {
    requests.push(request);
    return { code: 0, signal: null, timedOut: false, cancelled: false, stdout: "", stderr: "", ...answer(request) };
  };
  return { requests, runInstaller };
}

/** A report package Studio ships at 0.1.2, the set pinning `name` at 0.1.3. */
function shipped(name: string) {
  return {
    name: `@libredb/provider-${name}`,
    version: "0.1.3",
    integrity: INTEGRITY,
    outcome: "bundled",
    bundledVersion: "0.1.2",
    engines: null,
    unpackedSize: null,
    native: null,
    stateDirectory: null,
    ungrantedEngines: null,
    lockDigest: null,
    manifest: null,
  };
}

/**
 * A runner that installs: it creates `--out` with a lock and writes a written report for `--set`'s digest, stating
 * `packages`.
 */
function installingRunner(packages: readonly unknown[] = []) {
  return recordingRunner((request) => {
    const out = flag(request, "--out") as string;
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "providers.lock.json"), '{"lockVersion":2,"entries":[]}\n');
    const digest = providerSetDigest(JSON.parse(fs.readFileSync(flag(request, "--set") as string, "utf8")));
    fs.writeFileSync(flag(request, "--report") as string, JSON.stringify({ ...report(digest), packages }));
    return { stdout: `${digest}\n` };
  });
}

const REPLICA = "studio-0";

let root: string;
let mine: string;
let config: ProviderInstallConfig;
let counter = 0;
let logs: { info: ReturnType<typeof spyOn>; warn: ReturnType<typeof spyOn>; error: ReturnType<typeof spyOn> };

beforeEach(() => {
  counter += 1;
  root = path.join(scratch, `root-${counter}`);
  fs.mkdirSync(root);
  mine = path.join(root, REPLICA);
  config = { directory: root, grantsFile: null, installer: "/opt/installer.mjs", bundledDirectory: "/app/providers" };
  forgetProvidersDirectory();
  forgetProviderInstallOutcome();
  delete process.env.LIBREDB_PROVIDERS_DIR;
  logs = {
    info: spyOn(logger, "info").mockImplementation(() => {}),
    warn: spyOn(logger, "warn").mockImplementation(() => {}),
    error: spyOn(logger, "error").mockImplementation(() => {}),
  };
});

afterEach(() => {
  logs.info.mockRestore();
  logs.warn.mockRestore();
  logs.error.mockRestore();
  forgetProvidersDirectory();
  forgetProviderInstallOutcome();
  forgetProviderInstallConfig();
});

afterAll(() => {
  removeScratch(scratch);
});

/**
 * The dependencies of a boot over `rows` with `runner`; a store given `fail` refuses `failures` reads (every read by
 * default). The clock moves only by the waits, which `sleeps` records, so a bounded wait runs at once.
 */
function deps(
  rows: readonly ProviderSetVersion[],
  runner: ReturnType<typeof recordingRunner>,
  fail?: Error,
  replica = REPLICA,
  failures = Number.POSITIVE_INFINITY,
  sleeps: number[] = [],
): BootInstallDependencies {
  let clock = NOW.getTime();
  return {
    store: fakeStore(rows, fail, { left: failures }),
    runInstaller: runner.runInstaller,
    now: () => new Date(clock),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    replica: () => replica,
  };
}

describe("a store with no set to install", () => {
  test("records the config the preflight checked, for the admin routes, which run apart from the boot", async () => {
    await installStoredProviderSetAtBoot(
      config,
      deps(
        [],
        recordingRunner(() => ({})),
      ),
    );
    expect(providerInstallConfig()).toEqual(config);
  });

  test("no row: nothing runs, no operator directory, the bundled packages served and no failure", async () => {
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([], runner));
    expect(runner.requests).toEqual([]);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()).toEqual({ bootedAt: NOW.toISOString(), served: null, failure: null });
    expect(logs.error).not.toHaveBeenCalled();
  });

  test("a set of no package is no set: nothing runs and every set on disk is removed", async () => {
    fs.mkdirSync(path.join(mine, `set-${"1".repeat(64)}`), { recursive: true });
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(
      config,
      deps([row(1, setDocument(["redis"])), row(2, setDocument([]))], runner),
    );
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({ bootedAt: NOW.toISOString(), served: null, failure: null });
    expect(fs.readdirSync(mine)).toEqual([]);
  });

  test("the install directory is reserved against connection paths whatever the store holds", async () => {
    await installStoredProviderSetAtBoot(config, deps([], installingRunner()));
    expect(providersDirectoryCheck()(path.join(root, "x.db"))).toBe(true);
  });
});

describe("the desired set", () => {
  test("the installer runs as a child with the stored document, --owned-out and a report into this replica's directory, and its output is adopted", async () => {
    const document = setDocument(["redis"]);
    const desired = row(1, document);
    const runner = installingRunner();
    const sets: string[] = [];
    runner.runInstaller = ((inner) => async (request: InstallerChildRequest) => {
      sets.push(fs.readFileSync(flag(request, "--set") as string, "utf8"));
      return inner(request);
    })(runner.runInstaller);
    await installStoredProviderSetAtBoot(config, deps([desired], runner));
    const directory = path.join(mine, `set-${desired.digest}`);
    expect(runner.requests.length).toBe(1);
    const [request] = runner.requests as [InstallerChildRequest];
    expect(request.installer).toBe("/opt/installer.mjs");
    expect(request.command).toBe("install");
    const scratchDir = path.dirname(flag(request, "--set") as string);
    expect(path.dirname(scratchDir)).toBe(mine);
    expect(path.basename(scratchDir).startsWith(".boot-")).toBe(true);
    expect(request.args).toEqual([
      "--set",
      path.join(scratchDir, "set.json"),
      "--out",
      directory,
      "--owned-out",
      "--report",
      path.join(scratchDir, "report.json"),
    ]);
    expect(sets).toEqual([document]);
    expect(request.env.LIBREDB_BUNDLED_PROVIDERS_DIR).toBe("/app/providers");
    expect(request.env.TMPDIR).toBe(path.join(scratchDir, "tmp"));
    expect(request.env.JWT_SECRET).toBeUndefined();
    expect(fs.existsSync(scratchDir)).toBe(false);
    expect(providersDirectory()).toBe(directory);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: { version: 1, digest: desired.digest, directory },
      failure: null,
    });
    expect(logs.info.mock.calls).toContainEqual([
      "The provider installer installed the desired provider set",
      { route: "provider-install", version: 1, digest: desired.digest, output: `${desired.digest}\n` },
    ]);
  });

  test("a package of the set Studio ships is logged at warn with both versions, and the set is adopted at its version", async () => {
    // A set with another package beside it, and one Studio ships whole: both are served, so no restart is asked for.
    for (const names of [["acme", "redis"], ["acme"]]) {
      logs.warn.mockClear();
      forgetProvidersDirectory();
      const desired = row(2, setDocument(names));
      // oxlint-disable-next-line no-await-in-loop -- each boot records its outcome in this process.
      await installStoredProviderSetAtBoot(config, deps([desired], installingRunner([shipped("acme")])));
      expect(logs.warn.mock.calls).toEqual([
        [
          "Studio ships a package of the desired provider set, so Studio's own package is served and the set's is not installed",
          {
            route: "provider-install",
            package: "@libredb/provider-acme",
            setVersion: "0.1.3",
            bundledVersion: "0.1.2",
          },
        ],
      ]);
      const directory = path.join(mine, `set-${desired.digest}`);
      expect(providersDirectory()).toBe(directory);
      expect(providerInstallOutcome()).toEqual({
        bootedAt: NOW.toISOString(),
        served: { version: 2, digest: desired.digest, directory },
        failure: null,
      });
    }
  });

  test("a package of the set Studio ships is logged too when the run was refused for another reason", async () => {
    const desired = row(1, setDocument(["acme", "redis"]));
    const refusal = { rule: "install-integrity", subject: "@libredb/provider-redis@0.1.3", sentence: "it differs" };
    const runner = recordingRunner((request) => {
      const refused = { ...report(desired.digest, [refusal]), packages: [shipped("acme")] };
      fs.writeFileSync(flag(request, "--report") as string, JSON.stringify(refused));
      return { code: 1 };
    });
    await installStoredProviderSetAtBoot(config, deps([desired], runner));
    expect(logs.warn.mock.calls.map(([, fields]: unknown[]) => (fields as { package: string }).package)).toEqual([
      "@libredb/provider-acme",
    ]);
    expect(providerInstallOutcome()?.failure?.refusals.map(({ rule }) => rule)).toEqual(["install-integrity"]);
  });

  test("a set directory of the same digest an earlier boot left is removed and installed again, never adopted", async () => {
    const desired = row(3, setDocument(["redis"]));
    const directory = path.join(mine, `set-${desired.digest}`);
    fs.mkdirSync(directory, { recursive: true });
    // What package code that ran as this user could have written into it.
    fs.writeFileSync(path.join(directory, "rewritten.js"), "module.exports = 1;\n");
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([desired], runner));
    expect(runner.requests.length).toBe(1);
    expect(fs.existsSync(path.join(directory, "rewritten.js"))).toBe(false);
    expect(providersDirectory()).toBe(directory);
    expect(providerInstallOutcome()?.served).toEqual({ version: 3, digest: desired.digest, directory });
    expect(logs.info.mock.calls).toContainEqual([
      "An entry an earlier boot left in this replica's install directory is removed",
      { route: "provider-install", path: directory },
    ]);
  });

  test("with a grants file, the installer is handed --grants", async () => {
    const grants = path.join(scratch, `grants-${counter}.json`);
    fs.writeFileSync(grants, '{"grants":[]}\n');
    const desired = row(1, setDocument(["redis"]));
    const runner = installingRunner();
    await installStoredProviderSetAtBoot({ ...config, grantsFile: grants }, deps([desired], runner));
    const directory = path.join(mine, `set-${desired.digest}`);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--grants")).toBe(grants);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--out")).toBe(directory);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--previous")).toBeUndefined();
    expect(providersDirectory()).toBe(directory);
  });

  test("every entry an earlier boot left in this replica's directory is removed, and another replica's directory is left alone", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    const v2 = row(2, setDocument(["redis"], "0.1.2"));
    const other = path.join(root, "studio-1");
    for (const name of [`set-${v1.digest}`, ".providers-install.set-x.1.tmp", ".boot-leftover"]) {
      fs.mkdirSync(path.join(mine, name), { recursive: true });
      fs.mkdirSync(path.join(other, name), { recursive: true });
    }
    fs.writeFileSync(path.join(mine, "notes.txt"), "an earlier boot's\n");
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([v1, v2], runner));
    expect(fs.readdirSync(mine)).toEqual([`set-${v2.digest}`]);
    expect(fs.readdirSync(other).sort()).toEqual([
      ".boot-leftover",
      ".providers-install.set-x.1.tmp",
      `set-${v1.digest}`,
    ]);
    for (const name of [".boot-leftover", ".providers-install.set-x.1.tmp", "notes.txt", `set-${v1.digest}`]) {
      expect(logs.info.mock.calls).toContainEqual([
        "An entry an earlier boot left in this replica's install directory is removed",
        { route: "provider-install", path: path.join(mine, name) },
      ]);
    }

    // The other replica's boot, on the same volume, removes its own entries and installs into its own directory.
    forgetProvidersDirectory();
    await installStoredProviderSetAtBoot(config, deps([v1, v2], runner, undefined, "studio-1"));
    expect(fs.readdirSync(other)).toEqual([`set-${v2.digest}`]);
    expect(fs.readdirSync(mine)).toEqual([`set-${v2.digest}`]);
    expect(providersDirectory()).toBe(path.join(other, `set-${v2.digest}`));
  });

  test("a replica id that is not one path segment is raised, and nothing is removed or run", async () => {
    fs.writeFileSync(path.join(root, "kept.txt"), "kept\n");
    for (const replica of ["", ".", "..", "a/b", "a\\b"]) {
      const runner = installingRunner();
      await expect(
        installStoredProviderSetAtBoot(config, deps([row(1, setDocument(["redis"]))], runner, undefined, replica)),
      ).rejects.toThrow(
        `The replica id ${JSON.stringify(replica)} is not one path segment, so it cannot name this replica's install directory`,
      );
      expect(runner.requests).toEqual([]);
    }
    expect(fs.readdirSync(root)).toEqual(["kept.txt"]);
  });
});

describe("install-failed, explicit, the bundled packages served alone", () => {
  const cases: [
    string,
    (request: InstallerChildRequest, digest: string) => Partial<InstallerChildRun>,
    string,
    (digest: string) => { rule: string; sentence: string }[],
  ][] = [
    [
      "a refusal (exit 1)",
      (request, digest) => {
        fs.writeFileSync(
          flag(request, "--report") as string,
          JSON.stringify(
            report(digest, [
              {
                rule: "install-withdrawn",
                subject: "@libredb/provider-redis 0.1.3",
                sentence: "the catalog withdraws it",
              },
            ]),
          ),
        );
        return { code: 1, stdout: "install-withdrawn: @libredb/provider-redis 0.1.3: the catalog withdraws it\n" };
      },
      "1",
      () => [{ rule: "install-withdrawn", sentence: "@libredb/provider-redis 0.1.3: the catalog withdraws it" }],
    ],
    [
      "a timeout",
      () => ({ code: null, signal: "SIGKILL", timedOut: true }),
      "SIGKILL",
      () => [
        {
          rule: "install-timeout",
          sentence: "the installer did not finish within 120 s and was killed with its process group",
        },
      ],
    ],
    [
      "no report",
      () => ({ code: 2, stderr: "boom\n" }),
      "2",
      () => [{ rule: "install-report-missing", sentence: "the installer ended with exit code 2 and left no report" }],
    ],
    [
      "a report Studio cannot read",
      (request) => {
        fs.writeFileSync(flag(request, "--report") as string, "{");
        return { code: null, signal: "SIGSEGV" };
      },
      "SIGSEGV",
      () => [
        {
          rule: "install-report-missing",
          sentence: "the installer ended with signal SIGSEGV and left a report Studio cannot read",
        },
      ],
    ],
    [
      "a written report of another set",
      (request) => {
        fs.writeFileSync(flag(request, "--report") as string, JSON.stringify(report("e".repeat(64))));
        return { code: 0 };
      },
      "0",
      (digest) => [
        {
          rule: "install-report-mismatch",
          sentence: `the installer reported written for set sha256:${"e".repeat(64)}, not the stored set sha256:${digest}`,
        },
      ],
    ],
  ];

  for (const [label, answer, ended, refusals] of cases) {
    test(`${label}: the bundled packages alone, logged at error with the output`, async () => {
      const desired = row(1, setDocument(["redis"]));
      const runner = recordingRunner((request) => answer(request, desired.digest));
      await installStoredProviderSetAtBoot(config, deps([desired], runner));
      expect(providersDirectory()).toBeNull();
      expect(providerInstallOutcome()).toEqual({
        bootedAt: NOW.toISOString(),
        served: null,
        failure: { failedDigest: desired.digest, refusals: refusals(desired.digest) },
      });
      const [message, , context] = logs.error.mock.calls.at(-1) as [string, unknown, Record<string, unknown>];
      expect(message).toBe(
        "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
      );
      expect(context.failedDigest).toBe(desired.digest);
      const [installerMessage, , installerContext] = logs.error.mock.calls[0] as [
        string,
        unknown,
        Record<string, unknown>,
      ];
      expect(installerMessage).toBe("The provider installer did not install the desired provider set");
      expect(installerContext.ended).toBe(ended);
    });
  }

  test("a set an earlier boot installed is never served in its place: it is removed, and the bundled packages are served alone", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    const v2 = row(2, setDocument(["redis"], "0.1.2"));
    fs.mkdirSync(path.join(mine, `set-${v1.digest}`), { recursive: true });
    const runner = recordingRunner(() => ({ code: null, signal: "SIGKILL", timedOut: true }));
    await installStoredProviderSetAtBoot(config, deps([v1, v2], runner));
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()?.served).toBeNull();
    expect(providerInstallOutcome()?.failure?.failedDigest).toBe(v2.digest);
    expect(fs.readdirSync(mine)).toEqual([]);
    expect(logs.error.mock.calls.at(-1)?.[0]).toBe(
      "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
    );
  });

  test("a stored set the strict reader refuses is never installed: its rules, and the bundled packages alone", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    const tampered = { ...row(2, setDocument(["redis"])), digest: "f".repeat(64) };
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([v1, tampered], runner));
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      failure: {
        failedDigest: "f".repeat(64),
        refusals: [{ rule: "set-digest", sentence: "stored set version 2 at /: value-not-allowed" }],
      },
    });
  });

  test("a store that cannot be read within the bound: the bundled packages alone, no failed digest, and an earlier boot's set removed", async () => {
    const earlier = path.join(mine, `set-${"1".repeat(64)}`);
    fs.mkdirSync(earlier, { recursive: true });
    const runner = installingRunner();
    const sleeps: number[] = [];
    await installStoredProviderSetAtBoot(
      config,
      deps([], runner, new Error("connect ECONNREFUSED"), REPLICA, Number.POSITIVE_INFINITY, sleeps),
    );
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      failure: {
        failedDigest: null,
        refusals: [
          {
            rule: "install-store-unreadable",
            sentence: "the server store could not be read in 30 s, over 7 attempts: connect ECONNREFUSED",
          },
        ],
      },
    });
    expect(fs.existsSync(earlier)).toBe(false);
    // Attempts at 0, 1, 3, 7, 15, 23 and 30 s: the waits double from 1 s up to 8 s and stop at the bound.
    expect(STORE_WAIT_MS).toBe(30_000);
    expect(sleeps).toEqual([1000, 2000, 4000, 8000, 8000, 7000]);
    expect(logs.warn.mock.calls.map(([message, fields]: unknown[]) => [message, fields])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((attempt) => [
        "The server store could not be read for the boot install",
        { route: "provider-install", attempt, error: "connect ECONNREFUSED" },
      ]),
    );
  });

  test("a store that refuses twice and then answers installs the desired set as if it had answered at once", async () => {
    const desired = row(1, setDocument(["redis"]));
    const runner = installingRunner();
    const sleeps: number[] = [];
    await installStoredProviderSetAtBoot(
      config,
      deps([desired], runner, new Error("connect ECONNREFUSED"), REPLICA, 2, sleeps),
    );
    expect(runner.requests.length).toBe(1);
    expect(providerInstallOutcome()).toMatchObject({ served: { version: 1, digest: desired.digest }, failure: null });
    expect(sleeps).toEqual([1000, 2000]);
    expect(logs.warn.mock.calls.length).toBe(2);
  });
});
