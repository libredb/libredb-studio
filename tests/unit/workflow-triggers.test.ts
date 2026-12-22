/**
 * When the workflows run, and what a pull request pays for.
 *
 * Every rule here fails silently when it breaks: a branch push that builds an image
 * nobody pulls is still green, and so is a pull request run that a newer push should
 * have cancelled. So the triggers are read back out of the workflow files and held
 * here.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";

const WORKFLOWS = path.join(import.meta.dir, "../../.github/workflows");

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly if?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, unknown>>;
}

interface Job {
  readonly name?: string;
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly uses?: string;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: string | boolean };
  readonly jobs: Readonly<Record<string, Job>>;
}

function workflow(file: string): Workflow {
  return parse(readFileSync(path.join(WORKFLOWS, file), "utf8")) as Workflow;
}

function text(file: string): string {
  return readFileSync(path.join(WORKFLOWS, file), "utf8");
}

describe("image builds", () => {
  const docker = workflow("docker-build-push.yml");

  test("docker-build-push.yml builds on push to main, a release or a dispatch, never on a branch push", () => {
    // feat/** and fix/** pushes used to build and publish a `dev` tag that only this
    // workflow's own Channel E2E pulled: a multi-architecture image build per pushed
    // commit that no user installs.
    expect(Object.keys(docker.on).sort()).toEqual(["push", "release", "workflow_dispatch"]);
    expect((docker.on.push as { branches: string[] }).branches).toEqual(["main"]);
  });

  test("no image tag is published for a branch other than main", () => {
    const source = text("docker-build-push.yml");
    expect(source).not.toContain("type=raw,value=dev");
    expect(source).not.toContain("github.ref != 'refs/heads/main'");
  });

  test("every image build is a two-architecture manifest", () => {
    const build = docker.jobs["build-and-push"]?.steps?.find((step) => step.id === "build");
    expect(build?.with?.platforms).toBe("${{ env.PLATFORMS }}");
    expect(docker.env?.PLATFORMS).toBe("linux/amd64,linux/arm64");
    // With every build two-architecture, the emulator is needed on every build too.
    const qemu = docker.jobs["build-and-push"]?.steps?.find((step) =>
      step.uses?.startsWith("docker/setup-qemu-action@"),
    );
    expect(qemu).toBeDefined();
    expect(qemu?.if).toBeUndefined();
  });

  test("no workflow keeps image layers in the Actions cache", () => {
    // A build stays green when the gha backend returns, and its layers refill the
    // budget the test jobs' dependency caches share until GitHub evicts both (#3767).
    // The steps are read, not the file, so a comment may name the old backend.
    const offenders = readdirSync(WORKFLOWS)
      .filter((file) => file.endsWith(".yml"))
      .filter((file) =>
        Object.values(workflow(file).jobs)
          .flatMap((job) => job.steps ?? [])
          .some((step) => /type=gha\b/.test(`${JSON.stringify(step.with ?? {})}\n${step.run ?? ""}`)),
      );
    expect(offenders).toEqual([]);
  });

  test("each variant's build keeps its layer cache in the main tag it publishes", () => {
    // A cache line that names a tag nobody pushes misses on every run, and the build
    // stays green, only slow.
    const steps = docker.jobs["build-and-push"]?.steps ?? [];
    const build = steps.find((step) => step.id === "build");
    const meta = steps.find((step) => step.id === "meta");
    expect(build?.with?.["cache-to"]).toBe("type=inline");
    expect(build?.with?.["cache-from"]).toBe(
      "type=registry,ref=${{ env.REGISTRY }}/${{ steps.image.outputs.name }}:main${{ matrix.suffix }}",
    );
    // The tag the cache is read from is one this workflow pushes on every push to main.
    expect(String(meta?.with?.tags)).toContain(
      "type=raw,value=main${{ matrix.suffix }},enable=${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}",
    );
    expect(docker.env?.REGISTRY).toBe("ghcr.io");
  });

  test("the Kind jobs read the default image's cache from the published main tag and write none", () => {
    // They build the runner's platform alone and push nothing, so a cache they wrote
    // would have no reader, and a tag nobody pushes would only make them slow.
    const ci = workflow("ci.yml");
    for (const job of ["kind-provider-install", "kind-provider-screen"]) {
      const build = ci.jobs[job]?.steps?.find((step) => step.name === "Build the image from this commit");
      expect(build?.with?.["cache-from"]).toBe("type=registry,ref=ghcr.io/libredb/libredb-studio:main");
      expect(build?.with?.["cache-to"]).toBeUndefined();
      expect(build?.with?.push).toBe(false);
    }
  });
});

/** The literal text of a concurrency group before its first expression. */
function groupPrefix(group: string): string {
  const at = group.indexOf("${{");
  return at === -1 ? group : group.slice(0, at);
}

/** Evaluates the body of a `${{ ... }}` expression the way sonarcloud-workflow.test.ts does. */
function evaluate(expression: string, context: Record<string, unknown>): unknown {
  const body = expression.match(/^\$\{\{([\s\S]*)\}\}$/)?.[1];
  if (body === undefined) throw new Error(`not a single expression: ${expression}`);
  // The bound only stops a loop in a one-line expression. It is wall clock, and a loaded windows-latest runner once
  // stalled a trivial expression past 100 ms, so it is sized for a loaded runner rather than for the expression.
  return runInNewContext(body, context, { timeout: 10_000 });
}

describe("superseded runs", () => {
  const SUPERSEDED = [
    ["ci.yml", "ci-"],
    ["codeql.yml", "codeql-"],
    ["integration-check.yml", "integration-check-"],
  ] as const;

  test("ci.yml, codeql.yml and integration-check.yml key their concurrency by workflow, ref and event", () => {
    // The event is in the key so a scheduled CodeQL run and a push run on main
    // never cancel or queue behind each other, as security-scan.yml explains.
    for (const [file, prefix] of SUPERSEDED) {
      const group = workflow(file).concurrency?.group ?? "";
      expect(group).toBe(`${prefix}\${{ github.ref }}-\${{ github.event_name }}`);
    }
  });

  test("a new push cancels a pull request's running run, and on main only the pending one", () => {
    // On main a started run finishes: the heavy jobs run only there, and merges land
    // faster than one main run takes, so cancelling in progress would starve them.
    // GitHub keeps one running and one pending run per group either way.
    for (const [file] of SUPERSEDED) {
      const cancel = workflow(file).concurrency?.["cancel-in-progress"];
      expect(cancel).toBe("${{ github.event_name == 'pull_request' }}");
      for (const [event, expected] of [
        ["pull_request", true],
        ["push", false],
        ["schedule", false],
        ["workflow_dispatch", false],
      ] as const) {
        expect(evaluate(String(cancel), { github: { event_name: event } })).toBe(expected);
      }
    }
  });

  test("no two workflows share a concurrency prefix", () => {
    const prefixes = readdirSync(WORKFLOWS)
      .filter((file) => file.endsWith(".yml"))
      .flatMap((file) => {
        const group = workflow(file).concurrency?.group;
        return group === undefined ? [] : [groupPrefix(group)];
      });
    expect(prefixes).toContain("security-scan-");
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

describe("what a pull request runs", () => {
  const ci = workflow("ci.yml");
  const security = workflow("security-scan.yml");

  /** The five checks main's branch protection requires, by job name, and the file each lives in. */
  const REQUIRED = [
    ["ci.yml", "Lint, Typecheck and Build"],
    ["ci.yml", "Unit & Integration Tests"],
    ["ci.yml", "Engine Smoke - Build Payload"],
    ["ci.yml", "Out-of-tree Provider Acceptance"],
    ["security-scan.yml", "Secret Scan"],
  ] as const;

  /**
   * The ci.yml jobs a pull request does not run. Each one runs on push to main and by
   * dispatch. A new job lands in this list or in PULL_REQUEST below, never in neither.
   */
  const MAIN_ONLY = [
    "test-cross-platform",
    "vscode-extension",
    "e2e",
    "functional-smoke",
    "engine-smoke",
    "shutdown-signal-live",
    "host-core-live",
    "channel-e2e",
    "kind-provider-install",
    "kind-provider-screen",
    "sonarcloud",
  ];
  const PULL_REQUEST = [
    "lint-and-build",
    "test-shard",
    "test",
    "engine-payload",
    "out-of-tree-acceptance",
    "helm-lint",
  ];

  /** The `if` a job behind a required check may carry; every other one carries none. */
  const ALLOWED_IF: Readonly<Record<string, string>> = { test: "${{ !cancelled() }}" };

  function needsOf(job: Job): string[] {
    if (job.needs === undefined) return [];
    return typeof job.needs === "string" ? [job.needs] : [...job.needs];
  }

  /** The job ids behind the required ci.yml checks: each required job and every job it needs, transitively. */
  function requiredClosure(): string[] {
    const ids = new Set<string>();
    const pending = Object.entries(ci.jobs)
      .filter(([, job]) => REQUIRED.some(([file, name]) => file === "ci.yml" && name === job.name))
      .map(([id]) => id);
    while (pending.length > 0) {
      const id = pending.pop() as string;
      if (ids.has(id)) continue;
      ids.add(id);
      pending.push(...needsOf(ci.jobs[id] as Job));
    }
    return [...ids].sort();
  }

  test("the five required checks keep their names", () => {
    // Branch protection binds the check by the job's name, not its id: a renamed job
    // leaves every pull request waiting for a check that can no longer report.
    for (const [file, name] of REQUIRED) {
      const jobs = Object.values(workflow(file).jobs).filter((job) => job.name === name);
      expect(jobs.length).toBe(1);
    }
  });

  test("every required check, and every job it needs, runs on a pull request", () => {
    // A job skipped by its condition reports "skipped", which branch protection takes
    // as success, so a required check gated off pull requests would pass unexamined.
    const closure = requiredClosure();
    expect(closure.length).toBeGreaterThanOrEqual(4);
    for (const id of closure) {
      expect({ id, if: ci.jobs[id]?.if }).toEqual({ id, if: ALLOWED_IF[id] });
    }
    const secretScan = Object.values(security.jobs).find((job) => job.name === "Secret Scan");
    expect(secretScan?.if ?? "").not.toContain("pull_request");
    expect(Object.keys(ci.on)).toContain("pull_request");
    expect(Object.keys(security.on)).toContain("pull_request");
  });

  test("every other ci.yml job runs on main only, and a new job must be classified", () => {
    const ids = Object.keys(ci.jobs);
    const gated = ids.filter((id) => (ci.jobs[id]?.if ?? "").includes("github.event_name != 'pull_request'"));
    expect(gated.sort()).toEqual([...MAIN_ONLY].sort());
    expect(ids.filter((id) => !gated.includes(id)).sort()).toEqual([...PULL_REQUEST].sort());
    expect([...MAIN_ONLY, ...PULL_REQUEST].sort()).toEqual([...ids].sort());
  });

  test("ci.yml runs on pull requests, on push to main and by dispatch", () => {
    // The dispatch is how a branch runs the main-only jobs before it merges:
    // `gh workflow run ci.yml --ref <branch>`.
    expect(Object.keys(ci.on)).toEqual(expect.arrayContaining(["pull_request", "push", "workflow_dispatch"]));
    expect((ci.on.push as { branches: string[] }).branches).toContain("main");
  });

  test("ci.yml's pull request trigger filters no path and no branch, so a bump cannot skip a test", () => {
    // A version bump of the SDK or of a bundled provider package changes only package.json files and lockfiles; the
    // write confirmation set (tests/unit/write-confirmation-set.test.ts) runs on it because the required test job runs
    // every test file on every pull request. A path or branch filter here would let a bump skip it, unreported.
    expect(Object.keys(ci.on.pull_request as Record<string, unknown>)).toEqual(["types"]);
  });
});

describe("the main-only cross-platform legs", () => {
  const ci = workflow("ci.yml");

  test("the main-only cross-platform legs carry their measured budgets", () => {
    // 600 s a file: twice the slowest file measured on windows-latest. 60 s a test: the
    // measured Windows value, given on macOS too. 45 minutes a job: the slowest leg
    // measured, plus one file allowed its whole budget. The steps live in the reusable
    // workflow ci.yml and macos-daily.yml both call.
    const job = workflow("cross-platform-tests.yml").jobs["test-cross-platform"] as Job & {
      "timeout-minutes"?: number;
    };
    const suite = job.steps?.find((step) => step.name === "Run the test suite");
    expect(suite?.run).toBe("bun run test --file-timeout=600 --test-timeout=60");
    expect(job["timeout-minutes"]).toBe(45);
  });

  test("the Linux suite passes neither budget, so a slow test still shows there", () => {
    for (const [id, job] of Object.entries(ci.jobs)) {
      if (id === "test-cross-platform") continue;
      for (const step of job.steps ?? []) {
        expect({ id, run: step.run ?? "" }).not.toEqual({ id, run: expect.stringContaining("--test-timeout") });
        expect({ id, run: step.run ?? "" }).not.toEqual({ id, run: expect.stringContaining("--file-timeout") });
      }
    }
  });
});

describe("the sharded suite", () => {
  const ci = workflow("ci.yml");
  const shard = ci.jobs["test-shard"] as Job & {
    strategy?: { "fail-fast"?: boolean; matrix?: { shard?: number[] } };
  };
  const fanIn = ci.jobs.test as Job;
  const shards = shard?.strategy?.matrix?.shard ?? [];
  const count = shards.length;

  test("the shard matrix is 1 to N and every shard runs its own part with coverage", () => {
    expect(count).toBeGreaterThan(1);
    expect(shards).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    // fail-fast off: a red pull request shows every failing file in one run.
    expect(shard.strategy?.["fail-fast"]).toBe(false);
    const suite = shard.steps?.find((step) => step.run?.startsWith("bun run test"));
    expect(suite?.run).toBe(`bun run test --coverage --shard=\${{ matrix.shard }}/${count}`);
    expect(suite?.env?.LIBREDB_REQUIRE_HELM).toBe("1");
  });

  test("the required check needs every shard, runs unless cancelled and fails on any shard result but success", () => {
    expect(fanIn.name).toBe("Unit & Integration Tests");
    expect(fanIn.needs).toEqual(["test-shard"]);
    // A job skipped because a job it needs failed reports "skipped", which branch
    // protection takes as success; so the job runs unless cancelled, and its first
    // step fails it on any shard result but success.
    expect(fanIn.if).toBe("${{ !cancelled() }}");
    const check = fanIn.steps?.[0];
    expect(check?.env?.SHARDS).toBe("${{ needs.test-shard.result }}");
    for (const [result, passes] of [
      ["success", true],
      ["failure", false],
      ["cancelled", false],
      ["skipped", false],
    ] as const) {
      const ran = Bun.spawnSync(["bash", "-e", "-c", check?.run ?? "exit 3"], {
        env: { PATH: process.env.PATH, SHARDS: result },
      });
      expect({ result, passed: ran.exitCode === 0 }).toEqual({ result, passed: passes });
    }
  });

  test("the required check merges exactly N shards and then holds the coverage floor", () => {
    const steps = fanIn.steps ?? [];
    const merge = steps.findIndex(
      (step) => step.run === `bun tests/run-tests.ts --merge-shards=${count} --merge-into=coverage/lcov.info`,
    );
    const gate = steps.findIndex((step) => step.run === "bun run coverage:check");
    const upload = steps.findIndex((step) => step.with?.name === "coverage");
    expect(merge).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(merge);
    expect(upload).toBeGreaterThan(gate);
    expect(steps[upload]?.with?.overwrite).toBe(true);
  });

  test("every shard uploads its own raw reports and the fan-in downloads all of them", () => {
    const upload = shard.steps?.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with).toEqual({
      name: "coverage-raw-${{ matrix.shard }}",
      path: "coverage/raw/",
      "if-no-files-found": "error",
      "retention-days": 1,
      overwrite: true,
    });
    // A failed shard uploads nothing, so the merge refuses an incomplete set.
    expect(upload?.if).toBeUndefined();
    const download = fanIn.steps?.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with).toEqual({ pattern: "coverage-raw-*", "merge-multiple": true, path: "coverage/raw" });
  });
});
