/**
 * POST /api/admin/providers/plans: a plan of one install, upgrade, removal or revert, its set tried by the installer as
 * a child and stored with the trial's report, answered with that report, each ungranted engine's claims, the restart
 * cost and, for a removal, the connections it leaves without an engine (#3539). The runner and the store are stand-ins
 * (tests/helpers/provider-install-screen.ts); the route, its guard and the screen's logic are the real ones.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { forgetProviderInstallConfig, recordProviderInstallConfig } from "@/lib/provider-install/install-outcome";
import { forgetScreenRuns } from "@/lib/provider-install/screen-runs";
import { readProviderSet } from "@/lib/provider-install/set";
import {
  ACME,
  auditLines,
  CATALOG_PIN,
  catalogReport,
  choiceVersion,
  FakeProviderSetStore,
  flag,
  integrity,
  KAFKA,
  LOCK_DIGEST,
  mockScreenRoute,
  REASON_CANARY,
  REDIS,
  screenDependencies,
  setVersion,
  shippedInReport,
  trialReport,
} from "../../helpers/provider-install-screen";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const harness = mockScreenRoute();
const { POST } = await import("@/app/api/admin/providers/plans/route");

const scratch = scratchDirectory("libredb-providers-plans-route-");
let store: FakeProviderSetStore;
let fake: ReturnType<typeof screenDependencies>;
let directory: string;

/** A package of the set that Studio ships, at 1.0.0 (`packageStates` of the screen's stand-in dependencies). */
const POSTGRES = { name: "@libredb/provider-postgres", version: "1.0.1", integrity: integrity("S") };

const REDIS_011 = { name: REDIS, version: "0.1.1", integrity: integrity("Q") };

beforeEach(() => {
  clearRateLimitState();
  forgetScreenRuns();
  harness.session = { role: "admin", username: "admin" };
  store = new FakeProviderSetStore();
  fake = screenDependencies(store);
  harness.deps = fake.deps;
  directory = fs.mkdtempSync(path.join(scratch, "install-"));
  fs.mkdirSync(path.join(directory, "studio-0"));
  recordProviderInstallConfig({ directory, grantsFile: null, installer: "/opt/i.mjs", bundledDirectory: "/app/p" });
});

afterEach(() => {
  forgetProviderInstallConfig();
});

afterAll(() => {
  removeScratch(scratch);
});

function post(body: unknown): Request {
  return new Request("http://localhost:3000/api/admin/providers/plans", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Runs `run` with console.log captured, answering the audit lines it wrote. */
async function audited<T>(run: () => Promise<T>): Promise<{ value: T; lines: Record<string, unknown>[] }> {
  const sink = spyOn(console, "log").mockImplementation(() => {});
  try {
    const value = await run();
    return { value, lines: auditLines(sink) };
  } finally {
    sink.mockRestore();
  }
}

describe("an install plan", () => {
  test("tries the set in a child, stores the plan and answers its report, claims and restart cost, audited", async () => {
    store.versions.push(setVersion(1, [REDIS_011]));
    const { value: res, lines } = await audited(() => POST(post({ action: "install", name: ACME, version: "2.0.0" })));
    expect(res.status).toBe(201);
    const body = await res.json();
    const [stored] = [...store.plans.values()];
    expect(stored).toBeDefined();
    expect(body.plan).toEqual({
      id: stored?.id,
      baseVersion: 1,
      action: "install",
      subject: `${ACME}@2.0.0`,
      digest: stored?.digest,
      author: "admin",
      expiresAt: "2026-12-15T10:15:00.000Z",
    });
    expect(stored).toMatchObject({
      baseVersion: 1,
      action: "install",
      author: "admin",
      createdAt: "2026-12-15T10:00:00.000Z",
    });
    const set = readProviderSet(new TextEncoder().encode(stored?.document));
    expect(Array.isArray(set) ? set : set.catalog).toEqual({
      version: CATALOG_PIN.version,
      integrity: CATALOG_PIN.integrity,
    });
    // The trial ran install --trial of exactly the stored document.
    const trial = fake.requests.find((request) => request.command === "install");
    expect(trial?.args[0]).toBe("--trial");
    expect(body.report.outcome).toBe("would-write");
    expect(body.report.packages.map((pkg: Record<string, unknown>) => [pkg.name, pkg.lockDigest])).toEqual([
      [ACME, LOCK_DIGEST],
      [REDIS, LOCK_DIGEST],
    ]);
    // The manifests the report carries are package text: the answer leaves them out, the stored plan keeps them.
    expect(body.report.packages[0]).not.toHaveProperty("manifest");
    expect(JSON.parse(stored?.report ?? "{}").install.packages[0].manifest).toBeString();
    expect(body.claims.map((claims: Record<string, unknown>) => claims.name)).toEqual([ACME, REDIS]);
    expect(body.claims[0].engines[0].grantRow.package).toEqual({ name: ACME, version: "2.0.0", digest: LOCK_DIGEST });
    expect(JSON.stringify(body)).not.toContain(REASON_CANARY);
    expect(body.restartCost.cases).toEqual([{ case: "single-replica", recentReplicas: 0, installMs: 4200 }]);
    expect(body.restartCost.memory).toEqual({
      packagesAdded: 1,
      bootHeapMb: 0.8,
      installerPeakMib: 152,
      containerLimit: { kind: "unknown" },
    });
    expect(body.removal).toBeNull();
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "provider_set",
        action: "plan",
        outcome: "success",
        actor: "admin",
        route: `${ACME}@2.0.0`,
      }),
    );
  });

  test("beside a package Studio ships, answers both of its versions and counts what is installed alone", async () => {
    store.versions.push(setVersion(1, [POSTGRES]));
    fake.script.trial = (setFile) => ({ report: shippedInReport(trialReport(setFile), POSTGRES.name, "1.0.0") });
    const res = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(
      body.report.packages.map((pkg: Record<string, unknown>) => [
        pkg.name,
        pkg.version,
        pkg.outcome,
        pkg.bundledVersion,
      ]),
    ).toEqual([
      [ACME, "2.0.0", "passed", undefined],
      [POSTGRES.name, "1.0.1", "bundled", "1.0.0"],
    ]);
    expect(body.claims.map((claims: Record<string, unknown>) => claims.name)).toEqual([ACME]);
    expect(body.restartCost.memory.packagesAdded).toBe(1);
    // The set keeps the package: an older Studio of a rolling upgrade still needs it.
    const document = JSON.parse([...store.plans.values()][0]?.document ?? "{}");
    expect(document.packages.map((pkg: Record<string, unknown>) => pkg.name)).toEqual([ACME, POSTGRES.name]);
  });

  test("counts the replicas seen in the last ten minutes and not stopped for the restart cost", async () => {
    for (const [replica, seenAt, state] of [
      ["studio-0", "2026-12-15T09:55:00.000Z", "serving"],
      ["studio-1", "2026-12-15T09:58:00.000Z", "serving"],
      ["studio-old", "2026-12-15T09:40:00.000Z", "serving"],
      ["studio-gone", "2026-12-15T09:59:00.000Z", "stopped"],
    ] as const) {
      await store.reportReplica({
        replica,
        runningVersion: null,
        runningDigest: null,
        state,
        detail: null,
        bootedAt: "2026-12-15T09:00:00.000Z",
        seenAt,
      });
    }
    const body = await (await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).json();
    expect(body.restartCost.cases).toEqual([{ case: "rolling-possible", recentReplicas: 2 }]);
  });

  test("a trial the installer refuses is stored and answered, audited as refused, so the admin sees why", async () => {
    fake.script.trial = (setFile) => ({
      report: trialReport(setFile, {
        rule: "install-integrity",
        subject: `${ACME}@2.0.0`,
        sentence: "the tarball's integrity differs",
      }),
      run: { code: 1 },
    });
    const { value: res, lines } = await audited(() => POST(post({ action: "install", name: ACME, version: "2.0.0" })));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.report.outcome).toBe("refused");
    expect(body.report.refusals).toEqual([
      { rule: "install-integrity", subject: `${ACME}@2.0.0`, sentence: "the tarball's integrity differs" },
    ]);
    expect(body.claims).toEqual([]);
    expect(store.plans.size).toBe(1);
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "provider_set",
        action: "plan",
        outcome: "failure",
        reason: "provider_trial_refused",
      }),
    );
  });

  test("a trial the registry failed, one past its deadline and one that left no report are answered and never stored", async () => {
    fake.script.trial = (setFile) => {
      const report = trialReport(setFile);
      return {
        report: {
          ...report,
          outcome: "registry-failed",
          packages: report.packages.map((pkg) => ({
            ...pkg,
            outcome: "not-judged",
            ungrantedEngines: null,
            lockDigest: null,
            manifest: null,
          })),
          refusals: [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
        },
        run: { code: 3 },
      };
    };
    const failed = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({
      error: "The trial of the planned set did not finish: registry-failed.",
      reason: "trial-registry-failed",
      refusals: [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
    });
    fake.script.trial = () => ({ run: { code: null, signal: "SIGKILL", timedOut: true } });
    const slow = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([slow.status, (await slow.json()).reason]).toEqual([504, "trial-timeout"]);
    fake.script.trial = () => ({ run: { code: 2 } });
    const silent = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([silent.status, await silent.json()]).toEqual([
      502,
      {
        error: "The trial left no report Studio can read; it ended with exit code 2.",
        reason: "trial-no-report",
        installerOutput: [],
      },
    ]);
    expect(store.plans.size).toBe(0);
  });

  test("a trial that left no report answers the installer's last 20 lines of stderr, server paths named, and logs them", async () => {
    const errors = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const lines = Array.from({ length: 24 }, (_, index) => `line ${index + 1} at ${directory}/studio-0/x`);
      fake.script.trial = () => ({
        run: {
          code: 1,
          stderr: `${lines.join("\n")}\nError: in /app/p/lock\nfile:///opt/i.mjs:15506 ran /opt/providers-admit.mjs\n\n`,
        },
      });
      const failed = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
      const body = await failed.json();
      expect([failed.status, body.reason, body.error]).toEqual([
        502,
        "trial-no-report",
        "The trial left no report Studio can read; it ended with exit code 1.",
      ]);
      expect(body.installerOutput).toEqual([
        ...Array.from({ length: 18 }, (_, index) => `line ${index + 7} at <install directory>/studio-0/x`),
        "Error: in <bundled directory>/lock",
        "file://<installer directory>/i.mjs:15506 ran <installer directory>/providers-admit.mjs",
      ]);
      expect(errors.mock.calls).toEqual([
        [
          "The provider installer's trial left no report",
          undefined,
          { route: "provider-install-screen", ended: "exit code 1", installerOutput: body.installerOutput },
        ],
      ]);
      expect(store.plans.size).toBe(0);
    } finally {
      errors.mockRestore();
    }
  });

  /** The installer lines a no-report trial answers when the installer module is `installer` and its stderr is `stderr`. */
  async function installerLines(installer: string, stderr: string): Promise<string[]> {
    recordProviderInstallConfig({ directory, grantsFile: null, installer, bundledDirectory: "/app/p" });
    const errors = spyOn(logger, "error").mockImplementation(() => {});
    try {
      fake.script.trial = () => ({ run: { code: 1, stderr } });
      const body = await (await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).json();
      return body.installerOutput;
    } finally {
      errors.mockRestore();
    }
  }

  test("the installer's directory is named under either separator, as a Windows server spells it", async () => {
    expect(
      await installerLines(
        "C:\\Studio\\dist\\providers-install.mjs",
        "file:///C:/Studio/dist/providers-install.mjs:15506\nError: the child admission C:\\Studio\\dist\\providers-admit.mjs ended\n",
      ),
    ).toEqual([
      "file:///<installer directory>/providers-install.mjs:15506",
      "Error: the child admission <installer directory>\\providers-admit.mjs ended",
    ]);
  });

  test("an installer at the file system root names no directory, which would rewrite every absolute path", async () => {
    expect(await installerLines("/providers-install.mjs", "at /providers-install.mjs:3 reading /usr/lib/x\n")).toEqual([
      "at /providers-install.mjs:3 reading /usr/lib/x",
    ]);
    expect(await installerLines("C:\\providers-install.mjs", "at C:\\providers-install.mjs:3\n")).toEqual([
      "at C:\\providers-install.mjs:3",
    ]);
  });

  test("a URL's user and password in the installer's lines are redacted, the scheme and host kept", async () => {
    expect(
      await installerLines(
        "/opt/i.mjs",
        "fetch via http://proxyuser:s3cret@proxy.local:3128 failed\nretry https://token@registry.example/x and https://registry.example/y\n",
      ),
    ).toEqual([
      "fetch via http://<redacted>@proxy.local:3128 failed",
      "retry https://<redacted>@registry.example/x and https://registry.example/y",
    ]);
  });

  test("an installer whose admission module is missing is refused before any child runs, naming the missing module", async () => {
    harness.deps = { ...fake.deps, installerProblem: () => "admission-missing" };
    const refused = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([refused.status, await refused.json()]).toEqual([
      500,
      {
        error:
          "The provider installer cannot run: providers-admit.mjs, the module its child admission runs, is missing beside it. Restore Studio's installer with both modules and restart Studio.",
        reason: "installer-incomplete",
      },
    ]);
    harness.deps = { ...fake.deps, installerProblem: () => "not-a-file" };
    const gone = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([gone.status, (await gone.json()).error]).toEqual([
      500,
      "The provider installer cannot run: LIBREDB_PROVIDER_INSTALLER no longer names a file. Restore Studio's installer and restart Studio.",
    ]);
    expect(fake.requests).toEqual([]);
    expect(store.plans.size).toBe(0);
  });

  test("a client that stops waiting cancels the trial: its signal reaches the child, and the cancelled plan is answered, never stored", async () => {
    const cancel = new AbortController();
    const run = fake.deps.runInstaller;
    let started: () => void = () => {};
    const trialStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    harness.deps = {
      ...fake.deps,
      runInstaller: async (request) => {
        if (request.command === "catalog") return run(request);
        expect(request.signal).toBeInstanceOf(AbortSignal);
        started();
        await new Promise((resolve) => request.signal?.addEventListener("abort", resolve));
        return { code: null, signal: "SIGKILL", timedOut: false, cancelled: true, stdout: "", stderr: "" };
      },
    };
    const request = new Request("http://localhost:3000/api/admin/providers/plans", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "install", name: ACME, version: "2.0.0" }),
      signal: cancel.signal,
    });
    const pending = POST(request);
    await trialStarted;
    cancel.abort();
    const res = await pending;
    expect([res.status, (await res.json()).reason]).toEqual([409, "trial-cancelled"]);
    expect(store.plans.size).toBe(0);
    // The cancelled trial freed the replica: the next plan runs.
    harness.deps = fake.deps;
    expect((await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).status).toBe(201);
  });

  test("a trial while another runs on this replica is 409 trial-running", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = fake.deps.runInstaller;
    harness.deps = {
      ...fake.deps,
      runInstaller: async (request) => {
        if (request.command === "install") await gate;
        return run(request);
      },
    };
    const first = POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    while (!fs.readdirSync(path.join(directory, "studio-0")).some((name) => name.startsWith(".plan-"))) {
      await Bun.sleep(5);
    }
    const second = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([second.status, (await second.json()).reason]).toEqual([409, "trial-running"]);
    release();
    expect((await first).status).toBe(201);
  });

  test("refusals before any trial carry their status and reason, and run no trial", async () => {
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }]));
    const cases: [unknown, number, string][] = [
      ["{", 400, "invalid-body"],
      [{ action: "install", name: ACME }, 400, "invalid-body"],
      [{ action: "install", name: ACME, version: "9.9.9" }, 400, "not-in-catalog"],
      [{ action: "install", name: KAFKA, version: "1.0.0" }, 409, "not-installable"],
      [{ action: "install", name: REDIS, version: "0.1.4" }, 409, "no-change"],
      [{ action: "install", name: REDIS, version: "0.1.1" }, 409, "downgrade-unconfirmed"],
      [{ action: "remove", name: "@libredb/provider-postgres" }, 409, "bundled"],
      [{ action: "remove", name: ACME }, 404, "not-in-set"],
      [{ action: "revert", toVersion: 7 }, 404, "version-missing"],
    ];
    for (const [body, status, reason] of cases) {
      const res = await POST(post(body));
      expect([JSON.stringify(body), res.status, (await res.json()).reason]).toEqual([
        JSON.stringify(body),
        status,
        reason,
      ]);
    }
    expect(fake.requests.filter((request) => request.command === "install")).toEqual([]);
    const kafka = await (await POST(post({ action: "install", name: KAFKA, version: "1.0.0" }))).json();
    expect(kafka.reasons).toEqual([{ rule: "install-native", sentence: "it carries a native addon" }]);
  });

  test("a stored set version whose digest is not its document's is refused as set-digest", async () => {
    store.versions.push({ ...setVersion(1, [REDIS_011]), digest: "0".repeat(64) });
    store.versions.push(setVersion(2, [REDIS_011]));
    const res = await POST(post({ action: "revert", toVersion: 1 }));
    expect([res.status, (await res.json()).reason]).toEqual([409, "set-digest"]);
  });

  test("a version whose row cannot be read is refused by name, as the newest one and as the one to revert to", async () => {
    store.versions.push(setVersion(1, []), setVersion(2, []));
    store.damaged.add(1);
    const revert = () => POST(post({ action: "revert", toVersion: 1 }));
    const older = await revert();
    expect([older.status, (await older.json()).error]).toEqual([
      409,
      "Set version 1 in the server store is refused: set-row.",
    ]);
    store.damaged.add(2);
    const newest = await revert();
    expect([newest.status, (await newest.json()).error]).toEqual([
      409,
      "Set version 2 in the server store is refused: set-row.",
    ]);
  });

  test("over a version that holds a choice the trial runs over the packages alone, and the plan keeps the choice", async () => {
    const entries = [
      { package: ACME, inUse: false },
      { package: REDIS, inUse: true },
    ];
    store.versions.push(choiceVersion(1, entries));
    const handed: string[] = [];
    const trial = fake.script.trial;
    fake.script.trial = (setFile) => {
      handed.push(fs.readFileSync(setFile, "utf8"));
      return trial(setFile);
    };
    const res = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect(res.status).toBe(201);
    const packages = [{ name: ACME, version: "2.0.0", integrity: integrity("A") }];
    const catalog = { version: CATALOG_PIN.version, integrity: CATALOG_PIN.integrity };
    expect(handed.map((text) => JSON.parse(text))).toEqual([{ schema: "libredb.provider-set/1", catalog, packages }]);
    const [stored] = [...store.plans.values()];
    expect(JSON.parse(stored?.document ?? "")).toEqual({
      schema: "libredb.provider-set/2",
      catalog,
      packages,
      choice: entries.map((entry) => ({ ...entry, inUse: true })),
    });
    expect((await res.json()).plan.digest).toBe(stored?.digest);
  });

  test("a plan whose set the next start would refuse is 409 with the reader's rule, and is neither tried nor stored", async () => {
    // The most entries a choice may have: the installed package's own is one more.
    const entries = Array.from({ length: 512 }, (_, index) => ({
      package: `@acme/provider-n${String(index).padStart(3, "0")}`,
      inUse: true,
    }));
    store.versions.push(choiceVersion(1, entries));
    const res = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([res.status, await res.json()]).toEqual([
      409,
      {
        reason: "set-shape",
        error: "The next start would refuse the planned set: set-shape.",
        refusals: [
          {
            rule: "set-shape",
            pointer: "/choice",
            problem: "too-many",
            sentence: "the document at /choice: too-many",
          },
        ],
      },
    ]);
    expect(fake.requests.filter((request) => request.command === "install")).toEqual([]);
    expect(store.plans.size).toBe(0);
  });

  test("a removal that would leave no engine in use is 409 choice-empty, and runs no trial", async () => {
    const redis = { name: REDIS, version: "0.1.4", integrity: integrity("R") };
    store.versions.push(choiceVersion(1, [{ package: REDIS, inUse: true }], [redis]));
    const res = await POST(post({ action: "remove", name: REDIS }));
    expect([res.status, await res.json()]).toEqual([
      409,
      {
        reason: "choice-empty",
        error: "No other engine would be in use. Tick one under Engines and save, then remove this package.",
      },
    ]);
    expect(fake.requests.filter((request) => request.command === "install")).toEqual([]);
    expect(store.plans.size).toBe(0);
  });

  test("a catalog the installer could not read is answered as the catalog route answers it", async () => {
    fake.script.catalog = () => ({ run: { code: 2 } });
    const res = await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    expect([res.status, (await res.json()).reason]).toEqual([502, "catalog-report-missing"]);
  });

  test("the trial meets the operator's grants file", async () => {
    forgetProviderInstallConfig();
    recordProviderInstallConfig({
      directory,
      grantsFile: "/etc/grants.json",
      installer: "/opt/i.mjs",
      bundledDirectory: "/app/p",
    });
    await POST(post({ action: "install", name: ACME, version: "2.0.0" }));
    const trial = fake.requests.find((request) => request.command === "install");
    expect(trial === undefined ? null : flag(trial, "--grants")).toBe("/etc/grants.json");
  });
});

describe("no path reaches a body", () => {
  test("a plan's report answers the client's fields only, and a refusal's text names the directories, never their paths", async () => {
    fake.script.trial = (setFile) => ({
      report: trialReport(setFile, {
        rule: "install-integrity",
        subject: path.join(path.dirname(setFile), "set", "@libredb", "provider-acme"),
        sentence: `the tarball under ${path.dirname(setFile)} differs; the bundled copy at /app/p/acme is older`,
      }),
    });
    const body = await (await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).json();
    // The keys as an object's, so the list spells no quoted workspace word (tests/unit/bundled-set-readers.test.ts).
    const reportKeys = { catalog: 0, mode: 0, outcome: 0, packages: 0, refusals: 0, setDigest: 0, timing: 0 };
    expect(Object.keys(body.report).sort()).toEqual(Object.keys(reportKeys).sort());
    expect(Object.keys(body.report.packages[0]).sort()).toEqual(
      [
        "engines",
        "integrity",
        "lockDigest",
        "name",
        "native",
        "outcome",
        "stateDirectory",
        "ungrantedEngines",
        "unpackedSize",
        "version",
      ].sort(),
    );
    const text = JSON.stringify(body);
    expect(text).not.toContain(directory);
    expect(text).not.toContain("/app/p");
    // The subject is a path the platform joined, so its separator is the platform's.
    expect(body.report.refusals[0].subject).toMatch(
      /^<install directory>[\\/]studio-0[\\/]\.plan-[^\\/]+[\\/]set[\\/]@libredb[\\/]provider-acme$/,
    );
    expect(body.report.refusals[0].sentence).toContain("the bundled copy at <bundled directory>/acme is older");
  });

  test("a catalog or trial failure's refusals name the directories, never their paths", async () => {
    fake.script.catalog = () => ({
      report: {
        ...catalogReport(),
        outcome: "registry-failed",
        catalog: null,
        rows: [],
        refusals: [{ rule: "install-registry", subject: `${directory}/x`, sentence: `cannot write ${directory}/x` }],
      },
      run: { code: 3 },
    });
    const text = JSON.stringify(await (await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).json());
    expect(text).not.toContain(directory);
    expect(text).toContain("cannot write <install directory>/x");
  });
});

describe("a removal plan", () => {
  test("carries the stored and seeded connections of the package's engines, by owner, id and name only", async () => {
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }]));
    store.connections = {
      connections: [
        { owner: "alice", id: "c1", name: "Sessions", type: "redis" },
        { owner: "alice", id: "c2", name: "Orders", type: "postgres" },
      ],
      unreadable: [{ owner: "dave", reason: "not-a-list" }],
    };
    const res = await POST(post({ action: "remove", name: REDIS }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.plan.action).toBe("remove");
    expect(body.removal).toEqual({
      enginesKnown: true,
      engines: ["redis"],
      stored: [{ owner: "alice", connections: [{ id: "c1", name: "Sessions" }] }],
      unreadable: [{ owner: "dave", reason: "not-a-list" }],
      seeded: [{ id: "seed-redis", name: "Shared cache" }],
    });
    expect(JSON.parse(store.plans.values().next().value?.report ?? "{}").removal.engines).toEqual(["redis"]);
  });

  test("of a package Studio ships names no connection, since its engines stay", async () => {
    store.versions.push(setVersion(1, [POSTGRES, REDIS_011]));
    store.connections = {
      connections: [{ owner: "alice", id: "c2", name: "Orders", type: "postgres" }],
      unreadable: [{ owner: "dave", reason: "not-a-list" }],
    };
    harness.deps = { ...fake.deps, seeded: async () => [{ id: "seed-pg", name: "Shared orders", type: "postgres" }] };
    const res = await POST(post({ action: "remove", name: POSTGRES.name }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect([body.plan.action, body.plan.subject, body.removal]).toEqual(["remove", `${POSTGRES.name}@1.0.1`, null]);
    expect(body.report.packages.map((pkg: Record<string, unknown>) => pkg.name)).toEqual([REDIS]);
  });

  test("takes the engines the operator directory serves when the newest catalog has no row of that version", async () => {
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.0.9", integrity: integrity("R") }]));
    const states = fake.deps.packageStates();
    harness.deps = {
      ...fake.deps,
      packageStates: () => [
        ...states,
        { ...states[0]!, directory: "operator", name: REDIS, version: "0.0.9", engines: ["redis", "rediscluster"] },
      ],
    };
    const body = await (await POST(post({ action: "remove", name: REDIS }))).json();
    expect([body.removal.enginesKnown, body.removal.engines]).toEqual([true, ["redis", "rediscluster"]]);
  });

  test("says the engines are not known where neither the catalog nor this replica holds that version", async () => {
    store.versions.push(setVersion(1, [{ name: ACME, version: "0.0.1", integrity: integrity("A") }]));
    const body = await (await POST(post({ action: "remove", name: ACME }))).json();
    expect(body.removal).toEqual({ enginesKnown: false, engines: [], stored: [], unreadable: [], seeded: [] });
  });
});

describe("a revert plan", () => {
  test("takes an older version's packages, its downgrade confirmed", async () => {
    store.versions.push(setVersion(1, [REDIS_011]));
    store.versions.push(setVersion(2, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }], "upgrade"));
    const res = await POST(post({ action: "revert", toVersion: 1, confirmDowngrade: true }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect([body.plan.action, body.plan.subject, body.plan.baseVersion]).toEqual(["revert", "version 1", 2]);
  });
});

describe("the guards", () => {
  test("a store that cannot be read is 500 and logged, as every admin route answers an unexpected error", async () => {
    store.readDesiredProviderSet = async () => {
      throw new Error("connection refused");
    };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await POST(post({ action: "install", name: ACME, version: "2.0.0" }))).status).toBe(500);
    } finally {
      error.mockRestore();
    }
  });

  test("off mode is 409 and audited as refused", async () => {
    forgetProviderInstallConfig();
    const { value: res, lines } = await audited(() => POST(post({ action: "install", name: ACME, version: "2.0.0" })));
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe("install-local-storage");
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "provider_set",
        action: "plan",
        outcome: "failure",
        reason: "provider_install_unavailable",
        route: "POST /api/admin/providers/plans",
      }),
    );
  });

  test("401 without a session, and 403 for a user, the denial audited", async () => {
    harness.session = null;
    expect((await POST(post({}))).status).toBe(401);
    harness.session = { role: "user", username: "bob" };
    const { value: res, lines } = await audited(() => POST(post({})));
    expect(res.status).toBe(403);
    expect(lines).toContainEqual(expect.objectContaining({ event: "permission_denied", actor: "bob" }));
  });
});
