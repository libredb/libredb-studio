/**
 * The boot install of store mode (src/lib/provider-install/boot-install.ts), with an injected installer runner and a
 * fake store: which set a boot serves, when it runs the installer and with what, and each explicit `install-failed`
 * state with the set it serves instead. No case starts a child or reaches the registry; the runner stands in for the
 * child and writes the report the real installer would.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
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
import { forgetProviderInstallOutcome, providerInstallOutcome } from "@/lib/provider-install/install-outcome";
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

/** A fake store holding `rows`, the highest the desired one; `fail` makes every read throw. */
function fakeStore(rows: readonly ProviderSetVersion[], fail?: Error) {
  return async () => ({
    async readDesiredProviderSet() {
      if (fail) throw fail;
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
    return { code: 0, signal: null, timedOut: false, stdout: "", stderr: "", ...answer(request) };
  };
  return { requests, runInstaller };
}

/** A runner that installs: it creates `--out` with a lock and writes a written report for `--set`'s digest. */
function installingRunner() {
  return recordingRunner((request) => {
    const out = flag(request, "--out") as string;
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "providers.lock.json"), '{"lockVersion":2,"entries":[]}\n');
    const digest = providerSetDigest(JSON.parse(fs.readFileSync(flag(request, "--set") as string, "utf8")));
    fs.writeFileSync(flag(request, "--report") as string, JSON.stringify(report(digest)));
    return { stdout: `${digest}\n` };
  });
}

let root: string;
let config: ProviderInstallConfig;
let counter = 0;
let logs: { info: ReturnType<typeof spyOn>; warn: ReturnType<typeof spyOn>; error: ReturnType<typeof spyOn> };

beforeEach(() => {
  counter += 1;
  root = path.join(scratch, `root-${counter}`);
  fs.mkdirSync(root);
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
});

afterAll(() => {
  removeScratch(scratch);
});

/** The dependencies of a boot over `rows` with `runner`. */
function deps(rows: readonly ProviderSetVersion[], runner: ReturnType<typeof recordingRunner>, fail?: Error) {
  return { store: fakeStore(rows, fail), runInstaller: runner.runInstaller, now: () => NOW } as BootInstallDependencies;
}

describe("a store with no set to install", () => {
  test("no row: nothing runs, no operator directory, the bundled packages served and no failure", async () => {
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([], runner));
    expect(runner.requests).toEqual([]);
    expect(providersDirectory()).toBeNull();
    expect(providerInstallOutcome()).toEqual({ bootedAt: NOW.toISOString(), served: null, failure: null });
    expect(logs.error).not.toHaveBeenCalled();
  });

  test("a set of no package is no set: nothing runs and every set on disk is removed", async () => {
    fs.mkdirSync(path.join(root, `set-${"1".repeat(64)}`));
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(
      config,
      deps([row(1, setDocument(["redis"])), row(2, setDocument([]))], runner),
    );
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({ bootedAt: NOW.toISOString(), served: null, failure: null });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("the install directory is reserved against connection paths whatever the store holds", async () => {
    await installStoredProviderSetAtBoot(config, deps([], installingRunner()));
    expect(providersDirectoryCheck()(path.join(root, "x.db"))).toBe(true);
  });
});

describe("the desired set", () => {
  test("absent on disk: the installer runs as a child with the stored document, --owned-out and a report, and its directory is adopted", async () => {
    const document = setDocument(["redis"]);
    const desired = row(1, document);
    const runner = installingRunner();
    const sets: string[] = [];
    runner.runInstaller = ((inner) => async (request: InstallerChildRequest) => {
      sets.push(fs.readFileSync(flag(request, "--set") as string, "utf8"));
      return inner(request);
    })(runner.runInstaller);
    await installStoredProviderSetAtBoot(config, deps([desired], runner));
    const directory = path.join(root, `set-${desired.digest}`);
    expect(runner.requests.length).toBe(1);
    const [request] = runner.requests as [InstallerChildRequest];
    expect(request.installer).toBe("/opt/installer.mjs");
    const scratchDir = path.dirname(flag(request, "--set") as string);
    expect(path.dirname(scratchDir)).toBe(root);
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

  test("present on disk, as on a persistent volume: adopted without running the installer", async () => {
    const desired = row(3, setDocument(["redis"]));
    const directory = path.join(root, `set-${desired.digest}`);
    fs.mkdirSync(directory);
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([desired], runner));
    expect(runner.requests).toEqual([]);
    expect(providersDirectory()).toBe(directory);
    expect(providerInstallOutcome()?.served).toEqual({ version: 3, digest: desired.digest, directory });
  });

  test("with a grants file, the directory's name carries the grants' digest and the installer is handed --grants", async () => {
    const grants = path.join(scratch, `grants-${counter}.json`);
    fs.writeFileSync(grants, '{"grants":[]}\n');
    const suffix = createHash("sha256").update(fs.readFileSync(grants)).digest("hex").slice(0, 16);
    const desired = row(1, setDocument(["redis"]));
    const runner = installingRunner();
    await installStoredProviderSetAtBoot({ ...config, grantsFile: grants }, deps([desired], runner));
    const directory = path.join(root, `set-${desired.digest}-${suffix}`);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--grants")).toBe(grants);
    expect(flag(runner.requests[0] as InstallerChildRequest, "--out")).toBe(directory);
    expect(providersDirectory()).toBe(directory);
  });

  test("the newest lower version on disk is handed as --previous, and every other set and leftover is pruned", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    const v2 = row(2, setDocument(["redis"], "0.1.2"));
    const v3 = row(3, setDocument(["redis"], "0.1.3"));
    for (const version of [v1, v2]) fs.mkdirSync(path.join(root, `set-${version.digest}`));
    fs.mkdirSync(path.join(root, `set-${"9".repeat(64)}`));
    fs.mkdirSync(path.join(root, ".providers-install.set-x.1.tmp"));
    fs.mkdirSync(path.join(root, ".boot-leftover"));
    fs.writeFileSync(path.join(root, "operator-notes.txt"), "kept\n");
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([v1, v2, v3], runner));
    expect(flag(runner.requests[0] as InstallerChildRequest, "--previous")).toBe(path.join(root, `set-${v2.digest}`));
    expect(fs.readdirSync(root).sort()).toEqual(["operator-notes.txt", `set-${v2.digest}`, `set-${v3.digest}`].sort());
    expect(logs.warn.mock.calls).toContainEqual([
      "A boot install's scratch directory an earlier boot left is removed",
      { route: "provider-install", path: path.join(root, ".boot-leftover") },
    ]);
    expect(logs.info.mock.calls).toContainEqual([
      "A provider set directory this replica no longer serves is removed",
      { route: "provider-install", path: path.join(root, `set-${v1.digest}`) },
    ]);
  });
});

describe("install-failed, explicit, with what the replica serves instead", () => {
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
    test(`${label}: the bundled packages alone when no lower version is on disk, logged at error with the output`, async () => {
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

  test("the newest lower version on disk is served instead, and kept with the failed digest", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    const v2 = row(2, setDocument(["redis"], "0.1.2"));
    const v3 = row(3, setDocument(["redis"], "0.1.3"));
    for (const version of [v1, v2]) fs.mkdirSync(path.join(root, `set-${version.digest}`));
    const runner = recordingRunner(() => ({ code: 3, timedOut: true }));
    await installStoredProviderSetAtBoot(config, deps([v1, v2, v3], runner));
    const fallback = path.join(root, `set-${v2.digest}`);
    expect(providersDirectory()).toBe(fallback);
    expect(providerInstallOutcome()?.served).toEqual({ version: 2, digest: v2.digest, directory: fallback });
    expect(providerInstallOutcome()?.failure?.failedDigest).toBe(v3.digest);
    expect(fs.readdirSync(root)).toEqual([`set-${v2.digest}`]);
    expect(logs.error.mock.calls.at(-1)?.[0]).toBe(
      `The desired provider set could not be installed, so this replica serves provider set version 2 (${v2.digest}) with the bundled provider packages`,
    );
  });

  test("a stored set the strict reader refuses is never installed: its rules, and the fallback", async () => {
    const v1 = row(1, setDocument(["redis"], "0.1.1"));
    fs.mkdirSync(path.join(root, `set-${v1.digest}`));
    const tampered = { ...row(2, setDocument(["redis"])), digest: "f".repeat(64) };
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([v1, tampered], runner));
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()?.failure).toEqual({
      failedDigest: "f".repeat(64),
      refusals: [{ rule: "set-digest", sentence: "stored set version 2 at /: value-not-allowed" }],
    });
    expect(providerInstallOutcome()?.served?.version).toBe(1);
  });

  test("a store that cannot be read: the bundled packages alone, no failed digest, and nothing on disk removed", async () => {
    const kept = path.join(root, `set-${"1".repeat(64)}`);
    fs.mkdirSync(kept);
    const runner = installingRunner();
    await installStoredProviderSetAtBoot(config, deps([], runner, new Error("connect ECONNREFUSED")));
    expect(runner.requests).toEqual([]);
    expect(providerInstallOutcome()).toEqual({
      bootedAt: NOW.toISOString(),
      served: null,
      failure: {
        failedDigest: null,
        refusals: [
          { rule: "install-store-unreadable", sentence: "the server store could not be read: connect ECONNREFUSED" },
        ],
      },
    });
    expect(fs.existsSync(kept)).toBe(true);
  });
});
