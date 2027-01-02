/**
 * The boot install of store mode (src/lib/provider-install/boot-install.ts), with an injected installer runner over what
 * the start read of the store (./newest-set.test.ts covers the reading): every boot installs the desired set afresh into this replica's own directory, adopts only that run's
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
} from "@/lib/provider-install/boot-install";
import {
  forgetProviderInstallConfig,
  forgetProviderInstallOutcome,
  providerInstallConfig,
  providerInstallOutcome,
} from "@/lib/provider-install/install-outcome";
import type { InstallerChildRequest, InstallerChildRun } from "@/lib/provider-install/installer-child";
import { INSTALL_REPORT_SCHEMA } from "@/lib/provider-install/report";
import type { NewestSet } from "@/lib/provider-install/stored-set";
import { choiceDocument, providerSetDigest } from "@/lib/provider-install/set";
import { readStoredSet } from "@/lib/provider-install/stored-set";
import type { ProviderSetVersion } from "@/lib/storage/types";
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

/** What the start read of a store holding `rows`, the highest the newest. */
function newestOf(rows: readonly ProviderSetVersion[]): NewestSet {
  const [row] = rows.toSorted((a, b) => b.version - a.version);
  if (row === undefined) return { kind: "none" };
  const read = readStoredSet(row);
  if (Array.isArray(read)) throw new Error(`the stored set is refused: ${JSON.stringify(read)}`);
  return { kind: "read", row, content: read.set };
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

/** The dependencies of a boot with `runner`. */
function deps(runner: ReturnType<typeof recordingRunner>, replica = REPLICA): BootInstallDependencies {
  return { runInstaller: runner.runInstaller, now: () => NOW, replica: () => replica };
}

/** The boot install over a store holding `rows`, with `runner`. */
function bootOver(rows: readonly ProviderSetVersion[], runner: ReturnType<typeof recordingRunner>, replica?: string) {
  return installStoredProviderSetAtBoot(config, newestOf(rows), deps(runner, replica));
}

describe("a store with no set to install", () => {
  test("records the config the preflight checked, for the admin routes, which run apart from the boot", async () => {
    await bootOver(
      [],
      recordingRunner(() => ({})),
    );
    expect(providerInstallConfig()).toEqual(config);
  });

  test("no row: nothing runs, no operator directory, the bundled packages served and no failure", async () => {
    const runner = installingRunner();
    await bootOver([], runner);
    expect(runner.requests).toEqual([]);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      applied: null,
      failure: null,
    });
    expect(logs.error).not.toHaveBeenCalled();
  });

  test("a set of no package is no set: nothing runs and every set on disk is removed", async () => {
    fs.mkdirSync(path.join(mine, `set-${"1".repeat(64)}`), { recursive: true });
    const runner = installingRunner();
    await bootOver([row(1, setDocument(["redis"])), row(2, setDocument([]))], runner);
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      applied: null,
      failure: null,
    });
    expect(fs.readdirSync(mine)).toEqual([]);
  });

  test("the install directory is reserved against connection paths whatever the store holds", async () => {
    await bootOver([], installingRunner());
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
    await bootOver([desired], runner);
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
      applied: { version: 1, digest: desired.digest },
      failure: null,
    });
    expect(logs.info.mock.calls).toContainEqual([
      "The provider installer installed the desired provider set",
      { route: "provider-install", version: 1, digest: desired.digest, output: `${desired.digest}\n` },
    ]);
  });

  test("a set is handed over byte for byte, its white space and the order of its keys included", async () => {
    const { schema, catalog, packages } = JSON.parse(setDocument(["redis"]));
    const document = `\t${JSON.stringify({ packages, catalog, schema }, null, 3)}\n\n`;
    const handed: Buffer[] = [];
    const runner = installingRunner();
    const { runInstaller } = runner;
    runner.runInstaller = async (request) => {
      handed.push(fs.readFileSync(flag(request, "--set") as string));
      return runInstaller(request);
    };
    await bootOver([row(1, document)], runner);
    expect(handed.map(String)).toEqual([document]);
    expect(providerInstallOutcome()?.failure).toBeNull();
  });

  test("a package of the set Studio ships is logged at warn with both versions, and the set is adopted at its version", async () => {
    // A set with another package beside it, and one Studio ships whole: both are served, so no restart is asked for.
    for (const names of [["acme", "redis"], ["acme"]]) {
      logs.warn.mockClear();
      forgetProvidersDirectory();
      const desired = row(2, setDocument(names));
      // oxlint-disable-next-line no-await-in-loop -- each boot records its outcome in this process.
      await bootOver([desired], installingRunner([shipped("acme")]));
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
        applied: { version: 2, digest: desired.digest },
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
    await bootOver([desired], runner);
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
    await bootOver([desired], runner);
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
    await installStoredProviderSetAtBoot({ ...config, grantsFile: grants }, newestOf([desired]), deps(runner));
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
    await bootOver([v1, v2], runner);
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
    await bootOver([v1, v2], runner, "studio-1");
    expect(fs.readdirSync(other)).toEqual([`set-${v2.digest}`]);
    expect(fs.readdirSync(mine)).toEqual([`set-${v2.digest}`]);
    expect(providersDirectory()).toBe(path.join(other, `set-${v2.digest}`));
  });

  test("a replica id that is not one path segment is raised, and nothing is removed or run", async () => {
    fs.writeFileSync(path.join(root, "kept.txt"), "kept\n");
    for (const replica of ["", ".", "..", "a/b", "a\\b"]) {
      const runner = installingRunner();
      await expect(bootOver([row(1, setDocument(["redis"]))], runner, replica)).rejects.toThrow(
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
      await bootOver([desired], runner);
      expect(providersDirectory()).toBeNull();
      expect(providerInstallOutcome()).toEqual({
        bootedAt: NOW.toISOString(),
        served: null,
        applied: null,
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
    await bootOver([v1, v2], runner);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()?.served).toBeNull();
    expect(providerInstallOutcome()?.failure?.failedDigest).toBe(v2.digest);
    expect(fs.readdirSync(mine)).toEqual([]);
    expect(logs.error.mock.calls.at(-1)?.[0]).toBe(
      "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
    );
  });

  test("a version that could not be read is never installed: its rules and digest, and the bundled packages alone", async () => {
    const refusals = [{ rule: "set-digest", sentence: "stored set version 2 at /: value-not-allowed" }];
    for (const digest of ["f".repeat(64), null]) {
      const runner = installingRunner();
      // oxlint-disable-next-line no-await-in-loop -- each boot records its outcome in this process.
      await installStoredProviderSetAtBoot(config, { kind: "refused", version: 2, digest, refusals }, deps(runner));
      expect(runner.requests).toEqual([]);
      expect(providersDirectory()).toBeNull();
      expect(providerInstallOutcome()).toEqual({
        bootedAt: NOW.toISOString(),
        served: null,
        applied: null,
        failure: { failedDigest: digest, refusals },
      });
    }
  });

  test("a store that could not be read is install-store-unreadable with its sentence: no failed digest, and an earlier boot's set removed", async () => {
    const earlier = path.join(mine, `set-${"1".repeat(64)}`);
    fs.mkdirSync(earlier, { recursive: true });
    const runner = installingRunner();
    const sentence = "the server store could not be read in 30 s, over 6 attempts: connect ECONNREFUSED";
    await installStoredProviderSetAtBoot(config, { kind: "unreadable", attempts: 6, sentence }, deps(runner));
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      applied: null,
      failure: { failedDigest: null, refusals: [{ rule: "install-store-unreadable", sentence }] },
    });
    expect(fs.existsSync(earlier)).toBe(false);
  });
});

describe("a version that holds a choice", () => {
  const PIN = { name: "@libredb/provider-redis", version: "0.1.3", integrity: INTEGRITY };
  const ENTRIES = [
    { package: "@acme/provider-ledger", inUse: true },
    { package: PIN.name, inUse: false },
  ];

  /** The row of a choice at version 5, with or without a package to install. */
  function chosen(isPinned: boolean): ProviderSetVersion {
    const pins = isPinned
      ? { catalog: CATALOG, packages: [{ ...PIN, downgrade: true }] }
      : { catalog: null, packages: [] };
    return { ...row(5, setDocument([])), ...choiceDocument({ ...pins, choice: ENTRIES }), action: "choose" };
  }

  test("the installer's child is handed the packages as a set of the first form, and the version is served under its own digest", async () => {
    const desired = chosen(true);
    const expected = {
      schema: "libredb.provider-set/1",
      catalog: CATALOG,
      packages: [{ ...PIN, downgrade: true }],
    };
    const installed = providerSetDigest(expected);
    const handed: string[] = [];
    const runner = installingRunner();
    const { runInstaller } = runner;
    runner.runInstaller = async (request) => {
      handed.push(fs.readFileSync(flag(request, "--set") as string, "utf8"));
      return runInstaller(request);
    };
    await bootOver([desired], runner);
    expect(handed).toEqual([`${JSON.stringify(expected, null, 2)}\n`]);
    // The directory is named by what it holds.
    const directory = path.join(mine, `set-${installed}`);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--out")).toBe(directory);
    expect(providersDirectory()).toBe(directory);
    expect(installed).not.toBe(desired.digest);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: { version: 5, digest: desired.digest, directory },
      applied: { version: 5, digest: desired.digest },
      failure: null,
    });
  });

  test("a report of the version's own digest is no report of what was handed over: install-report-mismatch", async () => {
    const desired = chosen(true);
    const runner = recordingRunner((request) => {
      fs.writeFileSync(flag(request, "--report") as string, JSON.stringify(report(desired.digest)));
      return {};
    });
    await bootOver([desired], runner);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()).toMatchObject({ served: null, applied: null });
    expect(providerInstallOutcome()?.failure?.failedDigest).toBe(desired.digest);
    expect(providerInstallOutcome()?.failure?.refusals.map(({ rule }) => rule)).toEqual(["install-report-mismatch"]);
  });

  test("without a package to install no child starts, and the version is applied", async () => {
    const desired = chosen(false);
    const runner = installingRunner();
    await bootOver([desired], runner);
    expect(runner.requests).toEqual([]);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      applied: { version: 5, digest: desired.digest },
      failure: null,
    });
  });
});
